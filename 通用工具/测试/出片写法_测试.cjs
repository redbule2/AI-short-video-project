'use strict';
/* 流水线/出片写法.js（2026-11-30 他要：出片时挑分镜用分区还是合并）：认提示词里现在是哪种、另一种齐不齐，
   挑另一种时换好的全文和写稿资料（镜头信息、镜头写法、分镜稿）。存盘、留底走 提示词.html 的 editDraft，这里只测算的那一份 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = process.env.WAY_TEST_FILE || path.join(__dirname, '../流水线/出片写法.js');
const PromptDraft = require(path.join(__dirname, '../公用/写稿状态.js'));
const Taici = require(path.join(__dirname, '../公用/台词写法.js'));
const ShotWay = vm.runInThisContext('(function (PromptDraft, Taici) {' + fs.readFileSync(file, 'utf8') + '\n;return ShotWay; })', { filename: file })(PromptDraft, Taici);   // 网页里它是顶层的 const，用页面引的 PromptDraft、Taici
const Z = PromptDraft.Zoned;
const BOM = String.fromCharCode(0xFEFF);

const HEAD = ['【生成目标】', '服务员在门口喊号，镜头走进店里，停在两位女生的桌前。', '', '【参考素材职责】', '@图片1是门口的场景，@图片2是一楼过道。', '', '【事件脚本】'];
const Z1 = ['机位/景别/角度：街上正对门口，全景，略低机位。', '小节一', '动作/表情：服务员站在门边抬头喊号。', '台词：服务员：{B86号，B86号}', '切点：第二声喊完就切。'];
const Z2 = ['机位/景别/角度：一楼过道，站姿第一视角。', '小节一', '动作/表情：往前走到品牌墙卡座，两位女生抬眼。', '台词：无', '切点：正要坐下时切。'];
const M1 = ['街上正对门口略低机位全景，服务员站在门边抬头喊{B86号，B86号}，第二声喊完就切。'];
const M2 = ['切到一楼过道，站姿第一视角往前走到品牌墙卡座，两位女生抬眼，正要坐下时切。'];
const TAIL = ['声音包括街上的人声、店里的谈笑，无背景音乐。', '', '【保持一致】', '门店布局和两位女生的座次不变。'];
/* 一份分区写的提示词（BOM、CRLF 都带上：换过去要照留） */
const zonedText = () => BOM + [...HEAD, '镜头1：', ...Z1, '', '镜头2：', ...Z2, ...TAIL].join('\r\n');
const sideOf = (text, more = {}) => ({ 说明: '写稿页的过程文件', 写法: '分镜', 写法范围: '分镜', 分镜稿: text.replace(/^\uFEFF/, ''), 自由稿: '人写的一段', 手写: true, 挂图: { '@图片1': '资产/场景/门口.png' },
  镜头信息: [{ id: 'shot-a', no: '1', 作用: '', 关键词: {}, 原编号: '', 标题: '门口喊号', 另一种: M1, 另一种据: Z.key(Z1) },
    { id: 'shot-b', no: '2', 作用: '', 关键词: {}, 原编号: '', 标题: '转到桌前', 另一种: M2, 另一种据: Z.key(Z2) }], 镜头写法: '分区', ...more });
const cut = (t, a, b) => t.slice(0, t.indexOf(a)) + '…' + t.slice(t.indexOf(b));   // 事件脚本以外的字

test('分区换合并：只换事件脚本里的镜头，别的字、BOM、换行都照留；写稿资料跟着换', () => {
  const raw = zonedText(), side = sideOf(raw), st = ShotWay.of(raw, side);
  assert.deepEqual({ cur: st.cur, to: st.to, ok: st.ok, lack: st.lack, stale: st.stale }, { cur: '分区', to: '合并', ok: true, lack: [], stale: [] });
  assert.ok(st.text.startsWith(BOM) && !/[^\r]\n/.test(st.text), '开头的 BOM、CRLF 照留');
  const lines = st.text.replace(/^\uFEFF/, '').split('\r\n');
  const at = lines.indexOf('【事件脚本】');
  assert.deepEqual(lines.slice(at + 1, at + 4), ['镜头1：' + M1[0], '镜头2：' + M2[0], TAIL[0]], '一镜一行，「声音包括」那一行还跟在最后一镜后面');
  assert.ok(!st.text.includes('小节一'));
  assert.equal(cut(st.text, '【事件脚本】', '声音包括'), cut(raw, '【事件脚本】', '声音包括'), '生成目标、素材、保持一致一个字不动');
  assert.deepEqual(Object.keys(st.patch).sort(), ['分镜稿', '镜头信息', '镜头写法'].sort(), '挂图、自由稿这些不碰');
  assert.equal(st.patch.镜头写法, '合并');
  assert.equal(st.patch.分镜稿, st.text.replace(/^\uFEFF/, ''), '写稿页照分镜稿摆：和提示词一样（不带 BOM）');
  const [a, b] = st.patch.镜头信息;
  assert.deepEqual({ id: a.id, 标题: a.标题, 另一种: a.另一种, 另一种据: a.另一种据 }, { id: 'shot-a', 标题: '门口喊号', 另一种: Z1, 另一种据: Z.key(M1) }, '原来的分区存成另一种，「据」照换上的合并');
  assert.deepEqual(b.另一种, Z2);
  assert.equal(side.镜头信息[0].另一种, M1, '传进来的写稿资料不改');
});

test('换过去再换回来：镜头字和写稿资料都回到原样；来回换几回都一样', () => {
  const raw = zonedText(), side = sideOf(raw), go = ShotWay.of(raw, side), side1 = { ...side, ...go.patch };
  const back = ShotWay.of(go.text, side1);
  assert.deepEqual({ cur: back.cur, to: back.to, ok: back.ok }, { cur: '合并', to: '分区', ok: true });
  assert.deepEqual(PromptDraft.parse(back.text).shots.map(s => s.lines), [Z1, Z2]);
  assert.ok(PromptDraft.parse(back.text).shots.every(s => Z.isZoned(s.lines)));
  const side2 = { ...side1, ...back.patch };
  assert.deepEqual(side2.镜头信息.map(m => [m.另一种, m.另一种据]), side.镜头信息.map(m => [m.另一种, m.另一种据]));
  assert.equal(side2.镜头写法, '分区');
  assert.equal(ShotWay.of(back.text, side2).text, go.text, '再换一回和头一回一字不差');
});

test('另一种缺了、旧了、写法不对：不能换，写明哪几镜、去写稿页点哪个', () => {
  const raw = zonedText();
  const lack = ShotWay.of(raw, sideOf(raw, { 镜头信息: [sideOf(raw).镜头信息[0], { id: 'shot-b', no: '2', 标题: '转到桌前' }] }));
  assert.deepEqual({ ok: lack.ok, lack: lack.lack, stale: lack.stale, text: lack.text, patch: lack.patch }, { ok: false, lack: ['2'], stale: [], text: '', patch: null });
  assert.equal(ShotWay.label(lack, '合并'), '合并（还没写，不能选）');
  assert.equal(ShotWay.label(lack, '分区'), '分区（提示词里现在是这种）');
  assert.match(ShotWay.say(lack, '分区'), /镜头2 还没有合并的.*「照分区写一份合并」/);
  const edited = raw.replace('抬头喊号', '抬头大声喊号');   // 分区那一镜后来改过：合并的旧了
  const stale = ShotWay.of(edited, sideOf(edited));
  assert.deepEqual({ ok: stale.ok, lack: stale.lack, stale: stale.stale }, { ok: false, lack: [], stale: ['1'] });
  assert.equal(ShotWay.label(stale, '合并'), '合并（旧了，不能选）');
  assert.match(ShotWay.say(stale, '分区'), /镜头1 的合并旧了（分区后来改过）.*「照分区重写合并」/);
  const both = ShotWay.of(edited, sideOf(edited, { 镜头信息: [sideOf(raw).镜头信息[0]] }));
  assert.deepEqual({ lack: both.lack, stale: both.stale, btn: ShotWay.fixBtn(both) }, { lack: ['2'], stale: ['1'], btn: '「照分区重写合并」' }, '又缺又旧：写稿页那个按钮叫「重写」');
  const same = ShotWay.of(raw, sideOf(raw, { 镜头信息: sideOf(raw).镜头信息.map((m, i) => ({ ...m, 另一种: [Z1, Z2][i] })) }));   // 存的另一种也是分区：不算有
  assert.deepEqual(same.lack, ['1', '2']);
});

test('认现在是哪种：照镜头真写成的样子，不照「镜头写法」；合并的稿另一种是分区', () => {
  const merged = [...HEAD, '镜头1：' + M1[0], '镜头2：' + M2[0], ...TAIL].join('\n');
  const side = { 写法: '分镜', 分镜稿: merged, 镜头写法: '分区', 镜头信息: [{ no: '1', 另一种: Z1, 另一种据: Z.key(M1) }, { no: '2', 另一种: Z2, 另一种据: Z.key(M2) }] };
  const st = ShotWay.of(merged, side);
  assert.deepEqual({ cur: st.cur, to: st.to, ok: st.ok }, { cur: '合并', to: '分区', ok: true });
  assert.ok(!st.text.includes('\r') && !st.text.startsWith(BOM), '原来 LF、没 BOM 的照旧');
  assert.deepEqual(PromptDraft.parse(st.text).shots.map(s => s.lines), [Z1, Z2]);
  assert.match(ShotWay.say(st, '分区'), /先把这一条整条换成分区/); assert.doesNotMatch(ShotWay.say(st, '分区'), /历史记录/);   // 没出片的稿不留历史记录（12-08）
  assert.match(ShotWay.say(st, '合并'), /照提示词里现在的合并出.*要出分区，在这里换/);
  const noDraft = ShotWay.of(merged, { 镜头信息: side.镜头信息 });   // 写稿资料没有分镜稿（AI 写的老一点的）：不添这一样
  assert.ok(noDraft.ok && !('分镜稿' in noDraft.patch));
});

test('没有两种的稿不摆这一格：自由模式、老的六区稿、还没镜头的、读不到字的', () => {
  const raw = zonedText();
  assert.equal(ShotWay.of(raw, sideOf(raw, { 写法: '自由' })), null);
  assert.equal(ShotWay.of('本段事件：门口喊号\n\n分镜\n镜头 01｜门口\n服务员喊号。\n\n保持一致：门店不变\n', {}), null);
  assert.equal(ShotWay.of(['【生成目标】', '门口喊号', '', '【事件脚本】', ''].join('\n'), {}), null);
  assert.equal(ShotWay.of(undefined, {}), null);
  const none = ShotWay.of(raw, null);   // 写稿资料读不到：照字认得出是分区，合并的都缺
  assert.deepEqual({ cur: none.cur, ok: none.ok, lack: none.lack }, { cur: '分区', ok: false, lack: ['1', '2'] });
});

/* 提示词那一行的写法标签（11-30 晚他要）：照字认；写稿资料记着分镜、字里却没有镜头的（点进去是空的）标出来 */
const singText = () => [...HEAD, '节奏：', '开头轻，越唱越投入。', '镜头原则：', ...Taici.numbered('唱歌'), '轴线：镜头在桌子对面这一侧。', '唱词：', '01 服务员（轻轻地唱）：{啦啦啦}', ...TAIL].join('\n');
const oldText = () => ['一、基础设定', '', '核心氛围：门口喊号。', '', '四、唱段', '', '服务员唱：{啦啦啦}'].join('\n');
const tagOf = (raw, side) => { const w = ShotWay.tag(raw, side); return w && [w.t, w.bad]; };
test('写法标签：分区、合并、台词写法、自由模式、还没写镜头、老格式，各认各的', () => {
  const zoned = zonedText(), merged = [...HEAD, '镜头1：' + M1[0], '镜头2：' + M2[0], ...TAIL].join('\n');
  assert.deepEqual(tagOf(zoned, sideOf(zoned)), ['分区写法', false]);
  assert.deepEqual(tagOf(zoned, sideOf(zoned, { 镜头写法: '合并' })), ['分区写法', false], '照字认，不照「镜头写法」');
  assert.deepEqual(tagOf(merged, null), ['合并写法', false], 'AI 写的、没有写稿资料的也认');
  assert.deepEqual(tagOf(singText(), { 写法: '台词', 台词: '唱歌' }), ['台词写法·唱歌', false]);
  assert.deepEqual(tagOf(singText().replace('唱词：', '台词：'), null), ['台词写法·对话', false]);
  assert.deepEqual(tagOf(zoned, sideOf(zoned, { 写法: '自由' })), ['自由模式', false]);
  assert.deepEqual(tagOf(['【生成目标】', '门口喊号', '', '【事件脚本】', ''].join('\n'), { 写法: '分镜' }), ['分镜·还没写镜头', false], '新建的分镜稿');
  assert.deepEqual(tagOf(oldText(), { 写法: '自由' }), ['老格式', false], '整篇写的老稿，写稿页整页摆');
  assert.deepEqual(tagOf('本段事件：门口喊号\n\n分镜\n镜头 01｜门口\n服务员喊号。\n\n保持一致：门店不变\n', null), ['老格式', false]);
  assert.equal(ShotWay.tag(undefined, {}), null);
  assert.match(ShotWay.tag(singText(), null).tip, /唱词.*唱段录音/);
});
test('写法标签：写稿资料记着分镜、字里没有镜头的标红（点进去是空的）', () => {
  for (const raw of [oldText(), singText()]) {
    const w = ShotWay.tag(raw, { 写法: '分镜', 写法范围: '分镜', 分镜稿: raw });
    assert.equal(w.bad, true);
    assert.match(w.tip, /点进去会是空的/);
  }
  assert.equal(ShotWay.tag(singText(), { 写法: '分镜' }).t, '台词写法·唱歌', '标签照字认');
});

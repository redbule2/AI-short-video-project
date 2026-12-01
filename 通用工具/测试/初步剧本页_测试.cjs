'use strict';
// node --test 通用工具/测试/初步剧本页_测试.cjs
// 写初步剧本的那一页（公用/写稿自由稿.js，2026-11-26）：认哪份稿、人物小牌子上摆谁、字数怎么数。只在内存里跑，不开页面。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Core = require('../公用/核心.js');

const src = fs.readFileSync(path.join(__dirname, '..', '公用', '写稿自由稿.js'), 'utf8');
function load(more = {}) {   // 页面里的几样全局：STEM（打开的是哪一份）、FLOW_ALL（流水线.json，全片人物表在里面）
  const ctx = { window: {}, Core, ...more };
  vm.runInNewContext(src, ctx);
  return ctx.window.FreeDraft;
}

test('认哪份稿：初步剧本.txt、老段的 自由稿.txt 是；视频提示词不是', () => {
  assert.equal(load({ STEM: '初步剧本' }).is(), true);
  assert.equal(load({ STEM: '自由稿' }).is(), true);
  for (const s of ['1-2', '视频提示词', '初步剧本_写稿']) assert.equal(load({ STEM: s }).is(), false, s);
  assert.equal(load().is(), false, '还没打开稿');
});

test('人物小牌子：这份稿里说过话的在前（说得多的更前），再接全片人物表；重名只摆一个', () => {
  const FD = load({ STEM: '初步剧本', FLOW_ALL: { 人物: [{ 名: '小磊' }, { 名: '老周' }, { 名: '' }, null] } });
  const text = '面馆门口，傍晚。\n老周：“饿了吧？”\n小男孩：“嗯。”\n　老周：“吃吧，不要钱。”\n地点：面馆\n旁边有人说：好香';
  assert.deepEqual(Array.from(FD.names(text)), ['老周', '小男孩', '小磊']);
  assert.deepEqual(Array.from(FD.names('')), ['小磊', '老周'], '还没写：只摆人物表里的');
  assert.deepEqual(Array.from(load({ STEM: '初步剧本' }).names('甲：“走”')), ['甲'], '没读到人物表也照样摆');
});

test('人物小牌子最多十个', () => {
  const text = Array.from({ length: 14 }, (_, i) => '人' + i + '：“话”').join('\n');
  assert.equal(load({ STEM: '初步剧本' }).names(text).length, 10);
});

test('字数：空格、换行不算', () => {
  const FD = load({ STEM: '初步剧本' });
  assert.equal(FD.countOf('老周：“吃吧。”\n\n  小男孩　埋头吃。\t'), 15);   // 老周：“吃吧。” 8 个，小男孩埋头吃。 7 个
  assert.equal(FD.countOf(''), 0);
});

test('空稿的提示：照这一页写的，告诉人写什么，不提「提示词」', () => {
  const { HINT } = load({ STEM: '初步剧本' });
  assert.ok(HINT.includes('想到哪写到哪') && HINT.includes('在哪、谁、做什么、说什么'));
  assert.ok(!/提示词/.test(HINT));
});

/* ---------- 11-26 夜「再改五处」：说话的人带底色、Tab 起台词、回车跳出引号、换中文标点 ---------- */
const plain = x => JSON.parse(JSON.stringify(x));   // vm 里出来的东西换成这边的，才好比

test('说话的人照头一回开口的先后排；名字的底色跟着人走，写多写少不换', () => {
  const FD = load({ STEM: '初步剧本' });
  const text = '面馆门口。\n老周：“饿了吧？”\n小男孩：“嗯。”\n老周：“吃吧。”\n小男孩：“谢谢。”\n小男孩：“真香。”\n他说：好';
  assert.deepEqual(plain(FD.speakers(text)), ['老周', '小男孩']);
  assert.deepEqual(Array.from(FD.names(text)), ['小男孩', '老周'], '牌子照说得多的排，和颜色不是一回事');
  const a = text.indexOf('老周'), b = text.indexOf('小男孩');
  assert.deepEqual(plain(FD.marks(text)).slice(0, 2), [{ s: a, e: a + 2, c: 'm-who pf-w0' }, { s: b, e: b + 3, c: 'm-who pf-w1' }]);
  assert.equal(FD.marks(text).length, 5, '「他说：好」没带引号，不算台词');
  assert.equal(FD.marks('　老周：“走”')[0].s, 1, '行头有空格：只标名字');
  const six = ['甲', '乙', '丙', '丁', '戊', '己'].map(n => n + '：“话”').join('\n');
  assert.deepEqual(plain(FD.marks(six)).map(m => m.c.slice(-1)), ['0', '1', '2', '3', '4', '0'], '颜色五种，第六个人轮回第一种');
});

test('空行按 Tab 先给谁：两个人来回说，先轮到上上句那个；只看这一行以前的', () => {
  const FD = load({ STEM: '初步剧本', FLOW_ALL: { 人物: [{ 名: '小磊' }] } });
  const two = '甲：“一”\n乙：“二”\n';
  assert.deepEqual(plain(FD.tabNames(two, two.length)), ['甲', '乙', '小磊']);
  const one = '甲：“一”\n甲：“二”\n';
  assert.deepEqual(plain(FD.tabNames(one, one.length)), ['甲', '小磊'], '一个人连着说：还是他');
  assert.deepEqual(plain(FD.tabNames('', 0)), ['小磊'], '还没人说话：全片人物表里的');
  assert.deepEqual(plain(FD.tabNames('甲：“一”\n\n乙：“二”', 6)), ['甲', '乙', '小磊'], '后面才开口的排在后面');
});

test('Tab：空行起一句台词，再按换人；有字的行、选着字不动', () => {
  const FD = load({ STEM: '初步剧本' });
  const v = '甲：“一”\n乙：“二”\n', n = v.length;
  assert.deepEqual(plain(FD.tabEdit(v, n, n, false)), { s: n, e: n, text: '甲：“”', caret: n + 3 });
  const w = v + '甲：“”', at = n + 3;   // 光标在两个引号中间
  assert.deepEqual(plain(FD.stubAt(w, at)), { s: n, e: n + 4, name: '甲' });
  assert.equal(FD.stubAt(w, at + 1), null, '光标不在引号中间');
  assert.deepEqual(plain(FD.tabEdit(w, at, at, false)), { s: n, e: n + 4, text: '乙：“”', caret: n + 3 });
  assert.deepEqual(plain(FD.tabEdit(w, at, at, true)), { s: n, e: n + 4, text: '乙：“”', caret: n + 3 }, '只有两个人：往回也是另一个');
  assert.equal(FD.tabEdit(v, 2, 2, false), null, '这一行有字');
  assert.equal(FD.tabEdit(v, 0, 3, false), null, '选着字');
  assert.deepEqual(plain(FD.tabEdit('', 0, 0, false)), { s: 0, e: 0, text: '“”', caret: 1 }, '还没有人：只放一对引号');
  assert.equal(FD.tabEdit('甲：“”', 3, 3, false), null, '只有一个人：没得换');
  const sp = '甲：“一”\n　　';
  assert.deepEqual(plain(FD.tabEdit(sp, sp.length, sp.length, false)), { s: 6, e: 8, text: '甲：“”', caret: 9 }, '只有空格的行也算空行');
});

test('回车：引号里写完，落到引号后面另起一行，不把后引号劈到下一行', () => {
  const FD = load({ STEM: '初步剧本' });
  const v = '甲：“下一位”', at = v.length - 1;
  assert.deepEqual(plain(FD.enterEdit(v, at, at)), { s: at + 1, e: at + 1, text: '\n', caret: at + 2 });
  assert.equal(FD.enterEdit(v, 4, 4), null, '不在后引号前面：照平常换行');
  assert.equal(FD.enterEdit('他说：“好”就走了', 5, 5), null, '引号后面还有字');
  assert.equal(FD.enterEdit('”', 0, 0), null, '前面没有开着的引号');
  assert.deepEqual(plain(FD.enterEdit('他说："好"', 5, 5)), { s: 6, e: 6, text: '\n', caret: 7 }, '英文引号也认');
  assert.deepEqual(plain(FD.enterEdit('他说：「好」', 5, 5)), { s: 6, e: 6, text: '\n', caret: 7 });
  assert.deepEqual(plain(FD.enterEdit('甲：“”', 3, 3)), { s: 0, e: 4, text: '', caret: 0 }, '一个字没写：这一句不要了');
  assert.equal(FD.enterEdit(v, 2, at), null, '选着字');
});

test('退格：没写字的台词整句删；一对空引号一起删', () => {
  const FD = load({ STEM: '初步剧本' });
  assert.deepEqual(plain(FD.backEdit('甲：“”', 3, 3)), { s: 0, e: 4, text: '', caret: 0 });
  assert.deepEqual(plain(FD.backEdit('他小声说：“”然后走了', 6, 6)), { s: 5, e: 7, text: '', caret: 5 });
  assert.equal(FD.backEdit('甲：“好”', 4, 4), null, '引号里有字：照平常删');
});

test('自己打了后引号：配好的那个不多出来', () => {
  const FD = load({ STEM: '初步剧本' });
  assert.deepEqual(plain(FD.overEdit('甲：“好””', 5)), { s: 5, e: 6, text: '', caret: 5 });
  assert.deepEqual(plain(FD.overEdit('甲：“好"”', 5)), { s: 4, e: 6, text: '”', caret: 5 }, '打的是英文引号：并成中文的那一个');
  assert.equal(FD.overEdit('甲：“好”', 5), null, '后面没有多的');
  assert.equal(FD.overEdit('甲：好””', 4), null, '前面没有开着的引号：不动');
});

test('换中文标点：只动中文句子里的英文标点，换过一遍就没得换了', () => {
  const FD = load({ STEM: '初步剧本' });
  const t = s => plain(FD.tidy(s));
  assert.deepEqual(t('我是学BB机维修.....”话没说完'), { text: '我是学BB机维修……”话没说完', n: 1 });
  assert.deepEqual(t('（港台腔）："你的专业不适合"，童磊起身'), { text: '（港台腔）：“你的专业不适合”，童磊起身', n: 1 });
  assert.deepEqual(t('街上人来人往,突然一阵铃声'), { text: '街上人来人往，突然一阵铃声', n: 1 });
  assert.deepEqual(t('他问:真的吗?(小声)好!!'), { text: '他问：真的吗？（小声）好！！', n: 5 });
  assert.deepEqual(t('他说：“好"就走'), { text: '他说：“好”就走', n: 1 }, '前面是中文引号、后面收的是英文引号');
  for (const keep of ['12:30 开门，3,000 块', 'Hello, world! (ok)', '他说"好', '看 http://a.com/x?y=1 这个', '已经……好了“对”', '']) assert.deepEqual(t(keep), { text: keep, n: 0 }, keep);
  const draft = '刚说了一句：“你好，我是学BB机维修.....”话没有说完（港台腔）："你的专业不适合"，离开\n“呃......”还BB机维修专业...”\n人来人往,突然一阵铃声响起\nOK, fine.';
  const once = FD.tidy(draft);
  assert.equal(once.n, 5);
  assert.equal(once.text.split('\n')[3], 'OK, fine.', '整行英文不动');
  assert.equal(FD.tidy(once.text).n, 0);
});

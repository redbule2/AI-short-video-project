'use strict';
/* 公用/资产改过.js 的测试：node 通用工具/测试/资产改过_测试.cjs
   资产改了（11-17）：提示词写好以后资产又改了，标出改了哪几样；一键照新资产改：写一份批注交给 AI，都对得上 AI 回 [] */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const A = require('../公用/资产改过.js');
const Core = require('../公用/核心.js');

const times = { '提示词/全局资产/道具/竹棍_提示词.txt': 5000, '资产/人物和道具/洪七公.png': 3000, '资产/场景/破庙.png': 1000, '提示词/全局资产/场景/破庙_场景描述.md': 7000, '资产/关键帧/第1段/镜头1_首帧.png': 9000 };
const time = f => times[f] || 0;

test('资产格子：只用文字的看文字描写，有图的看图，场景图另看场景描述（记号还叫 GEO底稿）；关键帧、AI 另外列的不算', () => {
  const items = [
    { 类别: '道具', 名称: '竹棍', own: true, 只字: true },
    { 类别: '人物', 名称: '洪七公', own: true, at: '资产/人物和道具/洪七公.png' },
    { 类别: '场景图', 名称: '破庙', own: true, at: '资产/场景/破庙.png' },
    { 类别: '关键帧', 名称: '镜头1_首帧', own: true, at: '资产/关键帧/第1段/镜头1_首帧.png' },
    { 类别: '道具', 名称: '烤鸡', own: false, at: '资产/人物和道具/洪七公.png' },
    { 类别: '道具', 名称: '砂锅', own: true, 只字: true },   // 还没写文字描写
  ];
  const look = it => it.名称 === '竹棍' ? { cat: '道具', name: '竹棍', txtOnly: true, txt: '提示词/全局资产/道具/竹棍_提示词.txt', hasTxt: true }
    : it.名称 === '砂锅' ? { cat: '道具', name: '砂锅', txtOnly: true, txt: '提示词/全局资产/道具/砂锅_提示词.txt', hasTxt: false }
      : it.名称 === '破庙' ? { cat: '场景', name: '破庙', txtOnly: false, geo: '提示词/全局资产/场景/破庙_场景描述.md', hasGeo: true } : null;
  const got = A.editsOf(items, look, time).map(p => p.类别 + '/' + p.名称 + '/' + p.改了 + '/' + p.时间);
  assert.deepEqual(got, ['道具/竹棍/文字描写/5000', '人物/洪七公/图/3000', '场景/破庙/图/1000', '场景/破庙/GEO底稿/7000']);
  assert.deepEqual(A.editsOf(null, look, time), []);
});

test('那一行：描写改了带上新描写；后来又动过（图、音色）另算一样', () => {
  const got = A.rowEdits([{ 类别: '人物', 名称: '洪七公', 改: 8000, 描写改: 2000, 描写: ' 老乞丐 ' }, { 类别: '道具', 名称: '竹棍', 改: 4000, 描写改: 4000, 描写: '青竹棍' }, { 类别: '人物', 名称: '张三丰' }, null]);
  assert.deepEqual(got, [
    { 类别: '人物', 名称: '洪七公', 改了: '描写', 时间: 2000, 字: '老乞丐' },
    { 类别: '人物', 名称: '洪七公', 改了: '图或音色', 时间: 8000 },
    { 类别: '道具', 名称: '竹棍', 改了: '描写', 时间: 4000, 字: '青竹棍' },
  ]);
});

test('since 以后改的：差不到一秒不算，同一样只留最后一回，按先后排', () => {
  const parts = [{ 类别: '道具', 名称: '竹棍', 改了: '文字描写', 时间: 5000 }, { 类别: '道具', 名称: '竹棍', 改了: '文字描写', 时间: 9000 },
    { 类别: '人物', 名称: '洪七公', 改了: '图', 时间: 3500 }, { 类别: '人物', 名称: '童大圣', 改了: '图', 时间: 3000 }, { 类别: '', 名称: '', 改了: '出场', 时间: 6000 }];
  assert.deepEqual(A.after(parts, 2400).map(p => p.名称 + p.时间), ['洪七公3500', '6000', '竹棍9000']);
  assert.deepEqual(A.after(parts, 9000), []);
});

test('一句话说改了哪几样；多了只列前几个', () => {
  const ls = [{ 类别: '道具', 名称: '竹棍', 改了: '文字描写' }, { 类别: '人物', 名称: '洪七公', 改了: '文字描写' }, { 类别: '场景', 名称: '破庙', 改了: 'GEO底稿' }, { 类别: '', 名称: '', 改了: '出场' }];
  assert.equal(A.say(ls), '竹棍、洪七公的文字描写；破庙的场景描述；换了出场的');
  const many = Array.from({ length: 9 }, (_, i) => ({ 类别: '道具', 名称: '物' + i, 改了: '文字描写' }));
  assert.equal(A.say(many, 3), '物0、物1、物2等 9 样的文字描写');
  assert.equal(A.say([]), '');
});

test('照新资产改的批注：MARK 开头，一样一段（缩进，底稿里的 ## 不会被当成段头）；没有字的那一样不写', () => {
  const list = [{ 类别: '道具', 名称: '竹棍', 改了: '文字描写', 字: '一根四尺来长的青竹棍。' }, { 类别: '场景', 名称: '破庙', 改了: 'GEO底稿', 字: '## 1｜空间\n门朝南' },
    { 类别: '人物', 名称: '洪七公', 改了: '图' }, { 类别: '人物', 名称: '童大圣', 改了: '描写', 字: '' }];
  const md = A.noteMd(Core, { title: '第1段 提示词 1-7', file: '项目/测试/提示词/第1段/1-7.txt', list, old: '' });
  assert.ok(md.startsWith('# 批注｜第1段 提示词 1-7\n\n文件：项目/测试/提示词/第1段/1-7.txt'));
  assert.ok(md.includes('## 整体\n批注：' + A.MARK));
  assert.ok(md.includes('1. 道具「竹棍」的文字描写（现在的）：\n  一根四尺来长的青竹棍。'));
  assert.ok(md.includes('2. 场景「破庙」的场景描述（现在的）：\n  ## 1｜空间\n  门朝南'));
  assert.ok(!md.includes('洪七公') && !md.includes('童大圣'));   // 页面没给「字」（图在哪、新描写）的不写
  assert.ok(!md.includes('换过的图') && !md.includes('换了出场的') && !md.includes('挂图照 sd25-pe'));   // 没有这几种，就不说怎么对
  assert.ok(md.includes('都对得上，就回一个空列表 []') && md.includes('已经挂的 @图片、@视频、@音频，编号和文件不动'));
  assert.ok(md.includes('不写他、她') && md.includes('只改写它样子的那一行（挂了图的在素材句里，没挂图的在【主体与关系】里）') && !md.includes('各镜头写成一样'));   // 11-17 第二版：长相不抄进镜头、写名字
  const back = Core.parseNotes(md);
  assert.equal(back.items.length, 0);
  assert.ok(back.general.includes('门朝南'));
  assert.equal(A.isAuto(md), true); assert.equal(A.onlyAuto(md), true);
});

test('原来有人写的批注：逐条、整体都留着；原来这里写过的整体换成新的', () => {
  const mine = Core.notesToMd({ title: 't', file: 'f', general: '整体再紧凑点', items: [{ where: '分镜', text: '镜头1：甲递书。', n: 1, note: '改成双手递' }] });
  const list = [{ 类别: '道具', 名称: '竹棍', 改了: '文字描写', 字: '新竹棍' }];
  const md = A.noteMd(Core, { title: 't', file: 'f', list, old: mine });
  const back = Core.parseNotes(md);
  assert.deepEqual(back.items.map(x => [x.where, x.text, x.note]), [['分镜', '镜头1：甲递书。', '改成双手递']]);
  assert.ok(back.general.startsWith(A.MARK) && back.general.endsWith('整体再紧凑点'));
  assert.equal(A.onlyAuto(md), false);   // 有人写的逐条：AI 回 [] 不能当都对得上
  const again = A.noteMd(Core, { title: 't', file: 'f', list: [{ 类别: '道具', 名称: '竹棍', 改了: '文字描写', 字: '更新的竹棍' }], old: A.noteMd(Core, { title: 't', file: 'f', list, old: '' }) });
  assert.equal(again.split(A.MARK).length, 2);   // 只有一段
  assert.ok(again.includes('更新的竹棍') && !again.includes('  新竹棍'));
  assert.equal(A.isAuto(mine), false); assert.equal(A.onlyAuto(''), false);
});

/* 11-17 晚他问「资产改了，怎么没有按钮更新提示词」：换图、换音色、换出场的也写进批注，交给 AI 对 */
const full = f => '项目/测试/' + f;
test('现在出场的：一类一行；有图写路径，只用文字的写文字描写在哪，文字写的场景照抄那一句；关键帧、AI 另外列的不算', () => {
  const items = [
    { 类别: '人物', 名称: '我军士兵', own: true, at: '资产/人物和道具/我军士兵.png' },
    { 类别: '人物', 名称: '炮手', own: true, at: '', 状态: '', 只字: true },
    { 类别: '人物', 名称: '驾驶员', own: true, at: '', 状态: '', 只字: true },
    { 类别: '道具', 名称: '大砍刀', sub: '出鞘', own: true, at: '资产/人物和道具/大砍刀_出鞘.png' },
    { 类别: '道具', 名称: '重机枪', own: true, at: '', 状态: '还没有图' },
    { 类别: '场景图', 名称: '镜头1_空镜', sub: '这一段的', own: true, at: '资产/关键帧/第3-4段/镜头1_空镜.png' },   // 这一段的图：sub 不带
    { 类别: '场景文字', 名称: '江边', own: true, at: '', 文字: '江边码头，傍晚' },
    { 类别: '关键帧', 名称: '镜头1_首帧', own: true, at: '资产/关键帧/第3-4段/镜头1_首帧.png' },
    { 类别: '道具', 名称: '烤鸡', own: false, at: '资产/人物和道具/烤鸡.png' },
    null,
  ];
  const look = it => it.名称 === '炮手' ? { txtOnly: true, hasTxt: true, txt: '提示词/全局资产/人物/炮手_提示词.txt' } : it.名称 === '驾驶员' ? { txtOnly: true, hasTxt: false, txt: 'x' } : null;
  assert.equal(A.castText(items, look, full), [
    '人物：我军士兵（图 项目/测试/资产/人物和道具/我军士兵.png）、炮手（只用文字，文字描写 项目/测试/提示词/全局资产/人物/炮手_提示词.txt）、驾驶员（只用文字，还没写文字描写）',
    '道具：大砍刀·出鞘（图 项目/测试/资产/人物和道具/大砍刀_出鞘.png）、重机枪（还没有图）',
    '场景：镜头1_空镜（图 项目/测试/资产/关键帧/第3-4段/镜头1_空镜.png）、江边（文字写的：江边码头，傍晚）'].join('\n'));
  assert.equal(A.castText([], null, full), '');
});

test('那一行现在的图和音色：几张图都列；音色写成空是不用；没有音色这一项就不写', () => {
  assert.equal(A.rowText({ 资产: ['资产/人物和道具/甲.png', '', '资产/人物和道具/甲_老年.png'], 音色: '资产/人物和道具/甲_音色.wav' }, full),
    '图：项目/测试/资产/人物和道具/甲.png、项目/测试/资产/人物和道具/甲_老年.png\n音色：项目/测试/资产/人物和道具/甲_音色.wav');
  assert.equal(A.rowText({ 资产: [], 音色: '' }, full), '图：没有\n音色：不用');
  assert.equal(A.rowText({ 资产: ['a.png'] }), '图：a.png');
  assert.equal(A.rowText(null), '图：没有');
});

test('换图、换音色、换出场的也写进批注：先打开新图看，只对这一条写到的；都对得上照旧回 []', () => {
  const list = [{ 类别: '场景', 名称: '镜头1_空镜', 改了: '图', 字: '项目/测试/资产/关键帧/第3-4段/镜头1_空镜.png' },
    { 类别: '人物', 名称: '我军士兵', 改了: '图或音色', 字: '图：项目/测试/资产/人物和道具/我军士兵.png' },
    { 类别: '', 名称: '', 改了: '出场', 字: '人物：我军士兵（图 …）\n道具：榴弹炮（图 …）' }];
  const md = A.noteMd(Core, { title: 't', file: 'f', list, old: '' });
  assert.ok(md.includes('1. 场景「镜头1_空镜」的图（换过了，打开看现在这张）：\n  项目/测试/资产/关键帧/第3-4段/镜头1_空镜.png'));
  assert.ok(md.includes('2. 人物「我军士兵」那一行的图或音色（换过了，现在的）：\n  图：项目/测试/资产/人物和道具/我军士兵.png'));
  assert.ok(md.includes('3. 这一场出场的（换过了，现在的）：\n  人物：我军士兵（图 …）\n  道具：榴弹炮（图 …）'));
  assert.ok(md.includes('- 换过的图：先打开下面写的那张图看') && md.includes('- 换了出场的：只看这一条已经写到的人物、道具、场景') && md.includes('这一条没写到的不加'));
  // 11-18：换了图，看得见它还没挂的照 sd25-pe 挂上、登记；挂图那句写清图里要照的东西（药膳鸡 2-3 砂锅只写外形，锅里出成空的）
  assert.ok(md.includes('- 挂图照 sd25-pe：这一条镜头里看得见它、还没挂它的图的，挂上，编号接着往后编，登记进【素材登记】') && md.includes('装着东西的写上里面的') && md.includes('已经挂了的，那一句没写全的补上'));
  const back = Core.parseNotes(md);
  assert.equal(back.items.length, 0);   // 缩进的几行不会被当成人写的逐条批注
  assert.ok(back.general.includes('道具：榴弹炮'));
  assert.equal(A.onlyAuto(md), true);   // AI 回 [] 时本机服务照旧只更新时间
  assert.equal(A.say(list), '镜头1_空镜的图；我军士兵的图或音色；换了出场的');
});

/* 2026-12-01 方案 A：单条提示词精准过滤（promptScope / matchEdit / forPrompt / matchItem / editSig） */
test('promptScope + forPrompt：只认这一条提示词实际用到的资产，无关角色、无关场景图、新增出场不误报；共享 GEO 命中变体场景', () => {
  const flow = {
    人物: [
      { 名: '宋远桥', 资产: ['资产/人物和道具/宋远桥.png'] },
      { 名: '莫声谷', 资产: ['资产/人物和道具/莫声谷.png'] },
      { 名: '张三丰', 资产: ['资产/人物和道具/张三丰.png'], 音色: '资产/人物和道具/张三丰_音色.wav' },
    ],
    道具: [{ 名: '长剑', 资产: ['资产/人物和道具/长剑.png'] }],
  };
  const seg = {
    人物: ['宋远桥', '莫声谷', '张三丰'],
    道具: ['长剑'],
    场景图: ['资产/场景/武当山脚集市.png', '资产/场景/武当山脚集市_人散后.png', '资产/场景/武当山脚集市_朝西反打.png'],
    场景文字: [],
    段落: [
      { 号: '1', 人物: ['张三丰'], 场景: ['武当山脚集市_人散后'] },
      { 号: '2', 人物: ['宋远桥'], 道具: ['长剑'], 场景: ['武当山脚集市_人散后'] },
      { 号: '5', 人物: ['莫声谷'], 道具: ['长剑'], 场景: ['武当山脚集市_朝西反打'] },
    ],
  };
  const refs14 = [
    { ref: '@图片1', name: '宋远桥', path: '资产/人物和道具/宋远桥.png' },
    { ref: '@图片2', name: '长剑', path: '资产/人物和道具/长剑.png' },
    { ref: '@图片3', name: '镜头1_首帧', path: '资产/关键帧/第2-1段/镜头1_首帧.png' },
    { ref: '@图片4', name: '武当山脚集市_人散后', path: '资产/场景/武当山脚集市_人散后.png' },
    { ref: '@音频1', name: '张三丰', path: '资产/人物和道具/张三丰_音色.wav' },
  ];
  const scope14 = A.promptScope({ name: '1-4_改2.txt', refs: refs14, shots: ['1', '2'], paras: seg.段落, flow, seg });
  assert.equal(scope14.known, true);
  assert.equal(scope14.castBroken, false, '只是新增朝西反打和莫声谷，1-4 用到的都在场，不算破坏出场');
  assert.equal(scope14.人物.has('莫声谷'), false);
  assert.equal(scope14.人物.has('宋远桥'), true);
  assert.equal(scope14.人物.has('张三丰'), true);

  const edits = [
    { 类别: '人物', 名称: '莫声谷', 改了: '图', 文件: '资产/人物和道具/莫声谷.png', 时间: 5000 },
    { 类别: '场景', 名称: '武当山脚集市', 改了: '图', 文件: '资产/场景/武当山脚集市.png', 时间: 5100 },
    { 类别: '场景', 名称: '武当山脚集市_朝西反打', 改了: '图', 文件: '资产/场景/武当山脚集市_朝西反打.png', 时间: 5200 },
    { 类别: '', 名称: '', 改了: '出场', 时间: 5300 },
    { 类别: '场景', 名称: '武当山脚集市', 改了: 'GEO底稿', 文件: '提示词/全局资产/场景/武当山脚集市_场景描述.md', 时间: 5400 },
    { 类别: '人物', 名称: '宋远桥', 改了: '描写', 字: '藏青道袍', 时间: 5500 },
  ];
  const hit14 = A.forPrompt(edits, scope14).map(e => e.名称 + ':' + e.改了);
  assert.deepEqual(hit14, ['武当山脚集市:GEO底稿', '宋远桥:描写']);

  // 移除 1-4 用到的宋远桥 → 出场变动命中
  const segDrop = { ...seg, 人物: ['莫声谷', '张三丰'] };
  const scopeDrop = A.promptScope({ name: '1-4_改2.txt', refs: refs14, shots: ['1', '2'], paras: seg.段落, flow, seg: segDrop });
  assert.equal(scopeDrop.castBroken, true);
  assert.equal(A.matchEdit({ 类别: '', 名称: '', 改了: '出场', 时间: 5300 }, scopeDrop), true);

  // 老提示词没挂图也没分镜出场：known=false，保守保留整场变动
  const legacy = A.promptScope({ name: '视频提示词.txt', refs: [], shots: null, paras: [], flow, seg });
  assert.equal(legacy.known, false);
  assert.equal(A.forPrompt(edits, legacy).length, edits.length);
  // 12-02：只挂了图、镜头表那几镜没标出场的（老段）也认不全：只用文字写的人物会漏，照整场算
  const untagged = A.promptScope({ refs: refs14, shots: ['1', '2'], paras: [{ 号: '1' }, { 号: '2' }], flow, seg });
  assert.equal(untagged.known, false);
  assert.equal(A.forPrompt(edits, untagged).length, edits.length);
  const noShots = A.promptScope({ refs: refs14, shots: null, paras: seg.段落, flow, seg });
  assert.equal(noShots.known, false, '名字认不出拍哪几镜的：照整场算');

  // matchItem：确认可用时间只看这条用到的图
  assert.equal(A.matchItem({ 类别: '场景图', 名称: '武当山脚集市_朝西反打', at: '资产/场景/武当山脚集市_朝西反打.png' }, scope14), false);
  assert.equal(A.matchItem({ 类别: '场景图', 名称: '武当山脚集市_人散后', at: '资产/场景/武当山脚集市_人散后.png' }, scope14), true);
  assert.equal(A.matchItem({ 类别: '关键帧', 名称: '镜头1_首帧', at: '资产/关键帧/第2-1段/镜头1_首帧.png' }, scope14), false);

  // editSig 去重指纹稳定
  const s1 = A.editSig(1000, [edits[5], edits[4]]);
  const s2 = A.editSig(1000, [edits[4], edits[5]]);
  const s3 = A.editSig(1000, [{ ...edits[4], 时间: 6000 }, edits[5]]);
  assert.equal(s1, s2);
  assert.notEqual(s1, s3);

  // 12-02：场景的地方名照 核心.js sceneStem 取（场景文字写整句，镜头表写地方名）；GEO、描写认同一地方的变体，别的地方不算
  const segTxt = { 人物: [], 道具: [], 场景图: [], 场景文字: ['破庙：一座残破的山神庙。'], 段落: [{ 号: '1', 场景: ['破庙'] }] };
  const sc = A.promptScope({ refs: [], shots: ['1'], paras: segTxt.段落, flow: {}, seg: segTxt, place: Core.sceneStem });
  assert.equal(sc.known, true);
  assert.equal(sc.castBroken, false);
  assert.equal(A.matchEdit({ 类别: '场景', 名称: '破庙', 改了: '文字描写', 时间: 1 }, sc), true);
  assert.equal(A.matchEdit({ 类别: '场景', 名称: '破庙_雨夜', 改了: 'GEO底稿', 时间: 1 }, sc), true);
  assert.equal(A.matchEdit({ 类别: '场景', 名称: '竹林', 改了: 'GEO底稿', 时间: 1 }, sc), false);
  assert.equal(A.matchEdit({ 类别: '场景', 名称: '破庙_雨夜', 改了: '图', 文件: '资产/场景/破庙_雨夜.png', 时间: 1 }, sc), false, '换的是变体的图：不是这一条挂的那张');
});

'use strict';
/* 公用/台词写法.js（11-30 他定：唱歌、对话专用的提示词写法）：认稿、读台词、查格式、骨架、整条秒数；写稿状态.js 原样读写；
   秒数.js 的「整条」；本机服务存写稿资料认「写法：台词」「台词：对话/唱歌」；annotate-live/taici.js 读 wav 长度 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const T = require('../公用/台词写法.js');
const PromptDraft = require('../公用/写稿状态.js');
const RefDuty = require('../公用/素材职责.js');
const Secs = require('../公用/秒数.js');
const { checkSide } = require('../../.agents/skills/annotate-live/draft-store.js');

const rules = k => T.RULES[k].map((r, i) => (i + 1) + '. ' + r);
const TALK = ['【生成目标】', '甲替骑手抱不平，乙只报账，甲越说越蔫。', '',
  '【参考素材职责】', '@图片1用于小饭馆的空间、陈设和光，不采用图中人物的长相和服装。', '',
  '【基础设定】', '影像风格：写实剧情短片。', '摄影：镜头跟着对白走。', '光色基调：午后，一道侧光。', '',
  '【主体与关系】', '店里只有甲、乙两个人，隔着方桌对坐。', '',
  '【事件脚本】', '节奏：', '甲快乙慢，01 到 03 句一句顶一句。', '镜头原则：', ...rules('对话'), '轴线：机位始终在两人连线靠墙的那一边。', '台词：',
  '01 甲（压着火，越说越响）：{凭什么，凭什么骑手八小时双休，我的外卖就要冷掉！}', '画面：甲挑起的面掉回盒里，他才开口。',
  '02 乙：{那你说怎么办？}', '03 乙（画外，一字一顿）：{一天八小时，一个月二十二天。}',
  '声音包括甲、乙两人的对白，无背景音乐，画面不显示字幕。', '',
  '【保持一致】', '保持甲亮乙暗的光。'].join('\r\n');
const SING = TALK.replace('台词：\r\n', '唱词：\r\n').replace(rules('对话').join('\r\n'), rules('唱歌').join('\r\n'));

test('认稿：事件脚本里有「台词：」或「唱词：」、没有「镜头N：」才算；分得出对话、唱歌', () => {
  assert.equal(T.is(TALK), true); assert.equal(T.kindOf(TALK), '对话');
  assert.equal(T.is(SING), true); assert.equal(T.kindOf(SING), '唱歌');
  assert.equal(T.is('\uFEFF' + TALK), true, '开头带 BOM 也认');
  assert.equal(T.is(TALK.replace('台词：\r\n', '台词：\r\n镜头1：甲开口。\r\n')), false, '写了镜头的不算');
  assert.equal(T.is('【生成目标】\r\n一碗面。\r\n\r\n【事件脚本】\r\n镜头1：远景。\r\n声音包括环境声。'), false);
  assert.equal(T.is('台词：\n01 甲：{你好}'), false, '没有【事件脚本】不算');
  assert.equal(T.is(TALK.replace('【事件脚本】', '【主体与关系2】')), false, '「台词：」不在事件脚本里不算');
});

test('读台词：编号、谁、怎么说、{} 里的原话；「画面：」记在上一句', () => {
  const xs = T.linesOf(TALK);
  assert.deepEqual(xs.map(x => [x.no, x.who, x.how, x.says.join('')]), [
    ['01', '甲', '压着火，越说越响', '凭什么，凭什么骑手八小时双休，我的外卖就要冷掉！'], ['02', '乙', '', '那你说怎么办？'], ['03', '乙', '画外，一字一顿', '一天八小时，一个月二十二天。']]);
  assert.deepEqual(xs[0].pic, ['甲挑起的面掉回盒里，他才开口。']); assert.deepEqual(xs[1].pic, []);
});

test('整条秒数：对话照 {} 里的字数每秒七个字（标点不算）；唱歌照录音长度，没给录音算不出', () => {
  assert.equal(T.count(TALK), 21 + 6 + 12);
  assert.equal(T.secs(TALK), 6, "39 个字，每秒七个");
  assert.equal(T.secs(SING, 19.45), 20); assert.equal(T.secs(SING, 0), null);
  assert.equal(T.secs(TALK.replace(/\{[^}]*\}/g, '{}')), null, '一个字都没有算不出');
});

test('查格式：照写法写的没毛病；缺段、留着〔〕、写了镜头、数字没写汉字、原则没照抄，都说得出', () => {
  assert.deepEqual(T.check(TALK), []); assert.deepEqual(T.check(SING), []);
  assert.ok(T.check(TALK.replace('二十二天', '22天')).includes('第 03 句的数字要写成汉字'));
  assert.ok(T.check(TALK.replace('节奏：\r\n', '')).some(m => m.includes('「节奏：」')));
  assert.ok(T.check(TALK.replace('轴线：机位始终在两人连线靠墙的那一边。\r\n', '')).some(m => m.includes('轴线')));
  assert.ok(T.check(TALK.replace('2. 换人说话', '2. 换个人说话')).some(m => m.includes('一字照抄')));
  assert.ok(T.check(TALK.replace('02 乙：{那你说怎么办？}', '02 乙：那你说怎么办？')).includes('第 02 句的原话没放进 {}'));
  assert.ok(T.check(TALK.replace('台词：\r\n', '台词：\r\n镜头1：甲开口。\r\n')).some(m => m.includes('不写「镜头N：」')));
  assert.ok(T.check(TALK.replace(/\r\n声音包括[^\r\n]*/, '')).some(m => m.includes('声音包括')));
  assert.deepEqual(T.check('【生成目标】\r\n空的'), ['没有【事件脚本】，或者它还空着']);
});

test('骨架：对话、唱歌各照自己那套原则照抄好了，留着〔〕等人填；查格式时说〔〕没填', () => {
  for (const k of T.KINDS) {
    const body = T.skeleton(k), text = '【生成目标】\r\n\r\n【事件脚本】\r\n' + body.join('\r\n');
    assert.ok(body.includes('镜头原则：') && body.includes(T.HEAD[k]) && rules(k).every(r => body.includes(r)));
    assert.equal(T.is(text), true); assert.equal(T.kindOf(text), k);
    assert.ok(T.check(text).includes('事件脚本里还有〔〕没填'));
  }
  assert.deepEqual(T.skeleton('不认识'), T.skeleton('对话'));
});

test('写稿状态.js 原样读写：台词写法全在事件脚本「镜头前面那一段」，没有镜头；「声音包括」照旧认成末行', () => {
  const d = PromptDraft.parse(TALK);
  assert.equal(d.fmt, 'pe'); assert.equal(d.shots.length, 0);
  assert.ok(d.shotsPre.includes('台词：') && d.shotsPre.includes('镜头原则：'));
  assert.ok(PromptDraft.isLook(d.basic[d.basic.length - 1]));
  assert.equal(PromptDraft.serialize(d), TALK);
  assert.ok(PromptDraft.shotText(d).includes('01 甲（压着火') && !PromptDraft.shotText(d).includes('声音包括'));
  assert.deepEqual(RefDuty.check(TALK), [], '素材检查照旧过');
});

test('秒数.js：整条记成 { 镜头: { 整条 } }，合计、说法、对不对得上都照旧算', () => {
  const rec = Secs.whole(18, TALK, '11-30 12:00');
  assert.deepEqual(rec.镜头, { 整条: 18 }); assert.equal(rec.时间, '11-30 12:00');
  assert.equal(Secs.total(rec), 18); assert.equal(Secs.say(rec), '整条 18 秒');
  assert.equal(Secs.state(rec, TALK).st, 'fresh'); assert.equal(Secs.state(rec, TALK + '改').st, 'changed');
  assert.equal(Secs.whole(0, TALK), null); assert.equal(Secs.whole(null, TALK), null);
  assert.equal(Secs.say({ 镜头: { 1: 2, 2: 5 } }), '镜头1 2 秒、镜头2 5 秒，共 7 秒', '分镜的稿照旧');
});

test('存写稿资料：认「写法：台词」「台词：对话/唱歌」，别的不收', () => {
  assert.doesNotThrow(() => checkSide({ 写法: '台词', 台词: '唱歌', 写法范围: '分镜', 分镜稿: TALK, 自由稿: '', 镜头信息: [] }));
  assert.doesNotThrow(() => checkSide({ 写法: '台词', 台词: '对话' }));
  assert.throws(() => checkSide({ 写法: '台词', 台词: '说唱' }), /对话或唱歌/);
  assert.throws(() => checkSide({ 写法: '旁白' }), /写法只能是/);
});

test('annotate-live/taici.js：读 wav 头算长度；认不出的给 0；任务书那一节带着照抄的原则', () => {
  const Tai = require('../../.agents/skills/annotate-live/taici.js')({ fsp: null, pj: path.join, fail: m => new Error(m), unbom: s => s, str: x => String(x == null ? '' : x), Secs, Taici: T });
  const wav = (secs, rate = 44100, ch = 2, bits = 16) => {
    const byteRate = rate * ch * bits / 8, data = Math.round(secs * byteRate), b = Buffer.alloc(44 + 8);
    b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8, 'ascii');
    b.write('fmt ', 12, 'ascii'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(ch, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(byteRate, 28); b.writeUInt16LE(ch * bits / 8, 32); b.writeUInt16LE(bits, 34);
    b.write('data', 36, 'ascii'); b.writeUInt32LE(data, 40);
    return Buffer.concat([b.subarray(0, 44), Buffer.alloc(data)]);
  };
  assert.ok(Math.abs(Tai.wavLen(wav(19.45)) - 19.45) < 0.001);
  assert.equal(Tai.wavLen(Buffer.from('not a wav')), 0);
  assert.equal(Tai.kindOf(SING, {}), '唱歌'); assert.equal(Tai.kindOf('【事件脚本】\n镜头1：a', {}), '');
  assert.equal(Tai.kindOf('【事件脚本】\n还没写', { 写法: '台词', 台词: '唱歌' }), '唱歌', '写稿资料记着的为准');
  assert.equal(Tai.kindOfJob({ 台词: '对话' }), '对话'); assert.equal(Tai.kindOfJob({ 台词: '说唱' }), '');
  const part = Tai.part('唱歌');
  assert.ok(part.includes('## 台词写法') && part.includes('唱词：') && rules('唱歌').every(r => part.includes(r)));
  assert.equal(Tai.needWrite(TALK), false); assert.equal(Tai.needWrite(TALK.replace(/\r\n声音包括[^\r\n]*/, '')), false, '只差「声音包括」不用重写');
  assert.equal(Tai.needWrite(TALK.replace('二十二天', '22天')), false, '数字的事 AI 顺手改');
  assert.equal(Tai.needWrite('【生成目标】\r\n\r\n【事件脚本】\r\n' + T.skeleton('对话').join('\r\n')), true, '还留着〔〕的要写');
  assert.throws(() => Tai.mustOk(TALK.replace('节奏：\r\n', '')), /AI 没照台词写法写/);
  assert.doesNotThrow(() => Tai.mustOk(TALK.replace('节奏：\r\n', ''), TALK.replace('节奏：\r\n', '')), '原来就有的毛病不算');
});

// 送进流水线（12-14，对接规格第 2 节）：一集排成初步剧本的字、段号、段名、指纹、人物表要补的行（server/export/draft.mjs，纯函数）。
// 排字的每一条规矩各钉一个用例。示例内容都是自编的。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildModel } from '../../改编工作台/server/export/model.mjs';
import { draftText, draftSeg, draftName, draftPeople, sceneHead, fingerprint, unquote, oneLine } from '../../改编工作台/server/export/draft.mjs';

let seq = 0;
const beat = (text) => ({ id: 'b' + (++seq), text, sec: null, src: null, fidelity: 'orig', origin: 'user', locked: false });
const scene = (place, time, io, ...beats) => ({ id: 's' + (++seq), io, place, time, tag: '', beats: beats.map(beat) });
const ep = (scenes, extra = {}) => ({ no: 3, title: '雨夜来客', scenes, people: [], ...extra });

describe('排成初步剧本的字', () => {
  test('规格里的样子：场头、空行、各种行（整段对得上）', () => {
    const e = ep([
      scene('弦的小屋', '夜', '内',
        '△ 弦抬头看向窗外，雨还在下。\n弦：你是谁？',
        '龙王VO：我一直在这儿。\n字幕：三年后\n音效：雷声\n旁白：那一年她十九岁。'),
      scene('天台', '黄昏', '外', '△ 风很大。'),
    ]);
    assert.equal(draftText(e), [
      '【第1场　弦的小屋　夜　内】',
      '',
      '弦抬头看向窗外，雨还在下。',
      '弦：“你是谁？”',
      '',
      '龙王（画外）：“我一直在这儿。”',
      '字幕：三年后',
      '音效：雷声',
      '旁白：“那一年她十九岁。”',
      '',
      '【第2场　天台　黄昏　外】',
      '',
      '风很大。',
      '',
    ].join('\n'));
  });

  test('场头：地点、时间、内外里空的不写，三样都空就是【第i场】；每样先并成一行、去头尾空白', () => {
    assert.equal(sceneHead({ place: '码头', time: '', io: '外' }, 2), '【第2场　码头　外】');
    assert.equal(sceneHead({ place: '', time: '  ', io: '' }, 4), '【第4场】');
    assert.equal(sceneHead({}, 1), '【第1场】');
    assert.equal(sceneHead({ place: ' 老\n街 ', time: '夜\r\n', io: '内' }, 1), '【第1场　老 街　夜　内】');
  });

  test('一条里的行挨着写，条和条、场和场之间空一行；空的一条、只有备注的一条不写', () => {
    const e = ep([
      scene('甲地', '晨', '内', '△ 一。\n△ 二。', '   ', '// 只有备注', '△ 三。'),
      scene('乙地', '夜', '外', '△ 四。'),
    ]);
    assert.equal(draftText(e), '【第1场　甲地　晨　内】\n\n一。\n二。\n\n三。\n\n【第2场　乙地　夜　外】\n\n四。\n');
  });

  test('画面不带 △；备注（//）不写；没字的行不写', () => {
    const t = draftText(ep([scene('甲地', '晨', '内', '△ 门开了。\n// 这句回头再想\n字幕：\n弦：\n△', '▲ 灯灭了。')]));
    assert.ok(!t.includes('△') && !t.includes('▲'), t);
    assert.ok(!t.includes('回头再想'));
    assert.ok(!t.includes('字幕') && !t.includes('弦：'));
    assert.equal(t, '【第1场　甲地　晨　内】\n\n门开了。\n\n灯灭了。\n');
  });

  test('台词的提示：内心（OS）、画外（VO）、括号里的，用「，」连；括号、冒号去掉', () => {
    const t = draftText(ep([scene('甲地', '晨', '内',
      '弦OS：他知道了。\n弦（低声）：别出声。\n龙王（冷笑）VO：晚了。\n阿婆（OS）：丫头。\n老秦（停了停：又说）：走吧。')]));
    const lines = t.split('\n');
    assert.ok(lines.includes('弦（内心）：“他知道了。”'), t);
    assert.ok(lines.includes('弦（低声）：“别出声。”'));
    assert.ok(lines.includes('龙王（画外，冷笑）：“晚了。”'));
    assert.ok(lines.includes('阿婆（内心）：“丫头。”'));
  });

  test('引号不包两层：整句已经用“”、""、「」包着的先去掉那一对；不是整句包着的照原样包', () => {
    const t = draftText(ep([scene('甲地', '晨', '内',
      '弦：“你是谁？”\n龙王："我在。"\n阿婆：「回来吧。」\n老秦：“走”他说“快走”\n旁白：“那年冬天。”\n周屿：他说“好”。')]));
    const lines = t.split('\n');
    assert.ok(lines.includes('弦：“你是谁？”'), t);
    assert.ok(lines.includes('龙王：“我在。”'));
    assert.ok(lines.includes('阿婆：“回来吧。”'));
    assert.ok(lines.includes('老秦：““走”他说“快走””'), '不是整句一对：不拆');
    assert.ok(lines.includes('旁白：“那年冬天。”'));
    assert.ok(lines.includes('周屿：“他说“好”。”'));
    assert.equal(unquote('“”'), '');
    assert.equal(unquote('「甲」「乙」'), '「甲」「乙」');
  });

  test('控制字符、BOM 去掉；一行里的换行并成空格；去头尾空白', () => {
    assert.equal(oneLine('\uFEFF a\u0001b\u0007c\u000B\u000C\u001Fd\r\ne\n '), 'abcd e');
    const t = draftText(ep([scene('甲\u0002地', '晨', '内', '△ 门\u0000开了\u001B。  ', '弦：你\u0008好')]));
    assert.equal(t, '【第1场　甲地　晨　内】\n\n门开了。\n\n弦：“你好”\n');
    assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFEFF]/.test(t));
  });

  test('整段：换行一律 \\n（原稿里的 \\r\\n 也是）、结尾正好一个 \\n、不带 BOM', () => {
    const t = draftText(ep([scene('甲地', '晨', '内', '△ 一。\r\n△ 二。\r\n\r\n', '△ 三。\r')]));
    assert.ok(!t.includes('\r'));
    assert.ok(t.endsWith('。\n') && !t.endsWith('\n\n'));
    assert.notEqual(t.charCodeAt(0), 0xfeff);
    assert.equal(t, '【第1场　甲地　晨　内】\n\n一。\n二。\n\n三。\n');
  });

  test('不写时长、出处、接 / 讲 / 钩、集名', () => {
    const e = ep([scene('甲地', '晨', '内', '△ 门开了。')], { title: '集名不进正文', pickup: '接的话', core: '讲的话', hook: '钩的话', sec: 99 });
    e.scenes[0].beats[0].sec = 12;
    e.scenes[0].beats[0].src = 'c0001';
    const t = draftText(e);
    assert.ok(!/集名不进正文|接的话|讲的话|钩的话|秒|第1章|出自|新编/.test(t), t);
  });

  test('正文一行都没有的集（全是空条、只有备注、只有场头）→ 空串，draftSeg 回 null（算还没写，不送）', () => {
    assert.equal(draftText(ep([scene('甲地', '晨', '内', '', '// 备注'), scene('乙地', '', '', '字幕：')])), '');
    assert.equal(draftText(ep([])), '');
    assert.equal(draftSeg(ep([scene('甲地', '晨', '内', '  ')])), null);
  });

  test('没有条的场：场头照写（场号不跳）', () => {
    const t = draftText(ep([scene('甲地', '晨', '内'), scene('乙地', '夜', '外', '△ 有字。')]));
    assert.equal(t, '【第1场　甲地　晨　内】\n\n【第2场　乙地　夜　外】\n\n有字。\n');
  });
});

describe('段号、段名、指纹', () => {
  test('段 = 集号-1；集 = 集号；文本 = 排好的字；指纹 = UTF-8 字节的 SHA-256（小写十六进制）', () => {
    const e = ep([scene('甲地', '晨', '内', '△ 雨还在下。😀')], { no: 12 });
    const s = draftSeg(e);
    assert.equal(s.段, '12-1');
    assert.equal(s.集, 12);
    assert.equal(s.名, '雨夜来客');
    assert.equal(s.文本, draftText(e));
    const want = createHash('sha256').update(Buffer.from(s.文本, 'utf8')).digest('hex');
    assert.equal(s.指纹, want);
    assert.match(s.指纹, /^[0-9a-f]{64}$/);
    assert.equal(fingerprint('a'), 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb');
  });

  test('段名：并成一行，｜ | 换成 ·，最多 30 个字；空的用「第N集」', () => {
    assert.equal(draftName({ no: 2, title: '你认识的人｜上|下' }), '你认识的人·上·下');
    assert.equal(draftName({ no: 2, title: ' 雨\n夜 ' }), '雨 夜');
    assert.equal(draftName({ no: 7, title: '   ' }), '第7集');
    assert.equal(draftName({ no: 7, title: null }), '第7集');
    const long = '一二三四五六七八九十'.repeat(4);
    assert.equal(draftName({ no: 1, title: long }), long.slice(0, 30));
    assert.equal(Array.from(draftName({ no: 1, title: '😀'.repeat(40) })).length, 30, '按字算，不按 UTF-16 码元');
  });

  test('同样的字 → 同样的指纹；差一个字 → 不一样', () => {
    const a = draftSeg(ep([scene('甲地', '晨', '内', '△ 门开了。')]));
    const b = draftSeg(ep([scene('甲地', '晨', '内', '△ 门开了。')]));
    const c = draftSeg(ep([scene('甲地', '晨', '内', '△ 门开着。')]));
    assert.equal(a.指纹, b.指纹);
    assert.notEqual(a.指纹, c.指纹);
  });
});

describe('人物表要补的行', () => {
  const chars = [
    { name: '弦', aliases: ['小弦', '弦'], identity: '十九岁的\n修理工', look: '短发' },
    { name: ' 龙王 ', aliases: [], identity: '', look: '一身黑' },
    { name: '阿婆', aliases: [], identity: '', look: '' },
    { name: '老秦', aliases: ['秦叔'], identity: '杂货铺老板', look: '' },
    { name: '没出场', aliases: [], identity: '这回不送', look: '' },
    { name: '弦', aliases: [], identity: '同名的第二个', look: '' },
    { name: '  ', aliases: [], identity: '没名字', look: '' },
    { name: '长', aliases: [], identity: '字'.repeat(150), look: '' },
  ];
  test('只要这回送的集里有他（名字或别名）；描写 = 身份（空的用外貌，也空就空着）+（也叫A、B）；去空白、空名不要、同名留头一个', () => {
    const got = draftPeople(chars, [{ people: ['弦', '龙王'] }, { people: ['阿婆', '秦叔', '长'] }]);
    assert.deepEqual(got, [
      { 名: '弦', 描写: '十九岁的 修理工（也叫小弦）' },
      { 名: '龙王', 描写: '一身黑' },
      { 名: '阿婆', 描写: '' },
      { 名: '老秦', 描写: '杂货铺老板（也叫秦叔）' },
      { 名: '长', 描写: '字'.repeat(120) },
    ]);
  });
  test('没有人物、没有集：空的', () => {
    assert.deepEqual(draftPeople(undefined, [{ people: ['弦'] }]), []);
    assert.deepEqual(draftPeople(chars, []), []);
  });
});

test('从 buildModel 排好的 model 走一遍：空条被去掉、人物从故事档案来（e.people = 说台词的人 + 大纲里的人）', () => {
  const script = { episodeId: 'e001', status: 'edited', title: '退潮前｜上', pickup: '', core: '', hook: '',
    scenes: [{ id: 's1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [beat('△ 卷帘门响了。\n林见夏（低声）：谁？'), beat('  '), beat('周屿OS：她还没发现。')] }],
    suggestions: [], notes: [] };
  const m = buildModel({
    project: { title: '雾港来信', settings: {} }, plan: {},
    bible: { characters: [{ name: '林见夏', aliases: ['见夏'], identity: '修理铺的夜班修理工', look: '' }, { name: '周屿', aliases: [], identity: '', look: '高个子' }, { name: '陈阿婆', aliases: [], identity: '邻居', look: '' }] },
    chapters: { chapters: [] },
    picked: [{ ep: { id: 'e001', no: 1, title: '退潮前', people: ['陈阿婆'], chapters: [] }, script }],
  });
  const s = draftSeg(m.episodes[0]);
  assert.equal(s.段, '1-1');
  assert.equal(s.名, '退潮前·上');
  assert.equal(s.文本, '【第1场　修理铺　夜　内】\n\n卷帘门响了。\n林见夏（低声）：“谁？”\n\n周屿（内心）：“她还没发现。”\n');
  assert.deepEqual(draftPeople(m.characters, m.episodes).map((p) => p.名), ['林见夏', '周屿', '陈阿婆']);
});

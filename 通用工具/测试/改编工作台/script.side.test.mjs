// 剧本右栏的纯逻辑（js/views/script/side-logic.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../../改编工作台/js/views/script/side-logic.js';

const PARAS = [
  '她把信纸翻过来，对着灯看了很久。纸背上什么都没有，直到她的指头按上去。',
  '字是一点一点洇出来的。见夏抓过笔，在手背上写名字，一个，两个，写到第三个的时候，里屋有人咳了一声。',
  '她这才想起来，阿婆今晚本来说要去码头收晾着的鱼。',
  '天亮的时候，阿婆好好地坐在门槛上择菜。见夏靠着门框，腿都站麻了。',
];

test('去掉标记：△、名字：、字幕：、备注都拿掉，只留字', () => {
  const t = L.beatPlainText('△ 见夏抓起笔。\n林见夏（低声）：阿婆……\n字幕：第三个名字\n// 回头再想');
  assert.equal(t, '见夏抓起笔。\n阿婆……\n第三个名字');
  assert.equal(L.normChars('见夏，抓起 笔。'), '见夏抓起笔');
});

test('二元组和重合度', () => {
  const a = L.bigrams('见夏抓笔');
  assert.deepEqual([...a], ['见夏', '夏抓', '抓笔']);
  assert.equal(L.overlapScore(a, a).score, 1);
  assert.equal(L.overlapScore(a, new Set()).score, 0);
  const r = L.overlapScore(L.bigrams('见夏抓笔'), L.bigrams('见夏抓过笔'));
  assert.equal(r.common, 2);
});

test('最像的那一段：写名字那条对上第 2 段', () => {
  const beat = '△ 见夏抓起笔，在手背上一个一个写名字。写到第三个，笔尖停住。\n林见夏（低声）：阿婆……';
  const best = L.bestParagraph(beat, PARAS);
  assert.ok(best);
  assert.equal(best.index, 1);
  assert.ok(best.score >= L.MATCH_MIN_SCORE);
  // 段落也可以是 { text }
  assert.equal(L.bestParagraph(beat, PARAS.map((text) => ({ text }))).index, 1);
  // 天亮那条对上第 4 段
  assert.equal(L.bestParagraph('△ 天亮。阿婆好好地坐在门槛上择菜。见夏靠着门框，腿都站麻了。', PARAS).index, 3);
});

test('不像的不乱标：低于门槛返回 null', () => {
  assert.equal(L.bestParagraph('△ 周屿推开灯塔的铁门，风灌进来。', PARAS), null);
  assert.equal(L.bestParagraph('', PARAS), null);
  assert.equal(L.bestParagraph('△ 好。', PARAS), null);
  assert.equal(L.bestParagraph('△ 见夏抓起笔写名字', []), null);
});

test('在几章里搜：顺序、多处命中、上限', () => {
  const chs = [{ id: 'c1', paras: ['阿婆阿婆', '没有'] }, { id: 'c2', paras: ['找阿婆'] }];
  const hits = L.findHits(chs, '阿婆');
  assert.deepEqual(hits.map((x) => [x.chapterId, x.para, x.start]), [['c1', 0, 0], ['c1', 0, 2], ['c2', 0, 1]]);
  assert.equal(L.findHits(chs, '  ').length, 0);
  assert.equal(L.findHits(chs, '阿婆', { limit: 2 }).length, 2);
  assert.equal(L.findHits([{ id: 'x', paras: ['ABC abc'] }], 'abc').length, 2);
});

test('选章：章号、第N章、章名都认；隐藏的不列；上限', () => {
  const list = [
    { id: 'c1', no: 1, title: '夜班修理铺' }, { id: 'c2', no: 2, title: '第二封信' },
    { id: 'c3', no: 12, title: '灯塔' }, { id: 'c4', no: null, title: '广告', hidden: true },
  ];
  assert.deepEqual(L.filterChapters(list, '12').items.map((c) => c.id), ['c3']);
  assert.deepEqual(L.filterChapters(list, '第2章').items.map((c) => c.id), ['c2']);
  assert.deepEqual(L.filterChapters(list, '灯塔').items.map((c) => c.id), ['c3']);
  assert.equal(L.filterChapters(list, '').total, 3);
  assert.equal(L.filterChapters(list, '', { limit: 2 }).items.length, 2);
});

const BIBLE = {
  characters: [
    { id: 'ch1', name: '林见夏', aliases: ['见夏', '小夏'], tier: '主角', identity: '修理铺夜班', traits: '嘴硬手稳', voice: '短，爱反问',
      timeline: [{ from: 'c0001', what: '只想自保' }, { from: 'c0005', what: '开始信这封信' }, { from: 'c0012', what: '主动去改结局' }] },
    { id: 'ch2', name: '陈阿婆', aliases: ['阿婆'], tier: '重要配角', identity: '房东', traits: '絮叨', voice: '管见夏叫丫头' },
    { id: 'ch3', name: '周屿', aliases: [], tier: '主角', identity: '灯塔看守人', traits: '话少' },
  ],
  lore: [{ id: 'l1', name: '潮位表', kind: '物品', desc: '退潮的时间' }],
};

test('这一集的人：名字和别名对到同一个人只列一次；档案里没有的也列出来', () => {
  const r = L.episodeCharacters(BIBLE, ['见夏', '林见夏', '阿婆', '船长', '']);
  assert.deepEqual(r.map((x) => [x.name, !!x.character]), [['林见夏', true], ['陈阿婆', true], ['船长', false]]);
  assert.equal(L.findCharacter(BIBLE, '小夏').id, 'ch1');
  assert.equal(L.findCharacter(null, '小夏'), null);
});

test('这一集之前：截至本集最后一章的最新一条', () => {
  const c = BIBLE.characters[0];
  const ord = L.chapterOrderMap({ chapters: [{ id: 'c0001', order: 1 }, { id: 'c0005', order: 5 }, { id: 'c0006', order: 6 }, { id: 'c0012', order: 12 }] });
  assert.equal(L.timelineBefore(c, 'c0006', ord).what, '开始信这封信');
  assert.equal(L.timelineBefore(c, 'c0005', ord).what, '开始信这封信');
  assert.equal(L.timelineBefore(c, 'c0012', ord).what, '主动去改结局');
  assert.equal(L.timelineBefore(c, 'c0001', ord).what, '只想自保');
  assert.equal(L.timelineBefore({ timeline: [{ from: 'c0009', what: 'x' }] }, 'c0006', ord), null);
  assert.equal(L.timelineBefore(BIBLE.characters[1], 'c0006', ord), null);
  // 没有章顺序表时按 id 里的数字比
  assert.equal(L.timelineBefore(c, 'c0007', null).what, '开始信这封信');
});

test('在全部人物和设定里搜', () => {
  const r = L.searchBible(BIBLE, '阿婆');
  assert.deepEqual(r.characters.map((c) => c.id), ['ch2']);
  // 名字（别名）对上的排前面，只在说话方式里提到的排后面
  assert.deepEqual(L.searchBible(BIBLE, '见夏').characters.map((c) => c.id), ['ch1', 'ch2']);
});

test('设定也能搜到；空的档案', () => {
  assert.deepEqual(L.searchBible(BIBLE, '潮位').lore.map((l) => l.id), ['l1']);
  assert.deepEqual(L.searchBible(BIBLE, '').characters, []);
  assert.equal(L.bibleIsEmpty({ characters: [], lore: [] }), true);
  assert.equal(L.bibleIsEmpty(null), true);
  assert.equal(L.bibleIsEmpty(BIBLE), false);
});

test('AI 对话记录：同 id 就地换，最多 30 条', () => {
  let log = [];
  for (let i = 0; i < 35; i++) log = L.pushLog(log, { id: 'x' + i, text: String(i) });
  assert.equal(log.length, L.AI_LOG_MAX);
  assert.equal(log[0].id, 'x5');
  log = L.pushLog(log, { id: 'x34', state: 'done' });
  assert.equal(log.length, 30);
  assert.equal(log[29].text, '34');
  assert.equal(log[29].state, 'done');
});

test('压到 N 条', () => {
  assert.equal(L.squeezeTarget(16, 120, 10), 12);
  assert.equal(L.squeezeTarget(12, 120, 10), 10);
  assert.equal(L.squeezeTarget(5, 120, 10), 6);
  assert.equal(L.squeezeTarget(0, 0, 0), 6);
});

test('检查页签的数字 = warn + bad + 没处理的批注（指向已删的条不算）', () => {
  const script = { scenes: [{ beats: [{ id: 'b1' }, { id: 'b2' }] }], notes: [
    { id: 'n1', beatId: 'b1', state: 'open' }, { id: 'n2', beatId: 'b2', state: 'done' }, { id: 'n3', beatId: 'gone', state: 'open' }] };
  const res = [{ level: 'ok' }, { level: 'warn' }, { level: 'bad' }];
  assert.equal(L.checkCount(res, script), 3);
  assert.equal(L.openNotes(script).length, 1);
  assert.equal(L.checkCount([], null), 0);
});

test('历史：哪些算自动存的', () => {
  assert.equal(L.isAutoSnapshot({ kind: 'auto', label: 'AI 重写之前' }), true);
  assert.equal(L.isAutoSnapshot({ kind: 'manual', label: '冲突时没选的那版' }), true);
  assert.equal(L.isAutoSnapshot({ kind: 'manual', label: '全部照改之前' }), true);
  assert.equal(L.isAutoSnapshot({ kind: 'manual', label: '给导演看的那版' }), false);
});

test('历史：按条对两版（改过、新加、删掉、没变）', () => {
  const old = { title: 'A', pickup: '接', scenes: [{ beats: [
    { id: 'b1', text: '一' }, { id: 'b2', text: '二' }, { id: 'b3', text: '三' }, { id: 'b4', text: '四' }] }] };
  const cur = { title: 'B', pickup: '接', scenes: [{ beats: [
    { id: 'b1', text: '一' }, { id: 'b3', text: '三改' }, { id: 'b9', text: '新' }, { id: 'b4', text: '四' }] }] };
  const rows = L.alignBeats(old, cur);
  assert.deepEqual(rows.map((r) => r.kind), ['same', 'removed', 'changed', 'added', 'same']);
  assert.equal(rows[1].oldBeat.id, 'b2');
  assert.equal(rows[3].newNo, 3);
  const hc = L.headerChanges(old, cur);
  assert.deepEqual(hc.map((x) => x.key), ['title']);
  // id 全换了但条数一样（比如纯文本里整段改过）：一对一当「改过」/「没变」
  const r2 = L.alignBeats({ scenes: [{ beats: [{ id: 'x1', text: '甲' }, { id: 'x2', text: '乙' }] }] }, { scenes: [{ beats: [{ id: 'y1', text: '甲' }, { id: 'y2', text: '丙' }] }] });
  assert.deepEqual(r2.map((r) => r.kind), ['same', 'changed']);
  assert.deepEqual(L.alignBeats(null, null), []);
});

test('历史：整集字数', () => {
  assert.equal(L.scriptChars({ title: 'ab', hook: 'c', scenes: [{ beats: [{ text: '1234' }] }] }), 7);
  assert.equal(L.scriptChars(null), 0);
});

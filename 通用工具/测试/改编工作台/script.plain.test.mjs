// 纯文本模式拆回条（model.applyPlainText：每次都对着「切进来时的稿子」拆）
// 和右栏「撤回」在纯文本里改过字时不出手（wb.undoLabel / wb.undo）
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../改编工作台/js/views/script/model.js';
import { serializeEpisode, parseEpisodeText } from '../../改编工作台/js/core/scriptfmt.js';
import { createHistory } from '../../改编工作台/js/core/undo.js';
import { createWb } from '../../改编工作台/js/views/script/wb.js';

const NO = new Map([['c0004', 4], ['c0005', 5]]);
const ID = new Map([[4, 'c0004'], [5, 'c0005']]);
let seq = 0;
const newId = (p) => `${p}_n${++seq}`;

function sample() {
  return {
    episodeId: 'e002', rev: 3, status: 'draft', title: '你认识的人', pickup: '接上集', core: '讲这一集', hook: '留个钩子',
    scenes: [
      { id: 's1', io: '内', place: '修理铺', time: '夜', tag: '现在', beats: [
        { id: 'b1', text: '△ 见夏翻信。\n字幕：下一个是你。', sec: null, src: 'c0004', fidelity: 'orig', origin: 'ai', locked: false },
        { id: 'b2', text: '△ 见夏写名字。\n林见夏（低声）：阿婆……', sec: null, src: 'c0004', fidelity: 'orig', origin: 'ai', locked: false },
        { id: 'b3', text: '陈阿婆：还不睡？\n林见夏：哪儿都别去。', sec: 12, src: 'c0004', fidelity: 'orig', origin: 'ai', locked: true },
      ] },
      { id: 's2', io: '外', place: '灯塔', time: '晨', tag: '过去', beats: [
        { id: 'b4', text: '△ 见夏跑上灯塔。', sec: null, src: null, fidelity: 'new', origin: 'ai', locked: false },
        { id: 'b5', text: '周屿：那封信是我写的。', sec: null, src: 'c0005', fidelity: 'orig', origin: 'ai', locked: false },
      ] },
    ],
    suggestions: [
      { id: 'g1', kind: 'edit', beatId: 'b2', newText: '△ 见夏写名字。\n林见夏：阿婆？', state: 'open', jobId: 'j1' },
      { id: 'g3', kind: 'edit', beatId: 'b3', newText: '陈阿婆：还不睡？', state: 'open', jobId: 'j2' },
    ],
    notes: [
      { id: 'n1', beatId: 'b3', fix: '陈阿婆：怎么还不睡？', state: 'open' },
      { id: 'n2', beatId: null, text: '整集节奏偏慢', state: 'open' },
    ],
  };
}

const toText = (doc) => serializeEpisode(doc, { chapterIdToNo: NO, no: 2, withSec: false });
const parse = (text) => parseEpisodeText(text, { noToChapterId: (k) => ID.get(Number(k)) ?? null });
const copy = (v) => JSON.parse(JSON.stringify(v));

// 和 plain.js 一个用法：切进来时留一份稿子和一份字，之后框里的字每次都对着这一份拆
function enterPlain(doc) {
  const snap = M.snapshot(doc);
  const baseText = toText(doc);
  const baseParsed = parse(baseText);
  const held = M.plainHeld();
  return {
    snap, baseText, held,
    type: (text) => M.applyPlainText(doc, snap, { text, baseText, parsed: text === baseText ? null : parse(text), baseParsed, newId, held }),
  };
}

// 把【n】那一条从字里整块拿掉（条号行 + 它下面的字）
function cutBeat(text, n) {
  const lines = text.split('\n');
  const a = lines.findIndex((l) => l.startsWith(`【${n}】`));
  assert.ok(a >= 0, '字里有【' + n + '】');
  let b = a + 1;
  while (b < lines.length && lines[b] !== '' && !/^【\d+】/.test(lines[b])) b++;
  return [...lines.slice(0, a), ...lines.slice(b)].join('\n');
}

test('切进纯文本的字，原样拆回来：稿子一个字节都不变（拆和拼对得上）', () => {
  const doc = sample();
  const before = copy(doc);
  const p = enterPlain(doc);
  // 字面不一样（多一个空行），走真正的拆：正文还是一样
  assert.equal(p.type(p.baseText + '\n'), true);
  assert.ok(M.sameBody(doc, p.snap));
  assert.deepEqual(doc, before);
});

test('只多了空行、行尾空格：正文不变（离开纯文本不会记成一步）', () => {
  const doc = sample();
  const p = enterPlain(doc);
  assert.equal(p.type(p.baseText + '\n\n\n'), true);
  assert.equal(M.stepKind(doc, p.snap), 'keep');
  assert.equal(p.type(p.baseText.replace('△ 见夏跑上灯塔。', '△ 见夏跑上灯塔。  ')), true);
  assert.equal(M.stepKind(doc, p.snap), 'keep');
});

test('删掉带锁、带建议的一条，停手拆回；再原样粘回来：整份稿子和切进来时一模一样', () => {
  const doc = sample();
  const before = copy(doc);
  const p = enterPlain(doc);
  assert.equal(p.type(cutBeat(p.baseText, 3)), true);
  assert.ok(!M.findBeat(doc, 'b3'), '中间那一回：第 3 条没了');
  assert.ok(!doc.suggestions.some((g) => g.beatId === 'b3'), '它身上的建议跟着没了');
  assert.ok(!doc.notes.some((n) => n.beatId === 'b3'), '它身上的批注跟着没了');
  assert.ok(doc.notes.some((n) => n.id === 'n2'), '整集的批注还在');
  // 原样粘回来（字和切进来时一样）
  assert.equal(p.type(p.baseText), true);
  assert.deepEqual(doc, before);
  assert.equal(M.findBeat(doc, 'b3').beat.locked, true);
  assert.equal(M.stepKind(doc, p.snap), 'keep');
});

test('删掉又粘回来、同时别的条改了几个字：粘回来的那条编号、锁定、建议、批注都认得回来', () => {
  const doc = sample();
  const p = enterPlain(doc);
  assert.equal(p.type(cutBeat(p.baseText, 3)), true);
  const text = p.baseText.replace('周屿：那封信是我写的。', '周屿：那封信，是我写的。');
  assert.notEqual(text, p.baseText);
  assert.equal(p.type(text), true);
  const b3 = M.findBeat(doc, 'b3');
  assert.ok(b3, '第 3 条还是原来的编号');
  assert.equal(b3.beat.locked, true);
  assert.equal(b3.beat.origin, 'ai');
  assert.equal(b3.beat.sec, 12);
  assert.ok(doc.suggestions.some((g) => g.id === 'g3' && g.beatId === 'b3'));
  assert.ok(doc.notes.some((n) => n.id === 'n1' && n.beatId === 'b3'));
  // 真改了字的那一条：算人改的，别的条不受牵连
  assert.equal(M.findBeat(doc, 'b5').beat.text, '周屿：那封信，是我写的。');
  assert.equal(M.findBeat(doc, 'b5').beat.origin, 'user');
  assert.equal(M.findBeat(doc, 'b4').beat.origin, 'ai');
  assert.equal(M.stepKind(doc, p.snap), 'push');
});

test('在一条里打几个字、停手、再删回原样：出处还是 AI 写的，不会悄悄变成人改的', () => {
  const doc = sample();
  const before = copy(doc);
  const p = enterPlain(doc);
  assert.equal(p.type(p.baseText.replace('周屿：那封信是我写的。', '周屿：那封信是我写的。PPP')), true);
  assert.equal(M.findBeat(doc, 'b5').beat.origin, 'user');
  assert.equal(p.type(p.baseText), true);
  assert.equal(M.findBeat(doc, 'b5').beat.origin, 'ai');
  assert.deepEqual(doc, before);
});

test('新加一条：是人写的、不带锁；原来的条一条不乱', () => {
  const doc = sample();
  const p = enterPlain(doc);
  const text = p.baseText.replace('（第2集完）', '【9】\n△ 新加的一条。\n\n（第2集完）');
  assert.notEqual(text, p.baseText);
  assert.equal(p.type(text), true);
  const all = M.flatBeats(doc).map((x) => x.beat);
  assert.deepEqual(all.slice(0, 5).map((b) => b.id), ['b1', 'b2', 'b3', 'b4', 'b5']);
  assert.equal(all.length, 6);
  assert.equal(all[5].text, '△ 新加的一条。');
  assert.equal(all[5].origin, 'user');
  assert.equal(all[5].locked, false);
  assert.equal(doc.suggestions.length, 2);
});

test('切进来以后 AI 新加的建议：拆的时候留着，字改回原样时也留着', () => {
  const doc = sample();
  const p = enterPlain(doc);
  doc.suggestions.push({ id: 'g9', kind: 'edit', beatId: 'b4', newText: 'AI 后来加的', state: 'open', jobId: 'j9' });
  assert.equal(p.type(p.baseText.replace('周屿：那封信是我写的。', '周屿：是我写的。')), true);
  assert.ok(doc.suggestions.some((g) => g.id === 'g9'));
  assert.equal(p.type(p.baseText), true);
  assert.ok(doc.suggestions.some((g) => g.id === 'g9'));
  assert.ok(doc.suggestions.some((g) => g.id === 'g1') && doc.suggestions.some((g) => g.id === 'g3'));
  assert.ok(M.sameBody(doc, p.snap));
});

test('框里一场正文也没有（删空了、只剩集名和接讲钩）：不拆，稿子不动', () => {
  const doc = sample();
  const before = copy(doc);
  const p = enterPlain(doc);
  assert.equal(p.type(''), false);
  assert.equal(p.type('第2集｜你认识的人\n接：接上集\n讲：讲这一集\n钩：留个钩子\n'), false);
  assert.deepEqual(doc, before);
  assert.equal(M.applyPlainText(null, p.snap, { text: 'x', baseText: 'y' }), false);
  assert.equal(M.applyPlainText(doc, null, { text: 'x', baseText: 'y' }), false);
});

test('有能重做的一步时：纯文本里打字又删回（或删了一条又粘回）→ 记步子时什么都不动，能重做的还在', () => {
  const hist = createHistory();
  const doc = sample();
  // 和 script.js 的 V.commitStep 一个写法
  const commit = (label = '改字') => {
    const cur = hist.current();
    if (!cur) { hist.push(M.snapshot(doc), '打开'); return false; }
    const kind = M.stepKind(doc, cur);
    if (kind === 'push') { hist.push(M.snapshot(doc), label); return true; }
    if (kind === 'refresh') hist.replace(M.snapshot(doc));
    return false;
  };
  commit();
  M.findBeat(doc, 'b1').beat.text = '△ 见夏翻信，手在抖。';
  commit('改第 1 条');
  commit();
  M.applySnapshot(doc, hist.undo());                 // 撤销：现在有一步能重做
  assert.equal(hist.canRedo(), true);

  commit();                                          // 切进纯文本（plain.enter 先记一下）
  const p = enterPlain(doc);
  p.type(p.baseText.replace('周屿：那封信是我写的。', '周屿：那封信是我写的。PPP'));
  p.type(p.baseText);                                // 删回原样
  assert.equal(commit('纯文本里改的'), false, '正文没变：不记步');
  assert.equal(hist.canRedo(), true);
  assert.equal(hist.redoLabel(), '改第 1 条');

  const q = enterPlain(doc);
  q.type(cutBeat(q.baseText, 3));
  q.type(q.baseText);                                // 删了带锁的一条又原样粘回
  assert.equal(commit('纯文本里改的'), false);
  assert.equal(hist.canRedo(), true);
  M.applySnapshot(doc, hist.redo());
  assert.equal(M.findBeat(doc, 'b1').beat.text, '△ 见夏翻信，手在抖。');
  assert.equal(M.findBeat(doc, 'b3').beat.locked, true);
});

test('纯文本里新加的条：每次停手编号都不变，AI 挂在它身上的建议和批注不会丢', () => {
  const doc = sample();
  const p = enterPlain(doc);
  const added = p.baseText.replace('（第2集完）', '【9】\n林见夏：新加的一句。\n\n（第2集完）');
  assert.notEqual(added, p.baseText);
  assert.equal(p.type(added), true);
  const nid = M.flatBeats(doc).map((x) => x.beat).find((b) => b.text === '林见夏：新加的一句。').id;
  assert.ok(nid && !['b1', 'b2', 'b3', 'b4', 'b5'].includes(nid));
  // AI 这时候审了一遍，在新条上挂了一条建议、一条批注
  doc.suggestions.push({ id: 'g9', kind: 'edit', beatId: nid, newText: '林见夏：新加的。', state: 'open', jobId: 'j9' });
  doc.notes.push({ id: 'n9', beatId: nid, text: '钩子弱', state: 'open' });
  // 在别的条里再打一个字、停手
  assert.equal(p.type(added.replace('△ 见夏跑上灯塔。', '△ 见夏跑上了灯塔。')), true);
  const again = M.flatBeats(doc).map((x) => x.beat).find((b) => b.text === '林见夏：新加的一句。');
  assert.equal(again.id, nid, '新条还是那个编号');
  assert.ok(doc.suggestions.some((g) => g.id === 'g9' && g.beatId === nid), 'AI 的建议还在');
  assert.ok(doc.notes.some((n) => n.id === 'n9' && n.beatId === nid), 'AI 的批注还在');
  // 接着把新条自己再改几个字：还是那个编号
  assert.equal(p.type(added.replace('林见夏：新加的一句。', '林见夏：新加的一句话。')), true);
  assert.equal(M.flatBeats(doc).map((x) => x.beat).find((b) => b.text === '林见夏：新加的一句话。').id, nid);
  assert.ok(doc.suggestions.some((g) => g.id === 'g9') && doc.notes.some((n) => n.id === 'n9'));
  // 把新条删了：它身上的跟着拿掉；别的条的编号没有重的
  assert.equal(p.type(p.baseText.replace('△ 见夏跑上灯塔。', '△ 见夏跑上了灯塔。')), true);
  assert.ok(!doc.suggestions.some((g) => g.id === 'g9') && !doc.notes.some((n) => n.id === 'n9'));
  const ids = M.flatBeats(doc).map((x) => x.beat.id);
  assert.deepEqual(ids, ['b1', 'b2', 'b3', 'b4', 'b5']);
  // 又粘回来（字一样）：编号换了也行，但挂在它身上的要是还认得就跟回来 —— 这里只要求不重号、不报错
  assert.equal(p.type(added), true);
  assert.equal(new Set(M.flatBeats(doc).map((x) => x.beat.id)).size, 6);
});

test('改了一条、又紧挨着它加一条：改的那条还是原来的编号、锁和建议', () => {
  const doc = sample();
  const p = enterPlain(doc);
  const edited = p.baseText.replace('陈阿婆：还不睡？', '陈阿婆：怎么还不睡？');
  assert.equal(p.type(edited), true);
  assert.equal(M.findBeat(doc, 'b3').beat.text, '陈阿婆：怎么还不睡？\n林见夏：哪儿都别去。');
  // 紧跟在它后面（同一场里）加一条
  const lines = edited.split('\n');
  const at = lines.findIndex((l) => l.startsWith('林见夏：哪儿都别去。'));
  assert.ok(at >= 0);
  lines.splice(at + 1, 0, '【9】', '△ 灯灭了。');
  assert.equal(p.type(lines.join('\n')), true);
  const b3 = M.findBeat(doc, 'b3');
  assert.ok(b3, '改过的第 3 条还是 b3');
  assert.equal(b3.beat.locked, true);
  assert.equal(b3.beat.sec, 12);
  assert.ok(doc.suggestions.some((g) => g.id === 'g3' && g.beatId === 'b3'));
  assert.ok(doc.notes.some((n) => n.id === 'n1' && n.beatId === 'b3'));
  const all = M.flatBeats(doc).map((x) => x.beat);
  assert.equal(all.length, 6);
  assert.equal(new Set(all.map((b) => b.id)).size, 6);
  assert.equal(all.find((b) => b.text === '△ 灯灭了。').origin, 'user');
});

test('切进纯文本以后，AI（或别处）删掉的批注、改了状态的建议：下一次拆不会把旧的又带回来', () => {
  const doc = sample();
  const p = enterPlain(doc);
  // 又审了一遍：旧批注 n1 换成 n8；建议 g1 被点了「不改」
  doc.notes = doc.notes.filter((n) => n.id !== 'n1').concat([{ id: 'n8', beatId: 'b3', text: '新的一条批注', state: 'open' }]);
  doc.suggestions.find((g) => g.id === 'g1').state = 'rejected';
  assert.equal(p.type(p.baseText.replace('周屿：那封信是我写的。', '周屿：是我写的。')), true);
  assert.ok(!doc.notes.some((n) => n.id === 'n1'), '删掉的旧批注没回来');
  assert.ok(doc.notes.some((n) => n.id === 'n8'));
  assert.equal(doc.suggestions.find((g) => g.id === 'g1').state, 'rejected');
  // 字改回原样：正文回到切进来时的样子，批注 / 建议还是现在这一份
  assert.equal(p.type(p.baseText), true);
  assert.ok(M.sameBody(doc, p.snap));
  assert.ok(!doc.notes.some((n) => n.id === 'n1'));
  assert.equal(doc.suggestions.find((g) => g.id === 'g1').state, 'rejected');
});

test('删掉排在前面的一条再粘回来：它身上的建议放回原来的位置（单子的顺序不变）', () => {
  const doc = sample();
  doc.suggestions.push({ id: 'g5', kind: 'edit', beatId: 'b5', newText: '周屿：是我。', state: 'open', jobId: 'j5' });
  const before = copy(doc);
  const p = enterPlain(doc);
  assert.equal(p.type(cutBeat(p.baseText, 2)), true);
  assert.deepEqual(doc.suggestions.map((g) => g.id), ['g3', 'g5']);
  doc.suggestions.push({ id: 'g7', kind: 'edit', beatId: 'b4', newText: 'AI 后来加的', state: 'open', jobId: 'j7' });
  assert.equal(p.type(p.baseText), true);
  assert.deepEqual(doc.suggestions.map((g) => g.id), ['g1', 'g3', 'g5', 'g7']);
  doc.suggestions = doc.suggestions.filter((g) => g.id !== 'g7');
  assert.deepEqual(doc, before);
});

test('稿子里有框里放不下的东西（接讲钩里的回车、首尾空格、「室内」、地点里的｜、出处没写改没改）：只多敲空行，稿子一个字节都不变', () => {
  const odd = [
    (d) => { d.pickup = '上集结尾：\n见夏收到信'; },
    (d) => { d.hook = ' 留个钩子 '; },
    (d) => { d.title = '你认识\n的人'; },
    (d) => { d.scenes[0].io = '室内'; },
    (d) => { d.scenes[0].place = '客厅｜卧室'; },
    (d) => { d.scenes[1].place = '灯塔 '; },
    (d) => { d.scenes[0].beats[0].fidelity = null; },
  ];
  for (const make of odd) {
    for (const edit of [(t) => t + '\n', (t) => t + '\n\n\n', (t) => t.replace('△ 见夏跑上灯塔。', '△ 见夏跑上灯塔。  ')]) {
      const doc = sample();
      make(doc);
      const before = copy(doc);
      const p = enterPlain(doc);
      const text = edit(p.baseText);
      assert.notEqual(text, p.baseText);
      assert.equal(p.type(text), true);
      assert.deepEqual(doc, before);
      assert.equal(M.stepKind(doc, p.snap), 'keep');
    }
  }
});

test('真改了别的条：没动过的接讲钩、集名照原样留着（里面的回车不会被压成空格）', () => {
  const doc = sample();
  doc.pickup = '上集结尾：\n见夏收到信';
  doc.hook = ' 留个钩子 ';
  const p = enterPlain(doc);
  assert.equal(p.type(p.baseText.replace('周屿：那封信是我写的。', '周屿：是我写的。')), true);
  assert.equal(doc.pickup, '上集结尾：\n见夏收到信');
  assert.equal(doc.hook, ' 留个钩子 ');
  assert.equal(doc.title, '你认识的人');
  // 接讲钩自己改了：用框里改的
  assert.equal(p.type(p.baseText.replace('留个钩子', '换一个钩子')), true);
  assert.equal(doc.hook, '换一个钩子');
  assert.equal(doc.pickup, '上集结尾：\n见夏收到信');
});

// 把【n】那一条整块剪下来，粘到【m】那一条前面
function moveBeat(text, n, m) {
  const lines = text.split('\n');
  const a = lines.findIndex((l) => l.startsWith(`【${n}】`));
  let b = a + 1;
  while (b < lines.length && lines[b] !== '' && !/^【\d+】/.test(lines[b])) b++;
  const block = lines.slice(a, b);
  const rest = [...lines.slice(0, a), ...lines.slice(b)];
  const at = rest.findIndex((l) => l.startsWith(`【${m}】`));
  assert.ok(a >= 0 && at >= 0);
  return [...rest.slice(0, at), ...block, ...rest.slice(at)].join('\n');
}

test('把带锁的一条剪下来粘到别处（挪位置）：还是原来那一条，锁、出处、建议、批注都跟着走', () => {
  const doc = sample();
  const p = enterPlain(doc);
  const moved = moveBeat(p.baseText, 3, 5);            // 第 3 条（带锁）挪到第 2 场、第 5 条前面
  assert.notEqual(moved, p.baseText);
  assert.equal(p.type(moved), true);
  const order = M.flatBeats(doc).map((x) => x.beat.id);
  assert.deepEqual(order, ['b1', 'b2', 'b4', 'b3', 'b5']);
  const b3 = M.findBeat(doc, 'b3').beat;
  assert.equal(b3.locked, true);
  assert.equal(b3.origin, 'ai');
  assert.equal(b3.sec, 12);
  assert.ok(doc.suggestions.some((g) => g.id === 'g3' && g.beatId === 'b3'));
  assert.ok(doc.notes.some((n) => n.id === 'n1' && n.beatId === 'b3'));
  assert.equal(M.stepKind(doc, p.snap), 'push');
  // 再在别处打几个字、停手：挪过的那条还是它
  assert.equal(p.type(moved.replace('△ 见夏翻信。', '△ 见夏翻着信。')), true);
  assert.deepEqual(M.flatBeats(doc).map((x) => x.beat.id), ['b1', 'b2', 'b4', 'b3', 'b5']);
  assert.equal(M.findBeat(doc, 'b3').beat.locked, true);
  assert.ok(doc.suggestions.some((g) => g.id === 'g3') && doc.notes.some((n) => n.id === 'n1'));
  // 挪回原处：和切进来时一模一样
  assert.equal(p.type(p.baseText), true);
  assert.ok(M.sameBody(doc, p.snap));
});

test('两条换个位置：编号不重、不丢，各是各的', () => {
  const doc = sample();
  const p = enterPlain(doc);
  assert.equal(p.type(moveBeat(p.baseText, 2, 1)), true);   // 第 2 条挪到第 1 条前面
  assert.deepEqual(M.flatBeats(doc).map((x) => x.beat.id), ['b2', 'b1', 'b3', 'b4', 'b5']);
  assert.ok(doc.suggestions.some((g) => g.id === 'g1' && g.beatId === 'b2'));
  assert.equal(M.findBeat(doc, 'b1').beat.origin, 'ai');
});

// 把【n】那一条整块剪下来，粘到最后一场的末尾
function moveBeatToEnd(text, n) {
  const lines = text.split('\n');
  const a = lines.findIndex((l) => l.startsWith(`【${n}】`));
  let b = a + 1;
  while (b < lines.length && lines[b] !== '' && !/^【\d+】/.test(lines[b])) b++;
  const block = lines.slice(a, b);
  const rest = [...lines.slice(0, a), ...lines.slice(b)];
  let at = rest.findIndex((l) => /^（第\d+集完）/.test(l));
  assert.ok(a >= 0 && at > 0);
  while (at > 0 && rest[at - 1] === '') at--;
  return [...rest.slice(0, at), ...block, ...rest.slice(at)].join('\n');
}

// 【n】和【m】两块对调（n 在前）
function swapBeats(text, n, m) {
  const lines = text.split('\n');
  const span = (k) => {
    const a = lines.findIndex((l) => l.startsWith(`【${k}】`));
    let b = a + 1;
    while (b < lines.length && lines[b] !== '' && !/^【\d+】/.test(lines[b])) b++;
    return [a, b];
  };
  const [a1, b1] = span(n);
  const [a2, b2] = span(m);
  assert.ok(a1 >= 0 && a2 >= b1);
  return [...lines.slice(0, a1), ...lines.slice(a2, b2), ...lines.slice(b1, a2), ...lines.slice(a1, b1), ...lines.slice(b2)].join('\n');
}

const idsOf = (doc) => M.flatBeats(doc).map((x) => x.beat.id);

test('挪了一条、停手、再挪另一条：两条都还是原来那一条，锁、出处、建议、批注不丢也不串到别的条上', () => {
  const doc = sample();
  const p = enterPlain(doc);
  const before = copy(doc.scenes).flatMap((s) => s.beats);
  const t1 = moveBeatToEnd(p.baseText, 3);               // 带锁的第 3 条挪到最后
  assert.equal(p.type(t1), true);
  assert.deepEqual(idsOf(doc), ['b1', 'b2', 'b4', 'b5', 'b3']);
  const t2 = moveBeat(t1, 5, 1);                          // 再把第 5 条挪到最前面
  assert.equal(p.type(t2), true);
  assert.deepEqual(idsOf(doc), ['b5', 'b1', 'b2', 'b4', 'b3']);
  for (const old of before) assert.deepEqual(M.findBeat(doc, old.id).beat, old, old.id + ' 这一条本身一点没变');
  assert.deepEqual(doc.suggestions.map((g) => [g.id, g.beatId]), [['g1', 'b2'], ['g3', 'b3']]);
  assert.deepEqual(doc.notes.map((n) => [n.id, n.beatId]), [['n1', 'b3'], ['n2', null]]);
  // 一口气挪完两条（中间没停手）：结果一样
  const doc2 = sample();
  const p2 = enterPlain(doc2);
  assert.equal(p2.type(t2), true);
  assert.deepEqual(doc2.scenes, doc.scenes);
  assert.deepEqual(doc2.suggestions, doc.suggestions);
  // 挪完再删掉一条：别的条还是各是各的
  assert.equal(p.type(cutBeat(t2, 4)), true);
  assert.deepEqual(idsOf(doc), ['b5', 'b1', 'b2', 'b3']);
  assert.equal(M.findBeat(doc, 'b3').beat.locked, true);
  assert.equal(M.findBeat(doc, 'b5').beat.origin, 'ai');
});

test('不挨着的两条对调：编号、出处、建议都跟着字走；照改不会盖掉别的台词', () => {
  const doc = sample();
  const p = enterPlain(doc);
  assert.equal(p.type(swapBeats(p.baseText, 2, 5)), true);
  assert.deepEqual(idsOf(doc), ['b1', 'b5', 'b3', 'b4', 'b2']);
  assert.equal(M.findBeat(doc, 'b2').beat.text, '△ 见夏写名字。\n林见夏（低声）：阿婆……');
  assert.equal(M.findBeat(doc, 'b5').beat.text, '周屿：那封信是我写的。');
  assert.equal(M.findBeat(doc, 'b2').beat.origin, 'ai');
  assert.equal(M.findBeat(doc, 'b5').beat.origin, 'ai');
  assert.ok(doc.suggestions.some((g) => g.id === 'g1' && g.beatId === 'b2'));
  assert.ok(M.acceptSuggestion(doc, 'g1'));
  assert.equal(M.findBeat(doc, 'b2').beat.text, '△ 见夏写名字。\n林见夏：阿婆？');
  assert.equal(M.findBeat(doc, 'b5').beat.text, '周屿：那封信是我写的。', '周屿那句还在');
  // 换回来：和切进来时一模一样
  const doc2 = sample();
  const p2 = enterPlain(doc2);
  p2.type(swapBeats(p2.baseText, 2, 5));
  assert.equal(p2.type(p2.baseText), true);
  assert.ok(M.sameBody(doc2, p2.snap));
});

test('提示条上的「撤回」：只撤它说的那一步；纯文本里动过字、或者后面又有别的步（哪怕同名），不出手', () => {
  const hist = createHistory();
  hist.push({ n: 0 }, '打开');
  hist.push({ n: 1 }, '全部照改');
  const step = hist.stepId();
  let undone = 0;
  const V = { doc: {}, readOnly: false, hist, mode: 'beats', plain: { typed: false }, undo() { undone++; hist.undo(); } };
  const wb = createWb(V);
  assert.equal(wb.undoIf(null), false, '没给记号');
  assert.equal(wb.undoIf(step + 100), false, '栈顶不是这一步');
  assert.equal(undone, 0);
  V.mode = 'plain';
  V.plain.typed = true;
  assert.equal(wb.undoIf(step), false, '纯文本里动过字');
  assert.equal(undone, 0);
  V.plain.typed = false;
  assert.equal(wb.undoIf(step), true);
  assert.equal(undone, 1);
  assert.equal(wb.undoIf(step), false, '已经撤掉了，不能再撤一次');
  // 连着两次同名的一步：前一张提示条的「撤回」不能撤掉后一步
  hist.push({ n: 1 }, '照批注改');
  const first = hist.stepId();
  hist.push({ n: 2 }, '照批注改');
  const second = hist.stepId();
  assert.equal(wb.undoIf(first), false, '后面又有一步同名的');
  assert.equal(undone, 1);
  assert.equal(wb.undoIf(second), true);
  assert.equal(wb.undoIf(first), true, '后一步撤掉以后，前一步又在最上面了');
  assert.equal(undone, 3);
  hist.push({ n: 3 }, '全部照改');
  V.readOnly = true;
  assert.equal(wb.undoIf(hist.stepId()), false);
  assert.equal(undone, 3);
});

test('右栏「已全部照改 · 撤回」：纯文本里改过字时藏起来，点了也不出手', () => {
  const hist = createHistory();
  hist.push({ n: 0 }, '打开');
  hist.push({ n: 1 }, '全部照改');
  let undone = 0;
  const V = { doc: {}, readOnly: false, hist, mode: 'beats', plain: { typed: false }, undo() { undone++; } };
  const wb = createWb(V);
  assert.equal(wb.undoLabel, '全部照改');
  V.mode = 'plain';                                   // 只是切进纯文本看一眼
  assert.equal(wb.undoLabel, '全部照改');
  V.plain.typed = true;                               // 框里动过字：这时点撤销，收回的是这些字
  assert.equal(wb.undoLabel, null);
  assert.equal(wb.undo(), false);
  assert.equal(undone, 0);
  V.plain.typed = false;
  assert.equal(wb.undo(), true);
  assert.equal(undone, 1);
  V.readOnly = true;
  assert.equal(wb.undo(), false);
  assert.equal(undone, 1);
});

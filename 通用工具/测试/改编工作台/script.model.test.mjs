// 剧本稿纸的纯操作（js/views/script/model.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../改编工作台/js/views/script/model.js';
import { kit } from './tools/公用.mjs';
kit();   // 软件的公用零件（公用/*.js）：页面里 index.html 先引好的那几样，h()、请求、弹窗都靠它们

let seq = 0;
const newId = (p) => `${p}_t${++seq}`;

function sample() {
  return {
    episodeId: 'e002', rev: 3, status: 'draft', title: '你认识的人', pickup: '接', core: '讲', hook: '钩',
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
      { id: 'g1', kind: 'edit', beatId: 'b2', oldText: '△ 见夏写名字。\n林见夏（低声）：阿婆……', newText: '△ 见夏写名字。\n林见夏：阿婆？', state: 'open', jobId: 'j1' },
      { id: 'g2', kind: 'add', beatId: 'b4', newText: '△ 风很大。', state: 'open', jobId: 'j2' },
      { id: 'g3', kind: 'remove', beatId: 'b1', state: 'open', jobId: 'j2' },
      { id: 'g4', kind: 'edit', beatId: 'gone', newText: 'x', state: 'open' },
    ],
    notes: [
      { id: 'n1', beatId: 'b2', fix: '△ 见夏写名字。', state: 'open' },
      { id: 'n2', beatId: 'b5', fix: null, state: 'open' },
    ],
  };
}

test('flatBeats / findBeat 编号连着数', () => {
  const s = sample();
  assert.deepEqual(M.flatBeats(s).map((x) => x.no), [1, 2, 3, 4, 5]);
  const h = M.findBeat(s, 'b4');
  assert.equal(h.no, 4); assert.equal(h.si, 1); assert.equal(h.bi, 0);
  assert.equal(M.findBeat(s, 'nope'), null);
});

test('加一条、加一场、场开头加一条', () => {
  const s = sample();
  const b = M.addBeatAfter(s, 'b2', { newId, text: '△ 新的' });
  assert.equal(s.scenes[0].beats[2].id, b.id);
  assert.equal(b.origin, 'user');
  const { scene, beat } = M.addSceneAfter(s, 's1', { newId });
  assert.equal(s.scenes[1].id, scene.id);
  assert.equal(scene.beats[0].id, beat.id);
  const c = M.addBeatAtSceneStart(s, 's2', { newId });
  assert.equal(s.scenes[2].beats[0].id, c.id);
  // 空剧本：加一条会先建一场
  const e = { scenes: [] };
  M.addBeatAfter(e, null, { newId });
  assert.equal(e.scenes.length, 1);
  assert.equal(e.scenes[0].beats.length, 1);
});

test('删一条：指向它的建议和批注一起拿掉，撤销时原样回来', () => {
  const s = sample();
  const before = JSON.stringify(s);
  const info = M.deleteBeat(s, 'b2');
  assert.equal(info.no, 2);
  assert.ok(!M.findBeat(s, 'b2'));
  assert.ok(!s.suggestions.some((g) => g.beatId === 'b2'));
  assert.ok(!s.notes.some((n) => n.beatId === 'b2'));
  assert.ok(M.restoreBeat(s, info));
  assert.equal(JSON.stringify(s), before);
});

test('删一场再撤销', () => {
  const s = sample();
  const before = JSON.stringify(s);
  const info = M.deleteScene(s, 's2');
  assert.equal(s.scenes.length, 1);
  assert.ok(!s.suggestions.some((g) => g.beatId === 'b4'));
  M.restoreScene(s, info);
  assert.equal(JSON.stringify(s), before);
});

test('上移下移：同场里换位置，到边上跨场', () => {
  const s = sample();
  assert.ok(M.moveBeat(s, 'b2', -1));
  assert.deepEqual(s.scenes[0].beats.map((b) => b.id), ['b2', 'b1', 'b3']);
  assert.ok(!M.moveBeat(s, 'b2', -1));        // 第一条再往上不动
  assert.ok(M.moveBeat(s, 'b3', 1));           // 场末 → 下一场开头
  assert.deepEqual(s.scenes[1].beats.map((b) => b.id), ['b3', 'b4', 'b5']);
  assert.ok(M.moveBeat(s, 'b3', -1));          // 场首 → 上一场末尾
  assert.deepEqual(s.scenes[0].beats.map((b) => b.id), ['b2', 'b1', 'b3']);
  assert.ok(!M.moveBeat(s, 'b5', 1));
});

test('拖动：挪到别的场某一条前面 / 场尾', () => {
  const s = sample();
  assert.ok(M.moveBeatBefore(s, 'b1', 's2', 'b5'));
  assert.deepEqual(s.scenes[1].beats.map((b) => b.id), ['b4', 'b1', 'b5']);
  assert.ok(M.moveBeatBefore(s, 'b4', 's2', null));
  assert.deepEqual(s.scenes[1].beats.map((b) => b.id), ['b1', 'b5', 'b4']);
  assert.ok(!M.moveBeatBefore(s, 'b5', 's2', 'b4'));   // 原地不算
  assert.ok(M.moveBeatBefore(s, 'b2', 's2', 'b1'));   // 挪到那一场的最前面
  assert.equal(s.scenes[1].beats[0].id, 'b2');
});

test('拆条、并条、并场、挪场', () => {
  const s = sample();
  const t = s.scenes[0].beats[1].text;
  const pos = t.indexOf('\n');
  const nb = M.splitBeat(s, 'b2', pos, { newId });
  assert.equal(s.scenes[0].beats[1].text, '△ 见夏写名字。');
  assert.equal(nb.text, '林见夏（低声）：阿婆……');
  assert.equal(nb.src, 'c0004');
  assert.equal(M.splitBeat(s, 'b2', 0, { newId }), null);   // 拆出空条不算
  // 并回去
  const info = M.mergeBeatWithNext(s, 'b2');
  assert.ok(info);
  assert.equal(s.scenes[0].beats[1].text, t);
  // 并条时把指向被并掉那条的建议改指过来
  M.mergeBeatWithNext(s, 'b3');                // b3 + b4（跨场）
  assert.ok(!M.findBeat(s, 'b4'));
  assert.ok(s.suggestions.find((g) => g.id === 'g2').beatId === 'b3');
  assert.equal(M.findBeat(s, 'b3').beat.sec, null);
  assert.ok(M.mergeSceneWithPrev(s, 's2'));
  assert.equal(s.scenes.length, 1);
  assert.ok(!M.mergeSceneWithPrev(s, 's1'));
  const s2 = sample();
  assert.ok(M.moveScene(s2, 's2', -1));
  assert.equal(s2.scenes[0].id, 's2');
  assert.ok(!M.moveScene(s2, 's2', -1));
});

test('middleSplitPos 找中间那个换行', () => {
  assert.equal(M.middleSplitPos('aaaa\nb\nc'), 4);
  assert.equal(M.middleSplitPos('只有一行'), -1);
});

test('照改 edit / add / remove，撤回都能原样回去', () => {
  for (const gid of ['g1', 'g2', 'g3']) {
    const s = sample();
    const before = JSON.stringify(s);
    const info = M.acceptSuggestion(s, gid, { newId });
    assert.ok(info, gid);
    assert.equal(s.suggestions.find((g) => g.id === gid)?.state ?? 'accepted', 'accepted');
    M.revertAccept(s, info);
    assert.equal(JSON.stringify(s), before, gid);
  }
  const s = sample();
  M.acceptSuggestion(s, 'g1', { newId });
  assert.equal(M.findBeat(s, 'b2').beat.text, '△ 见夏写名字。\n林见夏：阿婆？');
  assert.equal(M.findBeat(s, 'b2').beat.origin, 'user');
  M.acceptSuggestion(s, 'g2', { newId });
  assert.equal(s.scenes[1].beats[1].text, '△ 风很大。');
  M.acceptSuggestion(s, 'g3', { newId });
  assert.ok(!M.findBeat(s, 'b1'));
  assert.equal(M.acceptSuggestion(s, 'g1'), null);   // 已经照改过
});

test('看得见的建议：只要开着且条还在的；全部照改 / 不改按任务', () => {
  const s = sample();
  const vis = M.visibleSuggestions(s);
  assert.deepEqual([...vis.keys()].sort(), ['b1', 'b2', 'b4']);
  assert.equal(M.openSuggestionCount(s), 3);
  assert.equal(M.openSuggestionCount(s, 'j2'), 2);
  assert.equal(M.rejectAll(s, 'j2'), 2);
  assert.equal(M.openSuggestionCount(s), 1);
  assert.equal(M.acceptAll(s, null, { newId }), 1);
  assert.equal(M.openSuggestionCount(s), 0);
  assert.equal(M.pruneOrphans(s), 1);       // g4 指向不存在的条
});

test('批注：照批注改、看过了', () => {
  const s = sample();
  assert.ok(M.applyNoteFix(s, 'n1'));
  assert.equal(M.findBeat(s, 'b2').beat.text, '△ 见夏写名字。');
  assert.equal(s.notes[0].state, 'done');
  assert.ok(!M.applyNoteFix(s, 'n2'));      // 没有现成改法
  assert.ok(M.setNoteState(s, 'n2', 'dismissed'));
  assert.ok(!M.setNoteState(s, 'n2', 'whatever'));
});

test('快照：正文整份回去，快照之后 AI 新加的建议留着，指向没了的条的拿掉', () => {
  const s = sample();
  const snap = M.snapshot(s);
  M.deleteBeat(s, 'b2');
  M.findBeat(s, 'b1').beat.text = '改了';
  s.suggestions.push({ id: 'g9', kind: 'edit', beatId: 'b5', newText: 'AI 后来加的', state: 'open' });
  M.applySnapshot(s, snap);
  assert.ok(M.findBeat(s, 'b2'));
  assert.equal(M.findBeat(s, 'b1').beat.text, '△ 见夏翻信。\n字幕：下一个是你。');
  assert.ok(s.suggestions.some((g) => g.id === 'g9'));
  assert.ok(s.suggestions.some((g) => g.id === 'g1'));
  assert.ok(!s.suggestions.some((g) => g.id === 'g4'));
  assert.ok(M.sameBody(s, snap));
});

test('这一下该怎么记（stepKind）：正文变了记新的一步，只是建议 / 批注变了就地换，一样就不动', () => {
  const s = sample();
  const cur = M.snapshot(s);
  assert.equal(M.stepKind(s, cur), 'keep');
  s.notes.push({ id: 'n9', beatId: 'b5', fix: 'AI 后来加的', state: 'open' });
  assert.equal(M.stepKind(s, cur), 'refresh');
  s.suggestions[0].state = 'accepted';
  assert.equal(M.stepKind(s, cur), 'refresh');
  M.findBeat(s, 'b1').beat.text = '改了';
  assert.equal(M.stepKind(s, cur), 'push');
  // 快照里没带建议 / 批注（老数据）：当成空的，不报错
  const bare = sample(); delete bare.suggestions; delete bare.notes;
  assert.equal(M.stepKind(bare, M.snapshot(bare)), 'keep');
});

test('AI 加了批注以后：改一条 → 撤销 → 重做，改的字回得来（撤销栈不能被「换成最新的样子」清掉）', async () => {
  const { createHistory } = await import('../../改编工作台/js/core/undo.js');
  const hist = createHistory();
  const doc = sample();
  // 和 script.js 的 V.commitStep 一个写法
  const commit = (label = '改字') => {
    const cur = hist.current();
    if (!cur) { hist.push(M.snapshot(doc), '打开'); return; }
    const kind = M.stepKind(doc, cur);
    if (kind === 'push') hist.push(M.snapshot(doc), label);
    else if (kind === 'refresh') hist.replace(M.snapshot(doc));
  };
  commit();                                                          // 打开
  // AI 审了一遍，加了一条批注（不进撤销栈）
  doc.notes.push({ id: 'n9', beatId: 'b5', fix: 'AI 后来加的', state: 'open' });
  // 改第 1 条，写完
  M.findBeat(doc, 'b1').beat.text = '△ 见夏翻信，手在抖。';
  commit('改第 1 条');
  // 撤销
  commit();
  M.applySnapshot(doc, hist.undo());
  assert.equal(M.findBeat(doc, 'b1').beat.text, '△ 见夏翻信。\n字幕：下一个是你。');
  assert.ok(doc.notes.some((n) => n.id === 'n9'), 'AI 的批注留着');
  // 这时候不管谁再「记一下」（点重做、切到纯文本都会先记一下），能重做的那一步都得还在
  commit();
  assert.equal(hist.canRedo(), true);
  assert.equal(hist.redoLabel(), '改第 1 条');
  M.applySnapshot(doc, hist.redo());
  assert.equal(M.findBeat(doc, 'b1').beat.text, '△ 见夏翻信，手在抖。');
  // 再撤销一次，照样回得去；这一步换成了带批注的样子
  commit();
  M.applySnapshot(doc, hist.undo());
  assert.equal(M.findBeat(doc, 'b1').beat.text, '△ 见夏翻信。\n字幕：下一个是你。');
  assert.ok(hist.current().notes.some((n) => n.id === 'n9'));
  assert.equal(hist.canUndo(), false);
});

test('名字顺序、颜色、标签颜色', () => {
  const s = sample();
  const names = M.nameOrder(s, { people: ['周屿', '林见夏', '船长'] });
  assert.deepEqual(names, ['林见夏', '陈阿婆', '周屿', '船长']);
  const who = M.whoClassMap(names);
  assert.equal(who.get('林见夏'), 'who-1');
  assert.equal(who.get('船长'), 'who-4');
  const tags = M.tagClassMap(s);
  assert.equal(tags.get('现在'), 'g-chip--tag1');   // 12-14 起类名带 g-（和软件的零件分开）
  assert.equal(tags.get('过去'), 'g-chip--tag2');
});

test('Tab 起台词的几个判断', () => {
  assert.deepEqual(M.lineStartInfo('△ 走\n', 4), { lineStart: 4, atStart: true, before: '' });
  assert.equal(M.lineStartInfo('△ 走', 2).atStart, false);
  assert.equal(M.lineStartInfo('', 0).atStart, true);
  assert.equal(M.lastSpeakerBefore('林见夏：你好\n△ 走\n', 9), '林见夏');
  assert.equal(M.lastSpeakerBefore('△ 走', 3), null);
  assert.equal(M.firstSpeakerIndex(['林见夏', '周屿'], '林见夏'), 1);
  assert.equal(M.firstSpeakerIndex(['林见夏', '周屿'], null), 0);
  assert.equal(M.firstSpeakerIndex([], null), -1);
});

// 点在显示的字上 → 打字框里的位置：页面用的是 look.lineCaret（l3.paper.test.mjs 里测）
test('第几行开头在哪、显示的是哪几行', () => {
  assert.equal(M.lineStartOffset('ab\ncd\nef', 2), 6);
  assert.deepEqual(M.displayLines('△ 一\n\n林见夏：二').map((x) => x.li), [0, 2]);
});

test('时长小标签：估算 / 人定 / 超了', () => {
  const st = { beatWarnSec: 12, beatMaxSec: 15 };
  assert.equal(M.beatSecInfo({ text: '△ 走。', sec: null }, st).label, '约 3 秒');
  const m = M.beatSecInfo({ text: '△ 走。', sec: 13 }, st);
  assert.equal(m.label, '13 秒'); assert.ok(m.manual); assert.ok(m.over); assert.ok(!m.over2);
  assert.ok(M.beatSecInfo({ text: '△ 走。', sec: 20 }, st).over2);
  // 空的一条算 0 秒，稿纸上写「—」，定过的时长也不算（规格 16.2 第 8 条）
  const e = M.beatSecInfo({ text: '', sec: 20 }, st);
  assert.equal(e.label, '—'); assert.equal(e.sec, 0); assert.ok(e.empty); assert.ok(!e.over && !e.over2);
  assert.equal(M.beatSecInfo({ text: '  \n', sec: null }, st).label, '—');
  const b = { sec: null };
  assert.ok(M.setBeatSec(b, '9'));
  assert.equal(b.sec, 9);
  assert.ok(M.setBeatSec(b, null));
  assert.equal(b.sec, null);
});

test('粘贴：两个条号或三段以上才算好几条；拆的时候前后的字接上', () => {
  assert.equal(M.splitPasted('一句话'), null);
  assert.equal(M.splitPasted('第一段\n\n第二段'), null);
  assert.deepEqual(M.splitPasted('一\n\n二\n\n\n三'), ['一', '二', '三']);
  assert.deepEqual(M.splitPasted('【1】〔第5章〕\n△ 甲\n【2】〔新编〕\n△ 乙'), ['△ 甲', '△ 乙']);
  const s = sample();
  const b = M.findBeat(s, 'b4').beat;
  b.text = '前面' + 'X1\n\nX2\n\nX3' + '后面';
  const added = M.splitBeatByPaste(s, 'b4', 2, 'X1\n\nX2\n\nX3'.length, ['X1', 'X2', 'X3'], { newId });
  assert.equal(added.length, 2);
  assert.deepEqual(s.scenes[1].beats.slice(0, 3).map((x) => x.text), ['前面\nX1', 'X2', 'X3\n后面']);
});

test('左栏状态、写后面几集、正在写哪一集、章号范围', () => {
  assert.equal(M.episodeRowState(null).text, '还没写');
  assert.equal(M.episodeRowState({ status: 'final' }).dot, 'g-dot--final');
  assert.equal(M.episodeRowState({ status: 'edited' }).text, '改到一半');
  assert.equal(M.episodeRowState({ status: 'draft' }, { busy: true }).text, 'AI 正在写…');
  const eps = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'].map((id) => ({ id }));
  assert.deepEqual(M.nextUnwritten(eps, new Set(['e1', 'e2']), 'e2'), ['e3', 'e4', 'e5']);
  assert.deepEqual(M.nextUnwritten(eps, new Set(['e4', 'e5', 'e6']), 'e5'), ['e1', 'e2', 'e3']);
  assert.equal(M.writingEpisodeOf({ type: 'write', state: 'running', params: { episodeIds: ['e3', 'e4'] }, progress: { done: 1 } }), 'e4');
  assert.equal(M.writingEpisodeOf({ type: 'write', state: 'queued', params: { episodeIds: ['e3'] }, progress: { done: 0 } }), null);
  assert.equal(M.chapterRangeText([5, 6]), '原著第 5–6 章');
  assert.equal(M.chapterRangeText([3, 1, 2, 7]), '原著第 1–3、7 章');
  assert.equal(M.chapterRangeText([]), '');
});

test('空稿：一场一条，接讲钩从大纲来', () => {
  const s = M.emptyScript({ eid: 'e004', episode: { id: 'e004', title: '潮位表', pickup: 'p', core: 'c', hook: 'h', places: ['码头'], planHash: 'abc' }, newId });
  assert.equal(s.scenes.length, 1);
  assert.equal(s.scenes[0].beats.length, 1);
  assert.equal(s.scenes[0].place, '码头');
  assert.equal(s.basedOnPlanHash, 'abc');
  assert.equal(s.status, 'edited');
});

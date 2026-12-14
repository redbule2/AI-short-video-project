// 分集大纲的纯操作（js/views/plan/model.js）
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../改编工作台/js/views/plan/model.js';

const ch = (n, extra = {}) => ({ id: 'c' + String(n).padStart(4, '0'), order: n, no: n, title: '第' + n + '章', kind: '正文', hidden: false, ...extra });
const chapters = { chapters: [ch(1), ch(2), ch(3), ch(4, { kind: '其他', title: '上架感言' }), ch(5), ch(6), ch(7), ch(8), ch(9, { hidden: true, no: null }), ch(10, { no: 9 })] };
const visible = M.visibleChapters(chapters);
const ep = (id, chs, extra = {}) => ({ id, no: 0, title: '题' + id, chapters: chs.map((n) => 'c' + String(n).padStart(4, '0')), pickup: '接' + id, core: '讲' + id, hook: '钩' + id, hookType: '悬念', people: ['甲'], places: ['甲地'], notes: [], targetSec: 120, locked: false, link: { state: 'ok', note: '' }, planHash: 'h' + id, ...extra });
const plan = () => ({ rev: 3, nextId: 4, params: {}, decided: ['一'], skipped: ['c0004'],
  episodes: [ep('e001', [1, 2, 3]), ep('e002', [5, 6]), ep('e003', [7])] });

test('可见章、读到哪、章号标签', () => {
  assert.equal(visible.length, 9);
  const r = M.readInfo(visible, ['c0008', 'c0010']);
  assert.equal(r.readCount, 7);
  assert.equal(r.lastReadNo, 7);
  const idx = M.chapterIndex(visible);
  assert.equal(M.rangeLabel(['c0001', 'c0002', 'c0003'], idx), '第 1–3 章');
  assert.equal(M.rangeLabel(['c0005'], idx), '第 5 章');
  assert.equal(M.rangeLabel(['c0003', 'c0001', 'c0002', 'c0006', 'c0007'], idx), '第 1–3、6–7 章');
  assert.equal(M.rangeLabel([], idx), '没选章');
  assert.equal(M.rangeLabel(['c0010'], idx), '第 9 章', '隐藏章之后用显示章号');
  assert.deepEqual(M.usedSpan(plan(), idx), { fromNo: 1, toNo: 7, maxIdx: 6 });
});

test('接着往下分：从用到的最后一章之后开始，跳过 skipped，超出已读给 -1', () => {
  const p = plan();
  assert.equal(M.appendStart(p, visible, 8), 7);
  assert.equal(M.appendStart(p, visible, 6), -1, '读过的都分完了');
  const p2 = { ...p, episodes: [ep('e001', [1, 2, 3])] };
  assert.equal(M.appendStart(p2, visible, 8), 4, '第 4 章是 skipped，从第 5 章开始');
  assert.equal(M.appendStart({ episodes: [] }, visible, 2), 0);
});

test('拆成两集：按章对半；一章时复制；不改传进来的那份', () => {
  const p = plan();
  const snap = JSON.stringify(p);
  const r = M.splitEpisode(p, 'e001');
  assert.equal(JSON.stringify(p), snap);
  assert.equal(r.newId, 'e004');
  assert.equal(r.plan.nextId, 5);
  assert.deepEqual(r.plan.episodes.map((e) => e.id), ['e001', 'e004', 'e002', 'e003']);
  assert.deepEqual(r.plan.episodes[0].chapters, ['c0001', 'c0002']);
  assert.deepEqual(r.plan.episodes[1].chapters, ['c0003']);
  assert.deepEqual(r.plan.episodes.map((e) => e.no), [1, 2, 3, 4]);
  assert.equal(r.plan.episodes[1].link.state, 'unknown');
  assert.equal(r.plan.episodes[1].locked, false);
  const one = M.splitEpisode(p, 'e003');
  assert.deepEqual(one.plan.episodes[3].chapters, ['c0007']);
  assert.equal(one.plan.episodes[3].core, '讲e003');
  assert.equal(M.splitEpisode(p, 'nope'), null);
  // 锁着的集拆出来的新集不锁
  const p3 = plan(); p3.episodes[0].locked = true;
  assert.equal(M.splitEpisode(p3, 'e001').plan.episodes[1].locked, false);
});

test('和下一集合并', () => {
  const p = plan();
  p.episodes[1].people = ['乙', '甲'];
  const r = M.mergeWithNext(p, 'e001');
  assert.equal(r.removedId, 'e002');
  const a = r.plan.episodes[0];
  assert.deepEqual(a.chapters, ['c0001', 'c0002', 'c0003', 'c0005', 'c0006']);
  assert.equal(a.pickup, '接e001');
  assert.equal(a.core, '讲e001；讲e002');
  assert.equal(a.hook, '钩e002');
  assert.deepEqual(a.people, ['甲', '乙']);
  assert.deepEqual(r.plan.episodes.map((e) => e.no), [1, 2]);
  assert.equal(M.mergeWithNext(p, 'e003'), null, '最后一集没有下一集');
});

test('上移下移、删除', () => {
  const p = plan();
  assert.deepEqual(M.moveEpisode(p, 'e002', -1).episodes.map((e) => e.id), ['e002', 'e001', 'e003']);
  assert.deepEqual(M.moveEpisode(p, 'e002', 1).episodes.map((e) => e.id), ['e001', 'e003', 'e002']);
  assert.equal(M.moveEpisode(p, 'e001', -1), null);
  assert.equal(M.moveEpisode(p, 'e003', 1), null);
  const d = M.deleteEpisode(p, 'e002');
  assert.equal(d.index, 1);
  assert.equal(d.removed.id, 'e002');
  assert.deepEqual(d.plan.episodes.map((e) => [e.id, e.no]), [['e001', 1], ['e003', 2]]);
});

test('改章节范围：越界、倒着、和别的集重叠、跳过的章', () => {
  const p = plan();
  assert.match(M.setRange(p, 'e002', 5, 99, visible).error, /1 到 9/);
  assert.match(M.setRange(p, 'e002', 6, 5, visible).error, /不能比结束的大/);
  assert.match(M.setRange(p, 'e002', 3, 6, visible).error, /第 3 章已经在第 1 集里了/);
  assert.match(M.setRange(p, 'e002', 'x', 6, visible).error, /数字/);
  const ok = M.setRange(p, 'e002', 4, 6, visible);
  assert.deepEqual(ok.plan.episodes[1].chapters, ['c0005', 'c0006'], 'skipped 的第 4 章不算进去');
  const grow = M.setRange(p, 'e003', 7, 9, visible);
  assert.deepEqual(grow.plan.episodes[2].chapters, ['c0007', 'c0008', 'c0010'], '隐藏的章不算，第 9 章是 c0010');
  // 一章拆成两集后，两集共用这一章，各自改范围不报错
  const sp = M.splitEpisode(p, 'e003').plan;
  assert.ok(M.setRange(sp, 'e003', 7, 7, visible).plan);
  assert.ok(M.setRange(sp, 'e004', 7, 8, visible).plan);
});

test('撤销 / 重做：编剧之后改的字留着', () => {
  const p = plan();
  const before = p.episodes;
  const after = M.splitEpisode(p, 'e001').plan.episodes;
  // 拆完之后编剧改了第 3 集（e002）的讲
  const current = structuredClone(after);
  current[2].core = '新的讲';
  const undone = M.revertStep(before, after, current);
  assert.deepEqual(undone.map((e) => e.id), ['e001', 'e002', 'e003']);
  assert.deepEqual(undone[0].chapters, ['c0001', 'c0002', 'c0003']);
  assert.equal(undone[1].core, '新的讲', '撤销拆分不冲掉后来改的字');
  const redone = M.revertStep(after, before, undone);
  assert.deepEqual(redone.map((e) => e.id), ['e001', 'e004', 'e002', 'e003']);
  assert.equal(redone[2].core, '新的讲');
  // 删了再撤销
  const del = M.deleteEpisode(p, 'e002').plan.episodes;
  assert.deepEqual(M.revertStep(before, del, del).map((e) => e.id), ['e001', 'e002', 'e003']);
  // 存过一次以后服务端重算了 no / planHash / link：不算编剧改过，照样能撤
  const saved = structuredClone(after);
  saved.forEach((e, i) => { e.planHash = 'srv' + i; e.link = { state: i ? 'unknown' : 'ok', note: '' }; });
  const undone2 = M.revertStep(before, after, saved);
  assert.deepEqual(undone2.map((e) => e.id), ['e001', 'e002', 'e003']);
  assert.equal(undone2[1].planHash, 'srv2', '服务端字段从现在那份带回来');
  // 拆出来的那集又被改过 → 撤不回去（返回 null，界面提示）
  const cur2 = structuredClone(after); cur2[1].hook = '改过';
  assert.equal(M.revertStep(before, after, cur2), null);
  // 之后结构又在别处变了（AI 接着往下分）→ 撤不回去
  const cur3 = structuredClone(after); cur3.push(ep('e009', [8]));
  assert.equal(M.revertStep(before, after, cur3), null);
});

test('重出一集的撤销：只放回大纲字段', () => {
  const p = plan();
  const before = structuredClone(p.episodes[1]);
  p.episodes[1].title = 'AI 新标题'; p.episodes[1].core = 'AI 新讲'; p.episodes[1].locked = true;
  const r = M.restoreEpisode(p, before);
  assert.equal(r.episodes[1].title, '题e002');
  assert.equal(r.episodes[1].core, '讲e002');
  assert.equal(r.episodes[1].locked, true, '锁定不在重出的字段里，不动');
  assert.equal(M.restoreEpisode(p, { id: 'nope' }), null);
});

test('章节尺：每集一段、没用上的章斜纹、不连着的集分两段', () => {
  const p = plan();
  p.episodes[2].chapters = ['c0007'];
  p.episodes[1].chapters = ['c0005', 'c0008'];   // 第 2 集跳过了第 6、7 章里的 6
  const segs = M.rulerSegments(p, visible, 7);
  assert.deepEqual(segs.map((s) => [s.kind, s.epId, s.fromNo, s.toNo]), [
    ['ep', 'e001', 1, 3], ['skip', null, 4, 4], ['ep', 'e002', 5, 5], ['skip', null, 6, 6], ['ep', 'e003', 7, 7], ['ep', 'e002', 8, 8],
  ]);
  assert.equal(M.skipLabel(segs[1]), '第 4 章没用上（上架感言）');
  // 读到第 9 章但只用到第 7 章：后面没用上的已读章也画出来
  const segs2 = M.rulerSegments(plan(), visible, 8);
  assert.deepEqual(segs2.slice(-1).map((s) => [s.kind, s.fromNo, s.toNo]), [['skip', 8, 9]]);
  assert.equal(M.rulerUnit(10, 800), 18);
  assert.equal(M.rulerUnit(1000, 800), 4);
  assert.equal(M.rulerUnit(100, 800), 8);
});

test('剧本状态、写剧本任务、整批重出的数', () => {
  assert.equal(M.scriptStatus(undefined).label, '剧本没写');
  assert.equal(M.scriptStatus({ status: 'draft' }).label, 'AI 初稿');
  assert.equal(M.scriptStatus({ status: 'edited' }).label, '剧本改过');
  assert.equal(M.scriptStatus({ status: 'final' }).label, '剧本已定稿');
  assert.equal(M.scriptStatus({ status: 'edited', stale: true }).label, '大纲在这之后改过');
  assert.equal(M.scriptStatus({ status: 'draft' }, { staleLocal: true }).key, 'stale');
  assert.equal(M.scriptStatus(undefined, { writing: 'now' }).label, 'AI 正在写');
  const w = M.writingMap([
    { type: 'write', state: 'running', params: { episodeIds: ['e001', 'e002', 'e003'] }, progress: { done: 1, total: 3 } },
    { type: 'write', state: 'done', params: { episodeIds: ['e004'] }, progress: { done: 1 } },
    { type: 'plan', state: 'running', params: {} },
  ]);
  assert.deepEqual([...w], [['e002', 'now'], ['e003', 'queued']]);
  const p = plan(); p.episodes[0].locked = true;
  assert.deepEqual(M.redoCounts(p, new Map([['e001', {}], ['e002', {}]])), { unlocked: 2, locked: 1, written: 1 });
  assert.equal(M.fmtLen(120), '2 分钟');
  assert.equal(M.fmtLen(90), '1 分 30 秒');
  assert.ok(M.touchesHash('pickup') && !M.touchesHash('hookType'));
});

test('200 集的拆并移删也快', () => {
  const big = { nextId: 201, episodes: Array.from({ length: 200 }, (_, i) => ep('e' + String(i + 1).padStart(3, '0'), [i + 1])) };
  const t0 = Date.now();
  let p = big;
  for (let k = 0; k < 20; k++) p = M.moveEpisode(p, p.episodes[100].id, 1);
  p = M.splitEpisode(p, 'e050').plan;
  p = M.mergeWithNext(p, 'e010').plan;
  p = M.deleteEpisode(p, 'e150').plan;
  assert.equal(p.episodes.length, 199);
  assert.ok(Date.now() - t0 < 1500);
});

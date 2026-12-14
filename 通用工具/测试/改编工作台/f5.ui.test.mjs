// F5：界面这一头的纯逻辑（换切法挡住、换回去的确认话、整批再出的确认话、演示模式的分集、任务条的估时）
import test from 'node:test';
import assert from 'node:assert/strict';
import { blockingJob, RESPLIT_BLOCKED_MSG, RESPLIT_BLOCK_STATES } from '../../改编工作台/js/views/source/model.js';
import { undoWarn, BIBLE_EDITED_WARN } from '../../改编工作台/js/views/source/resplit.js';

test('18.3-1 有任务没结束（五种状态）就挡住换切法，结束了不挡', () => {
  assert.deepEqual(RESPLIT_BLOCK_STATES, ['running', 'queued', 'waiting', 'pausing', 'paused']);
  for (const state of RESPLIT_BLOCK_STATES) {
    for (const type of ['read', 'bible', 'plan', 'write']) assert.ok(blockingJob([{ type, state }]), type + ' ' + state);
  }
  for (const state of ['done', 'error', 'canceled', 'cancelled']) assert.equal(blockingJob([{ type: 'read', state }]), null, state);
  assert.equal(blockingJob(null), null);
  assert.equal(blockingJob([]), null);
  assert.equal(RESPLIT_BLOCKED_MSG, 'AI 的任务还没结束（或者暂停着）。先在右上角把它取消，再换切法。');
});

test('18.3-2 换回原来的切法：档案进过回收站又改过 → 一定要问，多说那一句', () => {
  // 没读过新章、档案也没改过：不问（和原来一样）
  assert.equal(undoWarn({ readAfter: 0 }), '');
  assert.equal(undoWarn({ readAfter: 0, bibleBackedUp: true, bibleEditedAfter: false }), '');
  assert.equal(undoWarn({ readAfter: 0, bibleBackedUp: false, bibleEditedAfter: true }), '');
  // readAfter 是 0 也要问
  assert.equal(undoWarn({ readAfter: 0, bibleBackedUp: true, bibleEditedAfter: true }), BIBLE_EDITED_WARN);
  assert.equal(BIBLE_EDITED_WARN, '重切之后改过的故事档案会进回收站，换回重切前的那一份。');
  // 两样都有：两句都说
  const w = undoWarn({ readAfter: 3, bibleBackedUp: true, bibleEditedAfter: true });
  assert.match(w, /读过的 3 章会进回收站/);
  assert.ok(w.endsWith(BIBLE_EDITED_WARN));
  // 只读过：照旧
  assert.match(undoWarn({ readAfter: 2 }), /读过的 2 章/);
});

import * as M from '../../改编工作台/js/views/plan/model.js';

test('18.3-3/4 整批再出一版：留着上一版时多一行；对不上的剧本说去『旧稿』里看', () => {
  assert.equal(M.prevTrashLine(null), '');
  assert.equal(M.prevTrashLine({ episodes: [] }), '');
  assert.equal(M.prevTrashLine({ at: 'x', episodes: [{}, {}, {}] }), '现在留着的上一版方案（3 集）会进回收站。');
  assert.equal(M.writtenNote(0), '');
  assert.equal(M.writtenNote(2), '已经写了 2 集剧本。新方案出来后，它们会按章节对到新的集上，并标上「大纲改过」；对不上的留着不删，在剧本页左边最底下的『旧稿』里能看到。');
  assert.equal(M.unmatchedNote(''), '');
  const um = M.unmatchedText([{ no: 2, title: '你认识的人' }]);
  assert.equal(M.unmatchedNote(um), '有剧本的旧集里，第 2 集「你认识的人」对不上新方案。对不上的留着不删，在剧本页左边最底下的『旧稿』里能看到。');
  assert.doesNotMatch(M.unmatchedNote(um) + M.writtenNote(1), /换回上一版方案就能看到/);
});

test('18.4-8 演示模式出的分集：只在现在不是演示时认出来', () => {
  const plan = { episodes: [{ id: 'e001', engine: 'mock' }, { id: 'e002', engine: 'claude' }, { id: 'e003' }] };
  assert.deepEqual(M.demoEpisodes(plan, 'claude').map((e) => e.id), ['e001']);
  assert.deepEqual(M.demoEpisodes(plan, 'mock'), []);
  assert.deepEqual(M.demoEpisodes(plan, undefined), []);
  assert.deepEqual(M.demoEpisodes({ episodes: [{ id: 'e1', engine: 'claude' }] }, 'claude'), []);
  assert.equal(M.DEMO_PLAN_NOTE, '这份分集是演示模式出的示意内容，不是 AI 真读出来的');
});

test('18.4-8 重出一集：采纳结果带上 engine；撤销放回 before 时 engine 也放回（没有就去掉）', () => {
  const ep = { id: 'e001', title: '旧', core: '旧的讲', engine: 'mock' };
  M.applyEpisodeFields(ep, { title: '新', core: '新的讲', engine: 'claude' });
  assert.equal(ep.engine, 'claude');
  assert.equal(ep.title, '新');
  const plan = { episodes: [{ id: 'e001', title: '新', engine: 'claude' }] };
  const back = M.restoreEpisode(plan, { id: 'e001', title: '旧', engine: 'mock' });
  assert.equal(back.episodes[0].engine, 'mock');
  assert.equal(back.episodes[0].title, '旧');
  assert.equal(plan.episodes[0].engine, 'claude', '不改传进来的那份');
  const back2 = M.restoreEpisode(plan, { id: 'e001', title: '旧' });
  assert.equal('engine' in back2.episodes[0], false);
});

import { remainText, metaText } from '../../改编工作台/js/views/jobs.js';

test('18.2-6 写剧本的任务条：有 etaSec 照通读的办法；没有 etaSec、还剩好几集时写「还剩 N 集」不写「马上就好」', () => {
  const now = Date.parse('2026-12-12T10:00:00');
  const at = (sec) => { const d = new Date(now - sec * 1000); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
  // 有 etaSec：和通读一样
  const w = { type: 'write', state: 'running', startedAt: at(60), progress: { done: 1, total: 6, etaSec: 300 } };
  const r = { type: 'read', state: 'running', startedAt: at(60), progress: { done: 1, total: 6, etaSec: 300 } };
  assert.equal(remainText(w, now), '大约还要 5 分钟');
  assert.equal(remainText(w, now), remainText(r, now));
  // 没有 etaSec、按已用时间推出来不到 1 分钟，但还剩 5 集
  const fast = { type: 'write', state: 'running', startedAt: at(5), progress: { done: 1, total: 6 } };
  assert.equal(remainText(fast, now), '还剩 5 集');
  // 一集都还没写完、没有 etaSec
  assert.equal(remainText({ type: 'write', state: 'running', startedAt: at(5), progress: { done: 0, total: 4 } }, now), '还剩 4 集');
  // 只剩最后一集：照旧可以说马上就好
  assert.equal(remainText({ type: 'write', state: 'running', startedAt: at(5), progress: { done: 5, total: 6 } }, now), '马上就好');
  // 推出来要好几分钟的：照旧说分钟
  assert.equal(remainText({ type: 'write', state: 'running', startedAt: at(600), progress: { done: 1, total: 3 } }, now), '大约还要 20 分钟');
  // 通读没有 etaSec 的老办法不变
  assert.equal(remainText({ type: 'read', state: 'running', startedAt: at(5), progress: { done: 1, total: 6 } }, now), '马上就好');
  assert.doesNotMatch(metaText({ type: 'write', state: 'running', startedAt: at(5), progress: { done: 1, total: 6, note: '正在写第 2 集' } }), /马上就好/);
});

// F6：剧本页第二轮修补的纯逻辑（js/views/script/model.js）
// 暂停着不说「排队」（规格 18.4 第 6 条）、示意稿（18.4 第 8 条）、旧稿（18.3 第 4 条）
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../../改编工作台/js/views/script/model.js';
import { kit } from './tools/公用.mjs';
kit();   // 软件的公用零件（公用/*.js）：页面里 index.html 先引好的那几样，h()、请求、弹窗都靠它们

const job = (state, done = 0, doneIds = [], ids = ['e1', 'e2', 'e3', 'e4']) => ({ id: 'j1', type: 'write', state, params: { episodeIds: ids }, progress: { done, total: ids.length, doneIds } });

test('写剧本任务里每一集的状态：跑着 / 排着 / 暂停着 / 写完了', () => {
  const run = job('running', 1, ['e1']);
  assert.equal(M.writeJobEpisodeState(run, 'e1'), null);       // 写完了
  assert.equal(M.writeJobEpisodeState(run, 'e2'), 'busy');
  assert.equal(M.writeJobEpisodeState(run, 'e3'), 'queued');
  assert.equal(M.writeJobEpisodeState(run, 'e9'), null);       // 不在里面
  const paused = job('paused', 1, ['e1']);
  assert.equal(M.writeJobEpisodeState(paused, 'e1'), null);
  assert.equal(M.writeJobEpisodeState(paused, 'e2'), 'paused'); // 写到一半停的那一集也是「暂停着」
  assert.equal(M.writeJobEpisodeState(paused, 'e4'), 'paused');
  const pausing = job('pausing', 1, ['e1']);
  assert.equal(M.writeJobEpisodeState(pausing, 'e2'), 'busy');  // 手上那一集还在收尾
  assert.equal(M.writeJobEpisodeState(pausing, 'e3'), 'paused');
  assert.equal(M.writeJobEpisodeState(job('queued'), 'e1'), 'queued');
  assert.equal(M.writeJobEpisodeState(job('waiting', 2, ['e1', 'e2']), 'e3'), 'busy');
  for (const st of ['done', 'error', 'canceled']) assert.equal(M.writeJobEpisodeState(job(st, 1), 'e3'), null);
  // 「继续」时跳过已经写好的集：doneIds 里有的不算（就算 done 的数字还小）
  assert.equal(M.writeJobEpisodeState(job('paused', 0, ['e2']), 'e2'), null);
  assert.equal(M.writeJobEpisodeState({ ...job('running'), type: 'rewrite' }, 'e1'), null);
  assert.equal(M.isPausedJob(job('paused')), true);
  assert.equal(M.isPausedJob(job('pausing')), true);
  assert.equal(M.isPausedJob(job('running')), false);
  assert.equal(M.isPausedJob(null), false);
});

test('左栏：暂停着的集写「暂停着」，不写「排队」；示意稿加小字', () => {
  assert.equal(M.episodeRowState(null, { paused: true }).text, '暂停着');
  assert.equal(M.episodeRowState(null, { queued: true }).text, '排队等 AI 写');
  assert.equal(M.episodeRowState(null).text, '还没写');
  assert.equal(M.episodeRowState({ status: 'draft' }, { busy: true }).text, 'AI 正在写…');
  assert.equal(M.episodeRowState({ status: 'draft' }, { demo: true }).text, 'AI 初稿 · 示意稿');
  assert.equal(M.episodeRowState({ status: 'final' }, { demo: true }).dot, 'g-dot--final');   // 12-14 起类名带 g-（和软件的零件分开）
  assert.equal(M.episodeRowState({ status: 'edited' }).text, '改到一半');
});

test('示意稿：稿子是演示引擎出的、现在的引擎又不是演示', () => {
  assert.equal(M.isDemoScript('mock', 'claude'), true);
  assert.equal(M.isDemoScript('mock', 'mock'), false);       // 现在就是演示：不提醒
  assert.equal(M.isDemoScript('claude', 'claude'), false);
  assert.equal(M.isDemoScript(undefined, 'claude'), false);  // 旧稿子没记引擎：不冤枉
  assert.equal(M.isDemoScript('mock', null), false);         // 设置还没拉到：先不说
});

test('旧稿：orphan 的不算进现在的集', () => {
  const list = [
    { episodeId: 'e1', status: 'draft' },
    { episodeId: 'e7', orphan: true, title: '旧的', beats: 9, updatedAt: '2026-12-13 02:10:33', prevNo: 3 },
    { episodeId: 'e2', status: 'final' },
  ];
  const { current, orphans } = M.splitOrphans(list);
  assert.deepEqual(current.map((s) => s.episodeId), ['e1', 'e2']);
  assert.deepEqual(orphans.map((s) => s.episodeId), ['e7']);
  assert.deepEqual(M.splitOrphans(null), { current: [], orphans: [] });
});

test('旧稿一行的字：原第几集、标题、条数、最后改的时间', () => {
  assert.deepEqual(M.orphanRowText({ title: '旧的', beats: 9, updatedAt: '2026-12-13 02:10:33', prevNo: 3 }),
    { t: '原第 3 集　旧的', s: '9 条 · 最后改于 12 月 13 日 02:10' });
  assert.deepEqual(M.orphanRowText({ title: '旧的', beats: 0, updatedAt: '', prevNo: null }), { t: '旧的', s: '0 条' });
  assert.equal(M.orphanRowText({ title: '', prevNo: 2 }).t, '原第 2 集　没起标题');
  assert.equal(M.orphanRowText({}).t, '没起标题');
  assert.equal(M.orphanRowText({ updatedAt: '2026-01-05T08:03:00' }).s, '0 条 · 最后改于 1 月 5 日 08:03');
});

test('剧本页上不再写「AI 新编」，一律「新编」（规格 18.4 第 1 条）', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dir = path.resolve(import.meta.dirname, '../../改编工作台/js/views/script');
  const files = [path.resolve(dir, '../script.js'), ...fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f))];
  for (const f of files) assert.ok(!fs.readFileSync(f, 'utf8').includes('AI 新编'), path.basename(f) + ' 里还有「AI 新编」');
  const paper = fs.readFileSync(path.join(dir, 'paper.js'), 'utf8');
  assert.ok(paper.includes("title: '原著里没有这一条，是新编的' }, '新编')"));
});

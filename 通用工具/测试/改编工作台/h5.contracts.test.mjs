// H5 联调：H0「约定」表两头真接上（规格 19.2 第 3 条 + 19.3 第 3、5、6 条）。
// 真 jobs.mjs + 真 stages + 真 store；runAI 一律落到测试用的假引擎（不叫任何真的 AI），回答里的 engine 当成这一轮实际交给的那个。
// 跑法：node --test 通用工具/测试/改编工作台/h5.contracts.test.mjs
process.env.MOCK_DELAY_MS = '0';
process.env.DEVSIM_FAST = '1';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createStore } from '../../改编工作台/server/lib/store.mjs';
import { importToProject } from '../../改编工作台/server/lib/importer.mjs';
import { createJobs } from '../../改编工作台/server/ai/jobs.mjs';
import { runAI as engineRunAI } from '../../改编工作台/server/ai/engine.mjs';
import * as readStage from '../../改编工作台/server/ai/stages/read.mjs';
import * as bibleStage from '../../改编工作台/server/ai/stages/bible.mjs';
import * as planStage from '../../改编工作台/server/ai/stages/plan.mjs';
import * as writeStage from '../../改编工作台/server/ai/stages/write.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });

test('写剧本的校验参数：bannedTold = 提示词里列给 AI 的；钩子去人名用的 bible / people 也带上（19.3 第 5、6 条）', () => {
  const bible = { characters: [{ name: '周屿', aliases: ['阿屿'] }] };
  const ctx = { input: { settings: { episodeSec: 120 }, banned: ['林小雨', '小雨'], no: 3 }, bannedAll: ['林小雨', '小雨', '何水生'], bannedFormal: ['林小雨', '何水生'], allowedChapterIds: ['c0001'] };
  const mats = { settings: {}, maps: { noToId: new Map() }, bible };
  const ep = { hook: '周屿推开门', people: ['林见夏', '周屿'] };
  const o = writeStage.checkOpts(ctx, mats, ep);
  assert.deepEqual(o.bannedTold, ['林小雨', '小雨']);
  assert.deepEqual(o.banned, ['林小雨', '小雨', '何水生']);
  assert.equal(o.bible, bible);
  assert.deepEqual(o.people, ['林见夏', '周屿']);
  assert.deepEqual(writeStage.checkOpts(ctx, mats, { hook: '' }).people, []);
});

test('真任务层 + 真写剧本：第 1 轮写完暂停、这期间实际交给的换了（比如 Codex 没开起来转成自己交）、继续 → 每集记收下那次调用实际用的那个；名字按集号排（19.2 第 3、4 条，19.3 第 3 条）', async () => {
  await fsp.mkdir(TMP_ROOT, { recursive: true });
  const TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'h5-test-'));
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  const store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus });
  let actual = 'codex'; // 这一轮实际交给的那个（12-14 起是交给 AI 那一头回的 engine）
  const used = [];
  let hook = null;
  const runAI = async (opts) => {
    const eng = actual;
    used.push({ spec: opts.spec?.name || '', engine: eng });
    const out = await engineRunAI({ ...opts, settings: { engine: 'mock' } });
    if (hook) await hook(opts);
    return { ...out, engine: eng };
  };
  const jobs = createJobs({ store, bus, settings: { get: async () => ({ engine: 'mock' }) }, runAI, log: () => {} });
  for (const m of [readStage, bibleStage, planStage, writeStage]) m.register(jobs);
  jobs.markReady();
  const finish = async (j) => {
    const t0 = Date.now();
    for (;;) {
      const x = await jobs.get(j.id);
      if (['done', 'error', 'canceled'].includes(x.state)) return x;
      if (Date.now() - t0 > 60000) throw new Error('等太久 ' + x.state);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  try {
    const { project } = await importToProject(store, { buf: await fsp.readFile(path.join(APP, 'samples', '雾港来信.txt')), fileName: '雾港来信.txt' });
    const pid = project.id;
    assert.equal((await finish(await jobs.add(pid, 'read', { scope: 'first', count: 60 }))).state, 'done');
    assert.equal((await finish(await jobs.add(pid, 'bible', {}))).state, 'done');
    assert.equal((await finish(await jobs.add(pid, 'plan', {}))).state, 'done');
    const ids = (await store.getPlan(pid)).episodes.slice(0, 3).map((e) => e.id);
    let jid = null;
    let switched = false;
    hook = async (opts) => {
      if (switched || !/write/.test(opts.spec?.name || '')) return;
      switched = true;
      await jobs.pause(jid);
      actual = '自己交给 AI';
      setTimeout(() => jobs.resume(jid).catch(() => {}), 50);
    };
    used.length = 0;
    // 第 3 集一轮，第 1、2 集连着一轮（stages/write.mjs 的 roundsOf）
    const j = await jobs.add(pid, 'write', { episodeIds: [ids[2], ids[0], ids[1]] });
    jid = j.id;
    assert.equal(j.title, '写第 1–3 集剧本');
    const r = await finish(j);
    assert.equal(r.state, 'done', JSON.stringify(r.error));
    const calls = used.filter((u) => /write/.test(u.spec)).map((u) => u.engine);
    assert.deepEqual(calls, ['codex', '自己交给 AI', '自己交给 AI']);
    const got = [];
    for (const id of [ids[2], ids[0], ids[1]]) got.push((await store.getScript(pid, id)).aiRef.engine);
    assert.deepEqual(got, calls);
  } finally {
    hook = null;
    await jobs.close?.();
    await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

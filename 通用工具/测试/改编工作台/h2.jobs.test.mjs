// H2：任务层两条（规格 19.2 第 3、4 条）——假 store + 假 bus + 假的 hand，不叫任何真的 AI
process.env.MOCK_DELAY_MS = '0';

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createJobs } from '../../改编工作台/server/ai/jobs.mjs';

function fakeStore() {
  const mem = new Map();
  let n = 0;
  return {
    now: () => '2026-12-12 10:00:00',
    newId: (p) => `${p}_${String(++n).padStart(8, '0')}`,
    paths: (pid) => ({ jobs: `${pid}/jobs.json` }),
    async readJson(f, fb) {
      return mem.has(f) ? JSON.parse(JSON.stringify(mem.get(f))) : fb;
    },
    async writeJson(f, d) {
      mem.set(f, JSON.parse(JSON.stringify(d)));
    },
    async getProject(pid) {
      return { id: pid, title: '雾港来信' };
    },
    async listProjects() {
      return [];
    },
    async getPlan() {
      return { episodes: [1, 2, 3, 4, 5, 6].map((no) => ({ id: `e00${no}`, no })) };
    },
  };
}

function setup(settingsNow, runAI) {
  const store = fakeStore();
  const bus = new EventEmitter();
  const jobs = createJobs({ store, bus, settings: { get: () => settingsNow() }, runAI, log: () => {} });
  return { jobs };
}

async function waitFor(fn, ms = 3000) {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error('等太久了');
    await new Promise((r) => setTimeout(r, 5));
  }
}

test('写剧本任务的名字：集号取最小和最大；不连着写「写 N 集剧本」（规格 19.2 第 4 条）', async () => {
  const { jobs } = setup(() => ({ engine: 'mock' }), async () => ({ text: '' }));
  jobs.register('write', async () => new Promise(() => {}));
  const cases = [
    [['e003', 'e004', 'e005', 'e002'], '写第 2–5 集剧本'],
    [['e001', 'e004'], '写 2 集剧本'],
    [['e002', 'e003'], '写第 2–3 集剧本'],
    [['e003', 'e002', 'e001'], '写第 1–3 集剧本'],
    [['e001', 'e003', 'e002', 'e005'], '写 4 集剧本'],
    [['e004'], '写第 4 集剧本'],
  ];
  for (const [ids, want] of cases) {
    const j = await jobs.add('p' + ids.join(''), 'write', { episodeIds: ids });
    assert.equal(j.title, want, ids.join(','));
  }
});

test('tools.runAI（12-14 起）：交给这个任务的 session，返回值照引擎给的原样（engine = 这一轮实际交给的那个）；处理函数自己指定假引擎的不交出去（规格 19.2 第 3 条）', async () => {
  const sessions = [];
  // 假的 hand：一个任务一个 session，渠道照开任务时页面「AI 用」选的
  const hand = {
    session: ({ job }) => {
      const s = { channel: job.ai?.渠道 || '自己交给 AI', ask: async () => ({ text: '', engine: s.channel }), close() { s.closed = true; } };
      sessions.push(s);
      return s;
    },
  };
  const got = [];
  const jobs = createJobs({
    store: fakeStore(), bus: new EventEmitter(), settings: { get: () => ({}) }, hand, log: () => {},
    runAI: async ({ session, settings }) => {
      got.push({ session, settings });
      return { text: 'x', json: { a: 1 }, ms: 5, engine: session ? session.channel : 'mock' };
    },
  });
  const seen = [];
  let caps = null;
  jobs.register('t', async (job, tools) => {
    caps = tools.caps;
    seen.push(await tools.runAI({ spec: { name: 's' }, input: {} }));
    // 处理函数自己指定了测试用的假引擎：不交出去
    seen.push(await tools.runAI({ spec: { name: 's' }, input: {}, settings: { engine: 'mock' } }));
    return { ok: true };
  });
  const j = await jobs.add('p1', 't', {}, { 渠道: 'codex' });
  await waitFor(async () => (await jobs.get(j.id)).state === 'done');
  assert.equal(sessions.length, 1, '一个任务一个 session');
  assert.equal(got[0].session, sessions[0]);
  assert.equal(got[1].session, null);
  assert.deepEqual(seen[0], { text: 'x', json: { a: 1 }, ms: 5, engine: 'codex' }, '返回值不加也不改');
  assert.equal(seen[1].engine, 'mock');
  assert.deepEqual(caps, { read: 4, readChars: 32000, write: 3, other: 6 }, 'tools.caps 照这个渠道的分档');
  assert.equal(sessions[0].closed, true, '任务了结时 session 收掉');
  assert.deepEqual((await jobs.get(j.id)).ai, { 渠道: 'codex' });
});

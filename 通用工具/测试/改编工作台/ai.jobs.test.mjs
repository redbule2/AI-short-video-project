// F2：任务队列（假 store + 假 bus，不调真的 Claude）
process.env.MOCK_DELAY_MS = '0';

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createJobs } from '../../改编工作台/server/ai/jobs.mjs';
import { runAI, EngineError } from '../../改编工作台/server/ai/engine.mjs';

// ---------- 假的 store（内存） ----------
function fakeStore(files = {}) {
  const mem = new Map(Object.entries(files).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  let n = 0;
  return {
    mem,
    writes: 0,
    now: () => '2026-12-12 10:00:00',
    newId: (p) => `${p}_${String(++n).padStart(8, '0')}`,
    paths: (pid) => ({ jobs: `${pid}/jobs.json` }),
    async readJson(f, fb) {
      return mem.has(f) ? JSON.parse(JSON.stringify(mem.get(f))) : fb;
    },
    async writeJson(f, d) {
      this.writes++;
      mem.set(f, JSON.parse(JSON.stringify(d)));
    },
    async getProject(pid) {
      return { id: pid, title: '雾港来信' };
    },
    async listProjects() {
      return [...new Set([...mem.keys()].map((k) => k.split('/')[0]))].map((id) => ({ id }));
    },
    async getPlan() {
      return { episodes: [{ id: 'e001', no: 1 }, { id: 'e002', no: 2 }] };
    },
  };
}

function setup(files) {
  const store = fakeStore(files);
  const bus = new EventEmitter();
  const events = [];
  bus.on('job', (j) => events.push(j));
  const logs = [];
  const jobs = createJobs({ store, bus, settings: { get: () => ({ engine: 'mock' }) }, runAI, log: (...a) => logs.push(a.join(' ')) });
  return { store, bus, jobs, events, logs };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

async function waitFor(fn, ms = 3000) {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error('等太久了');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const stateOf = async (jobs, id) => (await jobs.get(id)).state;

test('重任务同一个项目一次一个，按先来后到；别的项目不受影响', async () => {
  const { jobs } = setup();
  const started = [];
  const gates = {};
  jobs.register('write', async (job) => {
    started.push(job.params.tag);
    gates[job.params.tag] = deferred();
    await gates[job.params.tag].promise;
    return { ok: job.params.tag };
  });
  jobs.register('read', async (job) => {
    started.push(job.params.tag);
    gates[job.params.tag] = deferred();
    await gates[job.params.tag].promise;
  });
  const a = await jobs.add('p1', 'write', { tag: 'A', episodeIds: ['e001'] });
  const b = await jobs.add('p1', 'read', { tag: 'B' });
  const c = await jobs.add('p1', 'write', { tag: 'C' });
  const d = await jobs.add('p2', 'write', { tag: 'D' });
  assert.equal(a.title, '写第 1 集剧本');
  assert.equal(b.title, '通读《雾港来信》');
  await waitFor(() => started.length === 2);
  assert.deepEqual(started, ['A', 'D']);
  assert.equal(await stateOf(jobs, b.id), 'queued');
  gates.A.resolve();
  await waitFor(() => started.length === 3);
  assert.equal(started[2], 'B');
  assert.equal(await stateOf(jobs, a.id), 'done');
  assert.deepEqual((await jobs.get(a.id)).result, { ok: 'A' });
  gates.B.resolve();
  await waitFor(() => started.length === 4);
  assert.equal(started[3], 'C');
  gates.C.resolve();
  gates.D.resolve();
  await waitFor(async () => (await stateOf(jobs, c.id)) === 'done' && (await stateOf(jobs, d.id)) === 'done');
  const list = await jobs.list('p1');
  assert.deepEqual(list.map((j) => j.params.tag), ['C', 'B', 'A']); // 新的在前
  await jobs.close();
});

test('改稿类可以和重任务并行，但同一集一次一个', async () => {
  const { jobs } = setup();
  const running = new Set();
  const gates = {};
  const h = async (job) => {
    running.add(job.params.tag);
    gates[job.params.tag] = deferred();
    await gates[job.params.tag].promise;
    running.delete(job.params.tag);
  };
  jobs.register('write', h);
  jobs.register('rewrite', h);
  jobs.register('review', h);
  await jobs.add('p1', 'write', { tag: 'W' });
  const r1 = await jobs.add('p1', 'rewrite', { tag: 'R1', episodeId: 'e001' });
  const r2 = await jobs.add('p1', 'review', { tag: 'R2', episodeId: 'e001' });
  await jobs.add('p1', 'rewrite', { tag: 'R3', episodeId: 'e002' });
  await waitFor(() => running.size === 3);
  assert.deepEqual([...running].sort(), ['R1', 'R3', 'W']);
  assert.equal(await stateOf(jobs, r2.id), 'queued');
  gates.R1.resolve();
  await waitFor(() => running.has('R2'));
  assert.equal(await stateOf(jobs, r1.id), 'done');
  for (const k of ['W', 'R2', 'R3']) gates[k].resolve();
  await waitFor(() => running.size === 0);
  await jobs.close();
});

test('暂停：处理函数在 checkPaused 卡住，继续后接着跑完', async () => {
  const { jobs } = setup();
  let step = 0;
  const gate = deferred();
  jobs.register('read', async (job, tools) => {
    for (let i = 1; i <= 5; i++) {
      await tools.checkPaused();
      step = i;
      tools.progress(i, 5, `第 ${i} 章`);
      if (i === 2) await gate.promise;
    }
    return { read: 5 };
  });
  const j = await jobs.add('p1', 'read', {});
  await waitFor(() => step === 2);
  await jobs.pause(j.id);
  assert.equal(await stateOf(jobs, j.id), 'paused');
  gate.resolve();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(step, 2); // 卡在第 3 次 checkPaused
  // 暂停期间同项目的重任务不能插队（处理函数还占着）
  let otherRan = false;
  jobs.register('bible', async () => {
    otherRan = true;
  });
  const b = await jobs.add('p1', 'bible', {});
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(otherRan, false);
  await jobs.resume(j.id);
  await waitFor(async () => (await stateOf(jobs, j.id)) === 'done');
  assert.equal(step, 5);
  await waitFor(async () => (await stateOf(jobs, b.id)) === 'done');
  assert.equal(otherRan, true);
  await jobs.close();
});

test('暂停排队中的任务：它不开始，后面的先跑；继续后重新排队', async () => {
  const { jobs } = setup();
  const order = [];
  const gate = deferred();
  jobs.register('plan', async (job) => {
    order.push(job.params.tag);
    if (job.params.tag === 'A') await gate.promise;
  });
  await jobs.add('p1', 'plan', { tag: 'A' });
  const b = await jobs.add('p1', 'plan', { tag: 'B' });
  const c = await jobs.add('p1', 'plan', { tag: 'C' });
  await jobs.pause(b.id);
  gate.resolve();
  await waitFor(async () => (await stateOf(jobs, c.id)) === 'done');
  assert.deepEqual(order, ['A', 'C']);
  assert.equal(await stateOf(jobs, b.id), 'paused');
  await jobs.resume(b.id);
  await waitFor(async () => (await stateOf(jobs, b.id)) === 'done');
  assert.deepEqual(order, ['A', 'C', 'B']);
  await jobs.close();
});

test('取消：中止信号发出去，状态 canceled，后面的任务接着跑；retry 用原参数重跑', async () => {
  const { jobs } = setup();
  let sawAbort = false;
  let runs = 0;
  jobs.register('write', async (job, tools) => {
    runs++;
    if (job.params.tag === 'B') return 'b';
    if (runs > 1) return 'again';
    await new Promise((resolve, reject) => {
      tools.signal.addEventListener('abort', () => {
        sawAbort = true;
        reject(new EngineError('aborted'));
      });
    });
  });
  const a = await jobs.add('p1', 'write', { tag: 'A' });
  const b = await jobs.add('p1', 'write', { tag: 'B' });
  await waitFor(async () => (await stateOf(jobs, a.id)) === 'running');
  const r = await jobs.cancel(a.id);
  assert.equal(r.state, 'canceled');
  await waitFor(async () => (await stateOf(jobs, b.id)) === 'done');
  assert.equal(sawAbort, true);
  assert.equal(await stateOf(jobs, a.id), 'canceled');
  await assert.rejects(jobs.pause(a.id), (e) => e.status === 409);
  const again = await jobs.retry(a.id);
  assert.equal(again.id, a.id);
  await waitFor(async () => (await stateOf(jobs, a.id)) === 'done');
  assert.equal((await jobs.get(a.id)).result, 'again');
  assert.deepEqual((await jobs.get(a.id)).params, { tag: 'A' });
  // 取消卡在暂停里的任务
  jobs.register('read', async (job, tools) => {
    for (;;) await tools.checkPaused().then(() => new Promise((r) => setTimeout(r, 5)));
  });
  const c = await jobs.add('p1', 'read', {});
  await waitFor(async () => (await stateOf(jobs, c.id)) === 'running');
  await jobs.pause(c.id);
  await new Promise((r) => setTimeout(r, 20));
  await jobs.cancel(c.id);
  const d = await jobs.add('p1', 'write', { tag: 'B' });
  await waitFor(async () => (await stateOf(jobs, d.id)) === 'done');
  assert.equal(await stateOf(jobs, c.id), 'canceled');
  await jobs.close();
});

test('出错：EngineError 用它的话，别的错误统一一句，日志里不带原始文字', async () => {
  const { jobs, logs } = setup();
  jobs.register('read', async () => {
    throw new EngineError('link');
  });
  jobs.register('bible', async () => {
    throw new Error('林见夏把信纸翻到背面');
  });
  const a = await jobs.add('p1', 'read', {});
  await waitFor(async () => (await stateOf(jobs, a.id)) === 'error');
  assert.equal((await jobs.get(a.id)).error.message, '和软件的本机服务断开了，这一轮没交出去。等软件开好了点「再试一次」，做好的不会重做');
  const b = await jobs.add('p1', 'bible', {});
  await waitFor(async () => (await stateOf(jobs, b.id)) === 'error');
  assert.equal((await jobs.get(b.id)).error.message, 'AI 这次没做完，再试一次');
  assert.ok(logs.some((l) => l.includes(b.id)));
  assert.ok(!logs.some((l) => l.includes('林见夏')));
  await assert.rejects(jobs.add('p1', 'nope', {}), (e) => e.status === 400);
  await jobs.close();
});

test('重启：running/queued 改成 paused 并写说明；继续后能跑', async () => {
  const old = {
    'p1/jobs.json': {
      jobs: [
        { id: 'j_1', pid: 'p1', type: 'read', title: '通读', state: 'running', params: {}, progress: { done: 3, total: 9, note: '第 3 章' }, error: null, result: null, createdAt: '', startedAt: '', endedAt: null },
        { id: 'j_2', pid: 'p1', type: 'write', title: '写', state: 'queued', params: {}, progress: { done: 0, total: 0, note: '' }, error: null, result: null, createdAt: '', startedAt: null, endedAt: null },
        { id: 'j_3', pid: 'p1', type: 'plan', title: '分', state: 'done', params: {}, progress: { done: 1, total: 1, note: '' }, error: null, result: null, createdAt: '', startedAt: '', endedAt: '' },
      ],
    },
  };
  const { jobs, store } = setup(old);
  jobs.register('read', async () => 'ok');
  await jobs.init();
  const disk = store.mem.get('p1/jobs.json').jobs;
  assert.deepEqual(disk.map((j) => j.state), ['paused', 'paused', 'done']);
  assert.equal(disk[0].progress.note, '上次没跑完，点继续');
  assert.equal(disk[1].progress.note, '上次没跑完，点继续');
  assert.equal(await stateOf(jobs, 'j_1'), 'paused');
  await jobs.resume('j_1');
  await waitFor(async () => (await stateOf(jobs, 'j_1')) === 'done');
  await jobs.close();
});

test('事件节流：每秒最多 4 次，但最后的状态一定发出去；落盘合并，只留 80 条', async () => {
  const { jobs, events, store } = setup();
  jobs.register('read', async (job, tools) => {
    for (let i = 1; i <= 200; i++) tools.progress(i, 200, `第 ${i} 章`);
    return { n: 200 };
  });
  const t0 = Date.now();
  const j = await jobs.add('p1', 'read', {});
  await waitFor(() => events.some((e) => e.id === j.id && e.state === 'done'));
  const mine = events.filter((e) => e.id === j.id);
  const span = Math.max(1, Date.now() - t0);
  assert.ok(mine.length <= Math.ceil(span / 250) + 2, `发了 ${mine.length} 次`);
  const last = mine[mine.length - 1];
  assert.equal(last.state, 'done');
  assert.equal(last.progress.done, 200);
  assert.deepEqual(last.result, { n: 200 });
  await jobs.flush();
  assert.ok(store.writes <= 4, `写了 ${store.writes} 次`);

  // 只留最近 80 条
  jobs.register('bible', async () => {});
  for (let i = 0; i < 90; i++) await jobs.add('p1', 'bible', { i });
  await waitFor(async () => (await jobs.list('p1')).every((x) => x.state === 'done'));
  await jobs.flush();
  const disk = store.mem.get('p1/jobs.json').jobs;
  assert.equal(disk.length, 80);
  assert.equal(disk[disk.length - 1].params.i, 89);
  await jobs.close();
});

test('12-14 起不吐字：没有 tools.delta、不发 delta；一轮交回来一整份；开任务时选的 AI 记在 job.ai，tools.caps 照它的分档', async () => {
  const { jobs, bus } = setup();
  const got = [];
  bus.on('delta', (d) => got.push(d));
  let seen = null;
  jobs.register('write', async (job, tools) => {
    seen = { delta: typeof tools.delta, caps: tools.caps };
    const r = await tools.runAI({ spec: { name: 'w', build: () => '', schema: null, mock: () => '甲'.repeat(45) }, input: {} });
    return { len: r.text.length };
  });
  const j = await jobs.add('p1', 'write', { episodeIds: ['e001'] }, { 渠道: 'codex', 模型: 'm1' });
  await waitFor(async () => (await stateOf(jobs, j.id)) === 'done');
  assert.equal(got.length, 0);
  assert.equal(seen.delta, 'undefined');
  assert.deepEqual(seen.caps, { read: 4, readChars: 32000, write: 3, other: 6 }, '没接上本机服务时照 job.ai.渠道 的分档');
  const done = await jobs.get(j.id);
  assert.deepEqual(done.ai, { 渠道: 'codex', 模型: 'm1' });
  assert.equal(done.result.len, 45);
  // 没选 AI 的（测试直接开的）：没有 ai 这一样，分档照假通道
  const k = await jobs.add('p1', 'write', { episodeIds: ['e002'] });
  await waitFor(async () => (await stateOf(jobs, k.id)) === 'done');
  assert.equal('ai' in (await jobs.get(k.id)), false);
  assert.deepEqual(seen.caps, { read: 3, readChars: Infinity, write: 2, other: 4 });
  await jobs.close();
});

test('forget：删项目前取消没结束的任务、落盘、之后不再写这个项目的 jobs.json（F5 加）', async () => {
  const { jobs, store } = setup();
  jobs.register('write', async (job, tools) => {
    for (;;) {
      await tools.checkPaused();
      await new Promise((r) => setTimeout(r, 5));
    }
  });
  const a = await jobs.add('p_aaaaaa', 'write', { episodeIds: ['e001'] });
  const b = await jobs.add('p_aaaaaa', 'write', { episodeIds: ['e002'] });
  await waitFor(async () => (await stateOf(jobs, a.id)) === 'running');
  await jobs.forget('p_aaaaaa');
  const saved = store.mem.get('p_aaaaaa/jobs.json').jobs;
  assert.deepEqual(saved.map((j) => j.state), ['canceled', 'canceled']);
  assert.equal(saved.find((j) => j.id === b.id).state, 'canceled');
  // 之后再有变动也不写盘
  const writes = store.writes;
  await new Promise((r) => setTimeout(r, 400));
  await jobs.flush();
  assert.equal(store.writes, writes);
  // 再用到这个项目（撤销删除后）→ 重新读盘
  const list = await jobs.list('p_aaaaaa');
  assert.equal(list.length, 2);
  assert.ok(list.every((j) => j.state === 'canceled'));
});

test('书没删成：forget 回刚取消的是哪几个，revive 把它们改回「暂停」并存盘，点继续还能接着跑；早就做完的不动', async () => {
  const { jobs, store } = setup();
  let finish = true;
  jobs.register('write', async (job, tools) => {
    for (;;) {
      await tools.checkPaused();
      if (finish) return { ok: 1 };
      await new Promise((r) => setTimeout(r, 5));
    }
  });
  const d = await jobs.add('p_aaaaaa', 'write', { episodeIds: ['e003'] });
  await waitFor(async () => (await stateOf(jobs, d.id)) === 'done');
  finish = false;
  const a = await jobs.add('p_aaaaaa', 'write', { episodeIds: ['e001'] });
  const b = await jobs.add('p_aaaaaa', 'write', { episodeIds: ['e002'] });
  await waitFor(async () => (await stateOf(jobs, a.id)) === 'running');
  const stopped = await jobs.forget('p_aaaaaa');
  assert.deepEqual([...stopped].sort(), [a.id, b.id].sort(), '回的是这一下取消的两个，做完的那个不算');
  assert.deepEqual(await jobs.forget('p_bbbbbb'), [], '没有任务的项目回空的');
  await jobs.revive('p_aaaaaa', stopped);
  const byId = Object.fromEntries((await jobs.list('p_aaaaaa')).map((j) => [j.id, j]));
  assert.equal(byId[a.id].state, 'paused');
  assert.equal(byId[b.id].state, 'paused');
  assert.equal(byId[a.id].progress.note, '书没删成，点继续接着做');
  assert.equal(byId[a.id].endedAt, null);
  assert.equal(byId[d.id].state, 'done');
  await jobs.flush();
  const saved = Object.fromEntries(store.mem.get('p_aaaaaa/jobs.json').jobs.map((j) => [j.id, j.state]));
  assert.deepEqual([saved[a.id], saved[b.id], saved[d.id]], ['paused', 'paused', 'done'], '改回暂停也存了盘');
  await jobs.revive('p_aaaaaa', [d.id]);   // 不是被取消的：不动
  assert.equal(await stateOf(jobs, d.id), 'done');
  finish = true;
  await jobs.resume(a.id);
  await jobs.resume(b.id);
  await waitFor(async () => (await stateOf(jobs, a.id)) === 'done' && (await stateOf(jobs, b.id)) === 'done');
  await jobs.close();
});

test('状态变了马上存（软件被硬关时后台当场没了，等不到 300 毫秒）；只报进度的隔一会儿并成一次存；同一个项目的存盘一个接一个', async () => {
  const { store, jobs } = setup();
  let inFlight = 0;
  let most = 0;
  const write = store.writeJson.bind(store);
  store.writeJson = async (f, d) => {
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 30)); // 存得慢：看会不会两次一起写
    await write(f, d);
    inFlight--;
  };
  const onDisk = () => store.mem.get('p1/jobs.json')?.jobs?.[0];
  const gate = deferred();
  let tools = null;
  jobs.register('write', async (job, t) => {
    tools = t;
    await gate.promise;
    return { ok: 1 };
  });
  const t0 = Date.now();
  await jobs.add('p1', 'write', { episodeIds: ['e001'] });
  await waitFor(() => onDisk()?.state === 'running', 250);
  assert.ok(Date.now() - t0 < 250, '开始跑了：马上存（不等 300 毫秒）');
  await waitFor(() => inFlight === 0 && tools);
  const w0 = store.writes;
  tools.progress(1, 3, '第一步');
  tools.progress(2, 3, '第二步');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(store.writes, w0, '只报进度：先不存');
  await waitFor(() => onDisk().progress.done === 2, 1500);
  assert.equal(store.writes, w0 + 1, '两次进度并成一次存');
  const t1 = Date.now();
  gate.resolve();
  await waitFor(() => onDisk().state === 'done', 250);
  assert.ok(Date.now() - t1 < 250, '做完了：马上存');
  assert.equal(most, 1, '同一个项目的存盘一个接一个，不会两次一起写');
});

test('没人用的导出删了（开发规范第 2 条）：重任务清单、两个读写库的旧名字、zip 的旧名字、分集页模型的 sameStructure', async () => {
  const gone = {
    '../../改编工作台/server/ai/jobs.mjs': ['HEAVY_TYPES'],
    '../../改编工作台/server/ai/readlib.mjs': ['SEC_READ_CALL'],
    '../../改编工作台/server/ai/writelib.mjs': ['INNER_RE', 'stripWrapper'],
    '../../改编工作台/server/lib/zip.mjs': ['createZip', 'zip', 'unzip'],
    '../../改编工作台/js/views/plan/model.js': ['sameStructure'],
  };
  const kept = { '../../改编工作台/server/ai/jobs.mjs': ['LIGHT_TYPES'], '../../改编工作台/server/ai/readlib.mjs': ['SEC_STEP_CALL'], '../../改编工作台/server/ai/writelib.mjs': ['stripWrapperInfo'], '../../改编工作台/server/lib/zip.mjs': ['readZip', 'writeZip'] };
  for (const [file, names] of Object.entries(gone)) {
    const mod = await import(file);
    for (const n of names) assert.ok(!(n in mod), `${file} 还导出 ${n}`);
    for (const n of kept[file] || []) assert.ok(n in mod, `${file} 该留着 ${n}`);
  }
});

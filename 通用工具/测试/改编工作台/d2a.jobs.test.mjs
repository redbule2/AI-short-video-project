// D2a：任务队列这一层的修补
// - 12-14 起（R1–R3）限流、额度、网络这些由软件的 AI 任务那边管：这里不再等、不再降并发（「限流先等一等」那几条拿掉了）；
//   交给 AI 的那一头断了（link）、这一轮没做成（round）：整个任务报错，不在这一层重试
// - 暂停说实话（规格 16.2 第 6 条）：手上还有调用时写「正在收尾…」，真停了才写「已暂停」；
//   交给 AI 的那一头（ai/hand.mjs）手上那一轮做完、新的一轮卡着等「继续」时，也算真停了
// - progress.doneIds 跟着进度落盘；「继续」「再试一次」保留（规格 17.8 第 1 条）
// - 做完的任务不留最后一步的说明（规格 17.7 第 6 条）
// 只用注入的假 runAI、假的交给 AI 那一头，不叫任何 AI。
process.env.MOCK_DELAY_MS = '0';

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createJobs, PAUSED_NOTE, WRAPPING_NOTE, WRAPPING_READ_NOTE } from '../../改编工作台/server/ai/jobs.mjs';
import { EngineError, MESSAGES } from '../../改编工作台/server/ai/engine.mjs';

function fakeStore(files = {}) {
  const mem = new Map(Object.entries(files).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  let n = 0;
  return {
    mem,
    now: () => '2026-12-12 10:00:00',
    newId: (p) => `${p}_${String(++n).padStart(8, '0')}`,
    paths: (pid) => ({ jobs: `${pid}/jobs.json` }),
    async readJson(f, fb) { return mem.has(f) ? JSON.parse(JSON.stringify(mem.get(f))) : fb; },
    async writeJson(f, d) { mem.set(f, JSON.parse(JSON.stringify(d))); },
    async getProject(pid) { return { id: pid, title: '第二本' }; },
    async listProjects() { return [...new Set([...mem.keys()].map((k) => k.split('/')[0]))].map((id) => ({ id })); },
    async getPlan() { return { episodes: [] }; },
  };
}

function setup({ runAI, files, hand = null } = {}) {
  const store = fakeStore(files);
  const bus = new EventEmitter();
  const events = [];
  bus.on('job', (j) => events.push(j));
  const logs = [];
  const jobs = createJobs({ store, bus, settings: { get: () => ({}) }, runAI, hand, log: (...a) => logs.push(a.join(' ')) });
  return { store, bus, jobs, events, logs };
}

async function waitFor(fn, ms = 4000, what = '条件') {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error('等太久了：' + what);
    await new Promise((r) => setTimeout(r, 3));
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const spec = { name: 'x' };

test('交给 AI 的那一头断了、这一轮没做成：整个任务报错（说法照引擎的），这一层不重试、不等', async () => {
  for (const code of ['link', 'round', 'noLink']) {
    let calls = 0;
    const { jobs } = setup({
      runAI: async () => {
        calls++;
        throw new EngineError(code);
      },
    });
    jobs.register('read', async (job, tools) => tools.runAI({ spec }));
    const j = await jobs.add('p1', 'read', {});
    await waitFor(async () => (await jobs.get(j.id)).state === 'error');
    assert.equal((await jobs.get(j.id)).error.message, MESSAGES[code]);
    assert.equal(calls, 1);
    await jobs.close();
  }
});

test('暂停：问的那一份已经排进交给 AI 的那一头，新的一轮卡着等「继续」——这时说明直接是「已暂停」（手上什么都没有）；继续后接着交', async () => {
  const launches = [];   // 排着、还没开新一轮的（hand.mjs 凑齐了才开）
  const rounds = [];     // 交出去、还没交回来的那一轮
  let asked = 0;
  // 假的交给 AI 那一头：排进来 → 开新的一轮之前 waitResume（hand.mjs 就这样）→ 交出去，等测试放行
  const hand = {
    session: ({ waitResume }) => ({
      channel: 'mock',
      ask: async () => {
        await new Promise((r) => launches.push(r));
        await waitResume();
        asked++;
        await new Promise((r) => rounds.push(r));
        return { text: '{}', engine: 'mock' };
      },
      close() {},
    }),
  };
  const { jobs } = setup({ hand, runAI: async ({ session }) => ({ ...(await session.ask({})), json: {} }) });
  let done = 0;
  jobs.register('plan', async (job, tools) => {
    for (let k = 0; k < 2; k++) {
      await tools.runAI({ spec });
      done++;
    }
    return 'ok';
  });
  const j = await jobs.add('p1', 'plan', {});
  await waitFor(() => launches.length === 1, 1000, '头一份排进来了');
  launches.shift()();
  await waitFor(() => rounds.length === 1, 1000, '头一轮交出去了');
  rounds.shift()();
  await waitFor(() => launches.length === 1, 1000, '第二份排进来了');
  await jobs.pause(j.id);
  assert.equal((await jobs.get(j.id)).progress.note, WRAPPING_NOTE, '排着的那一份还算手上的：正在收尾');
  launches.shift()();   // 该开新的一轮了：暂停着，卡在 waitResume
  await waitFor(async () => (await jobs.get(j.id)).progress.note === PAUSED_NOTE, 1000, '新的一轮卡着等继续：已暂停');
  await sleep(30);
  assert.equal(asked, 1, '暂停着不交新的一轮');
  assert.equal(done, 1);
  assert.equal((await jobs.get(j.id)).state, 'paused');
  await jobs.resume(j.id);
  await waitFor(() => rounds.length === 1, 1000, '继续后交出第二轮');
  assert.equal(asked, 2);
  rounds.shift()();
  await waitFor(async () => (await jobs.get(j.id)).state === 'done');
  assert.equal(done, 2);
  await jobs.close();
});

test('取消：交给 AI 的那一头收到中止信号；卡着等「继续」的也放出来，状态 canceled', async () => {
  let signalSeen = null;
  const hand = {
    session: ({ signal, waitResume }) => {
      signalSeen = signal;
      return { channel: 'mock', ask: async () => { await waitResume(); return { text: '{}', engine: 'mock' }; }, close() {} };
    },
  };
  let release;
  const { jobs } = setup({ hand, runAI: async ({ session }) => ({ ...(await session.ask({})), json: {} }) });
  jobs.register('plan', async (job, tools) => {
    await new Promise((r) => (release = r));
    await tools.runAI({ spec });
    return 'ok';
  });
  const j = await jobs.add('p1', 'plan', {});
  await waitFor(() => !!release);
  await jobs.pause(j.id);
  release();
  await sleep(20);
  await jobs.cancel(j.id);
  await waitFor(async () => (await jobs.get(j.id)).state === 'canceled', 1000);
  assert.equal(signalSeen.aborted, true);
  await jobs.close();
});

test('暂停说实话：手上还有调用写「正在收尾，手上这几章读完就停」，真停下才写「已暂停」；非读书任务写「正在收尾，马上停」', async () => {
  for (const [type, wrap] of [['read', WRAPPING_READ_NOTE], ['plan', WRAPPING_NOTE]]) {
    const gates = [];
    const { jobs, events } = setup({
      runAI: () => new Promise((resolve) => gates.push(() => resolve({ json: {} }))),
    });
    let units = 0;
    jobs.register(type, async (job, tools) => {
      // 两路并发，每路读 3 个单元，单元之间 checkPaused
      const worker = async () => {
        for (let k = 0; k < 3; k++) {
          await tools.checkPaused();
          tools.busy(+1);
          try {
            await tools.runAI({ spec });
            units++;
          } finally {
            tools.busy(-1);
          }
        }
      };
      await Promise.all([worker(), worker()]);
      return 'ok';
    });
    const j = await jobs.add('p1', type, {});
    await waitFor(() => gates.length === 2, 1000, '两路都发出去了');
    await jobs.pause(j.id);
    let p = await jobs.get(j.id);
    assert.equal(p.state, 'paused');
    assert.equal(p.progress.note, wrap, '手上还有：正在收尾');
    gates.shift()();
    await sleep(10);
    p = await jobs.get(j.id);
    assert.equal(p.progress.note, wrap, '还剩一个在跑：还是正在收尾');
    gates.shift()();
    await waitFor(async () => (await jobs.get(j.id)).progress.note === PAUSED_NOTE, 1000, '都停下了');
    assert.equal(gates.length, 0, '暂停后没有发新的调用');
    assert.equal(units, 2);
    await jobs.resume(j.id);
    await waitFor(() => gates.length > 0, 1000);
    while ((await jobs.get(j.id)).state !== 'done') {
      gates.splice(0).forEach((g) => g());
      await sleep(2);
    }
    assert.equal(units, 6);
    await jobs.close();
  }
});

test('暂停时手上没东西：直接「已暂停」', async () => {
  let release;
  const { jobs } = setup({ runAI: async () => ({ json: {} }) });
  jobs.register('plan', async (job, tools) => {
    await new Promise((r) => (release = r));
    await tools.checkPaused();
    return 'ok';
  });
  const j = await jobs.add('p1', 'plan', {});
  await waitFor(() => !!release);
  await jobs.pause(j.id);
  assert.equal((await jobs.get(j.id)).progress.note, PAUSED_NOTE);
  release();
  await sleep(5);
  assert.equal((await jobs.get(j.id)).progress.note, PAUSED_NOTE);
  await jobs.resume(j.id);
  await waitFor(async () => (await jobs.get(j.id)).state === 'done');
  await jobs.close();
});

test('doneIds：progress({ doneIds }) 跟着进度落盘；重启后「继续」、出错后「再试一次」都还在；两种 progress 写法都收', async () => {
  const { jobs, store } = setup({ runAI: async () => ({ json: {} }) });
  let seenOnRetry = null;
  let mode = 'fail';
  jobs.register('write', async (job, tools) => {
    if (mode === 'check') {
      seenOnRetry = job.progress?.doneIds || null;
      tools.progress(1, 3, '老写法');
      assert.deepEqual(job.progress.doneIds, ['e001'], '老写法不丢 doneIds');
      return 'ok';
    }
    tools.progress({ done: 1, total: 3, note: '正在写第 2 集', doneIds: ['e001'], etaSec: 120.4 });
    throw new EngineError('failed', 'AI 这次没答上来，再试一次');
  });
  const j = await jobs.add('p1', 'write', { episodeIds: ['e001', 'e002', 'e003'] });
  await waitFor(async () => (await jobs.get(j.id)).state === 'error');
  await jobs.flush();
  const disk = store.mem.get('p1/jobs.json').jobs.find((x) => x.id === j.id);
  assert.deepEqual(disk.progress.doneIds, ['e001'], '落盘了');
  assert.equal((await jobs.get(j.id)).progress.note, '', '出错不留最后一步的说明');
  mode = 'check';
  await jobs.retry(j.id);
  await waitFor(async () => (await jobs.get(j.id)).state === 'done');
  assert.deepEqual(seenOnRetry, ['e001'], '再试一次：doneIds 还在');
  await jobs.close();

  // 重启：从盘上读回来，running → paused，继续后 doneIds 还在
  const files = { 'p2/jobs.json': { jobs: [{ id: 'j_9', pid: 'p2', type: 'write', title: '写', state: 'running', params: {}, progress: { done: 1, total: 3, note: '正在写第 2 集', doneIds: ['e001'] }, error: null, result: null, createdAt: '', startedAt: '', endedAt: null }] } };
  const s2 = setup({ runAI: async () => ({ json: {} }), files });
  let seen2 = null;
  s2.jobs.register('write', async (job) => {
    seen2 = job.progress?.doneIds;
    return 'ok';
  });
  await s2.jobs.init();
  assert.equal((await s2.jobs.get('j_9')).state, 'paused');
  await s2.jobs.resume('j_9');
  await waitFor(async () => (await s2.jobs.get('j_9')).state === 'done');
  assert.deepEqual(seen2, ['e001']);
  assert.deepEqual((await s2.jobs.get('j_9')).progress.doneIds, ['e001']);
  await s2.jobs.close();
});

test('出错时处理函数挂在错误上的 result 照样留着（如实写做成了多少）', async () => {
  const { jobs } = setup({ runAI: async () => ({ json: {} }) });
  jobs.register('read', async () => {
    throw Object.assign(new EngineError('failed', '连着几段都没读出来，先停下了。'), { result: { read: 3, failed: [{ chapterId: 'c0004' }] } });
  });
  const j = await jobs.add('p1', 'read', {});
  await waitFor(async () => (await jobs.get(j.id)).state === 'error');
  const p = await jobs.get(j.id);
  assert.deepEqual(p.result, { read: 3, failed: [{ chapterId: 'c0004' }] });
  await jobs.close();
});

// F2：任务接口 + SSE（最小 http 服务 + 最小路由器 + 假 store/bus，不调真的 Claude）
process.env.NODE_ENV = 'test';
process.env.MOCK_DELAY_MS = '0';

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import registerJobsApi, { estimate, loadStages, loadDevsim, STAGE_FILES } from '../../改编工作台/server/api/jobs.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
mkdirSync(TMP_ROOT, { recursive: true });
const TMP = path.join(TMP_ROOT, `F2-sse-${process.pid}`);

// ---------- 最小路由器（照 F1 约定：handler(req, res, { params, query, body, ctx })） ----------
function miniRouter(ctx) {
  const routes = [];
  const add = (method) => (pattern, handler) => {
    const names = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, n) => (names.push(n), '([^/]+)')) + '$');
    routes.push({ method, re, names, handler });
  };
  const router = { get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE') };
  router.handle = async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
    if (!r) {
      res.writeHead(404);
      return res.end();
    }
    const m = url.pathname.match(r.re);
    const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : {};
    try {
      const out = await r.handler(req, res, { params, query: Object.fromEntries(url.searchParams), body, ctx });
      if (out !== undefined) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(out));
      }
    } catch (e) {
      res.writeHead(e.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { code: e.code || 'server', message: e.status ? e.message : '出错了' } }));
    }
  };
  return router;
}

function fakeStore() {
  const mem = new Map();
  let n = 0;
  return {
    mem,
    now: () => '2026-12-12 10:00:00',
    newId: (p) => `${p}_${String(++n).padStart(8, '0')}`,
    paths: (pid) => ({ jobs: `${pid}/jobs.json` }),
    async readJson(f, fb) {
      return mem.has(f) ? structuredClone(mem.get(f)) : fb;
    },
    async writeJson(f, d) {
      mem.set(f, structuredClone(d));
    },
    async getProject(pid) {
      return pid === 'p_aaaaaa' || pid === 'p_bbbbbb' ? { id: pid, title: '雾港来信' } : null;
    },
    async listProjects() {
      return [{ id: 'p_aaaaaa' }, { id: 'p_bbbbbb' }];
    },
    async getPlan() {
      return { episodes: [] };
    },
    async getChapters() {
      return { chapters: Array.from({ length: 100 }, (_, i) => ({ id: `c${String(i + 1).padStart(4, '0')}`, chars: 5500, hidden: i === 99 })) };
    },
    async listCards() {
      return Array.from({ length: 30 }, (_, i) => ({ chapterId: `c${String(i + 1).padStart(4, '0')}` }));
    },
  };
}

let server, base, ctx;
const settingsVal = { engine: 'mock', concurrency: 4 };

test.before(async () => {
  ctx = { store: fakeStore(), bus: new EventEmitter(), dataDir: path.join(TMP, 'data'), appDir: APP, settings: { get: () => ({ ...settingsVal }), set() {} } };
  const router = miniRouter(ctx);
  await registerJobsApi(router, ctx);
  server = http.createServer((req, res) => router.handle(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await ctx.jobs.close();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

async function call(method, p, body) {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json() };
}

// 连上 SSE，把收到的事件攒起来
function connect(pid) {
  return new Promise((resolve, reject) => {
    const events = [];
    const req = http.get(`${base}/api/events?pid=${pid}`, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = block.match(/^event: (.+)$/m);
          const data = block.match(/^data: (.+)$/m);
          if (ev && data) events.push({ event: ev[1], data: JSON.parse(data[1]) });
        }
      });
      resolve({ res, events, close: () => req.destroy() });
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
  });
}

async function waitFor(fn, ms = 3000) {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error('等太久了');
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('SSE：一连上先发没结束的任务；之后收到 job（12-14 起不推 delta：一轮交回来一整份）；断开后清理监听', async () => {
  // 先建一个任务并暂停（处理函数在第 1 步后卡住）
  const { status, data: job } = await call('POST', '/api/projects/p_aaaaaa/jobs', { type: 'echo', params: { steps: 3, stepMs: 40, text: '雾港的灯一盏一盏亮起来，见夏把信纸翻到背面，看见一行字。' } });
  assert.equal(status, 200);
  assert.equal(job.type, 'echo');
  await call('POST', `/api/jobs/${job.id}/pause`);
  await new Promise((r) => setTimeout(r, 120));

  const before = ctx.bus.listenerCount('job');
  const sse = await connect('p_aaaaaa');
  assert.equal(sse.res.headers['content-type'], 'text/event-stream; charset=utf-8');
  assert.equal(sse.res.headers['cache-control'], 'no-store');
  assert.equal(sse.res.headers['x-accel-buffering'], 'no');
  await waitFor(() => sse.events.some((e) => e.event === 'job' && e.data.id === job.id && e.data.state === 'paused'));

  // 别的项目的事件不该收到
  await call('POST', '/api/projects/p_bbbbbb/jobs', { type: 'echo', params: { steps: 1, text: '别的' } });

  const r = await call('POST', `/api/jobs/${job.id}/resume`);
  assert.equal(r.status, 200);
  await waitFor(() => sse.events.some((e) => e.event === 'job' && e.data.id === job.id && e.data.state === 'done'));
  assert.equal(sse.events.filter((e) => e.event === 'delta').length, 0, '不再一个字一个字地推');
  const done = sse.events.filter((e) => e.event === 'job' && e.data.id === job.id).pop();
  assert.equal(done.data.result.text, job.params.text, '交回来的是一整份');
  assert.ok(sse.events.every((e) => e.event === 'ping' || e.data.pid === 'p_aaaaaa'));

  ctx.bus.emit('changed', { pid: 'p_aaaaaa', what: 'plan', rev: 3 });
  ctx.bus.emit('changed', { pid: 'p_bbbbbb', what: 'plan', rev: 9 });
  await waitFor(() => sse.events.some((e) => e.event === 'changed'));
  await new Promise((r) => setTimeout(r, 30));
  const ch = sse.events.filter((e) => e.event === 'changed');
  assert.equal(ch.length, 1);
  assert.equal(ch[0].data.rev, 3);

  assert.equal(ctx.bus.listenerCount('job'), before + 1);
  sse.close();
  await waitFor(() => ctx.bus.listenerCount('job') === before && ctx.bus.listenerCount('delta') === 0 && ctx.bus.listenerCount('changed') === 0);
});

test('任务接口：列表、取消、再试一次、错误形状', async () => {
  const { data: job } = await call('POST', '/api/projects/p_aaaaaa/jobs', { type: 'echo', params: { steps: 50, stepMs: 20, text: '甲' } });
  const c = await call('POST', `/api/jobs/${job.id}/cancel`);
  assert.equal(c.data.state, 'canceled');
  const list = await call('GET', '/api/projects/p_aaaaaa/jobs');
  assert.equal(list.data.jobs[0].id, job.id);
  const again = await call('POST', `/api/jobs/${job.id}/retry`);
  assert.ok(again.status === 200 || again.data.error.code === 'busy');
  await call('POST', `/api/jobs/${job.id}/cancel`);

  const nf = await call('POST', '/api/jobs/j_nothere/pause');
  assert.equal(nf.status, 404);
  assert.equal(nf.data.error.code, 'notFound');
  assert.ok(nf.data.error.message);
  const bad = await call('POST', '/api/projects/p_aaaaaa/jobs', { type: 'nope' });
  assert.equal(bad.status, 400);
  const np = await call('POST', '/api/projects/p_zzzzzz/jobs', { type: 'echo' });
  assert.equal(np.status, 404);
});

test('估算（12-14 起）：照「AI 用」选的那个分档说分几轮交给 AI、大约多久；没接上本机服务、没说渠道的照假通道的分档', async () => {
  const { estimateRead, durationText, bibleEstimateSec, bibleCallPlan } = await import('../../改编工作台/server/ai/readlib.mjs');
  const { CAPS } = await import('../../改编工作台/server/ai/hand.mjs');
  const vis = (await ctx.store.getChapters('p_aaaaaa')).chapters.filter((c) => !c.hidden);
  const bp = bibleCallPlan(30);
  for (const [q, caps] of [['', CAPS.mock], ['codex', CAPS.codex], ['自己交给 AI', CAPS.self]]) {
    const e30 = estimateRead(vis.slice(0, 30), { conc: caps.read, serial: 0 });
    const r = await estimate(ctx, { pid: 'p_aaaaaa', type: 'read', scope: 'first', count: '30', ...(q ? { 渠道: q } : {}) });
    assert.equal(r.calls, e30.calls);
    // 秒数：读照一轮 caps.read 个排，整理档案照一轮 caps.other 份（和通读任务第一句的 etaSec 同一套）
    assert.equal(r.sec, Math.round(e30.readSec + bibleEstimateSec(30, { conc: caps.other })));
    // 轮数：头一轮最多 3 个单元，之后一轮 caps.read 个；整理档案：人物、分段大纲各照分档分几轮，故事大纲、核对名字各一轮
    const warm = Math.min(3, caps.read, e30.units);
    const rounds = 1 + Math.ceil((e30.units - warm) / caps.read) + Math.ceil(bp.peopleBatches / caps.other) + Math.ceil(bp.arcCalls / caps.other) + bp.book + bp.merge;
    assert.equal(r.rounds, rounds, q || '没说渠道');
    assert.equal(r.note, `分 ${rounds} 轮交给 AI，${durationText(r.sec)}`);
    assert.ok(!/演示|Claude|token|提示词|模型/.test(r.note), r.note);
  }
  // 接口照样能问（页面带着 渠道）
  const m = await call('GET', '/api/estimate?pid=p_aaaaaa&type=read&scope=first&count=30&渠道=' + encodeURIComponent('codex'));
  assert.equal(m.status, 200);
  assert.match(m.data.note, /^分 \d+ 轮交给 AI，/);
  // rest：只算没读的章，和通读任务、GET cards 同一个判断（cardStatus：hash、提示词版本、引擎）
  const { cardStatus } = await import('../../改编工作台/server/ai/stages/read.mjs');
  const miss = new Set(cardStatus(vis, await ctx.store.listCards('p_aaaaaa'), { engine: 'mock' }).missing);
  const rest = await estimate(ctx, { pid: 'p_aaaaaa', type: 'read', scope: 'rest' });
  assert.equal(rest.calls, estimateRead(vis.filter((c) => miss.has(c.id)), { conc: CAPS.mock.read, serial: 0 }).calls);
  // 一百万字按小时说
  const big = Array.from({ length: 400 }, (_, i) => ({ id: 'c' + i, chars: 2500 }));
  assert.match(durationText(estimateRead(big, { conc: 4, serial: 0 }).sec), /小时/);
  // 写剧本：连着几集一轮
  assert.deepEqual(await estimate(ctx, { pid: 'p_aaaaaa', type: 'write', episodeIds: 'e001,e002,e003' }), { calls: 3, rounds: 2, minutes: [2, 6], note: '分 2 轮交给 AI，大约 2–6 分钟' });
  assert.deepEqual(await estimate(ctx, { pid: 'p_aaaaaa', type: 'write', episodeIds: 'e001,e002,e003', 渠道: '自己交给 AI' }), { calls: 3, rounds: 1, minutes: [1, 3], note: '分 1 轮交给 AI，大约 1–3 分钟' });
});

test('读 stages 目录：逐个 register；目录不存在就跳过', async () => {
  const dir = path.join(TMP, 'stages');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'a.mjs'), "export function register(jobs) { jobs.register('stageA', async () => 1); }");
  writeFileSync(path.join(dir, 'b.mjs'), "export default { register(jobs) { jobs.register('stageB', async () => 2); } }");
  writeFileSync(path.join(dir, 'c.mjs'), 'throw new Error("坏文件")');
  const names = [];
  const fake = { register: (t) => names.push(t) };
  const loaded = await loadStages(fake, dir);
  assert.deepEqual(loaded, ['a.mjs', 'b.mjs']);
  assert.deepEqual(names, ['stageA', 'stageB']);
  assert.deepEqual(await loadStages(fake, path.join(TMP, '没有这个目录')), []);
});

test('任务文件的清单（STAGE_FILES）和 ai/stages 对得上：少了哪个后台日志说得出；演示任务加载不上就照常加载真的任务', async () => {
  const real = readdirSync(path.join(APP, 'server', 'ai', 'stages')).filter((f) => f.endsWith('.mjs')).sort();
  assert.deepEqual(real, [...STAGE_FILES].sort());
  const names = [];
  const fake = { register: (t) => names.push(t) };
  assert.equal(await loadDevsim(fake, {}, path.join(TMP, '没有这个文件.mjs')), false, '装好的软件里没有 测试 文件夹：加载不上回 false');
  assert.deepEqual(names, []);
  const src = readFileSync(path.join(APP, 'server', 'api', 'jobs.mjs'), 'utf8');
  assert.match(src, /if \(!\(process\.env\.WB_DEVSIM === '1' && \(await loadDevsim\(jobs, ctx\)\)\)\) \{\s*const loaded = await loadStages\(jobs\);\s*const missing = STAGE_FILES\.filter/, '演示任务加载不上：照常加载真的任务，再看少了哪个');
});

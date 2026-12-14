// 任务接口 + SSE + 估算（规格 5、6.3、6.4 末尾）
// POST/GET /api/projects/:pid/jobs
// POST /api/jobs/:jid/pause|resume|cancel|retry
// GET  /api/estimate?pid=&type=&…
// GET  /api/events?pid=        SSE：job / changed / ping（12-14 起不再一个字一个字地推：AI 交回来一整轮才有字）
//
// 启动：建 jobs（挂到 ctx.jobs；接上本机服务时带上交给 AI 的那一头 ai/hand.mjs）→ 读 server/ai/stages/*.mjs 逐个 register(jobs) → jobs.init()
// 开任务：POST 带 { type, params, 渠道, 模型?, 深度? }——渠道、模型、深度是页面「AI 用」选的（Base.CH，CH.fill 补的），这个任务的每一轮都交给它

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createJobs } from '../ai/jobs.mjs';
import { runAI } from '../ai/engine.mjs';
import { createHand, capsOf, SELF, WARM_UP } from '../ai/hand.mjs';
import { estimateRead, durationText, bibleCallPlan, bibleEstimateSec } from '../ai/readlib.mjs';
import { cardStatus } from '../ai/stages/read.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGES_DIR = path.resolve(HERE, '..', 'ai', 'stages');
export const PING_MS = 20000;
const UNFINISHED = ['queued', 'running', 'paused'];

function log(...a) {
  console.log('[任务]', ...a);
}

function httpError(status, code, message) {
  return Object.assign(new Error(message), { status, code, message });
}

// 只给测试用的内置任务（NODE_ENV=test）：按 steps 报进度，再用假 spec 原样交回 text
// 12-14 留着（H3）：ai.sse、f2.jobsfile、seam.server、接入 这几个测试拿它当最小的一个任务（不碰书、不叫 AI）；只在 NODE_ENV=test 时有
export const ECHO_SPEC = {
  name: 'echo',
  version: 'echo-1',
  system: '',
  build: (input) => String(input?.text ?? ''),
  schema: null,
  mock: (input) => String(input?.text ?? ''),
};

export function registerEcho(jobs) {
  jobs.register('echo', async (job, tools) => {
    const steps = Math.max(0, Number(job.params?.steps) || 0);
    const stepMs = Math.max(0, Number(job.params?.stepMs) || 0);
    for (let i = 1; i <= steps; i++) {
      await tools.checkPaused();
      if (stepMs) await new Promise((r) => setTimeout(r, stepMs));
      tools.progress(i, steps, `第 ${i} / ${steps} 步`);
    }
    await tools.checkPaused();
    const s = await tools.runAI({ spec: ECHO_SPEC, input: { text: job.params?.text ?? '' }, settings: { engine: 'mock' } });
    return { text: s.text };
  });
}

// ai/stages/ 下该有的任务文件（少了一个，那几种任务就认不出来）：开的时候对一遍，少了记一笔
export const STAGE_FILES = ['bible.mjs', 'edit.mjs', 'links.mjs', 'plan.mjs', 'read.mjs', 'write.mjs'];

// 读 ai/stages/ 下的每个文件，调它的 register(jobs)；目录不存在或为空就跳过
export async function loadStages(jobs, dir = STAGES_DIR) {
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.mjs')).sort();
  } catch {
    return [];
  }
  const loaded = [];
  for (const f of files) {
    try {
      const mod = await import(pathToFileURL(path.join(dir, f)).href);
      const reg = typeof mod.register === 'function' ? mod.register : typeof mod.default?.register === 'function' ? mod.default.register : typeof mod.default === 'function' ? mod.default : null;
      if (!reg) {
        log(`任务文件没有 register：${f}`);
        continue;
      }
      await reg(jobs);
      loaded.push(f);
    } catch (e) {
      log(`任务文件加载失败：${f} ${e?.name || ''} ${e?.code || ''}`);
    }
  }
  return loaded;
}

// 演示任务（规格 12.2）：环境变量 WB_DEVSIM=1 时不加载 ai/stages/，九种任务都由 通用工具/测试/改编工作台/tools/devsim.mjs 顶上。只给界面开发用。
// 12-14 留着（H3）：seam.server 的「演示任务（真服务）」那几组和 desk-trial 靠它；不设这个环境变量时一行都不跑，装好的软件里也没有 测试 文件夹
export const DEVSIM_FILE = path.resolve(HERE, '..', '..', '..', '测试', '改编工作台', 'tools', 'devsim.mjs');
export async function loadDevsim(jobs, ctx, file = DEVSIM_FILE) {
  try {
    const mod = await import(pathToFileURL(file).href);
    const reg = typeof mod.register === 'function' ? mod.register : mod.default?.register || mod.default;
    if (typeof reg !== 'function') throw new Error('devsim 没有 register');
    await reg(jobs, ctx);
    log('演示任务已启用（只给界面开发用）');
    return true;
  } catch (e) {
    log(`演示任务加载失败 ${e?.name || ''} ${e?.code || ''}`);
    return false;
  }
}

// ---------- 估算 ----------
async function getSettings(ctx) {
  try {
    return (await ctx.settings?.get?.()) || {};
  } catch {
    return {};
  }
}

function rangeText(a, b) {
  return a === b ? `大约 ${a} 分钟` : `大约 ${a}–${b} 分钟`;
}

// 页面「AI 用」选的（R2：Base.CH 的渠道，CH.fill 补的模型、深度）。接上本机服务时没给渠道的，用「给我提示词」
export function aiOf(body, linked) {
  const pick = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const 渠道 = pick(body?.渠道, 40) || (linked ? SELF : '');
  if (!渠道) return null;
  const ai = { 渠道 };
  const 模型 = pick(body?.模型, 60);
  const 深度 = pick(body?.深度, 20);
  if (模型) ai.模型 = 模型;
  if (深度) ai.深度 = 深度;
  return ai;
}

// 估一估（规格 17.7；12-14 起照「AI 用」选的那个分档算要交给 AI 几轮，时间只是粗估：交给人的要看人什么时候贴回来）
// q：{ pid, type, scope, count, from, to, episodeIds, 渠道 }
export async function estimate(ctx, q = {}) {
  const s = await getSettings(ctx);
  const type = q.type || 'read';
  const pid = q.pid;
  const caps = capsOf(String(q.渠道 || (ctx.service ? SELF : 'mock')));
  let calls = 1;
  let rounds = 1;
  let minutes = [1, 2];
  let secs = null; // 有秒数的（读书、整理档案）按秒数说「大约 N 分钟 / 大约 1 小时」
  // 整理档案要几轮：人物、分段大纲各照分档分几轮，故事大纲、核对名字各一轮
  const bibleRounds = (bp) => Math.ceil(bp.peopleBatches / caps.other) + Math.ceil(bp.arcCalls / caps.other) + bp.book + bp.merge;

  if (type === 'read' && pid) {
    let chapters = [];
    try {
      chapters = ((await ctx.store.getChapters(pid))?.chapters || []).filter((c) => !c.hidden);
    } catch {}
    let pick = chapters;
    const scope = q.scope || 'first';
    if (scope === 'first') {
      pick = chapters.slice(0, Math.max(1, Number(q.count) || 30));
    } else if (scope === 'rest') {
      // 没读的章：和 GET cards、通读任务同一个判断
      let missing = null;
      try { missing = new Set(cardStatus(chapters, (await ctx.store.listCards(pid)) || [], { settings: s }).missing); } catch {}
      pick = missing ? chapters.filter((c) => missing.has(c.id)) : chapters;
    } else if (scope === 'range') {
      const i = q.from ? chapters.findIndex((c) => c.id === q.from) : 0;
      const j = q.to ? chapters.findIndex((c) => c.id === q.to) : chapters.length - 1;
      pick = chapters.slice(Math.max(0, i), (j < 0 ? chapters.length - 1 : j) + 1);
    }
    // 秒数和通读任务第一句的 etaSec 同一套算法（stages/read.mjs）：读照「一轮 caps.read 个」排，整理档案照「一轮 caps.other 份」；
    // 轮数：头一轮最多 3 个单元，之后每轮照分档
    const est = estimateRead(pick, { conc: caps.read, serial: 0 });
    calls = est.calls;
    secs = Math.round(est.readSec + bibleEstimateSec(pick.length, { conc: caps.other }));
    const warm = Math.min(WARM_UP, caps.read, est.units);
    rounds = (est.units ? 1 + Math.ceil((est.units - warm) / caps.read) : 0) + bibleRounds(bibleCallPlan(pick.length));
  } else if (type === 'write') {
    let n = 1;
    if (q.episodeIds) n = String(q.episodeIds).split(',').filter(Boolean).length || 1;
    else if (q.count) n = Math.max(1, Number(q.count) || 1);
    calls = n;
    rounds = Math.ceil(n / caps.write);
    minutes = [rounds, rounds * 3];
  } else if (type === 'plan' && pid) {
    let chapters = 30;
    try {
      const all = ((await ctx.store.getChapters(pid))?.chapters || []).filter((c) => !c.hidden);
      const i = q.from ? all.findIndex((c) => c.id === q.from) : 0;
      const j = q.to ? all.findIndex((c) => c.id === q.to) : all.length - 1;
      chapters = Math.max(1, (j < 0 ? all.length - 1 : j) - Math.max(0, i) + 1);
    } catch {}
    calls = chapters > 40 ? Math.ceil(chapters / 30) : 1;
    rounds = calls; // 分集一段接一段（后一段要看前一段分出来的集）
    minutes = [calls, calls * 2];
  } else if (type === 'bible') {
    let n = 30;
    try { n = ((await ctx.store.getChapters(pid))?.chapters || []).filter((c) => !c.hidden).length || 30; } catch {}
    const bp = bibleCallPlan(n);
    calls = bp.peopleBatches + bp.arcCalls + bp.book + bp.merge;
    rounds = bibleRounds(bp);
    secs = bibleEstimateSec(n, { conc: caps.other });
  }
  if (secs != null) minutes = [Math.max(1, Math.floor(secs / 60)), Math.max(1, Math.ceil(secs / 60))];
  const when = secs != null ? durationText(secs) : rangeText(minutes[0], minutes[1]);
  return { calls, rounds, minutes, note: `分 ${rounds} 轮交给 AI，${when}`, ...(secs != null ? { sec: secs } : {}) };
}

// ---------- 注册 ----------
export default async function register(router, ctx) {
  // 接上本机服务（接入.cjs 带着 --service、--root 开的）：AI 交给软件的 AI 任务；没接上（测试直接开的）只有测试用的假引擎
  const hand = ctx.service ? createHand({ port: ctx.service.port, root: ctx.service.root, data: ctx.dataDir, log }) : null;
  const jobs = createJobs({ store: ctx.store, bus: ctx.bus, settings: ctx.settings, runAI, hand, log });
  ctx.jobs = jobs;

  router.post('/api/projects/:pid/jobs', async (req, res, { params, body }) => {
    await jobs.ready;
    const type = body?.type;
    if (!type || typeof type !== 'string') throw httpError(400, 'badRequest', '没说要做哪种事');
    let project = null;
    try {
      project = await ctx.store.getProject(params.pid);
    } catch {}
    if (!project) throw httpError(404, 'noProject', '没找到这个项目，可能已经删掉了');
    // 上次重新切章还没收拾好（规格 20.10）：先收拾；收拾不了回 409，不在半套原文上干活（content.mjs 给的）
    await ctx.mustSettled?.(params.pid);
    return await jobs.add(params.pid, type, body?.params && typeof body.params === 'object' ? body.params : {}, aiOf(body, !!ctx.service));
  });

  router.get('/api/projects/:pid/jobs', async (req, res, { params }) => {
    await jobs.ready;
    // 项目不在（删掉了/正等着进回收站）→ 404，也免得把空任务表读进内存
    let project = null;
    try {
      project = await ctx.store.getProject(params.pid);
    } catch {}
    if (!project) throw httpError(404, 'noProject', '没找到这个项目，可能已经删掉了');
    return { jobs: await jobs.list(params.pid) };
  });

  for (const action of ['pause', 'resume', 'cancel', 'retry']) {
    router.post(`/api/jobs/:jid/${action}`, async (req, res, { params }) => {
      await jobs.ready;
      return await jobs[action](params.jid);
    });
  }

  router.get('/api/estimate', async (req, res, { query }) => {
    return await estimate(ctx, query || {});
  });

  router.get('/api/events', (req, res, { query }) => {
    const pid = query?.pid || '';
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.flushHeaders?.();
    req.socket?.setTimeout?.(0);
    req.socket?.setNoDelay?.(true);

    let closed = false;
    const send = (event, data) => {
      if (closed) return;
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`);
      } catch {}
    };
    const mine = (d) => !pid || d?.pid === pid;
    const onJob = (j) => mine(j) && send('job', j);
    const onChanged = (c) => mine(c) && send('changed', c);
    ctx.bus.on('job', onJob);
    ctx.bus.on('changed', onChanged);
    const ping = setInterval(() => send('ping', { t: Date.now() }), PING_MS);
    ping.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      ctx.bus.off('job', onJob);
      ctx.bus.off('changed', onChanged);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    res.write(': 连上了\n\n');
    // 一连上：这个项目没结束的任务各发一次
    if (pid) {
      jobs.ready
        .then(() => Promise.resolve(ctx.store.getProject?.(pid)).catch(() => null))
        .then((p) => (p ? jobs.list(pid) : []))
        .then((list) => list.filter((j) => UNFINISHED.includes(j.state)).reverse().forEach((j) => send('job', j)))
        .catch(() => {});
    }
    return undefined;
  });

  if (process.env.NODE_ENV === 'test') registerEcho(jobs);
  try {
    // 演示任务加载不上（装好的软件里没有 测试 这个文件夹）：照常加载真的任务，不能一种任务都没有
    if (!(process.env.WB_DEVSIM === '1' && (await loadDevsim(jobs, ctx)))) {
      const loaded = await loadStages(jobs);
      const missing = STAGE_FILES.filter((f) => !loaded.includes(f));
      if (missing.length) log(`任务文件少了或者没加载上：${missing.join('、')}（这几种任务点了会说不认识，小说改编没装全）`);
    }
  } finally {
    await jobs.init();
  }
  return jobs;
}

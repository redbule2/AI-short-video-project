// 任务队列（规格 6.3）
// createJobs({ store, bus, settings, runAI, hand, log }) → jobs
// jobs.register(type, handler)   handler(job, tools)
//   tools = { store, runAI, signal, settings, caps, progress(done, total, note) | progress({ done, total, note, doneIds, etaSec }),
//             busy(+1/-1), checkPaused(), log }
// jobs.add(pid, type, params, ai) / list(pid) / get(id) / pause(id) / resume(id) / cancel(id) / retry(id)
// jobs.init()（启动时把所有项目里 running/queued 的改成 paused）/ jobs.flush()（立刻落盘）/ jobs.ready
//
// 排队：read|bible|plan|planOne|links|write（以及没列出的类型）同一个项目一次一个；
//       rewrite|revise|review 可以和它们同时跑，但同一集（params.episodeId）一次一个。
// 暂停：正在跑的任务 → 处理函数下一次调 checkPaused() 时卡住；排队中的 → 不开始。
// 取消：AbortController.abort()，卡在 checkPaused 里的会被放出来并抛「已经停下了」。
// 暂停说实话（规格 16.2 第 6 条）：手上已经交出去的那一轮会做完，这段时间说明写「正在收尾…」，
//   手上（tools.busy 报的 + 正在进行的调用）是 0、又有人卡在 checkPaused 时才写「已暂停」。状态一直是 paused。
// 12-14 起 AI 一律交给软件的 AI 任务（R1–R11）：hand（ai/hand.mjs）给每个任务开一个 session，同时问的几份凑成一轮交出去；
//   job.ai = 开任务时页面「AI 用」选的 { 渠道, 模型?, 深度? }，这个任务的每一轮都用它；
//   job.round = 现在这一轮（本机服务那件「改编」的号、对话名、交给谁、等谁、格式错），页面照它说，服务重开后「继续」照它接着等。
//   限流、额度、网络这些由软件的 AI 任务那边管，这里不再等、不再降并发。
//   tools.caps = 这个渠道一轮最多几份（hand.mjs 的 CAPS）：阶段代码照它定同时问几份。
// progress.doneIds（规格 17.8 第 1 条）：处理函数报的「已经做完的东西」，跟着进度落盘；「继续」「再试一次」都保留。

import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { EngineError, isEngineError } from './engine.mjs';
import { capsOf } from './hand.mjs';

export const LIGHT_TYPES = ['rewrite', 'revise', 'review'];
export const ACTIVE_STATES = ['queued', 'running', 'paused'];
export const KEEP_JOBS = 80;
export const SAVE_DELAY_MS = 300;
export const SAVE_RETRY_FIRST_MS = 1000;   // 存盘失败后隔多久再存（每回加倍）
export const SAVE_RETRY_MAX_MS = 30_000;   // 最多隔这么久
export const EMIT_GAP_MS = 250; // 同一个任务每秒最多 4 次

const GENERIC_ERROR = 'AI 这次没做完，再试一次';
const RESTART_NOTE = '上次没跑完，点继续';
const UNDELETED_NOTE = '书没删成，点继续接着做';
export const PAUSED_NOTE = '已暂停';
export const WRAPPING_READ_NOTE = '正在收尾，手上这几章读完就停';
export const WRAPPING_NOTE = '正在收尾，马上停';
const WRAP_NOTES = new Set([PAUSED_NOTE, WRAPPING_READ_NOTE, WRAPPING_NOTE]);

function httpError(status, code, message) {
  return Object.assign(new Error(message), { status, code, message });
}

function pad(n) {
  return String(n).padStart(2, '0');
}
function localNow() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function laneOf(job) {
  if (LIGHT_TYPES.includes(job.type)) return `ep:${job.pid}:${job.params?.episodeId ?? ''}`;
  return `heavy:${job.pid}`;
}

// hand：交给 AI 的那一头（ai/hand.mjs 的 createHand；没接上本机服务时是 null，只有测试用的假引擎）
export function createJobs({ store, bus, settings, runAI, hand = null, log } = {}) {
  const logger = typeof log === 'function' ? log : (...a) => console.log('[任务]', ...a);
  const handlers = new Map();
  const byPid = new Map(); // pid → Job[]（按创建先后）
  const rts = new Map(); // id → { active, ctrl, waiters, lastEmit, emitTimer }
  const loading = new Map(); // pid → Promise
  const saveTimers = new Map(); // pid → timer
  const savePending = new Set();
  const forgotten = new Set(); // 删掉的项目：不再写 jobs.json（撤销删除后下次用到时重新读盘）
  let readyResolve;
  const ready = new Promise((r) => (readyResolve = r));
  let initDone = false;

  const now = () => (typeof store?.now === 'function' ? store.now() : localNow());
  const newId = () => (typeof store?.newId === 'function' ? store.newId('j') : 'j_' + randomBytes(4).toString('hex'));
  const getSettings = async () => {
    if (settings && typeof settings.get === 'function') return (await settings.get()) || {};
    if (typeof settings === 'function') return (await settings()) || {};
    return settings || {};
  };

  function rtOf(id) {
    let rt = rts.get(id);
    if (!rt) {
      rt = { active: false, ctrl: null, waiters: [], lastEmit: 0, emitTimer: null };
      resetRt(rt);
      rts.set(id, rt);
    }
    return rt;
  }
  function resetRt(rt) {
    rt.busy = 0; // 处理函数用 tools.busy 报的「手上还有几个」
    rt.calls = 0; // 正在进行的 AI 调用
    rt.parked = 0; // 手上的、但正卡着没在调用的（暂停着）
    rt.noteBefore = null; // 暂停之前的说明，继续后放回去
    rt.refreshPauseNote = null;
  }

  // ---------- 读写 jobs.json ----------
  async function readFromDisk(pid) {
    try {
      let r;
      if (typeof store?.getJobs === 'function') {
        r = await store.getJobs(pid); // F1 实现：返回 { jobs }（也兼容直接返回数组）
      } else if (typeof store?.paths === 'function' && typeof store?.readJson === 'function') {
        r = await store.readJson(store.paths(pid).jobs, { jobs: [] });
      }
      const arr = Array.isArray(r) ? r : Array.isArray(r?.jobs) ? r.jobs : [];
      return arr.filter((j) => j && j.id);
    } catch (e) {
      logger(`读任务记录失败 ${pid} ${e?.code || e?.name || ''}`);
      if (e?.code === 'badData') await keepBroken(pid);
      return [];
    }
  }

  // 规格 18.1 第 8 条：jobs.json 读不出来时，先改名成 jobs.坏的.<时间>.json 留着，再写新的（免得被新的一份盖掉）
  async function keepBroken(pid) {
    let file = null;
    try {
      file = typeof store?.paths === 'function' ? store.paths(pid)?.jobs : null;
    } catch {}
    if (!file) return;
    const d = new Date();
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const to = path.join(path.dirname(file), `jobs.坏的.${stamp}.json`);
    try {
      await fsp.rename(file, to);
    } catch {
      try {
        await fsp.copyFile(file, to);
      } catch (e2) {
        logger(`这个项目的任务记录读不出来，也没能另存（${e2?.code || ''}），先不往里写：${pid}`);
        forgotten.add(pid);
        return;
      }
    }
    logger(`这个项目的任务记录读不出来，已经另存成 ${path.basename(to)}，从空的重新记：${pid}`);
  }

  async function writeToDisk(pid) {
    if (forgotten.has(pid)) return;
    // 项目已经删掉（挪走）了：不写，免得把项目目录又建出来（F5 验收发现）
    if (typeof store?.getProject === 'function') {
      try {
        if (!(await store.getProject(pid))) return;
      } catch {}
    }
    const list = byPid.get(pid) || [];
    const data = { jobs: list.map(publicJob) };
    if (typeof store?.saveJobs === 'function') {
      await store.saveJobs(pid, data.jobs); // F1 实现：收数组，存成 { jobs }
    } else if (typeof store?.paths === 'function' && typeof store?.writeJson === 'function') {
      await store.writeJson(store.paths(pid).jobs, data);
    }
  }

  function ensureLoaded(pid) {
    if (byPid.has(pid)) return Promise.resolve(byPid.get(pid));
    forgotten.delete(pid);
    if (loading.has(pid)) return loading.get(pid);
    const p = (async () => {
      const arr = await readFromDisk(pid);
      let fixed = 0;
      for (const j of arr) {
        j.pid = j.pid || pid;
        j.progress = j.progress || { done: 0, total: 0, note: '' };
        // 上次服务关掉时还在跑/在排队的 → 暂停，等编剧点继续
        if (j.state === 'running' || j.state === 'queued') {
          j.state = 'paused';
          j.progress.note = RESTART_NOTE;
          fixed++;
        } else if (j.state === 'paused' && (j.progress.note === WRAPPING_NOTE || j.progress.note === WRAPPING_READ_NOTE)) {
          // 上次关掉时还在收尾：处理函数已经不在了
          j.progress.note = RESTART_NOTE;
          fixed++;
        }
      }
      if (!byPid.has(pid)) byPid.set(pid, arr);
      loading.delete(pid);
      if (fixed) scheduleSave(pid);
      return byPid.get(pid);
    })();
    loading.set(pid, p);
    return p;
  }

  function trim(pid) {
    const list = byPid.get(pid);
    if (!list || list.length <= KEEP_JOBS) return;
    // 只留最近 80 条；没结束的永远留着
    let extra = list.length - KEEP_JOBS;
    const keep = [];
    for (const j of list) {
      if (extra > 0 && !ACTIVE_STATES.includes(j.state) && !rts.get(j.id)?.active) {
        extra--;
        rts.delete(j.id);
        continue;
      }
      keep.push(j);
    }
    // 原地改，不换数组：add() 等标题的时候手上拿着这个数组，换了的话它推进去的新任务就丢了（状态一变就存盘以后，这一下常碰上）
    list.splice(0, list.length, ...keep);
  }

  function scheduleSave(pid) {
    savePending.add(pid);
    if (saveTimers.has(pid)) return;
    saveTimers.set(
      pid,
      setTimeout(() => {
        saveTimers.delete(pid);
        doSave(pid);
      }, SAVE_DELAY_MS),
    );
  }

  // 马上存（任务的状态变了）：软件退出、本机服务被硬关时，后台子进程当场就被系统一起关掉，收不了尾；
  // 隔 300 毫秒才存的进度丢一点不要紧，开始、做完、出错、暂停、取消这些不能丢
  function saveNow(pid) {
    savePending.add(pid);
    clearTimeout(saveTimers.get(pid));
    saveTimers.delete(pid);
    return doSave(pid);
  }

  // 同一个项目的存盘一个接一个：后存的那次拿的一定是更新的样子，不会被先拿、后写完的旧样子盖掉
  const saveChains = new Map(); // pid → 最后一次存盘的 promise
  function doSave(pid) {
    const run = (saveChains.get(pid) || Promise.resolve()).then(() => saveOnce(pid));
    saveChains.set(pid, run);
    run.then(() => { if (saveChains.get(pid) === run) saveChains.delete(pid); });
    return run;
  }
  async function saveOnce(pid) {
    if (!savePending.has(pid)) return;
    savePending.delete(pid);
    trim(pid);
    try {
      await writeToDisk(pid);
      retryMs.delete(pid);
    } catch (e) {
      logger(`存任务记录失败 ${pid} ${e?.code || e?.name || ''}，过一会儿再存`);
      retryLater(pid);
    }
  }

  // 存盘失败（文件被占着、磁盘满了）：放回待存的单子，隔 1 秒再存，每回加倍，最多隔 30 秒，存上为止
  // （不然「做完」那一下没存上、后面又没有别的变化时，盘上一直写着「在跑」）。项目删了、关服务了就不再试
  const retryMs = new Map(); // pid → 上一回隔了多久
  let closed = false;
  function retryLater(pid) {
    if (closed || forgotten.has(pid)) return;
    savePending.add(pid);
    if (saveTimers.has(pid)) return;
    const ms = Math.min((retryMs.get(pid) || SAVE_RETRY_FIRST_MS / 2) * 2, SAVE_RETRY_MAX_MS);
    retryMs.set(pid, ms);
    const t = setTimeout(() => {
      saveTimers.delete(pid);
      doSave(pid);
    }, ms);
    t.unref?.();
    saveTimers.set(pid, t);
  }

  // 立刻落盘：还没存的马上存，正在存的也等它存完
  async function flush() {
    const pids = [...savePending];
    for (const pid of pids) {
      clearTimeout(saveTimers.get(pid));
      saveTimers.delete(pid);
    }
    await Promise.all([...pids.map(doSave), ...saveChains.values()]);
  }

  // ---------- 发事件（节流，最后一次一定发） ----------
  function publicJob(j) {
    return {
      id: j.id,
      pid: j.pid,
      type: j.type,
      title: j.title,
      state: j.state,
      params: j.params,
      progress: j.progress,
      error: j.error ?? null,
      result: j.result ?? null,
      createdAt: j.createdAt,
      startedAt: j.startedAt ?? null,
      endedAt: j.endedAt ?? null,
      // 12-14：开任务时选的 AI（渠道、模型、深度）和现在这一轮（交给谁、在哪个对话里、等谁）
      ...(j.ai ? { ai: j.ai } : {}),
      ...(j.round ? { round: j.round } : {}),
    };
  }
  function snapshot(j) {
    try {
      return structuredClone(publicJob(j));
    } catch {
      return JSON.parse(JSON.stringify(publicJob(j)));
    }
  }

  function emitNow(job) {
    const rt = rtOf(job.id);
    rt.lastEmit = Date.now();
    clearTimeout(rt.emitTimer);
    rt.emitTimer = null;
    try {
      bus?.emit?.('job', snapshot(job));
    } catch (e) {
      logger(`发任务事件出错 ${job.id} ${e?.name || ''}`);
    }
  }

  function changed(job) {
    const rt = rtOf(job.id);
    if (rt.savedState !== job.state) { rt.savedState = job.state; saveNow(job.pid); }   // 状态变了：马上存
    else scheduleSave(job.pid);   // 只是进度：隔 300 毫秒并成一次存
    const wait = rt.lastEmit + EMIT_GAP_MS - Date.now();
    if (wait <= 0 && !rt.emitTimer) return emitNow(job);
    if (!rt.emitTimer) rt.emitTimer = setTimeout(() => emitNow(job), Math.max(wait, 0));
    // 已经有一个待发的：到时候发的就是最新状态，不会丢
  }

  // ---------- 标题 ----------
  async function episodeNo(pid, eid) {
    if (!eid) return null;
    try {
      const plan = await store?.getPlan?.(pid);
      const ep = plan?.episodes?.find((e) => e.id === eid);
      if (ep?.no) return ep.no;
    } catch {}
    const m = String(eid).match(/(\d+)/);
    return m ? Number(m[1]) : null;
  }

  async function makeTitle(pid, type, params = {}) {
    let bookTitle = '';
    try {
      bookTitle = (await store?.getProject?.(pid))?.title || '';
    } catch {}
    const book = bookTitle ? `《${bookTitle}》` : '';
    const ep = async (id) => {
      const n = await episodeNo(pid, id);
      return n ? `第 ${n} 集` : '这一集';
    };
    switch (type) {
      case 'read':
        return `通读${book || '原著'}`;
      case 'bible':
        return '整理故事档案';
      case 'plan':
        return params.mode === 'append' ? '接着往下分集' : params.mode === 'redo' ? '重出分集大纲' : '出分集大纲';
      case 'planOne':
        return `重出${await ep(params.episodeId)}的大纲`;
      case 'links':
        return params.fix ? `给${await ep(params.fix)}接上钩子` : '检查钩子链';
      case 'write': {
        const ids = Array.isArray(params.episodeIds) ? params.episodeIds : [];
        if (ids.length === 1) return `写${await ep(ids[0])}剧本`;
        if (ids.length > 1) {
          // 集号取最小和最大；不连着（或有认不出集号的）写「写 N 集剧本」（规格 19.2 第 4 条）
          const nos = await Promise.all(ids.map((id) => episodeNo(pid, id)));
          const uniq = [...new Set(nos)];
          if (uniq.every((n) => n)) {
            const a = Math.min(...uniq);
            const b = Math.max(...uniq);
            if (b - a + 1 === uniq.length) return a === b ? `写第 ${a} 集剧本` : `写第 ${a}–${b} 集剧本`;
          }
          return `写 ${ids.length} 集剧本`;
        }
        return '写剧本';
      }
      case 'rewrite':
        return `改${await ep(params.episodeId)}的一条`;
      case 'revise':
        return `按要求改${await ep(params.episodeId)}`;
      case 'review':
        return `审一遍${await ep(params.episodeId)}`;
      case 'echo':
        return '试跑任务';
      default:
        return 'AI 任务';
    }
  }

  // ---------- 调度 ----------
  function laneBusy(lane) {
    for (const list of byPid.values()) {
      for (const j of list) if (rts.get(j.id)?.active && laneOf(j) === lane) return true;
    }
    return false;
  }

  let scheduling = false;
  let again = false;
  function schedule() {
    if (scheduling) {
      again = true; // 调度中途又有变化（比如事件监听里加了任务），这一轮完了再来一轮
      return;
    }
    scheduling = true;
    try {
      do {
        again = false;
        for (const list of byPid.values()) {
          for (const j of list) {
            if (j.state !== 'queued' || rts.get(j.id)?.active) continue;
            if (laneBusy(laneOf(j))) continue;
            start(j);
          }
        }
      } while (again);
    } finally {
      scheduling = false;
    }
  }

  function start(job) {
    const rt = rtOf(job.id);
    rt.active = true;
    rt.ctrl = new AbortController();
    rt.waiters = [];
    job.state = 'running';
    job.startedAt = now();
    job.endedAt = null;
    job.error = null;
    job.result = null;
    const n0 = job.progress?.note;
    if (n0 === '排队中' || n0 === RESTART_NOTE || WRAP_NOTES.has(n0)) {
      job.progress = { ...job.progress, note: '' };
    }
    resetRt(rt);
    changed(job);
    run(job, rt); // 不等
  }

  async function run(job, rt) {
    const signal = rt.ctrl.signal;
    const handler = handlers.get(job.type);
    // ---- 暂停说实话 ----
    // held：交给 AI 的那一头正卡着等「继续」（手上那一轮已经做完，新的一轮还没交出去）——这时手上什么都没有
    const handsFull = () => !rt.held && (rt.calls > 0 || rt.busy - rt.parked > 0);
    const wrapNote = () => (job.type === 'read' ? WRAPPING_READ_NOTE : WRAPPING_NOTE);
    function refreshPauseNote() {
      if (job.state !== 'paused') return;
      const want = handsFull() ? wrapNote() : PAUSED_NOTE;
      if (job.progress?.note !== want) {
        job.progress = { ...job.progress, note: want };
        changed(job);
      }
    }
    rt.refreshPauseNote = refreshPauseNote;
    const waitResume = () => new Promise((resolve, reject) => rt.waiters.push({ resolve, reject }));
    // 手上的调用：暂停着就先卡住（这时不算「手上」），继续后再调
    async function parkWhilePaused() {
      while (job.state === 'paused') {
        if (signal.aborted) throw new EngineError('aborted');
        rt.parked++;
        refreshPauseNote();
        try {
          await waitResume();
        } finally {
          rt.parked--;
        }
      }
      if (signal.aborted || job.state === 'canceled') throw new EngineError('aborted');
    }
    // 交给 AI 的那一头（R3）：一个任务一个 session；没接上本机服务就没有（只有测试用的假引擎）
    const session = hand
      ? hand.session({
        job,
        signal,
        changed: () => changed(job),
        // 暂停：手上这一轮做完，新的一轮等「继续」
        waitResume: async () => {
          if (job.state !== 'paused') return parkWhilePaused();
          rt.held = true;
          refreshPauseNote();
          try { await parkWhilePaused(); } finally { rt.held = false; }
        },
        bookName: async () => (await store?.getProject?.(job.pid))?.title || '',
      })
      : null;
    const channel = session ? session.channel : String(job.ai?.渠道 || 'mock');

    const tools = {
      store,
      signal,
      settings: { get: getSettings },
      caps: capsOf(channel), // 这个渠道一轮最多几份：阶段代码照它定同时问几份
      log: (...a) => logger(`[${job.id}]`, ...a),
      // 问 AI 一份（opts = { spec, input, what }）：暂停着先卡住；交给 session 凑进一轮
      runAI: async (opts = {}) => {
        await parkWhilePaused();
        const s = opts.settings || (await getSettings());
        rt.calls++;
        try {
          // 处理函数自己指定了测试用的假引擎（只有 NODE_ENV=test 的试跑任务这样）：不交出去
          return await runAI({ ...opts, settings: s, signal, session: opts.settings?.engine === 'mock' ? null : session });
        } finally {
          rt.calls--;
          refreshPauseNote();
        }
      },
      // 手上还有几个（并发的任务用：开始一个单元 +1，做完 -1）
      busy(delta = 0) {
        rt.busy = Math.max(0, rt.busy + (Number(delta) || 0));
        refreshPauseNote();
      },
      // progress(done, total, note) 或 progress({ done, total, note, doneIds, etaSec })
      progress(done, total, note) {
        if (job.state === 'canceled') return;
        const o = done && typeof done === 'object' ? done : { done, total, note };
        const p0 = job.progress || {};
        // 暂停着的时候只更新数字，说明保持不变（处理函数在下一次 checkPaused 之前还可能报进度）
        const hold = job.state === 'paused';
        const p = {
          done: o.done ?? p0.done ?? 0,
          total: o.total ?? p0.total ?? 0,
          note: hold ? (p0.note ?? '') : (o.note ?? p0.note ?? ''),
        };
        const ids = Array.isArray(o.doneIds) ? o.doneIds.map(String) : p0.doneIds;
        if (ids) p.doneIds = ids;
        const eta = o.etaSec !== undefined ? o.etaSec : p0.etaSec;
        if (Number.isFinite(eta) && eta >= 0) p.etaSec = Math.round(eta);
        job.progress = p;
        changed(job);
      },
      checkPaused() {
        if (signal.aborted || job.state === 'canceled') return Promise.reject(new EngineError('aborted'));
        if (job.state !== 'paused') return Promise.resolve();
        const p = waitResume();
        refreshPauseNote(); // 真的卡住了：手上是 0 就写「已暂停」
        return p;
      },
    };

    let result;
    let err = null;
    try {
      if (!handler) throw new EngineError('failed', '这种任务还没做好');
      await Promise.resolve();
      result = await handler(job, tools);
    } catch (e) {
      err = e;
    }

    session?.close();
    rt.active = false;
    rt.ctrl = null;
    rt.waiters = [];
    if (job.state !== 'canceled') {
      if (err) {
        const aborted = signal.aborted || (isEngineError(err) && err.code === 'aborted');
        if (aborted) {
          job.state = 'canceled';
        } else {
          job.state = 'error';
          job.error = { message: userMessage(err) };
          // 出错也如实写做成了多少（处理函数可以把结果挂在错误上：err.result）
          if (err && err.result !== undefined) job.result = err.result;
          const p = job.progress || {};
          job.progress = { done: p.done || 0, total: p.total || 0, note: '', ...(p.doneIds ? { doneIds: p.doneIds } : {}) };
          logError(job, err);
        }
      } else {
        job.state = 'done';
        job.result = result === undefined ? null : result;
        const p = job.progress || {};
        // 做完了：不留最后一步的说明（规格 17.7 第 6 条）
        // 有没做成的（result.failed）就照实留着做成的数，不填满
        const someFailed = Array.isArray(job.result?.failed) && job.result.failed.length > 0;
        job.progress = { done: p.total && !someFailed ? p.total : p.done || 0, total: p.total || 0, note: '', ...(p.doneIds ? { doneIds: p.doneIds } : {}) };
      }
    }
    job.endedAt = now();
    changed(job);
    schedule();
  }

  function userMessage(e) {
    if (isEngineError(e)) return e.message;
    if (e && typeof e.userMessage === 'string' && e.userMessage) return e.userMessage;
    return GENERIC_ERROR;
  }

  // 原始错误写日志：不写错误文字（可能夹着小说内容），只写名字、代码和调用位置
  function logError(job, e) {
    const frames = String(e?.stack || '')
      .split('\n')
      .slice(1, 4)
      .map((s) => s.trim())
      .join(' | ');
    const extra = isEngineError(e) ? ` ${e.code} ${e.detail || ''}` : ` ${e?.code || ''}`;
    logger(`任务出错 ${job.id} ${job.type} ${e?.name || typeof e}${extra} ${frames}`);
  }

  // ---------- 对外 ----------
  function findJob(id) {
    for (const list of byPid.values()) {
      const j = list.find((x) => x.id === id);
      if (j) return j;
    }
    return null;
  }

  async function mustFind(id) {
    let j = findJob(id);
    if (!j && typeof store?.listProjects === 'function') {
      try {
        const ps = await store.listProjects();
        await Promise.all((ps || []).map((p) => ensureLoaded(p.id || p)));
      } catch {}
      j = findJob(id);
    }
    if (!j) throw httpError(404, 'notFound', '没找到这个任务，可能已经清掉了');
    return j;
  }

  const api = {
    ready,
    register(type, handler) {
      if (typeof handler !== 'function') throw new TypeError('handler 必须是函数');
      handlers.set(type, handler);
      schedule();
    },
    has(type) {
      return handlers.has(type);
    },
    types() {
      return [...handlers.keys()];
    },

    async init() {
      if (initDone) return;
      initDone = true;
      try {
        const ps = (await store?.listProjects?.()) || [];
        await Promise.all(ps.map((p) => ensureLoaded(p.id || p)));
      } catch (e) {
        logger(`启动时读任务失败 ${e?.code || e?.name || ''}`);
      }
      await flush();
      readyResolve();
    },
    markReady() {
      readyResolve();
    },

    // ai：页面「AI 用」选的 { 渠道, 模型?, 深度? }（12-14，R2）：这个任务的每一轮都交给它
    async add(pid, type, params = {}, ai = null) {
      if (!pid) throw httpError(400, 'badRequest', '没说是哪个项目');
      if (!handlers.has(type)) throw httpError(400, 'badType', '这种任务还没做好');
      const list = await ensureLoaded(pid);
      const job = {
        ...(ai && ai.渠道 ? { ai } : {}),
        id: newId(),
        pid,
        type,
        title: await makeTitle(pid, type, params || {}),
        state: 'queued',
        params: params || {},
        progress: { done: 0, total: 0, note: '排队中' },
        error: null,
        result: null,
        createdAt: now(),
        startedAt: null,
        endedAt: null,
      };
      list.push(job);
      changed(job);
      schedule();
      return snapshot(job);
    },

    // 新的在前
    async list(pid) {
      const list = await ensureLoaded(pid);
      return list.map(snapshot).reverse();
    },
    // 同步版（SSE 一连上时用；没读过盘就空）
    listLoaded(pid) {
      return (byPid.get(pid) || []).map(snapshot).reverse();
    },
    async get(id) {
      return snapshot(await mustFind(id));
    },

    async pause(id) {
      const j = await mustFind(id);
      if (j.state === 'paused') return snapshot(j);
      if (j.state !== 'running' && j.state !== 'queued') throw httpError(409, 'badState', '这个任务已经结束了，不用暂停');
      const rt = rtOf(j.id);
      const wasRunning = j.state === 'running' && rt.active;
      if (wasRunning) rt.noteBefore = j.progress?.note ?? '';
      j.state = 'paused';
      j.progress = { ...j.progress, note: PAUSED_NOTE };
      if (wasRunning) rt.refreshPauseNote?.(); // 手上还有一轮没做完：「正在收尾…」
      changed(j);
      schedule();
      return snapshot(j);
    },

    async resume(id) {
      const j = await mustFind(id);
      if (j.state === 'running' || j.state === 'queued') return snapshot(j);
      if (j.state !== 'paused') throw httpError(409, 'badState', '这个任务已经结束了，可以点「再试一次」');
      const rt = rtOf(j.id);
      if (rt.active) {
        // 处理函数还在：放开卡在 checkPaused 的地方
        j.state = 'running';
        if (WRAP_NOTES.has(j.progress?.note) || j.progress?.note === RESTART_NOTE) {
          j.progress = { ...j.progress, note: rt.noteBefore ?? '' };
        }
        rt.noteBefore = null;
        const ws = rt.waiters.splice(0);
        ws.forEach((w) => w.resolve());
      } else {
        j.state = 'queued';
        j.progress = { ...j.progress, note: '排队中' };
      }
      changed(j);
      schedule();
      return snapshot(j);
    },

    async cancel(id) {
      const j = await mustFind(id);
      if (j.state === 'canceled') return snapshot(j);
      if (!ACTIVE_STATES.includes(j.state)) throw httpError(409, 'badState', '这个任务已经结束了');
      const rt = rtOf(j.id);
      j.state = 'canceled';
      j.endedAt = now();
      j.progress = { ...j.progress, note: '已取消' };
      if (rt.active) {
        try {
          rt.ctrl?.abort();
        } catch {}
        const ws = rt.waiters.splice(0);
        ws.forEach((w) => w.reject(new EngineError('aborted')));
      }
      changed(j);
      schedule();
      return snapshot(j);
    },

    async retry(id) {
      const j = await mustFind(id);
      if (j.state !== 'error' && j.state !== 'canceled') throw httpError(409, 'badState', '这个任务没出错，不用再试');
      if (rts.get(j.id)?.active) throw httpError(409, 'busy', '上一次还在收尾，稍等一下再点');
      j.state = 'queued';
      j.error = null;
      j.result = null;
      j.startedAt = null;
      j.endedAt = null;
      // 做完的东西（doneIds）留着：处理函数据此跳过（规格 17.8 第 1 条）
      const ids = j.progress?.doneIds;
      j.progress = { done: 0, total: 0, note: '排队中', ...(Array.isArray(ids) && ids.length ? { doneIds: ids } : {}) };
      changed(j);
      schedule();
      return snapshot(j);
    },

    flush,

    // 删项目之前调（F5 加的）：取消这个项目里没结束的任务，等处理函数收尾（最多 waitMs），
    // 把 jobs.json 落盘，然后从内存里拿掉。之后这个项目的任务不再写盘；撤销删除后再用到时会重新读盘。
    // 回这一下取消了哪几个任务：书没删成时交给 revive 改回暂停
    async forget(pid, { waitMs = 3000 } = {}) {
      const list = byPid.get(pid) || (loading.has(pid) ? await loading.get(pid) : null);
      if (!list) {
        forgotten.add(pid);
        return [];
      }
      const stopped = [];
      for (const j of list) {
        if (!ACTIVE_STATES.includes(j.state)) continue;
        try {
          await api.cancel(j.id);
          stopped.push(j.id);
        } catch {}
      }
      const t0 = Date.now();
      while (list.some((j) => rts.get(j.id)?.active) && Date.now() - t0 < waitMs) {
        await new Promise((r) => setTimeout(r, 20));
      }
      clearTimeout(saveTimers.get(pid));
      saveTimers.delete(pid);
      savePending.add(pid);
      await doSave(pid);
      forgotten.add(pid);
      for (const j of list) {
        const rt = rts.get(j.id);
        if (rt && !rt.active) {
          clearTimeout(rt.emitTimer);
          rts.delete(j.id);
        }
      }
      byPid.delete(pid);
      return stopped;
    },

    // 书没删成（还在原处）：forget 刚取消的那几个改回「暂停」，编剧点继续接着做。
    // 过了 waitMs 处理函数还没停手的不动（它收尾时还要改状态），留着「已取消」，点「再试一次」也行
    async revive(pid, ids) {
      if (!ids?.length) return;
      const list = await ensureLoaded(pid);
      for (const j of list) {
        if (!ids.includes(j.id) || j.state !== 'canceled' || rts.get(j.id)?.active) continue;
        j.state = 'paused';
        j.endedAt = null;
        j.progress = { ...j.progress, note: UNDELETED_NOTE };
        changed(j);
      }
    },

    // 关服务时用：取消定时器（不改状态，下次启动会变成 paused）；存盘失败的最后存一回，不再隔一阵重试
    async close() {
      closed = true;
      await flush();
      for (const rt of rts.values()) clearTimeout(rt.emitTimer);
    },
  };
  return api;
}

export default createJobs;

// 数据读写（规格第 2 节）。别的模块只通过它读写数据文件夹（本机服务带着开的时候是 项目.改编）里的东西。
// - 写一律原子写：先写 x.tmp-<随机> 再 rename；同一个文件的写在进程内排队。
// - 带 expectRev 的保存：和盘上不一样就抛 ConflictError（带 current）。
// - 每次保存后 bus.emit('changed', { pid, what, id?, rev?, by?, part? })。
//   by：'user' | 'ai'（谁存的）；剧本另有 part：'sugg'（只动了建议/批注/aiRef 之类）| 'all'（规格 11.1）。
// - AI 的写入走 patchScript / patchPlan / patchBible：在同一个文件的写队列里「读最新 → 深拷贝 → mutator → rev+1 → 写」。
import fs from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { now as nowStr, newId as makeId, randomId, stamp, hash16, PID_RE, SAFE_ID_RE } from './ids.mjs';
import { createTrash } from './trash.mjs';
import { diskError } from './http.mjs';

export class ConflictError extends Error {
  constructor(current, message) {
    super(message || '这份内容在别处改过了。');
    this.name = 'ConflictError';
    this.status = 409;
    this.code = 'conflict';
    this.current = current;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (x) => (x === undefined ? undefined : structuredClone(x));

export const AUTO_HISTORY_LIMIT = 60;

// 写文件出错时给编剧看的话在 http.mjs 的 diskError（规格 18.3 第 5 条）
export { diskError, DISK_MESSAGES } from './http.mjs';
export const JOBS_LIMIT = 80;

// 快照排序用的时间戳：毫秒，同一毫秒里也保证递增
let lastTs = 0;
function nextTs() { lastTs = Math.max(Date.now(), lastTs + 1); return lastTs; }

// 重新切章的备份（规格 16.2 第 2 条、20.10）：原著\.重切中-*（切的时候）→ 原著\重切前（切完了，只留最近一次）。
// 收拾过、不再算数的（换回过的、被更新的一份换下来的）先改名成 .重切收拾过-*，再送回收站；送不走的下次开服务接着送，再也不拿来换
export const RESPLIT_STAGE = '.重切中-';
export const RESPLIT_RETIRED = '.重切收拾过-';
export const RESPLIT_FRESH = '.新切的原文-';   // 重切时新原文先写在这儿，换上以后就没了；留下来的是切到一半软件被关掉的，开服务收拾时送回收站
const RESPLIT_JUNK = [RESPLIT_RETIRED, RESPLIT_FRESH];
let stageSeq = 0;   // 同一毫秒里建的备份也分得出先后

export function emptyBible() {
  return {
    rev: 0, read: { count: 0, lastChapterId: null },
    logline: '', synopsis: '', edited: { logline: false, synopsis: false },
    arcs: [], characters: [], mergeAsks: [], lore: [],
  };
}

export function emptyPlan() {
  return { rev: 0, nextId: 1, params: {}, decided: [], episodes: [], skipped: [] };
}

export function emptyChapters() {
  return { rev: 0, nextId: 1, chapters: [], log: { encoding: '', rule: 'auto', removedToc: false, removedLines: 0, notes: [] } };
}

// 剧本里「内容」那部分（比较有没有改动用）
export function scriptContent(s) {
  if (!s) return '';
  const scenes = (s.scenes || []).map((sc) => ({
    io: sc.io || '', place: sc.place || '', time: sc.time || '', tag: sc.tag || '',
    beats: (sc.beats || []).map((b) => ({ text: b.text || '', sec: b.sec ?? null })),
  }));
  return JSON.stringify({ title: s.title || '', pickup: s.pickup || '', core: s.core || '', hook: s.hook || '', scenes });
}

// 键排好序的 JSON（比较两份东西是不是一样，不受键的先后影响）
function stableJson(x) {
  if (Array.isArray(x)) return '[' + x.map(stableJson).join(',') + ']';
  if (x && typeof x === 'object') {
    return '{' + Object.keys(x).filter((k) => x[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stableJson(x[k])).join(',') + '}';
  }
  return JSON.stringify(x ?? null);
}

// 剧本里「AI 旁注」之外的部分：建议、批注、aiRef、rev、updatedAt 都不算
const SIDE_KEYS = new Set(['suggestions', 'notes', 'aiRef', 'rev', 'updatedAt']);
function scriptBody(s) {
  const o = {};
  for (const k of Object.keys(s || {})) if (!SIDE_KEYS.has(k)) o[k] = s[k];
  return stableJson(o);
}

// changed 事件的 part：前后比较。正文、标题、接讲钩、状态（以及条的锁定、出处这些）都没变 → 'sugg'，否则 'all'。
// 原来没有这份剧本 → 'all'。
export function scriptPart(before, after) {
  if (!before || !after) return 'all';
  if (scriptContent(before) !== scriptContent(after)) return 'all';
  if ((before.status || 'draft') !== (after.status || 'draft')) return 'all';
  return scriptBody(before) === scriptBody(after) ? 'sugg' : 'all';
}

// 谁存的：只认 'ai'，其余（user、restore……）都算人
const byOf = (by) => (by === 'ai' ? 'ai' : 'user');

// ---------- 分集大纲的重算（人存 savePlan、AI 存 patchPlan 共用，规格 2 节 plan.json） ----------
// 一集的 planHash：title + chapters + pickup + core + hook
export function planHashOf(ep) {
  return hash16(JSON.stringify([ep.title || '', ep.chapters || [], ep.pickup || '', ep.core || '', ep.hook || '']));
}

// 重算 no / planHash / link / nextId。old = 盘上原来那份（没有就 null）。会改 plan 本身并返回它。
export function recomputePlan(plan, old) {
  const eps = Array.isArray(plan.episodes) ? plan.episodes : [];
  const oldEps = Array.isArray(old?.episodes) ? old.episodes : [];
  const oldById = new Map(oldEps.map((e) => [e.id, e]));
  const oldPrevId = new Map(oldEps.map((e, i) => [e.id, i > 0 ? oldEps[i - 1].id : null]));
  let maxId = 0;
  eps.forEach((ep, i) => {
    ep.no = i + 1;
    ep.planHash = planHashOf(ep);
    const m = /^e(\d+)$/.exec(ep.id || '');
    if (m) maxId = Math.max(maxId, Number(m[1]));
    if (i === 0) { ep.link = { state: 'ok', note: '' }; return; }
    const prev = eps[i - 1];
    const o = oldById.get(ep.id);
    const changed = !o
      || (o.pickup || '') !== (ep.pickup || '')
      || oldPrevId.get(ep.id) !== prev.id
      || (oldById.get(prev.id)?.hook || '') !== (prev.hook || '');
    if (changed) ep.link = { state: 'unknown', note: '' };
    else if (!ep.link || !ep.link.state) ep.link = { state: 'unknown', note: '' };
  });
  plan.episodes = eps;
  plan.nextId = Math.max(Number(plan.nextId) || 1, maxId + 1);
  if (!Array.isArray(plan.decided)) plan.decided = [];
  if (!Array.isArray(plan.skipped)) plan.skipped = [];
  if (!plan.params || typeof plan.params !== 'object') plan.params = {};
  return plan;
}

// ---------- 时长估算的校准（规格 14 节） ----------
// 老项目 settings.actionChars 还是 24 的，读项目时换成 12；只换一次（换过记 settingsVersion: 2，之后编剧自己改成 24 也不再动）
export const SETTINGS_VERSION = 2;
export function migrateProject(p) {
  if (!p || typeof p !== 'object' || Number(p.settingsVersion) >= SETTINGS_VERSION) return false;
  if (p.settings && typeof p.settings === 'object' && Number(p.settings.actionChars) === 24) {
    p.settings = { ...p.settings, actionChars: 12 };
  }
  p.settingsVersion = SETTINGS_VERSION;
  return true;
}

// scriptfmt.js 是 F3 写的前后端共用模块；还没写好时用一个简单估算顶上
let fmtPromise = null;
function loadFmt() {
  if (!fmtPromise) {
    fmtPromise = import(new URL('../../js/core/scriptfmt.js', import.meta.url).href).catch(() => null);
  }
  return fmtPromise;
}
const DEFAULT_SEC = { speechRate: 4, actionSec: 2, actionChars: 12, subtitleSec: 2 };
function roughBeatSec(beat, st) {
  // 空的一条算 0 秒（备注不算字）
  if (!String(beat.text || '').split(/\r?\n/).some((l) => { const t = l.trim(); return t && !t.startsWith('//') && t !== '△'; })) return 0;
  if (beat.sec != null) return beat.sec;
  const s = { ...DEFAULT_SEC, ...(st || {}) };
  let sec = 0;
  for (const line of String(beat.text || '').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('//')) continue;
    if (/^音效[:：]/.test(t)) continue;
    if (/^字幕[:：]/.test(t)) { sec += s.subtitleSec; continue; }
    const m = /^([^\s:：，。！？、]{1,12}?)(?:[（(][^）)]*[）)])?(?:OS|VO)?[:：](.*)$/.exec(t);
    const n = (x) => x.replace(/[\s\p{P}\p{S}]/gu, '').length;
    if (m && !t.startsWith('△')) sec += n(m[2]) / s.speechRate;
    else sec += s.actionSec * Math.max(1, Math.ceil(n(t.replace(/^△/, '')) / s.actionChars));
  }
  return Math.max(3, Math.round(sec));
}
async function scriptStats(script, settings) {
  const fmt = await loadFmt();
  const beats = (script.scenes || []).flatMap((s) => s.beats || []);
  if (fmt && typeof fmt.episodeStats === 'function') {
    try {
      const st = fmt.episodeStats(script, { ...(fmt.DEFAULT_SETTINGS || {}), ...(settings || {}) });
      return { beats: st.beats ?? beats.length, sec: st.sec ?? 0 };
    } catch { /* 退回简单估算 */ }
  }
  return { beats: beats.length, sec: beats.reduce((n, b) => n + roughBeatSec(b, settings), 0) };
}

export function createStore({ dataDir, trashDir = null, bus = new EventEmitter() } = {}) {
  if (!dataDir) throw new Error('createStore 需要 dataDir');
  const root = path.resolve(dataDir);
  const trashFn = createTrash({ trashDir });
  const queues = new Map(); // 文件路径 → 最后一个写操作的 promise
  const textCache = new Map(); // 文件路径 → 文本（章节原文，搜索用）
  let textCacheChars = 0;
  const TEXT_CACHE_MAX = 40_000_000;
  const touchedScripts = new Set(); // 「本次打开后第一次保存之前」自动存一版
  const aiWrote = new Set();        // AI 写过正文、人还没存过的集：下一次人存之前自动存一版，标签不一样（规格 20.4 第 1 条）

  // 「放回去之前」已经留过的那份（文件 → 内容指纹）：那次保存没存上、隔几秒重试时，同一份不再留第二遍
  // （第四轮复核后补：不然文件一直被占着，历史和回收站里会每 5 秒多一份一样的）
  const keptBefore = new Map();

  function key(file) { return path.resolve(file).toLowerCase(); }
  // 只许动数据目录里面的东西
  function inside(absPath) {
    const p = path.resolve(absPath);
    if (!p.toLowerCase().startsWith(root.toLowerCase() + path.sep)) throw new Error('只能动数据目录里的东西');
    return p;
  }

  // AI 写过一集正文（写初稿、重写、照改；只加建议、批注的不算）：从「这次打开后已经存过历史」的名单里拿掉，
  // 下一次人存之前就会自动存一版（规格 20.4 第 1 条）
  function markAiWrote(tk) { touchedScripts.delete(tk); aiWrote.add(tk); }

  // 同一个文件的操作串行
  function withLock(file, fn) {
    const k = key(file);
    const prev = queues.get(k) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    queues.set(k, tail);
    tail.then(() => { if (queues.get(k) === tail) queues.delete(k); });
    return run;
  }

  async function renameRetry(from, to) {
    let last;
    for (let i = 0; i < 10; i++) {
      try { await fs.rename(from, to); return; } catch (e) {
        last = e;
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
        await sleep(15 * (i + 1));
      }
    }
    throw last;
  }

  // 先写临时文件再改名换上。.json（项目信息、章节表、档案、大纲、剧本、任务表、章节卡）换上之前先把内容落到磁盘上（flush）：
  // 不然突然断电时改名已经记下、内容还在缓存里，文件就成了全是 0 的空壳。章节原文一次几百上千个，不一个个等
  async function writeRaw(file, content) {
    const tmp = `${file}.tmp-${randomId(8)}`;
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(tmp, content, file.endsWith('.json') ? { flush: true } : undefined);
      await renameRetry(tmp, file);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw diskError(e);
    }
  }

  const jsonText = (data) => JSON.stringify(data, null, 2) + '\n';

  async function readJsonRaw(file, fallback) {
    let txt;
    try { txt = await fs.readFile(file, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return clone(fallback);
      throw e;
    }
    try { return JSON.parse(txt.trim()); } catch {
      const err = new Error(`数据文件 ${path.basename(file)} 读不出来，可能被别的程序改坏了。`);
      err.status = 500; err.code = 'badData';
      throw err;
    }
  }

  // 数据文件读不出来时给编剧看的话
  function brokenMessage(e, name) {
    if (e && e.code === 'badData' && e.message) return e.message;
    return `数据文件 ${name} 读不出来，可能被别的程序改坏了。`;
  }

  function emit(pid, what, extra = {}) {
    try { bus.emit('changed', { pid, what, ...extra }); } catch (e) { console.error('[changed 事件出错]', e.message); }
  }

  function checkPid(pid) {
    if (!PID_RE.test(String(pid))) {
      const e = new Error('找不到这个项目，可能已经删掉了。回书架看看。');
      e.status = 404; e.code = 'notFound';
      throw e;
    }
  }
  function checkId(id) {
    if (!SAFE_ID_RE.test(String(id))) {
      const e = new Error('编号不对。刷新页面再试一次。');
      e.status = 400; e.code = 'badId';
      throw e;
    }
  }

  function paths(pid) {
    checkPid(pid);
    const r = path.join(root, pid);
    return {
      root: r,
      project: path.join(r, 'project.json'),
      source: path.join(r, '原著'),
      chapters: path.join(r, '原著', 'chapters.json'),
      textDir: path.join(r, '原著', 'text'),
      text: (cid) => { checkId(cid); return path.join(r, '原著', 'text', `${cid}.txt`); },
      original: (ext = '') => path.join(r, '原著', `原文件${ext}`),
      cardsDir: path.join(r, '档案', 'cards'),
      card: (cid) => { checkId(cid); return path.join(r, '档案', 'cards', `${cid}.json`); },
      bible: path.join(r, '档案', 'bible.json'),
      plan: path.join(r, '分集', 'plan.json'),
      planPrev: path.join(r, '分集', 'plan.prev.json'),
      resplitBak: path.join(r, '原著', '重切前'),
      scriptsDir: path.join(r, '剧本'),
      script: (eid) => { checkId(eid); return path.join(r, '剧本', `${eid}.json`); },
      historyDir: (eid) => { checkId(eid); return path.join(r, '剧本', '历史', eid); },
      jobs: path.join(r, 'jobs.json'),
      exportDir: path.join(r, '导出'),
    };
  }

  async function exists(p) {
    try { await fs.access(p); return true; } catch { return false; }
  }

  // 带 rev 的保存：读盘上的 → 比对 → rev+1 → 写
  // prepare(next, cur)：写之前在锁里再整理一遍（大纲用它重算 no/planHash/link）
  // keepBefore（规格 20.4 第 1 条，只给大纲、档案用）：要换下来的那份（盘上现在的）复制成「<名字>.放回去之前.json」送进回收站
  async function saveWithRev(file, data, { expectRev, empty, pid, what, id, by = 'user', prepare, keepBefore = false } = {}) {
    const saved = await withLock(file, async () => {
      const cur = await readJsonRaw(file, null);
      const curRev = cur?.rev ?? 0;
      if (expectRev != null && Number(expectRev) !== curRev) throw new ConflictError(cur ?? clone(empty));
      let next = { ...data, rev: curRev + 1 };
      if (prepare) next = prepare(next, cur) || next;
      next.rev = curRev + 1;
      if (keepBefore && cur) await keepBeforeCopy(file, cur, next);
      await writeRaw(file, jsonText(next));
      return next;
    });
    emit(pid, what, { ...(id ? { id } : {}), rev: saved.rev, by: byOf(by) });
    return saved;
  }

  // 盘上那份原样复制一份再送进回收站；和要存的内容一样就不留。送不进回收站时复制的那份留在原处（不丢），照常存
  async function keepBeforeCopy(file, cur, next) {
    const strip = (x) => { const { rev: _r, updatedAt: _u, prev: _p, ...o } = x || {}; return stableJson(o); };
    const curKey = strip(cur);
    if (curKey === strip(next)) return;
    const print = hash16(curKey);
    if (keptBefore.get(key(file)) === print) return; // 上一次没存上、这是重试：这份已经留过了
    const copy = path.join(path.dirname(file), path.basename(file, '.json') + '.放回去之前.json');
    try {
      await fs.copyFile(file, copy);
      await trashFn(copy);
      keptBefore.set(key(file), print);
    } catch (e) {
      console.error('[放回去之前那份没送进回收站]', e && (e.code || e.message));
    }
  }

  // 原子修改（规格 11.1）：在这个文件的写队列里「读最新 → 深拷贝 → await mutator(draft) → rev+1 → 写」。
  // base(cur)：盘上的 → 给 mutator 的那份（大纲/档案补成完整骨架；剧本没有就是 null）
  // mutator 返回 false = 不改；返回对象 = 用它；别的 = 用改过的 draft。mutator 抛错 = 不写，原样抛出。
  // before(cur, next)：写之前在锁里做的事（剧本的自动存一版）；finish(next, cur)：整理（大纲重算）
  // 返回 { saved, cur, extra }：没改时 saved 为 null。
  async function patchFile(file, { base, mutator, finish, before, stampTime = false }) {
    if (typeof mutator !== 'function') throw new TypeError('patch 需要 mutator 函数');
    return withLock(file, async () => {
      const cur = await readJsonRaw(file, null);
      const start = base(cur);
      const draft = clone(start);
      const r = await mutator(draft);
      if (r === false) return { saved: null, cur: start };
      let next = r && typeof r === 'object' ? r : draft;
      if (!next || typeof next !== 'object') return { saved: null, cur: start };
      if (finish) next = finish(next, cur) || next;
      const extra = before ? await before(cur, next) : undefined;
      next = { ...next, rev: (cur?.rev ?? 0) + 1 };
      if (stampTime) next.updatedAt = nowStr();
      await writeRaw(file, jsonText(next));
      return { saved: next, cur: start, extra };
    });
  }

  // 重新切章没做完：备份 stage 里的原文、章节卡挪回原处（原处现在的是半成品，进回收站），章节表换回备份里那份。
  // 章节表和现在的一样就不动；不一样 → 现在那份进回收站，rev 往上加（开着的页面拿旧 rev 存会冲突、重新读一遍）。
  // 回：章节表换了没有
  async function putBackResplit(pid, stage) {
    const P = paths(pid);
    for (const [from, to] of [[path.join(stage, 'text'), P.textDir], [path.join(stage, 'cards'), P.cardsDir]]) {
      if (!(await exists(from))) continue;
      if (await exists(to)) { store.dropTextCache(to); await trashFn(to); }
      await fs.mkdir(path.dirname(to), { recursive: true });
      await renameRetry(from, to);
    }
    store.dropTextCache(P.textDir);
    const old = await readJsonRaw(path.join(stage, 'chapters.json'), null).catch(() => null);
    if (!old || !Array.isArray(old.chapters)) return false;
    let cur = null;
    try { cur = await readJsonRaw(P.chapters, null); } catch { await trashFn(P.chapters); }   // 现在那份坏了：进回收站，换上备份的
    const strip = (x) => { const { rev: _r, updatedAt: _u, ...o } = x || {}; return stableJson(o); };
    if (cur && strip(cur) === strip(old)) return false;
    const { rev: _r, ...data } = old;
    await saveWithRev(P.chapters, data, { empty: emptyChapters(), pid, what: 'chapters', keepBefore: true });
    return true;
  }

  // 备份里记的事：meta.json（建备份时写）加上 done.json（切完才写：做完了、新章节表的 rev、档案送没送走）。
  // done.json 里的 at 是切完的时间，不盖掉 meta 的 at（「上一次的切法」是那时候的）
  async function readBackupMeta(dir) {
    const meta = await readJsonRaw(path.join(dir, 'meta.json'), null).catch(() => null);
    if (!meta || typeof meta !== 'object') return null;
    const done = await readJsonRaw(path.join(dir, 'done.json'), null).catch(() => null);
    if (!done || typeof done !== 'object') return meta;
    const { at: _a, ...rest } = done;
    return { ...meta, ...rest, done: true };
  }

  // 一份 .重切中-* 的情况：done = 切完了（只差改名成「重切前」）；rev = 建备份时章节表的 rev；ms、seq = 建的先后；
  // hasData = 原文、章节卡还在里面（换回过的只剩几个自己复制的文件）
  async function stageInfo(dir) {
    const meta = await readBackupMeta(dir);
    let rev = Number(meta?.chaptersRev);
    if (!Number.isFinite(rev)) rev = Number((await readJsonRaw(path.join(dir, 'chapters.json'), null).catch(() => null))?.rev) || 0;
    let ms = Number(meta?.atMs);
    if (!Number.isFinite(ms)) ms = (await fs.stat(dir).catch(() => null))?.birthtimeMs ?? Infinity;
    // 老版本没有 done.json：commit 写进 meta 的 bibleAfter / bibleBackedUp 也说明切完了
    const done = !!meta && (meta.done === true || 'bibleAfter' in meta || 'bibleBackedUp' in meta);
    const hasData = (await exists(path.join(dir, 'text'))) || (await exists(path.join(dir, 'cards')));
    return { dir, meta, done, recovered: meta?.recovered === true, rev, ms, seq: Number(meta?.seq) || 0, hasData };
  }

  // 收起一份不再算数的备份：先改名成 .重切收拾过-*（同一个盘上改名，快；开服务、「换回」都不再认它），再送回收站。
  // 改名都改不了：在里面记一笔 recovered（下次只收拾，不再拿来换），照样报错，过一会儿再收拾
  async function retireBackup(pid, dir) {
    const to = path.join(paths(pid).source, RESPLIT_RETIRED + randomId(6));
    try { await renameRetry(dir, to); } catch (e) {
      const meta = await readJsonRaw(path.join(dir, 'meta.json'), null).catch(() => null);
      if (meta) await writeRaw(path.join(dir, 'meta.json'), jsonText({ ...meta, recovered: true })).catch(() => {});
      throw e;
    }
    await trashFn(to).catch((e) => console.error('[重切] 收拾过的备份没送进回收站，下次开服务再送：', e && (e.code || e.message)));
  }

  // 切完了的备份换成「重切前」：留着的「重切前」比它还新就不要它；不然旧的先挪开（改名），它换上，挪开的那份最后才送回收站
  async function promoteStage(pid, s) {
    const P = paths(pid);
    if (await exists(P.resplitBak)) {
      const old = await stageInfo(P.resplitBak);
      if (old.ms > s.ms) return retireBackup(pid, s.dir);
      await retireBackup(pid, P.resplitBak);
    }
    await renameRetry(s.dir, P.resplitBak);
  }

  // 没切完的备份整套换回去：原文、章节卡、章节表、送走了的档案、项目信息里的来源（几章、几个字、切法）
  async function revertStage(pid, s) {
    const P = paths(pid);
    await putBackResplit(pid, s.dir);
    if (!(await exists(P.bible)) && (await exists(path.join(s.dir, 'bible.json')))) {
      await fs.mkdir(path.dirname(P.bible), { recursive: true });
      await renameRetry(path.join(s.dir, 'bible.json'), P.bible);
    }
    // 章节表这回没换（上回换回到一半被打断，已经换过了）也照备份写回来源，不然书架上的章数一直是错的
    const proj = s.meta?.source ? await readJsonRaw(P.project, null).catch(() => null) : null;
    if (proj && stableJson(proj.source) !== stableJson(s.meta.source)) await store.saveProject({ ...proj, source: s.meta.source });
    const meta = await readJsonRaw(path.join(s.dir, 'meta.json'), null).catch(() => null);
    if (meta) await writeRaw(path.join(s.dir, 'meta.json'), jsonText({ ...meta, recovered: true })).catch(() => {});
  }

  const store = {
    dataDir: root,
    trashDir,
    bus,
    now: () => nowStr(),
    newId: (prefix) => makeId(prefix),
    paths,
    withLock,

    async readJson(file, fallback = null) { return readJsonRaw(file, fallback); },
    async writeJson(file, data) { return withLock(file, () => writeRaw(file, jsonText(data))); },
    async readText(file) {
      const k = key(file);
      if (textCache.has(k)) return textCache.get(k);
      let t;
      try { t = await fs.readFile(file, 'utf8'); } catch (e) {
        if (e.code === 'ENOENT') return '';
        throw e;
      }
      if (textCacheChars + t.length > TEXT_CACHE_MAX) { textCache.clear(); textCacheChars = 0; }
      textCache.set(k, t); textCacheChars += t.length;
      return t;
    },
    async writeText(file, text) {
      const k = key(file);
      const old = textCache.get(k);
      if (old != null) { textCacheChars -= old.length; textCache.delete(k); }
      return withLock(file, () => writeRaw(file, String(text)));
    },
    async writeBuffer(file, buf) { return withLock(file, () => writeRaw(file, buf)); },
    dropTextCache(prefix) {
      const p = key(prefix);
      for (const [k, v] of textCache) if (k.startsWith(p)) { textCache.delete(k); textCacheChars -= v.length; }
    },

    // ---------- 项目 ----------
    async listProjects() {
      let names = [];
      try { names = await fs.readdir(root); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const out = [];
      const broken = [];
      for (const n of names) {
        if (!PID_RE.test(n)) continue;
        let p;
        try { p = await readJsonRaw(path.join(root, n, 'project.json'), null); } catch (e) {
          // 读不出来的书不悄悄消失：给一张灰卡（规格 17.8 第 4 条）
          if (e && e.code !== 'EISDIR') broken.push({ id: n, broken: true, message: brokenMessage(e, 'project.json') });
          continue;
        }
        if (p && typeof p === 'object' && p.id) { migrateProject(p); out.push(p); }
        else if (p) broken.push({ id: n, broken: true, message: brokenMessage(null, 'project.json') });
      }
      out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return [...out, ...broken];
    },
    async getProject(pid) {
      if (!PID_RE.test(String(pid))) return null;
      const file = paths(pid).project;
      const p = await readJsonRaw(file, null);
      if (p && migrateProject({ ...p })) {
        // 老项目第一次读到：把校准后的值写回去（只换 actionChars 这一个值；不改 rev、不改「改过」时间）
        return withLock(file, async () => {
          const cur = await readJsonRaw(file, null);
          if (cur && migrateProject(cur)) await writeRaw(file, jsonText(cur));
          return cur;
        });
      }
      return p;
    },
    async saveProject(project, { expectRev } = {}) {
      const p = paths(project.id);
      const saved = await saveWithRev(p.project, { ...project, updatedAt: nowStr() }, { expectRev, pid: project.id, what: 'project' });
      return saved;
    },
    // 只改 updatedAt（别的东西存了以后，书架上的「改过」时间跟着变）
    async touchProject(pid) {
      const file = paths(pid).project;
      await withLock(file, async () => {
        const cur = await readJsonRaw(file, null);
        if (!cur) return;
        cur.updatedAt = nowStr();
        await writeRaw(file, jsonText(cur));
      });
    },
    async deleteProject(pid) {
      const p = paths(pid);
      if (!(await exists(p.root))) return null;
      store.dropTextCache(p.root);
      const to = await trashFn(p.root);
      emit(pid, 'project', { deleted: true });
      return to;
    },
    // 删书的第一步：整本书挪去 to（.待删除 里）。有文件刚被别人读着时稍等重试几次，还挪不动就把错报出去
    async moveProject(pid, to) {
      store.dropTextCache(paths(pid).root);
      await renameRetry(paths(pid).root, to);
    },

    // ---------- 章节 ----------
    async getChapters(pid) { return readJsonRaw(paths(pid).chapters, emptyChapters()); },
    async saveChapters(pid, data, { expectRev } = {}) {
      const saved = await saveWithRev(paths(pid).chapters, data, { expectRev, empty: emptyChapters(), pid, what: 'chapters' });
      await store.touchProject(pid);
      return saved;
    },
    async getChapterText(pid, cid) { return store.readText(paths(pid).text(cid)); },
    async setChapterText(pid, cid, text) { return store.writeText(paths(pid).text(cid), text); },

    // ---------- 章节卡 ----------
    async getCard(pid, cid) { return readJsonRaw(paths(pid).card(cid), null); },
    async saveCard(pid, card) {
      if (!card || !card.chapterId) throw new Error('章节卡缺 chapterId');
      await store.writeJson(paths(pid).card(card.chapterId), card);
      emit(pid, 'cards', { id: card.chapterId });
      return card;
    },
    async listCardIds(pid) {
      try {
        return (await fs.readdir(paths(pid).cardsDir)).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5));
      } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    },
    async listCards(pid) {
      const ids = new Set(await store.listCardIds(pid));
      if (!ids.size) return [];
      const ch = await store.getChapters(pid);
      const ordered = ch.chapters.map((c) => c.id).filter((id) => ids.has(id));
      for (const id of ids) if (!ordered.includes(id)) ordered.push(id); // 章已经不在了的卡放最后
      const cards = await Promise.all(ordered.map((id) => store.getCard(pid, id).catch(() => null)));
      return cards.filter(Boolean);
    },
    async clearCards(pid) {
      const dir = paths(pid).cardsDir;
      if (await exists(dir)) await trashFn(dir);
      emit(pid, 'cards', { cleared: true });
    },

    // ---------- 档案 ----------
    async getBible(pid) {
      const b = await readJsonRaw(paths(pid).bible, null);
      return b ? { ...emptyBible(), ...b } : emptyBible();
    },
    async saveBible(pid, bible, { expectRev, by = 'user', keepBefore = false } = {}) {
      const saved = await saveWithRev(paths(pid).bible, bible, { expectRev, empty: emptyBible(), pid, what: 'bible', by, keepBefore });
      await store.touchProject(pid);
      return saved;
    },
    // AI 改档案（规格 11.1）。返回存好的档案；mutator 返回 false 时返回盘上现有的（没有就是空骨架）
    async patchBible(pid, mutator, { by = 'ai' } = {}) {
      const { saved, cur } = await patchFile(paths(pid).bible, {
        base: (c) => (c ? { ...emptyBible(), ...c } : emptyBible()),
        mutator,
      });
      if (!saved) return cur;
      emit(pid, 'bible', { rev: saved.rev, by: byOf(by) });
      await store.touchProject(pid);
      return saved;
    },

    // ---------- 分集 ----------
    async getPlan(pid) {
      const p = await readJsonRaw(paths(pid).plan, null);
      return p ? { ...emptyPlan(), ...p } : emptyPlan();
    },
    // 人存大纲：在锁里按盘上那份重算 no / planHash / link（和 patchPlan 同一套）
    async savePlan(pid, plan, { expectRev, by = 'user', keepBefore = false } = {}) {
      const { prev: _p, ...body } = plan || {};
      const saved = await saveWithRev(paths(pid).plan, clone(body), {
        expectRev, empty: emptyPlan(), pid, what: 'plan', by, keepBefore,
        prepare: (next, cur) => recomputePlan(next, cur),
      });
      await store.touchProject(pid);
      return saved;
    },
    // AI 改大纲（规格 11.1）：同样重算 no / planHash / link
    // keepPrev（规格 16.2 第 3 条）：真要写、而且盘上那份已经有集时，写之前把它存成 分集/plan.prev.json（{ at, plan }，只留一份）
    async patchPlan(pid, mutator, { by = 'ai', keepPrev = false } = {}) {
      const P = paths(pid);
      const { saved, cur } = await patchFile(P.plan, {
        base: (c) => (c ? { ...emptyPlan(), ...c } : emptyPlan()),
        mutator,
        finish: (next, c) => { delete next.prev; return recomputePlan(next, c); },
        before: keepPrev ? async (c) => {
          if (c && Array.isArray(c.episodes) && c.episodes.length) {
            const { prev: _p, ...old } = c;
            // 盘上已经留着的上一版先进回收站再写新的（规格 18.3 第 3 条；「换回上一版」是对调，不走这里）
            await withLock(P.planPrev, async () => {
              if (await exists(P.planPrev)) await trashFn(P.planPrev);
              await writeRaw(P.planPrev, jsonText({ at: nowStr(), plan: old }));
            });
          }
        } : undefined,
      });
      if (!saved) return cur;
      emit(pid, 'plan', { rev: saved.rev, by: byOf(by) });
      await store.touchProject(pid);
      return saved;
    },

    // 上一版大纲：{ at, plan } | null（读不出来也当没有）
    async getPlanPrev(pid) {
      const d = await readJsonRaw(paths(pid).planPrev, null).catch(() => null);
      if (!d || typeof d !== 'object' || !d.plan || !Array.isArray(d.plan.episodes)) return null;
      return { at: String(d.at || ''), plan: d.plan };
    },
    // 现在这份和留着的上一版对调（换回去之后还能再换回来）；算人改的。没有上一版 → 410
    async swapPlanPrev(pid, { by = 'user' } = {}) {
      const P = paths(pid);
      const saved = await withLock(P.plan, async () => {
        const prev = await store.getPlanPrev(pid);
        if (!prev) {
          const e = new Error('上一版方案已经不在了，换不回去。');
          e.status = 410; e.code = 'gone';
          throw e;
        }
        const cur = await readJsonRaw(P.plan, null);
        const curFull = cur ? { ...emptyPlan(), ...cur } : emptyPlan();
        const { rev: _r, prev: _p, ...back } = prev.plan;
        let next = { ...emptyPlan(), ...clone(back) };
        next = recomputePlan(next, cur) || next;
        // 两版的集 id 都不能再被新集用（对不上的旧剧本还留在盘上）
        next.nextId = Math.max(Number(next.nextId) || 1, Number(curFull.nextId) || 1);
        next.rev = (cur?.rev ?? 0) + 1;
        const { rev: _cr, prev: _cp, ...keep } = curFull;
        await withLock(P.planPrev, () => writeRaw(P.planPrev, jsonText({ at: nowStr(), plan: keep })));
        await writeRaw(P.plan, jsonText(next));
        return next;
      });
      emit(pid, 'plan', { rev: saved.rev, by: byOf(by) });
      await store.touchProject(pid);
      return saved;
    },

    // ---------- 重新切章的备份（规格 16.2 第 2 条、20.10）----------
    // 原著/重切前/：text/（各章原文）、cards/（章节卡）、chapters.json、bible.json（有的话）、
    //   meta.json { at, atMs, seq, chapters, chaptersRev, source }、done.json { at, rev, bibleBackedUp, bibleAfter }（切完才有）
    // 重切前 beginResplitBackup 把原文和卡挪进一个临时目录 .重切中-*（挪，不复制，快）；切成了先 markResplitDone 落一个「做完了」，
    // 再 commit（改名成「重切前」，更早的那份进回收站）；失败 abort（挪回去）。
    // 挪的时候出错（有文件被别的程序占着）：已经挪进去的挪回去再抛错；挪回去也没成，错误上带 stageLeft（这本书要等收拾，见 recoverResplit）
    async beginResplitBackup(pid) {
      const P = paths(pid);
      let chapters;
      try { chapters = await readJsonRaw(P.chapters, null); } catch { return null; } // 章节表坏了：不留备份，照常重切（新原文先写在别处，见 importer.resplit）
      if (!chapters || !Array.isArray(chapters.chapters) || !chapters.chapters.length) return null;
      const project = await readJsonRaw(P.project, null).catch(() => null);
      const stage = path.join(P.source, RESPLIT_STAGE + randomId(6));
      await fs.mkdir(stage, { recursive: true });
      try {
        await writeRaw(path.join(stage, 'chapters.json'), jsonText(chapters));
        if (await exists(P.bible)) await fs.copyFile(P.bible, path.join(stage, 'bible.json'));
        const meta = {
          at: nowStr(), atMs: Date.now(), seq: ++stageSeq,
          chapters: chapters.chapters.filter((c) => !c.hidden).length, chaptersRev: Number(chapters.rev) || 0,
          source: project?.source ?? null,
        };
        await writeRaw(path.join(stage, 'meta.json'), jsonText(meta));
        store.dropTextCache(P.textDir);
        if (await exists(P.textDir)) await renameRetry(P.textDir, path.join(stage, 'text'));
        if (await exists(P.cardsDir)) await renameRetry(P.cardsDir, path.join(stage, 'cards'));
      } catch (e) {
        const back = await store.abortResplitBackup(pid, stage).then(() => true, () => false);
        if (!back) e.stageLeft = true;
        throw e;
      }
      return stage;
    },
    async abortResplitBackup(pid, stage) {
      if (!stage) return;
      // 新的章节表可能已经存上了（后面存项目信息时才出错）：也换回去。档案这时还没送走，不用管
      await putBackResplit(pid, stage);
      // 剩下的只有自己复制出来的几个文件（章节表、档案和现在用着的一样了）
      for (const n of ['chapters.json', 'meta.json', 'bible.json', 'done.json']) await fs.rm(path.join(stage, n), { force: true }).catch(() => {});
      await fs.rmdir(stage).catch(() => {});
    },
    // 切成了：在备份里落一个「做完了」（rev = 新章节表的 rev）。之后 commit 没成、软件被关掉，开服务时只把它改名成「重切前」，绝不往回换
    async markResplitDone(pid, stage, info = {}) {
      if (!stage) return;
      paths(pid);
      await writeRaw(path.join(stage, 'done.json'), jsonText({ at: nowStr(), ...info }));
    },
    // 这本书上次重新切章还没收拾好（原著里还有 .重切中-*）
    async resplitPending(pid) {
      try { return (await fs.readdir(paths(pid).source)).some((n) => n.startsWith(RESPLIT_STAGE)); } catch { return false; }
    },
    // 收拾一本书留下的 .重切中-*（开服务时、动这本书之前、后台隔几秒再试时调）。按建的先后一份一份看：
    //   切完了的（done）→ 换成「重切前」；没切完、原文和卡还在里面的 → 章节表还是被打断那次写的那份（rev 不比备份时多过 1）才整套换回，
    //   之后又改过的不自动换回，留着当「重切前」（要换自己点）；里面已经空了的、换回之后剩下的 → 收起来。换回过一份，后面的都收起来。
    // 回 { reverted: 换回过没有, pending: 还没收拾完（有文件被占着，过一会儿再来）, error }
    async recoverResplit(pid) {
      const P = paths(pid);
      return withLock(path.join(P.source, RESPLIT_STAGE), async () => {
        let names = [];
        try { names = await fs.readdir(P.source); } catch { return { reverted: false, pending: false }; }
        for (const n of names.filter((x) => RESPLIT_JUNK.some((j) => x.startsWith(j)))) {
          await trashFn(path.join(P.source, n)).catch((e) => console.error('[重切] 收拾过的备份没送进回收站，下次开服务再送：', e && (e.code || e.message)));
        }
        const list = await Promise.all(names.filter((x) => x.startsWith(RESPLIT_STAGE)).map((n) => stageInfo(path.join(P.source, n))));
        if (!list.length) return { reverted: false, pending: false };
        list.sort((a, b) => a.ms - b.ms || a.seq - b.seq);
        let reverted = false;
        try {
          for (const s of list) {
            if (reverted || s.recovered || (!s.done && !s.hasData)) { await retireBackup(pid, s.dir); continue; }
            if (s.done) { await promoteStage(pid, s); continue; }
            const cur = await readJsonRaw(P.chapters, null).catch(() => null);
            if (cur && (Number(cur.rev) || 0) > s.rev + 1) { await promoteStage(pid, s); continue; }
            await revertStage(pid, s);
            reverted = true;
            await retireBackup(pid, s.dir);
          }
        } catch (e) {
          return { reverted, pending: true, error: e };
        }
        return { reverted, pending: false };
      });
    },
    // 开服务时调：每本书都收拾一遍。回 [{ pid, reverted, pending, error }]（只列有事的书）
    async recoverResplits() {
      let names = [];
      try { names = await fs.readdir(root); } catch { return []; }
      const out = [];
      for (const pid of names.filter((n) => PID_RE.test(n))) {
        let sub = [];
        try { sub = await fs.readdir(paths(pid).source); } catch { continue; }
        if (!sub.some((n) => [RESPLIT_STAGE, ...RESPLIT_JUNK].some((j) => n.startsWith(j)))) continue;
        const r = await store.recoverResplit(pid).catch((error) => ({ reverted: false, pending: true, error }));
        if (r.reverted || r.pending) out.push({ pid, ...r });
      }
      return out;
    },
    // 切完了：extra（规格 18.3 第 2 条）{ bibleBackedUp, bibleAfter } 记进 done.json，再换成「重切前」（旧的先挪开，最后才送回收站）
    async commitResplitBackup(pid, stage, extra = null) {
      if (!stage) return;
      if (extra && typeof extra === 'object') {
        const f = path.join(stage, 'done.json');
        const cur = await readJsonRaw(f, null).catch(() => null);
        await writeRaw(f, jsonText({ at: nowStr(), ...(cur || {}), ...extra })).catch((e) => console.error('[重切] 档案送没送走没记上：', e && (e.code || e.message)));
      }
      await withLock(path.join(paths(pid).source, RESPLIT_STAGE), async () => promoteStage(pid, await stageInfo(stage)));
    },
    // 档案现在的样子：{ rev, hash }（没有档案 rev 0、hash null）。比「重切之后档案改没改过」用
    async bibleMark(pid) {
      const b = await readJsonRaw(paths(pid).bible, null);
      if (!b) return { rev: 0, hash: null };
      const { rev, updatedAt: _u, ...body } = b;
      return { rev: Number(rev) || 0, hash: hash16(stableJson(body)) };
    },
    // 这次重切有没有把档案送进回收站：记了就用记的；老备份没记 → 看备份里有没有卡（有卡时 resplit 会把档案送走）
    async resplitBibleInfo(pid, meta, dir = paths(pid).resplitBak) {
      let backedUp = meta?.bibleBackedUp;
      if (typeof backedUp !== 'boolean') {
        let n = 0;
        try { n = (await fs.readdir(path.join(dir, 'cards'))).filter((x) => x.endsWith('.json')).length; } catch { n = 0; }
        backedUp = n > 0;
      }
      const now = await store.bibleMark(pid).catch(() => null);
      const after = meta?.bibleAfter;
      let editedAfter;
      if (!now) editedAfter = false;
      else if (after && typeof after === 'object') editedAfter = Number(after.rev || 0) !== now.rev || (after.hash ?? null) !== now.hash;
      else editedAfter = backedUp ? now.rev > 0 : false;   // 老备份：送走过档案、现在又有了 → 算改过
      return { bibleBackedUp: backedUp, bibleEditedAfter: !!editedAfter };
    },
    // 项目信息里的 resplitUndo：{ at, chapters, readAfter, bibleBackedUp, bibleEditedAfter } | null
    // （readAfter = 现在有卡的章数，换回去这些要重读；bibleBackedUp = 这次重切把档案送进了回收站，换回时一起换回；
    //   bibleEditedAfter = 重切之后档案又改过，规格 18.3 第 2 条）
    // dir：默认看「重切前」；刚切完、还没改名成「重切前」时看那份 .重切中-*（它才是这一次的）
    async getResplitUndo(pid, dir = paths(pid).resplitBak) {
      const meta = await readBackupMeta(dir);
      if (!meta || !meta.at || meta.undone) return null;
      const readAfter = (await store.listCardIds(pid).catch(() => [])).length;
      return { at: String(meta.at), chapters: Number(meta.chapters) || 0, readAfter, ...(await store.resplitBibleInfo(pid, meta, dir)) };
    },
    // 读过的书重切：故事档案送进回收站（规格 19.4 第 3 条；备份里已经复制了一份，换回原来的切法时换回来）→ 送走了没有
    async trashBibleForResplit(pid) {
      const P = paths(pid);
      let sent = false;
      await withLock(P.bible, async () => {
        if (await exists(P.bible)) { await trashFn(P.bible); sent = true; }
      });
      if (sent) emit(pid, 'bible', { by: 'user' });
      return sent;
    },
    // 换回原来的切法：对调——现在的原文、章节卡（重切之后新读的）先挪进备份（「换下来的…」），备份里的再挪回来；
    // 全换完了，整份备份才收起来送回收站。头一回点时在备份里记下要换哪几样（undoing）：中途出错，再点一次照着接着换，
    // 已经换过的看文件夹在不在就知道，点几次结果都一样、不丢东西。备份里本来就没有原文 → 410，不换
    async undoResplit(pid) {
      const P = paths(pid);
      const bak = P.resplitBak;
      const gone = (msg) => Object.assign(new Error(msg), { status: 410, code: 'gone' });
      const meta = await readBackupMeta(bak);
      const old = meta && !meta.undone ? await readJsonRaw(path.join(bak, 'chapters.json'), null).catch(() => null) : null;
      if (!meta || !old || !Array.isArray(old.chapters)) throw gone('上一次的切法已经不在了，换不回去。');
      let plan = meta.undoing && typeof meta.undoing === 'object' ? meta.undoing : null;
      if (!plan && !(await exists(path.join(bak, 'text')))) throw gone('上一次切法的原文不在备份里了，换不回去。');
      // 备份里的 from 换回 to：to 现在有东西就先挪进备份（aside 是它在备份里的名字），再把 from 挪过去；from 已经不在了（上回换过了）就不动
      const swapBack = async (from, to, aside) => {
        if (!(await exists(from))) return;
        if (await exists(to)) await renameRetry(to, path.join(bak, aside));
        await fs.mkdir(path.dirname(to), { recursive: true });
        await renameRetry(from, to);
      };
      let saved;
      try {
        if (!plan) {
          // 档案只在这次重切把它送进了回收站时才换回（规格 18.3 第 2 条）；没送走过 → 原样不动。要在挪卡之前看
          const { bibleBackedUp } = await store.resplitBibleInfo(pid, meta, bak);
          plan = { cards: await exists(path.join(bak, 'cards')), bible: bibleBackedUp, oldBible: await exists(path.join(bak, 'bible.json')) };
          const raw = await readJsonRaw(path.join(bak, 'meta.json'), null);
          await writeRaw(path.join(bak, 'meta.json'), jsonText({ ...raw, undoing: plan }));
        }
        store.dropTextCache(P.textDir);
        await swapBack(path.join(bak, 'text'), P.textDir, `换下来的text-${randomId(4)}`);
        if (plan.cards) await swapBack(path.join(bak, 'cards'), P.cardsDir, `换下来的cards-${randomId(4)}`);
        else if (await exists(P.cardsDir)) await renameRetry(P.cardsDir, path.join(bak, `换下来的cards-${randomId(4)}`));   // 重切前没读过：重切之后读的卡都不要了
        emit(pid, 'cards', { cleared: true });
        if (plan.bible) {
          await withLock(P.bible, async () => {
            if (plan.oldBible) await swapBack(path.join(bak, 'bible.json'), P.bible, `换下来的bible-${randomId(4)}.json`);
            else if (await exists(P.bible)) await renameRetry(P.bible, path.join(bak, `换下来的bible-${randomId(4)}.json`));
          });
          emit(pid, 'bible', { by: 'user' });
        }
        const { rev: _r, ...data } = old;
        saved = await store.saveChapters(pid, data);
        const proj = await readJsonRaw(P.project, null).catch(() => null);
        if (proj && meta.source) await store.saveProject({ ...proj, source: meta.source });
      } catch (e) {
        console.error('[换回原来的切法没换完]', e && (e.sysCode || e.code || e.message));
        throw Object.assign(new Error('没换完：有文件被别的程序占着（比如 WPS、杀毒软件）。关掉它，再点一次「换回原来的切法」，会接着换。'), { status: 500, code: 'undoFailed' });
      }
      // 换完了：整份备份收起来（先改名，开服务、「换回」都不再认它）。改名也没成：记一笔 undone，「换回」不再认它
      await retireBackup(pid, bak).catch(async (e) => {
        console.error('[重切备份进回收站没成功]', e && (e.code || e.message));
        const raw = await readJsonRaw(path.join(bak, 'meta.json'), null).catch(() => null);
        if (raw) await writeRaw(path.join(bak, 'meta.json'), jsonText({ ...raw, undone: true })).catch(() => {});
      });
      return saved;
    },

    // ---------- 剧本 ----------
    async getScript(pid, eid) { return readJsonRaw(paths(pid).script(eid), null); },
    // keepBefore（规格 20.4 第 1 条）：「放回去」之后的那次保存，盘上那份先存一版手动历史「放回去之前」（内容一样不存）
    async saveScript(pid, script, { expectRev, by = 'user', keepBefore = false } = {}) {
      const eid = script.episodeId;
      const file = paths(pid).script(eid);
      const tk = `${pid}/${eid}`;
      // 本次打开后第一次（人）保存之前，自动存一版旧的；AI 写过正文之后的第一次也是（规格 20.4 第 1 条）
      if (by === 'user' && !touchedScripts.has(tk)) {
        const old = await readJsonRaw(file, null);
        const label = aiWrote.has(tk) ? 'AI 写完后第一次改之前' : '这次打开后第一次改之前';
        // 这次要存「放回去之前」那版（同一份内容）时，不再多存一版自动的
        // 只有正文真的要变、版本也对得上（这次存得进去）才算「第一次改」：只存批注、或者撞了版本的那次不算，
        // 不然 AI 那版还没留下，记号就被清掉了（第四轮复核后补）
        const revOk = expectRev == null || Number(expectRev) === (old?.rev ?? 0);
        const changing = !!old && revOk && scriptContent(old) !== scriptContent(script);
        if (changing && !keepBefore) await store.snapshot(pid, eid, { kind: 'auto', label });
        if (changing) { touchedScripts.add(tk); aiWrote.delete(tk); }
      }
      let part = 'all';
      const saved = await withLock(file, async () => {
        const cur = await readJsonRaw(file, null);
        const curRev = cur?.rev ?? 0;
        if (expectRev != null && Number(expectRev) !== curRev) throw new ConflictError(cur);
        const next = { ...script, episodeId: eid, rev: curRev + 1, updatedAt: nowStr() };
        if (by === 'user' && keepBefore && cur && scriptContent(cur) !== scriptContent(next)) {
          const print = hash16(scriptContent(cur));
          if (keptBefore.get(key(file)) !== print) { // 上一次没存上、这是重试时，这份已经留过了
            await store.snapshot(pid, eid, { kind: 'manual', label: '放回去之前', script: cur });
            keptBefore.set(key(file), print);
          }
        }
        part = scriptPart(cur, next);
        await writeRaw(file, jsonText(next));
        return next;
      });
      if (by === 'ai' && part === 'all') markAiWrote(tk);
      emit(pid, 'script', { id: eid, rev: saved.rev, by: byOf(by), part });
      await store.touchProject(pid);
      return saved;
    },
    // AI 改剧本（规格 11.1）。剧本还没有时 draft 是 null，mutator 返回一份新剧本就是新建。
    // snapshotLabel：写之前把盘上现有的那份自动存一版（内容没变不存；只动建议/批注时也不存）。
    // 返回存好的剧本；mutator 返回 false（或剧本不存在又没给新的）时返回盘上现有的（可能是 null）。
    async patchScript(pid, eid, mutator, { by = 'ai', snapshotLabel } = {}) {
      const file = paths(pid).script(eid);
      const { saved, cur, extra: part } = await patchFile(file, {
        base: (c) => c,
        mutator,
        finish: (next) => ({ ...next, episodeId: eid }),
        stampTime: true,
        before: async (old, next) => {
          const p = scriptPart(old, next);
          // 在锁里存历史：snapshot 只读剧本文件（不抢这把锁），写的是历史目录里的文件
          if (snapshotLabel && old && p === 'all') await store.snapshot(pid, eid, { kind: 'auto', label: String(snapshotLabel) });
          return p;
        },
      });
      if (!saved) return cur;
      if (by === 'ai' && part === 'all') markAiWrote(`${pid}/${eid}`);
      emit(pid, 'script', { id: eid, rev: saved.rev, by: byOf(by), part });
      await store.touchProject(pid);
      return saved;
    },
    async listScripts(pid) {
      const dir = paths(pid).scriptsDir;
      let names = [];
      try { names = await fs.readdir(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const files = names.filter((n) => /^[A-Za-z0-9_-]+\.json$/.test(n));
      // 大纲、项目读不出来也照样列剧本（规格 17.8 第 4 条：只有坏的那一块报错）
      let planOk = true;
      const [plan, project] = await Promise.all([store.getPlan(pid).catch(() => { planOk = false; return emptyPlan(); }), store.getProject(pid).catch(() => null)]);
      const planHash = new Map((plan.episodes || []).map((e) => [e.id, e.planHash || '']));
      const order = new Map((plan.episodes || []).map((e, i) => [e.id, i]));
      // 不在现在大纲里的旧稿：标 orphan，带 prevNo（在上一版方案里是第几集，没有就 null）（规格 18.3 第 4 条）。
      // 大纲读不出来时不标（免得把所有稿子都当成旧稿藏起来）
      let prevNo = new Map();
      if (planOk) {
        const prev = await store.getPlanPrev(pid).catch(() => null);
        prevNo = new Map((prev?.plan?.episodes || []).map((e, i) => [e.id, i + 1]));
      }
      const orphanOf = (eid) => (planOk && !order.has(eid) ? { orphan: true, prevNo: prevNo.get(eid) ?? null } : null);
      const out = [];
      for (const n of files) {
        let s;
        try { s = await readJsonRaw(path.join(dir, n), null); } catch (e) {
          // 读不出来的那一集不悄悄消失：列出来，标 broken，打开时那一集报错
          out.push({
            episodeId: n.slice(0, -5), broken: true, message: brokenMessage(e, n),
            status: 'draft', rev: 0, updatedAt: '', title: '', beats: 0, sec: 0, stale: false, openSuggestions: 0,
            ...orphanOf(n.slice(0, -5)),
          });
          continue;
        }
        if (!s || !s.episodeId) continue;
        const st = await scriptStats(s, project?.settings);
        const ph = planHash.get(s.episodeId);
        out.push({
          episodeId: s.episodeId, status: s.status || 'draft', rev: s.rev ?? 0, updatedAt: s.updatedAt || '',
          title: s.title || '',
          beats: st.beats, sec: st.sec,
          stale: !!(ph && s.basedOnPlanHash && ph !== s.basedOnPlanHash),
          openSuggestions: (s.suggestions || []).filter((g) => g.state === 'open').length,
          // 哪个引擎写的（规格 18.4 第 8 条：剧本页左栏给演示模式写的集标「示意稿」）；没记的旧稿不带这一项
          ...(s.aiRef?.engine ? { engine: s.aiRef.engine } : null),
          ...orphanOf(s.episodeId),
        });
      }
      out.sort((a, b) => (order.get(a.episodeId) ?? 1e9) - (order.get(b.episodeId) ?? 1e9) || a.episodeId.localeCompare(b.episodeId));
      return out;
    },

    // ---------- 历史 ----------
    // kind：auto|manual。auto 时内容和上一份快照一样就不存（返回 null）；manual 总是存。
    // script（可选）：存这一份而不是盘上的（冲突时编剧没选的那版只在浏览器里，规格 11.1「没选的那版存进历史」）
    async snapshot(pid, eid, { kind = 'auto', label = '', script: given = null } = {}) {
      const script = given ? { ...given, episodeId: eid } : await store.getScript(pid, eid);
      if (!script) return null;
      const dir = paths(pid).historyDir(eid);
      const list = await store.listHistory(pid, eid);
      if (kind !== 'manual' && list.length) {
        const last = await store.getSnapshot(pid, eid, list[0].id).catch(() => null);
        if (last && scriptContent(last.script) === scriptContent(script)) return null;
      }
      const project = await store.getProject(pid);
      const st = await scriptStats(script, project?.settings);
      const k = kind === 'manual' ? 'manual' : 'auto';
      let id = `${stamp()}_${k}`;
      let n = 2;
      while (await exists(path.join(dir, `${id}.json`))) id = `${stamp()}_${k}-${n++}`;
      const snap = { id, at: nowStr(), kind: k, label: String(label || ''), beats: st.beats, sec: st.sec, ts: nextTs(), script };
      await store.writeJson(path.join(dir, `${id}.json`), snap);
      // 自动的最多留 60 份，多了把最旧的进回收站
      if (k === 'auto') {
        const autos = (await store.listHistory(pid, eid)).filter((h) => h.kind === 'auto');
        for (const old of autos.slice(AUTO_HISTORY_LIMIT)) await trashFn(path.join(dir, `${old.id}.json`));
      }
      emit(pid, 'scripts', { id: eid, history: true });
      const { script: _s, ...summary } = snap;
      return summary;
    },
    async listHistory(pid, eid) {
      const dir = paths(pid).historyDir(eid);
      let names = [];
      try { names = await fs.readdir(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const out = [];
      for (const n of names) {
        if (!n.endsWith('.json')) continue;
        const s = await readJsonRaw(path.join(dir, n), null).catch(() => null);
        if (!s) continue;
        out.push({ id: s.id || n.slice(0, -5), at: s.at || '', kind: s.kind || 'auto', label: s.label || '', beats: s.beats ?? 0, sec: s.sec ?? 0, ts: s.ts ?? 0 });
      }
      // 新的在前：文件名以时间开头，按 id 倒序；同一秒的按序号
      out.sort((a, b) => (b.ts - a.ts) || b.at.localeCompare(a.at) || b.id.localeCompare(a.id, 'en', { numeric: true }));
      return out;
    },
    async getSnapshot(pid, eid, hid) {
      checkId(hid);
      return readJsonRaw(path.join(paths(pid).historyDir(eid), `${hid}.json`), null);
    },

    // ---------- 任务 ----------
    async getJobs(pid) {
      const j = await readJsonRaw(paths(pid).jobs, null);
      return { jobs: Array.isArray(j?.jobs) ? j.jobs : [] };
    },
    async saveJobs(pid, jobs) {
      const list = Array.isArray(jobs) ? jobs : (jobs?.jobs || []);
      const data = { jobs: list.slice(-JOBS_LIMIT) };
      await store.writeJson(paths(pid).jobs, data);
      return data;
    },

    // ---------- 进度 ----------
    async progress(pid) {
      // 某一块读不出来：那一块当空的算，记进 broken，别的照常（规格 17.8 第 4 条）
      const broken = [];
      const safe = (what, p, empty) => p.catch((e) => { if (e && e.code === 'badData') { broken.push(what); return empty; } throw e; });
      const [ch, cardIds, plan, project] = await Promise.all([
        safe('chapters', store.getChapters(pid), emptyChapters()), store.listCardIds(pid),
        safe('plan', store.getPlan(pid), emptyPlan()), safe('project', store.getProject(pid), null),
      ]);
      const visible = ch.chapters.filter((c) => !c.hidden);
      const cardSet = new Set(cardIds);
      const read = visible.filter((c) => cardSet.has(c.id)).length;
      let written = 0; let final = 0;
      try {
        const names = await fs.readdir(paths(pid).scriptsDir);
        for (const n of names) {
          if (!/^[A-Za-z0-9_-]+\.json$/.test(n)) continue;
          written++;
          const s = await readJsonRaw(path.join(paths(pid).scriptsDir, n), null).catch(() => null);
          if (s?.status === 'final') final++;
        }
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const episodes = (plan.episodes || []).length;
      let step = 1;
      if (read > 0) step = 2;
      if (read > 0 && episodes > 0) step = 3;
      if (written > 0) step = 4;
      if (project?.lastExport || project?.pipeline) step = 5;   // 送过流水线也算导出过（12-14）
      const out = { read, chapters: visible.length, episodes, written, final, step };
      if (broken.length) out.broken = broken;
      return out;
    },

    async trash(absPath) {
      const p = inside(absPath);
      store.dropTextCache(p);
      return trashFn(p);
    },
    // 一批一起送回收站（导出时换掉一批旧文件）：→ { sent, failed: [{ path, why }] }，送不走的不抛错
    async trashMany(absPaths) {
      const list = (absPaths || []).map(inside);
      for (const p of list) store.dropTextCache(p);
      return trashFn.many(list);
    },
    // 数据目录里改名挪一个文件夹（同一个盘上，快）；文件刚被别人读着时稍等重试几次
    async moveDir(from, to) {
      const a = inside(from); const b = inside(to);
      store.dropTextCache(a); store.dropTextCache(b);
      await renameRetry(a, b);
    },

    hash: hash16,
  };
  return store;
}

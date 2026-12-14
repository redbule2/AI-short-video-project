// store.js · 前端缓存 + 本机偏好。
//
// 通用：store.get(key) / store.set(key, val) / store.sub(key, fn) → 取消函数
//   订阅回调 fn(val, info)；info = { key, stale: false }（set 时）或 { key, stale: true, changed }（服务端说它变了）
//
// 项目数据：store.load(pid, what, { force }) → 数据。缓存的 key 就是 what（同一时间只开一个项目，换项目自动清空）。
//   what → 接口 → 缓存里放的东西
//   project  → GET /api/projects/:pid          → project 对象（同时把 progress 放进 key 'progress'）
//   chapters → GET /api/projects/:pid/chapters → chapters.json
//   cards    → GET /api/projects/:pid/cards    → { cards, missing, failed }
//   bible    → GET /api/projects/:pid/bible
//   plan     → GET /api/projects/:pid/plan
//   scripts  → GET /api/projects/:pid/scripts  → 摘要数组
//   jobs     → GET /api/projects/:pid/jobs     → Job 数组（SSE 的 job 事件会就地更新它）
//
// SSE 的 changed { what, id } → 把对应缓存标成过期并通知订阅者（视图自己决定要不要 load(…, { force: true }) 重新拉）。
//   what 为 script 时，标 'scripts' 过期，并通知 key 'script:<id>'。
//   project / chapters / cards / bible / plan / script / scripts 变了时，'progress' 也标过期。
// 重连成功（'reconnected'）→ 全部标过期并通知。

import { api } from './api.js';
import { bus } from './events.js';

export const WHATS = ['project', 'chapters', 'cards', 'bible', 'plan', 'scripts', 'jobs'];

const vals = new Map();
const subs = new Map();
const meta = new Map();   // what → { stale, promise }
let curPid = null;

function notify(key, val, info) {
  const set = subs.get(key);
  if (!set) return;
  for (const fn of Array.from(set)) {
    try { fn(val, { key, ...info }); } catch (err) { console.error('订阅回调出错', key, err); }
  }
}

function get(key) { return vals.get(key); }

function set(key, val) {
  vals.set(key, val);
  const m = meta.get(key);
  if (m) m.stale = false;
  notify(key, val, { stale: false });
  return val;
}

function sub(key, fn) {
  if (!subs.has(key)) subs.set(key, new Set());
  subs.get(key).add(fn);
  return () => { const s = subs.get(key); if (s) s.delete(fn); };
}

function isStale(key) {
  const m = meta.get(key);
  return !vals.has(key) || !!(m && m.stale);
}

function markStale(key, changed) {
  const m = meta.get(key) || {};
  m.stale = true;
  meta.set(key, m);
  notify(key, vals.get(key), { stale: true, changed });
}

function endpoint(pid, what) {
  const base = '/api/projects/' + encodeURIComponent(pid);
  switch (what) {
    case 'project': return base;
    case 'chapters': case 'cards': case 'bible': case 'plan': case 'scripts': case 'jobs': return base + '/' + what;
    default: throw new Error('store.load 不认识的 what：' + what);
  }
}

// 换项目（或回书架）时清空项目缓存
function reset(pid = null) {
  curPid = pid;
  for (const w of [...WHATS, 'progress']) { vals.delete(w); meta.delete(w); }
  for (const k of Array.from(vals.keys())) if (k.startsWith('script:')) vals.delete(k);
}

async function load(pid, what, { force = false, quiet = false } = {}) {
  if (pid !== curPid) reset(pid);
  const m = meta.get(what) || {};
  meta.set(what, m);
  if (!force && vals.has(what) && !m.stale) return vals.get(what);
  if (m.promise && !force) return m.promise;
  const p = (async () => {
    const data = await api.get(endpoint(pid, what), null, { quiet });
    if (pid !== curPid) return data; // 拉回来时已经换项目了，不进缓存
    if (what === 'project') {
      const project = data && data.project ? data.project : data;
      if (data && data.progress) set('progress', data.progress);
      return set('project', project);
    }
    if (what === 'jobs') return set('jobs', Array.isArray(data) ? data : (data && data.jobs) || []);
    return set(what, data);
  })();
  m.promise = p;
  try { return await p; } finally { if (m.promise === p) m.promise = null; }
}

// ───────── 服务端推送 ─────────
bus.on('changed', (data) => {
  if (!data || (data.pid && curPid && data.pid !== curPid)) return;
  const what = data.what;
  if (what === 'script') {
    markStale('scripts', data);
    if (data.id) notify('script:' + data.id, vals.get('script:' + data.id), { stale: true, changed: data });
  } else if (WHATS.includes(what)) {
    markStale(what, data);
  }
  if (['project', 'chapters', 'cards', 'bible', 'plan', 'script', 'scripts'].includes(what)) markStale('progress', data);
});

bus.on('job', (job) => {
  if (!job || !job.id) return;
  if (job.pid && curPid && job.pid !== curPid) return;
  if (!vals.has('jobs')) return; // 还没拉过整张表：等 load 拉全的，免得缓存里只有半张
  const list = vals.get('jobs').slice();
  const i = list.findIndex((j) => j.id === job.id);
  if (i >= 0) list[i] = job; else list.unshift(job);
  set('jobs', list);
});

bus.on('reconnected', () => {
  for (const w of [...WHATS, 'progress']) if (vals.has(w)) markStale(w, { what: w, reconnected: true });
});

export const store = {
  get, set, sub, load, reset, isStale,
  invalidate: (key, changed) => markStale(key, changed || { what: key }),
  get pid() { return curPid; },
};

// ───────── 本机偏好（记在这台电脑的浏览器里，名字前面加 gzt:；读写用软件共用的 Base.lsGet / lsSet，公用/底座.js） ─────────
// set 给 null、undefined = 删掉，get 没有（或坏了）给 fallback
const PREFIX = 'gzt:';
export const prefs = {
  get: (key, fallback) => window.Base.lsGet(PREFIX + key, fallback),
  set: (key, val) => window.Base.lsSet(PREFIX + key, val),
};

export default store;

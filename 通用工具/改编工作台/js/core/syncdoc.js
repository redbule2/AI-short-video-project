// syncdoc.js · 人和 AI 同时动一份文档（剧本、大纲、档案）时的读写（规格 11.1）。
//
// createSyncDoc({ load, save, merge, onState, onChange, delay = 900, timers? }) → sync
//   load: async () → doc（带 rev）
//   save: async (doc, opts?) → 服务端存好的那份；409 时抛 ApiError（err.status 409，err.data.current = 服务端当前那份）
//       opts.keepBefore = true：「放回去」的是比盘上旧的那份，这次保存请服务端把换下来的那份留一份（地址上带 ?keepBefore=1，规格 20.4 第 1 条）
//   merge(base, mine, theirs) → 合并结果 | null（合不了，要问人）
//   onState(state, info)：dirty | saving | saved | error | conflict
//       info.text 是可以直接显示的那句话；conflict 的 info = { text, mine, theirs, useMine(), useTheirs() }
//   onChange(doc, { reason: "load"|"remote"|"merged"|"replaced" })：整份换了，界面该重画。自己保存成功只是 rev 变了，不通知。
//   timers（可选，测试用）：{ setTimeout, clearTimeout }，默认用全局的
//
// sync.doc     当前这份：界面直接改它，再调 touch()。它在整个生命周期里是同一个对象：
//              远端换内容、合并、replace 时都是「就地改成新内容」，按 id 能对上的场、条、集、人物也还是原来那个对象，
//              所以视图手里攥着的 beat / episode 引用不会失效。
// sync.base    上次和服务端对齐的那份（深拷贝）
// sync.ready   Promise：第一次 load 完
// sync.dirty   有没有没存的改动（包括正在存、还没回来的）
// sync.state   最近一次 onState 的 state
// sync.conflict  冲突时是 onState('conflict') 给的那份 info，否则 null（视图卸载前可以拿它把没选的那版存进历史）
// sync.touch() / sync.flush() → Promise / sync.replace(doc) / sync.dispose() → Promise / sync.remote(evt)
// sync.beforeFlush(fn) → 取消登记的函数（规格 17.8 第 5 条）：flush()、Ctrl+S、关页面 / 刷新 / 切到后台时的强存、dispose()
//              都先把登记的 fn 同步跑一遍（打字框里还没收进文档的字，在这里改 sync.doc 并 touch()），再存。
//              fn 里再调 flush() 不会绕回来（跑的时候不重入）；失焦时的顺手存不跑它。
//
// 「什么时候存」：停手 delay 毫秒后存；输入法拼音没选完不存；失焦、切走页面、关页面前、Ctrl+S 立刻存；
// 存不上（非 409）每 5 秒自动再试，一直保持 error 直到存上。
//
// 内部所有「存」和「拉」都排在一条队里一件一件做，所以：
//   · 我存的那一次，SSE 的 changed 比 PUT 的响应先到 → 那个「拉」排在「存」后面，存回来 rev 已经对上，就不拉了（回声）。
//   · 连着来好几个 remote → 只记下最大的 rev，排一个「拉」；拉回来的已经够新就不再拉。
//   · 409 / 远端改了而我也有没存的 → merge → 就地换成合并结果（reason merged）→ 接着存；连着合超过 3 次还不行 → conflict。
//   · conflict 之后不再自动存，直到 useMine() 或 useTheirs()。
//
// 三个合并函数 mergeScript / mergePlan / mergeBible 是纯函数（不碰 DOM），Node 里能直接测。比较「改没改」一律用结构相等。
//
// 没存上的字在浏览器里留一份（规格 18.3 第 6 条）：
//   存盘失败、或者关页时还有没存上的改动 → 整份文档连同它基于的 rev 放进 localStorage（一份文档一个键，超过 2 MB 不放），
//   这一页自己存成功了就不用再留这一页的那份。再打开这份文档：留着的那份和现在盘上的内容不一样 → 提示条
//   「上次有一段字没存上 · 放回去 · 不要了」（rev 对不上时说「上次有一段字没存上（之后这份稿子又变过）」）。
//   以前留下的那份只有三种情况才清掉（规格 19.4 第 1 条）：点了「不要了」；点了「放回去」并且存上了；和盘上的一模一样。
//   这一页自己又存成功了、稿子被别处改过，都照样留着，提示条也照样能用。
//   放回去 = 把留着的那份整个换上来，当成一次普通的改动（界面按 replaced 重画），照常自动存；
//   提示条「放回去了 · 撤销」，撤销回到换之前的样子（留着的那份也回到没选的样子，提示条再出来）。
//   规格 20.4 第 1 条：放回去的那份是「之后这份稿子又变过」的（rev 对不上），之后的保存带 keepBefore，直到存上；
//   存上之前撤销了就不带。这时提示条说换下来的那份去了哪儿（剧本：「历史」里；大纲、档案：回收站）。
//   好几份都没选（这一页又有没存上的）：一个键里存一串，新的在前（older），一份一份问。
//   键：wb:unsaved:<书的 id>:<script|plan|bible>:<集 id>。书的 id 从打开时的地址（#/p/<id>/…）取，种类看文档的样子，
//   页面不用改。也可以传 stashKey（字符串；false = 不留）、storage（测试用）、onUnsaved(info)（测试用，代替提示条）。

import { fmtClock } from './dom.js';

const RETRY_MS = 5000;
const MAX_MERGES = 3;
export const STASH_PREFIX = 'wb:unsaved:';
export const STASH_MAX_BYTES = 2 * 1024 * 1024;

// ───────── 小工具：结构相等、深拷贝、就地变形 ─────────

function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }

// 结构相等：不看对象引用、不看键的顺序；缺这个键和值为 undefined 当成一样
export function deepEqual(a, b) {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a !== 'object') return Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!deepEqual(a[k], b[k])) return false;
  return true;
}

export function clone(x) {
  if (x === undefined) return undefined;
  if (typeof structuredClone === 'function') return structuredClone(x);
  return JSON.parse(JSON.stringify(x));
}

function hasId(x) { return isObj(x) && x.id != null; }

// 把 nv 的内容「就地」放进 old：对象和按 id 能对上的数组元素保留原来的引用
function morphVal(old, nv) {
  if (isObj(old) && isObj(nv)) { morphObj(old, nv); return old; }
  if (Array.isArray(old) && Array.isArray(nv)) {
    const byId = new Map();
    for (const x of old) if (hasId(x) && !byId.has(x.id)) byId.set(x.id, x);
    const out = nv.map((x) => {
      if (hasId(x) && byId.has(x.id)) { const o = byId.get(x.id); byId.delete(x.id); return morphVal(o, x); }
      return clone(x);
    });
    old.length = 0;
    for (const x of out) old.push(x);
    return old;
  }
  return clone(nv);
}
function morphObj(t, s) {
  for (const k of Object.keys(t)) if (!(k in s)) delete t[k];
  for (const k of Object.keys(s)) t[k] = morphVal(t[k], s[k]);
}

// 保存成功后：服务端可能顺手改了一些字段（rev、updatedAt、status draft→edited、大纲的 no/planHash/link）。
// 我送出去之后又没动过的地方，换成服务端的；送出去之后我又改了的地方，留我的（下一次存会带上）。
function adopt(cur, sent, saved) {
  if (deepEqual(cur, sent)) return morphVal(cur, saved);
  if (isObj(cur) && isObj(sent) && isObj(saved)) {
    for (const k of Object.keys(saved)) {
      if (k in cur || k in sent) {
        if (k in sent && k in cur) cur[k] = adopt(cur[k], sent[k], saved[k]);
      } else {
        cur[k] = clone(saved[k]);
      }
    }
    return cur;
  }
  if (Array.isArray(cur) && Array.isArray(sent) && Array.isArray(saved)) {
    const sentById = new Map(sent.filter(hasId).map((x) => [x.id, x]));
    const savedById = new Map(saved.filter(hasId).map((x) => [x.id, x]));
    for (let i = 0; i < cur.length; i++) {
      const x = cur[i];
      if (hasId(x) && sentById.has(x.id) && savedById.has(x.id)) cur[i] = adopt(x, sentById.get(x.id), savedById.get(x.id));
    }
    return cur;
  }
  return cur;
}

const revOf = (d) => (d && Number.isFinite(Number(d.rev)) ? Number(d.rev) : 0);

// 这份文档在 localStorage 里的键：书的 id 从地址取，种类看文档的样子；认不出来 → null（不留）
export function stashKeyFor(doc, hash) {
  const m = /^#\/?p\/([^/?#]+)/.exec(String(hash || ''));
  if (!m || !isObj(doc)) return null;
  let pid = m[1];
  try { pid = decodeURIComponent(pid); } catch { /* 原样 */ }
  if (Array.isArray(doc.scenes)) return doc.episodeId ? STASH_PREFIX + pid + ':script:' + doc.episodeId : null;
  if (Array.isArray(doc.episodes)) return STASH_PREFIX + pid + ':plan:';
  if (Array.isArray(doc.characters) || Array.isArray(doc.arcs) || 'logline' in doc) return STASH_PREFIX + pid + ':bible:';
  return null;
}
function defaultStorage() {
  try { return (typeof window !== 'undefined' && window.localStorage) || null; } catch { return null; }   // 只认浏览器的（Node 自带的那个不用）
}
function sameContent(a, b) {
  if (!isObj(a) || !isObj(b)) return deepEqual(a, b);
  const strip = (x) => { const o = { ...x }; delete o.rev; delete o.updatedAt; return o; };
  return deepEqual(strip(a), strip(b));
}

// 「放回去」的是比盘上旧的那份时的提示（规格 20.4 第 1 条）：剧本换下来的那版进了历史，大纲、档案换下来的那份进了回收站
export function putBackText(doc) {
  return isObj(doc) && Array.isArray(doc.scenes)
    ? '放回去了，换下来的那版在「历史」里'
    : '放回去了，换下来的那份进了回收站';
}

// ───────── 全局：输入法、失焦、切走、关页面、Ctrl+S ─────────
const instances = new Set();
let composing = false;
let globalsInstalled = false;

function installGlobals() {
  if (globalsInstalled || typeof document === 'undefined') return;
  globalsInstalled = true;
  document.addEventListener('compositionstart', () => { composing = true; }, true);
  document.addEventListener('compositionend', () => {
    composing = false;
    for (const s of instances) s._afterComposition();
  }, true);
  document.addEventListener('focusout', () => {
    setTimeout(() => { if (!composing) for (const s of instances) s._flush(); }, 0);
  }, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') for (const s of instances) s._flush(true, true);
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      for (const s of instances) s._flush(true, true);
    }
  }, true);
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => { for (const s of instances) { s._flush(true, true); s._stash(); } });
    window.addEventListener('beforeunload', (e) => {
      let pending = false;
      for (const s of instances) { s._flush(true, true); if (s._pending()) { pending = true; s._stash(); } }
      if (pending) { e.preventDefault(); e.returnValue = ''; }
    });
  }
}

// ───────── createSyncDoc ─────────
export function createSyncDoc({ load, save, merge, onState, onChange, delay = 900, timers, stashKey, storage, onUnsaved } = {}) {
  installGlobals();
  const T = timers || { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (id) => clearTimeout(id) };
  // 打开时的地址（取书的 id 用；load 回来之前编剧可能已经点走了）
  const hashAtStart = typeof location !== 'undefined' ? String(location.hash || '') : '';
  const stashStore = storage === undefined ? defaultStorage() : storage;
  let key = null;             // load 完才知道
  let offer = null;           // 「上次有一段字没存上」提示条 { close }
  let offerFor = null;        // 提示条问的是哪一份
  let kept = [];              // 以前留下、编剧还没选的（新的在前）：{ rev, at, doc }
  let ownOn = false;          // 这一页自己有没存上的字要留
  let putting = null;         // 放回去了、还没存上的那份（还在 kept 里）
  let lastUndo = null;        // 最近一次「放回去」的撤销
  let keepBefore = null;      // 放回去的是比盘上旧的那份：存上之前每次保存都带 keepBefore（值是那份留着的）

  let doc = null;
  let base = null;
  let dirty = false;          // 有改动还没交出去
  let inflight = false;       // 正在等 save 回来
  let state = 'saved';
  let conflict = null;
  let disposed = false;
  let timer = null;
  let retryTimer = null;
  let maxRemote = 0;          // 收到过的最大 rev（没带 rev 的当无穷大）
  let saveQueued = null;      // 已经排进队、还没开始的「存」（Promise）
  let pullQueued = null;
  let pullRetryTimer = null;
  const hooks = new Set();    // beforeFlush 登记的函数
  let hooksRunning = false;

  // 存之前先问一声：同步跑一遍登记的函数（不重入；一个出错不影响别的）
  function runHooks() {
    if (hooksRunning || !hooks.size) return;
    hooksRunning = true;
    try {
      for (const fn of Array.from(hooks)) {
        try { fn(); } catch (err) { console.error('存之前的准备出错', err); }
      }
    } finally {
      hooksRunning = false;
    }
  }

  // dispose 之后视图已经走了：不再回调它（但没存上的还会在后台接着存，见 failed()）
  const emit = (s, info = {}) => {
    state = s;
    if (disposed) return;
    if (onState) { try { onState(s, info); } catch (err) { console.error(err); } }
  };
  const changed = (reason) => {
    if (disposed) return;
    if (onChange) { try { onChange(doc, { reason }); } catch (err) { console.error(err); } }
  };

  // 把 src 的内容放进 doc（doc 还没有就直接用一份拷贝）
  function setDoc(src) {
    if (isObj(doc) && isObj(src)) morphObj(doc, src);
    else doc = clone(src);
  }

  const ready = (async () => {
    const d = await load();
    doc = clone(d);
    base = clone(d);
    if (stashKey !== false && stashStore) key = typeof stashKey === 'string' ? stashKey : stashKeyFor(doc, hashAtStart);
    changed('load');
    checkStash();
    return doc;
  })();
  ready.catch(() => {});

  // ───── 没存上的字留一份（规格 18.3 第 6 条 + 19.4 第 1 条）─────
  // 存进去的样子：{ v: 1, rev, at, doc, older: [{ rev, at, doc }, …] }（最上面那份是最新的）
  function persist() {
    if (!key || !stashStore) return;
    try {
      const own = ownOn && doc != null ? [{ rev: revOf(doc), at: Date.now(), doc }] : [];
      const pack = (list) => (list.length ? JSON.stringify({ v: 1, ...list[0], older: list.slice(1) }) : null);
      // 这一页的那份和某一份留着的一模一样（刚放回去还没存上）→ 只放一份
      const rest = own.length ? kept.filter((e) => !sameContent(e.doc, own[0].doc)) : kept;
      let text = pack([...own, ...rest]);
      // 太大不放：先不放这一页的那份（以前留下、还没选的照样留着）
      if (text && text.length * 2 > STASH_MAX_BYTES && own.length) text = pack(kept);
      if (!text || text.length * 2 > STASH_MAX_BYTES) { stashStore.removeItem(key); return; }
      stashStore.setItem(key, text);
    } catch (err) { console.error('没存上的字没能留在浏览器里', err); }
  }
  function writeStash() {
    ownOn = true;
    persist();
  }
  function readStash() {
    if (!key || !stashStore) return [];
    let o = null;
    try { o = JSON.parse(stashStore.getItem(key) || 'null'); } catch { o = null; }
    if (!isObj(o)) return [];
    const ok = (e) => isObj(e) && isObj(e.doc) && Number.isFinite(Number(e.rev));
    const list = [o, ...(Array.isArray(o.older) ? o.older : [])].filter(ok);
    return list.map((e) => ({ rev: Number(e.rev), at: e.at || 0, doc: e.doc }));
  }
  // 打开时：留着的和盘上一模一样的清掉，其余的问编剧（rev 对不上也问，话不一样）
  function checkStash() {
    if (!key) return;
    const list = readStash();
    if (!list.length) { persist(); return; }
    // 同一份文档的旧实例还在后台接着存：让它自己存，不问
    for (const o of instances) if (o !== handle && o._key() === key && o._pending()) return;
    kept = list.filter((e) => !sameContent(e.doc, doc));
    persist();
    offerNext();
  }
  function closeOffer() {
    if (offer) { try { offer.close(); } catch { /* 已经关了 */ } }
    offer = null;
    offerFor = null;
  }
  // 问下一份还没选的（正在放回去、还没存上的那份不问）
  function offerNext() {
    if (disposed || doc == null) return;
    const e = kept.find((x) => x !== putting) || null;
    if (e && e === offerFor) return;                 // 正问着这一份
    closeOffer();
    if (!e) return;
    offerFor = e;
    const later = Number(e.rev) !== revOf(doc);
    const info = {
      at: e.at || 0, rev: e.rev, doc: clone(e.doc), changedSince: later,
      text: later ? '上次有一段字没存上（之后这份稿子又变过）' : '上次有一段字没存上',
      useIt: () => putBack(e),
      drop: () => dropKept(e),
      undo: () => (lastUndo ? lastUndo() : false),
    };
    if (typeof onUnsaved === 'function') { try { onUnsaved(info); } catch (err) { console.error(err); } return; }
    showOffer(info);
  }
  function showOffer(info) {
    import('./ui.js').then(({ toast }) => {
      if (disposed || offerFor == null || offer) return;
      offer = toast(info.text, {
        ms: 0,
        actions: [
          { label: '放回去', fn: () => { offer = null; offerFor = null; info.useIt(); } },
          { label: '不要了', fn: () => { offer = null; offerFor = null; info.drop(); } },
        ],
      });
    }).catch((err) => console.error(err));
  }
  // 不要了：只清这一份
  function dropKept(e) {
    if (!kept.includes(e)) return;
    kept = kept.filter((x) => x !== e);
    if (putting === e) putting = null;
    if (offerFor === e) closeOffer();
    persist();
    offerNext();
  }
  // 放回去：把留着的那份整个换上来，当成一次普通的改动（就地换内容 → 界面按 replaced 重画 → 照常自动存）；
  // 存上了才清掉留着的那份；提示条上能撤销
  function putBack(e) {
    if (disposed || doc == null || !kept.includes(e) || putting === e) return false;
    if (offerFor === e) closeOffer();
    if (conflict) {
      tell('先在弹出来的框里选好用哪一版，再点「放回去」。');
      offerNext();
      return false;
    }
    const before = clone(doc);
    const later = Number(e.rev) !== revOf(doc);
    putting = e;
    if (later) keepBefore = e;
    setDoc({ ...clone(e.doc), rev: revOf(doc) });
    changed('replaced');
    sync.touch();
    let undone = false;
    const undo = () => {
      if (undone || disposed || doc == null) return false;
      undone = true;
      if (lastUndo === undo) lastUndo = null;
      setDoc({ ...before, rev: revOf(doc) });
      changed('replaced');
      sync.touch();
      // 留着的那份回到「还没选」：没存上就照旧留着；已经存上清掉了就放回去
      if (putting === e) putting = null;
      else if (!kept.includes(e)) kept.unshift(e);
      if (keepBefore === e) keepBefore = null;
      persist();
      offerNext();
      return true;
    };
    lastUndo = undo;
    tell(later ? putBackText(doc) : '放回去了', { label: '撤销', fn: undo });
    return true;
  }
  // 页面上的内容被整个换掉（replace / 用对方的）：正在放回去、还没存上的那份回到「还没选」
  function afterReplaced() {
    ownOn = false;
    if (putting) putting = null;
    keepBefore = null;
    persist();
    offerNext();
  }
  function tell(msg, action) {
    if (typeof onUnsaved === 'function' || typeof document === 'undefined') return;
    import('./ui.js').then(({ toast }) => toast(msg, action ? { action } : {})).catch(() => {});
  }

  // 一条队：存和拉一件一件做
  let lane = ready.then(() => {}, () => {});
  function enqueue(fn) {
    const p = lane.then(fn).catch((err) => console.error('同步出错', err));
    lane = p;
    return p;
  }

  function clearTimers() {
    T.clearTimeout(timer); timer = null;
    T.clearTimeout(retryTimer); retryTimer = null;
  }

  function schedule(ms = delay) {
    T.clearTimeout(timer);
    timer = T.setTimeout(() => {
      timer = null;
      if (composing) { schedule(); return; }
      run();
    }, ms);
  }

  // 排一次「存」（已经排着就不重复排）
  function run() {
    T.clearTimeout(timer); timer = null;
    T.clearTimeout(retryTimer); retryTimer = null;
    if (saveQueued) return saveQueued;
    const p = enqueue(async () => { saveQueued = null; await saveOp(0); });
    saveQueued = p;
    return p;
  }

  async function saveOp(mergesSoFar) {
    if (!dirty || conflict || doc == null) return;
    let merges = mergesSoFar;
    const pb = putting;       // 这一次送出去的里面有没有「放回去」的那份
    const kb = keepBefore;    // 这一次要不要请服务端留下换下来的那份
    dirty = false;
    let sent = clone(doc);
    emit('saving', { text: '正在保存…' });
    for (;;) {
      let saved;
      inflight = true;
      try {
        saved = kb ? await save(clone(sent), { keepBefore: true }) : await save(clone(sent));
      } catch (error) {
        inflight = false;
        if (error && error.status === 409) {
          let theirs = error.data && error.data.current;
          if (!theirs) { try { theirs = await load(); } catch { theirs = null; } }
          if (!theirs) {
            dirty = true;
            failed(error);
            return;
          }
          if (merges >= MAX_MERGES) { dirty = true; enterConflict(theirs); return; }
          const merged = tryMerge(theirs);
          if (!merged) { dirty = true; enterConflict(theirs); return; }
          merges++;
          applyMerged(merged, theirs);
          dirty = false;
          sent = clone(doc);
          continue;
        }
        dirty = true;
        failed(error);
        return;
      }
      inflight = false;
      if (!isObj(saved)) saved = { ...sent, rev: revOf(sent) + 1 };
      doc = adopt(doc, sent, saved);
      doc.rev = saved.rev;
      base = clone(saved);
      ownOn = false;
      if (pb && putting === pb) { kept = kept.filter((x) => x !== pb); putting = null; }
      if (kb && keepBefore === kb) keepBefore = null;
      persist();
      offerNext();
      if (dirty) { emit('dirty', { text: '有改动，停一下就存' }); if (!disposed) schedule(); }
      else { const at = fmtClock(); emit('saved', { text: '已存 ' + at, at, result: saved }); }
      return;
    }
  }

  function failed(error) {
    writeStash();
    const reason = (error && error.message) || '不知道为什么';
    emit('error', { text: '没存上：' + reason, error });
    // 视图已经卸载了也接着每 5 秒再试，直到存上（不丢稿）
    T.clearTimeout(retryTimer);
    retryTimer = T.setTimeout(() => { retryTimer = null; if (dirty) run(); }, RETRY_MS);
  }

  function tryMerge(theirs) {
    if (typeof merge !== 'function') return null;
    let m = null;
    try { m = merge(clone(base), clone(doc), clone(theirs)); } catch (err) { console.error('合并出错', err); m = null; }
    return m || null;
  }

  function applyMerged(merged, theirs) {
    base = clone(theirs);
    setDoc(merged);
    doc.rev = revOf(theirs);
    changed('merged');
  }

  function enterConflict(theirs) {
    clearTimers();
    const info = {
      text: '这份稿子在别处改过了',
      // 冲突弹出来以后编剧可能还在打字（框没挡住、或者先打完这一句）：「我的」每次取都是手里最新的那份，
      // 视图在 useTheirs 之前拿它存历史，不会丢掉冲突之后打的字（K3 验收发现）
      get mine() { return clone(doc); },
      theirs: clone(theirs),
      useMine: () => useMine(info),
      useTheirs: () => useTheirs(info),
    };
    conflict = info;
    emit('conflict', info);
  }

  // 用我的覆盖：带上对方的 rev 再存
  function useMine(info) {
    if (conflict !== info) return Promise.resolve();
    conflict = null;
    base = clone(info.theirs);
    doc.rev = revOf(info.theirs);
    dirty = true;
    emit('dirty', { text: '有改动，停一下就存' });
    return run();
  }

  // 换成对方的（尽量拿最新的那份）
  function useTheirs(info) {
    if (conflict !== info) return Promise.resolve();
    conflict = null;
    clearTimers();
    return enqueue(async () => {
      let theirs = info.theirs;
      try { const fresh = await load(); if (fresh && revOf(fresh) >= revOf(theirs)) theirs = fresh; } catch { /* 用手里那份 */ }
      dirty = false;
      base = clone(theirs);
      setDoc(theirs);
      afterReplaced();
      if (maxRemote <= revOf(theirs)) maxRemote = 0;
      changed('replaced');
      const at = fmtClock();
      emit('saved', { text: '已存 ' + at, at, result: theirs });
    });
  }

  // 拉最新的
  function queuePull() {
    if (pullQueued || disposed) return pullQueued;
    const p = enqueue(async () => { pullQueued = null; await pullOp(); });
    pullQueued = p;
    return p;
  }

  async function pullOp() {
    if (disposed || conflict) return;
    if (!(maxRemote > revOf(doc))) { maxRemote = 0; return; }
    const want = maxRemote;
    maxRemote = 0;
    let theirs;
    try { theirs = await load(); } catch (err) {
      // 拉不下来：过 5 秒再试
      maxRemote = Math.max(maxRemote, want);
      T.clearTimeout(pullRetryTimer);
      if (!disposed) pullRetryTimer = T.setTimeout(() => { pullRetryTimer = null; queuePull(); }, RETRY_MS);
      return;
    }
    if (!theirs || disposed || conflict) return;
    if (doc != null && revOf(theirs) <= revOf(doc)) return;   // 不比我手里的新
    if (!dirty && !inflight) {
      base = clone(theirs);
      setDoc(theirs);
      changed('remote');
      return;
    }
    const merged = tryMerge(theirs);
    if (!merged) { enterConflict(theirs); return; }
    applyMerged(merged, theirs);
    dirty = true;
    await saveOp(1);          // 合好了接着存一次
  }

  const sync = {
    get doc() { return doc; },
    get base() { return base; },
    ready,
    get dirty() { return dirty || inflight; },
    get state() { return state; },
    get conflict() { return conflict; },

    touch() {
      if (disposed) return;
      dirty = true;
      if (conflict) return;                 // 冲突中：记下有改动，等编剧选
      if (state !== 'error') emit('dirty', { text: '有改动，停一下就存' });
      if (retryTimer) return;               // 失败重试中：等那一下一起存
      schedule();
    },

    flush() { return flushImpl(false, true); },

    beforeFlush(fn) {
      if (typeof fn !== 'function' || disposed) return () => {};
      const entry = (...a) => fn(...a);   // 同一个函数登记两次也各算各的
      hooks.add(entry);
      return () => { hooks.delete(entry); };
    },

    replace(newDoc) {
      if (disposed) return;
      clearTimers();
      conflict = null;
      dirty = false;
      base = clone(newDoc);
      setDoc(newDoc);
      afterReplaced();
      changed('replaced');
    },

    remote(evt) {
      if (disposed) return;
      const r = evt && evt.rev != null && Number.isFinite(Number(evt.rev)) ? Number(evt.rev) : Infinity;
      // 已经确定比手里旧（而且这会儿没在存）→ 是我自己存的回声，直接忽略
      if (r !== Infinity && doc != null && !inflight && !saveQueued && r <= revOf(doc)) return;
      maxRemote = Math.max(maxRemote, r);
      if (conflict) return;
      queuePull();
    },

    dispose() {
      if (disposed) return lane;
      const p = flushImpl(true, true);
      disposed = true;
      hooks.clear();
      closeOffer();
      T.clearTimeout(timer); timer = null;
      T.clearTimeout(pullRetryTimer);
      // 还有没存上的（比如这次又失败了）就留在全局表里，关页面时还能拦一下、存一下
      p.then(() => { if (!dirty && !inflight) instances.delete(handle); });
      return p;
    },
  };

  function flushImpl(force, withHooks) {
    if (withHooks && !disposed) runHooks();
    if (disposed && !dirty) return lane.then(() => {});
    if (conflict) return Promise.resolve();
    if (!dirty) return lane.then(() => {});
    if (composing && !force) { schedule(); return Promise.resolve(); }
    return run().then(() => lane).then(() => {});
  }

  const handle = {
    _flush: (force, withHooks) => { if (!disposed || dirty) flushImpl(!!force || disposed, !!withHooks); },
    _pending: () => dirty || inflight,
    _stash: () => { if (dirty || inflight) writeStash(); },
    _key: () => key,
    _afterComposition: () => { if (dirty && !disposed && !conflict && !retryTimer) schedule(); },
  };
  instances.add(handle);
  return sync;
}

// ───────── 合并函数 ─────────

// 我改过（和 base 不一样）就用我的，否则用对方的
function pick(b, m, t) { return deepEqual(m, b) ? clone(t) : clone(m); }

// 按字段合并两个对象：我改过的字段用我的，其余用对方的
function mergeFields(b, m, t, special) {
  b = b || {};
  const out = {};
  const keys = new Set([...Object.keys(m || {}), ...Object.keys(t || {})]);
  for (const k of keys) {
    let v;
    if (special && special[k]) v = special[k](b[k], m && m[k], t && t[k], { b, m, t });
    else v = pick(b[k], m && m[k], t && t[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

// 按 id 三方合并一个数组。顺序和增删：只有一边动了就用那一边的；两边都动了（而且动得不一样）→ null。
// 同一个 id 两边都在：mergeItem(b, m, t)。对方删掉了一条我改过的 → null（不悄悄丢掉人的改动）。
// unionAdds（档案用）：两边都只是「加了新的 / 删了旧的」、原有的谁都没挪位置 → 不问人：对方的顺序在前，
//   我新加的接在后面，任一边删掉的就删掉（K3 验收：编剧加人物的同时 AI 整理出新人物，不该弹冲突框）。
function mergeById(bl, ml, tl, mergeItem, { unionAdds = false } = {}) {
  bl = Array.isArray(bl) ? bl : [];
  ml = Array.isArray(ml) ? ml : [];
  tl = Array.isArray(tl) ? tl : [];
  if (![...bl, ...ml, ...tl].every(hasId)) return pick(bl, ml, tl);   // 没有 id 的数组：整个当一个值
  const ids = (l) => l.map((x) => x.id);
  const bIds = ids(bl); const mIds = ids(ml); const tIds = ids(tl);
  const mStruct = !deepEqual(bIds, mIds);
  const tStruct = !deepEqual(bIds, tIds);
  let order = tStruct ? tIds : mIds;
  if (mStruct && tStruct && !deepEqual(mIds, tIds)) {
    if (!unionAdds) return null;
    const bSet = new Set(bIds);
    const kept = (l) => l.filter((id) => bSet.has(id));
    const keepsOrder = (l) => deepEqual(kept(l), bIds.filter((id) => l.includes(id)));
    if (!keepsOrder(mIds) || !keepsOrder(tIds)) return null;           // 有人挪了原有条目的位置 → 问人
    const mSet = new Set(mIds); const tSet = new Set(tIds);
    order = [...tIds.filter((id) => !bSet.has(id) || mSet.has(id)), ...mIds.filter((id) => !bSet.has(id) && !tSet.has(id))];
  }
  const B = new Map(bl.map((x) => [x.id, x]));
  const M = new Map(ml.map((x) => [x.id, x]));
  const Tm = new Map(tl.map((x) => [x.id, x]));
  // 对方删了、我却改过 → 要问人
  for (const id of bIds) {
    if (!Tm.has(id) && M.has(id) && !deepEqual(M.get(id), B.get(id))) return null;
  }
  const out = [];
  for (const id of order) {
    const b = B.get(id); const m = M.get(id); const t = Tm.get(id);
    if (m === undefined && t === undefined) continue;
    if (m === undefined) { out.push(clone(t)); continue; }
    if (t === undefined) { out.push(clone(m)); continue; }
    const v = mergeItem(b, m, t);
    if (v == null) return null;
    out.push(v);
  }
  return out;
}

// 并集：建议、批注。同一个 id：我改过的（多半是 state）用我的，否则用对方的；
// 对方删了而我改过的留着；我删了而对方没动的删掉；两边新加的都留着（对方的顺序在前，我这边才有的接在后面）。
function unionById(bl, ml, tl) {
  bl = Array.isArray(bl) ? bl : [];
  ml = Array.isArray(ml) ? ml : [];
  tl = Array.isArray(tl) ? tl : [];
  const B = new Map(bl.filter(hasId).map((x) => [x.id, x]));
  const M = new Map(ml.filter(hasId).map((x) => [x.id, x]));
  const out = [];
  const seen = new Set();
  for (const t of tl) {
    if (!hasId(t)) { out.push(clone(t)); continue; }
    seen.add(t.id);
    const b = B.get(t.id); const m = M.get(t.id);
    if (m === undefined) {
      // 我这边没有：base 里有 → 是我删的；对方又改过就留着，没改就删掉
      if (b !== undefined && deepEqual(b, t)) continue;
      out.push(clone(t));
      continue;
    }
    out.push(b !== undefined && !deepEqual(m, b) ? clone(m) : (b === undefined && !deepEqual(m, t) ? clone(m) : clone(t)));
  }
  for (const m of ml) {
    if (!hasId(m) || seen.has(m.id)) continue;
    const b = B.get(m.id);
    if (b !== undefined && deepEqual(m, b)) continue;   // 对方删了，我没动 → 跟着删
    out.push(clone(m));                                // 我新加的，或对方删了但我改过
  }
  return out;
}

// 剧本的「正文」：判断正文变没变只看这些
export function scriptBody(s) {
  if (!s) return null;
  return {
    title: s.title, pickup: s.pickup, core: s.core, hook: s.hook, status: s.status,
    scenes: (s.scenes || []).map((sc) => ({
      id: sc.id, io: sc.io, place: sc.place, time: sc.time, tag: sc.tag,
      beats: (sc.beats || []).map((b) => ({
        id: b.id, text: b.text, sec: b.sec, src: b.src, fidelity: b.fidelity, origin: b.origin, locked: b.locked,
      })),
    })),
  };
}
const SCRIPT_BODY_KEYS = ['title', 'pickup', 'core', 'hook', 'status', 'scenes'];
const SCRIPT_UNION_KEYS = ['suggestions', 'notes'];

export function mergeScript(base, mine, theirs) {
  if (!mine) return theirs ? clone(theirs) : null;
  if (!theirs) return clone(mine);
  const b = base || {};
  const myBody = !deepEqual(scriptBody(b), scriptBody(mine));
  const theirBody = !deepEqual(scriptBody(b), scriptBody(theirs));
  if (myBody && theirBody && !deepEqual(scriptBody(mine), scriptBody(theirs))) return null;
  const bodyFrom = theirBody ? theirs : mine;
  const out = {};
  const keys = new Set([...Object.keys(mine), ...Object.keys(theirs)]);
  for (const k of keys) {
    let v;
    if (SCRIPT_BODY_KEYS.includes(k)) v = clone(bodyFrom[k]);
    else if (SCRIPT_UNION_KEYS.includes(k)) v = unionById(b[k], mine[k], theirs[k]);
    else if (k === 'rev') v = theirs.rev;
    else v = pick(b[k], mine[k], theirs[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function mergePlan(base, mine, theirs) {
  if (!mine) return theirs ? clone(theirs) : null;
  if (!theirs) return clone(mine);
  const b = base || {};
  const episodes = mergeById(b.episodes, mine.episodes, theirs.episodes, (be, me, te) => {
    if (!be) return deepEqual(me, te) ? clone(te) : mergeFields({}, me, te);
    return mergeFields(be, me, te, {
      // link 一律用对方的；但我改过「接」的集记 unknown
      link: (bv, mv, tv, { b: B, m: M }) => (!deepEqual(M.pickup, B.pickup) ? { state: 'unknown', note: '' } : clone(tv !== undefined ? tv : mv)),
    });
  });
  if (episodes == null) return null;
  const out = {};
  const keys = new Set([...Object.keys(mine), ...Object.keys(theirs)]);
  for (const k of keys) {
    let v;
    if (k === 'episodes') v = episodes;
    else if (k === 'rev') v = theirs.rev;
    else if (k === 'nextId') v = Math.max(Number(mine.nextId) || 0, Number(theirs.nextId) || 0) || theirs.nextId;
    else v = pick(b[k], mine[k], theirs[k]);   // decided / params / skipped：我没改就用对方的
    if (v !== undefined) out[k] = v;
  }
  return out;
}

const BIBLE_LISTS = ['arcs', 'characters', 'lore', 'mergeAsks'];

export function mergeBible(base, mine, theirs) {
  if (!mine) return theirs ? clone(theirs) : null;
  if (!theirs) return clone(mine);
  const b = base || {};
  const out = {};
  const keys = new Set([...Object.keys(mine), ...Object.keys(theirs)]);
  for (const k of keys) {
    let v;
    if (BIBLE_LISTS.includes(k)) {
      v = mergeById(b[k], mine[k], theirs[k], (bi, mi, ti) => (bi ? mergeFields(bi, mi, ti) : (deepEqual(mi, ti) ? clone(ti) : mergeFields({}, mi, ti))), { unionAdds: true });
      if (v == null) return null;
    } else if (k === 'edited') {
      v = mergeFields(isObj(b.edited) ? b.edited : {}, isObj(mine.edited) ? mine.edited : {}, isObj(theirs.edited) ? theirs.edited : {});
    } else if (k === 'removed') {
      // 编剧删掉的人物名（第 15 节第 6 条）：我改过就用我的，否则用对方的；没有这个字段当空数组
      const arr = (x) => (Array.isArray(x) ? x : []);
      v = deepEqual(arr(mine.removed), arr(b.removed)) ? clone(theirs.removed) : clone(arr(mine.removed));
    } else if (k === 'rev') v = theirs.rev;
    else v = pick(b[k], mine[k], theirs[k]);   // logline / synopsis / read …：我改过用我的，否则用对方的
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export default createSyncDoc;

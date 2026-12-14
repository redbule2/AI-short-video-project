// plan/model.js · 分集大纲的纯操作（不碰 DOM，Node 里能测）。
// 拆、并、移、删、改章节范围都在这里：传进来一份大纲（至少 { episodes, nextId }），返回一份新的，不改传进来的那份。
// 服务端保存时会重算 no、planHash、link，以存回来的那份为准；这里只顺手把 no 排好，界面马上能显示对。

import { mergePlan, clone } from '../../core/syncdoc.js';

export const HOOK_TYPES = ['悬念', '危机', '反转', '身份', '真相', '情感', '新人物', '其他'];
// 这几个字段变了，planHash 就变（已经写过的剧本会变成「大纲在这之后改过」）
export const HASH_FIELDS = ['title', 'chapters', 'pickup', 'core', 'hook'];
// 重出一集（planOne）会换掉的字段（撤销时放回去）
export const PLAN_ONE_FIELDS = ['title', 'chapters', 'pickup', 'core', 'hook', 'hookType', 'people', 'places', 'notes'];

const uniq = (arr) => Array.from(new Set(arr.filter((x) => x != null && x !== '')));

function renumber(plan) {
  (plan.episodes || []).forEach((e, i) => { e.no = i + 1; });
  return plan;
}

function nextEpisodeId(plan) {
  let n = Number(plan.nextId) || 1;
  for (const e of plan.episodes || []) {
    const m = /^e(\d+)$/.exec(e.id || '');
    if (m) n = Math.max(n, Number(m[1]) + 1);
  }
  plan.nextId = n + 1;
  return 'e' + String(n).padStart(3, '0');
}

const unknownLink = () => ({ state: 'unknown', note: '' });

// ───────── 章节 ─────────

// chapters.json → 没隐藏的章（按顺序）
export function visibleChapters(chaptersJson) {
  const list = (chaptersJson && chaptersJson.chapters) || (Array.isArray(chaptersJson) ? chaptersJson : []);
  return list.filter((c) => c && !c.hidden).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

// 读到哪了：missing = 没读的章 id 列表（GET cards 的 missing）
// → { readCount, lastReadIdx（-1 = 一章没读）, lastReadNo }
export function readInfo(visible, missing) {
  const miss = new Set(missing || []);
  let readCount = 0;
  let lastReadIdx = -1;
  visible.forEach((c, i) => { if (!miss.has(c.id)) { readCount++; lastReadIdx = i; } });
  return { readCount, lastReadIdx, lastReadNo: lastReadIdx >= 0 ? noOf(visible[lastReadIdx], lastReadIdx) : 0 };
}

function noOf(ch, i) { return ch && ch.no != null ? ch.no : i + 1; }

// 章 id → { idx, no, ch }
export function chapterIndex(visible) {
  const map = new Map();
  visible.forEach((c, i) => map.set(c.id, { idx: i, no: noOf(c, i), ch: c }));
  return map;
}

// 「第 1–3 章」「第 4 章」「没选章」；不连着的写成「第 6、8–9 章」
export function rangeLabel(chapterIds, index) {
  const idxs = (chapterIds || []).map((id) => index.get(id)).filter(Boolean).sort((a, b) => a.idx - b.idx);
  if (!idxs.length) return '没选章';
  const runs = [];
  for (const x of idxs) {
    const last = runs[runs.length - 1];
    if (last && x.idx === last.b.idx + 1) last.b = x;
    else runs.push({ a: x, b: x });
  }
  if (runs.length > 3) return '第 ' + idxs[0].no + '–' + idxs[idxs.length - 1].no + ' 章';
  return '第 ' + runs.map((r) => (r.a === r.b ? String(r.a.no) : r.a.no + '–' + r.b.no)).join('、') + ' 章';
}

// 一集的起止（按章的顺序）→ { from: idx, to: idx, fromNo, toNo } | null
export function episodeSpan(ep, index) {
  const idxs = (ep.chapters || []).map((id) => index.get(id)).filter(Boolean).sort((a, b) => a.idx - b.idx);
  if (!idxs.length) return null;
  return { from: idxs[0].idx, to: idxs[idxs.length - 1].idx, fromNo: idxs[0].no, toNo: idxs[idxs.length - 1].no };
}

// 整份大纲用到第几章到第几章 → { fromNo, toNo, maxIdx } | null
export function usedSpan(plan, index) {
  let lo = null; let hi = null;
  for (const e of plan.episodes || []) {
    const s = episodeSpan(e, index);
    if (!s) continue;
    if (!lo || s.from < lo.from) lo = s;
    if (!hi || s.to > hi.to) hi = s;
  }
  if (!lo) return null;
  return { fromNo: lo.fromNo, toNo: hi.toNo, maxIdx: hi.to };
}

// 「接着往下分」从哪一章开始：用到的最后一章之后的第一章（下标）；超过已读范围 → -1
export function appendStart(plan, visible, lastReadIdx) {
  const index = chapterIndex(visible);
  const used = usedSpan(plan, index);
  const start = used ? used.maxIdx + 1 : 0;
  const skipped = new Set(plan.skipped || []);
  let i = start;
  while (i <= lastReadIdx && i < visible.length && skipped.has(visible[i].id)) i++;
  return i <= lastReadIdx && i < visible.length ? i : -1;
}

// ───────── 拆、并、移、删 ─────────

// 拆成两集：按章节对半（前一半多的那一章留在前面）；只有一章 → 两集都是这一章，大纲复制一份让人自己改。
// → { plan, newId } | null（找不到这一集）
export function splitEpisode(plan0, epId) {
  const plan = clone(plan0);
  const i = (plan.episodes || []).findIndex((e) => e.id === epId);
  if (i < 0) return null;
  const a = plan.episodes[i];
  const chs = a.chapters || [];
  const id = nextEpisodeId(plan);
  const b = clone(a);
  b.id = id;
  b.locked = false;
  b.link = unknownLink();
  b.planHash = '';
  b.notes = [];
  b.title = (a.title || '') + '（下）';
  if (chs.length >= 2) {
    const cut = Math.ceil(chs.length / 2);
    a.chapters = chs.slice(0, cut);
    b.chapters = chs.slice(cut);
  } else {
    b.chapters = chs.slice();
  }
  plan.episodes.splice(i + 1, 0, b);
  return { plan: renumber(plan), newId: id };
}

// 和下一集合并：章并起来（按原顺序去重），接用前一集的，讲连起来，钩用后一集的；人物、地点合并。
// → { plan, removedId } | null（没有下一集）
export function mergeWithNext(plan0, epId) {
  const plan = clone(plan0);
  const eps = plan.episodes || [];
  const i = eps.findIndex((e) => e.id === epId);
  if (i < 0 || i >= eps.length - 1) return null;
  const a = eps[i];
  const b = eps[i + 1];
  a.chapters = uniq([...(a.chapters || []), ...(b.chapters || [])]);
  const ca = String(a.core || '').trim(); const cb = String(b.core || '').trim();
  a.core = ca && cb ? ca.replace(/[。；;，,\s]+$/, '') + '；' + cb : (ca || cb);
  a.hook = b.hook || a.hook || '';
  a.hookType = b.hook ? (b.hookType || a.hookType) : a.hookType;
  a.people = uniq([...(a.people || []), ...(b.people || [])]);
  a.places = uniq([...(a.places || []), ...(b.places || [])]);
  a.notes = uniq([...(a.notes || []), ...(b.notes || [])]).slice(0, 3);
  a.locked = !!(a.locked || b.locked);
  eps.splice(i + 1, 1);
  return { plan: renumber(plan), removedId: b.id };
}

// 上移 / 下移（dir = -1 / 1）→ plan | null（到头了）
export function moveEpisode(plan0, epId, dir) {
  const plan = clone(plan0);
  const eps = plan.episodes || [];
  const i = eps.findIndex((e) => e.id === epId);
  const j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= eps.length) return null;
  [eps[i], eps[j]] = [eps[j], eps[i]];
  return renumber(plan);
}

// 删一集 → { plan, removed, index } | null
export function deleteEpisode(plan0, epId) {
  const plan = clone(plan0);
  const eps = plan.episodes || [];
  const i = eps.findIndex((e) => e.id === epId);
  if (i < 0) return null;
  const [removed] = eps.splice(i, 1);
  return { plan: renumber(plan), removed, index: i };
}

// ───────── 改章节范围 ─────────

// 检查「第 fromNo 到 toNo 章」能不能给这一集 → { ok: true, chapters } | { ok: false, error }
// 规则：起止都得是存在的章号、起 ≤ 止；不能包含别的集已经用了的章（这一集原来就有的章不算，比如一章拆成的两集）。
// 范围里的「跳过的章」（skipped，比如上架感言）不算进去。
export function checkRange(plan, epId, fromNo, toNo, visible) {
  const f = Math.round(Number(fromNo));
  const t = Math.round(Number(toNo));
  if (!Number.isFinite(f) || !Number.isFinite(t)) return { ok: false, error: '起止章号要填数字' };
  if (f > t) return { ok: false, error: '开始的章号不能比结束的大' };
  const iFrom = visible.findIndex((c, i) => noOf(c, i) === f);
  const iTo = visible.findIndex((c, i) => noOf(c, i) === t);
  const maxNo = visible.length ? noOf(visible[visible.length - 1], visible.length - 1) : 0;
  if (iFrom < 0 || iTo < 0) return { ok: false, error: '章号要在 1 到 ' + maxNo + ' 之间' };
  const ep = (plan.episodes || []).find((e) => e.id === epId);
  if (!ep) return { ok: false, error: '找不到这一集' };
  const own = new Set(ep.chapters || []);
  const owner = new Map();
  (plan.episodes || []).forEach((e, k) => { if (e.id !== epId) for (const c of e.chapters || []) if (!owner.has(c)) owner.set(c, { no: k + 1 }); });
  const skipped = new Set(plan.skipped || []);
  const chapters = [];
  for (let i = iFrom; i <= iTo; i++) {
    const c = visible[i];
    if (skipped.has(c.id) && !own.has(c.id)) continue;
    const o = owner.get(c.id);
    if (o && !own.has(c.id)) return { ok: false, error: '第 ' + noOf(c, i) + ' 章已经在第 ' + o.no + ' 集里了' };
    chapters.push(c.id);
  }
  if (!chapters.length) return { ok: false, error: '这一段里没有能用的章' };
  return { ok: true, chapters };
}

// 改一集的章节范围 → { plan } | { error }
export function setRange(plan0, epId, fromNo, toNo, visible) {
  const r = checkRange(plan0, epId, fromNo, toNo, visible);
  if (!r.ok) return { error: r.error };
  const plan = clone(plan0);
  const ep = plan.episodes.find((e) => e.id === epId);
  ep.chapters = r.chapters;
  return { plan: renumber(plan) };
}

// ───────── 撤销 ─────────

// 结构改动的撤销 / 重做：before / after 是那一步前后的 episodes，current 是现在的大纲。
// 按「after → current 之间编剧又改过的字留着，其余回到 before」三方合并（复用 mergePlan）。
// → 新的 episodes | null（这之后大纲的结构在别处又变过，撤不回去）
// no / planHash / link 是服务端保存时重算的，不算「编剧改过」：比较前先拿掉，合完再按 id 从现在（或 before）那份放回去。
const SERVER_FIELDS = ['no', 'planHash', 'link'];
function strip(list) {
  return (list || []).map((e) => { const x = { ...e }; for (const k of SERVER_FIELDS) delete x[k]; return x; });
}
export function revertStep(before, after, current) {
  const merged = mergePlan({ episodes: strip(after) }, { episodes: strip(current) }, { episodes: strip(before) });
  if (!merged) return null;
  const cur = new Map((current || []).map((e) => [e.id, e]));
  const old = new Map((before || []).map((e) => [e.id, e]));
  return renumber({ episodes: merged.episodes.map((e) => {
    const src = cur.get(e.id) || old.get(e.id);
    if (src) for (const k of SERVER_FIELDS) if (k in src) e[k] = clone(src[k]);
    return e;
  }) }).episodes;
}

// 重出一集之后「撤销」：把 before 里的那些字段放回去 → plan | null（这一集已经不在了）
export function restoreEpisode(plan0, before) {
  if (!before || !before.id) return null;
  const plan = clone(plan0);
  const ep = (plan.episodes || []).find((e) => e.id === before.id);
  if (!ep) return null;
  applyEpisodeFields(ep, before);
  return plan;
}

// 把重出一集的那几样（连同是哪种引擎出的 engine）写到这一集上（规格 18.4 第 8 条）。
// 采纳重出的结果、撤销放回 before 都用它：来源没有 engine（旧数据、编剧写的）就去掉，免得留着别的引擎的记号。
export function applyEpisodeFields(ep, src) {
  if (!ep || !src) return ep;
  for (const k of PLAN_ONE_FIELDS) if (k in src) ep[k] = clone(src[k]);
  if (src.engine === 'mock' || src.engine === 'claude') ep.engine = src.engine;
  else delete ep.engine;
  return ep;
}

// ───────── 演示模式出的分集（规格 18.4 第 8 条）─────────

// 现在的引擎不是演示、大纲里却有演示出的集 → 这些集；否则 []
export function demoEpisodes(plan, currentEngine) {
  if (!currentEngine || currentEngine === 'mock') return [];
  return ((plan && plan.episodes) || []).filter((e) => e && e.engine === 'mock');
}
export const DEMO_PLAN_NOTE = '这份分集是演示模式出的示意内容，不是 AI 真读出来的';

// ───────── 整批再出一版的话（规格 18.3 第 3、4 条）─────────

export const ORPHAN_NOTE = '对不上的留着不删，在剧本页左边最底下的『旧稿』里能看到。';
// 方案里留着上一版时，确认框多的那一行；没有就 ''
export function prevTrashLine(prev) {
  const n = prev && Array.isArray(prev.episodes) ? prev.episodes.length : 0;
  return n ? '现在留着的上一版方案（' + n + ' 集）会进回收站。' : '';
}
// 确认框里讲已经写了的剧本那一句
export function writtenNote(n) {
  return n > 0 ? '已经写了 ' + n + ' 集剧本。新方案出来后，它们会按章节对到新的集上，并标上「大纲改过」；' + ORPHAN_NOTE : '';
}
// 做完的提示条里讲对不上的旧剧本那一句（unmatchedText 的结果）；没有就 ''
export function unmatchedNote(um) {
  return um ? '有剧本的旧集里，' + um + '对不上新方案。' + ORPHAN_NOTE : '';
}

// ───────── 章节尺 ─────────

// 按章的顺序把章分成一段一段：同一集连着的章一段；没被任何一集用上的已读章（和 skipped）一段（斜纹）。
// 只画到「已读的最后一章」和「用到的最后一章」里靠后的那个。
// → [{ kind: 'ep'|'skip', epId?, no?（集号）, ids, fromNo, toNo, titles }]
export function rulerSegments(plan, visible, lastReadIdx) {
  const index = chapterIndex(visible);
  const owner = new Map();
  (plan.episodes || []).forEach((e, k) => { for (const c of e.chapters || []) if (!owner.has(c)) owner.set(c, { id: e.id, no: k + 1 }); });
  const used = usedSpan(plan, index);
  const end = Math.min(visible.length - 1, Math.max(lastReadIdx, used ? used.maxIdx : -1));
  const segs = [];
  for (let i = 0; i <= end; i++) {
    const c = visible[i];
    const e = owner.get(c.id);
    const kind = e ? 'ep' : 'skip';
    const last = segs[segs.length - 1];
    const no = noOf(c, i);
    if (last && last.kind === kind && (kind === 'skip' || last.epId === e.id)) {
      last.ids.push(c.id); last.toNo = no; last.titles.push(c.title || '');
      continue;
    }
    segs.push({ kind, epId: e ? e.id : null, no: e ? e.no : null, ids: [c.id], fromNo: no, toNo: no, titles: [c.title || ''] });
  }
  return segs;
}

// 斜纹段的说明：「第 4 章没用上（上架感言）」
export function skipLabel(seg) {
  const range = seg.fromNo === seg.toNo ? '第 ' + seg.fromNo + ' 章' : '第 ' + seg.fromNo + '–' + seg.toNo + ' 章';
  const t = seg.titles.filter(Boolean);
  const names = t.length === 1 ? '（' + t[0] + '）' : t.length > 1 ? '（' + t.slice(0, 3).join('、') + (t.length > 3 ? '…' : '') + '）' : '';
  return range + '没用上' + names;
}

// 章节尺每一章多高：一屏放得下就按 18 px 一章；放不下等比压缩，最少 4 px 一章（再多就滚动）
export function rulerUnit(totalChapters, availPx) {
  if (!totalChapters) return 18;
  return Math.max(4, Math.min(18, Math.floor((availPx / totalChapters) * 10) / 10));
}

// ───────── 剧本状态 ─────────

// 一集底部的剧本状态 → { key, label, cls, dot }
// script：GET scripts 的那一项（没写过 = undefined）；writing：'now'|'queued'|null；staleLocal：刚改过大纲、还没等到服务端确认
export function scriptStatus(script, { writing = null, staleLocal = false } = {}) {
  if (writing === 'now') return { key: 'writing', label: 'AI 正在写', cls: 'g-chip g-chip--ai', dot: 'g-dot--busy' };
  if (writing === 'queued') return { key: 'queued', label: '排队等 AI 写', cls: 'g-chip g-chip--ai', dot: 'g-dot--ai' };
  if (!script) return { key: 'none', label: '剧本没写', cls: 'g-chip', dot: 'g-dot--plan' };
  if ((script.stale || staleLocal) && script.status !== 'final') return { key: 'stale', label: '大纲在这之后改过', cls: 'g-chip g-chip--stale', dot: 'g-dot--edited' };
  if (script.status === 'final') return { key: 'final', label: '剧本已定稿', cls: 'g-chip g-chip--ok', dot: 'g-dot--final' };
  if (script.status === 'edited') return { key: 'edited', label: '剧本改过', cls: 'g-chip g-chip--warn', dot: 'g-dot--edited' };
  return { key: 'draft', label: 'AI 初稿', cls: 'g-chip g-chip--ai', dot: 'g-dot--ai' };
}

// 写剧本任务正在写哪一集 → Map(epId → 'now'|'queued')
export function writingMap(jobs) {
  const out = new Map();
  for (const j of jobs || []) {
    if (j.type !== 'write' || !['running', 'queued', 'paused'].includes(j.state)) continue;
    const ids = (j.params && j.params.episodeIds) || [];
    const done = (j.progress && j.progress.done) || 0;
    ids.forEach((id, k) => {
      if (k < done) return;
      const v = j.state === 'running' && k === done ? 'now' : 'queued';
      if (out.get(id) !== 'now') out.set(id, v);
    });
  }
  return out;
}

// 「整批再出一版」确认框里的数：没锁的、锁着的、已经写了剧本的（没锁的里）
export function redoCounts(plan, scriptsById) {
  let unlocked = 0; let locked = 0; let written = 0;
  for (const e of plan.episodes || []) {
    if (e.locked) { locked++; continue; }
    unlocked++;
    if (scriptsById && scriptsById.has(e.id)) written++;
  }
  return { unlocked, locked, written };
}

// 这一处改动会不会让 planHash 变（已写剧本会过期）
export function touchesHash(field) { return HASH_FIELDS.includes(field); }

// 时长显示：「2 分钟」「1 分 30 秒」「45 秒」
export function fmtLen(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0));
  if (n < 60) return n + ' 秒';
  const m = Math.floor(n / 60); const s = n % 60;
  return s ? m + ' 分 ' + s + ' 秒' : m + ' 分钟';
}

// ───────── 第 17 节补的几样（D4） ─────────

// 章节尺哪几段写字（规格 16.2 第 5 条）。heights：每段的像素高；gap：段和段之间的空隙。
// 段高 ≥ minTall 的照写；矮的段只在「段很密」时每隔几段写一个，而且它和下一个高段之间要留得出 minGap。
// 保证相邻两个标签的纵向距离（上沿到上沿）不小于 minGap。返回和 heights 一样长的 true/false 数组。
export function rulerLabelPlan(heights, { gap = 1, minTall = 18, minGap = 16, denseGap = 28 } = {}) {
  const n = heights.length;
  const tops = new Array(n);
  let y = 0;
  for (let i = 0; i < n; i++) { tops[i] = y; y += heights[i] + gap; }
  // 每段往后看：下一个高段的上沿（没有就是 Infinity）
  const nextTallTop = new Array(n);
  let nt = Infinity;
  for (let i = n - 1; i >= 0; i--) { nextTallTop[i] = nt; if (heights[i] >= minTall) nt = tops[i]; }
  const out = new Array(n).fill(false);
  let last = -Infinity;
  for (let i = 0; i < n; i++) {
    const tall = heights[i] >= minTall;
    if (tall) {
      if (tops[i] - last >= minGap) { out[i] = true; last = tops[i]; }
      continue;
    }
    // 矮的段：离上一个标签够远（隔几段写一个），也不挤掉后面高段的标签
    if (tops[i] - last >= Math.max(minGap, denseGap) && nextTallTop[i] - tops[i] >= minGap) { out[i] = true; last = tops[i]; }
  }
  return out;
}

// 冲突时没选的那一版 / 别的整份大纲 → 换成它要写进当前文档的几样（走正常保存；rev 用手里这份的）
export function adoptPlan(cur, other) {
  const o = other || {};
  return {
    episodes: JSON.parse(JSON.stringify(Array.isArray(o.episodes) ? o.episodes : [])),
    decided: Array.isArray(o.decided) ? o.decided.slice() : (cur.decided || []),
    skipped: Array.isArray(o.skipped) ? o.skipped.slice() : (cur.skipped || []),
    params: o.params && typeof o.params === 'object' ? { ...o.params } : (cur.params || {}),
    nextId: Math.max(Number(cur.nextId) || 1, Number(o.nextId) || 1),
  };
}

// 整批再出以后「对不上的旧剧本」→ 一句话里的「第 2、5 集「标题」」。
// 兼容几种写法：[{ no, title }]、[{ id, title }]、['e002']；没有集号的只数个数。
export function unmatchedText(list) {
  const arr = Array.isArray(list) ? list.filter(Boolean) : [];
  if (!arr.length) return '';
  const named = [];
  let bare = 0;
  for (const x of arr) {
    if (x && typeof x === 'object' && Number.isFinite(Number(x.no)) && Number(x.no) > 0) named.push('第 ' + Number(x.no) + ' 集' + (x.title ? '「' + String(x.title).slice(0, 16) + '」' : ''));
    else if (x && typeof x === 'object' && x.title) named.push('「' + String(x.title).slice(0, 16) + '」');
    else bare++;
  }
  const head = named.slice(0, 6).join('、') + (named.length > 6 ? ' 等 ' + named.length + ' 集' : '');
  if (!named.length) return arr.length + ' 集';
  return head + (bare ? '，另有 ' + bare + ' 集' : '');
}

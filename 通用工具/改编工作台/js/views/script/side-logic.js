// script/side-logic.js · 右栏用到的纯逻辑（不碰 DOM，Node 里能测 → 通用工具/测试/改编工作台/script.side.test.mjs）
// - 原著：把一条的文字去掉标记 → 和每段按「相邻两个字的组合」算重合度 → 找最像的那一段
// - 原著：在几章里搜，列出命中位置
// - 档案：这一集的人、「这一集之前」那一条时间线、在全部人物和设定里搜
// - AI：每集的对话记录（最多 30 条）
// - 检查：页签上的数字
// - 历史：按条对齐两版剧本（看差异用）、整集字数、哪些是「自动存的」

import { parseLines } from '../../core/scriptfmt.js';
import { lcsPairs } from '../../core/scriptfmt.js';

// ───────── 原著：最像的那一段 ─────────
const SKIP = /[\s　\p{P}\p{S}]/u;

// 去掉空白、标点、符号，只留字
export function normChars(str) {
  let out = '';
  for (const c of String(str || '')) if (!SKIP.test(c)) out += c;
  return out;
}

// 一条剧本去掉标记（△、名字：、字幕：、音效：、旁白：、// 备注）后的正文
export function beatPlainText(text) {
  const parts = [];
  for (const ln of parseLines(String(text || ''))) {
    if (!ln || ln.type === 'note') continue;
    if (ln.text) parts.push(ln.text);
  }
  return parts.join('\n');
}

// 相邻两个字的组合（去重）
export function bigrams(str) {
  const s = Array.from(normChars(str));
  const set = new Set();
  for (let i = 0; i + 1 < s.length; i++) set.add(s[i] + s[i + 1]);
  return set;
}

// 两组二元组的重合度：交集 ÷ √(|A|·|B|)（长段、短段都不吃亏）
export function overlapScore(a, b) {
  if (!a.size || !b.size) return { score: 0, common: 0 };
  let common = 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const g of small) if (big.has(g)) common++;
  return { score: common / Math.sqrt(a.size * b.size), common };
}

export const MATCH_MIN_SCORE = 0.15;
export const MATCH_MIN_COMMON = 3;

// paras：字符串数组，或 [{ text }]。返回 { index, score, common } | null（低于门槛 → null，只滚到章标题）
export function bestParagraph(beatText, paras, { minScore = MATCH_MIN_SCORE, minCommon = MATCH_MIN_COMMON } = {}) {
  const want = bigrams(beatPlainText(beatText));
  if (want.size < 2) return null;
  let best = null;
  (paras || []).forEach((p, index) => {
    const t = typeof p === 'string' ? p : (p && p.text) || '';
    const r = overlapScore(want, bigrams(t));
    if (!best || r.score > best.score) best = { index, score: r.score, common: r.common };
  });
  if (!best || best.score < minScore || best.common < minCommon) return null;
  return best;
}

// ───────── 原著：在几章里搜 ─────────
// chapters：[{ id, paras: [字符串] }] → [{ chapterId, para, start, end }]（按出现顺序，最多 limit 个）
export function findHits(chapters, query, { limit = 500 } = {}) {
  const q = String(query || '').trim();
  const out = [];
  if (!q) return out;
  const ql = q.toLowerCase();
  for (const ch of chapters || []) {
    (ch.paras || []).forEach((p, para) => {
      const t = String(p || '').toLowerCase();
      let i = t.indexOf(ql);
      while (i >= 0 && out.length < limit) {
        out.push({ chapterId: ch.id, para, start: i, end: i + q.length });
        i = t.indexOf(ql, i + Math.max(1, q.length));
      }
    });
    if (out.length >= limit) break;
  }
  return out;
}

// 章名过滤（整章模式的下拉）：「12」「第12章」「灯塔」都认
export function filterChapters(list, query, { limit = 200 } = {}) {
  const q = String(query || '').trim();
  const all = (list || []).filter((c) => c && !c.hidden);
  if (!q) return { items: all.slice(0, limit), total: all.length };
  const num = /^第?\s*(\d+)\s*章?$/.exec(q);
  const ql = q.toLowerCase();
  const items = all.filter((c) => {
    if (num && String(c.no) === num[1]) return true;
    const t = ((c.title || '') + ' ' + (c.rawTitle || '') + ' ' + (c.vol || '')).toLowerCase();
    return t.includes(ql);
  });
  return { items: items.slice(0, limit), total: items.length };
}

// ───────── 档案 ─────────
// 名字（或别名）→ 人物
export function findCharacter(bible, name) {
  const n = String(name || '').trim();
  if (!n) return null;
  const list = (bible && Array.isArray(bible.characters)) ? bible.characters : [];
  return list.find((c) => c && c.name === n) || list.find((c) => c && Array.isArray(c.aliases) && c.aliases.includes(n)) || null;
}

// 这一集的人：names（大纲里的人 + 剧本里说过话的人）对到档案上；同一个人（名字和别名）只列一次
// → [{ name, character|null }]
export function episodeCharacters(bible, names) {
  const out = [];
  const seen = new Set();
  for (const raw of names || []) {
    const name = String(raw || '').trim();
    if (!name) continue;
    const c = findCharacter(bible, name);
    const key = c ? 'c:' + (c.id || c.name) : 'n:' + name;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: c ? c.name : name, character: c });
  }
  return out;
}

// 章 id → 顺序（chapters.json 的 order，没有就按数组位置）
export function chapterOrderMap(chapters) {
  const m = new Map();
  const list = (chapters && Array.isArray(chapters.chapters)) ? chapters.chapters : (Array.isArray(chapters) ? chapters : []);
  list.forEach((c, i) => { if (c && c.id) m.set(c.id, typeof c.order === 'number' ? c.order : i + 1); });
  return m;
}

// 「这一集之前」：截至 lastChapterId（含）最新的一条 timeline；不知道章的先后时按 id 比
export function timelineBefore(character, lastChapterId, orderMap) {
  const tl = (character && Array.isArray(character.timeline)) ? character.timeline : [];
  if (!tl.length) return null;
  const ord = (cid) => {
    if (orderMap && orderMap.has(cid)) return orderMap.get(cid);
    const m = /(\d+)/.exec(String(cid || ''));
    return m ? Number(m[1]) : Infinity;
  };
  const limit = lastChapterId ? ord(lastChapterId) : Infinity;
  let best = null;
  for (const t of tl) {
    if (!t) continue;
    const o = t.from ? ord(t.from) : -Infinity;
    if (o > limit) continue;
    if (!best || o >= best.o) best = { o, t };
  }
  return best ? best.t : null;
}

// 在全部人物和设定里搜 → { characters: [人物], lore: [设定] }
export function searchBible(bible, query, { limit = 60 } = {}) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return { characters: [], lore: [] };
  const has = (...xs) => xs.some((x) => String(x || '').toLowerCase().includes(q));
  const characters = ((bible && bible.characters) || []).filter((c) => c && has(c.name, (c.aliases || []).join(' '), c.identity, c.traits, c.voice, c.want, c.tier));
  const lore = ((bible && bible.lore) || []).filter((l) => l && has(l.name, l.kind, l.desc));
  // 名字直接对上的排前面
  const rank = (c) => (String(c.name || '').toLowerCase() === q || (c.aliases || []).some((a) => String(a).toLowerCase() === q) ? 0 : String(c.name || '').toLowerCase().includes(q) ? 1 : 2);
  characters.sort((a, b) => rank(a) - rank(b));
  return { characters: characters.slice(0, limit), lore: lore.slice(0, limit) };
}

export function bibleIsEmpty(bible) {
  return !bible || (!((bible.characters || []).length) && !((bible.lore || []).length));
}

// ───────── AI：每集的对话记录 ─────────
export const AI_LOG_MAX = 30;

// 加一条（同一个 id 就地替换），超过 max 条从最旧的扔
export function pushLog(list, entry, max = AI_LOG_MAX) {
  const out = Array.isArray(list) ? list.slice() : [];
  const i = entry && entry.id ? out.findIndex((x) => x && x.id === entry.id) : -1;
  if (i >= 0) out[i] = { ...out[i], ...entry };
  else out.push(entry);
  while (out.length > max) out.shift();
  return out;
}

// 「压到 N 条」里的 N：按目标时长和每条秒数算；已经比它少就再少两条（至少 6 条）
export function squeezeTarget(beats, targetSec, beatSec) {
  const per = Number(beatSec) > 0 ? Number(beatSec) : 10;
  const byTarget = Number(targetSec) > 0 ? Math.round(Number(targetSec) / per) : 12;
  const n = Number(beats) || 0;
  let want = n > byTarget ? byTarget : n - 2;
  if (!Number.isFinite(want) || want < 6) want = 6;
  return want;
}

// ───────── 检查：页签上的数字 ─────────
export function openNotes(script, beatIdSet) {
  const ids = beatIdSet || new Set(((script && script.scenes) || []).flatMap((s) => (s.beats || []).map((b) => b.id)));
  return ((script && script.notes) || []).filter((n) => n && n.state === 'open' && (!n.beatId || ids.has(n.beatId)));
}
export function checkCount(results, script) {
  let n = 0;
  for (const r of results || []) if (r && (r.level === 'warn' || r.level === 'bad')) n++;
  return n + openNotes(script).length;
}

// ───────── 历史 ─────────
// 程序替编剧存的版本（kind 可能是 manual，但不是编剧自己点的）
const SYSTEM_LABELS = new Set(['冲突时没选的那版', '全部照改之前', 'AI 重写之前', '恢复之前']);
export function isAutoSnapshot(h) {
  return !!h && (h.kind === 'auto' || SYSTEM_LABELS.has(String(h.label || '')));
}

// 整集的字数（正文、接讲钩、标题），决定差异要不要算
export function scriptChars(script) {
  if (!script) return 0;
  let n = 0;
  for (const k of ['title', 'pickup', 'core', 'hook']) n += String(script[k] || '').length;
  for (const sc of script.scenes || []) for (const b of sc.beats || []) n += String(b.text || '').length;
  return n;
}

function flat(script) {
  const out = [];
  for (const sc of (script && script.scenes) || []) for (const b of sc.beats || []) out.push(b);
  return out;
}

// 按条对两版：先按 id 对（同一条改了字），对不上的再按文字对。
// → [{ kind: 'same'|'changed'|'added'|'removed', oldBeat?, newBeat?, oldNo?, newNo? }]，顺序是「现在」的顺序，删掉的插在原来的位置
export function alignBeats(oldScript, newScript) {
  const A = flat(oldScript);
  const B = flat(newScript);
  const key = (b) => b.id || ('t:' + b.text);
  const pairs = lcsPairs(A.map(key), B.map(key));
  const rows = [];
  let i = 0;
  let j = 0;
  const emitGap = (ie, je) => {
    // 夹在两处对上之间的：文字一样的当没变，其余前面的是删掉的、后面的是新加的
    const olds = A.slice(i, ie).map((b, k) => ({ b, no: i + k + 1 }));
    const news = B.slice(j, je).map((b, k) => ({ b, no: j + k + 1 }));
    // 个数一样就一对一当「改过」（id 变了但位置对得上，比如纯文本模式里改过）
    if (olds.length && olds.length === news.length) {
      olds.forEach((o, k) => {
        const n = news[k];
        rows.push({ kind: o.b.text === n.b.text ? 'same' : 'changed', oldBeat: o.b, newBeat: n.b, oldNo: o.no, newNo: n.no });
      });
      return;
    }
    for (const o of olds) rows.push({ kind: 'removed', oldBeat: o.b, oldNo: o.no });
    for (const n of news) rows.push({ kind: 'added', newBeat: n.b, newNo: n.no });
  };
  for (const [pi, pj] of pairs) {
    emitGap(pi, pj);
    const o = A[pi];
    const n = B[pj];
    rows.push({ kind: String(o.text || '') === String(n.text || '') ? 'same' : 'changed', oldBeat: o, newBeat: n, oldNo: pi + 1, newNo: pj + 1 });
    i = pi + 1;
    j = pj + 1;
  }
  emitGap(A.length, B.length);
  return rows;
}

// 接讲钩和标题：哪几项不一样
export function headerChanges(oldScript, newScript) {
  const out = [];
  for (const [k, label] of [['title', '集标题'], ['pickup', '接'], ['core', '讲'], ['hook', '钩']]) {
    const a = String((oldScript && oldScript[k]) || '');
    const b = String((newScript && newScript[k]) || '');
    if (a !== b) out.push({ key: k, label, old: a, now: b });
  }
  return out;
}

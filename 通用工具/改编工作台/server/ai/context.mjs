// 给 AI 拼写作用的上下文（S1b）。规格 6.4 + 17.5：write 的上下文按七项顺序拼（规则 → 前情 → 本集大纲 + 下一集一句 →
// 上一集结尾 → 人物卡 → 原著片段 → 禁用名单）；这里只准备数据，文字排版在 prompts/write.mjs 的 build() 里。
// 17.5：人物卡不剧透（话只给不晚于这一集的、状态取这一集开始之前的）；不给全书梗概，换成「前情」；泛称不当名字。
// 只读不写。小说原文不进日志。

import { withDefaults } from '../../js/core/scriptfmt.js';
import { chapterMaps, nameIndex, uniq, clip, clipAt, chars, flatBeats, tailText, str, norm, isGenericWord } from './writelib.mjs';

export const SOURCE_LIMIT = 16000; // 原文合计上限（字）
export const MAX_PEOPLE = 8;
export const RECAP_CHAPTERS = 12; // 前情里带紧挨着的前几章的一句话

// 读一个项目里写作要用的东西
export async function loadMaterials(store, pid) {
  const [project, chaptersData, bible, plan, cardList] = await Promise.all([
    store.getProject(pid), store.getChapters(pid), store.getBible(pid), store.getPlan(pid), store.listCards(pid),
  ]);
  if (!project) throw Object.assign(new Error('找不到这个项目'), { userMessage: '找不到这个项目，可能刚被删掉了' });
  const maps = chapterMaps(chaptersData?.chapters || []);
  const cards = new Map((cardList || []).map((c) => [c.chapterId, c]));
  const settings = withDefaults(project.settings);
  return { project, settings, maps, cards, bible: bible || {}, plan: plan || { episodes: [] }, names: nameIndex(bible), texts: new Map(), lineFrom: null };
}

export async function chapterText(store, pid, mats, cid) {
  if (!mats.texts.has(cid)) mats.texts.set(cid, String((await store.getChapterText(pid, cid)) ?? ''));
  return mats.texts.get(cid);
}

// 一章的章节卡排成几行字（原文太长时顶替原文；plan 也用）
export function cardBrief(card, { full = false } = {}) {
  if (!card) return '';
  const L = [];
  if (card.oneLine) L.push(`一句话：${card.oneLine}`);
  if (card.summary) L.push(`摘要：${card.summary}`);
  if (full) {
    const ev = (card.events || []).map((e) => e.what).filter(Boolean);
    if (ev.length) L.push(`事件：${ev.join('；')}`);
    const ln = (card.lines || []).map((l) => `${l.who}：${l.line}`).filter(Boolean);
    if (ln.length) L.push(`原话：${ln.join(' / ')}`);
  }
  const hl = (card.highlights || []).map((h) => h.what).filter(Boolean);
  if (hl.length) L.push(`亮点：${hl.join('；')}`);
  if (card.hook) L.push(`章末悬念：${card.hook}`);
  return L.join('\n');
}

// 原文上限兜底用的短卡（规格 19.3 第 9 条）：只留一句话概要和悬念；没有一句话就用摘要的第一句
export const CARD_MIN_CLIP = 60;
export function cardShort(card) {
  if (!card) return '';
  const L = [];
  const one = str(card.oneLine) || firstLine(card.summary);
  if (one) L.push(`一句话：${one}`);
  if (str(card.hook)) L.push(`章末悬念：${str(card.hook)}`);
  return L.join('\n');
}
// 一段字的第一句（第一行里到第一个句末标点）
function firstLine(s) {
  const line = String(s ?? '').split('\n').map((x) => x.trim()).find(Boolean) || '';
  const m = line.match(/^[^。！？!?]*[。！？!?]+[」”’』）)]*/);
  return m ? m[0] : line;
}

// ---------- 人物卡（规格 17.5 第 1 条） ----------
// timeline 一条是哪一章的事：新写法 ref，旧写法 from
const tlRef = (t) => t?.ref ?? t?.from ?? null;

// 人物在这一集开始之前的状态（规格 19.3 第 7 条 + 20.3 第 2 条）：ref 早于这一集第一章的 timeline，
// 从早到晚、第一条（最早的）一直留着，再加最近 STATE_MAX - 1 条，用「；」连起来；一条都没有就是空
export const STATE_MAX = 4;
export function stateBefore(ch, maps, firstOrder) {
  const got = [];
  (ch.timeline || []).forEach((t, k) => {
    const o = maps.order.get(tlRef(t));
    if (o == null || o >= firstOrder) return;
    const what = str(t?.what).replace(/[；;。\s]+$/, '');
    if (what) got.push({ o, k, what });
  });
  got.sort((a, b) => a.o - b.o || a.k - b.k);
  const keep = got.length > STATE_MAX ? [got[0], ...got.slice(-(STATE_MAX - 1))] : got;
  return uniq(keep.map((g) => g.what)).join('；');
}

// ---------- 人物卡不剧透（规格 20.3 第 1 条） ----------
// 「身份、性格、说话方式」三栏按小句过一遍；只在这个人还有晚于这一集最后一章的时间线时才动：
// ① 小句里有下面这些字眼 → 这一小句和同一句里它后面的小句都去掉；
// ② 小句去掉人名以后的两字词有 3 个以上，一半以上出现在同一条晚于这一集的时间线里，并且这一小句说的是一件
//    已经发生的事或显出来的本事（有「曾、了、过、已、能…」）→ 去掉。
//    收紧（I3b 第四轮）：只说习惯、身份的小句（「夜里要去码头收鱼干」「在吊杆下拖网」）不算，雾港二验档案一个字都不少；
//    「的、把、能、自己」这类虚字不算两字词（「能自己跳海救人」= 跳海、海救、救人）。
export const SPOIL_WORDS = ['后来', '最终', '最后才', '之后才', '结局', '被揭穿', '揭穿后', '揭开', '真实身份', '真正身份', '其实是', '实为', '实际上是'];
const SPOIL_RE = new RegExp(SPOIL_WORDS.join('|'));
const DONE_RE = /曾|原是|原本|当年|早年|以前|了|过|已|能|被/;
const FILLER_RE = /自己|[的了着过把被将曾能会要可也都就还又再才在是和与跟对给让他她它我你们]/g;
function wordPairs(s, names) {
  let t = String(s ?? '');
  for (const n of names) if (n && t.includes(n)) t = t.split(n).join('｜');
  t = t.replace(FILLER_RE, '｜').replace(/[\s\p{P}\p{S}]/gu, '｜');
  const g = new Set();
  for (const part of t.split('｜')) {
    const a = Array.from(part);
    for (let i = 0; i + 1 < a.length; i++) g.add(a[i] + a[i + 1]);
  }
  return g;
}
// 一个人晚于 lastOrder 的时间线（各条的两字词）
function laterTimeline(ch, maps, lastOrder, names) {
  return (ch.timeline || []).filter((t) => {
    const o = maps.order.get(tlRef(t));
    return o != null && o > lastOrder && str(t?.what);
  }).map((t) => wordPairs(t.what, names));
}
// 一段字去掉会剧透的小句；later = laterTimeline(...)；没有可去的就原样返回
export function spoilerScrub(text, later, names) {
  const raw = String(text ?? '');
  const t = str(raw);
  if (!t || !later.length) return raw;
  const parts = t.split(/(?<=[，；、。！？,;!?])/);
  const out = [];
  let cut = false; // 这一句里前面已经有剧透小句：后面的小句都去掉
  let changed = false;
  for (const p of parts) {
    const end = /[。！？!?]$/.test(p);
    let drop = cut;
    if (!drop && SPOIL_RE.test(p)) drop = cut = true;
    if (!drop && DONE_RE.test(p)) {
      const g = wordPairs(p, names);
      if (g.size >= 3 && later.some((tg) => { let h = 0; for (const x of g) if (tg.has(x)) h++; return h * 2 >= g.size; })) drop = true;
    }
    if (drop) {
      changed = true;
      // 一句的最后一小句被去掉：把句号挪给这一句里留下来的上一小句
      if (end && out.length && !/[。！？!?]$/.test(out[out.length - 1])) out[out.length - 1] = out[out.length - 1].replace(/[，；、,;]$/, p.slice(-1));
    } else out.push(p);
    if (end) cut = false;
  }
  if (!changed) return raw;
  return out.join('').replace(/[，；、,;]+$/, '').trim();
}

// 旧数据里只有字符串的「说过的话」：在章节卡的原话里找同一句，补上出处（找最早那一章）
function lineFromIndex(mats) {
  if (mats.lineFrom) return mats.lineFrom;
  const m = new Map();
  for (const c of mats.maps.vis) {
    const card = mats.cards.get(c.id);
    if (!card) continue;
    const qs = [...(card.lines || []).map((l) => l?.line), ...(card.events || []).map((e) => e?.quote), ...(card.highlights || []).map((h) => h?.quote)];
    for (const q of qs) {
      const k = norm(q);
      if (k && !m.has(k)) m.set(k, c.id);
    }
  }
  mats.lineFrom = m;
  return m;
}
function sampleFrom(s, mats) {
  if (s && typeof s === 'object') return { line: str(s.line), from: s.from || null };
  const line = str(s);
  if (!line) return { line: '', from: null };
  const k = norm(line);
  const idx = lineFromIndex(mats);
  let from = idx.get(k) || null;
  if (!from && chars(k).length >= 6) {
    for (const [q, cid] of idx) if (q.includes(k) || k.includes(q)) { from = cid; break; }
  }
  return { line, from };
}
// 这一集能用的话：出处不晚于这一集最后一章；找不到出处的不用
export function samplesUpTo(ch, mats, lastOrder) {
  return (ch.samples || []).map((s) => sampleFrom(s, mats))
    .filter((s) => s.line && s.from && mats.maps.order.has(s.from) && mats.maps.order.get(s.from) <= lastOrder)
    .map((s) => s.line).slice(0, 2);
}

// 一个人物的小卡。firstOrder / lastOrder = 这一集第一章 / 最后一章的顺序号
// 规格 20.3 第 1 条：三栏去掉晚于这一集的事（档案里原样留着，只是不递给这一集的 AI）
function allNames(mats, ch) {
  const ns = [...(mats.bible?.characters || []), ch].flatMap((c) => [c?.name, ...(c?.aliases || [])]).map(str).filter((n) => chars(n).length >= 2);
  return uniq(ns).sort((a, b) => chars(b).length - chars(a).length);
}
export function personCard(ch, mats, firstOrder, lastOrder) {
  const names = allNames(mats, ch);
  const later = laterTimeline(ch, mats.maps, lastOrder, names);
  return {
    name: ch.name,
    aliases: (ch.aliases || []).filter(Boolean),
    tier: ch.tier || '',
    identity: spoilerScrub(ch.identity || '', later, names),
    traits: spoilerScrub(ch.traits || '', later, names),
    voice: spoilerScrub(ch.voice || '', later, names),
    state: stateBefore(ch, mats.maps, firstOrder),
    samples: samplesUpTo(ch, mats, lastOrder),
  };
}

// ---------- 泛称（规格 16.2 第 1 条 + 17.5 第 3 条） ----------
// 泛称 = 泛称表里的词；只有一个字的；已经出场的人也用的名字或别名（appeared）
export function isGenericName(n, appeared = new Set()) {
  const s = str(n);
  return !s || chars(s).length <= 1 || isGenericWord(s) || appeared.has(s);
}
// 一个人能拿去原文里数的名字（不是泛称的正式名字和别名）
export function countableNames(ch, appeared = new Set()) {
  return uniq([ch.name, ...(ch.aliases || [])].map(str)).filter((n) => !isGenericName(n, appeared));
}
const mentions = (text, names) => names.reduce((k, n) => k + (String(text).split(n).length - 1), 0);

// 已经出场的人用的全部名字（第一次出场不晚于 lastOrder）
function appearedNames(bible, mats, lastOrder) {
  const s = new Set();
  for (const c of bible?.characters || []) {
    const o = c?.firstChapter ? mats.maps.order.get(c.firstChapter) : null;
    if (o == null || o > lastOrder) continue;
    for (const n of [c.name, ...(c.aliases || [])]) if (str(n)) s.add(str(n));
  }
  return s;
}

// 这一集的人物（大纲里的人 + 原文里出现的人），最多 8 个。泛称不拿去原文里数
export function episodePeople(bible, mats, epPeople, sourceText, firstOrder, lastOrder) {
  const chars0 = (bible?.characters || []).filter((c) => c?.name);
  const byName = new Map();
  for (const c of chars0) { byName.set(c.name, c); for (const a of c.aliases || []) if (a && !byName.has(a)) byName.set(a, c); }
  const picked = [];
  for (const n of epPeople || []) { const c = byName.get(n); if (c && !picked.includes(c)) picked.push(c); }
  const rest = chars0.filter((c) => !picked.includes(c)).map((c) => ({ c, n: mentions(sourceText, countableNames(c)) })).filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n).map((x) => x.c);
  return [...picked, ...rest].slice(0, MAX_PEOPLE).map((c) => personCard(c, mats, firstOrder, lastOrder));
}

// 禁用名单：这一集最后一章之后才出场的人的正式名字 + 不是泛称的别名（这一集原文里提到了、或大纲里列了的不算）。
// 正式名字本身是泛称的不放（规格 17.5 第 3 条）
// 规格 18.5 第 1 条：按出场先后排，离这一集最近的在前；给 AI 的名单最多 BANNED_LIMIT 个（校验用全部）
export const BANNED_LIMIT = 40;
export function bannedInfo(bible, mats, lastOrder, sourceText, epPeople) {
  const appeared = appearedNames(bible, mats, lastOrder);
  const later = [];
  for (const c of bible?.characters || []) {
    if (!c?.name || !c.firstChapter) continue;
    const o = mats.maps.order.get(c.firstChapter);
    if (o == null || o <= lastOrder) continue;
    if ((epPeople || []).includes(c.name)) continue;
    const names = countableNames(c, appeared);
    if (mentions(sourceText, names) > 0) continue;
    later.push({ o, c, names });
  }
  later.sort((a, b) => a.o - b.o);
  const all = uniq(later.flatMap((x) => x.names));
  const formal = uniq(later.map((x) => str(x.c.name)).filter((n) => all.includes(n)));
  return { all, formal, list: all.slice(0, BANNED_LIMIT) };
}

// 人物卡里提到禁用名单里的人的那一小句去掉（「陈伯的老伴」写第 1 集时陈伯还没出场）
function scrubText(text, banned) {
  const t = str(text);
  if (!t || !banned.length || !banned.some((n) => t.includes(n))) return t;
  const parts = t.split(/(?<=[，；、。,;])/);
  return parts.filter((p) => !banned.some((n) => p.includes(n))).join('').replace(/[，；、,;]+$/, '').trim();
}
export function scrubPeople(people, banned) {
  const list = (banned || []).filter((n) => chars(n).length >= 2);
  if (!list.length) return people;
  return (people || []).map((p) => ({
    ...p,
    aliases: (p.aliases || []).filter((a) => !list.includes(a)),
    identity: scrubText(p.identity, list), traits: scrubText(p.traits, list), voice: scrubText(p.voice, list), state: scrubText(p.state, list),
    samples: (p.samples || []).filter((x) => !list.some((n) => String(typeof x === 'string' ? x : x?.line || '').includes(n))),
  }));
}

// ---------- 前情（规格 17.5 第 2 条） ----------
// 已经过去的各段分段大纲（每段一句：这一段结束时的局面 end，旧数据没有就用摘要的最后一句）+ 紧挨着的前 12 章每章一句话。全书梗概不给
// 规格 19.3 第 8 条：没有 end 时退回摘要的最后一句（说的是这一段结尾的局面）；标题和局面都空的段不出现
export const lastSentence = (s) => {
  const t = str(s);
  const parts = (t.match(/[^。！？!?]+(?:[。！？!?]+[」”’』）)]*|$)/g) || []).map((x) => x.trim()).filter((x) => x && !/^[」”’』）)。！？!?]+$/.test(x));
  return clip(parts.length ? parts[parts.length - 1] : t, 80);
};
export function recapBefore(mats, firstOrder, { chapters = RECAP_CHAPTERS } = {}) {
  const order = mats.maps.order;
  const arcs = (mats.bible?.arcs || []).filter((a) => {
    const o = order.get(a?.to);
    return o != null && o < firstOrder;
  }) // 规格 18.5 第 7 条：优先用这一段结束时的局面
    .map((a) => ({ title: str(a.title), line: str(a.end) ? clip(str(a.end), 80) : lastSentence(a.summary) }))
    .filter((a) => a.title || a.line);
  const prev = mats.maps.vis.filter((c) => (order.get(c.id) ?? 1e9) < firstOrder && c.kind !== '其他')
    .slice(-chapters)
    .map((c) => ({ no: c.no, line: str(mats.cards.get(c.id)?.oneLine) }))
    .filter((c) => c.line);
  return { arcs, chapters: prev };
}

// 原著片段：这一集各章原文，合计上限 16000 字；超了从最长的章开始换成它的章节卡，还超再一档一档降（规格 20.3 第 6 条）
export async function sourceBlocks(store, pid, mats, chapterIds, limit = SOURCE_LIMIT) {
  const blocks = [];
  for (const cid of chapterIds) {
    const c = mats.maps.byId.get(cid);
    if (!c) continue;
    const text = await chapterText(store, pid, mats, cid);
    blocks.push({ id: cid, no: c.no, title: c.title, text, len: chars(text).length, asCard: false });
  }
  const total = () => blocks.reduce((k, b) => k + (b.asCard ? chars(b.text).length : b.len), 0);
  const byLen = [...blocks].sort((a, b) => b.len - a.len);
  for (const b of byLen) {
    if (total() <= limit) break;
    const card = mats.cards.get(b.id);
    b.asCard = true;
    b.text = card ? cardBrief(card, { full: true }) : clip(b.text, 600) + '……（后面太长，没有放进来）';
  }
  // 规格 20.3 第 6 条（改 19.3 第 9 条）：全换成章节卡以后还超（一集跨很多章），一档一档降，每降一档都重新算，够了就停：
  // ① 完整的卡 → 不带事件和原话的卡（一张一张换，先换最长的）
  if (total() > limit) {
    const full = blocks.filter((b) => b.asCard && mats.cards.get(b.id)).sort((a, b) => chars(b.text).length - chars(a.text).length);
    for (const b of full) {
      if (total() <= limit) break;
      b.text = cardBrief(mats.cards.get(b.id)) || b.text;
    }
  }
  // ② 按比例截短：「一句话」和「章末悬念」排在最前、一直留着，后面的字按比例截短，尽量用满上限
  if (total() > limit) {
    const parts = blocks.map((b) => {
      const card = b.asCard ? mats.cards.get(b.id) : null;
      if (card) {
        const head = cardShort(card) || clip(firstLine(b.text), CARD_MIN_CLIP);
        const rest = b.text.split('\n').filter((l) => !/^(一句话|章末悬念)：/.test(l)).join('\n');
        return { b, head, rest };
      }
      if (!b.asCard) return { b, head: b.text, rest: '' };
      const head = clip(firstLine(b.text), CARD_MIN_CLIP);
      return { b, head, rest: chars(b.text).slice(chars(head).length).join('').replace(/^\s+/, '') };
    });
    const headSum = parts.reduce((k, x) => k + chars(x.head).length, 0);
    const restSum = parts.reduce((k, x) => k + chars(x.rest).length, 0);
    const withRest = parts.filter((x) => x.rest).length;
    const budget = limit - headSum - withRest; // 头和后面的字之间的换行也算一个字
    if (budget > 0 && restSum > 0) {
      for (const x of parts) {
        if (!x.rest) { x.b.text = x.head; continue; }
        const r = clipAt(x.rest, Math.floor((chars(x.rest).length * budget) / restSum));
        x.b.text = chars(r).length >= 4 ? `${x.head}\n${r}` : x.head;
      }
    } else {
      // ③ 只剩一句话和悬念
      for (const x of parts) if (x.b.asCard) x.b.text = x.head;
    }
  }
  // 兜底：只剩一句话和悬念也还超（一集跨两三百章）：每块按比例截短，每一章至少留一句话（一句最长 CARD_MIN_CLIP 字）
  if (total() > limit) {
    const tot = total();
    for (const b of blocks) {
      if (!b.asCard) continue;
      const n = chars(b.text).length;
      const one = clip(firstLine(b.text), CARD_MIN_CLIP);
      const keep = Math.max(chars(one).length, Math.floor((n * limit) / tot));
      if (keep < n) b.text = keep <= chars(one).length ? one : clipAt(b.text, keep);
    }
  }
  const origChars = blocks.filter((b) => !b.asCard).reduce((k, b) => k + chars(b.text).length, 0);
  return { blocks: blocks.map(({ len, ...b }) => b), chars: origChars };
}

// 一集的章在全书里的位置
export function episodeOrders(mats, chapterIds) {
  const os = (chapterIds || []).map((id) => mats.maps.order.get(id)).filter((o) => o != null);
  return { firstOrder: os.length ? Math.min(...os) : 0, lastOrder: os.length ? Math.max(...os) : -1 };
}

// write 一集的上下文。返回 { input, aiRef, ep, epIndex, allowedChapterIds }
// prevInRound（12-14，R3）：上一集和这一集在同一轮里交给 AI——上一集就是 AI 这一轮刚写的那一集，不带盘上那一版的结尾（可能是旧稿）
export async function buildWriteContext(store, pid, eid, { mats, plan, instruction = '', prevInRound = false } = {}) {
  const m = mats || (await loadMaterials(store, pid));
  const p = plan || m.plan;
  const eps = p.episodes || [];
  const i = eps.findIndex((e) => e.id === eid);
  if (i < 0) return null;
  const ep = eps[i];
  const chapterIds = (ep.chapters || []).filter((id) => m.maps.byId.has(id));
  const { firstOrder, lastOrder } = episodeOrders(m, chapterIds);
  const src = await sourceBlocks(store, pid, m, chapterIds);
  const allSource = src.blocks.map((b) => b.text).join('\n');
  // 原文全文（判断谁在这一集出现过）：换成章节卡的章也按原文算
  let fullText = '';
  for (const id of chapterIds) fullText += (await chapterText(store, pid, m, id)) + '\n';
  const bi = bannedInfo(m.bible, m, lastOrder, fullText, ep.people || []);
  const banned = bi.list;
  const people = scrubPeople(episodePeople(m.bible, m, ep.people || [], fullText, firstOrder, lastOrder), bi.all);
  // 上一集：写过就带最后 3 条 + 钩子；没写过只带大纲里的钩子
  const prevEp = i > 0 ? eps[i - 1] : null;
  let prev = null; let prevTail = false;
  if (prevEp && prevInRound) {
    prev = { no: prevEp.no, title: prevEp.title, hook: str(prevEp.hook), tail: '', inRound: true };
    prevTail = true; // 12-14：上一集就是 AI 这一轮刚写的，结尾和钩子它都看得见（剧本页「参考了什么」照实说）
  } else if (prevEp) {
    const ps = await store.getScript(pid, prevEp.id);
    if (ps && flatBeats(ps).length) {
      prev = { no: prevEp.no, title: prevEp.title, hook: str(ps.hook) || str(prevEp.hook), tail: tailText(ps, 3) };
      prevTail = true;
    } else {
      prev = { no: prevEp.no, title: prevEp.title, hook: str(prevEp.hook), tail: '' };
    }
  }
  const next = eps[i + 1] ? { no: eps[i + 1].no, core: str(eps[i + 1].core) } : null;
  const req = [str(m.settings.requirements), str(instruction)].filter(Boolean).join('\n');
  const input = {
    no: ep.no ?? i + 1,
    settings: { episodeSec: Number(ep.targetSec) > 0 ? Number(ep.targetSec) : m.settings.episodeSec, beatSec: m.settings.beatSec },
    logline: str(m.bible.logline),
    recap: recapBefore(m, firstOrder),
    episode: {
      title: str(ep.title), pickup: str(ep.pickup), core: str(ep.core), hook: str(ep.hook), hookType: str(ep.hookType),
      people: ep.people || [], places: ep.places || [], notes: ep.notes || [],
      chapterNos: chapterIds.map((id) => m.maps.idToNo.get(id)),
    },
    next,
    prev,
    people,
    source: src.blocks,
    banned,
    requirements: req,
  };
  const aiRef = { chapters: ep.chapters || [], chars: src.chars, people: people.length, prevTail, at: store.now() };
  // bannedAll / bannedFormal：校验用全部名单和正式名字（规格 18.5 第 1 条）
  return { input, aiRef, ep, epIndex: i, allowedChapterIds: chapterIds, fullText: allSource, bannedAll: bi.all, bannedFormal: bi.formal };
}

// 改稿三件用：一集里说话的人 + 大纲里的人 → 人物小卡（最多 limit 个）
export function scriptPeople(bible, mats, names, chapterIds, limit = 6) {
  const ids = (chapterIds || []).filter((id) => mats.maps.order.has(id));
  const { firstOrder, lastOrder } = ids.length ? episodeOrders(mats, ids) : { firstOrder: Infinity, lastOrder: Infinity };
  const idx = mats.names;
  const official = uniq((names || []).map((n) => idx.get(n) || n));
  const byName = new Map((bible?.characters || []).map((c) => [c.name, c]));
  return official.map((n) => byName.get(n)).filter(Boolean).slice(0, limit).map((c) => personCard(c, mats, firstOrder, lastOrder));
}

// 改稿用（规格 17.5 第 4 条）：这一集的禁用名单 + 各章一句话。稿子里已经有的名字不算（那是编剧自己写进去的）
export async function editGuard(store, pid, mats, ep, scriptText = '') {
  const ids = (ep?.chapters || []).filter((id) => mats.maps.byId.has(id));
  if (!ids.length) return { banned: [], bannedAll: [], formal: [], chapters: [] };
  const { lastOrder } = episodeOrders(mats, ids);
  let fullText = '';
  for (const id of ids) fullText += (await chapterText(store, pid, mats, id)) + '\n';
  const bi = bannedInfo(mats.bible, mats, lastOrder, fullText + '\n' + String(scriptText || ''), ep?.people || []);
  const chapters = ids.map((id) => ({ no: mats.maps.idToNo.get(id), line: str(mats.cards.get(id)?.oneLine) || str(mats.maps.byId.get(id)?.title) }));
  // banned 给 AI 看（最多 40 个）；bannedAll / formal 用来查新写法（规格 18.5 第 1 条）
  return { banned: bi.list, bannedAll: bi.all, formal: bi.formal, chapters };
}

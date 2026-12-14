// 任务：出分集大纲（plan）、重出一集的大纲（planOne）。规格 6.4 / 11.2。
// plan：章节用「这一窗里的序号」给 AI，AI 用序号交回各集的范围，程序换成章 id；校验不过带原因重试（最多 2 次），
//       还差一点的程序自己补（没着落的章归到 skipped）。超过 40 章分窗（每窗约 30 章），后窗带上前窗最后 3 集和已有的 decided。
//       append 带上现有最后 3 集；new / redo 时锁定的集原样留着，新出的集绕开它们占的章。
// 写入一律走 store.patchPlan；no / planHash / link 由 store 重算。日志只写编号和数量。
// 17.6：指定集数比分窗数少时按字数平分、拆出来的两集不一样、只分得出 N 集时说一句、同一次调用设计的接缝算接上了。
// 17.8 第 2 条：new / redo 带 keepPrev（store 存上一版到 plan.prev.json），新集按章节重叠沿用旧集 id，对不上的旧剧本列在结果里。

import planSpec from '../prompts/plan.mjs';
import planOneSpec from '../prompts/planOne.mjs';
import { loadMaterials, chapterText, cardBrief } from '../context.mjs';
import { oops, clip, str, uniq, clone, splitWindows, splitCount, validatePlan, repairPlan, cleanEpisodeFields, cleanDecided, stripMeta } from '../writelib.mjs';
import { engineNow, usedEngine } from './write.mjs';

export const MAX_RETRIES = 2;
const pad3 = (n) => String(n).padStart(3, '0');

function parseCount(c) {
  if (c === 'auto' || c == null || c === '') return 'auto';
  const n = Math.round(Number(c));
  return Number.isFinite(n) && n >= 1 ? n : 'auto';
}

export function mainPeople(bible, limit = 12) {
  const cs = (bible?.characters || []).filter((c) => c?.name);
  const rank = { 主角: 0, 重要配角: 1, 配角: 2 };
  return [...cs].sort((a, b) => (rank[a.tier] ?? 3) - (rank[b.tier] ?? 3) || (b.chapterCount || 0) - (a.chapterCount || 0))
    .slice(0, limit).map((c) => ({ name: c.name, line: clip([c.identity, c.want].filter(Boolean).join('；'), 50) }));
}

const epBrief = (e, no) => ({ no: e.no || no, title: e.title || '', pickup: e.pickup || '', core: e.core || '', hook: e.hook || '', hookType: e.hookType || '' });

// 指定的集数比分窗数还少（规格 17.6 第 3 条）：按字数把章节连续平分成 count 段，每段就是一集。返回 [[start, end)]
export function splitByChars(chapters, count) {
  const n = chapters.length;
  const k = Math.max(1, Math.min(count, n));
  const w = chapters.map((c) => Math.max(1, Number(c.chars) || 1));
  const total = w.reduce((a, b) => a + b, 0);
  const out = [];
  let start = 0; let acc = 0;
  for (let i = 0; i < n && out.length < k - 1; i++) {
    acc += w[i];
    const left = n - (i + 1); // 后面还剩的章
    const need = k - 1 - out.length; // 后面还要切几段
    if ((acc >= (total * (out.length + 1)) / k && left >= need) || left === need) {
      out.push([start, i + 1]);
      start = i + 1;
    }
  }
  out.push([start, n]);
  return out;
}

// 新方案里的集按「讲的章节重叠最多」对上旧的集（规格 17.8 第 2 条）：一个旧 id 只用一次。返回 Map<新集下标, 旧 id>
export function matchOldIds(made, olds) {
  const pairs = [];
  made.forEach((m, i) => {
    const mine = new Set(m.chapters || []);
    for (const o of olds) {
      const hit = (o.chapters || []).filter((id) => mine.has(id)).length;
      if (hit > 0) pairs.push({ i, id: o.id, hit, firstSame: (o.chapters || [])[0] === (m.chapters || [])[0] ? 1 : 0 });
    }
  });
  pairs.sort((a, b) => b.hit - a.hit || b.firstSame - a.firstSame || a.i - b.i);
  const byNew = new Map(); const used = new Set();
  for (const p of pairs) {
    if (byNew.has(p.i) || used.has(p.id)) continue;
    byNew.set(p.i, p.id); used.add(p.id);
  }
  return byNew;
}

export async function runPlan(job, tools) {
  const { store } = tools;
  const pid = job.pid;
  const p = job.params || {};
  const mode = ['new', 'append', 'redo'].includes(p.mode) ? p.mode : 'new';
  const count = parseCount(p.count);
  const mats = await loadMaterials(store, pid);
  const vis = mats.maps.vis;
  if (!vis.length) throw oops('还没有章节，先导入小说');
  const readIdx = vis.map((c, i) => (mats.cards.has(c.id) ? i : -1)).filter((i) => i >= 0);
  if (!readIdx.length) throw oops('还没有读过的章，先通读几章再出分集方案');
  const episodeSec = Number(p.episodeSec) > 0 ? Number(p.episodeSec) : mats.settings.episodeSec;
  const idx = (cid) => vis.findIndex((c) => c.id === cid);
  const plan0 = mats.plan;
  const order = mats.maps.order;

  let iFrom = p.from && idx(p.from) >= 0 ? idx(p.from) : readIdx[0];
  let iTo = p.to && idx(p.to) >= 0 ? idx(p.to) : readIdx[readIdx.length - 1];
  if (mode === 'append') {
    const used = new Set([...(plan0.episodes || []).flatMap((e) => e.chapters || []), ...(plan0.skipped || [])]);
    const last = Math.max(-1, ...vis.map((c, i) => (used.has(c.id) ? i : -1)));
    iFrom = last + 1;
    if (!p.to) iTo = readIdx[readIdx.length - 1];
    if (iFrom > iTo) {
      if (iFrom < vis.length) throw oops('后面的章还没读过，先接着通读，再往下分');
      throw oops('后面没有还没分集的章了');
    }
  }
  if (iFrom > iTo) [iFrom, iTo] = [iTo, iFrom];
  let range = vis.slice(iFrom, iTo + 1);
  if (mode === 'append' && typeof count === 'number') range = range.slice(0, Math.max(6, count * 4));

  const lockedEps = mode === 'append' ? [] : (plan0.episodes || []).filter((e) => e.locked);
  const lockedSet = new Set(lockedEps.flatMap((e) => e.chapters || []));
  const forced = range.filter((c) => c.kind === '其他' && !lockedSet.has(c.id)).map((c) => c.id); // 感言、请假条这类：直接跳过
  const avail = range.filter((c) => !lockedSet.has(c.id) && c.kind !== '其他');
  if (!avail.length) throw oops(mode === 'append' ? '后面没有还没分集的章了' : '这一段里没有能分集的章，换个范围再试');

  let windows = splitWindows(avail.length);
  // 规格 17.6 第 3 条：指定的集数比分窗数还少 → 先按字数平分成 count 段，每段一集，AI 只写接、讲、钩
  const wholeOne = typeof count === 'number' && count < windows.length;
  if (wholeOne) windows = splitByChars(avail, count);
  const W = windows.length;
  const counts = wholeOne ? windows.map(() => 1)
    : typeof count === 'number' ? splitCount(count, windows.map(([a, b]) => b - a)) : windows.map(() => 'auto');
  const people = mainPeople(mats.bible);
  const firstOrder = (e) => Math.min(...(e.chapters || []).map((id) => order.get(id) ?? 1e9));
  const lockedPos = lockedEps.map((e) => ({ e, o: firstOrder(e), gpos: avail.filter((c) => order.get(c.id) < firstOrder(e)).length }));
  const base = mode === 'append' ? (plan0.episodes || []).length : 0;
  const synopsis = clip(stripMeta(str(mats.bible.synopsis)), 1500);

  const fresh = [];
  const skippedIds = [...forced];
  let decided = mode === 'append' ? strArr(plan0.decided) : [];
  const newDecided = [];
  const sysDecided = []; // 程序替编剧说明的（放在最前面，保证留得下）

  for (let w = 0; w < W; w++) {
    const [a, b] = windows[w];
    const slice = avail.slice(a, b);
    tools.progress(w, W, `正在排第 ${slice[0].no}–${slice[slice.length - 1].no} 章`);
    await tools.checkPaused();
    const items = [];
    const brief = wholeOne && slice.length > 40; // 一集要讲很多章：每章只给一句话和悬念
    for (let k = 0; k < slice.length; k++) {
      const c = slice[k];
      const card = mats.cards.get(c.id);
      const it = { n: k + 1, id: c.id, no: c.no, title: c.title };
      if (card) {
        it.oneLine = card.oneLine || '';
        if (!brief) {
          it.summary = clip(card.summary || '', 200);
          it.highlights = (card.highlights || []).map((h) => h.what).filter(Boolean).slice(0, 3);
        }
        it.hook = card.hook || '';
      } else {
        it.raw = clip(String(await chapterText(store, pid, mats, c.id)).replace(/\s+/g, ''), brief ? 80 : 300);
      }
      items.push(it);
    }
    const marks = lockedPos.filter((x) => (x.gpos > a && x.gpos <= b) || (w === 0 && x.gpos === 0));
    const locked = marks.map((x) => ({ after: x.gpos - a, title: x.e.title || '', pickup: x.e.pickup || '', core: x.e.core || '', hook: x.e.hook || '' }));
    const lockedAfter = new Set(locked.map((l) => l.after).filter((k) => k > 0 && k < slice.length));
    let prev;
    if (w === 0) {
      prev = mode === 'append'
        ? (plan0.episodes || []).slice(-3).map((e, i, arr) => epBrief(e, base - arr.length + i + 1))
        : lockedPos.filter((x) => x.gpos === 0 && avail[0] && x.o < order.get(avail[0].id)).map((x) => epBrief(x.e)).slice(-3);
    } else {
      prev = fresh.slice(-3).map((e, i, arr) => epBrief(e, base + fresh.length - arr.length + i + 1));
    }
    const firstEmpty = mode !== 'append' && w === 0 && !lockedPos.some((x) => avail[0] && x.o < order.get(avail[0].id));
    const win = { items, lockedAfter, count: counts[w], allowTail: mode === 'append' && typeof count === 'number' && w === W - 1, firstEmpty };
    const input = {
      episodeSec, count: counts[w], requirements: str(p.requirements), logline: str(mats.bible.logline), synopsis,
      mainPeople: people, items, locked, prev, decided: decided.slice(0, 5), firstEmpty, allowTail: win.allowTail,
      totalCount: typeof count === 'number' ? count : null,
      ...(wholeOne ? { wholeOne: true } : {}),
    };
    let json = null;
    let fix = null;
    let winEngine = null; // 规格 18.4 第 8 条 + 19.3 第 3 条：这一窗的集记收下的那次调用实际用的引擎
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (attempt > 0) await tools.checkPaused();
      const eng0 = await engineNow(tools);
      const out = await tools.runAI({ spec: planSpec, input: fix ? { ...input, fix } : input, what: slice.length > 1 ? `第${slice[0].no}–${slice[slice.length - 1].no}章` : `第${slice[0].no}章` });
      winEngine = usedEngine(out, eng0);
      json = out.json;
      // 整段一集：范围程序说了算
      if (wholeOne && json && Array.isArray(json.episodes) && json.episodes.length) {
        json = { ...json, episodes: [{ ...json.episodes[0], from: 1, to: items.length }], skipped: [] };
      }
      const errs = validatePlan(json, win);
      if (!errs.length) break;
      tools.log(`分集第 ${w + 1} 窗第 ${attempt + 1} 次：校验没过 ${errs.length} 条`);
      fix = errs.slice(0, 15);
    }
    const rep = repairPlan(json, win, { names: mats.names, cards: mats.cards });
    rep.episodes.forEach((e, k) => { e.win = w; e.k = k; e.engine = winEngine; });
    fresh.push(...rep.episodes);
    skippedIds.push(...rep.skipped);
    // 规格 18.5 第 8 条：指定集数比分窗少（一段一集）时，「我替你定的几件事」只说程序那一句，各段各说的不要
    if (!wholeOne) {
      newDecided.push(...rep.decided);
      decided = uniq([...decided, ...rep.decided]);
    }
  }
  tools.progress(W, W, '正在把分集方案写进大纲');
  if (!fresh.length) throw oops('AI 这次没分出集来，再试一次');
  // 规格 17.6 第 2、3 条：程序替编剧说明的话
  if (wholeOne) sysDecided.push(`每集要讲约 ${Math.max(1, Math.round(avail.length / count))} 章，只能挑主线`);
  const tooFew = typeof count === 'number' && fresh.length < count;
  if (tooFew) sysDecided.push(`章不够，只分得出 ${fresh.length} 集`);

  // 规格 17.8 第 2 条：new / redo 时，新方案里的集按章节重叠最多对上旧的集，沿用旧 id（锁定的集本来就不动）
  const oldFree = mode === 'append' ? [] : (plan0.episodes || []).filter((e) => !e.locked);
  const reuse = matchOldIds(fresh, oldFree);
  const reusedIds = new Set(reuse.values());

  let added = 0; let total = 0; let madeIds = [];
  await store.patchPlan(pid, (d) => {
    d.episodes = Array.isArray(d.episodes) ? d.episodes : [];
    let nextId = Number(d.nextId) || 1;
    for (const e of d.episodes) { const m = /^e(\d+)$/.exec(e.id || ''); if (m) nextId = Math.max(nextId, Number(m[1]) + 1); }
    const lockedNow = new Set(d.episodes.filter((e) => e.locked).map((e) => e.id));
    const made = fresh.map((f, i) => {
      const { win, k, prog, engine, ...fields } = f;
      const old = reuse.get(i);
      const id = old && !lockedNow.has(old) ? old : `e${pad3(nextId++)}`;
      return { id, no: 0, ...fields, targetSec: episodeSec, locked: false, link: { state: 'unknown', note: '' }, planHash: '', engine };
    });
    if (mode === 'append') {
      d.episodes.push(...made);
    } else {
      // 锁定的集留在原来的章节位置
      const keep = d.episodes.filter((e) => e.locked);
      const pos = (e) => firstOrder(e);
      d.episodes = [...keep, ...made].sort((x, y) => pos(x) - pos(y));
    }
    d.nextId = nextId;
    const coveredLast = made.length ? made[made.length - 1].chapters.slice(-1)[0] : range[range.length - 1].id;
    d.params = {
      from: mode === 'append' ? (d.params?.from || range[0].id) : range[0].id,
      to: mode === 'append' ? coveredLast : range[range.length - 1].id,
      episodeSec, count, requirements: str(p.requirements),
    };
    const dec = mode === 'append' ? [...sysDecided, ...strArr(d.decided), ...newDecided] : [...sysDecided, ...newDecided];
    // 规格 19.3 第 10 条 + 20.3 第 3 条：有了「只分得出 N 集」，别的真说总集数的句子去掉，免得自相矛盾
    d.decided = cleanDecided(uniq(tooFew ? dec.filter((x) => sysDecided.includes(x) || !saysTotalCount(x, count)) : dec));
    d.skipped = mode === 'append' ? uniq([...(d.skipped || []), ...skippedIds]) : uniq(skippedIds);
    added = made.length;
    total = d.episodes.length;
    madeIds = made.map((e) => e.id);
  }, { keepPrev: mode !== 'append' });

  // 规格 17.6 第 4 条：同一次调用里一起设计出来的上一集「钩」和下一集「接」，接缝直接算接上了；
  // 窗口之间、程序拆或并出来的集，才标「还没检查」；程序拆出来的后一集（接先空着）标成要看一眼。
  const meta = new Map(fresh.map((f, i) => [madeIds[i], f]));
  await store.patchPlan(pid, (d) => {
    let touched = false;
    (d.episodes || []).forEach((e, i) => {
      if (i === 0) return;
      const me = meta.get(e.id);
      if (!me) return;
      const prev = d.episodes[i - 1];
      const pm = meta.get(prev.id);
      // 写进去以后又被人改过的不管（接、钩还是这次写的那样才算）
      if (str(e.pickup) !== str(me.pickup) || (pm && str(prev.hook) !== str(pm.hook))) return;
      if (me.prog === 'split' && !str(e.pickup)) {
        e.link = { state: 'warn', note: '这一集是程序拆出来的，开头还没写「接」，补一句接住上一集的钩子。' };
        touched = true;
        return;
      }
      const sameCall = pm && pm.win === me.win && pm.k + 1 === me.k && !pm.prog && !me.prog && str(e.pickup);
      if (sameCall && e.link?.state !== 'ok') { e.link = { state: 'ok', note: '' }; touched = true; }
    });
    if (!touched) return false;
  });

  // 对不上新方案的旧剧本：不删，留在盘上（换回上一版方案就又能看到），在结果里列出来
  const unmatched = [];
  for (const o of oldFree) {
    if (reusedIds.has(o.id)) continue;
    let has = false;
    try { has = !!(await store.getScript(pid, o.id)); } catch { has = true; }
    if (has) unmatched.push({ episodeId: o.id, no: o.no ?? null, title: o.title || '' });
  }
  tools.log(`分集：新出 ${added} 集，共 ${total} 集，沿用旧集 ${reuse.size} 个，对不上的旧剧本 ${unmatched.length} 集`);
  return { added, total, reused: reuse.size, unmatched };
}

// 「我替你定的几件事」里真的在说总集数的句子（规格 20.3 第 3 条，改 19.3 第 10 条）：
// 有「章」字的不算（「第 3 章内容多，拆成两集」）；开头就是「N 集」的、有「一共、总共、合计、共计、全剧、全书、整部、总集数」
// 后面跟着「N 集」的、或者「分成 / 分为 / 拆成 / 定为 / 编成 / 做成 + N 集」里的 N 等于编剧要的集数 count 的，才算
const NUM = '[0-9０-９零〇一二三四五六七八九十百两]+';
const TOTAL_RE = new RegExp(String.raw`(一共|总共|合计|共计|全剧|全书|整部|总集数)[^，。；,;！？!?]{0,6}?${NUM}\s*集`);
const LEAD_RE = new RegExp(String.raw`^\s*${NUM}\s*集(?:[，。；,;！？!?\s]|$)`); // 「20 集，每集两分钟」；「一集只讲一件事」不算
const SPLIT_RE = new RegExp(String.raw`(?:分成|分为|拆成|定为|编成|做成)\s*(${NUM})\s*集`, 'g');
// 「20」「２０」「二十」「两」「一百二十」→ 数；认不出的给 NaN
export function cnNumber(s) {
  const t = String(s ?? '').replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  if (/^\d+$/.test(t)) return Number(t);
  const D = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  let total = 0; let cur = 0;
  for (const ch of t) {
    if (ch in D) cur = D[ch];
    else if (ch === '十') { total += (cur || 1) * 10; cur = 0; }
    else if (ch === '百') { total += (cur || 1) * 100; cur = 0; }
    else return NaN;
  }
  return total + cur;
}
export function saysTotalCount(s, count) {
  const t = String(s ?? '');
  if (t.includes('章')) return false;
  if (LEAD_RE.test(t) || TOTAL_RE.test(t)) return true;
  const want = Number(count);
  if (!Number.isFinite(want)) return false;
  for (const m of t.matchAll(SPLIT_RE)) if (cnNumber(m[1]) === want) return true;
  return false;
}

function strArr(v) {
  return (Array.isArray(v) ? v : []).map((x) => String(x ?? '').trim()).filter(Boolean);
}

// ---------- planOne ----------
export async function runPlanOne(job, tools) {
  const { store } = tools;
  const p = job.params || {};
  const mats = await loadMaterials(store, job.pid);
  const eps = mats.plan.episodes || [];
  const i = eps.findIndex((e) => e.id === p.episodeId);
  if (i < 0) throw oops('找不到这一集，可能刚被删掉了。刷新一下。');
  const ep0 = eps[i];
  if (ep0.locked) throw oops('这一集锁着，先解锁');
  tools.progress(0, 1, `正在重出第 ${ep0.no} 集`);
  const chapters = (ep0.chapters || []).filter((id) => mats.maps.byId.has(id)).map((id) => ({
    no: mats.maps.idToNo.get(id), title: mats.maps.byId.get(id).title, brief: cardBrief(mats.cards.get(id)),
  }));
  const prev = i > 0 ? { no: eps[i - 1].no, title: eps[i - 1].title, hook: eps[i - 1].hook, hookType: eps[i - 1].hookType } : null;
  const prevPrevHookType = i > 1 ? str(eps[i - 2].hookType) : '';
  const next = eps[i + 1] ? { no: eps[i + 1].no, title: eps[i + 1].title, pickup: eps[i + 1].pickup, core: eps[i + 1].core } : null;
  const input = {
    no: ep0.no, instruction: str(p.instruction), logline: str(mats.bible.logline), synopsis: clip(stripMeta(str(mats.bible.synopsis)), 1200), prevPrevHookType,
    episode: { title: ep0.title, pickup: ep0.pickup, core: ep0.core, hook: ep0.hook, hookType: ep0.hookType, people: ep0.people || [], places: ep0.places || [], notes: ep0.notes || [] },
    chapters, prev, next, names: mainPeople(mats.bible).map((x) => x.name), episodeSec: Number(ep0.targetSec) || mats.settings.episodeSec,
  };
  await tools.checkPaused();
  const eng0 = await engineNow(tools);
  const out = await tools.runAI({ spec: planOneSpec, input, what: `第${ep0.no}集` });
  const engine = usedEngine(out, eng0); // 规格 19.3 第 3 条：重出的这一集记这次调用实际用的引擎
  const f = cleanEpisodeFields(out.json || {}, mats.names);
  if (i === 0) f.pickup = '';
  if (!f.people.length) f.people = ep0.people || [];
  if (!f.places.length) f.places = ep0.places || [];
  let before = null;
  await store.patchPlan(job.pid, (d) => {
    const ep = (d.episodes || []).find((e) => e.id === p.episodeId);
    if (!ep) throw oops('找不到这一集，可能刚被删掉了。刷新一下。');
    if (ep.locked) throw oops('这一集锁着，先解锁');
    before = clone(ep);
    Object.assign(ep, { title: f.title, pickup: f.pickup, core: f.core || ep.core, hook: f.hook || ep.hook, hookType: f.hookType, people: f.people, places: f.places, notes: f.notes, engine });
  });
  tools.progress(1, 1, '重出好了');
  return { episodeId: p.episodeId, before, engine };
}

export function register(jobs) {
  jobs.register('plan', runPlan);
  jobs.register('planOne', runPlanOne);
}

export default { register };

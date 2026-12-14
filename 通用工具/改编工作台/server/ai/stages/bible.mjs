// 任务：bible —— 用已有的章节卡整理故事档案（规格 6.4 bible、11.2、15 节第 6、9 条）
// 4 步：正在整理人物 → 正在写分段大纲 → 正在写故事大纲 → 正在核对名字像的人；最后一次 store.patchBible。
// read 任务读完也调这里的 buildBible（进度停在章数上，只换说明）。
//
// 人物：程序从各章 people 汇总候选（readlib.aggregatePeople）；出场 ≥3 章的按出场多少排，最多给前 40 个写小传
// （每批 ≤10 人，材料带编号，AI 只引用编号，程序换成章 id）；其余出场 ≥2 章的只建名片（配角）；出场 1 章的不进档案。
// 编剧删掉的人（bible.removed 里的名字或别名）一律不建、不并进别人。edited / locked 的人物和字段不重写，只追加 timeline。
// 日志只写数量，不写小说内容。

import path from 'node:path';
import peopleSpec from '../prompts/people.mjs';
import arcsSpec from '../prompts/arcs.mjs';
import bookSpec from '../prompts/book.mjs';
import mergeSpec from '../prompts/merge.mjs';
import {
  aggregatePeople, buildMaterials, arcSegments, mergeCandidates, pairKey, runPool, clip, uniq, str, len,
  isGeneric, stripMeta, chapterPrint, printTooFar, poolRounds, bibleCallPlan, SEC_STEP_CALL, BIBLE_BASE_SEC, BIBLE_PER_CHAPTER_SEC,
} from '../readlib.mjs';

export const STEPS = ['正在整理人物', '正在写分段大纲', '正在写故事大纲', '正在核对名字像的人'];
export const MAX_BIO = 40; // 最多给前 40 个人写小传
export const BIO_BATCH = 10; // 每批 ≤10 人
export const MATERIAL_LIMIT = 2500; // 每人材料上限（字）
export const MERGE_BATCH = 20; // 每次最多 20 对
export const MERGE_MAX = 40; // 一次整理最多核对 40 对
export const ARC_CALL_LIMIT = 12000; // 分段大纲每次调用的材料上限（字）
function tierByRank(k) {
  return k === 1 ? '主角' : k <= 4 ? '重要配角' : '配角';
}
const TEXT_FIELDS = ['tier', 'identity', 'want', 'traits', 'voice', 'look', 'relations', 'samples'];

export const BIBLE_VOID_MESSAGE = '章节换过切法了，这次整理不算。先重新通读。';

export function oops(message) {
  return Object.assign(new Error(message), { userMessage: message });
}

// ---------- 设置（12-14 起只剩测试用的假引擎认 engine: mock；一轮几份看 tools.caps） ----------
export async function getSettings(tools) {
  try {
    if (typeof tools?.settings?.get === 'function') return (await tools.settings.get()) || {};
    if (tools?.settings && typeof tools.settings === 'object') return tools.settings;
  } catch {}
  try {
    const dir = tools?.store?.dataDir;
    if (dir && typeof tools.store.readJson === 'function') return (await tools.store.readJson(path.join(dir, 'settings.json'), {})) || {};
  } catch {}
  return {};
}

// 这几种错误重试也没用，整个任务停下来报给编剧：没接上本机服务、和它断开了、交出去的这一轮没做成或被停了（12-14，engine.mjs）
export const FATAL = new Set(['noLink', 'link', 'round']);
export const isAbort = (e, tools) => tools?.signal?.aborted || e?.code === 'aborted';
export const isFatal = (e) => FATAL.has(e?.code);

// 调一次 AI；失败重试 1 次；还不行返回 null（中止和「整个用不了」的错误直接抛）。what：这一份是哪一样（对话名、任务书的小标题用）
export async function callOnce(tools, spec, input, what = '') {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await tools.runAI({ spec, input, what });
      return r.json;
    } catch (e) {
      if (isAbort(e, tools) || isFatal(e)) throw e;
      tools.log?.(`调用没成功 ${spec.name} 第 ${attempt + 1} 次 ${e?.code || e?.name || ''}${e?.validation ? ' 格式不对' : ''}`);
      if (e?.validation) break; // 引擎已经带着原因重试过了，不再叠一层（规格 17.9 第 1 条）
    }
  }
  return null;
}

// 人物在档案里的那一条（按名字、别名、并过的名字找）
export function findChar(list, names) {
  const want = new Set(names.map(str).filter(Boolean));
  return (list || []).find((c) => want.has(c.name) || (c.aliases || []).some((a) => want.has(a)) || (c.mergedFrom || []).some((a) => want.has(a)));
}
const fieldLocked = (c, f) => c.locked === true || c.edited === true || (c.edited && typeof c.edited === 'object' && c.edited[f] === true);

// 档案里已经是同一个人的几个候选（编剧或 AI 并过的，记在 aliases / mergedFrom 里）先并成一个，
// 免得被并掉的那个名字又单独算一遍、把出场数盖成它自己的
export function foldIntoExisting(cands, characters, byOrder = () => 0) {
  const byChar = new Map();
  const out = [];
  for (const p of cands) {
    const ex = findChar(characters, [p.name, ...p.aliases]);
    if (!ex) {
      out.push(p);
      continue;
    }
    const g = byChar.get(ex);
    if (!g) {
      const q = { ...p, aliases: [...p.aliases], keys: [...p.keys], refs: [...p.refs] };
      byChar.set(ex, q);
      out.push(q);
      continue;
    }
    // 正式名字：和档案里那个人一样的优先
    const keepName = g.name === ex.name ? g.name : p.name === ex.name ? p.name : g.name;
    g.aliases = uniq([...g.aliases, ...p.aliases, g.name, p.name]).filter((a) => a !== keepName);
    g.keys = uniq([...g.keys, ...p.keys]);
    g.refs = uniq([...g.refs, ...p.refs]).sort(byOrder);
    g.name = keepName;
    g.count = g.refs.length;
  }
  return out.sort((a, b) => b.count - a.count || byOrder(a.refs[0], b.refs[0]));
}

// ---------- 说过的话 ----------
// 多存几句、前后均匀地挑（写剧本时只给出处不晚于这一集的，前面几集也要有得挑），按章的先后
export const SAMPLE_KEEP = 4;
export function pickSamples(list, n = SAMPLE_KEEP) {
  const a = list || [];
  if (a.length <= n) return a;
  const out = [];
  for (let i = 0; i < n; i++) out.push(a[Math.round((i * (a.length - 1)) / (n - 1))]);
  return [...new Set(out)];
}
const lineOf = (x) => (typeof x === 'string' ? x : str(x?.line));
export function mergeSamples(a, b) {
  const out = [];
  const seen = new Set();
  for (const x of [...(a || []), ...(b || [])]) {
    const l = lineOf(x);
    if (!l || seen.has(l)) continue;
    seen.add(l);
    out.push(x);
  }
  return out;
}
// 旧的纯字符串 → { line, from }（在卡的原话里找同一句；找不到就原样留着）
export function upgradeSamples(samples, cards) {
  return (samples || []).map((x) => {
    if (typeof x !== 'string') return x;
    for (const c of cards || []) if ((c.lines || []).some((l) => str(l.line) === str(x) || clip(l.line, 40) === str(x))) return { line: x, from: c.chapterId };
    return x;
  });
}

// ---------- 主流程 ----------
// print0：开工时的章节表指纹（通读任务传进来；单独整理档案时用这里读到的）；voidMessage：换了切法时报的话（规格 18.2 第 7 条）
export async function buildBible(job, tools, { done = null, total = null, print0 = null, voidMessage = BIBLE_VOID_MESSAGE } = {}) {
  const { store } = tools;
  const pid = job.pid;
  // 估时（规格 17.7 第 1 条）：四步一步接一步；每步要几「轮」（一步里的几次可以同时跑）× 每次多久。
  // 每次多久先按 45 秒，做完一步以后换成这次实测的平均数。
  const rounds = [1, 1, 1, 1];
  const per = { sum: 0, n: 0 };
  let stepAt = Date.now();
  let stepNow = -1;
  let perDefault = SEC_STEP_CALL; // 演示模式按 2 秒（拿到设置以后改）
  const perSec = () => (per.n ? per.sum / per.n : perDefault);
  const etaFrom = (k) => rounds.slice(k).reduce((a, b) => a + b, 0) * perSec();
  const say = (k) => {
    if (k !== stepNow) {
      // 上一步做完了：记下它一轮用了多久
      if (stepNow >= 0 && rounds[stepNow] > 0) {
        per.sum += (Date.now() - stepAt) / 1000 / rounds[stepNow];
        per.n++;
      }
      stepNow = k;
      stepAt = Date.now();
    }
    const etaSec = etaFrom(k);
    if (done != null) tools.progress({ done, total, note: STEPS[k], etaSec });
    else tools.progress({ done: k, total: STEPS.length, note: STEPS[k], etaSec });
  };

  const chData = await store.getChapters(pid);
  const print = print0 || chapterPrint(chData.chapters);
  // 章节表换过切法了：这次整理不算，档案不动
  const changedTooMuch = async () => printTooFar(print, chapterPrint((await store.getChapters(pid)).chapters));
  const voided = () => Object.assign(oops(voidMessage), { voided: true });
  if (print0 && printTooFar(print0, chapterPrint(chData.chapters))) throw voided();
  const byId = new Map((chData.chapters || []).map((c) => [c.id, c]));
  const order = new Map((chData.chapters || []).map((c, i) => [c.id, i]));
  const visible = (chData.chapters || []).filter((c) => !c.hidden);
  const allCards = (await store.listCards(pid)).filter((c) => byId.has(c.chapterId) && !byId.get(c.chapterId).hidden);
  if (!allCards.length) throw oops('还没有读过的章，先通读几章再整理档案');
  // 「上架感言」「请假条」这类不是故事的章（kind 其他）：卡照样留着，但不拿来整理人物、大纲和设定（I1 联调加的；plan 也是这样跳过的）
  const storyCards = allCards.filter((c) => byId.get(c.chapterId).kind !== '其他');
  const cards = storyCards.length ? storyCards : allCards;
  const byOrder = (a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9);
  const settings0 = await getSettings(tools);
  const conc = Math.max(1, Number(tools.caps?.other) || 4); // 一轮同时问几份：照「AI 用」那一档
  if (settings0?.engine === 'mock') perDefault = 2;
  const bible0 = await store.getBible(pid);
  const removed0 = new Set((bible0.removed || []).map(str));
  const partial = allCards.length < visible.length ? { read: allCards.length, total: visible.length } : null;
  {
    const est = bibleCallPlan(cards.length);
    rounds[0] = poolRounds(est.peopleBatches, { conc });
    rounds[1] = poolRounds(est.arcCalls, { conc });
    // 估时照字数算（规格 18.2 第 6 条）：整理档案 min(原来的算法, 20 + 每章 3 秒)——每步先按这个摊下来的秒数算
    if (settings0?.engine !== 'mock') {
      const all = rounds.reduce((a, b) => a + b, 0);
      perDefault = Math.min(SEC_STEP_CALL, (BIBLE_BASE_SEC + BIBLE_PER_CHAPTER_SEC * cards.length) / Math.max(1, all));
    }
  }

  // ① 人物
  say(0);
  await tools.checkPaused();
  if (await changedTooMuch()) throw voided();
  const cands = foldIntoExisting(aggregatePeople(cards, { removed: [...removed0] }), bible0.characters || [], byOrder).filter((p) => p.count >= 2);
  const rankOf = new Map(cands.map((p, i) => [p.name, i + 1]));
  const coOf = (p) => {
    const mine = new Set(p.refs);
    return cands.filter((q) => q !== p).map((q) => ({ q, n: q.refs.filter((r) => mine.has(r)).length })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 3).map((x) => x.q.name);
  };
  // 说过的话连出处一起存：{ line, from }（from = 章 id，规格 17.5 第 1 条），按章的先后
  const linesOf = (p) => {
    const names = new Set([p.name, ...p.keys, ...p.aliases]);
    const out = [];
    const seen = new Set();
    for (const c of cards) {
      if (!p.refs.includes(c.chapterId)) continue;
      for (const l of c.lines || []) {
        if (!names.has(l.who) || len(l.line) < 4) continue;
        const line = clip(l.line, 40);
        if (seen.has(line)) continue;
        seen.add(line);
        out.push({ line, from: c.chapterId });
      }
    }
    return pickSamples(out);
  };
  const bioWanted = cands.filter((p) => p.count >= 3).slice(0, MAX_BIO);
  const need = bioWanted.filter((p) => {
    const ex = findChar(bible0.characters, [p.name, ...p.aliases]);
    if (!ex) return true;
    if (ex.locked === true || ex.edited === true) return false; // 人改过/锁着的不重写
    const hasBio = !!(ex.identity || ex.voice || ex.traits || (ex.timeline || []).length);
    return !(hasBio && Number(ex.chapterCount) === p.count); // 没有新材料就不重写
  });
  const needSet = new Set(need.map((p) => p.name));

  // 把 need 分批，每批 ≤10 人，材料编号每批从 #1 起
  const batches = [];
  for (let i = 0; i < need.length; i += BIO_BATCH) batches.push(need.slice(i, i + BIO_BATCH));
  rounds[0] = poolRounds(batches.length, { conc });
  if (!(bible0.edited?.logline && bible0.edited?.synopsis)) rounds[2] = 1;
  else rounds[2] = 0;
  say(0);
  const bios = new Map(); // name → 小传（已经换成章 id）
  await runPool(batches, { conc, before: () => tools.checkPaused() }, async (batch, k) => {
    let next = 1;
    const keyMap = new Map();
    const people = batch.map((p) => {
      const m = buildMaterials(p, cards, { limit: MATERIAL_LIMIT, next });
      next = m.next;
      for (const it of m.items) keyMap.set(it.key, it.chapterId);
      return { name: p.name, aliases: p.aliases, chapterCount: p.count, rank: rankOf.get(p.name), others: coOf(p), materials: m.items.map((it) => ({ key: it.key, text: it.text })) };
    });
    const json = await callOnce(tools, peopleSpec, { people, partial }, `人物·${k + 1}`);
    if (!json) return;
    for (const r of json.people || []) {
      const p = batch.find((x) => x.name === r?.name);
      if (!p) continue;
      bios.set(p.name, toBio(r, p, keyMap));
    }
  });

  function resolveName(n) {
    const s = str(n);
    if (!s) return '';
    const hit = cands.find((p) => p.name === s || p.aliases.includes(s) || p.keys.includes(s));
    if (hit) return hit.name;
    // 泛称（「阿婆」）：只有一个人的名字是以它结尾的，就是他（「陈阿婆」）
    if (isGeneric(s)) {
      const ends = cands.filter((p) => p.name !== s && p.name.endsWith(s));
      if (ends.length === 1) return ends[0].name;
    }
    return s;
  }
  function toBio(r, p, keyMap) {
    const ch = (ref) => keyMap.get(str(ref).replace(/^(?!#)/, '#')) || '';
    const timeline = (Array.isArray(r.timeline) ? r.timeline : [])
      .map((t) => ({ from: ch(t?.ref), what: clip(t?.what, 30) })) // 时间线不过 stripMeta（规格 18.5 第 2 条）
      .filter((t) => t.from && t.what)
      .sort((a, b) => byOrder(a.from, b.from));
    const relations = [];
    for (const x of Array.isArray(r.relations) ? r.relations : []) {
      const w = resolveName(x?.with);
      if (!w || w === p.name || removed0.has(w) || !str(x?.what) || relations.some((y) => y.with === w)) continue;
      relations.push({ with: clip(w, 12), what: clip(x.what, 20), from: ch(x?.ref) });
      if (relations.length >= 5) break;
    }
    const refs = uniq([p.refs[0], ...(Array.isArray(r.refs) ? r.refs : []).map(ch), ...timeline.map((t) => t.from)]).sort(byOrder);
    return {
      tier: ['主角', '重要配角', '配角'].includes(r.tier) ? r.tier : tierByRank(rankOf.get(p.name)),
      // 人物的各项不过 stripMeta（规格 18.5 第 2 条：「资料员」「装修材料」这类正经内容会被整条切空）
      identity: clip(r.identity, 40),
      want: clip(r.want, 40),
      traits: clip(r.traits, 40),
      voice: clip(r.voice, 60),
      look: clip(r.look, 40),
      timeline,
      relations,
      refs,
    };
  }

  // 每个候选人物要写进档案的样子：mode = bio（AI 重写了小传）| stats（只更新出场、追加时间线）| card（只建名片）
  const gens = cands.map((p) => {
    const base = {
      name: p.name,
      aliases: p.aliases,
      firstChapter: p.refs[0],
      chapterCount: p.count,
      samples: linesOf(p),
    };
    const bio = bios.get(p.name);
    if (bio) return { mode: 'bio', ...base, ...bio };
    if (needSet.has(p.name) || bioWanted.includes(p)) return { mode: 'stats', ...base, tier: tierByRank(rankOf.get(p.name)), timeline: [], refs: [p.refs[0]] };
    return { mode: 'card', ...base, tier: '配角', timeline: [], refs: [p.refs[0]] };
  });

  // ② 分段大纲
  say(1);
  await tools.checkPaused();
  if (await changedTooMuch()) throw voided();
  const segs = arcSegments(cards, byId);
  const cardById = new Map(cards.map((c) => [c.chapterId, c]));
  const oldArcs = bible0.arcs || [];
  const arcsOut = []; // { from, to, title, summary, conflict, end, reuse? }
  const todoSegs = [];
  segs.forEach((s, i) => {
    const from = s.chapterIds[0];
    const to = s.chapterIds[s.chapterIds.length - 1];
    const old = oldArcs.find((a) => a.from === from && a.to === to);
    const slot = { from, to, seg: s, idx: i + 1, old };
    arcsOut.push(slot);
    if (old && (old.edited || str(old.summary))) slot.keep = true; // 人改过的不动；没变的段不重写
    else todoSegs.push(slot);
  });
  const segInput = (slot) => ({
    idx: slot.idx,
    label: slot.seg.vol ? `${slot.seg.vol}${slot.seg.parts > 1 ? ` · 第 ${slot.seg.part} 部分` : ''}` : '',
    chapters: slot.seg.chapterIds.map((id, k) => {
      const c = cardById.get(id);
      return { k: k + 1, title: byId.get(id)?.title || '', oneLine: c?.oneLine || '', summary: c?.summary || '', hook: c?.hook || '' };
    }),
  });
  const arcCalls = [];
  let cur = [];
  let curLen = 0;
  for (const slot of todoSegs) {
    const si = segInput(slot);
    const l = si.chapters.reduce((n, c) => n + len(c.oneLine) + len(c.summary) + len(c.hook) + len(c.title) + 20, 0);
    if (cur.length && (curLen + l > ARC_CALL_LIMIT || cur.length >= 6)) {
      arcCalls.push(cur);
      cur = [];
      curLen = 0;
    }
    cur.push({ slot, si });
    curLen += l;
  }
  if (cur.length) arcCalls.push(cur);
  rounds[1] = poolRounds(arcCalls.length, { conc });
  say(1);
  await runPool(arcCalls, { conc, before: () => tools.checkPaused() }, async (call, k) => {
    const json = await callOnce(tools, arcsSpec, { segments: call.map((x) => x.si) }, `分段大纲·${k + 1}`);
    for (const x of call) {
      const r = (json?.arcs || []).find((a) => Number(a?.idx) === x.slot.idx);
      if (r) {
        x.slot.title = clip(stripMeta(r.title), 12);
        x.slot.summary = clip(stripMeta(r.summary), 150);
        x.slot.conflict = clip(stripMeta(r.conflict), 40);
        // 这一段结束时的局面（规格 18.5 第 7 条）：没给就留空，不因为缺它整段作废
        x.slot.end = typeof r.end === 'string' ? clip(stripMeta(r.end), 40) : '';
      } else {
        // 没写出来：用章节卡拼一个（都是卡里的话，不编），编剧可以再整理一次
        x.slot.title = clip(x.si.label || x.si.chapters[0]?.title || '', 12);
        x.slot.summary = clip(x.si.chapters.map((c) => c.oneLine).filter(Boolean).join('；'), 150);
        x.slot.conflict = clip([...x.si.chapters].reverse().find((c) => c.hook)?.hook || '', 40);
        x.slot.end = '';
      }
    }
  });

  // ③ 一句话梗概 + 故事大纲
  say(2);
  await tools.checkPaused();
  if (await changedTooMuch()) throw voided();
  let book = null;
  const ed0 = bible0.edited || {};
  if (!(ed0.logline && ed0.synopsis)) {
    const arcList = arcsOut.map((s) => (s.keep ? { title: s.old.title, summary: s.old.summary, conflict: s.old.conflict } : { title: s.title, summary: s.summary, conflict: s.conflict }));
    const top = cands.slice(0, 8).map((p) => {
      const b = bios.get(p.name) || findChar(bible0.characters, [p.name, ...p.aliases]) || {};
      return { name: p.name, tier: b.tier || tierByRank(rankOf.get(p.name)), identity: b.identity || '', want: b.want || '' };
    });
    const json = await callOnce(tools, bookSpec, { arcs: arcList, people: top, partial }, '故事大纲');
    // 末尾「材料到此为止」这类说明切掉（规格 17.4 第 7 条）
    if (json) book = { logline: clip(stripMeta(json.logline), 40), synopsis: clip(stripMeta(json.synopsis), 800) };
  }

  // ④ 名字像的人
  say(3);
  await tools.checkPaused();
  if (await changedTooMuch()) throw voided();
  const idName = new Map((bible0.characters || []).map((c) => [c.id, c.name]));
  const asked = new Set((bible0.mergeAsks || []).map((m) => pairKey(idName.get(m.a) || m.a, idName.get(m.b) || m.b)));
  // 参加比较的：这次的候选人物（档案里人改过名字的，用档案里的名字）
  const people = cands.map((p) => {
    const ex = findChar(bible0.characters, [p.name, ...p.aliases]);
    return { name: ex?.name || p.name, aliases: uniq([...(ex?.aliases || []), ...p.aliases, ...(ex && ex.name !== p.name ? [p.name] : [])]).filter((a) => a !== (ex?.name || p.name)), refs: p.refs, cand: p, ex };
  });
  const pairs = mergeCandidates(people, { asked, removed: [...removed0], limit: MERGE_MAX, order: (id) => order.get(id) ?? 1e9 });
  const verdicts = []; // { a: name, b: name, verdict, reason }
  const mergeCalls = [];
  for (let i = 0; i < pairs.length; i += MERGE_BATCH) mergeCalls.push(pairs.slice(i, i + MERGE_BATCH));
  rounds[3] = poolRounds(mergeCalls.length, { conc });
  say(3);
  const sideOf = (x) => ({
    name: x.name,
    aliases: x.aliases,
    chapterCount: x.refs.length,
    materials: buildMaterials(x.cand, cards, { limit: 360 }).items.slice(0, 5).map((it) => it.text),
  });
  await runPool(mergeCalls, { conc, before: () => tools.checkPaused() }, async (batch, k) => {
    const input = {
      pairs: batch.map((pr, k) => ({
        idx: k + 1,
        why: pr.why,
        together: pr.a.refs.filter((r) => pr.b.refs.includes(r)).length,
        a: sideOf(pr.a),
        b: sideOf(pr.b),
      })),
    };
    const json = await callOnce(tools, mergeSpec, input, `名字像的人·${k + 1}`);
    for (const r of json?.results || []) {
      const pr = batch[Number(r?.idx) - 1];
      if (!pr || !['same', 'different', 'unsure'].includes(r.verdict)) continue;
      verdicts.push({ a: pr.a.name, b: pr.b.name, aRefs: pr.a.refs, bRefs: pr.b.refs, verdict: r.verdict, reason: clip(r.reason || pr.why, 40) });
    }
    // 没答上来的这几对：放进「等编剧点」，免得漏掉
    if (!json) for (const pr of batch) verdicts.push({ a: pr.a.name, b: pr.b.name, aRefs: pr.a.refs, bRefs: pr.b.refs, verdict: 'unsure', reason: clip(pr.why, 40) });
  });

  // 设定：各章 lore 汇总（程序做，不调 AI）
  const loreAgg = new Map();
  for (const c of cards) {
    for (const l of c.lore || []) {
      if (!l?.name) continue;
      const ex = loreAgg.get(l.name);
      if (ex) {
        ex.n++;
        if (!ex.desc && l.desc) ex.desc = l.desc;
      } else loreAgg.set(l.name, { name: l.name, kind: l.kind || '其他', desc: l.desc || '', firstChapter: c.chapterId, n: 1 });
    }
  }
  const loreList = [...loreAgg.values()].sort((a, b) => b.n - a.n).slice(0, 150).sort((a, b) => byOrder(a.firstChapter, b.firstChapter));

  // ---------- 写进档案：在 mutator 里对着那一刻最新的档案合并 ----------
  let out = { characters: 0, arcs: 0, asks: 0 };
  const lastCard = [...allCards].sort((a, b) => byOrder(a.chapterId, b.chapterId)).at(-1);
  if (await changedTooMuch()) throw voided();
  let voidNow = false;
  await store.patchBible(pid, async (d) => {
    // 在写队列里再对一次：这一刻章节表换了切法就一个字都不写
    if (await changedTooMuch()) {
      voidNow = true;
      return false;
    }
    const rm = new Set((d.removed || []).map(str));
    const gone = (names) => names.some((n) => rm.has(str(n)));
    d.read = { count: allCards.length, lastChapterId: lastCard.chapterId };
    d.edited = { logline: false, synopsis: false, ...(d.edited || {}) };
    if (book) {
      if (!d.edited.logline && book.logline) d.logline = book.logline;
      if (!d.edited.synopsis && book.synopsis) d.synopsis = book.synopsis;
    }

    // 人物
    d.characters = Array.isArray(d.characters) ? d.characters : [];
    for (const g of gens) {
      if (gone([g.name, ...g.aliases])) continue;
      const aliases = g.aliases.filter((a) => !rm.has(a));
      const ex = findChar(d.characters, [g.name, ...aliases]);
      if (!ex) {
        d.characters.push({
          id: store.newId('ch'), name: g.name, aliases, tier: g.tier || '配角',
          identity: g.identity || '', want: g.want || '', traits: g.traits || '', voice: g.voice || '', look: g.look || '',
          firstChapter: g.firstChapter, chapterCount: g.chapterCount,
          timeline: g.timeline || [], relations: g.relations || [], samples: g.samples || [], refs: g.refs || [g.firstChapter],
          edited: false, locked: false, mergedFrom: [],
        });
        continue;
      }
      // 出场数字：程序算的，总是更新
      ex.chapterCount = g.chapterCount;
      if (!ex.firstChapter || byOrder(g.firstChapter, ex.firstChapter) < 0) ex.firstChapter = g.firstChapter;
      ex.refs = uniq([...(ex.refs || []), ...(g.refs || [])]).sort(byOrder);
      if (!fieldLocked(ex, 'aliases')) ex.aliases = uniq([...(ex.aliases || []), ...aliases, ...(g.name !== ex.name ? [g.name] : [])]).filter((a) => a !== ex.name && !rm.has(a));
      const protectedChar = ex.locked === true || ex.edited === true || (ex.edited && typeof ex.edited === 'object' && ex.edited.timeline);
      if (g.mode === 'bio' && !protectedChar) {
        ex.timeline = g.timeline;
      } else {
        // 人改过 / 锁着 / 没新材料：只追加时间线
        ex.timeline = Array.isArray(ex.timeline) ? ex.timeline : [];
        for (const t of g.timeline || []) if (!ex.timeline.some((x) => x.from === t.from && x.what === t.what)) ex.timeline.push(t);
        ex.timeline.sort((a, b) => byOrder(a.from, b.from));
      }
      if (g.mode === 'bio') {
        for (const f of TEXT_FIELDS) if (!fieldLocked(ex, f) && g[f] !== undefined) ex[f] = g[f];
      } else if (!fieldLocked(ex, 'samples') && !(ex.samples || []).length && g.samples.length) {
        ex.samples = g.samples;
      }
      if (!Array.isArray(ex.mergedFrom)) ex.mergedFrom = [];
      if (ex.edited === undefined) ex.edited = false;
      if (ex.locked === undefined) ex.locked = false;
    }

    // 档案里所有人（这次没出场的也算）：旧格式的原话补出处；正式名字是泛称的换名
    for (const ex of d.characters) {
      // 旧数据里只有字符串的原话：在章节卡的原话里找得到同一句就补上出处（找不到的照旧留着，读的一方不用它）
      if (Array.isArray(ex.samples) && ex.samples.some((x) => typeof x === 'string')) ex.samples = upgradeSamples(ex.samples, cards);
      // 正式名字是泛称（「船长」）：换成最长的那个不是泛称的别名（规格 17.5 第 3 条）；人改过名字的不动
      if (isGeneric(ex.name) && !fieldLocked(ex, 'name')) {
        const better = (ex.aliases || []).filter((a) => a && !isGeneric(a) && !rm.has(a)).sort((a, b) => len(b) - len(a))[0];
        if (better && !d.characters.some((o) => o !== ex && o.name === better)) {
          ex.aliases = uniq([...(ex.aliases || []).filter((a) => a !== better), ex.name]);
          ex.name = better;
        }
      }
    }

    // 名字像的人：same 自动并（人改过/锁着的不自动并，改成问编剧）；unsure 进 mergeAsks；different 记下来以后不再问
    d.mergeAsks = Array.isArray(d.mergeAsks) ? d.mergeAsks : [];
    const askedNow = new Set(d.mergeAsks.map((m) => pairKey(d.characters.find((c) => c.id === m.a)?.name || m.a, d.characters.find((c) => c.id === m.b)?.name || m.b)));
    for (const v of verdicts) {
      if (gone([v.a, v.b])) continue;
      const a = findChar(d.characters, [v.a]);
      const b = findChar(d.characters, [v.b]);
      if (!a || !b || a === b) continue;
      if (askedNow.has(pairKey(a.name, b.name))) continue;
      askedNow.add(pairKey(a.name, b.name));
      const auto = v.verdict === 'same' && !a.locked && !b.locked && !a.edited && !b.edited;
      if (auto) {
        const [keep, drop, keepRefs, dropRefs] = (a.chapterCount || 0) >= (b.chapterCount || 0) ? [a, b, v.aRefs, v.bRefs] : [b, a, v.bRefs, v.aRefs];
        mergeInto(keep, drop, uniq([...keepRefs, ...dropRefs]).length);
        d.characters = d.characters.filter((c) => c !== drop);
        // 指向被并掉的人、还没回答的问题：拿掉
        d.mergeAsks = d.mergeAsks.filter((m) => m.state !== 'ask' || (m.a !== drop.id && m.b !== drop.id));
        continue;
      }
      d.mergeAsks.push({ id: store.newId('m'), a: a.id, b: b.id, reason: v.reason, state: v.verdict === 'different' ? 'different' : 'ask' });
    }
    function mergeInto(keep, drop, count) {
      keep.aliases = uniq([...(keep.aliases || []), drop.name, ...(drop.aliases || [])]).filter((n) => n !== keep.name && !rm.has(n));
      keep.mergedFrom = uniq([...(keep.mergedFrom || []), drop.name, ...(drop.mergedFrom || [])]);
      keep.refs = uniq([...(keep.refs || []), ...(drop.refs || [])]).sort(byOrder);
      keep.chapterCount = Math.max(count, keep.chapterCount || 0);
      if (drop.firstChapter && (!keep.firstChapter || byOrder(drop.firstChapter, keep.firstChapter) < 0)) keep.firstChapter = drop.firstChapter;
      keep.timeline = [...(keep.timeline || []), ...(drop.timeline || []).filter((t) => !(keep.timeline || []).some((x) => x.from === t.from && x.what === t.what))].sort((x, y) => byOrder(x.from, y.from));
      keep.relations = [...(keep.relations || []), ...(drop.relations || []).filter((r) => r.with !== keep.name && !(keep.relations || []).some((x) => x.with === r.with))].slice(0, 6);
      keep.samples = mergeSamples(keep.samples, drop.samples).slice(0, SAMPLE_KEEP + 2);
      for (const f of ['identity', 'want', 'traits', 'voice', 'look']) if (!keep[f] && drop[f]) keep[f] = drop[f];
    }

    // 分段大纲：人改过的留着；这次没重写的段用原来的；其余换成新的（id 按起始章沿用）
    const oldByFrom = new Map((d.arcs || []).map((a) => [a.from, a]));
    const keepEdited = (d.arcs || []).filter((a) => a.edited);
    const fresh = [];
    for (const s of arcsOut) {
      if (keepEdited.some((k) => k.from === s.from)) continue;
      const old = oldByFrom.get(s.from);
      if (s.keep && old && old.to === s.to) {
        fresh.push(old);
        continue;
      }
      if (s.keep) continue; // 盘上那一段刚被人删了 / 改了范围：不加回来
      fresh.push({ id: old?.id || store.newId('a'), title: s.title || '', from: s.from, to: s.to, summary: s.summary || '', conflict: s.conflict || '', end: s.end || '', edited: false });
    }
    d.arcs = [...keepEdited, ...fresh].sort((a, b) => byOrder(a.from, b.from));

    // 设定
    d.lore = Array.isArray(d.lore) ? d.lore : [];
    for (const l of loreList) {
      const ex = d.lore.find((x) => x.name === l.name);
      if (ex?.edited) continue;
      if (ex) Object.assign(ex, { kind: l.kind, desc: l.desc || ex.desc, firstChapter: l.firstChapter });
      else d.lore.push({ id: store.newId('l'), name: l.name, kind: l.kind, desc: l.desc, firstChapter: l.firstChapter, edited: false });
    }

    out = { characters: d.characters.length, arcs: d.arcs.length, asks: d.mergeAsks.filter((m) => m.state === 'ask').length };
  });
  if (voidNow) throw voided();
  tools.log?.(`整理档案：人物 ${out.characters}（写小传 ${bios.size}/${need.length}），分段 ${out.arcs}，待确认 ${out.asks}`);
  return out;
}

async function runBible(job, tools) {
  // 第一句说明由 buildBible 报（带估时）
  return buildBible(job, tools);
}

export function register(jobs) {
  jobs.register('bible', runBible);
}

export default { register };


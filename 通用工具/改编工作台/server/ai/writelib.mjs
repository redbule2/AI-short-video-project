// 分集、写剧本、改稿用的纯函数小工具（S1b）。不读写文件，不调 AI。
// 剧本文本的解析和序列化一律用 改编工作台/js/core/scriptfmt.js，这里不另写一套。

import { parseEpisodeText, parseLines, parseLine, countChars, estimateBeatSec, withDefaults, isEndLine, findEndLine, beatHeaderOf, parseSceneLine, isValidName } from '../../js/core/scriptfmt.js';
import { runChecks, innerWordOf } from '../../js/core/checks.js';
import * as readlib from './readlib.mjs';

// ---------- 小工具 ----------
export const chars = (s) => Array.from(String(s ?? ''));
export const clip = (s, n) => { const a = chars(s); return a.length > n ? a.slice(0, n).join('') : a.join(''); };
// 截到 n 字以内，尽量断在标点上
export function clipAt(s, n) {
  const a = chars(String(s ?? '').trim());
  if (a.length <= n) return a.join('');
  const head = a.slice(0, n).join('');
  const k = Math.max(head.lastIndexOf('，'), head.lastIndexOf('。'), head.lastIndexOf('；'), head.lastIndexOf('、'), head.lastIndexOf('？'));
  return k >= n / 3 ? head.slice(0, k) : head;
}
export const norm = (s) => String(s ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
export const uniq = (arr) => [...new Set((arr || []).filter(Boolean))];
export const str = (v) => (v == null ? '' : String(v)).trim();
export const strList = (v, n = Infinity) => (Array.isArray(v) ? v : []).map(str).filter(Boolean).slice(0, n);
export const clone = (x) => (x == null ? x : structuredClone(x));

// 给编剧看的错误（jobs.mjs 认 userMessage）
export function oops(message) {
  return Object.assign(new Error(message), { userMessage: message });
}

export const HOOK_TYPES = ['悬念', '危机', '反转', '身份', '真相', '情感', '新人物', '其他'];
export const NOTE_LEVELS = ['要改', '提醒'];
export const NOTE_KINDS = ['台词', '节奏', '钩子', '格式', '连贯', '拍不了'];

// ---------- 和 readlib 共用的两样（规格 16.2 第 1 条、17.4 第 7 条）：表和认法只放 readlib 一处 ----------
// 泛称：readlib 的泛称表（D2a 维护）
export const isGenericWord = (n) => (typeof readlib.isGeneric === 'function' ? !!readlib.isGeneric(n) : false);
// 切掉末尾「材料到此为止」这类说明性的句子。readlib 还没有 stripMeta 时用这里的同一种认法顶上
const META_RE = /材料|资料|提供的内容|章节卡/;
function stripMetaLocal(text) {
  const s = String(text ?? '').trim();
  if (!s) return s;
  const parts = s.match(/[^。！？!?\n]+[。！？!?]*[」”』"]?|\n+/g) || [s];
  while (parts.length && (META_RE.test(parts[parts.length - 1]) || !parts[parts.length - 1].trim())) parts.pop();
  return parts.join('').trim();
}
export function stripMeta(text) {
  return typeof readlib.stripMeta === 'function' ? String(readlib.stripMeta(String(text ?? '')) ?? '').trim() : stripMetaLocal(text);
}

// ---------- 名字 ----------
// 档案里的名字和别名 → 正式名字
export function nameIndex(bible) {
  const m = new Map();
  for (const c of bible?.characters || []) {
    if (!c?.name) continue;
    m.set(c.name, c.name);
  }
  for (const c of bible?.characters || []) {
    for (const a of c?.aliases || []) if (a && !m.has(a)) m.set(a, c.name);
  }
  return m;
}
export function officialNames(list, idx) {
  return uniq(strList(list).map((n) => idx.get(n) || n));
}

// ---------- 章节 ----------
// 显示章号 ↔ 章 id（只算没隐藏的章）
export function chapterMaps(chapters) {
  const vis = (chapters || []).filter((c) => !c.hidden);
  return {
    vis,
    byId: new Map(vis.map((c) => [c.id, c])),
    order: new Map(vis.map((c, i) => [c.id, i])),
    idToNo: new Map(vis.map((c) => [c.id, c.no])),
    noToId: new Map(vis.map((c) => [c.no, c.id])),
  };
}

// 章数 n 超过 threshold 就分窗，每窗约 size 章（尽量均匀）。返回 [[start, end)]
export function splitWindows(n, { size = 30, threshold = 40 } = {}) {
  if (n <= threshold) return [[0, n]];
  const W = Math.ceil(n / size);
  const out = [];
  for (let w = 0; w < W; w++) out.push([Math.floor((w * n) / W), Math.floor(((w + 1) * n) / W)]);
  return out;
}

// 把 total 集按各窗的章数分下去（每窗至少 1 集）
export function splitCount(total, sizes) {
  const all = sizes.reduce((a, b) => a + b, 0) || 1;
  const out = sizes.map((s) => Math.max(1, Math.round((total * s) / all)));
  let diff = total - out.reduce((a, b) => a + b, 0);
  for (let i = out.length - 1; diff !== 0 && i >= 0; i = i === 0 ? out.length - 1 : i - 1) {
    if (diff > 0) { out[i]++; diff--; } else if (out[i] > 1) { out[i]--; diff++; } else if (out.every((x) => x <= 1)) break;
  }
  return out;
}

// ---------- 分集大纲：校验 / 修补 ----------
// win = { items: [{ n, id }], lockedAfter: Set<n>（这一章后面紧跟着一集锁定的）, count: 'auto'|数字, allowTail, firstEmpty }
// json = { episodes: [{ from, to, title, pickup, core, hook, hookType, people, places, notes }], skipped: [n], decided: [] }
export function validatePlan(json, win) {
  const errs = [];
  const N = win.items.length;
  const eps = Array.isArray(json?.episodes) ? json.episodes : null;
  if (!eps) return ['缺少 episodes 数组'];
  if (!eps.length) return ['一集都没有分出来'];
  const skipped = new Set((Array.isArray(json.skipped) ? json.skipped : []).map(Number));
  for (const k of skipped) if (!Number.isInteger(k) || k < 1 || k > N) errs.push(`skipped 里的序号 ${k} 不在 1–${N} 之间`);
  let prevTo = 0;
  const covered = new Set();
  eps.forEach((e, i) => {
    const a = Number(e?.from); const b = Number(e?.to);
    const tag = `第 ${i + 1} 个分集`;
    if (!Number.isInteger(a) || !Number.isInteger(b)) { errs.push(`${tag}的 from/to 不是整数序号`); return; }
    if (a < 1 || b > N || a > b) { errs.push(`${tag}的章节范围 ${a}–${b} 不合法（序号只有 1–${N}，且 from ≤ to）`); return; }
    if (a <= prevTo) errs.push(`${tag}的范围 ${a}–${b} 和前一集重叠或顺序倒了（前一集到 ${prevTo}）`);
    for (const k of win.lockedAfter || []) if (k >= a && k < b) errs.push(`${tag}的范围 ${a}–${b} 跨过了编剧锁定的那一集（锁定集在 ${k} 号后面），要分在它两边`);
    for (let k = a; k <= b; k++) if (!skipped.has(k)) covered.add(k);
    prevTo = Math.max(prevTo, b);
    if (!str(e.title)) errs.push(`${tag}缺标题`);
    else if (chars(str(e.title)).length > 12) errs.push(`${tag}的标题「${str(e.title)}」超过 12 个字`);
    if (!str(e.core)) errs.push(`${tag}缺「core」`);
    if (!str(e.hook)) errs.push(`${tag}缺「hook」`);
    if (!HOOK_TYPES.includes(str(e.hookType))) errs.push(`${tag}的 hookType 要从清单里选`);
    const needPickup = !(i === 0 && win.firstEmpty);
    if (needPickup && !str(e.pickup)) errs.push(`${tag}缺「pickup」（要回应上一集的钩子）`);
  });
  // 钩子类型连着 3 集一样
  for (let i = 2; i < eps.length; i++) {
    const t = str(eps[i]?.hookType);
    if (t && t === str(eps[i - 1]?.hookType) && t === str(eps[i - 2]?.hookType)) errs.push(`第 ${i - 1}–${i + 1} 个分集的 hookType 连着 3 集都是「${t}」，换一换`);
  }
  // 每一章要么进了某一集，要么进了 skipped
  const miss = [];
  let lastCovered = 0;
  for (let k = 1; k <= N; k++) if (covered.has(k) || skipped.has(k)) lastCovered = k;
  for (let k = 1; k <= N; k++) {
    if (covered.has(k) || skipped.has(k)) continue;
    if (win.allowTail && k > lastCovered) continue; // 只分前面一部分（接着往下分 N 集）时，后面没分到的章留给下次
    miss.push(k);
  }
  if (miss.length) errs.push(`这些序号既没进任何一集，也没进 skipped：${miss.join('、')}`);
  if (typeof win.count === 'number' && eps.length !== win.count) errs.push(`要正好 ${win.count} 集，现在是 ${eps.length} 集`);
  if (Array.isArray(json.decided) && json.decided.length > 5) errs.push('decided 最多 5 条');
  return errs;
}

// 重试用完还差一点：程序自己补。返回 { episodes: [{ chapters: [id], ...字段 }], skipped: [id], decided: [] }
// 程序拆、并出来的集带 prog（'split' / 'splitA' / 'merge'），stage 用它判断接缝要不要标「还没检查」，写盘前去掉。
// cards：Map<章 id, 章节卡>（拆集时用章节卡的悬念和一句话）
export function repairPlan(json, win, { names, cards } = {}) {
  const N = win.items.length;
  const idOf = (k) => win.items[k - 1]?.id;
  const skipped = new Set((Array.isArray(json?.skipped) ? json.skipped : []).map(Number).filter((k) => Number.isInteger(k) && k >= 1 && k <= N));
  // ① 合法的范围，按 from 排序，去掉重叠（后一集从前一集结束处往后挪）
  let eps = (Array.isArray(json?.episodes) ? json.episodes : [])
    .map((e) => ({ e, a: Math.max(1, Math.round(Number(e?.from))), b: Math.min(N, Math.round(Number(e?.to))) }))
    .filter((x) => Number.isFinite(x.a) && Number.isFinite(x.b) && x.a <= x.b)
    .sort((x, y) => x.a - y.a);
  const out = [];
  let prevTo = 0;
  for (const x of eps) {
    const a = Math.max(x.a, prevTo + 1);
    if (a > x.b) continue;
    // 跨过锁定集的：在锁定集前面截断
    let b = x.b;
    for (const k of [...(win.lockedAfter || [])].sort((p, q) => p - q)) if (k >= a && k < b) { b = k; break; }
    out.push({ e: x.e, a, b });
    prevTo = b;
  }
  // ② 每集的章 = 范围内没进 skipped 的章；一章都没有的集丢掉
  let episodes = out.map(({ e, a, b }) => {
    const ids = [];
    for (let k = a; k <= b; k++) if (!skipped.has(k)) ids.push(idOf(k));
    return { range: [a, b], chapters: ids.filter(Boolean), ...cleanEpisodeFields(e, names) };
  }).filter((e) => e.chapters.length);
  // ③ 没着落的章归到 skipped（只分前面一部分时，最后一集后面的章留给下次）
  const covered = new Set();
  for (const e of episodes) for (let k = e.range[0]; k <= e.range[1]; k++) covered.add(k);
  const lastCovered = Math.max(0, ...episodes.map((e) => e.range[1]), ...[...skipped]);
  for (let k = 1; k <= N; k++) {
    if (covered.has(k) || skipped.has(k)) continue;
    if (win.allowTail && k > lastCovered) continue;
    skipped.add(k);
  }
  // ④ 数量是数字：多了把章最少的相邻两集并起来，少了把章最多的一集拆开
  if (typeof win.count === 'number' && episodes.length) {
    while (episodes.length > win.count && episodes.length > 1) {
      let best = 0; let bestN = Infinity;
      for (let i = 0; i + 1 < episodes.length; i++) {
        const lockedBetween = [...(win.lockedAfter || [])].some((k) => k >= episodes[i].range[1] && k < episodes[i + 1].range[0]);
        if (lockedBetween) continue;
        const n = episodes[i].chapters.length + episodes[i + 1].chapters.length;
        if (n < bestN) { bestN = n; best = i; }
      }
      if (bestN === Infinity) break;
      const x = episodes[best]; const y = episodes[best + 1];
      episodes.splice(best, 2, {
        ...x, range: [x.range[0], y.range[1]], chapters: [...x.chapters, ...y.chapters],
        core: clip(`${x.core.replace(/[。]$/, '')}；${y.core}`, 120), hook: y.hook, hookType: y.hookType,
        people: uniq([...x.people, ...y.people]), places: uniq([...x.places, ...y.places]).slice(0, 3),
        notes: uniq([...x.notes, '分集数量对不上，程序把两集并成了一集']).slice(0, 3),
        prog: 'merge',
      });
    }
    // 少了：把章最多的一集拆开（规格 17.6 第 1 条：拆出来的两集不许一模一样）
    //   前一集的「钩」= 前一半最后一章的章末悬念（没有就用那一章的一句话）；两集的「讲」各用自己那几章的一句话拼；
    //   后一集的「接」先空着，标成要看一眼（prog: 'split'）
    const cardOf = (id) => (cards && typeof cards.get === 'function' ? cards.get(id) : null);
    const oneLineOf = (ids) => clip(ids.map((id) => str(cardOf(id)?.oneLine).replace(/[。；;]+$/, '')).filter(Boolean).join('；'), 120);
    while (episodes.length < win.count) {
      let best = -1; let bestN = 1;
      episodes.forEach((e, i) => { if (e.chapters.length > bestN) { bestN = e.chapters.length; best = i; } });
      if (best < 0) break;
      const x = episodes[best];
      const half = Math.ceil(x.chapters.length / 2);
      const ca = x.chapters.slice(0, half); const cb = x.chapters.slice(half);
      const lastA = cardOf(ca[ca.length - 1]);
      const notes = uniq([...x.notes, '分集数量对不上，程序把这一集拆成了两集']).slice(0, 3);
      const coreA = oneLineOf(ca); const coreB = oneLineOf(cb);
      const a = {
        ...x, chapters: ca, notes,
        core: coreA ? `${coreA}。` : clip(`${x.core}（前半）`, 120),
        hook: clip(str(lastA?.hook) || str(lastA?.oneLine) || '', 60) || clip(`${x.title}，事情还没完`, 40),
        hookType: x.hookType, prog: 'splitA',
      };
      const b = {
        ...x, title: clip(`${x.title}（下）`, 12), chapters: cb, pickup: '', notes,
        core: coreB ? `${coreB}。` : clip(`${x.core}（后半）`, 120),
        prog: 'split',
      };
      if (a.core === b.core) b.core = clip(`${b.core.replace(/。$/, '')}（后半）`, 120);
      episodes.splice(best, 1, a, b);
    }
  }
  if (win.firstEmpty && episodes[0]) episodes[0].pickup = '';
  return {
    episodes: episodes.map(({ range, ...e }) => e),
    skipped: [...skipped].sort((p, q) => p - q).map(idOf).filter(Boolean),
    decided: cleanDecided(json?.decided),
  };
}

// 「我替你定的几件事」：去掉末尾的说明性句子（规格 17.4 第 7 条），空的丢掉，最多 5 条
export function cleanDecided(list) {
  return strList(list).map((d) => clip(stripMeta(d), 80)).filter(Boolean).slice(0, 5);
}

export function cleanEpisodeFields(e, names) {
  const idx = names || new Map();
  const hookType = HOOK_TYPES.includes(str(e?.hookType)) ? str(e.hookType) : '其他';
  return {
    title: clip(str(e?.title) || '无题', 12),
    pickup: str(e?.pickup),
    core: str(e?.core),
    hook: str(e?.hook),
    hookType,
    people: officialNames(e?.people, idx).slice(0, 8),
    places: strList(e?.places, 3).map((p) => clip(p, 12)),
    notes: strList(e?.notes).map((n) => clip(stripMeta(n), 60)).filter(Boolean).slice(0, 3),
  };
}

// ---------- 剧本 ----------
export function flatBeats(script) {
  return (script?.scenes || []).flatMap((sc) => sc.beats || []);
}
export function findBeat(script, beatId) {
  let k = 0;
  for (const sc of script?.scenes || []) for (const b of sc.beats || []) { k++; if (b.id === beatId) return { beat: b, no: k, scene: sc }; }
  return null;
}

// 旧稿里锁定的条：按原来的条号就近放回（规格 6.4）
export function putBackLocked(scenes, old) {
  if (!old || !scenes.length) return scenes;
  const flat = flatBeats(old);
  const locked = flat.map((b, k) => ({ b, k })).filter((x) => x.b.locked);
  for (const { b, k } of locked) {
    let left = k;
    let placed = false;
    for (const sc of scenes) {
      if (left <= sc.beats.length) { sc.beats.splice(left, 0, clone(b)); placed = true; break; }
      left -= sc.beats.length;
    }
    if (!placed) scenes[scenes.length - 1].beats.push(clone(b));
  }
  return scenes;
}

// 一集要写几条：每集秒数 ÷ 每条秒数
export function beatTarget(settings, targetSec) {
  const s = withDefaults(settings);
  const sec = Number(targetSec) > 0 ? Number(targetSec) : s.episodeSec;
  const n = Math.max(6, Math.round(sec / s.beatSec));
  return { sec, n, min: Math.max(6, n - 2), max: n + 2, scenes: Math.max(1, Math.ceil(sec / 40)), beatSec: s.beatSec };
}

// 整篇里有没有结尾行（规格 17.4 第 2 条 + 18.5 第 3 条：「（第N集完）」「（本集完）」「第N集完」「全剧终」……都认；
// 后面多出来的字切掉，不算没写完）
// 规格 19.3 第 1 条：「（完）」「全剧终」「本集完」这类只认全文最后两行，点明「第N集」的在哪一行都算（findEndLine）
export function hasEndLine(text) {
  return findEndLine(String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) >= 0;
}

// 开头从哪一行算起：集标题行（「第1集剧本如下：」这种说明不算）、场景行、【1】
const EP_HEAD_RE = /^第\s*[0-9０-９一二三四五六七八九十百]+\s*集(.*)$/;
function isStartLine(line) {
  const t = String(line ?? '').trim().replace(/^#{1,6}\s*/, '').replace(/^\*\*\s*/, '');
  const m = t.match(EP_HEAD_RE);
  if (m) {
    const rest = m[1].replace(/\s*\*+$/, '');
    if (!rest.trim() || /^\s*[｜|]/.test(rest)) return true;
    return /^[：:\s]/.test(rest) && !/[：:]\s*$/.test(rest);
  }
  if (/^(场|第)/.test(t) && parseSceneLine(line, { loose: true })) return true;
  return beatHeaderOf(line)?.no === 1;
}
// 像场景行的句子：以「场」开头（前面的 # 和 ** 不算），带竖线或冒号（规格 18.5 第 3 条的判据）
const looksLikeSceneLine = (l) => /^场[^\n]{0,8}?[｜|：:]/.test(String(l ?? '').trim().replace(/^#{1,6}\s*/, '').replace(/^\*\*\s*/, ''));

// AI 的输出偶尔带 ``` 包着或前面多一句话：只取「第N集」（或第一个场景行 / 条号）开始的部分；
// 「（第N集完）」之后的字一律切掉（规格 17.4 第 2 条）。返回 { text, cut }（cut = 切掉了东西）
export function stripWrapperInfo(text) {
  let s = String(text ?? '').replace(/\r\n?/g, '\n');
  s = s.replace(/^\s*```[a-zA-Z]*\n/, '').replace(/\n```\s*$/, '');
  const all = s.split('\n');
  const start = all.findIndex(isStartLine);
  if (start > 0) s = all.slice(start).join('\n');
  const lines = s.split('\n');
  const k = findEndLine(lines);
  let cut = false;
  if (k >= 0) {
    cut = lines.slice(k + 1).some((l) => l.trim() && !/^```/.test(l.trim()));
    s = lines.slice(0, k + 1).join('\n');
  }
  return { text: s.trim() + '\n', cut };
}

// 哪几条哪几行提到了名单里的名字（名单里已经没有泛称和单字）。
// 规格 18.5 第 1 条：hard = 算硬伤的那几个名字——禁用的人当了说话人，或者 3 个字以上的正式名字出现在正文里
//   （formal = 正式名字表；不给就把名单里 3 个字以上的都当正式名字）。其余（2 个字的名字、别名出现在句子里）只是提醒。
// 规格 19.3 第 6 条再收一步：正文里出现 3 个字以上的正式名字，还要这个名字在这一集提示词列给 AI 的那些里（told；
//   不给 = 全部都算列过）、又不是称呼式的名字（「黑衣人」「大小姐」这类，见 isTitleName）才算硬伤；当了说话人照旧是硬伤。
// 称呼式的名字：本身是泛称，或者以泛称表里两个字以上的称呼结尾（大小姐、钱老板、郑站长），或者以「人 / 者 / 客」结尾（黑衣人、蒙面者）
export function isTitleName(n) {
  const s = str(n);
  if (!s) return false;
  if (isGenericWord(s) || /[人者客]$/.test(s)) return true;
  const G = readlib.GENERIC instanceof Set ? readlib.GENERIC : null;
  if (!G) return false;
  const a = chars(s);
  for (let k = 2; k < a.length; k++) if (G.has(a.slice(a.length - k).join(''))) return true;
  return false;
}
export function bannedHits(beats, banned, { formal, told } = {}) {
  const list = uniq(banned || []).filter((n) => chars(n).length >= 2);
  const formalSet = Array.isArray(formal) || formal instanceof Set ? new Set(formal) : null;
  const toldSet = Array.isArray(told) || told instanceof Set ? new Set(told) : null;
  const hits = [];
  (beats || []).forEach((b, i) => {
    for (const line of String(b?.text ?? b ?? '').split('\n')) {
      const who = list.filter((n) => line.includes(n));
      if (!who.length) continue;
      const p = parseLine(line);
      const speaker = p && p.type === 'dialog' ? p.who : '';
      const hard = who.filter((n) => n === speaker
        || (chars(n).length >= 3 && (!formalSet || formalSet.has(n)) && (!toldSet || toldSet.has(n)) && !isTitleName(n)));
      hits.push({ no: i + 1, line: line.trim(), who, hard });
    }
  });
  return hits;
}

// 校验一集 AI 写出来的整集文本。返回 { text, parsed, beats, sec, problems: [{ code, msg, retry }], score }
// opts = { settings, targetSec, noToChapterId, allowedChapterIds, banned: [名字], bannedFormal, bannedTold（列给 AI 的那些，可不给）,
//   no, hook（大纲里这一集的「钩」）, bible / people（可不给：钩子检查去人名用） }
// 规格 17.4 第 1 条：只有硬伤才整集重写——没写完、解析不出来或不到 6 条、时长不到目标的 0.6 倍或超过 1.5 倍、
// 出现了禁用名单里的人（retry: true）。别的（钩子、时长偏一点、心理词、出处标记没认出来……）只记下来（retry: false）。
export function checkEpisodeText(text, opts = {}) {
  const s = withDefaults(opts.settings);
  const tgt = beatTarget(s, opts.targetSec);
  const { text: clean, cut } = stripWrapperInfo(text);
  // 规格 19.3 第 1 条：格式放宽只放在 AI 这条路上
  const parsed = parseEpisodeText(clean, { noToChapterId: opts.noToChapterId, loose: true });
  const beats = parsed.scenes.flatMap((sc) => sc.beats);
  const problems = [];
  const add = (code, msg, retry = true) => problems.push({ code, msg, retry });
  const endLine = `（第${opts.no ?? 'N'}集完）`;
  if (!hasEndLine(clean)) add('truncated', `没写完：整篇里找不到「${endLine}」这一行，像是写到一半断了。从头完整写一遍，最后一行写「${endLine}」。`);
  if (cut) add('trailer', `「${endLine}」后面还有字，已经切掉了。`, false);
  if (beats.length < 6) {
    // 规格 18.5 第 3 条：没认出条号（写成「### 1」「1）」这类）时，原因直接说格式，不报条数
    const textLines = clean.split('\n');
    const headers = textLines.filter((l) => beatHeaderOf(l)).length;
    const numbered = textLines.filter((l) => /^[\s#*>-]*[【\[［(（]?\s*[0-9０-９]{1,3}\s*[】\]］)）.．、:：]/.test(l)).length;
    if (!headers || numbered >= Math.max(6, beats.length + 3)) add('few', `条号没认出来：每条单独一行、以【n】开头，前面不要加 # 或 1.，按约 ${tgt.n} 条写。`);
    else add('few', `只有 ${beats.length} 条，至少要 6 条，按约 ${tgt.n} 条写。`);
  }
  // 规格 18.5 第 3 条：原文里有像场景行的句子，解析出来却没有一个带地点的场——带着原因重写
  if (clean.split('\n').some(looksLikeSceneLine) && !parsed.scenes.some((sc) => str(sc.place))) {
    add('sceneFmt', '场景行没认出来：每一场单独一行，写成「场1｜内｜地点｜时间」，前面不要加 # 或 **，地点一定要写。');
  } else if (!parsed.scenes.length || parsed.scenes.some((sc) => !str(sc.place))) add('place', '有的场景行没写地点。', false);
  // 规格 19.3 第 2 条：条号后面加了 * 去不干净——某一条的正文以 * 开头，或者有一行只剩「*〔…〕」这种残渣
  //   （没认出来的场景行「**场1**｜…」已经按 sceneFmt 重写，不在这里重复报）
  if (beats.some((b) => (/^\s*\*/.test(b.text) && !looksLikeSceneLine(b.text.split('\n')[0])) || /^\s*\*+\s*[〔\[［][^\n]*$/m.test(b.text))) {
    add('tagFmt', '条号后面直接写〔第N章〕，不要加 * 号。');
  }
  // 规格 19.3 第 2 条：一句台词都没解析出来，原文里却有 3 行以上「短名字 + 冒号」开头的行
  if (beats.length && !beats.some((b) => parseLines(b.text).some((l) => l.type === 'dialog'))) {
    const nameColon = clean.split('\n').filter((l) => {
      const m = l.match(/^[\s>#*•-]*([\p{L}\p{N}·]{1,6})\**\s*(?:[（(][^）)\n]{0,8}[）)])?\s*\**\s*[：:]/u);
      // 规格 20.3 第 5 条：名字要过 scriptfmt 的 isValidName（「特写：」「镜头：」「时间：」不是人名）
      return m && isValidName(m[1]) && !/^(接|讲|钩|字幕|音效|旁白|说明|备注|注|原因|场.*|第.*)$/.test(m[1]);
    }).length;
    if (nameColon >= 3) add('dialogFmt', '台词行写成「人名：台词」，人名不要加粗、前面不要加符号。');
  }
  // 禁用名单（规格 18.5 第 1 条 + 19.3 第 6 条）：当了说话人、或列给 AI 的 3 个字以上正式名字（不是称呼式的）出现了，才整集重写；
  // 别的只记一条提醒。opts.bannedTold = 这一集提示词里列给 AI 的那些名字（最多 40 个）；不给按全部都列过
  const hits = bannedHits(beats, opts.banned, { formal: opts.bannedFormal, told: opts.bannedTold });
  const hardHits = hits.filter((h) => h.hard.length);
  if (hardHits.length) {
    const who = uniq(hardHits.flatMap((h) => h.hard));
    const where = hardHits.slice(0, 3).map((h) => `第 ${h.no} 条「${clip(h.line, 30)}」`).join('；');
    add('banned', `出现了这一集还没登场的人：${who.join('、')}（${where}）。删掉他们，换成这一集里已有的人。`);
  }
  // 只是提到（同一行里被算硬伤的长名字带出来的短别名不再重复记）
  const softOf = (h) => h.who.filter((n) => !h.hard.some((x) => x.includes(n)));
  const softWho = uniq(hits.flatMap(softOf));
  if (softWho.length) {
    const first = (n) => hits.find((h) => softOf(h).includes(n))?.no;
    add('banned', `提到了后面才出场的人：${softWho.map((n) => `${n}（第 ${first(n)} 条）`).join('、')}`, false);
  }
  // 时长：不到 0.6 倍或超过 1.5 倍才重写；0.75–1.3 倍之外只记下来
  const sec = beats.reduce((k, b) => k + (b.sec ?? estimateBeatSec(b.text, s)), 0);
  if (beats.length >= 6) {
    if (sec > tgt.sec * 1.5) add('long', `太长了（估算约 ${sec} 秒，目标 ${tgt.sec} 秒），压到约 ${tgt.n} 条，每条画面加台词 50–60 个字。`);
    else if (sec < tgt.sec * 0.6) add('short', `太短了（估算约 ${sec} 秒，目标 ${tgt.sec} 秒），补到约 ${tgt.n} 条，每条画面加台词 50–60 个字。`);
    else if (sec > tgt.sec * 1.3) add('long', `偏长（估算约 ${sec} 秒，目标 ${tgt.sec} 秒）。`, false);
    else if (sec < tgt.sec * 0.75) add('short', `偏短（估算约 ${sec} 秒，目标 ${tgt.sec} 秒）。`, false);
  }
  // 结尾钩子：和界面「检查」同一条规则（带上大纲里的钩；数相同的两字词前先去掉人名：opts.bible 的名字和别名、opts.people，
  // 再加上这一集里说话的人）；只记下来，不重写
  if (beats.length) {
    const fake = { scenes: [{ beats: beats.map((b, i) => ({ id: `b${i}`, text: b.text, sec: b.sec })) }] };
    const ep = { no: opts.no ?? 1, hook: str(opts.hook), people: strList(opts.people) };
    const hook = runChecks({ script: fake, settings: s, episode: ep, bible: opts.bible }).find((r) => r.id === 'hook');
    if (hook && hook.level !== 'ok') add('hook', '结尾像是平着收的。', false);
  }
  // 出处标记没认出来（〔第3章改编〕这类）：解析时已经丢掉，记一条
  const tagProblems = (parsed.problems || []).filter((p) => p.code === 'tag' || /没认出来/.test(p.msg || ''));
  if (tagProblems.length) add('tags', `有 ${tagProblems.length} 处出处标记没认出来，已经去掉。`, false);
  // 下面几条只记下来（挑「最好的一版」时算分），不单独为它们重写
  const allowed = new Set(opts.allowedChapterIds || []);
  if (allowed.size) {
    const out = beats.filter((b) => b.fidelity !== 'new' && b.src && !allowed.has(b.src));
    if (out.length) add('src', `有 ${out.length} 条标的章号不是这一集的章。`, false);
  }
  const fresh = beats.filter((b) => b.fidelity === 'new').length;
  if (beats.length && fresh > Math.ceil(beats.length / 4)) add('fresh', `〔新编〕有 ${fresh} 条，超过了四分之一。`, false);
  // 和「检查」同一个认法（规格 19.3 第 11 条：「手心里」「湖心中」不算）
  const inner = beats.filter((b) => parseLines(b.text).some((l) => l.type === 'action' && innerWordOf(l.text))).length;
  if (inner) add('inner', `有 ${inner} 条画面里写了心理活动。`, false);
  if (parsed.scenes.length > tgt.scenes) add('scenes', `场景有 ${parsed.scenes.length} 场，多了。`, false);
  const score = problems.reduce((k, p) => k + (p.code === 'truncated' ? 5 : p.code === 'few' ? 8 : p.retry ? 3 : 1), 0);
  return { text: clean, parsed, beats, sec, problems, score };
}

// 把解析结果变成剧本的场和条（AI 写的：origin ai；出处不在这一集的章里就不标）
export function scenesFromParsed(parsed, { newId, allowedChapterIds }) {
  const allowed = new Set(allowedChapterIds || []);
  return parsed.scenes.filter((sc) => sc.beats.length).map((sc) => ({
    id: newId('s'), io: sc.io || '', place: sc.place || '', time: sc.time || '', tag: sc.tag || '',
    beats: sc.beats.map((b) => {
      const isNew = b.fidelity === 'new';
      const src = !isNew && b.src && (!allowed.size || allowed.has(b.src)) ? b.src : null;
      return { id: newId('b'), text: b.text, sec: b.sec ?? null, src, fidelity: isNew ? 'new' : 'orig', origin: 'ai', locked: false };
    }),
  }));
}

// 带条号的整集文本（给 revise / review 看）。锁定的条标出来
export function numberedText(script, { idToNo } = {}) {
  const L = [];
  let n = 0;
  (script?.scenes || []).forEach((sc, i) => {
    L.push(`场${i + 1}｜${sc.io || ''}｜${sc.place || ''}｜${sc.time || ''}${sc.tag ? `｜${sc.tag}` : ''}`);
    for (const b of sc.beats || []) {
      n++;
      const tags = [];
      if (b.fidelity === 'new') tags.push('〔新编〕');
      else if (b.src && idToNo?.get(b.src) != null) tags.push(`〔第${idToNo.get(b.src)}章〕`);
      if (b.locked) tags.push('〔锁定，不能改〕');
      L.push(`【${n}】${tags.join('')}`);
      L.push(String(b.text || '').trim());
    }
  });
  return L.join('\n');
}

// 上一集最后几条（规格第 3 节的写法）
export function tailText(script, n = 3) {
  const beats = flatBeats(script);
  const from = Math.max(0, beats.length - n);
  return beats.slice(from).map((b, i) => `【${from + i + 1}】\n${String(b.text || '').trim()}`).join('\n');
}

// ---------- 收回来的新写法：去掉开头的标记行（规格 17.4 第 5 条） ----------
// AI 照着带条号的整集写法回话时，开头常带「【3】〔第2章〕」「〔锁定，不能改〕」「场1｜内｜…」这类行：先去掉再存。
const MARK_RE = /^(\s*(【\s*[0-9０-９]+\s*】|〔[^〕\n]*〕|\[[^\]\n]*\]))+\s*/;
// 规格 18.5 第 3 条：走样的场景行（「场1：」「场景1｜」「**场1｜…**」「### 场1｜」）、条号行（「### 【3】」「3.」）、结尾行也认
const isSceneHead = (l) => /^(场|第)/.test(String(l).trim().replace(/^#{1,6}\s*/, '').replace(/^\*\*\s*/, '')) && !!parseSceneLine(l, { loose: true });
export function stripMarkers(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && (!lines[lines.length - 1].trim() || isEndLine(lines[lines.length - 1]))) lines.pop();
  while (lines.length) {
    let l = lines[0];
    if (!l.trim() || isSceneHead(l)) { lines.shift(); continue; }
    const bh = beatHeaderOf(l);
    if (bh) {
      if (!bh.rest.trim()) { lines.shift(); continue; }
      l = bh.rest;
      lines[0] = l;
    }
    const m = l.match(MARK_RE);
    if (!m) break;
    const rest = l.slice(m[0].length);
    if (rest.trim()) { lines[0] = rest; break; }
    lines.shift();
  }
  return lines.join('\n').replace(/\s+$/, '');
}

// ---------- rewrite ----------
// 「原因：…」+ 空行 + 新写法
export function parseRewrite(text) {
  let s = String(text ?? '').replace(/\r\n?/g, '\n').replace(/^\s*```[a-zA-Z]*\n/, '').replace(/\n```\s*$/, '');
  s = s.replace(/^\s+/, '');
  const m = s.match(/^原因[：:]\s*([^\n]*)\n/);
  if (!m) return { why: '', body: stripMarkers(s.replace(/^\n+|\s+$/g, '')) };
  const body = stripMarkers(s.slice(m[0].length).replace(/^\n+/, '').replace(/\s+$/, ''));
  return { why: str(m[1]), body };
}

// 在一章原文里找和 query 最像的一段（按字的二元组重合度），合计不超过 max 字
export function relevantExcerpt(text, query, max = 3000) {
  const paras = String(text ?? '').split('\n').map((p) => p.trim()).filter(Boolean);
  if (!paras.length) return '';
  const whole = paras.join('\n');
  if (chars(whole).length <= max) return whole;
  const grams = (s) => { const a = chars(norm(s)); const g = new Set(); for (let i = 0; i + 1 < a.length; i++) g.add(a[i] + a[i + 1]); return g; };
  const q = grams(query);
  const scored = paras.map((p, i) => { const g = grams(p); let hit = 0; for (const x of g) if (q.has(x)) hit++; return { i, s: g.size ? hit / Math.sqrt(g.size) : 0 }; });
  const best = scored.reduce((a, b) => (b.s > a.s ? b : a), scored[0]).i;
  // 从最像的那段往两边扩，直到够字数
  let lo = best; let hi = best; let n = chars(paras[best]).length;
  while (true) {
    const canL = lo > 0 && n + chars(paras[lo - 1]).length <= max;
    const canR = hi < paras.length - 1 && n + chars(paras[hi + 1]).length <= max;
    if (!canL && !canR) break;
    if (canR) { hi++; n += chars(paras[hi]).length; }
    if (canL && n + chars(paras[lo - 1]).length <= max) { lo--; n += chars(paras[lo]).length; }
  }
  return clip(paras.slice(lo, hi + 1).join('\n'), max);
}

// 「对照原著补细节」这类要求
export const wantsSource = (label, instruction) => /对照原著|补细节|原著/.test(`${label || ''}${instruction || ''}`);

// ---------- review：quote 核对（R4-11） ----------
// 先把空白、标点、△、说话人后面括号里的提示都去掉再比；对上了就存原文里的那几个字（从第一个对上的字到最后一个）。
// 返回 [{ ch, at }]：留下来的字和它在原文里的位置
function quoteKey(s) {
  const t = String(s ?? '');
  const out = [];
  const a = Array.from(t);
  let pos = 0;
  const posOf = [];
  for (const c of a) { posOf.push(pos); pos += c.length; }
  for (let i = 0; i < a.length; i++) {
    const c = a[i];
    // 「名字（低声）：」「名字(低声):」——括号后面紧跟冒号的，整个括号跳过
    if (c === '（' || c === '(') {
      let j = i + 1;
      while (j < a.length && a[j] !== '）' && a[j] !== ')' && a[j] !== '\n' && j - i <= 12) j++;
      if (j < a.length && (a[j] === '）' || a[j] === ')') && (a[j + 1] === '：' || a[j + 1] === ':')) { i = j; continue; }
    }
    if (c === '△' || /[\s\p{P}\p{S}]/u.test(c)) continue;
    out.push({ ch: c, at: posOf[i], end: posOf[i] + c.length });
  }
  return out;
}
export function checkQuote(beatText, quote) {
  const q = str(quote);
  if (!q) return '';
  const t = String(beatText ?? '');
  const kq = quoteKey(q).map((x) => x.ch).join('');
  if (chars(kq).length < 2) return ''; // 光有标点、或只有一个字：没法当引文
  if (t.includes(q)) return q;
  const kt = quoteKey(t);
  const flat = kt.map((x) => x.ch);
  const need = chars(kq);
  for (let i = 0; i + need.length <= flat.length; i++) {
    let ok = true;
    for (let j = 0; j < need.length; j++) if (flat[i + j] !== need[j]) { ok = false; break; }
    if (ok) return t.slice(kt[i].at, kt[i + need.length - 1].end).trim();
  }
  return '';
}

export { countChars };

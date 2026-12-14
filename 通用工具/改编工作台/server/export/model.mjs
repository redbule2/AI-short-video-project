// 三种导出共用：按范围挑出要导的集，整理成一份「导出用的样子」（model）。
// 只读数据，不写盘。
import { episodeStats, speakersOf, withDefaults, isEmptyBeatText } from '../../js/core/scriptfmt.js';

const pad = (n) => String(n).padStart(2, '0');

// 文件名里不能有的字去掉；太长截短
export function safeName(s, fallback = '剧本') {
  const t = String(s ?? '').replace(/[\\/:*?"<>|\u0000-\u001F]/g, '').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 40);
  return t || fallback;
}

// 「第3集」/「第1-4集」
export function rangeTag(a, b) {
  return a === b ? `第${a}集` : `第${a}-${b}集`;
}

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}

// 从盘上挑出要导的集。
// 返回 { project, plan, bible, chapters, picked: [{ ep, script }], skipped: [{ no, reason }], from, to, written, final }
export async function pickEpisodes(store, pid, { from, to, onlyFinal } = {}) {
  const [project, plan, bible, chapters] = await Promise.all([
    store.getProject(pid), store.getPlan(pid), store.getBible(pid), store.getChapters(pid),
  ]);
  const eps = (plan.episodes || []).filter((e) => Number.isFinite(e.no)).slice().sort((a, b) => a.no - b.no);
  const scripts = new Map();
  const broken = new Set(); // 剧本文件读不出来的集：照实说，不说成「还没写」（规格 17.8 第 4 条）
  await Promise.all(eps.map(async (e) => {
    const s = await store.getScript(pid, e.id).catch((err) => { if (err && err.code === 'badData') broken.add(e.id); return null; });
    if (s) scripts.set(e.id, s);
  }));
  const writtenNos = eps.filter((e) => scripts.has(e.id)).map((e) => e.no);
  let a = toInt(from);
  let b = toInt(to);
  if (a == null) a = 1;
  if (b == null) b = writtenNos.length ? Math.max(...writtenNos) : (eps.length ? eps[eps.length - 1].no : 1);
  if (a > b) [a, b] = [b, a];
  const picked = [];
  const skipped = [];
  let written = 0;
  let final = 0;
  for (const e of eps) {
    const s = scripts.get(e.id);
    if (s) { written++; if (s.status === 'final') final++; }
    if (e.no < a || e.no > b) continue;
    if (!s) { skipped.push({ no: e.no, reason: broken.has(e.id) ? '剧本的数据文件读不出来' : '还没写' }); continue; }
    if (onlyFinal && s.status !== 'final') { skipped.push({ no: e.no, reason: '还没定稿' }); continue; }
    picked.push({ ep: e, script: s });
  }
  return { project, plan, bible, chapters, picked, skipped, from: a, to: b, written, final };
}

// 空的一条（去掉空白后没有字；只有备注的也算，备注本来就不导出）：三种样式都不导出，也不占号（规格 18.4 第 3 条）。
// 和剧本页「空的一条不算数」用同一个判断（scriptfmt.isEmptyBeatText）。
export function isEmptyBeat(b) {
  return isEmptyBeatText(String(b?.text ?? ''));
}
// 手填成 0 秒的条（有字）按估算算，哪种样式里都不出现「约0秒」
function withoutEmptyBeats(script) {
  const scenes = (script.scenes || []).map((sc) => ({ ...sc, beats: (sc.beats || []).filter((b) => !isEmptyBeat(b)).map((b) => (b.sec === 0 ? { ...b, sec: null } : b)) }));
  return { ...script, scenes };
}

// 这一集写完后分集大纲又改过（和剧本页提示「分集大纲在这之后改过」同一个判断：剧本记下的大纲指纹 ≠ 大纲现在的指纹）
export function isStale(ep, script) {
  return !!(script?.basedOnPlanHash && ep?.planHash && script.basedOnPlanHash !== ep.planHash);
}

// 「接」空着时的说法：第一集「（第一集，开门见山）」，别的集「（开门见山）」；总览和每集的信息表用同一个（规格 18.4 第 4 条）
export function pickupText(e) {
  return e.pickup || (e.no === 1 ? '（第一集，开门见山）' : '（开门见山）');
}

// 整理成导出用的样子
export function buildModel({ project, plan, bible, chapters, picked, withSec = false, withSrc = false, now = new Date() }) {
  const settings = withDefaults(project?.settings);
  const chapterNo = new Map((chapters?.chapters || []).map((c) => [c.id, c.no ?? null]));
  const episodes = picked.map(({ ep, script: raw }) => {
    const script = withoutEmptyBeats(raw);
    const st = episodeStats(script, settings);
    const speakers = speakersOf(script);
    const people = [...speakers];
    for (const n of ep.people || []) if (n && !people.includes(n)) people.push(n);
    return {
      no: ep.no, id: ep.id,
      title: String(script.title || ep.title || '').trim(),
      pickup: String(script.pickup ?? ep.pickup ?? '').trim() || String(ep.pickup || '').trim(),
      core: String(script.core || ep.core || '').trim(),
      hook: String(script.hook || ep.hook || '').trim(),
      chapters: ep.chapters || [],
      speakers, people,
      planPeople: ep.people || [],
      scenes: script.scenes || [],
      script,
      sec: st.sec, beats: st.beats,
      status: script.status || 'draft',
      stale: isStale(ep, raw),
    };
  });
  const nos = [];
  for (const e of episodes) for (const c of e.chapters) { const n = chapterNo.get(c); if (n != null) nos.push(n); }
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return {
    title: String(project?.title || '').trim() || '未命名',
    date,
    mmdd: `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    from: episodes.length ? episodes[0].no : null,
    to: episodes.length ? episodes[episodes.length - 1].no : null,
    chapterRange: nos.length ? [Math.min(...nos), Math.max(...nos)] : null,
    decided: (plan?.decided || []).map((s) => String(s || '').trim()).filter(Boolean),
    characters: bible?.characters || [],
    settings, withSec: !!withSec, withSrc: !!withSrc,
    chapterNo,
    episodes,
  };
}

// 出处小字：「出自第 N 章」/「新编」/ 空（原著里没有的条一律叫「新编」，规格 18.4 第 1 条）
export function srcLabel(beat, chapterNo) {
  if (beat?.fidelity === 'new') return '新编';
  if (beat?.src) {
    const n = chapterNo.get(beat.src);
    if (n != null) return `出自第 ${n} 章`;
  }
  return '';
}

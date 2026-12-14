// 任务：改稿三件——rewrite（改一条）、revise（对整集提要求）、review（审一遍）。规格 6.4 / 11.2 / 15 第 10 条。
// 都只往剧本里加 suggestions / notes（走 store.patchScript，mutator 里只动这两样），不动 beat.text。
// 定稿的集报错「这一集已经定稿，先取消定稿」；没写的集报错「这一集还没写，先写出来再改」；锁着的条（rewrite）报错。
// 日志只写编号和数量。

import rewriteSpec from '../prompts/rewrite.mjs';
import reviseSpec from '../prompts/revise.mjs';
import reviewSpec from '../prompts/review.mjs';
import { loadMaterials, chapterText, scriptPeople, sourceBlocks, editGuard, scrubPeople } from '../context.mjs';
import { parseLines, speakersOf } from '../../../js/core/scriptfmt.js';
import {
  oops, findBeat, flatBeats, clip, str, parseRewrite, relevantExcerpt, wantsSource, numberedText, tailText,
  checkQuote, NOTE_LEVELS, NOTE_KINDS, stripMarkers, bannedHits, uniq,
} from '../writelib.mjs';

export const MAX_RETRIES = 2;
export const MAX_ITEMS = 8;
export const REVIEW_SOURCE_LIMIT = 8000;

async function mustEditable(store, pid, eid) {
  const s = await store.getScript(pid, eid);
  if (!s) throw oops('这一集还没写，先写出来再改');
  if (s.status === 'final') throw oops('这一集已经定稿，先取消定稿');
  return s;
}
function guard(d) {
  if (!d) throw oops('这一集刚被删掉了');
  if (d.status === 'final') throw oops('这一集已经定稿，先取消定稿');
}
const epOf = (plan, eid) => (plan.episodes || []).find((e) => e.id === eid) || null;
const dialogNames = (text) => parseLines(text).filter((l) => l.type === 'dialog').map((l) => l.who);
const scriptAllText = (s) => flatBeats(s).map((b) => b.text || '').join('\n');
// 一段新写法里提到了禁用名单里的谁（规格 17.5 第 4 条 + 18.5 第 1 条）。g = { list, formal }
//   who = 提到的全部；hard = 算硬伤的（当了说话人、或 3 个字以上的正式名字）——只有 hard 才再要一次，别的只在建议上标 warn
const banHits = (text, g) => {
  const hits = bannedHits([{ text }], g.list, { formal: g.formal, told: g.told });
  const all = uniq(hits.flatMap((h) => h.who));
  // 「王小雨」带出来的「小雨」不重复说
  return { who: all.filter((n) => !all.some((x) => x !== n && x.includes(n))), hard: uniq(hits.flatMap((h) => h.hard)) };
};
const warnOf = (text, g) => { const { who } = banHits(text, g); return who.length ? `提到了后面才出场的人：${who.join('、')}` : ''; };
// 规格 19.3 第 6 条：正式名字只有在这一次提示词的禁用名单里列给了 AI（gi.banned，最多 40 个）才算硬伤；没列的只提醒
export const guardOf = (gi) => {
  const told = gi.banned || [];
  return { list: gi.bannedAll || told, formal: (gi.formal || []).filter((n) => told.includes(n)), told };
};

// ---------- rewrite ----------
export async function runRewrite(job, tools) {
  const { store } = tools;
  const p = job.params || {};
  const s = await mustEditable(store, job.pid, p.episodeId);
  const hit = findBeat(s, p.beatId);
  if (!hit) throw oops('找不到这一条，可能刚被删掉了。刷新一下。');
  if (hit.beat.locked) throw oops('这一条锁着，先解锁再让 AI 改');
  tools.progress(0, 1, `正在改第 ${hit.no} 条`);
  const mats = await loadMaterials(store, job.pid);
  const ep = epOf(mats.plan, p.episodeId);
  const oldText = String(hit.beat.text || '');
  const len = oldText.length;
  const sel = p.selection && Number.isFinite(Number(p.selection.start)) && Number.isFinite(Number(p.selection.end))
    ? { start: Math.max(0, Math.min(len, Number(p.selection.start))), end: Math.max(0, Math.min(len, Number(p.selection.end))) } : null;
  const useSel = !!(sel && sel.end > sel.start && !(sel.start === 0 && sel.end === len));
  const target = useSel ? oldText.slice(sel.start, sel.end) : oldText;
  const beats = flatBeats(s);
  const k = hit.no - 1;
  const prevText = beats[k - 1]?.text || '';
  const nextText = beats[k + 1]?.text || '';
  const label = str(p.label);
  const instruction = str(p.instruction);
  const names = [...dialogNames(oldText), ...dialogNames(prevText), ...dialogNames(nextText), ...(ep?.people || [])];
  const people = scriptPeople(mats.bible, mats, names, ep?.chapters || [], 4);
  let source = null;
  const srcId = hit.beat.src || (ep?.chapters || [])[0];
  if (wantsSource(label, instruction) && srcId && mats.maps.byId.has(srcId)) {
    const c = mats.maps.byId.get(srcId);
    source = { no: c.no, title: c.title, text: relevantExcerpt(await chapterText(store, job.pid, mats, srcId), oldText, 3000) };
  }
  // 规格 17.5 第 4 条：带上禁用名单和这一集各章的一句话
  const guardInfo = await editGuard(store, job.pid, mats, ep, scriptAllText(s));
  const input = {
    no: ep?.no ?? null, beatNo: hit.no, text: oldText, selection: useSel ? { text: target } : null, prevText, nextText, people: scrubPeople(people, guardInfo.banned), label, instruction, source,
    banned: guardInfo.banned, chapters: guardInfo.chapters,
  };

  const g = guardOf(guardInfo);
  let got = null;
  let fix = null;
  let banAsked = false;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    await tools.checkPaused();
    const out = await tools.runAI({ spec: rewriteSpec, input: fix ? { ...input, fix } : input, what: ep?.no ? `第${ep.no}集第${hit.no}条` : `第${hit.no}条` });
    const r = parseRewrite(out.text);
    if (!r.body || r.body.trim() === target.trim()) {
      fix = [r.body ? '新写法和原来一模一样，要真的按要求改。' : '没有给出新写法：原因一行、空一行，然后是新写法。'];
      tools.log(`改第 ${hit.no} 条：第 ${attempt + 1} 次没改出新写法`);
      continue;
    }
    got = r;
    const { hard: who } = banHits(r.body, g);
    if (who.length && !banAsked && attempt < MAX_RETRIES) {
      // 新写法里禁用的人当了说话人、或写了 3 个字以上的正式名字：带着原因再要一次；还有就照收，标 warn（只是提到了：不再要，标 warn）
      banAsked = true;
      fix = [`新写法里出现了这一集还没出场的人：${who.join('、')}。去掉他们，只用这一集已有的人。`];
      tools.log(`改第 ${hit.no} 条：第 ${attempt + 1} 次提到了还没出场的人，再要一次`);
      continue;
    }
    break;
  }
  if (!got) throw oops('AI 这次没改出新写法，再试一次');
  const newText = useSel ? oldText.slice(0, sel.start) + got.body + oldText.slice(sel.end) : got.body;
  const why = clip(got.why || '按你的要求改了这一条。', 40);
  const warn = warnOf(got.body, g);
  const gid = store.newId('g');
  await store.patchScript(job.pid, p.episodeId, (d) => {
    guard(d);
    const b = findBeat(d, p.beatId);
    if (!b) throw oops('找不到这一条，可能刚被删掉了。刷新一下。');
    if (b.beat.locked) throw oops('这一条锁着，先解锁再让 AI 改');
    (d.suggestions ||= []).push({
      id: gid, kind: 'edit', beatId: p.beatId, label: label || clip(instruction, 12) || '改一改', instruction,
      oldText, newText, why, state: 'open', at: store.now(), jobId: job.id, ...(warn ? { warn } : {}),
    });
  }, { by: 'ai' });
  tools.progress(1, 1, '改好了');
  return { suggestionId: gid };
}

// ---------- revise ----------
// 规格 17.4 第 6 条：校验只看形状。AI 提到锁定的条、不存在的条号，这里悄悄丢掉那几处，别的照收；
// 全都被丢掉时回一句「AI 提的都是锁住的条，没有能改的」。
export async function runRevise(job, tools) {
  const { store } = tools;
  const p = job.params || {};
  const s = await mustEditable(store, job.pid, p.episodeId);
  tools.progress(0, 1, '正在按你的要求看整集');
  const mats = await loadMaterials(store, job.pid);
  const ep = epOf(mats.plan, p.episodeId);
  const beats = flatBeats(s);
  if (!beats.length) throw oops('这一集还没有内容，先写出来再改');
  const lockedNos = beats.map((b, i) => (b.locked ? i + 1 : 0)).filter(Boolean);
  const instruction = str(p.instruction);
  const people = scriptPeople(mats.bible, mats, [...speakersOf(s), ...(ep?.people || [])], ep?.chapters || [], 6);
  const guardInfo = await editGuard(store, job.pid, mats, ep, scriptAllText(s));
  const input = {
    no: ep?.no ?? null, title: s.title || ep?.title || '', core: s.core || ep?.core || '', hook: s.hook || ep?.hook || '',
    text: numberedText(s, { idToNo: mats.maps.idToNo }), total: beats.length, lockedNos, people: scrubPeople(people, guardInfo.banned), instruction,
    banned: guardInfo.banned, chapters: guardInfo.chapters,
  };
  await tools.checkPaused();
  const what = ep?.no ? `第${ep.no}集` : '这一集';
  let out = await tools.runAI({ spec: reviseSpec, input, what });
  let j = out.json || {};
  const newTexts = (x) => [...(Array.isArray(x.edits) ? x.edits : []).map((e) => e?.newText), ...(Array.isArray(x.adds) ? x.adds : []).map((a) => a?.text)].map((t) => String(t ?? ''));
  const g = guardOf(guardInfo);
  const who0 = uniq(newTexts(j).flatMap((t) => banHits(t, g).hard));
  if (who0.length) {
    // 新写法里禁用的人当了说话人、或写了 3 个字以上的正式名字：带着原因再要一次；还有就照收，在那几条建议上标 warn（只是提到了：只标 warn）
    tools.log('整集提要求：提到了还没出场的人，再要一次');
    await tools.checkPaused();
    out = await tools.runAI({ spec: reviseSpec, what, input: { ...input, fix: [`上一版里出现了这一集还没出场的人：${who0.join('、')}。去掉他们，只用这一集已有的人。`] } });
    j = out.json || {};
  }
  const idAt = (n) => (Number.isInteger(n) && n >= 1 && n <= beats.length ? beats[n - 1].id : null);
  const label = clip(instruction, 12) || '整集改一改';
  let say = clip(str(j.say), 80);
  let count = 0;
  let proposed = 0;
  let dropped = 0; // 指到锁定的条、不存在的条号，悄悄丢掉的
  await store.patchScript(job.pid, p.episodeId, (d) => {
    guard(d);
    const now = store.now();
    const list = [];
    proposed = 0; dropped = 0;
    const usable = (id) => { const h = id && findBeat(d, id); if (h && !h.beat.locked) return h.beat; dropped++; return null; };
    const extra = (t) => { const w = warnOf(t, g); return w ? { warn: w } : {}; };
    for (const e of Array.isArray(j.edits) ? j.edits : []) {
      proposed++;
      const b = usable(idAt(Number(e?.beatNo)));
      const nt = stripMarkers(str(e?.newText));
      if (!b || !nt || nt === String(b.text || '').trim()) continue;
      list.push({ id: store.newId('g'), kind: 'edit', beatId: b.id, label, instruction, oldText: b.text, newText: nt, why: clip(str(e.why), 40), state: 'open', at: now, jobId: job.id, ...extra(nt) });
    }
    for (const a of Array.isArray(j.adds) ? j.adds : []) {
      proposed++;
      const id = idAt(Number(a?.afterBeatNo));
      const h = id && findBeat(d, id);
      const nt = stripMarkers(str(a?.text));
      if (!h) dropped++;
      if (!h || !nt) continue;
      list.push({ id: store.newId('g'), kind: 'add', beatId: id, label, instruction, oldText: '', newText: nt, why: clip(str(a.why), 40), state: 'open', at: now, jobId: job.id, ...extra(nt) });
    }
    for (const r of Array.isArray(j.removes) ? j.removes : []) {
      proposed++;
      const b = usable(idAt(Number(r?.beatNo)));
      if (!b) continue;
      list.push({ id: store.newId('g'), kind: 'remove', beatId: b.id, label, instruction, oldText: b.text, newText: '', why: clip(str(r.why), 40), state: 'open', at: now, jobId: job.id });
    }
    const kept = list.slice(0, MAX_ITEMS);
    count = kept.length;
    if (!count) return false;
    (d.suggestions ||= []).push(...kept);
  }, { by: 'ai' });
  if (!count && proposed && dropped === proposed) say = 'AI 提的都是锁住的条，没有能改的。';
  else if (!count) say = say || '这一集我没找到要按这个要求改的地方。';
  else if (!say) say = `我提了 ${count} 处修改，在稿子上挨条看。`;
  tools.progress(1, 1, '看完了');
  tools.log(`整集提要求：${count} 条建议`);
  return { say, count };
}

// ---------- review ----------
export async function runReview(job, tools) {
  const { store } = tools;
  const p = job.params || {};
  const s = await mustEditable(store, job.pid, p.episodeId);
  tools.progress(0, 1, '正在审这一集');
  const mats = await loadMaterials(store, job.pid);
  const eps = mats.plan.episodes || [];
  const i = eps.findIndex((e) => e.id === p.episodeId);
  const ep = i >= 0 ? eps[i] : null;
  const beats = flatBeats(s);
  if (!beats.length) throw oops('这一集还没有内容，先写出来再审');
  let prev = null;
  if (i > 0) {
    const ps = await store.getScript(job.pid, eps[i - 1].id);
    prev = { no: eps[i - 1].no, hook: str(ps?.hook) || str(eps[i - 1].hook), tail: ps ? tailText(ps, 2) : '' };
  }
  // 查「超出原著」要看原文：这一集各章原文合计 8000 字以内照给，超了从最长的章开始换成章节卡
  const src = await sourceBlocks(store, job.pid, mats, (ep?.chapters || []).filter((id) => mats.maps.byId.has(id)), REVIEW_SOURCE_LIMIT);
  const chapters = src.blocks.map((b) => ({ no: b.no, title: b.title, brief: b.text, asCard: b.asCard }));
  const input = {
    no: ep?.no ?? null, title: s.title || ep?.title || '', pickup: s.pickup || ep?.pickup || '', core: s.core || ep?.core || '', hook: s.hook || ep?.hook || '',
    text: numberedText(s, { idToNo: mats.maps.idToNo }), total: beats.length, prev, chapters,
    names: (mats.bible.characters || []).map((c) => c.name).filter(Boolean),
  };
  await tools.checkPaused();
  const out = await tools.runAI({ spec: reviewSpec, input, what: ep?.no ? `第${ep.no}集` : '这一集' });
  const raw = Array.isArray(out.json?.notes) ? out.json.notes : [];
  let count = 0;
  await store.patchScript(job.pid, p.episodeId, (d) => {
    guard(d);
    const notes = [];
    for (const x of raw) {
      if (notes.length >= MAX_ITEMS) break;
      const n = Number(x?.beatNo);
      const id = Number.isInteger(n) && n >= 1 && n <= beats.length ? beats[n - 1].id : null;
      const h = id && findBeat(d, id);
      if (!h) continue;
      const text = String(h.beat.text || '');
      const fix = stripMarkers(str(x.fix));
      notes.push({
        id: store.newId('n'), beatId: id,
        level: NOTE_LEVELS.includes(x.level) ? x.level : '提醒',
        kind: NOTE_KINDS.includes(x.kind) ? x.kind : '节奏',
        quote: checkQuote(text, x.quote),
        note: clip(str(x.note), 60) || '这里可以再看看。',
        why: clip(str(x.why), 60),
        fix: fix && fix !== text.trim() && !h.beat.locked ? fix : null,
        state: 'open', jobId: job.id,
      });
    }
    // 原来没处理的批注清掉，换成这次的（处理过的留着）
    d.notes = (d.notes || []).filter((n) => n.state !== 'open').concat(notes);
    count = notes.length;
  }, { by: 'ai' });
  tools.progress(1, 1, `审完了，提了 ${count} 条`);
  tools.log(`审稿：${count} 条批注`);
  return { count };
}

export function register(jobs) {
  jobs.register('rewrite', runRewrite);
  jobs.register('revise', runRevise);
  jobs.register('review', runReview);
}

export default { register };

// 任务：写剧本（write）。规格 6.4 / 11.2 / 15。
// 12-14 起交给 AI 是一轮一轮的（ai/hand.mjs）：连着的几集（最多 tools.caps.write 集）一轮交出去；
//   一轮里头一集带上前面写好的那一集的结尾，后面的集告诉 AI「上一集就是这一轮里你刚写的那一集」（R3）；
//   一集失败记进 result.failed 接着写下一集；每轮之间 checkPaused()。剧透（后面才出场的人）、禁用名单照旧一集一集算。
// 写完：解析 → 校验 → 有硬伤就带着具体原因重试（总共最多重试 2 次，跟着下一轮再交）→ 还不过收下最好的一版 → patchScript。
// progress：{ done = 已写完的集数, total = 要写的集数, note「正在写第 N 集」, doneIds = 已写完的集 id }（规格 17.8 第 1 条）。
// 接着跑时（重启后继续、取消后再试一次）跳过 doneIds 里的集，以及 aiRef.jobId 就是这个任务的集。
// 只有硬伤才整集重写（规格 17.4 第 1 条，见 writelib.checkEpisodeText）。
// 日志只写编号和数量。

import writeSpec from '../prompts/write.mjs';
import { loadMaterials, buildWriteContext } from '../context.mjs';
import { checkEpisodeText, scenesFromParsed, putBackLocked, oops, flatBeats } from '../writelib.mjs';
import { engineOf } from './read.mjs';
import { getSettings, FATAL } from './bible.mjs';

export const MAX_RETRIES = 2;

// 规格 19.3 第 3 条：这一次调用实际用的是哪个（测试用的假引擎 mock，或这一轮交给的那个渠道）。runAI 的返回值带 engine 就用它；没有就用调用前现读的设置
export async function engineNow(tools) {
  return engineOf(await getSettings(tools));
}
export const usedEngine = (out, before) => (typeof out?.engine === 'string' && out.engine ? out.engine : before);

function isAbort(e, tools) {
  return tools.signal?.aborted || (e && (e.name === 'EngineError' || e.code) && e.code === 'aborted');
}

// 进度一律带上 doneIds（规格 17.8 第 1 条；jobs.mjs 把它跟着进度落盘，「继续」「再试一次」都保留）
// 规格 18.2 第 6 条：也报 etaSec =（还没写的集数）×（这次已写各集的平均秒数；还没写完一集时按 40 秒）
export const ETA_FIRST_SEC = 40;
export function writeEta(left, durs) {
  const avg = durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : ETA_FIRST_SEC;
  return Math.max(0, Math.round(Math.max(0, left) * avg));
}
function reporter(tools, total, doneIds, durs) {
  return (done, note) => tools.progress({ done, total, note, doneIds: [...doneIds], etaSec: writeEta(total - done, durs) });
}

// 校验 AI 写出来的这一集用的参数（checkEpisodeText 的 opts）
export function checkOpts(ctx, mats, ep) {
  return {
    settings: mats.settings, targetSec: ctx.input.settings.episodeSec, noToChapterId: mats.maps.noToId, allowedChapterIds: ctx.allowedChapterIds,
    banned: ctx.bannedAll || ctx.input.banned, bannedFormal: ctx.bannedFormal, no: ctx.input.no, hook: ep.hook,
    // 规格 19.3 第 6 条：这一集提示词「禁用名单」里实际列给 AI 的那些名字（最多 40 个）
    bannedTold: [...(ctx.input.banned || [])],
    // 规格 19.3 第 5 条：钩子提醒去人名用（档案的名字和别名、这一集大纲里的人物）
    bible: mats.bible, people: ep.people || [],
  };
}

// 写一集：返回 { ok, message? }。prevInRound：上一集和这一集在同一轮里（上一集就是 AI 这一轮刚写的那一集）
async function writeOne(job, tools, eid, { instruction, report, doneCount, prevInRound = false }) {
  const { store } = tools;
  const pid = job.pid;
  const mats = await loadMaterials(store, pid);
  const ep = (mats.plan.episodes || []).find((e) => e.id === eid);
  if (!ep) return { ok: false, message: '分集大纲里找不到这一集，可能刚被删掉了' };
  const old = await store.getScript(pid, eid);
  if (old?.status === 'final') return { ok: false, message: '这一集已经定稿，没有重写' };
  if (!(ep.chapters || []).some((id) => mats.maps.byId.has(id))) return { ok: false, message: '这一集的大纲里没有章，先在分集大纲里给它选几章' };
  const ctx = await buildWriteContext(store, pid, eid, { mats, instruction, prevInRound });
  const opts = checkOpts(ctx, mats, ep);

  let best = null;
  let fix = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    await tools.checkPaused();
    if (attempt > 0) report(doneCount, `第 ${ep.no} 集写得不太对，正在重写`);
    const eng0 = await engineNow(tools);
    const out = await tools.runAI({ spec: writeSpec, input: fix ? { ...ctx.input, fix } : ctx.input, what: `第${ep.no}集` });
    await tools.checkPaused();
    const res = checkEpisodeText(out.text, opts);
    res.engine = usedEngine(out, eng0);
    if (!best || res.score < best.score) best = res;
    // 规格 17.4 第 1 条：只有硬伤（retry: true）才整集重写；钩子、偏长偏短、心理词这些只记下来，交给界面的「检查」
    const must = res.problems.filter((p) => p.retry);
    tools.log(`第 ${ep.no} 集第 ${attempt + 1} 次：${res.beats.length} 条，约 ${res.sec} 秒，问题 ${res.problems.map((p) => p.code).join(',') || '无'}`);
    if (!must.length) break;
    fix = must.map((p) => p.msg);
  }
  if (!best || best.beats.length < 3) return { ok: false, message: '这一集 AI 没写成，再试一次' };

  let skippedFinal = false;
  await store.patchScript(pid, eid, (d) => {
    if (d?.status === 'final') { skippedFinal = true; return false; } // 写的过程中被定稿了
    const scenes = scenesFromParsed(best.parsed, { newId: (p) => store.newId(p), allowedChapterIds: ctx.allowedChapterIds });
    putBackLocked(scenes, d);
    const alive = new Set(scenes.flatMap((sc) => sc.beats.map((b) => b.id)));
    return {
      ...(d || {}),
      episodeId: eid,
      status: 'draft',
      title: ep.title || best.parsed.title || '',
      pickup: ep.pickup ?? best.parsed.pickup ?? '',
      core: ep.core || best.parsed.core || '',
      hook: ep.hook || best.parsed.hook || '',
      scenes,
      suggestions: (d?.suggestions || []).filter((g) => alive.has(g.beatId)),
      notes: (d?.notes || []).filter((x) => alive.has(x.beatId)),
      // jobId：哪个写剧本任务写的（接着跑时认「这一集这个任务已经写完了」，doneIds 之外再兜一层）
      // engine：哪个写的（规格 18.4 第 8 条：假引擎出的稿要认得出来）；19.3 第 3 条：收下的那一版是哪个写的
      aiRef: { ...ctx.aiRef, at: store.now(), jobId: job.id, engine: best.engine },
      basedOnPlanHash: ep.planHash || '',
    };
  }, { by: 'ai', snapshotLabel: 'AI 重写之前' });
  if (skippedFinal) return { ok: false, message: '这一集已经定稿，没有重写' };
  return { ok: true };
}

// 读盘出错（数据文件坏了）：照实说是哪个文件读不出来，不说成 AI 没写成（规格 17.8 第 4 条）
const isBadData = (e) => e?.code === 'badData';
const badDataMessage = (e) => String(e?.message || '').trim() || '数据文件读不出来，可能被别的程序改坏了。';

// 要写的集分成一轮一轮：大纲里连着的几集一轮，最多 n 集（中间隔开了的另起一轮）
export function roundsOf(todo, planIds, n) {
  const at = new Map(planIds.map((id, i) => [id, i]));
  const out = [];
  for (const eid of todo) {
    const last = out[out.length - 1];
    const prev = last?.[last.length - 1];
    if (last && last.length < Math.max(1, n) && at.has(eid) && at.has(prev) && at.get(eid) === at.get(prev) + 1) last.push(eid);
    else out.push([eid]);
  }
  return out;
}

export async function runWrite(job, tools) {
  const p = job.params || {};
  const ids = Array.isArray(p.episodeIds) ? [...new Set(p.episodeIds.filter(Boolean))] : [];
  if (!ids.length) throw oops('没选要写哪几集');
  const total = ids.length;
  // 接着跑（重启后「继续」、取消后「再试一次」）：这个任务已经写完的集跳过，编剧在这期间改过的稿一个字不动
  const doneIds = new Set((Array.isArray(job.progress?.doneIds) ? job.progress.doneIds : []).filter((id) => ids.includes(id)));
  for (const eid of ids) {
    if (doneIds.has(eid)) continue;
    try {
      const s = await tools.store.getScript(job.pid, eid);
      if (s?.aiRef?.jobId && s.aiRef.jobId === job.id) doneIds.add(eid);
    } catch { /* 读不出来的这一集照常去写，写的时候照实报 */ }
  }
  const durs = []; // 这次写成的各集用了几秒（算 etaSec）
  const report = reporter(tools, total, doneIds, durs);
  let plan0 = { episodes: [] };
  try { plan0 = await tools.store.getPlan(job.pid); } catch (e) { if (isBadData(e)) throw oops(badDataMessage(e)); throw e; }
  const noOf = (eid, i) => (plan0.episodes || []).find((e) => e.id === eid)?.no ?? i + 1;
  const todo = ids.filter((id) => !doneIds.has(id));
  const written = ids.filter((id) => doneIds.has(id)); const failed = [];
  const skipped = written.length;
  if (skipped) tools.log(`写剧本：接着跑，跳过已经写完的 ${skipped} 集`);
  let processed = doneIds.size; // 进度条上的数：处理过的集（写成的 + 没写成的）
  let aiError = null; // 一集都没写成、而且是 AI 没答上来：整个任务按出错报（界面给「再试一次」）
  let dataError = null;
  const rounds = roundsOf(todo, (plan0.episodes || []).map((e) => e.id), Number(tools.caps?.write) || 1);
  const noteOf = (list) => {
    const nos = list.map((eid) => noOf(eid, ids.indexOf(eid)));
    return nos.length > 1 ? `正在写第 ${nos[0]}–${nos[nos.length - 1]} 集` : `正在写第 ${nos[0]} 集`;
  };
  for (let r = 0; r < rounds.length; r++) {
    const list = rounds[r];
    report(processed, noteOf(list));
    await tools.checkPaused();
    const t0 = Date.now();
    // 一轮里的几集一起问（hand.mjs 凑成一轮）；后面的集，上一集就是这一轮里刚写的那一集
    const results = await Promise.allSettled(list.map((eid, k) =>
      writeOne(job, tools, eid, { instruction: String(p.instruction || '').trim(), report, doneCount: processed, prevInRound: k > 0 })));
    let fatal = null;
    for (let k = 0; k < list.length; k++) {
      const eid = list[k];
      const got = results[k];
      let res;
      if (got.status === 'fulfilled') res = got.value;
      else {
        const e = got.reason;
        if (isAbort(e, tools)) { fatal = fatal || e; continue; }
        if (e?.name === 'EngineError' && FATAL.has(e.code)) { fatal = fatal || e; continue; } // 没接上、断开了、这一轮没做成：后面的集也写不了
        if (isBadData(e)) {
          res = { ok: false, message: badDataMessage(e) };
          if (!dataError) dataError = e;
        } else {
          res = { ok: false, message: e?.userMessage || (e?.name === 'EngineError' ? e.message : '这一集 AI 没写成，再试一次') };
          if (!aiError) aiError = e;
        }
      }
      if (res.ok) { written.push(eid); doneIds.add(eid); durs.push((Date.now() - t0) / 1000 / list.length); } else failed.push({ episodeId: eid, message: res.message });
      processed++;
    }
    if (fatal) {
      report(processed, noteOf(list)); // 这一轮里写成了的先记进 doneIds，「再试一次」不重写
      throw fatal;
    }
    const next = rounds[r + 1];
    report(processed, next ? noteOf(next) : `写完了 ${written.length} 集`);
  }
  tools.log(`写剧本：写了 ${written.length} 集，没写 ${failed.length} 集`);
  // 一集都没写成：AI 没答上来 → 整个任务出错；数据文件读不出来 → 照实报是哪个文件
  if (!written.length && aiError) throw aiError?.name === 'EngineError' || aiError?.userMessage ? aiError : oops('这一集 AI 没写成，再试一次');
  if (!written.length && dataError) throw oops(badDataMessage(dataError));
  const order = new Map(ids.map((id, i) => [id, i]));
  written.sort((a, b) => order.get(a) - order.get(b));
  return skipped ? { written, failed, skipped } : { written, failed };
}

export function register(jobs) {
  jobs.register('write', runWrite);
}

export default { register };
export { flatBeats };

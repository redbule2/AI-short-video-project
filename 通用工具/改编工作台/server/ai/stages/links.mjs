// 任务：检查钩子链（links）。规格 6.4 / 11.2 / 15 第 7 条。
// 不带 fix：相邻两集「上一集的钩 → 这一集的接」逐对判（每次最多 30 对）→ patchPlan 只写各集的 link；
//           开始时记下每一集的「上一集 id + 上一集的钩 + 这一集的接」，写回时只写这三样都没变的集。
// 带 fix：给那一集写一个新的「接」，放进 result，不改大纲。
// 日志只写编号和数量。

import linksSpec, { linksFix } from '../prompts/links.mjs';
import { loadMaterials, cardBrief } from '../context.mjs';
import { oops, clip, str } from '../writelib.mjs';

export const BATCH = 30;

const keyOf = (eps, i) => JSON.stringify([i > 0 ? eps[i - 1].id : null, i > 0 ? eps[i - 1].hook || '' : '', eps[i].pickup || '']);

export async function runLinks(job, tools) {
  const { store } = tools;
  const p = job.params || {};
  const plan = await store.getPlan(job.pid);
  const eps = plan.episodes || [];
  if (!eps.length) throw oops('还没有分集大纲，先出分集方案');

  if (p.fix) {
    const i = eps.findIndex((e) => e.id === p.fix);
    if (i < 0) throw oops('找不到这一集，可能刚被删掉了。刷新一下。');
    if (i === 0) throw oops('第 1 集前面没有上一集，不用接');
    const ep = eps[i]; const prev = eps[i - 1];
    tools.progress(0, 1, `正在给第 ${ep.no} 集想一个新的开头`);
    const mats = await loadMaterials(store, job.pid);
    const first = (ep.chapters || []).find((id) => mats.cards.has(id));
    const input = {
      prev: { no: prev.no, title: prev.title || '', core: prev.core || '', hook: prev.hook || '' },
      ep: { no: ep.no, title: ep.title || '', pickup: ep.pickup || '', core: ep.core || '', people: ep.people || [], opening: first ? cardBrief(mats.cards.get(first)) : '' },
      note: ep.link?.state === 'warn' ? str(ep.link.note) : '',
    };
    await tools.checkPaused();
    const out = await tools.runAI({ spec: linksFix, input, what: `第${ep.no}集` });
    const newPickup = clip(str(out.json?.pickup), 80);
    if (!newPickup) throw oops('AI 这次没想出新的开头，再试一次');
    tools.progress(1, 1, '想好了');
    return { episodeId: p.fix, newPickup };
  }

  const N = eps.length;
  const seen = new Map(eps.map((e, i) => [e.id, keyOf(eps, i)]));
  const verdict = new Map(); // 集 id → { state, note }
  const pairs = [];
  for (let i = 1; i < N; i++) {
    const e = eps[i]; const prev = eps[i - 1];
    if (!str(e.pickup)) { verdict.set(e.id, { state: 'warn', note: '这一集还没写「接」，开头接不上上一集的钩子。' }); continue; }
    pairs.push({ id: e.id, no: e.no ?? i + 1, prevNo: prev.no ?? i, prevTitle: prev.title || '', prevCore: prev.core || '', prevHook: prev.hook || '', title: e.title || '', pickup: e.pickup || '', core: e.core || '' });
  }
  let done = 1;
  tools.progress(Math.min(done, N), N, pairs.length ? `正在看第 ${pairs[0].no} 集接没接住` : '正在核对');
  for (let k = 0; k < pairs.length; k += BATCH) {
    const batch = pairs.slice(k, k + BATCH);
    await tools.checkPaused();
    tools.progress(Math.min(done, N), N, `正在看第 ${batch[0].no}–${batch[batch.length - 1].no} 集接没接住`);
    const out = await tools.runAI({ spec: linksSpec, input: { pairs: batch.map(({ id, ...x }) => x) }, what: `第${batch[0].no}–${batch[batch.length - 1].no}集` });
    const byNo = new Map((out.json?.results || []).map((r) => [Number(r?.no), r]));
    for (const x of batch) {
      const r = byNo.get(Number(x.no));
      if (!r) continue; // 没给结论的：不写，留着 unknown
      verdict.set(x.id, r.ok ? { state: 'ok', note: '' } : { state: 'warn', note: clip(str(r.note) || '这一集开头没有回应上一集的钩子。', 60) });
    }
    done += batch.length;
  }
  let ok = 0; let warn = 0;
  await store.patchPlan(job.pid, (d) => {
    ok = 0; warn = 0;
    (d.episodes || []).forEach((e, i) => {
      if (seen.get(e.id) !== keyOf(d.episodes, i)) return; // 检查过程中变过：留着 store 重算出的 unknown
      if (i === 0) { e.link = { state: 'ok', note: '' }; ok++; return; }
      const v = verdict.get(e.id);
      if (!v) return;
      e.link = { ...v };
      if (v.state === 'ok') ok++; else warn++;
    });
  });
  tools.progress(N, N, `查完了：${ok} 处接上了，${warn} 处没接住`);
  tools.log(`钩子链：接上 ${ok}，没接住 ${warn}`);
  return { ok, warn };
}

export function register(jobs) {
  jobs.register('links', runLinks);
}

export default { register };

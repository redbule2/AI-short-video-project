// 提示词说明书：检查钩子链（默认导出 links），以及给某一集写一个新的「接」（具名导出 linksFix）。规格 6.2 / 6.4 / 11.2。
// links   input = { pairs: [{ no, prevNo, prevTitle, prevCore, prevHook, title, pickup, core }] }
//         输出 { results: [{ no, ok, note }] }
// linksFix input = { prev: { no, title, core, hook }, ep: { no, title, pickup, core, people, opening } , next: { no, pickup } | null }
//         输出 { pickup, why }

import { clipAt } from '../writelib.mjs';

const SYSTEM = `你是竖屏短剧的总编剧，在查分集大纲的「钩子链」：相邻两集里，上一集结尾的钩子，这一集开头有没有接住。

【怎么判】
- 「接」是这一集开头的第一个画面或第一件事。它回应了上一集钩子留下的悬念（直接接着那一刻往下演、揭开或推进那个悬念、或者让观众立刻知道那件事的后果）→ ok: true。
- 这一集开头讲的是别的事，上一集的钩子被晾着没管；或者「接」只是把钩子原话抄了一遍、没有往前推 → ok: false。
- 「接」是空的 → ok: false。
- ok 为 false 时，note 用一句大白话说哪里没接上、该怎么接（不超过 40 个字）；ok 为 true 时 note 写空字符串。
- 每一对都要给结论，no 是「这一集」的集号。

只输出 JSON。`;

export const schema = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: { type: 'object', properties: { no: { type: 'integer' }, ok: { type: 'boolean' }, note: { type: 'string' } }, required: ['no', 'ok', 'note'] },
    },
  },
  required: ['results'],
};

export function build(input) {
  const L = ['【要查的每一对】'];
  for (const p of input.pairs || []) {
    L.push(`—— 第 ${p.prevNo} 集 → 第 ${p.no} 集 ——`);
    L.push(`上一集「${p.prevTitle}」讲：${p.prevCore}`);
    L.push(`上一集的钩：${p.prevHook || '（空）'}`);
    L.push(`这一集「${p.title}」的接：${p.pickup || '（空）'}`);
    L.push(`这一集讲：${p.core}`);
  }
  return L.join('\n');
}

export function validate(json, input) {
  if (!Array.isArray(json?.results)) return ['缺少 results 数组'];
  const have = new Set(json.results.map((r) => r?.no));
  const miss = (input?.pairs || []).map((p) => p.no).filter((n) => !have.has(n));
  return miss.length ? [`这几集没给结论：${miss.map((n) => `第 ${n} 集`).join('、')}`] : [];
}

export function mock(input) {
  return {
    results: (input.pairs || []).map((p, i) => {
      const ok = !!String(p.pickup || '').trim() && i % 4 !== 2;
      return { no: p.no, ok, note: ok ? '' : `上一集停在「${clipAt(p.prevHook, 16)}」，这一集开头没有回应它。` };
    }),
  };
}

export default {
  name: 'links',
  version: 'links-1',
  system: SYSTEM,
  build,
  schema,
  validate,
  mock,
};

// ---------- 给某一集写一个新的「接」 ----------
const FIX_SYSTEM = `你是竖屏短剧的总编剧。分集大纲里有一集的开头没接住上一集的钩子，你给这一集写一个新的「接」。

【规矩】
- 「接」= 这一集开头的第一个画面或第一件事，要回应上一集钩子留下的悬念，并且顺着能引到这一集要讲的事。
- 不是把钩子原话抄一遍；要具体、拍得出来（谁、在哪、做什么）。
- 只能用这一集大纲和第一章提要里本来就有的事来接：可以让人物对上一集钩子留下的东西先有一个具体反应（看一眼、攥紧、追问一句），再顺到这一集的事；不许编原著里没有的情节，不许让人物去这一集没去的地方、做这一集没做的事。
- 一句话，不超过 50 个字；不新增原著没有的人物和设定；名字用大纲里的。
- why：一句大白话说为什么这样接（不超过 30 个字）。

只输出 JSON。`;

export const fixSchema = {
  type: 'object',
  properties: { pickup: { type: 'string' }, why: { type: 'string' } },
  required: ['pickup', 'why'],
};

export const linksFix = {
  name: 'linksFix',
  version: 'linksFix-1',
  system: FIX_SYSTEM,
  build(input) {
    const L = [];
    L.push(`【上一集（第 ${input.prev.no} 集）「${input.prev.title}」】`, `讲：${input.prev.core}`, `钩：${input.prev.hook || '（空）'}`);
    L.push('', `【这一集（第 ${input.ep.no} 集）「${input.ep.title}」】`, `现在的接：${input.ep.pickup || '（空）'}`, `讲：${input.ep.core}`);
    if (input.ep.people?.length) L.push(`人物：${input.ep.people.join('、')}`);
    if (input.ep.opening) L.push(`这一集第一章的提要：${input.ep.opening}`);
    if (input.note) L.push('', `【检查时说的问题】${input.note}`);
    return L.join('\n');
  },
  schema: fixSchema,
  validate(json) {
    return String(json?.pickup ?? '').trim() ? [] : ['pickup 是空的'];
  },
  mock(input) {
    const lead = input.ep.people?.[0] || '主角';
    return {
      pickup: `紧接上集：${clipAt(String(input.prev.hook || '').replace(/[。！？]$/, ''), 24)}，${lead}愣在原地，下一步只能硬着头皮往前走。`,
      why: '直接从上一集停下的那一刻往下演。',
    };
  },
};

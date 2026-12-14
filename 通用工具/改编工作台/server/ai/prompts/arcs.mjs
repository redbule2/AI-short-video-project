// 提示词说明书：arcs —— 分段大纲（规格 2 节 bible.arcs、6.4 bible）
// input = { segments: [{ idx, label, chapters: [{ k, title, oneLine, summary, hook }] }] }
//   label = 卷名（没有卷就空）；k = 段内第几章（不是全书章号）
// 输出 { arcs: [{ idx, title, summary, conflict, end }] }，from / to / id 由程序填
// end（规格 18.5 第 7 条）：这一段结束时的局面，一句话；写剧本的「前情」优先用它。没给不算错（旧数据也没有）

import { clip } from '../readlib.mjs';

const system = `你是编剧团队里的拆书助手，负责写「分段大纲」。编剧会拿它决定这部小说怎么分集，所以要准、要具体。

你会收到几段，每段是连续的几章，每章有一句话概括、摘要和结尾悬念（都是从原文整理出来的）。

规则：
1. 每段交一条，idx 照抄这是第几段，顺序不变。
2. title：这一段的小标题，不超过 12 个字，点出这一段最主要的事。
3. summary：这一段讲了什么，按先后写主线上的几件事，不超过 150 字。主语用人物的名字，写谁做了什么、结果怎样。
4. conflict：这一段的核心冲突或悬而未决的问题，不超过 40 字。
5. end：这一段结束时的局面，一句话，不超过 40 字：事情到了哪一步（谁在哪儿、拿到了什么、和谁是什么关系，挑最要紧的写）。写剧本时会拿它当下一段的前情，所以写结果，不写过程，不写问句。
6. 只根据给你的这几章写，不推测、不编、不写后面没给的内容。
7. 不要写章号。文字要像编剧的拆书笔记：短句，具体，不抒情，不用比喻。
8. 只写故事里的事，不写关于这份工作的说明（比如「以上是……」「根据提供的内容」这类话）。
9. 只输出要求格式的 JSON。`;

const str = { type: 'string' };
const obj = (props, required = Object.keys(props)) => ({ type: 'object', additionalProperties: false, required, properties: props });
// end 不放进 required：没给就留空，不许因为缺这一项整段作废
const schema = obj({ arcs: { type: 'array', items: obj({ idx: { type: 'integer' }, title: str, summary: str, conflict: str, end: str }, ['idx', 'title', 'summary', 'conflict']) } });

function build(input) {
  const out = [`【分段】共 ${(input?.segments || []).length} 段`];
  for (const s of input?.segments || []) {
    out.push('');
    out.push(`=== 第 ${s.idx} 段${s.label ? `（${s.label}）` : ''}，共 ${s.chapters.length} 章 ===`);
    for (const c of s.chapters) {
      out.push(`· 这一段第 ${c.k} 章${c.title ? `「${c.title}」` : ''}：${c.oneLine || ''}`);
      if (c.summary) out.push(`  摘要：${c.summary}`);
      if (c.hook) out.push(`  结尾悬念：${c.hook}`);
    }
  }
  out.push('');
  out.push('请照规则给每一段写分段大纲。');
  return out.join('\n');
}

function validate(json, input) {
  const n = (input?.segments || []).length;
  const arcs = json?.arcs;
  if (!Array.isArray(arcs)) return ['缺少 arcs 数组'];
  const errs = [];
  if (arcs.length !== n) errs.push(`要 ${n} 段，你给了 ${arcs.length} 段`);
  const want = new Set((input?.segments || []).map((s) => s.idx));
  const seen = new Set();
  for (const a of arcs) {
    if (!want.has(Number(a?.idx))) errs.push(`idx「${a?.idx}」不是给你的段号`);
    else if (seen.has(Number(a.idx))) errs.push(`idx ${a.idx} 出现了两次`);
    seen.add(Number(a?.idx));
    if (typeof a?.summary !== 'string' || !a.summary.trim()) errs.push(`第 ${a?.idx} 段缺 summary`);
  }
  return errs;
}

function mock(input) {
  return {
    arcs: (input?.segments || []).map((s) => {
      const lastHook = [...s.chapters].reverse().find((c) => c.hook)?.hook || '';
      return {
        idx: s.idx,
        title: clip(s.chapters[0]?.title || s.label || `第 ${s.idx} 段`, 12),
        summary: clip(s.chapters.map((c) => c.oneLine).filter(Boolean).join('；'), 150),
        conflict: clip(lastHook, 40),
        // 演示：最后一章的一句话概括当作「这一段结束时的局面」
        end: clip([...s.chapters].reverse().find((c) => c.oneLine)?.oneLine || '', 40),
      };
    }),
  };
}

export default { name: 'arcs', version: 'arcs-2', system, build, schema, validate, mock };

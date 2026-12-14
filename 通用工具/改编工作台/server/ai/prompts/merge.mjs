// 提示词说明书：merge —— 两个名字是不是同一个人（每次最多 20 对）
// input = { pairs: [{ idx, why, together, a: { name, aliases, chapterCount, materials: [text] }, b: {…} }] }
//   together = 两人同时出现的章数
// 输出 { results: [{ idx, verdict: 'same'|'different'|'unsure', reason }] }

import { clip } from '../readlib.mjs';

const system = `你是编剧团队里的拆书助手，负责核对人物名单：小说里同一个人常有好几种叫法（全名、小名、外号、称呼），整理时可能被当成了两个人。

你会收到几对名字，每对附上两个名字各自在原著里的几句（事件和原话），以及两人同时出现过几章。

规则：
1. 每对给一个判断，idx 照抄。
2. verdict：能确定是同一个人 → same；能确定是两个人（比如在同一个场景里互相说话、身份明显不同）→ different；拿不准 → unsure。
3. 宁可写 unsure，也不要把两个人错并成一个。两人在同一章里同时出现、又互相有来往的，多半是两个人。
4. reason：一句话说你的依据，不超过 40 字。
5. 只根据给你的这些判断，不推测。只写判断，不写关于这份工作的说明。只输出要求格式的 JSON。`;

const str = { type: 'string' };
const obj = (props) => ({ type: 'object', additionalProperties: false, required: Object.keys(props), properties: props });
const schema = obj({ results: { type: 'array', items: obj({ idx: { type: 'integer' }, verdict: { type: 'string', enum: ['same', 'different', 'unsure'] }, reason: str }) } });

function side(label, p) {
  const out = [`${label}：${p.name}${p.aliases?.length ? `（别的叫法：${p.aliases.join('、')}）` : ''}，出场 ${p.chapterCount} 章`];
  for (const m of p.materials || []) out.push(`  · ${m}`);
  return out.join('\n');
}

function build(input) {
  const out = [`【名字对】共 ${(input?.pairs || []).length} 对`];
  for (const p of input?.pairs || []) {
    out.push('');
    out.push(`=== 第 ${p.idx} 对 ===（程序觉得像的原因：${p.why}；两人同时出现 ${p.together} 章）`);
    out.push(side('甲', p.a));
    out.push(side('乙', p.b));
  }
  out.push('');
  out.push('请照规则逐对判断。');
  return out.join('\n');
}

function validate(json, input) {
  const n = (input?.pairs || []).length;
  const r = json?.results;
  if (!Array.isArray(r)) return ['缺少 results 数组'];
  const errs = [];
  if (r.length !== n) errs.push(`要 ${n} 个判断，你给了 ${r.length} 个`);
  const ok = new Set((input?.pairs || []).map((p) => p.idx));
  for (const x of r) {
    if (!ok.has(Number(x?.idx))) errs.push(`idx「${x?.idx}」不在 1 到 ${n} 之间`);
    if (!['same', 'different', 'unsure'].includes(x?.verdict)) errs.push(`第 ${x?.idx} 对的 verdict 只能是 same / different / unsure`);
  }
  return errs;
}

// 演示模式：一个名字包含另一个 → same；其余 unsure（不随机）
function mock(input) {
  return {
    results: (input?.pairs || []).map((p) => {
      const a = p.a.name;
      const b = p.b.name;
      const contain = a.includes(b) || b.includes(a);
      return { idx: p.idx, verdict: contain && !p.together ? 'same' : 'unsure', reason: clip(contain ? `「${b}」像是「${a}」的简称` : p.why, 40) };
    }),
  };
}

export default { name: 'merge', version: 'merge-1', system, build, schema, validate, mock };

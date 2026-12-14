// 提示词说明书：book —— 一句话梗概（≤40 字）+ 故事大纲（≤800 字）（规格 2 节 bible.logline / synopsis）
// input = { arcs: [{ title, summary, conflict }], people: [{ name, tier, identity, want }], partial: { read, total } | null }
// 输出 { logline, synopsis }

import { clip } from '../readlib.mjs';

const system = `你是编剧团队里的拆书助手，负责写整本书的「一句话梗概」和「故事大纲」。编剧会拿它向别人介绍这个项目，也会拿它决定改编的主线。

你会收到按先后排好的分段大纲，和主要人物的简介。

规则：
1. logline：一句话梗概，不超过 40 字。写清楚：主角是谁、遇到了什么事、要做什么、难在哪。
2. synopsis：故事大纲，不超过 800 字，按故事先后分几段写，每段一个阶段。主语用人物的名字，写主线上的事和转折，配角只写和主线有关的。
3. 只根据给你的分段大纲和人物写，不推测、不编、不写里面没有的结局。只读了一部分时，就写到读到的地方为止。
4. 不要写章号。文字要像编剧的拆书笔记：短句，具体，不抒情，不用比喻，不写「命运」「救赎」这类空词。
5. 只写故事里的事，不写关于这份工作的说明（比如「以上是……」「根据提供的内容」这类话）。
6. 只输出要求格式的 JSON。`;

const str = { type: 'string' };
const schema = { type: 'object', additionalProperties: false, required: ['logline', 'synopsis'], properties: { logline: str, synopsis: str } };

function build(input) {
  const out = [];
  if (input?.partial) out.push(`【说明】这本书一共 ${input.partial.total} 章，目前只读了前 ${input.partial.read} 章。只写读到的部分。`, '');
  out.push('【主要人物】');
  for (const p of input?.people || []) out.push(`· ${p.name}${p.tier ? `（${p.tier}）` : ''}${p.identity ? `：${p.identity}` : ''}${p.want ? `；想要：${p.want}` : ''}`);
  out.push('');
  out.push('【分段大纲】（按先后）');
  (input?.arcs || []).forEach((a, i) => {
    out.push(`${i + 1}. ${a.title || ''}：${a.summary || ''}${a.conflict ? `（冲突：${a.conflict}）` : ''}`);
  });
  out.push('');
  out.push('请照规则写一句话梗概和故事大纲。');
  return out.join('\n');
}

function validate(json) {
  const errs = [];
  if (typeof json?.logline !== 'string' || !json.logline.trim()) errs.push('缺 logline（一句话梗概）');
  if (typeof json?.synopsis !== 'string' || !json.synopsis.trim()) errs.push('缺 synopsis（故事大纲）');
  return errs;
}

function mock(input) {
  const main = input?.people?.[0]?.name || '主角';
  const arcs = input?.arcs || [];
  return {
    logline: clip(`${main}卷进一连串怪事，${arcs[0]?.conflict || '要一步步弄清背后是怎么回事'}`, 40),
    synopsis: clip(arcs.map((a) => `${a.title}：${a.summary}`).join('\n'), 800),
  };
}

export default { name: 'book', version: 'book-1', system, build, schema, validate, mock };

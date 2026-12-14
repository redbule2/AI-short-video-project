// 提示词说明书：对整集提要求 → 若干处修改建议（edit / add / remove）。规格 6.2 / 6.4 / 11.2。
// input = { no, title, core, hook, text（带条号的整集）, total（条数）, lockedNos: [n], people: [人物小卡], instruction,
//           banned: [这一集之后才出场的人], chapters: [{ no, line }]（这一集各章一句话）, fix?: [上一版的问题] }

const SYSTEM = `你是竖屏短剧的编剧助手。编剧对一整集剧本提了一个要求，你给出具体的修改建议。你只提建议，编剧自己决定改不改。

【规矩】
1. 最多改 8 处，挑最要紧的；只改和要求有关的地方，别的条不动。
2. 标了〔锁定，不能改〕的条，不许改、不许删，也不要在它后面加条。
3. 改一条（edits）：给出这一条改好后的全部文字（newText），行的写法和原来一样（「△ 」画面 / 「名字：台词」/ 「名字（提示）：台词」/ 「字幕：」/ 「音效：」/ 「旁白：」），不写条号和出处标签。
4. 加一条（adds）：afterBeatNo 是加在第几条后面，text 是新的这一条的全部文字。
5. 删一条（removes）：beatNo 和原因。
6. 每处都写 why：一句大白话说为什么这样改（不超过 30 个字）。
7. say：一句话告诉编剧你改了哪几条，比如「我改了第 2、5 条，在第 7 条后面加了一条」（不超过 60 个字）。
8. 画面只写拍得到、听得到的东西，不写心理，不写机位；台词短、像人说的；不新增原著没有的人物和设定；名字用人物卡里的正式名字；「这一集之后才出场的人」一个都不许出现。
9. 一条约 10 秒，画面加台词合计 50–60 个字上下。
10. newText、text 里只写这一条的内容：开头不要带【n】条号、〔第K章〕出处、〔锁定〕这类标记。

只输出 JSON。`;

export const schema = {
  type: 'object',
  properties: {
    edits: { type: 'array', items: { type: 'object', properties: { beatNo: { type: 'integer' }, newText: { type: 'string' }, why: { type: 'string' } }, required: ['beatNo', 'newText', 'why'] } },
    adds: { type: 'array', items: { type: 'object', properties: { afterBeatNo: { type: 'integer' }, text: { type: 'string' }, why: { type: 'string' } }, required: ['afterBeatNo', 'text', 'why'] } },
    removes: { type: 'array', items: { type: 'object', properties: { beatNo: { type: 'integer' }, why: { type: 'string' } }, required: ['beatNo', 'why'] } },
    say: { type: 'string' },
  },
  required: ['edits', 'adds', 'removes', 'say'],
};

export function build(input) {
  const L = [];
  L.push(`【编剧的要求】${input.instruction || '整集看一遍，哪里不好拍、不像人说话、节奏拖，就改哪里'}`);
  L.push('', `【第 ${input.no} 集｜${input.title || ''}】（共 ${input.total} 条）`);
  if (input.core) L.push(`讲：${input.core}`);
  if (input.hook) L.push(`钩：${input.hook}`);
  L.push('', input.text || '');
  if (input.lockedNos?.length) L.push('', `锁定的条（不能动）：${input.lockedNos.map((n) => `第${n}条`).join('、')}`);
  if (input.people?.length) {
    L.push('', '【人物卡】');
    for (const p of input.people) L.push(`· ${p.name}：${[p.identity, p.traits, p.voice && `说话方式：${p.voice}`].filter(Boolean).join('；')}`);
  }
  if (input.chapters?.length) {
    L.push('', '【这一集改编的几章（每章一句话）】');
    for (const c of input.chapters) L.push(`第${c.no}章：${c.line}`);
  }
  L.push('', `【这一集之后才出场的人】${input.banned?.length ? `${input.banned.join('、')}——一个都不许出现` : '（没有）'}`);
  if (input.fix?.length) {
    L.push('', '【上一版的问题，这次改掉，重新完整输出】');
    for (const f of input.fix) L.push(`- ${f}`);
  }
  return L.join('\n');
}

// 规格 17.4 第 6 条：只看形状。锁定的条、不存在的条号由 stages/edit.mjs 悄悄丢掉，不为这个重试
export function validate(json) {
  const errs = [];
  if (typeof json?.say !== 'string') errs.push('缺少 say');
  for (const k of ['edits', 'adds', 'removes']) if (!Array.isArray(json?.[k])) errs.push(`缺少 ${k} 数组`);
  return errs;
}

// ---------- 演示模式：改第 2 条、在第 5 条后面加一条、建议删第 7 条（跳过锁定的） ----------
function beatsOf(text) {
  const out = [];
  let cur = null;
  for (const l of String(text || '').split('\n')) {
    const m = l.match(/^【(\d+)】/);
    if (m) { cur = { no: Number(m[1]), locked: l.includes('锁定'), lines: [] }; out.push(cur); continue; }
    if (cur && !/^场\d+｜/.test(l)) cur.lines.push(l);
  }
  return out.map((b) => ({ ...b, text: b.lines.join('\n').trim() }));
}

export function mock(input) {
  const beats = beatsOf(input.text);
  const free = beats.filter((b) => !b.locked);
  const used = new Set();
  const choose = (want) => { const x = free.find((b) => b.no >= want && !used.has(b.no)) || free.find((b) => !used.has(b.no)); if (x) used.add(x.no); return x; };
  const ed = choose(2); const ad = choose(5); const rm = free.length >= 4 ? choose(7) : null;
  const who = (beats.flatMap((b) => b.text.split('\n')).find((l) => /^[^△：]{1,8}：/.test(l)) || '').split('：')[0] || '她';
  const out = { edits: [], adds: [], removes: [], say: '' };
  if (ed) out.edits.push({ beatNo: ed.no, newText: ed.text.split('\n').map((l) => (l.startsWith('△') ? l.replace(/，[^，。]*。?$/, '。') : l)).join('\n') + '\n△ 停了一下。', why: '句子拆短了，节奏快一点。' });
  if (ad) out.adds.push({ afterBeatNo: ad.no, text: `△ ${who}把手里的东西放下，抬头看着门口。\n${who}：先别出声。`, why: '这里缺一个停顿，让观众跟上。' });
  if (rm) out.removes.push({ beatNo: rm.no, why: '这一条和前后说的是一回事，删掉更紧。' });
  const parts = [];
  if (ed) parts.push(`我改了第 ${ed.no} 条`);
  if (ad) parts.push(`在第 ${ad.no} 条后面加了一条`);
  if (rm) parts.push(`建议删掉第 ${rm.no} 条`);
  out.say = parts.length ? parts.join('，') + '。' : '这一集的条都锁着，我没动。';
  return out;
}

export default {
  name: 'revise',
  version: 'revise-2',
  system: SYSTEM,
  build,
  schema,
  validate,
  mock,
};

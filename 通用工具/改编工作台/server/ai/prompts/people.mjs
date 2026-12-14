// 提示词说明书：people —— 一批人物（≤10 人）的小传（规格 2 节 bible.characters、6.4 bible）
// input = {
//   people: [{ name, aliases: [], chapterCount, rank, materials: [{ key: '#12', text }], others: [同场多的人] }],
//   partial: { read, total } | null       // 只读了一部分时告诉 AI
// }
// 输出 { people: [{ name, tier, identity, want, traits, voice, look, timeline: [{ ref, what }], relations: [{ with, what, ref }], refs: [ref] }] }
// timeline / relations / refs 只引用 # 记号（#12），程序换成章 id。给 AI 的话里不说「材料」「编号」（规格 17.4 第 7 条）。
// 人物卡不剧透（规格 18.5 第 6 条）：身份、性格、说话方式只写一出场就看得出来的；后面才揭开的、后面才变的写进 timeline 并标章。
// 提示词里的例子不出自示例小说（samples/雾港来信.txt）。

import { clip } from '../readlib.mjs';

const system = `你是编剧团队里的拆书助手，负责给小说人物写「人物小传」。编剧后面写剧本、写台词要照着它，所以每一句都要在原著里有依据。

你会收到几个人，每人一组从原著各章里摘出来的句子：事件、变化、原话，按章的先后排好，第一次出场的那一章会标出来。每条前面有一个 # 记号，比如 #12。

最要紧的一条：人物卡不剧透。编剧写前几集时也要看这张卡，卡上写了后面才揭开的事，前几集的台词和表演就会漏底。
- identity、traits、voice、look 只写这个人一出场、读者就看得出来的样子。
- 后面才揭开的秘密（真实身份、隐藏的目的、过去做过的事）、后面才发生的转变（翻脸、投靠、受伤、性格变了），一律不写进上面几项，写进 timeline，ref 填揭开或发生的那一章的 # 记号。
- 举例（和这本书无关）：一个人开头是「茶馆的账房先生，话少，算盘打得快」，到后面才露出他是来查账的密探。identity 写「茶馆的账房先生」，traits 写开头看得到的性格；「露出密探身份」写进 timeline，ref 填露馅那一章的记号。

规则：
1. 只根据摘出来的这些写。没有依据的字段写空字符串，不要猜，不要编，不要用常识补。
2. 每个人都要交，name 照抄给你的名字，不要改。
3. identity：这个人一出场时是谁（职业、身份、和主要人物的关系），不超过 40 字。后来才知道的真实身份不写在这里。
4. want：这个人想要什么、在追什么，不超过 40 字。
5. traits：开头就看得出来的性格，写两三个具体的特点，最好能从他做的事里看出来，不超过 40 字。后来变了的写进 timeline。
6. voice：说话方式，要具体到能照着写台词：句子长还是短、爱用什么词或口头禅、对谁怎么称呼、什么时候话多什么时候不说。只根据「原话」那几条写；没有原话就写空字符串。不超过 60 字。
7. look：外貌、穿着、随身的东西，原著里写到了才写，不超过 40 字。
8. tier：主角 / 重要配角 / 配角，参考出场章数和在事件里的分量。
9. timeline：这个人的状态变化，按时间顺序的关键节点，3 到 6 条。每条只写一章里发生的一次变化、一个决定或一次揭开的秘密，what 不超过 30 字；ref 填这件事发生的那一章的那条 # 记号（只填一个，比如 #12）。不要写跨很多章的「从……到……」。
10. relations：和别人的关系，最多 5 条：with 写对方的名字（必须是上面出现过的人），what 写关系怎么变的（不超过 20 字，比如「互相试探 → 搭档」），ref 填依据的那条 # 记号。
11. refs：最能代表这个人的 3 到 8 条 # 记号。
12. ref、refs 只填给你的 # 记号，不要写章号。
13. 只写故事里的事，不写关于这份工作的说明（比如「以上是……」「根据提供的内容」这类话）。
14. 文字要像编剧的拆书笔记：短句，具体，不抒情，不用比喻。
15. 只输出要求格式的 JSON。`;

const str = { type: 'string' };
const obj = (props, required = Object.keys(props)) => ({ type: 'object', additionalProperties: false, required, properties: props });

const schema = obj({
  people: {
    type: 'array',
    items: obj({
      name: str,
      tier: { type: 'string', enum: ['主角', '重要配角', '配角'] },
      identity: str,
      want: str,
      traits: str,
      voice: str,
      look: str,
      timeline: { type: 'array', items: obj({ ref: str, what: str }) },
      relations: { type: 'array', items: obj({ with: str, what: str, ref: str }) },
      refs: { type: 'array', items: str },
    }),
  },
});

function build(input) {
  const out = [];
  if (input?.partial) out.push(`【说明】这本书一共 ${input.partial.total} 章，目前只读了 ${input.partial.read} 章。只写读到的部分，不要猜后面。`, '');
  out.push(`【人物】共 ${(input?.people || []).length} 人`);
  for (const p of input?.people || []) {
    out.push('');
    out.push(`=== ${p.name} ===`);
    if (p.aliases?.length) out.push(`别的叫法：${p.aliases.join('、')}`);
    out.push(`出场 ${p.chapterCount} 章（全书出场多少排第 ${p.rank}）`);
    if (p.others?.length) out.push(`常和他同时出现的人：${p.others.join('、')}`);
    out.push('摘出来的句子（按章的先后）：');
    for (const m of p.materials || []) out.push(`${m.key} ${m.text}`);
  }
  out.push('');
  out.push('请照规则给上面每个人写小传。');
  return out.join('\n');
}

function validate(json, input) {
  const errs = [];
  const want = (input?.people || []).map((p) => p.name);
  const got = json?.people;
  if (!Array.isArray(got)) return ['缺少 people 数组'];
  const names = new Set(got.map((p) => p?.name));
  const miss = want.filter((n) => !names.has(n));
  if (miss.length) errs.push(`缺这几个人：${miss.join('、')}（name 要照抄给你的名字）`);
  const extra = got.map((p) => p?.name).filter((n) => !want.includes(n));
  if (extra.length) errs.push(`这几个名字不在给你的名单里：${extra.join('、')}`);
  return errs;
}

// 演示模式：从材料里拼（不随机）
function mock(input) {
  const list = input?.people || [];
  return {
    people: list.map((p) => {
      const ms = p.materials || [];
      const evs = ms.filter((m) => m.text.startsWith('事件'));
      const said = ms.find((m) => m.text.startsWith('原话'));
      const first = evs[0] || ms[0];
      const tier = p.rank === 1 ? '主角' : p.rank <= 3 ? '重要配角' : '配角';
      const body = (m) => clip(String(m?.text || '').replace(/^[^：]*：/, '').replace(/（原文：.*$/, ''), 30);
      return {
        name: p.name,
        tier,
        identity: first ? clip(`出场 ${p.chapterCount} 章；${body(first)}`, 40) : '',
        want: '',
        traits: '',
        voice: said ? clip(`话不多，说过「${body(said).replace(/[「」]/g, '')}」`, 60) : '',
        look: '',
        timeline: evs.slice(0, 4).map((m) => ({ ref: m.key, what: body(m) })),
        relations: p.others?.length && first ? [{ with: p.others[0], what: '常一起出场', ref: first.key }] : [],
        refs: ms.slice(0, 3).map((m) => m.key),
      };
    }),
  };
}

export default { name: 'people', version: 'people-2', system, build, schema, validate, mock };

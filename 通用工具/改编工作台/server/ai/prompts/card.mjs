// 提示词说明书：card —— 读一个单元（几章原文），每章出一张章节卡（规格 2 节、6.2、6.4 read）
// input = {
//   chapters: [{ idx, title, text }],        // idx = 单元内编号「第 1 篇、第 2 篇……」，章号和 id 由程序填
//   roster: '已知人物表（≤1500 字）',
//   piece: { k, n } | null,                  // 超长章切段读时：这是第 k 段，共 n 段
// }
// 输出 { cards: [{ idx, oneLine, summary, events, people, places, changes, lore, hook, highlights, lines }] }

import { chars, norm, sentencesOf, clip, uniq, SURNAMES, isPerChapter } from '../readlib.mjs';

const system = `你是编剧团队里的拆书助手。编剧要把一部长篇小说改编成短剧，你负责把原文读准，给每一章写一张「章节卡」。后面分集、写剧本、查出处都靠这些卡，所以准确、能对回原文，比写得漂亮重要得多。

你会收到：一份「已知人物表」（可能是空的），和按「第 1 篇」「第 2 篇」……排好的几篇原文，每篇是一章。

规则：
1. 只根据给你的原文写。不推测原文没写的事，不补背景，不评价人物，不写感想。
2. 每篇交一张卡，idx 填这是第几篇，顺序和原文一致，一篇不漏。不要写章号、章名。
3. 引文（events、changes、highlights 里的 quote）必须从这一篇原文里逐字照抄一段连续的话，8 到 40 个字：不改字，不换词，不缩写，不拼接两处的话。找不到合适的原句就写空字符串，不要自己编一句。
4. lines 是人物亲口说的话：只抄原文引号里的内容，逐字，不超过 40 字；who 写说话的人。没有对白就给空数组。
5. 人名：已知人物表里有的人，name 一律写表里的正式名字（括号前面那个）；surface 写这一篇原文里实际用的叫法（别名、外号、称呼都行）。表里没有的新人物，name 写原文里最完整的名字。原文只用称呼指代、还没给名字的人，name 写成「定语 + 称呼」，用原文里能把他和别人分开的说法（比如「渡口卖瓜的老汉」「三号车厢的列车员」），不要只写光秃秃的「船长」「老板」「医生」「师傅」这类谁都能叫的称呼，也不要自己拼一个原文没有的名字；表里有这样的称呼、而这一篇原文给出了他的真名，name 写真名，surface 写这一篇的叫法。只是被别人提到、本人没出现的，role 写「提到」，否则写「出场」。「他」「她」「那人」这种代词不算人物。
6. oneLine：一句话说这一篇发生了什么，不超过 40 字。summary：按事情发生的顺序讲清楚这一篇，不超过 200 字，主语用人物的正式名字。都用短句，写具体的人做了什么事，不抒情，不用比喻。
7. events：这一篇里推动故事的事，按先后 2 到 6 条。what 不超过 60 字，写清谁做了什么；who 写参与的人（正式名字）；importance：1 = 主线上的关键事，2 = 重要，3 = 细节。
8. changes：人物的身份、处境、关系、所在地、生死、知道了什么，在这一篇里确实变了才写；field 从「身份 处境 关系 所在地 生死 知道了什么 其他」里选；to 写变成了什么。没有就给空数组。
9. lore：这一篇新出现或讲清楚的设定（地点、组织、物品、规则、称号），desc 不超过 60 字。没有就给空数组。
10. hook：这一篇结尾留下的悬念，不超过 40 字；结尾没有悬念就写空字符串。
11. highlights：最适合拍成画面的瞬间或冲突，0 到 3 条，what 不超过 40 字。
12. places：这一篇里故事发生的地点，用原文里的叫法。
13. 如果某一篇不是故事正文（作者的话、感言、请假条、目录），oneLine 写「不是故事正文」，其余字段留空。
14. 只写故事里的事，不写关于这份工作的说明（比如「以上是……」「原文到此为止」「根据提供的内容」这类话）。
15. 只输出要求格式的 JSON，不要多余的话。`;

// 说明书里的格式示例（不放具体人名、章号）
const FORMAT_HINT = `格式示例（内容是占位，不要照抄）：
{"cards":[{"idx":1,"oneLine":"某人在旧书里翻出一张写着日期的车票","summary":"……","events":[{"what":"某人把车票交给了另一个人","who":["某人","另一个人"],"importance":1,"quote":"（原文里逐字抄的一句）"}],"people":[{"surface":"原文叫法","name":"正式名字","role":"出场"}],"places":["某地"],"changes":[],"lore":[],"hook":"车票上的日期是什么意思","highlights":[{"what":"……","quote":"……"}],"lines":[{"who":"正式名字","line":"引号里的原话"}]}]}`;

const str = { type: 'string' };
const strArr = { type: 'array', items: str };
const obj = (props, required = Object.keys(props)) => ({ type: 'object', additionalProperties: false, required, properties: props });

const schema = obj({
  cards: {
    type: 'array',
    items: obj({
      idx: { type: 'integer' },
      oneLine: str,
      summary: str,
      events: { type: 'array', items: obj({ what: str, who: strArr, importance: { type: 'integer', enum: [1, 2, 3] }, quote: str }) },
      people: { type: 'array', items: obj({ surface: str, name: str, role: { type: 'string', enum: ['出场', '提到'] } }) },
      places: strArr,
      changes: { type: 'array', items: obj({ who: str, field: { type: 'string', enum: ['身份', '处境', '关系', '所在地', '生死', '知道了什么', '其他'] }, to: str, quote: str }) },
      lore: { type: 'array', items: obj({ name: str, kind: { type: 'string', enum: ['地点', '组织', '物品', '规则', '称号', '其他'] }, desc: str }) },
      hook: str,
      highlights: { type: 'array', items: obj({ what: str, quote: str }) },
      lines: { type: 'array', items: obj({ who: str, line: str }) },
    }),
  },
});

function build(input) {
  const list = input?.chapters || [];
  const parts = [];
  parts.push('【已知人物表】');
  parts.push(input?.roster ? input.roster : '（还是空的：这是开头几篇，人物按原文写）');
  parts.push('');
  if (input?.piece && input.piece.n > 1) {
    parts.push(`【注意】下面这一篇太长，只给了其中的第 ${input.piece.k} 段（共 ${input.piece.n} 段）。只写这一段里的事${input.piece.k < input.piece.n ? '；hook 写空字符串' : ''}。`);
    parts.push('');
  }
  parts.push(`【原文】共 ${list.length} 篇`);
  for (const c of list) {
    parts.push('');
    parts.push(`=== 第 ${c.idx} 篇 ===`);
    if (c.title) parts.push(`标题：${c.title}`);
    parts.push(String(c.text ?? ''));
  }
  parts.push('');
  parts.push(`=== 原文完 ===`);
  parts.push('');
  parts.push(`请照规则给这 ${list.length} 篇各写一张卡，idx 从 1 到 ${list.length}，一篇对一张。`);
  parts.push(FORMAT_HINT);
  return parts.join('\n');
}

// 结构性错误才重试（张数、编号、缺字段）；长短这类小毛病程序自己修
function validate(json, input) {
  const errs = [];
  const n = (input?.chapters || []).length;
  const cards = json?.cards;
  if (!Array.isArray(cards)) return ['缺少 cards 数组'];
  if (cards.length !== n) errs.push(`要 ${n} 张卡，你给了 ${cards.length} 张；每一篇都要有一张，不多不少`);
  const seen = new Set();
  cards.forEach((c, i) => {
    const idx = Number(c?.idx);
    if (!Number.isInteger(idx) || idx < 1 || idx > n) errs.push(`第 ${i + 1} 张卡的 idx「${c?.idx}」不对，要在 1 到 ${n} 之间`);
    else if (seen.has(idx)) errs.push(`idx ${idx} 出现了两次`);
    else seen.add(idx);
    if (!c || typeof c !== 'object') return;
    if (typeof c.oneLine !== 'string' || typeof c.summary !== 'string') errs.push(`第 ${i + 1} 张卡缺 oneLine 或 summary`);
    for (const k of ['events', 'people', 'lines']) if (c[k] != null && !Array.isArray(c[k])) errs.push(`第 ${i + 1} 张卡的 ${k} 应该是数组`);
  });
  for (let k = 1; k <= n && errs.length < 12; k++) if (!seen.has(k) && cards.length === n) errs.push(`缺第 ${k} 篇的卡`);
  return errs;
}

// ---------- 演示模式：只根据 input 造出形状正确、看着说得通的卡（不联网、不随机） ----------
const NOT_NAME = new Set('周围 周末 周身 林子 树林 叶子 张开 张望 紧张 黄色 黄昏 许多 也许 许久 程度 钟点 钟头 钟声 陆续 何时 如何 何况 谢谢 曾经 范围 顾客 照顾 钱包 黎明 苏醒 孙子 胡子 陈旧 陈列 郑重 方向 方便 方才 白天 白色 江边 石头 夏天 江面 石阶 余下 高兴 有人 半天 自己 没有 不知 像是 照常 手指 还是 一直 回头 我们 你们 他们 她们 这时 那时 后来 只是 可是 但是 于是 已经 突然 忽然 现在 今天 明天 昨天 晚上 早上 两人 大家 一个 门外 天亮'.split(' '));
const INNER = /心想|心里|心中|内心|觉得|想起|回忆起|意识到|暗想|感到一阵|不禁想/;

function rosterNames(roster) {
  const out = [];
  for (const line of String(roster || '').split('\n')) {
    const m = line.match(/^([^（]+)(?:（又叫：(.+)）)?$/);
    if (m) out.push({ name: m[1].trim(), aliases: m[2] ? m[2].split('、').map((s) => s.trim()).filter(Boolean) : [] });
  }
  return out;
}

function detectNames(text, known) {
  const found = [];
  for (const k of known) {
    const hit = [k.name, ...k.aliases].filter((n) => text.includes(n)).sort((a, b) => text.split(b).length - text.split(a).length);
    if (hit.length) found.push({ name: k.name, surface: hit[0], n: text.split(hit[0]).length - 1 });
  }
  // 粗办法认新名字：句首、后面紧跟一个动作字的两字词出现 ≥2 次；「阿某」出现 ≥2 次。
  // 原文里有「姓 + 这个词」的写法就用它当正式名字。
  const counts = new Map();
  const re = /(?:^|[，。！？；：“”「」\s　])([一-龥]{2})(?=[说问道把没看笑摇站走回从又也就才便却拿伸抬低转盯推拉愣接喊叫])/gmu;
  for (const m of text.matchAll(re)) counts.set(m[1], (counts.get(m[1]) || 0) + 1);
  for (const m of text.matchAll(/阿[一-龥]/g)) counts.set(m[0], (counts.get(m[0]) || 0) + 1);
  const cand = [...counts].filter(([w, n]) => n >= 2 && !NOT_NAME.has(w) && !/^[他她你我它这那哪谁每一不没只就也又还都很]/.test(w) && !/[上里下中前后边的了着过们]$/.test(w) && !isPerChapter(w));
  cand.sort((a, b) => b[1] - a[1]);
  for (const [w, n] of cand) {
    if (found.some((f) => f.name.includes(w) || w.includes(f.name) || f.surface === w)) continue;
    const full = text.match(new RegExp(`[${SURNAMES}]${w}`));
    found.push({ name: full && !w.startsWith('阿') ? full[0] : w, surface: w, n });
    if (found.length >= 6) break;
  }
  return found;
}

function mockCard(c, known) {
  const text = String(c.text ?? '');
  const ss = sentencesOf(text);
  const qs = ss.filter((s) => {
    const n = chars(norm(s)).length;
    return n >= 8 && n <= 40;
  });
  const plain = ss.filter((s) => !/[“”「」"]/.test(s) && !INNER.test(s) && chars(norm(s)).length >= 6);
  const ppl = detectNames(text, known);
  const lead = ppl[0]?.name || '';
  const qAt = (k) => (qs.length ? qs[Math.min(qs.length - 1, Math.floor((k * qs.length) / 4))] : '');
  const whoIn = (s) => uniq(ppl.filter((p) => s.includes(p.surface) || s.includes(p.name)).map((p) => p.name));
  const ev = [0, 1, 2].map((k) => plain[Math.floor((k * plain.length) / 3)] || ss[k]).filter(Boolean);
  const last = ss[ss.length - 1] || '';
  const lines = [];
  for (const m of text.matchAll(/[“「]([^”」]{2,40})[”」]/g)) {
    const before = text.slice(Math.max(0, m.index - 20), m.index);
    let who = '';
    let at = -1;
    for (const p of ppl) for (const n of [p.name, p.surface]) {
      const k = before.lastIndexOf(n);
      if (k > at) { at = k; who = p.name; }
    }
    who = who || lead;
    if (who && chars(norm(m[1])).length >= 2) lines.push({ who, line: m[1].replace(/[。]$/, '') });
    if (lines.length >= 2) break;
  }
  const know = ss.find((s) => /发现|知道|原来|认出/.test(s) && chars(norm(s)).length >= 8);
  return {
    idx: c.idx,
    oneLine: clip((plain[0] || ss[0] || c.title || '').replace(/[。！？]$/, ''), 40),
    summary: clip(plain.slice(0, 3).join(''), 200),
    events: ev.map((s, k) => ({ what: clip(s.replace(/[。！？]$/, ''), 60), who: whoIn(s).length ? whoIn(s) : lead ? [lead] : [], importance: k === 0 ? 1 : k === 1 ? 2 : 3, quote: qAt(k) })),
    people: ppl.map((p) => ({ surface: p.surface, name: p.name, role: p.n >= 2 ? '出场' : '提到' })),
    places: [],
    changes: know && lead ? [{ who: lead, field: '知道了什么', to: clip(know.replace(/[。！？]$/, ''), 40), quote: chars(norm(know)).length <= 40 ? know : '' }] : [],
    lore: [],
    hook: /[？?…—]$/.test(last) ? clip(last, 40) : '',
    highlights: qAt(2) ? [{ what: clip(qAt(2).replace(/[。！？]$/, ''), 40), quote: qAt(2) }] : [],
    lines,
  };
}

function mock(input) {
  const known = rosterNames(input?.roster);
  return { cards: (input?.chapters || []).map((c) => mockCard(c, known)) };
}

export default {
  name: 'card',
  version: 'card-1',
  system,
  build,
  schema,
  validate,
  mock,
};


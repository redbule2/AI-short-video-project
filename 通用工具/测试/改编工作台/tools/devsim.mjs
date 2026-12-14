// ============================================================================
// 演示任务（devsim）—— 这是开发用的替身，不是产品功能。
// ----------------------------------------------------------------------------
// 服务用环境变量 WB_DEVSIM=1 启动时，server/api/jobs.mjs 不加载 server/ai/stages/，
// 改为加载这个文件：九种 AI 任务（read / bible / plan / planOne / links / write / rewrite / revise / review）
// 全部由它顶上。它不调 AI，按规格 11.2 那张表的样子发进度，
// 把「样子完全正确」的假结果从项目真实数据里拼出来，走 store.patch* 写进数据。
//
// 用途：① 界面开发不用等 AI 那边；② 给 server/ai/stages/* 当对照的活样板（进度、写到哪、result 的形状）。
// 12-14 起真任务一律交给软件的 AI 任务，一轮交完才有字，不再一边写一边吐字（delta 拿掉了）；这里照样只报进度。
//
// 节奏：每一步 150–400 毫秒；write / rewrite「写字」那一段照字数等一会儿（每十来个字 40 毫秒）。每步之间调 checkPaused()。
//       环境变量 DEVSIM_FAST=1 时所有等待变成 0（测试用）。
// 看出错的样子：任务的 params.instruction（plan 看 requirements）里带「出错」两个字 → 跑到一半以一句人话报错；
//       read 没有 instruction：项目标题里带「出错」时第 5 章读失败，记进 result.failed。
// 日志只写编号和数量，不写小说原文和剧本内容。
// ============================================================================

import { abortableSleep } from '../../../改编工作台/server/ai/engine.mjs';
import { writeEta } from '../../../改编工作台/server/ai/stages/write.mjs';
import cardSpec from '../../../改编工作台/server/ai/prompts/card.mjs';
import { parseEpisodeText, parseLine, parseLines } from '../../../改编工作台/js/core/scriptfmt.js';

const fast = () => process.env.DEVSIM_FAST === '1';
const ERR_TEXT = 'AI 这次没答上来，再试一次';
// 演示任务不调 AI：卡、分集、剧本上记的引擎一律是 mock（规格 18.4 第 8 条，和真任务一样的字段；
// 12-14 起设置里没有「用哪个引擎」了，真任务记的是交给的那个 AI）
const ENGINE = 'mock';
// 和真读卡的提示词版本一样：GET cards 用 read.mjs 的 cardStatus 判断读没读，版本对不上会算没读
export const CARD_VERSION = cardSpec.version;

// ---------- 小工具 ----------
function oops(message) {
  return Object.assign(new Error(message), { userMessage: message });
}
const clone = (x) => (x == null ? x : structuredClone(x));
const chars = (s) => Array.from(String(s ?? ''));
const clip = (s, n) => { const a = chars(s); return a.length > n ? a.slice(0, n).join('') : a.join(''); };
// 截短到 n 字以内，尽量断在逗号句号上（不把一个词切成两半）
const clipAt = (s, n) => {
  const a = chars(s);
  if (a.length <= n) return a.join('');
  const head = a.slice(0, n).join('');
  const k = Math.max(head.lastIndexOf('，'), head.lastIndexOf('。'), head.lastIndexOf('；'), head.lastIndexOf('、'));
  return k >= n / 3 ? head.slice(0, k) : head;
};
const norm = (s) => String(s ?? '').replace(/[\s\p{P}\p{S}]/gu, '');
const uniq = (arr) => [...new Set(arr.filter(Boolean))];
const pad3 = (n) => String(n).padStart(3, '0');
const ensureEnd = (s, p = '。') => (/[。！？…—”」]$/.test(s) ? s : s.replace(/[，、；：,;:]+$/, '') + p);

// 由字符串定种子的伪随机（同一个任务每次一样，换一个任务就不一样）
function rngOf(seed) {
  let h = 2166136261;
  for (const ch of String(seed)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length) % arr.length];

// 等一会儿（可暂停、可取消）
async function wait(tools, ms) {
  await tools.checkPaused();
  if (!fast() && ms > 0) await abortableSleep(ms, tools.signal);
  else await Promise.resolve();
  await tools.checkPaused();
}
const step = (tools, r) => wait(tools, 150 + Math.floor(r() * 250));
const wantsError = (params) => String(params?.instruction ?? '').includes('出错');

// 「写字」要的时间：每十来个字等 40 毫秒（不吐字，12-14 起真任务也是一轮交完才有字）；写到 stopAt 那儿报错
async function typing(tools, text, r, { stopAt = Infinity } = {}) {
  const a = chars(text);
  let i = 0;
  while (i < a.length) {
    if (i >= stopAt) throw oops(ERR_TEXT);
    i += 9 + Math.floor(r() * 4);
    await wait(tools, 40);
  }
}

// ---------- 引文核对（和真流程同一条规则，规格 2 节） ----------
// 去掉空白和标点后是子串 → yes；8 字滑窗重合 ≥80% → near；否则 no
export function verifyQuote(quote, text) {
  const q = chars(norm(quote));
  if (!q.length) return 'no';
  const t = norm(text);
  if (t.includes(q.join(''))) return 'yes';
  if (q.length < 8) return 'no';
  const grams = new Set();
  const ta = chars(t);
  for (let i = 0; i + 8 <= ta.length; i++) grams.add(ta.slice(i, i + 8).join(''));
  let hit = 0; let all = 0;
  for (let i = 0; i + 8 <= q.length; i++) { all++; if (grams.has(q.slice(i, i + 8).join(''))) hit++; }
  return all && hit / all >= 0.8 ? 'near' : 'no';
}

// ---------- 从原文里取材 ----------
const INNER = /心想|心里|心中|内心|觉得|想起|回忆起|意识到|暗想|感到一阵|不禁想/;

// 句子：按句末标点和换行切开（保留原样，便于逐字引用）
function sentencesOf(text) {
  const out = [];
  for (const para of String(text ?? '').split('\n')) {
    const p = para.replace(/^[\s　]+|[\s　]+$/g, '');
    if (!p) continue;
    for (const s of p.split(/(?<=[。！？!?])(?![”」』])|(?<=[。！？!?][”」』])/)) {
      const t = s.trim();
      if (t) out.push(t);
    }
  }
  return out;
}
// 能当引文的句子：去标点后 8–40 字
const quotable = (ss) => ss.filter((s) => { const n = chars(norm(s)).length; return n >= 8 && n <= 40; });
// 能改写成画面的句子：没有引号、没有心理词
const plain = (ss) => ss.filter((s) => !/[“”「」"]/.test(s) && !INNER.test(s) && chars(norm(s)).length >= 6);

const SURNAMES = '林周陈王李张刘赵黄吴徐孙胡朱何郭罗梁宋郑谢韩唐冯董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎潘杜戴钟汪田姜范姚谭廖邹熊陆郝孔崔秦顾侯邵孟钱汤尹黎贺龚';
const NOT_NAME = new Set('周围 周末 周身 周到 林子 树林 叶子 张开 张望 张嘴 紧张 黄色 黄昏 许多 也许 许久 任何 程度 钟点 钟头 钟声 陆续 陆地 何时 如何 何况 何必 谢谢 曾经 范围 顾客 照顾 回顾 钱包 黎明 苏醒 戴着 孙子 胡子 胡同 丁点 陈旧 陈列 郑重 有人 半天 自己 没有 不知 像是 照常 手指 还是 一直 回头 我们 你们 他们 她们 这时 那时 后来 只是 可是 但是 于是 已经 突然 忽然 现在 今天 明天 昨天 晚上 早上'.split(' '));
const GENERIC = new Set(['师父', '大哥', '老板', '大姐', '大爷', '老头', '先生', '小姐', '大家', '众人']);
const VERB_AFTER = '说问道把没看在笑点摇站走回将从已又也就才便却拿伸抬低转盯推拉愣接喊叫';

// 认人名（够演示用的粗办法）：常在句首、后面跟动作的两字词 + 常见姓开头的两字名 + 阿某；有「姓+名」的写法就用它当正式名字
export function detectPeople(texts) {
  const all = texts.join('\n');
  const start = new Map(); const two = new Map(); const three = new Map(); const ah = new Map();
  const inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  const re = new RegExp(`(?:^|[，。！？；：“”「」\\s　])([\\u4e00-\\u9fa5]{2})(?=[${VERB_AFTER}])`, 'gmu');
  let x;
  while ((x = re.exec(all))) { inc(start, x[1]); re.lastIndex = x.index + 1 + x[1].length; }
  const a = chars(all);
  for (let i = 0; i < a.length - 1; i++) {
    const w2 = a[i] + a[i + 1];
    if (!/^[一-龥]{2}$/.test(w2)) continue;
    inc(two, w2);
    if (i < a.length - 2 && /^[一-龥]$/.test(a[i + 2])) inc(three, w2 + a[i + 2]);
    if (a[i] === '阿') inc(ah, w2);
  }
  const ok2 = (w) => !NOT_NAME.has(w) && !/^[他她你我它这那哪谁每一不没只就也又还都很]/.test(w) && !/[上里下中前后边的了着过们]$/.test(w);
  const found = new Map();
  for (const [w, n] of start) if (n >= 3 && ok2(w)) found.set(w, two.get(w) || n);
  for (const [w, n] of ah) if (n >= 5 && ok2(w)) found.set(w, n);
  for (const [w, n] of two) {
    if (found.has(w) || n < 4 || !SURNAMES.includes(w[0]) || !ok2(w)) continue;
    let top = 0;
    for (const [w3, m] of three) if (w3.startsWith(w)) top = Math.max(top, m);
    if (top < 0.6 * n) found.set(w, n);
  }
  const people = [];
  for (const [w, n] of found) {
    // 正式名字：原文里出现过「姓 + 这个名字」
    let formal = w;
    for (const s of SURNAMES) if ((three.get(s + w) || 0) >= 1) { formal = s + w; break; }
    people.push({ name: formal, aliases: formal === w ? [] : [w], count: n });
  }
  people.sort((p, q) => q.count - p.count);
  return people.slice(0, 8);
}

const PLACE_WORDS = ['修理铺', '灯塔', '码头', '渡轮', '老街', '里屋', '仓库', '小仓', '车站', '医院', '学校', '客栈', '酒楼', '茶馆', '书房', '院子', '山洞', '大殿', '栈桥', '铺子', '巷子', '天台', '屋顶', '船舱', '甲板', '办公室', '教室', '宿舍', '厨房', '客厅'];
function detectPlaces(texts) {
  const all = texts.join('\n');
  const m = new Map();
  for (const w of PLACE_WORDS) { const n = all.split(w).length - 1; if (n >= 2) m.set(w, n); }
  const re = /(?:^|[，。！？“”\s　在到回去进出])([一-龥]{1,2}[港镇村城岛])/gmu;
  let x;
  while ((x = re.exec(all))) if (!/^[的了这那一个在到回去进出]/.test(x[1])) m.set(x[1], (m.get(x[1]) || 0) + 1);
  return [...m].filter(([, n]) => n >= 2).sort((p, q) => q[1] - p[1]).map(([w]) => w).slice(0, 8);
}

// 对白：“……”，说话人 = 同一段里引号前面最近出现的人名（或别名）
function dialogsOf(text, people) {
  const out = [];
  // 前面找不到名字（只写了「她」「他」）时，算这一章出场最多的那个人说的
  const lead = [...people].map((p) => ({ p, n: [p.name, ...p.aliases].reduce((k, nm) => k + String(text).split(nm).length - 1, 0) }))
    .sort((a, b) => b.n - a.n)[0];
  const fallback = lead && lead.n > 0 ? lead.p.name : null;
  for (const para of String(text ?? '').split('\n')) {
    const re = /[“「]([^”」]{2,40})[”」]/g;
    let x;
    while ((x = re.exec(para))) {
      const before = para.slice(Math.max(0, x.index - 30), x.index);
      // 只认「……说：“……”」这种真在说话的，「管她叫“丫头”」这种不算
      if (!/(?:[：:]|[说问道喊嚷]|[说问道喊][，,])\s*$/.test(before)) continue;
      if (chars(norm(x[1])).length < 3) continue;
      let who = null; let at = -1;
      for (const p of people) {
        for (const nm of [p.name, ...p.aliases]) {
          const k = before.lastIndexOf(nm);
          if (k > at) { at = k; who = p.name; }
        }
      }
      const line = x[1].replace(/[。]$/, '');
      who = who || fallback;
      if (who && chars(norm(line)).length >= 2) out.push({ who, line });
    }
  }
  return out;
}

// 读这一项目的「材料」：没隐藏的章（带显示章号）、原文（按需读）、人名、地点
async function loadBook(store, pid) {
  const data = await store.getChapters(pid);
  const visible = (data.chapters || []).filter((c) => !c.hidden);
  const texts = new Map();
  const text = async (cid) => {
    if (!texts.has(cid)) texts.set(cid, await store.getChapterText(pid, cid));
    return texts.get(cid);
  };
  for (const c of visible) await text(c.id);
  const bodyTexts = visible.filter((c) => c.kind === '正文' || !c.kind).map((c) => texts.get(c.id));
  let people = detectPeople(bodyTexts);
  const fill = ['店主', '邻居', '来客'];
  for (const f of fill) if (people.length < 3) people.push({ name: f, aliases: [], count: 0 });
  const places = detectPlaces(bodyTexts);
  const byId = new Map(visible.map((c) => [c.id, c]));
  const noToId = new Map(visible.map((c) => [c.no, c.id]));
  return { visible, byId, noToId, text, people, places, main: people[0].name };
}

const namesIn = (text, people) => people.filter((p) => [p.name, ...p.aliases].some((n) => text.includes(n)));
const surfaceOf = (text, p) => [p.name, ...p.aliases].filter((n) => text.includes(n)).sort((a, b) => text.split(b).length - text.split(a).length)[0] || p.name;
// 句子里的别名换成正式名字（摘要「主语用人物的正式名字」）
function formalize(s, people) {
  let out = String(s ?? '');
  for (const p of people) {
    for (const al of p.aliases) {
      if (!p.name.endsWith(al) || p.name === al) continue;
      const head = p.name.slice(0, p.name.length - al.length);
      out = out.replace(new RegExp(`(?<!${head})${al}`, 'g'), p.name);
    }
  }
  return out;
}

// ---------- read：一章一张卡 ----------
const HOOK_TYPES = ['悬念', '危机', '反转', '身份', '真相', '情感', '新人物', '其他'];
const LORE_KINDS = ['物品', '地点', '规则', '组织', '称号', '其他'];

export function makeCard(ch, text, idx, book, at) {
  const r = rngOf(ch.id + ch.hash);
  const ss = sentencesOf(text);
  const qs = quotable(ss);
  const ps = plain(ss);
  const here = namesIn(text, book.people);
  const lead = here[0] || book.people[0];
  const places = book.places.filter((p) => text.includes(p)).slice(0, 3);
  const qAt = (k) => qs.length ? qs[Math.min(qs.length - 1, Math.floor((k * qs.length) / 4))] : clip(norm(text), 20);
  // 每隔几章故意放一条对不上原文的引文（看「没对上原文」的样子）
  const off = idx % 4 === 3;
  const garble = (s) => { const a = chars(s); return a.length > 10 ? [...a.slice(0, 3), '忽然', ...a.slice(6, a.length - 4).reverse(), '了'].join('') : s + '那天'; };
  const quotes = [qAt(0), off ? garble(qAt(1)) : qAt(1), qAt(2), qAt(3)];
  const v = (q) => verifyQuote(q, text);
  const firstPlain = ps[0] || ss[0] || ch.title;
  const summary = clip(formalize(ps.slice(0, 3).join(''), book.people), 200);
  const dl = dialogsOf(text, book.people);
  const lastS = ss[ss.length - 1] || '';
  const card = {
    chapterId: ch.id, hash: ch.hash, promptVersion: CARD_VERSION, engine: 'mock', at,
    oneLine: clip(formalize(firstPlain, book.people).replace(/[。！？]$/, ''), 40),
    summary: summary || clip(`${lead.name}在这一章里遇上了「${ch.title}」这件事。`, 200),
    events: [0, 1, 2].slice(0, 2 + (idx % 2)).map((k) => ({
      what: clip(formalize((ps[k * 2] || ss[k] || ch.title).replace(/[。！？]$/, ''), book.people), 60),
      who: uniq(namesIn(ps[k * 2] || '', book.people).map((p) => p.name).concat(k === 0 ? [lead.name] : [])).slice(0, 3),
      importance: k === 0 ? 1 : 1 + Math.floor(r() * 3),
      quote: quotes[k],
      verified: v(quotes[k]),
    })),
    people: here.map((p) => ({ surface: surfaceOf(text, p), name: p.name, role: text.split(surfaceOf(text, p)).length - 1 >= 2 ? '出场' : '提到' })),
    places,
    changes: idx % 5 === 4 ? [{ who: lead.name, field: '知道了什么', to: clip(formalize(lastS, book.people).replace(/[。！？]$/, ''), 40), quote: quotes[3], verified: v(quotes[3]) }] : [],
    lore: idx % 3 === 1 && chars(ch.title).length <= 6 ? [{ name: ch.title, kind: pick(r, LORE_KINDS), desc: clip((ps[1] || firstPlain).replace(/[。！？]$/, ''), 60) }] : [],
    hook: (/[？?…—]$/.test(lastS) || idx % 2 === 0) ? clip(formalize(lastS, book.people).replace(/[。]$/, ''), 40) : '',
    highlights: idx % 2 === 1 ? [{ what: clip((ps[2] || firstPlain).replace(/[。！？]$/, ''), 40), quote: quotes[2], verified: v(quotes[2]) }] : [],
    lines: dl.slice(0, 2).map((d) => ({ who: d.who, line: clip(d.line, 40) })),
  };
  return card;
}

function pickChapters(book, params, cardsById) {
  const vis = book.visible;
  const scope = params?.scope || 'first';
  if (scope === 'rest') return vis.filter((c) => cardsById.get(c.id)?.hash !== c.hash);
  if (scope === 'range') {
    const i = params.from ? vis.findIndex((c) => c.id === params.from) : 0;
    const j = params.to ? vis.findIndex((c) => c.id === params.to) : vis.length - 1;
    return vis.slice(Math.max(0, i), (j < 0 ? vis.length - 1 : j) + 1);
  }
  return vis.slice(0, Math.max(1, Number(params?.count) || 30));
}

async function runRead(job, tools) {
  const { store } = tools;
  const pid = job.pid;
  const r = rngOf(job.id);
  const book = await loadBook(store, pid);
  const project = await store.getProject(pid);
  const failMode = String(project?.title || '').includes('出错');
  const cards = new Map((await store.listCards(pid)).map((c) => [c.chapterId, c]));
  const pickList = pickChapters(book, job.params || {}, cards);
  const todo = pickList.filter((c) => cards.get(c.id)?.hash !== c.hash); // 已有卡且 hash 一样的跳过
  const total = todo.length;
  tools.progress(0, total, total ? `正在读第 ${todo[0].no} 章` : '这一段都读过了，接着整理档案');
  const failed = [];
  let read = 0;
  // 卡上记引擎（规格 17.9 第 3 条），界面的读没读和真的一样
  const engine = ENGINE;
  for (let i = 0; i < todo.length; i++) {
    const c = todo[i];
    tools.progress(i, total, `正在读第 ${c.no} 章`);
    await step(tools, r);
    if (failMode && c.no === 5) {
      failed.push({ chapterId: c.id, message: '这一章 AI 没读出来，点「补读」再试一次' });
    } else {
      const idx = book.visible.indexOf(c);
      await store.saveCard(pid, { ...makeCard(c, await book.text(c.id), idx, book, store.now()), engine });
      read++;
    }
    tools.progress(i + 1, total, i + 1 < total ? `正在读第 ${todo[i + 1].no} 章` : `读完了 ${total} 章`);
  }
  tools.log(`演示通读：读了 ${read} 章，失败 ${failed.length} 章`);
  // 读完接着整理档案（同一个任务里，进度停在章数上，只换说明）
  const res = await buildBible(job, tools, book, { done: total, total });
  return { read, failed, characters: res.characters };
}

// ---------- bible：整理故事档案 ----------
const TRAITS = ['嘴硬心软，手上利索', '话少，习惯一个人扛', '爱操心，护短', '警惕，什么都先怀疑一遍', '直来直去，藏不住事'];
const VOICES = ['说话短，爱反问', '能用一个字就不用两个字', '絮叨，爱叫人小名', '慢条斯理，句句带刺', '张嘴就是大白话'];

async function buildBible(job, tools, book, { done = null, total = null } = {}) {
  const { store } = tools;
  const pid = job.pid;
  const r = rngOf(job.id + 'bible');
  const cards = await store.listCards(pid);
  if (!cards.length) throw oops('还没有读过的章，先通读几章再整理档案');
  const steps = ['正在整理人物', '正在写分段大纲', '正在写故事大纲', '正在核对名字像的人'];
  const say = async (k) => {
    if (done != null) tools.progress(done, total, steps[k]);
    else tools.progress(k, steps.length, steps[k]);
    await step(tools, r);
    if (done == null && wantsError(job.params) && k === 1) throw oops(ERR_TEXT);
  };
  const order = new Map(book.visible.map((c, i) => [c.id, i]));
  cards.sort((a, b) => (order.get(a.chapterId) ?? 1e9) - (order.get(b.chapterId) ?? 1e9));
  const noOf = (cid) => book.byId.get(cid)?.no ?? '?';

  // ① 人物：各章 people 汇总（正式名字相同的并成一个；通用称呼不拿来合并）
  await say(0);
  // 编剧删掉的人（bible.removed 里的名字或别名）不建、不并进别人（规格 15 节第 6 条）
  const removed0 = new Set(((await store.getBible(pid)).removed || []).map(String));
  const agg = new Map();
  for (const card of cards) {
    for (const p of card.people || []) {
      if (!p?.name) continue;
      if (removed0.has(p.name) || (p.surface && removed0.has(p.surface))) continue;
      const key = GENERIC.has(p.name) ? `${p.name}@${card.chapterId}` : p.name;
      if (!agg.has(key)) agg.set(key, { name: p.name, surfaces: new Set(), refs: [] });
      const g = agg.get(key);
      if (p.surface && p.surface !== p.name) g.surfaces.add(p.surface);
      if (!g.refs.includes(card.chapterId)) g.refs.push(card.chapterId);
    }
  }
  const list = [...agg.values()].sort((a, b) => b.refs.length - a.refs.length).slice(0, 10);
  const places = book.places;
  const gen = list.map((g, i) => {
    const mine = cards.filter((c) => g.refs.includes(c.chapterId));
    const evs = mine.flatMap((c) => (c.events || []).filter((e) => (e.who || []).includes(g.name)).map((e) => ({ from: c.chapterId, what: e.what })));
    const tl = [];
    for (const e of evs) if (!tl.some((t) => t.from === e.from) && tl.length < 4) tl.push({ from: e.from, what: clip(e.what, 30) });
    const co = new Map();
    for (const c of mine) for (const p of c.people || []) if (p.name !== g.name) co.set(p.name, co.get(p.name) || c.chapterId);
    const coName = [...co.keys()].sort((a, b) => (agg.get(b)?.refs.length || 0) - (agg.get(a)?.refs.length || 0))[0];
    const samples = mine.flatMap((c) => (c.lines || []).filter((l) => l.who === g.name).map((l) => l.line)).slice(0, 2);
    const place = places.find((p) => mine.some((c) => (c.places || []).includes(p))) || places[0] || '';
    return {
      name: g.name,
      aliases: [...g.surfaces],
      tier: i === 0 ? '主角' : i <= 2 ? '重要配角' : '配角',
      identity: place ? `常在${place}出现，第 ${noOf(g.refs[0])} 章起登场` : `第 ${noOf(g.refs[0])} 章起登场`,
      want: i === 0 ? `想弄清这一连串的事到底是谁在背后安排` : `想守住自己在意的人和事`,
      traits: TRAITS[i % TRAITS.length],
      voice: samples[0] ? `${VOICES[i % VOICES.length]}，常说「${clip(samples[0], 10)}」这样的话` : VOICES[i % VOICES.length],
      look: '',
      firstChapter: g.refs[0],
      chapterCount: g.refs.length,
      timeline: tl,
      relations: coName ? [{ with: coName, what: '常一起出场', from: co.get(coName) }] : [],
      samples,
      refs: g.refs,
    };
  });

  // ② 分段大纲：每 8 章一段
  await say(1);
  const arcs = [];
  for (let i = 0; i < cards.length; i += 8) {
    const part = cards.slice(i, i + 8);
    const first = book.byId.get(part[0].chapterId);
    const lastHook = [...part].reverse().find((c) => c.hook)?.hook || '';
    arcs.push({
      title: `第${['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'][arcs.length] || arcs.length + 1}段 · ${first?.title || ''}`,
      from: part[0].chapterId, to: part[part.length - 1].chapterId,
      summary: clip(part.map((c) => c.oneLine).filter(Boolean).slice(0, 4).join('；'), 160),
      conflict: lastHook ? clip(lastHook, 40) : `${gen[0]?.name || book.main}还要不要接着查下去`,
      edited: false,
    });
  }

  // ③ 一句话梗概 + 故事大纲
  await say(2);
  const main = gen[0]?.name || book.main;
  const logline = clip(`${main}在${places[0] || '这座城'}卷进一连串怪事，只能一步步弄清背后的真相。`, 60);
  const synopsis = clip(arcs.map((a) => `${a.title}：${a.summary}`).join('\n'), 800);

  // ④ 名字像的人 → 等编剧点
  await say(3);
  const loreAgg = new Map();
  for (const c of cards) for (const l of c.lore || []) if (l?.name && !loreAgg.has(l.name)) loreAgg.set(l.name, { ...l, firstChapter: c.chapterId });

  let out = { characters: 0, arcs: 0, asks: 0 };
  await store.patchBible(pid, (d) => {
    d.read = { count: cards.length, lastChapterId: cards[cards.length - 1].chapterId };
    d.edited = { logline: false, synopsis: false, ...(d.edited || {}) };
    if (!d.edited.logline) d.logline = logline;
    if (!d.edited.synopsis) d.synopsis = synopsis;
    // 人物：locked 的不动；edited 的只追加出场和时间线；其余整条重写（id 不变）
    d.characters = Array.isArray(d.characters) ? d.characters : [];
    const rm = new Set((d.removed || []).map(String));
    for (const g0 of gen) {
      if ([g0.name, ...g0.aliases].some((n) => rm.has(n))) continue;
      const g = { ...g0, aliases: g0.aliases.filter((n) => !rm.has(n)) };
      const ex = d.characters.find((c) => c.name === g.name || (c.aliases || []).includes(g.name) || (c.mergedFrom || []).includes(g.name));
      if (ex) {
        if (ex.locked) continue;
        if (ex.edited) {
          ex.refs = uniq([...(ex.refs || []), ...g.refs]);
          ex.chapterCount = ex.refs.length;
          for (const t of g.timeline) if (!(ex.timeline || []).some((x) => x.from === t.from)) (ex.timeline ||= []).push(t);
          continue;
        }
        Object.assign(ex, g, {
          name: ex.name,
          aliases: uniq([...(ex.aliases || []), ...g.aliases]).filter((n) => n !== ex.name),
          mergedFrom: ex.mergedFrom || [], edited: false, locked: false,
        });
      } else {
        d.characters.push({ id: store.newId('ch'), ...g, edited: false, locked: false, mergedFrom: [] });
      }
    }
    // 分段大纲：人改过的留着，其余换成新的
    const keepArcs = (d.arcs || []).filter((a) => a.edited);
    const oldByFrom = new Map((d.arcs || []).map((a) => [a.from, a]));
    d.arcs = [...keepArcs, ...arcs.filter((a) => !keepArcs.some((k) => k.from === a.from)).map((a) => ({ id: oldByFrom.get(a.from)?.id || store.newId('a'), ...a }))]
      .sort((a, b) => (order.get(a.from) ?? 0) - (order.get(b.from) ?? 0));
    // 设定
    d.lore = Array.isArray(d.lore) ? d.lore : [];
    for (const l of loreAgg.values()) {
      const ex = d.lore.find((x) => x.name === l.name);
      if (ex?.edited) continue;
      if (ex) Object.assign(ex, { kind: l.kind, desc: l.desc, firstChapter: l.firstChapter });
      else d.lore.push({ id: store.newId('l'), name: l.name, kind: l.kind, desc: l.desc, firstChapter: l.firstChapter, edited: false });
    }
    // 名字像的人（一个名字包含另一个，或同姓）：没问过的才问
    d.mergeAsks = Array.isArray(d.mergeAsks) ? d.mergeAsks : [];
    const cs = d.characters;
    for (let i = 0; i < cs.length; i++) {
      for (let j = i + 1; j < cs.length; j++) {
        const a = cs[i]; const b = cs[j];
        if (GENERIC.has(a.name) || GENERIC.has(b.name)) continue;
        const contain = a.name.includes(b.name) || b.name.includes(a.name);
        const sameSur = SURNAMES.includes(a.name[0]) && a.name[0] === b.name[0];
        if (!contain && !sameSur) continue;
        if (d.mergeAsks.some((m) => (m.a === a.id && m.b === b.id) || (m.a === b.id && m.b === a.id))) continue;
        d.mergeAsks.push({ id: store.newId('m'), a: a.id, b: b.id, reason: contain ? `「${b.name}」和「${a.name}」名字套在一起，可能是一个人` : `都姓${a.name[0]}，名字很像，可能是一个人`, state: 'ask' });
      }
    }
    out = { characters: d.characters.length, arcs: d.arcs.length, asks: d.mergeAsks.filter((m) => m.state === 'ask').length };
  });
  tools.log(`演示档案：人物 ${out.characters}，分段 ${out.arcs}，待确认 ${out.asks}`);
  return out;
}

async function runBible(job, tools) {
  const book = await loadBook(tools.store, job.pid);
  tools.progress(0, 4, '正在整理人物');
  return buildBible(job, tools, book);
}

// ---------- plan：出分集大纲 ----------
async function cardsMap(store, pid) {
  return new Map((await store.listCards(pid)).map((c) => [c.chapterId, c]));
}

// 一集的大纲字段（接/讲/钩从章节卡的 oneLine/hook 拼）
async function episodeFields(book, cards, chapterIds, prevHook, r, req) {
  const cs = chapterIds.map((id) => cards.get(id));
  const first = book.byId.get(chapterIds[0]);
  const last = book.byId.get(chapterIds[chapterIds.length - 1]);
  const one = async (id) => cards.get(id)?.oneLine || clip((plain(sentencesOf(await book.text(id)))[0] || '').replace(/[。！？]$/, ''), 40);
  const lastCard = cs[cs.length - 1];
  const people = uniq(cs.flatMap((c) => (c?.people || []).map((p) => p.name))).slice(0, 4);
  const places = uniq(cs.flatMap((c) => c?.places || [])).slice(0, 3);
  const notes = [];
  if (chapterIds.length > 1) notes.push(`把第 ${first.no}–${last.no} 章并成一集`);
  if (req) notes.push(clip(`按你的要求：${req}`, 40));
  const firstOne = clipAt(await one(chapterIds[0]), 28);
  const lastOne = chapterIds.length > 1 ? clipAt(await one(chapterIds[chapterIds.length - 1]), 28) : '';
  return {
    title: clip(first?.title || '无题', 12),
    chapters: chapterIds,
    pickup: prevHook == null ? '' : ensureEnd(prevHook ? `${clipAt(prevHook, 20)}，${clipAt(firstOne, 26)}` : firstOne),
    core: ensureEnd(lastOne ? `${firstOne}；后来${lastOne}` : firstOne),
    hook: clipAt(lastCard?.hook || (await one(chapterIds[chapterIds.length - 1])), 40),
    hookType: pick(r, HOOK_TYPES.slice(0, 6)),
    people: people.length ? people : [book.main],
    places: places.length ? places : book.places.slice(0, 1),
    notes: notes.slice(0, 3),
  };
}

// 把一串章切成集：count 是数字就切成正好那么多集，否则每 2–3 章一集
function chunk(ids, count, r) {
  const out = [];
  if (typeof count === 'number' && count > 0) {
    const n = Math.min(count, ids.length);
    for (let k = 0; k < n; k++) out.push(ids.slice(Math.floor((k * ids.length) / n), Math.floor(((k + 1) * ids.length) / n)));
    return out;
  }
  let i = 0;
  while (i < ids.length) {
    let size = r() < 0.5 ? 2 : 3;
    if (ids.length - i - size === 1) size += 1; // 别剩下孤零零的一章
    out.push(ids.slice(i, i + size));
    i += size;
  }
  return out;
}

async function runPlan(job, tools) {
  const { store } = tools;
  const pid = job.pid;
  const p = job.params || {};
  const r = rngOf(job.id);
  const mode = ['new', 'append', 'redo'].includes(p.mode) ? p.mode : 'new';
  const count = p.count === 'auto' || p.count == null || p.count === '' ? 'auto' : Math.max(1, Number(p.count) || 1);
  const book = await loadBook(store, pid);
  const cards = await cardsMap(store, pid);
  const vis = book.visible;
  const readList = vis.filter((c) => cards.has(c.id));
  const base = readList.length ? readList : vis;
  const iFrom = p.from ? vis.findIndex((c) => c.id === p.from) : vis.indexOf(base[0]);
  const iTo = p.to ? vis.findIndex((c) => c.id === p.to) : vis.indexOf(base[base.length - 1]);
  let range = vis.slice(Math.max(0, iFrom), (iTo < 0 ? vis.length - 1 : iTo) + 1);
  const cur = await store.getPlan(pid);
  if (mode === 'append') {
    const used = new Set((cur.episodes || []).flatMap((e) => e.chapters || []));
    const lastIdx = Math.max(-1, ...vis.map((c, i) => (used.has(c.id) ? i : -1)));
    range = vis.slice(lastIdx + 1, p.to ? (iTo < 0 ? vis.length : iTo + 1) : vis.length);
    if (typeof count === 'number') range = range.slice(0, Math.max(count, Math.round(count * 2.5)));
  }
  const body = range.filter((c) => c.kind === '正文' || !c.kind);
  const skipped = range.filter((c) => !(c.kind === '正文' || !c.kind)).map((c) => c.id);
  if (!body.length) throw oops(mode === 'append' ? '后面没有还没分集的章了' : '这一段里没有能分集的章，换个范围再试');
  const wantErr = String(p.instruction ?? p.requirements ?? '').includes('出错');

  // 按窗报进度（每窗约 30 章）
  const W = Math.max(1, Math.ceil(body.length / 30));
  for (let w = 0; w < W; w++) {
    const a = body[w * 30]; const b = body[Math.min(body.length, (w + 1) * 30) - 1];
    tools.progress(w, W, `正在排第 ${a.no}–${b.no} 章`);
    await step(tools, r);
    if (wantErr && w === 0) { await step(tools, r); throw oops(ERR_TEXT); }
  }
  tools.progress(W, W, '正在把分集方案写进大纲');

  // 先在锁外把各集的字段算好（要读原文），锁里只按最新的大纲排位置
  const lockedNow = mode === 'append' ? new Set() : new Set((cur.episodes || []).filter((e) => e.locked).flatMap((e) => e.chapters || []));
  const runs = [];
  let run = [];
  for (const c of body) {
    if (lockedNow.has(c.id)) { if (run.length) runs.push(run); run = []; continue; }
    run.push(c.id);
  }
  if (run.length) runs.push(run);
  const totalIds = runs.reduce((n, x) => n + x.length, 0);
  let groups = [];
  if (typeof count === 'number') {
    // 正好 count 集：按各段的章数分配集数
    let left = count;
    runs.forEach((x, i) => {
      const n = i === runs.length - 1 ? left : Math.max(1, Math.round((count * x.length) / totalIds));
      left -= n;
      groups.push(...chunk(x, Math.max(1, n), r));
    });
  } else {
    for (const x of runs) groups.push(...chunk(x, 'auto', r));
  }
  // 每集的「接」拼上前一集的钩：先按最后的顺序排一遍（new/redo：锁定的集和新集按章节位置混排；append：接在最后一集后面）
  const order = new Map(vis.map((c, i) => [c.id, i]));
  const posOf = (chs) => order.get((chs || [])[0]) ?? 1e9;
  const seq = mode === 'append'
    ? [...(cur.episodes || []).map((e) => ({ old: e })), ...groups.map((g) => ({ g }))]
    : [...(cur.episodes || []).filter((e) => e.locked).map((e) => ({ old: e })), ...groups.map((g) => ({ g }))]
      .sort((a, b) => posOf(a.old ? a.old.chapters : a.g) - posOf(b.old ? b.old.chapters : b.g));
  const fields = [];
  let prevHook = null;
  for (const x of seq) {
    if (x.old) { prevHook = x.old.hook || ''; continue; }
    const f = await episodeFields(book, cards, x.g, prevHook, r, p.requirements);
    fields.push(f);
    prevHook = f.hook;
  }
  const decided = [
    `范围是第 ${body[0].no}–${body[body.length - 1].no} 章，${typeof count === 'number' ? `按你说的分成 ${groups.length} 集` : `大约每 2–3 章一集，分了 ${groups.length} 集`}。`,
    skipped.length ? `有 ${skipped.length} 章不是正文（像序、感言），没有用。` : '开头直接从第一件怪事讲起，铺垫的段落压缩掉了。',
    `每集按 ${Number(p.episodeSec) || 120} 秒写，结尾都停在钩子上。`,
  ];

  let added = 0; let totalEps = 0;
  const engine = ENGINE;
  const oldFree = mode === 'append' ? [] : (cur.episodes || []).filter((e) => !e.locked);
  await store.patchPlan(pid, (d) => {
    d.episodes = Array.isArray(d.episodes) ? d.episodes : [];
    let nextId = Number(d.nextId) || 1;
    for (const e of d.episodes) { const m = /^e(\d+)$/.exec(e.id || ''); if (m) nextId = Math.max(nextId, Number(m[1]) + 1); }
    const fresh = fields.map((f) => ({ id: `e${pad3(nextId++)}`, no: 0, ...f, targetSec: Number(p.episodeSec) || 120, locked: false, link: { state: 'unknown', note: '' }, planHash: '', engine }));
    if (mode === 'append') {
      d.episodes.push(...fresh);
    } else {
      // 锁定的集留在原来的章节位置
      const locked = d.episodes.filter((e) => e.locked);
      const pos = (e) => order.get((e.chapters || [])[0]) ?? 1e9;
      d.episodes = [...locked, ...fresh].sort((a, b) => pos(a) - pos(b));
    }
    d.nextId = nextId;
    d.params = { from: body[0].id, to: body[body.length - 1].id, episodeSec: Number(p.episodeSec) || 120, count, requirements: String(p.requirements || '') };
    d.decided = decided;
    d.skipped = mode === 'append' ? uniq([...(d.skipped || []), ...skipped]) : skipped;
    added = fresh.length;
    totalEps = d.episodes.length;
  }, mode === 'append' ? undefined : { keepPrev: true });
  // 演示任务不沿用旧集 id：旧的没锁的集有剧本的，都列成「对不上」（和真任务的结果形状一样，17.8 第 2 条）
  const unmatched = [];
  for (const o of oldFree) {
    let has = false;
    try { has = !!(await store.getScript(pid, o.id)); } catch { has = true; }
    if (has) unmatched.push({ episodeId: o.id, no: o.no ?? null, title: o.title || '' });
  }
  tools.log(`演示分集：新出 ${added} 集，共 ${totalEps} 集`);
  return { added, total: totalEps, reused: 0, unmatched };
}

// ---------- planOne：重出一集的大纲 ----------
async function runPlanOne(job, tools) {
  const { store } = tools;
  const p = job.params || {};
  const r = rngOf(job.id);
  const book = await loadBook(store, job.pid);
  const cards = await cardsMap(store, job.pid);
  const plan0 = await store.getPlan(job.pid);
  const ep0 = (plan0.episodes || []).find((e) => e.id === p.episodeId);
  if (!ep0) throw oops('找不到这一集，可能刚被删掉了。刷新一下。');
  if (ep0.locked) throw oops('这一集锁着，先解锁');
  tools.progress(0, 2, `正在重出第 ${ep0.no} 集`);
  await step(tools, r);
  if (wantsError(p)) throw oops(ERR_TEXT);
  tools.progress(1, 2, `正在重出第 ${ep0.no} 集`);
  await step(tools, r);
  // 换一种说法：标题换成最后一章的、接讲钩换角度
  const ids = ep0.chapters || [];
  const lastCh = book.byId.get(ids[ids.length - 1]);
  const mid = cards.get(ids[Math.floor(ids.length / 2)]);
  const lead = (ep0.people || [])[0] || book.main;
  const instr = String(p.instruction || '').trim();
  const alt = {
    title: clip(lastCh && lastCh.title !== ep0.title ? lastCh.title : `${ep0.title}（另一种讲法）`, 14),
    pickup: ep0.no > 1 ? ensureEnd(`开场先给${lead}一个特写：${clipAt(ep0.pickup || mid?.oneLine || '', 30)}`) : '',
    core: ensureEnd(`换个角度讲：${clipAt(mid?.summary || ep0.core, 50)}`),
    hook: clipAt([...ids].reverse().map((id) => cards.get(id)?.hook).find(Boolean) || ep0.hook, 40),
    hookType: HOOK_TYPES[(HOOK_TYPES.indexOf(ep0.hookType) + 1 + Math.floor(r() * 3)) % 6],
    people: ep0.people || [], places: ep0.places || [],
    notes: [instr ? clip(`按你说的「${instr}」重出了这一集`, 40) : '换了一种讲法，开头更快进事'],
  };
  let before = null;
  const engine = ENGINE;
  alt.engine = engine;
  await store.patchPlan(job.pid, (d) => {
    const ep = (d.episodes || []).find((e) => e.id === p.episodeId);
    if (!ep) throw oops('找不到这一集，可能刚被删掉了。刷新一下。');
    if (ep.locked) throw oops('这一集锁着，先解锁');
    before = clone(ep);
    Object.assign(ep, alt);
  });
  tools.progress(2, 2, '重出好了');
  return { episodeId: p.episodeId, before, engine };
}

// ---------- links：检查钩子链 ----------
async function runLinks(job, tools) {
  const { store } = tools;
  const p = job.params || {};
  const r = rngOf(job.id);
  const plan = await store.getPlan(job.pid);
  const eps = plan.episodes || [];
  if (!eps.length) throw oops('还没有分集大纲，先出分集方案');
  if (p.fix) {
    const i = eps.findIndex((e) => e.id === p.fix);
    if (i < 0) throw oops('找不到这一集，可能刚被删掉了。刷新一下。');
    if (i === 0) throw oops('第 1 集前面没有上一集，不用接');
    tools.progress(0, 1, `正在给第 ${eps[i].no} 集想一个新的开头`);
    await step(tools, r);
    if (wantsError(p)) throw oops(ERR_TEXT);
    const prev = eps[i - 1];
    const lead = (eps[i].people || [])[0] || (prev.people || [])[0] || '主角';
    const newPickup = `紧接上集：${clipAt(String(prev.hook || '').replace(/[。！？]$/, ''), 24)}，${lead}愣在原地，下一步只能硬着头皮往前走。`;
    tools.progress(1, 1, '想好了');
    return { episodeId: p.fix, newPickup };
  }
  for (let i = 0; i < eps.length; i++) {
    tools.progress(i, eps.length, `正在看第 ${eps[i].no} 集接没接住`);
    await step(tools, r);
    if (wantsError(p) && i === Math.floor(eps.length / 2)) throw oops(ERR_TEXT);
  }
  // 检查时看到的「上一集 id + 钩 → 这一集的接」：写回时这一对已经变了（编剧在检查过程中改了接或钩、挪了集）
  // 就不写这一集的 link，留着 store 重算出来的 unknown（不然会把旧的结论盖到新写的接上，K3 验收发现）
  const seen = new Map(eps.map((e, i) => [e.id, JSON.stringify([i > 0 ? eps[i - 1].id : null, i > 0 ? eps[i - 1].hook || '' : '', e.pickup || ''])]));
  let ok = 0; let warn = 0;
  await store.patchPlan(job.pid, (d) => {
    ok = 0; warn = 0;
    (d.episodes || []).forEach((e, i) => {
      const now = JSON.stringify([i > 0 ? d.episodes[i - 1].id : null, i > 0 ? d.episodes[i - 1].hook || '' : '', e.pickup || '']);
      if (seen.get(e.id) !== now) return;
      if (i > 0 && i % 4 === 3) {
        const prev = d.episodes[i - 1];
        e.link = { state: 'warn', note: `上一集停在「${clipAt(prev.hook, 16)}」，这一集开头没有回应它。` };
        warn++;
      } else {
        e.link = { state: 'ok', note: '' };
        ok++;
      }
    });
  });
  tools.progress(eps.length, eps.length, `查完了：${ok} 处接上了，${warn} 处没接住`);
  return { ok, warn };
}

// ---------- write：写剧本 ----------
const SFX = ['门被风推开，吱呀一声', '远处一声汽笛', '脚步声由远及近', '一声闷响', '雨点打在铁皮上'];
const NEW_ACTS = ['停了一下，回头看了一眼门口。', '把手里的东西攥紧了，指节发白。', '深吸一口气，推开门。', '盯着桌上那样东西，半天没动。'];
const NEW_LINES = ['谁？', '先别出声。', '你也看见了？', '再等等。'];
const END_LINES = ['这到底是谁干的？', '怎么会是你？', '……还有下一封？', '你早就知道了？'];

// 按这一集的大纲和那几章的原文，拼一份规格第 3 节格式的整集纯文本
async function episodeText(book, ep, r) {
  const ids = (ep.chapters || []).filter((id) => book.byId.has(id));
  if (!ids.length) throw oops('这一集的大纲里没有章，先在分集大纲里给它选几章');
  const pools = new Map();
  for (const id of ids) {
    const t = await book.text(id);
    pools.set(id, { acts: plain(sentencesOf(t)).filter((s) => chars(norm(s)).length <= 40), talks: dialogsOf(t, book.people), a: 0, d: 0 });
  }
  const people = (ep.people || []).filter(Boolean);
  const lead = people[0] || book.main;
  const n = 10 + Math.floor(r() * 3); // 10–12 条
  const newAt = new Set([Math.floor(n / 2), ...(r() < 0.5 ? [n - 3] : [])]);
  const split = Math.ceil(n / 2);
  const places = [...(ep.places || []), ...book.places];
  const place1 = places[0] || '屋里';
  const place2 = places.find((x) => x !== place1) || place1;
  const L = [];
  L.push(`第${ep.no}集｜${ep.title || ''}`);
  L.push(`接：${ep.pickup || ''}`);
  L.push(`讲：${ep.core || ''}`);
  L.push(`钩：${ep.hook || ''}`);
  L.push('');
  L.push(`场1｜内｜${place1}｜夜｜现在`);
  for (let j = 0; j < n; j++) {
    if (j === split) { L.push(''); L.push(`场2｜外｜${place2}｜晨`); }
    const cid = ids[Math.min(ids.length - 1, Math.floor((j * ids.length) / n))];
    const pool = pools.get(cid);
    const isNew = newAt.has(j) && j !== n - 1;
    const tag = isNew ? '〔新编〕' : `〔第${book.byId.get(cid).no}章〕`;
    const lines = [];
    if (isNew) {
      lines.push(`△ ${lead}${pick(r, NEW_ACTS)}`);
      lines.push(`${lead}：${pick(r, NEW_LINES)}`);
    } else {
      if (j === n - 1) {
        // 最后一条停在大纲的钩子上：钩子当画面，再补一句问话收住
        const hook = String(ep.hook || '').trim().replace(/[。]$/, '') || `${lead}发现事情还没完`;
        lines.push(`△ ${ensureEnd(hook)}`);
        lines.push(`${lead}：${pick(r, END_LINES)}`);
      } else {
        const act = pool.acts.length ? pool.acts[pool.a++ % pool.acts.length] : '';
        lines.push(`△ ${ensureEnd(clipAt(act || `${lead}站在${place1}门口，没有出声。`, 36))}`);
        if (j === 0) lines.push(`字幕：${ep.title || '第一夜'}`);
        const talk = pool.d < pool.talks.length && j % 3 !== 2 ? pool.talks[pool.d++] : null;
        if (talk) lines.push(`${talk.who}：${clipAt(talk.line, 30)}`);
        if (j % 4 === 2) lines.push(`音效：${pick(r, SFX)}`);
      }
    }
    L.push(`【${j + 1}】${tag}`);
    L.push(...lines);
  }
  L.push('');
  L.push(`（第${ep.no}集完）`);
  return L.join('\n') + '\n';
}

// 旧稿里锁定的条：按原来的条号就近放回（规格 6.4）
function putBackLocked(scenes, old) {
  if (!old) return scenes;
  const flat = [];
  for (const sc of old.scenes || []) for (const b of sc.beats || []) flat.push(b);
  const locked = flat.map((b, k) => ({ b, k })).filter((x) => x.b.locked);
  for (const { b, k } of locked) {
    let left = k;
    let placed = false;
    for (const sc of scenes) {
      if (left <= sc.beats.length) { sc.beats.splice(left, 0, clone(b)); placed = true; break; }
      left -= sc.beats.length;
    }
    if (!placed) scenes[scenes.length - 1].beats.push(clone(b));
  }
  return scenes;
}

async function runWrite(job, tools) {
  const { store } = tools;
  const pid = job.pid;
  const p = job.params || {};
  const ids = Array.isArray(p.episodeIds) ? p.episodeIds.filter(Boolean) : [];
  if (!ids.length) throw oops('没选要写哪几集');
  const r = rngOf(job.id);
  const book = await loadBook(store, pid);
  const total = ids.length;
  // 接着跑时跳过这个任务已经写完的集（和真任务一样：progress.doneIds + aiRef.jobId，规格 17.8 第 1 条）
  const doneIds = new Set((Array.isArray(job.progress?.doneIds) ? job.progress.doneIds : []).filter((id) => ids.includes(id)));
  for (const eid of ids) {
    try { const s0 = await store.getScript(pid, eid); if (s0?.aiRef?.jobId === job.id) doneIds.add(eid); } catch { /* 照常写 */ }
  }
  const engine = ENGINE;
  const durs = []; // 这次写成的各集用了几秒（etaSec，规格 18.2 第 6 条）
  const prog = (done, note) => tools.progress({ done, total, note, doneIds: [...doneIds], etaSec: writeEta(total - done, durs) });
  const written = ids.filter((id) => doneIds.has(id)); const failed = [];
  for (let i = 0; i < ids.length; i++) {
    const eid = ids[i];
    if (doneIds.has(eid)) continue;
    const plan = await store.getPlan(pid);
    const ep = (plan.episodes || []).find((e) => e.id === eid);
    prog(i, `正在写第 ${ep?.no ?? i + 1} 集`);
    const t0 = Date.now();
    await step(tools, r);
    if (!ep) { failed.push({ episodeId: eid, message: '分集大纲里找不到这一集，可能刚被删掉了' }); prog(i + 1); continue; }
    const old = await store.getScript(pid, eid);
    if (old?.status === 'final') { failed.push({ episodeId: eid, message: '这一集已经定稿，没有重写' }); prog(i + 1); continue; }
    const text = await episodeText(book, ep, r);
    await typing(tools, text, r, { stopAt: wantsError(p) && i === 0 ? Math.floor(chars(text).length / 2) : Infinity });
    await step(tools, r);
    const parsed = parseEpisodeText(text, { noToChapterId: book.noToId });
    const nBeats = parsed.scenes.reduce((k, sc) => k + sc.beats.length, 0);
    if (nBeats < 6 || !parsed.scenes.length) throw oops(ERR_TEXT);
    const prevEp = plan.episodes[plan.episodes.indexOf(ep) - 1];
    const prevTail = !!(prevEp && (await store.getScript(pid, prevEp.id)));
    const chapterChars = (ep.chapters || []).reduce((k, id) => k + (book.byId.get(id)?.chars || 0), 0);
    let skippedFinal = false;
    await store.patchScript(pid, eid, (d) => {
      if (d?.status === 'final') { skippedFinal = true; return false; } // 写的过程中被定稿了
      const scenes = parsed.scenes.map((sc) => ({
        id: store.newId('s'), io: sc.io || '', place: sc.place || '', time: sc.time || '', tag: sc.tag || '',
        beats: sc.beats.map((b) => ({ id: store.newId('b'), text: b.text, sec: b.sec ?? null, src: b.src ?? null, fidelity: b.fidelity === 'new' ? 'new' : 'orig', origin: 'ai', locked: false })),
      }));
      putBackLocked(scenes, d);
      const alive = new Set(scenes.flatMap((sc) => sc.beats.map((b) => b.id)));
      return {
        ...(d || {}),
        episodeId: eid, status: 'draft',
        title: parsed.title ?? ep.title, pickup: parsed.pickup ?? ep.pickup, core: parsed.core ?? ep.core, hook: parsed.hook ?? ep.hook,
        scenes,
        suggestions: (d?.suggestions || []).filter((g) => alive.has(g.beatId)),
        notes: (d?.notes || []).filter((x) => alive.has(x.beatId)),
        aiRef: { chapters: ep.chapters || [], chars: chapterChars, people: (ep.people || []).length, prevTail, jobId: job.id, at: store.now(), engine },
        basedOnPlanHash: ep.planHash || '',
      };
    }, { by: 'ai', snapshotLabel: 'AI 重写之前' });
    if (skippedFinal) failed.push({ episodeId: eid, message: '这一集已经定稿，没有重写' });
    else { written.push(eid); doneIds.add(eid); durs.push((Date.now() - t0) / 1000); }
    prog(i + 1, i + 1 < total ? `正在写第 ${(plan.episodes.find((e) => e.id === ids[i + 1])?.no) ?? i + 2} 集` : `写完了 ${written.length} 集`);
  }
  tools.log(`演示写剧本：写了 ${written.length} 集，跳过 ${failed.length} 集`);
  return { written, failed };
}

// ---------- 改稿三件：rewrite / revise / review ----------
const TAILS = ['，听见没？', '，你说是不是？', '，就这么定了。', '，别再问了。'];

// 改短一点、口语一点（整条，一行一行改）
export function loosen(text, r) {
  const out = String(text).split('\n').map((l) => {
    const p = parseLine(l);
    if (!p) return l;
    if (p.type === 'action') {
      const parts = p.text.split(/[，；]/).filter(Boolean);
      let t = parts.length > 2 ? parts.slice(0, 2).join('，') : p.text;
      t = t.replace(/(慢慢|一点点|轻轻|一下一下)地?/g, '');
      return `△ ${ensureEnd(t.replace(/[。]+$/, ''))}`;
    }
    if (p.type === 'dialog') {
      const parts = p.text.split(/[，]/).filter(Boolean);
      let t = parts.length > 2 ? parts.slice(0, 2).join('，') : p.text;
      if (!/[？！?!…]$/.test(t)) t = t.replace(/[。]$/, '') + pick(r, TAILS);
      return `${p.who}${p.how ? `（${p.how}）` : ''}${p.voice || ''}：${t}`;
    }
    return l;
  });
  let res = out.join('\n');
  if (res === text) res = String(text).replace(/[。]?$/, '') + '——就这样。';
  return res;
}
// 只改选中的一小段
function loosenPart(seg, r) {
  let t = seg.replace(/(慢慢|一点点|轻轻|一下一下|猛地|一下子|忽然|突然)地?/g, '');
  if (t === seg) {
    const parts = seg.split(/[，]/);
    t = parts.length > 2 ? parts.slice(0, 2).join('，') + (/[。！？]$/.test(seg) ? seg.slice(-1) : '') : seg.replace(/[。！？]?$/, (m) => pick(r, ['，就这样', '，没别的']) + (m || ''));
  }
  return t;
}

function findBeat(script, beatId) {
  let k = 0;
  for (const sc of script?.scenes || []) for (const b of sc.beats || []) { k++; if (b.id === beatId) return { beat: b, no: k, scene: sc }; }
  return null;
}
const flatBeats = (s) => (s?.scenes || []).flatMap((sc) => sc.beats || []);

async function mustEditable(store, pid, eid) {
  const s = await store.getScript(pid, eid);
  if (!s) throw oops('这一集还没写，先写出来再改');
  if (s.status === 'final') throw oops('这一集已经定稿，先取消定稿');
  return s;
}

async function runRewrite(job, tools) {
  const { store } = tools;
  const p = job.params || {};
  const r = rngOf(job.id);
  const s = await mustEditable(store, job.pid, p.episodeId);
  const hit = findBeat(s, p.beatId);
  if (!hit) throw oops('找不到这一条，可能刚被删掉了。刷新一下。');
  if (hit.beat.locked) throw oops('这一条锁着，先解锁再让 AI 改');
  tools.progress(0, 1, `正在改第 ${hit.no} 条`);
  await step(tools, r);
  const oldText = hit.beat.text || '';
  const len = oldText.length;
  const sel = p.selection && Number.isFinite(Number(p.selection.start)) && Number.isFinite(Number(p.selection.end))
    ? { start: Math.max(0, Math.min(len, Number(p.selection.start))), end: Math.max(0, Math.min(len, Number(p.selection.end))) } : null;
  const useSel = sel && sel.end > sel.start && !(sel.start === 0 && sel.end === len);
  const newPart = useSel ? loosenPart(oldText.slice(sel.start, sel.end), r) : loosen(oldText, r);
  const newText = useSel ? oldText.slice(0, sel.start) + newPart + oldText.slice(sel.end) : newPart;
  const label = String(p.label || '').trim();
  const instruction = String(p.instruction || '').trim();
  const why = clip(`${label || instruction ? `照「${label || instruction}」改的：` : ''}把长句拆短，读起来更像人说的话。`, 60);
  const out = `原因：${why}\n\n${newPart}`;
  await typing(tools, out, r, { stopAt: wantsError(p) ? Math.floor(chars(out).length / 2) : Infinity });
  const gid = store.newId('g');
  await store.patchScript(job.pid, p.episodeId, (d) => {
    if (!d) throw oops('这一集刚被删掉了');
    if (d.status === 'final') throw oops('这一集已经定稿，先取消定稿');
    if (!findBeat(d, p.beatId)) throw oops('找不到这一条，可能刚被删掉了。刷新一下。');
    (d.suggestions ||= []).push({
      id: gid, kind: 'edit', beatId: p.beatId, label: label || clip(instruction, 12) || '改一改', instruction,
      oldText, newText, why, state: 'open', at: store.now(), jobId: job.id,
    });
  }, { by: 'ai' });
  tools.progress(1, 1, '改好了');
  return { suggestionId: gid };
}

async function runRevise(job, tools) {
  const { store } = tools;
  const p = job.params || {};
  const r = rngOf(job.id);
  await mustEditable(store, job.pid, p.episodeId);
  tools.progress(0, 1, '正在按你的要求看整集');
  await wait(tools, 900 + Math.floor(r() * 300));
  if (wantsError(p)) throw oops(ERR_TEXT);
  const instruction = String(p.instruction || '').trim();
  const label = clip(instruction || '整集改一改', 12);
  let say = ''; let count = 0;
  await store.patchScript(job.pid, p.episodeId, (d) => {
    if (!d) throw oops('这一集刚被删掉了');
    if (d.status === 'final') throw oops('这一集已经定稿，先取消定稿');
    const all = flatBeats(d).map((b, k) => ({ b, no: k + 1 }));
    const free = all.filter((x) => !x.b.locked); // 跳过锁定的条
    if (!free.length) { say = '这一集的条都锁着，我没动。'; count = 0; return false; }
    const at = (want) => free.find((x) => x.no >= want) || free[free.length - 1];
    const used = new Set();
    const choose = (want) => { let x = at(want); if (used.has(x.b.id)) x = free.find((y) => !used.has(y.b.id)); if (x) used.add(x.b.id); return x; };
    const ed = choose(2); const ad = choose(5); const rm = free.length >= 4 ? choose(7) : null;
    const now = store.now();
    const list = [];
    if (ed) list.push({ id: store.newId('g'), kind: 'edit', beatId: ed.b.id, label, instruction, oldText: ed.b.text, newText: loosen(ed.b.text, r), why: '句子拆短了，台词更口语。', state: 'open', at: now, jobId: job.id });
    const lead = speakerOf(d) || '她';
    if (ad) list.push({ id: store.newId('g'), kind: 'add', beatId: ad.b.id, label, instruction, oldText: '', newText: `△ ${lead}${pick(r, NEW_ACTS)}\n${lead}：${pick(r, NEW_LINES)}`, why: '这里缺一个停顿，让观众跟上。', state: 'open', at: now, jobId: job.id });
    if (rm && rm !== ed && rm !== ad) list.push({ id: store.newId('g'), kind: 'remove', beatId: rm.b.id, label, instruction, oldText: rm.b.text, newText: '', why: '这一条和前后说的是一回事，删掉节奏更紧。', state: 'open', at: now, jobId: job.id });
    (d.suggestions ||= []).push(...list);
    count = list.length;
    const parts = [];
    if (ed) parts.push(`我改了第 ${ed.no} 条`);
    if (ad) parts.push(`在第 ${ad.no} 条后面加了一条`);
    if (list.some((g) => g.kind === 'remove')) parts.push(`建议删掉第 ${rm.no} 条`);
    say = parts.join('，') + '。';
  }, { by: 'ai' });
  tools.progress(1, 1, '看完了');
  return { say, count };
}
function speakerOf(script) {
  for (const b of flatBeats(script)) for (const ln of parseLines(b.text)) if (ln.type === 'dialog') return ln.who;
  return null;
}

async function runReview(job, tools) {
  const { store } = tools;
  const p = job.params || {};
  const r = rngOf(job.id);
  await mustEditable(store, job.pid, p.episodeId);
  tools.progress(0, 1, '正在审这一集');
  await wait(tools, 900 + Math.floor(r() * 300));
  if (wantsError(p)) throw oops(ERR_TEXT);
  let count = 0;
  await store.patchScript(job.pid, p.episodeId, (d) => {
    if (!d) throw oops('这一集刚被删掉了');
    if (d.status === 'final') throw oops('这一集已经定稿，先取消定稿');
    const beats = flatBeats(d);
    if (!beats.length) return false;
    const notes = [];
    // ① 最长的一句台词：带现成改法（不挑锁定的条，免得「照改」动到它）
    let best = null;
    const lastBeat = beats[beats.length - 1];
    for (const b of beats) {
      if (b.locked || (b === lastBeat && beats.length > 1)) continue;
      for (const ln of parseLines(b.text)) if (ln.type === 'dialog' && (!best || ln.text.length > best.ln.text.length)) best = { b, ln };
    }
    if (!best) {
      const b = beats.find((x) => !x.locked && x !== lastBeat && parseLines(x.text).some((l) => l.type === 'action'));
      if (b) best = { b, ln: parseLines(b.text).find((l) => l.type === 'action') };
    }
    if (best) {
      const quote = clip(best.ln.text, 12);
      const short = best.ln.text.split(/[，]/)[0];
      const shorter = short !== best.ln.text ? short.replace(/[。]$/, '') + '。' : clip(best.ln.text, Math.max(2, Math.ceil(chars(best.ln.text).length * 0.6))) + '……';
      const fix = best.b.text.split('\n').map((l) => (l === best.ln.raw ? l.replace(best.ln.text, shorter) : l)).join('\n');
      notes.push({ id: store.newId('n'), beatId: best.b.id, level: '提醒', kind: best.ln.type === 'dialog' ? '台词' : '节奏', quote: best.b.text.includes(quote) ? quote : '', note: '这句有点长，一口气说下来会赶。', why: '观众跟不上太长的句子，短一点更有劲。', fix: fix !== best.b.text ? fix : null, state: 'open', jobId: job.id });
    }
    // ② 最后一条：钩子，不带改法
    const last = beats[beats.length - 1];
    const lastLn = parseLines(last.text).slice(-1)[0];
    if (lastLn) {
      const q = clip(lastLn.text, 10);
      notes.push({ id: store.newId('n'), beatId: last.id, level: '提醒', kind: '钩子', quote: last.text.includes(q) ? q : '', note: '结尾这句可以再狠一点，让人想看下一集。', why: '钩子停在情绪最高的地方，追剧的人才会点下一集。', fix: null, state: 'open', jobId: job.id });
    }
    // ③ 有心理词的画面（或第三条随机一条）：拍不了
    const inner = beats.find((b) => !b.locked && b !== best?.b && parseLines(b.text).some((l) => l.type === 'action' && INNER.test(l.text)));
    if (inner) {
      const ln = parseLines(inner.text).find((l) => l.type === 'action' && INNER.test(l.text));
      const m = ln.text.match(INNER);
      notes.push({ id: store.newId('n'), beatId: inner.id, level: '要改', kind: '拍不了', quote: m[0], note: `「${m[0]}」是心理活动，镜头拍不出来。`, why: '观众看不见人物心里想什么。', fix: null, state: 'open', jobId: job.id });
    }
    // 原来没处理的批注清掉，换成这次的（处理过的留着）
    d.notes = (d.notes || []).filter((n) => n.state !== 'open').concat(notes.slice(0, 8));
    count = notes.length;
  }, { by: 'ai' });
  tools.progress(1, 1, `审完了，提了 ${count} 条`);
  return { count };
}

// ---------- 注册 ----------
const HANDLERS = {
  read: runRead, bible: runBible, plan: runPlan, planOne: runPlanOne, links: runLinks,
  write: runWrite, rewrite: runRewrite, revise: runRevise, review: runReview,
};

export function register(jobs, ctx) { // eslint-disable-line no-unused-vars
  for (const [type, fn] of Object.entries(HANDLERS)) jobs.register(type, fn);
}

export default { register };

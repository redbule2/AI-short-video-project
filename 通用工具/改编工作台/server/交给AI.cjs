'use strict';
/* 小说改编交给 AI 的「一轮」（12-14 起：小说改编不再自己在后台叫 AI，一律走软件的 AI 任务，交给谁、在哪个对话里都看得见）。
   两头共用这一份：
   - 改编的后台（server/ai/hand.mjs，ESM 用 createRequire 拿）：同时要问的几份活拼成一份任务书（bookText），
     做完以后读这一轮的 答卷.md，照【第N份】拆开（splitReply），一份一份交回给问的那一处。
   - 本机服务（.agents/skills/annotate-live/jobs.js，经 server/接入.cjs 调 register）：多一件事「改编」。
     任务书从改编的后台写好的那个文件读（读完就删）；回复只查样子（每一份都在、要 JSON 的读得出），
     内容对不对、要不要再问归改编的后台管。交给人的（给我提示词、豆包工作、Codex 转交的）样子不对就接着等 AI 改好再交。
   require 和 register 都只是摆几个函数，不读盘、不开进程（本机服务的命令行子命令也会加载它）。 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const 事 = '改编';
const 项目 = '.改编';          // 书放在 项目\.改编：一轮一个文件夹，在 项目\.改编\历史记录\AI任务 里
const TMP = '.交给AI';         // 放书的文件夹里：这一轮的任务书先写在这儿，本机服务开工时读走就删
const MAX_ITEMS = 40;          // 一轮最多几份（hand.mjs 的分档最多 20，这里留够）
const ROUND_RE = /^[A-Za-z0-9_-]{6,40}$/;
const ID_RE = /^第\d{1,2}份$/;

const str = v => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim();
const clip = (s, n) => { const a = [...str(s)]; return a.length > n ? a.slice(0, n).join('') : a.join(''); };
const idOf = k => '第' + (k + 1) + '份';   // 一轮里第 k 份（从 0 数）的标记：【第1份】、【第2份】……

/* 从 AI 的文本回答里抠出 JSON：整段是 JSON、包在代码块里、前后夹了几句话的都认（12-14 从 ai/engine.mjs 挪来，两头用一份） */
function parseJsonLoose(text) {
  if (text == null) return undefined;
  if (typeof text === 'object') return text;
  let s = String(text).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();
  try {
    return JSON.parse(s);
  } catch (e) { /* 往下抠 */ }
  const i = s.search(/[{[]/);
  if (i < 0) return undefined;
  const close = s[i] === '{' ? '}' : ']';
  const j = s.lastIndexOf(close);
  if (j <= i) return undefined;
  try {
    return JSON.parse(s.slice(i, j + 1));
  } catch (e) {
    return undefined;
  }
}

/* 一轮的任务书（给 AI 的话，不是界面文字）。items：[{ id, what, prompt, json }]（同一种活）；system、schema 只写一回 */
function bookText({ 做什么 = '', 哪一样 = '', system = '', schema = null, items = [] } = {}) {
  const n = items.length;
  const L = ['# 小说改编 · ' + [做什么, 哪一样].filter(Boolean).join(' · '), ''];
  L.push(n > 1 ? `这一回一共 ${n} 份活，各做各的：照「要求」一份一份做完，最后照「回复的格式」一次交回来。` : '这一回一份活：照「要求」做完，照「回复的格式」交回来。');
  L.push('要用的东西都在这份任务书里，不用另找文件，也不要改动任何文件。');
  L.push('', '## 要求（每一份都照这个做）', '', str(system) || '（照每一份里写的做）');
  if (schema) L.push('', '回答是 JSON 的：只交一个 JSON 对象，结构照下面这个 JSON Schema（字段名照抄，不加别的字段）：', JSON.stringify(schema));
  for (const it of items) {
    L.push('', `## 【${it.id}】${it.what ? ' ' + it.what : ''}`, '', str(it.prompt));
    L.push('', it.json ? `（【${it.id}】的回答：一个 JSON 对象，结构见「要求」里的 JSON Schema。）` : `（【${it.id}】的回答：照上面说的写，纯文字。）`);
  }
  L.push('', '## 回复的格式', '');
  L.push(`一共 ${n} 块，照顺序一份一块：先单独一行写这一份的标记（照抄，比如【${items.length ? items[0].id : idOf(0)}】），下一行起写这一份的回答。`);
  L.push('JSON 直接写，不加代码块、不加说明；纯文字的照原样写。最前面、最后面、块与块之间都不写别的话。', '');
  for (const it of items) L.push(`【${it.id}】`, it.json ? `（${it.id}的回答：一个 JSON 对象）` : `（${it.id}的回答：纯文字）`);
  return L.join('\n') + '\n';
}

// 整块包在 ``` 里的：去掉头尾那两行
function unfence(s) {
  const t = String(s || '').trim();
  const m = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(t);
  return m ? m[1].trim() : t;
}

/* 照【第N份】拆回复 → { parts: Map(id → 这一份的回答), missing: [没交的 id] }。
   标记要单独一行（前面带 #、*、> 的也认）；标记后面跟着的是这一份的名字（照抄了任务书的小标题）不算回答，别的字算回答的头一行；
   同一个标记出现第二回的，算上一份回答里的字 */
const HEAD = /^[#>\s*]*【(第\d{1,2}份)】(.*)$/;
function splitReply(text, items) {
  const want = new Map((items || []).map(it => [it.id, it]));
  const got = new Map();
  let cur = null;
  for (const line of String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = HEAD.exec(line);
    if (m && want.has(m[1]) && !got.has(m[1])) {
      cur = [];
      got.set(m[1], cur);
      const rest = m[2].replace(/^[\s*]+|[\s*：:]+$/g, '');
      const label = str(want.get(m[1]).what);
      if (rest && rest !== label && rest !== '（' + label + '）') cur.push(m[2].replace(/^[\s*]+/, ''));
      continue;
    }
    if (cur) cur.push(line);
  }
  const parts = new Map();
  const missing = [];
  for (const it of items || []) {
    const body = got.has(it.id) ? unfence(got.get(it.id).join('\n')) : '';
    if (body) parts.set(it.id, body);
    else missing.push(it.id);
  }
  return { parts, missing };
}

/* 只查样子：每一份都在、要 JSON 的读得出。→ 问题列表（空 = 样子对） */
function checkReply(text, items) {
  const { parts, missing } = splitReply(text, items);
  const bad = missing.map(id => '少了【' + id + '】');
  for (const it of items || []) {
    if (!it.json || !parts.has(it.id)) continue;
    const v = parseJsonLoose(parts.get(it.id));
    if (!v || typeof v !== 'object') bad.push('【' + it.id + '】的 JSON 读不了');
  }
  return bad;
}

/* 本机服务那边的「改编」这件事。data：放书的文件夹（项目\.改编），任务书只认它下面 .交给AI 里的 */
function makeKind({ data = '' } = {}) {
  const tmp = data ? path.join(path.resolve(data), TMP) : '';
  const fail = msg => Object.assign(new Error(msg), { plain: true });
  const itemsOf = j => (j.参数 && Array.isArray(j.参数.条) ? j.参数.条 : []);
  return {
    title: j => [j.参数 && j.参数.做什么, j.参数 && j.参数.哪一样].filter(Boolean).join(' · ') || '小说改编',
    简称: j => str(j.名) || '小说改编',   // 对话名的头一截：书名（jobs.js 的 chatName 再截短）
    key: j => (j.参数 && j.参数.轮) || '',
    async prep(j) {
      if (j.项目 !== 项目) throw fail('「改编」这件事只给小说改编用');
      const p = j.参数 && typeof j.参数 === 'object' ? j.参数 : {};
      const 条 = (Array.isArray(p.条) ? p.条 : []).slice(0, MAX_ITEMS + 1).map(x => ({ id: str(x && x.id), json: !!(x && x.json), what: clip(x && x.what, 30) }));
      if (!条.length || 条.length > MAX_ITEMS || 条.some((x, k) => x.id !== idOf(k) || !ID_RE.test(x.id))) throw fail('这一轮要做哪几份没说清');
      const 轮 = str(p.轮);
      if (!ROUND_RE.test(轮)) throw fail('这一轮的编号不对');
      const 书 = str(p.书);
      if (!j.续) {   // 服务重开后接着等的：任务书已经在这一回的文件夹里了
        const rel = tmp && 书 ? path.relative(tmp, path.resolve(书)) : '';
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(书)) throw fail('这一轮的任务书没找到');
      }
      j.参数 = { 轮, 做什么: clip(p.做什么, 12), 哪一样: clip(p.哪一样, 30), 书, 条 };
    },
    async book(j) {
      if (j.续) return fsp.readFile(path.join(j.dir, '任务书.md'), 'utf8');
      const t = await fsp.readFile(j.参数.书, 'utf8');
      fsp.unlink(j.参数.书).catch(() => {});   // 一会儿 work() 把它写进这一回的文件夹
      return t;
    },
    async apply(j, text) {
      const bad = checkReply(text, itemsOf(j));
      // 交给人的（给我提示词、豆包工作、Codex 转交的）：样子不对接着等 AI 改好再交；别的照收，哪几份不对小说改编自己再问
      if (bad.length && j.交给 && j.交给.方式 !== 'deepseek') throw fail('没按要的格式：' + bad.join('；'));
      const n = itemsOf(j).length;
      return { 结果: bad.length ? '交回来了，有几份不对（' + bad.join('；') + '），小说改编会再要' : '交回来了 ' + n + ' 份，小说改编接着用', 产出: [] };
    },
  };
}

/* 接进本机服务的 AI 任务：同步、不读盘、不抛错。已经有了不盖（本机服务自己以后带上这件事也不打架） */
function register(jobs, opts = {}) {
  try {
    const K = jobs && jobs.KINDS;
    if (!K || typeof K !== 'object') return false;
    if (!K[事]) K[事] = makeKind(opts);
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = { 事, 项目, TMP, MAX_ITEMS, idOf, str, clip, parseJsonLoose, bookText, unfence, splitReply, checkReply, makeKind, register };

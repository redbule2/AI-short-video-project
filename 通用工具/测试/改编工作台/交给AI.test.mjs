// 小说改编交给 AI 的「一轮」（12-14 起，R1–R11）：server/交给AI.cjs（两头共用的任务书、拆回复、本机服务那边的事「改编」）
// 和 server/ai/hand.mjs（改编的后台这一头：凑一轮、交给本机服务的 /api/job、跟着它、读答卷、拆开交回）。
// 本机服务在这里是假的（fakeJ：照 jobs.js 的样子回话，只演 /api/job 这几个接口），不开任何进程、不叫任何 AI。
// callService 那一组在本进程开一个很小的 http 服务，端口在 8890–8899 里挑空着的（不碰 8766）。
// 临时文件放系统临时目录（gzt-tests\ai-hand-<进程号>），跑完删掉。
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHand, callService, whichText, formatErrOf, capsOf, sizeOf, CAPS, SELF, DOING, WARM_UP } from '../../改编工作台/server/ai/hand.mjs';
import { EngineError, MESSAGES } from '../../改编工作台/server/ai/engine.mjs';

const require = createRequire(import.meta.url);
const Round = require('../../改编工作台/server/交给AI.cjs');

const TMP = path.join(os.tmpdir(), 'gzt-tests', `ai-hand-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
let n = 0;
// 一个测试一套：总文件夹、放书的文件夹（项目\.改编）、假通道的答卷文件夹
function dirs() {
  const root = path.join(TMP, 'r' + ++n);
  const data = path.join(root, '项目', '.改编');
  const mock = path.join(root, 'mock');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(mock, { recursive: true });
  return { root, data, mock };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FORMAT_SAY = '还差一点，等 AI 改好再告诉项目：';
const ENDS = ['做完', '没成', '停了'];

// ---------- 说明书（只用到 name、system、schema、mock） ----------
const people = { name: 'people', system: '照要求整理人物', schema: { type: 'object', properties: { who: { type: 'string' } } }, mock: (input) => ({ who: String(input.who) }) };
const card = { name: 'card', system: '读这一章', schema: { type: 'object' }, mock: (input) => ({ ch: input.ch }) };
const write = { name: 'write', system: '写剧本', schema: null, mock: (input) => `△ 第 ${input.ep} 集的戏` };

// 默认的答卷：每一份照「回复的格式」交（要 JSON 的交 {"who": 这一份的名字}）
const defaultAnswer = (body) => body.参数.条.map((x) => `【${x.id}】\n${x.json ? JSON.stringify({ who: x.what }) : '正文：' + x.what}`).join('\n') + '\n';

/* 假的本机服务：照 jobs.js 回话（POST /api/job 开一件「改编」；GET /api/job/<号> 看它；?msg 要交代的话；?cancel 停）。
   o.answer(body, 任务书) → 答卷（null = 不写答卷）；o.step(j) 每问一回推一步（默认问 doneAfter 回以后做完）；
   o.final / o.错误：了结成什么；o.postStatus：开不了（4xx/5xx）；o.down：连不上；o.记录：答卷放哪儿（相对总文件夹） */
function fakeJ(root, o = {}) {
  const jobs = new Map();
  const calls = [];
  let seq = 0;
  let active = 0;
  let most = 0;
  const fail = (status, msg) => Object.assign(new Error(msg), { status });
  const pub = (j) => { const { book, polls, ...x } = j; return structuredClone(x); };
  const end = (j, 状态, extra = {}) => {
    if (ENDS.includes(j.状态)) return;
    Object.assign(j, { 状态, 步骤: '', ...extra });
    active--;
  };
  const step = o.step || ((j) => { if (j.polls >= (o.doneAfter ?? 1)) end(j, o.final || '做完', o.final === '没成' ? { 错误: o.错误 ?? '' } : {}); });
  async function call(port, method, url, body) {
    calls.push({ port, method, url, body: body === undefined ? undefined : structuredClone(body), at: Date.now() });
    if (o.down) throw new Error('connect ECONNREFUSED 127.0.0.1:' + port);
    if (method === 'POST' && url === '/api/job') {
      if (o.postStatus) throw fail(o.postStatus, o.postMsg || '不认识这件事：改编');
      const book = await fsp.readFile(body.参数.书, 'utf8');   // 本机服务开工时读任务书：hand 得先写好再交
      const id = 'r' + ++seq;
      const rel = `项目/.改编/历史记录/AI任务/20261214-0000${String(seq).padStart(2, '0')}_改编`;
      const dir = path.join(root, ...rel.split('/'));
      await fsp.mkdir(dir, { recursive: true });
      const text = o.answer ? await o.answer(body, book) : defaultAnswer(body);
      if (text != null) await fsp.writeFile(path.join(dir, '答卷.md'), text);
      const j = { id, 事: body.事, 渠道: body.渠道, 渠道名: body.渠道 + '的名字', 项目: body.项目, 名: body.名, 标题: [body.参数.做什么, body.参数.哪一样].filter(Boolean).join(' · '),
        状态: '在做', 步骤: '', 错误: '', 记录: o.记录 || rel, 交给: null, polls: 0, book };
      jobs.set(id, j);
      active++;
      most = Math.max(most, active);
      return pub(j);
    }
    const m = /^\/api\/job\/(\w+)(?:\?(\w+))?$/.exec(url);
    const j = m && jobs.get(m[1]);
    if (!j || o.lost) throw fail(404, '没有这个任务（每个项目只留最近 60 件）');
    if (method === 'POST' && m[2] === 'cancel') { end(j, '停了', { 错误: '你点了停' }); return pub(j); }
    if (m[2] === 'msg') return { 话: '…', 对话名: o.对话名 || `${j.名} · ${j.标题}` };
    j.polls++;
    step(j, end);
    return pub(j);
  }
  return {
    call, calls, jobs,
    posts: () => calls.filter((c) => c.method === 'POST' && c.url === '/api/job'),
    most: () => most,
    // 服务重开以前就开着的一件（接着等用）：答卷先写好
    async add(id, { 状态 = '在做', answer = null, rel = `项目/.改编/历史记录/AI任务/20261213-235900_改编` } = {}) {
      const dir = path.join(root, ...rel.split('/'));
      await fsp.mkdir(dir, { recursive: true });
      if (answer != null) await fsp.writeFile(path.join(dir, '答卷.md'), answer);
      jobs.set(id, { id, 事: '改编', 渠道: SELF, 渠道名: '你自己交的 AI', 项目: '.改编', 名: '雾港来信', 标题: '整理档案 · 甲', 状态, 步骤: '', 错误: '', 记录: rel, 交给: { 方式: 'self', 等: '你' }, polls: 0 });
      if (!ENDS.includes(状态)) active++;
    },
  };
}

// 一个改编任务的 session：job.ai 照给的渠道；changed 时记下 job.round 的样子
function open(hand, ai, extra = {}) {
  const job = { id: 'g' + ++n, ...(ai ? { ai } : {}), ...(extra.round ? { round: extra.round } : {}) };
  const ac = new AbortController();
  const rounds = [];
  const ses = hand.session({
    job, signal: ac.signal, changed: () => rounds.push(structuredClone(job.round)),
    bookName: async () => '雾港来信', ...(extra.waitResume ? { waitResume: extra.waitResume } : {}),
  });
  return { job, ac, rounds, ses };
}
const fast = { quietMs: 15, pollMs: 3 };
const ask = (ses, spec, what, input = {}, prompt = `要做的：${what}`) => ses.ask({ spec, input, prompt, what });
const isEngine = (code, message) => (e) => e instanceof EngineError && e.code === code && (message === undefined || (message instanceof RegExp ? message.test(e.message) : e.message === message));

// ======================================================================
describe('交给AI.cjs：任务书、拆回复、查样子', () => {
  const items = [
    { id: '第1份', what: '第1–3章', json: true, prompt: '第一份的材料' },
    { id: '第2份', what: '第4–6章', json: true, prompt: '第二份的材料' },
  ];

  test('bookText：几份同一种活，要求、JSON Schema 只写一回，每一份一节，最后是回复的格式（照抄标记）', () => {
    const t = Round.bookText({ 做什么: '通读', 哪一样: '第1–6章', system: '照这个读', schema: { type: 'object' }, items });
    const L = t.split('\n');
    assert.equal(L[0], '# 小说改编 · 通读 · 第1–6章');
    assert.match(t, /这一回一共 2 份活，各做各的/);
    assert.equal(t.split('## 要求（每一份都照这个做）').length, 2, '要求只写一回');
    assert.equal(t.split('JSON Schema（字段名照抄').length, 2, 'Schema 只写一回');
    assert.ok(t.includes('{"type":"object"}'));
    assert.ok(t.includes('## 【第1份】 第1–3章\n\n第一份的材料'), '每一份一节：标记、名字、材料');
    assert.ok(t.includes('## 【第2份】 第4–6章\n\n第二份的材料'));
    const tail = t.slice(t.indexOf('## 回复的格式'));
    assert.match(tail, /一共 2 块，照顺序一份一块：先单独一行写这一份的标记（照抄，比如【第1份】）/);
    assert.ok(tail.includes('\n【第1份】\n（第1份的回答：一个 JSON 对象）\n【第2份】\n（第2份的回答：一个 JSON 对象）\n'));
    assert.ok(t.endsWith('\n'));
    // 一份、纯文字、没有要求
    const one = Round.bookText({ 做什么: '写剧本', 哪一样: '第3集', items: [{ id: '第1份', what: '第3集', json: false, prompt: '写' }] });
    assert.match(one, /这一回一份活：照「要求」做完/);
    assert.ok(one.includes('（照每一份里写的做）'));
    assert.ok(!one.includes('JSON Schema'));
    assert.ok(one.includes('（【第1份】的回答：照上面说的写，纯文字。）'));
    assert.ok(one.includes('【第1份】\n（第1份的回答：纯文字）'));
  });

  test('splitReply：照【第N份】拆；标记前带 #、*、> 的也认；标记后照抄的名字不算回答；包在代码块里的去掉；BOM、CRLF 都认', () => {
    const text = '﻿好的，下面是回答：\r\n## 【第1份】 第1–3章\r\n```json\r\n{"a":1}\r\n```\r\n**【第2份】**（第4–6章）\r\n{"b":2}\r\n';
    const { parts, missing } = Round.splitReply(text, items);
    assert.deepEqual(missing, []);
    assert.equal(parts.get('第1份'), '{"a":1}', '代码块去掉，最前面的客套话不算');
    assert.equal(parts.get('第2份'), '{"b":2}', '照抄的名字（带括号的也算）不算回答');
  });

  test('splitReply：标记后面紧跟着的字算回答的头一行；同一个标记第二回出现、不认识的标记都算上一份里的字；没交的列进 missing', () => {
    const r1 = Round.splitReply('【第1份】{"a":1}\n【第2份】\n正文一\n【第1份】又来\n【第3份】\n正文二', items);
    assert.equal(r1.parts.get('第1份'), '{"a":1}');
    assert.equal(r1.parts.get('第2份'), '正文一\n【第1份】又来\n【第3份】\n正文二');
    const r2 = Round.splitReply('【第1份】\n{"a":1}\n【第2份】\n   \n', items);
    assert.deepEqual(r2.missing, ['第2份'], '只有空白的算没交');
    assert.deepEqual(Round.splitReply('', items).missing, ['第1份', '第2份']);
    assert.deepEqual(Round.splitReply(null, items).missing, ['第1份', '第2份']);
  });

  test('checkReply：只查样子——每一份都在、要 JSON 的读得出；纯文字的不查 JSON', () => {
    assert.deepEqual(Round.checkReply('【第1份】\n{"a":1}\n【第2份】\n{"b":2}', items), []);
    assert.deepEqual(Round.checkReply('【第1份】\n{"a":1}', items), ['少了【第2份】']);
    assert.deepEqual(Round.checkReply('【第1份】\n不是 JSON\n【第2份】\n{"b":2}', items), ['【第1份】的 JSON 读不了']);
    const text = [{ id: '第1份', what: '第3集', json: false }];
    assert.deepEqual(Round.checkReply('【第1份】\n△ 不是 JSON 也行', text), []);
  });

  test('parseJsonLoose：整段、代码块、前后夹着话的都认；读不出回 undefined', () => {
    assert.deepEqual(Round.parseJsonLoose('{"a":1}'), { a: 1 });
    assert.deepEqual(Round.parseJsonLoose('先说一句\n```json\n{"a":[1,2]}\n```\n再说一句'), { a: [1, 2] });
    assert.deepEqual(Round.parseJsonLoose('结论：{"ok":true} 完'), { ok: true });
    assert.deepEqual(Round.parseJsonLoose('[1,2]'), [1, 2]);
    assert.equal(Round.parseJsonLoose('什么都不是'), undefined);
    assert.equal(Round.parseJsonLoose(null), undefined);
  });
});

describe('交给AI.cjs：本机服务那边的事「改编」（makeKind、register）', () => {
  const D = dirs();
  const K = Round.makeKind({ data: D.data });
  const tmpDir = path.join(D.data, Round.TMP);
  fs.mkdirSync(tmpDir, { recursive: true });
  const 条 = [{ id: '第1份', json: true, what: '第1–3章' }, { id: '第2份', json: true, what: '第4–6章' }];
  const bookFile = (name, text = '# 任务书') => { const f = path.join(tmpDir, name + '.md'); fs.writeFileSync(f, text); return f; };
  const req = (参数, extra = {}) => ({ 事: '改编', 项目: '.改编', 名: '雾港来信', 参数, ...extra });
  const plainErr = (msg) => (e) => e.plain === true && e.message === msg;

  test('prep：只给小说改编用；几份、编号、任务书（只认放书的文件夹下 .交给AI 里的）都要对；收下的参数照规矩截短', async () => {
    const f = bookFile('round01');
    await assert.rejects(K.prep({ ...req({ 轮: 'round01', 书: f, 条 }), 项目: '李云龙' }), plainErr('「改编」这件事只给小说改编用'));
    await assert.rejects(K.prep(req({ 轮: 'round01', 书: f, 条: [] })), plainErr('这一轮要做哪几份没说清'));
    await assert.rejects(K.prep(req({ 轮: 'round01', 书: f, 条: [条[1]] })), plainErr('这一轮要做哪几份没说清'), '编号要从第1份起、一个接一个');
    const many = Array.from({ length: Round.MAX_ITEMS + 1 }, (_, k) => ({ id: Round.idOf(k), json: false, what: '' }));
    await assert.rejects(K.prep(req({ 轮: 'round01', 书: f, 条: many })), plainErr('这一轮要做哪几份没说清'));
    await assert.rejects(K.prep(req({ 轮: '../x', 书: f, 条 })), plainErr('这一轮的编号不对'));
    const outside = path.join(D.root, 'x.md');
    fs.writeFileSync(outside, '外面的文件');
    await assert.rejects(K.prep(req({ 轮: 'round01', 书: outside, 条 })), plainErr('这一轮的任务书没找到'), '.交给AI 外面的不认');
    await assert.rejects(K.prep(req({ 轮: 'round01', 书: path.join(tmpDir, '没有这个.md'), 条 })), plainErr('这一轮的任务书没找到'));
    const j = req({ 轮: 'round01', 书: f, 条: [{ id: '第1份', json: 1, what: '一'.repeat(40), extra: '不要' }], 做什么: '整理档案整理档案整理档案', 哪一样: '甲'.repeat(40) });
    await K.prep(j);
    assert.deepEqual(j.参数, { 轮: 'round01', 做什么: '整理档案整理档案整理档案'.slice(0, 12), 哪一样: '甲'.repeat(30), 书: f, 条: [{ id: '第1份', json: true, what: '一'.repeat(30) }] });
    // 服务重开后接着等的（续）：任务书已经在这一回的文件夹里，不再查临时的那一份
    const k2 = req({ 轮: 'round02', 书: path.join(tmpDir, '早就删了.md'), 条 }, { 续: true });
    await K.prep(k2);
    assert.equal(k2.参数.轮, 'round02');
  });

  test('title、简称、key：标题「做什么 · 哪一样」，对话名的头一截是书名，同一轮认 轮', () => {
    assert.equal(K.title({ 参数: { 做什么: '通读', 哪一样: '第1–3章' } }), '通读 · 第1–3章');
    assert.equal(K.title({}), '小说改编');
    assert.equal(K.简称({ 名: ' 雾港来信 ' }), '雾港来信');
    assert.equal(K.简称({}), '小说改编');
    assert.equal(K.key({ 参数: { 轮: 'abc123' } }), 'abc123');
    assert.equal(K.key({}), '');
  });

  test('book：读走临时的任务书就删；接着等的从这一回的文件夹读', async () => {
    const f = bookFile('round03', '# 这一轮的任务书');
    assert.equal(await K.book({ 参数: { 书: f } }), '# 这一轮的任务书');
    for (let i = 0; i < 50 && fs.existsSync(f); i++) await sleep(10);
    assert.equal(fs.existsSync(f), false, '读完就删');
    const dir = path.join(D.root, 'old');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '任务书.md'), '# 上回的');
    assert.equal(await K.book({ 续: true, dir, 参数: { 书: f } }), '# 上回的');
  });

  test('apply：样子对 → 交回来了 N 份；交给人的样子不对 → 抛「没按要的格式」（jobs.js 照它接着等 AI 改）；DeepSeek 窗口、直接调的照收，小说改编自己再要', async () => {
    const good = '【第1份】\n{"a":1}\n【第2份】\n{"b":2}';
    assert.deepEqual(await K.apply({ 参数: { 条 } }, good), { 结果: '交回来了 2 份，小说改编接着用', 产出: [] });
    await assert.rejects(K.apply({ 参数: { 条 }, 交给: { 方式: 'self' } }, '【第1份】\n{"a":1}'), plainErr('没按要的格式：少了【第2份】'));
    await assert.rejects(K.apply({ 参数: { 条 }, 交给: { 方式: 'codex' } }, '【第1份】\n坏的\n【第2份】\n{"b":2}'), plainErr('没按要的格式：【第1份】的 JSON 读不了'));
    const ds = await K.apply({ 参数: { 条 }, 交给: { 方式: 'deepseek' } }, '【第1份】\n{"a":1}');
    assert.equal(ds.结果, '交回来了，有几份不对（少了【第2份】），小说改编会再要');
    const direct = await K.apply({ 参数: { 条 } }, '【第1份】\n{"a":1}');
    assert.match(direct.结果, /有几份不对/);
  });

  test('register：挂上「改编」这件事（已经有了不盖）；不读盘、不建文件夹；给的不像本机服务的 AI 任务回 false', () => {
    const where = path.join(TMP, 'reg-' + process.pid, '项目', '.改编');
    const jobs = { KINDS: {} };
    assert.equal(Round.register(jobs, { data: where }), true);
    assert.equal(typeof jobs.KINDS['改编'].prep, 'function');
    assert.equal(fs.existsSync(where), false, '挂的时候不建文件夹');
    const mine = { title: () => '本机服务自己的' };
    const jobs2 = { KINDS: { 改编: mine } };
    assert.equal(Round.register(jobs2, {}), true);
    assert.equal(jobs2.KINDS['改编'], mine, '已经有了不盖');
    assert.equal(Round.register(null), false);
    assert.equal(Round.register({}), false);
    assert.equal(Round.register({ KINDS: 'x' }), false);
  });
});

// ======================================================================
describe('hand.mjs：分档、标题、格式错', () => {
  test('CAPS：codex 一轮读 4 个单元（任务书最多 3.2 万字）写 3 集别的 6 份；DeepSeek 6/3/8；给我提示词这类 20/8/20；假通道 3/2/4；认不出的渠道照给我提示词', () => {
    assert.deepEqual({ ...CAPS.codex }, { read: 4, readChars: 32000, write: 3, other: 6 });
    assert.deepEqual({ ...CAPS.deepseek }, { read: 6, readChars: 48000, write: 3, other: 8 });
    assert.deepEqual({ ...CAPS.self }, { read: 20, readChars: 160000, write: 8, other: 20 });
    assert.deepEqual({ ...CAPS.mock }, { read: 3, readChars: Infinity, write: 2, other: 4 });
    assert.equal(capsOf('codex'), CAPS.codex);
    assert.equal(capsOf(SELF), CAPS.self);
    assert.equal(capsOf('doubao'), CAPS.self);
    assert.equal(capsOf(undefined), CAPS.self);
    assert.ok(Object.isFrozen(CAPS) && Object.isFrozen(CAPS.codex));
    assert.equal(WARM_UP, 3);
    assert.equal(sizeOf(card), 'read');
    assert.equal(sizeOf(write), 'write');
    assert.equal(sizeOf(people), 'other');
    assert.equal(sizeOf(undefined), 'other');
    for (const k of ['card', 'people', 'arcs', 'book', 'merge', 'plan', 'planOne', 'links', 'linksFix', 'write', 'rewrite', 'revise', 'review']) assert.ok(DOING[k], `${k} 有「做什么」`);
  });

  test('whichText：连着的章、集并成一段；认不出的用「、」连起来、截到 30 个字', () => {
    assert.equal(whichText(['第1–3章', '第4–6章']), '第1–6章');
    assert.equal(whichText(['第7章', '第2章', '第4-5章']), '第2–7章');
    assert.equal(whichText(['第3集', '第3集']), '第3集');
    assert.equal(whichText(['第2集', '第5集']), '第2–5集');
    assert.equal(whichText(['第1章', '第2集']), '第1章、第2集', '章和集不并');
    assert.equal(whichText(['甲', ' ', '乙', '甲']), '甲、乙');
    assert.equal(whichText([]), '');
    assert.equal(whichText(undefined), '');
    assert.equal([...whichText(Array.from({ length: 20 }, (_, i) => '人物' + i))].length, 30);
  });

  test('formatErrOf：本机服务在等 AI 改格式时（步骤以「还差一点，等 AI 改好再告诉项目：」开头）拿出后半句；别的是空', () => {
    assert.equal(formatErrOf(FORMAT_SAY + '没按要的格式：少了【第2份】'), '没按要的格式：少了【第2份】');
    assert.equal(formatErrOf('等你交给 AI'), '');
    assert.equal(formatErrOf(''), '');
    assert.equal(formatErrOf(undefined), '');
  });

  test('createHand：端口、总文件夹、放书的文件夹少一样都不开', () => {
    assert.throws(() => createHand({ root: 'x', data: 'y' }), /端口、总文件夹和放书的文件夹/);
    assert.throws(() => createHand({ port: 1, data: 'y' }));
    assert.throws(() => createHand({ port: 1, root: 'x' }));
    assert.equal(createHand({ port: 1, root: 'x', data: 'y', call: async () => ({}) }).linked, true);
  });
});

describe('hand.mjs：凑一轮交出去、跟着、读答卷、拆开交回', () => {
  test('同时问的几份凑成一轮：POST /api/job 带 事「改编」、项目、渠道、模型、深度、书名、条；任务书先写好、交完删掉；每一份拿回自己那块', async () => {
    const D = dirs();
    const J = fakeJ(D.root);
    const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', fakeCodex: false, call: J.call, ...fast });
    const { ses, job, rounds } = open(hand, { 渠道: 'codex', 模型: 'gpt-x', 深度: 'high' });
    assert.equal(ses.channel, 'codex');
    assert.equal(ses.caps, CAPS.codex);
    const outs = await Promise.all(['甲', '乙', '丙'].map((w) => ask(ses, people, w)));
    assert.equal(J.posts().length, 1, '三份凑成一轮');
    const { body, port } = J.posts()[0];
    assert.equal(port, 18999, '照 接入.cjs 带进来的端口交，不写死');
    assert.equal(body.事, '改编');
    assert.equal(body.项目, '.改编');
    assert.equal(body.渠道, 'codex');
    assert.equal(body.模型, 'gpt-x');
    assert.equal(body.深度, 'high');
    assert.equal(body.名, '雾港来信');
    assert.equal(body.参数.做什么, '整理档案');
    assert.equal(body.参数.哪一样, '甲、乙、丙');
    assert.deepEqual(body.参数.条, [{ id: '第1份', json: true, what: '甲' }, { id: '第2份', json: true, what: '乙' }, { id: '第3份', json: true, what: '丙' }]);
    assert.match(body.参数.轮, /^[A-Za-z0-9_-]{6,40}$/);
    assert.equal(path.dirname(body.参数.书), path.join(D.data, Round.TMP), '任务书写在放书的文件夹的 .交给AI 里');
    const book = J.jobs.get('r1').book;
    assert.ok(book.startsWith('# 小说改编 · 整理档案 · 甲、乙、丙'));
    for (const w of ['甲', '乙', '丙']) assert.ok(book.includes(`要做的：${w}`), '每一份的材料都在任务书里');
    for (let i = 0; i < 50 && fs.existsSync(body.参数.书); i++) await sleep(10);
    assert.equal(fs.existsSync(body.参数.书), false, '交完删掉临时的任务书');
    assert.deepEqual(outs.map((o) => o.text), ['{"who":"甲"}', '{"who":"乙"}', '{"who":"丙"}']);
    assert.ok(outs.every((o) => o.engine === 'codex' && o.round === 'r1'), '记交给的渠道和这一轮的号');
    // job.round：页面看的这一轮
    const r = job.round;
    assert.equal(r.id, 'r1');
    assert.equal(r.名, '雾港来信 · 整理档案 · 甲、乙、丙');
    assert.equal(r.渠道, 'codex');
    assert.equal(r.渠道名, 'codex的名字');
    assert.equal(r.状态, '做完');
    assert.equal(r.格式错, '');
    assert.deepEqual(r.条.map((x) => [x.id, x.what, x.key]), [['第1份', '甲', 'people|甲'], ['第2份', '乙', 'people|乙'], ['第3份', '丙', 'people|丙']]);
    assert.ok(rounds.length >= 2 && rounds[0].状态 === '在做', 'job.round 变了就叫一声（落盘、推给页面）');
    ses.close();
  });

  test('一轮最多几份照渠道的分档：codex 通读一轮 4 个单元、任务书最多 3.2 万字；不同的活不凑一轮', async () => {
    const D = dirs();
    const J = fakeJ(D.root);
    const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', call: J.call, ...fast });
    const { ses } = open(hand, { 渠道: 'codex' });
    await Promise.all([1, 2, 3, 4, 5, 6].map((i) => ask(ses, card, `第${i}章`, { ch: i })));
    assert.deepEqual(J.posts().map((c) => c.body.参数.条.length), [4, 2]);
    assert.deepEqual(J.posts().map((c) => c.body.参数.哪一样), ['第1–4章', '第5–6章']);
    const big = 'x'.repeat(15000);
    await Promise.all([7, 8, 9].map((i) => ask(ses, card, `第${i}章`, { ch: i }, big)));
    assert.deepEqual(J.posts().slice(2).map((c) => c.body.参数.条.length), [2, 1], '两份 3 万字放得下，第三份另起一轮');
    await Promise.all([ask(ses, card, '第10章'), ask(ses, people, '甲'), ask(ses, card, '第11章')]);
    assert.deepEqual(J.posts().slice(4).map((c) => [c.body.参数.做什么, c.body.参数.条.length]), [['通读', 2], ['整理档案', 1]], '同一种活才凑一轮');
    ses.close();
  });

  test('交给人的：对话名照本机服务给的（?msg）；等 AI 改格式时 job.round.格式错 照实说；交回来的一块没有的给空的（引擎再要）', async () => {
    const D = dirs();
    const J = fakeJ(D.root, {
      对话名: '雾港 · 整理档案 · 甲、乙',
      answer: (body) => `【第1份】\n${JSON.stringify({ who: '甲' })}\n`,
      step: (j, end) => {
        if (j.polls === 1) Object.assign(j, { 交给: { 方式: 'self', 等: '你' }, 步骤: '等你交给 AI' });
        else if (j.polls === 2) j.步骤 = FORMAT_SAY + '没按要的格式：少了【第2份】';
        else if (j.polls >= 3) { j.交给 = null; end(j, '做完'); }
      },
    });
    const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', call: J.call, ...fast });
    const { ses, rounds } = open(hand, null);
    assert.equal(ses.channel, SELF, '没选的照给我提示词');
    const [a, b] = await Promise.all([ask(ses, people, '甲'), ask(ses, people, '乙')]);
    assert.equal(J.posts()[0].body.渠道, SELF);
    assert.equal(J.calls.filter((c) => c.url === '/api/job/r1?msg').length, 1, '对话名只问一回');
    const waiting = rounds.find((r) => r.方式 === 'self');
    assert.equal(waiting.等, '你');
    assert.equal(waiting.名, '雾港 · 整理档案 · 甲、乙', '对话名照本机服务给的（话的头一行就是它）');
    const bad = rounds.find((r) => r.格式错);
    assert.equal(bad.格式错, '没按要的格式：少了【第2份】');
    assert.equal(bad.步骤, FORMAT_SAY + '没按要的格式：少了【第2份】');
    assert.equal(rounds.at(-1).格式错, '', '做完了格式错就清掉');
    assert.equal(a.text, '{"who":"甲"}');
    assert.equal(b.text, '', '没交回来的那一份给空的，引擎下一轮再要');
    ses.close();
  });

  test('出错照实说：找不到（服务重开过）、被停了、没做成、交不出去、答卷不在该在的地方、答卷没有、本机服务一直问不着', async () => {
    const run = async (o) => {
      const D = dirs();
      const J = fakeJ(D.root, o);
      const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', call: J.call, ...fast });
      const { ses } = open(hand, { 渠道: 'codex' });
      try { return await ask(ses, people, '甲'); } finally { ses.close(); }
    };
    // 404：开了以后本机服务里没这一件了（服务重开过）
    {
      const D = dirs();
      const J = fakeJ(D.root);
      const call = async (port, method, url, body) => {
        if (method === 'GET' && /^\/api\/job\/r\d+$/.test(url)) throw Object.assign(new Error('没有这个任务（每个项目只留最近 60 件）'), { status: 404 });
        return J.call(port, method, url, body);
      };
      const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', call, ...fast });
      const { ses } = open(hand, { 渠道: 'codex' });
      await assert.rejects(ask(ses, people, '甲'), isEngine('round', '这一轮在软件的 AI 任务里找不到了（多半是软件重开过），点「再试一次」接着做，做好的不会重做'));
      ses.close();
    }
    await assert.rejects(run({ final: '停了' }), isEngine('round', '这一轮在软件的 AI 任务里被停了。点「再试一次」接着做，做好的不会重做'));
    await assert.rejects(run({ final: '没成', 错误: 'Codex 没开起来' }), isEngine('round', '这一轮 AI 没做成：Codex 没开起来。点「再试一次」接着做，做好的不会重做'));
    await assert.rejects(run({ final: '没成', 错误: '' }), isEngine('round', '这一轮 AI 没做成：没说原因。点「再试一次」接着做，做好的不会重做'));
    await assert.rejects(run({ postStatus: 400, postMsg: '不认识这件事：改编' }), isEngine('round', '这一轮没交出去：不认识这件事：改编'));
    await assert.rejects(run({ 记录: '项目/李云龙/历史记录/AI任务/20261214-000001_改编' }), isEngine('round', '这一轮的答卷不在该在的地方，点「再试一次」接着做'));
    await assert.rejects(run({ answer: () => null }), isEngine('round', '这一轮的答卷没找到，点「再试一次」接着做'));
    // 一直问不着（连着 30 回）：算断开了
    {
      const D = dirs();
      const J = fakeJ(D.root, { doneAfter: 1e9 });
      const call = async (port, method, url, body) => {
        if (method === 'GET') throw new Error('connect ECONNREFUSED');
        return J.call(port, method, url, body);
      };
      const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', call, quietMs: 5, pollMs: 1 });
      const { ses } = open(hand, { 渠道: 'codex' });
      await assert.rejects(ask(ses, people, '甲'), isEngine('link', MESSAGES.link));
      ses.close();
    }
  });

  test('取消：手上这一轮也叫停（POST /api/job/<号>?cancel），问的那一份报「已经停下了」；关掉 session，排着的都放出来', async () => {
    const D = dirs();
    const J = fakeJ(D.root, { doneAfter: 1e9 });
    const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', call: J.call, ...fast });
    const { ses, ac } = open(hand, { 渠道: 'codex' });
    const p = ask(ses, people, '甲');
    for (let i = 0; i < 200 && !J.posts().length; i++) await sleep(5);
    await sleep(20);
    ac.abort();
    await assert.rejects(p, isEngine('aborted'));
    assert.ok(J.calls.some((c) => c.method === 'POST' && c.url === '/api/job/r1?cancel'), '叫停了本机服务那一件');
    assert.equal(J.jobs.get('r1').状态, '停了');
    await assert.rejects(ask(ses, people, '乙'), isEngine('aborted'), '取消以后再问直接报停');
    // close：还没交出去的（等凑齐的那一会儿）都放出来
    const s2 = open(hand, { 渠道: 'codex' });
    const q = ask(s2.ses, people, '丙');
    s2.ses.close();
    await assert.rejects(q, isEngine('aborted'));
    await assert.rejects(ask(s2.ses, people, '丁'), isEngine('aborted'));
  });

  test('暂停：新的一轮开之前先等「继续」（waitResume）；等的时候取消了，排着的都报停、不交出去', async () => {
    const D = dirs();
    const J = fakeJ(D.root);
    const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', call: J.call, ...fast });
    let go;
    const gate = new Promise((r) => (go = r));
    const { ses } = open(hand, { 渠道: 'codex' }, { waitResume: () => gate });
    const p = ask(ses, people, '甲');
    await sleep(80);
    assert.equal(J.posts().length, 0, '暂停着：不开新的一轮');
    go();
    assert.equal((await p).text, '{"who":"甲"}');
    assert.equal(J.posts().length, 1);
    ses.close();
    const s2 = open(hand, { 渠道: 'codex' }, { waitResume: () => Promise.reject(new EngineError('aborted')) });
    await assert.rejects(ask(s2.ses, people, '乙'), isEngine('aborted'));
    assert.equal(J.posts().length, 1, '没交出去');
    s2.ses.close();
  });

  test('服务重开以后「继续」：上回那一轮还在等 → 接着等、拿它的答卷，不再开一轮；只认 key 对得上的那几份，别的另开一轮', async () => {
    const D = dirs();
    const J = fakeJ(D.root);
    await J.add('old1', { answer: '【第1份】\n{"who":"上回的甲"}\n' });
    J.jobs.get('old1').polls = 0;
    const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', call: J.call, ...fast });
    const round = { id: 'old1', 名: '雾港来信 · 整理档案 · 甲', 渠道: SELF, 条: [{ id: '第1份', what: '甲', json: true, key: 'people|甲' }] };
    const { ses, job } = open(hand, { 渠道: SELF }, { round });
    const [a, b] = await Promise.all([ask(ses, people, '甲'), ask(ses, people, '乙')]);
    assert.equal(a.text, '{"who":"上回的甲"}', '甲：拿上回那一轮的答卷');
    assert.equal(a.round, 'old1');
    assert.equal(b.text, '{"who":"乙"}', '乙：另开一轮');
    assert.equal(J.posts().length, 1);
    assert.deepEqual(J.posts()[0].body.参数.条.map((x) => x.what), ['乙']);
    assert.equal(job.round.id, 'r1', '最后是新开的那一轮');
    ses.close();
  });

  test('服务重开以后「继续」：上回那一轮已经做完 → 直接拿答卷；没成、找不到的 → 再开一轮', async () => {
    const D = dirs();
    const J = fakeJ(D.root);
    await J.add('done1', { 状态: '做完', answer: '【第1份】\n{"who":"做完的甲"}\n', rel: '项目/.改编/历史记录/AI任务/20261213-235901_改编' });
    await J.add('bad1', { 状态: '没成', answer: null, rel: '项目/.改编/历史记录/AI任务/20261213-235902_改编' });
    const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', call: J.call, ...fast });
    const r = (id) => ({ id, 名: 'x', 条: [{ id: '第1份', what: '甲', json: true, key: 'people|甲' }] });
    const s1 = open(hand, { 渠道: SELF }, { round: r('done1') });
    const a = await ask(s1.ses, people, '甲');
    assert.equal(a.text, '{"who":"做完的甲"}');
    assert.equal(J.posts().length, 0, '做完了的不再交');
    s1.ses.close();
    const s2 = open(hand, { 渠道: SELF }, { round: r('bad1') });
    assert.equal((await ask(s2.ses, people, '甲')).text, '{"who":"甲"}');
    assert.equal(J.posts().length, 1, '没成的再开一轮');
    s2.ses.close();
    const s3 = open(hand, { 渠道: SELF }, { round: r('nope') });
    assert.equal((await ask(s3.ses, people, '甲')).text, '{"who":"甲"}');
    assert.equal(J.posts().length, 2, '找不到的再开一轮');
    s3.ses.close();
  });

  test('「再试一次」「继续」：上回那一轮还在做、接着等以后却被停了（比如上回点了取消，它还在收尾）→ 这几份再开一轮，不报错', async () => {
    const D = dirs();
    const J = fakeJ(D.root, { step: (j, end) => { if (j.id === 'stop1') end(j, '停了', { 错误: '你点了停' }); else if (j.polls >= 1) end(j, '做完'); } });
    await J.add('stop1', { 状态: '在做', answer: null, rel: '项目/.改编/历史记录/AI任务/20261213-235903_改编' });
    const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: '', call: J.call, ...fast });
    const round = { id: 'stop1', 名: 'x', 渠道: SELF, 条: [{ id: '第1份', what: '甲', json: true, key: 'people|甲' }] };
    const { ses, job } = open(hand, { 渠道: SELF }, { round });
    const a = await ask(ses, people, '甲');
    assert.equal(a.text, '{"who":"甲"}', '再开的那一轮交回来的');
    assert.equal(J.posts().length, 1, '再开了一轮');
    assert.equal(job.round.id, 'r1', '最后是新开的那一轮');
    ses.close();
  });
});

describe('hand.mjs：试验服务（ANTOU_MOCK_DIR）', () => {
  test('只许假通道、给我提示词、装了假 codex-chat 的 Codex；别的当场报错，不交出去', async () => {
    const D = dirs();
    const J = fakeJ(D.root);
    const guard = '试验服务上只用「假的」或「给我提示词」，不开真的 AI 窗口';
    const strict = createHand({ port: 18999, root: D.root, data: D.data, mockDir: D.mock, fakeCodex: false, call: J.call, ...fast });
    for (const ch of ['codex', 'deepseek', 'doubao', 'claude']) {
      const { ses } = open(strict, { 渠道: ch });
      await assert.rejects(ask(ses, people, '甲'), isEngine('round', guard), ch);
      ses.close();
    }
    assert.equal(J.posts().length, 0, '一轮都没交出去');
    for (const ch of [SELF, 'mock']) {
      const { ses } = open(strict, { 渠道: ch });
      await ask(ses, people, '甲');
      ses.close();
    }
    const loose = createHand({ port: 18999, root: D.root, data: D.data, mockDir: D.mock, fakeCodex: true, call: J.call, ...fast });
    const { ses } = open(loose, { 渠道: 'codex' });
    await ask(ses, people, '甲');
    ses.close();
    assert.deepEqual(J.posts().map((c) => c.body.渠道), [SELF, 'mock', 'codex']);
  });

  test('假通道：开一轮之前照「回复的格式」把各份的假答卷（说明书的 mock）写进 <ANTOU_MOCK_DIR>/改编.txt；几个任务同时用也一次只跑一轮', async () => {
    const D = dirs();
    const mockFile = path.join(D.mock, '改编.txt');
    // 和本机服务的假通道一样：答卷就是 改编.txt
    const J = fakeJ(D.root, { answer: () => fsp.readFile(mockFile, 'utf8'), doneAfter: 3 });
    const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: D.mock, call: J.call, ...fast });
    const A = open(hand, { 渠道: 'mock' });
    const B = open(hand, { 渠道: 'mock' });
    const [a1, a2, b1, b2] = await Promise.all([
      ask(A.ses, people, '甲', { who: 'A甲' }), ask(A.ses, people, '乙', { who: 'A乙' }),
      ask(B.ses, write, '第3集', { ep: 3 }), ask(B.ses, write, '第4集', { ep: 4 }),
    ]);
    assert.deepEqual(JSON.parse(a1.text), { who: 'A甲' });
    assert.deepEqual(JSON.parse(a2.text), { who: 'A乙' });
    assert.equal(b1.text, '△ 第 3 集的戏');
    assert.equal(b2.text, '△ 第 4 集的戏');
    assert.equal(J.posts().length, 2);
    assert.equal(J.most(), 1, '假通道一次只跑一轮（答卷都写在同一个 改编.txt 里，不会串）');
    assert.equal(a1.engine, 'mock');
    A.ses.close();
    B.ses.close();
  });

  test('假通道认 MOCK_FAIL_MARK：编剧的要求里带这几个字的那一份当场算没答上，同一轮别的照交', async () => {
    const D = dirs();
    const J = fakeJ(D.root, { answer: () => fsp.readFile(path.join(D.mock, '改编.txt'), 'utf8') });
    const hand = createHand({ port: 18999, root: D.root, data: D.data, mockDir: D.mock, call: J.call, ...fast });
    const was = process.env.MOCK_FAIL_MARK;
    process.env.MOCK_FAIL_MARK = '故意出错';
    try {
      const { ses } = open(hand, { 渠道: 'mock' });
      const [bad, good] = await Promise.allSettled([
        ask(ses, people, '甲', { who: '甲', requirements: '这一份故意出错' }),
        ask(ses, people, '乙', { who: '乙', requirements: '正常' }),
      ]);
      assert.equal(bad.status, 'rejected');
      assert.ok(isEngine('failed', MESSAGES.failed)(bad.reason));
      assert.deepEqual(JSON.parse(good.value.text), { who: '乙' });
      assert.deepEqual(J.posts()[0].body.参数.条.map((x) => x.what), ['乙']);
      ses.close();
      // 不是假通道的不认（给我提示词照交）
      const s2 = open(hand, { 渠道: SELF });
      await ask(s2.ses, people, '丙', { who: '丙', requirements: '故意出错' }).catch(() => {});
      assert.equal(J.posts().length, 2);
      s2.ses.close();
    } finally {
      if (was === undefined) delete process.env.MOCK_FAIL_MARK; else process.env.MOCK_FAIL_MARK = was;
    }
  });
});

describe('hand.mjs：callService（问本机服务）', () => {
  // 本进程开一个很小的 http 服务，端口在 8890–8899 里从上往下挑（交给AI.service 从下往上挑，同时跑也不抢）
  async function listen(handler) {
    for (let p = 8899; p >= 8890; p--) {
      const srv = http.createServer(handler);
      const ok = await new Promise((resolve) => {
        srv.once('error', () => resolve(false));
        srv.listen(p, '127.0.0.1', () => resolve(true));
      });
      if (ok) return { srv, port: p };
    }
    throw new Error('8890–8899 里没有空着的端口');
  }
  test('带 X-Antou、Host 127.0.0.1:<端口>、JSON 请求体；回话读成 JSON；4xx/5xx 抛错（带 status，说的话照它回的）', async () => {
    const seen = [];
    const { srv, port } = await listen((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, h: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        if (req.url === '/text') { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('不认识这件事：改编'); }
        if (req.url === '/json') { res.writeHead(409, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: '要交代的话还没备好' } })); }
        if (req.url === '/empty') { res.writeHead(500); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, 回: req.url }));
      });
    });
    try {
      assert.deepEqual(await callService(port, 'POST', '/api/job', { 事: '改编', 名: '雾港来信' }), { ok: true, 回: '/api/job' });
      assert.equal(seen[0].h['x-antou'], '1');
      assert.equal(seen[0].h.host, `127.0.0.1:${port}`);
      assert.match(seen[0].h['content-type'], /application\/json/);
      assert.deepEqual(JSON.parse(seen[0].body), { 事: '改编', 名: '雾港来信' });
      assert.deepEqual(await callService(port, 'GET', '/api/job/abc'), { ok: true, 回: '/api/job/abc' });
      assert.equal(seen[1].body, '', 'GET 不带请求体');
      await assert.rejects(callService(port, 'GET', '/text'), (e) => e.status === 400 && e.message === '不认识这件事：改编');
      await assert.rejects(callService(port, 'GET', '/json'), (e) => e.status === 409 && e.message === '要交代的话还没备好');
      await assert.rejects(callService(port, 'GET', '/empty'), (e) => e.status === 500 && e.message === '本机服务回了 500');
    } finally {
      await new Promise((r) => srv.close(r));
    }
    await assert.rejects(callService(port, 'GET', '/api/job/abc'), (e) => !e.status, '连不上：没有 status（hand 当成问不着，接着问）');
  });
});

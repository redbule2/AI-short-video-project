// S1a 读书：打包单元、切超长章、引文核对三档、修卡、人物表、人物汇总和别名合并；
// 整条 read 流程（演示引擎）：进度、存卡、续跑跳过、单元失败记 failed、校验失败带原因重试、暂停继续取消；
// 编剧删掉的人物不加回来（真任务和演示任务各一条）；大的：400 章、100 万字的假小说跑完 read + bible。
// 只用测试用的假引擎和假的 runAI，不叫任何真的 AI。
process.env.DEVSIM_FAST = '1';
process.env.MOCK_DELAY_MS = '0';

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createStore } from '../../改编工作台/server/lib/store.mjs';
import { importToProject } from '../../改编工作台/server/lib/importer.mjs';
import { runAI as engineRunAI, createRunAI, EngineError, MESSAGES } from '../../改编工作台/server/ai/engine.mjs';
import { createJobs } from '../../改编工作台/server/ai/jobs.mjs';
import * as L from '../../改编工作台/server/ai/readlib.mjs';
import cardSpec from '../../改编工作台/server/ai/prompts/card.mjs';
import * as readStage from '../../改编工作台/server/ai/stages/read.mjs';
import * as bibleStage from '../../改编工作台/server/ai/stages/bible.mjs';
import * as devsim from './tools/devsim.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const SAMPLE = path.join(APP, 'samples', '雾港来信.txt');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 15000, what = '条件') {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`等太久了：${what}`);
    await sleep(10);
  }
}

const H = {};
readStage.register({ register: (t, fn) => (H[t] = fn) });
bibleStage.register({ register: (t, fn) => (H[t] = fn) });

// 在进程里直接调处理函数，记下每一次 progress / AI 调用（12-14 起没有 delta：tools 里也不给）
// caps：一轮最多交几份（「AI 用」那一档，ai/hand.mjs 的 CAPS）；不给 = 头一轮 3 个、整理档案一轮 4 份
const ONE = { read: 1, readChars: Infinity, write: 1, other: 1 }; // 一个一个来
function makeTools(store, { runAI, settings = { engine: 'mock' }, caps } = {}) {
  const rec = { progress: [], calls: [] };
  const ctrl = new AbortController();
  const tools = {
    store,
    signal: ctrl.signal,
    settings,
    caps,
    log: () => {},
    runAI: async (o) => {
      rec.calls.push({ spec: o.spec.name, input: o.input });
      if (runAI) return runAI(o);
      return engineRunAI({ ...o, settings });
    },
    // progress(done, total, note) 和 progress({ done, total, note, doneIds, etaSec }) 两种写法都收（D2a）
    progress(done, total, note) { rec.progress.push(done && typeof done === 'object' ? { ...done } : { done, total, note }); },
    busy() {},
    checkPaused: async () => {},
  };
  return { tools, rec, ctrl };
}
const monotone = (rec) => rec.progress.every((p, i) => i === 0 || p.done >= rec.progress[i - 1].done);

// 现造一本小说：chapters 章、每章约 per 字、每 volEvery 章一卷（0 = 没有卷）
const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function cnNum(n) {
  const h = Math.floor(n / 100); const t = Math.floor((n % 100) / 10); const u = n % 10;
  let s = '';
  if (h) s += CN[h] + '百';
  if (t) s += (t === 1 && !h ? '' : CN[t]) + '十';
  else if (h && u) s += '零';
  if (u) s += CN[u];
  return s;
}
const LINES = [
  '林见夏把信纸翻过来，对着台灯看了很久。',
  '周屿说：“退潮之前，别去码头。”',
  '阿婆端着一碗面出来，面上卧着一个荷包蛋。',
  '雾从海面上漫过来，把整条老街都吞了进去。',
  '见夏问：“这封信是谁塞进来的？”',
  '陈伯站在码头上抽烟，烟头一明一灭。',
  '灯塔的光一闪一闪，闪三下，停一会儿。',
  '周屿把手里的纸攥得更紧了，没有回头。',
  '潮水退下去，礁石上长满了滑溜溜的海藻。',
  '见夏把螺丝刀往桌上一拍，铺子里一下安静了。',
];
function makeNovel(chapters, per, volEvery = 0) {
  const parts = [];
  let k = 0;
  for (let c = 1; c <= chapters; c++) {
    if (volEvery && c % volEvery === 1) parts.push(`第${cnNum(Math.ceil(c / volEvery))}卷 第${Math.ceil(c / volEvery)}部分`);
    parts.push(`第${cnNum(c)}章 雾里的第${c}夜`);
    let n = 0;
    let para = '　　';
    while (n < per) {
      const s = LINES[k++ % LINES.length];
      para += s; n += s.length;
      if (para.length > 120) { parts.push(para); para = '　　'; }
    }
    if (para.trim()) parts.push(para);
  }
  return parts.join('\n');
}

let TMP;
let store;
const events = [];
async function newProject(text, fileName = '雾港来信.txt') {
  const buf = typeof text === 'string' ? Buffer.from(text, 'utf8') : text;
  const out = await importToProject(store, { buf, fileName });
  return out.project.id;
}
before(async () => {
  TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'S1a-read-'));
  const bus = new EventEmitter();
  bus.on('changed', (e) => events.push(e));
  store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus });
});
after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

// ======================================================================
describe('小工具', () => {
  test('打包单元：3000–8000 字、不跨卷、超 8000 自成一个、超 20000 标切段、同卷均分', () => {
    const ch = (id, chars, vol = '卷一') => ({ id, no: Number(id.slice(1)), vol, chars });
    // 10 章 × 1500 = 15000 → 2 个单元，各约 7500（均分，不是 8000 + 7000 也不是留一个小尾巴）
    const u1 = L.packUnits(Array.from({ length: 10 }, (_, i) => ch(`c${i + 1}`, 1500)));
    assert.equal(u1.length, 2);
    assert.ok(u1.every((u) => u.chars >= 3000 && u.chars <= 8000), JSON.stringify(u1.map((u) => u.chars)));
    // 不跨卷
    const u2 = L.packUnits([ch('c1', 2000, 'A'), ch('c2', 2000, 'A'), ch('c3', 2000, 'B'), ch('c4', 2000, 'B')]);
    assert.deepEqual(u2.map((u) => u.chapters.map((c) => c.id)), [['c1', 'c2'], ['c3', 'c4']]);
    // 单章超 8000：自成一个；超 20000：标 split
    const u3 = L.packUnits([ch('c1', 3000), ch('c2', 9000), ch('c3', 25000), ch('c4', 3000)]);
    assert.deepEqual(u3.map((u) => u.chapters.map((c) => c.id)), [['c1'], ['c2'], ['c3'], ['c4']]);
    assert.deepEqual(u3.map((u) => u.split), [false, false, true, false]);
    // 一个单元不超过 8000 字，也不超过 12 章
    const u4 = L.packUnits(Array.from({ length: 40 }, (_, i) => ch(`c${i + 1}`, 300)));
    assert.ok(u4.every((u) => u.chapters.length <= 12 && u.chars <= 8000));
    assert.equal(u4.flatMap((u) => u.chapters).length, 40, '一章不丢');
    const u5 = L.packUnits(Array.from({ length: 7 }, (_, i) => ch(`c${i + 1}`, 2600)));
    assert.ok(u5.every((u) => u.chars <= 8000));
    assert.deepEqual(u5.flatMap((u) => u.chapters.map((c) => c.id)), ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'], '顺序不变');
    assert.deepEqual(L.packUnits([]), []);
  });

  test('切超长章：按段落切成几段，每段不超过约 8000 字，拼回来不丢字', () => {
    const para = '　　' + '潮水退下去，礁石上长满了滑溜溜的海藻。'.repeat(10);
    const text = Array.from({ length: 120 }, () => para).join('\n');
    const pieces = L.splitText(text, 8000);
    assert.ok(pieces.length >= 3);
    assert.ok(pieces.every((p) => L.len(p) <= 8000 * 1.2));
    assert.equal(L.norm(pieces.join('')), L.norm(text));
    assert.deepEqual(L.splitText('短短一段', 8000), ['短短一段']);
  });

  test('引文核对三档：去掉空白标点后是子串 → yes；8 字滑窗重合 ≥80% → near；否则 no；空 → 空', () => {
    const text = '　　信封上没有邮票，没有邮戳，也没有寄信人，只在正面写着一行字：见夏亲启，请在退潮前拆开。她盯着那个竖钩看了好一会儿。';
    assert.equal(L.verifyQuote('没有邮戳，也没有寄信人', text), 'yes');
    assert.equal(L.verifyQuote('没有邮戳 也没有寄信人！', text), 'yes', '标点空白不算');
    // 40 字左右，只改了最后一个字 → near
    assert.equal(L.verifyQuote('信封上没有邮票，没有邮戳，也没有寄信人，只在正面写着一行字：见夏亲启，请在退潮前拆掉', text), 'near');
    assert.equal(L.verifyQuote('她把信撕成两半扔进了海里，转身就走', text), 'no');
    assert.equal(L.verifyQuote('', text), '');
    assert.equal(L.verifyQuote('见夏亲启改', text), 'no', '短的不算 near');
  });

  test('修卡：超长截断、多余字段丢掉、原话对不上原文的丢掉、别名换成正式名字、章号和 id 由程序填', () => {
    const text = '　　见夏把螺丝刀往桌上一拍：“嫌贵你自己拆。”客人不敢拆。阿婆说：“丫头，吃面。”';
    const raw = {
      idx: 1, chapterId: 'c9999', no: 88, extra: '多余',
      oneLine: '长'.repeat(80), summary: '短'.repeat(300),
      events: [{ what: '见夏拍螺丝刀', who: ['见夏'], importance: 7, quote: '「见夏把螺丝刀往桌上一拍」', foo: 1 }, { what: '' }],
      people: [{ surface: '见夏', name: '见夏', role: '出场' }, { surface: '阿婆', name: '陈阿婆', role: '说话' }, { surface: '见夏', name: '林见夏', role: '提到' }],
      places: ['修理铺', '修理铺'], changes: [{ who: '见夏', field: '心情', to: '生气', quote: '' }], lore: [{ name: '潮位表', kind: '奇物', desc: 'x' }],
      hook: '', highlights: [], lines: [{ who: '见夏', line: '嫌贵你自己拆' }, { who: '阿婆', line: '这句原文里根本没有出现过' }],
    };
    const names = new Map([['见夏', '林见夏']]);
    const card = L.sanitizeCard(raw, { chapter: { id: 'c0003', hash: 'h3' }, text, at: 't', version: 'card-1', names });
    assert.deepEqual(Object.keys(card).sort(), ['at', 'chapterId', 'changes', 'events', 'hash', 'highlights', 'hook', 'lines', 'lore', 'oneLine', 'people', 'places', 'promptVersion', 'summary'].sort());
    assert.equal(card.chapterId, 'c0003');
    assert.equal(card.hash, 'h3');
    assert.equal(card.promptVersion, 'card-1');
    assert.ok(L.len(card.oneLine) <= 40 && L.len(card.summary) <= 200);
    assert.equal(card.events.length, 1);
    assert.deepEqual(Object.keys(card.events[0]).sort(), ['importance', 'quote', 'verified', 'what', 'who']);
    assert.equal(card.events[0].importance, 2);
    assert.deepEqual(card.events[0].who, ['林见夏']);
    assert.equal(card.events[0].verified, 'yes');
    assert.deepEqual(card.people.map((p) => p.name), ['林见夏', '陈阿婆'], '同一个人只留一条');
    assert.equal(card.people[0].role, '出场');
    assert.equal(card.people[1].role, '出场');
    assert.deepEqual(card.places, ['修理铺']);
    assert.equal(card.changes[0].field, '其他');
    assert.equal(card.changes[0].verified, '');
    assert.equal(card.lore[0].kind, '其他');
    assert.deepEqual(card.lines, [{ who: '林见夏', line: '嫌贵你自己拆' }]);
  });

  test('人物表：别名记在正式名字下面；别名 → 正式名字只收没歧义的；精简版不超过 1500 字；删掉的人不进表', () => {
    const r = L.createRoster();
    L.rosterAdd(r, '林见夏', ['见夏', '丫头'], 5);
    L.rosterAdd(r, '见夏', [], 1); // 已经是别名：记到林见夏头上
    L.rosterAdd(r, '陈阿婆', ['阿婆'], 3);
    L.rosterAdd(r, '老板', [], 9); // 通用称呼不进表
    L.rosterAdd(r, '周屿', ['丫头'], 2); // 「丫头」两个人都叫 → 有歧义
    L.rosterAdd(r, '船长', [], 1, new Set(['船长']));
    assert.deepEqual([...r.keys()].sort(), ['周屿', '林见夏', '陈阿婆'].sort());
    assert.equal(r.get('林见夏').count, 6);
    const m = L.aliasMap(r);
    assert.equal(m.get('见夏'), '林见夏');
    // 泛称（阿婆）可以记成别名给 AI 看，但程序不自动换（D2a，规格 17.5 第 3 条）
    assert.equal(m.has('阿婆'), false);
    assert.ok(L.rosterText(r).includes('陈阿婆（又叫：阿婆）'));
    assert.equal(m.has('丫头'), false);
    assert.ok(L.rosterText(r).startsWith('林见夏（又叫：见夏、丫头）'));
    const big = L.createRoster();
    for (let i = 0; i < 400; i++) L.rosterAdd(big, `人物${i}号`, [`别名${i}`], 400 - i);
    const t = L.rosterText(big, 1500);
    assert.ok(L.len(t) <= 1500);
    assert.ok(t.startsWith('人物0号'), '出场多的在前');
  });

  test('人物汇总：正式名字相同的并；一个名字是另一个人的叫法 → 并过去；通用称呼不并；删掉的人不要', () => {
    const card = (id, people) => ({ chapterId: id, people });
    const cards = [
      card('c1', [{ surface: '林见夏', name: '林见夏', role: '出场' }, { surface: '老板', name: '老板', role: '出场' }]),
      card('c2', [{ surface: '见夏', name: '林见夏', role: '出场' }, { surface: '老板', name: '老板', role: '出场' }, { surface: '陈伯', name: '陈伯', role: '出场' }]),
      card('c3', [{ surface: '见夏', name: '见夏', role: '出场' }, { surface: '周屿', name: '周屿', role: '出场' }]),
      card('c4', [{ surface: '小周', name: '周屿', role: '出场' }, { surface: '陈伯', name: '陈伯', role: '提到' }]),
    ];
    const ps = L.aggregatePeople(cards);
    const jx = ps.find((p) => p.name === '林见夏');
    assert.deepEqual(jx.refs, ['c1', 'c2', 'c3']);
    assert.ok(jx.aliases.includes('见夏'));
    assert.ok(!ps.some((p) => p.name === '见夏'), '「见夏」并进了林见夏');
    assert.deepEqual(ps.filter((p) => p.name === '老板').map((p) => p.count), [1, 1], '通用称呼按章分开，不并');
    assert.deepEqual(ps.find((p) => p.name === '周屿').aliases, ['小周']);
    assert.equal(ps[0].name, '林见夏', '出场多的在前');
    // 描述性的称呼（「阿婆家老头子」）和真名连上了 → 正式名字用真名
    const ps3 = L.aggregatePeople([
      card('c1', [{ surface: '我家老头子', name: '阿婆家老头子', role: '提到' }]),
      card('c2', [{ surface: '我家老头子', name: '阿婆家老头子', role: '提到' }]),
      card('c3', [{ surface: '阿婆家老头子', name: '陈伯', role: '提到' }]),
    ]);
    assert.equal(ps3.length, 1);
    assert.equal(ps3[0].name, '陈伯');
    assert.ok(ps3[0].aliases.includes('阿婆家老头子'));
    const ps2 = L.aggregatePeople(cards, { removed: ['陈伯', '小周'] });
    assert.ok(!ps2.some((p) => p.name === '陈伯'));
    assert.deepEqual(ps2.find((p) => p.name === '周屿').refs, ['c3'], '叫法在删除名单里的那一条也不算');
  });

  test('名字像的人（程序先筛）：名字套在一起 / 同姓加称呼 / 从不同时出场又有同一个字；问过的、删掉的不筛；称呼字不算同一个字', () => {
    const P = (name, refs, aliases = []) => ({ name, aliases, refs });
    const people = [P('林见夏', ['c1', 'c2', 'c3']), P('见夏姐', ['c4', 'c5']), P('陈阿婆', ['c1', 'c2']), P('陈伯', ['c2', 'c3']), P('周屿', ['c1', 'c2']), P('阿屿', ['c4', 'c5']), P('船老大', ['c4', 'c5']), P('阿婆家老头子', ['c1', 'c2'])];
    const keys = (list) => list.map((x) => L.pairKey(x.a.name, x.b.name));
    const got = keys(L.mergeCandidates(people));
    assert.ok(got.includes(L.pairKey('林见夏', '见夏姐')));
    assert.ok(got.includes(L.pairKey('陈阿婆', '陈伯')));
    assert.ok(got.includes(L.pairKey('周屿', '阿屿')));
    assert.ok(!got.includes(L.pairKey('船老大', '阿婆家老头子')), '「老」是称呼字，不算名字里有同一个字');
    assert.ok(!got.includes(L.pairKey('林见夏', '周屿')));
    // 只是称呼的那个人，和从没同场的「陈伯」配一对；和同场过的「陈阿婆」不配（她们一起出现过）
    assert.ok(got.includes(L.pairKey('阿婆家老头子', '陈伯')) === false, '陈伯和他在 c2 同场过');
    const ord = (id) => Number(id.slice(1));
    const got3 = keys(L.mergeCandidates([P('阿婆家老头子', ['c1', 'c2']), P('陈伯', ['c3', 'c4']), P('船老大', ['c3', 'c4']), P('林见夏', ['c1', 'c2', 'c3', 'c4'])], { order: ord }));
    assert.deepEqual(got3, [L.pairKey('阿婆家老头子', '陈伯')], '称呼在前、带姓的名字在后才配；「船老大」不带姓不配');
    assert.ok(got.indexOf(L.pairKey('林见夏', '见夏姐')) < got.indexOf(L.pairKey('周屿', '阿屿')), '名字套在一起的排前面');
    const got2 = keys(L.mergeCandidates(people, { asked: new Set([L.pairKey('陈阿婆', '陈伯')]), removed: ['阿屿'] }));
    assert.ok(!got2.includes(L.pairKey('陈阿婆', '陈伯')) && !got2.some((k) => k.includes('阿屿')));
    assert.equal(L.mergeCandidates(people, { limit: 2 }).length, 2);
  });

  test('并发小工具：先顺序跑前几个，之后并发；出错不再开新的', async () => {
    const order = [];
    let running = 0; let peak = 0;
    await L.runPool([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], { conc: 3, serial: 4 }, async (x) => {
      running++; peak = Math.max(peak, running);
      if (x <= 4) assert.equal(running, 1, '前 4 个顺序跑');
      await sleep(5);
      order.push(x);
      running--;
    });
    assert.equal(order.length, 10);
    assert.equal(peak, 3);
    let started = 0;
    await assert.rejects(L.runPool([1, 2, 3, 4, 5, 6], { conc: 2 }, async (x) => { started++; await sleep(2); if (x === 2) throw new Error('坏'); }), /坏/);
    assert.ok(started < 6);
  });

  test('每份提示词：系统提示 + schema 合计在 2 万字以内；mock 的结果自己的校验能过', async () => {
    for (const n of ['card', 'people', 'arcs', 'book', 'merge']) {
      const s = (await import(`../../改编工作台/server/ai/prompts/${n}.mjs`)).default;
      assert.equal(s.name, n);
      assert.ok(s.version && typeof s.build === 'function' && typeof s.mock === 'function' && s.schema);
      assert.ok(s.system.length + JSON.stringify(s.schema).length < 20000, n);
      assert.ok(!/第\s*\d+\s*章/.test(s.system), `${n} 的系统提示里不放具体章号`);
    }
    const input = { chapters: [{ idx: 1, title: '甲', text: LINES.join('') }, { idx: 2, title: '乙', text: LINES.slice(3).join('') }], roster: '林见夏（又叫：见夏）', piece: null };
    assert.deepEqual(cardSpec.validate(cardSpec.mock(input), input), []);
    assert.ok(cardSpec.build(input).includes('=== 第 2 篇 ==='));
    assert.ok(cardSpec.validate({ cards: [{ idx: 1, oneLine: '', summary: '' }] }, input).some((e) => e.includes('要 2 张卡')));
    assert.ok(cardSpec.validate({ cards: [{ idx: 1, oneLine: '', summary: '' }, { idx: 1, oneLine: '', summary: '' }] }, input).some((e) => e.includes('出现了两次')));
  });
});

// ======================================================================
describe('read 整条流程（演示引擎）', () => {
  let pid; let chapters;
  before(async () => {
    pid = await newProject(await fsp.readFile(SAMPLE));
    chapters = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
  });

  test('按章数报进度、「正在读第 N 章」→ 接着整理档案（4 步）；每章一张卡；引文核对；result 形状', async () => {
    const { tools, rec } = makeTools(store);
    const result = await H.read({ id: 'j_r1', pid, params: { scope: 'first', count: 30 } }, tools);
    const total = chapters.length;
    assert.ok(rec.progress.every((p) => p.total === total));
    assert.ok(monotone(rec));
    assert.equal(rec.progress[0].done, 0);
    assert.equal(rec.progress.at(-1).done, total);
    const notes = rec.progress.map((p) => p.note);
    // 说明写同时在读的那几章的范围（D2a，规格 17.7 第 2 条）
    assert.ok(notes.some((n) => /^正在读第 1(–\d+)? 章$/.test(n || '')), notes.join(' / '));
    const tail = rec.progress.filter((p) => bibleStage.STEPS.includes(p.note));
    assert.deepEqual([...new Set(tail.map((p) => p.note))], bibleStage.STEPS);
    assert.ok(tail.every((p) => p.done === total), '整理档案时进度停在章数上');
    assert.deepEqual(Object.keys(result).sort(), ['characters', 'failed', 'read']);
    assert.equal(result.read, total);
    assert.deepEqual(result.failed, []);
    // 一个单元一次调用：示例小说两卷 → 2 次读
    assert.equal(rec.calls.filter((c) => c.spec === 'card').length, 2);
    const cardCall = rec.calls.find((c) => c.spec === 'card');
    assert.deepEqual(cardCall.input.chapters.map((c) => c.idx), cardCall.input.chapters.map((_, i) => i + 1), '单元内编号 1..n');
    assert.ok(!('id' in cardCall.input.chapters[0]) && !('no' in cardCall.input.chapters[0]), '不把章号、id 给 AI');
    const cards = await store.listCards(pid);
    assert.equal(cards.length, total);
    for (const card of cards) {
      const ch = chapters.find((c) => c.id === card.chapterId);
      const text = await store.getChapterText(pid, card.chapterId);
      assert.equal(card.hash, ch.hash);
      assert.equal(card.promptVersion, cardSpec.version);
      assert.ok(L.len(card.oneLine) <= 40 && L.len(card.summary) <= 200 && L.len(card.hook) <= 40);
      for (const q of [...card.events, ...card.changes, ...card.highlights]) assert.equal(q.verified, L.verifyQuote(q.quote, text));
      for (const p of card.people) assert.ok(text.includes(p.surface), `叫法在原文里：${p.surface}`);
      for (const l of card.lines) assert.ok(['yes', 'near'].includes(L.verifyQuote(l.line, text)));
    }
    // 引文核对得上的（yes / near）至少八成（只数核对过的）
    const checked = cards.flatMap((c) => [...(c.events || []), ...(c.changes || []), ...(c.highlights || [])]).filter((q) => q.verified);
    const ok = checked.filter((q) => q.verified === 'yes' || q.verified === 'near').length;
    assert.ok(!checked.length || ok / checked.length >= 0.8, `核对得上的 ${ok} / ${checked.length}`);
    const b = await store.getBible(pid);
    assert.equal(result.characters, b.characters.length);
    assert.ok(b.characters.length >= 2);
    assert.ok(b.characters.some((c) => c.name === '周屿'), '演示引擎认得出周屿（删人物那条测试靠它）');
    assert.equal(b.read.count, total);
    assert.ok(b.logline && b.synopsis);
    assert.equal(b.arcs.length, 2, '有卷就按卷分段');
    assert.ok(events.some((e) => e.what === 'cards' && e.pid === pid));
    assert.ok(events.some((e) => e.what === 'bible' && e.by === 'ai' && e.pid === pid));
  });

  test('续跑：有卡且 hash、promptVersion 都对得上的章跳过；对不上的重读', async () => {
    const again = makeTools(store);
    const r1 = await H.read({ id: 'j_r2', pid, params: { scope: 'rest' } }, again.tools);
    assert.equal(r1.read, 0);
    assert.equal(again.rec.progress[0].total, 0);
    assert.equal(again.rec.progress[0].note, '这一段都读过了，接着整理档案');
    assert.equal(again.rec.calls.filter((c) => c.spec === 'card').length, 0);
    // 一张卡的 promptVersion 旧了、另一张 hash 对不上 → 只重读这两章
    const c3 = await store.getCard(pid, chapters[2].id);
    await store.saveCard(pid, { ...c3, promptVersion: 'card-0' });
    const c12 = await store.getCard(pid, chapters[11].id);
    await store.saveCard(pid, { ...c12, hash: 'xxxx' });
    const third = makeTools(store);
    const r2 = await H.read({ id: 'j_r3', pid, params: { scope: 'first', count: 30 } }, third.tools);
    assert.equal(r2.read, 2);
    assert.equal(third.rec.progress[0].total, 2);
    const ids = third.rec.calls.filter((c) => c.spec === 'card').flatMap((c) => c.input.chapters.map((x) => x.title));
    assert.deepEqual(ids.sort(), [chapters[2].title, chapters[11].title].sort());
    assert.equal((await store.getCard(pid, chapters[2].id)).promptVersion, cardSpec.version);
  });

  test('range：只读给定的范围；first + count 只读前几章', async () => {
    const p2 = await newProject(await fsp.readFile(SAMPLE));
    const ch = (await store.getChapters(p2)).chapters;
    const a = makeTools(store);
    const r = await H.read({ id: 'j_r4', pid: p2, params: { scope: 'first', count: 3 } }, a.tools);
    assert.equal(r.read, 3);
    assert.equal(a.rec.progress[0].total, 3);
    const b = makeTools(store);
    const r2 = await H.read({ id: 'j_r5', pid: p2, params: { scope: 'range', from: ch[1].id, to: ch[5].id } }, b.tools);
    assert.equal(r2.read, 3, '第 2、3 章读过了，只读 4–6');
    assert.equal((await store.listCards(p2)).length, 6);
    const bible = await store.getBible(p2);
    assert.equal(bible.read.count, 6);
    assert.ok(bible.synopsis);
  });

  test('单元失败：重试 1 次，还不行把这几章记进 failed，不挡别的', async () => {
    const p3 = await newProject(await fsp.readFile(SAMPLE));
    const ch = (await store.getChapters(p3)).chapters;
    let tries = 0;
    const { tools } = makeTools(store, {
      runAI: async (o) => {
        if (o.spec.name === 'card' && o.input.chapters.some((c) => c.title === ch[4].title)) {
          tries++;
          throw new EngineError('failed');
        }
        return engineRunAI({ ...o, settings: { engine: 'mock' } });
      },
    });
    const r = await H.read({ id: 'j_r6', pid: p3, params: { scope: 'first' } }, tools);
    assert.equal(tries, 2, '重试 1 次');
    const firstVol = ch.filter((c) => c.vol === ch[0].vol).map((c) => c.id);
    assert.deepEqual(r.failed.map((f) => f.chapterId), firstVol);
    assert.ok(r.failed.every((f) => f.message === readStage.FAIL_MESSAGE));
    assert.equal(r.read, ch.length - firstVol.length);
    assert.equal((await store.listCards(p3)).length, ch.length - firstVol.length);
    assert.ok((await store.getBible(p3)).rev >= 1, '读出来的照样整理档案');
    // 补读（rest）：只读失败的那几章
    const again = makeTools(store);
    const r2 = await H.read({ id: 'j_r7', pid: p3, params: { scope: 'rest' } }, again.tools);
    assert.equal(r2.read, firstVol.length);
    assert.deepEqual(r2.failed, []);
  });

  test('没接上本机服务、和本机服务断了、这一轮没做成（「整个用不了」的错误）：整个任务停下，报人话', async () => {
    for (const code of ['noLink', 'link', 'round']) {
      const p4 = await newProject(await fsp.readFile(SAMPLE));
      const { tools } = makeTools(store, { runAI: async () => { throw new EngineError(code); } });
      await assert.rejects(H.read({ id: 'j_r8' + code, pid: p4, params: {} }, tools), (e) => e.code === code && e.message === MESSAGES[code]);
    }
  });

  test('校验没过：带着错误原因下一轮再问（假的 AI 先回错的、再回对的）', async () => {
    const p5 = await newProject(await fsp.readFile(SAMPLE));
    const prompts = [];
    let lastInput = null;
    const fakeRun = createRunAI();
    // 假的交给 AI 那一头（ai/hand.mjs 的 session）：这一份的提示词照收，头一回交回错的
    const session = {
      ask: async ({ prompt }) => {
        prompts.push(prompt);
        if (prompts.length === 1) return { json: { cards: [{ idx: 1, oneLine: '', summary: '' }, { idx: 1, oneLine: '', summary: '' }] }, engine: 'codex' };
        return { json: cardSpec.mock(lastInput), text: '', engine: 'codex' };
      },
    };
    // 一个一个读：第一个单元错了再问、对了，才轮到第二个单元
    const { tools } = makeTools(store, {
      settings: {}, caps: ONE,
      runAI: async (o) => {
        if (o.spec.name !== 'card') return engineRunAI({ ...o, settings: { engine: 'mock' } });
        lastInput = o.input;
        return fakeRun({ ...o, settings: {}, session });
      },
    });
    const r = await H.read({ id: 'j_r9', pid: p5, params: {} }, tools);
    assert.deepEqual(r.failed, []);
    assert.equal(prompts.length, 3, '第一个单元 2 次（错 → 对），第二个单元 1 次');
    assert.ok(prompts[1].includes('上一次的回答有下面这些问题'));
    assert.ok(/要 \d+ 张卡，你给了 2 张/.test(prompts[1]));
    assert.ok(prompts[1].includes('出现了两次'));
    assert.ok(!prompts[0].includes('上一次的回答'));
    // 提示词里用「第 N 篇」标章，不出现章 id
    assert.ok(prompts[0].includes('=== 第 1 篇 ==='));
    assert.ok(!/c00\d\d/.test(prompts[0]));
  });

  test('超过 2 万字的一章：切成几段分别读，再并成一张卡', async () => {
    const big = '第一章 很长的一章\n' + Array.from({ length: 180 }, () => '　　' + LINES.join('')).join('\n') + '\n第二章 短的一章\n　　' + LINES.join('');
    const p6 = await newProject(big, '长章.txt');
    const ch = (await store.getChapters(p6)).chapters;
    assert.ok(ch[0].chars > 20000);
    const { tools, rec } = makeTools(store);
    const r = await H.read({ id: 'j_r10', pid: p6, params: {} }, tools);
    assert.equal(r.read, 2);
    const pieces = rec.calls.filter((c) => c.spec === 'card' && c.input.piece);
    assert.ok(pieces.length >= 3);
    assert.ok(pieces.every((c) => c.input.chapters.length === 1 && L.len(c.input.chapters[0].text) <= 8000 * 1.2));
    const card = await store.getCard(p6, ch[0].id);
    assert.equal(card.chapterId, ch[0].id);
    assert.ok(card.events.length >= 3 && card.events.length <= 8);
    const text = await store.getChapterText(p6, ch[0].id);
    for (const e of card.events) assert.equal(e.verified, L.verifyQuote(e.quote, text));
  });
});

// ======================================================================
describe('read：暂停、继续、取消（真的任务队列）', () => {
  let pid;
  before(async () => {
    pid = await newProject(makeNovel(40, 3000), '暂停试验.txt');
  });

  function makeJobs(delayMs = 60) {
    const bus = new EventEmitter();
    const jobs = createJobs({
      store, bus, settings: { get: () => ({ engine: 'mock' }) }, log: () => {},
      runAI: async (o) => {
        await sleep(delayMs);
        return engineRunAI(o);
      },
    });
    readStage.register(jobs);
    bibleStage.register(jobs);
    jobs.markReady();
    return jobs;
  }

  test('暂停：手上的单元做完就停，不再开新的；继续后读完并整理档案', async () => {
    const jobs = makeJobs();
    const j = await jobs.add(pid, 'read', { scope: 'first', count: 100 });
    await waitFor(async () => (await jobs.get(j.id)).progress.done >= 4, 15000, '读了几章');
    await jobs.pause(j.id);
    await sleep(250); // 手上的单元收尾
    const d1 = (await jobs.get(j.id)).progress.done;
    await sleep(400);
    const s2 = await jobs.get(j.id);
    assert.equal(s2.state, 'paused');
    assert.equal(s2.progress.done, d1, '暂停后不再往下读');
    assert.equal(s2.progress.note, '已暂停');
    assert.ok(d1 < 40);
    await jobs.resume(j.id);
    const end = await waitFor(async () => { const x = await jobs.get(j.id); return x.state === 'done' ? x : null; }, 30000, '读完');
    assert.equal(end.result.read, 40);
    assert.equal(end.progress.done, 40);
    assert.equal((await store.listCards(pid)).length, 40);
    await jobs.close();
  });

  test('取消：停下来，状态 canceled；不整理档案；已存的卡留着，下次接着读', async () => {
    const p2 = await newProject(makeNovel(40, 3000), '取消试验.txt');
    const jobs = makeJobs();
    const j = await jobs.add(p2, 'read', { scope: 'first', count: 100 });
    await waitFor(async () => (await jobs.get(j.id)).progress.done >= 2, 15000, '读了几章');
    await jobs.cancel(j.id);
    await sleep(400);
    const s = await jobs.get(j.id);
    assert.equal(s.state, 'canceled');
    const n = (await store.listCards(p2)).length;
    assert.ok(n > 0 && n < 40);
    assert.equal((await store.getBible(p2)).rev, 0, '取消了不写档案');
    await jobs.close();
  });
});

// ======================================================================
describe('编剧删掉的人物不许加回来（规格 15 节第 6 条）', () => {
  test('真任务：read 读完接着整理时，removed 里的名字（或别名）不建、不并进别人', async () => {
    const pid = await newProject(await fsp.readFile(SAMPLE));
    const b0 = await store.getBible(pid);
    await store.saveBible(pid, { ...b0, removed: ['周屿'] }, { expectRev: b0.rev });
    const { tools, rec } = makeTools(store);
    await H.read({ id: 'j_rm1', pid, params: {} }, tools);
    const b = await store.getBible(pid);
    assert.ok(b.characters.length >= 1);
    assert.ok(!b.characters.some((c) => c.name === '周屿' || (c.aliases || []).includes('周屿')));
    assert.deepEqual(b.removed, ['周屿'], 'removed 原样留着');
    // 读的时候人物表里也没有他
    assert.ok(rec.calls.filter((c) => c.spec === 'card').every((c) => !String(c.input.roster).includes('周屿')));
    assert.ok(!rec.calls.filter((c) => c.spec === 'people').some((c) => c.input.people.some((p) => p.name === '周屿')));
  });

  test('演示任务：read 读完接着整理时也守这一条', async () => {
    const pid = await newProject(await fsp.readFile(SAMPLE));
    const D = {};
    devsim.register({ register: (t, fn) => (D[t] = fn) }, {});
    const first = makeTools(store);
    await D.read({ id: 'j_dv1', pid, params: { scope: 'first', count: 30 } }, first.tools);
    const b1 = await store.getBible(pid);
    const victim = b1.characters.find((c) => c.name === '周屿') || b1.characters[1];
    assert.ok(victim, '演示任务认出了人');
    // 编剧删掉他（记进 removed），再读一遍
    const names = [victim.name, ...(victim.aliases || [])];
    await store.saveBible(pid, { ...b1, characters: b1.characters.filter((c) => c !== victim), removed: names }, { expectRev: b1.rev });
    for (const c of await store.listCards(pid)) await store.saveCard(pid, { ...c, hash: 'old' }); // 逼它重读
    const again = makeTools(store);
    await D.read({ id: 'j_dv2', pid, params: { scope: 'first', count: 30 } }, again.tools);
    const b2 = await store.getBible(pid);
    assert.ok(!b2.characters.some((c) => names.includes(c.name) || (c.aliases || []).some((a) => names.includes(a))), '删掉的人没回来');
  });
});

// ======================================================================
describe('大的：400 章、100 万字的假小说', () => {
  test('演示引擎下 read + bible 跑完：不报错、内存不炸、进度单调', { timeout: 240000 }, async () => {
    const pid = await newProject(makeNovel(400, 2500, 100), '百万字.txt');
    const ch = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
    assert.equal(ch.length, 400);
    const chars = ch.reduce((n, c) => n + c.chars, 0);
    assert.ok(chars >= 950000, `字数 ${chars}`);
    const heap0 = process.memoryUsage().heapUsed;
    let peak = heap0;
    const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().heapUsed); }, 50);
    const { tools, rec } = makeTools(store, { settings: { engine: 'mock' }, caps: { read: 4, readChars: Infinity, write: 3, other: 6 } });
    const t0 = Date.now();
    let result;
    try {
      result = await H.read({ id: 'j_big', pid, params: { scope: 'rest' } }, tools);
    } finally {
      clearInterval(timer);
    }
    const ms = Date.now() - t0;
    assert.equal(result.read, 400);
    assert.deepEqual(result.failed, []);
    assert.ok(monotone(rec), '进度单调');
    assert.ok(rec.progress.every((p) => p.total === 400));
    const units = rec.calls.filter((c) => c.spec === 'card').length;
    assert.ok(units >= 125 && units <= 210, `单元数 ${units}`);
    assert.ok(rec.calls.filter((c) => c.spec === 'card').every((c) => c.input.chapters.reduce((n, x) => n + L.len(L.norm(x.text)), 0) <= 8000));
    assert.ok(peak - heap0 < 600 * 1024 * 1024, `内存涨了 ${Math.round((peak - heap0) / 1048576)} MB`);
    const b = await store.getBible(pid);
    assert.equal(b.read.count, 400);
    assert.ok(b.characters.length >= 3);
    assert.ok(b.characters.filter((c) => c.identity).length <= bibleStage.MAX_BIO);
    assert.equal(b.arcs.length, 4 * Math.ceil(100 / 20), '一卷 100 章 > 40 → 每 20 章一段');
    assert.ok(L.len(b.synopsis) <= 800 && L.len(b.logline) <= 40);
    const peopleCalls = rec.calls.filter((c) => c.spec === 'people');
    assert.ok(peopleCalls.every((c) => c.input.people.length <= 10));
    for (const c of peopleCalls) for (const p of c.input.people) assert.ok(p.materials.reduce((n, m) => n + L.len(m.text) + 6, 0) <= bibleStage.MATERIAL_LIMIT);
    console.log(`# 400 章 read + bible（演示引擎）：${ms} ms，单元 ${units}，内存峰值多 ${Math.round((peak - heap0) / 1048576)} MB`);
  });
});

// S1b：分集大纲（plan / planOne）和钩子链（links）的真任务，用演示引擎跑，不调真的 AI。
// 跑法：node --test 通用工具/测试/改编工作台/stages.plan.test.mjs
process.env.MOCK_DELAY_MS = '0';
process.env.DEVSIM_FAST = '1';

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createStore } from '../../改编工作台/server/lib/store.mjs';
import { importToProject } from '../../改编工作台/server/lib/importer.mjs';
import { runAI } from '../../改编工作台/server/ai/engine.mjs';
import * as devsim from './tools/devsim.mjs';
import * as planStage from '../../改编工作台/server/ai/stages/plan.mjs';
import * as linksStage from '../../改编工作台/server/ai/stages/links.mjs';
import planSpec from '../../改编工作台/server/ai/prompts/plan.mjs';
import { validatePlan, repairPlan, splitWindows, splitCount } from '../../改编工作台/server/ai/writelib.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const SAMPLE = path.join(APP, 'samples', '雾港来信.txt');

// ---------- 共用 ----------
const H = {};
planStage.register({ register: (t, fn) => { H[t] = fn; } });
linksStage.register({ register: (t, fn) => { H[t] = fn; } });
const D = {};
devsim.register({ register: (t, fn) => { D[t] = fn; } });

const mockAI = (opts) => runAI({ ...opts, settings: { engine: 'mock' } });

function toolsFor(store, { ai = mockAI } = {}) {
  const rec = { progress: [], delta: [], calls: [] };
  const tools = {
    store, signal: new AbortController().signal, log: () => {},
    runAI: async (opts) => { rec.calls.push(opts); return ai(opts, rec.calls.length); },
    progress(done, total, note) { rec.progress.push(done && typeof done === 'object' ? { ...done } : { done, total, note }); },
    delta(p) { rec.delta.push(p); },
    checkPaused: async () => {},
  };
  return { tools, rec };
}
async function run(store, pid, type, params = {}, opt = {}) {
  const job = { id: store.newId('j'), pid, type, params };
  const { tools, rec } = toolsFor(store, opt);
  let result; let error = null;
  try { result = await H[type](job, tools); } catch (e) { error = e; }
  return { job, result, error, rec };
}
async function devRead(store, pid) {
  const job = { id: 'j_read', pid, type: 'read', params: { scope: 'range' } };
  const { tools } = toolsFor(store);
  await D.read(job, tools);
}
const noteList = (rec) => rec.progress.map((p) => p.note).filter(Boolean);
const monotone = (rec) => rec.progress.every((p, i) => i === 0 || p.done >= rec.progress[i - 1].done);

async function mkProject(TMP, { text, name = '雾港来信.txt' } = {}) {
  const events = [];
  const bus = new EventEmitter();
  bus.on('changed', (e) => events.push(e));
  const store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus });
  const buf = text ? Buffer.from(text, 'utf8') : await fsp.readFile(SAMPLE);
  const out = await importToProject(store, { buf, fileName: name });
  const pid = out.project.id;
  await devRead(store, pid);
  const vis = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
  return { store, pid, vis, events };
}

// 给定 from/to 的假 AI（编号换章 id 用）
function planJson(eps, skipped = [], decided = ['先这样分。']) {
  return { episodes: eps.map(([from, to], i) => ({ from, to, title: `第${i + 1}个`, pickup: i ? '接住上一集' : '', core: '讲一件事。', hook: '停在这里？', hookType: ['悬念', '危机', '反转', '身份'][i % 4], people: ['见夏'], places: ['修理铺'], notes: [] })), skipped, decided };
}

describe('writelib：分窗、校验、修补', () => {
  test('超过 40 章才分窗，每窗约 30 章', () => {
    assert.deepEqual(splitWindows(40), [[0, 40]]);
    const w = splitWindows(95);
    assert.equal(w.length, 4);
    assert.equal(w[0][0], 0); assert.equal(w.at(-1)[1], 95);
    assert.ok(w.every(([a, b]) => b - a >= 23 && b - a <= 30));
    assert.deepEqual(splitCount(10, [30, 30, 35]).reduce((a, b) => a + b, 0), 10);
  });
  test('validatePlan 指出：编号越界、重叠、没着落的章、数量不对、跨过锁定集、标题太长、钩子类型连 3 集', () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ n: i + 1, id: `c${i + 1}` }));
    const ok = validatePlan(planJson([[1, 3], [4, 5], [6, 8]]), { items, count: 3, firstEmpty: true });
    assert.deepEqual(ok, []);
    const bad = validatePlan({ ...planJson([[1, 3], [3, 5], [7, 9]]), skipped: [] }, { items, count: 2, lockedAfter: new Set([4]) });
    const all = bad.join('\n');
    assert.match(all, /重叠/); assert.match(all, /不合法/); assert.match(all, /既没进任何一集/); assert.match(all, /正好 2 集/); assert.match(all, /锁定/);
    const j = planJson([[1, 2], [3, 4], [5, 6], [7, 8]]);
    j.episodes.forEach((e) => { e.hookType = '悬念'; });
    j.episodes[0].title = '这是一个非常非常长的标题啊啊';
    const e2 = validatePlan(j, { items });
    assert.ok(e2.some((x) => x.includes('超过 12 个字')));
    assert.ok(e2.some((x) => x.includes('连着 3 集')));
  });
  test('repairPlan：重叠挪开、没着落的章进 skipped、跨锁定集截断、多了就并、少了就拆', () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ n: i + 1, id: `c${i + 1}` }));
    const r = repairPlan(planJson([[1, 3], [2, 5], [8, 9]]), { items });
    assert.deepEqual(r.episodes.map((e) => e.chapters), [['c1', 'c2', 'c3'], ['c4', 'c5'], ['c8', 'c9']]);
    assert.deepEqual(r.skipped, ['c6', 'c7', 'c10']);
    const r2 = repairPlan(planJson([[1, 6]]), { items, lockedAfter: new Set([4]) });
    assert.deepEqual(r2.episodes[0].chapters, ['c1', 'c2', 'c3', 'c4']);
    assert.ok(r2.skipped.includes('c5'));
    const r3 = repairPlan(planJson([[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]]), { items, count: 3 });
    assert.equal(r3.episodes.length, 3);
    assert.equal(r3.episodes.flatMap((e) => e.chapters).length, 10);
    const r4 = repairPlan(planJson([[1, 10]]), { items, count: 3 });
    assert.equal(r4.episodes.length, 3);
    assert.deepEqual(r4.episodes.flatMap((e) => e.chapters), items.map((x) => x.id));
    const r5 = repairPlan(planJson([[1, 4]]), { items, allowTail: true });
    assert.deepEqual(r5.skipped, [], '只分前面一部分时，后面的章不进 skipped');
  });
});

describe('plan（示例小说 17 章）', () => {
  let TMP; let P;
  before(async () => {
    await fsp.mkdir(TMP_ROOT, { recursive: true });
    TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'S1b-test-plan-'));
    P = await mkProject(TMP);
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

  test('new：进度「正在排第 N–M 章」、没有 delta、patchPlan 写进去；感言进 skipped；每章都有着落；result 形状', async () => {
    const { store, pid, vis, events } = P;
    events.length = 0;
    const { result, error, rec } = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, episodeSec: 120, count: 'auto', requirements: '', mode: 'new' });
    assert.equal(error, null);
    assert.equal(rec.delta.length, 0);
    assert.equal(rec.calls.length, 1);
    assert.ok(monotone(rec));
    assert.ok(rec.progress.every((x) => x.total === 1));
    assert.ok(noteList(rec).includes(`正在排第 ${vis[0].no}–${vis.at(-1).no} 章`));
    // 给 AI 的材料：感言不在里面，编号从 1 连续
    const items = rec.calls[0].input.items;
    assert.deepEqual(items.map((x) => x.n), items.map((_, i) => i + 1));
    assert.ok(!items.some((x) => x.title === '上架感言'));
    assert.ok(items.every((x) => x.oneLine !== undefined), '读过的章带章节卡');
    const p = await store.getPlan(pid);
    assert.deepEqual(result, { added: p.episodes.length, total: p.episodes.length, reused: 0, unmatched: [] });
    const gan = vis.find((c) => c.title === '上架感言');
    assert.ok(p.skipped.includes(gan.id));
    const used = p.episodes.flatMap((e) => e.chapters);
    assert.equal(new Set(used).size, used.length, '各集不重叠');
    for (const c of vis) assert.ok(used.includes(c.id) || p.skipped.includes(c.id), `第 ${c.no} 章有着落`);
    // 各集按章顺序
    const ord = new Map(vis.map((c, i) => [c.id, i]));
    const flatOrd = used.map((id) => ord.get(id));
    assert.deepEqual(flatOrd, [...flatOrd].sort((a, b) => a - b));
    for (const e of p.episodes) {
      for (const k of ['id', 'no', 'title', 'chapters', 'pickup', 'core', 'hook', 'hookType', 'people', 'places', 'notes', 'targetSec', 'locked', 'link', 'planHash']) assert.ok(k in e, `集缺 ${k}`);
      assert.ok([...e.title].length <= 12);
      assert.ok(e.notes.length <= 3 && e.places.length <= 3);
      assert.equal(e.targetSec, 120);
      assert.match(e.id, /^e\d{3}$/);
    }
    assert.equal(p.episodes[0].pickup, '', '第 1 集的接是空的');
    assert.ok(p.episodes.slice(1).every((e) => e.pickup));
    assert.ok(p.decided.length >= 1 && p.decided.length <= 5);
    assert.deepEqual(p.params, { from: vis[0].id, to: vis.at(-1).id, episodeSec: 120, count: 'auto', requirements: '' });
    assert.ok(events.some((e) => e.what === 'plan' && e.by === 'ai'));
  });

  test('AI 用编号交回，程序换成章 id（编号跳过感言）', async () => {
    const { store, pid, vis } = P;
    // 可用的章 = 去掉感言的 16 章：n=6 → 第 6 章，n=7 → 第 8 章（第 7 章是感言）
    const ai = async () => ({ json: planJson([[1, 3], [4, 7], [8, 12], [13, 16]]), text: '' });
    const { error, rec } = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 4, mode: 'new', episodeSec: 120 }, { ai });
    assert.equal(error, null);
    assert.equal(rec.calls.length, 1);
    const p = await store.getPlan(pid);
    const avail = vis.filter((c) => c.title !== '上架感言').map((c) => c.id);
    assert.deepEqual(p.episodes.map((e) => e.chapters), [avail.slice(0, 3), avail.slice(3, 7), avail.slice(7, 12), avail.slice(12, 16)]);
    assert.ok(p.episodes[1].chapters.includes(vis[5].id) && p.episodes[1].chapters.includes(vis[7].id));
    assert.ok(!p.episodes.some((e) => e.chapters.includes(vis[6].id)), '感言不进集');
    assert.equal(p.episodes[0].people[0], p.episodes[0].people[0]);
  });

  test('人物名字换成档案里的正式名字', async () => {
    const { store, pid, vis } = P;
    const b = await store.getBible(pid);
    const withAlias = b.characters.find((c) => c.aliases.length);
    const ai = async () => { const j = planJson([[1, 8], [9, 16]]); j.episodes[0].people = [withAlias.aliases[0]]; return { json: j, text: '' }; };
    await run(store, pid, 'plan', { count: 2, mode: 'new', from: vis[0].id, to: vis.at(-1).id }, { ai });
    const p = await store.getPlan(pid);
    assert.deepEqual(p.episodes[0].people, [withAlias.name]);
  });

  test('校验不过带原因重试；第二次对了就用它', async () => {
    const { store, pid, vis } = P;
    const ai = async (opts, n) => ({ json: n === 1 ? planJson([[1, 5], [4, 9]]) : planJson([[1, 5], [6, 10], [11, 16]]), text: '' });
    const { error, rec } = await run(store, pid, 'plan', { mode: 'new', count: 'auto', from: vis[0].id, to: vis.at(-1).id }, { ai });
    assert.equal(error, null);
    assert.equal(rec.calls.length, 2);
    assert.ok(!rec.calls[0].input.fix);
    assert.ok(rec.calls[1].input.fix.some((f) => f.includes('重叠')), '第二次带上原因');
    assert.ok(planSpec.build(rec.calls[1].input).includes('上一次的回答有下面这些问题'));
    const p = await store.getPlan(pid);
    assert.equal(p.episodes.length, 3);
  });

  test('重试用完还差一点：程序自己补（没着落的章归到 skipped）', async () => {
    const { store, pid, vis } = P;
    const ai = async () => ({ json: planJson([[1, 5], [8, 12]]), text: '' });
    const { error, rec } = await run(store, pid, 'plan', { mode: 'new', count: 'auto', from: vis[0].id, to: vis.at(-1).id }, { ai });
    assert.equal(error, null);
    assert.equal(rec.calls.length, 3, '1 次 + 重试 2 次');
    const p = await store.getPlan(pid);
    const avail = vis.filter((c) => c.title !== '上架感言').map((c) => c.id);
    for (const k of [5, 6, 12, 13, 14, 15]) assert.ok(p.skipped.includes(avail[k]), `第 ${k + 1} 个编号进了 skipped`);
    assert.equal(p.episodes.length, 2);
  });

  test('append：接在最后一集后面，带上现有最后 3 集；count 是数字就正好那么多集', async () => {
    const { store, pid, vis } = P;
    // 先只分前 8 章
    await run(store, pid, 'plan', { from: vis[0].id, to: vis[7].id, count: 'auto', mode: 'new', episodeSec: 120 });
    let p = await store.getPlan(pid);
    const n0 = p.episodes.length;
    const { result, error, rec } = await run(store, pid, 'plan', { count: 2, mode: 'append', episodeSec: 120, requirements: '' });
    assert.equal(error, null);
    const input = rec.calls[0].input;
    assert.deepEqual(input.prev.map((e) => e.title), p.episodes.slice(-3).map((e) => e.title), '带上现有最后 3 集');
    assert.equal(input.items[0].id, vis[8].id, '从没分过的第一章开始');
    assert.equal(input.allowTail, true);
    assert.equal(input.firstEmpty, false);
    p = await store.getPlan(pid);
    assert.deepEqual(result, { added: 2, total: n0 + 2, reused: 0, unmatched: [] });
    assert.ok(p.episodes[n0].pickup, '接着分的第一集要接上一集');
    assert.equal(p.params.from, vis[0].id);
  });

  test('redo：锁定的集原样留在原位，新集绕开它的章；AI 材料里标出锁定的集', async () => {
    const { store, pid, vis } = P;
    await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 'auto', mode: 'new', episodeSec: 120 });
    let p = await store.getPlan(pid);
    const lockedEp = p.episodes[1];
    lockedEp.locked = true; lockedEp.title = '编剧锁定的这一集';
    await store.savePlan(pid, p, { expectRev: p.rev });
    const { result, error, rec } = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, episodeSec: 90, count: 4, requirements: '节奏快一点', mode: 'redo' });
    assert.equal(error, null);
    const input = rec.calls[0].input;
    assert.equal(input.locked.length, 1);
    assert.equal(input.locked[0].title, '编剧锁定的这一集');
    assert.ok(!input.items.some((x) => lockedEp.chapters.includes(x.id)), '锁定集的章不给 AI');
    assert.equal(input.requirements, '节奏快一点');
    p = await store.getPlan(pid);
    assert.equal(result.added, 4);
    assert.equal(result.total, 5);
    const kept = p.episodes.find((e) => e.id === lockedEp.id);
    assert.equal(kept.title, '编剧锁定的这一集');
    assert.deepEqual(kept.chapters, lockedEp.chapters);
    assert.equal(kept.no, 2, '锁定的集还在原来的位置');
    assert.ok(!p.episodes.filter((e) => !e.locked).some((e) => e.chapters.some((c) => kept.chapters.includes(c))), '新集不碰锁定集的章');
    assert.ok(p.episodes.filter((e) => !e.locked).every((e) => e.targetSec === 90));
    // 锁定集后面那一集接它的钩（材料里锁定集的位置在第一集之后）
    assert.ok(input.locked[0].after >= 1);
  });

  test('出错：AI 报错就以一句人话报错，不写大纲', async () => {
    const { store, pid } = P;
    const rev = (await store.getPlan(pid)).rev;
    const ai = async () => { throw Object.assign(new Error('x'), { userMessage: 'AI 这次没答上来，再试一次' }); };
    const { error } = await run(store, pid, 'plan', { mode: 'new', count: 'auto' }, { ai });
    assert.equal(error.userMessage, 'AI 这次没答上来，再试一次');
    assert.equal((await store.getPlan(pid)).rev, rev);
  });

  test('planOne：只换那几个字段，章节不变；result 带 before；锁定的报错', async () => {
    const { store, pid } = P;
    let p = await store.getPlan(pid);
    const ep = p.episodes.find((e) => !e.locked && e.no > 1);
    const { result, error, rec } = await run(store, pid, 'planOne', { episodeId: ep.id, instruction: '开头更快一点' });
    assert.equal(error, null);
    assert.equal(rec.delta.length, 0);
    assert.equal(rec.calls[0].input.instruction, '开头更快一点');
    assert.ok(rec.calls[0].input.prev && rec.calls[0].input.chapters.length === ep.chapters.length);
    assert.deepEqual(Object.keys(result).sort(), ['before', 'engine', 'episodeId']); // 规格 18.4 第 8 条：结果带 engine
    assert.ok(['mock', 'claude'].includes(result.engine));
    assert.deepEqual(result.before, ep);
    p = await store.getPlan(pid);
    const now1 = p.episodes.find((e) => e.id === ep.id);
    for (const k of ['id', 'no', 'chapters', 'locked', 'targetSec']) assert.deepEqual(now1[k], ep[k], `${k} 不该变`);
    assert.ok(now1.notes.some((n) => n.includes('开头更快一点')));
    assert.notEqual(now1.core, ep.core);
    assert.ok(rec.progress.length >= 2);
    const locked = p.episodes.find((e) => e.locked);
    const bad = await run(store, pid, 'planOne', { episodeId: locked.id, instruction: '' });
    assert.equal(bad.error.userMessage, '这一集锁着，先解锁');
    const gone = await run(store, pid, 'planOne', { episodeId: 'e999', instruction: '' });
    assert.ok(gone.error.userMessage.includes('找不到'));
  });
});

describe('plan：超过 40 章分窗', () => {
  let TMP; let P;
  before(async () => {
    TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'S1b-test-plan-win-'));
    const names = ['林见夏', '周屿', '陈阿婆'];
    let text = '长篇试读\n\n';
    for (let i = 1; i <= 64; i++) {
      text += `第${i}章 第${i}个夜晚\n\n`;
      for (let k = 0; k < 6; k++) text += `　　${names[(i + k) % 3]}推开修理铺的门，看见桌上多了第${i}样东西。${names[(i + k + 1) % 3]}说：“这是谁放的？”她摇摇头，把它收进抽屉里。\n`;
      text += '\n';
    }
    P = await mkProject(TMP, { text, name: '长篇试读.txt' });
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

  test('64 章分 3 窗顺序出：按窗报进度；后窗带前窗最后 3 集和已有的 decided；数字按窗分配', async () => {
    const { store, pid, vis } = P;
    assert.equal(vis.length, 64);
    const { result, error, rec } = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 21, mode: 'new', episodeSec: 120 });
    assert.equal(error, null);
    assert.equal(rec.calls.length, 3);
    assert.ok(rec.progress.every((x) => x.total === 3) && monotone(rec));
    const notes = noteList(rec).filter((n) => n.startsWith('正在排第'));
    assert.equal(notes.length, 3);
    assert.equal(notes[0], `正在排第 1–${rec.calls[0].input.items.at(-1).no} 章`);
    assert.ok(rec.calls.every((c) => c.input.items.length <= 30 && c.input.items.length >= 20));
    assert.deepEqual(rec.calls[0].input.prev, []);
    assert.equal(rec.calls[1].input.prev.length, 3, '后窗带上前窗最后 3 集');
    assert.ok(rec.calls[1].input.decided.length >= 1, '带上已有的 decided');
    assert.equal(rec.calls[1].input.firstEmpty, false);
    assert.equal(rec.calls.reduce((k, c) => k + c.input.count, 0), 21);
    const p = await store.getPlan(pid);
    assert.equal(result.added, 21);
    assert.equal(p.episodes.length, 21);
    const used = p.episodes.flatMap((e) => e.chapters);
    for (const c of vis) assert.ok(used.includes(c.id) || p.skipped.includes(c.id));
    assert.ok(p.decided.length <= 5);
    assert.deepEqual(p.episodes.map((e) => e.no), p.episodes.map((_, i) => i + 1));
  });
});

describe('links：检查钩子链', () => {
  let TMP; let P;
  before(async () => {
    TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'S1b-test-links-'));
    P = await mkProject(TMP);
    await run(P.store, P.pid, 'plan', { from: P.vis[0].id, to: P.vis.at(-1).id, count: 6, mode: 'new', episodeSec: 120 });
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

  test('不带 fix：按集报进度；只写各集的 link；result { ok, warn }', async () => {
    const { store, pid, events } = P;
    const p0 = await store.getPlan(pid);
    events.length = 0;
    const { result, error, rec } = await run(store, pid, 'links', {});
    assert.equal(error, null);
    assert.equal(rec.delta.length, 0);
    assert.ok(rec.progress.every((x) => x.total === p0.episodes.length) && monotone(rec));
    assert.equal(rec.progress.at(-1).done, p0.episodes.length);
    assert.equal(rec.calls[0].input.pairs.length, p0.episodes.length - 1);
    const p = await store.getPlan(pid);
    assert.deepEqual(result, { ok: p.episodes.filter((e) => e.link.state === 'ok').length, warn: p.episodes.filter((e) => e.link.state === 'warn').length });
    assert.equal(p.episodes[0].link.state, 'ok');
    assert.equal(p.episodes[3].link.state, 'warn', '演示引擎：每 4 对有一对没接住');
    assert.ok(p.episodes[3].link.note.length > 5);
    p.episodes.forEach((e, i) => assert.deepEqual({ ...e, link: null }, { ...p0.episodes[i], link: null }, '只动了 link'));
    assert.deepEqual(events.filter((e) => e.what === 'plan').map((e) => e.by), ['ai']);
  });

  test('检查过程中编剧改了某一集的「接」：这一集留 unknown，别的集照常写（第 15 节第 7 条）', async () => {
    const { store, pid } = P;
    // 先把 link 全清成 unknown
    let p = await store.getPlan(pid);
    p.episodes.forEach((e) => { e.pickup += ' '; });
    await store.savePlan(pid, p, { expectRev: p.rev });
    p = await store.getPlan(pid);
    const target = p.episodes[2];
    const ai = async (opts) => {
      const cur = await store.getPlan(pid);
      cur.episodes[2].pickup = '编剧刚改的接';
      await store.savePlan(pid, cur, { expectRev: cur.rev });
      return mockAI(opts);
    };
    const { result, error } = await run(store, pid, 'links', {}, { ai });
    assert.equal(error, null);
    p = await store.getPlan(pid);
    const t = p.episodes.find((e) => e.id === target.id);
    assert.equal(t.pickup, '编剧刚改的接');
    assert.equal(t.link.state, 'unknown');
    assert.equal(p.episodes[1].link.state, 'ok');
    assert.equal(result.ok + result.warn, p.episodes.length - 1);
  });

  test('「接」是空的：不问 AI，直接标没接住；AI 漏给结论的集留 unknown', async () => {
    const { store, pid } = P;
    let p = await store.getPlan(pid);
    p.episodes[4].pickup = '';
    p.episodes[1].pickup += '（改过）';
    await store.savePlan(pid, p, { expectRev: p.rev });
    const ai = async (opts) => { const r = await mockAI(opts); r.json.results = r.json.results.filter((x) => x.no !== 2); return r; };
    const { rec } = await run(store, pid, 'links', {}, { ai });
    assert.ok(!rec.calls[0].input.pairs.some((x) => x.no === 5));
    p = await store.getPlan(pid);
    assert.equal(p.episodes[4].link.state, 'warn');
    assert.equal(p.episodes[1].link.state, 'unknown', '没给结论的不写，留着 store 重算出的 unknown');
  });

  test('带 fix：给那一集写一个新的「接」，不改大纲；第 1 集报错', async () => {
    const { store, pid } = P;
    const p = await store.getPlan(pid);
    const { result, error, rec } = await run(store, pid, 'links', { fix: p.episodes[3].id });
    assert.equal(error, null);
    assert.deepEqual(Object.keys(result).sort(), ['episodeId', 'newPickup']);
    assert.equal(result.episodeId, p.episodes[3].id);
    assert.ok(result.newPickup.length > 5);
    assert.equal(rec.calls[0].input.prev.hook, p.episodes[2].hook);
    assert.equal((await store.getPlan(pid)).rev, p.rev, '带 fix 不改大纲');
    const first = await run(store, pid, 'links', { fix: p.episodes[0].id });
    assert.ok(first.error.userMessage.includes('第 1 集'));
  });
});

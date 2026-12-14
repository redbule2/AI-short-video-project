// S1b：写剧本（write）的真任务 + 拼上下文（context.mjs），用演示引擎和假的 runAI 跑，不调真的 AI。
// 跑法：node --test 通用工具/测试/改编工作台/stages.write.test.mjs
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
import { runAI, EngineError } from '../../改编工作台/server/ai/engine.mjs';
import { createJobs } from '../../改编工作台/server/ai/jobs.mjs';
import * as devsim from './tools/devsim.mjs';
import * as planStage from '../../改编工作台/server/ai/stages/plan.mjs';
import * as writeStage from '../../改编工作台/server/ai/stages/write.mjs';
import writeSpec from '../../改编工作台/server/ai/prompts/write.mjs';
import { loadMaterials, buildWriteContext, sourceBlocks } from '../../改编工作台/server/ai/context.mjs';
import { checkEpisodeText } from '../../改编工作台/server/ai/writelib.mjs';
import { parseEpisodeText, estimateBeatSec } from '../../改编工作台/js/core/scriptfmt.js';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const SAMPLE = path.join(APP, 'samples', '雾港来信.txt');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const H = {};
planStage.register({ register: (t, fn) => { H[t] = fn; } });
writeStage.register({ register: (t, fn) => { H[t] = fn; } });
const D = {};
devsim.register({ register: (t, fn) => { D[t] = fn; } });
const mockAI = (opts) => runAI({ ...opts, settings: { engine: 'mock' } });
const flat = (s) => (s?.scenes || []).flatMap((sc) => sc.beats || []);

// 12-14 起 AI 一轮交完才有字：tools 里没有 delta（处理函数要是还叫它就当场报错）；不给 caps = 一轮写一集
function toolsFor(store, { ai = mockAI } = {}) {
  const rec = { progress: [], calls: [] };
  const tools = {
    store, signal: new AbortController().signal, log: () => {},
    runAI: async (opts) => { rec.calls.push(opts); return ai(opts, rec.calls.length); },
    progress(done, total, note) { rec.progress.push(done && typeof done === 'object' ? { ...done } : { done, total, note }); },
    checkPaused: async () => {},
  };
  return { tools, rec };
}
async function run(store, pid, type, params = {}, opt = {}) {
  const job = { id: store.newId('j'), pid, type, params };
  const { tools, rec } = toolsFor(store, opt);
  let result; let error = null;
  try { result = await (type === 'read' ? D.read : H[type])(job, tools); } catch (e) { error = e; }
  return { job, result, error, rec };
}
const noteList = (rec) => rec.progress.map((p) => p.note).filter(Boolean);

// 假 AI：按顺序回一组文本（整份交回）
function scripted(texts) {
  return async (opts, n) => {
    const t = typeof texts[n - 1] === 'function' ? await texts[n - 1](opts) : texts[Math.min(n, texts.length) - 1];
    return { text: t, json: null, ms: 1 };
  };
}
const goodText = (opts) => writeSpec.mock(opts.input);

describe('write', () => {
  let TMP; let store; let pid; let vis; let plan; const events = [];
  before(async () => {
    await fsp.mkdir(TMP_ROOT, { recursive: true });
    TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'S1b-test-write-'));
    const bus = new EventEmitter();
    bus.on('changed', (e) => events.push(e));
    store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus });
    const out = await importToProject(store, { buf: await fsp.readFile(SAMPLE), fileName: '雾港来信.txt' });
    pid = out.project.id;
    await run(store, pid, 'read', { scope: 'range' });
    vis = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
    await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 6, mode: 'new', episodeSec: 120 });
    plan = await store.getPlan(pid);
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

  test('演示引擎的整集文本能过校验（条数、时长、钩子、结尾那一行）', async () => {
    const mats = await loadMaterials(store, pid);
    const ctx = await buildWriteContext(store, pid, plan.episodes[0].id, { mats });
    const text = writeSpec.mock(ctx.input);
    const r = checkEpisodeText(text, { settings: mats.settings, targetSec: 120, noToChapterId: mats.maps.noToId, allowedChapterIds: ctx.allowedChapterIds, banned: ctx.input.banned, no: 1 });
    assert.deepEqual(r.problems.map((p) => p.code), []);
    assert.ok(r.beats.length >= 10 && r.beats.length <= 14);
  });

  test('连写两集（一轮一集）：进度、写进去的形状对 11.2；第二集带上第一集的结尾', async () => {
    const ids = [plan.episodes[0].id, plan.episodes[1].id];
    events.length = 0;
    const { result, error, rec } = await run(store, pid, 'write', { episodeIds: ids });
    assert.equal(error, null);
    assert.deepEqual(result, { written: ids, failed: [] });
    assert.ok(rec.progress.every((x) => x.total === 2));
    assert.equal(rec.progress.at(-1).done, 2);
    assert.ok(noteList(rec).includes(`正在写第 ${plan.episodes[0].no} 集`));
    assert.ok(noteList(rec).includes(`正在写第 ${plan.episodes[1].no} 集`));
    // 第二集的上下文带上刚写完的第一集的结尾
    assert.equal(rec.calls[0].input.prev, null);
    assert.ok(rec.calls[1].input.prev.tail.includes('【'), '带上一集最后 3 条');
    assert.equal(rec.calls[1].input.prev.hook, plan.episodes[0].hook);
    for (const [i, eid] of ids.entries()) {
      const text = await goodText(rec.calls[i]);
      const parsed = parseEpisodeText(text);
      const s = await store.getScript(pid, eid);
      const ep = plan.episodes[i];
      assert.equal(s.status, 'draft');
      const beats = flat(s);
      assert.deepEqual(beats.map((b) => b.text), parsed.scenes.flatMap((sc) => sc.beats.map((b) => b.text)), 'AI 交回的整集解析出来就是存下的条');
      assert.ok(beats.every((b) => b.origin === 'ai' && b.locked === false && b.sec === null && /^b_/.test(b.id) && ['orig', 'new'].includes(b.fidelity)));
      assert.ok(beats.filter((b) => b.fidelity === 'orig').every((b) => ep.chapters.includes(b.src)), '出处在这一集的章里');
      assert.ok(s.scenes.every((sc) => /^s_/.test(sc.id) && sc.place));
      assert.equal(s.title, ep.title); assert.equal(s.hook, ep.hook); assert.equal(s.core, ep.core); assert.equal(s.pickup, ep.pickup);
      assert.deepEqual(Object.keys(s.aiRef).sort(), ['at', 'chapters', 'chars', 'engine', 'jobId', 'people', 'prevTail']); // 规格 18.4 第 8 条
      assert.equal(s.aiRef.engine, 'mock', '测试用的假引擎写的');
      assert.deepEqual(s.aiRef.chapters, ep.chapters);
      assert.equal(s.aiRef.prevTail, i === 1);
      assert.ok(s.aiRef.chars > 500);
      assert.equal(s.basedOnPlanHash, ep.planHash);
      assert.deepEqual(s.suggestions || [], []);
    }
    assert.deepEqual(events.filter((e) => e.what === 'script').map((e) => [e.id, e.by, e.part]), ids.map((id) => [id, 'ai', 'all']));
  });

  test('上一集没写过：只带它大纲里的钩子（prevTail = false）', async () => {
    const eid = plan.episodes[3].id;
    const { error, rec } = await run(store, pid, 'write', { episodeIds: [eid] });
    assert.equal(error, null);
    assert.equal(rec.calls[0].input.prev.tail, '');
    assert.equal(rec.calls[0].input.prev.hook, plan.episodes[2].hook);
    assert.equal((await store.getScript(pid, eid)).aiRef.prevTail, false);
  });

  test('校验不过带着具体原因重试：先回太短的、再回好的；存下的是好的那一版', async () => {
    const eid = plan.episodes[2].id;
    const bad = `第3集｜试\n\n场1｜内｜修理铺｜夜\n【1】〔第5章〕\n△ 见夏推门。\n【2】〔第5章〕\n△ 她坐下。\n\n（第3集完）\n`;
    const { result, error, rec } = await run(store, pid, 'write', { episodeIds: [eid] }, { ai: scripted([bad, goodText]) });
    assert.equal(error, null);
    assert.deepEqual(result.written, [eid]);
    assert.equal(rec.calls.length, 2);
    assert.ok(rec.calls[1].input.fix.some((f) => f.includes('至少要 6 条')));
    assert.ok(writeSpec.build(rec.calls[1].input).includes('上一版没过'));
    const good = await goodText(rec.calls[1]);
    const s = await store.getScript(pid, eid);
    assert.deepEqual(flat(s).map((b) => b.text), parseEpisodeText(good).scenes.flatMap((sc) => sc.beats.map((b) => b.text)));
    assert.ok(noteList(rec).some((n) => n.includes('正在重写')));
  });

  test('被截断（没有「（第N集完）」）：当没写完，重试', async () => {
    const eid = plan.episodes[2].id;
    const cut = (opts) => goodText(opts).replace(/\n（第\d+集完）\n$/, '\n');
    const { error, rec } = await run(store, pid, 'write', { episodeIds: [eid] }, { ai: scripted([cut, goodText]) });
    assert.equal(error, null);
    assert.equal(rec.calls.length, 2);
    assert.ok(rec.calls[1].input.fix.some((f) => f.includes('没写完')));
  });

  test('时长不对：原因写「压到约 N 条」；结尾平平收住也算问题', async () => {
    const mats = await loadMaterials(store, pid);
    const long = Array.from({ length: 24 }, (_, i) => `【${i + 1}】〔第1章〕\n△ 见夏把收音机翻过来，拧开后盖，一颗一颗往外拆螺丝，拆完把螺丝排在桌上。\n林见夏：这东西我修了六年，头一回见。`).join('\n');
    const r = checkEpisodeText(`第1集｜试\n场1｜内｜修理铺｜夜\n${long}\n（第1集完）\n`, { settings: mats.settings, targetSec: 120, no: 1 });
    assert.ok(r.problems.some((p) => p.code === 'long' && p.msg.includes('压到约 12 条')));
    const flatEnd = Array.from({ length: 12 }, (_, i) => `【${i + 1}】〔第1章〕\n△ 见夏把收音机翻过来，拧开后盖，一颗一颗往外拆螺丝，拆完把螺丝排在桌上。\n林见夏：这东西我修了六年，头一回见。`).join('\n') + '\n△ 她关了灯，回屋睡觉了。';
    const r2 = checkEpisodeText(`第1集｜试\n场1｜内｜修理铺｜夜\n${flatEnd}\n（第1集完）\n`, { settings: mats.settings, targetSec: 120, no: 1 });
    assert.ok(r2.problems.some((p) => p.code === 'hook'));
    assert.ok(!r2.problems.some((p) => p.code === 'long' || p.code === 'short'));
  });

  test('结尾平平收住：只记下来，不重写（规格 17.4 第 1 条）', async () => {
    const eid = plan.episodes[2].id;
    const flatEnd = (opts) => goodText(opts).replace(/\n[^\n]*：[^\n]*？\n\n（第/, '\n△ 她关了灯，回屋睡觉了。\n\n（第');
    const { result, error, rec } = await run(store, pid, 'write', { episodeIds: [eid] }, { ai: scripted([flatEnd, flatEnd, flatEnd]) });
    assert.equal(error, null);
    assert.equal(rec.calls.length, 1, '钩子不触发重写');
    assert.deepEqual(result.written, [eid]);
    const s = await store.getScript(pid, eid);
    assert.ok(flat(s).at(-1).text.includes('回屋睡觉'));
  });

  test('重试 2 次还不过（三次都没写完）：收下最好的一版', async () => {
    const eid = plan.episodes[2].id;
    const cut = (opts) => goodText(opts).replace(/\n（第\d+集完）\n$/, '\n');
    const { result, error, rec } = await run(store, pid, 'write', { episodeIds: [eid] }, { ai: scripted([cut, cut, cut]) });
    assert.equal(error, null);
    assert.equal(rec.calls.length, 3, '1 次 + 重试 2 次');
    assert.deepEqual(result.written, [eid]);
  });

  test('禁用名单：这一集之后才出场的人；AI 写进去了就带原因重试', async () => {
    // 给档案加一个第 14 章才出场的人
    await store.patchBible(pid, (d) => { d.characters.push({ id: 'ch_late', name: '郑站长', aliases: ['老郑'], tier: '配角', firstChapter: vis[13].id, timeline: [], samples: [], refs: [vis[13].id] }); });
    const eid = plan.episodes[0].id;
    const withBan = (opts) => goodText(opts).replace('【2】', '【2】\n郑站长：我来看看。\n').replace(/\n【2】\n/, '\n');
    const { error, rec } = await run(store, pid, 'write', { episodeIds: [eid] }, { ai: scripted([withBan, goodText]) });
    assert.equal(error, null);
    assert.ok(rec.calls[0].input.banned.includes('郑站长'));
    assert.ok(writeSpec.build(rec.calls[0].input).includes('郑站长'));
    assert.equal(rec.calls.length, 2);
    assert.ok(rec.calls[1].input.fix.some((f) => f.includes('郑站长')));
    assert.ok(!flat(await store.getScript(pid, eid)).some((b) => b.text.includes('郑站长')));
  });

  test('整集再写：先存一版「AI 重写之前」；锁定的条留在原位；旧建议只留指着锁定条的', async () => {
    const eid = plan.episodes[0].id;
    const s0 = await store.getScript(pid, eid);
    const lockedBeat = flat(s0)[2];
    lockedBeat.locked = true; lockedBeat.text = '△ 编剧锁住的这一条。';
    s0.suggestions = [{ id: 'g_keep', kind: 'edit', beatId: lockedBeat.id, state: 'open' }, { id: 'g_gone', kind: 'edit', beatId: flat(s0)[0].id, state: 'open' }];
    s0.notes = [{ id: 'n_gone', beatId: flat(s0)[1].id, state: 'open' }];
    await store.saveScript(pid, s0, { expectRev: s0.rev, by: 'user' });
    const { result } = await run(store, pid, 'write', { episodeIds: [eid], instruction: '节奏快一点' });
    assert.deepEqual(result, { written: [eid], failed: [] });
    const s1 = await store.getScript(pid, eid);
    assert.equal(flat(s1)[2].id, lockedBeat.id);
    assert.equal(flat(s1)[2].text, '△ 编剧锁住的这一条。');
    assert.equal(flat(s1)[2].locked, true);
    assert.deepEqual(s1.suggestions.map((g) => g.id), ['g_keep']);
    assert.deepEqual(s1.notes, []);
    assert.equal(s1.status, 'draft');
    assert.ok((await store.listHistory(pid, eid)).some((h) => h.label === 'AI 重写之前'));
  });

  test('编剧的要求进提示词', async () => {
    const eid = plan.episodes[0].id;
    const { rec } = await run(store, pid, 'write', { episodeIds: [eid], instruction: '多给阿婆一点戏' });
    assert.ok(writeSpec.build(rec.calls[0].input).includes('多给阿婆一点戏'));
  });

  test('定稿的集跳过记进 failed；不在大纲里的集记进 failed；写的过程中被定稿也记进 failed', async () => {
    const e0 = plan.episodes[0].id; const e1 = plan.episodes[1].id;
    const s0 = await store.getScript(pid, e0);
    await store.saveScript(pid, { ...s0, status: 'final' }, { expectRev: s0.rev, by: 'user' });
    const { result, rec } = await run(store, pid, 'write', { episodeIds: [e0, 'e999', e1] });
    assert.deepEqual(result.written, [e1]);
    assert.deepEqual(result.failed.map((f) => f.episodeId), [e0, 'e999']);
    assert.ok(result.failed[0].message.includes('定稿'));
    assert.ok(result.failed[1].message.includes('找不到'));
    assert.equal(rec.progress.at(-1).done, 3);
    assert.equal((await store.getScript(pid, e0)).rev, s0.rev + 1, '定稿的没被写');
    // 写的过程中被定稿
    const midFinal = async (opts) => {
      const s = await store.getScript(pid, e1);
      await store.saveScript(pid, { ...s, status: 'final' }, { expectRev: s.rev, by: 'user' });
      return goodText(opts);
    };
    const mid = await run(store, pid, 'write', { episodeIds: [e1] }, { ai: scripted([midFinal]) });
    assert.deepEqual(mid.result.written, []);
    assert.equal(mid.result.failed[0].episodeId, e1);
    assert.equal((await store.getScript(pid, e1)).status, 'final');
    // 收尾：取消定稿
    for (const eid of [e0, e1]) { const s = await store.getScript(pid, eid); await store.saveScript(pid, { ...s, status: 'edited' }, { expectRev: s.rev, by: 'user' }); }
  });

  test('一集出错记进 failed 接着写下一集；没接上本机服务、断了、这一轮没做成这类错误整个任务停下', async () => {
    const e0 = plan.episodes[0].id; const e1 = plan.episodes[1].id;
    const boom = async () => { throw new EngineError('failed', 'AI 这次没答上来，再试一次'); };
    const r = await run(store, pid, 'write', { episodeIds: [e0, e1] }, { ai: scripted([boom, goodText]) });
    assert.equal(r.error, null);
    assert.deepEqual(r.result.written, [e1]);
    assert.deepEqual(r.result.failed, [{ episodeId: e0, message: 'AI 这次没答上来，再试一次' }]);
    for (const code of ['noLink', 'link', 'round']) {
      const stop = async () => { throw new EngineError(code); };
      const r2 = await run(store, pid, 'write', { episodeIds: [e0, e1] }, { ai: scripted([stop, goodText]) });
      assert.equal(r2.error?.code, code);
      assert.equal(r2.rec.calls.length, 1, code + '：后面的集不再去写');
    }
  });

  test('没选集：报错', async () => {
    const r = await run(store, pid, 'write', { episodeIds: [] });
    assert.equal(r.error.userMessage, '没选要写哪几集');
  });

  test('上下文：照七项顺序拼；原文超过上限从最长的章开始换成章节卡；人物状态只取截至这一集最后一章', async () => {
    const mats = await loadMaterials(store, pid);
    const ep = plan.episodes[1];
    const ctx = await buildWriteContext(store, pid, ep.id, { mats });
    const prompt = writeSpec.build(ctx.input);
    const at = ['【这一集的要求】', '【前情】', '【这一集的大纲】', '【上一集', '【人物卡】', '【原著片段】', '【禁用名单】'].map((k) => prompt.indexOf(k));
    assert.ok(at.every((x) => x >= 0), '七项都在');
    assert.deepEqual(at, [...at].sort((a, b) => a - b), '七项按顺序');
    assert.ok(ctx.input.people.length >= 1 && ctx.input.people.length <= 8);
    assert.ok(ctx.input.source.every((b) => !b.asCard));
    // 上限压小：最长的章先换成章节卡
    const ids = ep.chapters;
    const lens = await Promise.all(ids.map(async (id) => [...(await store.getChapterText(pid, id))].length));
    const longest = ids[lens.indexOf(Math.max(...lens))];
    const small = await sourceBlocks(store, pid, mats, ids, lens.reduce((a, b) => a + b, 0) - 10);
    assert.deepEqual(small.blocks.filter((b) => b.asCard).map((b) => b.id), [longest]);
    assert.ok(small.blocks.find((b) => b.asCard).text.includes('一句话'));
    assert.ok(small.chars < lens.reduce((a, b) => a + b, 0));
    // 人物状态：时间线里晚于这一集最后一章的不取
    const b = await store.getBible(pid);
    const lead = b.characters[0];
    // 规格 17.5 第 1 条：状态取这一集开始之前的（这一集第一章的不算）
    const ep1First = plan.episodes[1].chapters[0];
    await store.patchBible(pid, (d) => { const c = d.characters.find((x) => x.id === lead.id); c.timeline = [{ from: vis[0].id, what: '早先的状态' }, { from: ep1First, what: '这一集里才有的状态' }, { from: vis[15].id, what: '很后面的状态' }]; });
    const mats2 = await loadMaterials(store, pid);
    const ctx2 = await buildWriteContext(store, pid, plan.episodes[1].id, { mats: mats2 });
    const card = ctx2.input.people.find((p) => p.name === lead.name);
    assert.equal(card.state, '早先的状态');
    assert.ok(writeSpec.build(ctx2.input).includes('这一集开始时：早先的状态'));
    const ctx0 = await buildWriteContext(store, pid, plan.episodes[0].id, { mats: mats2 });
    assert.equal(ctx0.input.people.find((p) => p.name === lead.name)?.state ?? '', '', '第一集开始之前没有状态');
    assert.ok(ctx0.input.next && ctx0.input.next.core === plan.episodes[1].core, '下一集只给一句「讲」');
  });

  test('时长估算和界面用同一个函数（画面 12 字 2 秒、台词每秒 4 字）', () => {
    assert.equal(estimateBeatSec('△ 一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十'), 10);
  });
});

describe('write：走任务队列的暂停、继续、取消', () => {
  let TMP; let store; let pid; let plan;
  before(async () => {
    TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'S1b-test-write-q-'));
    store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus: new EventEmitter() });
    const out = await importToProject(store, { buf: await fsp.readFile(SAMPLE), fileName: '雾港来信.txt' });
    pid = out.project.id;
    await run(store, pid, 'read', { scope: 'range' });
    const vis = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
    await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 4, mode: 'new', episodeSec: 120 });
    plan = await store.getPlan(pid);
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

  function queue() {
    const bus = new EventEmitter();
    // 慢一点的测试用假引擎：交回之前分几下等（每下 5 毫秒），好在中途暂停、取消
    const slowAI = async (opts) => {
      const out = await runAI({ ...opts, settings: { engine: 'mock' } });
      for (let i = 0; i < out.text.length; i += 40) { if (opts.signal?.aborted) throw new EngineError('aborted'); await sleep(5); }
      return out;
    };
    const jobs = createJobs({ store, bus, settings: { engine: 'mock' }, runAI: slowAI, log: () => {} });
    writeStage.register(jobs);
    return { jobs };
  }
  const waitState = async (jobs, id, states, ms = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const j = await jobs.get(id); if (states.includes(j?.state)) return j; await sleep(10); }
    throw new Error('等不到状态 ' + states.join('/'));
  };

  test('暂停：停在两集之间；继续后写完', async () => {
    const { jobs } = queue();
    const ids = [plan.episodes[0].id, plan.episodes[1].id];
    const job = await jobs.add(pid, 'write', { episodeIds: ids });
    await waitState(jobs, job.id, ['running']);
    await jobs.pause(job.id);
    await sleep(300);
    const j1 = await jobs.get(job.id);
    assert.equal(j1.state, 'paused');
    assert.ok(j1.progress.done <= 1);
    await jobs.resume(job.id);
    const done = await waitState(jobs, job.id, ['done']);
    assert.deepEqual(done.result, { written: ids, failed: [] });
    await jobs.flush?.();
  });

  test('取消：停下来，后面的集不写', async () => {
    const { jobs } = queue();
    const ids = [plan.episodes[2].id, plan.episodes[3].id];
    const job = await jobs.add(pid, 'write', { episodeIds: ids });
    await waitState(jobs, job.id, ['running']);
    await sleep(20);
    await jobs.cancel(job.id);
    const j = await waitState(jobs, job.id, ['canceled']);
    assert.equal(j.state, 'canceled');
    await sleep(100);
    assert.equal(await store.getScript(pid, ids[1]), null, '后面的集没写');
    await jobs.flush?.();
  });
});

// S1b：改稿三件（rewrite / revise / review）的真任务，用演示引擎和假的 runAI 跑，不调真的 AI。
// 跑法：node --test 通用工具/测试/改编工作台/stages.edit.test.mjs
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
import { createJobs } from '../../改编工作台/server/ai/jobs.mjs';
import * as devsim from './tools/devsim.mjs';
import * as planStage from '../../改编工作台/server/ai/stages/plan.mjs';
import * as writeStage from '../../改编工作台/server/ai/stages/write.mjs';
import * as editStage from '../../改编工作台/server/ai/stages/edit.mjs';
import rewriteSpec from '../../改编工作台/server/ai/prompts/rewrite.mjs';
import { parseRewrite, checkQuote } from '../../改编工作台/server/ai/writelib.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const SAMPLE = path.join(APP, 'samples', '雾港来信.txt');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const H = {};
for (const m of [planStage, writeStage, editStage]) m.register({ register: (t, fn) => { H[t] = fn; } });
const D = {};
devsim.register({ register: (t, fn) => { D[t] = fn; } });
const mockAI = (opts) => runAI({ ...opts, settings: { engine: 'mock' } });
const flat = (s) => (s?.scenes || []).flatMap((sc) => sc.beats || []);

// 12-14 起 AI 一轮交完才有字：tools 里没有 delta（处理函数要是还叫它就当场报错）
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
const textAI = (fn) => async (opts, n) => { const t = await fn(opts, n); return { text: t, json: null, ms: 1 }; };
const jsonAI = (fn) => async (opts, n) => { const j = await fn(opts, n); return { text: JSON.stringify(j), json: j, ms: 1 }; };

describe('改稿三件', () => {
  let TMP; let store; let pid; let plan; let eid; const events = [];
  before(async () => {
    await fsp.mkdir(TMP_ROOT, { recursive: true });
    TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'S1b-test-edit-'));
    const bus = new EventEmitter();
    bus.on('changed', (e) => events.push(e));
    store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus });
    const out = await importToProject(store, { buf: await fsp.readFile(SAMPLE), fileName: '雾港来信.txt' });
    pid = out.project.id;
    await run(store, pid, 'read', { scope: 'range' });
    const vis = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
    await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 5, mode: 'new', episodeSec: 120 });
    plan = await store.getPlan(pid);
    await run(store, pid, 'write', { episodeIds: [plan.episodes[0].id, plan.episodes[1].id] });
    eid = plan.episodes[1].id;
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

  test('parseRewrite：原因一行 + 空行 + 新写法；没有原因行时整段当新写法', () => {
    assert.deepEqual(parseRewrite('原因：短一点\n\n△ 她推门。\n林见夏：谁？\n'), { why: '短一点', body: '△ 她推门。\n林见夏：谁？' });
    assert.deepEqual(parseRewrite('△ 她推门。'), { why: '', body: '△ 她推门。' });
    assert.equal(checkQuote('△ 见夏把信纸翻过来。', '信纸翻过来'), '信纸翻过来');
    assert.equal(checkQuote('△ 见夏把信纸翻过来。', '「信纸翻过来」'), '信纸翻过来');
    assert.equal(checkQuote('△ 见夏把信纸翻过来。', '信封'), '');
  });

  test('rewrite：AI 交回「原因 + 空行 + 新写法」，存成一条 edit 建议带 jobId；不动 beat.text；result 形状', async () => {
    const s = await store.getScript(pid, eid);
    const beat = flat(s).find((b) => !b.locked && b.text.includes('，'));
    events.length = 0;
    const { job, result, error, rec } = await run(store, pid, 'rewrite', { episodeId: eid, beatId: beat.id, label: '更口语', instruction: '更口语一点' });
    assert.equal(error, null);
    assert.deepEqual(Object.keys(result), ['suggestionId']);
    const s1 = await store.getScript(pid, eid);
    const g = s1.suggestions.find((x) => x.id === result.suggestionId);
    assert.equal(g.kind, 'edit'); assert.equal(g.state, 'open'); assert.equal(g.jobId, job.id);
    assert.equal(g.beatId, beat.id); assert.equal(g.label, '更口语'); assert.equal(g.instruction, '更口语一点');
    assert.equal(g.oldText, beat.text);
    assert.notEqual(g.newText, beat.text);
    assert.ok(g.why && [...g.why].length <= 40);
    assert.ok(g.at);
    assert.equal(flat(s1).find((b) => b.id === beat.id).text, beat.text, '不动 beat.text');
    assert.deepEqual(events.filter((e) => e.what === 'script').map((e) => [e.by, e.part]), [['ai', 'sugg']]);
    // 前后各一条带上了
    assert.ok(rec.calls[0].input.prevText || rec.calls[0].input.nextText);
  });

  test('rewrite 选中一段：只改那一段，程序拼回整条', async () => {
    const s = await store.getScript(pid, eid);
    const beat = flat(s).find((b) => !b.locked && b.text.includes('，'));
    const start = beat.text.indexOf('，') + 1;
    const end = beat.text.length;
    const { result, rec } = await run(store, pid, 'rewrite', { episodeId: eid, beatId: beat.id, label: '更短', instruction: '', selection: { start, end } });
    assert.equal(rec.calls[0].input.selection.text, beat.text.slice(start, end));
    const g = (await store.getScript(pid, eid)).suggestions.find((x) => x.id === result.suggestionId);
    assert.equal(g.oldText, beat.text);
    assert.ok(g.newText.startsWith(beat.text.slice(0, start)), '选中之前的原样');
    assert.notEqual(g.newText, beat.text);
    // 选中中间一段：两头都原样拼回
    const mid = await run(store, pid, 'rewrite', { episodeId: eid, beatId: beat.id, selection: { start: 2, end: 6 } }, { ai: textAI(() => '原因：换个词\n\n【新词】') });
    const g2 = (await store.getScript(pid, eid)).suggestions.find((x) => x.id === mid.result.suggestionId);
    assert.equal(g2.newText, beat.text.slice(0, 2) + '【新词】' + beat.text.slice(6));
    assert.equal(g2.label, '改一改');
  });

  test('rewrite：新写法和原文一模一样 → 带着原因重试；重试用完报错', async () => {
    const s = await store.getScript(pid, eid);
    const beat = flat(s).find((b) => !b.locked);
    const same = () => `原因：没改\n\n${beat.text}`;
    const r = await run(store, pid, 'rewrite', { episodeId: eid, beatId: beat.id, label: '更短' }, { ai: textAI((o, n) => (n === 1 ? same() : '原因：短了\n\n△ 她推门。')) });
    assert.equal(r.error, null);
    assert.equal(r.rec.calls.length, 2);
    assert.ok(r.rec.calls[1].input.fix[0].includes('一模一样'));
    const r2 = await run(store, pid, 'rewrite', { episodeId: eid, beatId: beat.id }, { ai: textAI(same) });
    assert.equal(r2.rec.calls.length, 3);
    assert.ok(r2.error.userMessage.includes('没改出新写法'));
  });

  test('rewrite「对照原著补细节」：带上出处那一章里最相关的一段原文（≤3000 字）', async () => {
    const s = await store.getScript(pid, eid);
    const beat = flat(s).find((b) => !b.locked && b.src);
    const { rec } = await run(store, pid, 'rewrite', { episodeId: eid, beatId: beat.id, label: '对照原著补细节', instruction: '' });
    const src = rec.calls[0].input.source;
    assert.ok(src && src.text.length > 50 && [...src.text].length <= 3000);
    const ch = (await store.getChapters(pid)).chapters.find((c) => c.id === beat.src);
    assert.equal(src.no, ch.no);
    assert.ok(rewriteSpec.build(rec.calls[0].input).includes('最相关的一段'));
    const plain = await run(store, pid, 'rewrite', { episodeId: eid, beatId: beat.id, label: '更短' });
    assert.equal(plain.rec.calls[0].input.source, null);
  });

  test('rewrite / revise / review：锁着的条、定稿的集、没写的集都报人话', async () => {
    const s = await store.getScript(pid, eid);
    const lockedBeat = flat(s)[3];
    lockedBeat.locked = true;
    await store.saveScript(pid, s, { expectRev: s.rev, by: 'user' });
    const lk = await run(store, pid, 'rewrite', { episodeId: eid, beatId: lockedBeat.id });
    assert.equal(lk.error.userMessage, '这一条锁着，先解锁再让 AI 改');
    const nw = plan.episodes[3].id;
    for (const t of ['rewrite', 'revise', 'review']) {
      const r = await run(store, pid, t, { episodeId: nw, beatId: 'b_x' });
      assert.equal(r.error.userMessage, '这一集还没写，先写出来再改');
    }
    const e0 = plan.episodes[0].id;
    const s0 = await store.getScript(pid, e0);
    await store.saveScript(pid, { ...s0, status: 'final' }, { expectRev: s0.rev, by: 'user' });
    for (const t of ['rewrite', 'revise', 'review']) {
      const r = await run(store, pid, t, { episodeId: e0, beatId: flat(s0)[0].id });
      assert.equal(r.error.userMessage, '这一集已经定稿，先取消定稿');
    }
    const gone = await run(store, pid, 'rewrite', { episodeId: eid, beatId: 'b_none' });
    assert.ok(gone.error.userMessage.includes('找不到这一条'));
  });

  test('revise：若干条建议（edit / add / remove），跳过锁定的条，最多 8 处，带 jobId，label = 要求的前 12 个字；result { say, count }', async () => {
    const s0 = await store.getScript(pid, eid);
    const n0 = (s0.suggestions || []).length;
    events.length = 0;
    const { job, result, error, rec } = await run(store, pid, 'revise', { episodeId: eid, instruction: '整体节奏再快一点，台词口语一些' });
    assert.equal(error, null);
    const input = rec.calls[0].input;
    assert.ok(input.text.includes('〔锁定，不能改〕'));
    assert.ok(input.lockedNos.length >= 1);
    assert.deepEqual(Object.keys(result).sort(), ['count', 'say']);
    const s = await store.getScript(pid, eid);
    const mine = s.suggestions.slice(n0);
    assert.equal(result.count, mine.length);
    assert.deepEqual(mine.map((g) => g.kind).sort(), ['add', 'edit', 'remove']);
    const locked = new Set(flat(s).filter((b) => b.locked).map((b) => b.id));
    for (const g of mine) {
      assert.equal(g.jobId, job.id); assert.equal(g.state, 'open');
      assert.equal(g.label, '整体节奏再快一点，台词口');
      assert.ok(!locked.has(g.beatId) || g.kind === 'add');
      if (g.kind === 'edit') { assert.notEqual(g.newText, g.oldText); assert.equal(g.oldText, flat(s).find((b) => b.id === g.beatId).text); }
      if (g.kind === 'remove') assert.equal(g.newText, '');
    }
    assert.match(result.say, /我改了第 \d+ 条/);
    assert.deepEqual(events.filter((e) => e.what === 'script').map((e) => [e.by, e.part]), [['ai', 'sugg']]);
    // 假 AI 硬要改锁定的条、给 12 处：锁定的丢掉，最多 8 处
    const lockedNo = flat(s).findIndex((b) => b.locked) + 1;
    const greedy = jsonAI(() => ({ edits: Array.from({ length: 11 }, (_, i) => ({ beatNo: i + 1, newText: `△ 新的第 ${i + 1} 条。`, why: '改' })), adds: [{ afterBeatNo: 1, text: '△ 加的。', why: '加' }], removes: [], say: '改了很多' }));
    const n1 = s.suggestions.length;
    const r2 = await run(store, pid, 'revise', { episodeId: eid, instruction: '' }, { ai: greedy });
    const s2 = await store.getScript(pid, eid);
    const mine2 = s2.suggestions.slice(n1);
    assert.equal(r2.result.count, 8);
    assert.equal(mine2.length, 8);
    assert.ok(!mine2.some((g) => g.kind === 'edit' && g.beatId === flat(s2)[lockedNo - 1].id));
    assert.equal(mine2[0].label, '整集改一改');
    assert.equal(r2.result.say, '改了很多');
  });

  test('review：清掉原来 open 的批注换成这次的；quote 对不上就清空；fix 和原文一样就不给；result { count }', async () => {
    const s0 = await store.getScript(pid, eid);
    s0.notes = [{ id: 'n_old_open', beatId: flat(s0)[0].id, state: 'open' }, { id: 'n_old_done', beatId: flat(s0)[0].id, state: 'dismissed' }];
    await store.saveScript(pid, s0, { expectRev: s0.rev, by: 'user' });
    const { job, result, error, rec } = await run(store, pid, 'review', { episodeId: eid });
    assert.equal(error, null);
    assert.ok(rec.calls[0].input.chapters.length >= 1, '带上原著提要');
    assert.ok(rec.calls[0].input.prev, '带上上一集的结尾');
    assert.deepEqual(Object.keys(result), ['count']);
    const s = await store.getScript(pid, eid);
    assert.ok(!s.notes.some((n) => n.id === 'n_old_open'));
    assert.ok(s.notes.some((n) => n.id === 'n_old_done'), '处理过的留着');
    const mine = s.notes.filter((n) => n.jobId === job.id);
    assert.equal(result.count, mine.length);
    assert.ok(mine.length >= 2 && mine.length <= 8);
    for (const n of mine) {
      const b = flat(s).find((x) => x.id === n.beatId);
      assert.ok(b);
      assert.ok(!n.quote || b.text.includes(n.quote));
      assert.ok(['要改', '提醒'].includes(n.level));
      assert.ok(['台词', '节奏', '钩子', '格式', '连贯', '拍不了'].includes(n.kind));
      assert.equal(n.state, 'open');
      assert.ok(n.fix === null || n.fix !== b.text);
      for (const k of ['id', 'beatId', 'level', 'kind', 'quote', 'note', 'why', 'fix', 'state', 'jobId']) assert.ok(k in n, `批注缺 ${k}`);
    }
    // 假 AI：一条 quote 是编的、一条 fix 等于原文、一条条号不存在、10 条超量
    const b1 = flat(s)[0];
    const fake = jsonAI(() => ({ notes: [
      { beatNo: 1, level: '要改', kind: '台词', quote: '这几个字不在里面', note: '编的引文', why: 'x', fix: '' },
      { beatNo: 1, level: '提醒', kind: '节奏', quote: b1.text.slice(2, 6), note: '原文', why: 'x', fix: b1.text },
      { beatNo: 99, level: '提醒', kind: '节奏', quote: '', note: '不存在', why: 'x', fix: '' },
      ...Array.from({ length: 9 }, () => ({ beatNo: 2, level: '提醒', kind: '格式', quote: '', note: '多', why: 'x', fix: '' })),
    ] }));
    const r2 = await run(store, pid, 'review', { episodeId: eid }, { ai: fake });
    const s2 = await store.getScript(pid, eid);
    const m2 = s2.notes.filter((n) => n.jobId === r2.job.id);
    assert.equal(m2.length, 8, '最多 8 条');
    assert.equal(m2[0].quote, '', '对不上原文的 quote 清空');
    assert.equal(m2[1].quote, b1.text.slice(2, 6));
    assert.equal(m2[1].fix, null, 'fix 和原文一样就不给');
    assert.equal(s2.notes.filter((n) => n.state === 'open').length, 8, '再审一遍：只留这次的');
  });

  test('走任务队列：rewrite 暂停后继续能做完；取消不写', async () => {
    const bus = new EventEmitter();
    const slow = async (opts) => { await sleep(150); return mockAI(opts); };
    const jobs = createJobs({ store, bus, settings: { engine: 'mock' }, runAI: slow, log: () => {} });
    editStage.register(jobs);
    const s = await store.getScript(pid, eid);
    const beat = flat(s).find((b) => !b.locked);
    const j = await jobs.add(pid, 'rewrite', { episodeId: eid, beatId: beat.id, label: '更短' });
    await jobs.pause(j.id);
    await sleep(250);
    assert.equal((await jobs.get(j.id)).state, 'paused');
    await jobs.resume(j.id);
    let st;
    for (let i = 0; i < 200; i++) { st = await jobs.get(j.id); if (st.state === 'done') break; await sleep(10); }
    assert.equal(st.state, 'done');
    assert.ok(st.result.suggestionId);
    const n0 = (await store.getScript(pid, eid)).suggestions.length;
    const j2 = await jobs.add(pid, 'review', { episodeId: eid });
    await sleep(20);
    await jobs.cancel(j2.id);
    for (let i = 0; i < 100; i++) { st = await jobs.get(j2.id); if (st.state === 'canceled') break; await sleep(10); }
    assert.equal(st.state, 'canceled');
    await sleep(250);
    assert.equal((await store.getScript(pid, eid)).suggestions.length, n0);
    await jobs.flush?.();
  });
});

// ======================================================================
// 真服务（不带 WB_DEVSIM，加载 server/ai/stages/）+ 演示引擎：照 11.2 逐项走一遍
// ======================================================================
import { spawn } from 'node:child_process';

async function waitFor(fn, ms = 15000, what = '条件') {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`等不到：${what}`);
    await sleep(30);
  }
}

describe('真服务 + 演示引擎：分集 → 钩子链 → 写两集 → 改一条 → 提要求 → 审一遍', () => {
  let TMP; let child; const logs = []; let base;
  before(async () => {
    TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'S1b-test-srv-'));
    // 起服务之前就定成测试用的假引擎（settings.json 的 engine: mock 只在没接上本机服务时认）：叫不了任何真的 AI
    await fsp.mkdir(path.join(TMP, 'data'), { recursive: true });
    await fsp.writeFile(path.join(TMP, 'data', 'settings.json'), JSON.stringify({ engine: 'mock' }));
    child = spawn(process.execPath, [path.join(APP, 'server', 'index.mjs'), '--port=0', `--data=${path.join(TMP, 'data')}`, `--trash=${path.join(TMP, 'trash')}`],
      { cwd: APP, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WB_DEVSIM: '', NODE_ENV: '', MOCK_DELAY_MS: '0' } });
    child.stdout.on('data', (d) => logs.push(String(d)));
    child.stderr.on('data', (d) => logs.push(String(d)));
    const port = await waitFor(() => { const m = /127\.0\.0\.1:(\d+)/.exec(logs.join('')); return m && Number(m[1]); }, 15000, '服务起来');
    base = `http://127.0.0.1:${port}`;
  });
  after(async () => {
    child.kill();
    await new Promise((r) => (child.exitCode != null ? r() : child.once('exit', r)));
    await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const ok = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => null);
    if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(data)}`);
    return data;
  };

  test('九步都 done，result、changed 对得上 11.2；一条 delta 都没有（12-14 起）', async () => {
    const { project } = await ok('POST', '/api/projects/sample');
    const pid = project.id;
    // 章节卡和档案用演示任务在本进程里造（通读不归 S1b 管）
    const st = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash') });
    await D.read({ id: 'j_r', pid, type: 'read', params: { scope: 'range' } }, toolsFor(st).tools);
    // SSE
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/events?pid=${pid}`, { signal: ctrl.signal });
    const evs = [];
    (async () => {
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
      try { for (;;) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true }); let k; while ((k = buf.indexOf('\n\n')) >= 0) { const block = buf.slice(0, k); buf = buf.slice(k + 2); const ev = /^event: (.*)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1]; if (ev && data) evs.push({ event: ev, data: JSON.parse(data) }); } } } catch { /* 关了 */ }
    })();
    const runJob = async (type, params) => {
      const j = await ok('POST', `/api/projects/${pid}/jobs`, { type, params });
      return waitFor(async () => { const x = (await ok('GET', `/api/projects/${pid}/jobs`)).jobs.find((y) => y.id === j.id); return ['done', 'error', 'canceled'].includes(x.state) && x; }, 20000, type);
    };
    const vis = (await ok('GET', `/api/projects/${pid}/chapters`)).chapters.filter((c) => !c.hidden);
    const pl = await runJob('plan', { from: vis[0].id, to: vis.at(-1).id, episodeSec: 120, count: 'auto', requirements: '', mode: 'new' });
    assert.equal(pl.state, 'done', JSON.stringify(pl.error));
    const plan = await ok('GET', `/api/projects/${pid}/plan`);
    assert.deepEqual(pl.result, { added: plan.episodes.length, total: plan.episodes.length, reused: 0, unmatched: [] });
    const ln = await runJob('links', {});
    assert.equal(ln.state, 'done');
    assert.deepEqual(Object.keys(ln.result).sort(), ['ok', 'warn']);
    const fx = await runJob('links', { fix: plan.episodes[1].id });
    assert.deepEqual(Object.keys(fx.result).sort(), ['episodeId', 'newPickup']);
    const ids = [plan.episodes[0].id, plan.episodes[1].id];
    const wr = await runJob('write', { episodeIds: ids });
    assert.deepEqual(wr.result, { written: ids, failed: [] });
    await sleep(100);
    const s1 = await ok('GET', `/api/projects/${pid}/scripts/${ids[0]}`);
    assert.equal(s1.status, 'draft');
    assert.equal(s1.basedOnPlanHash, (await ok('GET', `/api/projects/${pid}/plan`)).episodes[0].planHash);
    const beat = s1.scenes[0].beats[1];
    const rw = await runJob('rewrite', { episodeId: ids[0], beatId: beat.id, label: '更口语', instruction: '' });
    assert.equal(rw.state, 'done');
    const rv = await runJob('revise', { episodeId: ids[0], instruction: '节奏快一点' });
    assert.ok(rv.result.count >= 1 && rv.result.say);
    const re = await runJob('review', { episodeId: ids[0] });
    assert.ok(re.result.count >= 1);
    await sleep(150);
    const ch = evs.filter((e) => e.event === 'changed' && e.data.what === 'script' && e.data.id === ids[0]).map((e) => [e.data.by, e.data.part]);
    assert.deepEqual(ch, [['ai', 'all'], ['ai', 'sugg'], ['ai', 'sugg'], ['ai', 'sugg']]);
    const s2 = await ok('GET', `/api/projects/${pid}/scripts/${ids[0]}`);
    assert.ok(s2.suggestions.some((g) => g.id === rw.result.suggestionId && g.jobId === rw.id));
    assert.ok(s2.notes.every((n) => n.jobId === re.id));
    assert.equal(evs.filter((e) => e.event === 'delta').length, 0, '12-14 起不吐字');
    ctrl.abort();
  });
});

// K1 服务端接缝：store.patch*、changed 的 by/part、时长校准、暂停时的进度说明、演示任务（devsim）
// 一、store：人存（带 expectRev）和 AI 的 patch 交错、409 的 current、mutator 返回 false / 抛错、snapshotLabel、part、patchPlan 的重算
// 二、演示任务（进程内直接调处理函数，逐项记下每一次 progress）：对照规格 11.2 的表
//     12-14 起 AI 一轮交完才有字，不再一边写一边吐字：tools 里没有 delta，SSE 里也一条 delta 都没有
// 三、演示任务（真服务：--port=0、临时数据目录、--trash、WB_DEVSIM=1、DEVSIM_FAST=1）：九种任务跑到 done、SSE 原样转发 by/part、定稿、锁定、出错
// 四、演示任务（真服务，不加速）：暂停、继续、取消
process.env.DEVSIM_FAST = '1';

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createStore, ConflictError, recomputePlan, scriptPart, migrateProject } from '../../改编工作台/server/lib/store.mjs';
import { importToProject } from '../../改编工作台/server/lib/importer.mjs';
import { createJobs } from '../../改编工作台/server/ai/jobs.mjs';
import { runAI } from '../../改编工作台/server/ai/engine.mjs';
import { now } from '../../改编工作台/server/lib/ids.mjs';
import { estimateBeatSec, lineSec, DEFAULT_SETTINGS } from '../../改编工作台/js/core/scriptfmt.js';
import * as devsim from './tools/devsim.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const SAMPLE = path.join(APP, 'samples', '雾港来信.txt');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000, what = '条件') {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`等太久了：${what}`);
    await sleep(10);
  }
}
const flat = (s) => (s?.scenes || []).flatMap((sc) => sc.beats || []);

function script(eid, text, extra = {}) {
  return {
    episodeId: eid, status: 'draft', title: '退潮前拆开', pickup: '', core: '', hook: '',
    scenes: [{ id: 's_1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [
      { id: 'b_1', text, sec: null, src: 'c0001', fidelity: 'orig', origin: 'ai', locked: false },
      { id: 'b_2', text: '△ 见夏抬头看潮位表。', sec: null, src: 'c0001', fidelity: 'orig', origin: 'ai', locked: false },
    ] }],
    suggestions: [], notes: [], aiRef: null, basedOnPlanHash: '', ...extra,
  };
}
const withText = (s, text) => ({ ...s, scenes: s.scenes.map((sc, i) => (i ? sc : { ...sc, beats: sc.beats.map((b, k) => (k ? b : { ...b, text, origin: 'user' })) })) });
const sugg = (id) => ({ id, kind: 'edit', beatId: 'b_2', label: '更口语', instruction: '', oldText: '', newText: '△ 改', why: '', state: 'open', at: now() });

// ======================================================================
// 一、store
// ======================================================================
describe('store：原子修改和 changed 事件', () => {
  let TMP; let store; let bus; const events = [];
  const pid = 'p_seam01';
  before(async () => {
    TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'K1-seam-store-'));
    bus = new EventEmitter();
    bus.on('changed', (e) => events.push(e));
    store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus });
    await store.saveProject({ id: pid, title: '接缝', createdAt: now(), updatedAt: now(), rev: 0, source: {}, settings: {}, settingsVersion: 2, lastExport: null });
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

  test('人存（带 expectRev，409 了就拿 current 重来）和 AI 的 patch 交错 60 次：没有丢失的更新', async () => {
    const eid = 'e001';
    await store.saveScript(pid, script(eid, '△ 起点'), { by: 'ai' });
    let conflicts = 0;
    const user = async (i) => {
      let base = await store.getScript(pid, eid);
      for (let t = 0; t < 50; t++) {
        try {
          return await store.saveScript(pid, withText(base, `△ 人写的第 ${i} 版`), { expectRev: base.rev, by: 'user' });
        } catch (e) {
          if (!(e instanceof ConflictError)) throw e;
          conflicts++;
          assert.ok(e.current.rev > base.rev, '409 带回来的 current 比我手里的新');
          base = e.current; // 编剧这边：拿对方的那份，再把自己的字放上去
        }
      }
      throw new Error('一直冲突');
    };
    const ai = (i) => store.patchScript(pid, eid, (d) => { d.suggestions.push(sugg(`g_ai${i}`)); });
    for (let i = 0; i < 60; i++) {
      const jobs = [user(i), ai(i)];
      if (i % 3 === 0) jobs.reverse();
      await Promise.all(jobs);
    }
    const s = await store.getScript(pid, eid);
    assert.equal(flat(s)[0].text, '△ 人写的第 59 版');
    const ids = new Set(s.suggestions.map((g) => g.id));
    for (let i = 0; i < 60; i++) assert.ok(ids.has(`g_ai${i}`), `第 ${i} 条 AI 建议丢了`);
    assert.equal(s.suggestions.length, 60);
    assert.equal(s.rev, 1 + 60 + 60, 'rev 每存一次 +1');
    assert.ok(conflicts >= 1, '交错下应该出现过 409');
  });

  test('该 409 的时候 409，current 是最新的那份（含 AI 刚加的建议）', async () => {
    const eid = 'e002';
    const s1 = await store.saveScript(pid, script(eid, '△ 一'), { by: 'ai' });
    const mine = withText(s1, '△ 编剧改的');
    const ai = await store.patchScript(pid, eid, (d) => { d.suggestions.push(sugg('g_x')); });
    assert.equal(ai.rev, s1.rev + 1);
    await assert.rejects(store.saveScript(pid, mine, { expectRev: s1.rev, by: 'user' }), (e) => {
      assert.ok(e instanceof ConflictError);
      assert.equal(e.status, 409);
      assert.equal(e.current.rev, ai.rev);
      assert.deepEqual(e.current.suggestions.map((g) => g.id), ['g_x']);
      return true;
    });
    // 大纲、档案也一样
    const p1 = await store.savePlan(pid, { episodes: [{ id: 'e001', title: 'A' }] }, { expectRev: 0 });
    await store.patchPlan(pid, (d) => { d.decided = ['AI 定的']; });
    await assert.rejects(store.savePlan(pid, { ...p1, decided: [] }, { expectRev: p1.rev }), (e) => e instanceof ConflictError && e.current.rev === p1.rev + 1 && e.current.decided[0] === 'AI 定的');
  });

  test('大纲、档案：人存和 AI patch 交错，谁的都不丢', async () => {
    const pidB = 'p_seam02';
    await store.saveProject({ id: pidB, title: 'B', createdAt: now(), updatedAt: now(), rev: 0, source: {}, settings: {}, settingsVersion: 2, lastExport: null });
    await store.savePlan(pidB, { episodes: [{ id: 'e001', title: '一', pickup: '', hook: '钩' }, { id: 'e002', title: '二', pickup: '接', hook: '' }] }, { expectRev: 0 });
    const user = async (i) => {
      let base = await store.getPlan(pidB);
      for (;;) {
        const mine = structuredClone(base);
        mine.episodes[0].title = `人改的标题 ${i}`;
        try { return await store.savePlan(pidB, mine, { expectRev: base.rev }); } catch (e) {
          if (!(e instanceof ConflictError)) throw e;
          base = e.current;
        }
      }
    };
    const ai = (i) => store.patchPlan(pidB, (d) => { d.decided = [...(d.decided || []), `AI ${i}`]; });
    for (let i = 0; i < 30; i++) await Promise.all(i % 2 ? [user(i), ai(i)] : [ai(i), user(i)]);
    const p = await store.getPlan(pidB);
    assert.equal(p.episodes[0].title, '人改的标题 29');
    assert.equal(p.decided.length, 30);
    // 档案
    const userB = async (i) => {
      let base = await store.getBible(pidB);
      for (;;) {
        try { return await store.saveBible(pidB, { ...base, logline: `梗概 ${i}` }, { expectRev: base.rev }); } catch (e) {
          if (!(e instanceof ConflictError)) throw e;
          base = e.current;
        }
      }
    };
    const aiB = (i) => store.patchBible(pidB, (d) => { d.lore.push({ id: `l_${i}`, name: `设定${i}`, kind: '其他', desc: '', edited: false }); });
    for (let i = 0; i < 30; i++) await Promise.all(i % 2 ? [userB(i), aiB(i)] : [aiB(i), userB(i)]);
    const b = await store.getBible(pidB);
    assert.equal(b.logline, '梗概 29');
    assert.equal(b.lore.length, 30);
  });

  test('mutator 返回 false：不写盘、不发事件，返回盘上现有的；抛错：不写，错误原样抛出', async () => {
    const eid = 'e003';
    const s1 = await store.saveScript(pid, script(eid, '△ 一'), { by: 'ai' });
    const file = store.paths(pid).script(eid);
    const st0 = await fsp.stat(file);
    await sleep(20);
    const n0 = events.length;
    const got = await store.patchScript(pid, eid, () => false);
    assert.equal(got.rev, s1.rev);
    assert.equal(events.length, n0);
    assert.equal((await fsp.stat(file)).mtimeMs, st0.mtimeMs);
    assert.equal(await store.patchScript(pid, 'e999', () => false), null, '剧本不存在又不改 → null');
    const pl = await store.getPlan(pid);
    assert.equal((await store.patchPlan(pid, () => false)).rev, pl.rev);
    const bi = await store.getBible(pid);
    assert.equal((await store.patchBible(pid, () => false)).rev, bi.rev);
    assert.equal(events.length, n0);
    // 抛错
    const boom = new Error('坏了');
    await assert.rejects(store.patchScript(pid, eid, (d) => { d.title = '改到一半'; throw boom; }), (e) => e === boom);
    await assert.rejects(store.patchPlan(pid, async () => { throw boom; }), (e) => e === boom);
    assert.equal((await store.getScript(pid, eid)).title, s1.title);
    assert.equal((await store.getScript(pid, eid)).rev, s1.rev);
    assert.equal(events.length, n0);
    // 写坏之后同一个文件的队列还能接着用
    const after1 = await store.patchScript(pid, eid, (d) => ({ ...d, title: '整份换掉' }));
    assert.equal(after1.title, '整份换掉');
    assert.equal(after1.rev, s1.rev + 1);
  });

  test('剧本还不存在：draft 是 null，返回新的就是新建', async () => {
    let seen = 'unset';
    const s = await store.patchScript(pid, 'e010', (d) => { seen = d; return script('whatever', '△ 新建'); });
    assert.equal(seen, null);
    assert.equal(s.rev, 1);
    assert.equal(s.episodeId, 'e010', 'episodeId 由 store 填');
    assert.ok(s.updatedAt);
    const ev = events.findLast((e) => e.what === 'script' && e.id === 'e010');
    assert.deepEqual({ by: ev.by, part: ev.part, rev: ev.rev }, { by: 'ai', part: 'all', rev: 1 });
  });

  test('snapshotLabel：写之前存一版自动历史；只动建议不存；内容和上一版一样不存', async () => {
    const eid = 'e004';
    await store.saveScript(pid, script(eid, '△ 第一版'), { by: 'ai' });
    await store.patchScript(pid, eid, (d) => { d.scenes[0].beats[0].text = '△ 第二版'; }, { snapshotLabel: 'AI 重写之前' });
    let h = await store.listHistory(pid, eid);
    assert.equal(h.length, 1);
    assert.equal(h[0].label, 'AI 重写之前');
    assert.equal(h[0].kind, 'auto');
    assert.equal(flat((await store.getSnapshot(pid, eid, h[0].id)).script)[0].text, '△ 第一版');
    await store.patchScript(pid, eid, (d) => { d.suggestions.push(sugg('g_s')); }, { snapshotLabel: 'AI 重写之前' });
    assert.equal((await store.listHistory(pid, eid)).length, 1, '只加建议不存历史');
    // 盘上内容和最新一份历史一样 → 不重复存
    await store.patchScript(pid, eid, (d) => { d.scenes[0].beats[0].text = '△ 第一版'; });
    await store.patchScript(pid, eid, (d) => { d.scenes[0].beats[0].text = '△ 第三版'; }, { snapshotLabel: 'AI 重写之前' });
    h = await store.listHistory(pid, eid);
    assert.equal(h.length, 1);
    // patch 不算「编剧本次打开后第一次保存」
    const s = await store.patchScript(pid, 'e011', () => script('e011', '△ 新'));
    assert.equal((await store.listHistory(pid, 'e011')).length, 0);
    assert.equal(s.rev, 1);
  });

  test('changed 事件：by 和 part 由 store 自己算', async () => {
    const eid = 'e005';
    events.length = 0;
    const s1 = await store.saveScript(pid, script(eid, '△ 一'), { by: 'ai' });
    const s2 = await store.saveScript(pid, { ...s1, suggestions: [sugg('g_1')] }, { expectRev: s1.rev, by: 'user' });
    const s3 = await store.saveScript(pid, { ...s2, status: 'final' }, { expectRev: s2.rev, by: 'user' });
    const s4 = await store.saveScript(pid, { ...s3, status: 'edited' }, { by: 'restore' });
    await store.patchScript(pid, eid, (d) => { d.notes.push({ id: 'n_1', beatId: 'b_1', state: 'open' }); d.aiRef = { at: now() }; });
    await store.patchScript(pid, eid, (d) => { d.scenes[0].beats[1].text = '△ AI 换了'; });
    await store.patchScript(pid, eid, (d) => { d.scenes[0].beats[0].locked = true; });
    await store.patchScript(pid, eid, (d) => { d.title = '新标题'; }, { by: 'user' });
    const got = events.filter((e) => e.what === 'script' && e.id === eid).map((e) => [e.by, e.part]);
    assert.deepEqual(got, [
      ['ai', 'all'],    // 新建
      ['user', 'sugg'], // 只动建议
      ['user', 'all'],  // 状态变了
      ['user', 'all'],  // restore 算人
      ['ai', 'sugg'],   // 批注 + aiRef
      ['ai', 'all'],    // 正文
      ['ai', 'all'],    // 锁定（不只是旁注，按 all 发，免得界面漏画锁）
      ['user', 'all'],  // 标题
    ]);
    assert.ok(events.filter((e) => e.what === 'script').every((e) => typeof e.rev === 'number' && e.pid === pid));
    assert.equal(s4.rev, 4);
    // 大纲和档案
    events.length = 0;
    const p = await store.getPlan(pid);
    await store.savePlan(pid, p, { expectRev: p.rev });
    await store.patchPlan(pid, (d) => { d.decided.push('x'); });
    const b = await store.getBible(pid);
    await store.saveBible(pid, b, { expectRev: b.rev });
    await store.patchBible(pid, (d) => { d.logline = 'AI'; });
    await store.patchBible(pid, (d) => { d.logline = '人'; }, { by: 'user' });
    assert.deepEqual(events.filter((e) => e.what === 'plan' || e.what === 'bible').map((e) => [e.what, e.by, e.part]), [
      ['plan', 'user', undefined], ['plan', 'ai', undefined], ['bible', 'user', undefined], ['bible', 'ai', undefined], ['bible', 'user', undefined],
    ]);
    // scriptPart 本身
    const a = script('e1', '△ x');
    assert.equal(scriptPart(null, a), 'all');
    assert.equal(scriptPart(a, { ...a, suggestions: [sugg('g')], notes: [{}], aiRef: {}, rev: 9, updatedAt: 'x' }), 'sugg');
    assert.equal(scriptPart(a, { ...a, hook: '钩' }), 'all');
    // 键的先后不同不算改动
    const reordered = Object.fromEntries(Object.entries(structuredClone(a)).reverse());
    assert.equal(scriptPart(a, { ...reordered, suggestions: [sugg('g')] }), 'sugg');
  });

  test('patchPlan 和 savePlan（PUT 用的）重算 no / planHash / link 的结果一样', async () => {
    const base = {
      nextId: 4,
      params: {}, decided: [], skipped: [],
      episodes: [
        { id: 'e001', title: '一', chapters: ['c0001'], pickup: '', core: '讲一', hook: '钩一', link: { state: 'ok', note: '' } },
        { id: 'e002', title: '二', chapters: ['c0002'], pickup: '接二', core: '讲二', hook: '钩二', link: { state: 'ok', note: '' } },
        { id: 'e003', title: '三', chapters: ['c0003'], pickup: '接三', core: '讲三', hook: '钩三', link: { state: 'warn', note: '没接住' } },
      ],
    };
    const edit = (d) => {
      d.episodes[1].pickup = '改过的接二';         // e002 → unknown
      d.episodes[2].core = '只改了讲';              // e003 的接和上一集的钩没变 → 保持 warn
      d.episodes.push({ id: 'e009', title: '新', chapters: ['c0004'], pickup: '', core: '', hook: '' }); // 新集 → unknown，nextId 跟上
      return d;
    };
    const pa = 'p_seam03'; const pb = 'p_seam04';
    for (const x of [pa, pb]) {
      await store.saveProject({ id: x, title: x, createdAt: now(), updatedAt: now(), rev: 0, source: {}, settings: {}, settingsVersion: 2, lastExport: null });
      await store.savePlan(x, structuredClone(base), { expectRev: 0 });
      // 先让钩子检查写一遍 link（第 2 集 ok，第 3 集 warn）
      await store.patchPlan(x, (d) => { d.episodes[1].link = { state: 'ok', note: '' }; d.episodes[2].link = { state: 'warn', note: '没接住' }; });
    }
    const oldDisk = await store.getPlan(pa);
    const viaSave = await store.savePlan(pa, edit(await store.getPlan(pa)), { expectRev: 2 });
    const viaPatch = await store.patchPlan(pb, edit);
    const pickFields = (p) => ({ nextId: p.nextId, rev: p.rev, eps: p.episodes.map((e) => ({ id: e.id, no: e.no, planHash: e.planHash, link: e.link })) });
    assert.deepEqual(pickFields(viaPatch), pickFields(viaSave));
    assert.deepEqual(viaSave.episodes.map((e) => e.link.state), ['ok', 'unknown', 'warn', 'unknown']);
    assert.deepEqual(viaSave.episodes.map((e) => e.no), [1, 2, 3, 4]);
    assert.equal(viaSave.nextId, 10);
    // 和直接调 recomputePlan 一样（content.mjs 转出去的也是这一个）
    const content = await import('../../改编工作台/server/api/content.mjs');
    assert.equal(content.recomputePlan, recomputePlan);
    const manual = recomputePlan(edit(structuredClone(oldDisk)), oldDisk);
    assert.deepEqual(manual.episodes.map((e) => [e.planHash, e.link.state]), viaSave.episodes.map((e) => [e.planHash, e.link.state]));
  });
});

// ======================================================================
// 时长校准（规格 14 节）+ 暂停时的进度说明
// ======================================================================
describe('时长校准 和 暂停时的进度说明', () => {
  test('画面 12 字 = 2 秒、30 字 = 6 秒、60 字 = 10 秒（默认 actionChars 12）', () => {
    assert.equal(DEFAULT_SETTINGS.actionChars, 12);
    assert.equal(lineSec({ type: 'action', text: '字'.repeat(12) }), 2);
    assert.equal(lineSec({ type: 'action', text: '字'.repeat(30) }), 6);
    assert.equal(lineSec({ type: 'action', text: '字'.repeat(60) }), 10);
    assert.equal(estimateBeatSec('△ ' + '字'.repeat(30)), 6);
    assert.equal(estimateBeatSec('△ ' + '字'.repeat(60)), 10);
    assert.equal(estimateBeatSec('△ ' + '字'.repeat(12)), 3, '一条最少 3 秒');
  });

  test('老项目里存着的 24 读出来换成 12，只换一次；新导入的项目默认 12', async () => {
    const TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'K1-seam-calib-'));
    try {
      const store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus: new EventEmitter() });
      const pid = 'p_old024';
      const file = store.paths(pid).project;
      await store.writeJson(file, { id: pid, title: '老', createdAt: now(), updatedAt: '2026-01-01 00:00:00', rev: 3, source: {}, settings: { speechRate: 4, actionSec: 2, actionChars: 24, episodeSec: 90 }, lastExport: null });
      const p = await store.getProject(pid);
      assert.equal(p.settings.actionChars, 12);
      assert.equal(p.settings.episodeSec, 90, '别的值不动');
      assert.equal(p.rev, 3, '不改 rev');
      assert.equal(p.updatedAt, '2026-01-01 00:00:00');
      const disk = JSON.parse(await fsp.readFile(file, 'utf8'));
      assert.equal(disk.settings.actionChars, 12, '写回盘上了');
      assert.equal(disk.settingsVersion, 2);
      // 编剧之后自己改回 24：不再动
      await store.saveProject({ ...p, settings: { ...p.settings, actionChars: 24 } });
      assert.equal((await store.getProject(pid)).settings.actionChars, 24);
      assert.equal((await store.listProjects())[0].settings.actionChars, 24);
      // 列表里读到的老项目也是 12
      await store.writeJson(store.paths('p_old025').project, { id: 'p_old025', title: '老2', updatedAt: '', rev: 1, settings: { actionChars: 24 } });
      assert.equal((await store.listProjects()).find((x) => x.id === 'p_old025').settings.actionChars, 12);
      assert.equal(migrateProject({ settingsVersion: 2, settings: { actionChars: 24 } }), false);
      // 新导入
      const out = await importToProject(store, { buf: await fsp.readFile(SAMPLE), fileName: '雾港来信.txt' });
      assert.equal(out.project.settings.actionChars, 12);
      assert.equal(out.project.settingsVersion, 2);
    } finally {
      await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });

  test('暂停正在跑的任务后再报进度：只更新数字，说明保持「已暂停」', async () => {
    const mem = new Map();
    const store = {
      now: () => '2026-12-12 10:00:00', newId: (p) => `${p}_${Math.random().toString(36).slice(2, 10)}`,
      paths: (pid) => ({ jobs: `${pid}/jobs.json` }),
      async readJson(f, fb) { return mem.has(f) ? structuredClone(mem.get(f)) : fb; },
      async writeJson(f, d) { mem.set(f, structuredClone(d)); },
      async getProject(pid) { return { id: pid, title: '测' }; },
      async listProjects() { return []; },
    };
    const jobs = createJobs({ store, bus: new EventEmitter(), settings: { get: () => ({ engine: 'mock' }) }, runAI, log: () => {} });
    let release; const gate = new Promise((r) => (release = r));
    let reached = false;
    jobs.register('echo', async (job, tools) => {
      tools.progress(1, 3, '第 1 步');
      await gate;
      tools.progress(2, 3, '第 2 步'); // 暂停之后、checkPaused 之前又报了一次
      reached = true;
      await tools.checkPaused();
      tools.progress(3, 3, '第 3 步');
      return { ok: true };
    });
    await jobs.init();
    const j = await jobs.add('p_x', 'echo', {});
    await waitFor(async () => (await jobs.get(j.id)).progress.note === '第 1 步');
    await jobs.pause(j.id);
    release();
    await waitFor(() => reached);
    let cur = await jobs.get(j.id);
    assert.equal(cur.state, 'paused');
    assert.deepEqual(cur.progress, { done: 2, total: 3, note: '已暂停' });
    await jobs.resume(j.id);
    await waitFor(async () => (await jobs.get(j.id)).state === 'done');
    cur = await jobs.get(j.id);
    assert.deepEqual(cur.progress, { done: 3, total: 3, note: '' }); // 规格 17.7 第 6 条：做完以后不留最后一步的说明
    await jobs.close();
  });
});

// ======================================================================
// 二、演示任务：进程内直接调处理函数，逐项核对规格 11.2 的表
// ======================================================================
describe('演示任务（逐项核对 11.2）', () => {
  let TMP; let store; let pid; let H; let chapters; let visible;
  const events = [];
  before(async () => {
    TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'K1-seam-devsim-'));
    const bus = new EventEmitter();
    bus.on('changed', (e) => events.push(e));
    store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus });
    const out = await importToProject(store, { buf: await fsp.readFile(SAMPLE), fileName: '雾港来信.txt' });
    pid = out.project.id;
    H = {};
    devsim.register({ register: (t, fn) => { H[t] = fn; } }, {});
    chapters = (await store.getChapters(pid)).chapters;
    visible = chapters.filter((c) => !c.hidden);
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

  // 记下每一次 progress 的 tools（没有 delta：演示任务要是还叫它就当场报错）
  async function run(type, params = {}, { pidOverride } = {}) {
    const job = { id: store.newId('j'), pid: pidOverride || pid, type, params };
    const rec = { progress: [] };
    const tools = {
      store, signal: new AbortController().signal, log: () => {},
      runAI: async () => { throw new Error('演示任务不该调 AI'); },
      // 两种写法都收：(done, total, note) 和 { done, total, note, doneIds }（规格 17.8 第 1 条，jobs.mjs 也两种都认）
      progress(a, total, note) { const p = a && typeof a === 'object' ? a : { done: a, total, note }; rec.progress.push({ done: p.done, total: p.total, note: p.note }); },
      checkPaused: async () => {},
    };
    let result; let error = null;
    try { result = await H[type](job, tools); } catch (e) { error = e; }
    return { job, result, error, rec };
  }
  const noteList = (rec) => rec.progress.map((p) => p.note).filter(Boolean);
  const monotone = (rec) => rec.progress.every((p, i) => i === 0 || p.done >= rec.progress[i - 1].done);

  test('九种任务都注册了', () => {
    assert.deepEqual(Object.keys(H).sort(), ['bible', 'links', 'plan', 'planOne', 'read', 'review', 'revise', 'rewrite', 'write']);
  });

  test('read：按章数报进度、「正在读第 N 章」→ 接着整理档案；每章一张卡；没有 delta；result 形状', async () => {
    const { result, error, rec } = await run('read', { scope: 'first', count: 30 });
    assert.equal(error, null);    const total = visible.length;
    assert.ok(rec.progress.every((p) => p.total === total));
    assert.ok(monotone(rec));
    assert.equal(rec.progress[0].done, 0);
    const notes = noteList(rec);
    assert.ok(notes.includes('正在读第 1 章'));
    assert.ok(notes.includes(`正在读第 ${total} 章`));
    const tail = rec.progress.filter((p) => ['正在整理人物', '正在写分段大纲', '正在写故事大纲'].includes(p.note));
    assert.deepEqual([...new Set(tail.map((p) => p.note))], ['正在整理人物', '正在写分段大纲', '正在写故事大纲']);
    assert.ok(tail.every((p) => p.done === total), '整理档案时进度停在章数上');
    assert.deepEqual(Object.keys(result).sort(), ['characters', 'failed', 'read']);
    assert.equal(result.read, total);
    assert.deepEqual(result.failed, []);
    // 卡：规格 2 节的完整形状；quote 真从原文里取，verified 按同一条规则算
    const cards = await store.listCards(pid);
    assert.equal(cards.length, total);
    let off = 0;
    for (const card of cards) {
      const ch = chapters.find((c) => c.id === card.chapterId);
      const text = await store.getChapterText(pid, card.chapterId);
      assert.deepEqual(Object.keys(card).sort(), ['at', 'chapterId', 'changes', 'engine', 'events', 'highlights', 'hash', 'hook', 'lines', 'lore', 'oneLine', 'people', 'places', 'promptVersion', 'summary'].sort());
      assert.equal(card.hash, ch.hash);
      assert.ok([...card.oneLine].length <= 40 && [...card.summary].length <= 200 && [...card.hook].length <= 40);
      assert.ok(card.events.length >= 2);
      for (const q of [...card.events, ...card.changes, ...card.highlights]) {
        assert.equal(q.verified, devsim.verifyQuote(q.quote, text));
        if (q.verified === 'no') off++;
      }
      for (const e of card.events) { assert.ok(Array.isArray(e.who)); assert.ok([1, 2, 3].includes(e.importance)); assert.ok([...e.what].length <= 60); }
      for (const p of card.people) { assert.ok(p.surface && p.name); assert.ok(['出场', '提到'].includes(p.role)); assert.ok(text.includes(p.surface)); }
      for (const l of card.lines) assert.ok(l.who && [...l.line].length <= 40);
    }
    const yes = cards.flatMap((c) => c.events).filter((e) => e.verified === 'yes');
    assert.ok(yes.length > total, '大多数引文对得上原文');
    assert.ok(off >= 2, '每隔几章故意放一条对不上的');
    // 档案（patchBible）
    const b = await store.getBible(pid);
    assert.ok(b.characters.length >= 3);
    assert.equal(result.characters, b.characters.length);
    assert.equal(b.read.count, total);
    assert.ok(b.logline && b.synopsis);
    assert.equal(b.arcs.length, Math.ceil(total / 8), '每 8 章一段');
    for (const c of b.characters) {
      for (const k of ['id', 'name', 'aliases', 'tier', 'identity', 'want', 'traits', 'voice', 'look', 'firstChapter', 'chapterCount', 'timeline', 'relations', 'samples', 'refs', 'edited', 'locked', 'mergedFrom']) assert.ok(k in c, `人物缺 ${k}`);
      assert.ok(['主角', '重要配角', '配角'].includes(c.tier));
      assert.equal(c.chapterCount, c.refs.length);
    }
    assert.ok(b.characters.some((c) => c.aliases.length), '有别名');
    assert.ok(b.characters[0].timeline.length >= 1);
    assert.ok(b.mergeAsks.some((m) => m.state === 'ask' && b.characters.some((c) => c.id === m.a) && b.characters.some((c) => c.id === m.b)), '名字像的留一条等编剧点');
    assert.ok(events.some((e) => e.what === 'bible' && e.by === 'ai'));
    // 再读一遍：hash 一样的章跳过
    const again = await run('read', { scope: 'rest' });
    assert.equal(again.result.read, 0);
    assert.equal(again.rec.progress[0].total, 0);
  });

  test('bible：按步数报进度；edited / locked 的不覆盖；result 形状', async () => {
    const b0 = await store.getBible(pid);
    const [c0, c1] = b0.characters;
    c0.identity = '编剧亲手写的身份'; c0.edited = true; const refs0 = c0.refs.length;
    c0.refs = c0.refs.slice(0, 1); c0.timeline = [];
    c1.traits = '锁着的性格'; c1.locked = true;
    b0.logline = '编剧写的一句话'; b0.edited = { ...b0.edited, logline: true };
    b0.arcs[0].summary = '编剧改的分段'; b0.arcs[0].edited = true;
    await store.saveBible(pid, b0, { expectRev: b0.rev });
    const { result, error, rec } = await run('bible', {});
    assert.equal(error, null);    assert.ok(rec.progress.every((p) => p.total === 4) && monotone(rec));
    assert.deepEqual(noteList(rec).filter((n, i, a) => a.indexOf(n) === i), ['正在整理人物', '正在写分段大纲', '正在写故事大纲', '正在核对名字像的人']);
    assert.deepEqual(Object.keys(result).sort(), ['arcs', 'asks', 'characters']);
    const b = await store.getBible(pid);
    const k0 = b.characters.find((c) => c.id === c0.id);
    assert.equal(k0.identity, '编剧亲手写的身份');
    assert.equal(k0.refs.length, refs0, '人改过的：只追加出场');
    assert.ok(k0.timeline.length >= 1, '人改过的：追加时间线');
    assert.equal(b.characters.find((c) => c.id === c1.id).traits, '锁着的性格');
    assert.equal(b.logline, '编剧写的一句话');
    assert.equal(b.arcs.find((a) => a.edited).summary, '编剧改的分段');
    assert.equal(b.characters.length, b0.characters.length, '同一个人不重复加');
    assert.equal(b.mergeAsks.length, b0.mergeAsks.length, '问过的不重复问');
    assert.equal(result.characters, b.characters.length);
    assert.equal(result.arcs, b.arcs.length);
    // 「出错」
    const bad = await run('bible', { instruction: '出错' });
    assert.equal(bad.error.userMessage, 'AI 这次没答上来，再试一次');
    assert.equal((await store.getBible(pid)).rev, b.rev, '出错不写');
  });

  test('plan：按窗报进度「正在排第 N–M 章」；new / append / redo；锁定的集留在原位；result 形状', async () => {
    const ten = visible[9];
    const { result, error, rec } = await run('plan', { from: visible[0].id, to: ten.id, episodeSec: 120, count: 'auto', requirements: '', mode: 'new' });
    assert.equal(error, null);    assert.ok(noteList(rec).includes(`正在排第 ${visible[0].no}–${ten.no} 章`));
    assert.equal(rec.progress[0].total, 1);
    let p = await store.getPlan(pid);
    assert.deepEqual(result, { added: p.episodes.length, total: p.episodes.length, reused: 0, unmatched: [] });
    assert.equal(p.decided.length, 3);
    assert.deepEqual(p.skipped, visible.slice(0, 10).filter((c) => c.kind !== '正文').map((c) => c.id), '非正文的章进 skipped');
    assert.ok(p.skipped.length >= 1);
    const used = p.episodes.flatMap((e) => e.chapters);
    assert.equal(new Set(used).size, used.length);
    for (const e of p.episodes) {
      assert.ok(e.chapters.length >= 2 && e.chapters.length <= 4, '每 2–3 章一集');
      for (const k of ['id', 'no', 'title', 'chapters', 'pickup', 'core', 'hook', 'hookType', 'people', 'places', 'notes', 'targetSec', 'locked', 'link', 'planHash']) assert.ok(k in e, `集缺 ${k}`);
      assert.ok(e.core && e.hook && e.title);
      assert.ok(e.notes.length <= 3);
    }
    assert.equal(p.episodes[0].pickup, '');
    assert.ok(p.episodes.slice(1).every((e) => e.pickup), '第 2 集起都有「接」');
    assert.equal(p.episodes[0].link.state, 'ok');
    assert.deepEqual(p.params, { from: visible[0].id, to: ten.id, episodeSec: 120, count: 'auto', requirements: '' });
    // append：接在最后一集后面，count 是数字 → 正好那么多集
    const n0 = p.episodes.length;
    const ap = await run('plan', { count: 2, mode: 'append', episodeSec: 120, requirements: '' });
    assert.equal(ap.error, null);
    p = await store.getPlan(pid);
    assert.deepEqual(ap.result, { added: 2, total: n0 + 2, reused: 0, unmatched: [] });
    assert.ok(p.episodes.slice(0, n0).every((e, i) => e.no === i + 1));
    const lastOld = p.episodes[n0 - 1].chapters.at(-1);
    assert.ok(visible.findIndex((c) => c.id === p.episodes[n0].chapters[0]) > visible.findIndex((c) => c.id === lastOld));
    // redo：锁定的集不动、留在原来的章节位置；count 4 → 正好 4 集新的
    const lockedEp = p.episodes[1];
    p.episodes[1].locked = true;
    p.episodes[1].title = '编剧锁定的这一集';
    await store.savePlan(pid, p, { expectRev: p.rev });
    const redo = await run('plan', { from: visible[0].id, to: visible[visible.length - 1].id, episodeSec: 90, count: 4, requirements: '节奏快一点', mode: 'redo' });
    assert.equal(redo.error, null);
    p = await store.getPlan(pid);
    assert.equal(redo.result.added, 4);
    assert.equal(redo.result.total, 5);
    const kept = p.episodes.find((e) => e.id === lockedEp.id);
    assert.equal(kept.title, '编剧锁定的这一集');
    assert.deepEqual(kept.chapters, lockedEp.chapters);
    assert.equal(kept.no, 2, '锁定的集还在原来的位置');
    assert.ok(p.episodes.filter((e) => !e.locked).every((e) => e.targetSec === 90 && e.notes.some((n) => n.includes('节奏快一点'))));
    assert.ok(!p.episodes.filter((e) => !e.locked).some((e) => e.chapters.some((c) => kept.chapters.includes(c))), '新集不碰锁定集的章');
    // 「出错」（plan 看 requirements）
    const bad = await run('plan', { mode: 'new', count: 'auto', requirements: '出错' });
    assert.equal(bad.error.userMessage, 'AI 这次没答上来，再试一次');
    assert.equal((await store.getPlan(pid)).rev, p.rev);
  });

  test('planOne：只换那几个字段；result 带 before；锁定的报错', async () => {
    let p = await store.getPlan(pid);
    const ep = p.episodes.find((e) => !e.locked && e.no > 1);
    const { result, error, rec } = await run('planOne', { episodeId: ep.id, instruction: '开头更快一点' });
    assert.equal(error, null);    assert.deepEqual(Object.keys(result).sort(), ['before', 'engine', 'episodeId']); // 规格 18.4 第 8 条：重出一集的结果也带 engine
    assert.equal(result.episodeId, ep.id);
    assert.deepEqual(result.before, ep);
    p = await store.getPlan(pid);
    const now1 = p.episodes.find((e) => e.id === ep.id);
    for (const k of ['id', 'no', 'chapters', 'locked', 'targetSec']) assert.deepEqual(now1[k], ep[k], `${k} 不该变`);
    assert.ok(now1.notes.some((n) => n.includes('开头更快一点')));
    assert.notEqual(now1.core, ep.core);
    const locked = p.episodes.find((e) => e.locked);
    const bad = await run('planOne', { episodeId: locked.id, instruction: '' });
    assert.equal(bad.error.userMessage, '这一集锁着，先解锁');
  });

  test('links：按集报进度；只写各集的 link（每 4 集一个 warn）；带 fix 不改大纲', async () => {
    const p0 = await store.getPlan(pid);
    const { result, error, rec } = await run('links', {});
    assert.equal(error, null);    assert.ok(rec.progress.every((x) => x.total === p0.episodes.length) && monotone(rec));
    const p = await store.getPlan(pid);
    assert.deepEqual(result, { ok: p.episodes.filter((e) => e.link.state === 'ok').length, warn: p.episodes.filter((e) => e.link.state === 'warn').length });
    assert.equal(p.episodes[0].link.state, 'ok');
    assert.equal(p.episodes[3].link.state, 'warn');
    assert.ok(p.episodes[3].link.note.length > 5);
    p.episodes.forEach((e, i) => {
      const o = p0.episodes[i];
      assert.equal(e.planHash, o.planHash, '只动了 link');
      assert.deepEqual({ ...e, link: null }, { ...o, link: null });
    });
    const fx = await run('links', { fix: p.episodes[3].id });
    assert.equal(fx.error, null);
    assert.deepEqual(Object.keys(fx.result).sort(), ['episodeId', 'newPickup']);
    assert.equal(fx.result.episodeId, p.episodes[3].id);
    assert.ok(fx.result.newPickup.length > 5);
    assert.equal((await store.getPlan(pid)).rev, p.rev, '带 fix 不改大纲');
  });

  test('write：done = 写完的集数，说明「正在写第 N 集」；patchScript 写进去；定稿跳过（12-14 起不吐字）', async () => {
    const p = await store.getPlan(pid);
    const ids = [p.episodes[0].id, p.episodes[1].id];
    events.length = 0;
    const { result, error, rec } = await run('write', { episodeIds: ids });
    assert.equal(error, null);
    assert.deepEqual(result, { written: ids, failed: [] });
    assert.ok(rec.progress.every((x) => x.total === 2) && monotone(rec));
    assert.equal(rec.progress.at(-1).done, 2);
    assert.ok(noteList(rec).includes(`正在写第 ${p.episodes[0].no} 集`));
    assert.ok(noteList(rec).includes(`正在写第 ${p.episodes[1].no} 集`));
    for (const [i, eid] of ids.entries()) {
      const s = await store.getScript(pid, eid);
      const ep = p.episodes[i];
      assert.equal(s.status, 'draft');
      assert.equal(s.scenes.length, 2);
      const beats = flat(s);
      assert.ok(beats.length >= 10 && beats.length <= 12, `10–12 条（实际 ${beats.length}）`);
      assert.ok(beats.every((b) => b.origin === 'ai' && b.locked === false && b.sec === null && /^b_/.test(b.id)));
      const nw = beats.filter((b) => b.fidelity === 'new');
      assert.ok(nw.length >= 1 && nw.length <= 2, '一两条新编');
      assert.ok(beats.filter((b) => b.fidelity === 'orig').every((b) => ep.chapters.includes(b.src)), '原著的条出处在这一集的章里');
      const kinds = new Set(beats.flatMap((b) => b.text.split('\n').map((l) => (l.startsWith('△') ? '画面' : l.startsWith('字幕') ? '字幕' : l.startsWith('音效') ? '音效' : /^[^：]{1,12}：/.test(l) ? '台词' : '其他'))));
      for (const k of ['画面', '台词', '字幕', '音效']) assert.ok(kinds.has(k), `有${k}行`);
      assert.ok(beats.at(-1).text.includes(ep.hook.replace(/[。]$/, '')), '最后一条是大纲里的钩子');
      assert.equal(s.title, ep.title); assert.equal(s.hook, ep.hook);
      assert.deepEqual(Object.keys(s.aiRef).sort(), ['at', 'chapters', 'chars', 'engine', 'jobId', 'people', 'prevTail']); // 规格 18.4 第 8 条：aiRef 记 engine
      assert.deepEqual(s.aiRef.chapters, ep.chapters);
      assert.equal(s.basedOnPlanHash, ep.planHash);
    }
    assert.deepEqual(events.filter((e) => e.what === 'script').map((e) => [e.id, e.by, e.part]), ids.map((id) => [id, 'ai', 'all']));
    // 再写一遍：先自动存一版「AI 重写之前」；锁定的条留在原位；旧建议里指着锁定条的留着
    const eid = ids[0];
    const s0 = await store.getScript(pid, eid);
    const lockedBeat = flat(s0)[2];
    lockedBeat.locked = true; lockedBeat.text = '△ 编剧锁住的这一条。';
    s0.suggestions = [{ id: 'g_keep', kind: 'edit', beatId: lockedBeat.id, state: 'open' }, { id: 'g_gone', kind: 'edit', beatId: flat(s0)[0].id, state: 'open' }];
    await store.saveScript(pid, s0, { expectRev: s0.rev, by: 'user' });
    const again = await run('write', { episodeIds: [eid] });
    assert.deepEqual(again.result, { written: [eid], failed: [] });
    const s1 = await store.getScript(pid, eid);
    assert.equal(flat(s1)[2].id, lockedBeat.id);
    assert.equal(flat(s1)[2].text, '△ 编剧锁住的这一条。');
    assert.equal(flat(s1)[2].locked, true);
    assert.deepEqual(s1.suggestions.map((g) => g.id), ['g_keep']);
    assert.ok((await store.listHistory(pid, eid)).some((h) => h.label === 'AI 重写之前'));
    // 定稿的集：跳过，记进 failed
    await store.saveScript(pid, { ...s1, status: 'final' }, { expectRev: s1.rev, by: 'user' });
    const fin = await run('write', { episodeIds: [eid, ids[1]] });
    assert.deepEqual(fin.result.written, [ids[1]]);
    assert.equal(fin.result.failed.length, 1);
    assert.equal(fin.result.failed[0].episodeId, eid);
    assert.ok(fin.result.failed[0].message.includes('定稿'));
    assert.equal((await store.getScript(pid, eid)).rev, s1.rev + 1, '定稿的没被写');
    assert.equal(fin.rec.progress.at(-1).done, 2);
    // 「出错」
    const rev1 = (await store.getScript(pid, ids[1])).rev;
    const bad = await run('write', { episodeIds: [ids[1]], instruction: '出错' });
    assert.equal(bad.error.userMessage, 'AI 这次没答上来，再试一次');
    assert.ok(noteList(bad.rec).some((n) => /^正在写第 \d+ 集$/.test(n)), '跑到一半才报错');
    assert.equal((await store.getScript(pid, ids[1])).rev, rev1, '出错的没写进去');
  });

  test('rewrite：原因 + 新写法存成一条 edit 建议，带 jobId；选中一段时其余原样拼回（12-14 起不吐字）', async () => {
    const p = await store.getPlan(pid);
    const eid = p.episodes[1].id;
    const s = await store.getScript(pid, eid);
    const beat = flat(s).find((b) => !b.locked && b.text.includes('，'));
    events.length = 0;
    const { job, result, error, rec } = await run('rewrite', { episodeId: eid, beatId: beat.id, label: '更口语', instruction: '更口语一点' });
    assert.equal(error, null);
    assert.ok(noteList(rec).some((n) => /^正在改第 \d+ 条$/.test(n)));
    const s1 = await store.getScript(pid, eid);
    const g = s1.suggestions.find((x) => x.id === result.suggestionId);
    assert.deepEqual(Object.keys(result), ['suggestionId']);
    assert.equal(g.kind, 'edit'); assert.equal(g.state, 'open'); assert.equal(g.jobId, job.id);
    assert.equal(g.beatId, beat.id); assert.equal(g.label, '更口语'); assert.equal(g.instruction, '更口语一点');
    assert.equal(g.oldText, beat.text);
    assert.notEqual(g.newText, beat.text);
    assert.ok(g.why);
    assert.equal(flat(s1).find((b) => b.id === beat.id).text, beat.text, '不动 beat.text');
    assert.deepEqual(events.filter((e) => e.what === 'script').map((e) => [e.by, e.part]), [['ai', 'sugg']]);
    // 选中一段
    const start = beat.text.indexOf('，') + 1;
    const end = beat.text.length;
    const sel = await run('rewrite', { episodeId: eid, beatId: beat.id, label: '更短', instruction: '', selection: { start, end } });
    const g2 = (await store.getScript(pid, eid)).suggestions.find((x) => x.id === sel.result.suggestionId);
    assert.equal(g2.oldText, beat.text);
    assert.ok(g2.newText.startsWith(beat.text.slice(0, start)), '选中之前的原样');
    assert.notEqual(g2.newText, beat.text);
    // 定稿 / 锁定 / 出错
    const fin = await run('rewrite', { episodeId: p.episodes[0].id, beatId: flat(await store.getScript(pid, p.episodes[0].id))[0].id });
    assert.equal(fin.error.userMessage, '这一集已经定稿，先取消定稿');
    const s2 = await store.getScript(pid, eid);
    const other = flat(s2).find((b) => b.id !== beat.id && !b.locked);
    other.locked = true;
    await store.saveScript(pid, s2, { expectRev: s2.rev, by: 'user' });
    const lk = await run('rewrite', { episodeId: eid, beatId: other.id });
    assert.ok(lk.error.userMessage.includes('锁着'));
    const bad = await run('rewrite', { episodeId: eid, beatId: beat.id, instruction: '出错' });
    assert.equal(bad.error.userMessage, 'AI 这次没答上来，再试一次');
    assert.ok(noteList(bad.rec).some((n) => /^正在改第 \d+ 条$/.test(n)), '跑到一半才报错');
  });

  test('revise：没有 delta；2–3 条建议（edit / add / remove），跳过锁定的条，带 jobId；result { say, count }', async () => {
    const p = await store.getPlan(pid);
    const eid = p.episodes[1].id;
    const s0 = await store.getScript(pid, eid);
    const n0 = s0.suggestions.length;
    const { job, result, error, rec } = await run('revise', { episodeId: eid, instruction: '整体节奏再快一点，台词口语一些' });
    assert.equal(error, null);    assert.deepEqual(Object.keys(result).sort(), ['count', 'say']);
    const s = await store.getScript(pid, eid);
    const mine = s.suggestions.slice(n0);
    assert.equal(result.count, mine.length);
    assert.ok(mine.length >= 2 && mine.length <= 3);
    assert.deepEqual(mine.map((g) => g.kind).sort(), ['add', 'edit', 'remove'].slice(0, mine.length).sort());
    const locked = new Set(flat(s).filter((b) => b.locked).map((b) => b.id));
    for (const g of mine) {
      assert.equal(g.jobId, job.id); assert.equal(g.state, 'open');
      assert.equal(g.label, '整体节奏再快一点，台词口', 'label = 要求的前 12 个字');
      assert.ok(!locked.has(g.beatId), '跳过锁定的条');
      if (g.kind === 'add') assert.ok(g.newText);
      if (g.kind === 'edit') assert.notEqual(g.newText, g.oldText);
    }
    assert.match(result.say, /我改了第 \d+ 条/);
    assert.match(result.say, /建议删掉第 \d+ 条/);
    const fin = await run('revise', { episodeId: p.episodes[0].id, instruction: '' });
    assert.equal(fin.error.userMessage, '这一集已经定稿，先取消定稿');
    const bad = await run('revise', { episodeId: eid, instruction: '出错' });
    assert.equal(bad.error.userMessage, 'AI 这次没答上来，再试一次');
    assert.equal((await store.getScript(pid, eid)).rev, s.rev);
  });

  test('review：没有 delta；清掉原来 open 的批注换成这次的（一条带 fix、一条不带，quote 是那一条里真有的字）；result { count }', async () => {
    const p = await store.getPlan(pid);
    const eid = p.episodes[1].id;
    const s0 = await store.getScript(pid, eid);
    s0.notes = [{ id: 'n_old_open', beatId: flat(s0)[0].id, state: 'open' }, { id: 'n_old_done', beatId: flat(s0)[0].id, state: 'dismissed' }];
    await store.saveScript(pid, s0, { expectRev: s0.rev, by: 'user' });
    const { job, result, error, rec } = await run('review', { episodeId: eid });
    assert.equal(error, null);    assert.deepEqual(Object.keys(result), ['count']);
    const s = await store.getScript(pid, eid);
    assert.ok(!s.notes.some((n) => n.id === 'n_old_open'));
    assert.ok(s.notes.some((n) => n.id === 'n_old_done'), '处理过的留着');
    const mine = s.notes.filter((n) => n.jobId === job.id);
    assert.equal(result.count, mine.length);
    assert.ok(mine.length >= 2 && mine.length <= 3);
    assert.ok(mine.some((n) => n.fix) && mine.some((n) => n.fix === null));
    for (const n of mine) {
      const b = flat(s).find((x) => x.id === n.beatId);
      assert.ok(b);
      assert.ok(n.quote && b.text.includes(n.quote), 'quote 是那一条里真有的字');
      assert.ok(['要改', '提醒'].includes(n.level));
      assert.ok(['台词', '节奏', '钩子', '格式', '连贯', '拍不了'].includes(n.kind));
      assert.equal(n.state, 'open');
      if (n.fix) assert.ok(!b.locked && n.fix !== b.text);
    }
    const again = await run('review', { episodeId: eid });
    const s2 = await store.getScript(pid, eid);
    assert.equal(s2.notes.filter((n) => n.state === 'open').length, again.result.count, '再审一遍：只留这次的');
    const bad = await run('review', { episodeId: eid, instruction: '出错' });
    assert.equal(bad.error.userMessage, 'AI 这次没答上来，再试一次');
  });

  test('read：项目标题带「出错」时第 5 章读失败，记进 result.failed', async () => {
    const out = await importToProject(store, { buf: await fsp.readFile(SAMPLE), fileName: '出错试试.txt' });
    const { result, error } = await run('read', { scope: 'first', count: 6 }, { pidOverride: out.project.id });
    assert.equal(error, null);
    const vis = (await store.getChapters(out.project.id)).chapters.filter((c) => !c.hidden);
    assert.deepEqual(result.failed.map((f) => f.chapterId), [vis[4].id]);
    assert.ok(result.failed[0].message);
    assert.equal(result.read, 5);
    assert.equal(await store.getCard(out.project.id, vis[4].id), null);
  });
});

// ======================================================================
// 三 / 四、真服务
// ======================================================================
async function startServer(env) {
  const TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'K1-seam-srv-'));
  // 起服务之前就定成测试用的假引擎（settings.json 的 engine: mock 只在没接上本机服务时认）：叫不了任何真的 AI
  await fsp.mkdir(path.join(TMP, 'data'), { recursive: true });
  await fsp.writeFile(path.join(TMP, 'data', 'settings.json'), JSON.stringify({ engine: 'mock' }));
  const logs = [];
  const child = spawn(process.execPath, [
    path.join(APP, 'server', 'index.mjs'), '--port=0', `--data=${path.join(TMP, 'data')}`, `--trash=${path.join(TMP, 'trash')}`, '--delete-delay=0',
  ], { cwd: APP, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_ENV: '', DEVSIM_FAST: '', ...env } });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  const port = await waitFor(() => { const m = /127\.0\.0\.1:(\d+)/.exec(logs.join('')); return m && Number(m[1]); }, 15000, '服务起来');
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => null);
    return { status: r.status, data };
  };
  const ok = async (method, url, body) => {
    const r = await call(method, url, body);
    if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const sseOpen = async (pid) => {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/events?pid=${pid}`, { signal: ctrl.signal });
    const evs = [];
    (async () => {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let k;
          while ((k = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, k); buf = buf.slice(k + 2);
            const ev = /^event: (.*)$/m.exec(block)?.[1];
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (ev && data) evs.push({ event: ev, data: JSON.parse(data) });
          }
        }
      } catch { /* 关掉了 */ }
    })();
    return { evs, close: () => ctrl.abort() };
  };
  const job = async (pid, type, params) => (await ok('POST', `/api/projects/${pid}/jobs`, { type, params }));
  const getJob = async (pid, id) => (await ok('GET', `/api/projects/${pid}/jobs`)).jobs.find((j) => j.id === id);
  const finish = async (pid, id, ms = 15000) => waitFor(async () => { const j = await getJob(pid, id); return ['done', 'error', 'canceled'].includes(j.state) && j; }, ms, `任务 ${id} 结束`);
  const runJob = async (pid, type, params) => finish(pid, (await job(pid, type, params)).id);
  const stop = async () => {
    child.kill();
    await new Promise((r) => (child.exitCode != null ? r() : child.once('exit', r)));
    await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  };
  return { logs, call, ok, sseOpen, job, getJob, finish, runJob, stop };
}

describe('演示任务（真服务，WB_DEVSIM=1 DEVSIM_FAST=1）', () => {
  let S; let pid; let sse;
  before(async () => {
    S = await startServer({ WB_DEVSIM: '1', DEVSIM_FAST: '1' });
    const imp = await S.ok('POST', '/api/projects/sample');
    pid = imp.project.id;
    sse = await S.sseOpen(pid);
    await sleep(100);
  });
  after(async () => { sse?.close(); await S?.stop(); });

  test('启动时打了「演示任务已启用」，新项目的画面估算是 12 字', async () => {
    assert.ok(S.logs.join('').includes('演示任务已启用（只给界面开发用）'));
    const p = await S.ok('GET', `/api/projects/${pid}`);
    assert.equal(p.project.settings.actionChars, 12);
  });

  test('九种任务各跑一遍到 done，result 形状对；SSE 原样转发 changed 的 by/part，一条 delta 都没有', async () => {
    const shapes = {};
    const r1 = await S.runJob(pid, 'read', { scope: 'first', count: 30 });
    assert.equal(r1.state, 'done', JSON.stringify(r1.error));
    assert.deepEqual(r1.progress.done, r1.progress.total);
    shapes.read = Object.keys(r1.result).sort();
    const cards = await S.ok('GET', `/api/projects/${pid}/cards`);
    assert.equal(cards.missing.length, 0);
    const r2 = await S.runJob(pid, 'bible', {});
    shapes.bible = Object.keys(r2.result).sort();
    const r3 = await S.runJob(pid, 'plan', { count: 'auto', mode: 'new', episodeSec: 120, requirements: '' });
    shapes.plan = Object.keys(r3.result).sort();
    let plan = await S.ok('GET', `/api/projects/${pid}/plan`);
    const [e1, e2, e3] = plan.episodes;
    const r4 = await S.runJob(pid, 'planOne', { episodeId: e2.id, instruction: '换个开头' });
    shapes.planOne = Object.keys(r4.result).sort();
    const r5 = await S.runJob(pid, 'links', {});
    shapes.links = Object.keys(r5.result).sort();
    const r5b = await S.runJob(pid, 'links', { fix: e3.id });
    shapes.linksFix = Object.keys(r5b.result).sort();
    const r6 = await S.runJob(pid, 'write', { episodeIds: [e1.id, e2.id] });
    shapes.write = Object.keys(r6.result).sort();
    assert.deepEqual({ done: r6.progress.done, total: r6.progress.total }, { done: 2, total: 2 });
    const sc = await S.ok('GET', `/api/projects/${pid}/scripts/${e1.id}`);
    const beat = flat(sc)[1];
    const r7 = await S.runJob(pid, 'rewrite', { episodeId: e1.id, beatId: beat.id, label: '更口语', instruction: '更口语' });
    shapes.rewrite = Object.keys(r7.result).sort();
    const r8 = await S.runJob(pid, 'revise', { episodeId: e1.id, instruction: '节奏快一点' });
    shapes.revise = Object.keys(r8.result).sort();
    const r9 = await S.runJob(pid, 'review', { episodeId: e1.id });
    shapes.review = Object.keys(r9.result).sort();
    for (const j of [r1, r2, r3, r4, r5, r5b, r6, r7, r8, r9]) assert.equal(j.state, 'done', `${j.type}：${JSON.stringify(j.error)}`);
    assert.deepEqual(shapes, {
      read: ['characters', 'failed', 'read'], bible: ['arcs', 'asks', 'characters'], plan: ['added', 'reused', 'total', 'unmatched'],
      planOne: ['before', 'engine', 'episodeId'], // engine：规格 18.4 第 8 条
      links: ['ok', 'warn'], linksFix: ['episodeId', 'newPickup'],
      write: ['failed', 'written'], rewrite: ['suggestionId'], revise: ['count', 'say'], review: ['count'],
    });
    plan = await S.ok('GET', `/api/projects/${pid}/plan`);
    assert.ok(plan.episodes.find((e) => e.id === e2.id).notes.some((n) => n.includes('换个开头')));
    // SSE：12-14 起不吐字，一条 delta 都没有
    await sleep(300);
    assert.equal(sse.evs.filter((e) => e.event === 'delta').length, 0);
    // SSE：changed 带 by / part
    const ch = sse.evs.filter((e) => e.event === 'changed').map((e) => e.data);
    assert.ok(ch.some((c) => c.what === 'bible' && c.by === 'ai'));
    assert.ok(ch.some((c) => c.what === 'plan' && c.by === 'ai'));
    assert.ok(ch.some((c) => c.what === 'script' && c.id === e1.id && c.by === 'ai' && c.part === 'all'));
    assert.ok(ch.some((c) => c.what === 'script' && c.id === e1.id && c.by === 'ai' && c.part === 'sugg'));
    const cards1 = ch.filter((c) => c.what === 'cards');
    assert.ok(cards1.length >= 1);
    // 人从接口存：by user
    const n = sse.evs.length;
    const p = await S.ok('GET', `/api/projects/${pid}/plan`);
    await S.ok('PUT', `/api/projects/${pid}/plan`, p);
    const cur = await S.ok('GET', `/api/projects/${pid}/scripts/${e1.id}`);
    await S.ok('PUT', `/api/projects/${pid}/scripts/${e1.id}`, { ...cur, notes: [] });
    await waitFor(() => sse.evs.slice(n).filter((e) => e.event === 'changed').length >= 2, 3000, 'changed');
    const ch2 = sse.evs.slice(n).filter((e) => e.event === 'changed').map((e) => e.data);
    assert.ok(ch2.some((c) => c.what === 'plan' && c.by === 'user'));
    assert.ok(ch2.some((c) => c.what === 'script' && c.by === 'user' && c.part === 'sugg'));
    // 建议和批注都带 jobId
    const s2 = await S.ok('GET', `/api/projects/${pid}/scripts/${e1.id}`);
    assert.ok(s2.suggestions.length >= 3 && s2.suggestions.every((g) => [r7.id, r8.id].includes(g.jobId)));
  });

  test('定稿的集：write 跳过记进 failed；rewrite / revise / review 报错', async () => {
    const plan = await S.ok('GET', `/api/projects/${pid}/plan`);
    const eid = plan.episodes[0].id;
    const s = await S.ok('GET', `/api/projects/${pid}/scripts/${eid}`);
    await S.ok('PUT', `/api/projects/${pid}/scripts/${eid}`, { ...s, status: 'final' });
    const w = await S.runJob(pid, 'write', { episodeIds: [eid] });
    assert.equal(w.state, 'done');
    assert.deepEqual(w.result.written, []);
    assert.equal(w.result.failed[0].episodeId, eid);
    for (const [type, params] of [['rewrite', { episodeId: eid, beatId: flat(s)[0].id }], ['revise', { episodeId: eid, instruction: '' }], ['review', { episodeId: eid }]]) {
      const j = await S.runJob(pid, type, params);
      assert.equal(j.state, 'error', type);
      assert.equal(j.error.message, '这一集已经定稿，先取消定稿');
    }
    const after1 = await S.ok('GET', `/api/projects/${pid}/scripts/${eid}`);
    assert.equal(after1.rev, s.rev + 1, '定稿后没被 AI 碰过');
  });

  test('锁定的集 planOne 报错；锁定的条整集再写时留在原位', async () => {
    const plan = await S.ok('GET', `/api/projects/${pid}/plan`);
    plan.episodes[2].locked = true;
    const saved = await S.ok('PUT', `/api/projects/${pid}/plan`, plan);
    const j = await S.runJob(pid, 'planOne', { episodeId: saved.episodes[2].id, instruction: '' });
    assert.equal(j.state, 'error');
    assert.equal(j.error.message, '这一集锁着，先解锁');
    const eid = saved.episodes[1].id;
    const s = await S.ok('GET', `/api/projects/${pid}/scripts/${eid}`);
    const b = flat(s)[4];
    b.locked = true;
    await S.ok('PUT', `/api/projects/${pid}/scripts/${eid}`, s);
    const w = await S.runJob(pid, 'write', { episodeIds: [eid] });
    assert.deepEqual(w.result, { written: [eid], failed: [] });
    const s2 = await S.ok('GET', `/api/projects/${pid}/scripts/${eid}`);
    assert.equal(flat(s2)[4].id, b.id);
    assert.equal(flat(s2)[4].text, b.text);
    const hist = await S.ok('GET', `/api/projects/${pid}/scripts/${eid}/history`);
    assert.ok(hist.some((h) => h.label === 'AI 重写之前'));
  });

  test('「出错」：以一句人话报错；read 在项目标题带「出错」时第 5 章读失败', async () => {
    const plan = await S.ok('GET', `/api/projects/${pid}/plan`);
    const eid = plan.episodes[1].id;
    const j = await S.runJob(pid, 'revise', { episodeId: eid, instruction: '这次出错看看' });
    assert.equal(j.state, 'error');
    assert.equal(j.error.message, 'AI 这次没答上来，再试一次');
    const imp = await S.ok('POST', '/api/projects/sample');
    await S.ok('PATCH', `/api/projects/${imp.project.id}`, { title: '雾港来信（出错）' });
    const r = await S.runJob(imp.project.id, 'read', { scope: 'first', count: 6 });
    assert.equal(r.state, 'done');
    assert.equal(r.result.failed.length, 1);
    await sleep(500); // GET cards 读的是落了盘的 jobs.json（任务表 300 毫秒合并写一次）
    const cards = await S.ok('GET', `/api/projects/${imp.project.id}/cards`);
    assert.deepEqual(cards.failed.map((f) => f.chapterId), r.result.failed.map((f) => f.chapterId), '原著页「补读」能看到');
  });
});

describe('演示任务（真服务，不加速）：暂停、继续、取消', () => {
  let S; let pid; let sse; let eps;
  before(async () => {
    S = await startServer({ WB_DEVSIM: '1' });
    const imp = await S.ok('POST', '/api/projects/sample');
    pid = imp.project.id;
    const p = await S.runJob(pid, 'plan', { count: 3, mode: 'new', episodeSec: 120, requirements: '' }, 20000);
    assert.equal(p.state, 'done');
    eps = (await S.ok('GET', `/api/projects/${pid}/plan`)).episodes;
    sse = await S.sseOpen(pid);
    await sleep(100);
  });
  after(async () => { sse?.close(); await S?.stop(); });

  // 开始写了：SSE 的 job 事件里出现「正在写第 N 集」（12-14 起不吐字，看说明）
  const writing = (j) => sse.evs.some((e) => e.event === 'job' && e.data.id === j.id && /^正在写第 \d+ 集/.test(e.data.progress?.note || ''));

  test('write 写着的时候暂停：说明是「已暂停」、剧本还没写进去；继续后写完', async () => {
    const j = await S.job(pid, 'write', { episodeIds: [eps[0].id] });
    await waitFor(() => writing(j), 8000, '开始写');
    await S.ok('POST', `/api/jobs/${j.id}/pause`);
    await sleep(750);
    const paused = await S.getJob(pid, j.id);
    assert.equal(paused.state, 'paused');
    assert.equal(paused.progress.note, '已暂停');
    assert.equal(await S.call('GET', `/api/projects/${pid}/scripts/${eps[0].id}`).then((r) => r.status), 404, '还没写进去');
    await S.ok('POST', `/api/jobs/${j.id}/resume`);
    const done = await S.finish(pid, j.id, 20000);
    assert.equal(done.state, 'done');
    assert.deepEqual(done.result, { written: [eps[0].id], failed: [] });
    assert.equal(sse.evs.filter((e) => e.event === 'delta').length, 0);
  });

  test('取消：停下来，剧本不写', async () => {
    const j = await S.job(pid, 'write', { episodeIds: [eps[1].id, eps[2].id] });
    await waitFor(() => writing(j), 8000, '开始写');
    await S.ok('POST', `/api/jobs/${j.id}/cancel`);
    const end = await S.finish(pid, j.id);
    assert.equal(end.state, 'canceled');
    await sleep(300);
    assert.equal((await S.call('GET', `/api/projects/${pid}/scripts/${eps[1].id}`)).status, 404);
    assert.equal((await S.call('GET', `/api/projects/${pid}/scripts/${eps[2].id}`)).status, 404);
    // 再试一次：用原参数重新跑
    await S.ok('POST', `/api/jobs/${j.id}/retry`);
    const again = await S.finish(pid, j.id, 30000);
    assert.equal(again.state, 'done');
    assert.deepEqual(again.result.written, [eps[1].id, eps[2].id]);
  });
});

// ======================================================================
// 五、K3 验收补的：冲突时「没选的那版」存进历史、并人物不白挨 409、补读名单不晚到、钩子链不盖掉新写的接
// ======================================================================
describe('K3 验收补的接缝', () => {
  let S; let pid;
  before(async () => {
    S = await startServer({ WB_DEVSIM: '1', DEVSIM_FAST: '1' });
    pid = (await S.ok('POST', '/api/projects/sample')).project.id;
  });
  after(async () => { await S?.stop(); });

  test('POST …/history 可以带一份 script：存的是这一份（冲突时没选的那版只在浏览器里）；不完整的 400', async () => {
    const p = await S.runJob(pid, 'plan', { count: 2, mode: 'new', episodeSec: 120, requirements: '' });
    assert.equal(p.state, 'done');
    const eid = (await S.ok('GET', `/api/projects/${pid}/plan`)).episodes[0].id;
    assert.equal((await S.runJob(pid, 'write', { episodeIds: [eid] })).state, 'done');
    const disk = await S.ok('GET', `/api/projects/${pid}/scripts/${eid}`);
    const mine = structuredClone(disk);
    mine.scenes[0].beats[0].text = '△ 只在浏览器里、没存上的那一笔。';
    const h = await S.ok('POST', `/api/projects/${pid}/scripts/${eid}/history`, { label: '冲突时没选的那版', script: mine });
    const snap = await S.ok('GET', `/api/projects/${pid}/scripts/${eid}/history/${h.id}`);
    assert.equal(snap.kind, 'manual');
    assert.equal(snap.label, '冲突时没选的那版');
    assert.equal(snap.script.scenes[0].beats[0].text, '△ 只在浏览器里、没存上的那一笔。');
    assert.equal(snap.script.episodeId, eid);
    assert.equal((await S.ok('GET', `/api/projects/${pid}/scripts/${eid}`)).rev, disk.rev, '盘上的剧本不动');
    const bad = await S.call('POST', `/api/projects/${pid}/scripts/${eid}/history`, { label: 'x', script: { title: '没有 scenes' } });
    assert.equal(bad.status, 400);
    const plain = await S.ok('POST', `/api/projects/${pid}/scripts/${eid}/history`, { label: '不带 script' });
    assert.equal((await S.ok('GET', `/api/projects/${pid}/scripts/${eid}/history/${plain.id}`)).script.scenes[0].beats[0].text, disk.scenes[0].beats[0].text);
  });

  test('并人物 / 回答「是不是同一个人」：不带 rev 时对最新的档案做（AI 刚写过也不 409）；带了过时的 rev 才 409', async () => {
    assert.equal((await S.runJob(pid, 'read', { scope: 'first', count: 30 })).state, 'done');
    const b0 = await S.ok('GET', `/api/projects/${pid}/bible`);
    assert.ok(b0.mergeAsks.some((m) => m.state === 'ask'), '演示数据里有一条「可能是同一个人」');
    assert.equal((await S.runJob(pid, 'bible', {})).state, 'done');   // AI 又写了一次，rev 变了
    const stale = await S.call('POST', `/api/projects/${pid}/bible/ask`, { id: b0.mergeAsks[0].id, answer: 'different', rev: b0.rev });
    assert.equal(stale.status, 409);
    assert.ok(stale.data.current && stale.data.current.rev > b0.rev);
    const ask = await S.ok('POST', `/api/projects/${pid}/bible/ask`, { id: b0.mergeAsks[0].id, answer: 'different' });
    assert.equal(ask.mergeAsks.find((m) => m.id === b0.mergeAsks[0].id).state, 'different');
    const [a, b] = ask.characters;
    const merged = await S.ok('POST', `/api/projects/${pid}/bible/merge`, { keep: a.id, drop: b.id });
    assert.equal(merged.characters.length, ask.characters.length - 1);
    assert.equal(merged.rev, ask.rev + 1);
    const gone = await S.call('POST', `/api/projects/${pid}/bible/merge`, { keep: a.id, drop: b.id });
    assert.equal(gone.status, 404, '并掉的人已经不在了');
    assert.equal((await S.ok('GET', `/api/projects/${pid}/bible`)).rev, merged.rev, '出错不写');
  });

  test('通读刚做完马上拉章节卡：读失败的章已经在「补读」名单里（不等 jobs.json 落盘）', async () => {
    const p2 = (await S.ok('POST', '/api/projects/sample')).project.id;
    await S.ok('PATCH', `/api/projects/${p2}`, { title: '出错的雾港来信' });
    const r = await S.runJob(p2, 'read', { scope: 'first', count: 30 });
    assert.equal(r.state, 'done');
    assert.equal(r.result.failed.length, 1);
    const cards = await S.ok('GET', `/api/projects/${p2}/cards`);
    assert.deepEqual(cards.failed.map((f) => f.chapterId), [r.result.failed[0].chapterId]);
    assert.ok(cards.missing.includes(r.result.failed[0].chapterId));
  });
});

describe('K3：检查钩子链的过程中编剧改了「接」', () => {
  let TMP; let store; let pid; const H = {};
  before(async () => {
    TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'K3-seam-links-'));
    store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus: new EventEmitter() });
    pid = (await importToProject(store, { buf: await fsp.readFile(SAMPLE), fileName: '雾港来信.txt' })).project.id;
    devsim.register({ register: (t, fn) => { H[t] = fn; } }, {});
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

  const tools = (checkPaused = async () => {}) => ({
    store, signal: new AbortController().signal, log: () => {}, runAI: async () => { throw new Error('不该调 AI'); },
    progress() {}, checkPaused,
  });

  test('已经存上的新「接」：这一集的 link 留 unknown，不被检查开始时的结论盖成 ok；别的集照常写', async () => {
    await H.plan({ id: 'j_k3plan', pid, type: 'plan', params: { count: 5, mode: 'new', episodeSec: 120, requirements: '' } }, tools());
    let calls = 0;
    await H.links({ id: 'j_k3links', pid, type: 'links', params: {} }, tools(async () => {
      calls++;
      if (calls === 3) {   // 检查进行到一半：编剧把第 3 集的接改了并存上
        const p = await store.getPlan(pid);
        p.episodes[2].pickup = '编剧在检查过程中新写的接。';
        await store.savePlan(pid, p, { expectRev: p.rev });
      }
    }));
    const p = await store.getPlan(pid);
    assert.equal(p.episodes[2].pickup, '编剧在检查过程中新写的接。');
    assert.equal(p.episodes[2].link.state, 'unknown');
    assert.equal(p.episodes[0].link.state, 'ok');
    assert.equal(p.episodes[1].link.state, 'ok');
    assert.equal(p.episodes[3].link.state, 'warn');
  });
});

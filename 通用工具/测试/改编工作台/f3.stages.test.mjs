// F3：分集和写剧本任务这一轮的修订——禁用名单最多 40 个按出场先后取最近的（规格 18.5 第 1 条）、前情用 end（18.5 第 7 条）、
// 演示模式出的东西记 engine（18.4 第 8 条）、写剧本报 etaSec（18.2 第 6 条）、指定集数比分窗少时只说一句（18.5 第 8 条）。
// 全部用演示引擎和假的 runAI，不调真的 AI。跑法：node --test 通用工具/测试/改编工作台/f3.stages.test.mjs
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
import * as writeStage from '../../改编工作台/server/ai/stages/write.mjs';
import planSpec from '../../改编工作台/server/ai/prompts/plan.mjs';
import writeSpec from '../../改编工作台/server/ai/prompts/write.mjs';
import { loadMaterials, buildWriteContext, bannedInfo, recapBefore, BANNED_LIMIT } from '../../改编工作台/server/ai/context.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const SAMPLE = path.join(APP, 'samples', '雾港来信.txt');

const H = {};
for (const m of [planStage, writeStage]) m.register({ register: (t, fn) => { H[t] = fn; } });
const D = {};
devsim.register({ register: (t, fn) => { D[t] = fn; } });
const mockAI = (opts) => runAI({ ...opts, settings: { engine: 'mock' } });

async function run(store, pid, type, params = {}, { engine = 'mock', ai = mockAI } = {}) {
  const job = { id: store.newId('j'), pid, type, params };
  const rec = { progress: [], calls: [] };
  const tools = {
    store, signal: new AbortController().signal, log: () => {}, settings: { engine },
    runAI: async (opts) => { rec.calls.push(opts); return ai(opts, rec.calls.length); },
    progress(done, total, note) { rec.progress.push(done && typeof done === 'object' ? { ...done } : { done, total, note }); },
    checkPaused: async () => {},
  };
  let result; let error = null;
  try { result = await (type === 'read' ? D.read : H[type])(job, tools); } catch (e) { error = e; }
  return { job, result, error, rec };
}
async function mkProject(prefix, { text, name = '雾港来信.txt' } = {}) {
  await fsp.mkdir(TMP_ROOT, { recursive: true });
  const TMP = await fsp.mkdtemp(path.join(TMP_ROOT, prefix));
  const store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus: new EventEmitter() });
  const buf = text ? Buffer.from(text, 'utf8') : await fsp.readFile(SAMPLE);
  const out = await importToProject(store, { buf, fileName: name });
  const pid = out.project.id;
  await run(store, pid, 'read', { scope: 'range' });
  const vis = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
  return { TMP, store, pid, vis };
}
const rmTmp = (TMP) => fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });

describe('示例小说：engine、etaSec、禁用名单、前情', () => {
  let P;
  before(async () => { P = await mkProject('F3-t-'); });
  after(() => rmTmp(P.TMP));

  test('演示模式出的每一集大纲记 engine: mock；重出一集的结果和这一集也带 engine', async () => {
    const { store, pid, vis } = P;
    const r = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 4, mode: 'new', episodeSec: 120 });
    assert.equal(r.error, null);
    const p = await store.getPlan(pid);
    assert.ok(p.episodes.length && p.episodes.every((e) => e.engine === 'mock'), JSON.stringify(p.episodes.map((e) => e.engine)));
    // 12-14 起真的那条路交给软件的 AI 任务：记下这一轮实际交给的那个（hand 回的 engine，比如 codex）
    const viaCodex = async (o) => ({ ...(await mockAI(o)), engine: 'codex' });
    const one = await run(store, pid, 'planOne', { episodeId: p.episodes[1].id, instruction: '' }, { engine: '', ai: viaCodex });
    assert.equal(one.error, null);
    assert.equal(one.result.engine, 'codex');
    assert.equal((await store.getPlan(pid)).episodes[1].engine, 'codex');
  });

  test('写剧本：aiRef.engine 记下引擎；进度报 etaSec =（还没写的集数）×（平均秒数，还没写完一集按 40 秒）', async () => {
    const { store, pid } = P;
    const ids = (await store.getPlan(pid)).episodes.slice(0, 3).map((e) => e.id);
    const r = await run(store, pid, 'write', { episodeIds: ids });
    assert.equal(r.error, null);
    for (const id of ids) assert.equal((await store.getScript(pid, id)).aiRef.engine, 'mock');
    const ps = r.rec.progress.filter((p) => p.etaSec !== undefined);
    assert.ok(ps.length >= 3);
    assert.equal(ps[0].etaSec, 3 * 40, '一集都还没写完：按 40 秒');
    assert.equal(ps.at(-1).done, 3);
    assert.equal(ps.at(-1).etaSec, 0);
    assert.equal(writeStage.writeEta(2, [30, 32]), 62);
    assert.equal(writeStage.writeEta(4, []), 160);
  });

  test('禁用名单：按出场先后取离这一集最近的，给 AI 最多 40 个；校验用全部和正式名字', async () => {
    const { store, pid, vis } = P;
    await store.patchBible(pid, (d) => {
      for (let i = 0; i < 60; i++) {
        const ch = vis[Math.min(vis.length - 1, 4 + (i % 10))];
        d.characters.push({ id: `ch_f3_${i}`, name: `路过的第${i}号`, aliases: [`阿${String.fromCharCode(0x4e00 + i * 37)}${String.fromCharCode(0x4e00 + i * 53)}`], tier: '配角', firstChapter: ch.id, timeline: [], samples: [], refs: [ch.id] });
      }
    });
    const mats = await loadMaterials(store, pid);
    const ep = mats.plan.episodes[0];
    const ctx = await buildWriteContext(store, pid, ep.id, { mats });
    assert.equal(ctx.input.banned.length, BANNED_LIMIT);
    assert.ok(ctx.bannedAll.length > BANNED_LIMIT);
    assert.deepEqual(ctx.bannedAll.slice(0, BANNED_LIMIT), ctx.input.banned);
    const orderOf = (n) => mats.maps.order.get(mats.bible.characters.find((c) => c.name === n || (c.aliases || []).includes(n)).firstChapter);
    const os = ctx.input.banned.map(orderOf);
    assert.deepEqual(os, [...os].sort((a, b) => a - b), '离这一集近的在前');
    assert.ok(ctx.bannedFormal.every((n) => mats.bible.characters.some((c) => c.name === n)));
    assert.ok(writeSpec.build(ctx.input).split('\n').find((l) => l.includes('一个都不许出现')).split('、').length <= BANNED_LIMIT);
    const bi = bannedInfo(mats.bible, mats, -1, '', []);
    assert.equal(bi.list.length, Math.min(BANNED_LIMIT, bi.all.length));
  });

  test('前情：每段优先用 end，没有 end 退回摘要的最后一句（规格 19.3 第 8 条）', async () => {
    const { store, pid, vis } = P;
    const mats = await loadMaterials(store, pid);
    mats.bible = { ...mats.bible, arcs: [
      { title: '第一段', from: vis[0].id, to: vis[1].id, summary: '开头那一句。后面的事。', end: '她把信锁进了抽屉，决定去码头。' },
      { title: '第二段', from: vis[2].id, to: vis[3].id, summary: '旧数据的第一句。第二句。' },
    ] };
    const r = recapBefore(mats, mats.maps.order.get(vis[5].id));
    assert.deepEqual(r.arcs, [{ title: '第一段', line: '她把信锁进了抽屉，决定去码头。' }, { title: '第二段', line: '第二句。' }]);
  });
});

describe('指定集数比分窗少：「我替你定的几件事」只说一句；演示的示意话说总集数', () => {
  let P;
  before(async () => {
    const chs = Array.from({ length: 90 }, (_, i) => `第${i + 1}章 第${i + 1}个地方\n${'港口的雾很大，她沿着码头往前走，手里攥着一封信。'.repeat(4)}\n`).join('\n');
    P = await mkProject('F3-t-long-', { text: chs, name: '长书.txt' });
  });
  after(() => rmTmp(P.TMP));

  test('90 章要 2 集（分窗 3 个）：decided 只有程序那一句', async () => {
    const { store, pid, vis } = P;
    const r = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 2, mode: 'new', episodeSec: 120 });
    assert.equal(r.error, null, String(r.error?.message));
    const p = await store.getPlan(pid);
    assert.deepEqual(p.decided, ['每集要讲约 45 章，只能挑主线']);
  });

  test('90 章要 13 集（多个窗）：演示的示意话说总集数，合起来只一句', async () => {
    const { store, pid, vis } = P;
    const r = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 13, mode: 'new', episodeSec: 120 });
    assert.equal(r.error, null, String(r.error?.message));
    assert.ok(r.rec.calls.length >= 2);
    const p = await store.getPlan(pid);
    assert.equal(p.decided.filter((d) => /分成/.test(d)).length, 1, JSON.stringify(p.decided));
    assert.ok(p.decided.includes('按你说的一共分成 13 集。'), JSON.stringify(p.decided));
    // 只看提示词的演示答案：每个窗说的都是总集数
    const items = [{ n: 1, no: 1, title: '甲', oneLine: '甲' }, { n: 2, no: 2, title: '乙', oneLine: '乙' }];
    assert.equal(planSpec.mock({ episodeSec: 120, count: 1, totalCount: 180, items, firstEmpty: true }).decided[0], '按你说的一共分成 180 集。');
  });
});

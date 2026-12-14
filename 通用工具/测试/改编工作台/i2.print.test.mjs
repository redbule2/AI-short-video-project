// I2：章节表对不上的容差封顶一半（规格 20.2 第 1 条）
// 允许对不上的原有章数 = min( max(6, ⌈n × 20%⌉), ⌊n ÷ 2⌋ )。6 章的书最多容 3 章，2 章的容 1 章，1 章的一章都不容。
// 只用演示引擎（注入的 runAI 里转给 mock），不调真的 Claude。
process.env.MOCK_DELAY_MS = '0';

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../../改编工作台/server/lib/store.mjs';
import * as imp from '../../改编工作台/server/lib/importer.mjs';
import { runAI as engineRunAI } from '../../改编工作台/server/ai/engine.mjs';
import * as L from '../../改编工作台/server/ai/readlib.mjs';
import * as readStage from '../../改编工作台/server/ai/stages/read.mjs';
import * as bibleStage from '../../改编工作台/server/ai/stages/bible.mjs';

const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const H = {};
readStage.register({ register: (t, fn) => (H[t] = fn) });
bibleStage.register({ register: (t, fn) => (H[t] = fn) });

const LIMITS = { 1: 0, 2: 1, 6: 3, 7: 3, 12: 6, 30: 6, 100: 20, 1000: 200 };

describe('printLimit：min( max(6, ⌈n×20%⌉), ⌊n÷2⌋ )', () => {
  for (const [n, k] of Object.entries(LIMITS)) test(`${n} 章容 ${k} 章`, () => assert.equal(L.printLimit(Number(n)), k));
  test('20% 向上取整：31 章容 7，35 章容 7，36 章容 8', () => {
    assert.equal(L.printLimit(31), 7);
    assert.equal(L.printLimit(35), 7);
    assert.equal(L.printLimit(36), 8);
  });
  test('0 章、乱给的数不出错', () => {
    assert.equal(L.printLimit(0), 0);
    assert.equal(L.printLimit(undefined), 0);
  });
});

describe('printTooFar：各种章数 × 几种改法，正好在边上接着读，多一章作废', () => {
  const mk = (n) => new Map(Array.from({ length: n }, (_, i) => [`c${i + 1}`, `h${i + 1}`]));
  const ways = {
    改正文: (b, i) => b.set(`c${i}`, 'x'),
    删掉: (b, i) => b.delete(`c${i}`),
    一半改一半删: (b, i) => (i % 2 ? b.set(`c${i}`, 'x') : b.delete(`c${i}`)),
  };
  for (const [n0, k] of Object.entries(LIMITS)) {
    const n = Number(n0);
    for (const [way, f] of Object.entries(ways)) {
      test(`${n} 章 · ${way}：${k} 章接着读，${k + 1} 章作废（新冒出来的 id 不算）`, () => {
        const a = mk(n);
        const b = new Map(a);
        for (let i = 1; i <= k; i++) f(b, i);
        for (let i = 0; i < n + 5; i++) b.set(`new${i}`, 'n'); // 拆出来的新 id 不算
        assert.equal(L.printTooFar(a, b), false);
        if (k + 1 <= n) {
          f(b, k + 1);
          assert.equal(L.printTooFar(a, b), true);
        }
      });
    }
    test(`${n} 章 · 整本全变：作废`, () => {
      const a = mk(n);
      const b = new Map([...a].map(([id]) => [id, 'x']));
      assert.equal(L.printTooFar(a, b), true);
    });
    test(`${n} 章 · 一章不动：不作废`, () => assert.equal(L.printTooFar(mk(n), mk(n)), false));
  }
});

// ---------- 真跑通读 / 整理档案 ----------
function makeTools(store, { onCall, settings = { engine: 'claude', concurrency: 1 } } = {}) {
  let n = 0;
  return {
    store,
    signal: new AbortController().signal,
    settings,
    log: () => {},
    runAI: async (o) => {
      n++;
      const r = await engineRunAI({ ...o, settings: { engine: 'mock' } });
      if (onCall) await onCall(n, o);
      return r;
    },
    progress() {},
    busy() {},
    delta() {},
    checkPaused: async () => {},
  };
}

let TMP;
let store;
before(async () => {
  TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'i2-print-'));
  store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash') });
});
after(async () => {
  await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const NAMES = ['周屿', '见夏', '阿成', '老陈'];
function book(n) {
  return Array.from({ length: n }, (_, i) => {
    const who = NAMES[i % NAMES.length];
    const p = `　　${who}在码头等到天黑，雨下了一整夜，石阶被冲得发亮。第${i + 1}个晚上，船还是没有来。\n`;
    return `第${i + 1}章 第${i + 1}个晚上\n${p.repeat(12)}`;
  }).join('');
}
const project = async (n, name) => (await imp.importToProject(store, { buf: Buffer.from(book(n), 'utf8'), fileName: name })).project.id;
const chapters = async (pid) => (await store.getChapters(pid)).chapters;
// 整本重切：自定的切法只认「第1章」，整本书并成一章（原有的 6 章全对不上）
const resplitAll = (pid) => imp.resplit(store, pid, { rule: 'custom', pattern: '第1章', force: true });
const hashAll = async (pid) => {
  const d = await store.getChapters(pid);
  for (const c of d.chapters) c.hash = 'ffff' + String(c.hash).slice(4);
  await store.saveChapters(pid, d, { expectRev: d.rev });
};

describe('6 章的小书', () => {
  test('通读中整本重切：作废，话是原来那句作废的话，一张卡不写，档案不动', async () => {
    const pid = await project(6, '六章重切.txt');
    assert.equal((await chapters(pid)).length, 6);
    const tools = makeTools(store, { onCall: async (n) => n === 1 && (await resplitAll(pid)) });
    await assert.rejects(H.read({ id: 'r1', pid, params: { scope: 'first', count: 100 } }, tools), (e) => e.message === readStage.READ_VOID_MESSAGE && e.voided === true);
    assert.equal((await store.listCards(pid)).length, 0);
    assert.equal((await store.getBible(pid)).rev || 0, 0);
  });
  test('通读中每章正文 hash 都变：作废（不再报「这几章都没读出来」）', async () => {
    const pid = await project(6, '六章换hash.txt');
    const tools = makeTools(store, { onCall: async (n) => n === 1 && (await hashAll(pid)) });
    await assert.rejects(H.read({ id: 'r2', pid, params: { scope: 'first', count: 100 } }, tools), (e) => e.message === readStage.READ_VOID_MESSAGE);
    assert.equal((await store.listCards(pid)).length, 0);
  });
  test('单独整理档案时每章 hash 都变：报「这次整理不算」，档案不动', async () => {
    const pid = await project(6, '六章档案.txt');
    await H.read({ id: 'r3', pid, params: { scope: 'first', count: 100 } }, makeTools(store));
    const b0 = JSON.stringify(await store.getBible(pid));
    const tools = makeTools(store, { onCall: async (n) => n === 1 && (await hashAll(pid)) });
    await assert.rejects(H.bible({ id: 'b3', pid, params: {} }, tools), (e) => (e.userMessage || e.message) === bibleStage.BIBLE_VOID_MESSAGE);
    assert.equal(JSON.stringify(await store.getBible(pid)), b0, '档案一个字没动');
  });
  test('6 章里并掉一章（2 章对不上，≤3）：照常读完，档案写上', async () => {
    const pid = await project(6, '六章并一.txt');
    const ch0 = await chapters(pid);
    const tools = makeTools(store, { onCall: async (n) => n === 1 && (await imp.mergePrev(store, pid, ch0[5].id)) });
    const r = await H.read({ id: 'r4', pid, params: { scope: 'first', count: 100 } }, tools);
    assert.equal(r.read, 4, '没动的 4 章读了，并掉的两章不写卡');
    assert.equal((await store.listCards(pid)).length, 4);
    assert.ok(((await store.getBible(pid)).rev || 0) > 0, '档案写上了');
  });
});

describe('2 章、1 章的书', () => {
  test('2 章的书两章都变：作废', async () => {
    const pid = await project(2, '两章.txt');
    const tools = makeTools(store, { onCall: async (n) => n === 1 && (await hashAll(pid)) });
    await assert.rejects(H.read({ id: 'r5', pid, params: { scope: 'first', count: 100 } }, tools), (e) => e.message === readStage.READ_VOID_MESSAGE);
  });
  test('1 章的书那一章变了：作废', async () => {
    const pid = await project(1, '一章.txt');
    const tools = makeTools(store, { onCall: async (n) => n === 1 && (await hashAll(pid)) });
    await assert.rejects(H.read({ id: 'r6', pid, params: { scope: 'first', count: 100 } }, tools), (e) => e.message === readStage.READ_VOID_MESSAGE);
  });
});

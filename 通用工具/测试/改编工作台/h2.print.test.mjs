// H2：章节表指纹的容差按原有的章算（规格 19.2 第 1 条）
// 开工时那张表里的章，现在找不到的 + 正文 hash 变了的，不超过「6 个或 20%（取大的）」就接着读（这几章不写卡）；
// 超过才作废。新冒出来的 id 不算。只用测试用的假引擎（注入的 runAI 里转给 mock），不叫任何真的 AI。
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

// 12-14 起同时读几个照 tools.caps（「AI 用」那一档）：这里一轮只交一份，一个一个读（settings {} = 交给 AI 的那条路，卡记 ai）
const ONE = { read: 1, readChars: Infinity, write: 1, other: 1 };
function makeTools(store, { onCall, settings = {}, caps = ONE } = {}) {
  let n = 0;
  return {
    store,
    signal: new AbortController().signal,
    settings,
    caps,
    log: () => {},
    runAI: async (o) => {
      n++;
      const r = await engineRunAI({ ...o, settings: { engine: 'mock' } });
      if (onCall) await onCall(n, o);
      return r;
    },
    progress() {},
    busy() {},
    checkPaused: async () => {},
  };
}

let TMP;
let store;
before(async () => {
  TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'h2-print-'));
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
    return `第${i + 1}章 第${i + 1}个晚上\n${p.repeat(40)}`;
  }).join('');
}
async function project(n, name) {
  const out = await imp.importToProject(store, { buf: Buffer.from(book(n), 'utf8'), fileName: name });
  return out.project.id;
}
const chapters = async (pid) => (await store.getChapters(pid)).chapters;
const cardIds = async (pid) => new Set((await store.listCards(pid)).map((c) => c.chapterId));

describe('printTooFar：按原有的章数，新冒出来的 id 不算', () => {
  const mk = (n) => new Map(Array.from({ length: n }, (_, i) => [`c${i + 1}`, `h${i + 1}`]));
  test('40 章：对不上的原有章 ≤ 8（20%）接着读，9 个作废', () => {
    const a = mk(40);
    const b = new Map(a);
    for (let i = 1; i <= 8; i++) b.set(`c${i}`, 'x');
    for (let i = 50; i < 90; i++) b.set(`c${i}`, 'new'); // 新冒出来的 40 个不算
    assert.equal(L.printTooFar(a, b), false);
    b.delete('c9');
    assert.equal(L.printTooFar(a, b), true);
  });
  // 规格 20.2 第 1 条改了：封顶一半。10 章原来容 6 章，现在容 5 章（I2 改）
  test('10 章：封顶一半——5 个接着读，6 个作废', () => {
    const a = mk(10);
    const b = new Map(a);
    for (let i = 1; i <= 5; i++) b.delete(`c${i}`);
    assert.equal(L.printTooFar(a, b), false);
    b.set('c6', 'x');
    assert.equal(L.printTooFar(a, b), true);
  });
  test('printDiff 只数原有的章', () => {
    const a = mk(3);
    const b = new Map([['c1', 'h1'], ['c2', 'x'], ['c9', 'h9']]);
    const d = L.printDiff(a, b);
    assert.equal(d.count, 2);
    assert.deepEqual([...d.ids].sort(), ['c2', 'c3']);
  });
});

describe('通读中编剧动了章节表', () => {
  test('并一章 + 拆一章（G1 print.mjs 的做法）：照常读完，那几章没卡，别的章都有，档案照旧', async () => {
    const pid = await project(40, '并一拆一.txt');
    const ch0 = await chapters(pid);
    const tools = makeTools(store, {
      onCall: async (n) => {
        if (n !== 1) return;
        await imp.mergePrev(store, pid, ch0[35].id); // 第 36 章并进第 35 章
        await imp.splitChapter(store, pid, ch0[30].id, { offset: 300 }); // 拆开第 31 章
      },
    });
    const r = await H.read({ id: 'j1', pid, params: { scope: 'first', count: 100 } }, tools);
    const have = await cardIds(pid);
    const touched = new Set([ch0[34].id, ch0[35].id, ch0[30].id]);
    for (const c of ch0) assert.equal(have.has(c.id), !touched.has(c.id), `${c.no}（${c.id}）`);
    assert.equal(r.read, 37);
    const now = new Map((await chapters(pid)).map((c) => [c.id, c]));
    for (const c of await store.listCards(pid)) assert.equal(now.get(c.chapterId)?.hash, c.hash, '写了的卡都对得上');
    assert.ok((await store.getBible(pid)).characters.length > 0, '档案整理了');
  });

  test('连着并 3 对：不作废', async () => {
    const pid = await project(40, '并三对.txt');
    const ch0 = await chapters(pid);
    const tools = makeTools(store, {
      onCall: async (n) => {
        if (n !== 1) return;
        for (const k of [21, 23, 25]) await imp.mergePrev(store, pid, ch0[k].id);
      },
    });
    const r = await H.read({ id: 'j2', pid, params: { scope: 'first', count: 100 } }, tools);
    assert.equal(r.read, 34);
    assert.ok((await store.getBible(pid)).characters.length > 0);
  });

  test('并的太多（40 章里 5 对 = 10 章对不上，超过 8）：作废，一张卡不写，档案不动', async () => {
    const pid = await project(40, '并五对.txt');
    const ch0 = await chapters(pid);
    const tools = makeTools(store, {
      onCall: async (n) => {
        if (n !== 1) return;
        for (const k of [21, 23, 25, 27, 29]) await imp.mergePrev(store, pid, ch0[k].id);
      },
    });
    await assert.rejects(H.read({ id: 'j3', pid, params: { scope: 'first', count: 100 } }, tools), (e) => e.message === readStage.READ_VOID_MESSAGE);
    assert.equal((await store.listCards(pid)).length, 0);
    assert.equal((await store.getBible(pid)).rev || 0, 0);
  });

  test('真的换了切法（G1 print2：每章正文 hash 都变）：作废、一张卡不写、档案不动', async () => {
    const pid = await project(24, '换切法.txt');
    const tools = makeTools(store, {
      onCall: async (n) => {
        if (n !== 1) return;
        const d = await store.getChapters(pid);
        for (const c of d.chapters) c.hash = 'ffff' + String(c.hash).slice(4);
        await store.saveChapters(pid, d, { expectRev: d.rev });
      },
    });
    await assert.rejects(H.read({ id: 'j4', pid, params: { scope: 'first', count: 100 } }, tools), (e) => e.message === readStage.READ_VOID_MESSAGE);
    assert.equal((await store.listCards(pid)).length, 0);
    assert.equal((await store.getBible(pid)).rev || 0, 0);
  });
});

describe('单独整理档案时编剧动了章节表', () => {
  async function readAll(n, name) {
    const pid = await project(n, name);
    await H.read({ id: 'r0', pid, params: { scope: 'first', count: 100 } }, makeTools(store));
    return pid;
  }

  test('并一章 + 拆一章：照常整理完，档案写上', async () => {
    const pid = await readAll(40, '档案并一拆一.txt');
    const ch0 = await chapters(pid);
    const rev0 = (await store.getBible(pid)).rev;
    const tools = makeTools(store, {
      onCall: async (n) => {
        if (n !== 1) return;
        await imp.mergePrev(store, pid, ch0[35].id);
        await imp.splitChapter(store, pid, ch0[30].id, { offset: 300 });
      },
    });
    await H.bible({ id: 'b1', pid, params: {} }, tools);
    assert.ok((await store.getBible(pid)).rev > rev0, '档案写上了');
  });

  test('真的换了切法（G1 print2 的 C、print3）：报「这次整理不算」，档案不动', async () => {
    const pid = await readAll(24, '档案换切法.txt');
    const b0 = JSON.stringify(await store.getBible(pid));
    const tools = makeTools(store, {
      onCall: async (n) => {
        if (n !== 1) return;
        const d = await store.getChapters(pid);
        for (const c of d.chapters) c.hash = 'ffff' + String(c.hash).slice(4);
        await store.saveChapters(pid, d, { expectRev: d.rev });
      },
    });
    await assert.rejects(H.bible({ id: 'b2', pid, params: {} }, tools), (e) => (e.userMessage || e.message) === bibleStage.BIBLE_VOID_MESSAGE);
    assert.equal(JSON.stringify(await store.getBible(pid)), b0, '档案一个字没动');
  });
});

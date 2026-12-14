// F2：通读、整理档案这一块的第二轮修补
// - 通读多一条停下的规矩：失败的单元满 5 个、并且不比成功的少，也停（规格 18.2 第 4 条）
// - 估时照字数算；/api/estimate 和任务里的 etaSec 用同一套（18.2 第 6 条）
// - 动手写盘前核对章节表（18.2 第 7 条）
// - stripMeta 收窄、人物各项和时间线不过它（18.5 第 2 条）
// - 人物卡不剧透的提示词（18.5 第 6 条）；分段大纲多存 end（18.5 第 7 条）
// 只用测试用的假引擎和注入的假 runAI，不叫任何真的 AI。
// 12-14 起同时读几个照「AI 用」那一档（tools.caps，ai/hand.mjs 的 CAPS），不再看设置里的 concurrency：要一个一个读的用 ONE。
process.env.MOCK_DELAY_MS = '0';

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../../改编工作台/server/lib/store.mjs';
import { importToProject } from '../../改编工作台/server/lib/importer.mjs';
import { runAI as engineRunAI, EngineError } from '../../改编工作台/server/ai/engine.mjs';
import * as L from '../../改编工作台/server/ai/readlib.mjs';
import * as readStage from '../../改编工作台/server/ai/stages/read.mjs';
import * as bibleStage from '../../改编工作台/server/ai/stages/bible.mjs';
import { CAPS } from '../../改编工作台/server/ai/hand.mjs';

const ONE = { read: 1, readChars: Infinity, write: 1, other: 1 }; // 一轮只交一份：一个一个读
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const SAMPLE = path.join(APP, 'samples', '雾港来信.txt');

const H = {};
readStage.register({ register: (t, fn) => (H[t] = fn) });
bibleStage.register({ register: (t, fn) => (H[t] = fn) });

// settings 只看 engine：mock = 测试用的假引擎（卡记 mock），别的（{}）= 交给 AI 的那条路（卡记 ai）
export function makeTools(store, { runAI, settings = { engine: 'mock' }, caps, checkPaused } = {}) {
  const rec = { progress: [], calls: [] };
  const tools = {
    store,
    signal: new AbortController().signal,
    settings,
    caps,
    log: () => {},
    runAI: async (o) => {
      rec.calls.push({ spec: o.spec.name, input: o.input });
      if (runAI) return runAI(o);
      return engineRunAI({ ...o, settings });
    },
    progress(done, total, note) { rec.progress.push(done && typeof done === 'object' ? { ...done } : { done, total, note }); },
    busy() {},
    checkPaused: checkPaused || (async () => {}),
  };
  return { tools, rec };
}
const cardCalls = (rec) => rec.calls.filter((c) => c.spec === 'card');

let TMP;
let store;
before(async () => {
  TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'f2-read-'));
  store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash') });
});
after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

async function project(text, name) {
  const out = await importToProject(store, { buf: Buffer.from(text, 'utf8'), fileName: name });
  return out.project.id;
}
// 一本 n 章、每章 per 字的书（per > 8000：每章自成一个单元）
function bigBook(n, per) {
  const para = '　　雨下了一整夜，山路上的石阶被冲得发亮，挑夫踩着积水一步一步往上走。\n';
  const k = Math.ceil(per / 36);
  return Array.from({ length: n }, (_, i) => `第${i + 1}章 第${i + 1}段路\n${para.repeat(k)}`).join('');
}

// ======================================================================
describe('通读：失败的单元满 5 个、并且不比成功的少，也停（规格 18.2 第 4 条）', () => {
  test('隔一个坏一个（从不连着 3 个）：坏满 5 个时停下，报人话，结果如实写', async () => {
    const pid = await project(bigBook(20, 9000), '隔一个坏一个.txt');
    let unit = 0;
    const { tools, rec } = makeTools(store, {
      settings: {}, caps: ONE,
      runAI: async (o) => {
        // 第几个单元：每个单元格式不对只调 1 次
        unit++;
        if (unit % 2 === 0) throw new EngineError('failed', 'AI 这次没答上来，再试一次', { validation: true });
        return engineRunAI({ ...o, settings: { engine: 'mock' } });
      },
    });
    await assert.rejects(H.read({ id: 'j1', pid, params: { scope: 'first', count: 100 } }, tools), (e) => {
      assert.equal(e.message, readStage.MANY_FAIL_MESSAGE);
      assert.equal(e.result.failed.length, 5);
      assert.equal(e.result.read, 5);
      return true;
    });
    assert.equal(cardCalls(rec).length, 10, '读到第 10 个单元就停，不把 20 个都试完');
  });

  test('坏的比好的少：照旧读完', async () => {
    const pid = await project(bigBook(18, 9000), '坏得少.txt');
    let unit = 0;
    const { tools } = makeTools(store, {
      settings: {}, caps: ONE,
      runAI: async (o) => {
        unit++;
        if (unit % 3 === 0) throw new EngineError('failed', 'x', { validation: true });
        return engineRunAI({ ...o, settings: { engine: 'mock' } });
      },
    });
    const r = await H.read({ id: 'j2', pid, params: { scope: 'first', count: 100 } }, tools);
    assert.equal(r.failed.length, 6);
    assert.equal(r.read, 12);
  });
});

// ======================================================================
describe('估时照字数算（规格 18.2 第 6 条）', () => {
  test('每次调用 25 秒 + 每千字 18 秒，最多 150 秒；整理档案 min(原来的算法, 20 + 每章 3 秒)', () => {
    assert.equal(L.readCallSec(0), 25);
    assert.equal(L.readCallSec(1000), 43);
    assert.ok(Math.abs(L.readCallSec(5300) - 120.4) < 1e-9);
    assert.equal(L.readCallSec(20000), 150);
    assert.equal(L.bibleEstimateSec(3), 29);
    assert.equal(L.bibleEstimateSec(17), 71);
    assert.equal(L.bibleEstimateSec(1000), L.bibleSeconds(L.bibleCallPlan(1000), { conc: 4 }), '大书用原来的算法');
    assert.equal(L.poolSeconds([10, 10, 30, 10, 10], { conc: 2, serial: 1 }), 10 + 30, '谁先空下来谁接');
  });

  test('设计师真跑的三本书：估的和量到的差不多（原来 3 章估 5 分钟）', () => {
    const book = (n, chars) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, no: i + 1, chars: Math.round(chars / n) }));
    const small = L.estimateRead(book(3, 650), { conc: 4 });
    assert.ok(small.readSec >= 25 && small.readSec <= 45, `3 章 650 字读 ${small.readSec} 秒（量到 30）`);
    assert.ok(small.bibleSec >= 15 && small.bibleSec <= 35, `档案 ${small.bibleSec} 秒（量到 20）`);
    assert.equal(L.durationText(small.sec), '大约 1 分钟');
    const mid = L.estimateRead(book(10, 5300), { conc: 4 });
    assert.ok(mid.readSec >= 80 && mid.readSec <= 130, `10 章 5300 字读 ${mid.readSec} 秒（量到 95）`);
    assert.ok(mid.bibleSec >= 35 && mid.bibleSec <= 55, `档案 ${mid.bibleSec} 秒（量到 45）`);
  });

  test('/api/estimate 和通读任务第一句的 etaSec 是同一个数（同一个「AI 用」）', async () => {
    const { estimate } = await import('../../改编工作台/server/api/jobs.mjs');
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    const ctx = { store, settings: { get: async () => ({}) } };
    // 页面带着「AI 用」问估时（这里是 Codex 那一档：一轮读 4 个），任务照同一档跑
    const e = await estimate(ctx, { pid, type: 'read', scope: 'first', count: '100', 渠道: 'codex' });
    const { tools, rec } = makeTools(store, { settings: {}, caps: CAPS.codex, runAI: (o) => engineRunAI({ ...o, settings: { engine: 'mock' } }) });
    await H.read({ id: 'je', pid, params: { scope: 'first', count: 100 } }, tools);
    assert.ok(Math.abs(rec.progress[0].etaSec - e.sec) <= 1, `任务 ${rec.progress[0].etaSec} / 估算 ${e.sec}`);
    // 12-14 起头一轮 3 个单元一起读（不再先单读一个），示例书照 Codex 那一档约 3 分钟（原来一个一个起头时说 5 分钟）
    assert.equal(e.note, `分 ${e.rounds} 轮交给 AI，${L.durationText(e.sec)}`);
    assert.ok(e.rounds >= 3 && e.sec >= 120 && e.sec <= 300, `${e.rounds} 轮、${e.sec} 秒`);
    const b = await estimate(ctx, { pid, type: 'bible', 渠道: 'codex' });
    assert.equal(b.sec, 20 + 3 * 17);
    // 单独的整理档案任务：第一句的 etaSec 也照这个（每步按摊下来的秒数）
    const t2 = makeTools(store, { settings: {}, caps: CAPS.codex, runAI: (o) => engineRunAI({ ...o, settings: { engine: 'mock' } }) });
    await H.bible({ id: 'jb', pid, params: {} }, t2.tools);
    assert.ok(t2.rec.progress[0].etaSec <= 20 + 3 * 17 + 1, `整理档案第一句 ${t2.rec.progress[0].etaSec} 秒`);
  });
});

// ======================================================================
describe('动手写盘前核对章节表（规格 18.2 第 7 条）', () => {
  const sampleText = () => fsp.readFile(SAMPLE, 'utf8');
  async function importerFns() {
    return import('../../改编工作台/server/lib/importer.mjs');
  }
  const mockRun = (o) => engineRunAI({ ...o, settings: { engine: 'mock' } });

  test('通读到一半换了切法：作废，报「章节换过切法了，这次通读作废。重新点通读。」；不写卡、档案不动', async () => {
    const imp = await importerFns();
    const pid = await project(await sampleText(), '雾港来信.txt');
    const ch0 = (await store.getChapters(pid)).chapters;
    let n = 0;
    const { tools } = makeTools(store, {
      settings: {}, caps: ONE,
      runAI: async (o) => {
        n++;
        const r = await mockRun(o);
        // 第一个单元读完、还没写盘时：编剧换了一种切法
        if (n === 1) await imp.resplit(store, pid, { rule: 'strict', force: true });
        return r;
      },
    });
    await assert.rejects(H.read({ id: 'jv', pid, params: { scope: 'first', count: 100 } }, tools), (e) => {
      assert.equal(e.message, readStage.READ_VOID_MESSAGE);
      return true;
    });
    const ch1 = (await store.getChapters(pid)).chapters;
    assert.notEqual(ch1.length, ch0.length, '确实换了切法');
    const byId = new Map(ch1.map((c) => [c.id, c]));
    const cards = await store.listCards(pid);
    assert.ok(cards.every((c) => byId.get(c.chapterId)?.hash === c.hash), '盘上没有一张和现在章节表对不上的卡');
    assert.equal(cards.length, 0, '一张卡都不写');
    const b = await store.getBible(pid);
    assert.equal(b.rev || 0, 0, '档案不动');
    assert.equal((b.arcs || []).length, 0);
  });

  test('读完、正在整理档案时换了切法：档案不动，报通读作废', async () => {
    const imp = await importerFns();
    const pid = await project(await sampleText(), '雾港来信.txt');
    let done = false;
    const { tools } = makeTools(store, {
      settings: {}, caps: CAPS.codex,
      runAI: async (o) => {
        const r = await mockRun(o);
        if (o.spec.name === 'book' && !done) {
          done = true;
          await imp.resplit(store, pid, { rule: 'strict', force: true });
        }
        return r;
      },
    });
    await assert.rejects(H.read({ id: 'jv2', pid, params: { scope: 'first', count: 100 } }, tools), (e) => e.message === readStage.READ_VOID_MESSAGE);
    const b = await store.getBible(pid);
    assert.equal((b.characters || []).length, 0, '档案没写进去');
  });

  test('单独整理档案时换了切法：报「这次整理不算」，档案不动', async () => {
    const imp = await importerFns();
    const pid = await project(await sampleText(), '雾港来信.txt');
    await H.read({ id: 'r0', pid, params: { scope: 'first', count: 100 } }, makeTools(store).tools);
    const rev0 = (await store.getBible(pid)).rev;
    let done = false;
    const { tools } = makeTools(store, {
      runAI: async (o) => {
        const r = await mockRun(o);
        if (!done) {
          done = true;
          await imp.resplit(store, pid, { rule: 'strict', force: true });
        }
        return r;
      },
    });
    await assert.rejects(H.bible({ id: 'jb', pid, params: {} }, tools), (e) => e.message === bibleStage.BIBLE_VOID_MESSAGE || e.userMessage === bibleStage.BIBLE_VOID_MESSAGE);
    const b = await store.getBible(pid);
    // resplit 把档案送进了回收站：盘上没有档案，也没有被这次整理写回来
    assert.ok(!b.rev || b.rev === rev0 || (b.characters || []).length === 0);
  });

  test('编剧只并了一章：那两章的卡不写，别的照旧，任务做完', async () => {
    const imp = await importerFns();
    const pid = await project(await sampleText(), '雾港来信.txt');
    const ch0 = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
    const target = ch0[3]; // 第 4 章并进第 3 章（都在第一个单元里）
    let n = 0;
    const { tools } = makeTools(store, {
      settings: {}, caps: ONE,
      runAI: async (o) => {
        n++;
        const r = await mockRun(o);
        if (n === 1) await imp.mergePrev(store, pid, target.id);
        return r;
      },
    });
    const r = await H.read({ id: 'jm', pid, params: { scope: 'first', count: 100 } }, tools);
    const ch1 = new Map((await store.getChapters(pid)).chapters.map((c) => [c.id, c]));
    const cards = await store.listCards(pid);
    assert.ok(!cards.some((c) => c.chapterId === target.id), '并掉的那章不写卡');
    assert.ok(!cards.some((c) => c.chapterId === ch0[2].id), '并进去的那章（正文变了）不写卡');
    assert.ok(cards.every((c) => ch1.get(c.chapterId)?.hash === c.hash), '写了的卡都对得上');
    assert.equal(cards.length, ch0.length - 2);
    assert.equal(r.read, ch0.length - 2);
    assert.ok((await store.getBible(pid)).characters.length > 0, '档案照旧整理');
  });
});

// ======================================================================
describe('stripMeta 收窄，人物各项和时间线不过它（规格 18.5 第 2 条）', () => {
  test('正经内容原样留着；真正的说明句切掉；切完是空的保留原文', () => {
    for (const t of ['建材市场的老板，专卖装修材料', '图书馆古籍部的资料员', '想把父亲的研究资料找回来', '爱翻旧报纸查资料，嘴硬心软', '资料室那场戏压成一个镜头']) {
      assert.equal(L.stripMeta(t), t);
    }
    const syn = '周屿在码头等了一夜。第二天他把信交给了见夏。……他带着那份资料离开了小城。';
    assert.equal(L.stripMeta(syn), syn, '梗概最后一句（结局）留着');
    assert.equal(L.stripMeta(syn + '（以上根据提供的材料整理。）'), syn);
    assert.equal(L.stripMeta(syn + '材料到此为止。'), syn);
    // 规格 19.2 第 2 条：「说明：」这一行要提到材料、章节、提供这些才切
    assert.equal(L.stripMeta(syn + '\n说明：后面的章节还没有提供。'), syn);
    assert.equal(L.stripMeta(syn + '\n说明：后面的章还没有读。'), syn + '\n说明：后面的章还没有读。');
    assert.equal(L.stripMeta(syn + '注：结局部分材料不足。'), syn);
    assert.equal(L.stripMeta('他在雾里走了很久。上述内容依据前九章整理。'), '他在雾里走了很久。');
    assert.equal(L.stripMeta('他在雾里走了很久。（他后来翻过那本资料）'), '他在雾里走了很久。（他后来翻过那本资料）', '括号里的故事不切');
    assert.equal(L.stripMeta('材料到此为止。'), '材料到此为止。', '切完是空的保留原文');
    assert.equal(L.stripMeta('（以上根据提供的材料整理。）'), '（以上根据提供的材料整理。）');
  });

  test('整理档案：人物的身份、想要、性格、时间线原样存；分段、梗概末尾的说明句切掉', async () => {
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    await H.read({ id: 'rs', pid, params: { scope: 'first', count: 100 } }, makeTools(store).tools);
    const b0 = await store.getBible(pid);
    b0.characters = []; b0.arcs = []; b0.synopsis = ''; b0.edited = { logline: false, synopsis: false };
    await store.saveBible(pid, b0, { expectRev: b0.rev });
    const { tools } = makeTools(store, {
      runAI: async (o) => {
        const r = await engineRunAI({ ...o, settings: { engine: 'mock' } });
        if (o.spec.name === 'people') {
          r.json.people = r.json.people.map((p, i) => ({
            ...p,
            identity: i === 0 ? '图书馆古籍部的资料员' : '建材市场的老板，专卖装修材料',
            want: '想把父亲的研究资料找回来',
            timeline: p.timeline.map((t) => ({ ...t, what: '把偷来的施工材料藏进地窖' })),
          }));
        }
        if (o.spec.name === 'book') r.json = { logline: '一个人回到海边小镇。', synopsis: '他带着那份资料离开了小城。（以上根据提供的材料整理。）' };
        if (o.spec.name === 'arcs') r.json = { arcs: r.json.arcs.map((a) => ({ ...a, summary: '雾里来了信。材料到此为止。' })) };
        return r;
      },
    });
    await H.bible({ id: 'bs', pid, params: {} }, tools);
    const b = await store.getBible(pid);
    const withBio = b.characters.filter((c) => c.identity);
    assert.ok(withBio.length >= 2);
    assert.ok(withBio.some((c) => c.identity === '图书馆古籍部的资料员'));
    assert.ok(withBio.some((c) => c.identity === '建材市场的老板，专卖装修材料'));
    assert.ok(withBio.every((c) => c.want === '想把父亲的研究资料找回来'));
    assert.ok(withBio.some((c) => c.timeline.some((t) => t.what === '把偷来的施工材料藏进地窖')));
    assert.equal(b.synopsis, '他带着那份资料离开了小城。');
    assert.ok(b.arcs.every((a) => a.summary === '雾里来了信。'));
  });
});

// ======================================================================
describe('人物卡不剧透（18.5 第 6 条）、分段大纲多存 end（18.5 第 7 条）、演示引擎跟着走', () => {
  test('people 提示词：身份、性格、说话方式只写一出场看得出来的，后面才揭开的写进时间线并标章；例子不出自示例小说', async () => {
    const people = (await import('../../改编工作台/server/ai/prompts/people.mjs')).default;
    const sys = people.system;
    assert.match(sys, /不剧透/);
    assert.match(sys, /一出场/);
    assert.match(sys, /后面才揭开/);
    assert.match(sys, /写进 timeline/);
    const sample = await fsp.readFile(SAMPLE, 'utf8');
    const quoted = [...sys.matchAll(/「([^」]{2,})」/g)].map((m) => m[1]);
    assert.ok(quoted.length >= 2);
    for (const q of quoted) {
      for (const w of q.split(/[，、。；\s]+/).filter((x) => x.length >= 2)) assert.ok(!sample.includes(w), `例子里的「${w}」出自示例小说`);
    }
    for (const w of ['材料', '资料', '编号']) assert.ok(!sys.includes(w), `提示词里出现了「${w}」`);
  });

  test('arcs：要 end，schema 里有、但不是必填；缺 end 的回答校验照样过；演示输出带 end', async () => {
    const arcs = (await import('../../改编工作台/server/ai/prompts/arcs.mjs')).default;
    assert.match(arcs.system, /end：这一段结束时的局面/);
    const item = arcs.schema.properties.arcs.items;
    assert.ok(item.properties.end);
    assert.ok(!item.required.includes('end'));
    const input = { segments: [{ idx: 1, label: '', chapters: [{ k: 1, title: '甲', oneLine: '他上了船', summary: '', hook: '船往哪开' }, { k: 2, title: '乙', oneLine: '船到了岛上', summary: '', hook: '' }] }] };
    assert.deepEqual(arcs.validate({ arcs: [{ idx: 1, title: 't', summary: 's', conflict: 'c' }] }, input), []);
    const m = arcs.mock(input);
    assert.equal(m.arcs[0].end, '船到了岛上');
    assert.deepEqual(arcs.validate(m, input), []);
  });

  test('整理档案：AI 给了 end 就存（切掉说明句）；没给就留空，这一段照旧用 AI 写的；演示模式的 end 不空', async () => {
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    await H.read({ id: 're', pid, params: { scope: 'first', count: 100 } }, makeTools(store).tools);
    const demo = await store.getBible(pid);
    assert.ok(demo.arcs.length && demo.arcs.every((a) => typeof a.end === 'string' && a.end), '演示模式整条流程带 end');
    const b0 = await store.getBible(pid);
    b0.arcs = [];
    await store.saveBible(pid, b0, { expectRev: b0.rev });
    const { tools } = makeTools(store, {
      runAI: async (o) => {
        const r = await engineRunAI({ ...o, settings: { engine: 'mock' } });
        if (o.spec.name === 'arcs') {
          r.json = { arcs: r.json.arcs.map((a, i) => (i === 0 ? { idx: a.idx, title: 'AI 标题', summary: 'AI 写的一段。', conflict: '冲突' } : { ...a, summary: 'AI 写的一段。', end: '见夏留在了岛上。材料到此为止。' })) };
        }
        return r;
      },
    });
    await H.bible({ id: 'be', pid, params: {} }, tools);
    const b = await store.getBible(pid);
    assert.equal(b.arcs[0].end, '', '没给就留空');
    assert.equal(b.arcs[0].summary, 'AI 写的一段。', '缺 end 不整段作废');
    // 再整理一次（先清掉分段）：这回每段都给 end，末尾的说明句切掉
    const b1 = await store.getBible(pid);
    b1.arcs = [];
    await store.saveBible(pid, b1, { expectRev: b1.rev });
    const t2 = makeTools(store, {
      runAI: async (o) => {
        const r = await engineRunAI({ ...o, settings: { engine: 'mock' } });
        if (o.spec.name === 'arcs') r.json = { arcs: r.json.arcs.map((a) => ({ ...a, end: '见夏留在了岛上。材料到此为止。' })) };
        return r;
      },
    });
    await H.bible({ id: 'be2', pid, params: {} }, t2.tools);
    assert.ok((await store.getBible(pid)).arcs.every((x) => x.end === '见夏留在了岛上。'));
  });
});

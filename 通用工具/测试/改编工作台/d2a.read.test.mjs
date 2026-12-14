// D2a：读书、档案、提示词这一块的修补
// - 连着读不出来就停；校验失败不叠乘重试；一章都没读成不说「读完了」；进度只数读成的章（规格 17.9 第 1 条）
// - 章节卡记 engine；演示模式读的卡换成 Claude 后算没读；cardStatus 给 GET cards 用（规格 17.9 第 3 条）
// - 估时按调用次数 × 每次多久、串行不除以并发；说明写同时在读的章的范围（规格 17.7 第 1、2 条）
// - 泛称（规格 16.2 第 1 条、17.5 第 3 条）、samples { line, from }（17.5 第 1 条）、stripMeta 和提示词用词（17.4 第 7、8 条）
// - 第二本.txt 能导入、示例小说里的东西不在提示词里
// 只用演示引擎和注入的假 runAI，不调真的 Claude。
process.env.MOCK_DELAY_MS = '0';

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../../改编工作台/server/lib/store.mjs';
import { importToProject } from '../../改编工作台/server/lib/importer.mjs';
import { runAI as engineRunAI, createRunAI, EngineError } from '../../改编工作台/server/ai/engine.mjs';
import { runMock } from '../../改编工作台/server/ai/mock.mjs';
import * as L from '../../改编工作台/server/ai/readlib.mjs';
import cardSpec from '../../改编工作台/server/ai/prompts/card.mjs';
import peopleSpec from '../../改编工作台/server/ai/prompts/people.mjs';
import arcsSpec from '../../改编工作台/server/ai/prompts/arcs.mjs';
import bookSpec from '../../改编工作台/server/ai/prompts/book.mjs';
import mergeSpec from '../../改编工作台/server/ai/prompts/merge.mjs';
import * as readStage from '../../改编工作台/server/ai/stages/read.mjs';
import * as bibleStage from '../../改编工作台/server/ai/stages/bible.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const SAMPLE = path.join(APP, 'samples', '雾港来信.txt');
const SECOND = path.join(import.meta.dirname, 'fixtures', '第二本.txt');

const H = {};
readStage.register({ register: (t, fn) => (H[t] = fn) });
bibleStage.register({ register: (t, fn) => (H[t] = fn) });

// caps：一轮最多几份（12-14 起照「AI 用」那一档，ai/hand.mjs 的 CAPS；不给 = 阶段代码自己的默认：一轮 3 个单元）
function makeTools(store, { runAI, settings = { engine: 'mock' }, caps } = {}) {
  const rec = { progress: [], calls: [], busy: 0, maxBusy: 0 };
  const tools = {
    store,
    signal: new AbortController().signal,
    settings,
    ...(caps ? { caps } : {}),
    log: () => {},
    runAI: async (o) => {
      rec.calls.push({ spec: o.spec.name, input: o.input });
      if (runAI) return runAI(o);
      return engineRunAI({ ...o, settings });
    },
    progress(done, total, note) { rec.progress.push(done && typeof done === 'object' ? { ...done } : { done, total, note }); },
    busy(d) { rec.busy += d; rec.maxBusy = Math.max(rec.maxBusy, rec.busy); },
    checkPaused: async () => {},
  };
  return { tools, rec };
}
const ONE = { read: 1, readChars: Infinity, write: 1, other: 1 }; // 一轮一份：一个接一个
const cardCalls = (rec) => rec.calls.filter((c) => c.spec === 'card');

let TMP;
let store;
before(async () => {
  TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'D2a-t-'));
  store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash') });
});
after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

async function project(file, name) {
  const out = await importToProject(store, { buf: typeof file === 'string' && !file.includes('\n') ? await fsp.readFile(file) : Buffer.from(file, 'utf8'), fileName: name || path.basename(String(file)).slice(0, 40) });
  return out.project.id;
}
// 一本 n 章、每章 per 字的书（每章自成一个单元：per > 8000 时）
function bigBook(n, per) {
  const para = '　　雨下了一整夜，山路上的石阶被冲得发亮，挑夫踩着积水一步一步往上走。\n';
  const k = Math.ceil(per / 36);
  return Array.from({ length: n }, (_, i) => `第${i + 1}章 第${i + 1}段路\n${para.repeat(k)}`).join('');
}

// ======================================================================
describe('连着读不出来就停（规格 17.9 第 1 条）', () => {
  test('一直格式不对：连着 3 个单元没读出来就停，报人话；每个单元只调 1 次（引擎里已经重试过）；结果如实写', async () => {
    const pid = await project(bigBook(24, 9000), '大书.txt');
    const { tools, rec } = makeTools(store, {
      settings: { engine: 'claude', concurrency: 1 },
      runAI: async () => { throw new EngineError('failed', 'AI 这次没答上来，再试一次', { validation: true }); },
    });
    await assert.rejects(H.read({ id: 'j1', pid, params: { scope: 'first', count: 100 } }, tools), (e) => {
      assert.equal(e.message, readStage.STOP_MESSAGE);
      assert.equal(e.result.read, 0);
      assert.equal(e.result.failed.length, 3);
      return true;
    });
    assert.equal(cardCalls(rec).length, 3, '3 个单元 × 1 次，不是 24 × 6');
    assert.ok(rec.progress.every((p) => !p.done), '进度只数读成的章：一直是 0');
    assert.ok(!rec.progress.some((p) => /读完了/.test(p.note || '')));
  });

  test('别的失败（不是格式问题）照旧重试 1 次；连着 3 段失败也停；之后「再试一次」只读没卡的章', async () => {
    const pid = await project(bigBook(10, 9000), '大书2.txt');
    let n = 0;
    const { tools, rec } = makeTools(store, {
      settings: { engine: 'claude' },
      caps: ONE,
      runAI: async (o) => {
        n++;
        // 前 2 个单元好好读，之后一直出错
        if (n <= 2) return engineRunAI({ ...o, settings: { engine: 'mock' } });
        throw new EngineError('failed', 'AI 这次没答上来，再试一次');
      },
    });
    await assert.rejects(H.read({ id: 'j2', pid, params: { scope: 'first', count: 100 } }, tools), (e) => e.message === readStage.STOP_MESSAGE && e.result.read === 2);
    assert.equal(cardCalls(rec).length, 2 + 3 * 2, '读成 2 个；失败的 3 个各试 2 次');
    assert.equal(rec.progress.at(-1).done, 2, '进度只数读成的章');
    // 再试一次：读过的不重读
    const again = makeTools(store, { settings: { engine: 'claude', concurrency: 2 }, runAI: (o) => engineRunAI({ ...o, settings: { engine: 'mock' } }) });
    const r = await H.read({ id: 'j2', pid, params: { scope: 'first', count: 100 } }, again.tools);
    assert.equal(r.read, 8);
    assert.equal(cardCalls(again.rec).length, 8);
  });

  test('一章都没读成（不到 3 段）：报错，不说「读完了」', async () => {
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    const { tools, rec } = makeTools(store, {
      settings: { engine: 'claude', concurrency: 4 },
      runAI: async () => { throw new EngineError('failed', 'AI 这次没答上来，再试一次'); },
    });
    await assert.rejects(H.read({ id: 'j3', pid, params: { scope: 'first', count: 30 } }, tools), (e) => e.message === readStage.NONE_MESSAGE && e.result.read === 0);
    assert.equal(cardCalls(rec).length, 4, '示例小说 2 个单元，各试 2 次');
    assert.equal(rec.calls.filter((c) => c.spec !== 'card').length, 0, '没读成就不整理档案');
  });

  test('引擎：校验一直不过抛出的错误带 validation 标记', async () => {
    const run = createRunAI();
    const session = { ask: async () => ({ text: '{"cards":[]}', engine: 'mock' }) };   // 假的交给 AI 那一头：一直交同一份
    const spec = { name: 'card', schema: { type: 'object' }, build: () => 'x', validate: () => ['不对'] };
    await assert.rejects(run({ spec, input: {}, session }), (e) => e.validation === true && e.code === 'failed');
  });
});

// ======================================================================
describe('章节卡记 engine；演示模式的卡换成 Claude 后算没读（规格 17.9 第 3 条）', () => {
  test('演示模式读完 → 换成 Claude（假的）再读「没读的」：全部重读；同引擎续读照旧跳过；cardStatus 报 missing 和 mockRead', async () => {
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    const ch = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
    const m = makeTools(store);
    const r1 = await H.read({ id: 'j4', pid, params: { scope: 'first', count: 100 } }, m.tools);
    assert.equal(r1.read, ch.length);
    const cards = await store.listCards(pid);
    assert.ok(cards.every((c) => c.engine === 'mock'), '卡上记着是演示模式读的');
    // 演示模式下再读：都跳过
    const m2 = makeTools(store);
    const r2 = await H.read({ id: 'j5', pid, params: { scope: 'rest' } }, m2.tools);
    assert.equal(r2.read, 0);
    assert.equal(cardCalls(m2.rec).length, 0);
    // GET cards 用的判断
    const chapters = (await store.getChapters(pid)).chapters;
    assert.deepEqual(readStage.cardStatus(chapters, cards, { engine: 'mock' }), { missing: [], mockRead: 0 });
    const st = readStage.cardStatus(chapters, cards, { settings: { engine: 'claude' } });
    assert.equal(st.missing.length, ch.length);
    assert.equal(st.mockRead, ch.length);
    // 换成真的 AI（接上本机服务时设置里没有 engine: mock；假的 runAI 用演示结果顶上）：全部重读，新卡记 ai（12-14 起不记是哪一家）
    const c = makeTools(store, { settings: { engine: 'claude' }, runAI: (o) => engineRunAI({ ...o, settings: { engine: 'mock' } }) });
    const r3 = await H.read({ id: 'j6', pid, params: { scope: 'rest' } }, c.tools);
    assert.equal(r3.read, ch.length);
    assert.ok((await store.listCards(pid)).every((k) => k.engine === 'ai'), JSON.stringify((await store.listCards(pid)).map((k) => k.engine)));
    assert.deepEqual(readStage.cardStatus(chapters, await store.listCards(pid), { settings: {} }), { missing: [], mockRead: 0 }, '设置里没有 engine（接上本机服务）：真的 AI 读的卡算读过');
    assert.deepEqual(readStage.cardStatus(chapters, await store.listCards(pid), { engine: 'claude' }), { missing: [], mockRead: 0 });
    // 旧卡没有 engine：照旧算读过（分不出来，不让编剧白花钱）
    assert.equal(readStage.isCardRead({ hash: 'h', promptVersion: cardSpec.version }, { hash: 'h' }, { engine: 'claude' }), true);
  });
});

// ======================================================================
describe('说明、进度、估时（规格 17.7 第 1、2、6 条）', () => {
  test('说明写同时在读的章的范围，每读成一章数字就动；带 etaSec；忙着的单元用 tools.busy 报', async () => {
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    // 交给真的 AI（假的 runAI 拿演示结果顶上）：估时用经验数；分档一轮读一个（ONE）：两批一轮一轮读
    const { tools, rec } = makeTools(store, { settings: { engine: 'claude' }, caps: ONE, runAI: (o) => engineRunAI({ ...o, settings: { engine: 'mock' } }) });
    await H.read({ id: 'j7', pid, params: { scope: 'first', count: 100 } }, tools);
    const notes = rec.progress.map((p) => p.note).filter(Boolean);
    assert.ok(notes.includes('正在读第 1–9 章'), notes.join(' / '));
    assert.ok(notes.some((n) => /^正在读第 \d+–17 章$/.test(n)));
    const reading = rec.progress.filter((p) => /^正在读/.test(p.note || ''));
    const dones = [...new Set(reading.map((p) => p.done))];
    assert.ok(dones.length >= 10, '每读成一章数字就动（不是一个单元跳一次）');
    assert.ok(rec.progress.every((p, i) => i === 0 || p.done >= rec.progress[i - 1].done));
    assert.ok(rec.progress.every((p) => Number.isFinite(p.etaSec) && p.etaSec >= 0), '每次都带还要多少秒');
    assert.ok(rec.progress[0].etaSec >= 2 * L.readCallSec(4300), '一轮一个：两批一轮一轮读，不除以并发（规格 18.2 第 6 条：照字数算）');
    assert.ok(rec.progress.at(-1).etaSec < rec.progress[0].etaSec / 10, '读完第一批以后改用实测的（这里几乎是 0 秒），数字跟着变');
    assert.equal(rec.maxBusy, 1, '分档一轮一个：一个一个读');
    assert.equal(rec.busy, 0);
    // 不给分档（阶段代码默认一轮 3 个）：头一轮两批一起交，估时照一轮算
    const pid3 = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    const two = makeTools(store, { settings: { engine: 'claude' }, runAI: (o) => engineRunAI({ ...o, settings: { engine: 'mock' } }) });
    await H.read({ id: 'j7b', pid: pid3, params: { scope: 'first', count: 100 } }, two.tools);
    assert.equal(two.rec.maxBusy, 2, '两批在同一轮里');
    assert.ok(two.rec.progress[0].etaSec < rec.progress[0].etaSec, `一起交的估时更短：${two.rec.progress[0].etaSec} / ${rec.progress[0].etaSec}`);
    // 演示模式：经验数按 2 秒算，不说几分钟
    const pid2 = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    const m = makeTools(store);
    await H.read({ id: 'j7m', pid: pid2, params: { scope: 'first', count: 100 } }, m.tools);
    assert.ok(m.rec.progress[0].etaSec <= 30, `演示模式估时 ${m.rec.progress[0].etaSec} 秒`);
  });

  test('估时：串行的不除以并发；照字数算（规格 18.2 第 6 条）；一百万字的书说「大约 1 小时」这一级', async () => {
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    const ch = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
    const e = L.estimateRead(ch, { conc: 4 });
    assert.equal(e.units, 2);
    assert.equal(e.cardCalls, 2);
    const [u1, u2] = L.packUnits(ch);
    assert.equal(e.readSec, L.readCallSec(u1.chars) + L.readCallSec(u2.chars), '两批读，一批接一批');
    assert.equal(e.bibleSec, 20 + 3 * 17, '整理档案：min(原来的算法, 20 + 每章 3 秒)');
    assert.equal(L.durationText(e.sec), '大约 5 分钟');
    const big = Array.from({ length: 1000 }, (_, i) => ({ id: `c${i}`, no: i + 1, chars: 1150 }));
    const eb = L.estimateRead(big, { conc: 4 });
    // 规格 18.2 第 6 条照字数算以后，一百一十五万字（每批读满 8000 字按 150 秒）约 2 小时：仍是「小时」这一级
    assert.ok(eb.sec >= 50 * 60 && eb.sec <= 150 * 60, `一百万字：${Math.round(eb.sec / 60)} 分钟`);
    assert.match(L.durationText(eb.sec), /小时/);
    assert.equal(L.poolRounds(10, { conc: 4, serial: 6 }), 6 + 1);
    assert.equal(L.durationText(30), '不到 1 分钟');
    assert.equal(L.durationText(3600), '大约 1 小时');
    assert.equal(L.durationText(5400), '大约 1 个半小时');
  });

  test('整理档案：每一步都带 etaSec，越往后越少', async () => {
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    await H.read({ id: 'j8', pid, params: { scope: 'first', count: 100 } }, makeTools(store).tools);
    const { tools, rec } = makeTools(store);
    await H.bible({ id: 'j9', pid, params: {} }, tools);
    const steps = rec.progress.filter((p) => bibleStage.STEPS.includes(p.note));
    assert.ok(steps.length >= 4 && steps.every((p) => Number.isFinite(p.etaSec)));
    const last = steps.filter((p) => p.note === bibleStage.STEPS[3]).at(-1);
    assert.ok(last.etaSec <= steps[0].etaSec);
  });
});

// ======================================================================
describe('泛称（规格 16.2 第 1 条、17.5 第 3 条）', () => {
  test('isGeneric 的名单补全了；带定语的不算', () => {
    for (const w of ['船长', '站长', '掌柜', '大夫', '老板娘', '医生', '阿婆', '老头', '师傅', '老师', '老板']) assert.equal(L.isGeneric(w), true, w);
    for (const w of ['海安号船长', '茶行掌柜', '陈阿婆', '秤砣', '苏晚禾']) assert.equal(L.isGeneric(w), false, w);
  });

  test('读卡：正式名字是泛称、原文叫法带定语 → 用带定语的当名字', () => {
    const text = '　　茶行掌柜摘下眼镜：“节哀。”掌柜又说了一句。';
    const card = L.sanitizeCard({ oneLine: '一', summary: '二', people: [{ surface: '茶行掌柜', name: '掌柜', role: '出场' }] }, { chapter: { id: 'c0001', hash: 'h' }, text, version: 'v', engine: 'claude' });
    assert.deepEqual(card.people.map((p) => p.name), ['茶行掌柜']);
    assert.equal(card.engine, 'claude');
  });

  test('汇总档案：档案里正式名字是「船长」、别名有「海安号船长」→ 换成「海安号船长」，老名字进别名；人改过名字的不动', async () => {
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    await H.read({ id: 'j10', pid, params: { scope: 'first', count: 100 } }, makeTools(store).tools);
    const ch = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
    const b0 = await store.getBible(pid);
    b0.characters.push(
      { id: 'ch_cap', name: '船长', aliases: ['海安号船长'], tier: '配角', identity: '', want: '', traits: '', voice: '', look: '', firstChapter: ch[0].id, chapterCount: 2, timeline: [], relations: [], samples: [], refs: [ch[0].id], edited: false, locked: false, mergedFrom: [] },
      { id: 'ch_doc', name: '大夫', aliases: ['卫生院的大夫'], tier: '配角', identity: '', want: '', traits: '', voice: '', look: '', firstChapter: ch[0].id, chapterCount: 2, timeline: [], relations: [], samples: [], refs: [ch[0].id], edited: { name: true }, locked: false, mergedFrom: [] },
    );
    await store.saveBible(pid, b0, { expectRev: b0.rev });
    await H.bible({ id: 'j11', pid, params: {} }, makeTools(store).tools);
    const b = await store.getBible(pid);
    const cap = b.characters.find((c) => c.id === 'ch_cap');
    assert.equal(cap.name, '海安号船长');
    assert.ok(cap.aliases.includes('船长'));
    assert.equal(b.characters.find((c) => c.id === 'ch_doc').name, '大夫', '人改过名字的不动');
  });

  test('读卡提示词：只有称呼的人写成「定语 + 称呼」，不写光秃秃的泛称', () => {
    assert.match(cardSpec.system, /定语 \+ 称呼/);
    assert.match(cardSpec.system, /不要只写光秃秃的/);
  });
});

// ======================================================================
describe('说过的话 { line, from }（规格 17.5 第 1 条）', () => {
  test('汇总档案时 samples 存成 { line, from }，from 是这句话所在的章；旧的纯字符串能补上出处', async () => {
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    await H.read({ id: 'j12', pid, params: { scope: 'first', count: 100 } }, makeTools(store).tools);
    const cards = await store.listCards(pid);
    let b = await store.getBible(pid);
    const withLines = b.characters.filter((c) => c.samples.length);
    assert.ok(withLines.length >= 1);
    for (const c of withLines) {
      for (const s of c.samples) {
        assert.equal(typeof s.line, 'string');
        const card = cards.find((k) => k.chapterId === s.from);
        assert.ok(card && card.lines.some((l) => l.line === s.line || L.clip(l.line, 40) === s.line), `出处对得上：${s.line}`);
      }
    }
    // 旧数据：纯字符串
    const one = withLines[0];
    const oldLine = one.samples[0].line;
    one.samples = [oldLine, '卡里找不到的一句'];
    await store.saveBible(pid, b, { expectRev: b.rev });
    await H.bible({ id: 'j13', pid, params: {} }, makeTools(store).tools);
    b = await store.getBible(pid);
    const again = b.characters.find((c) => c.id === one.id);
    assert.deepEqual(again.samples[0], { line: oldLine, from: one.samples[0] === oldLine ? again.samples[0].from : '' });
    assert.ok(/^c\d{4}$/.test(again.samples[0].from));
    assert.ok(again.samples.includes('卡里找不到的一句'), '找不到出处的原样留着');
  });

  test('people 提示词：timeline 每条写一章里的一次变化，ref 填那一章；不写跨很多章的「从……到……」', () => {
    assert.match(peopleSpec.system, /每条只写一章里发生的一次变化、一个决定/);
    assert.match(peopleSpec.system, /不要写跨很多章的「从……到……」/);
  });
});

// ======================================================================
describe('stripMeta 和提示词用词（规格 17.4 第 7、8 条）', () => {
  test('stripMeta：只切末尾说明性的句子', () => {
    assert.equal(L.stripMeta('晚禾回到云岙。材料到此为止。'), '晚禾回到云岙。');
    assert.equal(L.stripMeta('晚禾回到云岙。以上内容根据提供的内容整理。'), '晚禾回到云岙。');
    assert.equal(L.stripMeta('晚禾回到云岙（材料到此为止）'), '晚禾回到云岙');
    // 规格 19.2 第 2 条：光秃秃以「资料」开头的是故事，不切
    assert.equal(L.stripMeta('晚禾回到云岙（资料到此为止）'), '晚禾回到云岙（资料到此为止）');
    assert.equal(L.stripMeta('晚禾回到云岙。章节卡里没有写结局。材料就这些'), '晚禾回到云岙。');
    assert.equal(L.stripMeta('他去县城查资料。后来回来了。'), '他去县城查资料。后来回来了。', '中间的不动');
    assert.equal(L.stripMeta(''), '');
    assert.equal(L.stripMeta(null), '');
  });

  test('存故事梗概、分段大纲时用上 stripMeta', async () => {
    const pid = await project(await fsp.readFile(SAMPLE, 'utf8'), '雾港来信.txt');
    await H.read({ id: 'j14', pid, params: { scope: 'first', count: 100 } }, makeTools(store).tools);
    const { tools } = makeTools(store, {
      runAI: async (o) => {
        const r = await engineRunAI({ ...o, settings: { engine: 'mock' } });
        if (o.spec.name === 'book') r.json = { logline: '一个人回到海边小镇。', synopsis: '她修好了收音机。材料到此为止。' };
        if (o.spec.name === 'arcs') r.json = { arcs: r.json.arcs.map((a) => ({ ...a, summary: '雾里来了信。以上根据提供的内容整理。' })) };
        return r;
      },
    });
    const b0 = await store.getBible(pid);
    b0.arcs = []; b0.synopsis = ''; b0.edited = { logline: false, synopsis: false };
    await store.saveBible(pid, b0, { expectRev: b0.rev });
    await H.bible({ id: 'j15', pid, params: {} }, tools);
    const b = await store.getBible(pid);
    assert.equal(b.synopsis, '她修好了收音机。');
    assert.ok(b.arcs.length && b.arcs.every((a) => a.summary === '雾里来了信。'));
  });

  test('读书、档案的提示词里不出现「材料」「资料」「编号」，都有「只写故事里的事」的规矩', () => {
    const input = {
      card: { chapters: [{ idx: 1, title: 't', text: '正文' }], roster: '', piece: null },
      people: { people: [{ name: '甲', aliases: [], chapterCount: 3, rank: 1, others: [], materials: [{ key: '#1', text: '事件：甲做了一件事' }] }], partial: { read: 3, total: 9 } },
      arcs: { segments: [{ idx: 1, label: '', chapters: [{ k: 1, title: 't', oneLine: 'o', summary: 's', hook: 'h' }] }] },
      book: { arcs: [{ title: 't', summary: 's', conflict: 'c' }], people: [{ name: '甲', tier: '主角', identity: '', want: '' }], partial: null },
      merge: { pairs: [{ idx: 1, why: 'w', together: 0, a: { name: '甲', aliases: [], chapterCount: 2, materials: ['x'] }, b: { name: '乙', aliases: [], chapterCount: 2, materials: ['y'] } }] },
    };
    for (const spec of [cardSpec, peopleSpec, arcsSpec, bookSpec, mergeSpec]) {
      const all = spec.system + '\n' + spec.build(input[spec.name]);
      for (const w of ['材料', '资料', '编号']) assert.ok(!all.includes(w), `${spec.name} 里有「${w}」`);
      assert.match(spec.system, /只写(故事里的事|判断)/, spec.name);
      // 校验不过时追加给 AI 的话也不带这些词
      const errs = spec.validate?.({}, input[spec.name]) || [];
      for (const e of errs) for (const w of ['材料', '资料', '编号']) assert.ok(!e.includes(w), `${spec.name} 校验：${e}`);
    }
  });

  test('读卡提示词里的举例不用示例小说、也不用第二本里的东西', async () => {
    const all = cardSpec.system + cardSpec.build({ chapters: [], roster: '' });
    for (const w of ['我家老头子', '穿黄雨衣', '没有邮戳', '雾港', '周屿', '林见夏', '阿婆', '灯塔']) assert.ok(!all.includes(w), w);
    for (const w of ['晚禾', '秤砣', '云岙', '茶仓', '茶票', '宁照远', '龚婶', '掌柜', '大夫', '锁匠']) assert.ok(!all.includes(w), w);
    // 别的几份提示词也不提第二本
    for (const spec of [peopleSpec, arcsSpec, bookSpec, mergeSpec]) for (const w of ['晚禾', '秤砣', '云岙']) assert.ok(!spec.system.includes(w));
  });
});

// ======================================================================
describe('第二本.txt（规格 17.4 第 8 条）', () => {
  test('能导入：8–10 章，六千字上下，有一章不是正文；演示引擎通读 + 整理档案跑得完', async () => {
    const text = await fsp.readFile(SECOND, 'utf8');
    const n = L.len(text.replace(/\s/g, ''));
    assert.ok(n >= 5000 && n <= 7000, `字数 ${n}`);
    const pid = await project(text, '第二本.txt');
    const ch = (await store.getChapters(pid)).chapters;
    assert.ok(ch.length >= 8 && ch.length <= 10, `章数 ${ch.length}`);
    assert.equal(ch.filter((c) => c.kind === '其他').length, 1, '「作者的话」不是正文');
    for (const w of ['秤砣', '掌柜', '大夫']) assert.ok(text.includes(w));
    const r = await H.read({ id: 'j16', pid, params: { scope: 'first', count: 100 } }, makeTools(store).tools);
    assert.equal(r.failed.length, 0);
    assert.equal(r.read, ch.filter((c) => !c.hidden).length);
  });
});

// ======================================================================
describe('演示引擎的两个测试用环境变量（规格 16.1 第 8 条）', () => {
  test('MOCK_CALL_MS 每次先等一会儿；MOCK_FAIL_MARK 在要求里出现就报错', async () => {
    const spec = { name: 't', mock: () => ({ ok: 1 }) };
    process.env.MOCK_CALL_MS = '40';
    try {
      const t0 = Date.now();
      await runMock({ spec, input: {} });
      assert.ok(Date.now() - t0 >= 35);
    } finally {
      delete process.env.MOCK_CALL_MS;
    }
    process.env.MOCK_FAIL_MARK = '出错';
    try {
      await assert.rejects(runMock({ spec, input: { instruction: '这一集出错' } }), (e) => e.code === 'failed');
      await runMock({ spec, input: { text: '原文里出错不算' } });
    } finally {
      delete process.env.MOCK_FAIL_MARK;
    }
  });
});

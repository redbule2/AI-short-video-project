// S1a 整理档案（bible）：4 步进度和 result 形状；人改过/锁着的不覆盖、只追加时间线；只重写有新材料的人；
// 材料编号换成章 id；名字像的人（same 自动并、unsure 进 mergeAsks、问过的不再问）；名片和不进档案的人；
// 编剧删掉的人物不加回来（真任务和演示任务各一条）；写入时对着那一刻最新的档案合并（人刚改的不被冲掉）。
// 只用演示引擎和假的 runAI，不调真的 Claude。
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
import { runAI as engineRunAI } from '../../改编工作台/server/ai/engine.mjs';
import * as L from '../../改编工作台/server/ai/readlib.mjs';
import cardSpec from '../../改编工作台/server/ai/prompts/card.mjs';
import peopleSpec from '../../改编工作台/server/ai/prompts/people.mjs';
import mergeSpec from '../../改编工作台/server/ai/prompts/merge.mjs';
import * as readStage from '../../改编工作台/server/ai/stages/read.mjs';
import * as bibleStage from '../../改编工作台/server/ai/stages/bible.mjs';
import * as devsim from './tools/devsim.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const SAMPLE = path.join(APP, 'samples', '雾港来信.txt');

const H = {};
readStage.register({ register: (t, fn) => (H[t] = fn) });
bibleStage.register({ register: (t, fn) => (H[t] = fn) });

function makeTools(store, { runAI, settings = { engine: 'mock', concurrency: 4 } } = {}) {
  const rec = { progress: [], delta: [], calls: [] };
  const tools = {
    store,
    signal: new AbortController().signal,
    settings,
    log: () => {},
    runAI: async (o) => {
      rec.calls.push({ spec: o.spec.name, input: o.input });
      if (runAI) {
        const r = await runAI(o);
        if (r) return r;
      }
      return engineRunAI({ ...o, settings });
    },
    // progress(done, total, note) 和 progress({ done, total, note, doneIds, etaSec }) 两种写法都收（D2a）
    progress(done, total, note) { rec.progress.push(done && typeof done === 'object' ? { ...done } : { done, total, note }); },
    busy() {},
    delta(p) { rec.delta.push(p); },
    checkPaused: async () => {},
  };
  return { tools, rec };
}
const monotone = (rec) => rec.progress.every((p, i) => i === 0 || p.done >= rec.progress[i - 1].done);
const noteList = (rec) => rec.progress.map((p) => p.note).filter((n, i, a) => n && a.indexOf(n) === i);
const callsOf = (rec, name) => rec.calls.filter((c) => c.spec === name);

let TMP;
let store;
const events = [];
before(async () => {
  TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'S1a-bible-'));
  const bus = new EventEmitter();
  bus.on('changed', (e) => events.push(e));
  store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus });
});
after(async () => { await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

async function sampleProject() {
  const out = await importToProject(store, { buf: await fsp.readFile(SAMPLE), fileName: '雾港来信.txt' });
  return out.project.id;
}

// 一个 6 章的小项目，章节卡手写（人物出场可控）
const SENT = '　　雾从海面上漫过来，把整条老街都吞了进去。修理铺的灯还亮着，烙铁尖上冒着细细的白烟。她把信纸翻过来，对着台灯看了很久。\n';
async function handProject(peopleByChapter, extra = {}) {
  const text = peopleByChapter.map((_, i) => `第${'一二三四五六七八九十'[i]}章 第${i + 1}夜\n${SENT.repeat(4)}`).join('');
  const out = await importToProject(store, { buf: Buffer.from(text, 'utf8'), fileName: '手写卡.txt' });
  const pid = out.project.id;
  const ch = (await store.getChapters(pid)).chapters;
  for (let i = 0; i < ch.length; i++) {
    const ppl = peopleByChapter[i];
    await store.saveCard(pid, {
      chapterId: ch[i].id, hash: ch[i].hash, promptVersion: cardSpec.version, at: store.now(),
      oneLine: `第${i + 1}夜的事`, summary: `第${i + 1}夜，${ppl.map((p) => p[1]).join('、')}出场。`,
      events: ppl.map(([, name], k) => ({ what: `${name}在第${i + 1}夜做了第${k + 1}件事`, who: [name], importance: k === 0 ? 1 : 2, quote: '雾从海面上漫过来，把整条老街都吞了进去', verified: 'yes' })),
      people: ppl.map(([surface, name, role]) => ({ surface, name, role: role || '出场' })),
      places: ['修理铺'], changes: [], lore: i === 0 ? [{ name: '潮位表', kind: '物品', desc: '墙上的潮位表' }] : [],
      hook: i % 2 ? '' : '信是谁写的', highlights: [],
      lines: ppl.map(([, name]) => ({ who: name, line: `${name}说的第${i + 1}句话` })),
      ...(extra[i] || {}),
    });
  }
  return { pid, ch };
}

// ======================================================================
describe('bible：进度、形状、人改过的不覆盖', () => {
  let pid;
  let ch;
  before(async () => {
    pid = await sampleProject();
    ch = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
  });

  test('没读过的章：报人话', async () => {
    const p = await sampleProject();
    const { tools } = makeTools(store);
    await assert.rejects(H.bible({ id: 'j_b0', pid: p, params: {} }, tools), (e) => e.userMessage === '还没有读过的章，先通读几章再整理档案');
  });

  test('单独的 bible 任务：按步数报进度（4 步）、没有 delta、result 形状；人物字段齐全', async () => {
    await H.read({ id: 'j_b1r', pid, params: { scope: 'first', count: 9 } }, makeTools(store).tools); // 先读第一卷
    const { tools, rec } = makeTools(store);
    const result = await H.bible({ id: 'j_b1', pid, params: {} }, tools);
    assert.equal(rec.delta.length, 0);
    assert.ok(rec.progress.every((p) => p.total === 4) && monotone(rec));
    assert.deepEqual(noteList(rec), bibleStage.STEPS);
    assert.deepEqual(Object.keys(result).sort(), ['arcs', 'asks', 'characters']);
    const b = await store.getBible(pid);
    assert.equal(result.characters, b.characters.length);
    assert.equal(result.arcs, b.arcs.length);
    assert.equal(result.asks, b.mergeAsks.filter((m) => m.state === 'ask').length);
    for (const c of b.characters) {
      for (const k of ['id', 'name', 'aliases', 'tier', 'identity', 'want', 'traits', 'voice', 'look', 'firstChapter', 'chapterCount', 'timeline', 'relations', 'samples', 'refs', 'edited', 'locked', 'mergedFrom']) assert.ok(k in c, `人物缺 ${k}`);
      assert.ok(['主角', '重要配角', '配角'].includes(c.tier));
      assert.ok(c.chapterCount >= 2, '只出场 1 章的不进档案');
      for (const t of c.timeline) assert.ok(/^c\d{4}$/.test(t.from), '时间线的出处是章 id');
      for (const r of c.refs) assert.ok(/^c\d{4}$/.test(r));
    }
    for (const a of b.arcs) assert.ok(a.id && a.from && a.to && 'summary' in a && 'conflict' in a && a.edited === false);
    assert.equal(b.read.count, 9);
    assert.equal(b.read.lastChapterId, ch[8].id);
    assert.ok(b.logline && L.len(b.logline) <= 40 && b.synopsis && L.len(b.synopsis) <= 800);
    // 读了一部分：告诉 AI 只写读到的
    assert.deepEqual(callsOf(rec, 'book')[0].input.partial, { read: 9, total: ch.length });
  });

  test('又读了新章再整理：人改过的字段不重写、只追加时间线；锁着的不动；人写的梗概、分段留着；没人改的跟着新材料重写', async () => {
    const b0 = await store.getBible(pid);
    assert.ok(b0.characters.length >= 2);
    const [c0, c1] = b0.characters;
    c0.identity = '编剧亲手写的身份'; c0.edited = true; const tl0 = c0.timeline.length;
    c1.traits = '锁着的性格'; c1.locked = true;
    b0.logline = '编剧写的一句话'; b0.edited = { ...b0.edited, logline: true };
    b0.arcs[0].summary = '编剧改的分段'; b0.arcs[0].edited = true;
    await store.saveBible(pid, b0, { expectRev: b0.rev });
    const { tools, rec } = makeTools(store);
    await H.read({ id: 'j_b2', pid, params: { scope: 'rest' } }, tools);
    const b = await store.getBible(pid);
    const k0 = b.characters.find((c) => c.id === c0.id);
    const k1 = b.characters.find((c) => c.id === c1.id);
    assert.equal(k0.identity, '编剧亲手写的身份');
    assert.equal(k0.edited, true);
    assert.ok(k0.timeline.length >= tl0, '人改过的：时间线只追加');
    assert.ok(k0.chapterCount >= c0.chapterCount, '出场数字照样更新');
    assert.equal(k1.traits, '锁着的性格');
    assert.equal(b.logline, '编剧写的一句话');
    assert.equal(b.arcs.find((a) => a.edited).summary, '编剧改的分段');
    assert.equal(b.arcs.length, 2);
    assert.notEqual(b.synopsis, b0.synopsis, '没人改的故事大纲跟着重写');
    // 人改过/锁着的人不给 AI 重写
    const asked = callsOf(rec, 'people').flatMap((c) => c.input.people.map((p) => p.name));
    assert.ok(!asked.includes(c0.name) && !asked.includes(c1.name));
    assert.equal(b.characters.filter((c) => c.id === c0.id).length, 1, '同一个人不重复加');
    // 只给有新材料的人写；第一卷那一段没变，不重写
    assert.equal(callsOf(rec, 'arcs').flatMap((c) => c.input.segments).length, 1, '只写新的那一段（第一卷被人改过）');
  });

  test('没有新材料：不重写人物、不重写分段（只更新梗概）', async () => {
    const { tools, rec } = makeTools(store);
    const before = await store.getBible(pid);
    await H.bible({ id: 'j_b3', pid, params: {} }, tools);
    assert.equal(callsOf(rec, 'people').length, 0);
    assert.equal(callsOf(rec, 'arcs').length, 0);
    const b = await store.getBible(pid);
    assert.equal(b.characters.length, before.characters.length);
    assert.deepEqual(b.characters.map((c) => c.identity), before.characters.map((c) => c.identity));
  });
});

// ======================================================================
describe('bible：材料编号、名片、名字像的人', () => {
  test('AI 只引用材料编号，程序换成章 id；编不出来的编号丢掉；名片和只出场 1 章的人', async () => {
    const people = [
      [['林见夏', '林见夏'], ['陈阿婆', '陈阿婆']],
      [['见夏', '林见夏'], ['阿婆', '陈阿婆'], ['老许', '老许']],
      [['林见夏', '林见夏'], ['陈阿婆', '陈阿婆'], ['老许', '老许']],
      [['林见夏', '林见夏']],
      [['林见夏', '林见夏']],
      [['林见夏', '林见夏'], ['船长', '船长']],
    ];
    const { pid, ch } = await handProject(people);
    let peopleInput = null;
    const { tools } = makeTools(store, {
      runAI: async (o) => {
        if (o.spec.name !== 'people') return null;
        peopleInput = o.input;
        return {
          json: {
            people: o.input.people.map((p) => {
              const ms = p.materials;
              return {
                name: p.name, tier: '主角', identity: `${p.name}的身份`, want: '', traits: '', voice: '句子短', look: '',
                timeline: [{ ref: ms.at(-1).key, what: '最后一条' }, { ref: '#999', what: '编出来的编号' }, { ref: ms[0].key.slice(1), what: '没写井号' }],
                relations: [{ with: p.name === '林见夏' ? '阿婆' : '见夏', what: '邻居', ref: ms[0].key }],
                refs: [ms[0].key, '#999'],
                extra: '多余字段',
              };
            }),
          },
        };
      },
    });
    await H.bible({ id: 'j_m1', pid, params: {} }, tools);
    const b = await store.getBible(pid);
    // 材料：每人 ≤2500 字，编号在一批里不重复
    const keys = peopleInput.people.flatMap((p) => p.materials.map((m) => m.key));
    assert.equal(new Set(keys).size, keys.length);
    const jx = b.characters.find((c) => c.name === '林见夏');
    const inJx = peopleInput.people.find((p) => p.name === '林见夏');
    const lastText = inJx.materials.at(-1).text;
    const cardOf = { chapterId: ch[Number(lastText.match(/第(\d+)(?:夜|句)/)[1]) - 1].id }; // 手写卡的事件和摘要里写着「第 N 夜」
    assert.deepEqual(jx.timeline.map((t) => t.what), ['没写井号', '最后一条'].sort((a, b) => (a === '没写井号' ? -1 : 1)), '编不出来的编号丢掉；按章排');
    assert.equal(jx.timeline.at(-1).from, cardOf.chapterId, '编号换成了那条材料所在的章');
    assert.ok(!jx.timeline.some((t) => t.what === '编出来的编号'));
    assert.deepEqual(jx.relations, [{ with: '陈阿婆', what: '邻居', from: ch[0].id }], '关系里的叫法换成正式名字，编号换成章 id');
    assert.ok(jx.refs.every((r) => /^c\d{4}$/.test(r)));
    assert.equal(jx.identity, '林见夏的身份');
    assert.ok(!('extra' in jx));
    assert.deepEqual(jx.aliases, ['见夏']);
    assert.equal(jx.chapterCount, 6);
    // 说过的话连出处一起存：{ line, from }（D2a，规格 17.5 第 1 条）
    assert.ok(jx.samples.length >= 1 && jx.samples.every((s) => s.line.includes('林见夏说的') && /^c\d{4}$/.test(s.from)), '原话样本由程序从各章原话里取，带出处');
    // 老许：出场 2 章 → 只建名片
    const xu = b.characters.find((c) => c.name === '老许');
    assert.ok(xu);
    assert.equal(xu.tier, '配角');
    assert.equal(xu.identity, '');
    assert.equal(xu.chapterCount, 2);
    assert.ok(!peopleInput.people.some((p) => p.name === '老许'), '名片不写小传');
    // 船长：只出场 1 章 → 不进档案
    assert.ok(!b.characters.some((c) => c.name === '船长'));
    // 设定
    assert.ok(b.lore.some((l) => l.name === '潮位表' && l.firstChapter === ch[0].id));
  });

  test('最多给前 40 个人写小传，每批 ≤10 人', async () => {
    const people = Array.from({ length: 6 }, (_, i) => Array.from({ length: 50 }, (_, k) => [`人物${k}号`, `人物${k}号`]).filter((_, k) => i < 3 || k % 2 === 0));
    const { pid } = await handProject(people);
    const { tools, rec } = makeTools(store);
    await H.bible({ id: 'j_m40', pid, params: {} }, tools);
    const asked = callsOf(rec, 'people').flatMap((c) => c.input.people);
    assert.equal(asked.length, 40);
    assert.ok(callsOf(rec, 'people').every((c) => c.input.people.length <= 10));
    const b = await store.getBible(pid);
    assert.equal(b.characters.length, 50, '其余出场 ≥2 章的只建名片');
    assert.equal(b.characters.filter((c) => c.identity).length, 40);
  });

  test('名字像的人：same 自动并（记 mergedFrom）；unsure 进 mergeAsks；问过的、回答过的不再问；删掉的人不比', async () => {
    const people = [
      [['林见夏', '林见夏'], ['陈阿婆', '陈阿婆'], ['周屿', '周屿']],
      [['林见夏', '林见夏'], ['陈阿婆', '陈阿婆'], ['周屿', '周屿']],
      [['林见夏', '林见夏'], ['陈阿婆', '陈阿婆'], ['陈伯', '陈伯'], ['周屿', '周屿']],
      [['林见夏', '林见夏'], ['陈伯', '陈伯'], ['阿屿', '阿屿']],
      [['林见夏', '林见夏'], ['陈伯', '陈伯'], ['阿屿', '阿屿']],
      [['林见夏', '林见夏']],
    ];
    const { pid } = await handProject(people);
    const verdict = (a, b) => ([a, b].includes('阿屿') ? 'same' : 'unsure');
    const runAI = async (o) => {
      if (o.spec.name !== 'merge') return null;
      return { json: { results: o.input.pairs.map((p) => ({ idx: p.idx, verdict: verdict(p.a.name, p.b.name), reason: '看材料判断' })) } };
    };
    const first = makeTools(store, { runAI });
    const r1 = await H.bible({ id: 'j_mg1', pid, params: {} }, first.tools);
    const pairs = callsOf(first.rec, 'merge').flatMap((c) => c.input.pairs.map((p) => [p.a.name, p.b.name].sort().join('|')));
    assert.ok(pairs.includes(['陈阿婆', '陈伯'].sort().join('|')), '同姓加称呼');
    assert.ok(pairs.includes(['周屿', '阿屿'].sort().join('|')), '从不同时出场、名字有同一个字');
    assert.ok(callsOf(first.rec, 'merge').every((c) => c.input.pairs.length <= 20));
    const b1 = await store.getBible(pid);
    const zy = b1.characters.find((c) => c.name === '周屿');
    assert.ok(!b1.characters.some((c) => c.name === '阿屿'), 'same：自动并');
    assert.deepEqual(zy.mergedFrom, ['阿屿']);
    assert.ok(zy.aliases.includes('阿屿'));
    assert.equal(zy.chapterCount, 5);
    const ask = b1.mergeAsks.find((m) => m.state === 'ask');
    assert.ok(ask);
    const names = [ask.a, ask.b].map((id) => b1.characters.find((c) => c.id === id)?.name).sort();
    assert.deepEqual(names, ['陈伯', '陈阿婆']);
    assert.equal(ask.reason, '看材料判断');
    assert.ok(/^m_/.test(ask.id));
    assert.equal(r1.asks, b1.mergeAsks.filter((m) => m.state === 'ask').length);
    // 编剧回答了「不是」；再整理：不再问，被并掉的名字也不会单独回来
    const b1b = { ...b1, mergeAsks: b1.mergeAsks.map((m) => (m.id === ask.id ? { ...m, state: 'different' } : m)) };
    await store.saveBible(pid, b1b, { expectRev: b1.rev });
    const second = makeTools(store, { runAI });
    await H.bible({ id: 'j_mg2', pid, params: {} }, second.tools);
    const pairs2 = callsOf(second.rec, 'merge').flatMap((c) => c.input.pairs.map((p) => [p.a.name, p.b.name].sort().join('|')));
    assert.ok(!pairs2.includes(['陈阿婆', '陈伯'].sort().join('|')), '回答过的不再问');
    assert.ok(!pairs2.some((p) => p.includes('阿屿')), '并过的不再问');
    const b2 = await store.getBible(pid);
    assert.ok(!b2.characters.some((c) => c.name === '阿屿'));
    assert.equal(b2.characters.find((c) => c.name === '周屿').chapterCount, 5, '出场数不被并掉的名字盖掉');
    assert.equal(b2.mergeAsks.find((m) => m.id === ask.id).state, 'different');
    assert.equal(b2.mergeAsks.filter((m) => m.state === 'ask').length, 0);
  });

  test('人改过的两个人，AI 说是同一个也不自动并，改成问编剧', async () => {
    const people = [
      [['周屿', '周屿']], [['周屿', '周屿']], [['周屿', '周屿']],
      [['阿屿', '阿屿']], [['阿屿', '阿屿']], [['阿屿', '阿屿']],
    ];
    const { pid } = await handProject(people);
    const runAI = async (o) => (o.spec.name === 'merge' ? { json: { results: o.input.pairs.map((p) => ({ idx: p.idx, verdict: 'same', reason: '同一个人' })) } } : null);
    // 先整理一次（不问名字），再把周屿标成人改过
    const t0 = makeTools(store, { runAI: async (o) => (o.spec.name === 'merge' ? { json: { results: o.input.pairs.map((p) => ({ idx: p.idx, verdict: 'unsure', reason: 'x' })) } } : null) });
    await H.bible({ id: 'j_me0', pid, params: {} }, t0.tools);
    const b0 = await store.getBible(pid);
    const zy = b0.characters.find((c) => c.name === '周屿');
    zy.edited = true;
    b0.mergeAsks = []; // 当作还没问过
    await store.saveBible(pid, b0, { expectRev: b0.rev });
    await H.bible({ id: 'j_me1', pid, params: {} }, makeTools(store, { runAI }).tools);
    const b = await store.getBible(pid);
    assert.ok(b.characters.some((c) => c.name === '阿屿'), '没有自动并');
    assert.equal(b.mergeAsks.filter((m) => m.state === 'ask').length, 1);
  });
});

// ======================================================================
describe('编剧删掉的人物不许加回来（规格 15 节第 6 条）', () => {
  test('真任务：removed 里的名字或别名不建、不并进别人、不拿来比名字', async () => {
    const people = [
      [['林见夏', '林见夏'], ['陈阿婆', '陈阿婆'], ['周屿', '周屿']],
      [['见夏', '林见夏'], ['阿婆', '陈阿婆'], ['周屿', '周屿']],
      [['林见夏', '林见夏'], ['陈阿婆', '陈阿婆'], ['陈伯', '陈伯']],
      [['林见夏', '林见夏'], ['陈伯', '陈伯']],
      [['丫头', '林见夏'], ['陈伯', '陈伯']],
      [['林见夏', '林见夏']],
    ];
    const { pid } = await handProject(people);
    const b0 = await store.getBible(pid);
    await store.saveBible(pid, { ...b0, removed: ['陈伯', '阿婆', '丫头'] }, { expectRev: b0.rev });
    const { tools, rec } = makeTools(store);
    await H.bible({ id: 'j_rm', pid, params: {} }, tools);
    const b = await store.getBible(pid);
    assert.ok(!b.characters.some((c) => c.name === '陈伯'), '删掉的不建');
    const jx = b.characters.find((c) => c.name === '林见夏');
    assert.ok(!jx.aliases.includes('丫头'), '删掉的叫法不并进别人');
    assert.ok(jx.aliases.includes('见夏'));
    assert.ok(!callsOf(rec, 'merge').some((c) => c.input.pairs.some((p) => [p.a.name, p.b.name].includes('陈伯'))));
    assert.ok(!callsOf(rec, 'people').some((c) => c.input.people.some((p) => p.name === '陈伯')));
    assert.deepEqual(b.removed, ['陈伯', '阿婆', '丫头']);
  });

  test('真任务：整理过程中编剧刚删了一个人 → 写入时对着最新的档案，不加回来', async () => {
    const people = Array.from({ length: 6 }, () => [['林见夏', '林见夏'], ['周屿', '周屿']]);
    const { pid } = await handProject(people);
    const { tools } = makeTools(store, {
      runAI: async (o) => {
        if (o.spec.name !== 'book') return null;
        const b = await store.getBible(pid);
        await store.saveBible(pid, { ...b, removed: ['周屿'] }, { expectRev: b.rev });
        return null;
      },
    });
    await H.bible({ id: 'j_rm2', pid, params: {} }, tools);
    const b = await store.getBible(pid);
    assert.ok(!b.characters.some((c) => c.name === '周屿'));
    assert.ok(b.characters.some((c) => c.name === '林见夏'));
  });

  test('演示任务：bible 也守这一条', async () => {
    const pid = await sampleProject();
    const D = {};
    devsim.register({ register: (t, fn) => (D[t] = fn) }, {});
    await D.read({ id: 'j_dvb1', pid, params: { scope: 'first', count: 30 } }, makeTools(store).tools);
    const b1 = await store.getBible(pid);
    const victim = b1.characters[0];
    const names = [victim.name, ...(victim.aliases || [])];
    await store.saveBible(pid, { ...b1, characters: b1.characters.filter((c) => c !== victim), removed: names }, { expectRev: b1.rev });
    await D.bible({ id: 'j_dvb2', pid, params: {} }, makeTools(store).tools);
    const b2 = await store.getBible(pid);
    assert.ok(!b2.characters.some((c) => names.includes(c.name) || (c.aliases || []).some((a) => names.includes(a))), '删掉的人没回来');
    assert.ok(b2.characters.length >= 1);
  });
});

// ======================================================================
describe('写入：对着那一刻最新的档案合并', () => {
  test('整理期间编剧改了人物、新建了人物、改了梗概：都不被冲掉；changed 事件 by ai', async () => {
    const people = Array.from({ length: 6 }, (_, i) => [['林见夏', '林见夏'], ['周屿', '周屿'], ...(i < 3 ? [['陈阿婆', '陈阿婆']] : [])]);
    const { pid } = await handProject(people);
    await H.bible({ id: 'j_w0', pid, params: {} }, makeTools(store).tools);
    // 让周屿有新材料：多一章卡里有他（改 chapterCount 模拟「上次只见过 5 章」）
    const b0 = await store.getBible(pid);
    b0.characters.find((c) => c.name === '周屿').chapterCount = 5;
    await store.saveBible(pid, b0, { expectRev: b0.rev });
    const { tools } = makeTools(store, {
      runAI: async (o) => {
        if (o.spec.name !== 'book') return null;
        // AI 在写故事大纲时，编剧在档案页改了东西
        const b = await store.getBible(pid);
        const jx = b.characters.find((c) => c.name === '林见夏');
        jx.voice = '编剧刚写的说话方式'; jx.edited = true;
        b.characters.push({ id: 'ch_user0001', name: '编剧新建的人', aliases: [], tier: '配角', identity: '', want: '', traits: '', voice: '', look: '', firstChapter: null, chapterCount: 0, timeline: [], relations: [], samples: [], refs: [], edited: true, locked: false, mergedFrom: [] });
        b.synopsis = '编剧刚改的大纲'; b.edited = { ...b.edited, synopsis: true };
        await store.saveBible(pid, b, { expectRev: b.rev });
        return null;
      },
    });
    const n0 = events.length;
    await H.bible({ id: 'j_w1', pid, params: {} }, tools);
    const b = await store.getBible(pid);
    const jx = b.characters.find((c) => c.name === '林见夏');
    assert.equal(jx.voice, '编剧刚写的说话方式');
    assert.ok(b.characters.some((c) => c.id === 'ch_user0001'));
    assert.equal(b.synopsis, '编剧刚改的大纲');
    assert.equal(b.characters.find((c) => c.name === '周屿').chapterCount, 6);
    assert.ok(events.slice(n0).some((e) => e.what === 'bible' && e.by === 'ai' && e.pid === pid));
  });

  test('人物材料按人整理、带编号，每人不超过 2500 字；提示词里不出现章号', async () => {
    const pid = await sampleProject();
    const { tools, rec } = makeTools(store);
    await H.read({ id: 'j_pm', pid, params: {} }, tools);
    const pc = callsOf(rec, 'people');
    assert.ok(pc.length >= 1);
    for (const c of pc) {
      for (const p of c.input.people) {
        assert.ok(p.materials.length >= 1);
        assert.ok(p.materials.every((m) => /^#\d+$/.test(m.key)));
        assert.ok(p.materials.reduce((n, m) => n + L.len(m.text) + 6, 0) <= bibleStage.MATERIAL_LIMIT);
      }
      const prompt = peopleSpec.build(c.input);
      assert.ok(!/c\d{4}/.test(prompt) && !/第\s*\d+\s*章/.test(prompt), '提示词里不出现章 id 和章号');
    }
    assert.deepEqual(peopleSpec.validate(peopleSpec.mock(pc[0].input), pc[0].input), []);
    assert.ok(peopleSpec.validate({ people: [] }, pc[0].input)[0].includes('缺这几个人'));
    const mi = { pairs: [{ idx: 1, why: 'x', together: 0, a: { name: '周屿', aliases: [], chapterCount: 3, materials: [] }, b: { name: '阿屿', aliases: [], chapterCount: 2, materials: [] } }] };
    assert.deepEqual(mergeSpec.validate(mergeSpec.mock(mi), mi), []);
  });
});

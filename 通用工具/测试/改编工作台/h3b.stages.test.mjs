// H3b：写作上下文、分集和写剧本各步（规格 19.3 第 3、6、7、8、9、10 条）。
// 全部用测试用的假引擎和假的 runAI，不叫任何真的 AI。跑法：node --test 通用工具/测试/改编工作台/h3b.stages.test.mjs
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
import * as editStage from '../../改编工作台/server/ai/stages/edit.mjs';
import planSpec from '../../改编工作台/server/ai/prompts/plan.mjs';
import writeSpec from '../../改编工作台/server/ai/prompts/write.mjs';
import {
  loadMaterials, buildWriteContext, recapBefore, stateBefore, personCard, sourceBlocks, editGuard, lastSentence, SOURCE_LIMIT, STATE_MAX,
} from '../../改编工作台/server/ai/context.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const SAMPLE = path.join(APP, 'samples', '雾港来信.txt');

const H = {};
for (const m of [planStage, writeStage, editStage]) m.register({ register: (t, fn) => { H[t] = fn; } });
const D = {};
devsim.register({ register: (t, fn) => { D[t] = fn; } });
const mockAI = (opts) => runAI({ ...opts, settings: { engine: 'mock' } });

// settings：对象（固定）或函数（每次现读）
async function run(store, pid, type, params = {}, { settings = { engine: 'mock' }, ai = mockAI } = {}) {
  const job = { id: store.newId('j'), pid, type, params };
  const rec = { calls: [] };
  const tools = {
    store, signal: new AbortController().signal, log: () => {},
    settings: typeof settings === 'function' ? { get: settings } : settings,
    runAI: async (opts) => { rec.calls.push(opts); return ai(opts, rec.calls.length); },
    progress() {}, checkPaused: async () => {}, busy() {},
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
const len = (s) => [...String(s)].length;

// ---------- 第 7 条：人物卡「这一集之前」 ----------
describe('人物卡的「这一集开始时」给全（规格 19.3 第 7 条）', () => {
  const maps = { order: new Map(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9'].map((id, i) => [id, i])) };
  const zhou = {
    name: '周屿',
    timeline: [
      { ref: 'c8', what: '秋汛夜用电台引海安号进港' },
      { ref: 'c3', what: '说信是他三年后写的。' },
      { ref: 'c1', what: '在灯塔上守夜' },
      { ref: 'c9', what: '出院' },
    ],
  };
  test('揭开过的身份不丢：从早到晚、用「；」连起来，只给这一集第一章之前的', () => {
    assert.equal(stateBefore(zhou, maps, 8), '在灯塔上守夜；说信是他三年后写的；秋汛夜用电台引海安号进港');
    assert.equal(stateBefore(zhou, maps, 3), '在灯塔上守夜；说信是他三年后写的');
    assert.equal(stateBefore(zhou, maps, 2), '在灯塔上守夜', '第 3 章的揭底不许出现在更早的集里');
    assert.equal(stateBefore(zhou, maps, 0), '');
  });
  test('最多 4 条（第一条 + 最近 3 条）；旧写法 from、对不上章的、空的都照旧处理', () => {
    const ch = { name: '甲', timeline: [1, 2, 3, 4, 5, 6].map((k) => ({ ref: `c${k}`, what: `第${k}件事` })).concat([{ from: 'c7', what: '旧写法' }, { ref: 'cX', what: '对不上' }, { ref: 'c2', what: '' }]) };
    assert.equal(STATE_MAX, 4);
    // 规格 20.3 第 2 条：第一条（最早的）一直留着 + 最近 3 条
    assert.equal(stateBefore(ch, maps, 8), '第1件事；第5件事；第6件事；旧写法');
    const card = personCard({ ...ch, aliases: [] }, { maps: { ...maps, vis: [] }, cards: new Map() }, 3, 3);
    assert.equal(card.state, '第1件事；第2件事；第3件事');
  });
});

// ---------- 第 8 条：前情 ----------
describe('前情（规格 19.3 第 8 条）', () => {
  test('没有 end 退回摘要的最后一句；标题和局面都空的段不出现', () => {
    const order = new Map(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'].map((id, i) => [id, i]));
    const mats = {
      maps: { order, vis: [] }, cards: new Map(),
      bible: { arcs: [
        { title: '', to: 'c1', summary: '', end: '' },
        { title: '来信', to: 'c2', summary: '凌晨两点从门缝下捡到一封信。她去了码头。她把信锁进抽屉！' },
        { title: '', to: 'c3', summary: '只有一句没有句号' },
        { title: '灯塔', to: 'c4', summary: '开头。结尾。', end: '周屿收下钥匙' },
        { title: '后面', to: 'c6', summary: '还没到。' },
      ] },
    };
    const r = recapBefore(mats, 5);
    assert.deepEqual(r.arcs, [
      { title: '来信', line: '她把信锁进抽屉！' },
      { title: '', line: '只有一句没有句号' },
      { title: '灯塔', line: '周屿收下钥匙' },
    ]);
    assert.ok(!writeSpec.build({ settings: {}, no: 3, recap: r, episode: {}, people: [], source: [] }).split('\n').some((l) => l.trim() === '·'));
  });
  test('最后一句：引号跟在句号后面、结尾没句号、空的', () => {
    assert.equal(lastSentence('他说：「走吧。」她没动。「再等等。」'), '「再等等。」');
    assert.equal(lastSentence('前面的事。后面没写完'), '后面没写完');
    assert.equal(lastSentence(''), '');
  });
});

// ---------- 第 9 条：原文上限 ----------
describe('原文上限（规格 19.3 第 9 条）', () => {
  const mk = (n, card, text) => {
    const ids = Array.from({ length: n }, (_, i) => 'c' + String(i + 1).padStart(4, '0'));
    const mats = { maps: { byId: new Map(ids.map((id, i) => [id, { id, no: i + 1, title: `第${i + 1}章` }])) }, cards: new Map(card ? ids.map((id) => [id, card(id)]) : []), texts: new Map() };
    return { ids, mats, store: { getChapterText: async () => text } };
  };
  const bigCard = () => ({
    oneLine: '林见夏在码头拦下阿成，钢缆在两人身后断开。',
    summary: '这一章里，林见夏照信上说的时间赶到三号码头，在吊杆下面找到穿黄雨衣的阿成，把他拽开，钢缆随即崩断。',
    events: Array.from({ length: 5 }, (_, k) => ({ what: `事件${k}：林见夏和阿成在码头上做了一件要紧的事，周围的人都看见了` })),
    lines: Array.from({ length: 4 }, (_, k) => ({ who: '林见夏', line: `第${k}句原话，说得很短但很要紧。` })),
    highlights: [{ what: '断缆那一下' }], hook: '吊钩砸下来，阿成瞪着她发抖。',
  });
  test('一集 100 章（G3 复现）：全换成卡还超 → 每张卡只留一句话和悬念，合计不超过上限', async () => {
    const { ids, mats, store } = mk(100, bigCard, '他推开门，屋里没有人。'.repeat(250));
    const r = await sourceBlocks(store, 'p', mats, ids);
    const total = r.blocks.reduce((k, b) => k + len(b.text), 0);
    assert.ok(total <= SOURCE_LIMIT, String(total));
    assert.equal(r.blocks.length, 100);
    for (const b of r.blocks) {
      assert.ok(b.asCard);
      assert.match(b.text, /^一句话：林见夏在码头拦下阿成/);
      assert.match(b.text, /章末悬念：吊钩砸下来/);
    }
    assert.equal(r.chars, 0, 'aiRef.chars 照实记：原文一个字都没放进去');
  });
  test('短卡还超：每块按比例截短，每一章至少留一句话', async () => {
    const card = () => ({ oneLine: '林见夏在码头拦下阿成，钢缆在两人身后断开，吊钩砸在两人刚才站的地方。', hook: '吊钩砸下来，阿成瞪着她发抖，船老大从远处跑过来，喊着让人散开，林见夏手里还攥着那封信。'.repeat(3) });
    const { ids, mats, store } = mk(200, card, '他推开门。'.repeat(2000));
    const r = await sourceBlocks(store, 'p', mats, ids);
    const total = r.blocks.reduce((k, b) => k + len(b.text), 0);
    assert.ok(total <= SOURCE_LIMIT, String(total));
    for (const b of r.blocks) assert.match(b.text, /^一句话：林见夏在码头拦下阿成/);
  });
  test('没有卡的章也截短，至少留第一句；不超的不动', async () => {
    const { ids, mats, store } = mk(60, null, '海上起了大雾，码头的灯一盏一盏灭掉。' + '他推开门，屋里没有人。'.repeat(1000));
    const r = await sourceBlocks(store, 'p', mats, ids);
    assert.ok(r.blocks.reduce((k, b) => k + len(b.text), 0) <= SOURCE_LIMIT);
    for (const b of r.blocks) assert.ok(b.text.startsWith('海上起了大雾，码头的灯一盏一盏灭掉。'), b.text.slice(0, 30));
    const small = mk(3, bigCard, '他推开门，屋里没有人。'.repeat(100));
    const r2 = await sourceBlocks(small.store, 'p', small.mats, small.ids);
    assert.ok(r2.blocks.every((b) => !b.asCard));
    assert.equal(r2.chars, 3 * 1100);
  });
});

// ---------- 第 3、6、10 条：任务 ----------
describe('示例小说：引擎按每次调用记、bannedTold、decided', () => {
  let P;
  before(async () => { P = await mkProject('H3b-t-'); });
  after(() => rmTmp(P.TMP));

  test('分集：每一窗、重出的一集都记这次调用实际用的引擎（返回值带 engine 就用它）', async () => {
    const { store, pid, vis } = P;
    // 12-14 起真的那条路交给软件的 AI 任务：返回值的 engine 是这一轮实际交给的那个（codex、自己交给 AI……），测试用的假引擎是 mock
    const r = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 4, mode: 'new', episodeSec: 120 },
      { settings: {}, ai: async (o) => ({ ...(await mockAI(o)), engine: 'mock' }) });
    assert.equal(r.error, null);
    const p = await store.getPlan(pid);
    assert.ok(p.episodes.every((e) => e.engine === 'mock'), JSON.stringify(p.episodes.map((e) => e.engine)));
    const one = await run(store, pid, 'planOne', { episodeId: p.episodes[1].id }, { settings: { engine: 'mock' }, ai: async (o) => ({ ...(await mockAI(o)), engine: 'codex' }) });
    assert.equal(one.error, null);
    assert.equal(one.result.engine, 'codex');
    assert.equal((await store.getPlan(pid)).episodes[1].engine, 'codex');
  });

  test('写剧本：返回值没带 engine 时照调用前现读的设置记（mock / ai），每一集照实记', async () => {
    const { store, pid } = P;
    const ids = (await store.getPlan(pid)).episodes.slice(0, 2).map((e) => e.id);
    const S = {};
    // G3 的情形：第一次调用之后设置换成测试用的假引擎；回答不带 engine
    const r = await run(store, pid, 'write', { episodeIds: ids }, { settings: () => ({ ...S }), ai: async (o, n) => { const out = await mockAI(o); if (n === 1) S.engine = 'mock'; return { text: out.text }; } });
    assert.equal(r.error, null, String(r.error?.message));
    assert.deepEqual(r.result.written, ids);
    assert.equal((await store.getScript(pid, ids[0])).aiRef.engine, 'ai');
    assert.equal((await store.getScript(pid, ids[1])).aiRef.engine, 'mock');
    // 返回值带 engine 时以它为准
    const r2 = await run(store, pid, 'write', { episodeIds: ids }, { settings: { engine: 'mock' }, ai: async (o, n) => ({ ...(await mockAI(o)), engine: n === 1 ? 'mock' : 'codex' }) });
    assert.equal(r2.error, null);
    assert.equal((await store.getScript(pid, ids[0])).aiRef.engine, 'mock');
    assert.equal((await store.getScript(pid, ids[1])).aiRef.engine, 'codex');
    assert.equal(writeStage.usedEngine({ engine: '' }, 'mock'), 'mock', '空的不算');
    assert.equal(writeStage.usedEngine({}, 'ai'), 'ai');
    assert.equal(writeStage.usedEngine({ engine: '自己交给 AI' }, 'ai'), '自己交给 AI');
  });

  test('校验写剧本时把提示词里列出来的禁用名字（bannedTold）传给 checkEpisodeText', async () => {
    const { store, pid } = P;
    const mats = await loadMaterials(store, pid);
    const ep = mats.plan.episodes[0];
    const ctx = await buildWriteContext(store, pid, ep.id, { mats });
    const o = writeStage.checkOpts(ctx, mats, ep);
    assert.deepEqual(o.bannedTold, ctx.input.banned);
    const listed = writeSpec.build(ctx.input).split('\n').find((l) => l.includes('一个都不许出现'));
    if (o.bannedTold.length) assert.ok(o.bannedTold.every((n) => listed.includes(n)));
    assert.deepEqual(o.banned, ctx.bannedAll);
  });

  test('改稿：没列给 AI 的正式名字只提醒、不算硬伤（guardOf）', () => {
    const gi = { banned: ['王三', '叶知秋'], bannedAll: ['王三', '叶知秋', '欧阳长风'], formal: ['叶知秋', '欧阳长风'] };
    const g = editStage.guardOf(gi);
    assert.deepEqual(g.list, ['王三', '叶知秋', '欧阳长风']);
    assert.deepEqual(g.formal, ['叶知秋']);
    assert.deepEqual(g.told, ['王三', '叶知秋']);
  });

  test('改一条：新写法里出现没列给 AI 的 3 字正式名字 → 不再要一次，只标提醒', async () => {
    const { store, pid } = P;
    const mats = await loadMaterials(store, pid);
    const ep = mats.plan.episodes[0];
    const s = await store.getScript(pid, ep.id);
    const beat = s.scenes[0].beats[1];
    // 往档案里塞 45 个后面才出场的人，第 45 个不会列给 AI
    const later = mats.maps.vis.at(-1).id;
    const extra = Array.from({ length: 45 }, (_, k) => ({ name: `欧阳${'甲乙丙丁戊己庚辛壬癸'[k % 10]}${'子丑寅卯辰巳午未申酉戌亥'[Math.floor(k / 10)]}`, aliases: [], firstChapter: later, timeline: [] }));
    await store.patchBible(pid, (d) => { d.characters = [...(d.characters || []), ...extra]; });
    const gi = await editGuard(store, pid, await loadMaterials(store, pid), ep, '');
    const untold = extra.map((c) => c.name).find((n) => gi.bannedAll.includes(n) && !gi.banned.includes(n));
    assert.ok(untold, '有一个没列给 AI 的名字');
    const r = await run(store, pid, 'rewrite', { episodeId: ep.id, beatId: beat.id, instruction: '紧一点' },
      { ai: async () => ({ text: `改紧了。\n\n△ ${untold}站在门口，手里拿着一封信。` }) });
    assert.equal(r.error, null, String(r.error?.message));
    assert.equal(r.rec.calls.length, 1, '没列给 AI 的名字不算硬伤，不再要一次');
    const g = (await store.getScript(pid, ep.id)).suggestions.at(-1);
    assert.match(g.warn || '', new RegExp(untold));
    const told = gi.banned.find((n) => len(n) >= 3 && extra.some((c) => c.name === n));
    const r2 = await run(store, pid, 'rewrite', { episodeId: ep.id, beatId: beat.id, instruction: '紧一点' },
      { ai: async () => ({ text: `改紧了。\n\n△ ${told}站在门口，手里拿着一封信。` }) });
    assert.equal(r2.error, null);
    assert.equal(r2.rec.calls.length, 2, '列给 AI 的 3 字正式名字还是硬伤，再要一次');
    await store.patchBible(pid, (d) => { d.characters = d.characters.filter((c) => !extra.some((x) => x.name === c.name)); });
  });
});

describe('「我替你定的几件事」不自相矛盾（规格 19.3 第 10 条）', () => {
  let P;
  before(async () => {
    const chs = Array.from({ length: 17 }, (_, i) => `第${i + 1}章 第${i + 1}个地方\n${'港口的雾很大，她沿着码头往前走，手里攥着一封信。'.repeat(4)}\n`).join('\n');
    P = await mkProject('H3b-t-dec-', { text: chs, name: '短书.txt' });
  });
  after(() => rmTmp(P.TMP));

  test('17 章要 20 集（G3 复现）：只说「只分得出 N 集」，不再说「一共分成 20 集」', async () => {
    const { store, pid, vis } = P;
    const r = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 20, mode: 'new', episodeSec: 120 });
    assert.equal(r.error, null, String(r.error?.message));
    const p = await store.getPlan(pid);
    assert.ok(p.episodes.length < 20);
    assert.ok(p.decided.includes(`章不够，只分得出 ${p.episodes.length} 集`), JSON.stringify(p.decided));
    assert.ok(!p.decided.some((d) => /20 集/.test(d)), JSON.stringify(p.decided));
  });
  test('AI 自己说了总集数：章不够时也去掉；够的时候不动', async () => {
    const { store, pid, vis } = P;
    const say = async (o) => { const out = await mockAI(o); const j = { ...out.json, decided: ['全剧共 20 集，每集两分钟。', '把码头那场戏提前。'] }; return { ...out, json: j, text: JSON.stringify(j) }; };
    const r = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 20, mode: 'new', episodeSec: 120 }, { ai: say });
    assert.equal(r.error, null);
    let p = await store.getPlan(pid);
    assert.ok(!p.decided.some((d) => /共 20 集/.test(d)), JSON.stringify(p.decided));
    assert.ok(p.decided.includes('把码头那场戏提前。'), JSON.stringify(p.decided));
    const r2 = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 5, mode: 'new', episodeSec: 120 }, { ai: say });
    assert.equal(r2.error, null);
    p = await store.getPlan(pid);
    assert.ok(p.decided.includes('全剧共 20 集，每集两分钟。'), '章够的时候 AI 说什么都照收（不是这一条要管的）');
  });
  test('演示答案：分不出要的集数时不说「一共分成」；saysTotalCount 不误伤', () => {
    const items = [{ n: 1, no: 1, title: '甲', oneLine: '甲' }, { n: 2, no: 2, title: '乙', oneLine: '乙' }];
    assert.ok(!planSpec.mock({ episodeSec: 120, count: 5, totalCount: 5, items, firstEmpty: true }).decided.some((d) => /分成/.test(d)));
    assert.equal(planSpec.mock({ episodeSec: 120, count: 2, totalCount: 9, items, firstEmpty: true }).decided[0], '按你说的一共分成 9 集。');
    // 规格 20.3 第 3 条改了认法：单说「共 20 集」不算（不在那几个字眼里）；「分为 N 集」要 N 等于编剧要的集数
    for (const t of ['按你说的一共分成 20 集。', '全剧共 20 集', '分为二十集', '20集，每集两分钟']) assert.ok(planStage.saysTotalCount(t, 20), t);
    for (const t of ['每集按 120 秒写，结尾都停在钩子上。', '把第 3–4 章并成一集', '大约每 2–3 章一集。', '前 3 集讲码头', '章不够，只分得出 16 集']) assert.ok(!planStage.saysTotalCount(t), t);
  });
});

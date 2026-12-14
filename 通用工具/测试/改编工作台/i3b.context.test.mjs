// I3b：人物卡不剧透、「这一集之前」、只删真说总集数的句子、原文上限一档一档降（规格 20.3 第 1、2、3、6 条）。
// 全部用演示引擎和假的 runAI，不调真的 AI。跑法：node --test 通用工具/测试/改编工作台/i3b.context.test.mjs
process.env.MOCK_DELAY_MS = '0';
process.env.DEVSIM_FAST = '1';

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createStore } from '../../改编工作台/server/lib/store.mjs';
import { importToProject } from '../../改编工作台/server/lib/importer.mjs';
import { runAI } from '../../改编工作台/server/ai/engine.mjs';
import * as devsim from './tools/devsim.mjs';
import * as planStage from '../../改编工作台/server/ai/stages/plan.mjs';
import writeSpec from '../../改编工作台/server/ai/prompts/write.mjs';
import { personCard, spoilerScrub, stateBefore, sourceBlocks, cardBrief, SOURCE_LIMIT } from '../../改编工作台/server/ai/context.mjs';

const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const len = (s) => [...String(s)].length;

// 一本书：c0001… 的顺序号 0…；bible 里的人
function matsOf(n, characters) {
  const ids = Array.from({ length: n }, (_, i) => 'c' + String(i + 1).padStart(4, '0'));
  return { maps: { order: new Map(ids.map((id, i) => [id, i])), vis: [] }, cards: new Map(), bible: { characters } };
}
const tl = (ref, what) => ({ ref, what });

// ---------- 第 1 条：人物卡不剧透 ----------
// 下面的人物照真书档案（验收2-data）原样抄来
const SHOU = { name: '苏守诚', aliases: ['守诚师傅', '守诚'], identity: '苏晚禾的外公，云岙老茶师，已去世', traits: '做事谨慎，钥匙贴身带，账本封蜡藏进墙里。有原则，曾把偷茶票的学徒赶下山。', voice: '',
  timeline: [tl('c0001', '留字条：仓里那一筒等晚禾'), tl('c0006', '掌柜来到仓门口，被他用扫帚赶走'), tl('c0008', '走前一周把钥匙和茶票留在诊室'), tl('c0009', '学徒偷茶票，被他赶下山'), tl('c0009', '三年前从宁照远处取回那一筒')] };
const ZHAO = { name: '赵永福', aliases: ['秤砣'], identity: '外号秤砣，跟苏守诚干了二十年，给他挑茶', traits: '爱占小便宜，拿已结的账来讨钱。被揭穿后认错，接着守茶仓，帮晚禾出头。', voice: '直呼「晚禾」，说话朴实，口气重人情，如「你外公的话，就是字据」。心虚时结巴。教手艺时话短，边说边做。',
  timeline: [tl('c0002', '上门讨四十担工钱，说看见有人背竹篓下山'), tl('c0006', '雨夜照外公交代来茶仓焙火'), tl('c0007', '讨账被揭穿，答应帮晚禾找那一筒'), tl('c0010', '当面质问掌柜是不是背竹篓下山的人'), tl('c0010', '教晚禾翻茶')] };
const ZHANG = { name: '镇上茶行的掌柜', aliases: ['茶行的掌柜'], identity: '镇上茶行掌柜，原是苏守诚的学徒，因偷茶票被赶下山', traits: '嘴上不说实话，否认收过苏家茶。为了那一筒不择手段，伪造借据。', voice: '',
  timeline: [tl('c0003', '前些天来村里挨家挨户收老茶'), tl('c0004', '对晚禾否认收过苏守诚的茶'), tl('c0004', '晚禾走后打电话，约了「明晚」'), tl('c0010', '带人上门，拿借据说那一筒是抵押'), tl('c0010', '假借据被识破，空手下山')] };
const BOOK2 = [{ name: '苏晚禾', aliases: ['晚禾'] }, SHOU, ZHAO, ZHANG, { name: '宁照远' }];

const ZHOU = { name: '周屿', aliases: ['周家那孩子'], identity: '灯塔看守，接了陈伯的班；望潮号沉船唯一目击者', traits: '话少，把事都憋在心里；港务站不信他，他照样去说；能自己跳海救人', voice: '句子短，口气平。说事只摆事实，比如「这是我的字。」「我认得。可我没写过。」受了恩情会托人转达谢意。',
  timeline: [tl('c0009', '在灯室对见夏说信是他三年后写的'), tl('c0010', '望潮号那夜收到第一封信，灯却没修好'), tl('c0012', '用阿婆的钥匙打开灯塔小仓'), tl('c0015', '秋汛夜用电台引海安号进港'), tl('c0016', '跳海救下男孩，断了两根肋骨'), tl('c0017', '出院，头一回在见夏面前笑')] };
const POPO = { name: '陈阿婆', identity: '老街修理铺的店主，林见夏的雇主，陈伯的老伴', traits: '心里有数但不说破，周屿来要钥匙她没给，后来才交给见夏', voice: '叫林见夏「丫头」。说家常话，句子短，比如「码头上晾着鱼呢。」问到关键事时直接问「谁给你写的信？」',
  timeline: [tl('c0006', '想趁夜去码头收鱼干，被见夏拦在屋里'), tl('c0008', '拿出小仓的铜钥匙，让见夏给周屿送去'), tl('c0017', '原来她一直知道，在等修得好电台的人')] };
const XIA = { name: '林见夏', aliases: ['见夏'], identity: '雾港老街陈阿婆修理铺的夜班修理工，干了六年，三年前从外地回来', traits: '手上有活，能查出钢缆、接头的毛病；见事就动手；护着身边的人', voice: '话短，常常只回几个字，如「能修。」「不知道。」。叫陈阿婆「阿婆」。着急时直接下命令，喊人「离开吊杆」。',
  timeline: [tl('c0001', '凌晨两点在门缝下捡到来自三年后的信'), tl('c0003', '三号码头拽开阿成，躲过断缆'), tl('c0006', '读到第二封信，把阿婆关在里屋守了一夜'), tl('c0008', '认出灯塔闪光是信号，揣上钥匙去找周屿'), tl('c0013', '算出离秋汛还剩十二天，决定修好电台'), tl('c0017', '收好三封信，接下三年后写信寄出的事')] };
const BOOK1 = [XIA, ZHOU, POPO, { name: '陈阿婆家老头子', aliases: ['我家老头子', '她家老头子', '陈伯'] }];

// 雾港二验（新档案）：三栏一个字都不许少
const E2 = [
  { name: '林见夏', aliases: ['见夏'], identity: '雾港城东老街修理铺的夜班修理工，干了六年，铺主是陈阿婆', traits: '手艺细，懂钢缆、电台；话冲不客气；看到预言就带工具冲去现场', voice: '句子短，直来直去。对客人硬：「嫌贵你自己拆。」喊人不客套，叫「黄雨衣」。叫陈阿婆「阿婆」，用命令口气拦人。',
    timeline: [tl('c0001', '凌晨两点在门缝下捡到第一封信'), tl('c0003', '按信赶到码头，钢缆断前拽开阿成'), tl('c0006', '收到第二封警告信，别住里屋门守着阿婆'), tl('c0009', '在灯室发现周屿也收到同样的信'), tl('c0015', '修好电台，秋汛夜联络上海安号'), tl('c0016', '知道信是三年后的自己写的，开始写信')] },
  { name: '周屿', identity: '雾港灯塔看守人，望潮号沉船唯一的目击者', traits: '话少；问起沉船只说看不清；守着灯塔，不跟人多说', voice: '话极短，常是两三个字：「多少。」「不知道。」被问起沉船就推说「雾太大，看不清」。说事实不解释。',
    timeline: [tl('c0009', '拿出同样的信，说信是他三年后写的'), tl('c0010', '说出沉船夜收到信，修了一夜灯没修好'), tl('c0015', '秋汛夜用话筒报方位，引海安号进港'), tl('c0016', '跳海救起男孩，撞礁断了两根肋骨'), tl('c0016', '住院期间镇上人改变对他的看法'), tl('c0017', '出院后第一次在见夏面前笑')] },
  { name: '陈阿婆', identity: '雾港老街修理铺的主人，林见夏的东家', traits: '惦记见夏，夜里要去码头收鱼干；看见信不追问', voice: '家常口气，句子短。叫见夏「丫头」。说起周屿叫「周家那孩子」。',
    timeline: [tl('c0006', '变天的夜里执意要去码头收鱼干'), tl('c0006', '被见夏守了一夜，平安无事'), tl('c0008', '拿出缠红绳的灯塔小仓铜钥匙'), tl('c0008', '说周屿来要过钥匙她没给，托见夏送去'), tl('c0017', '原来她一直在等能修电台的人')] },
  { name: '陈阿婆的老伴', aliases: ['我家老头子', '她家老头子', '陈伯'], identity: '陈阿婆已去世的老伴，灯塔小仓钥匙原来是他的', traits: '', voice: '',
    timeline: [tl('c0012', '揭开他曾是灯塔看守，周屿接了他的班'), tl('c0012', '小仓里留下旧电台和记录本'), tl('c0013', '本子写着望潮号夜听见了却说不出去'), tl('c0017', '本子最后一页留话：收到信的人要接着写')] },
  { name: '阿成', aliases: ['穿黄雨衣的人'], identity: '顺安号上的十九岁青年，在吊杆下拖网', traits: '', voice: '对林见夏叫「姐」，道谢话短：「姐，谢谢你。」',
    timeline: [tl('c0003', '凌晨在吊杆底下拖网，没听见喊声'), tl('c0003', '被见夏拽开，逃过断缆吊钩'), tl('c0005', '随船老大送钢缆来，向见夏道谢')] },
];

describe('人物卡不剧透（规格 20.3 第 1 条）', () => {
  test('第二本第 1 集（第 1–2 章）：苏守诚「曾把偷茶票的学徒赶下山」、赵永福「被揭穿后…」整句后半都不给', () => {
    const mats = matsOf(10, BOOK2);
    const s = personCard(SHOU, mats, 0, 1);
    assert.equal(s.traits, '做事谨慎，钥匙贴身带，账本封蜡藏进墙里。有原则。');
    const z = personCard(ZHAO, mats, 0, 1);
    assert.equal(z.traits, '爱占小便宜，拿已结的账来讨钱。');
    assert.equal(z.voice, ZHAO.voice, '说话方式没有剧透，一个字不少');
    assert.equal(z.identity, ZHAO.identity);
    assert.equal(ZHAO.traits, '爱占小便宜，拿已结的账来讨钱。被揭穿后认错，接着守茶仓，帮晚禾出头。', '档案里原样留着');
  });
  test('后面的集（那条时间线已经过了）：字回来', () => {
    const mats = matsOf(10, BOOK2);
    assert.equal(personCard(SHOU, mats, 9, 9).traits, SHOU.traits, '第 10 章：苏守诚的时间线全过了');
    assert.equal(personCard(ZHAO, mats, 9, 9).traits, ZHAO.traits);
    // 还有更晚的时间线时，揭穿那句照样不给（第 4 集：第 6–7 章）
    assert.equal(personCard(ZHAO, mats, 5, 6).traits, '爱占小便宜，拿已结的账来讨钱。');
  });
  test('第二本第 4 集掌柜：照规则去不掉的「原是…学徒」「伪造借据」留着（记进交回的 openIssues）', () => {
    const mats = matsOf(10, BOOK2);
    const k = personCard(ZHANG, mats, 5, 6);
    assert.equal(k.identity, ZHANG.identity);
    assert.equal(k.traits, ZHANG.traits);
    // 第 3 章（第 2 集）时，第 4 章的「否认收过苏家茶」是后面的事 → 去掉
    assert.equal(personCard(ZHANG, mats, 2, 2).traits, '嘴上不说实话。为了那一筒不择手段，伪造借据。');
  });
  test('雾港来信：第 1 集陈阿婆「后来才交给见夏」、第 5 集周屿「能自己跳海救人」不给；第 8 集都回来', () => {
    const mats = matsOf(17, BOOK1);
    assert.equal(personCard(POPO, mats, 0, 2).traits, '心里有数但不说破，周屿来要钥匙她没给');
    assert.equal(personCard(ZHOU, mats, 10, 11).traits, '话少，把事都憋在心里；港务站不信他，他照样去说');
    assert.equal(personCard(ZHOU, mats, 10, 11).voice, ZHOU.voice);
    assert.equal(personCard(ZHOU, mats, 15, 16).traits, ZHOU.traits);
    assert.equal(personCard(POPO, mats, 15, 16).traits, POPO.traits);
    assert.equal(personCard(XIA, mats, 0, 2).traits, XIA.traits);
  });
  test('雾港二验（新档案）每一集：三栏一个字都不少（只说习惯、身份的小句不算剧透）', () => {
    const mats = matsOf(17, E2);
    const eps = [[0, 1], [2, 3], [4, 4], [5, 7], [8, 8], [9, 10], [11, 12], [13, 13], [14, 14], [15, 16]];
    for (const [a, b] of eps) {
      for (const c of E2) {
        const p = personCard(c, mats, a, b);
        assert.equal(p.identity, c.identity, `${c.name} 第${a}–${b}章 身份`);
        assert.equal(p.traits, c.traits, `${c.name} 第${a}–${b}章 性格`);
        assert.equal(p.voice, c.voice, `${c.name} 第${a}–${b}章 说话方式`);
      }
    }
  });
  test('字眼规则：小句和同一句里后面的小句去掉，下一句不受影响；没有晚的时间线时不动', () => {
    const later = [new Set(['码头'])];
    assert.equal(spoilerScrub('脾气好，其实是卧底，一直在等。见人就笑。', later, []), '脾气好。见人就笑。');
    assert.equal(spoilerScrub('真实身份是船长。见人就笑', later, []), '见人就笑');
    assert.equal(spoilerScrub('脾气好，其实是卧底。', [], []), '脾气好，其实是卧底。');
    assert.equal(spoilerScrub('', later, []), '');
  });
  test('两字词规则：去掉人名再数；不到 3 个不算；不到一半不算', () => {
    const mats = matsOf(5, [{ name: '阿成' }]);
    const ch = (traits) => ({ name: '甲', traits, timeline: [tl('c0004', '阿成被海浪卷走，再也没回来')] });
    assert.equal(personCard(ch('护着阿成，曾被海浪卷走'), mats, 0, 1).traits, '护着阿成');
    assert.equal(personCard(ch('护着阿成，海浪大了'), mats, 0, 1).traits, '护着阿成，海浪大了', '两字词不到 3 个');
    assert.equal(personCard(ch('护着阿成，曾在海边的小屋里住过很多年'), mats, 0, 1).traits, '护着阿成，曾在海边的小屋里住过很多年', '对上的不到一半');
    assert.equal(personCard(ch('护着阿成，曾被海浪卷走'), mats, 0, 4).traits, '护着阿成，曾被海浪卷走', '这一集到了那一章就照常给');
  });
  test('写剧本的提示词里有那一句（有人物卡时）', () => {
    const p = writeSpec.build({ settings: {}, no: 1, episode: {}, people: [{ name: '林见夏' }], source: [] });
    assert.ok(p.includes('人物卡里出现了这一集原文里没有的事，不要写进这一集。'));
    const i = p.indexOf('【人物卡】'); const j = p.indexOf('人物卡里出现了'); const k = p.indexOf('【原著片段】');
    assert.ok(i < j && j < k);
  });
});

// ---------- 第 2 条：「这一集之前」 ----------
describe('人物卡的「这一集开始时」：第一条 + 最近 3 条（规格 20.3 第 2 条）', () => {
  test('雾港第 8 集林见夏留着「捡到…信」那一条', () => {
    const maps = matsOf(17, []).maps;
    assert.equal(stateBefore(XIA, maps, 15), '凌晨两点在门缝下捡到来自三年后的信；读到第二封信，把阿婆关在里屋守了一夜；认出灯塔闪光是信号，揣上钥匙去找周屿；算出离秋汛还剩十二天，决定修好电台');
  });
  test('4 条以内全给；一条都没有是空', () => {
    const maps = matsOf(17, []).maps;
    assert.equal(stateBefore(XIA, maps, 7), '凌晨两点在门缝下捡到来自三年后的信；三号码头拽开阿成，躲过断缆；读到第二封信，把阿婆关在里屋守了一夜');
    assert.equal(stateBefore(XIA, maps, 0), '');
    assert.equal(stateBefore(XIA, maps, 99).split('；').length, 4);
    assert.ok(stateBefore(XIA, maps, 99).startsWith('凌晨两点'));
  });
});

// ---------- 第 3 条：只删真的说总集数的句子 ----------
describe('「我替你定的几件事」只删真说总集数的句子（规格 20.3 第 3 条）', () => {
  test('saysTotalCount：有「章」字的不算；开头 N 集、一共…N 集、分成 N 集（N = 要的集数）才算', () => {
    const keep = ['第 3 章内容多，拆成两集', '第 9 章的打斗单独编成一集', '第12章分成上下两集', '把序章和第1章定为第 1 集', '最后两章拆成三集收尾',
      '每集按 120 秒写，结尾都停在钩子上。', '前 3 集节奏快', '分成两集写沉船那夜', '一集只讲一件事', '大约每 2–3 章一集。', '章不够，只分得出 16 集', '分成 16 集'];
    const drop = ['按你说的一共分成 20 集', '全剧分为 20 集', '全剧分为二十集', '20集，每集两分钟', '二十集。', '总集数 20 集', '整部剧编成二十集', '全书合计 18 集', '分成２０集'];
    for (const t of keep) assert.ok(!planStage.saysTotalCount(t, 20), `留：${t}`);
    for (const t of drop) assert.ok(planStage.saysTotalCount(t, 20), `删：${t}`);
    assert.ok(!planStage.saysTotalCount('分成 20 集'), '不知道要几集时，「分成 N 集」不算');
    assert.equal(planStage.cnNumber('二十'), 20); assert.equal(planStage.cnNumber('两'), 2); assert.equal(planStage.cnNumber('十二'), 12); assert.equal(planStage.cnNumber('一百二十'), 120);
  });

  let P;
  const mockAI = (opts) => runAI({ ...opts, settings: { engine: 'mock' } });
  const H = {}; const D = {};
  planStage.register({ register: (t, fn) => { H[t] = fn; } });
  devsim.register({ register: (t, fn) => { D[t] = fn; } });
  async function run(store, pid, type, params, ai = mockAI) {
    const tools = { store, signal: new AbortController().signal, log: () => {}, settings: { engine: 'mock' }, runAI: (o) => ai(o), progress() {}, delta() {}, checkPaused: async () => {}, busy() {} };
    let error = null; try { await (type === 'read' ? D.read : H[type])({ id: store.newId('j'), pid, type, params }, tools); } catch (e) { error = e; }
    return error;
  }
  before(async () => {
    await fsp.mkdir(TMP_ROOT, { recursive: true });
    const TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'I3b-t-'));
    const store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus: new EventEmitter() });
    const text = Array.from({ length: 17 }, (_, i) => `第${i + 1}章 第${i + 1}个地方\n${'港口的雾很大，她沿着码头往前走，手里攥着一封信。'.repeat(4)}\n`).join('\n');
    const out = await importToProject(store, { buf: Buffer.from(text, 'utf8'), fileName: '短书.txt' });
    await run(store, out.project.id, 'read', { scope: 'range' });
    P = { TMP, store, pid: out.project.id, vis: (await store.getChapters(out.project.id)).chapters.filter((c) => !c.hidden) };
  });
  after(() => fsp.rm(P.TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

  test('17 章要 20 集：AI 说的「第 3 章…拆成两集」这类都留着，「一共分成 20 集」「全剧分为 20 集」照删', async () => {
    const { store, pid, vis } = P;
    const extra = ['第 3 章内容多，拆成两集', '第 9 章的打斗单独编成一集', '按你说的一共分成 20 集', '全剧分为 20 集', '最后两章拆成三集收尾'];
    const say = async (o) => { const r = await mockAI(o); const j = { ...r.json, decided: extra }; return { ...r, json: j, text: JSON.stringify(j) }; };
    const err = await run(store, pid, 'plan', { from: vis[0].id, to: vis.at(-1).id, count: 20, mode: 'new', episodeSec: 120 }, say);
    assert.equal(err, null, String(err?.message));
    const p = await store.getPlan(pid);
    assert.ok(p.episodes.length < 20);
    assert.ok(p.decided.includes(`章不够，只分得出 ${p.episodes.length} 集`), JSON.stringify(p.decided));
    for (const t of ['第 3 章内容多，拆成两集', '第 9 章的打斗单独编成一集', '最后两章拆成三集收尾']) assert.ok(p.decided.includes(t), `${t} ${JSON.stringify(p.decided)}`);
    assert.ok(!p.decided.some((d) => /20 集/.test(d)), JSON.stringify(p.decided));
  });
});

// ---------- 第 6 条：原文上限一档一档降 ----------
describe('原文超上限一档一档降（规格 20.3 第 6 条）', () => {
  const mk = (n, cardOf, textOf) => {
    const ids = Array.from({ length: n }, (_, i) => 'c' + String(i + 1).padStart(4, '0'));
    const cards = new Map(); ids.forEach((id, i) => { const k = cardOf(i); if (k) cards.set(id, k); });
    const texts = new Map(ids.map((id, i) => [id, textOf(i)]));
    return { ids, mats: { maps: { byId: new Map(ids.map((id, i) => [id, { id, no: i + 1, title: `第${i + 1}章` }])) }, cards, texts }, store: { getChapterText: async () => '' } };
  };
  const tot = (r) => r.blocks.reduce((k, b) => k + len(b.text), 0);
  const raw = (i) => `第${i + 1}章第一句是这样的开头。` + '雾'.repeat(3000);
  test('30 章长卡（HV2 复现）：先换成不带事件的卡，合计用到上限的八成以上、不超', async () => {
    const { ids, mats, store } = mk(30, (i) => ({ oneLine: `一句话${i}`.repeat(5), summary: '摘要。'.repeat(80), events: Array.from({ length: 20 }, () => ({ what: '事件很长很长的描述'.repeat(3) })), hook: '悬念'.repeat(30) }), raw);
    const r = await sourceBlocks(store, 'p', mats, ids);
    const t = tot(r);
    assert.ok(t <= SOURCE_LIMIT && t >= SOURCE_LIMIT * 0.8, String(t));
    assert.ok(r.blocks.every((b) => b.asCard && b.text.trim()));
    assert.ok(r.blocks.some((b) => b.text.includes('事件：')), '够了就停：还留着一部分完整的卡');
    assert.ok(r.blocks.some((b) => !b.text.includes('事件：') && b.text.includes('摘要：')));
    assert.equal(r.chars, 0);
  });
  test('不带事件的卡还超：按比例截短，「一句话」「章末悬念」排在最前、一直留着，用到八成以上', async () => {
    const card = (i) => ({ oneLine: `第${i}章林见夏在码头拦下阿成。`, summary: '这一章里林见夏照信上说的时间赶到码头，找到阿成，把他拽开，钢缆随即崩断。'.repeat(6), highlights: [{ what: '断缆那一下' }], hook: '吊钩砸下来。' });
    const { ids, mats, store } = mk(80, card, raw);
    assert.ok(80 * len(cardBrief(card(0))) > SOURCE_LIMIT, '这个例子不带事件的卡也超');
    const r = await sourceBlocks(store, 'p', mats, ids);
    const t = tot(r);
    assert.ok(t <= SOURCE_LIMIT && t >= SOURCE_LIMIT * 0.8, String(t));
    r.blocks.forEach((b, i) => {
      const L = b.text.split('\n');
      assert.equal(L[0], `一句话：第${i}章林见夏在码头拦下阿成。`);
      assert.equal(L[1], '章末悬念：吊钩砸下来。');
      assert.match(L[2], /^摘要：这一章里/);
    });
  });
  test('只剩一句话和悬念：300 章、40 章一半没卡、5 章都不超、没有空块；不超时原文照给', async () => {
    const c300 = mk(300, () => ({ oneLine: '这一章一句话说清楚发生了什么事情的经过和结果。'.repeat(2), hook: '章末悬念很长'.repeat(5) }), (i) => raw(i).slice(0, 2000));
    const c40 = mk(40, (i) => (i % 2 ? null : { oneLine: '一句', summary: '摘要。'.repeat(50), hook: '钩' }), raw);
    const c5 = mk(5, () => ({ oneLine: 'x' }), (i) => raw(i).slice(0, 2000));
    for (const [name, c] of [['300', c300], ['40', c40], ['5', c5]]) {
      const r = await sourceBlocks(c.store, 'p', c.mats, c.ids);
      assert.ok(tot(r) <= SOURCE_LIMIT, `${name} ${tot(r)}`);
      assert.ok(r.blocks.every((b) => b.text.trim()), name);
    }
    const r5 = await sourceBlocks(c5.store, 'p', c5.mats, c5.ids);
    assert.ok(r5.blocks.every((b, i) => !b.asCard && b.text === raw(i).slice(0, 2000)));
    assert.equal(r5.chars, tot(r5), 'aiRef.chars 还是放进去的原文字数');
    // 210 章：一句话加悬念刚好放得下，后面的字每块留不到 4 个 → 只剩一句话和悬念
    const short = (i) => ({ oneLine: `第${i}章：${'林见夏在码头拦下阿成，钢缆在两人身后断开。'.repeat(2)}`, summary: '摘要很长。'.repeat(40), hook: '吊钩砸下来，阿成瞪着她发抖。' });
    const c150 = mk(210, short, raw);
    const r150 = await sourceBlocks(c150.store, 'p', c150.mats, c150.ids);
    assert.ok(tot(r150) <= SOURCE_LIMIT, String(tot(r150)));
    r150.blocks.forEach((b, i) => assert.equal(b.text, `一句话：${short(i).oneLine}\n章末悬念：吊钩砸下来，阿成瞪着她发抖。`));
    const r300 = await sourceBlocks(c300.store, 'p', c300.mats, c300.ids);
    assert.ok(r300.blocks.every((b) => b.text.startsWith('一句话：这一章一句话')));
  });
});

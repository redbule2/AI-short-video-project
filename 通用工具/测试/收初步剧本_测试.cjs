'use strict';
/* .agents/skills/annotate-live/pf-intake.js：小说改编的剧本送进流水线（2026-12-14 他定「把小说改编对接到流水线」，方案他看过点了「照这个做」）。
   一集一段当初步剧本收进来；每一段现在什么样 → 这回怎么办（规格 3.2 那张表每一行）、真写时怎么写（3.3）、坏请求、两回同时送，
   最后起一回真的 server.js（临时总文件夹、8880–8899 里空着的端口）走一遍 HTTP。
   读写都在系统临时目录里新建的总文件夹，不碰真项目、不叫 AI。node --test 通用工具/测试/收初步剧本_测试.cjs */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const TOOLS = path.resolve(__dirname, '..');
const SKILL = path.resolve(__dirname, '../../.agents/skills/annotate-live');
const makeIntake = require(path.join(SKILL, 'pf-intake.js'));
const makeDrafts = require(path.join(SKILL, 'draft-store.js'));
const sha = s => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
const plain = x => JSON.parse(JSON.stringify(x));
const BOOK = { 改编: 'p_t50qdy', 书: '赛博龙王' };
const PJ = '赛博龙王';

/* 一集：第 no 集 → 第no-1段 */
const ep = (no, text = '【第1场　弦的小屋　夜　内】\n\n弦抬头。\n', 名 = '第' + no + '集') => ({ 段: no + '-1', 集: no, 名, 指纹: sha(text), 文本: text });
/* 临时总文件夹；files：项目/<PJ>/ 里的路径 → 字（流水线.json 给对象就写成 JSON；以 / 结尾的是文件夹） */
async function setup(t, files = {}, { project = PJ, make = true } = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), '收初步剧本测试-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const P = (...rel) => path.join(root, '项目', project, ...rel.join('/').split('/'));
  if (make) for (const d of ['提示词', '资产', '成片', '定稿的剧本', '历史记录']) await fsp.mkdir(P(d), { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    if (rel.endsWith('/')) { await fsp.mkdir(P(rel), { recursive: true }); continue; }
    await fsp.mkdir(path.dirname(P(rel)), { recursive: true });
    await fsp.writeFile(P(rel), typeof body === 'string' ? body : JSON.stringify(body, null, 2) + '\n');
  }
  const logs = [];
  const drafts = makeDrafts({ ROOT: root });
  const intake = makeIntake({ ROOT: root, TOOLS, log: m => logs.push(m), withLocks: drafts.withLocks });
  const run = body => intake.run({ 项目: PJ, 来自: BOOK, ...body });
  const read = rel => fs.readFileSync(P(rel), 'utf8');
  const flow = () => JSON.parse(read('定稿的剧本/流水线.json'));
  const has = rel => fs.existsSync(P(rel));
  return { root, P, run, intake, logs, read, flow, has };
}
const FLOW = rows => ({ 梗概: '', 人物: [], 场景: '', 场景图: [], 道具: [], 场: rows, 可用: {} });
/* 上回送来的那一行（自己的） */
const mineRow = (no, text, extra = {}) => ({ 段: no + '-1', 名: '第' + no + '集', 人物: [], 道具: [], 场景图: [], 表达: '', 段落: [], 定稿: '', 剧本定稿: '', 先写提示词: true,
  来源: { ...BOOK, 集: no, 名: '第' + no + '集', 指纹: sha(text), 时间: '2026-12-14 10:00:00' }, ...extra });
const OLD = '【第1场】\n\n旧的戏。\n';
const one = r => plain(r.段[0]);
const act = (做, 为什么, 自己的 = false, 段 = '1-1', 集 = 1) => ({ 段, 集, 做, 自己的, 为什么 });

/* ---------- 规格 3.2 那张表：每一行至少一个 ---------- */
test('没有行：出过片（成片、历史记录/成片 都算）→ 不动', async t => {
  for (const where of ['成片/第1-1段/1-5.mp4', '历史记录/成片/第1-1段/1-5.webm']) {
    const s = await setup(t, { [where]: 'v', '提示词/第1-1段/1-5.txt': '稿' });
    assert.deepEqual(one(await s.run({ 试: true, 段: [ep(1)] })), act('不动', '这一段已经出过片'), where);
  }
});

test('没有行：有提示词、有老剧本（docx）、有初步剧本 → 不动，这个段号已经有别的剧本', async t => {
  for (const f of ['提示词/第1-1段/1-5.txt', '定稿的剧本/第1-1段/第1-1段_剧本.docx', '提示词/第1-1段/初步剧本.txt', '提示词/第1-1段/自由稿.txt']) {
    const s = await setup(t, { [f]: '有字' });
    assert.deepEqual(one(await s.run({ 试: true, 段: [ep(1)] })), act('不动', '这个段号已经有别的剧本'), f);
  }
});

test('没有行，别的都没有（空的初步剧本、它的写稿资料、藏起来的、半截的不算）→ 新建', async t => {
  const s = await setup(t, { '提示词/第1-1段/初步剧本.txt': '', '提示词/第1-1段/初步剧本_写稿.json': '{}', '提示词/第1-1段/.DS_Store': 'x', '提示词/第1-1段/初步剧本.txt.antou-tmp': 'x', '定稿的剧本/流水线.json': FLOW([]) });
  assert.deepEqual(one(await s.run({ 试: true, 段: [ep(1)] })), act('新建', '流水线里还没有'));
});

test('有行、不是自己的（别的书、别的集、人自己加的）：出过片 → 出过片；其余 → 别的剧本', async t => {
  const rows = [mineRow(1, OLD, { 来源: { ...BOOK, 改编: 'p_other', 集: 1 } }), mineRow(2, OLD, { 来源: { ...BOOK, 集: 9 } }), { 段: '3-1', 名: '人加的', 先写提示词: true, 段落: [] }, { 段: '4-1', 名: '人加的' }];
  const s = await setup(t, { '定稿的剧本/流水线.json': FLOW(rows), '成片/第4-1段/1.mp4': 'v' });
  const r = await s.run({ 试: true, 段: [ep(1), ep(2), ep(3), ep(4)] });
  assert.deepEqual(plain(r.段), [act('不动', '这个段号已经有别的剧本', false, '1-1', 1), act('不动', '这个段号已经有别的剧本', false, '2-1', 2), act('不动', '这个段号已经有别的剧本', false, '3-1', 3), act('不动', '这一段已经出过片', false, '4-1', 4)]);
});

test('自己的：出过片、写了提示词、提炼过分镜（剧本定稿、定稿、段落）、不是写初步剧本的段 → 不动，各说各的', async t => {
  const rows = [mineRow(1, OLD), mineRow(2, OLD), mineRow(3, OLD, { 剧本定稿: '2026-12-14 11:00:00' }), mineRow(4, OLD, { 定稿: '2026-12-14 11:00:00' }), mineRow(5, OLD, { 段落: [{ 写什么: 'x', 作用: '' }] }), mineRow(6, OLD, { 先写提示词: false })];
  const files = { '定稿的剧本/流水线.json': FLOW(rows), '历史记录/成片/第1-1段/1.mov': 'v', '提示词/第2-1段/1-3.txt': '稿' };
  for (let i = 1; i <= 6; i++) files['提示词/第' + i + '-1段/初步剧本.txt'] = OLD;
  const s = await setup(t, files);
  const r = await s.run({ 试: true, 段: [1, 2, 3, 4, 5, 6].map(n => ep(n)) });
  assert.deepEqual(plain(r.段).map(x => [x.做, x.自己的, x.为什么]), [
    ['不动', true, '这一段已经出过片'], ['不动', true, '这一段已经写了提示词'], ['不动', true, '这一段已经提炼过分镜'],
    ['不动', true, '这一段已经提炼过分镜'], ['不动', true, '这一段已经提炼过分镜'], ['不动', true, '这个段号已经有别的剧本']]);
});

test('自己的：人在流水线里改过初步剧本 → 不动', async t => {
  const s = await setup(t, { '定稿的剧本/流水线.json': FLOW([mineRow(1, OLD)]), '提示词/第1-1段/初步剧本.txt': OLD + '人加的一句。\n' });
  assert.deepEqual(one(await s.run({ 试: true, 段: [ep(1, '新的戏\n')] })), act('不动', '你在流水线里改过这一段的初步剧本', true));
});

test('自己的：稿和这回一样、名字也一样（或人改过名）→ 一样；名字变了而人没改过名 → 更新', async t => {
  const s = await setup(t, { '定稿的剧本/流水线.json': FLOW([mineRow(1, OLD), mineRow(2, OLD, { 名: '人起的名' }), mineRow(3, OLD)]),
    '提示词/第1-1段/初步剧本.txt': OLD, '提示词/第2-1段/初步剧本.txt': OLD, '提示词/第3-1段/初步剧本.txt': OLD });
  const r = await s.run({ 试: true, 段: [ep(1, OLD), ep(2, OLD, '新集名'), ep(3, OLD, '新集名')] });
  assert.deepEqual(plain(r.段).map(x => x.做 + '：' + x.为什么), ['一样：送过了，没变', '一样：送过了，没变', '更新：送过，后来剧本改了']);
});

test('自己的：字变了、稿没了（没有文件、空文件）→ 更新', async t => {
  const s = await setup(t, { '定稿的剧本/流水线.json': FLOW([mineRow(1, OLD), mineRow(2, OLD), mineRow(3, OLD)]), '提示词/第1-1段/初步剧本.txt': OLD, '提示词/第3-1段/初步剧本.txt': '' });
  const r = await s.run({ 试: true, 段: [ep(1, '新的\n'), ep(2, OLD), ep(3, OLD)] });
  assert.deepEqual(plain(r.段).map(x => x.做), ['更新', '更新', '更新']);
  assert.deepEqual(r.人物, []);
});

test('试：什么都不建、不改；文本可以不带；项目不在时全是新建、有项目 false', async t => {
  const s = await setup(t, {}, { make: false });
  const seg = ep(1); delete seg.文本;
  const r = await s.run({ 试: true, 人物: [{ 名: '弦', 描写: '十九岁' }, { 名: ' 弦 ' }, { 名: '  ' }], 段: [seg] });
  assert.deepEqual(plain(r), { 项目: PJ, 有项目: false, 建了项目: false, 段: [act('新建', '流水线里还没有')], 人物: ['弦'] });
  assert.ok(!fs.existsSync(path.join(s.root, '项目')));
  assert.deepEqual(s.logs, []);
});

/* ---------- 规格 3.3：真写 ---------- */
test('项目不在：没带 新建 → 404；带了 → 建五个文件夹、写初步剧本、加一行（不写剧本定稿、定稿）、人物进表尾', async t => {
  const s = await setup(t, {}, { make: false });
  await assert.rejects(s.run({ 段: [ep(1)] }), e => e.status === 404 && e.message === '没有这个项目');
  const text = '【第1场　天台　黄昏　外】\n\n弦：“你是谁？”\n';
  const r = await s.run({ 新建: true, 人物: [{ 名: '弦', 描写: '十九岁的女孩' }], 段: [ep(2, text, '觉醒'), ep(1)] });
  assert.deepEqual(plain(r), { 项目: PJ, 有项目: false, 建了项目: true, 段: [act('新建', '流水线里还没有', false, '2-1', 2), act('新建', '流水线里还没有')], 人物: ['弦'] });
  for (const d of ['提示词', '资产', '成片', '定稿的剧本', '历史记录']) assert.ok(s.has(d), d);
  assert.equal(s.read('提示词/第2-1段/初步剧本.txt'), text);
  const f = s.flow();
  assert.deepEqual(Object.keys(f), ['梗概', '人物', '场景', '场景图', '道具', '场', '可用']);
  assert.deepEqual(f.人物, [{ 名: '弦', 描写: '十九岁的女孩', 资产: '' }]);
  assert.deepEqual(f.场.map(x => x.段), ['1-1', '2-1'], '照段号排');
  const row = f.场[1];
  assert.match(row.来源.时间, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual({ ...row, 来源: { ...row.来源, 时间: 'T' } }, { 段: '2-1', 名: '觉醒', 人物: [], 道具: [], 场景图: [], 表达: '', 段落: [], 定稿: '', 剧本定稿: '', 先写提示词: true,
    来源: { 改编: 'p_t50qdy', 书: '赛博龙王', 集: 2, 名: '觉醒', 指纹: sha(text), 时间: 'T' } });
  assert.deepEqual(s.logs, ['收初步剧本：项目「赛博龙王」新建 2 段、更新 0 段（小说改编《赛博龙王》）']);
  assert.ok(!fs.readdirSync(s.P('提示词/第2-1段')).some(n => /antou-tmp/.test(n)), '没留半截文件');
});

test('项目在：带 新建 也照用、不报错；只差大小写的用盘上的名字', async t => {
  const s = await setup(t, {}, { project: 'Abc' });
  const r = await s.intake.run({ 项目: ' aBC ', 新建: true, 来自: BOOK, 段: [ep(1)] });
  assert.equal(r.项目, 'Abc');
  assert.equal(r.有项目, true);
  assert.equal(r.建了项目, false);
  assert.ok(fs.existsSync(path.join(s.root, '项目', 'Abc', '提示词', '第1-1段', '初步剧本.txt')));
  assert.deepEqual(fs.readdirSync(path.join(s.root, '项目')), ['Abc']);
});

test('更新：字变了的旧稿挪进历史记录再写新的；只是名字变了的不动文件；人没改过名才换名；别的字段、不认识的键原样留着', async t => {
  const NEW = '【第1场】\n\n新的戏。\n';
  const flow0 = { 说明: '流水线', 梗概: '梗概', 人物: [{ 名: '弦', 描写: '原来的', 资产: '资产/人物和道具/弦.png' }], 场景: '', 场景图: [], 道具: [], 可用: { a: '1' }, 怪东西: { 留着: true },
    场: [mineRow(1, OLD, { 风格: '电影感', 新键: [1] }), mineRow(2, OLD, { 名: '人起的名' }), mineRow(3, OLD), { 段: '0-5', 名: '人加的', 先写提示词: true }] };
  const s = await setup(t, { '定稿的剧本/流水线.json': flow0, '提示词/第1-1段/初步剧本.txt': OLD, '提示词/第1-1段/初步剧本_写稿.json': '{}', '提示词/第2-1段/初步剧本.txt': OLD, '提示词/第3-1段/初步剧本.txt': OLD });
  const t3 = fs.statSync(s.P('提示词/第3-1段/初步剧本.txt')).mtimeMs;
  const r = await s.run({ 人物: [{ 名: '弦', 描写: '新的描写' }, { 名: '龙王', 描写: '' }], 段: [ep(1, NEW, '新名'), ep(2, NEW, '新名'), ep(3, OLD, '新名')] });
  assert.deepEqual(plain(r.段).map(x => x.做), ['更新', '更新', '更新']);
  assert.deepEqual(plain(r.人物), ['龙王']);
  assert.equal(s.read('提示词/第1-1段/初步剧本.txt'), NEW);
  const hist = fs.readdirSync(s.P('历史记录/提示词/第1-1段'));
  assert.equal(hist.length, 1);
  assert.match(hist[0], /^初步剧本__\d{8}-\d{6}\.txt$/);
  assert.equal(s.read('历史记录/提示词/第1-1段/' + hist[0]), OLD);
  assert.ok(s.has('提示词/第1-1段/初步剧本_写稿.json'), '写稿资料不动');
  assert.equal(fs.statSync(s.P('提示词/第3-1段/初步剧本.txt')).mtimeMs, t3, '字没变：文件不动');
  assert.ok(!s.has('历史记录/提示词/第3-1段'));
  const f = s.flow();
  assert.deepEqual(f.怪东西, { 留着: true });
  assert.equal(f.说明, '流水线');
  assert.deepEqual(f.可用, { a: '1' });
  assert.deepEqual(f.人物, [{ 名: '弦', 描写: '原来的', 资产: '资产/人物和道具/弦.png' }, { 名: '龙王', 描写: '', 资产: '' }], '已有的行不改');
  assert.deepEqual(f.场.map(x => x.段), ['0-5', '1-1', '2-1', '3-1']);
  const [, a, b, c] = f.场;
  assert.equal(a.名, '新名'); assert.equal(a.风格, '电影感'); assert.deepEqual(a.新键, [1]);
  assert.equal(a.来源.指纹, sha(NEW)); assert.equal(a.来源.名, '新名');
  assert.equal(b.名, '人起的名', '人改过名：不换'); assert.equal(b.来源.名, '新名');
  assert.equal(c.名, '新名'); assert.equal(c.来源.指纹, sha(OLD));
  assert.equal(a.剧本定稿, ''); assert.equal(a.定稿, '');
  // 再送一回：全是一样，流水线.json 不写
  const before = fs.statSync(s.P('定稿的剧本/流水线.json')).mtimeMs, text = s.read('定稿的剧本/流水线.json');
  const again = await s.run({ 人物: [{ 名: '新人' }], 段: [ep(1, NEW, '新名'), ep(2, NEW, '新名'), ep(3, OLD, '新名')] });
  assert.deepEqual(plain(again.段).map(x => x.做), ['一样', '一样', '一样']);
  assert.deepEqual(again.人物, [], '没有新建、更新：人物也不加');
  assert.equal(fs.statSync(s.P('定稿的剧本/流水线.json')).mtimeMs, before);
  assert.equal(s.read('定稿的剧本/流水线.json'), text);
  assert.match(s.logs[1], /新建 0 段、更新 0 段/);
});

test('稿没了的更新：照样写回去；全是不动的不写流水线.json；老名字 自由稿.txt 的照它的名字换', async t => {
  const s = await setup(t, { '定稿的剧本/流水线.json': FLOW([mineRow(1, OLD), mineRow(2, OLD), mineRow(3, OLD)]), '提示词/第2-1段/自由稿.txt': OLD, '成片/第3-1段/1.mp4': 'v' });
  const r = await s.run({ 段: [ep(1, OLD), ep(2, '改了\n'), ep(3, '改了\n')] });
  assert.deepEqual(plain(r.段).map(x => x.做), ['更新', '更新', '不动']);
  assert.equal(s.read('提示词/第1-1段/初步剧本.txt'), OLD);
  assert.equal(s.read('提示词/第2-1段/自由稿.txt'), '改了\n');
  assert.ok(!s.has('提示词/第2-1段/初步剧本.txt'));
  assert.equal(fs.readdirSync(s.P('历史记录/提示词/第2-1段'))[0].replace(/\d/g, '0'), '自由稿__00000000-000000.txt');
  assert.ok(!s.has('提示词/第3-1段'), '不动的段：什么都不碰');
  const s2 = await setup(t, { '定稿的剧本/流水线.json': '{ "场": [], "人物": [] }', '成片/第1-1段/1.mp4': 'v' });
  await s2.run({ 人物: [{ 名: '弦' }], 段: [ep(1)] });
  assert.equal(s2.read('定稿的剧本/流水线.json'), '{ "场": [], "人物": [] }', '全是不动：流水线.json 一个字没动');
});

test('流水线.json 读不出来 → 409，没敢动；带 BOM 的照读', async t => {
  for (const bad of ['{ 坏了', '[]', '{"场": {}}']) {
    const s = await setup(t, { '定稿的剧本/流水线.json': bad });
    await assert.rejects(s.run({ 段: [ep(1)] }), e => e.status === 409 && e.message === '这个项目的流水线读不出来，没敢动', bad);
    await assert.rejects(s.run({ 试: true, 段: [ep(1)] }), e => e.status === 409);
    assert.ok(!s.has('提示词/第1-1段'));
  }
  const s = await setup(t, { '定稿的剧本/流水线.json': '\uFEFF' + JSON.stringify(FLOW([])) });
  assert.equal(one(await s.run({ 段: [ep(1)] })).做, '新建');
  assert.equal(s.flow().场.length, 1);
});

test('两回同时送：锁里重新读、重新定，只建一回', async t => {
  const s = await setup(t);
  const body = { 人物: [{ 名: '弦' }], 段: [ep(1), ep(2)] };
  const [a, b] = await Promise.all([s.run(body), s.run(body)]);
  assert.deepEqual([...a.段, ...b.段].map(x => x.做).sort(), ['一样', '一样', '新建', '新建']);
  const f = s.flow();
  assert.deepEqual(f.场.map(x => x.段), ['1-1', '2-1']);
  assert.deepEqual(f.人物.map(x => x.名), ['弦']);
});

/* ---------- 坏请求 ---------- */
test('坏请求：400，话说清是哪一样；路径落不出项目', async t => {
  const s = await setup(t);
  const bad = async (body, re) => assert.rejects(s.intake.run(body), e => e.status === 400 && re.test(e.message), JSON.stringify(body).slice(0, 80));
  const ok = { 项目: PJ, 来自: BOOK, 段: [ep(1)] };
  await bad(null, /JSON 对象/);
  await bad({ ...ok, 项目: '  ' }, /不能空着/);
  for (const p of ['..', '.改编', 'a/b', 'a\\b', '$x', '~$x', 'x.', 'x:y', 'con', 'a\u0001b', 'x'.repeat(61)]) await bad({ ...ok, 项目: p }, /项目名|Windows/);
  await bad({ ...ok, 试: 'yes' }, /试 只能是/);
  await bad({ ...ok, 来自: {} }, /来自\.改编/);
  await bad({ ...ok, 人物: [{ 描写: 'x' }] }, /人物/);
  await bad({ ...ok, 段: [] }, /至少一段/);
  await bad({ ...ok, 段: Array.from({ length: 401 }, (_, i) => ep(i + 1)) }, /最多送 400 段/);
  for (const seg of ['../1', '第1段', '1-', '']) await bad({ ...ok, 段: [{ ...ep(1), 段: seg }] }, /段号不对/);
  await bad({ ...ok, 段: [ep(1), { ...ep(1), 段: '１－１' }] }, /送了两回/);
  await bad({ ...ok, 段: [{ ...ep(1), 集: 0 }] }, /集号/);
  await bad({ ...ok, 段: [{ ...ep(1), 名: 'x'.repeat(61) }] }, /最多 60 个字/);
  await bad({ ...ok, 段: [{ ...ep(1), 指纹: 'abc' }] }, /指纹不对/);
  await bad({ ...ok, 段: [{ ...ep(1), 文本: '  ' }] }, /没带剧本的字/);
  await bad({ ...ok, 段: [{ ...ep(1), 文本: '别的字' }] }, /和指纹对不上/);
  const big = 'x'.repeat(300001);
  await bad({ ...ok, 段: [{ ...ep(1), 文本: big, 指纹: sha(big) }] }, /太长/);
  assert.ok(!s.has('提示词/第1-1段'), '一样都没写');
});

test('handle：只认 POST（405）；坏 JSON 400；太大 413', async t => {
  const s = await setup(t);
  const httpErr = (status, msg) => Object.assign(new Error(msg), { status });
  const call = (method, readBody) => s.intake.handle({ method }, {}, new URL('http://x/api/pf-intake'), { json: (res, o) => o, readBody, httpErr });
  await assert.rejects(call('GET', async () => Buffer.alloc(0)), e => e.status === 405);
  await assert.rejects(call('POST', async () => Buffer.from('{坏')), e => e.status === 400 && /JSON/.test(e.message));
  await assert.rejects(call('POST', async (req, limit) => { assert.equal(limit, 32 * 1024 * 1024); throw httpErr(413, '太大了'); }), e => e.status === 413 && /32 MB/.test(e.message));
  const r = await call('POST', async () => Buffer.from(JSON.stringify({ 项目: PJ, 来自: BOOK, 试: true, 段: [ep(1)] })));
  assert.equal(r.段[0].做, '新建');
});

/* ---------- 真的 server.js ---------- */
const portFree = port => new Promise(resolve => { const s = net.createServer(); s.once('error', () => resolve(false)); s.listen(port, '127.0.0.1', () => s.close(() => resolve(true))); });
async function freePort() { for (let p = 8880; p <= 8899; p++) if (await portFree(p)) return p; throw new Error('8880–8899 都被占了'); }
function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const buf = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
    const r = http.request({ host: '127.0.0.1', port, path: encodeURI(p), method, headers: { 'X-Antou': '1', Host: '127.0.0.1:' + port, ...(buf ? { 'Content-Type': 'application/json', 'Content-Length': buf.length } : {}) } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('error', reject);
    r.end(buf);
  });
}
test('真的 server.js：第 35 版，POST /api/pf-intake 收进来；别的方法 405；没有项目 404', { timeout: 60e3 }, async t => {
  const s = await setup(t);
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(SKILL, 'server.js')], { cwd: os.tmpdir(), stdio: 'ignore', windowsHide: true,
    env: { ...process.env, ANTOU_ROOT: s.root, ANTOU_TOOLS: TOOLS, ANTOU_PORT: String(port), ANTOU_ASSET_SYNC: '0', ANTOU_NAMING_OLD: path.join(s.root, '命名老文件.json') } });
  t.after(() => { if (proc.exitCode === null) proc.kill(); });   // 只关自己开的这一个
  let ping = null;
  for (let i = 0; i < 150 && !ping; i++) { ping = await req(port, 'GET', '/api/ping').then(r => r.status === 200 ? JSON.parse(r.text) : null, () => null); if (!ping) await new Promise(r => setTimeout(r, 100)); }
  assert.ok(ping, '服务开起来了');
  assert.equal(ping.v, 35);
  const r = await req(port, 'POST', '/api/pf-intake', { 项目: PJ, 来自: BOOK, 人物: [{ 名: '弦', 描写: '十九岁' }], 段: [ep(1)] });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(JSON.parse(r.text), { 项目: PJ, 有项目: true, 建了项目: false, 段: [act('新建', '流水线里还没有')], 人物: ['弦'] });
  assert.ok(s.has('提示词/第1-1段/初步剧本.txt'));
  assert.equal((await req(port, 'GET', '/api/pf-intake')).status, 405);
  const nf = await req(port, 'POST', '/api/pf-intake', { 项目: '没有的', 来自: BOOK, 段: [ep(1)] });
  assert.deepEqual([nf.status, nf.text], [404, '没有这个项目']);
  const bj = await req(port, 'POST', '/api/pf-intake', '{坏');
  assert.equal(bj.status, 400);
  proc.kill();
  await once(proc, 'exit');   // 等它真退了，临时文件夹才删得掉
});

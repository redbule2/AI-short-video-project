'use strict';
/* 资产改了自动核对（12-01 他定方案 A，12-02 审过重写）：asset-sync.js、jobs.js（自动照新资产改、silentAsk）、pair-keeper.js（一起听 fs.watch）、
   server.js（/api/asset-sync）连起来测。读写都在临时文件夹，AI 用 ANTOU_MOCK_DIR 的假答卷，不碰真项目、不花钱。
   node --test 通用工具/测试/资产自动联动_测试.cjs */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');

const TOOLS = path.resolve(__dirname, '..');
const SKILL = path.resolve(__dirname, '../../.agents/skills/annotate-live');
const makeDrafts = require(path.join(SKILL, 'draft-store.js'));
const makeFilmed = require(path.join(SKILL, 'filmed.js'));
const makeJobs = require(path.join(SKILL, 'jobs.js'));
const makePairs = require(path.join(SKILL, 'pair-keeper.js'));
const makeAssetSync = require(path.join(SKILL, 'asset-sync.js'));
const BgTasks = require(path.join(TOOLS, '流水线', '后台任务.js'));
const Core = require(path.join(TOOLS, '公用', '核心.js'));
const KIND = makeAssetSync.KIND;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const two = n => String(n).padStart(2, '0');
const stamp = ms => { const d = new Date(ms); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()); };
const PROMPT_14 = ['【生成目标】', '宋远桥凌空出剑亮相。', '', '【人物】', '宋远桥对应@图片1，只采用方脸、黑长须、深灰宽袖道袍和黑腰带。', '',
  '【场景】', '武当山脚集市参考@图片2人散以后，从长街西头朝木牌楼看。', '', '【主体与关系】', '宋远桥穿深灰宽袖道袍，凌空跃出。', '',
  '【事件脚本】', '镜头1：', '机位/景别/角度：低角度广角中远景对着木牌楼。', '画面：宋远桥从牌楼顶跃出，一剑斜劈。', '音效：<破风声>。', ''].join('\n');
const PROMPT_58 = ['【生成目标】', '莫声谷凌空出剑亮相。', '', '【人物】', '莫声谷对应@图片1，只采用虎背熊腰、朱红宽袖道袍和黑腰带。', '',
  '【场景】', '武当山脚集市参考@图片2人散以后。', '', '【事件脚本】', '镜头1：', '画面：莫声谷一剑劈出。', '音效：<破风声>。', ''].join('\n');

async function waitUntil(pred, ms = 10e3) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await pred()) return true; await sleep(40); }
  return false;
}

/* 一个项目「试」：第2-1段两条提示词（1-4_改2 拍 1、2 镜：宋远桥；5-8 拍 5 镜：莫声谷），都用 武当山脚集市_人散后；GEO 底稿 30 秒前改过 */
async function setupEnv(t, { reply = '[]', mockMs = 60, quiet = 120, start = true, flowPatch = null, files = {}, jobsOverride = null } = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), '资产自动核对测试-'));
  const mockDir = path.join(root, '_mock');
  await fsp.mkdir(mockDir, { recursive: true });
  await fsp.writeFile(path.join(mockDir, KIND + '.txt'), reply, 'utf8');
  const prev = { dir: process.env.ANTOU_MOCK_DIR, ms: process.env.ANTOU_MOCK_MS };
  process.env.ANTOU_MOCK_DIR = mockDir;
  process.env.ANTOU_MOCK_MS = String(mockMs);
  const cleanups = [];
  t.after(async () => {
    for (const fn of cleanups.reverse()) { try { await fn(); } catch (e) { /* 收尾不管 */ } }
    if (prev.dir === undefined) delete process.env.ANTOU_MOCK_DIR; else process.env.ANTOU_MOCK_DIR = prev.dir;
    if (prev.ms === undefined) delete process.env.ANTOU_MOCK_MS; else process.env.ANTOU_MOCK_MS = prev.ms;
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  });
  const P = rel => path.join(root, '项目', '试', ...rel.split('/'));
  const put = async (rel, content, ms) => { const a = P(rel); await fsp.mkdir(path.dirname(a), { recursive: true }); await fsp.writeFile(a, content); if (ms) await fsp.utimes(a, new Date(ms), new Date(ms)); return a; };
  const tOld = Date.now() - 120e3, tNew = Date.now() - 30e3;
  for (const f of ['资产/人物和道具/宋远桥.png', '资产/人物和道具/莫声谷.png', '资产/场景/武当山脚集市.png', '资产/场景/武当山脚集市_人散后.png']) await put(f, 'png', tOld);
  await put('提示词/全局资产/场景/武当山脚集市_GEO底稿.md', 'GEO 底稿 v2：新增朝西反打，朝东不变。\n', tNew);
  await put('提示词/第2-1段/1-4_改2.txt', PROMPT_14, tOld);
  await put('提示词/第2-1段/1-4_改2_写稿.json', JSON.stringify({ 写法: '分镜', 分镜稿: PROMPT_14, 挂图: {} }, null, 2), tOld);
  await put('提示词/第2-1段/5-8.txt', PROMPT_58, tOld);
  const flow = {
    人物: [{ 名: '宋远桥', 描写: '深灰宽袖道袍', 资产: ['资产/人物和道具/宋远桥.png'], 改: stamp(tOld - 60e3) }, { 名: '莫声谷', 描写: '朱红宽袖道袍', 资产: ['资产/人物和道具/莫声谷.png'], 改: stamp(tOld - 60e3) }],
    道具: [], 场景: '武当山脚集市：黄土长街。', 场景图: ['资产/场景/武当山脚集市.png', '资产/场景/武当山脚集市_人散后.png'], 可用: {},
    场: [{ 段: '2-1', 名: '武当七侠', 剧本定稿: stamp(tOld - 600e3), 人物: ['宋远桥', '莫声谷'], 道具: [], 场景图: ['资产/场景/武当山脚集市.png', '资产/场景/武当山脚集市_人散后.png'], 场景文字: [],
      段落: [{ 号: '1', 人物: ['宋远桥'], 场景: ['武当山脚集市_人散后'] }, { 号: '2', 人物: ['宋远桥'], 场景: ['武当山脚集市_人散后'] }, { 号: '5', 人物: ['莫声谷'], 场景: ['武当山脚集市_人散后'] }] }],
  };
  if (flowPatch) flowPatch(flow, { tOld, tNew });
  await put('定稿的剧本/流水线.json', JSON.stringify(flow, null, 2), tOld);
  await put('资产/参考素材映射.json', JSON.stringify({ schema_version: 1, prompts: {
    '提示词/第2-1段/1-4_改2.txt': { prompt_sha256: 'old-sha', references: [{ ref: '@图片1', name: '宋远桥', path: '资产/人物和道具/宋远桥.png' }, { ref: '@图片2', name: '武当山脚集市_人散后', path: '资产/场景/武当山脚集市_人散后.png' }] },
    '提示词/第2-1段/5-8.txt': { prompt_sha256: 'old-sha-58', references: [{ ref: '@图片1', name: '莫声谷', path: '资产/人物和道具/莫声谷.png' }, { ref: '@图片2', name: '武当山脚集市_人散后', path: '资产/场景/武当山脚集市_人散后.png' }] },
  } }, null, 2), tOld);
  if (start) await put('历史记录/AI任务/自动联动.json', JSON.stringify({ 起点: stamp(Date.now() - 600e3), items: {} }));   // 起点在十分钟前：GEO 是起点以后改的
  for (const [rel, v] of Object.entries(files)) await put(rel, v, tOld);
  const drafts = makeDrafts({ ROOT: root, RE_VP: Core.RE_VP });
  let jobs = null;
  const filmed = makeFilmed({ ROOT: root, TOOLS, live: () => (jobs ? jobs.liveJobs() : []), withLocks: drafts.withLocks });
  jobs = jobsOverride || makeJobs({ ROOT: root, TOOLS, log: () => {}, withFileLocks: drafts.withLocks, filmed });
  const sync = makeAssetSync({ ROOT: root, TOOLS, jobs, filmed, withLocks: drafts.withLocks, quiet, tick: 150 });
  cleanups.push(() => sync.close());
  const rec = async key => (await sync.load('试')).items[key];
  const post = q => new Promise((resolve, reject) => sync.handle({ method: 'POST' }, null, new URL('http://x/api/asset-sync?' + q), { json: (res, o) => resolve(o) }).catch(reject));
  const q = (s, n) => 'p=' + encodeURIComponent('试') + '&s=' + s + '&n=' + encodeURIComponent(n);
  return { root, mockDir, P, put, drafts, filmed, jobs, sync, rec, post, q, tOld, tNew, cleanups };
}

test('seen：只认资产的图和音色、全局资产的字和场景描述（老的 GEO 底稿也认）、流水线.json；提示词、候选图、关键帧、历史记录、成片、临时文件不认', async t => {
  const { sync } = await setupEnv(t);
  for (const rel of ['试\\提示词\\全局资产\\场景\\武当山脚集市_场景描述.md', '试\\提示词\\全局资产\\场景\\武当山脚集市_GEO底稿.md', '试\\提示词\\全局资产\\人物\\宋远桥_提示词.txt', '试\\资产\\人物和道具\\宋远桥.png',
    '试\\资产\\人物和道具\\张三丰_音色.wav', '试\\资产\\场景\\武当山脚集市_朝西反打.png', '试\\定稿的剧本\\流水线.json']) assert.equal(sync.seen(rel), '试', rel);
  for (const rel of ['试\\提示词\\第2-1段\\1-4_改2.txt', '试\\提示词\\第2-1段\\1-4_改2_写稿.json', '试\\提示词\\第2-1段\\镜头1_首帧_提示词.txt', '试\\资产\\人物和道具\\宋远桥_候选.png',
    '试\\资产\\关键帧\\第2-1段\\镜头1_首帧.png', '试\\历史记录\\提示词\\全局资产\\场景\\武当山脚集市_GEO底稿__20261201-211400.md', '试\\历史记录\\提示词\\全局资产\\场景\\武当山脚集市_场景描述__20261206-101500.md', '试\\成片\\第2-1段\\1-4_改2.mp4',
    '试\\定稿的剧本\\流水线.json.antou-tmp', '试\\资产\\参考素材映射.json', '..\\资产\\场景\\a.png']) assert.equal(sync.seen(rel), '', rel);
});

test('都对得上：场景描述改了（老的 GEO 底稿还在，认新的），pair-keeper 那一个 fs.watch 交过来，静下来以后一条一条对；回 [] 一字不动、时间更新（解锁），同一批改动不再对', async t => {
  const env = await setupEnv(t, { reply: '[]\n【秒数】\n{"镜头": {"1": 3}}', mockMs: 150 });
  const { P, put, sync, jobs, filmed, drafts, root, rec } = env;
  const before = { a: (await fsp.stat(P('提示词/第2-1段/1-4_改2.txt'))).mtimeMs, b: (await fsp.stat(P('提示词/第2-1段/5-8.txt'))).mtimeMs };
  const pairs = makePairs({ ROOT: root, TOOLS, filmed, withLocks: drafts.withLocks });
  env.cleanups.push(() => pairs.close());
  pairs.watch({ sweepAfter: -1, also: sync.onRel });
  await sleep(150);
  await put('提示词/全局资产/场景/武当山脚集市_场景描述.md', '方向：远处是东，近处是西。v3：朝西反打的光改了。\n');
  let most = 0;
  assert.ok(await waitUntil(async () => {
    most = Math.max(most, jobs.liveJobs().filter(x => x.事 === KIND).length);
    const a = await rec('2-1/1-4_改2.txt'), b = await rec('2-1/5-8.txt');
    return a && b && a.状态 === '无冲突' && b.状态 === '无冲突';
  }), '两条都该对完，记成无冲突');
  assert.equal(most, 1, '一次只对一条');
  assert.equal(await fsp.readFile(P('提示词/第2-1段/1-4_改2.txt'), 'utf8'), PROMPT_14, '一字不动');
  assert.ok((await fsp.stat(P('提示词/第2-1段/1-4_改2.txt'))).mtimeMs > before.a, '时间更新了：页面不再标待核对');
  assert.ok((await fsp.stat(P('提示词/第2-1段/5-8.txt'))).mtimeMs > before.b);
  const r = await rec('2-1/1-4_改2.txt');
  assert.match(r.摘要, /武当山脚集市的场景描述/);
  assert.match(r.任务, /^历史记录\/AI任务\/.+_自动照新资产改_第2-1段$/, '记下任务文件夹');
  assert.match(await fsp.readFile(P(r.任务 + '/任务书.md'), 'utf8'), /这一条用的场景是「武当山脚集市_人散后」/, '改的是场景：任务书说清这一条用的是哪个场景');
  assert.equal((await sync.scan('试')).ready.length, 0, '对过的不再对');
});

test('对不上：只改那几处（改前那一版不留历史记录，12-08），写稿资料、参考素材映射跟着换；没用到这个人的那一条不动', async t => {
  const reply = JSON.stringify([
    { 原文: '宋远桥对应@图片1，只采用方脸、黑长须、深灰宽袖道袍和黑腰带。', 第几处: 1, 改成: '宋远桥对应@图片1，只采用方脸、黑长须、藏青宽袖道袍和黑腰带。' },
    { 原文: '宋远桥穿深灰宽袖道袍，凌空跃出。', 第几处: 1, 改成: '宋远桥穿藏青宽袖道袍，凌空跃出。' },
  ]);
  const { P, put, sync, jobs, rec } = await setupEnv(t, { reply, flowPatch: (flow, { tNew }) => { flow.人物[0].描写 = '藏青宽袖道袍'; flow.人物[0].描写改 = stamp(tNew); flow.人物[0].改 = stamp(tNew); } });
  await put('提示词/全局资产/场景/武当山脚集市_GEO底稿.md', 'GEO v1\n', Date.now() - 300e3);   // GEO 没改：只有宋远桥的描写改了
  const s = await sync.scan('试');
  assert.deepEqual(s.ready.map(x => x.key), ['2-1/1-4_改2.txt'], '5-8 没用到宋远桥');
  assert.equal(s.ready[0].scene, '', '改的不是场景：任务书不提场景');
  sync.onRel('试/定稿的剧本/流水线.json');
  assert.ok(await waitUntil(async () => { const r = await rec('2-1/1-4_改2.txt'); return r && r.状态 === '已同步'; }), '该改好、记成已同步');
  const text = await fsp.readFile(P('提示词/第2-1段/1-4_改2.txt'), 'utf8');
  assert.ok(text.includes('宋远桥穿藏青宽袖道袍') && !text.includes('深灰'));
  assert.ok(JSON.parse(await fsp.readFile(P('提示词/第2-1段/1-4_改2_写稿.json'), 'utf8')).分镜稿.includes('藏青宽袖道袍'), '写稿资料的分镜稿跟着换');
  assert.notEqual(JSON.parse(await fsp.readFile(P('资产/参考素材映射.json'), 'utf8')).prompts['提示词/第2-1段/1-4_改2.txt'].prompt_sha256, 'old-sha', '参考素材映射的指纹跟着换');
  const r = await rec('2-1/1-4_改2.txt');
  assert.equal(r.改了, 2);
  assert.equal(r.改动[0].改成, '宋远桥对应@图片1，只采用方脸、黑长须、藏青宽袖道袍和黑腰带。');
  assert.equal('旧版' in r, false); assert.equal(fs.existsSync(P('历史记录/提示词/第2-1段')), false, '没出过片：改前那一版不留历史记录（12-08 他定）');
  assert.equal(await fsp.readFile(P('提示词/第2-1段/5-8.txt'), 'utf8'), PROMPT_58);
  assert.equal(await rec('2-1/5-8.txt'), undefined);
  assert.ok(await waitUntil(() => !jobs.liveJobs().length));
});

test('不碰：出过片的、旁边有批注没交的、手写稿、自由稿', async t => {
  const { sync } = await setupEnv(t, {
    files: {
      '成片/第2-1段/1-4_改2.mp4': 'mp4',
      '提示词/第2-1段/5-8_批注.md': '# 批注\n## 1\n- 原文：莫声谷\n- 批注：再帅一点\n',
      '提示词/第2-1段/9-11.txt': PROMPT_14, '提示词/第2-1段/9-11_写稿.json': JSON.stringify({ 写法: '分镜', 手写: true }),
      '提示词/第2-1段/12.txt': PROMPT_14, '提示词/第2-1段/12_写稿.json': JSON.stringify({ 写法: '自由' }),
    },
    flowPatch: flow => { for (const 号 of ['9', '10', '11', '12']) flow.场[0].段落.push({ 号, 人物: ['宋远桥'], 场景: ['武当山脚集市_人散后'] }); },
  });
  const s = await sync.scan('试');
  assert.equal(s.ready.length, 0);
  assert.deepEqual(Object.fromEntries(s.skipped.map(x => [x.key, x.原因])), { '2-1/1-4_改2.txt': '出过片', '2-1/5-8.txt': '有批注没交', '2-1/9-11.txt': '手写稿', '2-1/12.txt': '手写稿' });
});

test('剧本重新定稿、换了拍摄风格（比稿子新）：自动核对只管资产，这两样要人看', async t => {
  const a = await setupEnv(t, { flowPatch: (f, { tNew }) => { f.场[0].剧本定稿 = stamp(tNew); } });
  assert.deepEqual((await a.sync.scan('试')).skipped.map(x => x.原因), ['剧本重新定稿或换了拍摄风格，要人看', '剧本重新定稿或换了拍摄风格，要人看']);
});
test('换了拍摄风格（跟着全片的）：同上', async t => {
  const b = await setupEnv(t, { flowPatch: (f, { tNew }) => { f.风格 = { 名: '徐克新武侠', 换: stamp(tNew) }; } });
  assert.equal((await b.sync.scan('试')).ready.length, 0);
});

test('核对的时候人改了字：落盘前在锁里比原文，变了就不改、记没做完，不盖人刚存的字', async t => {
  const reply = JSON.stringify([{ 原文: '宋远桥穿深灰宽袖道袍，凌空跃出。', 第几处: 1, 改成: '宋远桥穿藏青宽袖道袍，凌空跃出。' }]);
  const { P, put, post, q, rec } = await setupEnv(t, { reply, mockMs: 400 });
  assert.equal((await post(q('2-1', '1-4_改2.txt'))).started.length, 1);
  await sleep(120);
  const mine = PROMPT_14 + '（人正在改的一行）\n';
  await put('提示词/第2-1段/1-4_改2.txt', mine);
  assert.ok(await waitUntil(async () => { const x = await rec('2-1/1-4_改2.txt'); return x && x.状态 === '未完成'; }), '该记成没做完');
  assert.match((await rec('2-1/1-4_改2.txt')).错误, /核对的时候稿子又改过了/);
  assert.equal(await fsp.readFile(P('提示词/第2-1段/1-4_改2.txt'), 'utf8'), mine, '人存的字原样在');
});

test('起点：头一回看的项目记下起点，起点以前改的不自动；页面点重试不看起点', async t => {
  const { sync, post, q, rec } = await setupEnv(t, { start: false });
  const s = await sync.scan('试');
  assert.equal(s.ready.length, 0);
  assert.deepEqual(s.skipped.map(x => x.原因), ['起点以前改的', '起点以前改的']);
  assert.ok((await sync.load('试')).起点, '记下了起点');
  assert.deepEqual((await post(q('2-1', '5-8.txt'))).started.map(x => x.key), ['2-1/5-8.txt']);
  assert.ok(await waitUntil(async () => { const x = await rec('2-1/5-8.txt'); return x && x.状态 === '无冲突'; }));
});

test('服务重开：上回开着时记了「在核对」没对完的，再对一回；这回开着时记的（停掉了）不自己重来', async t => {
  const { sync, put } = await setupEnv(t);
  const one = (await sync.scan('试')).ready.find(x => x.key === '2-1/1-4_改2.txt');
  await put('历史记录/AI任务/自动联动.json', JSON.stringify({ 起点: stamp(Date.now() - 600e3), items: { '2-1/1-4_改2.txt': { sig: one.sig, 状态: '在核对', 时间: stamp(Date.now() - 60e3) } } }));
  assert.ok((await sync.scan('试')).ready.some(x => x.key === '2-1/1-4_改2.txt'), '重开前没对完的：再对');
  await put('历史记录/AI任务/自动联动.json', JSON.stringify({ 起点: stamp(Date.now() - 600e3), items: { '2-1/1-4_改2.txt': { sig: one.sig, 状态: '在核对', 时间: stamp(Date.now() + 2000) } } }));
  assert.equal((await sync.scan('试')).skipped.find(x => x.key === '2-1/1-4_改2.txt').原因, '对过了');
});

test('本机没配 DeepSeek：不自动、不记，重试也说开不了（页面照旧手点「照新资产改」）', async t => {
  const fake = { KINDS: {}, liveJobs: () => [], silentOk: () => false, create: async () => { throw new Error('不该开'); } };
  const { sync, post, q, rec } = await setupEnv(t, { jobsOverride: fake });
  sync.onRel('试/提示词/全局资产/场景/武当山脚集市_GEO底稿.md');
  await sleep(400);
  assert.equal(await rec('2-1/1-4_改2.txt'), undefined);
  assert.deepEqual(await post(q('2-1', '5-8.txt')), { autoOk: false, started: [], skipped: [] });
});

test('试验端口：第 31 版，/api/asset-sync 看、重试、知道了都通；后台任务抽屉点过去是提示词那一步，「AI 用」里不多出通道', { timeout: 30e3 }, async t => {
  const { root, mockDir, cleanups } = await setupEnv(t);
  const port = 18770 + Math.floor(Math.random() * 400);
  const proc = spawn(process.execPath, [path.join(SKILL, 'server.js')], { cwd: os.tmpdir(), stdio: 'ignore',
    env: { ...process.env, ANTOU_ROOT: root, ANTOU_TOOLS: TOOLS, ANTOU_PORT: String(port), ANTOU_MOCK_DIR: mockDir, ANTOU_MOCK_MS: '50', ANTOU_ASSET_SYNC: '0' } });   // 关掉自己巡查：这里只试接口
  cleanups.push(() => new Promise(resolve => { if (proc.exitCode !== null) return resolve(); proc.once('exit', resolve); try { proc.kill(); } catch (e) { resolve(); } setTimeout(resolve, 1500); }));
  const req = (method, p) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: encodeURI(p), method, headers: { 'X-Antou': '1', Host: '127.0.0.1:' + port } }, res => { let d = ''; res.setEncoding('utf8'); res.on('data', c => d += c); res.on('end', () => resolve({ status: res.statusCode, json: () => JSON.parse(d) })); });
    r.on('error', reject); r.end();
  });
  assert.ok(await waitUntil(async () => { try { return (await req('GET', '/api/ping')).status === 200; } catch (e) { return false; } }, 8000), '试验服务开起来');
  assert.ok((await req('GET', '/api/ping')).json().v >= 31);
  const r = (await req('POST', '/api/asset-sync?p=试&s=2-1&n=1-4_改2.txt')).json();
  assert.equal(r.autoOk, true);
  assert.deepEqual(r.started.map(x => x.key), ['2-1/1-4_改2.txt']);
  const mine = (await req('GET', '/api/job?p=试')).json().jobs.find(x => x.事 === KIND);
  assert.ok(mine, '任务列表里有它');
  assert.equal(BgTasks.targetOf(mine).page, '提示词');
  assert.ok(await waitUntil(async () => { const g = (await req('GET', '/api/asset-sync?p=试&s=2-1')).json(); return g.items['2-1/1-4_改2.txt'] && g.items['2-1/1-4_改2.txt'].状态 === '无冲突'; }, 8000));
  assert.equal((await req('POST', '/api/asset-sync?p=试&ack=2-1/1-4_改2.txt')).status, 200);
  assert.equal((await req('GET', '/api/asset-sync?p=试&s=2-1')).json().items['2-1/1-4_改2.txt'].已读, true);
  assert.ok(!JSON.stringify((await req('GET', '/api/job?channels=1')).json()).includes('后台'), '「AI 用」里不多出后台通道');
  assert.equal((await req('POST', '/api/asset-sync?p=试&s=2-1')).status, 400, '重试要说清哪一条');
});

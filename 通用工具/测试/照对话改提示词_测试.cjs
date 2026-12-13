'use strict';
/* 照对话改提示词（2026-11-28 他定：「我希望 codex 能直接回写流水线，然后每次修改都直接改流水线」；.agents/skills/annotate-live/chat-edit.js）：
   交给 AI 的话末尾说清之后每回改都自己交回来（Codex 那条路、给我提示词），别的事照旧只读、只回复；
   AI 跑 node server.js 改 开「照对话改提示词」，照任务书回改动清单、跑 reply。落盘借按批注改提示词：没出过片的就地改、不留历史记录（12-08），
   出过片的另存成下一版，点的不是最新一版改最新那一版，人写了没交的批注不碰；等的是 AI，不催人去交。
   读写都在临时文件夹里，不碰真项目；最后一条真开一个试验服务（随机端口）走一遍命令行。node --test 通用工具/测试/照对话改提示词_测试.cjs */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { spawn, execFile } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const TOOLS = path.resolve(__dirname, '..');
const SKILL = path.resolve(__dirname, '../../.agents/skills/annotate-live');
const SERVER = path.join(SKILL, 'server.js');
const makeFilmed = require(path.join(SKILL, 'filmed.js'));
const makeChat = require(path.join(SKILL, 'chat-edit.js'));
const SELF = '自己交给 AI';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const OPS = (from, to) => JSON.stringify([{ 原文: from, 第几处: 1, 改成: to }]) + '\n【素材登记】\n[]\n【秒数】\n镜头1：3';   // AI 回的改动清单

async function setup(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), '照对话改测试-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  const P = (...p) => path.join(root, '项目', '试', ...p);
  const put = async (rel, data) => { const p = P(...rel.split('/')); await fsp.mkdir(path.dirname(p), { recursive: true }); await fsp.writeFile(p, data); return p; };
  const vp = '提示词/第1段/';
  await put(vp + '7.txt', '【事件脚本】\r\n镜头1：甲走进来。\r\n');
  await put(vp + '7_批注.md', '# 批注｜人写的，还没交\n');
  await put(vp + '8.txt', '【事件脚本】\r\n镜头1：乙坐下。\r\n');
  await put('成片/第1段/8.mp4', 'x');   // 出过片
  await put(vp + '9.txt', '【事件脚本】\r\n镜头1：丙跑开。\r\n');
  await put('成片/第1段/9.mp4', 'x');
  await put(vp + '9_改1.txt', '【事件脚本】\r\n镜头1：丙慢慢跑开。\r\n');   // 9 出过片，另存过一版：最新的是 9_改1
  await put('定稿的剧本/流水线.json', JSON.stringify({ 场: [{ 段: '1' }] }));
  await put('资产/参考素材映射.json', JSON.stringify({ schema_version: 1, prompts: {} }));
  return { root, P, put, read: rel => fs.readFileSync(P(...rel.split('/')), 'utf8') };
}

/* jobs.js 照真的文件夹跑（vm 载入，挡掉开服务时接着等回复的那个定时器）；Codex 桌面版、codex-chat 换成假的，codex：假的 Codex 回什么 */
function jobsOf(root, { codex = '' } = {}) {
  const file = path.join(SKILL, 'jobs.js'), sent = [];
  const fakeSpawn = (cmd, args) => {
    if (!/powershell/i.test(cmd) || !args.includes('-PromptFile')) throw new Error('测试不能调用外部程序：' + cmd + ' ' + args.join(' '));
    sent.push(fs.readFileSync(args[args.indexOf('-PromptFile') + 1], 'utf8'));   // 发进 Codex 的话
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null, pid: 1, stdin: { on() {}, end() {} } });
    const out = '=== Codex 回复 ===\n' + codex + '\nRESULT_JSON ' + JSON.stringify({ ok: true, thread_id: 't1' }) + '\n';
    setTimeout(() => { child.stdout.emit('data', Buffer.from(out)); child.exitCode = 0; child.emit('close', 0); }, 5);
    return child;
  };
  const hand = () => ({ claudeDesktop: false, openClaude: async () => {}, claudeStarted: () => null, codexDesktop: true, dsHarness: false, openDeepSeek: async () => {}, dsState: () => null, dsStop() {}, doubaoWork: false, openDoubao: async () => {} });
  const box = { module: { exports: {} }, __dirname: SKILL, Buffer, process, console, URL, clearTimeout, setImmediate, setTimeout: (fn, ms, ...a) => ms === 300 ? 0 : setTimeout(fn, ms, ...a),
    require: n => n === 'child_process' ? { spawn: fakeSpawn } : n === './handoff.js' ? hand : require(n.startsWith('.') ? path.resolve(SKILL, n) : n) };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), box, { filename: file });
  const api = box.module.exports({ ROOT: root, TOOLS, log() {}, filmed: makeFilmed({ ROOT: root, TOOLS, live: () => [] }) });
  async function call(method, url, body) {
    let out;
    const json = (res, obj) => { out = obj; };
    const readBody = async () => Buffer.from(typeof body === 'string' ? body : JSON.stringify(body || {}));
    const httpErr = (code, msg) => Object.assign(new Error(msg), { status: code });
    await api.handle({ method }, {}, new URL('http://127.0.0.1' + url), { json, readBody, httpErr });
    return out === undefined ? out : JSON.parse(JSON.stringify(out));   // 沙箱里的对象：转一道再比
  }
  async function msgOf(id) {   // 交给 AI 的话备好要一会儿
    for (let i = 0; i < 300; i++) { try { return await call('GET', '/api/job/' + id + '?msg'); } catch (e) { await sleep(20); } }
    throw new Error('交给 AI 的话一直没备好');
  }
  async function until(id, ok) {
    for (let i = 0; i < 500; i++) { const j = await call('GET', '/api/job/' + id); if (ok(j)) return j; await sleep(20); }
    throw new Error('任务一直没走到要的那一步');
  }
  return { call, msgOf, until, sent };
}
const ask = (名, 要求) => ({ 事: '照对话改提示词', 渠道: SELF, 项目: '试', 段: '1', 名, 要求 });

test('交给 AI 的话末尾那一句：写、改视频提示词的才有；Codex 那条路这一回只读、之后自己交回来，别的事一字不改', () => {
  const C = makeChat({ str: v => v == null ? '' : String(v), fail: m => new Error(m), exists: async () => true, today: () => '2026-11-28', nameOk: () => true, RE_VP: /\.txt$/,
    vpPath: () => '', pj: (...a) => path.join('E:/项目', ...a), segDir: s => '第' + s + '段', filmed: null, edit: { book() {}, apply() {} } });
  const m = C.more({ 事: '写完提示词', 项目: '试', 段: '1', 名: '7.txt' });
  assert.match(m, /^流水线收完这一回就不等了。之后我在这个对话里每让你改一次这条提示词，改好都要自己交回流水线/);
  assert.ok(m.includes('node "' + SERVER.replace(/\\/g, '/') + '" 改 "' + path.join('E:/项目', '试', '提示词', '第1段', '7.txt') + '"'));
  assert.ok(C.more({ 事: '照审片批注另存', 项目: '试', 段: '1', 名: '8.txt', 下一版: '8_改1.txt' }).includes(path.join('第1段', '8_改1.txt')));   // 另存出来的那一版接着改
  assert.equal(C.more({ 事: '提炼', 项目: '试', 段: '1' }), '');
  assert.equal(C.codexEnd({ 事: '提炼', 项目: '试', 段: '1' }), '只读不写：不要改、不要新建任何文件。不要用 Computer Use，不要打开记事本或别的软件、窗口。只回复结果。');   // 别的事照旧
  assert.match(C.codexEnd({ 事: '写完提示词', 项目: '试', 段: '1', 名: '7.txt' }), /这一回只读不写：不要改、不要新建任何文件，只回复结果，流水线会自己收走、存好。流水线收完这一回就不等了/);
});

test('Codex 那条路（按批注改提示词）：话里说清这一回只读、之后每回改都自己交回来；回的照旧收走存好', async t => {
  const { root, put, read } = await setup(t);
  await put('提示词/第1段/7_批注.md', '# 批注\n\n## 1｜分镜\n原文：镜头1：甲走进来。\n批注：慢一点\n');
  const s = jobsOf(root, { codex: OPS('镜头1：甲走进来。', '镜头1：甲慢慢走进来。') });
  const j = await s.call('POST', '/api/job', { 事: '按批注改提示词', 渠道: 'codex', 项目: '试', 批注: '项目/试/提示词/第1段/7_批注.md' });
  assert.equal(j.渠道, 'codex');
  const done = await s.until(j.id, x => x.状态 !== '排队' && x.状态 !== '在做');
  assert.equal(done.状态, '做完', done.错误);
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0], /这一回只读不写：不要改、不要新建任何文件，只回复结果，流水线会自己收走、存好。流水线收完这一回就不等了。/);
  assert.ok(s.sent[0].includes('" 改 "' + path.join(root, '项目', '试', '提示词', '第1段', '7.txt') + '"'));
  assert.equal(read('提示词/第1段/7.txt'), '【事件脚本】\r\n镜头1：甲慢慢走进来。\r\n');
});

test('给我提示词：话的末尾也说清之后每回改都自己交回来', async t => {
  const { root, put } = await setup(t);
  await put('提示词/第1段/7_批注.md', '# 批注\n\n## 1｜分镜\n原文：镜头1：甲走进来。\n批注：慢一点\n');
  const s = jobsOf(root);
  const j = await s.call('POST', '/api/job', { 事: '按批注改提示词', 渠道: SELF, 项目: '试', 批注: '项目/试/提示词/第1段/7_批注.md' });
  const m = await s.msgOf(j.id);
  assert.equal(m.等, '你');   // 人贴给 AI 的：照旧等你
  assert.match(m.话.split('\n').pop(), /^流水线收完这一回就不等了。.*" 改 ".*7\.txt"/);
  await s.call('POST', '/api/job/' + j.id + '?cancel');
});

test('照对话改提示词：AI 自己开、等的是 AI；照改动清单改好，没出过片的不留历史记录（12-08），人写了没交的批注不碰', async t => {
  const { root, read } = await setup(t);
  const s = jobsOf(root);
  const j = await s.call('POST', '/api/job', ask('7.txt', '甲走得慢一点'));
  assert.equal(j.标题, '照对话改 · 7');
  const m = await s.msgOf(j.id);
  assert.equal(m.等, '做');   // 等的是 AI：页面不催人去交
  const now = await s.call('GET', '/api/job/' + j.id);
  assert.equal(now.交给.等, '做');
  assert.match(now.步骤, /AI 在对话里照你说的改，改好它自己交回来/);
  const book = fs.readFileSync(path.join(path.dirname(m.回复), '任务书.md'), 'utf8');
  assert.match(book, /^# 任务：照用户在对话里说的改视频提示词/m);
  assert.ok(book.includes('## 批注\n甲走得慢一点'));
  assert.ok(book.includes('镜头1：甲走进来。'));   // 原文带齐
  const r = await s.call('POST', '/api/job/' + j.id + '?reply', OPS('镜头1：甲走进来。', '镜头1：甲慢慢走进来。'));
  assert.equal(r.状态, '做完', r.错误);
  assert.match(r.结果, /改了 1 处/);
  assert.equal(read('提示词/第1段/7.txt'), '【事件脚本】\r\n镜头1：甲慢慢走进来。\r\n');
  assert.equal(fs.existsSync(path.join(root, '项目', '试', '历史记录', '提示词', '第1段')), false);   // 没出过片：原来那一版不留历史记录（12-08 他定）
  assert.equal(read('提示词/第1段/7_批注.md'), '# 批注｜人写的，还没交\n');   // 人写了没交的批注不碰
});

test('照对话改提示词：出过片的另存成下一版、原稿不动；点的不是最新一版，改最新那一版', async t => {
  const { root, read } = await setup(t);
  const s = jobsOf(root);
  const a = await s.call('POST', '/api/job', ask('8.txt', '乙坐得慢一点'));
  assert.match(fs.readFileSync(path.join(path.dirname((await s.msgOf(a.id)).回复), '任务书.md'), 'utf8'), /项目把改好的另存成「8_改1\.txt」/);
  const ra = await s.call('POST', '/api/job/' + a.id + '?reply', OPS('镜头1：乙坐下。', '镜头1：乙慢慢坐下。'));
  assert.equal(ra.状态, '做完', ra.错误);
  assert.match(ra.结果, /「8\.txt」出过片，原稿没动；改好的另存成「8_改1\.txt」/);
  assert.equal(read('提示词/第1段/8.txt'), '【事件脚本】\r\n镜头1：乙坐下。\r\n');
  assert.equal(read('提示词/第1段/8_改1.txt'), '【事件脚本】\r\n镜头1：乙慢慢坐下。\r\n');
  const b = await s.call('POST', '/api/job', ask('9.txt', '丙跑得再慢些'));
  assert.equal(b.名, '9_改1.txt');
  assert.equal(b.标题, '照对话改 · 9_改1');
  await s.msgOf(b.id);
  const rb = await s.call('POST', '/api/job/' + b.id + '?reply', OPS('镜头1：丙慢慢跑开。', '镜头1：丙一步一步慢慢跑开。'));
  assert.equal(rb.状态, '做完', rb.错误);
  assert.equal(read('提示词/第1段/9_改1.txt'), '【事件脚本】\r\n镜头1：丙一步一步慢慢跑开。\r\n');
  assert.equal(read('提示词/第1段/9.txt'), '【事件脚本】\r\n镜头1：丙跑开。\r\n');
});

test('照对话改提示词：没写要改什么、提示词不在了，开的时候就说；一处没改的不算做完', async t => {
  const { root, read } = await setup(t);
  const s = jobsOf(root);
  await assert.rejects(s.call('POST', '/api/job', ask('7.txt', '  ')), /要写清这回要改什么/);
  await assert.rejects(s.call('POST', '/api/job', ask('没有.txt', '随便改改')), /要说清是哪一条视频提示词/);   // 不是照镜头号起名的
  await assert.rejects(s.call('POST', '/api/job', ask('6.txt', '随便改改')), /这条提示词不在了/);
  const j = await s.call('POST', '/api/job', ask('7.txt', '甲走得慢一点'));
  await s.msgOf(j.id);
  const r = await s.call('POST', '/api/job/' + j.id + '?reply', '[]\n【素材登记】\n[]\n【秒数】\n镜头1：3');
  assert.equal(r.状态, '没成');
  assert.match(r.错误, /没有要改的地方，提示词一字没动/);
  assert.equal(read('提示词/第1段/7.txt'), '【事件脚本】\r\n镜头1：甲走进来。\r\n');
});

test('命令行：node server.js 改 开任务、打印任务书和交回去那一句；同一条还在等回复的先说清；reply 交回去就改好', { timeout: 90e3 }, async t => {
  const { root, read } = await setup(t);
  const port = 18900 + Math.floor(Math.random() * 600);
  const env = { ...process.env, ANTOU_ROOT: root, ANTOU_TOOLS: TOOLS, ANTOU_PORT: String(port) };
  const srv = spawn(process.execPath, [SERVER], { cwd: root, env, stdio: 'ignore', windowsHide: true });
  const cli = (...args) => new Promise(r => execFile(process.execPath, [SERVER, ...args], { env, cwd: root, windowsHide: true }, (e, out, err) => r({ code: e ? e.code : 0, out: String(out), err: String(err) })));
  try {
    let up = false;
    for (let i = 0; i < 300 && !up; i++) { up = await fetch('http://127.0.0.1:' + port + '/api/ping', { headers: { 'X-Antou': '1' } }).then(r => r.ok, () => false); if (!up) await sleep(100); }
    assert.ok(up, '试验服务没开起来');
    const file = path.join(root, '项目', '试', '提示词', '第1段', '7.txt');
    const a = await cli('改', file, '甲走得慢一点');
    assert.equal(a.code, 0, a.err);
    const id = /任务号 ([a-z0-9]+)/.exec(a.out)[1], book = /任务书：(.+)/.exec(a.out)[1].trim(), reply = /存进：(.+)/.exec(a.out)[1].trim();
    assert.ok(fs.readFileSync(book, 'utf8').includes('甲走得慢一点'));
    assert.ok(a.out.includes('" reply ' + id));
    const b = await cli('改', file, '再改一处');   // 上一回还在等回复：先说清，不开
    assert.equal(b.code, 4);
    assert.match(b.err, new RegExp('在等 AI 回复（任务号 ' + id + '）：先把那一回交上'));
    fs.writeFileSync(reply, OPS('镜头1：甲走进来。', '镜头1：甲慢慢走进来。'));
    const c = await cli('reply', id);
    assert.equal(c.code, 0, c.err);
    assert.match(c.out, /项目收到了：提示词按批注改好了，改了 1 处/);
    assert.equal(read('提示词/第1段/7.txt'), '【事件脚本】\r\n镜头1：甲慢慢走进来。\r\n');
    const d = await cli('改', path.join(root, '项目', '试', '定稿的剧本', '流水线.json'), '改改');
    assert.equal(d.code, 3);
    assert.match(d.err, /不是哪一段的视频提示词/);
  } finally {
    srv.kill();
    if (srv.exitCode === null) await once(srv, 'exit');
  }
});

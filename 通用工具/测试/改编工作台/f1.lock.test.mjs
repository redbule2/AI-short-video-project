// F1：锁先占位（规格 18.1 第 7 条）、settings.json 读不出来先改名留着（18.1 第 8 条）
// 跑法：node --test 通用工具/测试/改编工作台/f1.lock.test.mjs
// 最后一组真起两个服务抢同一把锁，端口现问系统要一个空着的；没接上本机服务、数据目录里设成测试用的假引擎，叫不了任何 AI。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  createApp, checkLock, claimLock, acquireLock, takeOverLock, removeLock, readLockState, writeLock,
  isNodeProcess, APP_NAME,
} from '../../改编工作台/server/index.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 端口现问系统要一个空着的（两遍测试同时跑也不撞）
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

describe('占位锁', () => {
  let tmp; let nodeChild; let pingChild; let srv;
  before(async () => {
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'f1-lock-'));
    nodeChild = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
    // 一个活着、但不是 node 的进程（锁里的 pid 被别的程序复用了）
    pingChild = spawn('ping', ['-n', '60', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
    await sleep(300);
  });
  after(async () => {
    try { nodeChild.kill(); } catch { /* 已经没了 */ }
    try { pingChild.kill(); } catch { /* 已经没了 */ }
    if (srv) { srv.closeAllConnections?.(); srv.close(); }
    await fsp.rm(tmp, { recursive: true, force: true });
  });
  const listen = (fn) => new Promise((r) => { srv = http.createServer(fn).listen(0, '127.0.0.1', () => r(srv.address().port)); });
  const stop = () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); srv = null; });

  test('wx 占位：先到的占到，后到的占不到；占位锁 { pid, startedAt, starting }', () => {
    const f = path.join(tmp, 'a.lock');
    assert.equal(claimLock(f), true);
    assert.equal(claimLock(f), false);
    const s = readLockState(f);
    assert.equal(s.state, 'starting');
    assert.equal(s.lock.pid, process.pid);
    assert.equal(s.lock.starting, true);
    assert.ok(s.lock.startedAt);
    removeLock(f, null);
    assert.ok(!fs.existsSync(f), '自己的占位锁按 pid 删');
  });

  test('别人的占位锁：pid 不在了 → 接手', async () => {
    const f = path.join(tmp, 'b.lock');
    fs.writeFileSync(f, JSON.stringify({ pid: 999999, startedAt: 'x', starting: true }));
    const r = await checkLock(f, { waitMs: 600 });
    assert.equal(r.action, 'start');
    assert.ok(r.raw);
    const a = await acquireLock(f, { waitMs: 600 });
    assert.deepEqual(a, { action: 'start' });
    assert.equal(readLockState(f).lock.pid, process.pid);
    removeLock(f, null);
  });

  test('别人的占位锁：pid 还活着 → 等它写全；写全了按原规矩（认出开着）', async () => {
    const f = path.join(tmp, 'c.lock');
    const port = await listen((q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ ok: true, app: APP_NAME, token: 'tk' })); });
    fs.writeFileSync(f, JSON.stringify({ pid: nodeChild.pid, startedAt: 'x', starting: true }));
    setTimeout(() => writeLock(f, { pid: nodeChild.pid, port, token: 'tk', startedAt: 'y' }), 400);
    const t0 = Date.now();
    assert.deepEqual(await checkLock(f, { waitMs: 3000 }), { action: 'open', port, busy: false });
    assert.ok(Date.now() - t0 >= 350);
    await stop();
    // 别人的锁不删
    removeLock(f, 'other');
    assert.ok(fs.existsSync(f));
  });

  test('锁的主人答得上：正在收尾（health 带 closing）→ 正忙（等一下就能接手，退出码 3）；没在收尾 → 好好开着（退出码 4）', async () => {
    const f = path.join(tmp, 'c2.lock');
    let closing = true;
    const port = await listen((q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ ok: true, app: APP_NAME, token: 'tk2', closing })); });
    writeLock(f, { pid: nodeChild.pid, port, token: 'tk2', startedAt: 'y' });
    assert.deepEqual(await checkLock(f, { waitMs: 2000 }), { action: 'open', port, busy: true });
    closing = false;
    assert.deepEqual(await checkLock(f, { waitMs: 2000 }), { action: 'open', port, busy: false });
    await stop();
    fs.rmSync(f, { force: true });
  });

  test('别人的占位锁：pid 活着、一直没写全 → 当它正忙，不另起，也不抢它的锁', async () => {
    const f = path.join(tmp, 'd.lock');
    const raw = JSON.stringify({ pid: nodeChild.pid, startedAt: 'x', starting: true });
    fs.writeFileSync(f, raw);
    const t0 = Date.now();
    assert.deepEqual(await acquireLock(f, { waitMs: 600 }), { action: 'open', port: null, busy: true });
    assert.ok(Date.now() - t0 >= 550);
    assert.equal(fs.readFileSync(f, 'utf8'), raw);
  });

  test('空的锁（别人刚建出来还没写）等一下再判；一直是空的就当坏锁接手', async () => {
    const f = path.join(tmp, 'e.lock');
    fs.writeFileSync(f, '');
    setTimeout(() => fs.writeFileSync(f, JSON.stringify({ pid: nodeChild.pid, startedAt: 'x', starting: true })), 100);
    assert.deepEqual(await checkLock(f, { waitMs: 500 }), { action: 'open', port: null, busy: true });
    fs.writeFileSync(f, '{坏了');
    assert.equal((await checkLock(f, { waitMs: 500 })).action, 'start');
    assert.deepEqual(await acquireLock(f, { waitMs: 500 }), { action: 'start' });
    removeLock(f, null);
  });

  test('锁里的 pid 活着、端口 5 秒不回话：是 node → 正忙；不是 node（pid 被复用了）→ 旧锁接手', async () => {
    assert.equal(await isNodeProcess(nodeChild.pid), true);
    assert.equal(await isNodeProcess(process.pid), true);
    if (process.platform === 'win32') assert.equal(await isNodeProcess(pingChild.pid), false);
    const f = path.join(tmp, 'g.lock');
    const port = await listen(() => { /* 一直不答 */ });
    writeLock(f, { pid: nodeChild.pid, port, token: 'tk', startedAt: '' });
    assert.deepEqual(await checkLock(f, { waitMs: 600 }), { action: 'open', port, busy: true });
    writeLock(f, { pid: pingChild.pid, port, token: 'tk', startedAt: '' });
    const r = await checkLock(f, { waitMs: 600 });
    assert.equal(r.action, process.platform === 'win32' ? 'start' : 'open');
    if (process.platform === 'win32') {
      assert.equal(r.why, 'notNode');
      assert.deepEqual(await acquireLock(f, { waitMs: 600 }), { action: 'start' });
      assert.equal(readLockState(f).lock.pid, process.pid);
      removeLock(f, null);
    }
    await stop();
  });

  test('接手只挪「判定为旧的那一份」：锁已经换了就不动', () => {
    const f = path.join(tmp, 'h.lock');
    fs.writeFileSync(f, 'new');
    takeOverLock(f, 'old');
    assert.equal(fs.readFileSync(f, 'utf8'), 'new');
    takeOverLock(f, 'new');
    assert.ok(!fs.existsSync(f));
    assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.startsWith('h.lock')), [], '挪开的旧锁不留');
  });
});

describe('settings.json 读不出来：改名留着，用默认设置（18.1 第 8 条）', () => {
  let tmp; let app;
  before(async () => { tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'f1-set-')); });
  after(async () => {
    await app?.close().catch(() => {});
    await fsp.rm(tmp, { recursive: true, force: true });
  });
  test('坏的 settings.json → settings.坏的.<时间>.json，内容原样；之后存设置写的是新文件', async () => {
    const data = path.join(tmp, 'data');
    await fsp.mkdir(data, { recursive: true });
    const bad = '{"engine":"mock", 写坏了';
    fs.writeFileSync(path.join(data, 'settings.json'), bad);
    // 12-14 起设置里没有 AI 的那几样（不找、不叫任何 AI），默认设置只有字号
    app = await createApp({ dataDir: data, trashDir: path.join(tmp, 'trash'), quiet: true });
    const kept = fs.readdirSync(data).filter((n) => /^settings\.坏的\.\d{8}-\d{6}\.json$/.test(n));
    assert.equal(kept.length, 1, fs.readdirSync(data).join(','));
    assert.equal(fs.readFileSync(path.join(data, kept[0]), 'utf8'), bad);
    assert.ok(!fs.existsSync(path.join(data, 'settings.json')));
    assert.deepEqual(app.ctx.settings.get(), { fontSize: '中' }, '默认设置（坏文件里的 engine: mock 不认）');
    await app.ctx.settings.set({ fontSize: '大' });
    assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')).fontSize, '大');
    assert.equal(fs.readFileSync(path.join(data, kept[0]), 'utf8'), bad, '留着的那份没被盖掉');
  });
  test('好的 settings.json 不动', async () => {
    const data = path.join(tmp, 'data2');
    await fsp.mkdir(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ engine: 'mock', fontSize: '大' }));
    const a = await createApp({ dataDir: data, trashDir: path.join(tmp, 'trash'), quiet: true });
    assert.equal(a.ctx.settings.get().fontSize, '大');
    assert.deepEqual(fs.readdirSync(data).filter((n) => n.includes('坏的')), []);
    await a.close();
  });
});

describe('两个进程同时启动（间隔 0 秒，跑 5 次）：每次都只活一个', () => {
  let PORT; // 两个服务都用这一个端口
  let tmp;
  const kids = [];
  before(async () => {
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'f1-race-'));
    PORT = await freePort();
    // 两个都要这一个端口（不换端口）：输的那个该因为锁退出（退出码 3 或 4），不该是撞上端口被占
    const busy = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);
    assert.equal(busy, false, `${PORT} 要空着`);
  });
  after(async () => {
    for (const k of kids) { try { k.kill(); } catch { /* 已经没了 */ } }
    await sleep(500);
    await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const start = (data) => {
    const c = spawn(process.execPath, ['server/index.mjs', `--port=${PORT}`, `--data=${data}`, `--trash=${path.join(tmp, 'trash')}`], {
      cwd: APP, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, WB_DEVSIM: '' },
    });
    kids.push(c);
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    const exited = new Promise((r) => c.on('exit', (code) => r(code)));
    return { c, exited, get out() { return out; } };
  };
  const health = async (p) => { try { return await (await fetch(`http://127.0.0.1:${p}/api/health`, { signal: AbortSignal.timeout(2000) })).json(); } catch { return null; } };

  test('5 轮：一个开着、一个因为锁退出（退出码 4：另一个好好开着；另一个还没开好、等不及时是 3）；锁是开着的那个的；后面几轮带着上一轮被硬杀留下的旧锁', async () => {
    const data = path.join(tmp, 'data');
    await fsp.mkdir(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ engine: 'mock' }));
    for (let round = 1; round <= 5; round++) {
      const a = start(data);
      const b = start(data);
      const codes = await Promise.all([a, b].map((x) => Promise.race([x.exited, sleep(15000).then(() => 'running')])));
      const alive = [a, b].filter((x, i) => codes[i] === 'running');
      const gone = codes.filter((c) => c !== 'running');
      assert.equal(alive.length, 1, `第 ${round} 轮：${codes.join(',')}；${a.out} | ${b.out}`);
      assert.equal(gone.length, 1);
      assert.ok([3, 4].includes(gone[0]), `第 ${round} 轮另一个因为锁退出（退出码 ${gone[0]}）`);
      const h = await health(PORT);
      const lock = readLockState(path.join(data, '.lock'));
      assert.ok(h && lock.state === 'full' && lock.lock.token === h.token && lock.lock.pid === alive[0].c.pid, `第 ${round} 轮锁对得上`);
      assert.ok(![a, b].some((x) => /被别的程序占着/.test(x.out)), `第 ${round} 轮没有第二个换端口另起`);
      assert.ok(/已经开着/.test(gone.length ? [a, b].find((x) => x !== alive[0]).out : ''), '退出的那个说了「已经开着」');
      alive[0].c.kill(); // 硬杀：锁留下，下一轮是旧锁
      await alive[0].exited;
      assert.equal(readLockState(path.join(data, '.lock')).state, 'full', '硬杀后旧锁还在');
    }
  });
});

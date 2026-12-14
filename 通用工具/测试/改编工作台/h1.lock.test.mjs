// H1：占位锁（规格 19.1 第 7 条）——starting 锁等满了还没写全：pid 不是 node.exe → 接手；是 node.exe 但占位过了 60 秒 → 也接手
// 跑法：node --test 通用工具/测试/改编工作台/h1.lock.test.mjs
// 最后一组真起服务，端口现问系统要一个空着的；没接上本机服务、数据目录里设成测试用的假引擎，叫不了任何 AI。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkLock, acquireLock, readLockState, removeLock, isNodeProcess, STARTING_STALE_MS } from '../../改编工作台/server/index.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 端口现问系统要一个空着的（两遍测试同时跑也不撞）
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const PORT = await freePort();

describe('占位锁等满了还没写全', () => {
  let tmp; let nodeChild; let pingChild;
  before(async () => {
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'h1-lock-'));
    nodeChild = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
    // 活着、但不是 node 的进程（模拟锁里的 pid 被别的程序复用了）
    pingChild = spawn('ping', ['-n', '120', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
    await sleep(300);
  });
  after(async () => {
    try { nodeChild.kill(); } catch { /* 已经没了 */ }
    try { pingChild.kill(); } catch { /* 已经没了 */ }
    await fsp.rm(tmp, { recursive: true, force: true });
  });
  const iso = (ago) => new Date(Date.now() - ago).toISOString();

  test('pid 活着但不是 node（假的 isNode）→ 当旧锁接手', async () => {
    const f = path.join(tmp, 'a.lock');
    const raw = JSON.stringify({ pid: nodeChild.pid, startedAt: iso(1000), starting: true });
    fs.writeFileSync(f, raw);
    const r = await checkLock(f, { waitMs: 300, isNode: async () => false });
    assert.deepEqual(r, { action: 'start', why: 'notNode', raw });
    assert.deepEqual(await acquireLock(f, { waitMs: 300, isNode: async () => false }), { action: 'start' });
    assert.equal(readLockState(f).lock.pid, process.pid);
    removeLock(f, null);
  });

  test('pid 是 node、占位过了 60 秒 → 也接手；不到 60 秒 → 还是正忙，锁不动', async () => {
    const f = path.join(tmp, 'b.lock');
    const old = JSON.stringify({ pid: nodeChild.pid, startedAt: iso(STARTING_STALE_MS + 5000), starting: true });
    fs.writeFileSync(f, old);
    assert.deepEqual(await checkLock(f, { waitMs: 300, isNode: async () => true }), { action: 'start', why: 'staleStarting', raw: old });
    const fresh = JSON.stringify({ pid: nodeChild.pid, startedAt: iso(10_000), starting: true });
    fs.writeFileSync(f, fresh);
    assert.deepEqual(await acquireLock(f, { waitMs: 300, isNode: async () => true }), { action: 'open', port: null, busy: true });
    assert.equal(fs.readFileSync(f, 'utf8'), fresh);
    // startedAt 读不懂：不敢抢，当它正忙
    const odd = JSON.stringify({ pid: nodeChild.pid, startedAt: 'x', starting: true });
    fs.writeFileSync(f, odd);
    assert.deepEqual(await checkLock(f, { waitMs: 300, isNode: async () => true }), { action: 'open', port: null, busy: true });
    fs.rmSync(f);
  });

  test('真的 tasklist：活着的 ping 进程的 pid 写在 starting 锁里 → 接手', { skip: process.platform !== 'win32' }, async () => {
    assert.equal(await isNodeProcess(pingChild.pid), false);
    const f = path.join(tmp, 'c.lock');
    fs.writeFileSync(f, JSON.stringify({ pid: pingChild.pid, startedAt: iso(1000), starting: true }));
    assert.equal((await checkLock(f, { waitMs: 300 })).why, 'notNode');
    // 真 node 进程、刚占的位：照旧当它正忙
    fs.writeFileSync(f, JSON.stringify({ pid: nodeChild.pid, startedAt: iso(1000), starting: true }));
    assert.deepEqual(await checkLock(f, { waitMs: 300 }), { action: 'open', port: null, busy: true });
    fs.rmSync(f);
  });

  test('G1 复现：起到一半被硬杀留下 starting 锁、pid 被别的程序占了 → 双击照样起得来（真起服务）', { skip: process.platform !== 'win32', timeout: 60_000 }, async () => {
    const data = path.join(tmp, 'data');
    const trash = path.join(tmp, 'trash');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ engine: 'mock' }));
    const lock = path.join(data, '.lock');
    fs.writeFileSync(lock, JSON.stringify({ pid: pingChild.pid, startedAt: iso(2000), starting: true }));
    for (let round = 1; round <= 2; round++) {
      const d = spawn(process.execPath, ['server/index.mjs', `--port=${PORT}`, `--data=${data}`, `--trash=${trash}`], { cwd: APP, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let out = '';
      d.stdout.on('data', (x) => { out += x; });
      const exited = new Promise((r) => d.on('exit', (c) => r(c)));
      let ok = false;
      for (let i = 0; i < 150 && !ok; i++) {
        await sleep(100);
        if (/已经开好了/.test(out)) ok = true;
      }
      try {
        assert.ok(ok, `第 ${round} 次没起来：${out}`);
        const h = await (await fetch(`http://127.0.0.1:${PORT}/api/health`)).json();
        // 12-14 起 health 不再报引擎：只说接没接上本机服务（单独起的没接上）
        assert.equal(h.ok, true);
        assert.equal(h.linked, false);
        assert.ok(!('engine' in h));
        const s = readLockState(lock);
        assert.equal(s.state, 'full');
        assert.equal(s.lock.port, PORT);
      } finally {
        d.kill();
        await Promise.race([exited, sleep(5000)]);
      }
      // 再留一把坏的 starting 锁，第二轮再起
      fs.writeFileSync(lock, JSON.stringify({ pid: pingChild.pid, startedAt: iso(2000), starting: true }));
    }
    fs.rmSync(lock, { force: true });
  });
});

// 改编工作台的后台（接入.cjs 单开的子进程）跟着本机服务走：本机服务没了，后台跟着没
// 三种情形：只断开 IPC（本机服务调 close()，自己还开着）、只硬杀本机服务那一个进程（不连带；桌面软件关本机服务时比这还多关一些）、
//           后台自己被硬杀（本机服务还在）。不用 taskkill /T：Windows 的父进程号会被复用，/T 可能连上别人的进程。
// 12-14 起后台自己不开叫 AI 的进程（AI 一律交给本机服务的 AI 任务，ai/hand.mjs），这里只看后台本身和它的锁。
// 跑法：node --test 通用工具/测试/改编工作台/子进程.test.mjs
// 代替本机服务的那个小服务只开在 8880–8899（占了就往后挪）；不给 jobs、port，后台只有测试用的假引擎，叫不了任何 AI。
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台', 'server', '接入.cjs');
const TMP = path.join(os.tmpdir(), 'gzt-tests', `zijincheng-${process.pid}`); // 临时文件放系统临时目录
fs.mkdirSync(TMP, { recursive: true });
const PARENT_JS = path.join(TMP, 'parent.cjs');
fs.writeFileSync(PARENT_JS, [
  '// 代替本机服务：装上接入.cjs（不给 jobs、port），/api/adapt/… 交给它；标准输入来一句 close 就调 close()（自己不退）',
  "const http = require('http');",
  'const [entry, root, lo, hi] = process.argv.slice(2);',
  "const mount = require(entry)({ ROOT: root, log: (s) => process.stdout.write(String(s) + '\\n') });",
  'const srv = http.createServer((req, res) => {',
  "  const url = new URL(req.url, 'http://x');",
  "  if (url.pathname.startsWith('/api/adapt/')) return mount.handle(req, res, url);",
  '  res.writeHead(404).end();',
  '});',
  '// 只开在给的那一段端口里：占了就往后挪',
  'let p = Number(lo);',
  "srv.on('error', (e) => {",
  "  if (e.code === 'EADDRINUSE' && p < Number(hi)) { p++; srv.close(); srv.listen(p, '127.0.0.1'); return; }",
  "  process.stdout.write(JSON.stringify({ listenError: e.code || String(e) }) + '\\n'); process.exit(1);",
  '});',
  "srv.on('listening', () => process.stdout.write(JSON.stringify({ port: srv.address().port }) + '\\n'));",
  "srv.listen(p, '127.0.0.1');",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (s) => {",
  "  if (!s.includes('close')) return;",
  '  const t0 = Date.now();',
  "  mount.close().then(() => process.stdout.write(JSON.stringify({ closed: Date.now() - t0 }) + '\\n'));",
  '});',
].join('\n'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function gone(pid, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (!alive(pid)) return true;
  return !alive(pid);
}
async function until(fn, ms, what) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (fn()) return;
  assert.ok(fn(), `等了 ${ms} 毫秒还没${what}`);
}
function ask(port, { method = 'GET', path: p, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const q = http.request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (s += c));
      res.on('end', () => { let data = null; try { data = JSON.parse(s); } catch { /* 不是 JSON */ } resolve({ status: res.statusCode, text: s, data }); });
    });
    q.on('error', reject);
    q.end(body);
  });
}
const lockPid = (file) => { try { return Number(JSON.parse(fs.readFileSync(file, 'utf8')).pid) || 0; } catch { return 0; } };

const kids = [];
after(async () => {
  for (const k of kids) if (k.exitCode === null && k.signalCode === null) { try { k.kill(); } catch { /* 已经没了 */ } }
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

// 开一个「本机服务」→ 头一个请求开出后台（开一本示例书）→ 后台写好锁
async function startParent(name) {
  const root = path.join(TMP, name);
  const data = path.join(root, '项目', '.改编');
  fs.mkdirSync(data, { recursive: true });
  const env = { ...process.env };
  for (const k of ['ANTOU_CLAUDE', 'GZT_ENGINE_DIR', 'NODE_OPTIONS']) delete env[k];
  const parent = spawn(process.execPath, [PARENT_JS, ENTRY, root, '8880', '8899'], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  kids.push(parent);
  const lines = [];
  let buf = '';
  parent.stdout.setEncoding('utf8');
  parent.stdout.on('data', (s) => { const ls = (buf + s).split(/\r?\n/); buf = ls.pop(); lines.push(...ls); });
  parent.stderr.setEncoding('utf8');
  parent.stderr.on('data', (s) => lines.push('[stderr] ' + s));
  const msg = async (key, ms = 10000) => {
    const find = () => lines.find((l) => l.startsWith(`{"${key}"`));
    await until(() => !!find(), ms, `收到 ${key}：\n${lines.join('\n')}`);
    return JSON.parse(find());
  };
  const { port } = await msg('port');
  assert.ok(port >= 8880 && port <= 8899, `代替本机服务的只开在 8880–8899：${port}`);
  const r = await ask(port, { method: 'POST', path: '/api/adapt/projects/sample' });
  assert.equal(r.status, 200, r.text + '\n' + lines.join('\n'));
  const lock = path.join(data, '.lock');
  await until(() => lockPid(lock) > 0, 15000, `后台写好锁：\n${lines.join('\n')}`);
  const child = lockPid(lock);
  assert.ok(alive(parent.pid) && alive(child), '本机服务、后台都开着');
  assert.notEqual(child, parent.pid);
  return { parent, child, lines, msg, data };
}

describe('本机服务没了，后台跟着没', () => {
  test('只断开 IPC（本机服务调 close()，自己还开着）：后台 3 秒内收尾退出，删掉锁', async () => {
    const s = await startParent('ipc');
    s.parent.stdin.write('close\n');
    const { closed } = await s.msg('closed');
    assert.ok(closed < 3000, `收尾用了 ${closed} 毫秒`);
    assert.ok(await gone(s.child, 3000), '后台退了');
    assert.ok(alive(s.parent.pid), '本机服务那一头还开着：后台是因为 IPC 断了才走的');
    assert.ok(!fs.existsSync(path.join(s.data, '.lock')), '正常收尾，锁删掉了');
    s.parent.kill();
  });

  test('只硬杀本机服务那一个进程（不连带）', async () => {
    const s = await startParent('parent-only');
    process.kill(s.parent.pid);
    for (const pid of [s.parent.pid, s.child]) assert.ok(await gone(pid), `${pid} 还在`);
  });

  test('后台自己被硬杀：本机服务还在，记一句「后台退出了」', async () => {
    const s = await startParent('child-only');
    process.kill(s.child);
    assert.ok(await gone(s.child), `${s.child} 还在`);
    assert.ok(alive(s.parent.pid));
    await until(() => s.lines.some((l) => l.includes('后台退出了')), 5000, `记下「后台退出了」：\n${s.lines.join('\n')}`);
    s.parent.kill();
  });
});

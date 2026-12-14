// 小说改编并进本机服务（.agents\skills\annotate-live\server.js）：/api/adapt/… 由本机服务转给改编工作台的后台（接入.cjs 单开的子进程）
// 本机服务用哪一份：环境变量 GZT_SERVICE_JS；没写就用软件里正式的那一份。
// 测：页面由本机服务发；没带 X-Antou、别的网页的 Origin 一律 403（后台都不开）；转过去的接口（health、没有的接口回 JSON 404、页面发的 POST、PATCH）；
//     SSE 用 fetch 读得到头一条；后台开不起来时 /api/adapt/… 回 JSON 503、本机服务别的照常（/api/ping）；
//     本机服务被硬关（只关它那一个进程）时后台跟着没。
// 跑法：node --test 通用工具/测试/改编工作台/服务并入.test.mjs
// 本机服务开在临时的总文件夹上，端口在 8880–8889 里挑空着的（不碰 8766；8890–8899 留给 交给AI.service 那一份同时跑）。
// 不叫任何 AI：本机服务带假通道 mock（ANTOU_MOCK_DIR）、假的 codex-chat（ANTOU_CODEX_CHAT），和 tools/app-service.mjs 一样。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pickPort, FAKE_CODEX_CHAT } from './tools/app-service.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(HERE, '..', '..'); // 通用工具
const SERVICE_JS = process.env.GZT_SERVICE_JS ? path.resolve(process.env.GZT_SERVICE_JS) : path.join(TOOLS, '..', '.agents', 'skills', 'annotate-live', 'server.js');
const MISSING = fs.existsSync(SERVICE_JS) ? false : `找不到本机服务：${SERVICE_JS}`;

const TMP = path.join(os.tmpdir(), 'gzt-tests', `bingru-${process.pid}`); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(path.join(TMP, 'bin'), { recursive: true });
const FAKE_CODEX = path.join(TMP, 'bin', 'codex-chat.ps1');
fs.writeFileSync(FAKE_CODEX, FAKE_CODEX_CHAT);
const PORTS = [8880, 8889];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function gone(pid, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (!alive(pid)) return true;
  return !alive(pid);
}
const A = { 'X-Antou': '1' };
// 按 PID 只关自己开的那一个进程（不用 taskkill /T：Windows 的父进程号会被复用，/T 可能连上别人的进程）
const killPid = (pid) => { try { process.kill(pid); } catch { /* 已经没了 */ } };

const services = [];
after(async () => {
  for (const s of services) if (s.svc.exitCode === null && s.svc.signalCode === null) killPid(s.svc.pid);
  await sleep(300);
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

// 开一个本机服务：临时的总文件夹（dataIsFile：项目\.改编 是个文件）、8880–8889 里空着的端口（挑中以后被别人抢先占了就换一个，最多三回）
async function startService(name, { dataIsFile = false } = {}) {
  const tmp = path.join(TMP, name);
  const root = path.join(tmp, 'root');
  const data = path.join(root, '项目', '.改编');
  const mock = path.join(tmp, 'mock');
  fs.mkdirSync(mock, { recursive: true });
  if (dataIsFile) {
    fs.mkdirSync(path.dirname(data), { recursive: true });
    fs.writeFileSync(data, '这里本来该是个文件夹');
  } else {
    fs.mkdirSync(data, { recursive: true });
  }
  let out = '';
  for (let tries = 0; tries < 3; tries++) {
    const port = await pickPort(PORTS);
    const env = {
      ...process.env,
      ANTOU_ROOT: root, ANTOU_TOOLS: TOOLS, ANTOU_PORT: String(port),
      ANTOU_NAMING_OLD: path.join(tmp, '命名老文件.json'), AIVIDEO_STATE: path.join(tmp, 'wangpan'), ANTOU_ASSET_SYNC: '0',
      ANTOU_MOCK_DIR: mock, ANTOU_MOCK_MS: '50', ANTOU_CODEX_CHAT: FAKE_CODEX, WB_NO_EXPLORER: '1', USERPROFILE: path.join(tmp, 'home'),
    };
    for (const k of ['ANTOU_PAGE', 'ANTOU_CLAUDE', 'ANTOU_JIMENG']) delete env[k];
    fs.mkdirSync(env.USERPROFILE, { recursive: true });
    const svc = spawn(process.execPath, [SERVICE_JS], { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    out = '';
    svc.stdout.on('data', (d) => (out += d));
    svc.stderr.on('data', (d) => (out += d));
    const s = { svc, port, root, data, base: `http://127.0.0.1:${port}`, out: () => out };
    services.push(s);
    for (let i = 0; i < 150; i++) {
      if (svc.exitCode !== null) break;
      // 回话的得是自己开的这一个（abs 是它的总文件夹）：同时跑的别的测试也在这一段端口开假的本机服务，抢先占了端口时回的是它们
      try { const r = await fetch(s.base + '/api/ping', { headers: A }); if (r.ok && path.resolve(String((await r.json()).abs || '')).toLowerCase() === path.resolve(root).toLowerCase()) return s; } catch { /* 还没开好 */ }
      await sleep(100);
    }
    if (svc.exitCode === null) killPid(svc.pid);
    if (!/EADDRINUSE|已经被占了/.test(out)) break;   // 不是端口被占：不再换（12-14：本机服务自己说的是「端口 N 已经被占了」；挑的时候空着、开的时候被同时跑的测试抢了）
  }
  throw new Error('本机服务没开起来：' + out);
}

describe('本机服务转 /api/adapt/…', { skip: MISSING }, () => {
  let s;
  before(async () => { s = await startService('main'); });

  test('/api/ping 照常（版本 34 起）；小说改编的页面由本机服务发', async () => {
    const r = await fetch(s.base + '/api/ping', { headers: A });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.ok(j.v >= 34, `本机服务的版本是 ${j.v}`);
    const page = await fetch(s.base + encodeURI('/通用工具/改编工作台/index.html'));
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
  });

  test('页面只许同源的框套（别的网页套不进框，骗不了人去点）：小说改编、项目管理的页面都带 X-Frame-Options 和 CSP frame-ancestors；脚本不用带', async () => {
    for (const p of ['/', '/通用工具/改编工作台/index.html']) {
      const r = await fetch(s.base + encodeURI(p));
      assert.equal(r.status, 200, p);
      assert.match(r.headers.get('content-type'), /text\/html/, p);
      assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN', p);
      assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'self'", p);
    }
    const js = await fetch(s.base + encodeURI('/通用工具/改编工作台/js/main.js'));
    assert.equal(js.status, 200);
    assert.equal(js.headers.get('x-frame-options'), null, '脚本不是页面，不用带');
  });

  test('没带 X-Antou、别的网页的 Origin：本机服务直接 403，后台都不开', async () => {
    let r = await fetch(s.base + '/api/adapt/health');
    assert.equal(r.status, 403);
    assert.match(await r.text(), /X-Antou/);
    r = await fetch(s.base + '/api/adapt/health', { headers: { ...A, Origin: 'http://evil.example' } });
    assert.equal(r.status, 403);
    assert.match(await r.text(), /Origin/);
    r = await fetch(s.base + '/api/adapt/projects/sample', { method: 'POST', headers: { ...A, Origin: 'http://evil.example' } });
    assert.equal(r.status, 403);
    assert.ok(!fs.existsSync(path.join(s.data, '.lock')), '后台没开');
    assert.deepEqual(fs.readdirSync(s.data).filter((n) => n.startsWith('p_')), [], '书架上没被塞进书');
  });

  test('转过去的接口：health、没有的接口回 JSON 404、页面发的 POST / PATCH（带着本机服务自己的 Origin）', async () => {
    let r = await fetch(s.base + '/api/adapt/health', { headers: A });
    assert.equal(r.status, 200);
    const h = await r.json();
    assert.equal(h.app, 'gaibian-gongzuotai');
    assert.equal(h.linked, true, '后台接上了本机服务（叫 AI 交给本机服务的 AI 任务）');
    assert.equal('engine' in h, false, '12-14 起没有「用哪个引擎」了');
    r = await fetch(s.base + '/api/adapt/x', { headers: A });
    assert.equal(r.status, 404);
    assert.match(r.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await r.json(), { error: { code: 'notFound', message: '没有这个接口。' } });
    const page = { ...A, Origin: s.base, 'Sec-Fetch-Site': 'same-origin' };
    r = await fetch(s.base + '/api/adapt/projects/sample', { method: 'POST', headers: page });
    assert.equal(r.status, 200);
    const pid = (await r.json()).project.id;
    r = await fetch(s.base + `/api/adapt/projects/${pid}`, { method: 'PATCH', headers: { ...page, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '雾港来信（本机服务转的）' }) });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).project.title, '雾港来信（本机服务转的）');
    assert.ok(fs.existsSync(path.join(s.data, pid, 'project.json')), '书放在 项目\\.改编 里');
  });

  test('SSE：用 fetch 读得到头一条（连上了），回话一直开着', async () => {
    const ac = new AbortController();
    const r = await fetch(s.base + '/api/adapt/events', { headers: A, signal: ac.signal });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/event-stream/);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let text = '';
    let ended = false;
    const deadline = Date.now() + 5000;
    while (!text.includes(': 连上了') && Date.now() < deadline) {
      const x = await Promise.race([reader.read(), sleep(Math.max(0, deadline - Date.now())).then(() => null)]);
      if (!x) break;
      if (x.done) { ended = true; break; }
      text += dec.decode(x.value, { stream: true });
    }
    assert.ok(text.includes(': 连上了'), `收到的：${JSON.stringify(text)}`);
    assert.equal(ended, false, '回话一直开着');
    ac.abort();
    await reader.cancel().catch(() => {});
  });

  test('本机服务被硬关（只关它那一个进程，不连带）：后台跟着没', async () => {
    const lock = JSON.parse(fs.readFileSync(path.join(s.data, '.lock'), 'utf8'));
    assert.ok(alive(lock.pid), '后台开着');
    killPid(s.svc.pid);
    assert.ok(await gone(s.svc.pid), '本机服务没了');
    assert.ok(await gone(lock.pid), '后台跟着没了');
  });
});

describe('后台开不起来：本机服务别的照常', { skip: MISSING }, () => {
  test('项目\\.改编 是个文件：/api/adapt/… 回 JSON 503，/api/ping 照常', async () => {
    const s = await startService('datafile', { dataIsFile: true });
    let r = await fetch(s.base + '/api/adapt/health', { headers: A });
    assert.equal(r.status, 503);
    assert.match(r.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await r.json(), { error: { code: 'down', message: '小说改编的后台没开起来，过一会儿再试。' } });
    r = await fetch(s.base + '/api/ping', { headers: A });
    assert.equal(r.status, 200);
    assert.ok((await r.json()).v >= 34);
    assert.match(s.out(), /\[改编\] 放书的文件夹建不起来/);
    assert.equal(fs.readFileSync(s.data, 'utf8'), '这里本来该是个文件夹');
    killPid(s.svc.pid);
    assert.ok(await gone(s.svc.pid));
  });
});

// 接入.cjs：本机服务把 /api/adapt/… 转给改编工作台的后台（单开的子进程）
// 测：地址怎么换（问号后面照带；下载用的 files/ 拿掉了）、请求头（Host 换掉，Origin、X-Antou 不带）、请求体原样接过去（5 MB 的书）、
//     SSE 来一点转一点、页面那头断了转过去的也掐掉、放书的文件夹建不起来回 JSON 503、子进程没了下次再开、
//     接连开不起来歇一歇（没记的行补记最后几行）、锁还被上一个后台占着就等（退出码 3）、另一份本机服务开着它就隔一阵再看（退出码 4）、
//     后台卡住（请求没动静就掐掉，回 503 slow；问 health 接连不应就关掉重开，这期间回 503 stuck）、
//     小说改编没装全（退出码 21、加载文件出错：回 503 missing 说少了哪个，不连着重开）、后台开着时 .改编 改不了名、
//     放书的文件夹里放说明文件、被改了名照实说（503 moved，不悄悄建空的）、调工厂函数时什么都不开、close()。
// 跑法：node --test 通用工具/测试/改编工作台/接入.test.mjs
// 不叫任何真的 AI：这里装 接入.cjs 时不给 jobs、port（没接上本机服务），后台只有测试用的假引擎（settings.json 的 engine: mock），没设的叫不了 AI。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台', 'server', '接入.cjs');

// 数开了几个子进程：先换掉 fork，再加载 接入.cjs（它加载时就把 fork 取走了）
const cp = require('node:child_process');
const realFork = cp.fork;
const forked = [];
cp.fork = function fork(...a) {
  const p = realFork.apply(this, a);
  forked.push(p);
  return p;
};
const mountAdapt = require(ENTRY);
const { upstream } = mountAdapt;

const TMP = path.join(os.tmpdir(), 'gzt-tests', `jieru-${process.pid}`); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP, { recursive: true });
const ENV0 = { NODE_ENV: process.env.NODE_ENV, NODE_OPTIONS: process.env.NODE_OPTIONS };
process.env.NODE_ENV = 'test'; // 后台多一种「echo」任务：一步一步报进度（测 SSE）
const setEnv = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
async function gone(pid, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (!alive(pid)) return true;
  return !alive(pid);
}
async function until(fn, ms, what) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (fn()) return;
  assert.ok(fn(), `等了 ${ms} 毫秒还没${what}`);
}
const dataOf = (root) => path.join(root, '项目', '.改编');
const lockOf = (root) => { try { return JSON.parse(fs.readFileSync(path.join(dataOf(root), '.lock'), 'utf8')); } catch { return null; } };
function newRoot(name, { mock = true } = {}) {
  const root = path.join(TMP, name);
  fs.mkdirSync(root, { recursive: true });
  if (mock) {
    fs.mkdirSync(dataOf(root), { recursive: true });
    fs.writeFileSync(path.join(dataOf(root), 'settings.json'), JSON.stringify({ engine: 'mock' }));
  }
  return root;
}
// 这个端口上建立着的连接（两头都在本机：一条连接两行）
function established(port) {
  const me = `127.0.0.1:${port}`;
  const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true });
  return out.split(/\r?\n/).filter((l) => / ESTABLISHED /.test(l) && l.trim().split(/\s+/).slice(1, 3).includes(me)).length;
}

// 装上接入.cjs 的小服务（代替本机服务：/api/adapt/… 交给 handle，别的 404）
const opened = [];
async function mount(root, timing, factory = mountAdapt) {
  const logs = [];
  const m = factory({ ROOT: root, log: (s) => logs.push(String(s)), timing });
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/adapt' || url.pathname.startsWith('/api/adapt/')) return m.handle(req, res, url);
    res.writeHead(404).end();
  });
  srv.requestTimeout = 0;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const it = { m, logs, srv, root, port: srv.address().port };
  opened.push(it);
  return it;
}
function ask(port, { method = 'GET', path: p = '/api/adapt/health', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const q = http.request({ host: '127.0.0.1', port, method, path: p, headers, agent: false }, (res) => {
      const bufs = [];
      res.on('data', (c) => bufs.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(bufs);
        const text = buf.toString('utf8');
        let data = null;
        try { data = JSON.parse(text); } catch { /* 不是 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, buf, text, data });
      });
      res.on('error', reject);
    });
    q.on('error', reject);
    q.end(body);
  });
}
const down = { error: { code: 'down', message: '小说改编的后台没开起来，过一会儿再试。' } };

after(async () => {
  for (const it of opened) {
    await it.m.close();
    it.srv.closeAllConnections?.();
    await new Promise((r) => it.srv.close(() => r()));
  }
  for (const [k, v] of Object.entries(ENV0)) setEnv(k, v);
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe('地址和请求头怎么换（upstream）', () => {
  const U = (s) => new URL(s, 'http://127.0.0.1:8766');
  test('/api/adapt/<x> → /api/<x>；问号后面照带；files/ 不再另转（下载那一套拿掉了）', () => {
    const cases = [
      ['/api/adapt/health', '/api/health'],
      ['/api/adapt/projects', '/api/projects'],
      ['/api/adapt/projects/p_abc123/chapters?q=%E9%9B%BE&from=c1', '/api/projects/p_abc123/chapters?q=%E9%9B%BE&from=c1'],
      ['/api/adapt/events?pid=p_abc123', '/api/events?pid=p_abc123'],
      ['/api/adapt/files/p_abc123/%E7%AC%AC1%E9%9B%86.docx', '/api/files/p_abc123/%E7%AC%AC1%E9%9B%86.docx'],
      ['/api/adapt/files/p_abc123/sub/a.txt?t=1', '/api/files/p_abc123/sub/a.txt?t=1'],
      ['/api/adapt/filesx/a', '/api/filesx/a'],
      ['/api/adapt', '/api'],
      ['/api/adapt/', '/api/'],
    ];
    for (const [from, to] of cases) assert.equal(upstream(U(from), {}, 4321).path, to, from);
  });

  test('请求头：Host 换成子进程的，Origin、X-Antou 和只管这一段连接的头不带，别的照带', () => {
    const h = {
      host: '127.0.0.1:8766', origin: 'http://127.0.0.1:8766', 'x-antou': '1',
      connection: 'keep-alive', 'keep-alive': 'timeout=5', 'proxy-connection': 'keep-alive', upgrade: 'websocket', te: 'trailers', trailer: 'x-y',
      'content-type': 'application/json', 'content-length': '12', accept: 'text/event-stream', 'sec-fetch-site': 'same-origin', 'last-event-id': '7',
    };
    const out = upstream(U('/api/adapt/settings'), h, 4321);
    assert.deepEqual(out.headers, {
      host: '127.0.0.1:4321', 'content-type': 'application/json', 'content-length': '12', accept: 'text/event-stream', 'sec-fetch-site': 'same-origin', 'last-event-id': '7',
    });
    assert.equal(h.origin, 'http://127.0.0.1:8766', '原来的请求头不动');
    const chunked = upstream(U('/api/adapt/projects/import?name=a.txt'), { host: 'x', 'transfer-encoding': 'chunked', 'content-type': 'application/octet-stream' }, 1);
    assert.deepEqual(chunked.headers, { host: '127.0.0.1:1', 'transfer-encoding': 'chunked', 'content-type': 'application/octet-stream' }, '分块传的照样分块往下传');
  });
});

describe('什么时候开子进程', () => {
  test('调工厂函数时什么都不做；头一个请求来了才建文件夹、开子进程（同时来几个也只开一个）', async () => {
    const root = newRoot('lazy', { mock: false }); // 没设假引擎、也没接上本机服务：照样开得起来，只是叫不了 AI
    const n = forked.length;
    const it = await mount(root);
    await sleep(300);
    assert.equal(forked.length, n, '没请求就不开');
    assert.ok(!fs.existsSync(dataOf(root)), '没请求就不建放书的文件夹');
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => ask(it.port)));
    for (const r of rs) {
      assert.equal(r.status, 200, r.text);
      assert.equal(r.data.app, 'gaibian-gongzuotai');
    }
    assert.equal(forked.length, n + 1, '同时来的几个请求只开一个子进程');
    assert.ok(fs.existsSync(dataOf(root)));
    const lock = lockOf(root);
    assert.ok(lock && lock.pid === forked.at(-1).pid && alive(lock.pid), '锁是这个子进程的');
    assert.equal(rs[0].data.linked, false, '没给 jobs、port：没接上本机服务（12-14 起 health 不再报引擎）');
    assert.ok(!('engine' in rs[0].data));
    assert.ok(it.logs.some((l) => l.startsWith('[改编] 改编工作台已经开好了：http://127.0.0.1:')), it.logs.join('\n'));
  });
});

describe('转过去（真的子进程，演示模式）', () => {
  let it; let pid; let childPort;
  before(async () => {
    it = await mount(newRoot('main'));
    const r = await ask(it.port, { method: 'POST', path: '/api/adapt/projects/sample' });
    assert.equal(r.status, 200, r.text);
    pid = r.data.project.id;
    childPort = lockOf(it.root).port;
  });

  test('没有的接口：子进程回的 JSON 404 照转；问号后面的到了子进程', async () => {
    let r = await ask(it.port, { path: '/api/adapt/nothing?x=1' });
    assert.equal(r.status, 404);
    assert.match(r.headers['content-type'], /application\/json/);
    assert.deepEqual(r.data, { error: { code: 'notFound', message: '没有这个接口。' } });
    r = await ask(it.port, { path: '/api/adapt' });
    assert.equal(r.status, 404);
    assert.equal(r.data.error.code, 'notFound');
    r = await ask(it.port, { path: '/api/adapt/estimate?type=write&count=3' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.calls, 3, 'count=3 到了子进程');
    r = await ask(it.port, { path: `/api/adapt/projects/${pid}/search?q=${encodeURIComponent('雾')}` });
    assert.equal(r.status, 200, r.text);
  });

  test('请求头：本机服务那头的 Host、Origin、X-Antou 换掉、不带，子进程的门照样放行；跨站的、类型不对的照样挡', async () => {
    const h = { host: '127.0.0.1:8766', origin: 'http://127.0.0.1:8766', 'x-antou': '1', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
    let r = await ask(it.port, { method: 'PATCH', path: `/api/adapt/projects/${pid}`, headers: h, body: JSON.stringify({ title: '雾港来信（转过去改的）' }) });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.project.title, '雾港来信（转过去改的）');
    // 直接找子进程：带着本机服务的 Origin、Host 进不去（所以要换掉）
    r = await ask(childPort, { path: '/api/health', headers: { origin: 'http://127.0.0.1:8766' } });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'badOrigin');
    r = await ask(childPort, { path: '/api/health', headers: { host: '127.0.0.1:8766' } });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'badHost');
    // Sec-Fetch-Site、Content-Type 照带：子进程自己的门还管用
    r = await ask(it.port, { path: '/api/adapt/projects', headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'crossSite');
    r = await ask(it.port, { method: 'PUT', path: '/api/adapt/settings', headers: { 'content-type': 'text/plain' }, body: '{}' });
    assert.equal(r.status, 415);
    assert.equal(r.data.error.code, 'badContentType');
  });

  test('请求体不读、原样接过去：5 MB 的书照样导入，原文件一个字节不差；分块传的也行', async () => {
    const N = 400;
    const parts = [];
    for (let i = 1; i <= N; i++) parts.push(`第${i}章 雾港第${i}夜\n` + '雾从海上漫进城里，路灯一盏一盏亮起来，邮差还在雨里送信。'.repeat(160) + '\n');
    const body = Buffer.from(parts.join(''), 'utf8');
    assert.ok(body.length > 5 * 1024 * 1024, String(body.length));
    let r = await ask(it.port, {
      method: 'POST', path: '/api/adapt/projects/import?name=' + encodeURIComponent('大书.txt'),
      headers: { 'content-type': 'application/octet-stream', 'content-length': body.length }, body,
    });
    assert.equal(r.status, 200, r.text.slice(0, 300));
    assert.equal(r.data.chapters.count, N);
    const saved = fs.readFileSync(path.join(dataOf(it.root), r.data.project.id, '原著', '原文件.txt'));
    assert.ok(saved.equals(body), '子进程收到的和发出去的一样');
    // 分块传（没有 Content-Length）
    const small = Buffer.from(parts.slice(0, 30).join(''), 'utf8');
    r = await new Promise((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port: it.port, method: 'POST', path: '/api/adapt/projects/import?name=' + encodeURIComponent('分块.txt'), headers: { 'content-type': 'application/octet-stream' }, agent: false }, (res) => {
        let s = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (s += c));
        res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(s) }));
      });
      q.on('error', reject);
      for (let i = 0; i < small.length; i += 64 * 1024) q.write(small.subarray(i, i + 64 * 1024));
      q.end();
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.chapters.count, 30);
  });

  test('导出的文件不经这里取（页面不下载）：/api/adapt/files/… 转到后台是没有的接口，回 JSON 404', async () => {
    const dir = path.join(dataOf(it.root), pid, '导出');
    fs.mkdirSync(dir, { recursive: true });
    const name = '第1集 雾港.txt';
    fs.writeFileSync(path.join(dir, name), '第1集\n雾港的早晨。');
    const r = await ask(it.port, { path: `/api/adapt/files/${pid}/${encodeURIComponent(name)}?t=${Date.now()}` });
    assert.equal(r.status, 404, r.text);
    assert.deepEqual(r.data, { error: { code: 'notFound', message: '没有这个接口。' } });
    assert.equal(r.headers['content-disposition'], undefined);
  });

  test('SSE：来一点转一点（一步一步的进度陆续到，回话一直开着）', async () => {
    const frames = [];
    const q = http.get({ host: '127.0.0.1', port: it.port, path: `/api/adapt/events?pid=${pid}`, agent: false });
    const res = await new Promise((resolve, reject) => { q.on('response', resolve); q.on('error', reject); });
    let ended = false;
    q.on('error', () => {});
    res.on('error', () => {});
    res.on('end', () => { ended = true; });
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /text\/event-stream/);
    res.setEncoding('utf8');
    res.on('data', (s) => frames.push({ t: Date.now(), s }));
    await until(() => frames.some((f) => f.s.includes(': 连上了')), 5000, '收到「连上了」');
    const r = await ask(it.port, { method: 'POST', path: `/api/adapt/projects/${pid}/jobs`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'echo', params: { steps: 4, stepMs: 400, text: '雾港' } }) });
    assert.equal(r.status, 200, r.text);
    await until(() => frames.some((f) => /"state":"done"/.test(f.s)), 15000, '等到任务做完');
    const jobs = frames.filter((f) => f.s.includes('event: job'));
    const span = jobs.at(-1).t - jobs[0].t;
    assert.ok(jobs.length >= 4, `进度一条一条到（${jobs.length} 块）`);
    assert.ok(span >= 800, `进度是陆续到的，不是攒齐了一起到（头尾隔了 ${span} 毫秒）`);
    assert.ok(!frames.some((f) => f.s.includes('event: delta')), '12-14 起不吐字：没有 delta');
    assert.equal(ended, false, '回话一直开着');
    q.destroy();
  });

  test('页面那头断了：转过去的那个请求也掐掉（子进程那边的连接跟着关）', async () => {
    await until(() => established(childPort) === 0, 5000, '等前面的连接都关掉');
    const base = 0;
    const q = http.get({ host: '127.0.0.1', port: it.port, path: `/api/adapt/events?pid=${pid}`, agent: false });
    q.on('error', () => {});
    const res = await new Promise((resolve, reject) => { q.on('response', resolve); q.on('error', reject); });
    res.on('error', () => {});
    res.resume();
    await sleep(200);
    const during = established(childPort);
    assert.ok(during > base, `转过去的连接开着（${base} → ${during}）`);
    q.destroy();
    await until(() => established(childPort) <= base, 5000, '把子进程那边的连接关掉');
  });
});

describe('子进程没了：下一个请求再开', () => {
  let it;
  before(async () => { it = await mount(newRoot('refork'), { quickMs: 1 }); }); // 被杀不算「没开稳」

  test('被杀了：开着的 SSE 跟着断（不装作正常结束）；下一个请求开一个新的（接手旧锁）', async () => {
    let r = await ask(it.port);
    assert.equal(r.status, 200, r.text);
    const pid1 = lockOf(it.root).pid;
    const n = forked.length;
    const q = http.get({ host: '127.0.0.1', port: it.port, path: '/api/adapt/events', agent: false });
    q.on('error', () => {});
    const res = await new Promise((resolve, reject) => { q.on('response', resolve); q.on('error', reject); });
    let how = null;
    res.on('end', () => { how = how || 'end'; });
    res.on('error', () => { how = how || 'cut'; });
    res.on('close', () => { how = how || (res.complete ? 'end' : 'cut'); });
    res.resume();
    await sleep(200);
    process.kill(pid1); // 硬杀子进程（锁留下了）
    assert.ok(await gone(pid1));
    await until(() => how !== null, 5000, '看到 SSE 断开');
    assert.equal(how, 'cut', '子进程半路没了：这一头也断掉');
    await until(() => it.logs.some((l) => l.includes('后台退出了')), 5000, '记下「后台退出了」');
    r = await ask(it.port);
    assert.equal(r.status, 200, r.text);
    const pid2 = lockOf(it.root).pid;
    assert.notEqual(pid2, pid1);
    assert.equal(forked.length, n + 1);
  });

  test('子进程还没回话就断了：回 JSON 503（断开了）；下一个请求照常', async () => {
    let r = await ask(it.port);
    assert.equal(r.status, 200, r.text);
    const pid1 = lockOf(it.root).pid;
    let q;
    const got = new Promise((resolve, reject) => {
      // 慢慢传的导入：请求头到了子进程，请求体才传了一点
      q = http.request({ host: '127.0.0.1', port: it.port, method: 'POST', path: '/api/adapt/projects/import?name=' + encodeURIComponent('慢.txt'), headers: { 'content-type': 'application/octet-stream', 'content-length': 4 * 1024 * 1024 }, agent: false }, (res) => {
        let s = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (s += c));
        res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], data: JSON.parse(s) }));
        res.on('error', reject);
      });
      q.on('error', reject);
      q.write(Buffer.alloc(64 * 1024, 0x61));
    });
    await sleep(400);
    process.kill(pid1);
    const res = await got;
    q.destroy();
    assert.equal(res.status, 503);
    assert.match(res.type, /application\/json/);
    assert.deepEqual(res.data, { error: { code: 'lost', message: '和小说改编的后台断开了，再试一次。' } });
    assert.ok(await gone(pid1));
    await until(() => it.logs.filter((l) => l.includes('后台退出了')).length >= 2, 5000, '记下「后台退出了」');
    r = await ask(it.port);
    assert.equal(r.status, 200, r.text);
  });
});

describe('接连开不起来：歇一歇', () => {
  test('3 回开起来就退 → 都回 JSON 503；第 4 个请求不开、直接说歇着；歇完再开。子进程的输出：太长的截短，太多的不记，退出时补记最后几行', async () => {
    const hook = path.join(TMP, 'crash.cjs');
    fs.writeFileSync(hook, [
      "if (process.argv.includes('--child')) {",
      "  const fs = require('fs');",
      "  fs.writeSync(1, 'CRASH-LONG ' + 'x'.repeat(1000) + '\\n');",
      "  for (let i = 0; i < 30; i++) fs.writeSync(1, 'CRASH-LINE ' + i + '\\n');",
      '  process.exit(1);',
      '}',
    ].join('\n'));
    const it = await mount(newRoot('crash'), { restMs: 1500 });
    const n = forked.length;
    setEnv('NODE_OPTIONS', `${ENV0.NODE_OPTIONS || ''} --require "${hook.replace(/\\/g, '/')}"`.trim()); // 子进程照这个环境变量开：一开就退
    try {
      for (let i = 1; i <= 3; i++) {
        const r = await ask(it.port);
        assert.equal(r.status, 503, `第 ${i} 回`);
        assert.match(r.headers['content-type'], /application\/json/);
        assert.deepEqual(r.data, down);
      }
      assert.equal(forked.length, n + 3);
      const r4 = await ask(it.port);
      assert.equal(r4.status, 503);
      assert.deepEqual(r4.data, { error: { code: 'resting', message: '小说改编的后台刚才接连出错，歇半分钟以后会自己再试。' } });
      assert.equal(forked.length, n + 3, '歇着的时候不开');
    } finally {
      setEnv('NODE_OPTIONS', ENV0.NODE_OPTIONS);
    }
    await sleep(1700);
    const r5 = await ask(it.port);
    assert.equal(r5.status, 200, r5.text);
    assert.equal(forked.length, n + 4);
    assert.ok(it.logs.some((l) => l.includes('后台接连 3 回没开稳')), it.logs.join('\n'));
    const long = it.logs.find((l) => l.startsWith('[改编] CRASH-LONG'));
    assert.ok(long && long.endsWith('…') && long.length <= '[改编] '.length + 300 + 1, '太长的一行截短');
    const lines = it.logs.filter((l) => l.startsWith('[改编] CRASH-'));
    // 3 个子进程各 31 行：头 40 行照记；第 2 个退出时补一句「还有 22 行没记」带上它最后 5 行；第 3 个的到这一阵结束才补（一阵里只提前补一回）
    assert.ok(lines.length >= 40 && lines.length <= 50, `10 秒里照记 40 行，补记的不多（记了 ${lines.length} 行）`);
    const note = it.logs.findIndex((l) => /^\[改编\] （这一阵还有 \d+ 行没记，最后 5 行是：）$/.test(l));
    assert.ok(note > 0, '补了一句还有几行没记：' + it.logs.join('\n'));
    assert.deepEqual(it.logs.slice(note + 1, note + 6), [25, 26, 27, 28, 29].map((i) => `[改编] CRASH-LINE ${i}`), '带上崩之前的最后 5 行');
    assert.equal(it.logs.filter((l) => l.includes('行没记')).length, 1, '一阵里只提前补一回');
  });
});

describe('锁还被上一个后台占着（退出码 3）', () => {
  // 冒充「正在收尾的上一个后台」：锁里写这个测试进程的 pid（活着），health 答得上锁里的 token，还说正在收尾（closing）
  let stub; let stubPort;
  before(async () => {
    stub = http.createServer((q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ ok: true, app: 'gaibian-gongzuotai', token: 'old', closing: true })); });
    await new Promise((r) => stub.listen(0, '127.0.0.1', r));
    stubPort = stub.address().port;
  });
  after(() => new Promise((r) => { stub.closeAllConnections?.(); stub.close(() => r()); }));
  const holdLock = (root) => fs.writeFileSync(path.join(dataOf(root), '.lock'), JSON.stringify({ pid: process.pid, port: stubPort, token: 'old', startedAt: new Date().toISOString() }));

  test('一直占着：一直重开，等满 lockedMs 还不行 → JSON 503；别人的锁不动', async () => {
    const root = newRoot('locked-short');
    holdLock(root);
    const it = await mount(root, { lockedMs: 1200 });
    const n = forked.length;
    const t0 = Date.now();
    const r = await ask(it.port);
    assert.equal(r.status, 503);
    assert.deepEqual(r.data, down);
    assert.ok(Date.now() - t0 >= 1100, '等了一阵');
    assert.ok(forked.length - n >= 2, `中间一直在重开（开了 ${forked.length - n} 回）`);
    assert.ok(it.logs.some((l) => l.includes('已经开着')), it.logs.join('\n'));
    assert.equal(lockOf(root).token, 'old');
  });

  test('等的时候上一个走了（锁留着）：接手旧锁，接着开起来', async () => {
    const root = newRoot('locked-wait');
    holdLock(root);
    const it = await mount(root, { lockedMs: 8000 });
    const t0 = Date.now();
    const p = ask(it.port);
    await sleep(1200);
    await new Promise((r) => { stub.closeAllConnections?.(); stub.close(() => r()); });
    const r = await p;
    assert.equal(r.status, 200, r.text);
    assert.ok(Date.now() - t0 >= 1100);
    const lock = lockOf(root);
    assert.ok(lock.token !== 'old' && lock.pid !== process.pid && alive(lock.pid), '锁换成新开的这个');
  });
});

describe('另一份本机服务开着小说改编（退出码 4）', () => {
  // 冒充「同一个工作文件夹另一份本机服务开着的后台」：锁里写这个测试进程的 pid（活着），health 答得上锁里的 token，没在收尾
  let stub; let stubPort;
  before(async () => {
    stub = http.createServer((q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ ok: true, app: 'gaibian-gongzuotai', token: 'other' })); });
    await new Promise((r) => stub.listen(0, '127.0.0.1', r));
    stubPort = stub.address().port;
  });
  after(() => new Promise((r) => { stub.closeAllConnections?.(); stub.close(() => r()); }));

  test('一回就认出来：马上回 503 elsewhere（不连着重开），隔一阵才再看；不算没开稳、不歇；那一份关了这里就接上', async () => {
    const root = newRoot('elsewhere');
    fs.writeFileSync(path.join(dataOf(root), '.lock'), JSON.stringify({ pid: process.pid, port: stubPort, token: 'other', startedAt: new Date().toISOString() }));
    const it = await mount(root, { lockedMs: 8000, elsewhereMs: 400 });
    const n = forked.length;
    const want = { error: { code: 'elsewhere', message: '小说改编已经在另一份本机服务里开着（同一个工作文件夹开了两份本机服务）。只能留一份：关掉另一份（或者重启电脑），这里会自己接上。' } };
    const t0 = Date.now();
    let r = await ask(it.port);
    assert.equal(r.status, 503);
    assert.deepEqual(r.data, want);
    assert.ok(Date.now() - t0 < 6000, '不等满 lockedMs');
    assert.equal(forked.length, n + 1, '只开了一回');
    r = await ask(it.port);
    assert.deepEqual(r.data, want, '隔的这一阵里直接说');
    assert.equal(forked.length, n + 1, '隔的这一阵里不开');
    for (let i = 0; i < 3; i++) {
      await sleep(450);
      r = await ask(it.port);
      assert.deepEqual(r.data, want, `隔完再看，还是开着（第 ${i + 2} 回）`);
    }
    assert.equal(forked.length, n + 4);
    assert.ok(!it.logs.some((l) => l.includes('没开稳')), '另一份开着不算没开稳：' + it.logs.join('\n'));
    assert.ok(it.logs.some((l) => l.includes('已经在另一份本机服务里开着')), it.logs.join('\n'));
    assert.equal(lockOf(root).token, 'other', '别人的锁不动');
    await new Promise((res) => { stub.closeAllConnections?.(); stub.close(() => res()); }); // 那一份关了（锁留着）
    await sleep(450);
    r = await ask(it.port);
    assert.equal(r.status, 200, r.text);
    assert.notEqual(lockOf(root).token, 'other', '接手旧锁');
  });
});

describe('后台卡住了', () => {
  // 子进程里加一段：/api/test-hang 不回话（别的照常）；/api/test-freeze 整个卡死 20 秒（health 也不应）
  const hook = path.join(TMP, 'hang.cjs');
  before(() => {
    fs.writeFileSync(hook, [
      "if (process.argv.includes('--child')) {",
      "  const http = require('http');",
      '  const emit = http.Server.prototype.emit;',
      '  http.Server.prototype.emit = function (ev, req) {',
      "    if (ev === 'request' && req.url.startsWith('/api/test-hang')) return true;",
      "    if (ev === 'request' && req.url.startsWith('/api/test-freeze')) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000); return true; }",
      '    return emit.apply(this, arguments);',
      '  };',
      '}',
    ].join('\n'));
    setEnv('NODE_OPTIONS', `${ENV0.NODE_OPTIONS || ''} --require "${hook.replace(/\\/g, '/')}"`.trim());
  });
  after(() => setEnv('NODE_OPTIONS', ENV0.NODE_OPTIONS));

  test('请求一直没动静：到 idleMs 掐掉，回 503 slow（后台多半还在做，别叫人再点一次）；后台答得上 health 就不算卡住，不关它；推送（events）不掐', async () => {
    const it = await mount(newRoot('idle'), { idleMs: 1200, hangMs: 200, probeEvery: 100, probeMs: 500 });
    let r = await ask(it.port);
    assert.equal(r.status, 200, r.text);
    const pid1 = lockOf(it.root).pid;
    const q = http.get({ host: '127.0.0.1', port: it.port, path: '/api/adapt/events', agent: false });
    q.on('error', () => {});
    const sse = await new Promise((resolve, reject) => { q.on('response', resolve); q.on('error', reject); });
    let sseEnded = false;
    sse.on('close', () => { sseEnded = true; });
    sse.resume();
    const t0 = Date.now();
    const hung = ask(it.port, { path: '/api/adapt/test-hang' });
    await sleep(700);
    r = await ask(it.port);
    assert.equal(r.status, 200, '挂着一个请求，别的照常：' + r.text);
    r = await hung;
    const ms = Date.now() - t0;
    assert.ok(ms >= 1100 && ms < 5000, `等了 ${ms} 毫秒才掐`);
    assert.equal(r.status, 503);
    assert.deepEqual(r.data, { error: { code: 'slow', message: '小说改编的后台这一下做得太久，页面先不等了，它多半还在接着做。过一会儿刷新看看结果，先别再点一次。' } });
    assert.ok(it.logs.some((l) => l.includes('没动静，掐掉：GET /api/adapt/test-hang')), it.logs.join('\n'));
    assert.ok(!it.logs.some((l) => l.includes('问它也没应') || l.includes('当它卡住了')), '答得上 health：不算卡住');
    assert.equal(lockOf(it.root).pid, pid1);
    assert.ok(alive(pid1), '后台没被关');
    await sleep(300);
    assert.equal(sseEnded, false, '推送过了 idleMs 也不掐');
    q.destroy();
  });

  test('整个卡死（health 也不应）：新来的请求直接回 503 stuck，不往它那儿转；接连 3 回不应就关掉，挂着的请求回 503 lost，下一个请求开新的', async () => {
    const it = await mount(newRoot('frozen'), { hangMs: 300, probeEvery: 100, probeMs: 400, quickMs: 1 });
    let r = await ask(it.port);
    assert.equal(r.status, 200, r.text);
    const pid1 = lockOf(it.root).pid;
    const n = forked.length;
    const frozen = ask(it.port, { path: '/api/adapt/test-freeze' });
    await until(() => it.logs.some((l) => l.includes('问它也没应')), 5000, '问 health 没应');
    r = await ask(it.port);
    assert.equal(r.status, 503);
    assert.deepEqual(r.data, { error: { code: 'stuck', message: '小说改编的后台好一阵没回话了，正在重开，过一会儿再试。' } });
    await until(() => it.logs.some((l) => l.includes('当它卡住了')), 5000, '当它卡住了');
    assert.ok(await gone(pid1), '卡死的后台关掉了');
    r = await frozen;
    assert.equal(r.status, 503);
    assert.equal(r.data.error.code, 'lost');
    assert.equal(forked.length, n, '关掉的时候不马上开新的');
    r = await ask(it.port);
    assert.equal(r.status, 200, r.text);
    assert.equal(forked.length, n + 1, '下一个请求开了一个新的');
    assert.notEqual(lockOf(it.root).pid, pid1);
  });
});

describe('放书的文件夹：说明文件、被改了名', () => {
  const { MARK } = mountAdapt;
  test('头一回用到：项目\\.改编 里放一个说明文件（带 BOM，Windows 记事本认得出中文）', async () => {
    const root = newRoot('mark', { mock: false });
    const it = await mount(root);
    assert.equal((await ask(it.port)).status, 200);
    const text = fs.readFileSync(path.join(dataOf(root), MARK), 'utf8');
    assert.ok(text.startsWith('\ufeff'), '带 BOM');
    assert.match(text, /小说改编/);
    assert.match(text, /别挪、别改名/);
  });

  test('.改编 不在、项目 下面有放着说明文件的别的文件夹（被改了名）：回 503 moved 说是哪个，不开子进程，不悄悄建空的；改回来就好', async () => {
    const root = newRoot('moved', { mock: false });
    const renamed = path.join(root, '项目', '改编的书');
    fs.mkdirSync(renamed, { recursive: true });
    fs.writeFileSync(path.join(renamed, MARK), 'x');
    fs.writeFileSync(path.join(renamed, 'settings.json'), JSON.stringify({ engine: 'mock', fontSize: '大' }));
    fs.mkdirSync(path.join(root, '项目', '别的项目'), { recursive: true }); // 流水线自己的项目文件夹：没有说明文件，不碍事
    const it = await mount(root);
    const n = forked.length;
    let r = await ask(it.port);
    assert.equal(r.status, 503);
    assert.match(r.headers['content-type'], /application\/json/);
    assert.equal(r.data.error.code, 'moved');
    assert.match(r.data.error.message, /「项目\\改编的书」/);
    assert.match(r.data.error.message, /改回「\.改编」/);
    assert.equal(forked.length, n, '不开子进程');
    assert.ok(!fs.existsSync(dataOf(root)), '不悄悄建一个空的 .改编');
    assert.ok(it.logs.some((l) => l.includes('名字被改过')), it.logs.join('\n'));
    fs.renameSync(renamed, dataOf(root));
    r = await ask(it.port);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual((await ask(it.port, { path: '/api/adapt/settings' })).data, { fontSize: '大' }, '用的是改回来的那一份');
  });

  test('项目 下面只有流水线自己的文件夹（没有说明文件）：照常建 .改编', async () => {
    const root = newRoot('fresh', { mock: false });
    fs.mkdirSync(path.join(root, '项目', '某个项目'), { recursive: true });
    const it = await mount(root);
    assert.equal((await ask(it.port)).status, 200);
    assert.ok(fs.existsSync(path.join(dataOf(root), MARK)));
  });
});

describe('放书的文件夹建不起来', () => {
  test('项目\\.改编 是个文件：回 JSON 503，不开子进程，那个文件不动', async () => {
    const root = newRoot('datafile', { mock: false });
    fs.mkdirSync(path.join(root, '项目'), { recursive: true });
    fs.writeFileSync(dataOf(root), '这里本来该是个文件夹');
    const it = await mount(root);
    const n = forked.length;
    const r = await ask(it.port);
    assert.equal(r.status, 503);
    assert.match(r.headers['content-type'], /application\/json/);
    assert.deepEqual(r.data, down);
    assert.equal(forked.length, n);
    assert.ok(it.logs.some((l) => l.startsWith('[改编] 放书的文件夹建不起来')), it.logs.join('\n'));
    assert.equal(fs.readFileSync(dataOf(root), 'utf8'), '这里本来该是个文件夹');
  });
});

describe('close()', () => {
  test('断开 IPC：子进程自己收尾退出（3 秒内），锁删掉；之后的请求回 503，不再开', async () => {
    const it = await mount(newRoot('close'));
    assert.equal((await ask(it.port)).status, 200);
    const { pid } = lockOf(it.root);
    const n = forked.length;
    const t0 = Date.now();
    await it.m.close();
    const ms = Date.now() - t0;
    assert.ok(ms < 3000, `收尾用了 ${ms} 毫秒`);
    assert.ok(!alive(pid), '子进程退了');
    assert.equal(lockOf(it.root), null, '正常收尾，锁删掉了');
    const r = await ask(it.port);
    assert.equal(r.status, 503);
    assert.deepEqual(r.data, { error: { code: 'closed', message: '小说改编已经关了。' } });
    assert.equal(forked.length, n);
    await it.m.close(); // 再关一次也没事
  });

  test('还没开过就关：马上回来；开到一半关：那个请求回 503，子进程也退', async () => {
    const a = await mount(newRoot('close-idle'));
    const t0 = Date.now();
    await a.m.close();
    assert.ok(Date.now() - t0 < 500);
    assert.equal((await ask(a.port)).data.error.code, 'closed');

    const b = await mount(newRoot('close-mid'));
    const n = forked.length;
    const p = ask(b.port);
    await until(() => forked.length > n, 5000, '开子进程');
    const proc = forked.at(-1);
    await b.m.close();
    const r = await p;
    assert.equal(r.status, 503);
    assert.equal(r.data.error.code, 'closed');
    assert.ok(proc.exitCode !== null || proc.signalCode !== null, '子进程退了');
  });
});

describe('后台开着时，放书的文件夹改不了名', () => {
  test('子进程的当前文件夹就是 项目\\.改编：开着时 Windows 不许改名（书架不会悄悄变空、也不会又建一个空的）；关了就能改', async () => {
    const root = newRoot('cwd');
    const it = await mount(root);
    assert.equal((await ask(it.port)).status, 200);
    const to = path.join(root, '项目', '改了名的');
    assert.throws(() => fs.renameSync(dataOf(root), to), (e) => ['EBUSY', 'EPERM', 'EACCES'].includes(e.code));
    assert.ok(fs.existsSync(dataOf(root)), '还在原处');
    assert.equal((await ask(it.port)).status, 200, '后台照常');
    await it.m.close();
    let moved = false;
    for (let i = 0; i < 40 && !moved; i++) {
      try { fs.renameSync(dataOf(root), to); moved = true; } catch { await sleep(50); }
    }
    assert.ok(moved && fs.existsSync(to), '后台关了就能改');
  });
});

describe('小说改编没装全', () => {
  // 拿一份后台的副本（server、js/core）少掉一个文件来开；接入.cjs 也用副本里的那一份（它从自己旁边找 index.mjs）
  const SRC = path.dirname(path.dirname(ENTRY));
  // 12-14 起 server/lib/core.mjs 用工具文件夹旁边的 公用/核心.js：副本旁边也放一份（照它的相对位置）
  const SHARED = path.join(path.dirname(SRC), '公用', '核心.js');
  function copyApp(name) {
    const dir = path.join(TMP, name);
    for (const d of ['server', path.join('js', 'core')]) fs.cpSync(path.join(SRC, d), path.join(dir, d), { recursive: true });
    fs.mkdirSync(path.join(TMP, '公用'), { recursive: true });
    fs.copyFileSync(SHARED, path.join(TMP, '公用', '核心.js'));
    return dir;
  }
  const factoryOf = (dir) => require(path.join(dir, 'server', '接入.cjs'));

  test('少了接口文件：后台自己认出来（退出码 21），回 503 missing 说清少了哪个；这一阵里不连着重开、不算没开稳；装好了再用到就接上', async () => {
    const dir = copyApp('broken-api');
    const jobs = path.join(dir, 'server', 'api', 'jobs.mjs');
    fs.renameSync(jobs, jobs + '.拿开');
    const it = await mount(newRoot('broken-api-root'), { brokenMs: 800 }, factoryOf(dir));
    const n = forked.length;
    const want = { error: { code: 'missing', message: '小说改编没装全（少了接口文件 server/api/jobs.mjs），后台开不起来。' } };
    let r = await ask(it.port);
    assert.equal(r.status, 503, r.text);
    assert.match(r.headers['content-type'], /application\/json/);
    assert.deepEqual(r.data, want);
    assert.equal(forked.length, n + 1);
    for (let i = 0; i < 4; i++) {
      r = await ask(it.port);
      assert.deepEqual(r.data, want, '这一阵里直接说');
    }
    assert.equal(forked.length, n + 1, '不连着重开（以前每半分钟开 3 个马上退出的）');
    assert.ok(!it.logs.some((l) => l.includes('没开稳')), '没装全不算没开稳：' + it.logs.join('\n'));
    assert.ok(it.logs.some((l) => l.includes('小说改编没装全（少了接口文件 server/api/jobs.mjs）')), it.logs.join('\n'));
    fs.renameSync(jobs + '.拿开', jobs);   // 装好了
    await sleep(900);
    r = await ask(it.port);
    assert.equal(r.status, 200, r.text);
    assert.equal(forked.length, n + 2, '隔了一阵、有人用到，再开一回就接上（不用重开本机服务）');
  });

  test('少了 server/lib 下的文件（加载时就出错，跑不到后台自己认的那一步）：看它最后的输出认出来，也回 503 missing 说少了哪个', async () => {
    const dir = copyApp('broken-lib');
    const ids = path.join(dir, 'server', 'lib', 'ids.mjs');
    fs.renameSync(ids, ids + '.拿开');
    const it = await mount(newRoot('broken-lib-root'), { brokenMs: 5000 }, factoryOf(dir));
    const n = forked.length;
    let r = await ask(it.port);
    assert.equal(r.status, 503, r.text);
    assert.deepEqual(r.data, { error: { code: 'missing', message: '小说改编没装全（少了文件 server/lib/ids.mjs），后台开不起来。' } });
    r = await ask(it.port);
    assert.equal(r.data.error.code, 'missing');
    assert.equal(forked.length, n + 1, '不连着重开');
  });
});

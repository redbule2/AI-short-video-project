// D1a：后台的门（规格 17.1；页面开在本机服务上，接口由它转过来：Host 只认 127.0.0.1:<端口>）、health 的 app + token、数据目录锁的判断（17.2）
// 12-14 起（R1）后台不再找、不再叫本机的 Claude：claudePath 校验那一组拿掉了，设置只剩字号
// 跑法：node --test 通用工具/测试/改编工作台/d1a.gate.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkGate, hasBody, GATE_MESSAGE } from '../../改编工作台/server/lib/http.mjs';
import { createApp, checkLock, readLockState, writeLock, removeLock, processAlive, probeHealth, APP_NAME } from '../../改编工作台/server/index.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const P = 8861;
const req = (o) => ({ method: 'GET', url: '/api/projects', headers: { host: `127.0.0.1:${P}` }, ...o });

describe('门：checkGate', () => {
  test('Host 只认 127.0.0.1 + 实际端口（本机服务转过来时换成这个）', () => {
    for (const h of [`127.0.0.1:${P}`, ` 127.0.0.1:${P} `]) {
      assert.equal(checkGate(req({ headers: { host: h } }), { port: P }), null, h);
    }
    for (const h of ['evil.example:8861', `127.0.0.1:${P + 1}`, '127.0.0.1', 'localhost', `localhost:${P}`, `LOCALHOST:${P}`, `[::1]:${P}`, `127.0.0.2:${P}`, `evil.test:${P}`, '', undefined, `localhost.evil.com:${P}`, '127.0.0.1:8766']) {
      const r = checkGate(req({ headers: { host: h } }), { port: P });
      assert.ok(r, String(h));
      assert.equal(r.status, 403);
      assert.equal(r.code, 'badHost');
      assert.equal(r.message, GATE_MESSAGE);
    }
  });

  test('Origin：本机服务转过来时不带；带了就必须是 http://127.0.0.1:<端口>，null 和别的都拒', () => {
    assert.equal(checkGate(req({ method: 'POST', headers: { host: `127.0.0.1:${P}` } }), { port: P }), null);
    assert.equal(checkGate(req({ method: 'POST', headers: { host: `127.0.0.1:${P}`, origin: `http://127.0.0.1:${P}` } }), { port: P }), null);
    for (const o of ['null', 'http://evil.example', `https://127.0.0.1:${P}`, `http://127.0.0.1:${P + 1}`, `http://localhost:${P}`, `http://[::1]:${P}`, 'http://127.0.0.1:8766', `http://evil.test:${P}`, `http://127.0.0.1:${P}/x`, '']) {
      const r = checkGate(req({ method: 'POST', headers: { host: `127.0.0.1:${P}`, origin: o } }), { port: P });
      assert.equal(r?.status, 403, o);
      assert.equal(r.code, 'badOrigin');
    }
  });

  test('Sec-Fetch-Site：/api/ 下只收 same-origin / none', () => {
    for (const s of ['same-origin', 'none', 'Same-Origin']) {
      assert.equal(checkGate(req({ headers: { host: `127.0.0.1:${P}`, 'sec-fetch-site': s } }), { port: P }), null, s);
    }
    for (const s of ['cross-site', 'same-site', 'whatever']) {
      for (const url of ['/api/projects', '/api/health?x=1']) {
        const r = checkGate(req({ url, headers: { host: `127.0.0.1:${P}`, 'sec-fetch-site': s } }), { port: P });
        assert.equal(r?.status, 403, `${s} ${url}`);
        assert.equal(r.code, 'crossSite');
      }
    }
    // /api/ 以外的地址不管这个头（这里本来也没有别的：页面由本机服务发；下载用的 /files/ 也拿掉了，回 404）
    assert.equal(checkGate(req({ url: '/files/x.docx', headers: { host: `127.0.0.1:${P}`, 'sec-fetch-site': 'cross-site' } }), { port: P }), null);
    assert.equal(checkGate(req({ url: '/', headers: { host: `127.0.0.1:${P}`, 'sec-fetch-site': 'cross-site' } }), { port: P }), null);
    assert.equal(checkGate(req({ url: '/js/main.js', headers: { host: `127.0.0.1:${P}`, 'sec-fetch-site': 'same-site' } }), { port: P }), null);
  });

  test('带请求体的非 GET：Content-Type 必须是 application/json；导入原文件是 application/octet-stream', () => {
    const H = (extra) => ({ host: `127.0.0.1:${P}`, 'content-length': '2', ...extra });
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      assert.equal(checkGate(req({ method: m, headers: H({ 'content-type': 'application/json' }) }), { port: P }), null, m);
      assert.equal(checkGate(req({ method: m, headers: H({ 'content-type': 'application/json; charset=utf-8' }) }), { port: P }), null, m);
      assert.equal(checkGate(req({ method: m, headers: H({ 'content-type': 'Application/JSON' }) }), { port: P }), null, m);
      for (const t of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/octet-stream', undefined, 'application/jsonx', 'text/plain; application/json']) {
        const r = checkGate(req({ method: m, headers: H({ 'content-type': t }) }), { port: P });
        assert.equal(r?.status, 415, `${m} ${t}`);
        assert.equal(r.code, 'badContentType');
        assert.equal(r.message, GATE_MESSAGE);
      }
    }
    // 分块传也算有请求体
    assert.equal(checkGate(req({ method: 'POST', headers: { host: `127.0.0.1:${P}`, 'transfer-encoding': 'chunked', 'content-type': 'text/plain' } }), { port: P })?.status, 415);
    // 导入原文件
    assert.equal(checkGate(req({ method: 'POST', url: '/api/projects/import?name=a.txt', headers: H({ 'content-type': 'application/octet-stream' }) }), { port: P, raw: true }), null);
    assert.equal(checkGate(req({ method: 'POST', url: '/api/projects/import?name=a.txt', headers: H({ 'content-type': 'text/plain' }) }), { port: P, raw: true })?.status, 415);
    assert.equal(checkGate(req({ method: 'POST', url: '/api/projects/import?name=a.txt', headers: H({ 'content-type': 'application/json' }) }), { port: P, raw: true })?.status, 415);
    // 没有请求体的 POST（继续、暂停这类）不要求
    assert.equal(checkGate(req({ method: 'POST', headers: { host: `127.0.0.1:${P}` } }), { port: P }), null);
    assert.equal(checkGate(req({ method: 'POST', headers: { host: `127.0.0.1:${P}`, 'content-length': '0' } }), { port: P }), null);
    // GET 带请求体也不管
    assert.equal(checkGate(req({ method: 'GET', headers: H({ 'content-type': 'text/plain' }) }), { port: P }), null);
  });

  test('先查 Host 再查别的', () => {
    const r = checkGate(req({ method: 'POST', headers: { host: 'evil:1', origin: 'http://evil', 'content-length': '3', 'content-type': 'text/plain' } }), { port: P });
    assert.equal(r.code, 'badHost');
  });

  test('hasBody', () => {
    assert.equal(hasBody({}), false);
    assert.equal(hasBody({ 'content-length': '0' }), false);
    assert.equal(hasBody({ 'content-length': '5' }), true);
    assert.equal(hasBody({ 'transfer-encoding': 'chunked' }), true);
  });
});

// 真起一个应用实例（不碰锁），用 node 的 http 直接发请求（Host 自己定）
function raw(port, { method = 'GET', url = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (s += c));
      res.on('end', () => {
        let data = s;
        try { data = JSON.parse(s); } catch { /* 不是 JSON */ }
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    });
    r.on('error', reject);
    if (body != null) r.end(body); else r.end();
  });
}

describe('真起服务', () => {
  let tmp; let app; let port;
  const rejections = [];
  const onRej = (e) => rejections.push(e);
  before(async () => {
    process.on('unhandledRejection', onRej);
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'd1a-app-'));
    await fsp.mkdir(path.join(tmp, 'data'), { recursive: true });
    // 设置文件里还留着老版本的 claudePath（其实是个文本文件）：12-14 起后台一概不看、不碰它
    const fake = path.join(tmp, 'claude.exe');
    await fsp.writeFile(fake, 'not a program');
    await fsp.writeFile(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ engine: 'mock', claudePath: fake }));
    app = await createApp({ appDir: APP, dataDir: path.join(tmp, 'data'), trashDir: path.join(tmp, 'trash'), quiet: true, deleteDelayMs: 0 });
    port = await app.listen(0);
  });
  after(async () => {
    process.off('unhandledRejection', onRej);
    await app?.close();
    await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  test('health 多回 app 和 token；不说引擎、不找 Claude，只说接没接上本机服务；正在收尾时带 closing', async () => {
    const r = await raw(port, { url: '/api/health' });
    assert.equal(r.status, 200);
    assert.equal(r.data.app, APP_NAME);
    assert.equal(r.data.app, 'gaibian-gongzuotai');
    assert.equal(r.data.token, app.ctx.token);
    assert.match(r.data.token, /^[0-9a-f]{32}$/);
    assert.equal('engine' in r.data, false, '12-14 起没有「用哪个引擎」');
    assert.equal(r.data.linked, false, '测试直接开的：没接上本机服务');
    assert.equal(r.data.closing, false, '没在收尾');
    app.ctx.closing = true; // index.mjs 的 stop() 收尾时设上
    try {
      assert.equal((await raw(port, { url: '/api/health' })).data.closing, true, '收尾中：后开的那个认锁时知道等一下就能接手');
    } finally {
      app.ctx.closing = false;
    }
  });

  test('别的 Host 的请求 403；跨站 403；text/plain 415；不发 CORS 头；OPTIONS 405；不发页面', async () => {
    let r = await raw(port, { url: '/api/projects', headers: { host: `evil.test:${port}` } });
    assert.equal(r.status, 403);
    assert.deepEqual(r.data, { error: { code: 'badHost', message: GATE_MESSAGE } });
    r = await raw(port, { url: '/', headers: { host: `evil.test:${port}` } });
    assert.equal(r.status, 403, '别的地址也不给别的域名');
    r = await raw(port, { url: '/api/projects', headers: { host: `localhost:${port}` } });
    assert.equal(r.status, 403, '只认本机服务转过来的 127.0.0.1');
    r = await raw(port, { url: '/api/projects', headers: { origin: `http://localhost:${port}` } });
    assert.equal(r.status, 403);
    assert.equal(r.data.error.code, 'badOrigin');
    r = await raw(port, { method: 'POST', url: '/api/projects/sample', headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'text/plain', 'content-length': '0' } });
    assert.equal(r.status, 403);
    r = await raw(port, { method: 'POST', url: '/api/projects/sample', headers: { 'content-type': 'text/plain' }, body: '{}' });
    assert.equal(r.status, 415);
    r = await raw(port, { method: 'POST', url: '/api/projects/import?name=' + encodeURIComponent('塞的书.txt'), headers: { 'content-type': 'text/plain' }, body: '第一章 广告\n' + '广告。'.repeat(200) });
    assert.equal(r.status, 415);
    r = await raw(port, { url: '/api/projects', headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(r.status, 403);
    r = await raw(port, { url: '/api/projects' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.filter?.((p) => !p.broken) ?? r.data, [], '书架上没被塞进书');
    assert.equal(r.headers['access-control-allow-origin'], undefined);
    r = await raw(port, { method: 'OPTIONS', url: '/api/projects', headers: { origin: `http://127.0.0.1:${port}`, 'access-control-request-method': 'POST' } });
    assert.equal(r.status, 405);
    assert.equal(r.headers['access-control-allow-origin'], undefined);
    assert.equal(r.headers['access-control-allow-methods'], undefined);
    // 页面、脚本不在这里发（本机服务发）：一律 JSON 404
    for (const url of ['/', '/index.html', '/js/main.js', '/css/app.css', '/samples/雾港来信.txt']) {
      r = await raw(port, { url: encodeURI(url) });
      assert.equal(r.status, 404, url);
      assert.deepEqual(r.data, { error: { code: 'notFound', message: '没有这个接口。' } }, url);
    }
    // 本机页面的正常请求照常
    r = await raw(port, { method: 'PUT', url: '/api/settings', headers: { origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: '{"fontSize":"大","theme":"dark"}' });
    assert.equal(r.status, 200);
    assert.equal(r.data.fontSize, '大');
    assert.equal(r.data.theme, undefined, '深浅颜色跟着软件的皮肤走，这里不收');
    r = await raw(port, { method: 'POST', url: '/api/projects/import?name=' + encodeURIComponent('正常.txt'), headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from('第一章 开头\n' + '雨下了一整夜。'.repeat(80) + '\n第二章 天亮\n' + '天终于亮了。'.repeat(80)) });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.chapters.count, 2);
  });

  test('AI 的设置不能从接口改（12-14 起设置只有字号）：claudePath、engine 这些照旧不认，设置文件里那一项不动', async () => {
    const file = path.join(tmp, 'data', 'settings.json');
    const before = JSON.parse(await fsp.readFile(file, 'utf8'));
    let r = await raw(port, { method: 'PUT', url: '/api/settings', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ claudePath: 'C:\\Program Files\\nodejs\\node.exe', engine: 'claude', model: 'x', concurrency: 9 }) });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.data), ['fontSize'], '页面看得到的只有字号');
    r = await raw(port, { url: '/api/settings' });
    assert.deepEqual(Object.keys(r.data), ['fontSize']);
    const after = JSON.parse(await fsp.readFile(file, 'utf8'));
    assert.equal(after.claudePath, before.claudePath);
    assert.equal(after.engine, 'mock', '测试用的假引擎只能在设置文件里写');
    assert.equal('model' in after, false);
    // 字号照收
    r = await raw(port, { method: 'PUT', url: '/api/settings', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fontSize: '小', claudePath: '' }) });
    assert.equal(r.status, 200);
    assert.equal(r.data.fontSize, '小');
    r = await raw(port, { method: 'PUT', url: '/api/settings', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fontSize: '特大' }) });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.message, '字号只能是小、中、大。');
    assert.equal((await raw(port, { url: '/api/health?refresh=1' })).status, 200);
    assert.equal(rejections.length, 0, '不许有没人接的 Promise：' + rejections.map(String).join(';'));
  });
});

describe('数据目录锁的判断', () => {
  let tmp; let child; let srv;
  before(async () => {
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'd1a-lock-'));
    // 一个活着的别的进程（锁里写它的 pid）
    child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
    await new Promise((r) => setTimeout(r, 300));
  });
  after(async () => {
    try { child.kill(); } catch { /* 已经没了 */ }
    srv?.close();
    await fsp.rm(tmp, { recursive: true, force: true });
  });
  const listen = (fn) => new Promise((r) => { srv = http.createServer(fn).listen(0, '127.0.0.1', () => r(srv.address().port)); });
  const stop = () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(() => r()); srv = null; });

  test('读写删锁；只删自己的', () => {
    const f = path.join(tmp, '.lock');
    assert.deepEqual(readLockState(f), { state: 'none' });
    writeLock(f, { pid: 1, port: 2, token: 'a', startedAt: 'x' });
    assert.deepEqual(readLockState(f).lock, { pid: 1, port: 2, token: 'a', startedAt: 'x' });
    assert.equal(readLockState(f).state, 'full');
    removeLock(f, 'b');
    assert.ok(fs.existsSync(f));
    removeLock(f, 'a');
    assert.ok(!fs.existsSync(f));
    fs.writeFileSync(f, '{坏了');
    assert.equal(readLockState(f).state, 'bad');
  });

  test('没有锁 / 进程不在了 → 照常启动', async () => {
    const f = path.join(tmp, 'a.lock');
    assert.equal((await checkLock(f)).action, 'start');
    writeLock(f, { pid: 999999, port: 1, token: 't', startedAt: '' });
    assert.equal(processAlive(999999), false);
    assert.equal((await checkLock(f)).action, 'start');
    assert.equal(processAlive(child.pid), true);
  });

  test('进程在、token 对得上 → 已经开着；对不上（冒充的 ok:true）→ 当没开', async () => {
    const f = path.join(tmp, 'b.lock');
    const port = await listen((q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ ok: true, app: APP_NAME, token: 'tok1', version: '1.0.0' })); });
    writeLock(f, { pid: child.pid, port, token: 'tok1', startedAt: '' });
    assert.deepEqual(await checkLock(f), { action: 'open', port, busy: false });
    writeLock(f, { pid: child.pid, port, token: 'other', startedAt: '' });
    assert.equal((await checkLock(f)).action, 'start');
    await stop();
    const port2 = await listen((q, s) => s.end(JSON.stringify({ ok: true, version: '9' })));
    writeLock(f, { pid: child.pid, port: port2, token: 'tok1', startedAt: '' });
    assert.equal((await checkLock(f)).action, 'start', '只答 ok:true 的不算');
    await stop();
    // 端口连不上 → 当没开
    writeLock(f, { pid: child.pid, port: port2, token: 'tok1', startedAt: '' });
    assert.equal((await checkLock(f)).action, 'start');
  });

  test('进程在、端口连得上但不答话 → 正忙，不另起', async () => {
    const f = path.join(tmp, 'c.lock');
    const port = await listen(() => { /* 一直不答 */ });
    writeLock(f, { pid: child.pid, port, token: 'tok1', startedAt: '' });
    const t0 = Date.now();
    assert.deepEqual(await checkLock(f, { waitMs: 600 }), { action: 'open', port, busy: true });
    assert.ok(Date.now() - t0 >= 550);
    await stop();
  });

  test('probeHealth', async () => {
    let host = null;
    const port = await listen((q, s) => { host = q.headers.host; s.end(JSON.stringify({ app: APP_NAME, token: 'me' })); });
    assert.deepEqual(await probeHealth(port), { state: 'answer', data: { app: APP_NAME, token: 'me' } });
    assert.equal(host, `127.0.0.1:${port}`, '问的时候 Host 写 127.0.0.1（后台只认这个）');
    await stop();
    assert.equal((await probeHealth(port, { timeoutMs: 500 })).state, 'refused');
  });
});

describe('接口文件少了、坏了：整个后台不开（不悄悄少一块）', () => {
  let tmp;
  before(async () => { tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'd1a-api-')); });
  after(() => fsp.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  test('少了一个接口文件：createApp 直接出错，说清少了哪个；坏了加载不了也一样', async () => {
    const appDir = path.join(tmp, 'app');
    const api = path.join(appDir, 'server', 'api');
    await fsp.mkdir(api, { recursive: true });
    // 放五个什么都不做的接口文件，只少 export.mjs（只看少了、坏了的时候出不出错；pipeline.mjs 是 12-14 加的）
    for (const name of ['projects', 'content', 'settings', 'jobs', 'pipeline']) {
      await fsp.writeFile(path.join(api, `${name}.mjs`), 'export default function register() {}\n');
    }
    const opts = { appDir, dataDir: path.join(tmp, 'data'), trashDir: path.join(tmp, 'trash'), quiet: true, deleteDelayMs: 0 };
    // 没装全的错都带 broken：命令行开的照它用退出码 21 退出（本机服务见了回 503 missing，不连着重开）
    await assert.rejects(createApp(opts), (e) => /少了接口文件 server\/api\/export\.mjs，小说改编没装全/.test(e.message) && e.broken === true);
    await fsp.writeFile(path.join(api, 'export.mjs'), 'export default function register( {\n');
    await assert.rejects(createApp(opts), (e) => /接口文件 server\/api\/export\.mjs 加载不了/.test(e.message) && e.broken === true);
    await fsp.writeFile(path.join(api, 'export.mjs'), 'export default function register() {}\n');
    const app = await createApp(opts);
    await app.close();
    // register 出错、没有 register：也整个不开（以前 register 出错悄悄跳过，少一块接口）。各放一份（同一个文件加载过一次就被记住了）
    for (const [dirName, src, re] of [
      ['app-throw', "export default function register() { throw new Error('注册时坏了'); }\n", /接口模块 export 没加载上：注册时坏了/],
      ['app-noreg', 'export const x = 1;\n', /server\/api\/export\.mjs 里没有 register/],
    ]) {
      const api2 = path.join(tmp, dirName, 'server', 'api');
      await fsp.mkdir(api2, { recursive: true });
      for (const name of ['projects', 'content', 'settings', 'jobs']) await fsp.writeFile(path.join(api2, `${name}.mjs`), 'export default function register() {}\n');
      await fsp.writeFile(path.join(api2, 'export.mjs'), src);
      await assert.rejects(createApp({ ...opts, appDir: path.join(tmp, dirName) }), (e) => re.test(e.message) && e.broken === true, dirName);
    }
  });
});

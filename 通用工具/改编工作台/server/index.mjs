// 小说改编的后台（改编工作台）：解析参数 → 看数据文件夹的锁 → createStore → 门（17.1）→ 路由（api/*.mjs 逐个 import，少一个就不开）→ 只听 127.0.0.1
// 平时由本机服务带着开（.agents\skills\annotate-live\server.js 经 server\接入.cjs）：
//   node server/index.mjs --child --port=0 --data=<总文件夹>\项目\.改编 --service=<本机服务的端口> --root=<总文件夹>
// 页面由本机服务发（/通用工具/改编工作台/index.html），接口也由它转过来（/api/adapt/x → 这里的 /api/x），这里只管接口。
// 参数：--port=<端口>（0 = 随便找一个空着的）、--data=<数据文件夹> 必须写；[--trash=<回收站替身目录>] [--delete-delay=毫秒] 测试用。
// --service、--root（12-14，R9）：本机服务的端口和总文件夹——AI 一律交给软件的 AI 任务（ai/hand.mjs 经它的 /api/job），没带就叫不了 AI（只有测试用的假引擎）。
// --child：开好了经 IPC 告诉本机服务 { type: 'ready', port }；本机服务好好地关掉这条 IPC（接入.cjs 的 close()）就收尾，3 秒内退出。
//   本机服务被硬关、崩了、自己退了：Windows 当场把这个子进程一起关掉（几十毫秒），走不到收尾——所以任务的状态一变就存盘（ai/jobs.mjs），
//   .lock 会留下，下次开时认出「锁里那个进程不在了」接手；送回收站慢 15 秒的书下次开接着送（api/projects.mjs）。
// 不带 --child：测试、调试时直接开。两种开好了都在标准输出打一行「改编工作台已经开好了：http://127.0.0.1:<端口>」（测试照它找端口）。
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createRouter, sendError, handleError, checkGate } from './lib/http.mjs';
import { createStore } from './lib/store.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_FILES = ['projects', 'content', 'settings', 'jobs', 'export', 'pipeline'];

export const DEFAULT_SETTINGS = { fontSize: '中' };

export function parseArgs(argv) {
  const out = {};
  for (const a of argv) {
    const m = /^--([a-zA-Z-]+)=(.*)$/.exec(a);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

// 文件名里用的时间：20261213-153005
function stampForName(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// 全局设置：读一次缓存着，改的时候原子写回 <数据文件夹>/settings.json
// 12-14：AI 的设置都没了（照页面「AI 用」选的）。文件里的 engine: "mock" 只在没接上本机服务时认（测试用的假引擎，界面上没有这一样）；
//   接上了（linked）一律不认，免得以前点过「演示模式」的那份设置让真的书读出假的卡
async function createSettings(store, bus, { linked = false } = {}) {
  const file = path.join(store.dataDir, 'settings.json');
  let saved = {};
  try {
    saved = await store.readJson(file, {});
  } catch (e) {
    // 读不出来（被改坏了）：先改名成 settings.坏的.<时间>.json 留着，再用默认设置（规格 18.1 第 8 条）
    // 只是一时打不开（被占着之类）的不改名
    if (e && e.code === 'badData') await fsp.rename(file, path.join(store.dataDir, `settings.坏的.${stampForName()}.json`)).catch(() => {});
    saved = {};
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
  let cur = { ...DEFAULT_SETTINGS, ...saved };
  const view = () => ({ fontSize: cur.fontSize, ...(!linked && cur.engine === 'mock' ? { engine: 'mock' } : {}) });
  return {
    get: view,
    async set(partial) {
      cur = { ...cur, ...(partial || {}) };
      await store.writeJson(file, cur);
      bus.emit('settings', view());
      return view();
    },
  };
}

// 小说改编没装全（少了接口文件、文件坏了加载不了、接口模块 register 出错）：整个后台不开，命令行开的用 EXIT_BROKEN 退出
function brokenError(message) {
  return Object.assign(new Error(message), { broken: true });
}

// 建好整个服务（测试也用它）。返回 { server, ctx, router, listen(port), close() }
// dataDir 必须给：书放在哪儿由带它开的那一方定，工具文件夹里一个字也不写
// service：{ port, root }（接上本机服务时；ai/hand.mjs 用），没有 = 只有测试用的假引擎
export async function createApp({ appDir = APP_DIR, dataDir, trashDir = null, deleteDelayMs, quiet = false, service = null } = {}) {
  if (!dataDir) throw new Error('没说书放在哪儿（createApp 要给 dataDir）');
  const data = path.resolve(dataDir);
  await fsp.mkdir(data, { recursive: true });
  const bus = new EventEmitter();
  bus.setMaxListeners(200);
  const store = createStore({ dataDir: data, trashDir: trashDir ? path.resolve(trashDir) : null, bus });
  const settings = await createSettings(store, bus, { linked: !!service });
  // token：这次启动随机生成，/api/health 照回；main() 写进 <数据文件夹>/.lock，再次启动时认亲用（规格 17.2）
  const ctx = { store, bus, dataDir: data, appDir, settings, trashDir, deleteDelayMs, service, token: randomBytes(16).toString('hex'), port: null };
  const router = createRouter();
  ctx.router = router;
  for (const name of API_FILES) {
    const file = path.join(appDir, 'server', 'api', `${name}.mjs`);
    // 少了接口文件、文件加载不了（装软件时漏了、坏了）、register 出错：整个后台不开，说清是哪个；不悄悄少一块，免得哪个按钮一点就说没有这个接口
    if (!fs.existsSync(file)) throw brokenError(`少了接口文件 server/api/${name}.mjs，小说改编没装全。`);
    let mod;
    try { mod = await import(pathToFileURL(file).href); } catch (e) {
      throw brokenError(`接口文件 server/api/${name}.mjs 加载不了：${e && e.message}`);
    }
    const reg = mod.default || mod.register;
    if (typeof reg !== 'function') throw brokenError(`接口文件 server/api/${name}.mjs 里没有 register，小说改编没装全。`);
    try { await reg(router, ctx); } catch (e) {
      console.error(`[接口模块 ${name} 没加载上]`, e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n') : e);
      throw brokenError(`接口模块 ${name} 没加载上：${e && e.message}`);
    }
  }
  const handler = async (req, res) => {
    try {
      // 门（规格 17.1）：进路由之前统一查 Host / Origin / Sec-Fetch-Site / Content-Type
      const port = req.socket?.localPort || ctx.port;
      let raw = false;
      try {
        const found = router.match(req.method, new URL(req.url || '/', 'http://127.0.0.1').pathname);
        raw = !!(found && found.route && found.route.opts && found.route.opts.raw);
      } catch { /* 地址不对，交给后面 */ }
      const denied = checkGate(req, { port, raw });
      if (denied) {
        req.resume();
        return sendError(res, denied.status, denied.code, denied.message);
      }
      if (await router.handle(req, res, { ctx })) return;
      // 页面不在这里发（本机服务发），别的地址一律 404
      req.resume();
      sendError(res, 404, 'notFound', '没有这个接口。');
    } catch (e) {
      handleError(res, e);
    }
  };
  const server = http.createServer(handler);
  server.keepAliveTimeout = 5000;
  return {
    server, ctx, router,
    // listen(port) → 实际端口（0 = 随便找一个空着的）。只听 127.0.0.1
    async listen(port) {
      const got = await listenOn(server, port, '127.0.0.1');
      ctx.port = got;
      if (!quiet) console.log(`改编工作台已经开好了：http://127.0.0.1:${got}`);
      return got;
    },
    async close() {
      ctx.closing = true;
      ctx.stopResplitRetry?.();
      await ctx.flushDeletes?.().catch(() => {});
      await ctx.jobs?.close?.()?.catch?.(() => {});
      server.closeAllConnections?.();
      await new Promise((r) => server.close(() => r()));
    },
  };
}

function listenOn(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (e) => { server.off('listening', onListening); reject(e); };
    const onListening = () => {
      server.off('error', onError);
      resolve(server.address().port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

// ================= 一个数据文件夹只开一个后台（规格 17.2） =================
// 数据文件夹里放一把锁 .lock：{ pid, port, token, startedAt }。锁只在命令行启动（main()）时管，测试里直接建的应用实例不碰它。

export const EXIT_ALREADY_OPEN = 3; // 本机服务见了这个退出码，过一会儿再开（上一个后台正在收尾，或者这会儿正忙）
export const EXIT_ELSEWHERE = 4;    // 锁的主人好好地开着、答得上话（同一个工作文件夹另开了一份本机服务）：再开也没用，那一份关了才行
export const EXIT_BROKEN = 21;      // 小说改编没装全（少了接口文件、坏了、register 出错）：重开也没用，装好了才行。不用 5：Node 自己用它说 V8 崩了
export const APP_NAME = 'gaibian-gongzuotai'; // 和 api/settings.mjs 的 APP_NAME 一样
export const BUSY_WAIT_MS = 5000;
export const STARTING_STALE_MS = 60_000; // 占位锁写了这么久还没写全：当旧锁（规格 19.1 第 7 条）

export function lockPath(dataDir) {
  return path.join(dataDir, '.lock');
}

export function writeLock(file, lock) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(lock));
  // Windows 上别人正好在读锁时换不过去（EPERM / EBUSY）：等一下再换，最多一秒
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (i >= 50 || !e || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* 删不掉就算了 */ }
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

// 锁的原样（规格 18.1 第 7 条）：
// { state: 'none' } | { state: 'bad', raw }（空的、读不懂的）| { state: 'starting', lock, raw }（占位锁）| { state: 'full', lock, raw }
export function readLockState(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
    return e && e.code === 'ENOENT' ? { state: 'none' } : { state: 'bad', raw: null };
  }
  let d = null;
  try { d = JSON.parse(raw); } catch { /* 读不懂 */ }
  if (d && typeof d === 'object' && Number.isInteger(d.pid)) {
    if (d.starting === true) return { state: 'starting', lock: d, raw };
    if (Number.isInteger(d.port) && typeof d.token === 'string') return { state: 'full', lock: d, raw };
  }
  return { state: 'bad', raw };
}

// 启动最前面先占位：wx 方式建锁，建得出来就是我的；已经有锁 → false
export function claimLock(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'wx');
  } catch (e) {
    if (e && e.code === 'EEXIST') return false;
    throw e;
  }
  try {
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), starting: true }));
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

// 接手旧锁：锁还是刚才判定为旧的那一份才挪开（别人可能刚接手写了新的）；挪错了就放回去（linkSync 不会盖掉别人新建的锁）
export function takeOverLock(file, raw) {
  if (raw == null) return;
  let cur;
  try { cur = fs.readFileSync(file, 'utf8'); } catch { return; }
  if (cur !== raw) return;
  const aside = `${file}.old.${process.pid}.${Date.now()}`;
  try { fs.renameSync(file, aside); } catch { return; }
  try {
    if (fs.readFileSync(aside, 'utf8') !== raw) {
      try { fs.linkSync(aside, file); } catch { /* 已经有新锁了 */ }
    }
  } catch { /* 读不了就算了 */ }
  try { fs.rmSync(aside, { force: true }); } catch { /* 删不掉就算了 */ }
}

// 只删自己的锁（token 对得上才删；还没写全的占位锁按 pid 认）
export function removeLock(file, token) {
  try {
    const s = readLockState(file);
    if ((s.state === 'full' && s.lock.token === token) || (s.state === 'starting' && s.lock.pid === process.pid)) fs.rmSync(file, { force: true });
  } catch { /* 删不掉就算了，下次启动会认出进程不在了 */ }
}

// 这个 pid 是不是 node.exe（Windows 用 tasklist 查；查不出来、别的系统一律当是，宁可说「正忙」也不抢别人的锁）
export function isNodeProcess(pid) {
  if (process.platform !== 'win32') return Promise.resolve(true);
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 }, (err, out) => {
      if (err) return resolve(true);
      const m = /^"([^"]+)","(\d+)"/m.exec(String(out || ''));
      if (!m || Number(m[2]) !== pid) return resolve(true);
      resolve(m[1].toLowerCase() === 'node.exe');
    });
  });
}

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

// 问一下这个端口的 /api/health：
// { state: 'answer', data } | { state: 'refused' }（连不上）| { state: 'timeout' }（连上了但没答话）| { state: 'bad' }（答了但不是 JSON）
export function probeHealth(port, { timeoutMs = BUSY_WAIT_MS } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); try { req.destroy(); } catch { /* 已经关了 */ } resolve(v); } };
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { host: `127.0.0.1:${port}`, accept: 'application/json' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 100000) body += c; });
      res.on('end', () => {
        try { finish({ state: 'answer', data: JSON.parse(body) }); } catch { finish({ state: 'bad' }); }
      });
      res.on('error', () => finish({ state: 'bad' }));
    });
    req.on('error', () => finish({ state: 'refused' }));
    const timer = setTimeout(() => finish({ state: 'timeout' }), timeoutMs);
  });
}

export function isOurs(data, token) {
  return !!(data && data.app === APP_NAME && typeof data.token === 'string' && data.token === token);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 启动前看锁：{ action: 'start', why, raw }（raw = 判定为旧锁的那一份原样，接手时用）| { action: 'open', port, busy }
// 占位锁（starting）：那个 pid 还活着就等它写全（最多 waitMs），按原规矩办；pid 不在了就接手；
// 等满了还没写全：pid 不是 node.exe、或者占位过了 60 秒 → 接手（19.1 第 7 条）；否则当它正忙（port 为 null）
export async function checkLock(file, { waitMs = BUSY_WAIT_MS, isNode = isNodeProcess } = {}) {
  let s = readLockState(file);
  if (s.state === 'bad') {
    // 别人刚用 wx 建出来、还没写进去的那一瞬间也是空的：等一下再看
    await sleep(300);
    const again = readLockState(file);
    if (again.state === 'bad' && again.raw === s.raw) return { action: 'start', why: 'badLock', raw: s.raw };
    s = again;
  }
  if (s.state === 'starting') {
    const deadline = Date.now() + waitMs;
    while (s.state === 'starting' && s.lock.pid !== process.pid && processAlive(s.lock.pid) && Date.now() < deadline) {
      await sleep(100);
      s = readLockState(file);
    }
    if (s.state === 'starting') {
      if (s.lock.pid === process.pid || !processAlive(s.lock.pid)) return { action: 'start', why: 'deadPid', raw: s.raw };
      // 等满了还没写全（规格 19.1 第 7 条）：那个 pid 不是 node.exe（被别的程序复用了）→ 旧锁；
      // 是 node.exe 但占位已经过了 60 秒 → 也当旧锁（正常起一个后台用不了这么久）
      if (!(await isNode(s.lock.pid))) return { action: 'start', why: 'notNode', raw: s.raw };
      const at = Date.parse(s.lock.startedAt);
      if (Number.isFinite(at) && Date.now() - at > STARTING_STALE_MS) return { action: 'start', why: 'staleStarting', raw: s.raw };
      return { action: 'open', port: null, busy: true };
    }
    if (s.state === 'bad') return { action: 'start', why: 'badLock', raw: s.raw };
  }
  if (s.state === 'none') return { action: 'start', why: 'noLock', raw: null };
  const lock = s.lock;
  if (lock.pid === process.pid || !processAlive(lock.pid)) return { action: 'start', why: 'deadPid', raw: s.raw };
  const r = await probeHealth(lock.port, { timeoutMs: waitMs });
  if (r.state === 'timeout') {
    // 5 秒不按后台的方式回话：锁里的 pid 要是已经不是 node（被别的程序复用了），就是旧锁
    if (!(await isNode(lock.pid))) return { action: 'start', why: 'notNode', raw: s.raw };
    return { action: 'open', port: lock.port, busy: true };
  }
  // 答得上：正在收尾的（health 带 closing）算正忙，过一会儿就让出来；好好开着的就是另一份在用
  if (r.state === 'answer' && isOurs(r.data, lock.token)) return { action: 'open', port: lock.port, busy: r.data.closing === true };
  return { action: 'start', why: r.state === 'answer' ? 'notOurs' : r.state, raw: s.raw };
}

// 占锁：先 wx 占位；占不到就认亲，认出是旧锁就接手再占。返回 { action: 'start' }（锁已经是我的占位锁）| { action: 'open', port, busy }
export async function acquireLock(file, opts = {}) {
  for (let round = 0; round < 20; round++) {
    if (claimLock(file)) return { action: 'start' };
    const seen = await checkLock(file, opts);
    if (seen.action === 'open') return seen;
    takeOverLock(file, seen.raw);
  }
  return { action: 'open', port: null, busy: true };
}

// 开后台（命令行直接跑这个文件；本机服务经 接入.cjs 带 --child 开）。开好了回 { port }（实际用的端口）；开不成直接退出进程
export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const asChild = argv.includes('--child');
  const quit = (msg) => {
    console.error(msg);
    process.exit(1);
  };
  if (!args.data) quit('没说书放在哪儿：要写 --data=<数据文件夹>。');
  if (!/^\d{1,5}$/.test(args.port ?? '') || Number(args.port) > 65535) quit('没说在哪个端口上开：要写 --port=<端口>，0 是随便找一个空着的。');
  if (asChild && typeof process.send !== 'function') quit('--child 要由本机服务带着开（得有 IPC 通道）。');
  const port = Number(args.port);
  const dataDir = path.resolve(args.data);
  // 本机服务的端口、总文件夹（接入.cjs 带的）：两样都对才算接上
  let service = null;
  if (args.service != null || args.root != null) {
    const sp = Number(args.service);
    if (!/^\d{1,5}$/.test(args.service ?? '') || !sp || sp > 65535 || !args.root) quit('--service 要写本机服务的端口，--root 要写总文件夹，两样一起带。');
    service = { port: sp, root: path.resolve(args.root) };
  }
  const lockFile = lockPath(dataDir);

  // 先占锁，再建应用（建应用时会把「上次没跑完」的任务改成暂停，不能碰另一个正在跑的后台的任务）
  // 规格 18.1 第 7 条：最前面用 wx 先占位，占不到再认亲；两个几乎同时启动的只有一个能占到
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch { /* 下面建锁时会报 */ }
  let seen;
  try {
    seen = await acquireLock(lockFile);
  } catch (e) {
    quit('小说改编的后台没开起来：数据文件夹写不进去。' + (e && e.message ? ` ${e.message}` : ''));
  }
  if (seen.action === 'open') {
    if (seen.busy) {
      console.log('小说改编的后台已经开着（数据文件夹被它锁着），这会儿正忙或者正在收尾。');
      process.exit(EXIT_ALREADY_OPEN);
    }
    console.log(`小说改编的后台已经开着了（数据文件夹被它锁着，它在端口 ${seen.port} 上好好地开着）。`);
    process.exit(EXIT_ELSEWHERE);
  }
  // 锁现在是我的占位锁；不管怎么退出都删掉（只删自己的）
  let token = null;
  process.on('exit', () => {
    removeLock(lockFile, token);
  });

  let app;
  try {
    app = await createApp({
      dataDir, trashDir: args.trash || null, quiet: true, service,
      deleteDelayMs: args['delete-delay'] != null ? Number(args['delete-delay']) : undefined,
    });
  } catch (e) {
    // 没装全：本机服务（接入.cjs）见了 EXIT_BROKEN 就不连着重开，页面说「没装好」；这一行它照着说是哪个文件
    if (e && e.broken) {
      console.error('小说改编没装全：' + e.message);
      process.exit(EXIT_BROKEN);
    }
    quit('小说改编的后台没开起来：' + (e && e.message ? e.message : e));
  }
  token = app.ctx.token;
  let got;
  try {
    got = await app.listen(port);
  } catch (e) {
    quit(e && e.code === 'EADDRINUSE' ? '小说改编的后台没开起来：要用的端口被别的程序占着。' : `小说改编的后台没开起来：${e && e.message}`);
  }
  try {
    writeLock(lockFile, { pid: process.pid, port: got, token, startedAt: new Date().toISOString() });
  } catch (e) {
    console.error('[锁文件没写上]', e && e.message);
  }
  console.log(`改编工作台已经开好了：http://127.0.0.1:${got}`);
  let closing = false;
  // 收尾：存好任务（这时还是「在跑」，下次开变成「上次没跑完，点继续」；交出去的那一轮在软件的 AI 任务里接着做，「继续」时接上）→ 退出；最多 2.5 秒
  // 收尾的这一会儿 health 带 closing: true，后开的那个见了知道等一下就能接手（退出码 3），不当成另一份在用（4）
  const stop = async () => {
    if (closing) return;
    closing = true;
    app.ctx.closing = true;
    const bye = () => process.exit(0);
    setTimeout(bye, 2500).unref();
    await app.close().catch(() => {});
    bye();
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, stop);
  if (asChild) {
    // 本机服务好好地关掉 IPC（接入.cjs 的 close()）：收尾退出。它被硬关、崩了的话，Windows 多半已经把这里一起关掉了，走不到这一步
    process.on('disconnect', stop);
    process.send({ type: 'ready', port: got }, (e) => { if (e) stop(); });
    if (!process.connected) stop();
  }
  // 漏网的错误只记一笔，不让整个后台停掉
  process.on('uncaughtException', (e) => console.error('[意外的错误]', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n') : e));
  process.on('unhandledRejection', (e) => console.error('[意外的错误]', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n') : e));
  return { port: got };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error('小说改编的后台没开起来：', e && e.message ? e.message : e);
    process.exit(1);
  });
}

// 浏览器联调共用的两样（e2e-browser、seam-browser、ui-shot 都用它）：
//   1. 开桌面软件的本机服务（小说改编挂在它下面：页面它发，/api/adapt/… 它转给改编的后台子进程）。
//      用哪一份 server.js：环境变量 GZT_SERVICE_JS；没写就用软件里正式的那一份（.agents\skills\annotate-live\server.js）。
//      开在临时的总文件夹（<临时目录>\root）上，端口在 8880–8899 里挑空着的（不碰 8766）；
//      书在 <总文件夹>\项目\.改编。12-14 起小说改编叫 AI 一律交给本机服务的 AI 任务：这里开的本机服务带假通道「mock」
//      （ANTOU_MOCK_DIR，答卷由改编的后台每一轮先写好；ANTOU_MOCK_MS 一轮等多久，没给就照 MOCK_CALL_MS，再没有 200 毫秒），
//      ANTOU_CODEX_CHAT 指一个假的 codex-chat（不开 Codex，只回「没开起来」），绝不开真的 AI 窗口、不动剪贴板。
//      页面「AI 用」要在页面加载前钉成 mock（localStorage antou:flow:channel = 'mock'），交出去的一轮都在渠道 mock 上。
//      页面：http://127.0.0.1:<端口>/通用工具/改编工作台/index.html；接口一律 /api/adapt/…，带 X-Antou: 1。
//      停 = 按 PID 关掉自己开的本机服务那一个（不用 taskkill /T：Windows 的父进程号会被复用，/T 可能连上别人的进程），
//      后台子进程见 IPC 断了自己收尾退出；过一会儿还在，再按 PID 关它（核对过是这个本机服务开的）。
//   2. 开无界面 Chrome：调试端口在 9430–9449 里挑；资料放临时目录；经 CDP 设成不许下载
//      （Browser.setDownloadBehavior deny），什么也不会落进「下载」文件夹；页面想下载的那一下记在 downloads 里。
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TOOLS = path.resolve(HERE, '..', '..', '..'); // 通用工具
export const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
export const SERVICE_JS = process.env.GZT_SERVICE_JS ? path.resolve(process.env.GZT_SERVICE_JS) : path.join(TOOLS, '..', '.agents', 'skills', 'annotate-live', 'server.js');
export const PAGE_PATH = '/通用工具/改编工作台/index.html';
// 用哪个浏览器：先看环境变量 CHROME，再找 Chrome，再找 Edge（Edge 也是 Chromium 做的：无界面、调试口、不许下载都一样用）；都没有回 ''
export function findChrome(env = process.env, exists = fs.existsSync) {
  if (env.CHROME) return env.CHROME;
  const roots = [env.PROGRAMFILES || 'C:/Program Files', env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', env.LOCALAPPDATA].filter(Boolean);
  const kinds = ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'];
  for (const k of kinds) for (const r of roots) { const p = path.join(r, k); if (exists(p)) return p; }
  return '';
}
export const CHROME = findChrome();
export const SERVICE_PORTS = [8880, 8899];
export const CHROME_PORTS = [9430, 9449];
const OWNER_PORT = 8766; // 用户自己的本机服务：碰都不碰
const SEED = path.join(HERE, 'seed-demo.mjs');
const A = { 'X-Antou': '1' };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 命令行参数：--k=v → { k: 'v' }；只写 --k → { k: true }
export const parseOpts = (argv = process.argv.slice(2)) => Object.fromEntries(argv.map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=') || true]; }));

const portFree = (port) => new Promise((resolve) => {
  const s = net.createServer().once('error', () => resolve(false));
  s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
});
// 区间 [lo, hi] 里头一个空着的端口；want 给了就只用它（不许是 8766）
export async function pickPort([lo, hi], want) {
  if (want != null && want !== true) {
    const p = Number(want);
    if (!Number.isInteger(p) || p <= 0 || p === OWNER_PORT) throw new Error(`端口 ${want} 不能用`);
    return p;
  }
  for (let p = lo; p <= hi; p++) if (await portFree(p)) return p;
  throw new Error(`${lo}–${hi} 里没有空着的端口`);
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// 按 PID 关一个自己开的进程（只这一个，不连子进程）
export function killPid(pid) {
  if (!pid) return;
  try { process.kill(pid); } catch { /* 已经没了 */ }
}
export async function waitGone(pid, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (!alive(pid)) return true;
  return !alive(pid);
}
// 这个进程是谁开的（Windows 上问 CIM）；问不出来回 null
export function parentOf(pid) {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}').ParentProcessId`],
      { windowsHide: true, timeout: 20000 }, (err, out) => resolve(err ? null : Number(String(out).trim()) || null));
  });
}

// ---------- 本机服务 ----------
// 假的 codex-chat（PowerShell 5 读没有 BOM 的脚本会乱码，带上 BOM）：不开 Codex、不发话，只回一句没开起来
export const FAKE_CODEX_CHAT = '\uFEFF# 假的 codex-chat（试验服务用，app-service.mjs 写的）：不开 Codex、不发话，只回「没开起来」\r\n'
  + 'param([string]$PromptFile, [string]$Path, [int]$Timeout)\r\n'
  + 'Write-Output \'RESULT_JSON {"ok":false,"thread_id":null,"error":"fake codex-chat"}\'\r\n';
// 假通道一轮等多久（毫秒）：ANTOU_MOCK_MS，没给照 MOCK_CALL_MS（以前假引擎每次调用等多久），再没有 200；本机服务把 0 当没写（会等 2.5 秒），最少给 1
export const mockMsOf = (env = {}) => {
  const n = Number(env.ANTOU_MOCK_MS ?? env.MOCK_CALL_MS ?? 200);
  return String(Number.isFinite(n) && n >= 1 ? Math.round(n) : 1);
};

// dir：这一回的临时目录（总文件夹、日志、假 codex-chat、假通道的答卷都放这里）；env：再给本机服务（和它带的后台子进程）加的环境变量
export function createService({ dir, port, env = {}, log = path.join(dir, 'service.log') }) {
  if (port === OWNER_PORT) throw new Error('8766 是用户自己的本机服务，不许用');
  const root = path.join(dir, 'root');
  const data = path.join(root, '项目', '.改编');
  const base = `http://127.0.0.1:${port}`;
  const fakeCodex = path.join(dir, 'bin', 'codex-chat.ps1');
  const mockDir = path.join(dir, 'mock');
  let proc = null;
  const toUrl = (url) => (url.startsWith('/api/') ? base + '/api/adapt' + url.slice(4) : base + url);
  const svc = {
    root, data, base, port, log, mockDir,
    page: base + encodeURI(PAGE_PATH),   // 小说改编那一页（后面接 #/… 就是各个视图）
    get pid() { return proc?.pid; },
    // 开（同一个总文件夹可以停了再开）：等 /api/ping 答话，再问一下 /api/adapt/health 把后台开起来
    async start(extraEnv = {}) {
      fs.mkdirSync(data, { recursive: true });
      fs.mkdirSync(mockDir, { recursive: true });
      fs.mkdirSync(path.dirname(fakeCodex), { recursive: true });
      if (!fs.existsSync(fakeCodex)) fs.writeFileSync(fakeCodex, FAKE_CODEX_CHAT);
      const e = {
        ...process.env, WB_DEVSIM: '', DEVSIM_FAST: '', NODE_ENV: '', ...env, ...extraEnv,
        ANTOU_ROOT: root, ANTOU_TOOLS: TOOLS, ANTOU_PORT: String(port),
        ANTOU_NAMING_OLD: path.join(dir, '命名老文件.json'), AIVIDEO_STATE: path.join(dir, 'wangpan'), ANTOU_ASSET_SYNC: '0',
        ANTOU_MOCK_DIR: mockDir, ANTOU_MOCK_MS: mockMsOf({ ...env, ...extraEnv }), ANTOU_CODEX_CHAT: fakeCodex, WB_NO_EXPLORER: '1',
        USERPROFILE: path.join(dir, 'home'),   // 用户自己的文件夹（下载、装的 AI 软件）本机服务和后台都碰不到
      };
      delete e.ANTOU_PAGE;
      delete e.ANTOU_CLAUDE;   // 本机服务的老通道 Claude 不摆出来，也不许指到真的
      delete e.ANTOU_JIMENG;   // 带着假通道的本机服务不真出片（jobs.js 见了 ANTOU_MOCK_DIR 就拦）
      // PATH 里去掉装 claude.exe 的那一格（%USERPROFILE%\.local\bin），where claude 也找不到真的
      const pk = Object.keys(e).find((k) => k.toUpperCase() === 'PATH');
      if (pk) e[pk] = e[pk].split(path.delimiter).filter((p) => !/[\\/]\.local[\\/]bin[\\/]?$/i.test(p)).join(path.delimiter);
      fs.mkdirSync(e.USERPROFILE, { recursive: true });
      if (!fs.existsSync(SERVICE_JS)) throw new Error('找不到本机服务：' + SERVICE_JS);
      const p = spawn(process.execPath, [SERVICE_JS], { cwd: dir, env: e, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      proc = p;
      p.stdout.on('data', (d) => fs.appendFileSync(log, d));
      p.stderr.on('data', (d) => fs.appendFileSync(log, d));
      for (let i = 0; i < 200; i++) {
        if (p.exitCode !== null) break;
        try { if ((await fetch(base + '/api/ping', { headers: A })).ok) break; } catch { /* 还没开好 */ }
        await sleep(100);
      }
      if (p.exitCode !== null) throw new Error('本机服务没开起来，看 ' + log);
      for (let i = 0; i < 250; i++) {
        try { if ((await fetch(base + '/api/adapt/health', { headers: A })).ok) return; } catch { /* 还没开好 */ }
        await sleep(100);
      }
      throw new Error('小说改编的后台没开起来，看 ' + log);
    },
    // 停：按 PID 关掉本机服务那一个；后台子进程见 IPC 断了自己退，5 秒还在再按 PID 关它；等端口没人答话
    async stop() {
      if (!proc) return;
      const child = await svc.childPid().catch(() => null);   // 关之前先认下来（核对过是这个本机服务开的）
      const p = proc; proc = null;
      killPid(p.pid);
      await waitGone(p.pid);
      if (child && !(await waitGone(child, 5000))) { killPid(child); await waitGone(child); }
      for (let i = 0; i < 50; i++) { try { await fetch(base + '/api/ping', { headers: A }); await sleep(100); } catch { return; } }
    },
    // 小说改编的接口：url 照后台自己的写法（/api/x），这里换成 /api/adapt/… 带上 X-Antou
    fetch: (url, init = {}) => fetch(toUrl(url), { ...init, headers: { ...A, ...(init.headers || {}) } }),
    async api(method, url, body) {
      const r = await svc.fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
      const d = await r.json().catch(() => null);
      if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(d)}`);
      return d;
    },
    // 改编的后台子进程：PID 从数据文件夹的锁里读，再核对它确实是这个本机服务开出来的
    async childPid() {
      let lock = null;
      try { lock = JSON.parse(fs.readFileSync(path.join(data, '.lock'), 'utf8')); } catch { return null; }
      if (!lock || !Number.isInteger(lock.pid) || !alive(lock.pid)) return null;
      return (await parentOf(lock.pid)) === proc?.pid ? lock.pid : null;
    },
    // 灌演示数据（tools/seed-demo.mjs，经本机服务）→ { pid, episodes, read, chapters }
    seed() {
      return new Promise((resolve, reject) => {
        const p = spawn(process.execPath, [SEED, `--service=${base}`, `--data=${data}`], { cwd: dir, windowsHide: true });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (out += d));
        p.on('exit', (c) => { try { if (c === 0) return resolve(JSON.parse(out)); } catch { /* 不是 JSON */ } reject(new Error('灌数据失败：' + out)); });
      });
    },
  };
  return svc;
}

// ---------- Chrome（CDP，只用 Node 自带的 fetch / WebSocket） ----------
// 连一个 CDP 地址：send(method, params) → 结果；别的消息交给 onEvent
export async function cdpConnect(url, onEvent) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('连不上 Chrome')); });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { const { res, rej } = pending.get(d.id); pending.delete(d.id); d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result); return; }
    onEvent?.(d);
  };
  ws.onclose = () => { for (const { rej } of pending.values()) rej(new Error('和 Chrome 断开了')); pending.clear(); };
  return {
    ws,
    send: (method, params = {}) => new Promise((res, rej) => {
      if (ws.readyState !== WebSocket.OPEN) return rej(new Error('和 Chrome 断开了'));
      const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params }));
    }),
    close: () => { try { ws.close(); } catch { /* 关了 */ } },
  };
}

// 开无界面 Chrome → { proc, port, browser（浏览器级连接）, pageWsUrl（头一个标签页）, downloads, targets(), close() }
export async function launchChrome({ port, profile, w = 1480, h = 900 }) {
  if (!CHROME) throw new Error('这台电脑上没找到 Chrome，也没找到 Edge。装一个，或者用环境变量 CHROME 写上浏览器 exe 的完整位置。');
  fs.mkdirSync(profile, { recursive: true });
  const proc = spawn(CHROME, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--hide-scrollbars', '--mute-audio', '--force-device-scale-factor=1', `--window-size=${w},${h}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  let failed = null;   // 开不起来（路径不对、没有权限）：说一句人话，不让整个工具崩掉
  proc.on('error', (e) => { failed = e; });
  const targets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  let page = null;
  let ver = null;
  for (let i = 0; i < 150 && !page; i++) {
    if (failed) throw new Error(`浏览器开不起来（${CHROME}）：${failed.code || failed.message}。用环境变量 CHROME 写上浏览器 exe 的完整位置再试。`);
    try {
      page = (await targets()).find((x) => x.type === 'page');
      ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    } catch { /* 等 */ }
    if (!page) await sleep(200);
  }
  if (!page) { killPid(proc.pid); throw new Error('Chrome 没有启动'); }
  // 页面想下载的那一下（文件名、地址）记下来；不许真下载
  const downloads = [];
  const browser = await cdpConnect(ver.webSocketDebuggerUrl, (d) => {
    if (d.method === 'Browser.downloadWillBegin') downloads.push({ name: d.params.suggestedFilename, url: d.params.url, at: Date.now() });
  });
  await browser.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true });
  return {
    proc, port, browser, downloads, targets, pageWsUrl: page.webSocketDebuggerUrl,
    async close() {
      try { await Promise.race([browser.send('Browser.close'), sleep(2000)]); } catch { /* 已经关了 */ }
      browser.close();
      if (!(await waitGone(proc.pid, 3000))) killPid(proc.pid);   // 兜底只关主进程：它的子进程跟着它走
    },
  };
}

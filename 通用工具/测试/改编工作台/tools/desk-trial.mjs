// 实机试验（desk-trial）：在真的桌面软件（Electron 外框，开发版）里点开「小说改编」，照店主的用法把能点的都点一遍。
// 照 桌面版/build/改编试验/试.mjs、桌面版/scripts/smoke.mjs 的办法；现在页面和后台都在软件自己的本机服务里（不再另开工作台的服务）。
//
// 场地：系统临时目录\gzt-tests\desk-trial（每回先清掉重建；跑完留着：截图在 截图\，结果在 结果.json）
//   AI短视频项目\  抄来的一小份工作文件夹：.agents\skills\annotate-live、通用工具\公用、流水线、桌面版\页面、改编工作台、
//                  项目管理.html、剧本读写.js（有就抄）；空的 项目\ 和 .git\（有 .git 外框就当开发目录，不拿 build\tools 里备着的旧工具盖它）。
//                  叫 AI 照软件的 AI 任务走（12-14 起）：本机服务带假通道（ANTOU_MOCK_DIR，答卷由改编的后台每一轮先写好）、
//                  假的 codex-chat（ANTOU_CODEX_CHAT），页面里「AI 用」钉成 mock；本机服务见了 ANTOU_MOCK_DIR 也只认假的和给我提示词。
//   userData\      外框的设置、登录、日志（ANTOU_DESK_DATA）
//   mock\ 假通道的答卷；bin\codex-chat.ps1 假的 codex-chat（不开 Codex）；PATH 去掉 %USERPROFILE%\.local\bin（USERPROFILE 不换，换了 Electron 开不起来）
// 假的登录服务器只听 127.0.0.1（账号 smoke / smoke-pass）。外框 = 桌面版\node_modules\electron\dist\electron.exe，窗口摆在屏幕外、不抢键盘。
// 端口：本机服务 8870–8879，--remote-debugging-port 9450–9459，--inspect 9460–9469，各挑空着的；绝不碰 8766。
// 页面经浏览器级调试口自动接上（Target.setAutoAttach，页面一开就接上）：控制台报错、失败的请求从头记；主进程经 --inspect 跑几句。
// 为了不碰店主的东西，另外给软件带上：WB_NO_EXPLORER=1（「打开文件夹」不真开资源管理器）、ANTOU_ASSET_SYNC=0、
//   ANTOU_NAMING_OLD / AIVIDEO_STATE 指进场地；假通道放慢（ANTOU_MOCK_MS=30000：第 3、4 集一轮写 30 秒），
//   切走 22 秒再回来时还在写，回来以后写完的推送照样到。
//
// 看的（每条记 ok / 不 ok 和细节）：
//   a 登录后左边菜单：流水线下面紧挨着「小说改编」，图标画得出来，字没挤出去；点之前没有改编的子进程，点开后有且只有一个
//   b 点开：页面在顶栏下面、菜单右边；书架上有演示书；没有等候页卡住；控制台没报错、没有失败的请求
//   c 用软件自己的设置换皮肤（宣纸、墨夜、青瓷、校样台）：页面跟着换；书架、原著、分集、剧本（卡片版）、导出都看得清；导出预览是白纸黑字
//   d 写剧本的任务跑着时切到「流水线」等 22 秒再切回来：进度、结果和后台对得上，推送自己接着
//   e 导出不下载：点「导出」后 will-download 一次都没有、不弹任何框（真有了就存进场地、框截一张关掉）；导出文件夹里有这个文件（Word：PK 开头、不是空的）；
//     提示条和左栏都说「导好了：<文件名>…」带「打开文件夹」；提示条停几秒自己走，左栏那句一直在，点了开的是这本书的导出文件夹；导出文件夹被人删了再点：说文件不在了、叫人再导一次，不建一个空文件夹；
//     店主的「下载」里没有新文件
//   i 送进流水线（排在 e 后面）：导出页点「送进流水线」→ 弹窗默认新建和书同名的项目 →「送过去」→ 点「去流水线看」：外框把「流水线」摆到前面，
//     开的是这个项目的总览，送来的段标着「改编 · 第N集」
//   f 只杀本机服务那一个进程：外框把它重开，页面自己接上，杀之前打的字没丢
//   g 点顶栏的关：本机服务、改编子进程、引擎都不在了（按记下的 PID 查）；再开一次，书还在
//   h 本机服务的日志（外框写的 userData\logs）里有「[改编]」的行
// 只关自己开的进程（按 PID）；不开任何真的 AI 窗口、不碰剪贴板；店主的「下载」只按这回导出的文件名查。
// 跑法（软件目录下）：bash <阶段3-联调>/run-tool.sh desk-trial.mjs，或 node 通用工具/测试/改编工作台/tools/desk-trial.mjs
// 退出码：都对 0；有不对的 1；软件没开起来、没登录上 2。
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { shotWindows, clickDialog } from '../../../桌面版/scripts/win-helpers.mjs';
import { FAKE_CODEX_CHAT } from './app-service.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(HERE, '..', '..', '..');   // 通用工具
const REPO = path.dirname(TOOLS);                     // 软件目录
const DESK = path.join(TOOLS, '桌面版');
const { ping } = require(path.join(DESK, 'lib', 'runner.js'));

const SITE = path.join(os.tmpdir(), 'gzt-tests', 'desk-trial');
const WORK = path.join(SITE, 'AI短视频项目');
const UDATA = path.join(SITE, 'userData');
const SHOTS = path.join(SITE, '截图');
const ADAPT_DATA = path.join(WORK, '项目', '.改编');
const LOCK = path.join(ADAPT_DATA, '.lock');
const MOCK_DIR = path.join(SITE, 'mock');                 // 假通道的答卷（ANTOU_MOCK_DIR）
const FAKE_CODEX = path.join(SITE, 'bin', 'codex-chat.ps1');   // 假的 codex-chat（ANTOU_CODEX_CHAT）：不开 Codex
// 页面里记上：「AI 用」钉成假通道；gzt:test 让页面挂上调试钩子 window.__wb（页面开的时候才认，所以头一回记完重开一次这一页）
const PIN_MOCK = "localStorage.setItem('antou:flow:channel', 'mock'); localStorage.setItem('gzt:test', 'true')";
const SAVE_DIR = path.join(SITE, '万一下载了存这里');    // 导出不该下载；真下载了（改坏了）拦下来存这里：不弹「另存为」，也不落进店主的「下载」
const SEED = path.join(HERE, 'seed-demo.mjs');
const ELECTRON = path.join(DESK, 'node_modules', 'electron', 'dist', 'electron.exe');
const COPY_DIRS = ['.agents/skills/annotate-live', '通用工具/公用', '通用工具/流水线', '通用工具/桌面版/页面', '通用工具/改编工作台'];
const COPY_FILES = ['通用工具/项目管理.html', '通用工具/剧本读写.js'];
const OWNER_PORT = 8766;
const MENU = '流水线、小说改编、视频教程、考试、我的团队、消息';
const SKINS = ['宣纸', '墨夜', '青瓷', '校样台'];
const AWAY_MS = 22000;   // 切到流水线待多久（后台每 20 秒推一次 ping）
const MOCK_MS = 30000;   // 假通道一轮多久（ANTOU_MOCK_MS）：第 3、4 集一轮写，切走 22 秒再回来时还在写

const FRAME = (u) => u.startsWith('file:') && u.includes('/外框/外框.html');
const LOGIN = (u) => u.includes('/通用工具/桌面版/页面/登录.html');
const HOME = (u) => u.includes('/通用工具/流水线/总览.html');
const ADAPT = (u) => u.includes('/通用工具/改编工作台/index.html');

/* ---------- 小工具 ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 200) {
  const t0 = Date.now();
  for (;;) {
    let v = null;
    try { v = await fn(); } catch { v = null; }
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}
const alive = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const portFree = (port) => new Promise((resolve) => { const s = net.createServer().once('error', () => resolve(false)); s.listen(port, '127.0.0.1', () => s.close(() => resolve(true))); });
async function pickPort(lo, hi) {
  for (let p = lo; p <= hi; p++) if (p !== OWNER_PORT && (await portFree(p))) return p;
  throw new Error(`${lo}–${hi} 里没有空着的端口`);
}
// 关自己开的进程：一个一个关、不连带（不用 /T：Windows 上「父进程号」会被复用，连带着关可能关到别人的）；
// 关之前再认一回：命令行里带着场地的路径才是这回试验开的（PID 被别人复用了也不会错关）。外框主进程手里有进程对象，另外关
function killMine(pids) {
  for (const p of stillMine(pids)) { try { execFileSync('taskkill', ['/PID', String(p), '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* 已经没了 */ } }
}
async function gone(pids, ms = 8000) { return !!(await until(() => !stillMine(pids).length, ms, 300)); }
const safeDecode = (u) => { try { return decodeURIComponent(u || ''); } catch { return u || ''; } };
const short = (v, n = 400) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s && s.length > n ? s.slice(0, n) + '…' : s || ''; };

/* ---------- 记结果 ---------- */
const CHECKS = [];
const NOTES = [];
const SHOT_LIST = [];
function check(key, ok, title, detail = '') {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  CHECKS.push({ key, ok: !!ok, title, detail: d });
  console.log(`${ok ? '✔' : '✖'} ${key} · ${title}` + (d ? '\n    ' + d.split('\n').join('\n    ') : ''));
  return !!ok;
}
const note = (key, text) => { NOTES.push({ key, text }); console.log(`· ${key} · ${text}`); };

/* ---------- 本机的进程：从给的几个 PID 往下找（只看自己开的那一棵） ----------
   Windows 的「父进程号」不可靠：父进程早没了、号又被新进程用上，老进程就像成了新进程的孩子（头几回试跑就把店主开了好几天的浏览器认成了外框的孩子）。
   所以只认比父进程晚出生的孩子；回的每一个还标上 ours：命令行里带着场地的路径（外框开的各个进程、本机服务、改编子进程都带）。 */
const PS_TREE = `
$all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine, CreationDate)
$born = @{}
foreach ($p in $all) { $born[[int]$p.ProcessId] = $p.CreationDate }
$keep = @{}
foreach ($r in ($env:DT_ROOTS -split ',')) { if ($r -and $born.ContainsKey([int]$r)) { $keep[[int]$r] = $true } }
do {
  $more = $false
  foreach ($p in $all) {
    $id = [int]$p.ProcessId; $pp = [int]$p.ParentProcessId
    if (-not $keep.ContainsKey($id) -and $keep.ContainsKey($pp) -and $p.CreationDate -ge $born[$pp]) { $keep[$id] = $true; $more = $true }
  }
} while ($more)
$out = @($all | Where-Object { $keep.ContainsKey([int]$_.ProcessId) } | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = [string]$_.Name; cmd = [string]$_.CommandLine; ours = [bool]($_.CommandLine -and $_.CommandLine.ToLower().Contains($env:DT_SITE.ToLower())) } })
[Console]::OutputEncoding = [Text.Encoding]::UTF8
ConvertTo-Json -InputObject $out -Compress -Depth 2`;
const PS_PIDS = `
$ids = @($env:DT_PIDS -split ',' | Where-Object { $_ } | ForEach-Object { [int]$_ })
$out = @(Get-CimInstance Win32_Process | Where-Object { $ids -contains [int]$_.ProcessId -and $_.CommandLine -and $_.CommandLine.ToLower().Contains($env:DT_SITE.ToLower()) } | ForEach-Object { [int]$_.ProcessId })
ConvertTo-Json -InputObject $out -Compress`;
const SEEN = new Set();   // 跑的时候见过的、这回试验开的进程（收尾时再认一回才关）
function ps(script, extra) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 60000, env: { ...process.env, DT_SITE: SITE, ...extra } });
  try { const v = JSON.parse((r.stdout || '').trim() || '[]'); return Array.isArray(v) ? v : [v]; } catch { return []; }
}
// roots 下面的一棵（带 roots 自己）。要关的只从 ours 里挑
function procs(roots) {
  const list = ps(PS_TREE, { DT_ROOTS: roots.filter(Boolean).join(',') });
  for (const p of list) if (p.ours) SEEN.add(p.pid);
  return list;
}
// 这几个 PID 里现在还活着、而且还是这回试验开的
function stillMine(pids) {
  const want = [...new Set(pids.filter(Boolean))];
  return want.length ? ps(PS_PIDS, { DT_PIDS: want.join(',') }).filter((p) => Number.isInteger(p)) : [];
}
const isNode = (p) => /^node(\.exe)?$/i.test(p.name);
const isServer = (p) => isNode(p) && p.cmd.includes('annotate-live') && /server\.js/i.test(p.cmd) && p.cmd.includes(WORK);
const isAdapt = (p) => isNode(p) && p.cmd.includes('index.mjs') && p.cmd.includes('--child') && p.cmd.includes(WORK);
const isEngine = (p) => /claude/i.test(p.name) || /claude\.exe/i.test(p.cmd);
const brief = (list) => list.map((p) => `${p.pid}←${p.ppid} ${p.name}`).join('，');

/* ---------- 「另存为」这类系统框：等它出来，截一张，关掉（WM_CLOSE，不行再 IDCANCEL），等于点取消 ---------- */
const DLG_CS = [
  'using System; using System.Runtime.InteropServices; using System.Text; using System.Threading;',
  'public static class DtDlg {',
  '  public delegate bool EnumProc(IntPtr h, IntPtr l);',
  '  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);',
  '  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);',
  '  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);',
  '  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);',
  '  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);',
  '  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);',
  '  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);',
  '  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);',
  '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }',
  '  static bool Open(IntPtr h) { return IsWindow(h) && IsWindowVisible(h); }',
  '  public static string Run(uint pid, int waitMs, int holdMs, string shot) {',
  '    SetProcessDpiAwarenessContext(new IntPtr(-4));',
  '    IntPtr hit = IntPtr.Zero; string title = ""; RECT r = new RECT();',
  '    var end = DateTime.Now.AddMilliseconds(waitMs);',
  '    while (DateTime.Now < end && hit == IntPtr.Zero) {',
  '      EnumWindows(delegate (IntPtr h, IntPtr l) {',
  '        uint p; GetWindowThreadProcessId(h, out p);',
  '        if (p != pid || !IsWindowVisible(h)) return true;',
  '        var c = new StringBuilder(64); GetClassName(h, c, 64);',
  '        if (c.ToString() != "#32770") return true;',
  '        var t = new StringBuilder(256); GetWindowText(h, t, 256); title = t.ToString();',
  '        GetWindowRect(h, out r); hit = h; return false;',
  '      }, IntPtr.Zero);',
  '      if (hit == IntPtr.Zero) Thread.Sleep(100);',
  '    }',
  '    if (hit == IntPtr.Zero) return "none";',
  '    var outp = "seen|" + title + "|" + r.L + "," + r.T + "|" + (r.R - r.L) + "x" + (r.B - r.T);',
  '    Thread.Sleep(holdMs);',
  '    try { int w = r.R - r.L, hh = r.B - r.T; if (w > 10 && hh > 10 && shot != "") { var bmp = new System.Drawing.Bitmap(w, hh); using (var g = System.Drawing.Graphics.FromImage(bmp)) { var dc = g.GetHdc(); PrintWindow(hit, dc, 2); g.ReleaseHdc(dc); } bmp.Save(shot, System.Drawing.Imaging.ImageFormat.Png); bmp.Dispose(); } } catch (Exception) { }',
  '    PostMessage(hit, 0x0010, IntPtr.Zero, IntPtr.Zero);',
  '    var end2 = DateTime.Now.AddMilliseconds(2500);',
  '    while (DateTime.Now < end2 && Open(hit)) Thread.Sleep(100);',
  '    if (Open(hit)) { PostMessage(hit, 0x0111, new IntPtr(2), IntPtr.Zero); var end3 = DateTime.Now.AddMilliseconds(2500); while (DateTime.Now < end3 && Open(hit)) Thread.Sleep(100); }',
  '    return outp + (Open(hit) ? "|还开着" : "|关掉了");',
  '  }',
  '}',
].join('\n');
function watchDialog(pid, { waitMs = 12000, holdMs = 1500, shot = '' } = {}) {
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition $env:DT_CS; [DtDlg]::Run([uint32]$env:DT_PID, [int]$env:DT_WAIT, [int]$env:DT_HOLD, $env:DT_SHOT)'],
    { windowsHide: true, env: { ...process.env, DT_CS: DLG_CS, DT_PID: String(pid), DT_WAIT: String(waitMs), DT_HOLD: String(holdMs), DT_SHOT: shot } });
    let out = '';
    p.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    p.on('exit', () => resolve(out.trim()));
    p.on('error', () => resolve('none'));
  });
}

/* ---------- 调试口（Node 自带的 WebSocket） ---------- */
function cdpOpen(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map();
    const listeners = new Set();
    let id = 0;
    const c = {
      send(method, params = {}, sessionId, ms = 30000) {
        if (ws.readyState !== 1) return Promise.reject(new Error('调试口没连着'));
        const i = ++id;
        ws.send(JSON.stringify(sessionId ? { id: i, method, params, sessionId } : { id: i, method, params }));
        return new Promise((res, rej) => {
          pending.set(i, { res, rej });
          setTimeout(() => { if (pending.delete(i)) rej(new Error(method + ' 等太久')); }, ms);
        });
      },
      on(f) { listeners.add(f); return () => listeners.delete(f); },
      close() { try { ws.close(); } catch { /* 关了 */ } },
    };
    ws.onopen = () => resolve(c);
    ws.onerror = () => reject(new Error('连不上调试口：' + url));
    ws.onclose = () => { for (const p of pending.values()) p.rej(new Error('调试口断开了')); pending.clear(); };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id) { const p = pending.get(m.id); if (p) { pending.delete(m.id); if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result); } return; }
      for (const f of listeners) { try { f(m); } catch { /* 各管各的 */ } }
    };
  });
}

// 浏览器级：新开的页面一开就接上（先停住，开好 Runtime / Network / Log 再放行），报错和失败的请求从头记进 EV
const EV = [];
let W = null;   // { cdp, targets: Map(sessionId → { sid, id, type, url, gone, reqs }) }
async function watchBrowser(wsUrl) {
  const cdp = await cdpOpen(wsUrl);
  const targets = new Map();
  cdp.on((m) => {
    const p = m.params || {};
    if (m.method === 'Target.attachedToTarget') {
      const info = p.targetInfo;
      const t = { sid: p.sessionId, id: info.targetId, type: info.type, url: info.url, gone: false, reqs: new Map() };
      targets.set(p.sessionId, t);
      // 几样一起发、不挨个等：页面停在开头时，有的 enable 要等它放行才回话，挨个等就卡死了
      const list = [];
      if (info.type === 'tab') list.push('Target.setAutoAttach');
      if (info.type === 'page') list.push('Runtime.enable', 'Network.enable', 'Log.enable', 'Page.enable');
      if (p.waitingForDebugger) list.push('Runtime.runIfWaitingForDebugger');
      for (const d of list) cdp.send(d, d === 'Target.setAutoAttach' ? { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } : {}, t.sid).catch(() => {});
      return;
    }
    if (m.method === 'Target.targetInfoChanged') { for (const t of targets.values()) if (t.id === p.targetInfo.targetId) t.url = p.targetInfo.url; return; }
    if (m.method === 'Target.detachedFromTarget') { const t = targets.get(p.sessionId); if (t) t.gone = true; return; }
    const t = m.sessionId && targets.get(m.sessionId);
    if (!t || t.type !== 'page') return;
    const page = safeDecode(t.url).split('#')[0];
    const at = Date.now();
    if (m.method === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'assert')) EV.push({ at, page, kind: 'console', text: p.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300) });
    else if (m.method === 'Runtime.exceptionThrown') EV.push({ at, page, kind: 'exception', text: String((p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text).slice(0, 400) });
    else if (m.method === 'Log.entryAdded' && p.entry.level === 'error') EV.push({ at, page, kind: 'log', text: String(p.entry.text).slice(0, 300), url: safeDecode(p.entry.url || '') });
    else if (m.method === 'Network.requestWillBeSent') t.reqs.set(p.requestId, { url: safeDecode(p.request.url), type: p.type, at });
    else if (m.method === 'Network.responseReceived' && p.response.status >= 400) EV.push({ at, page, kind: 'http', status: p.response.status, url: safeDecode(p.response.url) });
    else if (m.method === 'Network.loadingFailed') {
      const r = t.reqs.get(p.requestId) || {};
      EV.push({ at, page, kind: 'failed', text: p.errorText, canceled: !!p.canceled, url: r.url || '', type: p.type || r.type || '' });
      t.reqs.delete(p.requestId);
    } else if (m.method === 'Network.loadingFinished') t.reqs.delete(p.requestId);
  });
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  return { cdp, targets };
}
function findPage(match) {
  if (!W) return null;
  for (const t of W.targets.values()) if (t.type === 'page' && !t.gone && match(safeDecode(t.url))) return t;
  return null;
}
// 页面里的报错、失败的请求（页面主动掐掉的不算：换页时收掉的推送、参数一变重取的预览）
const pageEvents = (match, from = 0, to = Infinity) => EV.filter((e) => match(e.page) && e.at >= from && e.at <= to);
const realErrors = (list) => list.filter((e) => !(e.kind === 'failed' && (e.canceled || /ERR_ABORTED/.test(e.text))));
const evText = (list) => list.slice(0, 10).map((e) => `${e.kind}${e.status ? ' ' + e.status : ''} ${e.text || ''} ${e.url || ''}`.trim()).join('\n');

/* ---------- 一页的操作：真鼠标点（元素中间）、打字、按键、截图 ---------- */
const KEYS = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, ' ': 32 };
function P(t) {
  const send = (m, p = {}, ms) => W.cdp.send(m, p, t.sid, ms);
  const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'none', ...extra });
  const A = {
    t, send,
    async eval(expr, ms = 30000) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, ms);
      if (r.exceptionDetails) throw new Error('页面里出错：' + String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text).slice(0, 300));
      return r.result.value;
    },
    waitFor: (expr, ms = 10000, step = 150) => until(() => A.eval(expr), ms, step),
    rect(sel, { text = null, nth = 0, within = null } = {}) {
      return A.eval(`(() => {
        const root = ${within ? `document.querySelector(${JSON.stringify(within)})` : 'document'};
        if (!root) return null;
        let list = [...root.querySelectorAll(${JSON.stringify(sel)})].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; });
        const t = ${JSON.stringify(text)};
        if (t) list = list.filter((e) => (e.innerText || e.textContent || '').replace(/\\s+/g, ' ').includes(t));
        const e = list[${nth}];
        if (!e) return null;
        e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        const r = e.getBoundingClientRect();
        return { x: Math.round(r.left + Math.min(r.width / 2, 60)), y: Math.round(r.top + Math.min(r.height / 2, 18)), disabled: !!e.disabled, text: (e.innerText || '').trim().slice(0, 30) };
      })()`);
    },
    async click(sel, o = {}) {
      const r = await until(() => A.rect(sel, o), o.timeout ?? 6000, 150);
      if (!r) throw new Error('找不到可点的：' + sel + (o.text ? '「' + o.text + '」' : ''));
      if (r.disabled) throw new Error('按钮是灰的：' + sel + ' ' + r.text);
      await mouse('mouseMoved', r.x, r.y);
      await mouse('mousePressed', r.x, r.y, { button: 'left', buttons: 1, clickCount: 1 });
      await mouse('mouseReleased', r.x, r.y, { button: 'left', buttons: 0, clickCount: 1 });
      await sleep(180);
      return r;
    },
    type: (text) => send('Input.insertText', { text }),
    async key(k, { ctrl = false, shift = false, alt = false } = {}) {
      const mods = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
      const vk = KEYS[k] ?? k.toUpperCase().charCodeAt(0);
      const code = k.length === 1 ? (/[a-z]/i.test(k) ? 'Key' + k.toUpperCase() : /\d/.test(k) ? 'Digit' + k : k) : k;
      const base = { key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods };
      const printable = k.length === 1 && !ctrl && !alt;
      await send('Input.dispatchKeyEvent', { type: printable ? 'keyDown' : 'rawKeyDown', ...base, ...(printable ? { text: k } : {}) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
      await sleep(100);
    },
    async shot(name) {
      try {
        const r = await send('Page.captureScreenshot', { format: 'png' }, 15000);
        fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64'));
        SHOT_LIST.push(name);
      } catch (e) { note('截图', `${name} 没截下来：${e.message}`); }
    },
  };
  return A;
}
function winShot(prefix) {
  if (!APP || !APP.up) return;
  try { const t = shotWindows(APP.pid, SHOTS, prefix); if (t.length) SHOT_LIST.push(prefix + '_*.png（' + t.join('、') + '）'); } catch (e) { note('截图', `${prefix} 没截下来：${e.message}`); }
}

/* ---------- 主进程（--inspect）：跑一段，E = electron ---------- */
let APP = null;   // 现在这一份：{ proc, pid, cdpPort, inspPort, label, up（还开着） }
const APPS = [];  // 开过的每一份
async function mainEval(body, ms = 20000) {
  const list = await (await fetch(`http://127.0.0.1:${APP.inspPort}/json/list`)).json();
  const c = await cdpOpen(list[0].webSocketDebuggerUrl);
  try {
    const r = await c.send('Runtime.evaluate', { expression: `(async () => { const need = (m) => process.mainModule.require(m); const E = need('electron'); ${body} })()`, awaitPromise: true, returnByValue: true }, undefined, ms);
    if (r.exceptionDetails) throw new Error('主进程里出错：' + String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text).slice(0, 300));
    return r.result.value;
  } finally { c.close(); }
}
const giveBack = () => mainEval('for (const w of E.BrowserWindow.getAllWindows()) if (w.isFocused()) w.blur(); return true;').catch(() => {});
const LAYOUT = `const w = E.BrowserWindow.getAllWindows().find((x) => !x.isDestroyed());
  if (!w) return null;
  return { whole: w.contentView.getBounds(), views: w.contentView.children.filter((v) => v.webContents).map((v) => ({ url: decodeURIComponent(v.webContents.getURL()), b: v.getBounds(), vis: typeof v.getVisible === 'function' ? v.getVisible() : null })) };`;

/* ---------- 页面里量字看不看得清（和 试.mjs 同一个办法）：回对比度不到 3 的那些 ---------- */
const AUDIT = `(() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', { willReadFrequently: true });
  const parse = c => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (top, bot) => { const a = top[3]; return [0, 1, 2].map(i => top[i] * a + bot[i] * (1 - a)).concat(1); };
  const lum = c => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]); };
  const bgOf = el => { const stack = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c[3] > 0) { stack.push(c); if (c[3] >= .999) break; } } let base = parse(getComputedStyle(document.body).backgroundColor); base[3] = 1; for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base); return base; };
  const low = []; let n = 0; const walker = document.createTreeWalker(ROOT, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) { const s = t.nodeValue.trim(); if (!s) continue; const el = t.parentElement; if (!el || el.closest(SKIP)) continue; const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue; const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    n++; const bg = bgOf(el); const fg = over(parse(cs.color), bg); const L1 = lum(fg), L2 = lum(bg); const ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
    if (ratio < 3) low.push(el.tagName.toLowerCase() + '.' + String(el.className).split(' ').slice(0, 2).join('.') + ' ' + ratio.toFixed(2) + ' «' + s.slice(0, 10) + '»'); }
  return { n, low: [...new Set(low)].slice(0, 12) };
})()`;
const AUDIT_PAGE = AUDIT.replace('ROOT', 'document.body').replace('SKIP', `'[hidden], script, style, noscript, .g-crumb__sep, .doc'`);
const AUDIT_DOC = AUDIT.replace('ROOT', `document.querySelector('.doc')`).replace('SKIP', `'[hidden], script, style, noscript'`);
const DOC_LOOK = `(() => { const d = document.querySelector('.doc'); if (!d) return null; const cs = getComputedStyle(d); return { scheme: cs.colorScheme, bg: cs.backgroundColor, ink: cs.color, chars: d.innerText.length }; })()`;
const lumOf = (rgb) => { const [r, g, b] = (String(rgb).match(/[\d.]+/g) || []).map(Number); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };

/* ---------- 假的登录服务器（只听 127.0.0.1） ---------- */
const FAKE = { accessToken: 'fake-access', refreshToken: 'fake-refresh', expires: new Date(Date.now() + 3600e3).toISOString(), username: 'smoke', nickname: '试验', avatar: '', accountType: 'owner', ownerUsername: 'smoke', roles: [], permissions: [] };
function fakeLogin() {
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      let j = {};
      try { j = JSON.parse(body); } catch { /* 空的 */ }
      const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };
      const p = req.url.split('?')[0];
      if (p === '/api/auth/login') return send(j.username === 'smoke' && j.password === 'smoke-pass' ? { success: true, message: '登录成功。', data: FAKE } : { success: false, message: '账号或密码错误。', data: null });
      if (p === '/api/auth/refresh-token') return send({ success: true, message: 'ok', data: { accessToken: 'fake-access', refreshToken: 'fake-refresh', expires: FAKE.expires } });
      if (p === '/api/collaboration/chat/inbox') return send({ success: true, message: '', data: { currentUsername: 'smoke', conversations: [], cursor: 0, storageWarning: null } });
      if (p === '/api/collaboration/chat/updates') { const t = setTimeout(() => send({ success: true, message: '', data: { messages: [], cursor: 0, more: false } }), 3000); res.once('close', () => clearTimeout(t)); return; }
      return send({ success: false, message: '假服务器没备这个', data: null });
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

/* ---------- 场地、环境 ---------- */
function prepareSite() {
  if (!SITE.startsWith(path.join(os.tmpdir(), 'gzt-tests'))) throw new Error('场地不在临时目录里：' + SITE);
  fs.rmSync(SITE, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  for (const rel of COPY_DIRS) fs.cpSync(path.join(REPO, rel), path.join(WORK, rel), { recursive: true });
  for (const rel of COPY_FILES) if (fs.existsSync(path.join(REPO, rel))) fs.cpSync(path.join(REPO, rel), path.join(WORK, rel));
  fs.mkdirSync(ADAPT_DATA, { recursive: true });
  fs.mkdirSync(path.join(WORK, '.git'), { recursive: true });
  fs.mkdirSync(MOCK_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(FAKE_CODEX), { recursive: true });
  fs.writeFileSync(FAKE_CODEX, FAKE_CODEX_CHAT);
  for (const d of [SHOTS, UDATA, SAVE_DIR]) fs.mkdirSync(d, { recursive: true });
}
function makeEnv(port, api) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(ELECTRON_|ANTOU_|GZT_|WB_|MOCK_|DEVSIM)/i.test(k) || /^NODE_(ENV|OPTIONS)$/i.test(k)) delete env[k];
  const pk = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  if (pk) env[pk] = env[pk].split(path.delimiter).filter((p) => !/[\\/]\.local[\\/]bin[\\/]?$/i.test(p)).join(path.delimiter);
  return Object.assign(env, {
    ANTOU_DESK_WORK: WORK, ANTOU_DESK_DATA: UDATA, ANTOU_PORT: String(port), ANTOU_DESK_API: api,
    ANTOU_DESK_NO_UPDATE: '1', ANTOU_DESK_NO_FOCUS: '1', ANTOU_DESK_NO_TOAST: '1', ANTOU_DESK_AT: '-9000,-9000',
    ANTOU_MOCK_DIR: MOCK_DIR, ANTOU_MOCK_MS: String(MOCK_MS), ANTOU_CODEX_CHAT: FAKE_CODEX, WB_NO_EXPLORER: '1',
    ANTOU_ASSET_SYNC: '0', ANTOU_NAMING_OLD: path.join(SITE, '命名老文件.json'), AIVIDEO_STATE: path.join(SITE, 'wangpan'),
  });
}

/* ---------- 开软件、登录 ---------- */
async function launch(label, env) {
  const cdpPort = await pickPort(9450, 9459), inspPort = await pickPort(9460, 9469);
  const out = fs.openSync(path.join(SITE, `electron输出_${label}.log`), 'a');
  const quiet = ['--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows'];   // 窗口在屏幕外也当它看得见（照样画、截得到）
  const proc = spawn(ELECTRON, ['.', ...quiet, `--remote-debugging-port=${cdpPort}`, `--inspect=${inspPort}`], { cwd: DESK, env, stdio: ['ignore', out, out] });
  fs.closeSync(out);
  APP = { proc, pid: proc.pid, cdpPort, inspPort, label, up: true };
  proc.once('exit', () => { APPS.find((a) => a.proc === proc).up = false; });
  APPS.push(APP);
  PIDS.electron.push(proc.pid);
  const ver = await until(async () => (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json(), 45000, 300);
  if (!ver) throw new Error('外框 45 秒没开出调试口');
  W = await watchBrowser(ver.webSocketDebuggerUrl);
  return APP;
}
let closePrompt = '';   // 关的时候弹没弹「这一页还有没存的改动」
async function closeApp(how) {
  closePrompt = '';
  if (!APP || !APP.up) return true;
  if (how === 'button') {
    const ft = findPage(FRAME);
    if (ft) await P(ft).click('#win [data-win="close"]').catch(() => {});
  } else await mainEval('setTimeout(() => E.app.quit(), 50); return true;').catch(() => {});
  let ok = await until(() => !APP.up, 12000, 200);
  if (!ok) {
    // 12 秒还没退：多半是弹了「这一页还有没存的改动」（离开 / 留下）。替人点「离开」，记下来
    closePrompt = clickDialog(APP.pid, 'AI短视频流水线', 0, 3);
    note('关', `点了关，12 秒还没退；找「没存的改动」提示框：${closePrompt}`);
    ok = await until(() => !APP.up, 10000, 200);
  }
  try { W && W.cdp.close(); } catch { /* 关了 */ }
  W = null;
  return !!ok;
}
const logLines = () => { const dir = path.join(UDATA, 'logs'); try { return fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n')).filter(Boolean); } catch { return []; } };

/* ---------- 小说改编的接口（经本机服务，带 X-Antou） ---------- */
let PORT = 0;
async function api(method, p, body) {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/adapt${p}`, { method, headers: { 'X-Antou': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let d; try { d = JSON.parse(t); } catch { d = t; }
  if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${short(d, 200)}`);
  return d;
}
const beatsOf = (s) => (s && Array.isArray(s.scenes) ? s.scenes.reduce((n, sc) => n + (sc.beats || []).length, 0) : 0);
function seedDemo() {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [SEED, `--service=http://127.0.0.1:${PORT}`, `--data=${ADAPT_DATA}`], { cwd: SITE, windowsHide: true });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('exit', (c) => { try { if (c === 0) return resolve(JSON.parse(out)); } catch { /* 不是 JSON */ } reject(new Error('灌演示数据没成：' + out.slice(-400))); });
  });
}

/* ---------- 页面上的几样 ---------- */
const PILL = `document.getElementById('jobpillText').innerText`;
const TOASTS = `(window.__dtToasts || []).map((t) => t.text)`;
// 页面上冒出来的提示条都记下来（提示条几秒就收掉）；顺手打一个记号，看页面有没有被重开过
const HOOK = `(() => {
  if (window.__dtHook) return 'had';
  window.__dtHook = Date.now(); window.__dtToasts = [];
  const seen = new WeakSet();
  const grab = () => { for (const t of document.querySelectorAll('.toast')) if (!seen.has(t)) { seen.add(t); window.__dtToasts.push({ at: Date.now(), text: t.innerText.replace(/\\s+/g, ' ').trim() }); } };
  new MutationObserver(grab).observe(document.getElementById('toasts') || document.body, { childList: true, subtree: true });
  return 'new';
})()`;
// 后台没开好时摆的那一页
const WAITING = `document.body.innerText.includes('小说改编的后台还没开好')`;
// 照页面的 jobPillText 算：后台说的任务该让小药丸写什么
function expectPill(jobs) {
  const order = { running: 0, queued: 1, paused: 2 };
  const list = (jobs || []).filter((j) => j && j.state in order).sort((a, b) => order[a.state] - order[b.state] || String(b.startedAt || b.createdAt || '').localeCompare(String(a.startedAt || a.createdAt || '')));
  const j = list[0];
  if (!j) return 'AI 空闲';
  const pr = j.progress || {};
  if (j.state === 'running') return pr.note || (pr.total ? `${j.title || 'AI 在忙'} · ${pr.done || 0} / ${pr.total}` : j.title || 'AI 在忙');
  return (j.state === 'queued' ? '排队中：' : '暂停着：') + (j.title || '');
}

/* ---------- 各页：点着去 ---------- */
const VIEW_READY = {
  shelf: `!!document.querySelector('.book__title') && !document.querySelector('.shelf-grid[aria-busy]')`,
  source: `!!document.querySelector('.reader__body p[data-off]')`,
  plan: `!!document.querySelector('.ep:not(.is-busy) .jjg__v')`,
  script: `document.querySelectorAll('.sc-beat').length > 2`,
  export: `!!document.querySelector('.fmt-card') && (document.querySelector('.doc')?.innerText || '').length > 40 && document.querySelector('.doc').style.opacity === ''`,
};
const STEP_LABEL = { source: '原著', plan: '分集大纲', script: '分集剧本', export: '导出' };
async function gotoView(A, view, eid) {
  if (view === 'shelf') { await A.click('#brand'); return A.waitFor(VIEW_READY.shelf, 15000); }
  if (!(await A.eval(`/^#\\/p\\//.test(location.hash)`))) {
    await A.click('.book[data-pid]');
    await A.waitFor(`/^#\\/p\\//.test(location.hash) && !document.getElementById('steps').hidden`, 10000);
  }
  if (!(await A.eval(`location.hash.split('/')[3] === ${JSON.stringify(view)}`))) await A.click('#steps button.step', { text: STEP_LABEL[view] });
  if (view === 'script' && eid) {
    await A.waitFor(`!!document.querySelector('.ep-cell[data-eid="${eid}"]')`, 10000);
    if (!(await A.eval(`location.hash.split('/')[4] === ${JSON.stringify(eid)}`))) await A.click(`.ep-cell[data-eid="${eid}"]`);
    return A.waitFor(`location.hash.split('/')[4] === ${JSON.stringify(eid)} && (document.querySelectorAll('.sc-beat').length > 2 || !!document.querySelector('[data-act=write-this]'))`, 15000);
  }
  return A.waitFor(VIEW_READY[view], 15000);
}
// 量一页：等一下让动画走完；有看不清的隔一秒再量一回（刚换完页时有淡入）
async function audit(A, expr = AUDIT_PAGE) {
  await sleep(700);
  let a = await A.eval(expr);
  if (a && a.low.length) { await sleep(1200); a = await A.eval(expr); }
  return a || { n: 0, low: ['量不到'] };
}

/* ================================ 开跑 ================================ */
const PIDS = { electron: [], server: [], adapt: [], engine: [] };
const T0 = Date.now();
let fake = null;
let ctx = { pid: '', title: '' };   // 演示书
let A = null, F = null;           // 小说改编那一页、外框页
let exitCode = 0;
const watchdog = setTimeout(async () => { console.log('✖ 整个试验超过 20 分钟，停下'); await cleanup(); process.exit(2); }, 20 * 60e3);
watchdog.unref();
process.on('SIGINT', async () => { await cleanup(); process.exit(2); });

async function cleanup() {
  try { if (APP && APP.up) await closeApp('quit'); } catch { /* 下面硬关 */ }
  for (const a of APPS) if (a.up) { try { a.proc.kill(); } catch { /* 关了 */ } }   // 外框主进程：用手里的进程对象关，不按号
  killMine([...PIDS.server, ...PIDS.adapt, ...PIDS.engine, ...SEEN]);
  try { W && W.cdp.close(); } catch { /* 关了 */ }
  if (fake) await new Promise((r) => fake.close(r));
  fake = null;
}

async function stageLogin() {
  const t = await until(() => findPage(LOGIN) || findPage(HOME), 60000, 300);
  if (!t) throw new Error('60 秒没等到登录页。日志最后几行：\n' + logLines().slice(-10).join('\n'));
  if (LOGIN(safeDecode(t.url))) {
    const L = P(t);
    await L.waitFor(`document.readyState === 'complete' && typeof window.desk === 'object'`, 15000);
    const r = await L.eval(`window.desk.login('smoke', 'smoke-pass')`);
    if (!r || !r.ok) throw new Error('登录没成：' + short(r));
  }
  const home = await until(() => findPage(HOME), 30000, 300);
  if (!home) throw new Error('登录后 30 秒没进流水线总览');
  const ft = await until(() => findPage(FRAME), 5000);
  if (!ft) throw new Error('找不到外框页');
  F = P(ft);
  return LOGIN(safeDecode(t.url)) ? '登录页登录' : '续上了上回的登录';
}
const frameState = () => F.eval('window.deskFrame.state()');

async function stageA() {
  const s = await until(async () => { const x = await frameState(); return x && x.routes && x.routes.length ? x : null; }, 10000);
  const names = s ? s.routes.map((r) => r.名).join('、') : '';
  const rail = await F.eval(`(() => {
    const order = [...document.querySelectorAll('#rail button')].map((b) => b.dataset.go);
    const b = document.querySelector('#rail button[data-go="adapt"]');
    if (!b) return { order };
    const br = b.getBoundingClientRect(), sp = b.querySelector('span'), sr = sp.getBoundingClientRect(), svg = b.querySelector('svg'), vr = svg.getBoundingClientRect();
    const use = svg.querySelector('use'), sym = document.getElementById('i-book'), pth = sym && sym.querySelector('path'), box = use.getBBox(), cs = getComputedStyle(svg);
    const lh = parseFloat(getComputedStyle(sp).lineHeight) || parseFloat(getComputedStyle(sp).fontSize) * 1.4;
    return { order, prev: b.previousElementSibling && b.previousElementSibling.dataset.go, text: sp.textContent, icon: use.getAttribute('href'),
      pathLen: pth ? Math.round(pth.getTotalLength()) : 0, svg: { w: Math.round(vr.width), h: Math.round(vr.height), boxW: Math.round(box.width), boxH: Math.round(box.height), stroke: cs.stroke, sw: cs.strokeWidth },
      btn: { w: Math.round(br.width), scrollW: b.scrollWidth, clientW: b.clientWidth }, label: { w: Math.round(sr.width), h: Math.round(sr.height), lines: Math.round(sr.height / lh), inside: sr.left >= br.left - 0.5 && sr.right <= br.right + 0.5 } };
  })()`);
  check('a', names === MENU && rail.order[0] === 'pipeline' && rail.order[1] === 'adapt' && rail.prev === 'pipeline', '左边菜单：流水线下面紧挨着「小说改编」', `菜单：${names}；左边一条的顺序：${rail.order.join('、')}`);
  const iconOk = rail.icon === '#i-book' && rail.pathLen > 20 && rail.svg.w >= 16 && rail.svg.h >= 16 && rail.svg.boxW > 8 && rail.svg.boxH > 8 && rail.svg.stroke !== 'none';
  const textOk = rail.text === '小说改编' && rail.label.lines === 1 && rail.label.inside && rail.btn.scrollW <= rail.btn.clientW;
  check('a', iconOk && textOk, '「小说改编」：图标画得出来（书的图形），四个字一行、没挤出按钮', JSON.stringify({ icon: rail.icon, pathLen: rail.pathLen, svg: rail.svg, btn: rail.btn, label: rail.label }));
  await F.shot('a_外框_菜单.png');
  winShot('a_窗口_登录后');
  const tree = procs([APP.pid]);
  const servers = tree.filter(isServer), adapts = tree.filter(isAdapt);
  for (const p of servers) PIDS.server.push(p.pid);
  check('a', servers.length === 1 && adapts.length === 0 && !fs.existsSync(LOCK), '点之前：本机服务开着，下面还没有改编的子进程（懒启动）',
    `本机服务 ${brief(servers) || '没有'}；改编子进程 ${adapts.length} 个；数据文件夹里${fs.existsSync(LOCK) ? '已经有' : '没有'} .lock`);
  return servers[0];
}

async function stageB(server) {
  const t0 = Date.now();
  await F.click('#rail button[data-go="adapt"]');
  const at = await until(() => findPage(ADAPT), 15000, 100);
  if (!check('b', !!at, '点「小说改编」：开出了那一页', at ? safeDecode(at.url) : '15 秒没开出来')) throw new Error('停');
  A = P(at);
  await A.eval(PIN_MOCK).catch(() => {});
  await A.eval('location.reload()').catch(() => {});   // 记号要页面开的时候才认
  await sleep(200);
  // 页面一开就盯着：等候页冒没冒过头、书架什么时候画出来
  let waitingSeen = 0, shelfAt = 0;
  for (const tEnd = Date.now() + 30000; Date.now() < tEnd;) {
    const st = await A.eval(`({ waiting: ${WAITING}, shelf: !!document.querySelector('.dropzone, .book__title') && !document.querySelector('.shelf-grid[aria-busy]') })`).catch(() => null);
    if (st && st.waiting && !waitingSeen) waitingSeen = Date.now() - t0;
    if (st && st.shelf && !st.waiting) { shelfAt = Date.now() - t0; break; }
    await sleep(100);
  }
  await A.eval(HOOK);
  check('b', !!shelfAt, '书架画出来了，没有卡在等候页', `${shelfAt ? shelfAt + ' 毫秒画出书架' : '30 秒没画出来'}；等候页${waitingSeen ? `在第 ${waitingSeen} 毫秒冒过一下` : '没出现过'}`);
  await A.shot('b_书架_空的.png');
  const kids = await until(() => { const l = procs([server.pid]).filter((p) => isAdapt(p) && p.ppid === server.pid); return l.length ? l : null; }, 15000, 500) || [];
  for (const p of kids) PIDS.adapt.push(p.pid);
  let lock = null; try { lock = JSON.parse(fs.readFileSync(LOCK, 'utf8')); } catch { /* 没有 */ }
  check('b', kids.length === 1 && lock && lock.pid === kids[0].pid, '点开后：本机服务下面有且只有一个改编的子进程（就是数据文件夹 .lock 里的那个）',
    `子进程 ${brief(kids) || '没有'}；.lock 里 pid ${lock ? lock.pid + '，端口 ' + lock.port : '读不到'}`);
  // 灌演示书（本机服务开好、子进程起来以后），回书架
  const seeded = await seedDemo();
  ctx.pid = seeded.pid;
  const proj = await api('GET', `/projects/${ctx.pid}`).catch(() => null);
  ctx.title = (proj && (proj.title || (proj.project && proj.project.title))) || '';
  await A.click('#brand');
  const book = await A.waitFor(`(() => { const b = [...document.querySelectorAll('.book__title')].map((e) => e.textContent); return b.length ? b : null; })()`, 15000);
  check('b', !!book && (!ctx.title || book.includes(ctx.title)), '书架上有演示书', `书架：${book ? book.join('、') : '没有书'}；演示书 ${ctx.pid}「${ctx.title}」，${seeded.episodes.length} 集大纲`);
  await A.shot('b_书架_演示书.png');
  winShot('b_窗口_小说改编');
  // 摆在哪：主进程量各页的位置，页面量自己多大
  const s = await frameState();
  const lay = await mainEval(LAYOUT);
  const v = lay && lay.views.find((x) => ADAPT(x.url));
  const others = lay ? lay.views.filter((x) => !ADAPT(x.url)) : [];
  const size = await A.eval('({ w: innerWidth, h: innerHeight })');
  const want = lay && { x: s.rail, y: s.bar, width: lay.whole.width - s.rail, height: lay.whole.height - s.bar };
  const placed = !!v && JSON.stringify(v.b) === JSON.stringify(want) && v.vis !== false && others.every((x) => x.vis === false) && size.w === want.width && size.h === want.height;
  check('b', placed && s.current === 'adapt', '页面开在顶栏下面、菜单右边（别的页藏着），菜单上「小说改编」亮着',
    `窗口里面 ${lay && lay.whole.width}×${lay && lay.whole.height}；这一页 ${JSON.stringify(v && v.b)}，该是 ${JSON.stringify(want)}；页面量自己 ${size.w}×${size.h}；别的页 ${others.map((x) => (x.vis ? '露着 ' : '藏着 ') + x.url.split('/').pop()).join('、')}；顶栏标题「${s.title}」`);
  // 皮肤.css 是 公用/样式.css 里 @import 进来的：连 @import 的一起列
  const info = await A.eval(`({ desk: typeof window.desk, node: typeof require, sheets: [...document.styleSheets].flatMap((s) => { let r = []; try { r = [...s.cssRules].filter((x) => x.styleSheet).map((x) => x.styleSheet); } catch { /* 读不了 */ } return [s, ...r]; }).map((x) => decodeURIComponent(x.href || 'inline').split('/').slice(-2).join('/')) })`);
  check('b', info.desk === 'object' && info.node === 'undefined' && info.sheets.some((x) => x.endsWith('皮肤.css')), '页面拿得到 window.desk、拿不到 Node，接上了软件的皮肤样式', JSON.stringify(info));
  const errs = realErrors(pageEvents(ADAPT, t0));
  const shell = logLines().filter((l) => /\[页面\]/.test(l) && /改编工作台|\/api\/adapt/.test(safeDecode(l)));
  check('b', !errs.length && !shell.length, '控制台没有报错、没有失败的请求（从点开那一下算起）', errs.length || shell.length ? evText(errs) + '\n' + shell.slice(0, 5).join('\n') : `记了 ${pageEvents(ADAPT, t0).length} 条，页面主动掐掉的不算`);
}

async function stageC() {
  await A.eval(`window.__dtMarkC = 1`);
  for (const skin of SKINS) {
    await F.click('#set');
    await until(async () => (await frameState()).setOpen, 5000);
    await F.click(`#set-page [data-do="skin"][data-arg="${skin}"]`);
    const want = skin === SKINS[0] ? '' : skin;
    const got = await A.waitFor(`(document.documentElement.dataset.skin || '') === ${JSON.stringify(want)}`, 6000);
    await sleep(600);
    const st = await A.eval(`({ paper: !!document.getElementById('desk-paper'), bg: getComputedStyle(document.body).backgroundColor, ink: getComputedStyle(document.body).color, mark: window.__dtMarkC === 1, w: innerWidth })`);
    const fs0 = await frameState();
    check('c', !!got && st.paper === (skin === '校样台') && st.mark && fs0.skin === skin, `设置里点「${skin}」：开着的这一页当场跟着换，没重开`,
      `页面底色 ${st.bg}、字 ${st.ink}${st.paper ? '，纸面标上了' : ''}；设置开着时页面宽 ${st.w}；外框记的皮肤「${fs0.skin}」`);
    winShot(`c_${skin}_设置开着`);
    await F.click('#set');
    await until(async () => !(await frameState()).setOpen, 5000);
    const views = [['shelf', '书架'], ['source', '原著'], ['plan', '分集'], ['script', '剧本（卡片版）'], ['export', '导出']];
    for (const [view, name] of views) {
      const ok = await gotoView(A, view, view === 'script' ? 'e001' : undefined).catch((e) => { note('c', `${skin} · ${name}：${e.message}`); return null; });
      const a = await audit(A);
      check('c', !!ok && a.n > 15 && !a.low.length, `${skin} · ${name}：画出来了，字都看得清（${a.n} 处字）`, a.low.join('\n'));
      await A.shot(`c_${skin}_${name}.png`);
      if (view === 'export') {
        const look = await A.eval(DOC_LOOK);
        const d = await audit(A, AUDIT_DOC);
        const white = look && look.bg === 'rgb(255, 255, 255)' && look.scheme === 'light' && lumOf(look.ink) < 0.05;
        check('c', white && look.chars > 40, `${skin} · 导出预览那张纸：白纸黑字（不跟皮肤变）`, JSON.stringify(look));
        check('c', d.n > 5 && !d.low.length, `${skin} · 导出预览纸上的小字（时长、「讲」、「— 第 N 集完 —」这些）也看得清（${d.n} 处字）`, d.low.join('\n'));
      }
    }
    // 页面自己的三样：设置、快捷键、任务抽屉
    for (const [btn, sel, name] of [['#settingsBtn', '.dlg', '设置框'], ['#helpBtn', '.dlg', '快捷键'], ['#jobpill', '.drawer', '任务抽屉']]) {
      await A.click(btn);
      const open = await A.waitFor(`!!document.querySelector('${sel}')`, 5000);
      const a = await audit(A);
      check('c', !!open && !a.low.length, `${skin} · 页面里的「${name}」：开得出来，字都看得清`, a.low.join('\n'));
      if (skin === '墨夜' || skin === '校样台') await A.shot(`c_${skin}_${name}.png`);
      await A.key('Escape');
      await A.waitFor(`!document.querySelector('${sel}')`, 4000);
    }
  }
  await F.click('#set');
  await until(async () => (await frameState()).setOpen, 5000);
  await F.click('#set-page [data-do="skin"][data-arg="宣纸"]');
  await A.waitFor(`!document.documentElement.dataset.skin`, 5000);
  await F.click('#set');
  await until(async () => !(await frameState()).setOpen, 5000);
}

async function stageD() {
  await gotoView(A, 'script', 'e003');
  const canWrite = await A.waitFor(`!!document.querySelector('[data-act=write-this]')`, 8000);
  if (!check('d', !!canWrite, '第 3 集还没写：剧本页上有「让 AI 写这一集」')) return;
  await A.click('[data-act=write-this]');
  await A.waitFor(`!!document.querySelector('.dlg .pick-list input[aria-label="第 4 集"]')`, 8000);
  // 勾上第 4 集（点那一行；点之前看一眼，免得把本来勾着的点掉）
  const box4 = `document.querySelector('.dlg .pick-list input[aria-label="第 4 集"]').checked`;
  if (!(await A.eval(box4))) await A.click('.dlg .pick-list__row', { text: '第 4 集' });
  await A.waitFor(box4, 3000);
  const n = await A.eval(`document.querySelectorAll('.dlg .pick-list input[type=checkbox]:checked').length`);
  const btn = await A.click('.dlg .acts button.zhu', { text: '写 2 集' });
  const tStart = Date.now();
  // 12-14 起字是一轮做完一下子出来的（没有流式的字了）：剧本页摆「AI 正在写」那张卡，后台这一轮交给假通道（一轮 30 秒）
  const writing = await A.waitFor(`!!document.querySelector('.sc-streamcard .sc-stream')`, 20000);
  const job = await until(async () => (await api('GET', `/projects/${ctx.pid}/jobs`)).jobs.find((j) => j.type === 'write' && j.state === 'running' && j.round && ['排队', '在做'].includes(j.round.状态)), 10000, 300);
  if (!check('d', !!writing && !!job && n === 2 && job.ai && job.ai.渠道 === 'mock', '勾第 3、4 集，点「写 2 集」：剧本页摆出「AI 正在写」，后台任务在跑，这一轮交给了假通道',
    `勾了 ${n} 集，点的是「${btn.text}」；${job ? `任务 ${job.id} ${job.state}「${job.progress && job.progress.note}」，交给 ${job.ai && job.ai.渠道}，这一轮${job.round.状态}` : '后台没有在跑的写剧本任务'}`)) return;
  await A.shot('d_开始写.png');
  // 页面上记：藏着的时候收到了几回推送（ping、任务）
  await A.eval(`(() => { const b = window.__wb.ctx.bus; window.__dtSeen = { ping: 0, job: 0 }; for (const k of ['ping', 'job']) b.on(k, () => { window.__dtSeen[k]++; }); window.__dtMarkD = 1; return true; })()`);
  await F.click('#rail button[data-go="pipeline"]');
  const left = await until(async () => (await frameState()).current === 'pipeline', 5000);
  const tAway = Date.now();
  await sleep(1500);
  winShot('d_窗口_切到流水线');
  const timeline = [];
  while (Date.now() - tAway < AWAY_MS) {
    const j = (await api('GET', `/projects/${ctx.pid}/jobs`).catch(() => ({ jobs: [] }))).jobs.find((x) => x.id === job.id);
    if (j) timeline.push(`${Math.round((Date.now() - tAway) / 1000)}s ${j.state} ${(j.progress && j.progress.note) || ''}`);
    await sleep(2000);
  }
  const vis = await A.eval('document.visibilityState').catch(() => '?');
  await F.click('#rail button[data-go="adapt"]');
  const tBack = Date.now();
  await until(async () => (await frameState()).current === 'adapt', 5000);
  const atBack = (await api('GET', `/projects/${ctx.pid}/jobs`)).jobs.find((x) => x.id === job.id);
  // 切回来：推送连着、小药丸和后台说的一样、第 3 集和后台存的一样（写完了就是正式的条，没写完是流出来的字）
  const linked = await A.waitFor(`window.__wb.ctx.bus.connected`, 10000);
  let last = null;
  const agree = await until(async () => {
    const [jobs, page] = await Promise.all([api('GET', `/projects/${ctx.pid}/jobs`), A.eval(`({ pill: ${PILL}, beats: document.querySelectorAll('.sc-beat').length, stream: !!document.querySelector('.sc-stream'), hash: location.hash, mark: window.__dtMarkD === 1, seen: window.__dtSeen })`)]);
    const j = jobs.jobs.find((x) => x.id === job.id);
    const s3 = await api('GET', `/projects/${ctx.pid}/scripts/e003`).catch(() => null);
    const done3 = !!(s3 && s3.aiRef && s3.aiRef.jobId === job.id);
    last = { 后台: `${j.state}「${(j.progress && j.progress.note) || ''}」${j.progress ? ` ${j.progress.done}/${j.progress.total}` : ''}`, 该写: expectPill(jobs.jobs), 页面: page.pill, 第3集后台条数: done3 ? beatsOf(s3) : '还没写完', 第3集页面条数: page.beats, 流式框: page.stream, 没重开: page.mark, 藏着时收到: page.seen };
    const pillOk = page.pill === expectPill(jobs.jobs);
    const e3Ok = done3 ? page.beats === beatsOf(s3) && !page.stream : page.stream;
    return pillOk && e3Ok && page.mark ? last : null;
  }, 6000, 300);
  const away = Math.round((tBack - tAway) / 1000);
  const events = pageEvents(ADAPT, tAway, tBack);
  check('d', !!left && !!linked && !!agree, `任务跑着时切到流水线、待了 ${away} 秒再切回来：页面没重开，推送连着，进度和结果和后台对得上`,
    `藏着时页面 visibility=${vis}；${JSON.stringify(agree || last)}\n后台任务：${timeline.join('；')}` + (realErrors(events).length ? '\n藏着时的报错：' + evText(realErrors(events)) : ''));
  // 一轮 30 秒里任务本身可能一回都不动：藏着时收到 ping 或任务推送都算推送照样到
  check('d', !!agree && (agree.藏着时收到.ping >= 1 || agree.藏着时收到.job >= 1), '藏着的时候推送照样到（ping 或任务进度收到了）', JSON.stringify(agree && agree.藏着时收到));
  await A.shot('d_切回来.png');
  // 等写完：小药丸回「AI 空闲」，第 3、4 集都和后台一样
  const done = await until(async () => { const j = (await api('GET', `/projects/${ctx.pid}/jobs`)).jobs.find((x) => x.id === job.id); return j && ['done', 'error', 'canceled'].includes(j.state) ? j : null; }, 120000, 1000);
  const pillEnd = await A.waitFor(`${PILL} === 'AI 空闲' ? ${PILL} : null`, 8000);
  const s3 = await api('GET', `/projects/${ctx.pid}/scripts/e003`).catch(() => null);
  const s4 = await api('GET', `/projects/${ctx.pid}/scripts/e004`).catch(() => null);
  const b3 = await A.waitFor(`document.querySelectorAll('.sc-beat').length === ${beatsOf(s3)} && !document.querySelector('.sc-stream')`, 8000);
  await gotoView(A, 'script', 'e004');
  const b4 = await A.waitFor(`document.querySelectorAll('.sc-beat').length === ${beatsOf(s4)} ? ${beatsOf(s4)} : null`, 10000);
  check('d', done && done.state === 'done' && !!pillEnd && !!b3 && !!b4, `写完（共 ${Math.round((Date.now() - tStart) / 1000)} 秒）：小药丸回到「AI 空闲」，第 3、4 集页面上的条和后台存的一样`,
    `任务 ${done ? done.state : '没等到'}「${done && done.progress && done.progress.note}」；第 3 集 ${beatsOf(s3)} 条、第 4 集 ${beatsOf(s4)} 条`);
  // 回来的时候任务还在跑：之后的进度也是推过来的（推送接着用，不是回来时拉一回就完了）
  const seenEnd = await A.eval('window.__dtSeen');
  const seenBack = (agree || last || {}).藏着时收到 || {};
  check('d', atBack && atBack.state === 'running' && seenEnd.job > (seenBack.job || 0), '切回来时任务还在跑，后面的进度照样推到页面上',
    `回来那一下后台：${atBack ? `${atBack.state}「${(atBack.progress && atBack.progress.note) || ''}」` : '找不到任务'}；页面收到的任务推送：回来时 ${seenBack.job ?? '?'} 回，写完时 ${seenEnd.job} 回`);
  await A.shot('d_写完_第4集.png');
  await A.click('#jobpill');
  await A.waitFor(`!!document.querySelector('.drawer')`, 5000);
  const drawer = await A.eval(`document.querySelector('.drawer')?.innerText.replace(/\\s+/g, ' ').slice(0, 160)`);
  note('d', '任务抽屉：' + drawer);
  await A.shot('d_任务抽屉.png');
  await A.key('Escape');
  const tr = procs([APP.pid]);
  const eng = tr.filter(isEngine);
  check('d', !eng.length, '写的时候没有叫 claude（每一轮交给本机服务的假通道，没有单独的引擎进程）', eng.length ? brief(eng) : `外框这一棵里 ${tr.length} 个进程，没有 claude`);
}

// 页面点「打开文件夹」时本机服务回的话记进 window.__dtOpen（WB_NO_EXPLORER=1：只回文件夹在哪，不真开资源管理器）；看完把 fetch 换回去
const OPEN_HOOK = `(() => {
  if (window.__dtOpen) return 'had';
  window.__dtOpen = [];
  const f0 = window.fetch;
  window.__dtFetch0 = f0;
  window.fetch = async (...a) => {
    const r = await f0(...a);
    if (/\\/open-folder$/.test(String(a[0]))) r.clone().json().then((d) => window.__dtOpen.push({ status: r.status, ...d }), () => window.__dtOpen.push({ status: r.status }));
    return r;
  };
  return 'new';
})()`;
const OPEN_UNHOOK = `(() => { if (window.__dtFetch0) window.fetch = window.__dtFetch0; delete window.__dtFetch0; delete window.__dtOpen; return true; })()`;
// 页面上现在的提示条：[{ text（说的话）, acts（按钮） }]；左栏结果区「导好了」那一块：{ text, btn（主按钮的字） }
const LIVE_TOASTS = `[...document.querySelectorAll('.toast')].map((t) => ({ text: (t.querySelector('span') || t).innerText.trim(), acts: [...t.querySelectorAll('.toast-act')].map((b) => b.innerText.trim()) }))`;
const LEFT_DONE = `(() => { const n = [...document.querySelectorAll('.col--left .note')].find((x) => x.innerText.trim().startsWith('导好了'));
  if (!n) return null; const b = n.querySelector('button.btn--primary'); return { text: n.firstElementChild.innerText.trim(), btn: b ? b.innerText.trim() : '' }; })()`;
const samePath = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
// 点一个「打开文件夹」，等本机服务回话 → { status, ok, dir, opened, error? }；点不着、等不到回 null
async function clickOpen(sel, o) {
  const n = await A.eval('window.__dtOpen.length');
  if (!(await A.click(sel, { ...o, timeout: 4000 }).then(() => true, () => false))) return null;
  return A.waitFor(`window.__dtOpen.length > ${n} ? window.__dtOpen[${n}] : null`, 6000);
}

async function stageE() {
  await gotoView(A, 'export');
  const dl = await mainEval(`return E.app.getPath('downloads');`);
  // 盯着 will-download：导出不下载，一次都不该有。真有了（改坏了）拦下来存进场地：不弹「另存为」，也不落进店主的「下载」
  await mainEval(`
    const path = need('path');
    global.__dt = { items: [] };
    global.__dtDl = (e, item) => {
      global.__dt.items.push({ name: item.getFilename(), url: item.getURL().slice(0, 40), total: item.getTotalBytes() });
      item.setSavePath(path.join(${JSON.stringify(SAVE_DIR)}, item.getFilename()));
    };
    E.session.defaultSession.prependListener('will-download', global.__dtDl);
    return true;`);
  await A.eval(OPEN_HOOK);
  // 盯着系统框（「另存为」这类）：点「导出」前后十来秒里冒出来就截一张、关掉（框不点就一直开着，盯晚一点也看得见）
  const watching = watchDialog(APP.pid, { waitMs: 10000, holdMs: 800, shot: path.join(SHOTS, 'e_不该弹的框.png') });
  const tClick = Date.now();
  const label = await A.click('.btn--primary.btn--lg');
  const shown = await A.waitFor(`(${LIVE_TOASTS}).find((t) => t.text.startsWith('导好了')) || null`, 15000);
  const tShown = Date.now();
  await A.shot('e_导出_导好了.png');
  const dlg = await watching;
  await giveBack();
  if (/^seen/.test(dlg)) SHOT_LIST.push('e_不该弹的框.png');
  const items = await mainEval('return global.__dt.items;');
  const modalUp = await A.eval(`!!document.querySelector('.dlg, .overlay')`);
  check('e', !items.length && dlg === 'none' && !modalUp, `点「${label.text}」：不下载、不弹框（will-download 一次都没有，没冒出「另存为」这类系统框，页面上也没弹框）`,
    `will-download ${items.length} 次${items.length ? '：' + short(items) : ''}；系统框：${dlg === 'none' ? '没有' : dlg}；页面上的框：${modalUp ? '有' : '没有'}`);
  // 导出文件夹（场地里那一份）里的文件
  const proj = await api('GET', `/projects/${ctx.pid}`).catch(() => null);
  const le = proj && (proj.project || proj).lastExport;
  const files = (le && le.files) || [];
  const name = files[0] || '';
  const exportDir = path.join(ADAPT_DATA, ctx.pid, '导出');
  const abs = name ? path.join(exportDir, ...name.split('/')) : '';
  let head = '', size = 0, zipOk = false;
  if (abs && fs.existsSync(abs)) { const b = fs.readFileSync(abs); size = b.length; head = b.subarray(0, 2).toString('latin1'); zipOk = b.includes(Buffer.from('word/document.xml')); }
  check('e', files.length === 1 && /\.docx$/i.test(name) && head === 'PK' && size > 0 && zipOk, `导出文件夹里有这个文件：${name || '（没有）'}（PK 开头、${size} 字节，里面有 word/document.xml）`,
    `${exportDir}；后台记的这回导出：${short(le)}`);
  // 提示条和左栏说的话：只给文件名，不给路径
  const want = `导好了：${path.basename(name)}，在导出文件夹里。`;
  const left = await A.eval(LEFT_DONE);
  check('e', !!shown && shown.text === want && shown.acts.join('、') === '打开文件夹' && !!left && left.text === want && left.btn === '打开文件夹',
    `提示条和左栏都说「${want}」，带「打开文件夹」`, `提示条：${shown ? `「${shown.text}」，按钮 ${shown.acts.join('、')}` : '没等到'}；左栏：${left ? `「${left.text}」，主按钮「${left.btn}」` : '没有'}`);
  // 提示条停几秒自己走（不一直挡着右边的预览）；左栏那句话和「打开文件夹」一直摆着
  await sleep(Math.max(0, 9500 - (Date.now() - tShown)));
  const still = (await A.eval(LIVE_TOASTS)).some((t) => t.text === want);
  const leftNow = await A.eval(LEFT_DONE);
  check('e', !still && !!leftNow && leftNow.text === want, '提示条停几秒自己走（不一直挡着预览），左栏那句话和「打开文件夹」还在',
    `${Math.round((Date.now() - tShown) / 100) / 10} 秒后提示条${still ? '还在' : '没了'}；左栏：${leftNow ? `「${leftNow.text}」` : '没有'}`);
  // 左栏的「打开文件夹」（提示条上那个调的是同一个接口，单元测试、浏览器联调里点过；这时提示条已经走了）
  const t2 = await A.eval(TOASTS).then((x) => x.length);
  const got2 = await clickOpen('.col--left .note button.btn--primary', { text: '打开文件夹' });
  await sleep(600);
  const said2 = (await A.eval(TOASTS)).slice(t2);
  const okOpen = (g) => !!g && g.status === 200 && samePath(g.dir, exportDir);
  check('e', okOpen(got2) && !said2.some((x) => /没能打开/.test(x)), '左栏的「打开文件夹」点得动，开的是这本书的导出文件夹（试验里不真开资源管理器）',
    `左栏那个：${short(got2)}；导出文件夹 ${exportDir}；${said2.length ? '新提示条：' + said2.join(' | ') : '没有新的提示条'}`);
  const last = await A.eval(`document.querySelector('.col--left')?.innerText.match(/上次导出[^\\n]*/)?.[0] || ''`);
  note('e', '左栏「上次导出」：' + last);
  // 导出文件夹被人删了（这里是挪到场地里别处）再点左栏的「打开文件夹」：页面说文件不在了，后台不再建一个空的
  const away = path.join(SITE, '挪走的导出文件夹');
  let gone = null;
  try {
    fs.renameSync(exportDir, away);
    const t3 = await A.eval(TOASTS).then((x) => x.length);
    const got3 = await clickOpen('.col--left .note button.btn--primary', { text: '打开文件夹' });
    await sleep(800);
    gone = { got: got3, said: (await A.eval(TOASTS)).slice(t3), remade: fs.existsSync(exportDir) ? fs.readdirSync(exportDir).length : -1 };
  } catch (e) { gone = { err: e.message }; } finally {
    try { if (fs.existsSync(exportDir) && !fs.readdirSync(exportDir).length) fs.rmdirSync(exportDir); } catch { /* 留着 */ }   // 万一又建了个空的（不该有）
    try { if (fs.existsSync(away) && !fs.existsSync(exportDir)) fs.renameSync(away, exportDir); } catch { /* 留着 */ }
  }
  const RAW = /Error|ENOENT|EPERM|errno|undefined|null|\[object|\bat \S+ \(/i;
  const GONE = '导出的文件不在了，可能被删了或挪走了。再点一次「导出」就有了。';
  check('e', !!gone && !gone.err && !!gone.got && gone.got.status === 404 && gone.said.some((x) => x.startsWith(GONE)) && gone.remade === -1 && !gone.said.some((x) => RAW.test(x)),
    `导出文件夹被人删了再点「打开文件夹」：页面说「${GONE}」，不说怪话，也不建一个空文件夹`,
    !gone || gone.err ? '没试成：' + (gone && gone.err) : `本机服务回：${short(gone.got)}；页面${gone.said.length ? '说：' + gone.said.join(' | ') : '没出声'}；导出文件夹${gone.remade === 0 ? '被后台重建成空的' : gone.remade > 0 ? '里又有东西了' : '没重建'}`);
  await mainEval(`E.session.defaultSession.removeListener('will-download', global.__dtDl); return true;`);
  await A.eval(OPEN_UNHOOK).catch(() => {});
  // 店主的「下载」里没有新文件：只按这回导出的文件名查（原名、(1)(2)(3)、.crdownload），点「导出」以后才有的才算，别的不看
  const all = await mainEval('return global.__dt.items;');
  const names = [...new Set([...files.map((f) => path.basename(f)), ...all.map((x) => x.name)])];
  const hits = [];
  const old = [];
  for (const nm of names) {
    const ext = path.extname(nm), base = nm.slice(0, nm.length - ext.length);
    for (const cand of [nm, ...[1, 2, 3].map((i) => `${base} (${i})${ext}`), nm + '.crdownload']) {
      let st = null;
      try { st = fs.statSync(path.join(dl, cand)); } catch { /* 没有 */ }
      if (st) (Math.max(st.mtimeMs, st.birthtimeMs) >= tClick - 2000 ? hits : old).push(cand);
    }
  }
  const caught = fs.readdirSync(SAVE_DIR);
  check('e', !hits.length && !caught.length && !all.length, '店主真的「下载」文件夹里没有新文件（按这回导出的文件名查，别的不看）',
    `查的是 ${dl} 里叫 ${names.join('、')} 的：${hits.length ? '新出现 ' + hits.join('、') : '没有新的'}${old.length ? `（早就有的同名文件 ${old.length} 个，不算）` : ''}；整个这一步 will-download ${all.length} 次；场地里接下载的文件夹 ${caught.length} 个文件`);
}

// i 送进流水线（12-14）：导出页点「送进流水线」→ 弹窗（场地里没有项目：默认「＋ 新建项目…」，名称是书名）→「送过去」→ 结果框里有「去流水线看」
//   （外框给了 desk.openFlow 才有）→ 点了：外框把「流水线」摆到前面，开的是这个项目的总览，送来的段标着「改编 · 第N集」
async function stageI() {
  await gotoView(A, 'export');
  await A.click('.pipe-block button');
  const rows = await A.waitFor(`(() => { const r = [...document.querySelectorAll('.dlg .pl-row')]; return r.length && !document.querySelector('.dlg .pl-list.is-loading') ? r.map((x) => x.innerText.replace(/\\s+/g, ' ').trim()) : null; })()`, 15000);
  const form = await A.eval(`(() => { const d = document.querySelector('.dlg'); if (!d) return null; const s = d.querySelector('select'), n = d.querySelector('input[type=text]'); return { pick: s ? s.options[s.selectedIndex].text : '', name: n && !n.closest('[hidden]') ? n.value : null }; })()`);
  await A.shot('i_送进流水线_弹窗.png');
  if (!check('i', !!rows && rows.some((r) => r.includes('新建')) && !!form && form.name === ctx.title, `导出页点「送进流水线」：弹窗默认新建项目「${ctx.title}」，清单里有要新建的段`,
    `选的：${form && form.pick}，名称：${form && form.name}；清单：${(rows || []).join(' | ')}`)) return;
  await A.click('.dlg button.zhu', { text: '送过去' });
  const done = await A.waitFor(`(() => { const d = document.querySelector('.dlg .pl-done'); return d ? { text: d.innerText.replace(/\\s+/g, ' ').trim(), btns: [...document.querySelectorAll('.dlg button')].map((b) => b.innerText.trim()).filter(Boolean) } : null; })()`, 20000);
  await A.shot('i_送进流水线_送好了.png');
  if (!check('i', !!done && /^送好了：新建 \d+ 段/.test(done.text) && done.btns.includes('去流水线看'), '点「送过去」：送好了，结果框里有「去流水线看」', short(done))) return;
  await A.click('.dlg button', { text: '去流水线看' });
  const want = '/通用工具/流水线/总览.html?p=' + ctx.title;
  const there = await until(async () => { const t = findPage((u) => u.includes(want)); return t && (await frameState()).current === 'pipeline' ? t : null; }, 10000);
  if (!check('i', !!there, '点「去流水线看」：外框把「流水线」摆到前面，开的是这个项目的总览',
    `外框现在摆着：${(await frameState()).current}；${short(await mainEval(LAYOUT).then((l) => l && l.views.map((v) => v.url.split('/通用工具/')[1] || v.url)))}`)) { await F.click('#rail button[data-go="adapt"]'); return; }
  const Fl = P(there);
  const tags = await Fl.waitFor(`(() => { const r = [...document.querySelectorAll('.wf-row:not(.head) .nm')]; return r.length ? r.map((b) => b.innerText.replace(/\\s+/g, ' ').trim()) : null; })()`, 15000);
  await Fl.shot('i_流水线_送来的段.png');
  winShot('i_窗口_去流水线看');
  check('i', !!tags && tags.some((t) => t.includes('改编 · 第1集')), '流水线总览里有送来的段，标着「改编 · 第N集」', (tags || []).join(' | '));
  await F.click('#rail button[data-go="adapt"]');
  await until(async () => (await frameState()).current === 'adapt', 5000);
}

const TYPED_BEFORE = '杀服务之前打的甲';
const TYPED_DURING = '停着时打的乙';
async function stageF() {
  await gotoView(A, 'script', 'e002');
  await A.click('.sc-beat .ln__t', { nth: 1 });
  const bid = await A.waitFor(`document.activeElement && document.activeElement.classList.contains('sc-edit') && document.activeElement.closest('.sc-beat')?.dataset.bid`, 5000);
  if (!check('f', !!bid, '第 2 集：点一条的字，进了打字框')) return;
  await A.key('End', { ctrl: true });
  await A.type(TYPED_BEFORE);
  const tree = procs([APP.pid]);
  const server = tree.find(isServer);
  const child = tree.find((p) => isAdapt(p) && server && p.ppid === server.pid);
  if (!check('f', !!server && server.ours && !!child, '杀之前：本机服务和它下面的改编子进程都在', `本机服务 ${server ? server.pid : '没有'}；子进程 ${child ? child.pid : '没有'}`)) return;
  // 顶栏的小牌子（本机服务停了时挂出来）一会儿就收：另起一路勤看着
  const badges = new Set();
  let watchBadge = true;
  const badgeLoop = (async () => { while (watchBadge) { const s = await frameState().catch(() => null); if (s && s.server) badges.add(s.server); await sleep(120); } })();
  const tKill = Date.now();
  process.kill(server.pid);   // 只杀本机服务这一个进程（不连子进程），PID 是外框这一棵里的
  await sleep(300);
  await A.type(TYPED_DURING);
  const childGone = await until(() => !alive(child.pid), 8000, 100);
  const childMs = Date.now() - tKill;
  const newServer = await until(async () => {
    if (!(await ping(PORT))) return null;
    return procs([APP.pid]).find((x) => isServer(x) && x.pid !== server.pid) || null;
  }, 40000, 500);
  if (newServer) PIDS.server.push(newServer.pid);
  const tUp = Date.now();
  await sleep(1000);
  watchBadge = false;
  await badgeLoop;
  const badgeNow = (await frameState().catch(() => ({}))).server || '';
  check('f', !!childGone && !!newServer, '只杀本机服务：改编子进程跟着退了，外框把本机服务重开了',
    `杀的是 ${server.pid}；子进程 ${child.pid} ${childGone ? `${childMs} 毫秒后退了` : '8 秒还没退'}；新的本机服务 ${newServer ? newServer.pid : '没开起来'}（杀后 ${Math.round((tUp - tKill) / 100) / 10} 秒）；` +
    `顶栏小牌子${badges.size ? `挂过「${[...badges].join('」「')}」` : '没看到'}，现在${badgeNow ? `还挂着「${badgeNow}」` : '收了'}`);
  let waitingSeen = false;
  const linked = await until(async () => { const st = await A.eval(`({ c: window.__wb.ctx.bus.connected, w: ${WAITING} })`); if (st.w) waitingSeen = true; return st.c && !st.w; }, 40000, 300);
  const tLinked = Date.now();
  const stillEditing = await A.waitFor(`document.activeElement && document.activeElement.classList.contains('sc-edit')`, 3000);
  if (stillEditing) await A.key('Escape');   // 出打字框：页面这时会存
  // 后台存上没有（存不上时页面每 5 秒再试一回）
  let s2 = null;
  const saved = await until(async () => { s2 = await api('GET', `/projects/${ctx.pid}/scripts/e002`); const t = JSON.stringify(s2.scenes); return t.includes(TYPED_BEFORE) && t.includes(TYPED_DURING); }, 20000, 1000);
  const page = await A.eval(`({ mark: window.__dtMarkD === 1, beat: (document.querySelector('.sc-beat[data-bid="${bid}"]')?.innerText || '').replace(/\\s+/g, ' ').slice(-40), pill: ${PILL} })`);
  const allBeats = s2 ? (s2.scenes || []).flatMap((sc) => sc.beats || []) : [];
  const beatSaved = allBeats.find((b) => b.id === bid) || allBeats.find((b) => String(b.text).includes(TYPED_BEFORE));
  check('f', !!linked && page.mark, '页面没重开，自己接上了（推送连回来）' + (waitingSeen ? '，中间出过等候页、又自己收了' : '，没出等候页'), `本机服务开好后 ${Math.round((tLinked - tUp) / 100) / 10} 秒接上；${stillEditing ? '接上时还在打字框里' : '接上时已经不在打字框里了'}；小药丸「${page.pill}」`);
  check('f', !!saved && page.beat.includes(TYPED_DURING), '杀之前打的字没丢（停着时接着打的也存上了），页面上也还在',
    `后台这一条结尾：${beatSaved ? String(beatSaved.text).replace(/\s+/g, ' ').slice(-40) : '找不到这一条'}；页面这一条结尾：${page.beat}`);
  const kids = await until(() => { const l = procs([newServer.pid]).filter((p) => isAdapt(p) && p.ppid === newServer.pid); return l.length ? l : null; }, 15000, 500) || [];
  for (const p of kids) PIDS.adapt.push(p.pid);
  check('f', kids.length === 1 && !stillMine([server.pid]).length, '新的本机服务下面有且只有一个改编子进程，旧的本机服务不在了', `新子进程 ${brief(kids) || '没有'}`);
  const errs = realErrors(pageEvents(ADAPT, tLinked + 3000));
  const during = realErrors(pageEvents(ADAPT, tKill, tLinked + 3000));
  check('f', !errs.length, '接上以后没有新的报错', evText(errs) || `停着那几秒的报错（连不上，预期的）${during.length} 条：` + evText(during.slice(0, 3)));
  const toastsDown = (await A.eval(TOASTS)).filter((x) => /连不上|没存上|本机服务/.test(x));
  note('f', '停着时页面的提示条：' + (toastsDown.join(' | ') || '没有'));
  await A.shot('f_接上以后.png');
}

async function stageG() {
  const tree = procs([APP.pid]);
  const mine = { electron: APP.pid, server: tree.filter(isServer).map((p) => p.pid), adapt: tree.filter(isAdapt).map((p) => p.pid), engine: tree.filter(isEngine).map((p) => p.pid), all: tree.filter((p) => p.ours).map((p) => p.pid) };
  let lock = null; try { lock = JSON.parse(fs.readFileSync(LOCK, 'utf8')); } catch { /* 没有 */ }
  const closed = await closeApp('button');
  const allGone = await gone(mine.all, 10000);
  const left = [...stillMine(mine.all), ...mine.engine.filter(alive)];
  const svcUp = await ping(PORT);
  const childUp = lock ? await fetch(`http://127.0.0.1:${lock.port}/api/health`).then(() => true, () => false) : false;
  check('g', closed && allGone && !svcUp && !childUp && !closePrompt, '点顶栏的关：直接关掉（没问「没存的改动」），外框、本机服务、改编子进程都不在了（演示引擎没有单独的进程）',
    `外框 ${mine.electron}，本机服务 ${mine.server.join('、')}，改编子进程 ${mine.adapt.join('、')}，引擎 ${mine.engine.join('、') || '没有'}，外框带出来的另 ${mine.all.length} 个进程；${left.length ? '还在：' + left.join('、') : '都没了'}；端口 ${PORT} ${svcUp ? '还答话' : '不答话了'}；子进程的端口 ${lock ? lock.port : '?'} ${childUp ? '还答话' : '不答话了'}；数据文件夹的 .lock ${fs.existsSync(LOCK) ? '还留着（被硬关的，下回开会认出是旧的）' : '收掉了'}` +
    (closePrompt ? `；关的时候弹了「没存的改动」框（${closePrompt}，替人点了「离开」）` : ''));
  // 再开一次：续上登录，点「小说改编」，书还在
  const env = makeEnv(PORT, `http://127.0.0.1:${fake.address().port}`);
  await launch('第二回', env);
  const how = await stageLogin();
  await F.click('#rail button[data-go="adapt"]');
  const at = await until(() => findPage(ADAPT), 15000, 100);
  A = at ? P(at) : null;
  if (A) await A.eval(PIN_MOCK).catch(() => {});
  const book = A ? await A.waitFor(`(() => { const b = [...document.querySelectorAll('.book__title')].map((e) => e.textContent); return b.length ? b : null; })()`, 30000) : null;
  const s3 = await api('GET', `/projects/${ctx.pid}/scripts/e003`).catch(() => null);
  const s2 = await api('GET', `/projects/${ctx.pid}/scripts/e002`).catch(() => null);
  check('g', !!book && book.includes(ctx.title) && beatsOf(s3) > 2 && JSON.stringify(s2 && s2.scenes).includes(TYPED_BEFORE), '再开一次软件：书还在（写的第 3 集、打的字都在）',
    `${how}；书架：${book ? book.join('、') : '没有'}；第 3 集 ${beatsOf(s3)} 条`);
  if (A) await A.shot('g_再开_书架.png');
  winShot('g_窗口_再开');
  const tree2 = procs([APP.pid]);
  const closed2 = await closeApp('quit');
  const mine2 = tree2.filter((p) => p.ours).map((p) => p.pid);
  const gone2 = await gone(mine2, 10000);
  check('g', closed2 && gone2, '第二回退出也都关干净了', `外框 ${closed2 ? '退了' : '没退'}；外框带出来的 ${mine2.length} 个进程${gone2 ? '都没了' : '还在：' + stillMine(mine2).join('、')}`);
}

function stageH() {
  const lines = logLines();
  const adapt = lines.filter((l) => /\[服务\] (\d{1,2}:\d{2}:\d{2} )?\[改编\]/.test(l));
  check('h', adapt.length > 0, '外框的日志（userData\\logs）里有本机服务转来的「[改编]」行', `${adapt.length} 行，比如：\n` + adapt.slice(0, 4).map((l) => l.slice(0, 160)).join('\n'));
  const pageErr = lines.filter((l) => /\[页面\]/.test(l) && /改编工作台|\/api\/adapt/.test(safeDecode(l)));
  note('h', `日志里小说改编那一页的报错 ${pageErr.length} 行` + (pageErr.length ? '：\n' + pageErr.slice(0, 6).join('\n') : ''));
}

try {
  console.log(`实机试验：场地 ${SITE}`);
  prepareSite();
  fake = await fakeLogin();
  PORT = await pickPort(8870, 8879);
  const env = makeEnv(PORT, `http://127.0.0.1:${fake.address().port}`);
  await launch('第一回', env);
  console.log(`外框 ${APP.pid}，本机服务端口 ${PORT}，调试口 ${APP.cdpPort}，主进程调试口 ${APP.inspPort}`);
  let how;
  try { how = await stageLogin(); } catch (e) { check('a', false, '软件开起来、登录上', e.message); throw Object.assign(e, { fatal: true }); }
  const p = await ping(PORT);
  check('a', !!p && path.resolve(p.abs).toLowerCase() === path.resolve(WORK).toLowerCase(), `软件开起来、${how}，本机服务认的是试验场地`, p ? `${p.abs}，版本 ${p.v}` : '本机服务不答话');
  const server = await stageA();
  for (const [name, fn] of [['b', () => stageB(server)], ['c', stageC], ['d', stageD], ['e', stageE], ['i', stageI], ['f', stageF], ['g', stageG]]) {
    try { await fn(); } catch (e) {
      if (e.message !== '停') check(name, false, '这一步没走完', e.stack ? e.stack.split('\n').slice(0, 3).join('\n') : e.message);
      if (name === 'b' || name === 'g') break;
    }
  }
  stageH();
} catch (e) {
  if (!e.fatal) check('-', false, '出错', e.stack || e.message);
  exitCode = 2;
} finally {
  await cleanup();
  const bad = CHECKS.filter((c) => !c.ok);
  if (!exitCode && bad.length) exitCode = 1;
  fs.mkdirSync(SITE, { recursive: true });
  fs.writeFileSync(path.join(SITE, '结果.json'), JSON.stringify({ at: new Date(T0).toISOString(), ms: Date.now() - T0, port: PORT, pids: PIDS, checks: CHECKS, notes: NOTES, shots: SHOT_LIST }, null, 2));
  for (const d of ['engine', 'wangpan']) fs.rmSync(path.join(SITE, d), { recursive: true, force: true });
  console.log(`\n${CHECKS.length - bad.length} 条对，${bad.length} 条不对（${Math.round((Date.now() - T0) / 1000)} 秒）；截图在 ${SHOTS}，结果在 ${path.join(SITE, '结果.json')}`);
  clearTimeout(watchdog);
  process.exit(exitCode);
}

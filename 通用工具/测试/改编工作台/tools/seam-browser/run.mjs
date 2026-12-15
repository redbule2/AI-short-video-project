// 接缝验收：真浏览器里的「人和 AI 同时动一份东西」（规格 11.1 / 11.2），能重复跑。
// 用法（在软件目录下，就是 通用工具 的上一层）：
//   node 通用工具/测试/改编工作台/tools/seam-browser/run.mjs [--suite=seam|parts|screens|pipeline|all] [--only=rewrite,plan-links]
//        [--port=<本机服务端口，默认 8880–8899 里空着的>] [--chrome=<调试端口，默认 9430–9449 里空着的>]
//        [--shots=K3-shots（放系统临时目录 gzt-tests 下）] [--keep] [--verbose] [--real]
//   --real：不带 WB_DEVSIM，用真任务（server/ai/stages）+ 演示引擎跑同样的戏（I1 联调加的）。
//           服务带 MOCK_CALL_MS=150（每次调用先等一下，节奏像演示任务）和 MOCK_FAIL_MARK=出错（要求里写「出错」就失败）。
//   suite=seam（默认）：并发的几出戏；suite=parts：三个共用零件（键盘、连点、估算挂掉、200 集、截图）；
//   suite=screens：分集剧本一屏三张（screens.mjs：1856×992、1366×768 两个窗口，页头不动、一下一屏、打字不跳）；
//   suite=pipeline：送进流水线（pipeline.mjs：改编页送 → 流水线的总览、剧本、写稿页 → 再送）；suite=all：四样都跑，screens 在 pipeline 前面，pipeline 最后。
// 它会：建临时目录 → 开桌面软件的本机服务（../app-service.mjs；WB_DEVSIM=1，不加速，节奏和界面上看到的一样；后台子进程照带这些环境变量）→
//       灌演示数据（seed-demo，经本机服务，书在 <临时总文件夹>\项目\.改编）→ 起无界面 Chrome（不许下载）打开 /通用工具/改编工作台/index.html 的书架 →
//       在页面里用 createSyncDoc + merge* 接真接口、把 bus 的 changed 接到 sync.remote → 逐出演 scenarios.mjs 里的戏 →
//       打印每一条检查 → 停本机服务（连同后台子进程）、关 Chrome、删临时目录（--keep 时留着）。
// 退出码：全部通过 0，有没过的 1。
import fs from 'node:fs';
import path from 'node:path';
import { TMP_ROOT, sleep, createService, launchChrome, cdpConnect, pickPort, parseOpts, SERVICE_PORTS, CHROME_PORTS } from '../app-service.mjs';
import { SCENARIOS, installSeam } from './scenarios.mjs';
import { PARTS } from './parts.mjs';
import { PIPELINE } from './pipeline.mjs';
import { SCREENS } from './screens.mjs';

const opts = parseOpts();
const ONLY = opts.only ? String(opts.only).split(',') : null;
const SUITE = String(opts.suite || 'seam');
const REAL = !!opts.real;
const SHOTS = opts.shots ? path.resolve(TMP_ROOT, String(opts.shots)) : null;

fs.mkdirSync(TMP_ROOT, { recursive: true });
const TMP = fs.mkdtempSync(path.join(TMP_ROOT, 'seam-browser-'));

// ---------- 本机服务 ----------
const service = createService({
  dir: TMP,
  port: await pickPort(SERVICE_PORTS, opts.port),
  env: REAL ? { MOCK_DELAY_MS: '25', MOCK_CALL_MS: '150', MOCK_FAIL_MARK: '出错' } : { WB_DEVSIM: '1' },
});
const startServer = () => service.start();
const stopServer = () => service.stop();

// ---------- Chrome（CDP，只用 Node 自带的 fetch / WebSocket） ----------
let chrome = null;
// failedRequests：回了 4xx/5xx、或者没发成的请求（pipeline 那一组用：组前组后对一下，多出来的算没过）
const cdp = { send: null, consoleErrors: [], pageErrors: [], failedRequests: [] };
async function startChrome() {
  chrome = await launchChrome({ port: await pickPort(CHROME_PORTS, opts.chrome), profile: path.join(TMP, 'chrome') });
  const urls = new Map();
  const conn = await cdpConnect(chrome.pageWsUrl, (d) => {
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') cdp.consoleErrors.push(d.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
    if (d.method === 'Runtime.exceptionThrown') cdp.pageErrors.push((d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text || '').slice(0, 500));
    if (d.method === 'Network.requestWillBeSent') urls.set(d.params.requestId, d.params.request.method + ' ' + d.params.request.url);
    if (d.method === 'Network.responseReceived' && d.params.response.status >= 400) cdp.failedRequests.push({ url: decodeURI(urls.get(d.params.requestId) || d.params.response.url), status: d.params.response.status });
    if (d.method === 'Network.loadingFailed' && !d.params.canceled) cdp.failedRequests.push({ url: decodeURI(urls.get(d.params.requestId) || ''), error: d.params.errorText });
  });
  cdp.conn = conn;
  cdp.send = conn.send;
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  // 页面「AI 用」在页面加载前钉成 mock（app-service.mjs 开头说的规矩）
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { localStorage.setItem('antou:flow:channel', 'mock'); } catch (e) {}" });
}
async function evalJS(expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('页面里出错：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
async function gotoShelf() {
  await cdp.send('Page.navigate', { url: service.page + '#/' });
  for (let i = 0; i < 100; i++) { try { if ((await evalJS('document.readyState')) === 'complete') break; } catch { /* 换页中 */ } await sleep(100); }
  await sleep(500);
}

// 在页面里跑 fn(S, arg)：S = window.__seam
const page = (fn, arg) => evalJS(`(${fn.toString()})(window.__seam, ${JSON.stringify(arg ?? null)})`);
// 截图（给了 --shots 才存）、按键、点、窗口宽
async function shot(name) {
  if (!SHOTS) return null;
  await sleep(250);
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOTS, { recursive: true });
  const f = path.join(SHOTS, name + '.png');
  fs.writeFileSync(f, Buffer.from(r.data, 'base64'));
  shots.push(f);
  return f;
}
const shots = [];
const KEYS = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, ArrowUp: 38, ArrowDown: 40, ' ': 32 };
async function key(k, { ctrl = false, shift = false, alt = false } = {}) {
  const mods = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
  const vk = KEYS[k] ?? k.toUpperCase().charCodeAt(0);
  const base = { key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods };
  const printable = k.length === 1 && !ctrl && !alt;
  await cdp.send('Input.dispatchKeyEvent', { type: printable || (k === 'Enter' && !mods) ? 'keyDown' : 'rawKeyDown', ...base, ...(printable ? { text: k } : k === 'Enter' && !mods ? { text: '\r' } : {}) });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  await sleep(60);
}
async function click(sel, nth = 0) {
  const r = await evalJS(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!r) throw new Error('找不到 ' + sel);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1, buttons: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 });
  await sleep(120);
}
// 鼠标移到某个元素上（sel = null 时移到左上角空白处）
async function hover(sel) {
  const r = sel ? await evalJS(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`) : { x: 5, y: 300 };
  if (!r) throw new Error('找不到 ' + sel);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y, button: 'none' });
  await sleep(80);
}
async function viewport(w = 1480, hh = 900) {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: hh, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
}
async function typeText(text) { await cdp.send('Input.insertText', { text }); await sleep(60); }
// 在页面坐标 (x, y) 点一下（iframe 里的元素：调用方把框的位置加上）
async function clickAt(x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, buttons: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await sleep(120);
}
// 换一页（同一个本机服务上的任意网址），等它加载完
async function goto(url) {
  await cdp.send('Page.navigate', { url });
  await sleep(150);
  for (let i = 0; i < 100; i++) { try { if ((await evalJS('document.readyState')) === 'complete') break; } catch { /* 换页中 */ } await sleep(100); }
  await sleep(300);
}

// ---------- 跑 ----------
let failed = 0;
const report = [];
try {
  await startServer();
  const seeded = await service.seed();
  await startChrome();
  await gotoShelf();
  await evalJS(`(${installSeam.toString()})(${JSON.stringify(seeded.pid)}).then(() => true)`);
  await evalJS(`window.__seam.real = ${REAL}; true`);
  console.log(REAL ? '对着真任务（server/ai/stages + 演示引擎）跑' : '对着演示任务（WB_DEVSIM=1）跑');
  await viewport();
  const h = { real: REAL, page: (fn, arg) => page(fn, arg && typeof arg === 'object' ? { ...arg, real: REAL } : arg == null ? { real: REAL } : arg), sleep, startServer, stopServer, pid: seeded.pid, base: service.base, shot, key, click, hover, viewport, typeText, evalJS,
    service, cdp, clickAt, goto };   // pipeline 那一组用：总文件夹、接口、换页、出错记录
  // pipeline 放最后：它离开小说改编那一页（window.__seam 没了），自己灌一本书
  // screens 也自己灌一本书、换页走（和 pipeline 一样），放在 pipeline 前面
  const list = SUITE === 'parts' ? PARTS : SUITE === 'screens' ? SCREENS : SUITE === 'pipeline' ? PIPELINE : SUITE === 'all' ? [...SCENARIOS, ...PARTS, ...SCREENS, ...PIPELINE] : SCENARIOS;
  let ranScenario = false;
  for (const sc of list) {
    if (ONLY && !ONLY.includes(sc.name)) continue;
    if (ranScenario && PARTS.includes(sc)) {
      // suite=all：前面几出戏把演示书改过了（整集重写、条换了号）；共用零件那几出要刚灌好的样子（读过 12/17 章、第 2 集有 b_demo203），再灌一本
      ranScenario = false;
      h.pid = (await service.seed()).pid;
      await evalJS(`window.__seam.connect(${JSON.stringify(h.pid)}).then(() => true)`);
    }
    if (SCENARIOS.includes(sc)) ranScenario = true;
    const t0 = Date.now();
    let checks = [];
    try {
      checks = await sc.run(h);
    } catch (e) {
      checks = [{ name: '跑完这一出', ok: false, detail: String(e.message || e).slice(0, 500) }];
    }
    const bad = checks.filter((c) => !c.ok);
    failed += bad.length;
    report.push({ scenario: sc.name, title: sc.title, ms: Date.now() - t0, pass: checks.length - bad.length, fail: bad.length, checks });
    console.log(`${bad.length ? '✗' : '✓'} ${sc.name}（${sc.title}）${checks.length - bad.length}/${checks.length}  ${Date.now() - t0} ms`);
    for (const c of checks) if (!c.ok || opts.verbose) console.log(`    ${c.ok ? '·' : '✗'} ${c.name}${c.detail != null ? '：' + (typeof c.detail === 'string' ? c.detail : JSON.stringify(c.detail)) : ''}`);
  }
  if (cdp.pageErrors.length) { failed++; console.log('页面报错：', cdp.pageErrors); }
  if (cdp.consoleErrors.length) console.log('控制台 error（断网那一出里「同步出错」「连不上」是预期的）：', cdp.consoleErrors.slice(0, 10));
} catch (e) {
  failed++;
  console.log('没跑起来：', e.message || e);
} finally {
  cdp.conn?.close();
  await chrome?.close();
  await stopServer();
  if (opts.keep) fs.writeFileSync(path.join(TMP, 'report.json'), JSON.stringify(report, null, 2));
  await sleep(500);
  if (!opts.keep) { try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Chrome 还占着就算了 */ } }
  else console.log('临时目录留着：', TMP);
}
if (shots.length) console.log('截图：\n' + shots.join('\n'));
console.log(failed ? `有 ${failed} 条没过` : '全部通过');
process.exit(failed ? 1 : 0);

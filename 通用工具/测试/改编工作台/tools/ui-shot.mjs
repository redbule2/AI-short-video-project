// 给界面开发用的「眼睛」：用无界面 Chrome 打开页面，按步骤点一点、打打字，截图，并把页面报错收集出来。
// 不装任何包：只用 Node 自带的 fetch / WebSocket 和本机的 Chrome。Chrome 不许下载（../app-service.mjs 的 launchChrome）。
//
// 用法（在软件目录下，就是 通用工具 的上一层；截图、步骤文件放系统临时目录，别放进软件目录）：
//   自己开本机服务（../app-service.mjs：临时总文件夹、8880–8899 里空着的端口、演示模式，灌好演示数据）：
//     node 通用工具/测试/改编工作台/tools/ui-shot.mjs --views[=<临时目录>/ui-views] [--skin=墨夜]
//         每个视图截一张（书架、原著、档案四个页签、分集、剧本、右栏、导出、任务抽屉、设置、快捷键、后台没开好的等候页），
//         不写目录就放系统临时目录 gzt-tests\ui-views
//     node 通用工具/测试/改编工作台/tools/ui-shot.mjs --serve --url=#/p/{pid}/plan --out=<临时目录>/plan.png [--steps=…]
//   对着已经开着的本机服务：
//     node 通用工具/测试/改编工作台/tools/ui-shot.mjs --url=http://127.0.0.1:<端口>/通用工具/改编工作台/index.html#/ --out=<临时目录>/home.png
//   可选：--steps=<临时目录>/steps.json [--w=1480 --h=900] [--port=<调试端口，默认 9430–9449 里空着的>] [--wait=600]
//   --skin=<皮肤名>：照桌面软件壳子的做法往 <html data-skin> 上写这个名字（桌面版/preload.js）再截；校样台那种纸面要壳子另外标，这里不管。
//   地址、步骤里的 {page}（小说改编那一页）、{base}（本机服务）、{pid}（演示书）、{out}（--views 的目录）开了本机服务时会换成真的。
//
// steps.json 是一个数组，按顺序执行，每一步是下面之一：
//   { "wait": 500 }                                等 500 毫秒
//   { "waitFor": ".ep", "timeout": 5000 }          等到这个选择器出现
//   { "waitText": "还没开好", "timeout": 5000 }    等到页面上有这几个字
//   { "click": ".btn--primary" }                   真鼠标点（元素中心）；可加 "nth": 2 选第 3 个匹配、"button": "right"、"hold": 600 按住 600 毫秒再松开
//   { "hover": ".sc-beat" }                        鼠标移上去
//   { "type": "你好" }                              往当前焦点处打字（等同输入法上屏）
//   { "key": "Enter", "ctrl": true, "shift": false, "alt": false }   按键：Enter Escape Tab Backspace Delete ArrowUp/Down/Left/Right Home End 或单个字母数字
//   { "eval": "document.title" }                   在页面里跑一段 JS（可以是 async 表达式），返回值会打印出来
//   { "shot": "<临时目录>/V1-shots/a.png", "full": false } 截图（full=true 截整页）
//   { "goto": "http://..." }                       换地址
//   { "reload": true }                             刷新
//   { "down": true } / { "down": false }           假装小说改编的后台没开好：/api/adapt/… 一律回 503（本机服务这时的说法）/ 不再拦
// 结束时在标准输出打印一份 JSON：{ shots, results, consoleErrors, pageErrors, failedRequests }；有页面报错、有一步没做成时退出码为 1。
import fs from 'node:fs';
import path from 'node:path';
import { TMP_ROOT, sleep, createService, launchChrome, cdpConnect, pickPort, parseOpts, SERVICE_PORTS, CHROME_PORTS } from './app-service.mjs';

const opts = parseOpts();
const W = +(opts.w || 1480), H = +(opts.h || 900);
const WAIT = +(opts.wait || 600);
const SERVE = !!(opts.serve || opts.views);
const OUT_DIR = opts.views ? path.resolve(opts.views === true ? path.join(TMP_ROOT, 'ui-views') : String(opts.views)) : null;
const SKIN = opts.skin && opts.skin !== true ? String(opts.skin) : '';
if (!opts.url && !opts.views) { console.error('要给 --url=（或 --views）'); process.exit(2); }

// 每个视图一张（演示数据：e001 定稿、e002 草稿带建议和批注、e003 还没写）
const VIEWS = [
  ['01-书架', '#/', '.book'],
  ['02-原著', '#/p/{pid}/source', '.reader p'],
  ['03-档案-故事大纲', '#/p/{pid}/bible/outline', '[data-ek="synopsis"]'],
  ['04-档案-人物', '#/p/{pid}/bible/people', '[role=tab]'],
  ['05-档案-设定', '#/p/{pid}/bible/lore', '[role=tab]'],
  ['06-档案-章节卡', '#/p/{pid}/bible/cards', '.digest'],
  ['07-分集大纲', '#/p/{pid}/plan', '.ep .jjg__v'],
  ['08-剧本-第2集', '#/p/{pid}/script/e002', '.sc-beat'],
  ['10-剧本-第1集定稿', '#/p/{pid}/script/e001', '.sc-beat'],
  ['11-剧本-第3集没写', '#/p/{pid}/script/e003', '[data-act=write-this]'],
  ['12-导出', '#/p/{pid}/export', '.fmt-card'],
].flatMap(([name, hash, sel]) => {
  const s = [{ goto: '{page}' + hash }, { waitFor: sel, timeout: 15000 }, { wait: 700 }, { shot: `{out}/${name}.png` }];
  // 剧本第 2 集：再打开右栏（Ctrl+\）的「检查」页签截一张
  // （页签先是一排空架子，右栏的代码挂好才点得动：等 1 秒再点第 4 个页签「检查」）
  if (name === '08-剧本-第2集') s.push({ key: '\\', ctrl: true }, { waitFor: '.col--right [role=tab]' }, { wait: 1000 }, { click: '.col--right [role=tab]', nth: 3 }, { wait: 800 }, { shot: '{out}/09-剧本-第2集-右栏检查.png' }, { key: '\\', ctrl: true });
  return s;
}).concat([
  { click: '#jobpill' }, { waitFor: '.drawer' }, { wait: 500 }, { shot: '{out}/13-任务抽屉.png' }, { key: 'Escape' }, { wait: 300 },
  { click: '#settingsBtn' }, { waitFor: '.dlg' }, { wait: 500 }, { shot: '{out}/14-设置.png' }, { key: 'Escape' }, { wait: 300 },
  { click: '#helpBtn' }, { waitFor: '.dlg' }, { wait: 400 }, { shot: '{out}/15-快捷键.png' }, { key: 'Escape' }, { wait: 300 },
  { goto: '{page}#/p/{pid}/script/e002' }, { waitFor: '.sc-beat', timeout: 15000 },
  { down: true }, { reload: true }, { waitText: '小说改编的后台还没开好', timeout: 8000 }, { wait: 300 }, { shot: '{out}/16-后台没开好的等候页.png' },
  { down: false }, { waitFor: '.sc-beat', timeout: 15000 }, { wait: 500 }, { shot: '{out}/17-自己接上了.png' },
]);

const out = { shots: [], results: [], consoleErrors: [], pageErrors: [], failedRequests: [] };
let code = 0;
let service = null;
let chrome = null;
let tmp = null;
try {
  const vars = { page: '', base: '', pid: '', out: OUT_DIR ? OUT_DIR.replace(/\\/g, '/') : '' };
  if (SERVE) {
    fs.mkdirSync(TMP_ROOT, { recursive: true });
    tmp = fs.mkdtempSync(path.join(TMP_ROOT, 'ui-shot-'));
    service = createService({ dir: tmp, port: await pickPort(SERVICE_PORTS, opts.serviceport) });
    await service.start();
    const seeded = await service.seed();
    Object.assign(vars, { page: service.page, base: service.base, pid: seeded.pid });
  }
  const fill = (s) => (typeof s === 'string' ? s.replace(/\{(page|base|pid|out)\}/g, (_, k) => vars[k]) : s);
  chrome = await launchChrome({ port: await pickPort(CHROME_PORTS, opts.port), profile: path.join(tmp || path.join(TMP_ROOT, 'ui-shot-chrome-' + process.pid), 'chrome'), w: W, h: H });
  let down = false;   // 正假装后台没开好：这时的 503 不算失败的请求
  const conn = await cdpConnect(chrome.pageWsUrl, (d) => {
    if (d.method === 'Fetch.requestPaused') {
      const body = Buffer.from(JSON.stringify({ error: { code: 'down', message: '小说改编的后台没开起来，过一会儿再试。' } })).toString('base64');
      send('Fetch.fulfillRequest', { requestId: d.params.requestId, responseCode: 503, responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }, { name: 'Cache-Control', value: 'no-store' }], body }).catch(() => {});
      return;
    }
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') out.consoleErrors.push(d.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 500));
    if (d.method === 'Runtime.exceptionThrown') out.pageErrors.push((d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text || '').slice(0, 800));
    if (down) return;
    if (d.method === 'Network.responseReceived' && d.params.response.status >= 400) out.failedRequests.push(d.params.response.status + ' ' + d.params.response.url);
    if (d.method === 'Network.loadingFailed' && !d.params.canceled) out.failedRequests.push('失败 ' + (d.params.errorText || ''));
  });
  const send = conn.send;
  const evalJS = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('页面里这段代码出错: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });

  const loaded = async () => { for (let i = 0; i < 100; i++) { try { if (await evalJS('document.readyState') === 'complete') break; } catch { /* 换页中 */ } await sleep(100); } };
  const paintSkin = () => (SKIN ? evalJS(`document.documentElement.dataset.skin = ${JSON.stringify(SKIN)}, true`) : null);
  const goto = async (url) => { await send('Page.navigate', { url }); await loaded(); await paintSkin(); await sleep(WAIT); };
  const rectOf = async (sel, nth = 0) => evalJS(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return null; e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
  const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'none', ...extra });
  const KEYS = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, ' ': 32, '\\': 220 };
  const CODES = { ' ': 'Space', '\\': 'Backslash' };
  const shot = async (file, full) => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!full });
    const p = path.resolve(file); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.from(r.data, 'base64')); out.shots.push(p);
  };
  const waitUntil = async (expr, what, timeout = 5000) => {
    const t0 = Date.now();
    for (;;) {
      let v = null;
      try { v = await evalJS(expr); } catch { /* 换页中 */ }
      if (v) return;
      if (Date.now() - t0 > timeout) throw new Error('等不到 ' + what);
      await sleep(100);
    }
  };

  await goto(fill(opts.views ? '{page}#/' : SERVE && String(opts.url).startsWith('#') ? '{page}' + opts.url : opts.url));
  const steps = opts.views ? VIEWS : opts.steps ? JSON.parse(fs.readFileSync(opts.steps, 'utf8')) : [];
  for (const [i, s] of steps.entries()) {
    try {
      if (s.wait != null) await sleep(s.wait);
      else if (s.waitFor) await waitUntil(`!!document.querySelector(${JSON.stringify(s.waitFor)})`, s.waitFor, s.timeout);
      else if (s.waitText) await waitUntil(`document.body.innerText.includes(${JSON.stringify(s.waitText)})`, '字：' + s.waitText, s.timeout);
      else if (s.click || s.hover) {
        const r = await rectOf(s.click || s.hover, s.nth || 0);
        if (!r) throw new Error('找不到 ' + (s.click || s.hover));
        await mouse('mouseMoved', r.x, r.y);
        if (s.click) { const b = s.button || 'left'; await mouse('mousePressed', r.x, r.y, { button: b, clickCount: 1, buttons: 1 }); if (s.hold) await sleep(s.hold); await mouse('mouseReleased', r.x, r.y, { button: b, clickCount: 1 }); }
        await sleep(120);
      } else if (s.type != null) { await send('Input.insertText', { text: s.type }); await sleep(60); }
      else if (s.key) {
        const mods = (s.alt ? 1 : 0) | (s.ctrl ? 2 : 0) | (s.shift ? 8 : 0);
        const vk = KEYS[s.key] ?? s.key.toUpperCase().charCodeAt(0);
        const code = CODES[s.key] || (/^[a-z]$/i.test(s.key) ? 'Key' + s.key.toUpperCase() : /^\d$/.test(s.key) ? 'Digit' + s.key : s.key);
        const base = { key: s.key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods };
        const printable = s.key.length === 1 && !s.ctrl && !s.alt;
        await send('Input.dispatchKeyEvent', { type: printable ? 'keyDown' : 'rawKeyDown', ...base, ...(printable ? { text: s.key } : s.key === 'Enter' && !mods ? { text: '\r' } : {}) });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        await sleep(80);
      } else if (s.eval) out.results.push({ step: i, value: await evalJS(fill(s.eval)) });
      else if (s.shot) { await paintSkin(); await shot(fill(s.shot), s.full); }
      else if (s.goto) await goto(fill(s.goto));
      else if (s.reload) { await send('Page.reload', {}); await sleep(300); await loaded(); await paintSkin(); await sleep(WAIT); }
      else if (s.down != null) {
        if (s.down) { down = true; await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/adapt/*', requestStage: 'Request' }] }); }
        else { await send('Fetch.disable'); await sleep(200); down = false; }
      }
    } catch (e) { out.results.push({ step: i, error: String(e.message || e) }); code = 1; break; }
  }
  if (opts.out) await shot(fill(opts.out), opts.full === true || opts.full === '1' || opts.full === 'true');
  if (out.pageErrors.length) code = 1;
  conn.close();
} catch (e) { out.results.push({ error: String(e.message || e) }); code = 1; }
finally {
  await chrome?.close();
  await service?.stop();
  if (tmp) { await sleep(300); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Chrome 还占着 */ } }
  else { try { fs.rmSync(path.join(TMP_ROOT, 'ui-shot-chrome-' + process.pid), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* */ } }
}
console.log(JSON.stringify(out, null, 2));
process.exit(code);

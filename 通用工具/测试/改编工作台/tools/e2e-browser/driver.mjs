// I1 联调：浏览器全流程的小驱动（无界面 Chrome + CDP，只用 Node 自带的 fetch / WebSocket）。
// 本机服务（小说改编挂在它下面）和 Chrome 怎么开、怎么停，见 ../app-service.mjs：真任务 server/ai/stages + 演示引擎，不带 WB_DEVSIM，
// Chrome 不许下载。这里管：点按打字截图、收页面报错（报错收进 errs，页面想下载的那一下在 B.downloads）。
import fs from 'node:fs';
import path from 'node:path';
import { sleep, launchChrome, cdpConnect } from '../app-service.mjs';

export { TMP_ROOT, sleep, createService, pickPort, parseOpts, SERVICE_PORTS, CHROME_PORTS } from '../app-service.mjs';

// ---------- Chrome ----------
export async function createBrowser({ port, profile, w = 1480, h = 900 }) {
  const chrome = await launchChrome({ port, profile, w, h });
  const errs = { console: [], page: [], requests: [] };
  const ignoreReq = [];
  const streams = [];   // 页面发的推送请求（/api/adapt/events）：{ url, type }，type 是 Chrome 记的请求种类（Fetch、EventSource…）
  // 一个标签页的操作（主标签页 B；B.newTab() 再开一个，同样的接口，报错收进同一个 errs）
  async function openPage(wsUrl) {
    const urls = new Map();   // 请求号 → 地址（请求失败时只给请求号）
    const pconn = await cdpConnect(wsUrl, (d) => {
      if (d.method === 'Network.requestWillBeSent') {
        urls.set(d.params.requestId, d.params.request.url);
        if (/\/api\/adapt\/events/.test(d.params.request.url)) streams.push({ url: d.params.request.url, type: d.params.type });
      }
      const done = d.method === 'Network.loadingFinished' || d.method === 'Network.loadingFailed';
      const url = done ? urls.get(d.params.requestId) || '' : '';
      if (done) urls.delete(d.params.requestId);
      if (errs.muted) return;   // 故意停服务的那几秒：连不上是预期的，不记
      if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errs.console.push(d.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400));
      if (d.method === 'Runtime.exceptionThrown') errs.page.push((d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text || '').slice(0, 600));
      if (d.method === 'Network.responseReceived' && d.params.response.status >= 400) {
        const u = d.params.response.url;
        if (!ignoreReq.some((re) => re.test(u))) errs.requests.push(d.params.response.status + ' ' + u);
      }
      // 推送（fetch 一直读着的 /api/adapt/events）断了会自己重连，不算报错
      if (d.method === 'Network.loadingFailed' && !d.params.canceled && !/\/api\/adapt\/events/.test(url)) {
        errs.requests.push('失败 ' + (d.params.errorText || '') + ' ' + (d.params.type || '') + ' ' + url);
      }
    });
    const send = pconn.send;
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    // 页面加载前记上（12-14）：「AI 用」钉成假通道 mock（交出去的每一轮都在假通道上，绝不开真的 AI 窗口、不碰剪贴板）；
    // gzt:test 让页面挂上调试钩子 window.__wb（看推送连没连上，平常打开不挂）
    await send('Page.addScriptToEvaluateOnNewDocument', { source: "try { localStorage.setItem('antou:flow:channel', 'mock'); localStorage.setItem('gzt:test', 'true'); } catch (e) {}" });
    const B = {
      errs, send, ignoreReq, streams,
      async viewport(width = 1480, height = 900) { await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await sleep(250); },
      async eval(expr) {
        const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
        if (r.exceptionDetails) throw new Error('页面里这段代码出错: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 400));
        return r.result.value;
      },
      async goto(url) {
        await send('Page.navigate', { url });
        for (let i = 0; i < 100; i++) { try { if ((await B.eval('document.readyState')) === 'complete') break; } catch { /* 换页中 */ } await sleep(100); }
        await sleep(500);
      },
      async reload() { await send('Page.reload', {}); await sleep(300); for (let i = 0; i < 100; i++) { try { if ((await B.eval('document.readyState')) === 'complete') break; } catch { /* */ } await sleep(100); } await sleep(600); },
      async waitFor(test, { timeout = 15000, what } = {}) {
        const t0 = Date.now();
        for (;;) {
          let v = null;
          try { v = await B.eval(test); } catch { /* 换页中 */ }
          if (v) return v;
          if (Date.now() - t0 > timeout) throw new Error('等不到：' + (what || test).slice(0, 200));
          await sleep(120);
        }
      },
      waitSel: (sel, o = {}) => B.waitFor(`!!document.querySelector(${JSON.stringify(sel)})`, { what: sel, ...o }),
      waitText: (text, o = {}) => B.waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`, { what: '字：' + text, ...o }),
      waitNoText: (text, o = {}) => B.waitFor(`!document.body.innerText.includes(${JSON.stringify(text)})`, { what: '这几个字消失：' + text, ...o }),
      // 找一个看得见的可点元素：sel 给了按 sel；text 给了要求它的字包含 text（选字最短的那个）
      async locate({ sel, text, within, nth = 0 }) {
        return B.eval(`(() => {
          const root = ${within ? `[...document.querySelectorAll(${JSON.stringify(within)})].pop()` : 'document'};
          if (!root) return null;
          const cand = ${JSON.stringify(sel || 'button, a, [role=tab], [role=button], [role=link], [role=menuitem], [role=radio], .g-chip, label, summary, .fl-mi, .g-tab')};
          let list = [...root.querySelectorAll(cand)].filter((e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden'; });
          const t = ${JSON.stringify(text || null)};
          if (t) { list = list.filter((e) => (e.innerText || e.getAttribute('aria-label') || e.title || '').replace(/\\s+/g, ' ').includes(t)); list.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length); }
          const e = list[${nth}];
          if (!e) return null;
          e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          const r = e.getBoundingClientRect();
          const x = r.left + r.width / 2, y = r.top + Math.min(r.height / 2, 18);
          const top = document.elementFromPoint(x, y);
          return { x, y, tag: e.tagName, text: (e.innerText || '').slice(0, 40), disabled: !!e.disabled, covered: top && !e.contains(top) && !top.contains(e) ? (top.className || top.tagName) + '' : null };
        })()`);
      },
      async click(q, { button = 'left', count = 1, allowDisabled = false } = {}) {
        if (typeof q === 'string') q = { text: q };
        let r = null;
        for (let i = 0; i < 25 && !r; i++) { r = await B.locate(q); if (!r) await sleep(200); }
        if (!r) throw new Error('找不到可点的：' + JSON.stringify(q));
        if (r.disabled && !allowDisabled) throw new Error('按钮是灰的：' + JSON.stringify(q));
        B.lastCovered = r.covered;   // 点的地方被别的东西盖住了（调试用）
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y, button: 'none' });
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button, clickCount: count, buttons: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button, clickCount: count });
        await sleep(180);
        return r;
      },
      async hover(q) {
        const r = await B.locate(typeof q === 'string' ? { sel: q } : q);
        if (!r) throw new Error('找不到：' + JSON.stringify(q));
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y, button: 'none' });
        await sleep(150);
      },
      async type(text) { await send('Input.insertText', { text }); await sleep(80); },
      async key(k, { ctrl = false, shift = false, alt = false } = {}) {
        const KEYS = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, ' ': 32 };
        const mods = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (shift ? 8 : 0);
        const vk = KEYS[k] ?? k.toUpperCase().charCodeAt(0);
        const base = { key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods };
        const printable = k.length === 1 && !ctrl && !alt;
        await send('Input.dispatchKeyEvent', { type: printable ? 'keyDown' : 'rawKeyDown', ...base, ...(printable ? { text: k } : k === 'Enter' && !mods ? { text: '\r' } : {}) });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
        await sleep(100);
      },
      async shot(file) {
        await sleep(200);
        const r = await send('Page.captureScreenshot', { format: 'png' });
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
        return file;
      },
    };
    B.closeTab = async () => pconn.close();
    return B;
  }
  const B = await openPage(chrome.pageWsUrl);
  B.downloads = chrome.downloads;   // 页面想下载的：{ name, url（blob:…）, at }；不许真下载
  // 另开的标签页放在新窗口里：同一个窗口里只有前面那个标签页「看得见」，后面那个不画画面（requestAnimationFrame 停了、
  // 截图一直等），两个标签页一起动的戏会卡上一两分钟；各占一个窗口就都看得见
  B.newTab = async (url = 'about:blank') => {
    const { targetId } = await chrome.browser.send('Target.createTarget', { url: 'about:blank', newWindow: true, width: w, height: h });
    let t = null;
    for (let i = 0; i < 50 && !t; i++) { t = (await chrome.targets()).find((x) => x.id === targetId); if (!t) await sleep(100); }
    const T = await openPage(t.webSocketDebuggerUrl);
    await T.viewport(w, h);
    if (url !== 'about:blank') await T.goto(url);
    T.closeTab = async () => { try { await chrome.browser.send('Target.closeTarget', { targetId }); } catch { /* */ } };
    return T;
  };
  B.close = () => chrome.close();
  return B;
}

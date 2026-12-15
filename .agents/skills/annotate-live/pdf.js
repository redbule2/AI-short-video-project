/* 导出 PDF（2026-12-07 他要：写稿页能把提示词导出成 PDF，阅读体验参考他给的手册 包子铺抢包_定稿提示词与资产.pdf）。
   页面（通用工具/公用/提示词手册.js）排好一整份 HTML，POST /api/pdf { html, name, open }；
   这里开一个看不见的 Edge（开不起来换 Chrome），先打开本机服务上的底页 /通用工具/公用/提示词手册.html，再把整份文档换上去，
   等样式、字体、图都到了，照文档里写的 A4 打成 PDF，存进「下载\提示词PDF」（同名的换成新的），open 不是 false 就打开给他看。回 { ok, path, file, size }。
   浏览器用自己的临时资料夹，打完就关、就删，不碰他平时开着的浏览器；一次只打一份，后来的排队。
   从商店版程序（比如 Claude 应用）里开出来的 Edge 一开就退，那时用 Chrome；桌面软件开的本机服务两样都能用。
   要指定用哪个浏览器：环境变量 ANTOU_BROWSER 写 exe 的完整路径。试验时 ANTOU_PDF_DIR 指定存到哪个文件夹、ANTOU_PDF_OPEN=0 不打开。
   测试：node --test 通用工具/测试/导出PDF_测试.cjs */
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const BASE = '/通用工具/公用/提示词手册.html';
const MAX_BODY = 120 * 1024 * 1024;   // 图是缩过的 JPEG、整份塞在文档里：几十张也就二三十兆
const PREFIX = 'antou-pdf-';          // 浏览器用的临时资料夹：%TEMP%\antou-pdf-xxxxxx
const ARGS = dir => ['--headless=new', '--remote-debugging-pipe', '--user-data-dir=' + dir, '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--disable-sync', '--disable-background-networking', '--disable-component-update', '--disable-breakpad', '--disable-crash-reporter',
  '--mute-audio', '--hide-scrollbars', 'about:blank'];
/* 样式、字体、图都到了再打：样式表读完 → 排一遍版 → 字体读完 → 图解出来；哪一样卡住，最多等这么久就照现在的打 */
const READY = `(async () => {
  const cap = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))]);
  const links = [...document.querySelectorAll('link[rel=stylesheet]')];
  await cap(Promise.all(links.map(l => l.sheet ? 0 : new Promise(r => { l.addEventListener('load', r); l.addEventListener('error', r); }))), 15000);
  void document.body.offsetHeight;
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  await cap(document.fonts.ready, 15000);
  await cap(Promise.all([...document.images].map(i => i.decode().catch(() => 0))), 20000);
  return document.images.length;
})()`;

const err = (status, msg) => Object.assign(new Error(msg), { status });

/* 临时资料夹打完就删。浏览器记崩溃的小程序常比浏览器晚退一会儿、占着文件删不掉：过 15 秒再删一回；
   每回打之前再把十分钟以前剩下的扫掉（服务中途关了、没删成的） */
const rmDir = dir => fsp.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
function dropLater(dir, wait = 15000) {
  return rmDir(dir).catch(() => { const t = setTimeout(() => rmDir(dir).catch(() => {}), wait); if (t.unref) t.unref(); });
}
async function sweep(tmp = os.tmpdir(), age = 10 * 60 * 1000) {
  let names = [];
  try { names = await fsp.readdir(tmp); } catch (e) { return; }
  await Promise.all(names.filter(n => n.startsWith(PREFIX)).map(async n => {
    const p = path.join(tmp, n);
    try { const st = await fsp.stat(p); if (st.isDirectory() && Date.now() - st.mtimeMs > age) await rmDir(p); } catch (e) { /* 还占着：下回再扫 */ }
  }));
}

/* 找浏览器：先看 ANTOU_BROWSER，再看 Edge、Chrome 装在的几处 */
function browsers(env = process.env) {
  const pf = env.ProgramFiles || 'C:\\Program Files', pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', local = env.LOCALAPPDATA || '';
  return [env.ANTOU_BROWSER,
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')].filter(Boolean).filter((p, i, a) => a.indexOf(p) === i);
}

/* 和浏览器说话：--remote-debugging-pipe，往第 3 个口写、从第 4 个口读，一条一条用 \0 隔开 */
function pipeTalk(child) {
  const tx = child.stdio[3], rx = child.stdio[4], calls = new Map(), subs = new Set();
  let seq = 0, parts = [], dead = null;
  const fail = e => { if (dead) return; dead = e; for (const c of calls.values()) c.no(e); calls.clear(); };
  const take = m => {
    if (m.id && calls.has(m.id)) { const c = calls.get(m.id); calls.delete(m.id); if (m.error) c.no(new Error(m.error.message || '浏览器出错')); else c.ok(m.result || {}); }
    else for (const f of [...subs]) f(m);
  };
  rx.on('data', d => {
    let at = 0, i;
    while ((i = d.indexOf(0, at)) >= 0) {
      parts.push(d.subarray(at, i));
      const s = Buffer.concat(parts).toString('utf8');
      parts = []; at = i + 1;
      try { take(JSON.parse(s)); } catch (e) { /* 认不出的一条：不管 */ }
    }
    if (at < d.length) parts.push(d.subarray(at));
  });
  rx.on('error', fail); tx.on('error', fail);
  child.on('exit', () => fail(new Error('浏览器自己关了')));
  child.on('error', fail);
  const send = (method, params, sessionId) => dead ? Promise.reject(dead) : new Promise((ok, no) => {
    const id = ++seq;
    calls.set(id, { ok, no });
    tx.write(JSON.stringify({ id, method, params: params || {}, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
  const once = (pred, ms, what) => new Promise((ok, no) => {
    const f = m => { if (pred(m)) { clearTimeout(t); subs.delete(f); ok(m); } };
    const t = setTimeout(() => { subs.delete(f); no(new Error(what + '等太久了')); }, ms);
    subs.add(f);
  });
  return { send, once };
}

async function printWith(exe, html, port, ms) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), PREFIX));
  const child = spawn(exe, ARGS(dir), { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
  const gone = new Promise(r => { child.once('exit', r); child.once('error', r); });
  const timer = setTimeout(() => child.kill(), ms);
  try {
    const c = pipeTalk(child);
    await c.send('Browser.getVersion');   // 开不起来的（商店版程序里开的 Edge 一开就退）这一步就知道
    const page = (await c.send('Target.getTargets')).targetInfos.find(t => t.type === 'page');
    const targetId = page ? page.targetId : (await c.send('Target.createTarget', { url: 'about:blank' })).targetId;
    const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
    const s = (method, params) => c.send(method, params, sessionId);
    await s('Page.enable');
    const loaded = c.once(m => m.sessionId === sessionId && m.method === 'Page.loadEventFired', 20000, '打开底页');
    const nav = await s('Page.navigate', { url: 'http://127.0.0.1:' + port + encodeURI(BASE) });
    if (nav.errorText) throw new Error('底页打不开：' + nav.errorText);
    await loaded;
    await s('Page.setDocumentContent', { frameId: nav.frameId, html });
    const r = await s('Runtime.evaluate', { expression: READY, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('文档没排好：' + ((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text));
    const { data } = await s('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, generateDocumentOutline: true, generateTaggedPDF: true });
    c.send('Browser.close').catch(() => {});
    return Buffer.from(data, 'base64');
  } finally {
    clearTimeout(timer);
    const shut = setTimeout(() => child.kill(), 5000);
    await gone;
    clearTimeout(shut);
    await dropLater(dir);
  }
}

/* 「下载」在哪：注册表里登记的（挪到别的盘的也认），读不出就是用户文件夹下的 Downloads */
function downloadsDir() {
  return new Promise(resolve => {
    const fallback = path.join(os.homedir(), 'Downloads');
    if (process.platform !== 'win32') return resolve(fallback);
    execFile('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders', '/v', '{374DE290-123F-4565-9164-39C4925E467B}'],
      { encoding: 'buffer', windowsHide: true, timeout: 5000 }, (e, out) => {
        if (e || !out) return resolve(fallback);
        let s = out.toString('utf8');
        if (s.includes(String.fromCharCode(0xfffd))) s = new TextDecoder('gb18030').decode(out);   // 中文系统的命令行出的是 GBK
        const m = /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(s);
        const dir = m ? m[1].trim().replace(/%([^%]+)%/g, (all, k) => process.env[k] || all) : '';
        resolve(dir && path.isAbsolute(dir) && !dir.includes('%') ? dir : fallback);
      });
  });
}
const fileName = name => (String(name || '').replace(/[\\/:*?"<>|]/g, '_').replace(/[\x00-\x1f]/g, '').replace(/[. ]+$/, '').slice(0, 120) || '视频提示词').replace(/\.pdf$/i, '') + '.pdf';
/* 存进「下载\提示词PDF」：同名的换成新的；那一份正被看 PDF 的程序锁着，就另起 _2、_3 */
async function save(buf, name, root) {
  const dir = process.env.ANTOU_PDF_DIR || path.join(root || await downloadsDir(), '提示词PDF');
  await fsp.mkdir(dir, { recursive: true });
  const base = fileName(name).slice(0, -4);
  for (let i = 1; i <= 30; i++) {
    const file = path.join(dir, base + (i > 1 ? '_' + i : '') + '.pdf');
    try { await fsp.writeFile(file, buf); return file; }
    catch (e) { if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e; }
  }
  throw new Error('「' + dir + '」里写不进去');
}

module.exports = function makePdf({ PORT, log = () => {}, list = browsers }) {
  let line = Promise.resolve();
  async function print(html, ms = 120000) {
    await sweep();
    let last = null;
    for (const exe of list()) {
      if (!fs.existsSync(exe)) continue;
      try { return await printWith(exe, html, PORT, ms); }
      catch (e) { last = e; log('导出 PDF：' + path.basename(exe) + ' 没打成：' + e.message); }
    }
    throw last ? err(500, 'PDF 没打成：' + last.message) : err(500, '这台电脑上没找到 Edge 或 Chrome，打不了 PDF');
  }
  const queued = fn => { const p = line.then(fn, fn); line = p.catch(() => {}); return p; };
  async function handle(req, res, url, { json, readBody }) {
    if (req.method !== 'POST') throw err(405, '导出 PDF 只认 POST');
    let body;
    try { body = JSON.parse((await readBody(req, MAX_BODY)).toString('utf8')); } catch (e) { throw e.status ? e : err(400, '交来的不是 JSON'); }
    if (!body || typeof body.html !== 'string' || !/^<!doctype html>/i.test(body.html)) throw err(400, '没交来要打印的文档');
    const t0 = Date.now(), buf = await queued(() => print(body.html));
    const file = await save(buf, body.name);
    log('导出 PDF：' + file + '（' + Math.round(buf.length / 1024) + ' KB，' + (Date.now() - t0) + ' 毫秒）');
    if (body.open !== false && process.env.ANTOU_PDF_OPEN !== '0') spawn('explorer.exe', [file], { detached: true, stdio: 'ignore', windowsHide: false }).unref();   // 用电脑上看 PDF 的程序打开
    return json(res, { ok: true, path: file, file: path.basename(file), size: buf.length });
  }
  return { handle, print };
};
module.exports.browsers = browsers;
module.exports.fileName = fileName;
module.exports.save = save;
module.exports.downloadsDir = downloadsDir;
module.exports.sweep = sweep;
module.exports.PREFIX = PREFIX;

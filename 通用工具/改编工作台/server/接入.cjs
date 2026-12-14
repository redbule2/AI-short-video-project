'use strict';
/* 小说改编（通用工具\改编工作台）接进本机服务（.agents\skills\annotate-live\server.js）。
   用法：const adapt = require(path.join(TOOLS, '改编工作台', 'server', '接入.cjs'))({ ROOT, log, jobs, port: PORT });
         handle() 里 /api/adapt/… 交给 adapt.handle(req, res, url)（本机服务已经查过 Host、X-Antou、Origin）。
   改编的后台（server\index.mjs，ESM）不进本机服务这个进程：头一回有人用到时单开一个子进程
     node index.mjs --child --port=0 --data=<总文件夹>\项目\.改编 --service=<本机服务的端口> --root=<总文件夹>
   12-14 起（R8、R9）小说改编的 AI 一律交给软件的 AI 任务：jobs = 本机服务的 AI 任务（jobs.js），工厂函数里把「改编」这件事挂上去（交给AI.cjs，
     同步、不读盘、出错不碍别的，赶在 jobs.js 服务重开后接着等回复的那一步之前）；子进程带上本机服务的端口（--service，不写死 8766）和总文件夹（--root），
     它照这个端口经 /api/job 交一轮一轮的活。没给 jobs、port（测试）的不带，子进程只有测试用的假引擎。
   等它经 IPC 说「开好了」{ type: 'ready', port }（最多 20 秒），再照原样转过去：
     /api/adapt/<x>        → 子进程的 /api/<x>（问号后面的照带）
   子进程的当前文件夹是放书的文件夹（项目\.改编）：后台开着时 Windows 不许给它改名、挪走（书架不会悄悄变空）。
   转的时候：请求体不读，原样接过去；Host 换成子进程自己的，Origin、X-Antou 不带；回话来一点转一点（SSE 要一条一条地到）；
   页面那头断了，转过去的那个请求也掐掉。子进程没回话之前就断了 → 503 lost（JSON）；回了一半断了 → 这一头也断掉。
   子进程卡住（活着、不回话）：转过去的请求 60 秒一点动静都没有就掐掉，回 503 slow（它多半还在接着做，别叫人再点一次）
     （推送 /events 除外，它自己 20 秒报一次平安）；
     有请求挂了 30 秒以上，就隔 5 秒问一次它的 /api/health，接连 3 回不应 → 当它卡死了，关掉，下一个请求再开一个。
     问不应的这一阵，新来的请求直接回 503（stuck），不再往卡住的后台上堆（软件里各页共用同一个地址的 6 条连接，堆满了流水线也会卡）。
   子进程退了（崩了、被杀了）：下一个请求再开一个。接连 3 回开起来不到 10 秒就退了 → 歇 30 秒，这期间一律回 503，歇完再试。
   退出码 3 = 数据文件夹还被上一个子进程锁着（它正在收尾或正忙）：最多再等 10 秒，一直重开。
   退出码 4 = 锁的主人好好地开着（同一个工作文件夹另开了一份本机服务，书由那一份管）：不连着重开，回 503 elsewhere，30 秒以后再试。
   退出码 21 = 小说改编没装全（index.mjs 自己认出来的：少了接口文件、坏了、register 出错），或者还没开好就退了、
     输出里是加载文件的错（静态 import 少了文件、文件坏了，跑不到 index.mjs 那一步）：回 503 missing，说清少了哪个；
     不连着重开，10 秒以后有人用到再试一回（软件装好了，点「再看一次」就接上，不用重开本机服务）；不算没开稳。
   子进程的输出一行一行记进本机服务的日志：「[改编] …」，太长的截短；10 秒里最多记 40 行，多的不记，
     到这 10 秒结束、或者子进程退出时（一阵里只提前一回）补一句「还有 N 行没记」，再把最后几行记上（崩溃的原因一般在最后）。
   require 和调工厂函数时只挂「改编」这件事，别的什么都不做（本机服务的命令行子命令也会加载这个文件）：头一个请求来了才建文件夹、开子进程。
   书放在 项目\.改编（点开头：流水线的项目列表、名字巡逻都不看它），里面放一个说明文件 MARK（被人改了名、复制了也认得出是放书的）。
   软件退出、本机服务被硬关时，Windows 当场把子进程一起关掉，走不到它自己的收尾；好好收尾只有 close()（测试、以后的「请退出」）。 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { fork } = require('child_process');

const ENTRY = path.join(__dirname, 'index.mjs');
const APP_DIR = path.dirname(__dirname);   // 改编工作台（说少了哪个文件时从这里往下说）
const EXIT_LOCKED = 3;      // 和 index.mjs 的 EXIT_ALREADY_OPEN 一样
const EXIT_ELSEWHERE = 4;   // 和 index.mjs 的 EXIT_ELSEWHERE 一样
const EXIT_BROKEN = 21;     // 和 index.mjs 的 EXIT_BROKEN 一样
// 还没开好就退了时，输出里认得出的「加载文件出错」：少了文件、文件坏了（读不懂，错在 Node 加载模块的那一步）
const LOAD_ERROR = /ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)|does not provide an export named|SyntaxError[\s\S]*node:internal\/modules/;
const ERR_TAIL = 40;   // 没开好时看它最后这么多行输出
const HOP = ['connection', 'keep-alive', 'proxy-connection', 'upgrade', 'te', 'trailer'];   // 只管这一段连接的头，不往下传
const MARK = '这里是小说改编的书（别挪、别改名、别复制到别处）.txt';
const MARK_TEXT = '这个文件夹（项目\\.改编）是软件里「小说改编」存的书和改编稿，由软件自己管。\r\n'
  + '别挪、别改名、别复制到「项目」里别的地方：改了名，软件就找不到这些书了；复制出来的那一份不归软件管，推送网盘时还会被传上去。\r\n'
  + '想拿导出的稿子：在「小说改编」的导出页点「打开文件夹」。\r\n';
const SAY = {
  down: '小说改编的后台没开起来，过一会儿再试。',
  resting: '小说改编的后台刚才接连出错，歇半分钟以后会自己再试。',
  lost: '和小说改编的后台断开了，再试一次。',
  slow: '小说改编的后台这一下做得太久，页面先不等了，它多半还在接着做。过一会儿刷新看看结果，先别再点一次。',
  missing: '小说改编没装全（少了文件，或者文件坏了），后台开不起来。',
  stuck: '小说改编的后台好一阵没回话了，正在重开，过一会儿再试。',
  elsewhere: '小说改编已经在另一份本机服务里开着（同一个工作文件夹开了两份本机服务）。只能留一份：关掉另一份（或者重启电脑），这里会自己接上。',
  closed: '小说改编已经关了。',
};
const LINE_MAX = 300;   // 一行最多记这么长
const LOG_EVERY = 10e3, LOG_MOST = 40, LOG_TAIL = 5;   // 每 10 秒最多记 40 行；没记的留最后 5 行，补记时带上
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isEvents = url => /^\/api\/adapt\/events\/?$/.test(url.pathname);   // 推送：一直开着，不算挂着

/* 转给子进程的地址和请求头：/api/adapt/<x> → /api/<x>；Host 换成子进程的，Origin、X-Antou 不带 */
function upstream(url, headers, port) {
  const rest = url.pathname.slice('/api/adapt'.length);
  const h = { ...headers };   // content-length、transfer-encoding 照带：请求体原样往下传
  for (const k of [...HOP, 'host', 'origin', 'x-antou']) delete h[k];
  h.host = `127.0.0.1:${port}`;
  return { path: '/api' + rest + url.search, headers: h };
}

/* 还没开好就退了的子进程是不是「没装全」：退出码 21（index.mjs 自己认出来的），或者输出里是加载文件的错。
   lines = 它最后几十行输出。是 → 说得出的原因（少了哪个文件；说不出是空字符串）；不是 → null */
function brokenWhy(code, lines) {
  const text = lines.join('\n');
  if (code !== EXIT_BROKEN && !(code && LOAD_ERROR.test(text))) return null;
  const m = /Cannot find (?:module|package) '([^']+)'/.exec(text);
  if (m) {
    let p = m[1];
    try { if (p.startsWith('file:')) p = require('url').fileURLToPath(p); } catch (e) { /* 照原样 */ }
    const rel = path.relative(APP_DIR, p);
    return '少了文件 ' + (rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : path.basename(p));
  }
  const said = [...lines].reverse().find(l => l.startsWith('小说改编没装全：'));
  if (said) return said.slice('小说改编没装全：'.length).replace(/，?小说改编没装全。?$/, '').slice(0, 160);
  return /SyntaxError/.test(text) ? '有文件坏了，读不懂' : '';
}

function sendJson(res, status, code, message) {
  if (res.headersSent || res.destroyed || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify({ error: { code, message: message || SAY[code] } }), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
  res.end(body);
}

/* 问一下子进程的 /api/health：答上了回 true；连不上、ms 毫秒没答完回 false */
function healthy(port, ms) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (done) return; done = true; clearTimeout(timer); try { q.destroy(); } catch (e) { /* 已经关了 */ } resolve(v); };
    const q = http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { host: `127.0.0.1:${port}`, accept: 'application/json' }, agent: false }, r => {
      r.resume();
      r.on('end', () => finish(r.statusCode === 200));
      r.on('error', () => finish(false));
    });
    q.on('error', () => finish(false));
    const timer = setTimeout(() => finish(false), ms);
  });
}

module.exports = function mountAdapt({ ROOT, log = () => {}, timing = {}, jobs = null, port = 0 } = {}) {
  // timing：测试里调短
  const T = { readyMs: 20e3, quickMs: 10e3, restMs: 30e3, lockedMs: 10e3, elsewhereMs: 30e3, brokenMs: 10e3, idleMs: 60e3, hangMs: 30e3, probeMs: 5e3, probeEvery: 5e3, maxStrikes: 3, ...timing };
  const HOME = path.join(ROOT, '项目');
  const DATA = path.join(HOME, '.改编');
  // 「改编」这件事挂到本机服务的 AI 任务上（同步、便宜、不抛错）
  const linked = !!jobs && Number.isInteger(port) && port > 0 && require('./交给AI.cjs').register(jobs, { data: DATA });
  if (jobs && !linked) log('[改编] 「改编」这件事没挂上本机服务的 AI 任务，小说改编叫不了 AI');
  const alive = new Set();   // 开出来、还没退的子进程
  let cur = null;            // 开好了在用的：{ proc, port }
  let starting = null;       // 正在开：Promise<port>
  let quick = 0;             // 接连几回开起来不到 quickMs 就退了（没开起来的也算）
  let restUntil = 0;
  let elsewhereUntil = 0;    // 另一份本机服务开着小说改编：这之前不再开
  let broken = null;         // 小说改编没装全：{ until, why }，until 之前不再开（之后有人用到再试一回）
  let closed = false;
  const pending = new Set(); // 转过去、还没回完的请求（推送不算）：{ since }
  let strikes = 0;           // 有请求挂太久时，接连几回问 health 不应
  let watch = null;          // 看卡没卡住的定时器（有请求挂着时才开）
  let probing = false;

  /* ---------- 子进程的输出记进日志 ---------- */
  let logAt = 0, logged = 0, dropped = 0, tail = [], flushTimer = null, flushedEarly = false;
  const cut = line => (line.length > LINE_MAX ? line.slice(0, LINE_MAX) + '…' : line);
  // 补记：没记的有几行、最后几行是什么。到这 10 秒结束时来一次
  function flushDropped() {
    clearTimeout(flushTimer); flushTimer = null;
    if (!dropped) return;
    log(`[改编] （这一阵还有 ${dropped} 行没记，最后 ${tail.length} 行是：）`);
    for (const l of tail) log('[改编] ' + l);
    dropped = 0; tail = [];
  }
  // 子进程退了：马上补记（崩溃的原因一般在最后几行）。一阵里只提前补一回，接连崩的时候也刷不了屏，再有没记的到这一阵结束时补
  function flushOnExit() {
    if (!dropped || flushedEarly) return;
    flushedEarly = true;
    flushDropped();
  }
  function childLine(line) {
    const now = Date.now();
    if (now - logAt > LOG_EVERY) { flushDropped(); logAt = now; logged = 0; flushedEarly = false; }
    if (++logged > LOG_MOST) {
      dropped++;
      tail.push(cut(line)); if (tail.length > LOG_TAIL) tail.shift();
      if (!flushTimer) { flushTimer = setTimeout(flushDropped, Math.max(0, logAt + LOG_EVERY - now)); flushTimer.unref(); }
      return;
    }
    log('[改编] ' + cut(line));
  }
  // onLine：每一行再交给它一份（看没开好的子进程最后说了什么）
  function follow(stream, onLine) {
    if (!stream) return;
    stream.setEncoding('utf8');
    let buf = '';
    const one = l => { childLine(l); if (onLine) onLine(l); };
    stream.on('data', s => {
      const lines = (buf + s).split(/\r?\n/);
      buf = lines.pop();
      if (buf.length > 4 * LINE_MAX) { lines.push(buf); buf = ''; }   // 一直不换行的也切下来记
      for (const l of lines) if (l.trim()) one(l);
    });
    stream.on('end', () => { if (buf.trim()) one(buf); buf = ''; });
  }

  /* ---------- 放书的文件夹 ---------- */
  // 建好（第一次建时放上说明文件 MARK）。.改编 不在、项目 下面却有放着 MARK 的别的文件夹：多半是被改了名，不悄悄建一个空的，照实说
  function prepareData() {
    if (!fs.existsSync(DATA)) {
      let moved = null;
      try {
        moved = fs.readdirSync(HOME, { withFileTypes: true }).find(e => e.isDirectory() && fs.existsSync(path.join(HOME, e.name, MARK)));
      } catch (e) { /* 项目 文件夹还没有：下面建 */ }
      if (moved) {
        const msg = `放书的文件夹「项目\\.改编」不见了，「项目\\${moved.name}」像是它（名字被改过）。把名字改回「.改编」再试。`;
        log('[改编] ' + msg);
        throw Object.assign(new Error(msg), { code: 'moved' });
      }
    }
    fs.mkdirSync(DATA, { recursive: true });
    const mark = path.join(DATA, MARK);
    if (!fs.existsSync(mark)) { try { fs.writeFileSync(mark, '\ufeff' + MARK_TEXT); } catch (e) { log('[改编] 说明文件没写上：' + e.message); } }
  }

  /* ---------- 开子进程 ---------- */
  function failedOnce() {
    if (++quick < 3) return;
    quick = 0;
    restUntil = Date.now() + T.restMs;
    log(`[改编] 后台接连 3 回没开稳，歇 ${Math.round(T.restMs / 1000)} 秒再试`);
  }
  /* 开一个，等它说开好了：→ { proc, port } | { code, broken }（还没开好就退了，code 是退出码，broken 见 brokenWhy；
     开不出来、等超时 code 是 null）。当前文件夹放在放书的文件夹：后台开着时它改不了名 */
  function spawnOnce() {
    return new Promise(resolve => {
      let proc;
      try {
        proc = fork(ENTRY, ['--child', '--port=0', '--data=' + DATA, ...(linked ? ['--service=' + port, '--root=' + ROOT] : [])], { cwd: DATA, execPath: process.execPath, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
      } catch (e) {
        log('[改编] 后台开不出来：' + e.message);
        return resolve({ code: null, broken: null });
      }
      alive.add(proc);
      const errTail = [];
      follow(proc.stdout);
      follow(proc.stderr, l => { errTail.push(l); if (errTail.length > ERR_TAIL) errTail.shift(); });
      const born = Date.now();
      let done = false, ok = false;
      const finish = v => { if (done) return; done = true; clearTimeout(timer); proc.off('message', onMsg); resolve(v); };
      const onMsg = m => {
        if (!m || m.type !== 'ready' || !Number.isInteger(m.port) || m.port <= 0) return;
        ok = true;
        finish({ proc, port: m.port });
      };
      proc.on('message', onMsg);
      proc.on('error', e => {
        if (proc.pid == null) alive.delete(proc);   // 压根没开出来：不会再有 exit
        log('[改编] 后台出错：' + e.message);
        finish({ code: null, broken: null });
      });
      proc.once('close', flushOnExit);   // 输出都读完了（崩溃时的最后几行在这之前到）：没记的马上补记
      proc.once('exit', (code, sig) => {
        alive.delete(proc);
        if (!ok) {
          // 还没开好就退了：等输出读完（close）再看是不是没装全（原因在最后几行），最多等 1 秒
          const settle = () => finish({ code, broken: brokenWhy(code, errTail) });
          proc.once('close', settle);
          setTimeout(settle, 1000).unref();
          return;
        }
        // 开好以后退的：下一个请求再开；开起来没几秒就退了，算一回没开稳
        if (cur && cur.proc === proc) cur = null;
        if (closed) return;
        log(`[改编] 后台退出了（${sig || '退出码 ' + code}），下次用到再开`);
        if (Date.now() - born < T.quickMs) failedOnce(); else quick = 0;
      });
      const timer = setTimeout(() => {
        log(`[改编] 后台 ${Math.round(T.readyMs / 1000)} 秒还没开好，关掉`);
        try { proc.kill(); } catch (e) { /* 已经没了 */ }
        finish({ code: null, broken: null });
      }, T.readyMs);
    });
  }
  function missingError() {
    const why = broken && broken.why;
    return Object.assign(new Error(why ? `小说改编没装全（${why}），后台开不起来。` : SAY.missing), { code: 'missing' });
  }
  async function start() {
    try { prepareData(); }
    catch (e) {
      if (e.code === 'moved') throw e;
      log('[改编] 放书的文件夹建不起来：' + e.message);
      failedOnce();
      throw Object.assign(new Error(SAY.down), { code: 'down' });
    }
    const until = Date.now() + T.lockedMs;
    for (;;) {
      const r = await spawnOnce();
      if (r.port) {
        if (closed) { stopProc(r.proc); throw Object.assign(new Error(SAY.closed), { code: 'closed' }); }
        cur = r;
        strikes = 0;
        broken = null;
        return r.port;
      }
      if (r.broken != null && !closed) {   // 没装全：连着重开也没用，隔一阵有人用到再试一回；不算没开稳
        broken = { until: Date.now() + T.brokenMs, why: r.broken };
        log(`[改编] 小说改编没装全${r.broken ? '（' + r.broken + '）' : ''}，后台开不起来；${Math.round(T.brokenMs / 1000)} 秒以后有人用到再试`);
        throw missingError();
      }
      if (r.code === EXIT_LOCKED && Date.now() < until && !closed) { await sleep(300); continue; }   // 上一个还锁着数据文件夹：等它收尾
      if (r.code === EXIT_ELSEWHERE && !closed) {   // 另一份本机服务开着它：连着重开没用，隔一阵再看；不算没开稳
        elsewhereUntil = Date.now() + T.elsewhereMs;
        log(`[改编] 小说改编已经在另一份本机服务里开着（同一个工作文件夹开了两份本机服务），${Math.round(T.elsewhereMs / 1000)} 秒以后再看`);
        throw Object.assign(new Error(SAY.elsewhere), { code: 'elsewhere' });
      }
      failedOnce();
      throw Object.assign(new Error(SAY.down), { code: closed ? 'closed' : 'down' });
    }
  }
  function ready() {
    if (closed) return Promise.reject(Object.assign(new Error(SAY.closed), { code: 'closed' }));
    if (cur) return strikes ? Promise.reject(Object.assign(new Error(SAY.stuck), { code: 'stuck' })) : Promise.resolve(cur.port);
    if (broken && Date.now() < broken.until) return Promise.reject(missingError());
    if (Date.now() < restUntil) return Promise.reject(Object.assign(new Error(SAY.resting), { code: 'resting' }));
    if (Date.now() < elsewhereUntil) return Promise.reject(Object.assign(new Error(SAY.elsewhere), { code: 'elsewhere' }));
    if (!starting) starting = start().finally(() => { starting = null; });
    return starting;
  }

  /* ---------- 卡住了没有 ---------- */
  function watchdog() {
    if (watch || closed) return;
    watch = setInterval(async () => {
      if (!pending.size || !cur) { clearInterval(watch); watch = null; strikes = 0; return; }
      const now = Date.now();
      if (probing || ![...pending].some(p => now - p.since >= T.hangMs)) return;
      const it = cur;
      probing = true;
      const ok = await healthy(it.port, T.probeMs);
      probing = false;
      if (cur !== it) return;   // 问的这一会儿已经换了一个
      if (ok) { strikes = 0; return; }
      const hung = Math.round((Date.now() - Math.min(...[...pending].map(p => p.since))) / 1000);
      if (++strikes < T.maxStrikes) {
        if (strikes === 1) log(`[改编] 后台有请求挂了 ${hung} 秒，问它也没应：新来的请求先不往它那儿转，再问几回`);
        return;
      }
      log(`[改编] 后台有请求挂了 ${hung} 秒，问它也接连 ${strikes} 回不应：当它卡住了，关掉，下次用到再开`);
      strikes = 0;
      cur = null;
      try { it.proc.kill(); } catch (e) { /* 已经没了 */ }
    }, T.probeEvery);
    watch.unref();
  }

  /* ---------- 转过去 ---------- */
  function proxy(req, res, url, port) {
    return new Promise(resolve => {
      const to = upstream(url, req.headers, port);
      const up = http.request({ host: '127.0.0.1', port, method: req.method, path: to.path, headers: to.headers, agent: false });
      const me = isEvents(url) ? null : { since: Date.now() };
      if (me) { pending.add(me); watchdog(); }
      const done = () => { if (me) pending.delete(me); resolve(); };
      let idle = false;
      if (me) {
        // 一点动静都没有（不收、不发）这么久：掐掉，回 slow（后台多半还在接着做，别叫人再点一次）。导入这种一直在传的不受影响
        up.setTimeout(T.idleMs, () => {
          log(`[改编] 转给后台的请求 ${Math.round(T.idleMs / 1000)} 秒没动静，掐掉：${req.method} ${url.pathname}`);
          idle = true;
          up.destroy(new Error('idle'));
        });
      }
      up.on('response', r => {
        const h = { ...r.headers };
        for (const k of [...HOP, 'transfer-encoding']) delete h[k];   // 分不分块，这一头自己定
        res.writeHead(r.statusCode, h);
        res.flushHeaders();
        r.pipe(res);
        r.on('error', () => res.destroy());
        r.on('close', () => { if (!r.complete) res.destroy(); done(); });   // 子进程那头半路断了：这一头也断掉
      });
      up.on('error', () => {
        if (!res.headersSent) { req.resume(); sendJson(res, 503, idle ? 'slow' : 'lost'); }
        else res.destroy();
        done();
      });
      req.on('error', () => up.destroy());
      res.on('close', () => { if (!res.writableFinished) up.destroy(); done(); });   // 页面那头走了：转过去的也掐掉
      req.pipe(up);
    });
  }

  async function handle(req, res, url) {
    try {
      url = url || new URL(req.url, 'http://x');
      let port;
      try { port = await ready(); }
      catch (e) {
        req.resume();
        if (e.code === 'moved' || e.code === 'missing') return sendJson(res, 503, e.code, e.message);   // 放书的文件夹被改了名、没装全：照实说是哪个
        return sendJson(res, 503, SAY[e.code] ? e.code : 'down');
      }
      if (res.destroyed || res.writableEnded) return;   // 等的时候页面那头已经走了
      return await proxy(req, res, url, port);
    } catch (e) {
      log('[改编] 转的时候出错：' + (e && e.message));
      if (!res.headersSent) sendJson(res, 503, 'down'); else res.destroy();
    }
  }

  /* ---------- 关 ---------- */
  function stopProc(proc) {
    try { if (proc.connected) proc.disconnect(); else proc.kill(); } catch (e) { try { proc.kill(); } catch (e2) { /* 已经没了 */ } }
  }
  /* 断开 IPC：子进程自己收尾（存好、关掉手上叫 AI 的进程），3 秒内退；5 秒还没退就直接关掉。等它们都退了再回（最多等 6 秒） */
  function close() {
    closed = true;
    cur = null;
    if (watch) { clearInterval(watch); watch = null; }
    return Promise.all([...alive].map(proc => new Promise(resolve => {
      if (proc.pid == null || proc.exitCode !== null || proc.signalCode !== null) return resolve();
      const kill = setTimeout(() => { try { proc.kill(); } catch (e) { /* 已经没了 */ } }, 5000);
      const giveUp = setTimeout(resolve, 6000);
      proc.once('exit', () => { clearTimeout(kill); clearTimeout(giveUp); resolve(); });
      stopProc(proc);
    })));
  }

  return { handle, close };
};
module.exports.upstream = upstream;
module.exports.MARK = MARK;

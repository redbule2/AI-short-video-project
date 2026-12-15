#!/usr/bin/env node
/* 右边批注联动：项目管理就是流水线（通用工具\流水线 那几页），在 Claude 应用右边窗格里打开，经这里读写项目文件；
   看剧本、提示词、图、样片的那一页（通用工具\项目管理.html）嵌在流水线里用，不单独打开。
   用户点「交给 AI 改」就排进队列，AI 在后台跑 `node server.js wait` 等着，收到就改。
   批注分两种，各排各的队：剧本（剧本、镜头表）和提示词（各段的视频提示词）。
     node server.js                     开服务
     node server.js open [文件]         服务没开就开起来，打印要在右边窗格打开的流水线网址（写了文件就把它盖上来看）和接着等批注的命令
     node server.js wait [剧本|提示词]   等用户点「交给 AI 改」，收到就打印出来退出；不写哪种就两种都等
     node server.js reply <任务号> [回复文件]   交给 AI 的任务：回复写好了，告诉项目
     node server.js 改 <提示词文件> <这回要改什么>   AI 在对话里接着改视频提示词：开一个「照对话改提示词」，打印任务书和交回去那一句（chat-edit.js） */
'use strict';
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');

const ROOT = process.env.ANTOU_ROOT ? path.resolve(process.env.ANTOU_ROOT) : path.resolve(__dirname, '../../..');   // E:\AI短视频项目；ANTOU_ROOT：拿一份试验用的文件夹试页面时用
const TOOLS = process.env.ANTOU_TOOLS ? path.resolve(process.env.ANTOU_TOOLS) : path.join(ROOT, '通用工具');   // 页面放在这里；ANTOU_TOOLS：总文件夹用试验的、页面用正式的时候用
const PAGE = process.env.ANTOU_PAGE || path.join(TOOLS, '项目管理.html');   // ANTOU_PAGE：试新版页面时用
const PORT = Number(process.env.ANTOU_PORT) || 8766;
const VERSION = 35;            // 35：小说改编的剧本送进流水线（12-14 他要「把小说改编对接到流水线」）：一集一段，当初步剧本收进来（pf-intake.js，POST /api/pf-intake），流水线里动过的段不碰；34：小说改编并进本机服务（12-13 他要：「直接通过软件正常打开」「和桌面端app属于一个软件」）：/api/adapt/… 转给 改编工作台\server 单开的子进程（接入.cjs），书在 项目\.改编；33：没出片之前不存历史记录（12-08 他定：「出片了，不满意，才能算历史记录」）：存稿、AI 改稿、写完、换写法都直接盖，用过的批注没出片的删掉；没出过片的提示词删掉时送回收站（recycle.js，POST /api/fs/…?recycle）；32：写稿页「导出 PDF」（12-07 他要，样子参考他给的手册）：页面排好整份文档交过来，开看不见的 Edge（不行换 Chrome）打成 A4 PDF，存进「下载\提示词PDF」再打开（pdf.js，/api/pdf，公用/提示词手册.js）；31：资产改了自动核对（12-01 他定方案 A，12-02 审过重写）：资产改了只标真用到它的那几条；本机服务盯着资产，后台静默问 DeepSeek 对没出过片的提示词，对得上解锁批准出片、对不上只改那几处（旧版进历史记录），一次一条、不翻起点以前的旧账（asset-sync.js，/api/asset-sync，公用/资产改过.js）；30：照对话改提示词（11-28 他定：流水线开的对话里接着改，AI 每回都自己交回流水线，不用人提醒；交给 AI 的话末尾说清，node server.js 改 开任务，chat-edit.js）；29：初步剧本（11-26 他定：自由稿改回先写剧本、叫初步剧本）：写稿页存 初步剧本.txt，老名字 自由稿.txt 照认（draft-store 收 PF_FILES），任务书说明成片可以二次创作；28：名字巡逻（11-26 他定：项目文件夹里名字、位置不合 AGENTS.md 的，隔五分钟扫一遍、流水线顶栏亮出来，能照规矩改名或记成不用改，门卫掉了能再装；naming-patrol.js，/api/naming，规矩在 通用工具/公用/命名规则.js）；27：提示词和它出的样片同进同出（11-26 他定：一样进了历史记录，另一样也进；别的 AI、人挪的也管）：盯着各项目提示词、成片、历史记录，对不上的跟着收进历史记录（pair-keeper.js，/api/pairs），审片弹窗「这条不要了」挪完片子叫它；26：新建提示词让开用过的名字（改名走的旧名字、还有样片认它的；GET /api/filmed?new=1，filmed.js）：11-23 新建的镜头11 用了改名成 11-12 的旧名字，旧样片 11.mp4 算到它头上被锁；25：出过片的「另存成改N」不看审片、批注（11-23 晚他定）：写稿页照这一版改，改了头一回存就另存成下一版（POST /api/filmed 带着改好的字，filmed.js），提示词、素材都没变的不许存（另存、另存出来的一版存稿、PUT 回 422）；照审片批注另存挪进提示词页「⋯」；24：出过片的「另存成改N」不再照抄，交给 AI 照审片批注改出新的一版（11-23 他定；照审片批注另存，review-fork.js），照抄另存的口子 POST /api/filmed 拿掉了；23：拿掉对剧本（11-22 他定：以后都先写提示词；script-check.js、/api/builtin-ai、顶栏「内置 AI」都删了），新加的段一律先写提示词；22：出过片的提示词不能改，只能另存新的一版（11-22 他定；/api/filmed，filmed.js：存稿、PUT、DELETE、交给 AI 写完拦下，按批注改另存成下一版）；21：先写提示词的段（11-21 他定：没有剧本，先写自由稿，AI 照它提炼分镜、照镜头表写完；prompt-first.js）；20：交给 AI 写完（11-21 他定：没有 AI 铺底，人写好事件脚本，生成目标、分镜、素材这些 AI 一次写完；直接铺底、整理分镜并成「写完提示词」，pe-finish.js；新稿分镜一律先放分区）；19：写稿页分镜两种写法（合并、分区都留着，提示词里放挑中的那种；「AI 整理成分镜」「照X重写Y」两种任务，写稿资料记「镜头写法」；shot-styles.js）；18：批准出片时参考素材映射这一条照任务书写齐（正文指纹和 核对参考素材.py 同一算法），Codex 不再因登记对不上停下；17：写稿页「参考」（/api/prompts：各项目现在的、历史记录里的视频提示词，能按字找；prompt-lib.js）；16：认接力稿（一个镜头拆成前后两条出片：1_改6_前半条.txt、1_改8_后半条.txt，前半条、后半条各算一条，比整条稿新就不再摆整条稿；名字规则在 公用/核心.js）；15：照片子改剧本（对剧本写的批注带「改成」，项目自己照着改，剧本定稿照旧算数；写提示词时整镜删掉的，镜头表跟着删；script-check.js）；14：剧本「与AI继续沟通」（先和人商量，他说定稿才写回来；script-talk.js）；13：对剧本（定稿、审片批注和剧本对不上，自动写剧本批注；先 Codex 命令行，不行 DeepSeek 接口）；12：流水线不直接调 AI，一律给我提示词（11-15 他定）；11：用 AI 的地方都有两种（「AI 用」里选「给我提示词」，或者直接调；直接调 Claude、DeepSeek 开看得见的窗口，handoff.js）；10：资产页「从电脑里找」（/api/pc，pc-files.js）；9：自己交给 AI（任务复制出来贴进自己开的对话，回复写进 回复.md 或跑 reply 命令）；8：审片以后让 AI 出修改方案、照方案改（另存 _改N）；7：流水线「网盘」那一页（/api/wangpan/）；6：双模式草稿的冲突保护与正文/写稿记录联合保存；5：AI 任务
const STATIC = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };   // 通用工具 里只发这几种（.woff2：随软件带的字体，公用/字体）
const ONLINE_MS = 15 * 60e3;   // 这么久之内 AI 来等过，就算它在
const WAIT_MS = 4 * 60e3;      // 一次最多挂这么久，没有就让等的那头再来一次

const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]);
const KINDS = ['剧本', '提示词'];
const KIND_ARG = { 剧本: '剧本', 镜头表: '剧本', script: '剧本', 提示词: '提示词', 视频提示词: '提示词', prompt: '提示词' };
const kindOf = line => /(^|[\s/])提示词\//.test(line) ? '提示词' : '剧本';   // 批注文件在 提示词 文件夹里的算提示词，其余算剧本
const queue = { 剧本: [], 提示词: [] };   // 等 AI 改的请求，一行一条
const lastSeen = { 剧本: 0, 提示词: 0 };
const waiters = new Set();   // 正在等的 AI，各记着自己等哪几种
const online = k => [...waiters].some(w => w.kinds.includes(k)) || Date.now() - lastSeen[k] < ONLINE_MS;
const log = (...a) => console.log(new Date().toLocaleTimeString('zh-CN', { hour12: false }), ...a);
const httpErr = (status, msg) => Object.assign(new Error(msg), { status });
const Core = require(path.join(TOOLS, '公用', '核心.js'));   // 视频提示词的名字（RE_VP）：和页面、jobs.js 共用一份
const drafts = require('./draft-store.js')({ ROOT, RE_VP: Core.RE_VP, PF_FILE: Core.PF_FILES || Core.PF_FILE, frozen: abs => filmed.frozen(abs), twin: (abs, text, side) => filmed.twin(abs, text, side) });
const filmed = require('./filmed.js')({ ROOT, TOOLS, log, live: () => jobs.liveJobs(), withLocks: drafts.withLocks });   // 出过片的提示词不能改，只能另存新的一版（11-22 他定）
const bin = require('./recycle.js');   // 送回收站：没出片的提示词删掉、没出片那一版用过的批注，不进历史记录（12-08 他定）
const jobs = require('./jobs.js')({ ROOT, TOOLS, log, withFileLocks: drafts.withLocks, filmed, recycle: bin.send });   // AI 任务与页面共用文件锁
const pc = require('./pc-files.js')({ ROOT, log, resolveParts, withLocks: drafts.withLocks });   // 资产页「从电脑里找」：整台电脑找图、复制进项目（11-14 加）
const lib = require('./prompt-lib.js')({ ROOT, TOOLS, log });   // 写稿页「参考」：各项目现在的、历史记录里的视频提示词，挑一条摆在旁边（11-19 加）
const naming = require('./naming-patrol.js')({ ROOT, TOOLS, log, withLocks: drafts.withLocks });   // 名字巡逻：隔五分钟扫一遍项目文件夹，名字、位置不合规矩的列在流水线顶栏（11-26 加）
const pairs =require('./pair-keeper.js')({ ROOT, TOOLS, filmed, log, withLocks: drafts.withLocks });   // 提示词和它出的样片同进同出：谁挪了一样，另一样跟着收进历史记录（11-26 加）
const assetSync = require('./asset-sync.js')({ ROOT, TOOLS, jobs, filmed, withLocks: drafts.withLocks, log });   // 资产改了自动核对：盯着资产，后台静默对用到它的、没出过片的提示词（12-02 加）
const pdf = require('./pdf.js')({ PORT, log });   // 写稿页「导出 PDF」：在看不见的浏览器里打成 A4 PDF，存进「下载\提示词PDF」（12-07 加）
const pfIntake = require('./pf-intake.js')({ ROOT, TOOLS, log, withLocks: drafts.withLocks });   // 小说改编的剧本送进流水线：一集一段当初步剧本收进来，动过的段不碰（12-14 加）
/* 流水线「网盘」那一页：项目文件夹在阿里云网盘上的那一份（通用工具\网盘同步\网盘管理.js）。没装好不碍别的 */
let wangpan = null;
try { wangpan = require(path.join(TOOLS, '网盘同步', '网盘管理.js'))({ local: path.join(ROOT, '项目'), log }); }
catch (e) { log('网盘那一页没装上：' + e.message); }
/* 小说改编（通用工具\改编工作台）：后台单开一个子进程，这里只转发 /api/adapt/…；书在 项目\.改编。没装好不碍别的 */
let adapt = null;
try { adapt = require(path.join(TOOLS, '改编工作台', 'server', '接入.cjs'))({ ROOT, log, jobs, port: PORT }); }   // 12-14：它叫 AI 一律交给这里的 AI 任务（jobs 挂上事「改编」，后台照 PORT 来交）
catch (e) { log('小说改编没装上：' + e.message); }

function send(res, status, body, headers) {
  const h = { 'Cache-Control': 'no-store', ...headers };
  // 页面只许自己套自己（流水线里同源的框照样能套）：别的网页套不进框，骗不了人去点（12-13 加）
  if (/^text\/html/i.test(h['Content-Type'] || '')) Object.assign(h, { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'" });
  res.writeHead(status, h);
  res.end(body);
}
const json = (res, obj) => send(res, 200, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
const mtimeOf = st => Math.floor(st.mtimeMs);

/* 地址里的路径只能落在总文件夹里面：每一节不许是 . 、..，不许有 Windows 文件名里不许有的字 */
const badSeg = s => /^\.+$|[<>:"\\/|?*\u0000-\u001f]|[. ]$/.test(s);
function resolveParts(raw, decoded) {
  const parts = raw.split('/').filter(Boolean).map(s => decoded ? s : decodeURIComponent(s));
  for (const p of parts) if (badSeg(p)) throw httpErr(400, '路径不对：' + p);
  return path.join(ROOT, ...parts);
}
const exists = p => fsp.stat(p).then(() => true, () => false);
async function readBody(req, limit) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw httpErr(413, '太大了'); chunks.push(c); }
  return Buffer.concat(chunks);
}

/* ---------- 读写文件：照着页面里 FS 的几样用法 ---------- */
async function onFs(req, res, url) {
  const abs = resolveParts(url.pathname.slice('/api/fs'.length));
  const q = url.searchParams;
  if (req.method === 'POST' && q.has('draft')) {
    let body;
    try { body = JSON.parse((await readBody(req, 8 * 1024 * 1024)).toString('utf8')); }
    catch (e) { if (e.status) throw e; throw httpErr(400, '草稿保存请求不是有效 JSON'); }
    return json(res, await drafts.save(abs, body));
  }
  if (req.method === 'GET' && q.has('list')) {
    const ents = await fsp.readdir(abs, { withFileTypes: true });
    const out = ents.filter(e => e.isFile() || e.isDirectory()).map(e => ({ name: e.name, kind: e.isDirectory() ? 'directory' : 'file' }));
    if (q.has('t')) await Promise.all(out.map(async o => {   // ?list&t：文件带上修改时间（流水线要比先后：提示词是不是剧本定稿以前写的）
      if (o.kind === 'file') { try { o.mtime = mtimeOf(await fsp.stat(path.join(abs, o.name))); } catch (e) { o.mtime = 0; } }
    }));
    return json(res, out);
  }
  if (req.method === 'GET') {
    return drafts.withLocks([abs], async () => {
      const fh = await fsp.open(abs, 'r');
      try {
        const st = await fh.stat();
        if (!st.isFile()) throw httpErr(404, '不是文件');
        if (q.has('stat')) return json(res, { mtime: mtimeOf(st), size: st.size });
        return send(res, 200, await fh.readFile(), { 'Content-Type': 'application/octet-stream', 'X-Mtime': String(mtimeOf(st)) });
      } finally { await fh.close(); }
    });
  }
  if (req.method === 'PUT') {
    const buf = await readBody(req, 200 * 1024 * 1024);
    return drafts.withLocks([abs], async () => {
      await filmed.checkArchive(abs);
      const why = await filmed.frozen(abs);   // 出过片的视频提示词：字一样的照存，改了的拦下（11-22）
      const same = why ? '' : await filmed.twin(abs, buf.toString('utf8'));   // 出过片另存出来的一版：字和素材又和出片的那一版一样，不存（11-23 晚）
      if ((why || same) && !(await fsp.readFile(abs).catch(() => null))?.equals(buf)) throw httpErr(why ? 423 : 422, why || same);
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      const tmp = abs + '.antou-tmp';   // 先写在旁边，写完再换上，原处不会留半截文件
      try {
        await fsp.writeFile(tmp, buf);
        if (req.headers['if-none-match'] === '*') {
          // 链接只在目标不存在时成功；先检查存在再 rename 会覆盖并发创建的文件。
          try { await fsp.link(tmp, abs); }
          catch (e) { if (e.code === 'EEXIST') throw httpErr(412, '文件已经存在，未覆盖'); throw e; }
          await fsp.unlink(tmp);
        } else await fsp.rename(tmp, abs);
      } catch (e) { await fsp.unlink(tmp).catch(() => {}); throw e; }
      const st = await fsp.stat(abs);
      return json(res, { mtime: mtimeOf(st), size: st.size });
    });
  }
  if (req.method === 'POST' && q.has('mkdir')) { await fsp.mkdir(abs, { recursive: true }); return json(res, { ok: true }); }
  /* 改名、挪地方：?move=总文件夹里的新路径（用 / 隔开）；那里已经有了就不动 */
  if (req.method === 'POST' && q.has('move')) {
    const dest = resolveParts(q.get('move'), true);
    if (abs === ROOT || dest === ROOT) throw httpErr(400, '总文件夹不能改名');
    return drafts.withLocks([abs, dest], async () => {
      await fsp.stat(abs);
      if (dest.toLowerCase() !== abs.toLowerCase() && await exists(dest)) throw httpErr(409, '那里已经有同名的了');
      await filmed.checkArchive(dest, abs);
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.rename(abs, dest);
      log('改名：' + path.relative(ROOT, abs) + ' → ' + path.relative(ROOT, dest));
      return json(res, { ok: true });
    });
  }
  /* 在资源管理器里显示：打开所在的文件夹，选中它 */
  if (req.method === 'POST' && q.has('reveal')) {
    await fsp.stat(abs);
    spawn('explorer.exe', ['/select,' + abs], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    return json(res, { ok: true });
  }
  /* 送回收站（12-08 他定：没出片的提示词删掉时不进历史记录）：?recycle，body {"names": [这一层里的名字]}。
     出过片的视频提示词不送（和删一样拦）；文件夹只送批注截图。回 { 送走: [名字], 没送走: [{ name, why }] } */
  if (req.method === 'POST' && q.has('recycle')) {
    let body;
    try { body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8')); }
    catch (e) { if (e.status) throw e; throw httpErr(400, '送回收站的请求不是有效 JSON'); }
    const names = Array.isArray(body && body.names) ? [...new Set(body.names.map(String))] : [];
    if (!names.length || names.some(badSeg)) throw httpErr(400, '要说清送哪几样');
    const list = names.map(n => path.join(abs, n));
    return drafts.withLocks(list, async () => {
      for (const p of list) {
        const st = await fsp.stat(p).catch(() => { throw httpErr(404, '不在了：' + path.basename(p)); });
        if (st.isDirectory() ? !/_批注截图$/.test(path.basename(p)) : !st.isFile()) throw httpErr(400, '只送文件和批注截图：' + path.basename(p));
        const why = st.isFile() ? await filmed.frozen(p) : '';
        if (why) throw httpErr(423, why);
      }
      const r = await bin.send(list);
      log('送回收站：' + path.relative(ROOT, abs) + ' 里的 ' + r.送走.map(p => path.basename(p)).join('、') + (r.没送走.length ? '；没送走 ' + r.没送走.map(x => path.basename(x.path)).join('、') : ''));
      return json(res, { 送走: r.送走.map(p => path.basename(p)), 没送走: r.没送走.map(x => ({ name: path.basename(x.path), why: x.why })) });
    });
  }
  if (req.method === 'DELETE') {
    const st = await fsp.stat(abs);
    if (st.isDirectory()) {   // 文件夹只删空的（比如批注截图删光以后）
      if ((await fsp.readdir(abs)).length) throw httpErr(409, '文件夹里还有东西，不删');
      await fsp.rmdir(abs);
      return json(res, { ok: true });
    }
    if (!st.isFile()) throw httpErr(400, '只删文件');
    const why = await filmed.frozen(abs);   // 出过片的视频提示词不删（11-22）
    if (why) throw httpErr(423, why);
    await fsp.unlink(abs);
    return json(res, { ok: true });
  }
  throw httpErr(405, '不支持');
}

/* ---------- 交给 AI：页面排进来，AI 挂着等 ---------- */
/* 只等一种的先拿走自己那种，两种都等的拿剩下的 */
function deliver() {
  for (const w of [...waiters].sort((a, b) => a.kinds.length - b.kinds.length)) {
    const lines = w.kinds.flatMap(k => queue[k].splice(0));
    if (!lines.length) continue;
    w.done(200, lines.join('\n'));
    log(`交到 AI 手上（等${w.kinds.join('、')}的）：` + lines.join(' ｜ '));
  }
}
async function onAi(req, res, url) {
  if (req.method === 'POST' && url.pathname === '/api/ai') {
    const lines = (await readBody(req, 1e6)).toString('utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (const l of lines) { const q = queue[kindOf(l)]; if (!q.includes(l)) q.push(l); }
    const on = lines.length > 0 && lines.every(l => online(kindOf(l)));   // 交出的这一种有 AI 在等才算在
    log((on ? '点了交给 AI 改：' : '点了交给 AI 改（AI 没在等，先排着）：') + lines.join(' ｜ '));
    deliver();
    return json(res, { online: on, queued: queue.剧本.length + queue.提示词.length });
  }
  if (req.method === 'GET' && url.pathname === '/api/ai/wait') {
    const k = url.searchParams.get('kind');
    if (k !== null && !KINDS.includes(k)) throw httpErr(400, '批注只分 剧本、提示词 两种');
    const w = { over: false, kinds: k ? [k] : KINDS };
    const seen = () => { for (const x of w.kinds) lastSeen[x] = Date.now(); };
    const end = () => { w.over = true; clearTimeout(timer); waiters.delete(w); seen(); };
    w.done = (status, body) => { if (w.over) return; end(); send(res, status, body, { 'Content-Type': 'text/plain; charset=utf-8' }); };
    const timer = setTimeout(() => w.done(204, ''), WAIT_MS);
    res.on('close', () => { if (!w.over) end(); });
    waiters.add(w); seen();
    deliver();
    return;
  }
  throw httpErr(404, '没有这个接口');
}

async function handle(req, res) {
  try {
    if (!HOSTS.has(req.headers.host || '')) throw httpErr(403, 'Host 不对');
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      // 只认自己页面发来的：别的网页加不了这个头
      if (req.headers['x-antou'] !== '1') throw httpErr(403, '缺少 X-Antou');
      const origin = req.headers.origin;
      if (origin && !HOSTS.has(origin.replace(/^https?:\/\//, ''))) throw httpErr(403, 'Origin 不对');
      if (url.pathname === '/api/ping') return json(res, { root: path.basename(ROOT), v: VERSION, abs: ROOT, draftSave: true, wangpan: !!wangpan });
      if (url.pathname === '/api/fs' || url.pathname.startsWith('/api/fs/')) return await onFs(req, res, url);
      if (url.pathname.startsWith('/api/ai')) return await onAi(req, res, url);
      if (url.pathname === '/api/job' || url.pathname.startsWith('/api/job/') || url.pathname === '/api/jimeng') return await jobs.handle(req, res, url, { json, readBody, httpErr });
      if (url.pathname === '/api/pc') return await pc.handle(req, res, url, { json, readBody });
      if (url.pathname === '/api/prompts') return await lib.handle(req, res, url, { json });
      if (url.pathname === '/api/filmed') return await filmed.handle(req, res, url, { json, readBody });
      if (url.pathname === '/api/pairs') return await pairs.handle(req, res, url, { json });
      if (url.pathname === '/api/asset-sync') return await assetSync.handle(req, res, url, { json });
      if (url.pathname === '/api/naming') return await naming.handle(req, res, url, { json, readBody });
      if (url.pathname === '/api/pdf') return await pdf.handle(req, res, url, { json, readBody });
      if (url.pathname === '/api/pf-intake') return await pfIntake.handle(req, res, url, { json, readBody, httpErr });
      if (url.pathname.startsWith('/api/wangpan/')) { if (!wangpan) throw httpErr(404, '网盘那一页没装上，看服务的输出'); return await wangpan.handle(req, res, url); }
      if (url.pathname === '/api/adapt' || url.pathname.startsWith('/api/adapt/')) { if (!adapt) throw httpErr(503, '小说改编没装上，看服务的输出'); return await adapt.handle(req, res, url); }
      throw httpErr(404, '没有这个接口');
    }
    const p = decodeURIComponent(url.pathname);
    if (req.method === 'GET' && (p === '/' || p === '/项目管理.html')) return send(res, 200, await fsp.readFile(PAGE), { 'Content-Type': 'text/html; charset=utf-8' });
    /* 通用工具 里的页面（流水线各步）和它们用的脚本、样式：原样发出去，只读 */
    if (req.method === 'GET' && p.startsWith('/通用工具/')) {
      const parts = p.split('/').filter(Boolean).slice(1);
      for (const s of parts) if (badSeg(s)) throw httpErr(400, '路径不对：' + s);
      const type = STATIC[path.extname(parts[parts.length - 1] || '').toLowerCase()];
      if (!type) throw httpErr(404, '通用工具 里只发页面、脚本和样式');
      return send(res, 200, await fsp.readFile(path.join(TOOLS, ...parts)), { 'Content-Type': type + '; charset=utf-8' });
    }
    throw httpErr(404, '这里只放 项目管理.html 和 通用工具 里的页面');
  } catch (e) {
    const status = e.status || (['ENOENT', 'ENOTDIR'].includes(e.code) ? 404 : e instanceof URIError ? 400 : 500);
    if (status >= 500) log('出错：', e.message);
    if (!res.headersSent) send(res, status, e.message || String(e), { 'Content-Type': 'text/plain; charset=utf-8' });
    else res.destroy();
  }
}

function serve() {
  ['127.0.0.1', '::1'].forEach((host, i) => {
    const server = http.createServer(handle);
    server.requestTimeout = 0;   // AI 挂着等的请求不能被掐断
    server.on('error', e => {
      if (i) return;   // 没有 IPv6 就算了
      console.error(e.code === 'EADDRINUSE' ? `端口 ${PORT} 已经被占了，可能别的会话开着项目管理服务` : e.message);
      process.exit(1);
    });
    server.listen(PORT, host, () => { if (!i) { log(`项目管理联动：http://localhost:${PORT}/　总文件夹 ${ROOT}`); pairs.watch({ also: assetSync.onRel }); assetSync.begin(); } });   // 开好了就盯着提示词和样片（同进同出）；资产改了自动核对一起听这个 fs.watch
  });
}

/* ---------- AI 这头 ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
function get(pathname, timeout) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: pathname, timeout, headers: { 'X-Antou': '1', Host: `127.0.0.1:${PORT}` } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8').trim() }));
      res.on('error', reject);
    });
    if (timeout) req.on('timeout', () => req.destroy(new Error('没有回音')));   // 挂着等批注的不限时
    req.on('error', reject);
  });
}
function post(pathname, text) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.from(text || '', 'utf8');
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method: 'POST', headers: { 'X-Antou': '1', Host: `127.0.0.1:${PORT}`, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': buf.length } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8').trim() }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(buf);
  });
}
/* 交给 AI 等回复的任务（给我提示词、Claude 桌面版、DeepSeek 窗口），AI 做完告诉这边：node server.js reply <任务号> [回复文件]。
   不带回复文件，服务去看这一回该写的那个回复文件（回复.md，核图这类是 回复_核图.md）。等这边落完盘才回话：收到了、格式不对（改好再跑一次）、没接上 */
async function reply(id, file) {
  if (!/^[a-z0-9]+$/.test(id || '')) { console.error('要写任务号：node server.js reply <任务号> [回复文件]'); return 3; }
  let text = '';
  if (file) { try { text = fs.readFileSync(path.resolve(file), 'utf8'); } catch (e) { console.error('读不了回复文件：' + e.message); return 3; } }
  let r;
  try { r = await post('/api/job/' + id + '?reply', text); } catch (e) { console.error(`项目管理服务没开着（端口 ${PORT}）：${e.message}。回复文件留着就行，服务开起来会接着收`); return 2; }
  let j = null;
  try { j = JSON.parse(r.text); } catch (e) { /* 不是 JSON：照原样说 */ }
  if (r.status !== 200 || !j) { console.error('项目没接上：' + r.text); return 3; }
  if (j.格式错) { console.error('项目还没接上：' + j.格式错 + '。改好以后（回复照任务书「回复的格式」写），再跑一次这一句'); return 4; }
  if (j.状态 === '做完') { console.log('项目收到了：' + j.结果); return 0; }
  if (j.状态 === '没成' || j.状态 === '停了') { console.error('项目没接上：' + (j.错误 || j.状态)); return 3; }
  console.log('项目收到了，还在存盘，结果在页面上看'); return 0;
}
/* AI 在对话里接着改视频提示词（11-28 他定：「每次修改都直接改流水线」；chat-edit.js）：node server.js 改 <提示词文件> <这回要改什么（一句话，或者写着它的文件）>。
   开一个「照对话改提示词」，等它备好任务书，打印任务书、回复文件和交回去那一句（reply）。同一条有别的任务在做、在等回复的：先说清，不开 */
async function revise(file, ask) {
  if (!file || !String(ask || '').trim()) { console.error('要写：node server.js 改 <提示词文件> <这回要改什么（一句话，或者写着它的文件）>'); return 3; }
  let parts;
  try { parts = relParts(file); } catch (e) { console.error(e.message); return 3; }
  if (fileKind(parts) !== '提示词' || parts.length !== 4 || !/^第[0-9-]+段$/.test(parts[2])) { console.error('这一份不是哪一段的视频提示词：' + parts.join('/')); return 3; }
  const [项目, , dir, 名] = parts, 段 = dir.slice(1, -1), enc = encodeURIComponent, askFile = path.resolve(String(ask));
  let 要求 = String(ask);
  if (fs.existsSync(askFile) && fs.statSync(askFile).isFile()) {   // 写在文件里的：UTF-8（带不带 BOM 都行），PowerShell 写成 UTF-16 的也认
    const buf = fs.readFileSync(askFile), t = buf[0] === 0xFF && buf[1] === 0xFE ? buf.slice(2).toString('utf16le') : buf.toString('utf8');
    要求 = t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t;
  }
  const ask0 = async (url) => { const r = await get(url, 5000); if (r.status !== 200) throw new Error(r.text || String(r.status)); return JSON.parse(r.text); };
  let list, 最新 = 名;
  try { list = (await ask0('/api/job?p=' + enc(项目))).jobs || []; }
  catch (e) { console.error(`项目管理服务没开着（端口 ${PORT}）：先开流水线，再跑一次这一句（${e.message}）`); return 2; }
  try { 最新 = (await ask0('/api/filmed?p=' + enc(项目) + '&s=' + enc(段) + '&n=' + enc(名))).最新 || 名; } catch (e) { /* 认不出哪版最新：照点的这一版，开的时候再查 */ }
  const busy = list.find(x => (x.状态 === '排队' || x.状态 === '在做') && x.段 === 段 && (x.名 === 名 || x.名 === 最新));
  if (busy) {
    const m = busy.交给 && busy.交给.等 ? await ask0('/api/job/' + busy.id + '?msg').catch(() => null) : null;
    if (m && m.回复) console.error('这一条还有「' + busy.标题 + '」在等 AI 回复（任务号 ' + busy.id + '）：先把那一回交上。照任务书 ' + path.join(path.dirname(m.回复), '任务书.md')
      + ' 写回复，存进 ' + m.回复 + '，再跑 node "' + __filename.replace(/\\/g, '/') + '" reply ' + busy.id);
    else console.error('这一条还有「' + busy.标题 + '」' + (busy.状态 === '排队' ? '排着队' : '在做') + '（任务号 ' + busy.id + '）：等它做完再改');
    return 4;
  }
  let j;
  try {
    const r = await post('/api/job', JSON.stringify({ 事: '照对话改提示词', 渠道: '自己交给 AI', 项目, 段, 名, 要求 }));
    if (r.status !== 200) throw new Error(r.text);
    j = JSON.parse(r.text);
  } catch (e) { console.error('没开成：' + e.message); return 3; }
  for (let i = 0; i < 600; i++) {   // 一般一两秒就备好任务书；排着队的最多等三分钟
    const m = await ask0('/api/job/' + j.id + '?msg').catch(() => null);
    if (m && m.回复) {
      const now = await ask0('/api/job/' + j.id).catch(() => j);
      console.log('开好了：' + m.标题 + '（任务号 ' + j.id + '）' + (now.名 && now.名 !== 名 ? '。「' + 名 + '」不是最新一版，改的是「' + now.名 + '」' : ''));
      console.log('任务书：' + path.join(path.dirname(m.回复), '任务书.md'));
      console.log('照任务书写好回复（只要「回复的格式」那几块，用 UTF-8），存进：' + m.回复);
      console.log('写好跑这一句交回流水线：node "' + __filename.replace(/\\/g, '/') + '" reply ' + j.id);
      return 0;
    }
    const s = await ask0('/api/job/' + j.id).catch(() => null);
    if (s && !['排队', '在做'].includes(s.状态)) { console.error('没开成：' + (s.错误 || s.结果 || s.状态)); return 3; }
    await sleep(300);
  }
  console.error('任务开了（任务号 ' + j.id + '），一直没轮到：同一份稿还有别的任务在做，在流水线「后台任务」里看');
  return 4;
}
/* 服务开着就返回 { root, v }（改前开的没有 v）；端口上是别的程序返回 {}；没开返回 null */
async function ping() {
  let r;
  try { r = await get('/api/ping', 3000); } catch (e) { return null; }
  try { return r.status === 200 ? JSON.parse(r.text) : {}; } catch (e) { return {}; }
}
const OLD_NOTE = '（服务是改前开的，两种批注还是一起收；等没人在等批注时重开一次才分开）';

/* 挂着等，收到就打印出来退出 */
async function wait(arg) {
  const kind = KIND_ARG[arg];
  if (arg && !kind) { console.error(`不认识「${arg}」：写 剧本 或 提示词，不写就两种都等`); return 3; }
  if (kind) { const p = await ping(); if (p && p.root && !p.v) console.error(OLD_NOTE); }
  const url = '/api/ai/wait' + (kind ? '?kind=' + encodeURIComponent(kind) : '');
  let downSince = 0;
  for (;;) {
    try {
      const r = await get(url);
      downSince = 0;
      if (r.status === 200 && r.text) { console.log(r.text); return 0; }
      if (r.status !== 204) { console.error(`项目管理服务回了 ${r.status}：${r.text}`); return 3; }
    } catch (e) {
      downSince = downSince || Date.now();
      if (Date.now() - downSince > 60e3) { console.error(`项目管理服务没开着（端口 ${PORT}），先跑 node server.js open`); return 2; }
      await sleep(2000);
    }
  }
}

/* 文件写成完整路径、项目/项目名/…、项目名/… 都行，换成页面认的 项目名/… */
function relParts(file) {
  const home = path.join(ROOT, '项目');
  const tries = path.isAbsolute(file) ? [file] : [path.join(ROOT, file), path.join(home, file), path.resolve(file)];
  const abs = tries.find(p => fs.existsSync(p) && fs.statSync(p).isFile());
  if (!abs) throw new Error('没找到这个文件：' + file);
  let rel = path.relative(home, abs);
  if (rel.startsWith('..')) rel = path.relative(ROOT, abs);   // 还没挪进 项目 的旧项目
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('这个文件不在 ' + ROOT + ' 里：' + file);
  return rel.split(path.sep);
}
/* 页面里批这几样：剧本、镜头表，各段的视频提示词，还有审片的视频、图片批注的图 */
function fileKind(parts) {
  const name = parts[parts.length - 1];
  if (parts[1] === '定稿的剧本' && /\.docx$/i.test(name)) return '剧本';
  if (parts[1] === '提示词' && Core.RE_VP.test(name) && parts.slice(2, -1).some(d => /第.+段/.test(d))) return '提示词';   // 照镜头号起名的 1-5.txt……；老稿 视频提示词.txt、视频提示词_02.txt……
  if (/\.(mp4|m4v|mov|webm)$/i.test(name)) return '审片';
  if (/\.(png|jpe?g|webp|gif|avif)$/i.test(name)) return '图片';
  return null;
}
/* 会话开在 项目\项目名 里，就直接打开这个项目 */
function cwdProject() {
  const rel = path.relative(path.join(ROOT, '项目'), process.cwd());
  const name = !rel || rel.startsWith('..') || path.isAbsolute(rel) ? '' : rel.split(path.sep)[0];
  return name && fs.existsSync(path.join(ROOT, '项目', name)) ? name : '';
}
/* 服务没开就开起来（开在后台，这条命令退出后它还在），再打印网址 */
async function open(file) {
  let hash = '', kind = '', pj = cwdProject();
  if (file) {
    const parts = relParts(file);
    kind = fileKind(parts);
    if (!kind) { console.error('项目管理里只批剧本、镜头表、各段的视频提示词、视频和图片，这一份不在里面：' + parts.join('/')); return 3; }
    if (!fs.existsSync(path.join(ROOT, '项目', parts[0]))) { console.error('流水线只认 项目 下面的项目，这一份不在里面：' + parts.join('/')); return 3; }
    pj = parts[0];
    hash = '#open=' + parts.slice(1).map(encodeURIComponent).join('/');   // 流水线打开这个项目，把这一份盖上来看
  }
  let p = await ping();
  if (!p) {
    spawn(process.execPath, [__filename], { cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true }).unref();   // cwd 放总文件夹：不占着项目文件夹
    for (let i = 0; i < 40 && !(p = await ping()); i++) await sleep(250);
  }
  if (!p) { console.error(`项目管理服务没开起来（端口 ${PORT}）`); return 2; }
  if (p.root !== path.basename(ROOT)) { console.error(`端口 ${PORT} 被别的程序占着`); return 2; }
  if (!p.v) console.error(OLD_NOTE);
  else if (p.v < VERSION) console.error(`（开着的服务是改前开的第 ${p.v} 版，这份是第 ${VERSION} 版：新加的页面（比如小说改编）在它上面用不了。等没人在等批注、没有 AI 任务在跑时，结束端口 ${PORT} 上的这个 node，再跑一次 open）`);
  console.log(`http://localhost:${PORT}/${encodeURI('通用工具/流水线/总览.html')}${pj ? '?p=' + encodeURIComponent(pj) : ''}${hash}`);
  if (kind === '审片' || kind === '图片') console.log(`（${kind}的批注不排队：用户点「交给 AI」复制一句话，贴进对话）`);
  else console.log(`等批注：node "${__filename.replace(/\\/g, '/')}" wait${kind ? ' ' + kind : ''}`);
  return 0;
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'wait') wait(arg).then(code => process.exit(code));
else if (cmd === 'open') open(arg).then(code => process.exit(code), e => { console.error(e.message); process.exit(3); });
else if (cmd === 'reply') reply(arg, process.argv[4]).then(code => process.exit(code), e => { console.error(e.message); process.exit(3); });
else if (cmd === '改') revise(arg, process.argv[4]).then(code => process.exit(code), e => { console.error(e.message); process.exit(3); });
else serve();

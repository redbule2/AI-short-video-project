'use strict';
/* 云上的视频教程（正式版，2026-12-02 他定的）
   - 课表和钥匙放 video8 服务器（/api/tutorial/…）：登录了、账号没停用就能看。钥匙拿到存 72 小时（服务器说多久就多久），
     过了要联网再要一回（服务器那时再核一遍账号）。钥匙缓存加密存在本机（main.js 给的 keyCache，用 safeStorage）。
   - 加密的片子放阿里云 OSS 的公开地址：文件锁着，谁下了也打不开。先导片、介绍这类课外的片子不加密，页面直接放地址。
   - 边看边下：播放器要哪一块先下哪一块，后台接着把整份下完。下的放工作文件夹「通用工具\教程下载\编号.加密视频」，
     没下完的旁边有一份「….下载中」记着下了哪几块，软件关了下回接着下；下完的不再下。
     作者自己电脑上原地就有这一份（通用工具\套\课\课.加密视频，钥匙号一样）的，直接放原地那一份。
   - 发课（服务器说 canPublish 的账号，就是作者）：第N课先锁好（新锁的钥匙记进本机钥匙本），传上 OSS（作者电脑上的 rclone），再登记到服务器。
     课的文件夹里的「素材」「提示词」跟着一起传（lib/lesson-packs.js），看课的人能下。
   用到的：lib/lessons.js（文件的样子）、lib/lesson-packs.js（配套下载）；main.js 接线；测试 node 通用工具/测试/云上教程_测试.cjs */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const L = require('./lessons.js');
const { safeName, summary } = require('./lesson-packs.js');
const { writeAtomic } = require('./settings.js');

const CACHE = '教程下载';              // 工作文件夹「通用工具」下面放下载的那个文件夹（不进 git）
const PART = '.下载中';
const CATALOG_FILE = '教程课表.json';   // 上回拿到的课表（没有钥匙）：连不上服务器时照它摆
const WORKERS = 3;                     // 后台同时下几块
const RE_ID = /^[0-9a-f]{32}$/;
const RE_LESSON = /^第\s*(\d+)\s*课(?:[_\s·.、-]+(.*))?$/;
const msgOf = r => (r && r.data && r.data.message) || '';

/* 服务器给的课表认一遍：认不出的那一课不摆 */
function fixCatalog(d) {
  const lessons = (d && Array.isArray(d.lessons) ? d.lessons : []).filter(l => l && RE_ID.test(l.id) && safeName(l.course) && safeName(l.dir) && safeName(l.title)
    && Number.isInteger(l.no) && l.no >= 0 && Number.isSafeInteger(l.size) && l.size > 0 && /^https:\/\//.test(l.url || ''))
    .map(l => ({ id: l.id, course: l.course, no: l.no, dir: l.dir, title: l.title, locked: !!l.locked, size: l.size, url: l.url }));
  return { canPublish: !!(d && d.canPublish), validHours: Number(d && d.validHours) > 0 ? Number(d.validHours) : 72, lessons };
}
/* 下了哪几块：一块一个字节（几百块，存成 base64 不费事） */
const packHave = have => Buffer.from(have).toString('base64');
function unpackHave(s, n) {
  const have = new Uint8Array(n);
  try { const b = Buffer.from(String(s || ''), 'base64'); for (let i = 0; i < n && i < b.length; i++) have[i] = b[i] ? 1 : 0; } catch (e) { /* 当没下过 */ }
  return have;
}

/* ask(method, 路径, opts) → { ok, status, data }（lib/auth.js 的 tutorial，status 0 是连不上）
   fetchRange(地址, 起, 止) → Buffer；check(地址) → { status, size }；upload(文件, 云上的名字, 进度) / remove(云上的名字)：rclone
   keyCache：{ read() → { 编号: { key, until } }, write(obj) }（加密存）；keyBook() / saveKey(编号, 钥匙, 课)：作者本机的钥匙本
   work() → 工作文件夹；dataDir：放课表的地方；publicUrl(云上的名字) → 公开地址
   sourceRoot() → 作者放没加密原片的文件夹（AGENTS.md：E:\未加密视频教程，从「通用工具」起照原样摆；设置里记着上回挑的）
   packs：lib/lesson-packs.js 的 makePacks（每课的素材、提示词） */
function makeCloud({ ask, fetchRange, check, upload, remove, keyCache, keyBook, saveKey, work, dataDir, publicUrl, packs, sourceRoot = () => '', log, now = () => Date.now() }) {
  let catalog = { canPublish: false, validHours: 72, lessons: [] };
  try { catalog = fixCatalog(JSON.parse(fs.readFileSync(path.join(dataDir, CATALOG_FILE), 'utf8'))); catalog.canPublish = false; } catch (e) { /* 头一回 */ }
  const byId = () => new Map(catalog.lessons.map(l => [l.id, l]));
  const downloads = new Map();   // 编号 → 下载
  const jobs = new Map();        // 正在发的课（套/课）→ 说到哪一步了
  const cacheDir = () => path.join(work(), '通用工具', CACHE);
  const sourceOf = l => path.join(work(), '通用工具', l.course, l.dir, l.dir + L.EXT);

  /* ---------- 课表 ---------- */
  async function list() {
    const r = await ask('GET', '/api/tutorial/lessons');
    let offline = false;
    if (r.ok && r.data && r.data.success) {
      catalog = fixCatalog(r.data.data);
      try { writeAtomic(path.join(dataDir, CATALOG_FILE), JSON.stringify({ ...catalog, canPublish: false }, null, 1)); } catch (e) { log.warn('课表没存下', { message: e.message }); }
      sweep();
    } else if (r.status === 0) offline = true;
    else return { ok: false, message: msgOf(r) || `问课表出错了（${r.status}）` };
    return { ok: true, offline, canPublish: !offline && catalog.canPublish, lessons: catalog.lessons.map(l => ({ ...l, url: l.locked ? '' : l.url, local: stateOf(l) })) };
  }
  /* 课表上没有了的（作者更新了这一课，换了一份新的；或者撤了）：本机下过的那一份删掉，别占地方。只认「编号.加密视频」这样的文件 */
  function sweep() {
    const keep = new Set(catalog.lessons.map(l => l.id));
    let names = [];
    try { names = fs.readdirSync(cacheDir()); } catch (e) { return; }
    for (const n of names) {
      const m = /^([0-9a-f]{32})\.加密视频(\.下载中)?$/.exec(n), d = m && downloads.get(m[1]);
      if (!m || keep.has(m[1]) || (d && d.busy())) continue;   // 正在下的先不动，下回再清
      downloads.delete(m[1]);
      try { fs.rmSync(path.join(cacheDir(), n), { force: true }); log.info('删了课表上没有了的旧下载', { 文件: n }); } catch (e) { log.warn('旧下载没删掉', { 文件: n, message: e.message }); }
    }
  }
  /* 本机有没有：full 下完了、part 下了一部分（percent）、none 没下 */
  function stateOf(l) {
    if (!l.locked) return { state: 'none', percent: 0 };
    const d = downloads.get(l.id);
    if (d && d.ready()) return d.progress();
    const file = path.join(cacheDir(), l.id + L.EXT);
    try {
      if (fs.existsSync(file + PART)) { const s = JSON.parse(fs.readFileSync(file + PART, 'utf8')); const n = Math.ceil((s.plain || 0) / (s.chunk || 1)); const got = unpackHave(s.have, n).reduce((a, b) => a + b, 0); return { state: 'part', percent: n ? Math.floor(got * 100 / n) : 0 }; }
      if (fs.statSync(file).size === l.size) return { state: 'full', percent: 100 };
    } catch (e) { /* 没有 */ }
    try { if (fs.statSync(sourceOf(l)).size === l.size) return { state: 'full', percent: 100 }; } catch (e) { /* 没有 */ }
    return { state: 'none', percent: 0 };
  }

  /* ---------- 钥匙：缓存里没过期的 → 作者本机的钥匙本 → 问服务器（拿到存 validHours 小时） ---------- */
  async function keyOf(id) {
    const cache = keyCache.read() || {}, c = cache[id];
    if (c && c.until > now()) return c.key;
    const own = (keyBook()[id] || {}).钥匙;
    if (own) return own;
    const r = await ask('GET', `/api/tutorial/lessons/${id}/key`);
    const d = r.ok && r.data && r.data.success && r.data.data;
    if (d && d.key) {
      const hours = Number(d.validHours) > 0 ? Number(d.validHours) : catalog.validHours;
      for (const k of Object.keys(cache)) if (!(cache[k].until > now())) delete cache[k];
      cache[id] = { key: d.key, until: now() + hours * 3600e3 };
      keyCache.write(cache);
      return d.key;
    }
    if (r.status === 403) { keyCache.write({}); throw new Error(msgOf(r) || '账号停用了，不能再看'); }
    if (r.status === 401) throw new Error('登录过期了，重新登录后再看');
    if (r.status === 404) throw new Error('服务器上没有这一课了');
    if (r.status === 0) throw new Error(c ? '钥匙过期了（拿到后 ' + catalog.validHours + ' 小时内能离线看）：联上网再看' : '连不上服务器，拿不到这一课的钥匙');
    throw new Error(msgOf(r) || `服务器出错了（${r.status}）`);
  }

  /* ---------- 边看边下 ---------- */
  function makeDownload(l) {
    const file = path.join(cacheDir(), l.id + L.EXT), side = file + PART;
    let head = null, have = null, done = false, dirty = false, timer = null, filling = null, starting = null;
    const pending = new Map();
    const got = () => (done ? head && L.count(head) : have.reduce((a, b) => a + b, 0));
    async function saveSide() {
      timer = null;
      if (!dirty || done) return;
      dirty = false;
      writeAtomic(side, JSON.stringify({ id: l.id, size: l.size, chunk: head.chunk, plain: head.size, head: head.raw.toString('base64'), have: packHave(have) }));
    }
    const soon = () => { dirty = true; if (!timer) timer = setTimeout(() => saveSide().catch(e => log.warn('下载进度没存下', { message: e.message })), 2000); };
    /* 文件随用随开、用完就关：后台下着、播放器读着，谁也不占着它 */
    async function withFile(flags, fn) {
      const f = await fs.promises.open(file, flags);
      try { return await fn(f); } finally { await f.close(); }
    }
    async function start() {
      await fs.promises.mkdir(cacheDir(), { recursive: true });
      let side0 = null;
      try { side0 = JSON.parse(await fs.promises.readFile(side, 'utf8')); } catch (e) { /* 没下过 */ }
      if (!side0) {
        try {   // 下完了的
          const h = await L.headOf(file);
          if (h.id === l.id && (await fs.promises.stat(file)).size === l.size) { head = h; done = true; return; }
        } catch (e) { /* 没有，或坏了：重下 */ }
      }
      if (side0 && side0.id === l.id && side0.size === l.size && fs.existsSync(file)) {
        head = L.parseHead(Buffer.from(side0.head, 'base64'));
        have = unpackHave(side0.have, L.count(head));
        return;
      }
      const raw = await fetchRange(l.url, 0, L.HEAD - 1);   // 头 64 字节：先核对是不是课表上那一份
      head = L.parseHead(raw);
      if (head.id !== l.id || L.sealedSize(head) !== l.size) throw new Error('云上的文件和课表对不上，请作者重新发一下这一课');
      await withFile('w', async f => { await f.truncate(l.size); await f.write(raw, 0, L.HEAD, 0); });
      have = new Uint8Array(L.count(head));
      dirty = true;
      await saveSide();
    }
    /* 第 i 块（锁着的，连校验）：本机有就读本机，没有就去云上取了存下 */
    async function sealed(i) {
      const { at, len } = L.spanOf(head, i);
      if (done || have[i]) {
        const buf = Buffer.alloc(len);
        const { bytesRead } = await withFile('r', f => f.read(buf, 0, len, at));
        if (bytesRead === len) return buf;
      }
      if (pending.has(i)) return pending.get(i);
      const p = (async () => {
        const buf = await fetchRange(l.url, at, at + len - 1);
        await withFile('r+', f => f.write(buf, 0, len, at));
        have[i] = 1;
        soon();
        return buf;
      })();
      pending.set(i, p);
      try { return await p; } finally { pending.delete(i); }
    }
    async function finish() {
      if (done || have.some(x => !x)) return;
      done = true;
      clearTimeout(timer);
      await fs.promises.rm(side, { force: true });
      log.info('教程下完了', { 课: l.course + '/' + l.dir });
    }
    /* 后台把整份下完（几块一起下；出错停下，下回放的时候接着下） */
    function fill() {
      if (done || filling) return;
      let next = 0;
      const worker = async () => {
        for (let i; (i = next++) < have.length;) {
          if (have[i]) continue;
          let tries = 0;
          for (;;) { try { await sealed(i); break; } catch (e) { if (++tries >= 3) throw e; await new Promise(r => setTimeout(r, 1500 * tries)); } }
        }
      };
      filling = Promise.all(Array.from({ length: WORKERS }, worker))
        .then(finish, e => { log.warn('后台下教程停了，下回接着下', { 课: l.course + '/' + l.dir, message: e.message }); clearTimeout(timer); return saveSide(); })
        .catch(e => log.warn('下载进度没存下', { message: e.message }))
        .finally(() => { filling = null; });
    }
    return {
      init: () => (head ? Promise.resolve() : (starting = starting || start().catch(e => { starting = null; throw e; }))),
      ready: () => !!head,
      head: () => head,
      fill,
      settled: () => filling || Promise.resolve(),   // 后台下完（或停下）的时候（试验用）
      busy: () => !!filling || pending.size > 0 || (!!starting && !head),
      /* 开出来的原片：块坏了（没下全、被改过）当没下，重取一回 */
      reader: key => ({
        async read(i) {
          try { return L.unseal(head, key, i, await sealed(i)); }
          catch (e) {
            if (done || !have || !have[i]) throw e;
            have[i] = 0;
            return L.unseal(head, key, i, await sealed(i));
          }
        },
        close: async () => {},
      }),
      progress: () => (done ? { state: 'full', percent: 100 } : { state: 'part', percent: head ? Math.floor(got() * 100 / L.count(head)) : 0 }),
    };
  }
  /* 放云上的一课：要钥匙、核对钥匙对得上，再交给播放器（lib/lessons.js 的 openCloud） */
  async function prepare(id) {
    const l = byId().get(id);
    if (!l) throw new Error('课表里没有这一课：点「重新找一遍」再试');
    if (!l.locked) throw new Error('这一课不加密，直接放');
    const key = Buffer.from(await keyOf(id), 'base64');
    const label = l.course + '/' + l.dir;
    try {   // 作者电脑上原地就有同一份：直接放它
      const src = sourceOf(l), h = await L.headOf(src);
      if (h.id === id) {
        const r = L.localReader(src, h, key);
        try { await r.read(0); } finally { await r.close(); }
        return { head: h, reader: () => L.localReader(src, h, key), label };
      }
    } catch (e) { if (e.message && /unsupported state|auth/i.test(e.message)) throw new Error('钥匙对不上这一课'); }
    let d = downloads.get(id);
    if (!d) { d = makeDownload(l); downloads.set(id, d); }
    await d.init();
    try { await d.reader(key).read(0); } catch (e) { throw /auth|unsupported state/i.test(e.message) ? new Error('钥匙对不上这一课') : e; }
    d.fill();
    return { head: d.head(), reader: () => d.reader(key), label };
  }
  /* 页面要看下载到哪了（只看给了的那几课）；packs：正在下的配套 { 编号/组: 百分之几 } */
  function status(ids) {
    const m = byId(), out = {};
    for (const id of (Array.isArray(ids) ? ids : []).slice(0, 200)) { const l = m.get(String(id)); if (l) out[l.id] = stateOf(l); }
    return { lessons: out, jobs: Object.fromEntries(jobs), packs: packs.progress() };
  }

  /* ---------- 配套下载：每课的「素材」「提示词」（lib/lesson-packs.js） ---------- */
  /* 页面上摆的：云上有哪些（课表上有这一课才去问）、作者本机课的文件夹里有哪些。what = { id, course, dir } */
  async function packInfo(what) {
    const course = String((what && what.course) || ''), dir = String((what && what.dir) || ''), l = byId().get(String((what && what.id) || ''));
    const local = /教程$/.test(course) && safeName(course) && safeName(dir) ? summary(await packs.readLocal(path.join(work(), '通用工具', course, dir))) : [];
    if (!l) return { ok: true, local, cloud: null };
    try { const g = await packs.index(l); return { ok: true, local, cloud: g ? summary(g) : null }; }
    catch (e) { return { ok: true, local, cloud: null, message: e.message }; }
  }
  /* 看课的人点「下载素材」「下载提示词」：下到「下载\教程配套\套\课\组」，回 { ok, dir, files, fresh } */
  async function getPack(id, group) {
    const l = byId().get(String(id || ''));
    if (!l) return { ok: false, message: '课表里没有这一课：点「重新找一遍」再试' };
    try { return { ok: true, ...(await packs.get(l, String(group || ''))) }; }
    catch (e) { log.warn('配套没下成', { 课: l.course + '/' + l.dir, 组: group, message: e.message }); return { ok: false, message: e.message }; }
  }

  /* ---------- 发课（作者） ----------
     一课：{ course 套, dir 课的文件夹（课外的片是片名）, lesson 是不是第N课, no, title, src 原片 mp4（可以在项目外面，可以没有） }。
     第N课锁上再传：锁好的那份放在项目里同一个位置（通用工具\套\课\课.加密视频），钥匙记进本机钥匙本；原片比它新才重锁。
     课外的片（先导片、介绍）不加密，原片原样传。云上已经是同一份（编号、大小都一样）的不再传。 */
  const titleOf = (dir, m) => (m ? (m[2] || '').trim() || '第 ' + Number(m[1]) + ' 课' : dir);
  /* 原片文件夹里（从「通用工具」那一层起）的这个文件；没有就空 */
  function fromSource(...rel) {
    const root = sourceRoot();
    if (!root) return '';
    const f = path.join(fs.existsSync(path.join(root, '通用工具')) ? path.join(root, '通用工具') : root, ...rel);
    return fs.existsSync(f) ? f : '';
  }
  /* 页面上点的一课：parts 是 [通用工具, 套, 课的文件夹, 视频文件名]（第N课、先导片的文件夹），或者 [通用工具, 套, 视频文件名]（套里直接放的介绍）。
     原片先找项目里的，没有再到原片文件夹同样的位置找（第N课：课\课.mp4；课外的片：先导片的文件夹里，或者套里直接放的） */
  function itemOf(parts) {
    if (!Array.isArray(parts) || (parts.length !== 3 && parts.length !== 4)) return null;
    const p = parts.map(String);
    if (p[0] !== '通用工具' || !/教程$/.test(p[1]) || !p.slice(1).every(safeName)) return null;
    const name = p[p.length - 1], stem = name.replace(/\.[^.]+$/, '');
    if (!/\.(mp4|加密视频)$/i.test(name)) return null;
    const course = p[1], dir = p.length === 4 ? p[2] : stem, m = p.length === 4 ? RE_LESSON.exec(dir) : null;
    const mp4 = (m ? dir : stem) + '.mp4', inProject = path.join(work(), ...p.slice(0, -1), mp4);
    const src = fs.existsSync(inProject) ? inProject : p.length === 4 ? fromSource(course, dir, mp4) || (!m ? fromSource(course, dir + '.mp4') : '') : fromSource(course, mp4);
    return { course, dir, lesson: !!m, no: m ? Number(m[1]) : 0, title: titleOf(dir, m), src };
  }
  /* 原片文件夹里照教程的样子找课：…教程\第N课_…\同名.mp4；套里直接放的 mp4、「先导…」文件夹里的同名 mp4 算课外的片 */
  function scanSource(root) {
    const base = fs.existsSync(path.join(root, '通用工具')) ? path.join(root, '通用工具') : root, items = [];
    const ents = d => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return []; } };
    for (const c of ents(base)) {
      if (!c.isDirectory() || !/教程$/.test(c.name) || !safeName(c.name)) continue;
      for (const e of ents(path.join(base, c.name))) {
        if (!safeName(e.name)) continue;
        if (e.isFile() && /\.mp4$/i.test(e.name)) { const dir = e.name.replace(/\.[^.]+$/, ''); items.push({ course: c.name, dir, lesson: false, no: 0, title: dir, src: path.join(base, c.name, e.name) }); continue; }
        const same = path.join(base, c.name, e.name, e.name + '.mp4'), m = RE_LESSON.exec(e.name);
        if (!e.isDirectory() || !fs.existsSync(same) || (!m && !/^先导/.test(e.name))) continue;
        items.push({ course: c.name, dir: e.name, lesson: !!m, no: m ? Number(m[1]) : 0, title: titleOf(e.name, m), src: same });
      }
    }
    return items;
  }
  const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } };
  async function publishOne(it) {
    const job = it.course + '/' + it.dir;
    if (jobs.has(job)) return { ok: false, message: '这一课正在发' };
    const say = text => jobs.set(job, text);
    say('准备');
    try {
      let file, id, key = '';
      if (it.lesson) {
        const locked = path.join(work(), '通用工具', it.course, it.dir, it.dir + L.EXT);
        if (it.src && mtime(it.src) > mtime(locked)) {   // 没锁过，或者原片比锁好的新：重锁一份
          say('上锁');
          await fs.promises.mkdir(path.dirname(locked), { recursive: true });
          const k = crypto.randomBytes(32), tmp = locked + '.part';
          const h = await L.lockFile(it.src, tmp, { key: k });
          saveKey(h.id, k.toString('base64'), job);
          await fs.promises.rename(tmp, locked);
        }
        if (!mtime(locked)) return { ok: false, message: '这一课没有视频' };
        const head = await L.headOf(locked);
        key = (keyBook()[head.id] || {}).钥匙 || '';
        if (!key) return { ok: false, message: '这台电脑上没有这一课的钥匙（换台电脑锁的？）：从原片文件夹再发一次' };
        file = locked;
        id = head.id;
      } else {
        if (!it.src) return { ok: false, message: '先导片、介绍只发 mp4' };
        file = it.src;
        id = crypto.createHash('sha256').update('plain:' + job).digest('hex').slice(0, 32);
      }
      const size = (await fs.promises.stat(file)).size, object = id + (it.lesson ? '.lsv' : '.mp4'), url = publicUrl(object);
      const known = byId().get(id), same = !!known && known.size === size && known.url === url;   // 云上已经是这一份：视频不再传，配套照样核一遍
      if (!same) {
        say('上传 0%');
        await upload(file, object, pct => say('上传 ' + pct + '%'));
        say('核对');
        const c = await check(url);
        if (c.status === 403) return { ok: false, message: '传上去了，可阿里云那边还不许凭地址下载：要在阿里云网页上把放教程的桶的「阻止公共访问」关掉，再发一次' };
        if (c.status !== 200 || c.size !== size) return { ok: false, message: `传上去的对不上（${c.status}，${c.size} / ${size} 字节），再发一次` };
        say('登记');
        const r = await ask('POST', '/api/tutorial/lessons', { body: { id, course: it.course, no: it.no, dir: it.dir, title: it.title, locked: it.lesson, size, url, key: it.lesson ? key : null } });
        if (!(r.ok && r.data && r.data.success)) return { ok: false, message: msgOf(r) || `登记到服务器没成（${r.status}）` };
        log.info('发了一课', { 课: job, 加密: it.lesson, 大小: size });
        /* 同一课以前发过的旧版（重锁过，编号换了）：服务器上删掉、云上的文件和配套删掉，课表上只留新的这一份 */
        for (const old of catalog.lessons.filter(l => l.course === it.course && l.dir === it.dir && l.id !== id)) {
          say('删旧版');
          const d = await ask('DELETE', `/api/tutorial/lessons/${old.id}`);
          if (d.ok || d.status === 404) {
            await remove(old.url.slice(old.url.lastIndexOf('/') + 1)).catch(e => log.warn('云上的旧版没删掉', { message: e.message }));
            await packs.drop(old);
          } else log.warn('服务器上的旧版没删掉', { 课: job, 编号: old.id, status: d.status });
        }
        catalog.lessons = [...catalog.lessons.filter(l => l.id !== id && !(l.course === it.course && l.dir === it.dir)), { id, course: it.course, no: it.no, dir: it.dir, title: it.title, locked: it.lesson, size, url }];
      }
      say('核对配套');
      let pack;
      try { pack = await packs.publish({ id, url }, path.join(work(), '通用工具', it.course, it.dir), say); }
      catch (e) { return { ok: false, id, message: (same ? '' : '视频发好了，') + '素材、提示词没发上去：' + e.message }; }
      return { ok: true, id, skipped: same && !pack.changed, pack };
    } catch (e) {
      log.warn('发课没成', { 课: job, message: e.message });
      return { ok: false, message: e.message };
    } finally { jobs.delete(job); }
  }
  /* 页面上点「发到云上」的那一课 */
  async function publish(parts) {
    const it = itemOf(parts);
    if (!it) return { ok: false, message: '这个视频不能发：只发「通用工具」里各套教程的课、先导片和介绍' };
    if (!catalog.canPublish) return { ok: false, message: '只有作者能发课' };
    if (!it.src && !it.lesson) return { ok: false, message: '找不到这个片子的原片：放进原片文件夹（' + (sourceRoot() || 'E:\\未加密视频教程') + '）里同样的位置再点' };
    await list().catch(() => {});
    const r = await publishOne(it);
    await list().catch(() => {});
    return r.skipped ? { ...r, message: '云上已经是这一份了' } : r;
  }
  /* 从原片文件夹整批发（作者把没加密的原片放在项目外面，比如 E:\未加密视频教程）：一课一课来，一课没成不耽误别的 */
  async function publishFolder(root) {
    await list().catch(() => {});   // 先拿最新的课表：哪些课云上已经是这一份、哪些要删旧版
    if (!catalog.canPublish) return { ok: false, message: '只有作者能发课' };
    const items = scanSource(root);
    if (!items.length) return { ok: false, message: '这个文件夹里没找到教程：要像「通用工具\\Codex教程\\第1课_…\\第1课_….mp4」这样放' };
    const sent = [], skipped = [], failed = [];
    for (const it of items) {
      const r = await publishOne(it);
      (r.ok ? (r.skipped ? skipped : sent) : failed).push({ 课: it.course + '/' + it.dir, message: r.message || '' });
    }
    await list().catch(() => {});
    log.info('整批发课', { 发了: sent.length, 原来就有: skipped.length, 没成: failed.length });
    return { ok: !failed.length, sent: sent.length, skipped: skipped.length, failed };
  }
  /* 从云上撤下：服务器上删掉这一课，再删云上的文件和配套（删不掉的只记一行，不碍事） */
  async function unpublish(id) {
    const l = byId().get(String(id || ''));
    if (!l) return { ok: false, message: '课表里没有这一课' };
    if (!catalog.canPublish) return { ok: false, message: '只有作者能撤课' };
    const r = await ask('DELETE', `/api/tutorial/lessons/${l.id}`);
    if (!(r.ok && r.data && r.data.success)) return { ok: false, message: msgOf(r) || `撤课没成（${r.status}）` };
    await remove(l.url.slice(l.url.lastIndexOf('/') + 1)).catch(e => log.warn('云上的文件没删掉', { message: e.message }));
    await packs.drop(l);
    log.info('撤下一课', { 课: l.course + '/' + l.dir });
    await list().catch(() => {});
    return { ok: true };
  }

  return { list, keyOf, prepare, status, packInfo, getPack, publish, publishFolder, unpublish, itemOf, scanSource, canPublish: () => catalog.canPublish, settled: id => (downloads.get(id) ? downloads.get(id).settled() : Promise.resolve()) };
}

module.exports = { makeCloud, fixCatalog, CACHE, PART, CATALOG_FILE };

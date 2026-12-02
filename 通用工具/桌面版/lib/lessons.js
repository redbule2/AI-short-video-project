'use strict';
/* 加密的教程视频（「.加密视频」）：锁、开锁、在软件里放。
   要的是：视频放在看课人自己电脑上，可只有我们的软件放得出来——文件一直是锁着的，钥匙不在文件里。
   钥匙：云上的课向服务器要、存 72 小时（lib/cloud-lessons.js）；作者本机还没发上去的课查本机钥匙本（userData\教程钥匙.json，锁的时候写）。

   文件的样子：头 64 字节，后面是一块块原片（每块 chunk 字节，最后一块短些）用 AES-256-GCM 锁上，每块后面跟 16 字节校验。
     头：0 记号「LSXLOCK1」｜8 每块多大（4 字节）｜12 原片多大（8 字节）｜20 钥匙号（16 字节）｜36 盐（8 字节）｜44～63 空着
     第 i 块的 IV ＝ 盐 ＋ i（4 字节）；整个头当附加数据：头改了、块换了位置，都开不了。
   一块块锁，是为了拖进度条（以后边下边看）时只开要的那几块。

   壳子这头（makeLessons）：视频教程页要放一课 → main.js 核过是那一页 → 这里核对文件在「通用工具\…教程\第N课_…」里、有钥匙、钥匙对得上
   → 发一个只在软件里认的地址（lesson://v/口令）。播放器要哪一段就开哪几块，开出来的不落盘。
   那一页刷新、关掉、开了开发者工具，它的口令全作废。放着加密课的那一页摆在前面时，窗口开防录屏（main.js 的 protect，看 busy）。
   测试：node 通用工具/测试/加密视频_测试.cjs */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCHEME = 'lesson';
const EXT = '.加密视频';
const KEYS_FILE = '教程钥匙.json';
const MAGIC = Buffer.from('LSXLOCK1');
const HEAD = 64, TAG = 16, CHUNK = 1 << 20;

/* ---------- 文件的样子 ---------- */
function makeHead({ chunk = CHUNK, size, id, salt }) {
  const raw = Buffer.alloc(HEAD);
  MAGIC.copy(raw, 0);
  raw.writeUInt32BE(chunk, 8);
  raw.writeBigUInt64BE(BigInt(size), 12);
  id.copy(raw, 20);
  salt.copy(raw, 36);
  return parseHead(raw);
}
function parseHead(raw) {
  if (!raw || raw.length < HEAD || !raw.subarray(0, 8).equals(MAGIC)) throw new Error('不是加密视频');
  const chunk = raw.readUInt32BE(8), size = Number(raw.readBigUInt64BE(12));
  if (!chunk || !size || !Number.isSafeInteger(size)) throw new Error('加密视频的头坏了');
  return { raw: Buffer.from(raw.subarray(0, HEAD)), chunk, size, id: raw.subarray(20, 36).toString('hex'), salt: Buffer.from(raw.subarray(36, 44)) };
}
const count = head => Math.ceil(head.size / head.chunk);
const plainLen = (head, i) => Math.min(head.chunk, head.size - i * head.chunk);
function ivOf(head, i) {
  const iv = Buffer.alloc(12);
  head.salt.copy(iv, 0);
  iv.writeUInt32BE(i, 8);
  return iv;
}
function seal(head, key, i, plain) {
  const c = crypto.createCipheriv('aes-256-gcm', key, ivOf(head, i));
  c.setAAD(head.raw);
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}
/* 开一块；钥匙不对、块坏了都会抛 */
function unseal(head, key, i, sealed) {
  const n = sealed.length - TAG;
  const d = crypto.createDecipheriv('aes-256-gcm', key, ivOf(head, i));
  d.setAAD(head.raw);
  d.setAuthTag(sealed.subarray(n));
  return Buffer.concat([d.update(sealed.subarray(0, n)), d.final()]);
}

async function readHead(fh) {
  const raw = Buffer.alloc(HEAD);
  const { bytesRead } = await fh.read(raw, 0, HEAD, 0);
  if (bytesRead !== HEAD) throw new Error('不是加密视频');
  return parseHead(raw);
}
async function headOf(file) {
  const fh = await fs.promises.open(file, 'r');
  try { return await readHead(fh); } finally { await fh.close(); }
}
async function readChunk(fh, head, key, i) {
  const len = plainLen(head, i) + TAG, buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, HEAD + i * (head.chunk + TAG));
  if (bytesRead !== len) throw new Error('加密视频不完整');
  return unseal(head, key, i, buf);
}

/* 锁一个视频：src → dst（新的一份，原片不动）；回它的头（钥匙号在 head.id） */
async function lockFile(src, dst, { key, id = crypto.randomBytes(16), chunk = CHUNK }) {
  const size = (await fs.promises.stat(src)).size;
  if (!size) throw new Error('视频是空的：' + src);
  const head = makeHead({ chunk, size, id, salt: crypto.randomBytes(8) });
  const inp = await fs.promises.open(src, 'r'), out = await fs.promises.open(dst, 'w');
  try {
    await out.write(head.raw, 0, HEAD, 0);
    const buf = Buffer.alloc(chunk);
    for (let i = 0, at = HEAD; i < count(head); i++) {
      const n = plainLen(head, i);
      const { bytesRead } = await inp.read(buf, 0, n, i * chunk);
      if (bytesRead !== n) throw new Error('视频读到一半没了：' + src);
      const s = seal(head, key, i, buf.subarray(0, n));
      await out.write(s, 0, s.length, at);
      at += s.length;
    }
  } finally {
    await inp.close();
    await out.close();
  }
  return head;
}
/* 整份开一遍，回原片的 sha256：锁完和原片比一比 */
async function digest(file, key) {
  const fh = await fs.promises.open(file, 'r'), h = crypto.createHash('sha256');
  try {
    const head = await readHead(fh);
    for (let i = 0; i < count(head); i++) h.update(await readChunk(fh, head, key, i));
  } finally { await fh.close(); }
  return h.digest('hex');
}

/* 播放器要的那一段：「bytes=起-止」→ { start, end }；没说 → null（要整份）；要不了 → false */
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (!m[1] && !m[2])) return false;
  let start, end;
  if (!m[1]) { const n = Number(m[2]); if (!n) return false; start = Math.max(0, size - n); end = size - 1; }   // 「bytes=-500」：最后 500 字节
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  return start <= end && start < size ? { start, end } : false;
}
/* 读本机一份加密视频的一块块（开出来的原片）：要的时候才开文件，close 关掉 */
function localReader(file, head, key) {
  let fh = null;
  return {
    async read(i) {
      if (!fh) fh = await fs.promises.open(file, 'r');
      return readChunk(fh, head, key, i);
    },
    async close() { const f = fh; fh = null; if (f) await f.close().catch(() => {}); },
  };
}
/* 原片的第 start～end 字节：要一块开一块（不落盘）；播放器不要了（拖走、换课）就关掉 reader（本机的、云上边下边看的都是 { read(i), close() }） */
function rangeStream(reader, head, start, end) {
  let pos = start;
  const done = () => reader.close();
  return new ReadableStream({
    async pull(ctl) {
      try {
        if (pos > end) { await done(); return ctl.close(); }
        const i = Math.floor(pos / head.chunk), base = i * head.chunk;
        const plain = await reader.read(i);
        const to = Math.min(plain.length, end - base + 1);
        ctl.enqueue(new Uint8Array(plain.buffer, plain.byteOffset + (pos - base), to - (pos - base)));
        pos = base + to;
      } catch (e) { await done(); ctl.error(e); }
    },
    cancel: done,
  });
}
/* 加密文件里第 i 块在哪：{ at: 从第几字节起, len: 多长（连校验） }；整份多大 */
const spanOf = (head, i) => ({ at: HEAD + i * (head.chunk + TAG), len: plainLen(head, i) + TAG });
const sealedSize = head => HEAD + head.size + count(head) * TAG;

/* 页面说的那一课 → 文件的完整路径。只认 工作文件夹\通用工具\…教程\第N课_…\….加密视频，别的一律回空 */
function where(work, parts) {
  if (!work || !Array.isArray(parts) || parts.length !== 4) return '';
  const [top, course, lesson, name] = parts.map(String);
  if (top !== '通用工具' || !/教程$/.test(course) || !/^第\s*\d+\s*课/.test(lesson) || !name.endsWith(EXT)) return '';
  if ([course, lesson, name].some(p => p === '.' || p === '..' || /[\\/:*?"<>|\x00-\x1f]/.test(p))) return '';
  const base = path.resolve(work, top), file = path.resolve(base, course, lesson, name);
  return file.startsWith(base + path.sep) ? file : '';
}

/* 小样的钥匙本：{ 钥匙号: { 钥匙: base64, 课, 时间 } }；读不了当空的 */
function readKeys(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { return {}; }
}

/* ---------- 壳子这头 ----------
   keyOf(钥匙号) → base64 钥匙（先问服务器、存 72 小时，再查作者本机的钥匙本；拿不到就抛，抛的话说给人听）
   cloud.prepare(编号) → { head, reader: () => { read, close }, label }：云上的课边看边下（lib/cloud-lessons.js）
   refuse() → 不许放加密课的原因（打包好的软件开着调试口）；空的就许
   onChange：哪一页有没有在放加密课变了（main.js 照它开关防录屏） */
function makeLessons({ keyOf, cloud = null, refuse = () => '', log, onChange = () => {} }) {
  const tokens = new Map();   // 口令 → { head, reader: () => 读块的, wc }
  const hooked = new WeakSet();
  function drop(wc, token) {
    let n = 0;
    for (const [t, v] of tokens) if (v.wc === wc && (!token || t === token)) { tokens.delete(t); n++; }
    if (n) onChange();
  }
  function hook(wc) {
    if (hooked.has(wc)) return;
    hooked.add(wc);
    wc.on('did-start-navigation', (d, url, inPlace, mainFrame) => {   // 刷新、换页：口令作废
      const main = d && d.isMainFrame !== undefined ? d.isMainFrame : mainFrame, same = d && d.isSameDocument !== undefined ? d.isSameDocument : inPlace;
      if (main && !same) drop(wc);
    });
    wc.on('devtools-opened', () => { log.warn('放着加密课开了开发者工具：口令作废'); drop(wc); });
    wc.once('destroyed', () => drop(wc));
  }
  const why = e => (e && e.code === 'ENOENT' ? '找不到这一课的加密视频' : (e && e.message) || String(e));
  const gate = wc => refuse() || (wc.isDevToolsOpened() ? '开着开发者工具不放加密课，关掉再点' : '');
  function issue(wc, entry, label) {
    if (wc.isDestroyed()) return { ok: false, message: '页面关了' };
    hook(wc);
    const token = crypto.randomBytes(16).toString('hex');
    tokens.set(token, { ...entry, wc });
    log.info('放加密课', { 课: label });
    onChange();
    return { ok: true, url: `${SCHEME}://v/${token}` };
  }
  /* 放本机的一课：回 { ok, url } 或 { ok: false, message } */
  async function open(wc, work, parts) {
    const file = where(work, parts);
    if (!file) return { ok: false, message: '只放「通用工具」里各套教程的加密课' };
    const no = gate(wc);
    if (no) return { ok: false, message: no };
    let head, key;
    try {
      head = await headOf(file);
      const k = await keyOf(head.id);
      if (!k) return { ok: false, message: '这台电脑上没有这一课的钥匙' };
      key = Buffer.from(k, 'base64');
      const r = localReader(file, head, key);
      try { await r.read(0); } catch (e) { return { ok: false, message: '钥匙对不上这一课' }; } finally { await r.close(); }
    } catch (e) { return { ok: false, message: why(e) }; }
    return issue(wc, { head, reader: () => localReader(file, head, key) }, parts.slice(1, 3).join('/'));
  }
  /* 放云上的一课（编号见课表）：边看边下，下过的不再下 */
  async function openCloud(wc, id) {
    if (!cloud) return { ok: false, message: '没接上云' };
    const no = gate(wc);
    if (no) return { ok: false, message: no };
    let got;
    try { got = await cloud.prepare(String(id || '')); } catch (e) { return { ok: false, message: why(e) }; }
    return issue(wc, { head: got.head, reader: got.reader }, got.label);
  }
  /* 不放了：收回这一页的这个地址（url 空的收回它全部的） */
  function close(wc, url) {
    const m = /^lesson:\/\/v\/([0-9a-f]{32})$/.exec(String(url || ''));
    drop(wc, m ? m[1] : '');
  }
  /* 播放器来要片子（protocol.handle）：只认发出去还没作废的口令；要哪一段给哪一段 */
  function serve(req) {
    const u = new URL(req.url), t = u.host === 'v' ? tokens.get(u.pathname.slice(1)) : null;
    if (!t) return new Response('没有这个地址', { status: 404 });
    const size = t.head.size, r = parseRange(req.headers.get('range'), size);
    if (r === false) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    const { start, end } = r || { start: 0, end: size - 1 };
    return new Response(rangeStream(t.reader(), t.head, start, end), {
      status: r ? 206 : 200,
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', ...(r ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) },
    });
  }
  const busy = wc => !!wc && [...tokens.values()].some(v => v.wc === wc);
  return { open, openCloud, close, serve, busy };
}

module.exports = { SCHEME, EXT, KEYS_FILE, HEAD, TAG, CHUNK, makeHead, parseHead, readHead, headOf, unseal, count, spanOf, sealedSize, lockFile, digest, parseRange, localReader, rangeStream, where, readKeys, makeLessons };

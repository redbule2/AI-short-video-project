'use strict';
/* 加密的教程视频（桌面版/lib/lessons.js）的测试：node 通用工具/测试/加密视频_测试.cjs
   12-02 他要：视频放他本地，可只能经我们软件放；这一份试锁、开锁、拖进度条要的那一段、只认教程里的课、口令什么时候作废。
   真在软件里放、防录屏，在 桌面版/build/加密课检查 里跑。 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const L = require('../桌面版/lib/lessons.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'antou-lock-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const ORIG = crypto.randomBytes(10 * 1000 + 123);   // 块大小试成 1000：十来块，最后一块不满
const SRC = path.join(tmp, 'a.mp4');
fs.writeFileSync(SRC, ORIG);
const KEY = crypto.randomBytes(32);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const bytesOf = async body => Buffer.from(await new Response(body).arrayBuffer());

async function locked(name, chunk = 1000) {
  const dst = path.join(tmp, name);
  const head = await L.lockFile(SRC, dst, { key: KEY, chunk });
  return { dst, head };
}

test('锁上开得出原样；锁上的文件里看不到原片', async () => {
  const { dst, head } = await locked('a.加密视频');
  assert.equal(head.size, ORIG.length);
  assert.equal(head.chunk, 1000);
  assert.equal(await L.digest(dst, KEY), sha(ORIG));
  const raw = fs.readFileSync(dst);
  assert.equal(raw.length, L.HEAD + ORIG.length + Math.ceil(ORIG.length / 1000) * L.TAG);
  assert.equal(raw.includes(ORIG.subarray(0, 32)), false);
  assert.equal((await L.headOf(dst)).id, head.id);
});

test('钥匙不对、文件被改过，都开不了', async () => {
  const { dst } = await locked('b.加密视频');
  await assert.rejects(L.digest(dst, crypto.randomBytes(32)));
  const raw = fs.readFileSync(dst);
  const bodyHit = Buffer.from(raw); bodyHit[L.HEAD + 5] ^= 1;
  fs.writeFileSync(dst, bodyHit);
  await assert.rejects(L.digest(dst, KEY));
  const headHit = Buffer.from(raw); headHit[50] ^= 1;   // 头里空着的那几个字节也算数
  fs.writeFileSync(dst, headHit);
  await assert.rejects(L.digest(dst, KEY));
  fs.writeFileSync(dst, Buffer.from('不是视频'));
  await assert.rejects(L.headOf(dst), /不是加密视频/);
});

test('播放器要的那一段：Range 怎么认', () => {
  assert.equal(L.parseRange(null, 100), null);
  assert.deepEqual(L.parseRange('bytes=0-', 100), { start: 0, end: 99 });
  assert.deepEqual(L.parseRange('bytes=10-19', 100), { start: 10, end: 19 });
  assert.deepEqual(L.parseRange('bytes=90-500', 100), { start: 90, end: 99 });
  assert.deepEqual(L.parseRange('bytes=-30', 100), { start: 70, end: 99 });
  assert.equal(L.parseRange('bytes=100-', 100), false);
  assert.equal(L.parseRange('bytes=20-10', 100), false);
  assert.equal(L.parseRange('bytes=0-1,5-6', 100), false);
  assert.equal(L.parseRange('items=0-1', 100), false);
});

test('随便要哪一段，开出来都和原片那一段一样', async () => {
  const { dst, head } = await locked('c.加密视频');
  for (const [s, e] of [[0, 0], [0, 999], [999, 1000], [1500, 4321], [9990, ORIG.length - 1], [0, ORIG.length - 1], [ORIG.length - 1, ORIG.length - 1]]) {
    const got = await bytesOf(L.rangeStream(L.localReader(dst, head, KEY), head, s, e));
    assert.equal(got.equals(ORIG.subarray(s, e + 1)), true, `${s}-${e}`);
  }
});

test('只认工作文件夹「通用工具」里各套教程的加密课', () => {
  const W = path.join(tmp, 'work');
  assert.equal(L.where(W, ['通用工具', 'Codex教程', '第1课_界面', '第1课_界面.加密视频']), path.join(W, '通用工具', 'Codex教程', '第1课_界面', '第1课_界面.加密视频'));
  assert.equal(L.where(W, ['通用工具', 'Codex教程', '第1课_界面', '第1课_界面.mp4']), '');
  assert.equal(L.where(W, ['项目', 'Codex教程', '第1课_界面', 'a.加密视频']), '');
  assert.equal(L.where(W, ['通用工具', '流水线', '第1课_界面', 'a.加密视频']), '');
  assert.equal(L.where(W, ['通用工具', 'Codex教程', '..', 'a.加密视频']), '');
  assert.equal(L.where(W, ['通用工具', 'Codex教程', '第1课_界面', '..\\..\\a.加密视频']), '');
  assert.equal(L.where(W, ['通用工具', 'Codex教程', '第1课_界面/x', 'a.加密视频']), '');
  assert.equal(L.where(W, ['通用工具', 'Codex教程', '第1课_界面']), '');
  assert.equal(L.where('', ['通用工具', 'Codex教程', '第1课_界面', 'a.加密视频']), '');
});

/* 假的页面：壳子要它的几样（事件、开没开开发者工具、关没关） */
function fakePage() {
  const wc = new EventEmitter();
  wc.dev = false; wc.gone = false;
  wc.isDevToolsOpened = () => wc.dev;
  wc.isDestroyed = () => wc.gone;
  return wc;
}

test('壳子发地址、播放器要片子、不放了收回；页面刷新、开开发者工具、关掉，地址都作废', async () => {
  const W = path.join(tmp, 'work2'), dir = path.join(W, '通用工具', '冒烟教程', '第1课_试');
  fs.mkdirSync(dir, { recursive: true });
  const head = await L.lockFile(SRC, path.join(dir, '第1课_试.加密视频'), { key: KEY, chunk: 1000 });
  const keys = { [head.id]: KEY.toString('base64') };
  let changes = 0;
  const log = { info() {}, warn() {} };
  const S = L.makeLessons({ keyOf: id => keys[id], log, onChange: () => changes++ });
  const parts = ['通用工具', '冒烟教程', '第1课_试', '第1课_试.加密视频'];
  const wc = fakePage(), other = fakePage();

  const r = await S.open(wc, W, parts);
  assert.equal(r.ok, true);
  assert.match(r.url, /^lesson:\/\/v\/[0-9a-f]{32}$/);
  assert.equal(S.busy(wc), true);
  assert.equal(S.busy(other), false);
  assert.equal(changes, 1);

  const whole = await S.serve(new Request(r.url));
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-length'), String(ORIG.length));
  assert.equal((await bytesOf(whole.body)).equals(ORIG), true);
  const part = await S.serve(new Request(r.url, { headers: { Range: 'bytes=2500-2600' } }));
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 2500-2600/${ORIG.length}`);
  assert.equal((await bytesOf(part.body)).equals(ORIG.subarray(2500, 2601)), true);
  assert.equal((await S.serve(new Request(r.url, { headers: { Range: 'bytes=999999-' } }))).status, 416);
  assert.equal((await S.serve(new Request('lesson://v/' + '0'.repeat(32)))).status, 404);

  S.close(other, r.url);   // 别的页收不走
  assert.equal(S.busy(wc), true);
  S.close(wc, r.url);
  assert.equal(S.busy(wc), false);
  assert.equal((await S.serve(new Request(r.url))).status, 404);

  const r2 = await S.open(wc, W, parts);
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });   // 页内跳一下不算
  assert.equal(S.busy(wc), true);
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  assert.equal((await S.serve(new Request(r2.url))).status, 404);
  const r3 = await S.open(wc, W, parts);
  wc.emit('devtools-opened');
  assert.equal((await S.serve(new Request(r3.url))).status, 404);
  const r4 = await S.open(wc, W, parts);
  wc.gone = true; wc.emit('destroyed');
  assert.equal((await S.serve(new Request(r4.url))).status, 404);
  assert.equal(S.busy(wc), false);

  const fresh = fakePage();
  fresh.dev = true;
  assert.match((await S.open(fresh, W, parts)).message, /开发者工具/);
  fresh.dev = false;
  assert.match((await S.open(fresh, W, ['通用工具', '冒烟教程', '第1课_试', '没有.加密视频'])).message, /找不到/);
  assert.match((await S.open(fresh, W, ['通用工具', '冒烟教程', '第1课_试', '第1课_试.mp4'])).message, /只放/);
  delete keys[head.id];
  assert.match((await S.open(fresh, W, parts)).message, /没有这一课的钥匙/);
  keys[head.id] = crypto.randomBytes(32).toString('base64');
  assert.match((await S.open(fresh, W, parts)).message, /钥匙对不上/);
  assert.equal(S.busy(fresh), false);
});

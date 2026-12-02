'use strict';
/* 云上的视频教程（桌面版/lib/cloud-lessons.js）的测试：node 通用工具/测试/云上教程_测试.cjs
   12-02 他定：视频放云上、看的时候只下一次还能边看边下，下的文件解不开、只能经软件看；登录了就能看、账号停用就不能看；
   钥匙有效 72 小时；先导片、介绍不加密。这里用假的服务器、假的云（内存里）试：发课、看课（边看边下、下一半断了接着下、下完不再下）、钥匙存多久、撤课。 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const L = require('../桌面版/lib/lessons.js');
const { makeCloud, PART } = require('../桌面版/lib/cloud-lessons.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'antou-cloud-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const ORIG = crypto.randomBytes(3 * L.CHUNK + 4321);   // 四块，最后一块不满
const INTRO = crypto.randomBytes(5000);
const log = { info() {}, warn() {} };

/* 假的云（OSS）：名字 → 内容；记着取了几回 */
const oss = new Map();
const BASE = 'https://oss.test/';
let fetches = 0, failAfter = Infinity;
async function fetchRange(url, start, end) {
  if (fetches >= failAfter) throw new Error('断网了');
  fetches++;
  const b = oss.get(url.slice(BASE.length));
  if (!b) throw new Error('云上没有');
  return Buffer.from(b.subarray(start, end + 1));
}
/* 假的服务器：课表、钥匙；能装成账号停用、连不上 */
const server = { lessons: new Map(), keyAsks: 0, disabled: false, offline: false, posts: [] };
async function ask(method, p, opts) {
  if (server.offline) return { ok: false, status: 0, data: null };
  if (server.disabled) return { ok: false, status: 403, data: { success: false, message: '账号已停用' } };
  const ok = data => ({ ok: true, status: 200, data: { success: true, message: '', data } });
  let m;
  if (method === 'GET' && p === '/api/tutorial/lessons') return ok({ canPublish: true, validHours: 72, lessons: [...server.lessons.values()].map(({ key, ...l }) => l) });
  if (method === 'GET' && (m = /^\/api\/tutorial\/lessons\/([0-9a-f]{32})\/key$/.exec(p))) {
    const l = server.lessons.get(m[1]);
    if (!l) return { ok: false, status: 404, data: { success: false, message: '没有这一课' } };
    server.keyAsks++;
    return ok({ id: l.id, key: l.key, validHours: 72 });
  }
  if (method === 'POST' && p === '/api/tutorial/lessons') { server.posts.push(opts.body); server.lessons.set(opts.body.id, { ...opts.body }); return ok({}); }
  if (method === 'DELETE' && (m = /^\/api\/tutorial\/lessons\/([0-9a-f]{32})$/.exec(p))) { server.lessons.delete(m[1]); return ok(true); }
  return { ok: false, status: 404, data: { success: false, message: '假服务器没备这个' } };
}

/* 一台电脑：自己的工作文件夹、设置文件夹、钥匙缓存、钥匙本、钟 */
function machine(name, clock = { t: Date.parse('2026-12-02T08:00:00Z') }) {
  const work = path.join(tmp, name), dataDir = path.join(tmp, name + '_data');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  let cache = null;
  const book = {};
  const m = { work, dataDir, clock, book, cacheRead: () => cache };
  m.make = (extra = {}) => makeCloud({ ...extra,
    ask, fetchRange, log, work: () => work, dataDir, now: () => clock.t,
    check: async url => { const b = oss.get(url.slice(BASE.length)); return b ? { status: 200, size: b.length } : { status: 404, size: 0 }; },
    upload: async (file, object, pct) => { pct(50); oss.set(object, fs.readFileSync(file)); pct(100); },
    remove: async object => { oss.delete(object); },
    publicUrl: object => BASE + object,
    keyCache: { read: () => cache, write: o => { cache = JSON.parse(JSON.stringify(o)); } },
    keyBook: () => book,
    saveKey: (id, key, label) => { book[id] = { 钥匙: key, 课: label }; },
  });
  return m;
}

const author = machine('作者');
const lessonDir = path.join(author.work, '通用工具', 'Codex教程', '第1课_界面');
fs.mkdirSync(lessonDir, { recursive: true });
fs.writeFileSync(path.join(lessonDir, '第1课_界面.mp4'), ORIG);
fs.writeFileSync(path.join(author.work, '通用工具', 'Codex教程', '复刻案例介绍.mp4'), INTRO);
const A = author.make();
let lessonId = '', introId = '';

test('作者发课：第N课先锁好再传，钥匙登记到服务器；先导片、介绍不加密原样传', async () => {
  assert.equal((await A.publish(['通用工具', 'Codex教程', '第1课_界面', '第1课_界面.mp4'])).message, '只有作者能发课');   // 还没问过课表：不知道是不是作者
  assert.equal((await A.list()).canPublish, true);
  const r = await A.publish(['通用工具', 'Codex教程', '第1课_界面', '第1课_界面.mp4']);
  assert.equal(r.ok, true, r.message);
  lessonId = r.id;
  const locked = path.join(lessonDir, '第1课_界面' + L.EXT);
  assert.equal((await L.headOf(locked)).id, lessonId);                       // 锁好的放在原片旁边
  assert.equal(await L.digest(locked, Buffer.from(author.book[lessonId].钥匙, 'base64')), crypto.createHash('sha256').update(ORIG).digest('hex'));
  const saved = server.lessons.get(lessonId);
  assert.deepEqual([saved.course, saved.dir, saved.no, saved.title, saved.locked, saved.url], ['Codex教程', '第1课_界面', 1, '界面', true, BASE + lessonId + '.lsv']);
  assert.equal(saved.key, author.book[lessonId].钥匙);
  assert.equal(oss.get(lessonId + '.lsv').equals(fs.readFileSync(locked)), true);   // 云上的是锁着的那一份
  assert.equal(oss.get(lessonId + '.lsv').includes(ORIG.subarray(0, 64)), false);

  const i1 = await A.publish(['通用工具', 'Codex教程', '复刻案例介绍.mp4']);
  assert.equal(i1.ok, true, i1.message);
  introId = i1.id;
  const intro = server.lessons.get(introId);
  assert.deepEqual([intro.dir, intro.no, intro.locked, intro.key], ['复刻案例介绍', 0, false, null]);
  assert.equal(oss.get(introId + '.mp4').equals(INTRO), true);              // 原样，不加密
  assert.equal((await A.publish(['通用工具', 'Codex教程', '复刻案例介绍.mp4'])).id, introId);   // 再发一回还是同一条
  const again = await A.publish(['通用工具', 'Codex教程', '第1课_界面', '第1课_界面.mp4']);
  assert.equal(again.id, lessonId);                                         // 原片没改过：不重锁
});

test('从项目外面的原片文件夹整批发：锁好的放进项目同一个位置，课外的片原样传；再发一回全跳过', async () => {
  const src = path.join(tmp, '未加密视频教程', '通用工具');
  const put = (rel, buf) => { const f = path.join(src, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); };
  const B2 = crypto.randomBytes(L.CHUNK + 77);
  put('新的教程/第2课_回复/第2课_回复.mp4', B2);
  put('新的教程/第2课_回复/样片_别的.mp4', crypto.randomBytes(100));        // 不同名：不是这一课的视频
  put('新的教程/先导宣传片/先导宣传片.mp4', INTRO);
  put('新的教程/先导宣传片/先导宣传片_竖屏.mp4', INTRO);                    // 不同名：不发
  put('新的教程/介绍.mp4', INTRO);
  put('新的教程/暂停_第9课_子课/暂停_第9课_子课.mp4', INTRO);              // 暂停的：不发
  put('新的教程_制作/第1课_x/第1课_x.mp4', INTRO);                         // 做课的文件夹：不是教程
  assert.deepEqual(A.scanSource(path.dirname(src)).map(i => [i.dir, i.lesson]).sort(), [['介绍', false], ['先导宣传片', false], ['第2课_回复', true]].sort());
  const r = await A.publishFolder(path.dirname(src));
  assert.deepEqual([r.ok, r.sent, r.skipped, r.failed], [true, 3, 0, []]);
  const locked = path.join(author.work, '通用工具', '新的教程', '第2课_回复', '第2课_回复' + L.EXT);
  const h = await L.headOf(locked);
  assert.equal(await L.digest(locked, Buffer.from(author.book[h.id].钥匙, 'base64')), crypto.createHash('sha256').update(B2).digest('hex'));
  assert.equal(fs.existsSync(path.join(author.work, '通用工具', '新的教程', '第2课_回复', '第2课_回复.mp4')), false);   // 原片不进项目
  assert.equal(server.lessons.get(h.id).locked, true);
  assert.equal([...server.lessons.values()].filter(l => l.course === '新的教程' && !l.locked).length, 2);
  const again = await A.publishFolder(path.dirname(src));
  assert.deepEqual([again.sent, again.skipped], [0, 3]);
  assert.match((await A.publishFolder(path.join(tmp, '没有这个文件夹'))).message, /没找到教程/);
});

test('更新一节课：原片文件夹里换成新的，在这一课上点「更新云上的」→ 重锁重传，服务器和云上的旧版删掉；同事那边的旧下载也清掉', async () => {
  const root = path.join(tmp, '未加密视频教程');
  const Au = author.make({ sourceRoot: () => root });
  await Au.list();
  const dir = '第2课_回复', parts = ['通用工具', '新的教程', dir, dir + L.EXT];
  const oldId = [...server.lessons.values()].find(l => l.course === '新的教程' && l.dir === dir).id;
  const pc = machine('同事3');                                              // 同事先把旧版整份下好
  const V = pc.make();
  await V.list();
  await V.prepare(oldId);
  await V.settled(oldId);
  const oldCache = path.join(pc.work, '通用工具', '教程下载', oldId + L.EXT);
  assert.equal(fs.existsSync(oldCache), true);

  assert.equal((await Au.publish(parts)).skipped, true);                    // 原片没换：不重传
  const B3 = crypto.randomBytes(2 * L.CHUNK + 5);
  const src = path.join(root, '通用工具', '新的教程', dir, dir + '.mp4');
  fs.writeFileSync(src, B3);
  const later = new Date(Date.now() + 60e3);
  fs.utimesSync(src, later, later);                                         // 原片比锁好的那份新
  const r = await Au.publish(parts);
  assert.equal(r.ok, true, r.message);
  assert.notEqual(r.id, oldId);
  assert.deepEqual([...server.lessons.values()].filter(l => l.course === '新的教程' && l.dir === dir).map(l => l.id), [r.id]);   // 服务器上只留新的
  assert.equal(oss.has(oldId + '.lsv'), false);                             // 云上的旧版删了
  assert.equal(oss.has(r.id + '.lsv'), true);

  await V.list();                                                           // 同事那边下回打开
  assert.equal(fs.existsSync(oldCache), false);                             // 旧下载清掉了
  const got = await V.prepare(r.id), rd = got.reader(), out = [];
  for (let i = 0; i < L.count(got.head); i++) out.push(await rd.read(i));
  assert.equal(Buffer.concat(out).equals(B3), true);                        // 看到的是新的
  await V.settled(r.id);
  assert.match((await Au.publish(['通用工具', '新的教程', '没有这个.mp4'])).message, /找不到这个片子的原片/);
});

test('发课只认教程里的课、先导片和介绍', async () => {
  for (const bad of [['通用工具', 'Codex教程', '..', 'a.mp4'], ['项目', 'Codex教程', '第1课_界面', 'a.mp4'], ['通用工具', '流水线', '第1课_界面', 'a.mp4'], ['通用工具', 'Codex教程', '第1课_界面', 'a.wav'], ['通用工具', 'Codex教程']]) {
    assert.match((await A.publish(bad)).message, /不能发/, JSON.stringify(bad));
  }
});

test('作者自己看：原地那一份直接放，不去云上下', async () => {
  const f0 = fetches;
  const k0 = server.keyAsks;
  const got = await A.prepare(lessonId);
  const r = got.reader();
  assert.equal((await r.read(0)).equals(ORIG.subarray(0, L.CHUNK)), true);
  await r.close();
  assert.equal(fetches, f0);
  assert.equal(server.keyAsks, k0);   // 钥匙在作者本机的钥匙本里
});

const viewer = machine('同事');
test('同事看：拿课表、向服务器要钥匙，边看边下，开出来和原片一样；下完了不再下', async () => {
  const k0 = server.keyAsks;
  const V = viewer.make();
  const ls = await V.list();
  assert.equal(ls.canPublish, true);   // 假服务器对谁都说是作者；真的服务器只对作者说
  const l = ls.lessons.find(x => x.id === lessonId);
  assert.deepEqual([l.url, l.local.state], ['', 'none']);                   // 加密课不给页面地址
  assert.equal(ls.lessons.find(x => x.id === introId).url, BASE + introId + '.mp4');   // 不加密的直接给地址
  const got = await V.prepare(lessonId);
  assert.equal(server.keyAsks, k0 + 1);
  const r = got.reader();
  const parts = [];
  for (let i = 0; i < L.count(got.head); i++) parts.push(await r.read(i));
  assert.equal(Buffer.concat(parts).equals(ORIG), true);
  await V.settled(lessonId);
  const file = path.join(viewer.work, '通用工具', '教程下载', lessonId + L.EXT);
  assert.equal(fs.existsSync(file + PART), false);                          // 下完了，记进度的那份删了
  assert.equal(fs.readFileSync(file).equals(oss.get(lessonId + '.lsv')), true);   // 存在本机的也是锁着的
  assert.deepEqual(V.status([lessonId]).lessons[lessonId], { state: 'full', percent: 100 });
  const f0 = fetches;
  const V2 = viewer.make();                                                 // 关了软件再开
  await V2.list();
  const again = await V2.prepare(lessonId);
  assert.equal((await again.reader().read(3)).equals(ORIG.subarray(3 * L.CHUNK)), true);
  assert.equal(fetches, f0);                                                // 一块也没再下
});

test('钥匙存 72 小时：没过期不问服务器（没网也能看）；过期了要联网再要；账号停用就看不了', async () => {
  const V = viewer.make();
  await V.list();
  const asks = server.keyAsks;
  server.offline = true;
  viewer.clock.t += 71 * 3600e3;
  assert.equal(typeof (await V.keyOf(lessonId)), 'string');                 // 71 小时：照样能看
  viewer.clock.t += 2 * 3600e3;
  await assert.rejects(V.keyOf(lessonId), /钥匙过期了.*联上网/);           // 73 小时、没网
  server.offline = false;
  await V.keyOf(lessonId);
  assert.equal(server.keyAsks, asks + 1);                                   // 联上网再要了一回
  viewer.clock.t += 80 * 3600e3;
  server.disabled = true;
  await assert.rejects(V.keyOf(lessonId), /账号已停用/);
  assert.deepEqual(viewer.cacheRead(), {});                                 // 存着的钥匙全清了
  server.disabled = false;
});

test('下到一半断了：记着下了哪几块，下回接着下，下过的不再下', async () => {
  const pc = machine('断网的同事');
  const V = pc.make();
  await V.list();
  const f0 = fetches;
  failAfter = f0 + 3;                                                       // 头一块、第 0 块之后再取一块就断
  const got = await V.prepare(lessonId);
  await V.settled(lessonId);
  const file = path.join(pc.work, '通用工具', '教程下载', lessonId + L.EXT);
  assert.equal(fs.existsSync(file + PART), true);
  const st = V.status([lessonId]).lessons[lessonId];
  assert.equal(st.state, 'part');
  assert.ok(st.percent > 0 && st.percent < 100, String(st.percent));
  failAfter = Infinity;
  const done = fetches;
  const V2 = pc.make();                                                     // 软件重开
  await V2.list();
  assert.equal((await V2.list()).lessons.find(x => x.id === lessonId).local.state, 'part');
  const again = await V2.prepare(lessonId);
  await V2.settled(lessonId);
  assert.equal(fs.existsSync(file + PART), false);
  assert.ok(fetches - done <= L.count(got.head) - 1, `重开后又下了 ${fetches - done} 块`);   // 下过的块没重下
  const r = again.reader(), out = [];
  for (let i = 0; i < L.count(again.head); i++) out.push(await r.read(i));
  assert.equal(Buffer.concat(out).equals(ORIG), true);
});

test('课表：连不上服务器照上回存的摆（这时不算作者）；认不出的课不摆', async () => {
  const V = viewer.make();
  server.offline = true;
  const ls = await V.list();
  assert.deepEqual([ls.ok, ls.offline, ls.canPublish], [true, true, false]);
  assert.ok(ls.lessons.some(x => x.id === lessonId));
  server.offline = false;
  server.lessons.set('f'.repeat(32), { id: 'f'.repeat(32), course: '../坏的', dir: 'x', no: 1, title: 'x', locked: true, size: 9, url: 'https://oss.test/x' });
  assert.equal((await V.list()).lessons.some(x => x.id === 'f'.repeat(32)), false);
  server.lessons.delete('f'.repeat(32));
  await assert.rejects(V.prepare('0'.repeat(32)), /课表里没有这一课/);
  await assert.rejects(V.prepare(introId), /不加密/);
});

test('作者撤课：服务器上没了，云上的文件也删了', async () => {
  await A.list();
  const r = await A.unpublish(introId);
  assert.equal(r.ok, true, r.message);
  assert.equal(server.lessons.has(introId), false);
  assert.equal(oss.has(introId + '.mp4'), false);
});

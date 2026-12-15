/* 视频教程页：左边课表，右边放片。
   课表一套一个标题，点它展开、收起；一打开只展开正在看的那一套，换到别的套里的课，那一套自己展开（12-03 他嫌一下子全摊开太多）。
   课从两处来：本机 通用工具 里的「…教程」文件夹（怎么认见 教程目录.js），和服务器上的课表（云上的课，desk.lesson.list）；同一课并成一条。
   本机没锁的经本机服务整份取来放（和流水线放样片同一条路）。加密课（本机的「.加密视频」、云上的）找壳子要一个只在软件里放得出来的地址：
   壳子开锁、云上的边看边下、放着时窗口防录屏；画面上飘着「本课程由李自伟制作」。先导片、介绍不加密：本机有就放本机的，没有就直接放云上的地址。
   作者（服务器说 canPublish）每课下面有「发到云上」「从云上撤下」。
   每课的素材、提示词（课的文件夹里「素材」「提示词」两个文件夹，发课时一起上云，桌面版 lib/lesson-packs.js）：云上有就摆「下载素材」「下载提示词」，
   壳子下到电脑的「下载\教程配套\套\课\」、下完打开文件夹；只在作者本机有的摆「打开…文件夹」。
   看到哪记在这台电脑的浏览器里；切到别的页（这一页藏起来）自己停。片子不给下载、画中画、投屏；全屏是整块全屏（水印跟着），用右上角的钮或双击画面。 */
(function () {
'use strict';
const { LINK, FS, store } = window.Base;
const { h, icon, toast, confirmDlg } = window.UI;
const L = window.Lessons;
const HOME = ['通用工具'];   // 一套套课放在这里面
const KEY = 'antou:tutorial:seen';
const SAVE_MS = 3000;       // 放着的时候隔这么久记一回看到哪
const POLL_MS = 1500;       // 在边看边下、在发课的时候，隔这么久问一回到哪了
const MARK_TEXT = '本课程由李自伟制作';   // 加密课上飘着的水印（12-02 他定）
const desk = window.desk && window.desk.lesson ? window.desk.lesson : null;   // 不在软件里开的（浏览器）没有：加密课、云上的课都看不了
const $ = id => document.getElementById(id);

let courses = [];
let state = L.fix(readSaved());
let cur = null;      // 右边摆着的那一课
let url = '';        // 正放着的那一份，用完要还
let ticket = 0;      // 取片要等：等回来时人已经点了别的课，这一份就不要了
let savedAt = 0;
let canPublish = false, cloudSay = '';   // 是不是作者；云上的课表没拿到时说一句
let jobs = {};                           // 正在发的课（套/课 → 到哪一步了）
let pollTimer = 0, markTimer = 0;
const sending = new Set();               // 这一页点了「发到云上」、还没回话的课
let batch = false;                       // 正在从原片文件夹整批发
const packs = new Map();                 // 课 → 壳子说的素材、提示词 { local, cloud, message }（重新找一遍时清掉）
const getting = new Set();               // 正在下的配套：编号/组
let packPct = {}, packTicket = 0;        // 正在下的配套到哪了（编号/组 → 百分之几）
const rows = new Map();    // 课 → 课表里它那一行
const heads = new Map();   // 一套课 → 标题上的「看完 x / y」
const opened = new Set();  // 课表上展开着的几套（只记在这一页里：下回打开还是只展开正在看的那一套）

function readSaved() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; } }
const save = () => store(KEY, JSON.stringify(state));
const partsOf = (l, name) => (l.root ? [...HOME, l.course, name] : [...HOME, l.course, l.dir, name]);

const video = h('video', { controls: true, playsinline: true, preload: 'auto', controlslist: 'nodownload nofullscreen noremoteplayback', disablepictureinpicture: true, disableremoteplayback: true });
const cover = h('div', { class: 'vt-cover' });
const mark = h('div', { class: 'vt-mark', hidden: true });   // 加密课上飘着的水印
const full = h('button', { type: 'button', class: 'vt-full', title: '全屏（双击画面也行，Esc 退出）', onclick: () => toggleFull() }, '全屏');
const stage = h('div', { class: 'vt-stage' }, video, mark, full, cover);
const info = h('div', { class: 'vt-info' });
const list = h('nav', { class: 'vt-list' });
const view = h('section', { class: 'vt-view' }, h('div', { class: 'vt-col' }, stage, info));
const main = $('vt-main');

/* ---------- 找课：通用工具 → 一套套课 → 一课课（还有先导片、套里直接放的介绍）→ 里面的文件。哪一层读不出来就当它是空的 ---------- */
const names = (ents, kind) => ents.filter(e => e.kind === kind).map(e => e.name);
async function scan() {
  const tops = names(await FS.list(HOME), 'directory').filter(L.isCourse);
  return L.build(await Promise.all(tops.map(async name => {
    const ents = await FS.list([...HOME, name]).catch(() => []);
    const dirs = names(ents, 'directory').filter(d => L.lessonOf(d) || L.isIntroDir(d));
    return { name, files: names(ents, 'file'), lessons: await Promise.all(dirs.map(async dir => ({ dir, files: names(await FS.list([...HOME, name, dir]).catch(() => []), 'file') }))) };
  })));
}
/* 云上的课表：连不上服务器时壳子给上回存的那份（offline） */
async function cloudList() {
  if (!desk) return { ok: false, lessons: [] };
  try { const r = await desk.list(); return r && r.ok ? r : { ok: false, lessons: [], message: (r && r.message) || '' }; }
  catch (e) { return { ok: false, lessons: [], message: e.message || String(e) }; }
}

/* ---------- 记看到哪 ---------- */
function note(ended) {
  if (!cur || !url || !video.duration) return;   // 没在放的不记
  state = L.mark(state, cur.id, video.currentTime, video.duration, ended);
  save();
  savedAt = Date.now();
  syncRow(cur.id);
}
function drop() {
  video.onloadedmetadata = video.onerror = null;
  video.pause();
  showMark(false);
  if (!url) return;
  video.removeAttribute('src');
  video.load();
  release(url);
  url = '';
}
/* 用完的片子：本机的那一份还回去；加密课的地址交还壳子（它收回地址、关掉防录屏）；云上的公开地址不用还 */
function release(u) {
  if (u.startsWith('blob:')) URL.revokeObjectURL(u);
  else if (u.startsWith('lesson:') && desk) desk.close(u).catch(() => {});
}
/* 加密课：找壳子要一个只在软件里放得出来的地址（云上的给 { id }，本机的给文件） */
async function unlock(what) {
  if (!desk) throw new Error('加密课只能在软件里看');
  const r = await desk.open(what);
  if (!r || !r.ok) throw new Error((r && r.message) || '软件没给地址');
  return r.url;
}
/* 这一课从哪放：云上加密的找壳子（边看边下）；本机加密的找壳子；本机没锁的整份取来；只在云上的不加密片直接放地址 */
async function sourceOf(l) {
  if (l.cloud && l.cloud.locked) return unlock({ id: l.cloud.id });
  if (l.video && l.locked) return unlock(partsOf(l, l.video));
  if (l.video) return URL.createObjectURL(await FS.file(partsOf(l, l.video)));
  if (l.cloud && l.cloud.url) return l.cloud.url;
  throw new Error('这一课没有视频');
}

/* ---------- 水印、全屏 ---------- */
function moveMark() {
  mark.style.left = (4 + Math.random() * 56) + '%';
  mark.style.top = (6 + Math.random() * 78) + '%';
}
function showMark(on) {
  clearInterval(markTimer);
  mark.hidden = !on;
  mark.textContent = MARK_TEXT;
  if (on) { moveMark(); markTimer = setInterval(moveMark, 6000); }
}
function toggleFull() {
  (document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen()).catch(() => {});
}
video.addEventListener('dblclick', e => { e.preventDefault(); toggleFull(); });
document.addEventListener('fullscreenchange', () => { if (document.fullscreenElement === video) document.exitFullscreen().catch(() => {}); });   // 片子单独全屏会把水印盖住：退回来，只许整块全屏

/* ---------- 盖在片子上的一层 ---------- */
function setCover(kind, why) {
  cover.hidden = kind === 'off';
  if (kind === 'off') return cover.replaceChildren();
  if (kind === 'loading') return cover.replaceChildren(h('p', { class: 'vt-say' }, '正在打开…'));
  if (kind === 'error') return cover.replaceChildren(h('p', { class: 'vt-say' }, '打不开这一课：' + why), h('button', { type: 'button', class: 'btn', onclick: () => play() }, '再试一次'));
  if (kind === 'ended') {
    const { next } = L.around(courses, cur.id);
    return cover.replaceChildren(h('p', { class: 'vt-say' }, '这一课看完了'), h('div', { class: 'acts' },
      h('button', { type: 'button', class: 'btn', onclick: () => play(0) }, '再看一遍'),
      next ? h('button', { type: 'button', class: 'btn zhu', onclick: () => go(next) }, '下一课：' + next.title) : null));
  }
  const at = L.resumeAt(state, cur.id);   // start：还没点开
  cover.replaceChildren(
    h('button', { type: 'button', class: 'vt-go', title: '开始看', onclick: () => play() }, icon('play')),
    h('p', { class: 'vt-say' }, at ? '接着看（上回看到 ' + L.clock(at) + '）' : L.isDone(state, cur.id) ? '看过了，再看一遍' : '开始看'));
}

/* ---------- 放片 ---------- */
/* from：从第几秒起；不写就接着上回 */
async function play(from) {
  const l = cur, my = ++ticket;
  if (!l) return;
  drop();
  setCover('loading');
  try {
    const src = await sourceOf(l);
    if (my !== ticket) return release(src);
    url = src;
    poll();
    await new Promise((ok, bad) => {
      video.onloadedmetadata = ok;
      video.onerror = () => bad(new Error('这个视频放不了'));
      video.src = url;
    });
    if (my !== ticket) return;
    const at = from != null ? from : L.resumeAt(state, l.id);
    if (at) video.currentTime = at;
    setCover('off');
    showMark(L.lockedOf(l));
    note(false);   // 一点开就记下全长，课表上跟着显示
    video.play().catch(() => {});   // 不让自己放的时候就停在那儿，人点一下就放
  } catch (e) {
    if (my !== ticket) return;
    drop();
    setCover('error', e.message || String(e));
  }
}
/* 右边换成这一课：先不取片，等人点「开始看」 */
function show(l) {
  note(false);
  ticket++;
  drop();
  cur = l;
  state = { ...state, last: l.id };
  save();
  for (const [id, row] of rows) row.classList.toggle('on', id === l.id);
  drawInfo();
  setCover('start');
  const row = rows.get(l.id);
  if (!row) return;
  opened.add(l.course);
  row.closest('details').open = true;   // 收着的那一套先展开，课表上才看得见这一课
  row.scrollIntoView({ block: 'nearest' });
}
const go = l => { show(l); play(); };

video.addEventListener('timeupdate', () => { if (Date.now() - savedAt >= SAVE_MS) note(false); });
video.addEventListener('pause', () => note(false));
video.addEventListener('ended', () => { note(true); setCover('ended'); });
document.addEventListener('visibilitychange', () => { if (document.hidden) video.pause(); else poll(); });
window.addEventListener('pagehide', () => note(false));

/* ---------- 边看边下到哪了、在发的课：问壳子（只在有事的时候问） ---------- */
const dlText = l => (l.cloud && l.cloud.locked && l.cloud.state === 'part' ? '下 ' + l.cloud.percent + '%' : '');
function poll() {
  clearTimeout(pollTimer);
  const watching = cur && cur.cloud && cur.cloud.locked && url;
  if (!desk || document.hidden || (!watching && !sending.size && !batch && !getting.size)) return;
  const ids = L.flat(courses).filter(l => l.cloud && l.cloud.locked).map(l => l.cloud.id);
  desk.status(ids).then(s => {
    if (!s) return;
    jobs = s.jobs || {};
    packPct = s.packs || {};
    for (const b of info.querySelectorAll('.vt-pack button[data-key]')) if (getting.has(b.dataset.key)) b.textContent = '下载中 ' + (packPct[b.dataset.key] || 0) + '%';
    const now = Object.entries(jobs)[0];
    $('vt-pubsay').textContent = batch ? (now ? '正在发：' + now[0] + '（' + now[1] + '）' : '正在发…') : '';
    for (const l of L.flat(courses)) {
      const x = l.cloud && s.lessons[l.cloud.id];
      if (x && (x.state !== l.cloud.state || x.percent !== l.cloud.percent)) { l.cloud.state = x.state; l.cloud.percent = x.percent; syncRow(l.id); }
    }
    if (cur) drawNotes();
  }).catch(() => {}).finally(() => { pollTimer = setTimeout(poll, POLL_MS); });
}

/* ---------- 发课、撤课（作者） ---------- */
async function publish(l) {
  if (!desk || sending.has(l.id)) return;
  sending.add(l.id);
  drawNotes();
  poll();
  const parts = l.video ? partsOf(l, l.video) : [...HOME, l.course, l.dir, l.dir + '.mp4'];   // 本机没有的：壳子到原片文件夹里同样的位置找
  const r = await desk.publish(parts).catch(e => ({ ok: false, message: e.message || String(e) }));
  sending.delete(l.id);
  toast(r && r.ok ? (r.skipped ? '云上已经是这一份了：原片和素材、提示词都没换过' : '发好了：' + l.title + (r.pack && r.pack.files ? '（带素材、提示词 ' + r.pack.files + ' 个文件）' : '')) : '没发成：' + ((r && r.message) || ''), r && r.ok ? undefined : 'err');
  load();
}
/* 从原片文件夹整批发（顶上那个钮，只有作者看得到）：壳子先让人挑文件夹 */
async function publishAll() {
  if (!desk || batch) return;
  const btn = $('vt-publish');
  batch = true;
  btn.disabled = true;
  poll();
  const r = await desk.publishFolder().catch(e => ({ ok: false, message: e.message || String(e) }));
  batch = false;
  btn.disabled = false;
  $('vt-pubsay').textContent = '';
  if (r && r.canceled) return;
  if (r && r.failed) toast('发了 ' + r.sent + ' 课，云上原来就有的 ' + r.skipped + ' 课' + (r.failed.length ? '；没成 ' + r.failed.length + ' 课：' + r.failed.slice(0, 3).map(x => x.课 + '（' + x.message + '）').join('；') : ''), r.failed.length ? 'err' : undefined);
  else toast('没发成：' + ((r && r.message) || ''), 'err');
  load();
}
async function unpublish(l) {
  if (!desk || !l.cloud) return;
  const yes = await confirmDlg({ title: '从云上撤下这一课？', body: '「' + l.title + '」撤下以后，别人就看不到了。你这台电脑上的文件不动。', ok: '撤下', danger: true });
  if (!yes) return;
  const r = await desk.unpublish(l.cloud.id).catch(e => ({ ok: false, message: e.message || String(e) }));
  toast(r && r.ok ? '撤下了：' + l.title : '没撤成：' + ((r && r.message) || ''), r && r.ok ? undefined : 'err');
  load();
}

/* ---------- 画 ---------- */
const lessonNumber = l => l.displayNo ?? l.no;
const showNumberWhenDone = l => l.displayNo > 0 && !l.subNo;
function lessonLabel(l) {
  if (l.intro) return '课外的片';
  const no = lessonNumber(l);
  if (!l.subNo) return '第 ' + no + ' 课';
  return (no ? '第 ' + no + ' 课 · ' : '') + '子课 ' + l.subNo;
}
function syncRow(id) {
  const row = rows.get(id), l = L.find(courses, id);
  if (!row || !l) return;
  const done = L.isDone(state, id), len = L.lengthOf(state, id), no = row.querySelector('.vt-no');
  if (row.classList.contains('done') !== done || !no.firstChild) {
    row.classList.toggle('done', done);
    const badge = l.intro ? '序' : l.subNo ? '附' : String(lessonNumber(l));
    no.replaceChildren(done && !showNumberWhenDone(l) ? icon('check') : badge);
  }
  row.querySelector('.vt-dur').textContent = dlText(l) || (len ? L.clock(len) : '');
  const c = courses.find(x => x.name === l.course);
  const counted = L.countedLessons(c);
  heads.get(l.course).textContent = '看完 ' + L.doneCount(state, counted) + ' / ' + counted.length;
  drawSum();
}
function drawSum() {
  const all = courses.flatMap(L.countedLessons), sum = $('vt-sum');
  sum.hidden = !all.length;
  sum.textContent = courses.length + ' 套 · ' + all.length + ' 课 · 看完 ' + L.doneCount(state, all) + ' 课' + (cloudSay ? ' · ' + cloudSay : '');
}
function drawList() {
  rows.clear();
  heads.clear();
  list.replaceChildren(...courses.map(c => {
    const seen = h('span', { class: 'vt-seen' });
    heads.set(c.name, seen);
    return h('details', { class: 'vt-course', open: opened.has(c.name), ontoggle: e => opened[e.target.open ? 'add' : 'delete'](c.name) },
      h('summary', { title: c.name }, h('h2', null, icon('chev'), h('span', { class: 'vt-cname' }, c.name), seen)), c.lessons.map(l => {
      const row = h('button', { type: 'button', class: l.subNo ? 'vt-row vt-sub' : 'vt-row', title: l.title, 'data-id': l.id, onclick: () => go(l) },
        h('span', { class: 'vt-no' }), h('span', { class: 'vt-name' }, l.title),
        showNumberWhenDone(l) ? h('span', { class: 'vt-done', role: 'img', title: '已看完', 'aria-label': '已看完' }, icon('check')) : null,
        L.lockedOf(l) ? h('span', { class: 'vt-lock', title: '加密课：只在本软件里放得出来' }, '加密') : null, h('span', { class: 'vt-dur' }));
      rows.set(l.id, row);
      return row;
    }));
  }));
  for (const l of L.flat(courses)) syncRow(l.id);
}
const reveal = (parts, name, say) => LINK.req('POST', LINK.url(parts) + '?reveal').then(() => toast(say || '在资源管理器里选中了「' + name + '」'), e => toast('打不开文件夹：' + e.message, 'err'));
function drawInfo() {
  const l = cur, { prev, next } = L.around(courses, l.id);
  info.replaceChildren(...[   // 空的那几样拿掉：replaceChildren 会把 null 写成字
    h('div', { class: 'vt-head' },
      h('div', null, h('p', { class: 'vt-lead' }, l.course + ' · ' + lessonLabel(l)), h('h2', { class: 'vt-h' }, l.title)),
      h('div', { class: 'vt-nav' },
        h('button', { type: 'button', class: 'btn sm', disabled: !prev, title: prev ? prev.title : '', onclick: () => prev && go(prev) }, icon('chevL'), '上一课'),
        h('button', { type: 'button', class: 'btn sm', disabled: !next, title: next ? next.title : '', onclick: () => next && go(next) }, '下一课', icon('chev')))),
    h('div', { class: 'vt-notes' }),
    h('div', { class: 'vt-mats vt-pack', hidden: true }),
    l.materials.length ? h('div', { class: 'vt-mats' }, h('h3', null, '配套材料'), l.materials.map(name =>
      h('div', { class: 'vt-mat' }, icon('doc'), h('span', { title: name }, name),
        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => reveal(partsOf(l, name), name) }, '在文件夹里找到它')))) : null,
  ].filter(Boolean));
  drawNotes();
  drawPack();
}
/* ---------- 这一课的素材、提示词 ---------- */
const sizeText = b => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
const namesText = files => files.slice(0, 5).map(f => f.name).join('、') + (files.length > 5 ? ' 等' : '');
const sameFiles = (a, b) => JSON.stringify(a.map(g => [g.name, g.files.map(f => [f.name, f.size])])) === JSON.stringify(b.map(g => [g.name, g.files.map(f => [f.name, f.size])]));
/* 先问壳子这一课有哪些（问过的记着，换课回来不再问），再摆：云上有的摆下载钮，只在作者本机有的摆「打开…文件夹」 */
async function drawPack() {
  const l = cur, my = ++packTicket;
  if (!l || !desk || !desk.pack) return;   // 旧壳子没有这一样
  let p = packs.get(l.id);
  if (!p) {
    p = await desk.pack({ id: l.cloud ? l.cloud.id : '', course: l.course, dir: l.dir }).catch(e => ({ ok: false, message: e.message || String(e) }));
    if (p && p.ok && !p.message) packs.set(l.id, p);
  }
  const box = info.querySelector('.vt-pack');
  if (my !== packTicket || cur !== l || !box) return;
  const rows = packRows(l, p || {});
  box.hidden = !rows.length;
  box.replaceChildren(...rows);
}
function packRows(l, p) {
  const cloud = p.cloud || [], local = p.local || [], groups = cloud.length ? cloud : local;
  if (!groups.length) return p.message && l.cloud ? [h('h3', null, '素材和提示词'), h('p', { class: 'vt-locknote' }, '没取到：' + p.message + '。联上网再点「重新找一遍」。')] : [];
  const rows = groups.map(g => {
    const key = cloud.length ? l.cloud.id + '/' + g.name : '', busy = getting.has(key);
    return h('div', { class: 'vt-mat' }, icon(g.name === '提示词' ? 'doc' : 'image'),
      h('span', { title: g.files.map(f => f.name).join('\n') }, g.name + '：' + g.files.length + ' 个文件，' + sizeText(g.files.reduce((s, f) => s + f.size, 0)) + '（' + namesText(g.files) + '）'),
      cloud.length
        ? h('button', { type: 'button', class: 'btn sm', disabled: busy, 'data-key': key, onclick: () => getPack(l, g.name) }, busy ? '下载中 ' + (packPct[key] || 0) + '%' : '下载' + g.name)
        : h('button', { type: 'button', class: 'btn sm ghost', onclick: () => reveal([...HOME, l.course, l.dir, g.name], g.name) }, '打开' + g.name + '文件夹'));
  });
  const say = [cloud.length ? '下好放在这台电脑的「下载」文件夹里（下载 › 教程配套 › ' + l.course + ' › ' + l.dir + '），下完自动打开。' : ''];
  if (canPublish && local.length && !sameFiles(local, cloud)) say.push(cloud.length ? '你本机的素材、提示词和云上的不一样：点「更新云上的」发上去。' : l.cloud ? '你本机的素材、提示词还没发到云上：点「更新云上的」发上去。' : '发课时会一起发到云上。');
  return [h('h3', null, '素材和提示词'), ...rows, ...say.filter(Boolean).map(t => h('p', { class: 'vt-locknote' }, t))];
}
/* 点「下载素材」「下载提示词」：壳子下到「下载\教程配套」，下好自己打开那个文件夹 */
async function getPack(l, group) {
  const key = l.cloud.id + '/' + group;
  if (!desk || getting.has(key)) return;
  getting.add(key);
  if (cur === l) drawPack();
  poll();
  const r = await desk.getPack(l.cloud.id, group).catch(e => ({ ok: false, message: e.message || String(e) }));
  getting.delete(key);
  toast(r && r.ok ? (r.fresh ? '下好了：' + l.title + '的' + group + '，' + r.files + ' 个文件' : '早就下好了，没变：' + l.title + '的' + group) + '。文件夹打开了。' : '没下成：' + ((r && r.message) || ''), r && r.ok ? undefined : 'err');
  if (cur === l) drawPack();
}
/* 片子下面那几句：加密、边看边下到哪了；作者的发课钮（发着的时候换成到哪一步） */
function drawNotes() {
  const box = info.querySelector('.vt-notes'), l = cur;
  if (!box || !l) return;
  const job = jobs[l.course + '/' + l.dir];
  const say = [
    L.lockedOf(l) ? '加密课：只在本软件里放得出来。放的时候，别的软件录屏、截图都录不到画面。' : '',
    l.cloud && l.cloud.locked && l.cloud.state !== 'full' ? '云上的课：边看边下，下完存在这台电脑上，下回不用再下' + (l.cloud.state === 'part' ? '（已下 ' + l.cloud.percent + '%）' : '') + '。' : '',
  ].filter(Boolean);
  if (canPublish && l.cloud) say.push('要更新这一课：把新做好的原片放进原片文件夹（E 盘「未加密视频教程」）里这一课的位置，名字不变、换掉旧的，再点「更新云上的」。别人下回打开就是新的。');
  const acts = canPublish && (l.video || l.cloud) ? (sending.has(l.id) || job ? [h('span', { class: 'vt-job' }, '正在发到云上：' + (job || '准备'))] : [
    h('button', { type: 'button', class: 'btn sm', onclick: () => publish(l) }, l.cloud ? '更新云上的' : l.intro ? '发到云上（不加密）' : '发到云上'),
    l.cloud ? h('button', { type: 'button', class: 'btn sm ghost', onclick: () => unpublish(l) }, '从云上撤下') : null,
  ]) : [];
  box.replaceChildren(...say.map(t => h('p', { class: 'vt-locknote' }, t)), ...(acts.length ? [h('div', { class: 'vt-pub' }, ...acts.filter(Boolean))] : []));
}
/* 一课都没有：告诉人课该放哪 */
function drawEmpty(title, say) {
  $('vt-sum').hidden = true;
  main.replaceChildren(h('div', { class: 'welcome' }, h('div', { class: 'w-inner' },
    h('p', { class: 'w-title sm' }, title),
    h('p', { class: 'w-note' }, say),
    h('div', { class: 'acts' },
      LINK.on ? h('button', { type: 'button', class: 'btn', onclick: () => reveal(HOME, '通用工具', '在资源管理器里选中了「通用工具」：双击进去，把教程文件夹放在里面') }, icon('folderOpen'), '打开放教程的地方') : null,
      h('button', { type: 'button', class: 'btn ink', onclick: load }, icon('refresh'), '重新找一遍')))));
}

/* ---------- 开头、重新找一遍 ---------- */
async function load() {
  const btn = $('vt-rescan');
  btn.disabled = true;
  packs.clear();
  let found = [], why = '';
  const cl = cloudList();
  try {
    if (LINK.on || await LINK.up()) found = await scan();
  } catch (e) { why = e.message || String(e); }
  const c = await cl;
  canPublish = !!c.canPublish;
  $('vt-publish').hidden = !canPublish;
  cloudSay = c.offline ? '连不上服务器，云上的课照上回的摆' : !c.ok && desk ? '云上的课表没拿到' : '';
  const all = L.merge(found, c.lessons || []);
  btn.disabled = false;
  if (!all.length) {
    note(false);
    ticket++;
    drop();
    cur = null;
    courses = [];
    if (!LINK.on && !desk) return drawEmpty('本机服务没开', '教程是经本机服务读的。从软件里打开这一页，或者先把流水线开起来。');
    return drawEmpty(why ? '找教程时出错了' : '还没有教程', why || (c.message ? '云上的课表没拿到：' + c.message + '。' : '') + '云上发了课，这里会自己摆出来；也可以把拿到的教程文件夹（比如「Codex教程」）放进工作文件夹的「通用工具」里，再点「重新找一遍」。');
  }
  courses = all;
  const top = list.scrollTop;
  if (list.parentNode !== main) main.replaceChildren(list, view);   // 已经摆着的不重摆：重摆会把正放着的片子停掉
  drawList();
  list.scrollTop = top;
  const keep = cur && L.find(courses, cur.id);
  if (!keep) return show(L.first(courses, state));
  cur = keep;   // 正看着的那一课还在：不打断，只把课表和下面的字换新
  rows.get(keep.id).classList.add('on');
  drawInfo();
  poll();
}

$('vt-rescan').addEventListener('click', load);
$('vt-publish').addEventListener('click', publishAll);
load();
})();

/* 视频教程页认课、记看到哪（window.Lessons）。只算，不碰页面和文件。
   一套课：通用工具 里名字以「教程」结尾的文件夹（Codex教程、流水线教程……）。
   一节课：里面的「第N课_标题」文件夹；视频是和文件夹同名的那个，没有同名的就拿头一个视频。没有视频的节不摆。
     锁上的（「.加密视频」，桌面版 lib/lessons.js）优先：只有软件放得出来，放的时候防录屏、飘水印。
   课外的片（先导片、介绍）：套里直接放的视频（复刻案例介绍.mp4），或「先导…」文件夹里的同名视频。排在这一套最前面，不加密（12-02 他定）。
   云上的课（服务器给的课表，merge）：和本机同一套同一课的并成一条；本机没有的照样摆，放的时候边看边下。
   配套材料：这一节文件夹里的 PDF、Word、表格、幻灯片（做课时留下的截图、配音不算）。
   看到哪：{ last: 上回看的那一节, seen: { 节: { t: 看到第几秒, d: 全长几秒, done: 看完了 } } }，页面存在这台电脑的浏览器里。
   用到的：桌面版/页面/视频教程/视频教程.js。测试：node 通用工具/测试/视频教程_测试.cjs */
(function (root, factory) {
  const node = typeof module === 'object' && !!module.exports;
  const api = factory();
  if (node) module.exports = api; else root.Lessons = api;
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';
const RE_LESSON = /^第\s*(\d+)\s*课(?:[_\s·.、-]+(.*))?$/;
const RE_VIDEO = /\.(mp4|m4v|webm|mov)$/i;
const RE_LOCKED = /\.加密视频$/;
const RE_DOC = /\.(pdf|docx?|xlsx?|pptx?)$/i;
const SEEDANCE = 'Seedance提示词教程';
const RE_SUBLESSON = /^子课\s*([1-9]\d*)[_\s·.、-]+(.+)$/;
const DONE_LEFT = 5;   // 离结尾不到这么多秒就算看完，片尾那一下不用等
const RESUME_MIN = 3;  // 才看了这么几秒的，下回从头放

const hidden = n => /^[.~]/.test(n);   // 「~$」开头的是 Word 开着时的临时文件
const stem = n => n.replace(/\.[^.]+$/, '');
const byName = (a, b) => a.localeCompare(b, 'zh', { numeric: true });

const isCourse = name => /教程$/.test(name) && !hidden(name);
const isLocked = name => RE_LOCKED.test(name);
const isIntroDir = dir => /^先导/.test(dir) && !hidden(dir);   // 先导片的文件夹：里面放同名的视频
function lessonOf(dir) {
  const m = RE_LESSON.exec(dir);
  return m ? { no: Number(m[1]), title: (m[2] || '').trim() || '第 ' + Number(m[1]) + ' 课' } : null;
}
function pickVideo(dir, files) {
  const vs = files.filter(f => (RE_VIDEO.test(f) || isLocked(f)) && !hidden(f)).sort(byName);
  const same = vs.filter(f => stem(f) === dir);
  return same.find(isLocked) || same[0] || vs.find(isLocked) || vs[0] || '';
}
const materials = files => files.filter(f => RE_DOC.test(f) && !hidden(f)).sort(byName);

/* 一套里课的先后：课外的片在前，再照课号，子课跟在主课后面 */
const order = (a, b) => (b.intro - a.intro) || a.no - b.no || (a.subNo || 0) - (b.subNo || 0) || byName(a.dir, b.dir);
/* 课外的片（不加密）：root 说视频直接放在套里（不在课的文件夹里） */
const intro = (course, dir, video, root) => ({ id: course + '/' + dir, course, dir, no: 0, title: dir, video, locked: false, intro: true, root, materials: [] });

/* 扫出来的文件夹 → 课表。raw：[{ name: 一套课的文件夹名, files: [套里直接放的文件], lessons: [{ dir: 节的文件夹名, files: [文件名] }] }] */
function build(raw) {
  return raw.filter(c => isCourse(c.name)).map(c => {
    const lessons = c.lessons.map(l => {
      if (isIntroDir(l.dir)) { const v = l.files.find(f => RE_VIDEO.test(f) && stem(f) === l.dir); return v ? intro(c.name, l.dir, v, false) : null; }
      const at = lessonOf(l.dir), video = at ? pickVideo(l.dir, l.files) : '';
      return video ? { id: c.name + '/' + l.dir, course: c.name, dir: l.dir, no: at.no, title: at.title, video, locked: isLocked(video), intro: false, materials: materials(l.files) } : null;
    }).filter(Boolean);
    for (const f of c.files || []) if (RE_VIDEO.test(f) && !hidden(f)) lessons.push(intro(c.name, stem(f), f, true));
    return { name: c.name, lessons: lessons.sort(order) };
  }).filter(c => c.lessons.length).sort((a, b) => byName(a.name, b.name));
}
/* Seedance 主课按现有顺序连号，子课跟着原来同号的主课。课的文件和看课记录继续用原来的编号。 */
function numberSeedance(lessons) {
  const ordered = lessons.map(l => {
    const sub = l.intro ? null : RE_SUBLESSON.exec(l.title);
    return sub ? { ...l, subNo: Number(sub[1]), title: sub[2].trim() } : l;
  }).sort(order);
  let displayNo = 0, parentNo;
  return ordered.map(l => {
    if (l.intro) return l;
    if (l.subNo) return { ...l, displayNo: l.no === parentNo ? displayNo : 0 };
    parentNo = l.no;
    return { ...l, displayNo: ++displayNo };
  });
}

/* 并上云上的课：cloud 是壳子给的课表（desk.lesson.list 的 lessons）。本机同一套同一课的并成一条（记上 cloud），本机没有的另起一条 */
function merge(courses, cloud) {
  const map = new Map(courses.map(c => [c.name, { name: c.name, lessons: c.lessons.map(l => ({ ...l })) }]));
  for (const x of cloud || []) {
    const id = x.course + '/' + x.dir, local = x.local || {};
    const info = { id: x.id, locked: !!x.locked, size: x.size, url: x.url || '', state: local.state || 'none', percent: local.percent || 0 };
    let c = map.get(x.course);
    if (!c) map.set(x.course, c = { name: x.course, lessons: [] });
    const mine = c.lessons.find(l => l.id === id);
    if (mine) mine.cloud = info;
    else c.lessons.push({ id, course: x.course, dir: x.dir, no: x.no, title: x.title, video: '', locked: !!x.locked, intro: !x.locked, root: false, materials: [], cloud: info });
  }
  return [...map.values()].map(c => ({
    ...c,
    lessons: c.name === SEEDANCE ? numberSeedance(c.lessons) : c.lessons.sort(order),
  })).filter(c => c.lessons.length).sort((a, b) => byName(a.name, b.name));
}
/* 放的时候锁没锁：云上的看云上的，本机的看文件 */
const lockedOf = l => (l.cloud ? l.cloud.locked : l.locked);
const countedLessons = c => c.name === SEEDANCE ? c.lessons.filter(l => !l.intro && !l.subNo) : c.lessons;
const flat = courses => courses.flatMap(c => c.lessons);
const find = (courses, id) => flat(courses).find(l => l.id === id) || null;
function around(courses, id) {
  const all = flat(courses), i = all.findIndex(l => l.id === id);
  return { prev: i > 0 ? all[i - 1] : null, next: i >= 0 && i < all.length - 1 ? all[i + 1] : null };
}

/* ---------- 看到哪 ---------- */
const num = v => (typeof v === 'number' && isFinite(v) && v > 0 ? v : 0);
/* 存着的那一份读回来：认不出的当没看过 */
function fix(saved) {
  const s = saved && typeof saved === 'object' ? saved : {}, seen = {};
  if (s.seen && typeof s.seen === 'object') for (const id of Object.keys(s.seen)) {
    const v = s.seen[id];
    if (v && typeof v === 'object') seen[id] = { t: num(v.t), d: num(v.d), done: !!v.done };
  }
  return { last: typeof s.last === 'string' ? s.last : '', seen };
}
/* 这一节看到第 t 秒（全长 d 秒）；ended：放到头了。看完过的再看也还算看完 */
function mark(state, id, t, d, ended) {
  const old = state.seen[id] || { t: 0, d: 0, done: false };
  const len = num(d) || old.d, at = Math.min(num(t), len || num(t));
  const done = old.done || !!ended || (len > 0 && at >= len - DONE_LEFT);
  return { last: id, seen: { ...state.seen, [id]: { t: at, d: len, done } } };
}
/* 接着看从第几秒起：没看过、看完了、才看了几秒的都从头 */
function resumeAt(state, id) {
  const v = state.seen[id];
  if (!v || !v.d || v.t < RESUME_MIN || v.t >= v.d - DONE_LEFT) return 0;
  return v.t;
}
const isDone = (state, id) => !!(state.seen[id] && state.seen[id].done);
const doneCount = (state, lessons) => lessons.filter(l => isDone(state, l.id)).length;
const lengthOf = (state, id) => (state.seen[id] ? state.seen[id].d : 0);
/* 一打开先摆哪一节：上回看的那一节；没有就头一节没看完的；都看完了就头一节 */
function first(courses, state) {
  const all = flat(courses);
  return find(courses, state.last) || all.find(l => !isDone(state, l.id)) || all[0] || null;
}
/* 秒 → 1:05 */
function clock(sec) {
  const s = Math.floor(num(sec));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

return Object.freeze({ isCourse, isLocked, isIntroDir, lessonOf, pickVideo, materials, build, merge, lockedOf, countedLessons, flat, find, around, fix, mark, resumeAt, isDone, doneCount, lengthOf, first, clock, DONE_LEFT, RESUME_MIN });
});

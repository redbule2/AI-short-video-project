/* 真人参考（2026-11-27 他要的：真人库放服务器，团队里的人都能用、页面上分权限；生资产时能挑真人当脸的参考）
   资产那一步点开一个人物（不是关键帧、不是只用文字的），字那一块下面多一个「用真人脸」：
   1. 开一个挑真人的小窗：桌面版「我的团队 → 真人库」那份页面的 #/real-person/pick（照片在服务器上，只有桌面软件登录了才拿得到）；
   2. 那边挑好人、勾好照片（默认正脸、侧脸、全身各一张，最多 3 张），把原图交回来（postMessage，只认同一个本机服务）；
   3. 照片放进这个项目的 资产/人物和道具，名字「真人照_名字_正脸.jpg」（同名同内容的不重放，同名不同内容的接着编 2、3）；
   4. 让 AI 照这几张写这个人物的出图提示词：参考图写进字的开头「图N：…」，出图时一起交给 Codex（人物卡.js 的规矩里写着挂了真人照的照真人画）。
   用到的：资产详情.js（字那一块下面那一排钮）、资产.html；挑真人那一页在 通用工具/桌面版/考试/src/views/real-person/pick。
   测试：node 通用工具/测试/真人参考_测试.cjs */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RealRef = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const PICK = '/通用工具/桌面版/页面/考试/index.html#/real-person/pick';
  const DIR = ['资产', '人物和道具'];
  const ANGLES = ['正脸', '侧脸', '全身', '其他'];
  const EXT = { png: 'png', jpg: 'jpg', webp: 'webp' };
  const MAX = 3, MAX_BYTES = 8 * 1024 * 1024;

  /* 名字放进文件名：去掉文件名里不许有的字（<>:"/\|?* 和看不见的），空白并成一个，最多 40 个字 */
  function safe(name) {
    const chars = [...String(name || '')].map(c => ('<>:"/\\|?*'.includes(c) || c.charCodeAt(0) < 32 ? '_' : c));
    return chars.join('').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 40) || '真人';
  }
  const stemOf = (person, angle) => '真人照_' + safe(person) + '_' + (ANGLES.includes(angle) ? angle : '其他');
  /* 第 i 个候选名字：头一个不带数，往后 2、3…… */
  const nameAt = (stem, ext, i) => stem + (i > 1 ? String(i) : '') + '.' + ext;
  /* 交给 AI 写字时的要求 */
  const ask = name => '长相照参考图里的真人「' + safe(name) + '」画（真人库里的照片，本人同意过）：脸型、五官、发际线、肤色要像他本人，'
    + '不美化、不换成明星脸；年纪、发型、穿着、气质照剧本和全片设定。出图提示词里用「图1」「图2」……指这几张照片。';
  /* 挑真人那一页交回来的东西对不对：人名、1～3 张、角度、格式、字节 */
  function checkPicked(d) {
    if (!d || d.type !== 'real-person-picked' || !d.person || typeof d.person.name !== 'string' || !d.person.name.trim()) return '交回来的不对：没有人名';
    if (!Array.isArray(d.photos) || !d.photos.length || d.photos.length > MAX) return '交回来的不对：要 1～' + MAX + ' 张照片';
    for (const p of d.photos) {
      if (!p || !ANGLES.includes(p.angle) || !EXT[p.format]) return '交回来的不对：照片的角度、格式认不出';
      const n = p.bytes && p.bytes.byteLength;
      if (!n || n > MAX_BYTES) return '交回来的不对：照片是空的或太大';
    }
    return '';
  }
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  /* ---------- 下面只在流水线页面里用（资产详情.js 的那些：h、toast、confirmDlg、askWords、FS、at、F、AD……） ---------- */
  const usable = w => !!w && w.cat === '人物' && !w.frame && !w.txtOnly;
  function button(s, w, busy) {
    if (!usable(w)) return null;
    return h('button', { class: 'btn', type: 'button', disabled: busy, title: '从服务器的真人库挑一个真人（要有真人库的权限）：照片放进项目当参考图，' + chName() + ' 照他的长相写出图提示词', onclick: () => pick(s, w) }, '用真人脸');
  }
  /* 等挑真人那一页交回来；小窗关了没交就算了 */
  function waitPick(win) {
    return new Promise(done => {
      const on = e => {
        if (e.source !== win || e.origin !== location.origin || !e.data || e.data.type !== 'real-person-picked') return;
        stop();
        done(e.data);
      };
      const timer = setInterval(() => { if (win.closed) { stop(); done(null); } }, 500);
      const stop = () => { window.removeEventListener('message', on); clearInterval(timer); };
      window.addEventListener('message', on);
    });
  }
  /* 照片放进 资产/人物和道具：同名同内容的直接用，同名不同内容的接着编号。回项目里的路径 */
  async function place(got) {
    const list = await FS.list(at([F.name, ...DIR])).catch(() => []);
    const taken = new Set(list.filter(e => e.kind === 'file').map(e => e.name));
    const files = [];
    for (const p of got.photos) {
      const bytes = new Uint8Array(p.bytes), stem = stemOf(got.person.name, p.angle), ext = EXT[p.format];
      for (let i = 1; ; i++) {
        const name = nameAt(stem, ext, i);
        if (!taken.has(name)) { await FS.create(at([F.name, ...DIR, name]), bytes); taken.add(name); files.push([...DIR, name].join('/')); break; }
        const old = await FS.read(at([F.name, ...DIR, name])).catch(() => null);
        if (old && same(old.buf, bytes)) { files.push([...DIR, name].join('/')); break; }
      }
    }
    return files;
  }
  async function pick(s, w) {
    if (!window.desk) { toast('真人库在服务器上：要在桌面软件里开流水线才用得上', 'err'); return; }
    if (w.hasTxt && !(await confirmDlg({ title: '照真人重写', body: '「' + w.name + '」已经有出图提示词。挑好真人以后，' + chName() + ' 照他的照片重写这一份（原来的收进历史记录）。', ok: '去挑真人' }))) return;
    if (!(await adSave(s, w, true))) return;
    const win = window.open(PICK + '?for=' + encodeURIComponent(w.name), 'real-person-pick', 'width=1060,height=800');
    if (!win) { toast('挑真人的小窗没开出来', 'err'); return; }
    const got = await waitPick(win);
    if (!got) return;
    const bad = checkPicked(got);
    if (bad) { toast(bad, 'err'); return; }
    let files;
    try { files = await place(got); } catch (e) { toast('照片没放进项目：' + e.message, 'err'); return; }
    w.refs = files;
    const note = AD.els ? AD.els.nta.value.trim() : '';
    if (await askWords(s, [w], ask(got.person.name) + (note ? '另外：' + note : ''))) {
      toast('「' + got.person.name + '」的 ' + files.length + ' 张照片放进了 资产/人物和道具，' + chName() + ' 在照着写出图提示词');
      await pageRepaint();
    }
  }
  return Object.freeze({ PICK, DIR, ANGLES, MAX, safe, stemOf, nameAt, ask, checkPicked, usable, button, pick });
});

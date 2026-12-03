'use strict';
/* 视频教程的配套下载：每一课的「素材」「提示词」（2026-12-02 他定：案例教程视频里用到的素材全能下，完整的提示词也能下）。
   - 作者电脑上：课的文件夹（通用工具\套\课\）里放「素材」「提示词」两个文件夹，只认里面直接放的文件。发课、「更新云上的」时一起传上 OSS：
       pack/课的编号/内容指纹前 32 位.后缀   一个文件一份，没改过的不再传
       pack/课的编号/index.json            目录：{ v: 1, groups: [{ name: '素材', files: [{ name, size, sha256, obj }] }, …] }
     本机去掉的文件云上跟着删；两个文件夹都空了，云上这一课的配套整个删。课换了编号（重锁）、撤课：旧编号的配套整个删。
   - 看课的人：点「下载素材」「下载提示词」，取到「下载\教程配套\套\课\素材」这样的文件夹，大小、指纹都对上才算下好；
     下过、没变的不再下；同名的旧文件和云上的不一样（作者改过、自己改过），旧的送回收站再放新的。
   配套和这一课的视频放在同一个地方（视频地址去掉文件名，后面接 pack/…）。编号只在登录后拿到的课表里有，桶又不许匿名列文件，别人猜不到地址。
   用到的：lib/cloud-lessons.js（发课、撤课、给页面）、main.js 接线。测试 node 通用工具/测试/云上教程_测试.cjs */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const GROUPS = ['素材', '提示词'];   // 课的文件夹里认这两个文件夹，页面照这个顺序摆
const PREFIX = 'pack/';
const INDEX = 'index.json';
const SAVE_TO = '教程配套';          // 下到「下载」里的这个文件夹
const PART = '.下载中';
const MAX_FILES = 300;               // 一组最多几个文件（目录是云上取来的，认的时候封个顶）
const RE_SHA = /^[0-9a-f]{64}$/;
const RE_OBJ = /^[0-9a-f]{32}\.[a-z0-9]{1,8}$/;
const RE_ID = /^[0-9a-f]{32}$/;

/* 套名、课的文件夹名、文件名：能当 Windows 文件名、不带路径（服务器那头同一条规矩：TutorialRules.NormalizeName） */
const safeName = n => typeof n === 'string' && !!n.trim() && n.length <= 100 && n !== '.' && n !== '..' && !/[\\/:*?"<>|\x00-\x1f]/.test(n);
const hidden = n => /^[.~]/.test(n) || n.endsWith(PART);   // 「~$」开头的是 Word 开着时的临时文件
const byName = (a, b) => a.localeCompare(b, 'zh', { numeric: true });
const extOf = n => { const m = /\.([A-Za-z0-9]{1,8})$/.exec(n); return m ? m[1].toLowerCase() : 'bin'; };
const objOf = f => f.sha256.slice(0, 32) + '.' + extOf(f.name);
const baseOf = url => url.slice(0, url.lastIndexOf('/') + 1);   // 视频地址 → 它所在的那一层

async function sha256File(file) {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(file)) h.update(c);
  return h.digest('hex');
}
/* 本机课的文件夹里的配套：[{ name: '素材', files: [{ name, size, file }] }]，空的组不要；hash 要指纹时才算（发课用，页面上摆不用） */
async function readLocal(dir, hash) {
  const groups = [];
  for (const name of GROUPS) {
    let ents = [];
    try { ents = await fs.promises.readdir(path.join(dir, name), { withFileTypes: true }); } catch (e) { continue; }
    const files = [];
    for (const e of ents.filter(x => x.isFile() && !hidden(x.name) && safeName(x.name)).sort((a, b) => byName(a.name, b.name))) {
      const file = path.join(dir, name, e.name);
      const f = { name: e.name, size: (await fs.promises.stat(file)).size, file };
      if (hash) f.sha256 = await sha256File(file);
      files.push(f);
    }
    if (files.length) groups.push({ name, files });
  }
  return groups;
}
/* 云上取来的目录认一遍：认不出的文件不要，认不出的组不要 */
function fixIndex(d) {
  const groups = [];
  for (const name of GROUPS) {
    const g = d && Array.isArray(d.groups) ? d.groups.find(x => x && x.name === name) : null;
    const files = (g && Array.isArray(g.files) ? g.files : []).slice(0, MAX_FILES)
      .filter(f => f && safeName(f.name) && !hidden(f.name) && Number.isSafeInteger(f.size) && f.size >= 0 && RE_SHA.test(f.sha256) && RE_OBJ.test(f.obj))
      .map(f => ({ name: f.name, size: f.size, sha256: f.sha256, obj: f.obj }));
    if (files.length) groups.push({ name, files });
  }
  return groups;
}
/* 给页面摆的：只要名字和大小 */
const summary = groups => groups.map(g => ({ name: g.name, files: g.files.map(f => ({ name: f.name, size: f.size })) }));
/* 两份目录一样（名字、指纹、顺序都一样）就不用再传 */
const sameGroups = (a, b) => JSON.stringify(a.map(g => [g.name, g.files.map(f => [f.name, f.size, f.sha256, f.obj])])) === JSON.stringify(b.map(g => [g.name, g.files.map(f => [f.name, f.size, f.sha256, f.obj])]));

/* getJson(地址) → { status, data }（status 0 是连不上）；upload(文件, 云上的名字, 进度) / remove(云上的名字)：rclone（作者电脑上）
   download(地址, 存到哪, 下了几个字节) 整份取下来；trash(文件) 送回收站；downloads() → 「下载」文件夹
   课 l：课表上的那一条（要 id 和视频地址 url；下载还要 course、dir） */
function makePacks({ getJson, upload, remove, download, trash, downloads, log }) {
  const running = new Map();   // 编号/组 → { done, total }：正在下的
  const urlOf = (l, obj) => baseOf(l.url) + PREFIX + l.id + '/' + obj;

  /* 云上这一课的配套目录：没有回 null；连不上、出错抛出去 */
  async function index(l) {
    if (!RE_ID.test(l.id) || !/^https:\/\/[^/]+\//.test(l.url || '')) return null;
    const r = await getJson(urlOf(l, INDEX));
    if (r.status === 404) return null;
    if (r.status !== 200) throw new Error(r.status ? `云上的配套目录取不到（${r.status}）` : '连不上云，配套下载要联网');
    return fixIndex(r.data);
  }
  /* 作者发课时带上：本机的两个文件夹 → 云上；回 { changed: 云上改没改, files: 几个文件 } */
  async function publish(l, dir, say = () => {}) {
    const id = l.id, local = await readLocal(dir, true);
    const old = await index(l);
    const oldObjs = new Set((old || []).flatMap(g => g.files.map(f => f.obj)));
    if (!local.length) {
      if (old) await dropObjs(id, oldObjs);
      return { changed: !!old, files: 0 };
    }
    const groups = local.map(g => ({ name: g.name, files: g.files.map(f => ({ name: f.name, size: f.size, sha256: f.sha256, obj: objOf(f) })) }));
    const n = groups.reduce((s, g) => s + g.files.length, 0);
    if (old && sameGroups(old, groups)) return { changed: false, files: n };
    const sent = new Set();
    let i = 0;
    for (const f of local.flatMap(g => g.files)) {
      const obj = objOf(f);
      i++;
      if (oldObjs.has(obj) || sent.has(obj)) continue;   // 云上已经有这一份
      say('传配套 ' + i + '/' + n);
      await upload(f.file, PREFIX + id + '/' + obj, () => {});
      sent.add(obj);
    }
    const tmp = path.join(os.tmpdir(), `antou-pack-${id}-${process.pid}.json`);
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, groups }));
    try { await upload(tmp, PREFIX + id + '/' + INDEX, () => {}); } finally { fs.rmSync(tmp, { force: true }); }
    const now = new Set(groups.flatMap(g => g.files.map(f => f.obj)));
    for (const obj of oldObjs) if (!now.has(obj)) await remove(PREFIX + id + '/' + obj).catch(e => log.warn('云上去掉的配套没删掉', { 编号: id, message: e.message }));
    log.info('配套发好了', { 编号: id, 文件: n, 新传: sent.size });
    return { changed: true, files: n };
  }
  /* 先删目录（看课的人就看不到了），再删文件；删不掉的只记一行 */
  async function dropObjs(id, objs) {
    await remove(PREFIX + id + '/' + INDEX);
    for (const obj of objs) await remove(PREFIX + id + '/' + obj).catch(e => log.warn('云上的配套没删掉', { 编号: id, message: e.message }));
  }
  /* 撤课、课换了编号：这一课的配套整个删 */
  async function drop(l) {
    const id = l.id;
    let old = null;
    try { old = await index(l); } catch (e) { log.warn('配套目录没取到，云上的配套没删', { 编号: id, message: e.message }); return; }
    if (old) await dropObjs(id, new Set(old.flatMap(g => g.files.map(f => f.obj)))).catch(e => log.warn('云上的配套没删掉', { 编号: id, message: e.message }));
  }
  /* 看课的人：把一组（素材／提示词）下到「下载\教程配套\套\课\组」；回 { dir, files, fresh: 这回真下了几个 } */
  async function get(l, group) {
    if (!GROUPS.includes(group) || !safeName(l.course) || !safeName(l.dir)) throw new Error('不认这一组');
    const key = l.id + '/' + group;
    if (running.has(key)) throw new Error('正在下');
    const g = ((await index(l)) || []).find(x => x.name === group);
    if (!g) throw new Error('云上没有这一课的' + group);
    const into = path.join(downloads(), SAVE_TO, l.course, l.dir, group);
    const st = { done: 0, total: g.files.reduce((s, f) => s + f.size, 0) };
    running.set(key, st);
    let fresh = 0;
    try {
      await fs.promises.mkdir(into, { recursive: true });
      for (const f of g.files) {
        const dest = path.join(into, f.name), base = st.done;
        let have = null;
        try { have = (await fs.promises.stat(dest)).size === f.size ? await sha256File(dest) : 'x'; } catch (e) { /* 没有 */ }
        if (have === f.sha256) { st.done += f.size; continue; }   // 下过了，没变
        const tmp = dest + PART;
        for (let t = 1; ; t++) {
          try {
            st.done = base;
            await download(urlOf(l, f.obj), tmp, n => { st.done = base + n; });
            if ((await fs.promises.stat(tmp)).size !== f.size || (await sha256File(tmp)) !== f.sha256) throw new Error('「' + f.name + '」下得不全');
            break;
          } catch (e) { await fs.promises.rm(tmp, { force: true }); if (t >= 3) throw e; await new Promise(r => setTimeout(r, 800 * t)); }
        }
        if (have) await trash(dest);   // 同名的旧文件不一样：送回收站，不直接盖掉
        await fs.promises.rename(tmp, dest);
        st.done = base + f.size;
        fresh++;
      }
    } finally { running.delete(key); }
    log.info('配套下好了', { 课: l.course + '/' + l.dir, 组: group, 文件: g.files.length, 新下: fresh });
    return { dir: into, files: g.files.length, fresh };
  }
  /* 正在下的到哪了：{ 编号/组: 百分之几 } */
  const progress = () => Object.fromEntries([...running].map(([k, s]) => [k, s.total ? Math.floor(s.done * 100 / s.total) : 0]));

  return { index, publish, drop, get, progress, readLocal: dir => readLocal(dir, false) };
}

module.exports = { makePacks, fixIndex, summary, safeName, GROUPS, PREFIX, INDEX, SAVE_TO };

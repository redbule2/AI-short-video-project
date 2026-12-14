// 导出接口（规格第 5 节 + 第 9 节）：
//   POST /api/projects/:pid/export          { format: review|pipeline|text, from, to, onlyFinal, withSec, withSrc } → { dir, files: [{ name }], skipped, warnings, count, lastExport }
//   POST /api/projects/:pid/export/preview  同样的参数，只算不存 → 审稿版 { blocks }（排好的块，见 export/review-docx.mjs），另两种 { text }（最多前 2 集）
//   POST /api/open-folder                   { pid, what? } → 用资源管理器打开这个项目的导出目录（导过、导出的文件全不在了 → 404 exportGone，不建空文件夹；
//                                           少了几个 → 照样打开，回 missing）；what:'project' 打开这本书的文件夹（坏书也行）（WB_NO_EXPLORER=1 时不真打开）
//                                           12-14：资源管理器由本机服务开（POST /api/fs/<路径>?reveal），这里不再自己起 explorer.exe
// 页面不下载：文件写进这本书的导出文件夹，页面只给「打开文件夹」
import fs from 'node:fs/promises';
import path from 'node:path';
import { httpError } from '../lib/http.mjs';
import { callService } from '../ai/hand.mjs';
import { pickEpisodes, buildModel } from '../export/model.mjs';
import { buildReviewDocx, reviewPreviewBlocks } from '../export/review-docx.mjs';
import { buildPipeline, pipelinePreviewText } from '../export/pipeline.mjs';
import { buildPlaintext, plaintextName } from '../export/plaintext.mjs';
import { checkDocx } from '../export/docx-write.mjs';

const FORMATS = new Set(['review', 'pipeline', 'text']);
const PREVIEW_MAX = 2;

function readOpts(body) {
  const b = body && typeof body === 'object' ? body : {};
  const format = b.format == null ? 'review' : String(b.format);
  if (!FORMATS.has(format)) throw httpError(400, 'badFormat', '导出样式只能选审稿 Word、给流水线或纯文本。刷新页面再试。');
  return {
    format,
    from: b.from, to: b.to,
    onlyFinal: !!b.onlyFinal,
    withSec: format === 'pipeline' ? false : !!b.withSec,
    withSrc: format === 'pipeline' ? false : !!b.withSrc,
  };
}

function rangeWords(a, b) {
  return a === b ? `第 ${a} 集` : `第 ${a}–${b} 集`;
}

// 一集都导不了时给编剧看的话
function nothingMessage(sel, opts) {
  const r = rangeWords(sel.from, sel.to);
  if (!sel.written) return '还没有写好的剧本。先去「分集剧本」写出至少一集，再回来导出。';
  if (opts.onlyFinal && sel.skipped.some((s) => s.reason === '还没定稿')) {
    return `${r}里还没有定稿的集。取消「只导定稿的」，或者先去把要导的集定稿。`;
  }
  return `${r}都还没写剧本。换一个范围，或者先去「分集剧本」把这几集写出来。`;
}

async function mustProject(store, pid) {
  const p = await store.getProject(pid);
  if (!p) throw httpError(404, 'notFound', '找不到这个项目，可能已经放进回收站了。回书架看看。');
  return p;
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES']);
// 这个文件现在能不能换掉：以写的方式打开一下，马上关上，不改内容。
// → null（打得开）| 'readonly'（被设成了只读）| 'open'（正被别的程序占着，WPS / Word 开着它）
async function busyKind(abs) {
  let fh = null;
  try {
    fh = await fs.open(abs, 'r+');
    return null;
  } catch (e) {
    if (!BUSY.has(e && e.code)) return null;
    try {
      const st = await fs.stat(abs);
      if (st.isFile() && (st.mode & 0o222) === 0) return 'readonly';
    } catch { /* 看不了属性就当开着 */ }
    return 'open';
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

// 旧文件换不掉时的三种话（规格 20.4 第 3 条，错误码都是 409 fileOpen）
function fileOpenError(rel, kind) {
  const name = path.basename(rel);
  const msg = kind === 'readonly'
    ? '「' + name + '」被设成了只读。去掉只读，或者把它挪开，再点一次导出。'
    : kind === 'stuck'
      ? '旧的「' + name + '」挪不走。先手动把它改个名或挪到别处，再点一次导出。'
      : '「' + name + '」正开着（在 WPS / Word 里）。先把它关掉，再点一次导出。';
  return httpError(409, 'fileOpen', msg);
}

// 导出、打开文件夹碰上写盘的错（规格 20.11 第 1 条）：说导出自己的话，不说自动保存那句「字还在这一页上」
const DISK_FULL = '磁盘满了，腾出点地方再点一次导出。';
function folderError(e) {
  const c = e && (e.sysCode || e.code);
  if (c === 'ENOSPC' || c === 'diskFull') return httpError(500, 'diskFull', DISK_FULL);
  return httpError(500, 'cantWrite', '导出文件夹建不了（可能被安全软件拦了，或者被设成了只读），这次没导出来。');
}
// 写一个文件没写进去：写之前就在（旧的挪不走、WPS 开着它）→ 正开着；新文件写不进去 → 被拦了
function writeError(rel, e, wasThere) {
  const c = e && (e.sysCode || e.code);
  if (c === 'ENOSPC' || c === 'diskFull') return httpError(500, 'diskFull', DISK_FULL);
  if (!BUSY.has(c) && c !== 'diskBusy') return e;
  if (wasThere) return fileOpenError(rel, 'open');
  return httpError(500, 'cantWrite', '「' + path.basename(rel) + '」写不进导出文件夹（可能被安全软件拦了），这次没导完。关掉拦截再点一次导出。');
}

// 只在导出目录里：防目录穿越
function insideExport(exportDir, rel) {
  const target = path.resolve(exportDir, String(rel));
  const base = path.resolve(exportDir);
  if (target.toLowerCase() === base.toLowerCase()) return null;
  if (!target.toLowerCase().startsWith(base.toLowerCase() + path.sep)) return null;
  return target;
}

export default function register(router, ctx) {
  const { store } = ctx;
  // 每本书同时只导一份：上一回还在做（给流水线的大书要做一阵）时再点，回 409，不重复起一份
  const exporting = new Set();

  async function prepare(pid, body) {
    const opts = readOpts(body);
    await mustProject(store, pid);
    const sel = await pickEpisodes(store, pid, opts);
    const model = sel.picked.length ? buildModel({ ...sel, withSec: opts.withSec, withSrc: opts.withSrc }) : null;
    return { opts, sel, model };
  }

  router.post('/api/projects/:pid/export/preview', async (req, res, { params, body }) => {
    const { opts, sel, model } = await prepare(params.pid, body);
    const base = { format: opts.format, from: sel.from, to: sel.to, count: sel.picked.length, skipped: sel.skipped, written: sel.written, final: sel.final };
    if (!model) return { ...base, empty: true, message: nothingMessage(sel, opts), blocks: [], text: '' };
    if (opts.format === 'review') return { ...base, blocks: reviewPreviewBlocks(model, { max: PREVIEW_MAX }) };
    if (opts.format === 'pipeline') return { ...base, text: pipelinePreviewText(model, { max: PREVIEW_MAX }) };
    return { ...base, text: buildPlaintext(model, { max: PREVIEW_MAX }) };
  });

  router.post('/api/projects/:pid/export', async (req, res, { params, body }) => {
    const pid = params.pid;
    if (exporting.has(pid)) throw httpError(409, 'exportBusy', '上一回导出还在做，等它做完再点。');
    exporting.add(pid);
    try {
      return await exportNow(pid, body);
    } finally {
      exporting.delete(pid);
    }
  });

  async function exportNow(pid, body) {
    const { opts, sel, model } = await prepare(pid, body);
    if (!model) throw httpError(400, 'nothing', nothingMessage(sel, opts), { skipped: sel.skipped });

    // 先在内存里全部做好、自查过，再动盘上的文件
    let out = [];
    let warnings = [];
    if (opts.format === 'review') {
      const r = await buildReviewDocx(model);
      out.push({ rel: r.name, buffer: r.buffer });
    } else if (opts.format === 'pipeline') {
      const r = await buildPipeline(model);
      out = r.files;
      warnings = r.warnings;
    } else {
      out.push({ rel: plaintextName(model), text: buildPlaintext(model) });
    }
    for (const f of out) {
      if (!f.buffer || !f.rel.endsWith('.docx')) continue;
      const chk = await checkDocx(f.buffer);
      if (!chk.ok) {
        console.error('[导出自查没过]', f.rel.length, chk.errors.slice(0, 5).join(' / '));
        throw httpError(500, 'exportCheck', '导出的文件没通过自查，这次没有写到盘上。换一种样式试试，或者把这几集分开导。');
      }
    }

    const exportDir = store.paths(pid).exportDir;
    try { await fs.mkdir(exportDir, { recursive: true }); } catch (e) { throw folderError(e); }
    // 一份都还没动之前，先把要换掉的旧文件都探一遍（给流水线的有好几个文件）：正开着、只读的，一个都不动
    const old = new Set();
    for (const f of out) {
      f.abs = insideExport(exportDir, f.rel);
      if (!f.abs) throw httpError(500, 'badName', '导出的文件名不对。改一下片名再试。');
      if (await exists(f.abs)) {
        const kind = await busyKind(f.abs);
        if (kind) throw fileOpenError(f.rel, kind);
        old.add(f.abs);
      }
    }
    // 同名的旧文件一起进回收站，再写新的（规格 19.4 第 2 条）。一批一起送：几百集也只起一回 PowerShell（一个一个送要好几分钟）。
    // 打得开、却挪不走的（送系统回收站失败、回收站关掉了、网络盘……）：别的照样写上新的，最后照实说哪个挪不走（话见规格 20.4 第 3 条；20.11 第 1 条）
    const moved = old.size ? await store.trashMany([...old]) : { sent: [], failed: [] };
    const stuck = new Set(moved.failed.map((x) => path.resolve(x.path)));
    if (stuck.size) console.error('[导出时旧文件没挪走]', stuck.size, moved.failed[0].why || '');
    const files = [];
    let stuckRel = null;
    for (const f of out) {
      if (stuck.has(f.abs)) { stuckRel = stuckRel || f.rel; continue; }
      const wasThere = await exists(f.abs);
      try {
        if (f.buffer) await store.writeBuffer(f.abs, f.buffer);
        else await store.writeText(f.abs, f.text);
      } catch (e) {
        throw writeError(f.rel, e, wasThere);
      }
      files.push({ name: f.rel });
    }
    if (stuckRel) throw fileOpenError(stuckRel, 'stuck');

    const lastExport = { at: store.now(), format: opts.format, from: model.from, to: model.to, files: files.map((f) => f.name) };
    const project = await store.getProject(pid);
    let kept = lastExport;
    // 文件都导好了，只是「上次导出」没记上：照样算导好了，提醒一句；回旧的那份，页面上的「上次导出」不跟着变
    if (project) {
      try { await store.saveProject({ ...project, lastExport }); } catch (e) {
        console.error('[上次导出没记上]', e && (e.sysCode || e.code || e.message));
        warnings = [...warnings, '文件导好了，「上次导出」这次没记上。'];
        kept = project.lastExport || null;
      }
    }
    return { dir: exportDir, files, skipped: sel.skipped, warnings, count: model.episodes.length, lastExport: kept };
  }

  // 在资源管理器里打开 dir：交给本机服务的 POST /api/fs/<总文件夹里的路径>?reveal（12-14，开发规范第 1 条：不自己起 explorer.exe）。
  // ?reveal 是「打开所在的文件夹、选中它」，所以选中 dir 里面的一样（pick；不给就挑头一个），开出来的就是 dir 自己；dir 是空的才选中 dir（开的是它上一层）。
  // → true 开了；false 要选中的那一样刚好不在了（本机服务回 404），由调用的一方照它自己的话说。
  // 没接上本机服务（单开的后台）、dir 不在总文件夹里、本机服务回别的错 → 500 openFailed，说清去哪儿找
  async function reveal(dir, pick) {
    const cantOpen = () => httpError(500, 'openFailed', `没能打开文件夹。可以自己去这里找：${dir}`);
    let target = pick || dir;
    if (!pick) {
      try { const names = (await fs.readdir(dir)).sort(); if (names.length) target = path.join(dir, names[0]); } catch { /* 读不了就选中 dir 自己 */ }
    }
    const svc = ctx.service;
    const rel = svc && svc.port && svc.root ? path.relative(svc.root, target) : '';
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw cantOpen();
    try {
      await callService(svc.port, 'POST', '/api/fs/' + rel.split(path.sep).map(encodeURIComponent).join('/') + '?reveal');
      return true;
    } catch (e) {
      if (e && e.status === 404) return false;
      throw cantOpen();
    }
  }

  router.post('/api/open-folder', async (req, res, { body }) => {
    const pid = String(body?.pid || '');
    let dir;
    let pick = null;       // 打开以后选中哪一样：导出的那个文件（给流水线的是合在一起的文本），书的 project.json
    let missing = [];
    const NO_BOOK = '找不到这个项目，可能已经放进回收站了。回书架看看。';
    const GONE = '导出的文件不在了，可能被删了或挪走了。再点一次「导出」就有了。';
    const wantBook = body?.what === 'project';
    if (wantBook) {
      // 书架上读不出来的书（灰卡）：打开这本书自己的文件夹（规格 17.8 第 4 条）。只看 pid 的样子和文件夹在不在，不读 project.json
      let root;
      try { root = store.paths(pid).root; } catch { throw httpError(404, 'notFound', NO_BOOK); }
      if (!(await exists(root))) throw httpError(404, 'notFound', NO_BOOK);
      dir = root;
      if (await exists(path.join(root, 'project.json'))) pick = path.join(root, 'project.json');
    } else {
      const project = await mustProject(store, pid);
      dir = store.paths(pid).exportDir;
      // 导过：看导出的文件还在不在（project.json 里记的路径不可信，出了导出目录的当不在）。
      // 全不在了 → 不建空文件夹、不开资源管理器，照实说；少了几个 → 照样打开，回话里带上少了哪些
      const done = Array.isArray(project.lastExport?.files) ? project.lastExport.files.filter((x) => typeof x === 'string' && x) : [];
      if (done.length) {
        for (const rel of done) {
          const abs = insideExport(dir, rel);
          if (!abs || !(await exists(abs))) missing.push(rel);
          // 选中头一个还在的；在子文件夹里的（流水线/第1-1段/…）选中导出文件夹里那一层（流水线）
          else if (!pick) pick = path.join(dir, rel.split('/')[0]);
        }
        if (missing.length === done.length) throw httpError(404, 'exportGone', GONE);
      } else {
        // 从没导过：建个空的导出文件夹再打开
        try { await fs.mkdir(dir, { recursive: true }); } catch {
          throw httpError(500, 'openFailed', `没能打开导出文件夹。可以自己去这里找：${dir}`);
        }
      }
    }
    const extra = missing.length ? { missing } : {};
    if (process.env.WB_NO_EXPLORER === '1') return { ok: true, dir, opened: false, ...extra };
    if (!(await reveal(dir, pick))) throw wantBook ? httpError(404, 'notFound', NO_BOOK) : httpError(404, 'exportGone', GONE);
    return { ok: true, dir, opened: true, ...extra };
  });
}

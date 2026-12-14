// 项目接口：列表、导入、示例、读取、改名改设置、删除（进回收站，可撤销）
import path from 'node:path';
import fs from 'node:fs/promises';
import { httpError, MB } from '../lib/http.mjs';
import { importToProject, DEFAULT_PROJECT_SETTINGS } from '../lib/importer.mjs';
import { PID_RE } from '../lib/ids.mjs';

const IMPORT_LIMIT = 80 * MB;
const SETTING_RANGES = {
  speechRate: [1, 12], actionSec: [0.5, 10], actionChars: [4, 80], subtitleSec: [0.5, 10],
  beatSec: [3, 60], beatWarnSec: [3, 90], beatMaxSec: [3, 120], episodeSec: [20, 1800],
};

// 「AI 正在读第 31 章」这类一句话；没有在跑的任务返回 null
async function busyOf(ctx, pid) {
  try {
    const list = await ctx.jobs?.list?.(pid);
    const arr = Array.isArray(list) ? list : (list?.jobs || []);
    const running = arr.find((j) => j.state === 'running');
    if (!running) return null;
    return running.progress?.note || running.title || 'AI 正在干活';
  } catch { return null; }
}

function cleanSettings(input, base) {
  const out = { ...base };
  for (const [k, v] of Object.entries(input || {})) {
    if (k === 'requirements') { out.requirements = String(v ?? '').slice(0, 4000); continue; }
    if (!(k in SETTING_RANGES)) continue;
    const n = Number(v);
    const [lo, hi] = SETTING_RANGES[k];
    if (!Number.isFinite(n) || n < lo || n > hi) {
      throw httpError(400, 'badSetting', `「${k}」的数不对，要在 ${lo} 到 ${hi} 之间。`);
    }
    out[k] = n;
  }
  return out;
}

export default function register(router, ctx) {
  const { store } = ctx;
  // 删除后等一会儿才真的进回收站，期间可以撤销
  const pending = new Map(); // pid → { timer, dir }
  const delay = Number.isFinite(ctx.deleteDelayMs) ? ctx.deleteDelayMs : 15000;
  const holdDir = path.join(store.dataDir, '.待删除');

  async function finishDelete(pid) {
    const p = pending.get(pid);
    pending.delete(pid);
    if (!p) return;
    try { await store.trash(p.dir); } catch (e) { console.error('[删除项目没成功]', pid, e.message); }
  }

  // 上次没删完的（服务被关掉了），启动时接着送进回收站
  (async () => {
    try {
      for (const n of await fs.readdir(holdDir)) {
        if (PID_RE.test(n)) await store.trash(path.join(holdDir, n)).catch(() => {});
      }
    } catch { /* 没有待删除目录 */ }
  })();

  async function mustProject(pid) {
    const p = await store.getProject(pid);
    if (!p) throw httpError(404, 'notFound', '找不到这个项目，可能已经删掉了。回书架看看。');
    return p;
  }

  router.get('/api/projects', async () => {
    const list = await store.listProjects();
    // 读不出来的书：{ id, broken: true, message }，书架上显示灰卡（规格 17.8 第 4 条）
    return Promise.all(list.map(async (p) => (p.broken ? { id: p.id, broken: true, message: p.message } : {
      id: p.id, title: p.title, updatedAt: p.updatedAt, createdAt: p.createdAt, source: p.source,
      progress: await store.progress(p.id).catch(() => null),
      busy: await busyOf(ctx, p.id),
    })));
  });

  router.post('/api/projects/import', async (req, res, { query, body }) => {
    const name = String(query.name || '').trim() || '没起名的小说.txt';
    const out = await importToProject(store, { buf: body, fileName: name });
    console.log(`[导入] ${out.project.id} ${out.chapters.count} 章 ${out.chapters.encoding}`);
    return out;
  }, { raw: true, limit: IMPORT_LIMIT });

  router.post('/api/projects/sample', async () => {
    const file = path.join(ctx.appDir, 'samples', '雾港来信.txt');
    let buf;
    try { buf = await fs.readFile(file); } catch {
      throw httpError(404, 'noSample', '示例小说的文件不见了（samples/雾港来信.txt）。直接导入一本自己的小说也行。');
    }
    const out = await importToProject(store, { buf, fileName: '雾港来信.txt' });
    console.log(`[导入示例] ${out.project.id} ${out.chapters.count} 章`);
    return out;
  });

  router.get('/api/projects/:pid', async (req, res, { params }) => {
    const project = await mustProject(params.pid);
    const [progress, resplitUndo] = await Promise.all([
      store.progress(params.pid),
      store.getResplitUndo(params.pid).catch(() => null),
    ]);
    // resplitUndo：上一次重切之前的切法还留着没有（规格 16.2 第 2 条）
    return { project, progress, resplitUndo };
  });

  router.patch('/api/projects/:pid', async (req, res, { params, body }) => {
    const project = await mustProject(params.pid);
    if (body.title != null) {
      const t = String(body.title).trim();
      if (!t) throw httpError(400, 'badTitle', '名字不能是空的。');
      if (t.length > 80) throw httpError(400, 'badTitle', '名字太长了，控制在 80 字以内。');
      project.title = t;
    }
    if (body.settings != null) {
      project.settings = cleanSettings(body.settings, { ...DEFAULT_PROJECT_SETTINGS, ...(project.settings || {}) });
    }
    if (body.lastExport !== undefined) project.lastExport = body.lastExport;
    const saved = await store.saveProject(project, { expectRev: body.rev });
    return { project: saved, progress: await store.progress(params.pid) };
  });

  router.delete('/api/projects/:pid', async (req, res, { params }) => {
    const project = await mustProject(params.pid);
    const pid = params.pid;
    // 先停掉这个项目里的 AI 任务并把任务表落盘，免得任务接着往已经挪走的目录里写（F5 验收发现）
    const stopped = (await ctx.jobs?.forget?.(pid).catch?.(() => null)) || [];
    // 先挪到数据文件夹的 .待删除/，过一会儿再进回收站
    const dir = path.join(holdDir, pid);
    try {
      if (delay <= 0) await store.deleteProject(pid);
      else {
        await fs.mkdir(holdDir, { recursive: true });
        await store.moveProject(pid, dir);
      }
    } catch (e) {
      // 没删成，书还在：刚才停下的任务改回「暂停」，点继续接着做
      await ctx.jobs?.revive?.(pid, stopped).catch?.(() => {});
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
      throw httpError(409, 'deleteBusy', '这本书里有文件正被别的程序打开（比如 WPS 里开着导出的稿子），关掉再删。'
        + (stopped.length ? '刚才停下的 AI 任务改回了「暂停」，点继续接着做。' : ''));
    }
    if (delay <= 0) return { ok: true, id: pid, title: project.title, undo: false };
    const timer = setTimeout(() => finishDelete(pid), delay);
    timer.unref?.();
    pending.set(pid, { timer, dir });
    store.bus.emit('changed', { pid, what: 'project', deleted: true });
    console.log(`[删除项目] ${pid}`);
    return { ok: true, id: pid, title: project.title, undo: true, undoMs: delay };
  });

  // 撤销删除（规格外加的：界面上的删除一律配「撤销」）
  router.post('/api/projects/:pid/undelete', async (req, res, { params }) => {
    const pid = params.pid;
    const p = pending.get(pid);
    if (!PID_RE.test(pid) || !p) throw httpError(410, 'gone', '已经放进回收站了，撤销不了。要找回的话去 Windows 回收站里还原。');
    clearTimeout(p.timer);
    pending.delete(pid);
    const root = store.paths(pid).root;
    // 原位置又冒出一个没有 project.json 的空壳（比如删的时候有东西还在写）→ 先把空壳进回收站再挪回来
    try {
      await fs.access(root);
      try { await fs.access(path.join(root, 'project.json')); } catch { await store.trash(root); }
    } catch { /* 原位置是空的，正常 */ }
    try {
      await fs.rename(p.dir, root);
    } catch (e) {
      pending.set(pid, { timer: setTimeout(() => finishDelete(pid), delay), dir: p.dir });
      throw httpError(409, 'restoreFailed', '没能撤销，马上再点一次试试。还不行的话，项目过一会儿会进回收站，可以从回收站里还原。');
    }
    store.bus.emit('changed', { pid, what: 'project', restored: true });
    const project = await store.getProject(pid);
    return { project, progress: await store.progress(pid) };
  });

  // 服务关掉前把待删除的送走
  ctx.flushDeletes = async () => {
    for (const [pid, p] of [...pending]) { clearTimeout(p.timer); await finishDelete(pid); }
  };
}

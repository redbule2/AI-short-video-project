// M1（这一轮复查的修补，规格 20.10、20.11）：
//   重新切章没做完、没收拾好（D1–D6）：切完了只差改名的不往回换、「换回」做到一半再点接着换、收拾过的不再拿来换、
//   留不下备份就不切、没收拾好之前这本书不许动（后台隔几秒自己再收拾）、换回时项目信息里的「来源」也换回；
//   任务表存不上会再存（D7）；一批送回收站（trash.many）；docx 里的文本框（R1）；测试里不用 taskkill /T（R2）。
// 「被别的程序占着」用一个自己开的小进程把那个文件夹当当前文件夹（Windows 上这时它改不了名），用完按它自己的 PID 关掉。
// 跑法：node --test 通用工具/测试/改编工作台/m1.fixes.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../改编工作台/server/index.mjs';
import { resplit, RESPLIT_BUSY } from '../../改编工作台/server/lib/importer.mjs';
import { createJobs } from '../../改编工作台/server/ai/jobs.mjs';
import { createTrash } from '../../改编工作台/server/lib/trash.mjs';
import { readDocx } from '../../改编工作台/server/lib/docx-read.mjs';
import { writeZip } from '../../改编工作台/server/lib/zip.mjs';

process.env.WB_NO_EXPLORER = '1';
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, what) {
  const t0 = Date.now();
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error('等太久了：' + what);
    await sleep(50);
  }
}
const WIN_ONLY = process.platform !== 'win32' && '只有 Windows 上「文件夹被别的程序占着」时改不了名';

// 一个自己开的小进程把 dir 当当前文件夹：这期间 dir 改不了名、挪不走（像被 WPS、杀毒软件占着）。release 按它自己的 PID 关掉
async function hold(dir) {
  const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: dir, stdio: 'ignore', windowsHide: true });
  await new Promise((ok, bad) => { p.once('spawn', ok); p.once('error', bad); });
  return {
    release: () => new Promise((ok) => {
      if (p.exitCode !== null || p.signalCode !== null) return ok();
      p.once('exit', () => ok());
      p.kill();
    }),
  };
}

const PENDING_MSG = '上次重新切章还没收拾好（有文件被别的程序占着，比如 WPS、杀毒软件），软件正在把它换回原来的切法。关掉那个程序，过一会儿再试。';
const FAILED_STUCK = '原来的切法也没能马上换回来（有文件被别的程序占着，比如 WPS、杀毒软件）。软件会隔几秒自己再换回去：关掉那个程序，过一会儿再动这本书。';

describe('重新切章没做完、没收拾好（规格 20.10）', () => {
  let dir, data, trash, srv, url;
  const call = async (method, u, body) => {
    const r = await fetch(url + u, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, d: await r.json() };
  };
  const open = async () => {
    srv = await createApp({ dataDir: data, trashDir: trash, quiet: true, deleteDelayMs: 0 });
    url = `http://127.0.0.1:${await srv.listen(0)}`;
  };
  const store = () => srv.ctx.store;
  const srcDir = (pid) => path.join(data, pid, '原著');
  const names = (pid) => fs.readdirSync(srcDir(pid));
  const stages = (pid) => names(pid).filter((n) => n.startsWith('.重切中-'));
  const leftovers = (pid) => names(pid).filter((n) => n.startsWith('.重切') || n.startsWith('.新切的原文-'));
  const inTrash = (mark) => (fs.existsSync(trash) ? fs.readdirSync(trash).filter((n) => n.includes(mark)) : []);
  // 一本演示书：第一章的 id、原文、标题先手改一下（备份里要有它）
  async function book() {
    const pid = (await call('POST', '/api/projects/sample')).d.project.id;
    const ch = (await call('GET', `/api/projects/${pid}/chapters`)).d;
    const cid = ch.chapters[0].id;
    const text0 = (await call('GET', `/api/projects/${pid}/chapters/${cid}`)).d.text;
    assert.ok(text0.length > 20, '演示书第一章有字');
    assert.equal((await call('PATCH', `/api/projects/${pid}/chapters/${cid}`, { title: '手改的章名' })).status, 200);
    return { pid, cid, text0 };
  }
  const firstTitle = async (pid) => (await call('GET', `/api/projects/${pid}/chapters`)).d.chapters[0].title;
  const textOf = async (pid, cid) => (await call('GET', `/api/projects/${pid}/chapters/${cid}`)).d.text;
  // 直接经 store 改第一章的标题（模拟别的路上存的改动）
  async function retitle(pid, title) {
    const cur = await store().getChapters(pid);
    await store().saveChapters(pid, { ...cur, chapters: cur.chapters.map((c, i) => (i ? c : { ...c, title })) });
  }

  before(async () => {
    dir = await fsp.mkdtemp(path.join(TMP_ROOT, 'M1-resplit-'));
    data = path.join(dir, 'data'); trash = path.join(dir, 'trash');
    await fsp.mkdir(data, { recursive: true });
    await fsp.writeFile(path.join(data, 'settings.json'), JSON.stringify({ engine: 'mock' }));
    await open();
  });
  after(async () => {
    await srv.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  test('D1 切完了、只差改名成「重切前」时没改成：照样回 200；后台隔几秒自己改好，之后的活不撤回', async () => {
    const { pid } = await book();
    const real = store().commitResplitBackup;
    let failed = 0;
    store().commitResplitBackup = async () => { failed++; throw Object.assign(new Error('旧的「重切前」被占着'), { code: 'EBUSY' }); };
    let rs;
    try { rs = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto', force: true }); } finally { store().commitResplitBackup = real; }
    assert.equal(failed, 1);
    assert.equal(rs.status, 200, JSON.stringify(rs.d));
    assert.ok(rs.d.resplitUndo && rs.d.resplitUndo.at, '「换回原来的切法」照这一次的备份说');
    assert.equal(stages(pid).length, 1);
    assert.ok(fs.existsSync(path.join(srcDir(pid), stages(pid)[0], 'done.json')), '备份里先落了「做完了」');
    await retitle(pid, '重切之后手改的章名');
    // 不用重开：后台 3 秒后自己收拾，见了 done.json 只改名成「重切前」
    await until(() => !stages(pid).length, 8000, '后台把备份改名成「重切前」');
    assert.ok(fs.existsSync(path.join(srcDir(pid), '重切前', 'done.json')));
    assert.equal(await firstTitle(pid), '重切之后手改的章名', '之后的活还在（以前会整套撤回）');
    const info = (await call('GET', `/api/projects/${pid}`)).d;
    assert.ok((info.resplitUndo ?? info.project?.resplitUndo)?.at, '还能换回原来的切法');
  });

  test('D1 切完了只差改名，软件就被关掉：下次开服务只改名成「重切前」，绝不往回换', async () => {
    const { pid } = await book();
    const real = store().commitResplitBackup;
    store().commitResplitBackup = async () => { throw Object.assign(new Error('被占着'), { code: 'EPERM' }); };
    try { assert.equal((await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto', force: true })).status, 200); } finally { store().commitResplitBackup = real; }
    await retitle(pid, '重切之后手改的章名');
    const rev = (await store().getChapters(pid)).rev;
    await srv.close();
    await open();
    assert.deepEqual(stages(pid), []);
    assert.ok(fs.existsSync(path.join(srcDir(pid), '重切前', 'done.json')), '换成了「重切前」');
    const ch = (await call('GET', `/api/projects/${pid}/chapters`)).d;
    assert.equal(ch.chapters[0].title, '重切之后手改的章名');
    assert.equal(ch.rev, rev, '章节表没被换过');
  });

  test('D1 没有「做完了」、可章节表之后又改过（比备份时多过 1 回）：不自动换回，留着当「重切前」', async () => {
    const { pid, cid } = await book();
    const stage = await store().beginResplitBackup(pid);
    assert.ok(stage);
    await store().setChapterText(pid, cid, '之后写的正文');
    await retitle(pid, '甲');
    await retitle(pid, '之后又改的章名');
    const r = await store().recoverResplit(pid);
    assert.deepEqual({ reverted: r.reverted, pending: r.pending }, { reverted: false, pending: false });
    assert.equal(await firstTitle(pid), '之后又改的章名');
    assert.equal(await textOf(pid, cid), '之后写的正文');
    assert.deepEqual(stages(pid), []);
    assert.ok(fs.existsSync(path.join(srcDir(pid), '重切前', 'meta.json')), '留着当「重切前」');
  });

  test('D2 「换回原来的切法」做到一半出错，再点一次接着换：原文是原来的（以前第二次点把刚挪回来的原文送进回收站，每章都空了）', async () => {
    const { pid, cid, text0 } = await book();
    assert.equal((await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto', force: true })).status, 200);
    const after = (await call('GET', `/api/projects/${pid}/chapters`)).d.chapters[0].id;
    assert.equal((await call('PATCH', `/api/projects/${pid}/chapters/${after}`, { title: '重切之后的章名' })).status, 200);
    const real = store().saveChapters;
    let n = 0;
    store().saveChapters = async (...a) => { if (++n === 1) throw Object.assign(new Error('章节表被占着'), { code: 'EBUSY' }); return real.apply(store(), a); };
    let r1;
    try { r1 = await call('POST', `/api/projects/${pid}/resplit/undo`); } finally { store().saveChapters = real; }
    assert.equal(r1.status, 500);
    assert.equal(r1.d.error.code, 'undoFailed');
    assert.equal(r1.d.error.message, '没换完：有文件被别的程序占着（比如 WPS、杀毒软件）。关掉它，再点一次「换回原来的切法」，会接着换。');
    const meta = JSON.parse(fs.readFileSync(path.join(srcDir(pid), '重切前', 'meta.json'), 'utf8'));
    assert.ok(meta.undoing && typeof meta.undoing === 'object', '备份里记下了要换哪几样');
    const r2 = await call('POST', `/api/projects/${pid}/resplit/undo`);
    assert.equal(r2.status, 200, JSON.stringify(r2.d));
    assert.equal(await textOf(pid, cid), text0, '原文是原来的，没被送走');
    assert.equal(await firstTitle(pid), '手改的章名', '章节表换回了');
    assert.ok(!fs.existsSync(path.join(srcDir(pid), '重切前')), '全换完了，整份备份才收起来');
    assert.ok(inTrash('.重切收拾过-').length >= 1, '收起来的进了回收站');
    // 再点一次：已经没有可换的了，不出怪事
    const r3 = await call('POST', `/api/projects/${pid}/resplit/undo`);
    assert.equal(r3.status, 410);
    assert.equal(await textOf(pid, cid), text0);
  });

  test('D3 换回以后收起来那一下没成：记一笔「收拾过」，下次只收起来、不再拿来换（之后的改动不被盖掉）', { skip: WIN_ONLY }, async () => {
    const { pid, cid, text0 } = await book();
    const stage = await store().beginResplitBackup(pid);
    await store().setChapterText(pid, cid, '半成品');
    await retitle(pid, '新切的章名');   // 被打断的那次重切写的章节表（rev 只多 1）
    const h = await hold(stage);
    try {
      const r = await store().recoverResplit(pid);
      assert.equal(r.reverted, true, '换回了');
      assert.equal(r.pending, true, '只是没收拾干净');
      assert.ok(r.error);
      assert.equal(await textOf(pid, cid), text0);
      assert.equal(await firstTitle(pid), '手改的章名');
      assert.equal(JSON.parse(fs.readFileSync(path.join(stage, 'meta.json'), 'utf8')).recovered, true, '备份里记了一笔「收拾过」');
      // 之后又改了（别的路上存的）
      await retitle(pid, '之后改的章名');
      await store().setChapterText(pid, cid, '之后改的正文');
    } finally { await h.release(); }
    const r = await store().recoverResplit(pid);
    assert.deepEqual({ reverted: r.reverted, pending: r.pending }, { reverted: false, pending: false });
    assert.equal(await firstTitle(pid), '之后改的章名', '没再换回去');
    assert.equal(await textOf(pid, cid), '之后改的正文');
    assert.deepEqual(stages(pid), []);
    assert.ok(inTrash('.重切收拾过-').length >= 1);
  });

  test('D4 原文、卡挪不进备份（卡被占着）：一个字都不切，回 409 resplitBusy；原文、章节表、卡、档案都原样', { skip: WIN_ONLY }, async () => {
    const { pid, cid, text0 } = await book();
    const b0 = (await call('GET', `/api/projects/${pid}/bible`)).d;
    assert.equal((await call('PUT', `/api/projects/${pid}/bible`, { ...b0, logline: 'M1D4-档案' })).status, 200);
    const cards = path.join(data, pid, '档案', 'cards');
    await fsp.mkdir(cards, { recursive: true });
    await fsp.writeFile(path.join(cards, `${cid}.json`), JSON.stringify({ chapterId: cid, hash: 'M1D4-卡' }));
    const ch0 = (await call('GET', `/api/projects/${pid}/chapters`)).d;
    const h = await hold(cards);
    let r;
    try { r = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto', force: true }); } finally { await h.release(); }
    assert.equal(r.status, 409, JSON.stringify(r.d));
    assert.deepEqual(r.d.error, { code: 'resplitBusy', message: RESPLIT_BUSY });
    assert.equal(await textOf(pid, cid), text0, '原文挪回去了');
    const ch1 = (await call('GET', `/api/projects/${pid}/chapters`)).d;
    assert.equal(ch1.rev, ch0.rev, '章节表没动');
    assert.deepEqual(ch1.chapters.map((c) => c.title), ch0.chapters.map((c) => c.title));
    assert.match(await fsp.readFile(path.join(cards, `${cid}.json`), 'utf8'), /M1D4-卡/, '卡没动');
    assert.equal((await call('GET', `/api/projects/${pid}/bible`)).d.logline, 'M1D4-档案', '档案没动');
    assert.deepEqual(leftovers(pid), [], '没留下备份、新原文');
  });

  test('D4 重切不往旧原文里覆盖：旧原文挪不开 → 409 resplitBusy，新写的那份收掉，旧的一个字不动', { skip: WIN_ONLY }, async () => {
    const { pid, cid, text0 } = await book();
    const textDir = path.join(srcDir(pid), 'text');
    const before = fs.readdirSync(textDir).sort();
    const h = await hold(textDir);
    try {
      await assert.rejects(resplit(store(), pid, { rule: 'auto', force: true }), (e) => e.status === 409 && e.code === 'resplitBusy' && e.message === RESPLIT_BUSY);
    } finally { await h.release(); }
    assert.deepEqual(fs.readdirSync(textDir).sort(), before);
    assert.equal(await textOf(pid, cid), text0);
    assert.deepEqual(leftovers(pid), []);
  });

  test('D5 挪进备份出错、又没能挪回去：回 500 resplitFailed，说软件会隔几秒自己换回去（不叫人关掉软件）', async () => {
    const { pid } = await book();
    const real = store().beginResplitBackup;
    store().beginResplitBackup = async () => { throw Object.assign(new Error('被占着'), { code: 'EBUSY', stageLeft: true }); };
    let r;
    try { r = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto', force: true }); } finally { store().beginResplitBackup = real; }
    assert.equal(r.status, 500);
    assert.deepEqual(r.d.error, { code: 'resplitFailed', message: FAILED_STUCK });
    assert.doesNotMatch(FAILED_STUCK + PENDING_MSG, /关掉软件|关掉再打开|重新打开软件/);
  });

  test('D5 没收拾好之前：改章节、开 AI 任务、重切、换回一律 409 resplitPending；占着的程序关了，后台隔几秒自己收拾好（不用重开），之后照常', { skip: WIN_ONLY }, async () => {
    const { pid, cid, text0 } = await book();
    const stage = await store().beginResplitBackup(pid);
    await store().setChapterText(pid, cid, '半成品');
    await retitle(pid, '新切的章名');
    const h = await hold(stage);
    try {
      const want = { code: 'resplitPending', message: PENDING_MSG };
      let r = await call('PATCH', `/api/projects/${pid}/chapters/${cid}`, { title: '这时改的章名' });
      assert.equal(r.status, 409, JSON.stringify(r.d));
      assert.deepEqual(r.d.error, want);
      r = await call('POST', `/api/projects/${pid}/jobs`, { type: 'read', params: {} });
      assert.equal(r.status, 409, JSON.stringify(r.d));
      assert.deepEqual(r.d.error, want);
      r = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto', force: true });
      assert.deepEqual([r.status, r.d.error], [409, want]);
      r = await call('POST', `/api/projects/${pid}/resplit/undo`);
      assert.deepEqual([r.status, r.d.error], [409, want]);
      assert.equal(await textOf(pid, cid), text0, '原文已经换回来了，只差把备份收起来');
    } finally { await h.release(); }
    await until(() => !stages(pid).length, 15000, '后台自己收拾好');
    const r = await call('PATCH', `/api/projects/${pid}/chapters/${cid}`, { title: '收拾好以后改的章名' });
    assert.equal(r.status, 200, JSON.stringify(r.d));
    assert.equal(await firstTitle(pid), '收拾好以后改的章名');
    assert.equal(await textOf(pid, cid), text0);
  });

  test('D6 换回时项目信息里的「来源」也换回（章节表上回已经换过、这回没变也照样换）', async () => {
    const { pid, cid, text0 } = await book();
    const projFile = path.join(data, pid, 'project.json');
    const proj0 = JSON.parse(fs.readFileSync(projFile, 'utf8'));
    assert.ok(proj0.source && typeof proj0.source === 'object');
    await store().beginResplitBackup(pid);
    // 上回换回到一半被打断：章节表已经是原来那份，来源还是半截重切写的
    const p = JSON.parse(fs.readFileSync(projFile, 'utf8'));
    await store().saveProject({ ...p, source: { ...p.source, chapters: 1, rule: 'numeric' } });
    const r = await store().recoverResplit(pid);
    assert.deepEqual({ reverted: r.reverted, pending: r.pending }, { reverted: true, pending: false });
    assert.deepEqual(JSON.parse(fs.readFileSync(projFile, 'utf8')).source, proj0.source, '来源换回了（以前章节表没变就不管来源）');
    assert.equal(await textOf(pid, cid), text0);
  });
});

describe('任务表存不上会再存（规格 20.11 第 4 条）', () => {
  test('「做完」那一下没存上：隔 1 秒再存，又没存上隔 2 秒，存上为止；存上以后不再存；关了以后不再试', async () => {
    const mem = new Map();
    let broken = false;
    const tries = [];
    let n = 0;
    const store = {
      now: () => '2026-12-14 10:00:00',
      newId: (p) => `${p}_${String(++n).padStart(8, '0')}`,
      paths: (pid) => ({ jobs: `${pid}/jobs.json` }),
      async readJson(f, fb) { return mem.has(f) ? JSON.parse(mem.get(f)) : fb; },
      async writeJson(f, d) {
        tries.push({ at: Date.now(), ok: !broken });
        if (broken) throw Object.assign(new Error('被占着'), { code: 'EBUSY' });
        mem.set(f, JSON.stringify(d));
      },
      async getProject(pid) { return { id: pid, title: '雾港来信' }; },
      async listProjects() { return [{ id: 'p1' }]; },
      async getPlan() { return { episodes: [{ id: 'e001', no: 1 }] }; },
    };
    const logs = [];
    const jobs = createJobs({ store, bus: new EventEmitter(), settings: { get: () => ({ engine: 'mock' }) }, runAI: async () => ({ json: {} }), log: (...a) => logs.push(a.join(' ')) });
    const gates = [];
    jobs.register('write', async () => { await new Promise((r) => gates.push(r)); broken = true; return { ok: 1 }; });
    const stateOnDisk = (id) => ((JSON.parse(mem.get('p1/jobs.json') || '{"jobs":[]}').jobs || []).find((x) => x.id === id) || {}).state;
    try {
      const j = await jobs.add('p1', 'write', { episodeIds: ['e001'] });
      await until(() => gates.length === 1 && stateOnDisk(j.id) === 'running', 3000, '任务跑起来、存上了');
      gates[0]();
      await until(() => tries.filter((t) => !t.ok).length >= 2, 3000, '「做完」没存上，隔一会儿又存了一回');
      broken = false;
      await until(() => stateOnDisk(j.id) === 'done', 4000, '存上了');
      const fails = tries.filter((t) => !t.ok);
      const ok = tries.find((t) => t.ok && t.at > fails[1].at);
      const g1 = fails[1].at - fails[0].at;
      const g2 = ok.at - fails[1].at;
      assert.ok(g1 >= 900 && g1 < 1700, `隔 1 秒再存（隔了 ${g1} 毫秒）`);
      assert.ok(g2 >= 1800 && g2 < 2900, `再没存上隔 2 秒（隔了 ${g2} 毫秒）`);
      assert.ok(logs.some((l) => l.includes('存任务记录失败 p1 EBUSY，过一会儿再存')), logs.join('\n'));
      const k = tries.length;
      await sleep(1300);
      assert.equal(tries.length, k, '存上以后不再存');
      // 关服务：存盘失败的最后存一回，不再隔一阵重试
      const j2 = await jobs.add('p1', 'write', { episodeIds: ['e001'] });
      await until(() => gates.length === 2, 3000, '第二个任务跑起来');
      gates[1]();
      await until(async () => (await jobs.get(j2.id)).state === 'done' && tries.some((t) => !t.ok && t.at > ok.at), 3000, '第二个「做完」没存上');
      await jobs.close();
      const m = tries.length;
      await sleep(1300);
      assert.equal(tries.length, m, '关了以后不再试');
    } finally {
      broken = false;
      await jobs.close().catch(() => {});
    }
  });
});

describe('一批送回收站（trash.many，规格 20.11 第 1 条）', () => {
  let dir;
  before(() => { dir = fs.mkdtempSync(path.join(TMP_ROOT, 'M1-many-')); });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = (tag, list) => list.map((n) => { const p = path.resolve(dir, `${tag}_${n}`); if (!n.startsWith('不在')) fs.writeFileSync(p, 'x'); return p; });

  test('一批只交一回给 recycle.js；本来就不在的算送走了、重复的只交一次；送不走的列出来，不抛错', async () => {
    const [a, b, held, gone] = files('one', ['第1集.docx', '第2集.docx', '正开着.docx', '不在.docx']);
    const calls = [];
    const run = async (list) => {
      calls.push(list);
      for (const p of list) if (p !== held) fs.rmSync(p);
      return list.map((p) => (p === held ? 32 : 0));
    };
    const r = await createTrash({ recycleRun: run }).many([a, b, held, gone, a]);
    assert.equal(calls.length, 1, '只起一回');
    assert.deepEqual(calls[0], [a, b, held], '不在的、重复的不交');
    assert.deepEqual([...r.sent].sort(), [a, b, gone].sort());
    assert.deepEqual(r.failed, [{ path: held, why: '回收站没收下（32）' }]);
    assert.ok(fs.existsSync(held), '送不走的原样在');
  });

  test('整批出错（PowerShell 没开起来、超时）：原处还在的都算没送走，不抛错；空的一批不起 PowerShell', async () => {
    const [a, b] = files('two', ['第1集.docx', '第2集.docx']);
    const r = await createTrash({ recycleRun: async () => { throw new Error('送回收站一分钟还没完'); } }).many([a, b]);
    assert.deepEqual(r.sent, []);
    assert.deepEqual(r.failed, [{ path: a, why: '送回收站一分钟还没完' }, { path: b, why: '送回收站一分钟还没完' }]);
    let called = 0;
    assert.deepEqual(await createTrash({ recycleRun: async () => { called++; return []; } }).many([]), { sent: [], failed: [] });
    assert.equal(called, 0);
  });

  test('给了 trashDir（测试用）：一样一样挪进去', async () => {
    const [a, gone] = files('three', ['第1集.docx', '不在.docx']);
    const into = path.join(dir, '替身回收站');
    const r = await createTrash({ trashDir: into }).many([a, gone]);
    assert.deepEqual([...r.sent].sort(), [a, gone].sort());
    assert.deepEqual(r.failed, []);
    assert.ok(!fs.existsSync(a));
    assert.equal(fs.readdirSync(into).filter((n) => n.endsWith('three_第1集.docx')).length, 1);
  });
});

describe('docx 里的文本框（规格 20.11 第 5 条）', () => {
  const NS = [
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
    'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
    'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"',
    'xmlns:v="urn:schemas-microsoft-com:vml"',
  ].join(' ');
  const T = (t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
  const P = (inner) => `<w:p>${inner}</w:p>`;
  const docx = (body) => writeZip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body>${body}</w:body></w:document>` });
  const paras = async (body) => (await readDocx(await docx(body))).paragraphs.map((p) => p.text);
  // Word / WPS 存文本框的样子：框里的段落在 mc:Choice（w:txbxContent）和 mc:Fallback 里各一份
  const box = (inner) => `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:wsp><wps:txbx><w:txbxContent>${inner}</w:txbxContent></wps:txbx></wps:wsp></w:drawing></mc:Choice>`
    + `<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;

  test('段落里套着文本框：外面那一段自己的字一个不丢，框里的字不要（也不出两遍），后面的段落照常', async () => {
    const body = P(T('码头上的灯亮了，') + box(P(T('框里的话')) + P(T('框里第二段'))) + T('她把信折好。')) + P(T('第二段'));
    assert.deepEqual(await paras(body), ['码头上的灯亮了，她把信折好。', '第二段']);
  });

  test('框里还套着框、自己闭合的 <mc:Fallback/>、开头一样的别的标签（<w:pPr>）都不碍事', async () => {
    const inner = P(T('外框') + box(P(T('里框'))));
    const body = P('<w:pPr><w:pStyle w:val="a1"/></w:pPr>' + T('甲') + box(inner) + '<mc:Fallback/>' + T('乙')) + P(T('丙'));
    assert.deepEqual(await paras(body), ['甲乙', '丙']);
  });
});

describe('测试里关进程只按自己开的 PID 关（规格 20.11 第 7 条）', () => {
  test('测试和联调工具里没有 taskkill /T（连整棵进程树强杀：Windows 的父进程号会被复用，会连上别人的老进程）', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const self = fileURLToPath(import.meta.url);
    const bad = [];
    (function walk(d) {
      for (const n of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, n.name);
        if (n.isDirectory()) { if (n.name !== 'node_modules') walk(p); continue; }
        if (p === self || !/\.(mjs|cjs|js|sh|ps1)$/.test(n.name)) continue;
        fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach((line, i) => {
          const code = line.replace(/\/\/.*$/, '').replace(/^\s*#.*$/, '');   // 注释里说「不用 taskkill /T」的不算
          if ((/taskkill/i.test(code) && /['"`\s]\/T\b/i.test(code)) || /['"`]\/T['"`]/i.test(code)) bad.push(`${path.relative(here, p)}:${i + 1}`);
        });
      }
    })(here);
    assert.deepEqual(bad, []);
  });
});

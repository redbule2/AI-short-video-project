// F4（第二轮修补）：规格 18.3 第 1–5 条的接口一半。
// 进程内起服务（随机端口、临时数据目录、--trash 用临时目录），演示引擎，不调 Claude。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../改编工作台/server/index.mjs';
import { diskError, DISK_MESSAGES } from '../../改编工作台/server/lib/http.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JOB_MSG = 'AI 的任务还没结束（或者暂停着）。先在右上角把它取消，再换切法。';

describe('F4 接口', () => {
  let dir; let app; let base; let store; let trash;

  async function call(method, url, body) {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['content-type'] = 'application/json'; }
    const res = await fetch(base + url, opt);
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
  }
  async function newBook() {
    const r = await call('POST', '/api/projects/sample');
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data.project.id;
  }
  async function readCard(pid, i = 0) {
    const ch = (await store.getChapters(pid)).chapters[i];
    await store.saveCard(pid, { chapterId: ch.id, hash: ch.hash, oneLine: '读过的卡' });
    return ch;
  }
  const trashNames = async () => fsp.readdir(trash).catch(() => []);

  before(async () => {
    await fsp.mkdir(TMP_ROOT, { recursive: true });
    dir = await fsp.mkdtemp(path.join(TMP_ROOT, 'F4-api-'));
    trash = path.join(dir, 'trash');
    await fsp.mkdir(path.join(dir, 'data'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'data', 'settings.json'), JSON.stringify({ engine: 'mock' }));
    app = await createApp({ appDir: APP, dataDir: path.join(dir, 'data'), trashDir: trash, deleteDelayMs: 0, quiet: true });
    const port = await app.listen(0);
    base = `http://127.0.0.1:${port}`;
    store = app.ctx.store;
    // 12-14 起接口上的设置只有字号；没接上本机服务时后台自己认 settings.json 里的 engine: mock（测试用的假引擎）
    assert.equal(app.ctx.settings.get().engine, 'mock');
  });
  after(async () => {
    await app?.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  // ───── 18.3 第 1 条 ─────
  test('有任务没结束（五种状态）：换切法、换回都 409 jobActive；并一章、拆一章不拦', async () => {
    const pid = await newBook();
    assert.equal((await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'numeric', force: true })).status, 200);
    const realList = app.ctx.jobs.list;
    try {
      for (const state of ['running', 'queued', 'waiting', 'pausing', 'paused']) {
        app.ctx.jobs.list = async (p) => (p === pid ? [{ id: 'j1', type: 'write', state }] : []);
        const a = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto', force: true });
        assert.equal(a.status, 409, state);
        assert.equal(a.data.error.code, 'jobActive');
        assert.equal(a.data.error.message, JOB_MSG);
        const b = await call('POST', `/api/projects/${pid}/resplit/undo`);
        assert.equal(b.status, 409, state);
        assert.equal(b.data.error.code, 'jobActive');
      }
      // 并一章、拆一章照常
      app.ctx.jobs.list = async () => [{ id: 'j1', type: 'read', state: 'running' }];
      const ch = (await store.getChapters(pid)).chapters;
      const m = await call('POST', `/api/projects/${pid}/chapters/${ch[2].id}/merge-prev`);
      assert.equal(m.status, 200, JSON.stringify(m.data));
      // 做完、取消、出错的任务不拦
      for (const state of ['done', 'canceled', 'error']) {
        app.ctx.jobs.list = async () => [{ id: 'j1', type: 'read', state }];
        const a = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto', force: true });
        assert.equal(a.status, 200, state + JSON.stringify(a.data));
      }
    } finally {
      app.ctx.jobs.list = realList;
    }
  });

  test('真任务：通读暂停着 → 409；取消以后能换、能换回', async () => {
    const pid = await newBook();
    const job = await call('POST', `/api/projects/${pid}/jobs`, { type: 'read', params: {} });
    assert.equal(job.status, 200, JSON.stringify(job.data));
    const jid = job.data.id || job.data.job?.id;
    const p = await call('POST', `/api/jobs/${jid}/pause`);
    assert.equal(p.status, 200);
    const a = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'numeric', force: true });
    assert.equal(a.status, 409);
    assert.equal(a.data.error.code, 'jobActive');
    assert.equal((await call('POST', `/api/jobs/${jid}/cancel`)).status, 200);
    for (let i = 0; i < 100; i++) {
      const l = (await call('GET', `/api/projects/${pid}/jobs`)).data.jobs;
      if (['canceled', 'done', 'error'].includes(l.find((x) => x.id === jid)?.state)) break;
      await sleep(50);
    }
    const r = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'numeric', force: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal((await call('POST', `/api/projects/${pid}/resplit/undo`)).status, 200);
  });

  // ───── 18.3 第 2 条 ─────
  test('重切时没卡（档案没进回收站）：换回时档案原样不动；resplitUndo 带 bibleBackedUp / bibleEditedAfter', async () => {
    const pid = await newBook();
    let b = (await call('GET', `/api/projects/${pid}/bible`)).data;
    assert.equal((await call('PUT', `/api/projects/${pid}/bible`, { ...b, logline: 'OLD' })).status, 200);
    const r = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'numeric', force: true });
    assert.equal(r.status, 200);
    assert.equal(r.data.resplitUndo.bibleBackedUp, false);
    assert.equal(r.data.resplitUndo.bibleEditedAfter, false);
    b = (await call('GET', `/api/projects/${pid}/bible`)).data;
    assert.equal(b.logline, 'OLD', '重切没动档案');
    assert.equal((await call('PUT', `/api/projects/${pid}/bible`, { ...b, logline: 'NEW' })).status, 200);
    const pu = (await call('GET', `/api/projects/${pid}`)).data.resplitUndo;
    assert.equal(pu.bibleBackedUp, false);
    assert.equal(pu.bibleEditedAfter, true);
    const before = (await trashNames()).filter((n) => n.endsWith('bible.json')).length;
    assert.equal((await call('POST', `/api/projects/${pid}/resplit/undo`)).status, 200);
    assert.equal((await call('GET', `/api/projects/${pid}/bible`)).data.logline, 'NEW');
    assert.equal((await trashNames()).filter((n) => n.endsWith('bible.json')).length, before, '档案没进回收站');
  });

  test('重切时有卡（档案进了回收站）：换回旧档案，现在这份进回收站；改没改过都认得出', async () => {
    const pid = await newBook();
    await readCard(pid);
    let b = (await call('GET', `/api/projects/${pid}/bible`)).data;
    assert.equal((await call('PUT', `/api/projects/${pid}/bible`, { ...b, logline: 'OLD2' })).status, 200);
    const r = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'numeric', force: true });
    assert.equal(r.status, 200);
    assert.equal(r.data.resplitUndo.bibleBackedUp, true);
    assert.equal(r.data.resplitUndo.bibleEditedAfter, false);
    assert.equal((await call('GET', `/api/projects/${pid}`)).data.resplitUndo.bibleEditedAfter, false, '没改过');
    b = (await call('GET', `/api/projects/${pid}/bible`)).data;
    assert.equal((await call('PUT', `/api/projects/${pid}/bible`, { ...b, logline: 'NEW2' })).status, 200);
    const pu = (await call('GET', `/api/projects/${pid}`)).data.resplitUndo;
    assert.deepEqual([pu.bibleBackedUp, pu.bibleEditedAfter], [true, true]);
    assert.equal((await call('POST', `/api/projects/${pid}/resplit/undo`)).status, 200);
    assert.equal((await call('GET', `/api/projects/${pid}/bible`)).data.logline, 'OLD2');
    // 新的那份在回收站里（换回时先挪进备份「换下来的bible-…」，全换完了整份备份收起来进回收站，规格 20.10 第 7 条）
    let found = false;
    for (const n of await fsp.readdir(trash, { recursive: true })) {
      if (!/bible[^\\/]*\.json$/.test(n)) continue;
      if ((await fsp.readFile(path.join(trash, n), 'utf8')).includes('NEW2')) found = true;
    }
    assert.ok(found, '重切后改的档案进了回收站');
  });

  // ───── 18.3 第 3 条 ─────
  test('patchPlan keepPrev：盘上已有上一版时先送进回收站再写；换回上一版是对调，不进回收站', async () => {
    const pid = await newBook();
    const ch = (await store.getChapters(pid)).chapters;
    const setEps = (ids) => (d) => { d.episodes = ids.map((id, i) => ({ id, title: id, chapters: [ch[i].id] })); };
    await store.patchPlan(pid, setEps(['e001', 'e002']), { keepPrev: true });
    await store.patchPlan(pid, setEps(['e003']), { keepPrev: true });            // A → prev
    const t0 = (await trashNames()).filter((n) => n.includes('plan.prev')).length;
    await store.patchPlan(pid, setEps(['e004', 'e005', 'e006']), { keepPrev: true }); // B → prev，A 进回收站
    const prevTrash = (await trashNames()).filter((n) => n.includes('plan.prev'));
    assert.equal(prevTrash.length, t0 + 1);
    const inTrash = JSON.parse(await fsp.readFile(path.join(trash, prevTrash[prevTrash.length - 1]), 'utf8'));
    assert.deepEqual(inTrash.plan.episodes.map((e) => e.id), ['e001', 'e002']);
    const plan = (await call('GET', `/api/projects/${pid}/plan`)).data;
    assert.deepEqual(plan.prev.episodes.map((e) => e.id), ['e003']);
    // 对调不进回收站
    assert.equal((await call('POST', `/api/projects/${pid}/plan/restore-prev`)).status, 200);
    assert.equal((await trashNames()).filter((n) => n.includes('plan.prev')).length, t0 + 1);
  });

  // ───── 18.3 第 4 条 ─────
  test('GET scripts：不在现在大纲里的稿子带 orphan / prevNo；大纲里的一个字段都不变；单集照常能读', async () => {
    const pid = await newBook();
    const ch = (await store.getChapters(pid)).chapters;
    const ep = (id, i) => ({ id, title: '集' + id, chapters: [ch[i].id] });
    const sc = (eid, title) => ({ episodeId: eid, title, status: 'draft', scenes: [{ id: 's1', io: '内', place: '店', time: '夜', beats: [{ id: 'b1', text: '△ 一条。' }, { id: 'b2', text: '△ 两条。' }] }] });
    await store.patchPlan(pid, (d) => { d.episodes = [ep('e001', 0), ep('e002', 1), ep('e003', 2)]; d.nextId = 4; });
    for (const id of ['e001', 'e002', 'e003']) await store.saveScript(pid, sc(id, '稿' + id), { by: 'ai' });
    const before = (await call('GET', `/api/projects/${pid}/scripts`)).data;
    assert.ok(before.every((x) => !('orphan' in x) && !('prevNo' in x)));
    // 整批再出：新方案只有 e001、e004；e002、e003 成了旧稿，在上一版里分别是第 2、3 集
    await store.patchPlan(pid, (d) => { d.episodes = [ep('e001', 0), ep('e004', 3)]; d.nextId = 5; }, { keepPrev: true });
    // 再放一份连上一版都没有的稿子
    await store.saveScript(pid, sc('e009', '更早的稿'), { by: 'ai' });
    const list = (await call('GET', `/api/projects/${pid}/scripts`)).data;
    const by = Object.fromEntries(list.map((x) => [x.episodeId, x]));
    assert.deepEqual(Object.keys(by[`e001`]).sort(), Object.keys(before.find((x) => x.episodeId === 'e001')).sort(), '现在大纲里的字段不变');
    assert.ok(!('orphan' in by.e001));
    for (const [id, no] of [['e002', 2], ['e003', 3], ['e009', null]]) {
      assert.equal(by[id].orphan, true, id);
      assert.equal(by[id].prevNo, no, id);
      if (id !== 'e009') assert.equal(by[id].title, '稿' + id);
      assert.equal(by[id].beats, 2);
      assert.ok(by[id].updatedAt);
    }
    assert.equal(by.e009.title, '更早的稿');
    const one = await call('GET', `/api/projects/${pid}/scripts/e002`);
    assert.equal(one.status, 200);
    assert.equal(one.data.title, '稿e002');
  });

  // ───── 18.3 第 5 条 ─────
  test('存不上：只读文件 → 500 diskBusy + 原话；改回可写就能存；别的 500 还是原来的话', async () => {
    const pid = await newBook();
    const s = { episodeId: 'e001', title: '一', status: 'draft', scenes: [{ id: 's1', beats: [{ id: 'b1', text: '△ 一。' }] }] };
    const r0 = await call('PUT', `/api/projects/${pid}/scripts/e001`, s);
    assert.equal(r0.status, 200);
    const file = store.paths(pid).script('e001');
    await fsp.chmod(file, 0o444);
    try {
      const r = await call('PUT', `/api/projects/${pid}/scripts/e001`, { ...r0.data, title: '二' });
      assert.equal(r.status, 500);
      assert.equal(r.data.error.code, 'diskBusy');
      assert.equal(r.data.error.message, DISK_MESSAGES.diskBusy);
      assert.ok(!r.data.error.message.includes('黑窗口'));
    } finally {
      await fsp.chmod(file, 0o666);
    }
    assert.equal((await call('PUT', `/api/projects/${pid}/scripts/e001`, { ...r0.data, title: '二' })).status, 200);
  });

  test('diskError：错误码对上说法', () => {
    for (const c of ['EPERM', 'EACCES', 'EBUSY']) {
      const e = diskError(Object.assign(new Error('x'), { code: c }));
      assert.deepEqual([e.status, e.code, e.message], [500, 'diskBusy', DISK_MESSAGES.diskBusy]);
    }
    const f = diskError(Object.assign(new Error('x'), { code: 'ENOSPC' }));
    assert.deepEqual([f.status, f.code], [500, 'diskFull']);
    assert.equal(f.message, '磁盘满了，腾出点地方。字还在这一页上，先别关。');
    const other = Object.assign(new Error('x'), { code: 'ENOENT' });
    assert.equal(diskError(other), other);
  });
});

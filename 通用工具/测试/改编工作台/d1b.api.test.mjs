// D1b 修补：接口这一半（规格 16.2 第 2、3 条，17.8 第 4 条，17.9 第 3 条，任务的 progress.doneIds）
// 进程内起服务（随机端口、临时数据目录、--trash 用临时目录），演示引擎，不调 Claude。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../改编工作台/server/index.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('D1b 接口', () => {
  let dir; let app; let base; let store;
  const events = [];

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
  const cut = async (file, n = 60) => { const b = await fsp.readFile(file); await fsp.writeFile(file, b.subarray(0, n)); };

  before(async () => {
    await fsp.mkdir(TMP_ROOT, { recursive: true });
    dir = await fsp.mkdtemp(path.join(TMP_ROOT, 'D1b-api-'));
    await fsp.mkdir(path.join(dir, 'data'), { recursive: true });
    // 测试用的假引擎：只能在设置文件里写（12-14 起接口、页面上都没有「用哪个引擎」）
    await fsp.writeFile(path.join(dir, 'data', 'settings.json'), JSON.stringify({ engine: 'mock' }));
    app = await createApp({ appDir: APP, dataDir: path.join(dir, 'data'), trashDir: path.join(dir, 'trash'), deleteDelayMs: 0, quiet: true });
    const port = await app.listen(0);
    base = `http://127.0.0.1:${port}`;
    store = app.ctx.store;
    app.ctx.bus.on('changed', (e) => events.push(e));
    assert.equal(app.ctx.settings.get().engine, 'mock');
  });
  after(async () => {
    await app?.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  // ───── 16.2 第 2 条：重新切章能换回来 ─────
  test('重切之前留一份；换回去：章节表、原文、章节卡都回来，新读的卡进回收站', async () => {
    const pid = await newBook();
    const p0 = await call('GET', `/api/projects/${pid}`);
    assert.equal(p0.data.resplitUndo, null);
    const ch0 = (await call('GET', `/api/projects/${pid}/chapters`)).data;
    const first = ch0.chapters[0];
    const text0 = (await call('GET', `/api/projects/${pid}/chapters/${first.id}`)).data.text;
    await store.saveCard(pid, { chapterId: first.id, hash: first.hash, oneLine: '旧切法读的卡', engine: 'mock' });

    // 有卡没带 force：409，不留备份、卡还在
    const no = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'numeric' });
    assert.equal(no.status, 409);
    assert.equal((await call('GET', `/api/projects/${pid}`)).data.resplitUndo, null);
    assert.deepEqual(await store.listCardIds(pid), [first.id]);

    const r = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'numeric', force: true });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const visible0 = ch0.chapters.filter((c) => !c.hidden).length;
    assert.equal(r.data.resplitUndo.chapters, visible0);
    assert.equal(r.data.resplitUndo.readAfter, 0);
    assert.ok(r.data.resplitUndo.at);
    const ch1 = (await call('GET', `/api/projects/${pid}/chapters`)).data;
    assert.notDeepEqual(ch1.chapters.map((c) => c.hash), ch0.chapters.map((c) => c.hash), '切法真的变了');
    assert.deepEqual(await store.listCardIds(pid), [], '旧卡不在 cards 里了');

    // 重切之后又读了一章
    const n1 = ch1.chapters[0];
    await store.saveCard(pid, { chapterId: n1.id, hash: n1.hash, oneLine: '新切法读的卡' });
    const pu = (await call('GET', `/api/projects/${pid}`)).data.resplitUndo;
    assert.equal(pu.readAfter, 1);
    assert.equal(pu.chapters, visible0);

    const trashBefore = await fsp.readdir(path.join(dir, 'trash')).catch(() => []);
    const u = await call('POST', `/api/projects/${pid}/resplit/undo`);
    assert.equal(u.status, 200, JSON.stringify(u.data));
    assert.equal(u.data.resplitUndo, null);
    assert.ok(u.data.rev > ch1.rev, 'rev 往前走（打开着的页面能看出变了）');
    const ch2 = (await call('GET', `/api/projects/${pid}/chapters`)).data;
    assert.deepEqual(ch2.chapters.map((c) => [c.id, c.hash, c.title]), ch0.chapters.map((c) => [c.id, c.hash, c.title]));
    assert.equal((await call('GET', `/api/projects/${pid}/chapters/${first.id}`)).data.text, text0);
    const cards = (await call('GET', `/api/projects/${pid}/cards`)).data.cards;
    assert.deepEqual(cards.map((c) => c.oneLine), ['旧切法读的卡']);
    const trashAfter = await fsp.readdir(path.join(dir, 'trash'));
    assert.ok(trashAfter.length > trashBefore.length, '新读的卡、新切的原文进了回收站');
    const proj = (await call('GET', `/api/projects/${pid}`)).data;
    assert.equal(proj.resplitUndo, null);
    assert.equal(proj.project.source.chapters, ch0.chapters.filter((c) => !c.hidden).length);
    // 只能换一次
    const again = await call('POST', `/api/projects/${pid}/resplit/undo`);
    assert.equal(again.status, 410);
    assert.ok(again.data.error.message);
  });

  test('连着重切两次：只留最近一次之前的那份（更早的进回收站）', async () => {
    const pid = await newBook();
    const ch0 = (await call('GET', `/api/projects/${pid}/chapters`)).data;
    assert.equal((await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'numeric' })).status, 200);
    const ch1 = (await call('GET', `/api/projects/${pid}/chapters`)).data;
    assert.equal((await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto' })).status, 200);
    const pu = (await call('GET', `/api/projects/${pid}`)).data.resplitUndo;
    assert.equal(pu.chapters, ch1.chapters.filter((c) => !c.hidden).length);
    assert.equal((await call('POST', `/api/projects/${pid}/resplit/undo`)).status, 200);
    const back = (await call('GET', `/api/projects/${pid}/chapters`)).data;
    assert.deepEqual(back.chapters.map((c) => c.hash), ch1.chapters.map((c) => c.hash));
    assert.notDeepEqual(back.chapters.map((c) => c.hash), ch0.chapters.map((c) => c.hash));
    const left = await fsp.readdir(store.paths(pid).source);
    assert.ok(!left.some((n) => n.startsWith('.重切中-') || n === '重切前'), left.join(','));
  });

  test('重切失败：原文和卡原样挪回去，不留备份', async () => {
    const pid = await newBook();
    const ch0 = await store.getChapters(pid);
    const c = ch0.chapters[0];
    await store.saveCard(pid, { chapterId: c.id, hash: c.hash, oneLine: '卡' });
    const t0 = await store.getChapterText(pid, c.id);
    const stage = await store.beginResplitBackup(pid);
    assert.ok(stage);
    assert.deepEqual(await store.listCardIds(pid), []);
    await store.abortResplitBackup(pid, stage);
    assert.deepEqual(await store.listCardIds(pid), [c.id]);
    assert.equal(await store.getChapterText(pid, c.id), t0);
    assert.equal(await store.getResplitUndo(pid), null);
    const left = await fsp.readdir(store.paths(pid).source);
    assert.ok(!left.some((n) => n.startsWith('.重切中-')), left.join(','));
    // 接口上：原文件不见了 → 重切报错，原来的章照样能读
    const orig = (await fsp.readdir(store.paths(pid).source)).find((n) => n.startsWith('原文件'));
    await fsp.rename(path.join(store.paths(pid).source, orig), path.join(dir, 'moved-' + orig));
    const bad = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'numeric', force: true });
    assert.equal(bad.status, 409);
    assert.equal((await call('GET', `/api/projects/${pid}/chapters/${c.id}`)).data.text, t0);
    assert.deepEqual(await store.listCardIds(pid), [c.id]);
    assert.equal((await call('GET', `/api/projects/${pid}`)).data.resplitUndo, null);
  });

  // ───── 16.2 第 3 条：上一版大纲落盘 ─────
  test('patchPlan keepPrev → plan.prev.json；GET plan 带 prev；restore-prev 对调、能再换回来', async () => {
    const pid = await newBook();
    const ch = (await store.getChapters(pid)).chapters;
    assert.equal((await call('GET', `/api/projects/${pid}/plan`)).data.prev, null);
    // 盘上还没有集：不留
    await store.patchPlan(pid, (d) => { d.episodes = [{ id: 'e001', title: '甲', chapters: [ch[0].id] }]; d.nextId = 2; }, { keepPrev: true });
    assert.equal(await store.getPlanPrev(pid), null);
    // 有集了，整批再出一版
    await store.patchPlan(pid, (d) => { d.episodes = [{ id: 'e002', title: '乙', chapters: [ch[1].id] }, { id: 'e003', title: '丙', chapters: [ch[2].id] }]; d.nextId = 4; }, { keepPrev: true });
    const g = (await call('GET', `/api/projects/${pid}/plan`)).data;
    assert.deepEqual(g.episodes.map((e) => e.title), ['乙', '丙']);
    assert.deepEqual(g.prev.episodes.map((e) => e.title), ['甲']);
    assert.ok(g.prev.at);
    // 不带 keepPrev 的改动不动它
    await store.patchPlan(pid, (d) => { d.episodes[0].hook = '门外有人'; });
    assert.deepEqual((await store.getPlanPrev(pid)).plan.episodes.map((e) => e.title), ['甲']);
    // 人存（带着 GET 回来的 prev）：prev 不进 plan.json
    const cur = (await call('GET', `/api/projects/${pid}/plan`)).data;
    cur.episodes[1].title = '丙改';
    const put = await call('PUT', `/api/projects/${pid}/plan`, cur);
    assert.equal(put.status, 200, JSON.stringify(put.data));
    assert.deepEqual(put.data.prev.episodes.map((e) => e.title), ['甲']);
    const disk = JSON.parse(await fsp.readFile(store.paths(pid).plan, 'utf8'));
    assert.equal('prev' in disk, false);

    events.length = 0;
    const r = await call('POST', `/api/projects/${pid}/plan/restore-prev`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.episodes.map((e) => e.title), ['甲']);
    assert.deepEqual(r.data.prev.episodes.map((e) => e.title), ['乙', '丙改']);
    assert.ok(r.data.nextId >= 4, '两版用过的集 id 都不再发');
    assert.equal(r.data.episodes[0].no, 1);
    assert.ok(r.data.episodes[0].planHash);
    assert.ok(events.some((e) => e.pid === pid && e.what === 'plan' && e.by === 'user'));
    const r2 = await call('POST', `/api/projects/${pid}/plan/restore-prev`);
    assert.deepEqual(r2.data.episodes.map((e) => e.title), ['乙', '丙改']);
    assert.deepEqual(r2.data.prev.episodes.map((e) => e.title), ['甲']);
    assert.ok(r2.data.rev > r.data.rev);
    // 没有上一版：410
    const pid2 = await newBook();
    const none = await call('POST', `/api/projects/${pid2}/plan/restore-prev`);
    assert.equal(none.status, 410);
    assert.match(none.data.error.message, /上一版/);
  });

  // ───── 17.8 第 4 条：坏文件不拖垮整本书 ─────
  test('project.json 坏了：书架上是灰卡，别的书照常', async () => {
    const good = await newBook();
    const bad = await newBook();
    await cut(store.paths(bad).project);
    const list = await call('GET', '/api/projects');
    assert.equal(list.status, 200);
    const b = list.data.find((p) => p.id === bad);
    assert.equal(b.broken, true);
    assert.match(b.message, /读不出来/);
    assert.ok(list.data.some((p) => p.id === good && !p.broken && p.title));
    const g = await call('GET', `/api/projects/${bad}`);
    assert.equal(g.status, 500);
    assert.match(g.data.error.message, /project\.json 读不出来/);
  });

  test('大纲、章节表、某一集剧本坏了：只有那一块报错', async () => {
    const pid = await newBook();
    const ch = (await store.getChapters(pid)).chapters;
    await store.patchPlan(pid, (d) => { d.episodes = [1, 2, 3].map((i) => ({ id: `e00${i}`, title: `第${i}集`, chapters: [ch[i].id] })); d.nextId = 4; });
    for (const eid of ['e001', 'e002', 'e003']) {
      const w = await call('PUT', `/api/projects/${pid}/scripts/${eid}`, { rev: 0, status: 'draft', scenes: [{ id: 's1', io: '内', place: '屋', time: '夜', tag: '', beats: [{ id: 'b1', text: '△ 有人敲门。' }] }] });
      assert.equal(w.status, 200, JSON.stringify(w.data));
    }
    const P = store.paths(pid);
    // 剧本坏一集
    await cut(P.script('e002'));
    const list = await call('GET', `/api/projects/${pid}/scripts`);
    assert.equal(list.status, 200);
    assert.deepEqual(list.data.map((s) => s.episodeId), ['e001', 'e002', 'e003']);
    assert.equal(list.data[1].broken, true);
    assert.match(list.data[1].message, /e002\.json 读不出来/);
    assert.equal((await call('GET', `/api/projects/${pid}/scripts/e001`)).status, 200);
    const e2 = await call('GET', `/api/projects/${pid}/scripts/e002`);
    assert.equal(e2.status, 500);
    assert.match(e2.data.error.message, /e002\.json/);
    // 大纲坏了
    const planText = await fsp.readFile(P.plan);
    await cut(P.plan);
    const pg = await call('GET', `/api/projects/${pid}`);
    assert.equal(pg.status, 200, JSON.stringify(pg.data));
    assert.deepEqual(pg.data.progress.broken, ['plan']);
    assert.equal((await call('GET', `/api/projects/${pid}/plan`)).status, 500);
    assert.equal((await call('GET', `/api/projects/${pid}/chapters`)).status, 200);
    assert.equal((await call('GET', `/api/projects/${pid}/bible`)).status, 200);
    assert.equal((await call('GET', `/api/projects/${pid}/scripts`)).status, 200);
    assert.equal((await call('GET', `/api/projects/${pid}/scripts/e001`)).status, 200);
    const shelf = (await call('GET', '/api/projects')).data.find((p) => p.id === pid);
    assert.ok(shelf && !shelf.broken && shelf.progress, '书架上照常');
    await fsp.writeFile(P.plan, planText);
    // 章节表坏了
    await cut(P.chapters);
    const pc = await call('GET', `/api/projects/${pid}`);
    assert.equal(pc.status, 200);
    assert.deepEqual(pc.data.progress.broken, ['chapters']);
    assert.equal((await call('GET', `/api/projects/${pid}/chapters`)).status, 500);
    assert.equal((await call('GET', `/api/projects/${pid}/plan`)).status, 200);
    assert.equal((await call('GET', `/api/projects/${pid}/scripts/e001`)).status, 200);
  });

  // ───── 17.9 第 3 条：演示模式读的卡 ─────
  test('GET cards：演示模式读的卡在引擎不是 mock 时算没读，多回 mockRead', async () => {
    const pid = await newBook();
    const ch = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
    // 卡带上现在的提示词版本：GET cards 和通读任务用同一个判断（read.mjs 的 cardStatus，版本对不上也算没读）
    const promptVersion = (await import('../../改编工作台/server/ai/prompts/card.mjs')).default.version;
    await store.saveCard(pid, { chapterId: ch[0].id, hash: ch[0].hash, promptVersion, engine: 'mock' });
    await store.saveCard(pid, { chapterId: ch[1].id, hash: ch[1].hash, promptVersion, engine: 'claude' });
    await store.saveCard(pid, { chapterId: ch[2].id, hash: ch[2].hash, promptVersion }); // 老卡，没记是谁读的
    let r = (await call('GET', `/api/projects/${pid}/cards`)).data;
    assert.equal(r.mockRead, 0);
    assert.ok(!r.missing.includes(ch[0].id));
    assert.equal(r.missing.length, ch.length - 3);
    try {
      // 不是假引擎（接上本机服务、交给真的 AI 时就是这样）：设置文件里换掉 engine
      await app.ctx.settings.set({ engine: 'claude' });
      r = (await call('GET', `/api/projects/${pid}/cards`)).data;
      assert.equal(r.mockRead, 1);
      assert.ok(r.missing.includes(ch[0].id));
      assert.ok(!r.missing.includes(ch[1].id));
      assert.ok(!r.missing.includes(ch[2].id));
      assert.equal(r.missing.length, ch.length - 2);
      assert.equal(r.cards.length, 3, '卡照样回');
    } finally {
      await app.ctx.settings.set({ engine: 'mock' });
    }
  });

  // ───── 任务信息里照回 progress.doneIds ─────
  test('任务信息里 progress.doneIds 照回', async () => {
    const pid = await newBook();
    let release;
    const gate = new Promise((r) => { release = r; });
    app.ctx.jobs.register('d1b-done', async (job, tools) => {
      tools.progress({ done: 1, total: 2, note: '写完一集', doneIds: ['e001'] });
      await gate;
      return { ok: true };
    });
    const add = await call('POST', `/api/projects/${pid}/jobs`, { type: 'd1b-done', params: {} });
    assert.equal(add.status, 200, JSON.stringify(add.data));
    let j;
    for (let i = 0; i < 50; i++) {
      j = (await call('GET', `/api/projects/${pid}/jobs`)).data.jobs.find((x) => x.id === add.data.id);
      if (j?.progress?.doneIds) break;
      await sleep(40);
    }
    release();
    assert.deepEqual(j?.progress?.doneIds, ['e001'], JSON.stringify(j?.progress));
  });
});

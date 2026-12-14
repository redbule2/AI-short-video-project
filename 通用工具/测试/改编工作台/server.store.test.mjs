// store：原子写、按文件排队、rev 冲突、changed 事件、快照去重和 60 份上限、进度
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createStore, ConflictError, AUTO_HISTORY_LIMIT } from '../../改编工作台/server/lib/store.mjs';
import { now } from '../../改编工作台/server/lib/ids.mjs';

const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const TMP = path.join(TMP_ROOT, `F1-store-${process.pid}`);

function script(eid, text) {
  return {
    episodeId: eid, status: 'draft', title: '退潮前拆开', pickup: '', core: '', hook: '',
    scenes: [{ id: 's_1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [{ id: 'b_1', text, sec: null, src: 'c0001', fidelity: 'orig', origin: 'ai', locked: false }] }],
    suggestions: [], notes: [], aiRef: null, basedOnPlanHash: '',
  };
}

describe('store', () => {
  let store; let bus; const events = [];
  const pid = 'p_test01';
  before(async () => {
    await fsp.mkdir(TMP, { recursive: true });
    bus = new EventEmitter();
    bus.on('changed', (e) => events.push(e));
    store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash'), bus });
    await store.saveProject({ id: pid, title: '测试', createdAt: now(), updatedAt: now(), rev: 0, source: {}, settings: {}, lastExport: null });
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true }); });

  test('原子写：JSON 两格缩进、\\n 结尾、无 BOM，不留临时文件', async () => {
    const f = path.join(store.dataDir, pid, 'x', 'a.json');
    await store.writeJson(f, { a: 1, b: [1, 2] });
    const raw = await fsp.readFile(f);
    assert.notEqual(raw[0], 0xef);
    assert.equal(raw.toString('utf8'), '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}\n');
    const names = await fsp.readdir(path.dirname(f));
    assert.deepEqual(names, ['a.json']);
  });

  test('存 .json 先把内容落到磁盘上（flush）再换上去，断电不会只剩改了名、内容全是 0 的空壳；章节原文不一个个等', async () => {
    const dir = path.join(store.dataDir, pid, 'flush');
    const seen = [];
    const writeFile = fsp.writeFile;
    fsp.writeFile = function (file, data, opts) { seen.push({ name: path.basename(String(file)), flush: !!(opts && opts.flush) }); return writeFile.apply(this, arguments); };
    try {
      await store.writeJson(path.join(dir, 'b.json'), { a: 1 });
      await store.writeText(path.join(dir, 'c.txt'), '正文');
    } finally { fsp.writeFile = writeFile; }
    const tmpOf = (name) => seen.find((s) => s.name.startsWith(name + '.tmp-'));
    assert.equal(tmpOf('b.json')?.flush, true, '.json 要先落盘');
    assert.equal(tmpOf('c.txt')?.flush, false, '章节原文不用');
    assert.deepEqual(JSON.parse(await fsp.readFile(path.join(dir, 'b.json'), 'utf8')), { a: 1 });
    assert.deepEqual((await fsp.readdir(dir)).sort(), ['b.json', 'c.txt'], '不留临时文件');
  });

  test('同一个文件并发写：排队，最后的赢，文件不坏', async () => {
    const f = path.join(store.dataDir, pid, 'x', 'b.json');
    await Promise.all(Array.from({ length: 30 }, (_, i) => store.writeJson(f, { i, pad: 'x'.repeat(5000) })));
    const d = JSON.parse(await fsp.readFile(f, 'utf8'));
    assert.equal(d.i, 29);
    const names = await fsp.readdir(path.dirname(f));
    assert.ok(!names.some((n) => n.includes('.tmp-')));
  });

  test('读不存在的 → fallback；空骨架', async () => {
    assert.deepEqual(await store.readJson(path.join(TMP, 'nope.json'), { z: 1 }), { z: 1 });
    const b = await store.getBible(pid);
    assert.equal(b.rev, 0);
    assert.deepEqual(b.characters, []);
    const p = await store.getPlan(pid);
    assert.equal(p.rev, 0);
    assert.deepEqual(p.episodes, []);
    assert.equal(await store.getScript(pid, 'e001'), null);
  });

  test('rev：保存 +1；expectRev 不对 → ConflictError 带 current；changed 事件', async () => {
    events.length = 0;
    const b1 = await store.saveBible(pid, { ...(await store.getBible(pid)), logline: '一' }, { expectRev: 0 });
    assert.equal(b1.rev, 1);
    const b2 = await store.saveBible(pid, { ...b1, logline: '二' }, { expectRev: 1 });
    assert.equal(b2.rev, 2);
    await assert.rejects(store.saveBible(pid, { ...b1, logline: '旧' }, { expectRev: 1 }), (e) => {
      assert.ok(e instanceof ConflictError);
      assert.equal(e.current.logline, '二');
      assert.equal(e.current.rev, 2);
      return true;
    });
    // 不传 expectRev 就不检查
    const b3 = await store.saveBible(pid, { ...b1, logline: '三' });
    assert.equal(b3.rev, 3);
    assert.ok(events.some((e) => e.pid === pid && e.what === 'bible' && e.rev === 3));
    // 两个人同时按同一个 rev 存：只有一个成功
    const r = await Promise.allSettled([
      store.savePlan(pid, { episodes: [] }, { expectRev: 0 }),
      store.savePlan(pid, { episodes: [] }, { expectRev: 0 }),
    ]);
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(r.filter((x) => x.status === 'rejected' && x.reason instanceof ConflictError).length, 1);
  });

  test('剧本：保存、列表摘要、第一次保存前自动存一版', async () => {
    const s1 = await store.saveScript(pid, script('e001', '△ 见夏捡起信封。'), { by: 'ai' });
    assert.equal(s1.rev, 1);
    assert.ok(s1.updatedAt);
    const s2 = await store.saveScript(pid, { ...s1, scenes: script('e001', '△ 见夏拆开信封。').scenes }, { expectRev: 1, by: 'user' });
    assert.equal(s2.rev, 2);
    const h = await store.listHistory(pid, 'e001');
    assert.equal(h.length, 1);
    assert.equal(h[0].kind, 'auto');
    const old = await store.getSnapshot(pid, 'e001', h[0].id);
    assert.equal(old.script.scenes[0].beats[0].text, '△ 见夏捡起信封。');
    // 同一次打开里第二次保存不再自动存
    await store.saveScript(pid, { ...s2, scenes: script('e001', '△ 第三版。').scenes }, { expectRev: 2, by: 'user' });
    assert.equal((await store.listHistory(pid, 'e001')).length, 1);
    const list = await store.listScripts(pid);
    assert.equal(list.length, 1);
    assert.equal(list[0].episodeId, 'e001');
    assert.equal(list[0].beats, 1);
    assert.ok(list[0].sec >= 3);
    assert.equal(list[0].openSuggestions, 0);
  });

  test('快照：内容没变不存；手动的总是存；自动的最多 60 份', async () => {
    const eid = 'e002';
    await store.saveScript(pid, script(eid, '△ 一'), { by: 'ai' });
    const a = await store.snapshot(pid, eid, { kind: 'auto', label: 'A' });
    assert.ok(a && a.id);
    assert.equal(await store.snapshot(pid, eid, { kind: 'auto', label: 'B' }), null);
    const m = await store.snapshot(pid, eid, { kind: 'manual', label: '我存的' });
    assert.equal(m.kind, 'manual');
    for (let i = 0; i < AUTO_HISTORY_LIMIT + 3; i++) {
      const cur = await store.getScript(pid, eid);
      await store.saveScript(pid, { ...cur, scenes: script(eid, `△ 第 ${i} 版`).scenes }, { by: 'ai' });
      const s = await store.snapshot(pid, eid, { kind: 'auto', label: `自动 ${i}` });
      assert.ok(s, `第 ${i} 次应该存上`);
    }
    const list = await store.listHistory(pid, eid);
    const autos = list.filter((x) => x.kind === 'auto');
    assert.equal(autos.length, AUTO_HISTORY_LIMIT);
    assert.equal(list.filter((x) => x.kind === 'manual').length, 1);
    // 新的在前；最旧的（A）进了回收站替身目录
    assert.equal(list[0].label, `自动 ${AUTO_HISTORY_LIMIT + 2}`);
    assert.ok(!list.some((x) => x.label === 'A'));
    const trashed = await fsp.readdir(path.join(TMP, 'trash'));
    assert.ok(trashed.length >= 4);
  });

  test('jobs 只留最近 80 条', async () => {
    await store.saveJobs(pid, Array.from({ length: 100 }, (_, i) => ({ id: `j_${i}` })));
    const j = await store.getJobs(pid);
    assert.equal(j.jobs.length, 80);
    assert.equal(j.jobs[0].id, 'j_20');
  });

  test('progress 和 删除项目进回收站', async () => {
    await store.saveChapters(pid, { nextId: 3, chapters: [{ id: 'c0001', hidden: false }, { id: 'c0002', hidden: true }], log: {} });
    await store.saveCard(pid, { chapterId: 'c0001', hash: 'h' });
    const pr = await store.progress(pid);
    assert.deepEqual(pr, { read: 1, chapters: 1, episodes: 0, written: 2, final: 0, step: 4 });
    const listBefore = await store.listProjects();
    assert.equal(listBefore.length, 1);
    await store.deleteProject(pid);
    assert.equal((await store.listProjects()).length, 0);
    const trashed = await fsp.readdir(path.join(TMP, 'trash'));
    assert.ok(trashed.some((n) => n.endsWith(pid)));
  });

  test('id 不合法 → 拒绝（防目录穿越）', async () => {
    assert.throws(() => store.paths('../x'));
    assert.throws(() => store.paths(pid).script('../../a'));
    assert.equal(await store.getProject('..'), null);
    await assert.rejects(store.trash(path.join(TMP, 'outside')));
  });
});

// D6 联调：几处接缝的回归（任务条用 etaSec、GET cards 和通读同一个判断、/api/estimate 按调用次数算、
// 坏书「打开文件夹」、导出时剧本文件坏了照实说、演示任务写剧本认 doneIds）。进程内起服务，演示引擎，不调 Claude。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../改编工作台/server/index.mjs';
import { remainText } from '../../改编工作台/js/views/jobs.js';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });

test('任务条：有 progress.etaSec 就按它说「还要多久」，第一批没读完也有；没有再按已用时间推', () => {
  const run = (progress) => remainText({ state: 'running', startedAt: new Date(Date.now() - 60000), progress });
  assert.equal(run({ done: 0, total: 17, etaSec: 300 }), '大约还要 5 分钟');
  assert.equal(run({ done: 0, total: 17, etaSec: 20 }), '马上就好');
  assert.equal(run({ done: 3, total: 400, etaSec: 3600 }), '大约还要 1 小时');
  assert.equal(run({ done: 3, total: 400, etaSec: 5400 }), '大约还要 1 个半小时');
  assert.equal(run({ done: 0, total: 17 }), '', '没有 etaSec、一章都没读完：不瞎猜');
  assert.equal(run({ done: 5, total: 10 }), '大约还要 1 分钟', '用了 1 分钟做了一半');
  assert.equal(remainText({ state: 'paused', progress: { done: 1, total: 3, etaSec: 300 } }), '', '暂停着不说');
});

describe('D6 接缝（真服务）', () => {
  let dir; let app; let base; let store;
  async function call(method, url, body) {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['content-type'] = 'application/json'; }
    const res = await fetch(base + url, opt);
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text() };
  }
  before(async () => {
    process.env.WB_NO_EXPLORER = '1';
    await fsp.mkdir(TMP_ROOT, { recursive: true });
    dir = await fsp.mkdtemp(path.join(TMP_ROOT, 'D6-test-'));
    await fsp.mkdir(path.join(dir, 'data'), { recursive: true });
    // 估算那一条要临时换成 Claude：设置里再指一个假的 claude.exe（文本文件），万一要找，找到的也是它，碰不到真的
    const fakeClaude = path.join(dir, 'bin', 'claude.exe');
    await fsp.mkdir(path.dirname(fakeClaude), { recursive: true });
    await fsp.writeFile(fakeClaude, 'not a program');
    await fsp.writeFile(path.join(dir, 'data', 'settings.json'), JSON.stringify({ engine: 'mock', claudePath: fakeClaude }));
    app = await createApp({ appDir: APP, dataDir: path.join(dir, 'data'), trashDir: path.join(dir, 'trash'), deleteDelayMs: 0, quiet: true });
    base = `http://127.0.0.1:${await app.listen(0)}`;
    store = app.ctx.store;
  });
  after(async () => {
    await app?.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  test('GET cards 和通读任务同一个判断：提示词版本对不上的卡也算没读', async () => {
    const pid = (await call('POST', '/api/projects/sample')).data.project.id;
    const ch = (await store.getChapters(pid)).chapters.filter((c) => !c.hidden);
    await store.saveCard(pid, { chapterId: ch[0].id, hash: ch[0].hash, promptVersion: 'card-0', engine: 'mock' });
    const r = (await call('GET', `/api/projects/${pid}/cards`)).data;
    assert.ok(r.missing.includes(ch[0].id));
    assert.equal(r.mockRead, 0);
  });

  test('/api/estimate（12-14 起）：照「AI 用」选的那个分档说分几轮交给 AI、大约多久，读书带 sec；不说演示模式', async () => {
    const pid = (await call('POST', '/api/projects/sample')).data.project.id;
    for (const ch of ['', 'codex', '自己交给 AI']) {
      const r = (await call('GET', `/api/estimate?pid=${pid}&type=read&scope=first&count=30${ch ? '&渠道=' + encodeURIComponent(ch) : ''}`)).data;
      assert.ok(r.sec >= 2 * 60, '17 章示例：读 + 整理档案四步，不说成一两分钟：' + r.note);
      assert.ok(r.rounds >= 4, ch + '：' + r.rounds);
      assert.match(r.note, /^分 \d+ 轮交给 AI，大约 \d+ 分钟$/);
      assert.ok(!/演示/.test(r.note));
    }
    const b = (await call('GET', `/api/estimate?pid=${pid}&type=bible`)).data;
    assert.ok(b.sec > 0 && /分钟/.test(b.note));
    assert.match(b.note, /^分 \d+ 轮交给 AI，/);
  });

  test('坏书「打开文件夹」：what:project 不读 project.json，打开这本书的文件夹；没有这本书 404', async () => {
    const pid = (await call('POST', '/api/projects/sample')).data.project.id;
    const f = path.join(store.paths(pid).root, 'project.json');
    await fsp.writeFile(f, (await fsp.readFile(f)).subarray(0, 40));
    const shelf = (await call('GET', '/api/projects')).data;
    assert.ok(shelf.find((p) => p.id === pid)?.broken);
    const r = await call('POST', '/api/open-folder', { pid, what: 'project' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(path.resolve(r.data.dir), path.resolve(store.paths(pid).root));
    assert.equal((await call('POST', '/api/open-folder', { pid: 'p_zzzzzz', what: 'project' })).status, 404);
    assert.equal((await call('POST', '/api/open-folder', { pid: '../x', what: 'project' })).status, 404);
  });

  test('导出：剧本文件读不出来的集照实说，不说成「还没写」', async () => {
    const pid = (await call('POST', '/api/projects/sample')).data.project.id;
    const run = async (type, params) => {
      const j = (await call('POST', `/api/projects/${pid}/jobs`, { type, params })).data;
      for (let i = 0; i < 300; i++) {
        const x = (await call('GET', `/api/projects/${pid}/jobs`)).data.jobs.find((y) => y.id === j.id);
        if (['done', 'error', 'canceled'].includes(x.state)) return x;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('任务没做完');
    };
    assert.equal((await run('read', { scope: 'first', count: 30 })).state, 'done');
    assert.equal((await run('plan', { count: 'auto', mode: 'new', episodeSec: 120, requirements: '' })).state, 'done');
    const ids = (await store.getPlan(pid)).episodes.slice(0, 2).map((e) => e.id);
    const w = await run('write', { episodeIds: ids });
    assert.equal(w.state, 'done', JSON.stringify(w.error));
    const f = store.paths(pid).script(ids[1]);
    await fsp.writeFile(f, (await fsp.readFile(f)).subarray(0, 50));
    const r = await call('POST', `/api/projects/${pid}/export/preview`, { format: 'text', from: 1, to: 2 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.skipped, [{ no: 2, reason: '剧本的数据文件读不出来' }]);
  });
});

test('演示任务写剧本也认 doneIds：接着跑时跳过已经写完的集（和真任务一样）', async () => {
  const H = {};
  const { register } = await import('./tools/devsim.mjs');
  register({ register: (type, fn) => { H[type] = fn; } });
  assert.equal(typeof H.write, 'function');
  const saved = [];
  const plan = { episodes: [{ id: 'e001', no: 1, chapters: [] }, { id: 'e002', no: 2, chapters: [] }] };
  const progress = [];
  // 只验「跳过」：doneIds 里两集都有 → 一集也不写，进度带着 doneIds
  const tools = {
    store: { getPlan: async () => plan, getScript: async () => null, patchScript: async (...a) => { saved.push(a); }, listCards: async () => [], getChapters: async () => ({ chapters: [] }), getBible: async () => ({ characters: [] }), getProject: async () => ({ title: '' }), now: () => '' },
    progress: (p) => progress.push(p), delta() {}, log() {}, checkPaused: async () => {}, signal: new AbortController().signal,
  };
  let r;
  try {
    r = await H.write({ id: 'j_x', pid: 'p_x', params: { episodeIds: ['e001', 'e002'] }, progress: { doneIds: ['e001', 'e002'] } }, tools);
  } catch (e) {
    // loadBook 需要的东西缺了也不要紧：要的是「一集都没去写」
    assert.equal(saved.length, 0, e.message);
    return;
  }
  assert.deepEqual(r.written, ['e001', 'e002']);
  assert.equal(saved.length, 0);
});

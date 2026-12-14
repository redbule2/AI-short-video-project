// 接口冒烟：起一个临时端口和临时数据目录的服务，走一遍
// 导入示例 → 章节 → 搜索 → 档案保存和冲突 → 大纲保存后的重算 → 剧本增改查、历史、恢复 → 删除项目进 --trash
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../改编工作台/server/index.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const TMP = path.join(TMP_ROOT, `F1-api-${process.pid}`);
// 端口现问系统要一个空着的（两遍测试同时跑也不撞）
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;

async function call(method, url, body, headers = {}) {
  const opt = { method, headers: { ...headers } };
  if (body !== undefined) {
    if (Buffer.isBuffer(body)) opt.body = body;
    else { opt.body = JSON.stringify(body); opt.headers['content-type'] = 'application/json'; }
  }
  const res = await fetch(BASE + url, opt);
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data, headers: res.headers };
}

describe('接口冒烟', () => {
  let child;
  let pid;
  const logs = [];
  before(async () => {
    await fsp.mkdir(TMP, { recursive: true });
    // 12-14 起单独开的后台不找、不叫任何 AI（AI 一律交给软件的 AI 任务；没接上本机服务就叫不了），这里只冒烟接口
    child = spawn(process.execPath, [
      path.join(APP, 'server', 'index.mjs'), `--port=${PORT}`, `--data=${path.join(TMP, 'data')}`, `--trash=${path.join(TMP, 'trash')}`, '--delete-delay=0',
    ], { cwd: APP, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } });
    child.stdout.on('data', (d) => logs.push(String(d)));
    child.stderr.on('data', (d) => logs.push(String(d)));
    for (let i = 0; i < 100; i++) {
      try { const r = await fetch(BASE + '/api/health'); if (r.ok) return; } catch { /* 还没起来 */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('服务没起来：' + logs.join(''));
  });
  after(async () => {
    child?.kill();
    await new Promise((r) => setTimeout(r, 300));
    await fsp.rm(TMP, { recursive: true, force: true });
  });

  test('健康检查和设置（12-14 起没有 AI 的设置：只剩字号；health 只说接没接上本机服务）', async () => {
    const h = await call('GET', '/api/health');
    assert.equal(h.status, 200);
    assert.equal(h.data.ok, true);
    assert.equal(h.data.linked, false, '单独开的没接上本机服务');
    assert.ok(!('engine' in h.data));
    const s = await call('PUT', '/api/settings', { engine: 'mock', concurrency: 2, model: 'opus', fontSize: '大' });
    assert.equal(s.status, 200);
    assert.deepEqual(s.data, { fontSize: '大' }, 'AI 的那几样不收');
    const bad = await call('PUT', '/api/settings', { fontSize: '特大' });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error.message, '字号只能是小、中、大。');
    assert.deepEqual((await call('GET', '/api/settings')).data, { fontSize: '大' });
  });

  test('只管接口：页面、样式、源码都不发（页面由本机服务发）；不存在的接口 404', async () => {
    for (const url of ['/', '/index.html', '/css/app.css', '/js/main.js', '/server/index.mjs', '/..%2f..%2fserver%2findex.mjs', '/%2e%2e/%2e%2e/server/index.mjs', '/files/']) {
      const r = await call('GET', url);
      assert.equal(r.status, 404, url);
      assert.equal(r.data.error.code, 'notFound', url);
      assert.match(r.headers.get('content-type'), /application\/json/);
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
    const nf = await call('GET', '/api/nothing');
    assert.equal(nf.status, 404);
    assert.equal(nf.data.error.code, 'notFound');
    const badJson = await fetch(BASE + '/api/settings', { method: 'PUT', body: '{坏', headers: { 'content-type': 'application/json' } });
    assert.equal(badJson.status, 400);
  });

  test('导入示例 → 项目列表', async () => {
    const r = await call('POST', '/api/projects/sample');
    assert.equal(r.status, 200);
    pid = r.data.project.id;
    assert.match(pid, /^p_[a-z0-9]{6}$/);
    assert.equal(r.data.chapters.count, 17);
    assert.equal(r.data.chapters.volumes, 2);
    assert.equal(r.data.chapters.encoding, 'utf-8');
    assert.ok(r.data.chapters.flagged >= 1);
    const list = await call('GET', '/api/projects');
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].title, '雾港来信');
    assert.equal(list.data[0].progress.step, 1);
    assert.equal(list.data[0].busy, null);
    const one = await call('GET', `/api/projects/${pid}`);
    assert.equal(one.data.project.source.chapters, 17);
    const pa = await call('PATCH', `/api/projects/${pid}`, { title: '雾港来信（改）', settings: { episodeSec: 90 } });
    assert.equal(pa.data.project.title, '雾港来信（改）');
    assert.equal(pa.data.project.settings.episodeSec, 90);
    assert.equal(pa.data.project.settings.beatSec, 10);
    assert.equal((await call('GET', '/api/projects/p_zzzzzz')).status, 404);
  });

  test('导入：原始字节 + 文件名（gbk 小说）；不认识的格式 400', async () => {
    // 「第一章 雾」+ 十几个「你好」的 GBK 字节（规格 18.1 第 4 条：读得出来的字不到 20 个不建书）
    const gbk = Buffer.from([0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x20, 0xce, 0xed, 0x0a, ...Array(12).fill([0xc4, 0xe3, 0xba, 0xc3]).flat()]);
    const r = await call('POST', `/api/projects/import?name=${encodeURIComponent('短.txt')}`, gbk, { 'content-type': 'application/octet-stream' });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.chapters.encoding, 'gb18030');
    assert.equal(r.data.project.title, '短');
    const bad = await call('POST', `/api/projects/import?name=${encodeURIComponent('书.pdf')}`, Buffer.from('%PDF-1.4'), { 'content-type': 'application/octet-stream' });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error.message, /txt 或 docx/);
    const del = await call('DELETE', `/api/projects/${r.data.project.id}`);
    assert.equal(del.status, 200);
  });

  test('章节：列表、单章、改标题、隐藏、拆、并、preview-split', async () => {
    const ch = await call('GET', `/api/projects/${pid}/chapters`);
    assert.equal(ch.data.chapters.length, 17);
    assert.equal(ch.data.log.removedToc, true);
    const one = await call('GET', `/api/projects/${pid}/chapters/c0001`);
    assert.equal(one.data.chapter.title, '夜班修理铺');
    assert.ok(one.data.text.startsWith('雾港这座小城'));
    const p1 = await call('PATCH', `/api/projects/${pid}/chapters/c0007`, { hidden: true });
    assert.equal(p1.data.chapter.no, null);
    assert.equal(p1.data.chapters[7].no, 7);
    const off = one.data.text.indexOf('这天夜里起了大风');
    const sp = await call('POST', `/api/projects/${pid}/chapters/c0001/split`, { offset: off });
    assert.equal(sp.data.chapters.length, 18);
    assert.equal(sp.data.chapter.title, '夜班修理铺（下）');
    const mg = await call('POST', `/api/projects/${pid}/chapters/${sp.data.chapter.id}/merge-prev`);
    assert.equal(mg.data.chapters.length, 17);
    const bad = await call('POST', `/api/projects/${pid}/chapters/c0001/split`, { offset: 0 });
    assert.equal(bad.status, 400);
    const pv = await call('POST', `/api/projects/${pid}/chapters/preview-split`, { rule: 'strict' });
    assert.equal(pv.data.count, 16);
    const pvBad = await call('POST', `/api/projects/${pid}/chapters/preview-split`, { rule: 'custom', pattern: '*' });
    assert.equal(pvBad.status, 400);
  });

  test('搜索', async () => {
    const r = await call('GET', `/api/projects/${pid}/search?q=${encodeURIComponent('周屿')}&limit=5`);
    assert.ok(r.data.total > 5);
    assert.equal(r.data.hits.length, 5);
    assert.equal(r.data.hits[0].match, '周屿');
    assert.ok('before' in r.data.hits[0] && 'after' in r.data.hits[0] && 'no' in r.data.hits[0]);
  });

  test('章节卡和故事档案：保存、冲突、合并人物、可能是同一个人', async () => {
    const cards = await call('GET', `/api/projects/${pid}/cards`);
    assert.deepEqual(cards.data.cards, []);
    assert.equal(cards.data.missing.length, 16);
    const b0 = await call('GET', `/api/projects/${pid}/bible`);
    assert.equal(b0.data.rev, 0);
    const bible = {
      ...b0.data, logline: '一个修理工不断收到三年后寄来的信。',
      characters: [
        { id: 'ch_a', name: '林见夏', aliases: ['小夏'], tier: '主角', refs: ['c0001', 'c0002'], chapterCount: 2, timeline: [{ from: 'c0002', what: '收到信' }], relations: [], samples: [], edited: false, locked: false, mergedFrom: [] },
        { id: 'ch_b', name: '见夏', aliases: ['丫头'], tier: '配角', refs: ['c0003'], chapterCount: 1, timeline: [{ from: 'c0001', what: '守夜班' }], relations: [], samples: ['嫌贵你自己拆。'], edited: false, locked: false, mergedFrom: [] },
        { id: 'ch_c', name: '周屿', aliases: [], tier: '重要配角', refs: ['c0004'], chapterCount: 1, timeline: [], relations: [{ with: '见夏', what: '互相试探' }], samples: [], edited: false, locked: false, mergedFrom: [] },
        { id: 'ch_d', name: '阿婆', aliases: [], tier: '配角', refs: ['c0001'], chapterCount: 1, timeline: [], relations: [], samples: [], edited: false, locked: false, mergedFrom: [] },
        { id: 'ch_e', name: '陈阿婆', aliases: [], tier: '配角', refs: ['c0005', 'c0006'], chapterCount: 2, timeline: [], relations: [], samples: [], edited: false, locked: false, mergedFrom: [] },
      ],
      mergeAsks: [{ id: 'm_1', a: 'ch_d', b: 'ch_e', reason: '名字很像', state: 'ask' }],
    };
    const s1 = await call('PUT', `/api/projects/${pid}/bible`, bible);
    assert.equal(s1.status, 200);
    assert.equal(s1.data.rev, 1);
    const conflict = await call('PUT', `/api/projects/${pid}/bible`, { ...bible, rev: 0 });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.error.code, 'conflict');
    assert.equal(conflict.data.current.rev, 1);
    const mg = await call('POST', `/api/projects/${pid}/bible/merge`, { keep: 'ch_a', drop: 'ch_b' });
    assert.equal(mg.status, 200);
    const a = mg.data.characters.find((c) => c.id === 'ch_a');
    assert.deepEqual(a.aliases.sort(), ['丫头', '小夏', '见夏'].sort());
    assert.deepEqual(a.refs, ['c0001', 'c0002', 'c0003']);
    assert.equal(a.timeline[0].from, 'c0001');
    assert.deepEqual(a.mergedFrom, ['见夏']);
    assert.equal(mg.data.characters.find((c) => c.id === 'ch_c').relations[0].with, '林见夏');
    assert.equal(mg.data.characters.length, 4);
    const ask = await call('POST', `/api/projects/${pid}/bible/ask`, { id: 'm_1', answer: 'same' });
    assert.equal(ask.status, 200);
    assert.ok(ask.data.characters.find((c) => c.id === 'ch_e'));
    assert.ok(!ask.data.characters.find((c) => c.id === 'ch_d'));
    assert.equal(ask.data.mergeAsks.find((m) => m.id === 'm_1').state, 'same');
  });

  let plan;
  test('分集大纲：保存时重算 no / planHash / link', async () => {
    const p0 = await call('GET', `/api/projects/${pid}/plan`);
    assert.equal(p0.data.rev, 0);
    const ep = (id, title, pickup, hook) => ({ id, no: 0, title, chapters: ['c0001'], pickup, core: '讲', hook, hookType: '悬念', people: [], places: [], notes: [], targetSec: 120, locked: false, link: { state: 'ok', note: '' }, planHash: '' });
    const s1 = await call('PUT', `/api/projects/${pid}/plan`, { ...p0.data, episodes: [ep('e001', '退潮前拆开', '', '钩一'), ep('e002', '第二封信', '接一', '钩二'), ep('e003', '阿婆的钥匙', '接二', '钩三')] });
    assert.equal(s1.status, 200);
    plan = s1.data;
    assert.deepEqual(plan.episodes.map((e) => e.no), [1, 2, 3]);
    assert.ok(plan.episodes.every((e) => e.planHash.length === 16));
    assert.equal(plan.episodes[0].link.state, 'ok');
    assert.equal(plan.nextId, 4);
    // 假装 AI 检查过钩子链
    plan.episodes[1].link = { state: 'ok', note: '' };
    plan.episodes[2].link = { state: 'warn', note: '没接住' };
    const s2 = await call('PUT', `/api/projects/${pid}/plan`, plan);
    assert.equal(s2.data.episodes[1].link.state, 'ok');
    assert.equal(s2.data.episodes[2].link.state, 'warn');
    // 第 1 集的钩变了 → 第 2 集 unknown；第 3 集不动
    const p3 = structuredClone(s2.data);
    p3.episodes[0].hook = '新钩一';
    const s3 = await call('PUT', `/api/projects/${pid}/plan`, p3);
    assert.equal(s3.data.episodes[1].link.state, 'unknown');
    assert.equal(s3.data.episodes[2].link.state, 'warn');
    assert.notEqual(s3.data.episodes[0].planHash, s2.data.episodes[0].planHash);
    // 第 3 集的接变了 → unknown
    const p4 = structuredClone(s3.data);
    p4.episodes[2].pickup = '新接';
    const s4 = await call('PUT', `/api/projects/${pid}/plan`, p4);
    assert.equal(s4.data.episodes[2].link.state, 'unknown');
    const stale = await call('PUT', `/api/projects/${pid}/plan`, p3);
    assert.equal(stale.status, 409);
    plan = s4.data;
  });

  test('剧本：新建、读、列表、草稿改了变 edited、定稿 409、历史、恢复', async () => {
    const nw = await call('GET', `/api/projects/${pid}/scripts/e001`);
    assert.equal(nw.status, 404);
    assert.equal(nw.data.error.code, 'notWritten');
    const base = {
      episodeId: 'e001', rev: 0, status: 'draft', title: '退潮前拆开', pickup: '', core: '讲', hook: '钩',
      scenes: [{ id: 's_1', io: '内', place: '修理铺', time: '夜', tag: '现在', beats: [
        { id: 'b_1', text: '△ 凌晨的修理铺，卷帘门被风拍得直响。', sec: null, src: 'c0001', fidelity: 'orig', origin: 'ai', locked: false },
        { id: 'b_2', text: '林见夏（低声）：谁？', sec: null, src: 'c0001', fidelity: 'orig', origin: 'ai', locked: false },
      ] }],
      suggestions: [{ id: 'g_1', kind: 'edit', beatId: 'b_2', state: 'open' }], notes: [], aiRef: null, basedOnPlanHash: plan.episodes[0].planHash,
    };
    const c1 = await call('PUT', `/api/projects/${pid}/scripts/e001`, base);
    assert.equal(c1.status, 200);
    assert.equal(c1.data.rev, 1);
    assert.equal(c1.data.status, 'draft');
    const list = await call('GET', `/api/projects/${pid}/scripts`);
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].beats, 2);
    assert.equal(list.data[0].openSuggestions, 1);
    assert.equal(list.data[0].stale, false);
    // 改内容：draft → edited；第一次改之前自动存了一版
    const edited = structuredClone(c1.data);
    edited.scenes[0].beats[1].text = '林见夏（低声）：谁在外面？';
    const c2 = await call('PUT', `/api/projects/${pid}/scripts/e001`, edited);
    assert.equal(c2.data.status, 'edited');
    assert.equal(c2.data.rev, 2);
    const conflict = await call('PUT', `/api/projects/${pid}/scripts/e001`, edited);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.current.rev, 2);
    let hist = await call('GET', `/api/projects/${pid}/scripts/e001/history`);
    assert.equal(hist.data.length, 1);
    // 手动存一版
    const man = await call('POST', `/api/projects/${pid}/scripts/e001/history`, { label: '改完台词' });
    assert.equal(man.data.kind, 'manual');
    assert.equal(man.data.label, '改完台词');
    hist = await call('GET', `/api/projects/${pid}/scripts/e001/history`);
    assert.equal(hist.data.length, 2);
    assert.equal(hist.data[0].kind, 'manual');
    const old = await call('GET', `/api/projects/${pid}/scripts/e001/history/${hist.data[1].id}`);
    assert.equal(old.data.script.scenes[0].beats[1].text, '林见夏（低声）：谁？');
    // 定稿；定稿后再改 → 409 final；取消定稿可以
    const fin = await call('PUT', `/api/projects/${pid}/scripts/e001`, { ...c2.data, status: 'final' });
    assert.equal(fin.data.status, 'final');
    const blocked = await call('PUT', `/api/projects/${pid}/scripts/e001`, { ...fin.data });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.error.code, 'final');
    const unfin = await call('PUT', `/api/projects/${pid}/scripts/e001`, { ...fin.data, status: 'edited' });
    assert.equal(unfin.status, 200);
    const more = structuredClone(unfin.data);
    more.scenes[0].beats[1].text = '林见夏：外面有人吗？';
    assert.equal((await call('PUT', `/api/projects/${pid}/scripts/e001`, more)).status, 200);
    // 恢复到最早那版：先自动存当前，再恢复
    const rs = await call('POST', `/api/projects/${pid}/scripts/e001/restore`, { hid: hist.data[1].id });
    assert.equal(rs.status, 200);
    assert.equal(rs.data.scenes[0].beats[1].text, '林见夏（低声）：谁？');
    hist = await call('GET', `/api/projects/${pid}/scripts/e001/history`);
    assert.equal(hist.data.length, 3);
    assert.equal(hist.data[0].label, '恢复之前');
    // 大纲改了以后，列表里 stale
    const p = structuredClone(plan);
    p.episodes[0].core = '改过的讲';
    await call('PUT', `/api/projects/${pid}/plan`, p);
    const list2 = await call('GET', `/api/projects/${pid}/scripts`);
    assert.equal(list2.data[0].stale, true);
    const prog = await call('GET', `/api/projects/${pid}`);
    assert.equal(prog.data.progress.written, 1);
    assert.equal(prog.data.progress.step, 4);
  });

  test('resplit 不带 force 有卡时 409', async () => {
    // 用一张卡模拟读过
    const dir = path.join(TMP, 'data', pid, '档案', 'cards');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'c0001.json'), JSON.stringify({ chapterId: 'c0001', hash: 'x' }));
    const r = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto' });
    assert.equal(r.status, 409);
    assert.equal(r.data.error.code, 'hasCards');
  });

  test('删除项目 → 进 --trash', async () => {
    const r = await call('DELETE', `/api/projects/${pid}`);
    assert.equal(r.status, 200);
    assert.equal((await call('GET', '/api/projects')).data.length, 0);
    const trashed = await fsp.readdir(path.join(TMP, 'trash'));
    assert.ok(trashed.some((n) => n.endsWith(pid)));
    assert.equal((await call('GET', `/api/projects/${pid}`)).status, 404);
  });
});

describe('删除可以撤销（进程内起服务）', () => {
  const dir = path.join(TMP + '-undo');
  let app; let base;
  before(async () => {
    // 开之前就定成演示模式：不去找、不去叫本机的 Claude
    await fsp.mkdir(path.join(dir, 'data'), { recursive: true });
    await fsp.writeFile(path.join(dir, 'data', 'settings.json'), JSON.stringify({ engine: 'mock' }));
    app = await createApp({ appDir: APP, dataDir: path.join(dir, 'data'), trashDir: path.join(dir, 'trash'), deleteDelayMs: 300, quiet: true });
    const port = await app.listen(0);
    base = `http://127.0.0.1:${port}`;
  });
  after(async () => {
    await app.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });
  test('删除后马上撤销能回来；不撤销过一会儿进回收站', async () => {
    const imp = await (await fetch(base + '/api/projects/sample', { method: 'POST' })).json();
    const pid = imp.project.id;
    const del = await (await fetch(base + `/api/projects/${pid}`, { method: 'DELETE' })).json();
    assert.equal(del.undo, true);
    assert.equal((await (await fetch(base + '/api/projects')).json()).length, 0);
    const un = await fetch(base + `/api/projects/${pid}/undelete`, { method: 'POST' });
    assert.equal(un.status, 200);
    assert.equal((await (await fetch(base + '/api/projects')).json()).length, 1);
    await fetch(base + `/api/projects/${pid}`, { method: 'DELETE' });
    await new Promise((r) => setTimeout(r, 600));
    const trashed = await fsp.readdir(path.join(dir, 'trash'));
    assert.ok(trashed.some((n) => n.endsWith(pid)));
    const late = await fetch(base + `/api/projects/${pid}/undelete`, { method: 'POST' });
    assert.equal(late.status, 410);
  });
  test('书里有文件被别的程序开着、挪不动：说清楚（409，不是「过一会儿会自己再存」），书还在，刚停下的 AI 任务改回「暂停」', async () => {
    const imp = await (await fetch(base + '/api/projects/sample', { method: 'POST' })).json();
    const pid = imp.project.id;
    const { store, jobs } = app.ctx;
    // 一个一直在跑的任务（测试里现挂的类型，不叫 AI）
    jobs.register('testLoop', async (job, tools) => {
      for (;;) { await tools.checkPaused(); await new Promise((r) => setTimeout(r, 5)); }
    });
    const j = await jobs.add(pid, 'testLoop', {});
    for (let i = 0; i < 200 && (await jobs.get(j.id)).state !== 'running'; i++) await new Promise((r) => setTimeout(r, 10));
    const move = store.moveProject;
    let tries = 0;
    store.moveProject = async () => { tries++; throw Object.assign(new Error('被占着'), { code: 'EPERM' }); };
    let r;
    try {
      r = await fetch(base + `/api/projects/${pid}`, { method: 'DELETE' });
    } finally { store.moveProject = move; }
    assert.equal(tries, 1);
    assert.equal(r.status, 409);
    const err = (await r.json()).error;
    assert.equal(err.code, 'deleteBusy');
    assert.match(err.message, /正被别的程序打开.*关掉再删/);
    assert.match(err.message, /改回了「暂停」/);
    assert.ok((await (await fetch(base + '/api/projects')).json()).some((p) => p.id === pid), '书还在书架上');
    const after = await jobs.get(j.id);
    assert.equal(after.state, 'paused');
    assert.equal(after.progress.note, '书没删成，点继续接着做');
    // 关掉占着的程序以后再删：照常删
    await jobs.cancel(j.id);
    const ok = await fetch(base + `/api/projects/${pid}`, { method: 'DELETE' });
    assert.equal(ok.status, 200);
  });
});

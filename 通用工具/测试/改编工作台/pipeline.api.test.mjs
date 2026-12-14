// 送进流水线的两个接口（12-14，对接规格第 4 节）：POST /api/projects/:pid/pipeline/plan、/pipeline/send。
// 起一个假的本机服务（Node 自带 http，8880–8899 里挑空着的端口，只答 /api/pf-intake，查 X-Antou: 1），
// 核对后台发过去的每个字段（规格 3.1），再照规格 3.4 的样子回话，核对后台回给页面的样子；
// 还有 noService（没接上 / 连不上）、oldService、本机服务别的 4xx、nothing、sendBusy、「上次送到哪」没记上、第 5 步。
// 后台在本进程里起（端口让系统随机分），书放在系统临时目录下（<临时>/项目/.改编），测完删掉。示例内容都是自编的（演示书 雾港来信）。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createApp } from '../../改编工作台/server/index.mjs';

const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests');
fs.mkdirSync(TMP_ROOT, { recursive: true });

const sha = (s) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
const mk = (i, text) => ({ id: 'b_p' + i, text, sec: null, src: null, fidelity: 'orig', origin: 'user', locked: false });

// ---------- 假的本机服务 ----------
const hits = [];
let reply = null;        // (body) => { status, json | text }；不设就照「全是新建」回
let hold = null;         // 设成一个 Promise：回话之前先等它（测「同时只送一回」）
function defaultReply(b) {
  return {
    status: 200,
    json: {
      项目: b.项目, 有项目: false, 建了项目: !b.试 && !!b.新建,
      段: b.段.map((s) => ({ 段: s.段, 集: s.集, 做: '新建', 自己的: false, 为什么: '流水线里还没有' })),
      人物: b.人物.map((p) => p.名),
    },
  };
}
async function listenFake() {
  for (let port = 8880; port <= 8899; port++) {
    const srv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = JSON.parse(raw); } catch { /* 留着 null */ }
        hits.push({ method: req.method, url: req.url, host: req.headers.host, antou: req.headers['x-antou'], type: req.headers['content-type'], body });
        if (req.headers['x-antou'] !== '1') { res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }); res.end('缺少 X-Antou'); return; }
        if (req.url !== '/api/pf-intake' || req.method !== 'POST') { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('没有这个接口'); return; }
        if (hold) await hold;
        const r = (reply || defaultReply)(body);
        if (r.json) { res.writeHead(r.status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(r.json)); return; }
        res.writeHead(r.status, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(r.text);
      });
    });
    const up = await new Promise((resolve) => {
      srv.once('error', () => resolve(false));
      srv.listen(port, '127.0.0.1', () => resolve(true));
    });
    if (up) return { srv, port };
  }
  throw new Error('8880–8899 的端口都占着，起不了假的本机服务');
}

// 连不上的本机服务：占着 8880–8899 里一个端口，谁连上来都马上掐掉（不回话）。
// 端口一直自己占着：别的测试同时在这一段里挑端口，不会挑到它（先试一下再放开的办法，放开的那一瞬间会被别的测试占走，请求就串到人家那里去了）
async function listenDead() {
  for (let port = 8880; port <= 8899; port++) {
    const srv = http.createServer();
    srv.on('connection', (s) => s.destroy());
    const up = await new Promise((resolve) => { srv.once('error', () => resolve(false)); srv.listen(port, '127.0.0.1', () => resolve(true)); });
    if (up) return { srv, port };
  }
  throw new Error('8880–8899 没有空着的端口');
}

// ---------- 后台 ----------
async function startApp(tmp, service) {
  const dataDir = path.join(tmp, '项目', '.改编');
  await fsp.mkdir(dataDir, { recursive: true });
  const app = await createApp({ dataDir, trashDir: path.join(tmp, 'trash'), quiet: true, deleteDelayMs: 0, service });
  const base = `http://127.0.0.1:${await app.listen(0)}`;
  const call = async (method, url, body) => {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['content-type'] = 'application/json'; }
    const res = await fetch(base + url, opt);
    return { status: res.status, data: await res.json() };
  };
  return { app, call };
}
function ok(r) {
  assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.data).slice(0, 400)}`);
  return r.data;
}

// 演示书 + 五集大纲：1、2 写好了，3 没写，4 是空稿（只有空条和备注），5 写好了
async function newBook(call) {
  const id = ok(await call('POST', '/api/projects/sample')).project.id;
  const { chapters } = ok(await call('GET', `/api/projects/${id}/chapters`));
  const real = chapters.filter((c) => !c.hidden);
  const p0 = ok(await call('GET', `/api/projects/${id}/plan`));
  const titles = ['退潮前拆开', '你认识的人｜上', '阿婆的钥匙', '潮位表', '灯塔'];
  const eps = titles.map((title, i) => ({
    id: `e00${i + 1}`, no: i + 1, title, chapters: [real[i].id], pickup: '', core: `第 ${i + 1} 集讲的事`, hook: '钩子？', hookType: '悬念',
    people: i === 0 ? ['陈阿婆'] : [], places: [], notes: [], targetSec: 120, locked: false, link: { state: 'ok', note: '' }, planHash: '',
  }));
  ok(await call('PUT', `/api/projects/${id}/plan`, { ...p0, episodes: eps }));
  const bible = ok(await call('GET', `/api/projects/${id}/bible`));
  ok(await call('PUT', `/api/projects/${id}/bible`, { ...bible, characters: [
    { id: 'ch1', name: '林见夏', aliases: ['见夏'], identity: '修理铺的夜班修理工', look: '短发' },
    { id: 'ch2', name: '周屿', aliases: [], identity: '', look: '高个子' },
    { id: 'ch3', name: '陈阿婆', aliases: [], identity: '隔壁的老人家', look: '' },
    { id: 'ch4', name: '没出场的人', aliases: [], identity: '不该送', look: '' },
  ] }));
  const script = (ep, beats) => ({ episodeId: ep.id, rev: 0, status: 'edited', title: ep.title, pickup: '', core: ep.core, hook: ep.hook,
    scenes: [{ id: 's_' + ep.id, io: '内', place: '修理铺', time: '夜', tag: '', beats }], suggestions: [], notes: [] });
  ok(await call('PUT', `/api/projects/${id}/scripts/e001`, script(eps[0], [mk(1, '△ 卷帘门响了。\n林见夏（低声）：谁？\n// 备注不送'), mk(2, '周屿OS：她还没发现。')])));
  ok(await call('PUT', `/api/projects/${id}/scripts/e002`, script(eps[1], [mk(3, '△ 灯塔亮了。')])));
  ok(await call('PUT', `/api/projects/${id}/scripts/e004`, script(eps[3], [mk(4, '   '), mk(5, '// 只有备注')])));
  ok(await call('PUT', `/api/projects/${id}/scripts/e005`, script(eps[4], [mk(6, '见夏：“走吧。”')])));
  return id;
}

const TEXT1 = '【第1场　修理铺　夜　内】\n\n卷帘门响了。\n林见夏（低声）：“谁？”\n\n周屿（内心）：“她还没发现。”\n';

describe('送进流水线：接上了本机服务', () => {
  let tmp;
  let fake;
  let it;
  let store;
  const since = () => { const n = hits.length; return () => hits.slice(n); };

  before(async () => {
    fake = await listenFake();
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'pipe-api-'));
    it = await startApp(tmp, { port: fake.port, root: tmp });
    store = it.app.ctx.store;
  });
  after(async () => {
    await it?.app.close();
    if (fake) await new Promise((r) => fake.srv.close(r));
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true });
  });

  test('plan：没给 project、也没送过 → 空的样子，不问本机服务', async () => {
    const pid = await newBook(it.call);
    const got = since();
    const r = ok(await it.call('POST', `/api/projects/${pid}/pipeline/plan`, {}));
    assert.deepEqual(r, { linked: null, linkedAt: null, project: null, exists: false, rows: [], counts: { new: 0, update: 0, same: 0, keep: 0, unwritten: 0 }, people: [] });
    assert.equal(got().length, 0);
  });

  test('plan：发过去的请求体照规格 3.1（试、不带文本）；回话照规格 4.1（每集一行，没写的、空稿照样有一行）', async () => {
    const pid = await newBook(it.call);
    reply = (b) => ({ status: 200, json: { 项目: '雾港', 有项目: true, 建了项目: false, 人物: ['周屿'],
      段: b.段.map((s, i) => ({ 段: s.段, 集: s.集, 做: ['新建', '更新', '不动'][i], 自己的: i > 0, 为什么: ['流水线里还没有', '送过，后来剧本改了', '这一段已经出过片'][i] })) } });
    const got = since();
    let r;
    try { r = ok(await it.call('POST', `/api/projects/${pid}/pipeline/plan`, { project: ' 雾港 ' })); } finally { reply = null; }
    const h = got();
    assert.equal(h.length, 1);
    assert.equal(h[0].method, 'POST');
    assert.equal(h[0].url, '/api/pf-intake');
    assert.equal(h[0].antou, '1');
    assert.equal(h[0].host, `127.0.0.1:${fake.port}`);
    assert.match(h[0].type, /^application\/json/);
    const b = h[0].body;
    assert.deepEqual(Object.keys(b).sort(), ['人物', '新建', '来自', '段', '试', '项目'].sort());
    assert.equal(b.项目, '雾港');
    assert.equal(b.新建, false);
    assert.equal(b.试, true);
    assert.deepEqual(b.来自, { 改编: pid, 书: '雾港来信' });
    assert.deepEqual(b.人物, [
      { 名: '林见夏', 描写: '修理铺的夜班修理工（也叫见夏）' },
      { 名: '周屿', 描写: '高个子' },
      { 名: '陈阿婆', 描写: '隔壁的老人家' },
    ], '这回送的集里有的人（第 5 集「见夏」是别名；第 1 集大纲里的陈阿婆）；没出场的不送');
    assert.equal(b.段.length, 3);
    for (const s of b.段) assert.deepEqual(Object.keys(s).sort(), ['名', '指纹', '段', '集'].sort(), '试的时候不带文本');
    assert.deepEqual(b.段.map((s) => [s.段, s.集, s.名]), [['1-1', 1, '退潮前拆开'], ['2-1', 2, '你认识的人·上'], ['5-1', 5, '灯塔']]);
    assert.equal(b.段[0].指纹, sha(TEXT1));
    for (const s of b.段) assert.match(s.指纹, /^[0-9a-f]{64}$/);

    assert.equal(r.linked, null);
    assert.equal(r.linkedAt, null);
    assert.equal(r.project, '雾港');
    assert.equal(r.exists, true);
    assert.equal(r.from, 1);
    assert.equal(r.to, 5, '没给 to：到大纲的最后一集');
    assert.deepEqual(r.rows, [
      { no: 1, id: 'e001', title: '退潮前拆开', seg: '1-1', act: 'new', mine: false, why: '流水线里还没有' },
      { no: 2, id: 'e002', title: '你认识的人｜上', seg: '2-1', act: 'update', mine: true, why: '送过，后来剧本改了' },
      { no: 3, id: 'e003', title: '阿婆的钥匙', seg: '3-1', act: 'unwritten', mine: false, why: '剧本还没写' },
      { no: 4, id: 'e004', title: '潮位表', seg: '4-1', act: 'unwritten', mine: false, why: '剧本是空的' },
      { no: 5, id: 'e005', title: '灯塔', seg: '5-1', act: 'keep', mine: true, why: '这一段已经出过片' },
    ]);
    assert.deepEqual(r.counts, { new: 1, update: 1, same: 0, keep: 1, unwritten: 2 });
    assert.deepEqual(r.people, ['周屿']);
  });

  test('plan：from / to 照导出的认法（反了的对调）；剧本的数据文件读不出来 → 「剧本的数据文件读不出来」', async () => {
    const pid = await newBook(it.call);
    fs.writeFileSync(path.join(store.paths(pid).scriptsDir, 'e002.json'), '{坏了');
    const got = since();
    const r = ok(await it.call('POST', `/api/projects/${pid}/pipeline/plan`, { project: '雾港', from: 3, to: 1 }));
    assert.equal(r.from, 1);
    assert.equal(r.to, 3);
    assert.deepEqual(r.rows.map((x) => [x.no, x.act, x.why]), [[1, 'new', '流水线里还没有'], [2, 'unwritten', '剧本的数据文件读不出来'], [3, 'unwritten', '剧本还没写']]);
    assert.deepEqual(got()[0].body.段.map((s) => s.段), ['1-1']);
  });

  test('plan：范围里一集写好的都没有 → 照样 200，rows 全是 unwritten，不问本机服务', async () => {
    const pid = await newBook(it.call);
    const got = since();
    const r = ok(await it.call('POST', `/api/projects/${pid}/pipeline/plan`, { project: '雾港', from: 3, to: 4 }));
    assert.deepEqual(r.rows.map((x) => x.act), ['unwritten', 'unwritten']);
    assert.deepEqual(r.counts, { new: 0, update: 0, same: 0, keep: 0, unwritten: 2 });
    assert.equal(r.project, '雾港');
    assert.equal(r.exists, null, '没问本机服务，不知道项目在不在');
    assert.equal(got().length, 0);
  });

  test('send：带文本、新建、不带试；成了记 pipeline（第 5 步跟着亮）；之后 plan 不带 project 就用记着的', async () => {
    const pid = await newBook(it.call);
    assert.equal(ok(await it.call('GET', `/api/projects/${pid}`)).progress.step, 4);
    reply = (b) => ({ status: 200, json: { 项目: '雾港来信', 有项目: false, 建了项目: true, 人物: ['林见夏', '陈阿婆'],
      段: b.段.map((s, i) => ({ 段: s.段, 集: s.集, 做: i === 2 ? '一样' : '新建', 自己的: i === 2, 为什么: i === 2 ? '送过了，没变' : '流水线里还没有' })) } });
    const got = since();
    let r;
    try { r = ok(await it.call('POST', `/api/projects/${pid}/pipeline/send`, { project: '雾港来信', create: true, from: 1, to: 5 })); } finally { reply = null; }
    const b = got()[0].body;
    assert.equal(b.试, undefined, '真送：不带试');
    assert.equal(b.新建, true);
    assert.equal(b.项目, '雾港来信');
    assert.deepEqual(b.来自, { 改编: pid, 书: '雾港来信' });
    assert.equal(b.人物.length, 3);
    assert.deepEqual(b.段.map((s) => Object.keys(s).sort()), Array(3).fill(['名', '指纹', '文本', '段', '集'].sort()));
    assert.equal(b.段[0].文本, TEXT1);
    assert.equal(b.段[2].文本, '【第1场　修理铺　夜　内】\n\n见夏：“走吧。”\n');
    for (const s of b.段) assert.equal(s.指纹, sha(s.文本), '指纹 = 文本的 SHA-256');

    assert.equal(r.project, '雾港来信');
    assert.equal(r.exists, true);
    assert.deepEqual(r.rows.map((x) => x.act), ['new', 'new', 'unwritten', 'unwritten', 'same']);
    assert.deepEqual(r.counts, { new: 2, update: 0, same: 1, keep: 0, unwritten: 2 });
    assert.deepEqual(r.done, { made: 2, updated: 0, people: ['林见夏', '陈阿婆'], createdProject: true });
    assert.deepEqual(r.warnings, []);
    assert.equal(r.pipeline.project, '雾港来信');
    assert.equal(r.pipeline.made, 2);
    assert.equal(r.pipeline.updated, 0);
    assert.match(r.pipeline.at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    assert.equal(r.linked, '雾港来信');
    assert.equal(r.linkedAt, r.pipeline.at);

    const proj = ok(await it.call('GET', `/api/projects/${pid}`));
    assert.deepEqual(proj.project.pipeline, r.pipeline, 'project.json 里记着');
    assert.equal(proj.progress.step, 5, '送过流水线也算导出过');
    // 改书名（PATCH 整份存）不丢 pipeline
    const patched = ok(await it.call('PATCH', `/api/projects/${pid}`, { title: '雾港来信' }));
    assert.deepEqual(patched.project.pipeline, r.pipeline);

    const got2 = since();
    const p = ok(await it.call('POST', `/api/projects/${pid}/pipeline/plan`, {}));
    assert.equal(p.linked, '雾港来信');
    assert.equal(p.linkedAt, r.pipeline.at);
    assert.equal(p.project, '雾港来信');
    assert.equal(got2()[0].body.项目, '雾港来信', '没给 project：问的是记着的那个');
  });

  test('send：project 没给 → 400 noProject；范围里没有写好的集 → 400 nothing，不问本机服务', async () => {
    const pid = await newBook(it.call);
    const got = since();
    let r = await it.call('POST', `/api/projects/${pid}/pipeline/send`, { project: '  ' });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'noProject');
    r = await it.call('POST', `/api/projects/${pid}/pipeline/send`, { project: '雾港', from: 3, to: 4 });
    assert.equal(r.status, 400);
    assert.equal(r.data.error.code, 'nothing');
    assert.equal(r.data.error.message, '这几集都还没写剧本，没有能送的。');
    assert.equal(got().length, 0);
    r = await it.call('POST', '/api/projects/p_zzzzzz/pipeline/send', { project: '雾港' });
    assert.equal(r.status, 404);
  });

  test('send：同一本书上一回还在送时再点 → 409 sendBusy；送完了能再送；别的书不受影响', async () => {
    const pid = await newBook(it.call);
    const other = await newBook(it.call);
    let open;
    hold = new Promise((r) => { open = r; });
    const n0 = hits.length;
    let first;
    try {
      first = it.call('POST', `/api/projects/${pid}/pipeline/send`, { project: '雾港' });
      for (let i = 0; i < 200 && hits.length === n0; i++) await new Promise((r) => setTimeout(r, 10));
      const again = await it.call('POST', `/api/projects/${pid}/pipeline/send`, { project: '雾港' });
      assert.equal(again.status, 409);
      assert.equal(again.data.error.code, 'sendBusy');
      assert.equal(again.data.error.message, '上一回还在送，等它送完。');
      const otherP = it.call('POST', `/api/projects/${other}/pipeline/send`, { project: '雾港' });
      open();
      assert.equal((await first).status, 200);
      assert.equal((await otherP).status, 200, '别的书照送');
    } finally { hold = null; open(); }
    assert.equal((await it.call('POST', `/api/projects/${pid}/pipeline/send`, { project: '雾港' })).status, 200);
  });

  test('send：送好了、只是「上次送到哪」没记上 → 照样 200，warnings 带一句，pipeline 还是上回的', async () => {
    const pid = await newBook(it.call);
    const first = ok(await it.call('POST', `/api/projects/${pid}/pipeline/send`, { project: '雾港' }));
    const real = store.saveProject;
    store.saveProject = async () => { throw Object.assign(new Error('占着'), { code: 'EBUSY' }); };
    let r;
    try { r = ok(await it.call('POST', `/api/projects/${pid}/pipeline/send`, { project: '别的项目' })); } finally { store.saveProject = real; }
    assert.deepEqual(r.warnings, ['送好了，『上次送到哪』这次没记上。']);
    assert.deepEqual(r.pipeline, first.pipeline);
    assert.equal(r.linked, '雾港');
    assert.equal(r.project, '别的项目', '这回送到的照实说');
    assert.equal(r.done.made, 3);
    assert.deepEqual(ok(await it.call('GET', `/api/projects/${pid}`)).project.pipeline, first.pipeline);
  });

  test('本机服务是旧的（404「没有这个接口」）→ 409 oldService；别的 4xx 照它的状态码和话回（code pipeline）', async () => {
    const pid = await newBook(it.call);
    const cases = [
      [{ status: 404, text: '没有这个接口' }, 409, 'oldService', '本机服务是旧版，还不会收剧本。关掉软件再开一次；还是不行，就重启一下电脑。'],
      [{ status: 404, text: '没有这个项目' }, 404, 'pipeline', '没有这个项目'],
      [{ status: 409, text: '这个项目的流水线读不出来，没敢动' }, 409, 'pipeline', '这个项目的流水线读不出来，没敢动'],
      [{ status: 400, text: '项目名不能有 \\ / : * ? " < > |' }, 400, 'pipeline', '项目名不能有 \\ / : * ? " < > |'],
      [{ status: 413, text: '一回送的太多了' }, 413, 'pipeline', '一回送的太多了'],
    ];
    for (const [ans, status, code, message] of cases) {
      reply = () => ans;
      try {
        for (const what of ['plan', 'send']) {
          const r = await it.call('POST', `/api/projects/${pid}/pipeline/${what}`, { project: '雾港' });
          assert.equal(r.status, status, `${what} ${ans.text}`);
          assert.equal(r.data.error.code, code);
          assert.equal(r.data.error.message, message);
        }
      } finally { reply = null; }
    }
    assert.equal(ok(await it.call('GET', `/api/projects/${pid}`)).project.pipeline, undefined, '没成：不记');
  });

  test('导出：format pipeline 回 400 badFormat（「给流水线（纯段落）」删了）', async () => {
    const pid = await newBook(it.call);
    for (const url of [`/api/projects/${pid}/export`, `/api/projects/${pid}/export/preview`]) {
      const r = await it.call('POST', url, { format: 'pipeline' });
      assert.equal(r.status, 400, url);
      assert.equal(r.data.error.code, 'badFormat');
      assert.equal(r.data.error.message, '导出样式只能选审稿 Word 或纯文本。刷新页面再试。');
    }
  });
});

describe('送进流水线：没接上 / 连不上本机服务', () => {
  let tmp;
  before(async () => { tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'pipe-nosvc-')); });
  after(async () => { if (tmp) await fsp.rm(tmp, { recursive: true, force: true }); });

  test('没接上软件（单开的后台）→ 503 noService「这一份小说改编没接上软件……」', async () => {
    const it = await startApp(path.join(tmp, 'a'), null);
    try {
      const pid = await newBook(it.call);
      for (const [what, body] of [['plan', {}], ['plan', { project: '雾港' }], ['send', { project: '雾港' }]]) {
        const r = await it.call('POST', `/api/projects/${pid}/pipeline/${what}`, body);
        assert.equal(r.status, 503, what);
        assert.equal(r.data.error.code, 'noService');
        assert.equal(r.data.error.message, '这一份小说改编没接上软件，送不了流水线。');
      }
    } finally { await it.app.close(); }
  });

  test('本机服务没开着（连不上）→ 503 noService「连不上本机服务，过一会儿再试。」，不记 pipeline', async () => {
    const dir = path.join(tmp, 'b');
    const dead = await listenDead();
    const it = await startApp(dir, { port: dead.port, root: dir });
    try {
      const pid = await newBook(it.call);
      for (const what of ['plan', 'send']) {
        const r = await it.call('POST', `/api/projects/${pid}/pipeline/${what}`, { project: '雾港' });
        assert.equal(r.status, 503, what);
        assert.equal(r.data.error.code, 'noService');
        assert.equal(r.data.error.message, '连不上本机服务，过一会儿再试。');
      }
      assert.equal(ok(await it.call('GET', `/api/projects/${pid}`)).project.pipeline, undefined);
    } finally { await it.app.close(); await new Promise((r) => dead.srv.close(r)); }
  });
});

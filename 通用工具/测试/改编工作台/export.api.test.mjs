// 导出接口：两种样式（审稿 Word、纯文本；「给流水线」12-14 删了，format pipeline 回 400）各导一遍，从导出文件夹里读回来核对；只导定稿的；跳过没写的集；同名覆盖时旧文件一批进 --trash；
// 后台不再发导出的文件（/files/… 没了）；同时只导一份；写盘的错；打开文件夹（WB_NO_EXPLORER=1 不真打开；导出的文件不在了不建空文件夹）；预览；lastExport 回写。
// 12-14：打开文件夹交给本机服务的 ?reveal（最后一组用一个假的本机服务核对请求）；审稿版预览是排好的块；读 Word、自查是异步的。
// 服务在本进程里起（端口让系统随机分），数据目录在系统临时目录下，测完删掉。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../../改编工作台/server/index.mjs';
import { checkDocx } from '../../改编工作台/server/export/docx-write.mjs';
import { readDocx } from '../../改编工作台/server/lib/docx-read.mjs';

process.env.WB_NO_EXPLORER = '1';
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });

let app;
let base;
let tmp;
let pid;

async function call(method, url, body) {
  const opt = { method, headers: {} };
  if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['content-type'] = 'application/json'; }
  const res = await fetch(base + url, opt);
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}

function ok(r) {
  assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
  return r.data;
}

// 导好的文件就在导出文件夹里（页面不下载，后台也不发文件）
const readOut = (r, name) => fs.readFileSync(path.join(r.dir, name));

const mk = (i, text, extra = {}) => ({ id: 'b_t' + i, text, sec: null, src: null, fidelity: 'orig', origin: 'user', locked: false, ...extra });

describe('导出接口', () => {
  before(async () => {
    await fsp.mkdir(TMP_ROOT, { recursive: true });
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'X1-api-'));
    // 开之前就定成演示模式：不去找、不去叫本机的 Claude
    await fsp.mkdir(path.join(tmp, 'data'), { recursive: true });
    await fsp.writeFile(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ engine: 'mock' }));
    app = await createApp({ dataDir: path.join(tmp, 'data'), trashDir: path.join(tmp, 'trash'), quiet: true, deleteDelayMs: 0 });
    const port = await app.listen(0);
    base = `http://127.0.0.1:${port}`;
    const imp = ok(await call('POST', '/api/projects/sample'));
    pid = imp.project.id;
    ok(await call('PATCH', `/api/projects/${pid}`, { title: '雾港来信 & <试>' }));
    const { chapters } = ok(await call('GET', `/api/projects/${pid}/chapters`));
    const real = chapters.filter((c) => !c.hidden);
    const p0 = ok(await call('GET', `/api/projects/${pid}/plan`));
    const eps = ['退潮前拆开', '你认识的人｜上', '阿婆的钥匙', '潮位表'].map((title, i) => ({
      id: `e00${i + 1}`, no: i + 1, title, chapters: [real[i * 2].id, real[i * 2 + 1].id], pickup: i ? `接第 ${i} 集` : '', core: `第 ${i + 1} 集讲的事`,
      hook: `第 ${i + 1} 集的钩子？`, hookType: '悬念', people: ['林见夏', '周屿'], places: [], notes: [], targetSec: 120, locked: false, link: { state: 'ok', note: '' }, planHash: '',
    }));
    ok(await call('PUT', `/api/projects/${pid}/plan`, { ...p0, decided: ['开头直接从信开始。'], episodes: eps }));
    const s1 = { episodeId: 'e001', rev: 0, status: 'edited', title: '退潮前拆开', pickup: '', core: '第 1 集讲的事', hook: '第 1 集的钩子？',
      scenes: [{ id: 's_t1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [
        mk(1, '△ 卷帘门响了。A&B <c> "d" \'e\' 😀\n林见夏（低声）：谁？\n// 这是备注不导出', { src: real[0].id }),
        mk(2, '周屿OS：她还没发现。\n旁白：三年前。', { fidelity: 'new' }),
      ] }, { id: 's_t2', io: '外', place: '码头', time: '晨', tag: '', beats: [mk(3, '△ 钢缆断了。\n音效：哐')] }],
      suggestions: [], notes: [] };
    const s2 = { ...s1, episodeId: 'e002', title: '你认识的人｜上', scenes: [{ id: 's_t3', io: '内', place: '灯塔', time: '晨', tag: '', beats: [mk(4, '△ 没有台词的一集。')] }] };
    const saved1 = ok(await call('PUT', `/api/projects/${pid}/scripts/e001`, s1));
    ok(await call('PUT', `/api/projects/${pid}/scripts/e001`, { ...saved1, status: 'final' }));
    ok(await call('PUT', `/api/projects/${pid}/scripts/e002`, s2));
  });

  after(async () => {
    await app?.close();
    if (tmp) await fsp.rm(tmp, { recursive: true, force: true });
  });

  test('审稿 Word：导出、从导出文件夹读回核对、lastExport 回写', async () => {
    const r = ok(await call('POST', `/api/projects/${pid}/export`, { format: 'review', from: 1, to: 4, withSec: true, withSrc: true }));
    assert.equal(r.count, 2);
    assert.deepEqual(r.skipped, [{ no: 3, reason: '还没写' }, { no: 4, reason: '还没写' }]);
    assert.equal(r.files.length, 1);
    assert.equal(r.files[0].name, '雾港来信 & 试_第1-2集_审稿.docx');
    assert.deepEqual(Object.keys(r.files[0]), ['name'], '回话里只有文件名，没有取文件的地址');
    const buf = readOut(r, r.files[0].name);
    const c = await checkDocx(buf);
    assert.equal(c.ok, true, c.errors.join('\n'));
    assert.deepEqual(c.bookmarks.sort(), ['ep1', 'ep2']);
    const all = (await readDocx(buf)).paragraphs.map((x) => x.text);
    assert.ok(all.includes('卷帘门响了。A&B <c> "d" \'e\' 😀'));
    assert.ok(all.includes('周屿（内心）：她还没发现。'));
    assert.ok(!all.join('\n').includes('这是备注'));
    assert.ok(all.includes('《雾港来信 & <试>》'));
    const proj = ok(await call('GET', `/api/projects/${pid}`));
    assert.equal(proj.project.lastExport.format, 'review');
    assert.deepEqual(proj.project.lastExport.files, [r.files[0].name]);
    assert.equal(proj.progress.step, 5);
  });

  test('同名再导一次：旧文件先进回收站', async () => {
    const before = fs.existsSync(path.join(tmp, 'trash')) ? fs.readdirSync(path.join(tmp, 'trash')) : [];
    ok(await call('POST', `/api/projects/${pid}/export`, { format: 'review', from: 1, to: 2 }));
    const afterList = fs.readdirSync(path.join(tmp, 'trash'));
    const added = afterList.filter((n) => !before.includes(n));
    assert.equal(added.length, 1);
    assert.match(added[0], /雾港来信 & 试_第1-2集_审稿\.docx$/);
  });

  test('「给流水线」那种导出删了（12-14，由「送进流水线」顶替）：format pipeline → 400 badFormat，什么都不写', async () => {
    const before = fs.existsSync(path.join(tmp, 'data', pid, '导出')) ? fs.readdirSync(path.join(tmp, 'data', pid, '导出')) : [];
    for (const url of [`/api/projects/${pid}/export`, `/api/projects/${pid}/export/preview`]) {
      const r = await call('POST', url, { format: 'pipeline' });
      assert.equal(r.status, 400, url);
      assert.equal(r.data.error.code, 'badFormat');
      assert.equal(r.data.error.message, '导出样式只能选审稿 Word 或纯文本。刷新页面再试。');
    }
    const afterList = fs.existsSync(path.join(tmp, 'data', pid, '导出')) ? fs.readdirSync(path.join(tmp, 'data', pid, '导出')) : [];
    assert.deepEqual(afterList, before);
  });

  test('纯文本 + 只导定稿的', async () => {
    const r = ok(await call('POST', `/api/projects/${pid}/export`, { format: 'text', onlyFinal: true, from: 1, to: 2, withSec: false, withSrc: true }));
    assert.equal(r.count, 1);
    assert.deepEqual(r.skipped, [{ no: 2, reason: '还没定稿' }]);
    assert.equal(r.files[0].name, '雾港来信 & 试_第1集.txt');
    const t = readOut(r, r.files[0].name).toString('utf8');
    assert.ok(t.startsWith('第1集｜退潮前拆开\n'));
    assert.ok(t.includes('〔新编〕'));
    assert.ok(!t.includes('秒〕'));
    assert.ok(!t.includes('这是备注'));
  });

  test('一集都导不了 → 400 + 人话', async () => {
    let r = await call('POST', `/api/projects/${pid}/export`, { format: 'review', from: 3, to: 4 });
    assert.equal(r.status, 400);
    assert.match(r.data.error.message, /还没写剧本/);
    r = await call('POST', `/api/projects/${pid}/export`, { format: 'review', from: 2, to: 2, onlyFinal: true });
    assert.equal(r.status, 400);
    assert.match(r.data.error.message, /定稿/);
    r = await call('POST', `/api/projects/${pid}/export`, { format: 'pdf' });
    assert.equal(r.status, 400);
  });

  test('预览：审稿版给排好的块（字原样、不带颜色，页面照皮肤画），纯文本给 text；空范围不报错', async () => {
    let r = ok(await call('POST', `/api/projects/${pid}/export/preview`, { format: 'review', from: 1, to: 4 }));
    assert.equal(r.html, undefined, '不再给 HTML');
    assert.ok(Array.isArray(r.blocks) && r.blocks.length, '有块');
    assert.deepEqual(r.blocks[0], { t: 'cover', kicker: '剧本 · 待审稿', title: '《雾港来信 & <试>》', range: r.blocks[0].range, sub: r.blocks[0].sub });
    assert.deepEqual(r.blocks.filter((b) => b.t === 'episode').map((b) => b.no), ['第 1 集', '第 2 集']);
    const lines = r.blocks.filter((b) => b.t === 'beats').flatMap((b) => b.scenes.flatMap((sc) => sc.rows.flatMap((x) => x.lines)));
    assert.ok(lines.some((l) => l.kind === 'action' && l.text === '卷帘门响了。A&B <c> "d" \'e\' 😀'), '字原样，不转义');
    assert.ok(lines.some((l) => l.kind === 'line' && l.who === '林见夏' && l.hint === '（低声）' && l.say === '：谁？' && l.lead === true));
    assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(|var\(--/i.test(JSON.stringify(r.blocks)), '块里不带颜色');
    assert.equal(r.count, 2);
    r = ok(await call('POST', `/api/projects/${pid}/export/preview`, { format: 'text' }));
    assert.match(r.text, /^第1集｜退潮前拆开\n/);
    r = ok(await call('POST', `/api/projects/${pid}/export/preview`, { format: 'text', from: 3, to: 4 }));
    assert.equal(r.empty, true);
    assert.deepEqual(r.blocks, []);
    assert.equal(r.count, 0);
    assert.ok(r.message);
  });

  test('后台不再发导出的文件：/files/… 一律 404「没有这个接口」', async () => {
    const name = encodeURIComponent('雾港来信 & 试_第1集.txt');
    for (const url of [`/files/${pid}/${name}`, `/files/${pid}/..%2Fproject.json`, '/files/p_zzzzzz/x.txt', '/files/']) {
      const r = await call('GET', url);
      assert.equal(r.status, 404, url);
      assert.equal(r.data.error.message, '没有这个接口。', url);
    }
  });

  test('打开文件夹（不真打开）', async () => {
    const r = ok(await call('POST', '/api/open-folder', { pid }));
    assert.equal(r.opened, false);
    assert.ok(r.dir.endsWith('导出'));
    const bad = await call('POST', '/api/open-folder', { pid: 'p_zzzzzz' });
    assert.equal(bad.status, 404);
  });
});

// 规格 20.11 第 1 条：同时只导一份、旧文件一批送、一批里有一个挪不走、写盘的错、「上次导出」没记上、打开文件夹
describe('导出：这一轮补的（规格 20.11 第 1 条）', () => {
  let app2;
  let base2;
  let tmp2;
  let store;
  const call2 = async (method, url, body) => {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['content-type'] = 'application/json'; }
    const res = await fetch(base2 + url, opt);
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  const exp = (pid, format = 'review') => call2('POST', `/api/projects/${pid}/export`, { format });
  const trashCount = () => (fs.existsSync(path.join(tmp2, 'trash')) ? fs.readdirSync(path.join(tmp2, 'trash')).length : 0);

  // 一本新书：示例小说 + 两集大纲 + 两集剧本
  async function newBook() {
    const id = ok(await call2('POST', '/api/projects/sample')).project.id;
    const { chapters } = ok(await call2('GET', `/api/projects/${id}/chapters`));
    const real = chapters.filter((c) => !c.hidden);
    const p0 = ok(await call2('GET', `/api/projects/${id}/plan`));
    const eps = [1, 2].map((no) => ({
      id: `e00${no}`, no, title: `第${no}集`, chapters: [real[no - 1].id], pickup: '', core: '讲的事', hook: '钩子？', hookType: '悬念',
      people: [], places: [], notes: [], targetSec: 120, locked: false, link: { state: 'ok', note: '' }, planHash: '',
    }));
    ok(await call2('PUT', `/api/projects/${id}/plan`, { ...p0, episodes: eps }));
    for (const ep of eps) {
      ok(await call2('PUT', `/api/projects/${id}/scripts/${ep.id}`, { episodeId: ep.id, rev: 0, status: 'edited', title: ep.title, pickup: '', core: '讲的事', hook: '钩子？',
        scenes: [{ id: 's1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [mk(ep.no, '△ 卷帘门响了。\n林见夏：谁？')] }], suggestions: [], notes: [] }));
    }
    return id;
  }

  before(async () => {
    tmp2 = await fsp.mkdtemp(path.join(TMP_ROOT, 'X1-more-'));
    await fsp.mkdir(path.join(tmp2, 'data'), { recursive: true });
    await fsp.writeFile(path.join(tmp2, 'data', 'settings.json'), JSON.stringify({ engine: 'mock' }));
    app2 = await createApp({ dataDir: path.join(tmp2, 'data'), trashDir: path.join(tmp2, 'trash'), quiet: true, deleteDelayMs: 0 });
    base2 = `http://127.0.0.1:${await app2.listen(0)}`;
    store = app2.ctx.store;
  });

  after(async () => {
    await app2?.close();
    if (tmp2) await fsp.rm(tmp2, { recursive: true, force: true });
  });

  test('同一本书上一回还在导时再点 → 409 exportBusy，不另起一份；做完了就能再导', async () => {
    const pid2 = await newBook();
    const real = store.writeBuffer;
    let open;
    const gate = new Promise((r) => { open = r; });
    let entered;
    const inside = new Promise((r) => { entered = r; });
    store.writeBuffer = async (...a) => { entered(); await gate; return real(...a); };
    try {
      const first = exp(pid2);
      await inside;
      const again = await exp(pid2);
      assert.equal(again.status, 409);
      assert.equal(again.data.error.code, 'exportBusy');
      assert.equal(again.data.error.message, '上一回导出还在做，等它做完再点。');
      open();
      assert.equal((await first).status, 200);
    } finally { store.writeBuffer = real; open(); }
    assert.equal((await exp(pid2)).status, 200);
  });

  test('再导一次：旧文件交给回收站走 trashMany（一批一回，不一个一个送）', async () => {
    const pid2 = await newBook();
    const r1 = ok(await exp(pid2, 'review'));
    assert.equal(r1.files.length, 1);
    const calls = [];
    let singles = 0;
    const realMany = store.trashMany;
    const realOne = store.trash;
    store.trashMany = async (list) => { calls.push(list.length); return realMany(list); };
    store.trash = async (p) => { singles++; return realOne(p); };
    const before = trashCount();
    try {
      ok(await exp(pid2, 'review'));
    } finally { store.trashMany = realMany; store.trash = realOne; }
    assert.deepEqual(calls, [1], '旧文件一回送走');
    assert.equal(singles, 0);
    assert.equal(trashCount() - before, 1);
  });

  test('旧文件挪不走：照实说那一个挪不走（409 fileOpen），它原样在', async () => {
    const pid2 = await newBook();
    const r1 = ok(await exp(pid2, 'review'));
    const stuckName = r1.files[0].name;
    const stuckAbs = path.join(r1.dir, stuckName);
    const old = fs.readFileSync(stuckAbs);
    const realMany = store.trashMany;
    store.trashMany = async (list) => {
      const rest = list.filter((p) => path.resolve(p) !== path.resolve(stuckAbs));
      const r = rest.length ? await realMany(rest) : { sent: [], failed: [] };
      return { sent: r.sent, failed: [...r.failed, { path: stuckAbs, why: '回收站关掉了' }] };
    };
    const before = trashCount();
    let r2;
    try { r2 = await exp(pid2, 'review'); } finally { store.trashMany = realMany; }
    assert.equal(r2.status, 409, JSON.stringify(r2.data));
    assert.equal(r2.data.error.code, 'fileOpen');
    assert.equal(r2.data.error.message, `旧的「${path.basename(stuckName)}」挪不走。先手动把它改个名或挪到别处，再点一次导出。`);
    assert.deepEqual(fs.readFileSync(stuckAbs), old, '挪不走的那个原样在');
    assert.equal(trashCount() - before, 0, '没送走别的');
  });

  test('写盘的错说导出自己的话：磁盘满 / 新文件写不进去 / 旧的那个写不进去 / 导出文件夹建不了', async () => {
    const pid2 = await newBook();
    const realBuf = store.writeBuffer;
    const realMany = store.trashMany;
    try {
      store.writeBuffer = async () => { throw Object.assign(new Error('满了'), { code: 'ENOSPC' }); };
      let r = await exp(pid2);
      assert.equal(r.status, 500);
      assert.equal(r.data.error.code, 'diskFull');
      assert.equal(r.data.error.message, '磁盘满了，腾出点地方再点一次导出。');
      store.writeBuffer = async () => { throw Object.assign(new Error('拦了'), { code: 'EPERM' }); };
      r = await exp(pid2);
      assert.equal(r.status, 500);
      assert.equal(r.data.error.code, 'cantWrite');
      assert.match(r.data.error.message, /^「.+_审稿\.docx」写不进导出文件夹（可能被安全软件拦了），这次没导完。关掉拦截再点一次导出。$/);
      assert.doesNotMatch(r.data.error.message, /字还在/);
      // 旧的那个说是送走了、其实还在（又被 WPS 建了回来），写不进去 → 说它正开着
      store.writeBuffer = realBuf;
      ok(await exp(pid2));
      store.trashMany = async (list) => ({ sent: list, failed: [] });
      store.writeBuffer = async () => { throw Object.assign(new Error('占着'), { code: 'EBUSY' }); };
      r = await exp(pid2);
      assert.equal(r.status, 409);
      assert.equal(r.data.error.code, 'fileOpen');
      assert.match(r.data.error.message, /^「.+_审稿\.docx」正开着（在 WPS \/ Word 里）。先把它关掉，再点一次导出。$/);
    } finally { store.writeBuffer = realBuf; store.trashMany = realMany; }
    // 导出文件夹建不了（那个位置被一个同名的文件占着）
    const pid3 = await newBook();
    const dir = store.paths(pid3).exportDir;
    fs.writeFileSync(dir, '占位');
    try {
      const r = await exp(pid3);
      assert.equal(r.status, 500);
      assert.equal(r.data.error.code, 'cantWrite');
      assert.equal(r.data.error.message, '导出文件夹建不了（可能被安全软件拦了，或者被设成了只读），这次没导出来。');
    } finally { fs.rmSync(dir, { force: true }); }
  });

  test('文件都导好了、只是「上次导出」没记上：照样算导好了，提醒一句，「上次导出」还是原来那次', async () => {
    const pid2 = await newBook();
    const first = ok(await exp(pid2, 'review'));
    const realSave = store.saveProject;
    store.saveProject = async () => { throw Object.assign(new Error('占着'), { code: 'EBUSY' }); };
    let r;
    try { r = ok(await exp(pid2, 'text')); } finally { store.saveProject = realSave; }
    assert.ok(r.warnings.includes('文件导好了，「上次导出」这次没记上。'), JSON.stringify(r.warnings));
    assert.deepEqual(r.lastExport, first.lastExport);
    assert.ok(fs.existsSync(path.join(r.dir, r.files[0].name)), '文件导好了');
    const proj = ok(await call2('GET', `/api/projects/${pid2}`));
    assert.equal(proj.project.lastExport.format, 'review');
  });

  test('打开文件夹：从没导过 → 建一个空的再打开；少了几个 → 照样打开、说少了哪些；全不在了 → 404 exportGone，不建空文件夹', async () => {
    const pid2 = await newBook();
    const dir = store.paths(pid2).exportDir;
    assert.equal(fs.existsSync(dir), false);
    let r = ok(await call2('POST', '/api/open-folder', { pid: pid2 }));
    assert.equal(r.opened, false);
    assert.equal(r.missing, undefined);
    assert.equal(fs.existsSync(dir), true, '从没导过：建好了再打开');
    // 老书（12-14 以前导过「给流水线」）：lastExport.files 里还记着 流水线/… 子文件夹里的文件，照样认在不在
    const e = ok(await exp(pid2, 'review'));
    const OLD = '流水线/第1-1段/第1-1段_剧本.docx';
    ok(await call2('PATCH', `/api/projects/${pid2}`, { lastExport: { ...e.lastExport, files: [...e.lastExport.files, OLD] } }));
    r = ok(await call2('POST', '/api/open-folder', { pid: pid2 }));
    assert.deepEqual(r.missing, [OLD]);
    fs.rmSync(dir, { recursive: true, force: true });
    r = await call2('POST', '/api/open-folder', { pid: pid2 });
    assert.equal(r.status, 404);
    assert.equal(r.data.error.code, 'exportGone');
    assert.equal(r.data.error.message, '导出的文件不在了，可能被删了或挪走了。再点一次「导出」就有了。');
    assert.equal(fs.existsSync(dir), false, '不建空文件夹');
  });
});

// 12-14：打开文件夹交给本机服务（POST /api/fs/<总文件夹里的路径>?reveal：它打开所在的文件夹、选中那一样），后台不再自己起 explorer.exe。
// 这里起一个假的「本机服务」（8880–8899 里挑一个空着的端口；只记下收到的请求、照吩咐回话，不开窗口），
// 后台照真的样子接上它（service: { port, root }，书放在 <root>/项目/.改编）。这一组临时去掉 WB_NO_EXPLORER，测完放回去。
describe('打开文件夹：交给本机服务的 ?reveal（12-14）', () => {
  let app3;
  let base3;
  let tmp3;
  let fake;
  let svc;
  const hits = [];
  let answer = 'ok';   // 假服务这回怎么答：ok / 404 / 500 / drop（掐断不回话）
  const flag = process.env.WB_NO_EXPLORER;
  const call3 = async (method, url, body) => {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['content-type'] = 'application/json'; }
    const res = await fetch(base3 + url, opt);
    return { status: res.status, data: await res.json() };
  };
  // 本机服务收到的地址：总文件夹里的路径一节一节编码
  const revealUrl = (...parts) => '/api/fs/' + parts.map(encodeURIComponent).join('/') + '?reveal';
  const opened = async (body) => {
    const from = hits.length;
    const r = await call3('POST', '/api/open-folder', body);
    return { r, got: hits.slice(from) };
  };

  async function listenFake() {
    for (let port = 8880; port <= 8899; port++) {
      const srv = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => {
          hits.push({ method: req.method, url: req.url, host: req.headers.host, antou: req.headers['x-antou'] });
          if (answer === 'drop') { req.socket.destroy(); return; }
          const code = answer === 'ok' ? 200 : Number(answer);
          res.writeHead(code, { 'content-type': code === 200 ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8' });
          res.end(code === 200 ? '{"ok":true}' : '不在了');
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

  // 一本新书：示例小说 + 一集大纲 + 一集剧本
  async function newBook3() {
    const id = ok(await call3('POST', '/api/projects/sample')).project.id;
    const { chapters } = ok(await call3('GET', `/api/projects/${id}/chapters`));
    const real = chapters.filter((c) => !c.hidden);
    const p0 = ok(await call3('GET', `/api/projects/${id}/plan`));
    const ep = { id: 'e001', no: 1, title: '第1集', chapters: [real[0].id], pickup: '', core: '讲的事', hook: '钩子？', hookType: '悬念',
      people: [], places: [], notes: [], targetSec: 120, locked: false, link: { state: 'ok', note: '' }, planHash: '' };
    ok(await call3('PUT', `/api/projects/${id}/plan`, { ...p0, episodes: [ep] }));
    ok(await call3('PUT', `/api/projects/${id}/scripts/e001`, { episodeId: 'e001', rev: 0, status: 'edited', title: ep.title, pickup: '', core: '讲的事', hook: '钩子？',
      scenes: [{ id: 's1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [mk(1, '△ 卷帘门响了。\n林见夏：谁？')] }], suggestions: [], notes: [] }));
    return id;
  }

  before(async () => {
    delete process.env.WB_NO_EXPLORER;
    fake = await listenFake();
    tmp3 = await fsp.mkdtemp(path.join(TMP_ROOT, 'X1-reveal-'));
    const dataDir = path.join(tmp3, '项目', '.改编');
    await fsp.mkdir(dataDir, { recursive: true });
    svc = { port: fake.port, root: tmp3 };
    app3 = await createApp({ dataDir, trashDir: path.join(tmp3, 'trash'), quiet: true, deleteDelayMs: 0, service: svc });
    base3 = `http://127.0.0.1:${await app3.listen(0)}`;
  });

  after(async () => {
    if (flag === undefined) delete process.env.WB_NO_EXPLORER; else process.env.WB_NO_EXPLORER = flag;
    await app3?.close();
    if (fake) await new Promise((r) => fake.srv.close(r));
    if (tmp3) await fsp.rm(tmp3, { recursive: true, force: true });
  });

  test('导过：请本机服务选中导出的那个文件（开出来的就是导出文件夹），带 X-Antou 和本机服务自己的 Host', async () => {
    answer = 'ok';
    const pid3 = await newBook3();
    const e = ok(await call3('POST', `/api/projects/${pid3}/export`, { format: 'review' }));
    const { r, got } = await opened({ pid: pid3 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.opened, true);
    assert.equal(r.data.dir, path.join(tmp3, '项目', '.改编', pid3, '导出'));
    assert.deepEqual(got, [{ method: 'POST', url: revealUrl('项目', '.改编', pid3, '导出', e.files[0].name), host: `127.0.0.1:${fake.port}`, antou: '1' }]);
  });

  test('老书 12-14 以前导过「给流水线」：选中头一个还在的；在 流水线/… 子文件夹里的选中「流水线」那一层，回话照样说少了哪个', async () => {
    answer = 'ok';
    const pid3 = await newBook3();
    const dir = path.join(tmp3, '项目', '.改编', pid3, '导出');
    const TXT = '雾港来信_第1集_流水线.txt';
    const DOC = '流水线/第1-1段/第1-1段_剧本.docx';
    fs.mkdirSync(path.join(dir, '流水线', '第1-1段'), { recursive: true });
    fs.writeFileSync(path.join(dir, TXT), '老的');
    fs.writeFileSync(path.join(dir, ...DOC.split('/')), '老的');
    ok(await call3('PATCH', `/api/projects/${pid3}`, { lastExport: { at: '2026-12-13 10:00:00', format: 'pipeline', from: 1, to: 1, files: [TXT, DOC] } }));
    let { r, got } = await opened({ pid: pid3 });
    assert.equal(got[0].url, revealUrl('项目', '.改编', pid3, '导出', TXT));
    fs.rmSync(path.join(dir, TXT));
    ({ r, got } = await opened({ pid: pid3 }));
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.missing, [TXT]);
    assert.equal(got[0].url, revealUrl('项目', '.改编', pid3, '导出', '流水线'));
  });

  test('从没导过：建好空的导出文件夹，选中它自己；what: project 选中这本书的 project.json', async () => {
    answer = 'ok';
    const pid3 = await newBook3();
    let { r, got } = await opened({ pid: pid3 });
    assert.equal(r.data.opened, true);
    assert.equal(fs.existsSync(path.join(tmp3, '项目', '.改编', pid3, '导出')), true);
    assert.equal(got[0].url, revealUrl('项目', '.改编', pid3, '导出'));
    ({ r, got } = await opened({ pid: pid3, what: 'project' }));
    assert.equal(r.data.opened, true);
    assert.equal(got[0].url, revealUrl('项目', '.改编', pid3, 'project.json'));
  });

  test('本机服务说那一样不在了（404）：导出的 → 404 exportGone，书 → 404 notFound，话照旧', async () => {
    const pid3 = await newBook3();
    ok(await call3('POST', `/api/projects/${pid3}/export`, { format: 'review' }));
    answer = '404';
    try {
      let { r, got } = await opened({ pid: pid3 });
      assert.equal(got.length, 1);
      assert.equal(r.status, 404);
      assert.equal(r.data.error.code, 'exportGone');
      assert.equal(r.data.error.message, '导出的文件不在了，可能被删了或挪走了。再点一次「导出」就有了。');
      ({ r } = await opened({ pid: pid3, what: 'project' }));
      assert.equal(r.status, 404);
      assert.equal(r.data.error.code, 'notFound');
      assert.equal(r.data.error.message, '找不到这个项目，可能已经放进回收站了。回书架看看。');
    } finally { answer = 'ok'; }
  });

  test('本机服务出错、掐断、没接上、导出文件夹不在总文件夹里：500 openFailed，说清去哪儿找；后两种不去叫本机服务', async () => {
    const pid3 = await newBook3();
    const dir = path.join(tmp3, '项目', '.改编', pid3, '导出');
    const failed = (r) => {
      assert.equal(r.status, 500, JSON.stringify(r.data));
      assert.equal(r.data.error.code, 'openFailed');
      assert.equal(r.data.error.message, `没能打开文件夹。可以自己去这里找：${dir}`);
    };
    try {
      for (const a of ['500', 'drop']) {
        answer = a;
        const { r, got } = await opened({ pid: pid3 });
        assert.equal(got.length, 1, a);
        failed(r);
      }
      answer = 'ok';
      app3.ctx.service = null;
      let { r, got } = await opened({ pid: pid3 });
      assert.equal(got.length, 0, '没接上本机服务：不叫');
      failed(r);
      app3.ctx.service = { port: fake.port, root: path.join(tmp3, '别处') };
      ({ r, got } = await opened({ pid: pid3 }));
      assert.equal(got.length, 0, '不在总文件夹里：不叫');
      failed(r);
    } finally { answer = 'ok'; app3.ctx.service = svc; }
  });
});

// I4（第四轮修补）：「放回去」不让 AI 写的那版丢（规格 20.4 第 1 条，服务端两小条）+ 重切时 bibleBackedUp 照实记（20.4 第 2 条）。
//   · AI 写过一集正文之后，下一次人存之前自动存一版「AI 写完后第一次改之前」；只加建议、批注的不算
//   · 剧本、分集、档案三个保存接口认 ?keepBefore=1
//   · 有卡、没档案的书重切 → bibleBackedUp 是假 → 之后整理出的新档案在「换回原来的切法」后原样留着
// 服务在本进程里起（端口让系统随机分），数据目录在系统临时目录下，测完删掉。
// 新旧对打：I4_APP=<一份完整的工作台目录>（server + 页面 + samples）时测那一份（默认测 通用工具/改编工作台 里的）。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.WB_NO_EXPLORER = '1';
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const APP_UNDER_TEST = process.env.I4_APP ? path.resolve(process.env.I4_APP) : APP;
const { createApp } = await import(pathToFileURL(path.join(APP_UNDER_TEST, 'server', 'index.mjs')).href);

let app, base, tmp, DATA, TRASH;
const j = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json() };
};
const trashFiles = (suffix) => (fs.existsSync(TRASH) ? fs.readdirSync(TRASH).filter((n) => n.endsWith(suffix)) : []);
// 开之前就定成演示模式：不去找、不去叫本机的 Claude
const mockSettings = async (data) => {
  await fsp.mkdir(data, { recursive: true });
  await fsp.writeFile(path.join(data, 'settings.json'), JSON.stringify({ engine: 'mock' }));
};
const beat0 = (s) => s.scenes[0].beats[0].text;
const script = (eid, text, rev) => ({
  episodeId: eid, ...(rev != null ? { rev } : {}), status: 'edited', title: '退潮前', pickup: '', core: '讲的事', hook: '钩子？',
  scenes: [{ id: 's1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [{ id: 'b1', text, sec: null, src: null, fidelity: 'orig', origin: 'user', locked: false }] }],
});
async function history(pid, eid) {
  const list = (await j('GET', `/api/projects/${pid}/scripts/${eid}/history`)).d;
  const out = [];
  for (const h of list) out.push({ ...h, text: beat0((await j('GET', `/api/projects/${pid}/scripts/${eid}/history/${h.id}`)).d.script) });
  return out;
}
// AI 重写这一集（和 stages/write.mjs 一样走 patchScript，by ai，写之前存「AI 重写之前」）
const aiRewrite = (pid, eid, text) => app.ctx.store.patchScript(pid, eid, (d) => {
  d.scenes[0].beats[0].text = text;
  d.aiRef = { engine: 'mock', at: 'x', jobId: 'j_test' };
  return d;
}, { by: 'ai', snapshotLabel: 'AI 重写之前' });

describe('放回去不让 AI 写的那版丢（服务端）', () => {
  let pid;
  before(async () => {
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'I4-test-'));
    DATA = path.join(tmp, 'data'); TRASH = path.join(tmp, 'trash');
    await mockSettings(DATA);
    app = await createApp({ appDir: APP_UNDER_TEST, dataDir: DATA, trashDir: TRASH, quiet: true, deleteDelayMs: 0 });
    base = `http://127.0.0.1:${await app.listen(0)}`;
    pid = (await j('POST', '/api/projects/sample')).d.project.id;
  });
  after(async () => {
    await new Promise((r) => app.server.close(r));
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  test('人存过 → AI 重写 → 人再存：存之前自动存一版「AI 写完后第一次改之前」，内容是 AI 那版', async () => {
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e101`, script('e101', '第一稿', 0))).status, 200);
    let cur = (await j('GET', `/api/projects/${pid}/scripts/e101`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e101`, script('e101', '人改了一回', cur.rev))).status, 200);
    await aiRewrite(pid, 'e101', 'AI 新写的');
    cur = (await j('GET', `/api/projects/${pid}/scripts/e101`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e101`, script('e101', '人又改了', cur.rev))).status, 200);
    const h = await history(pid, 'e101');
    const hit = h.filter((x) => x.label === 'AI 写完后第一次改之前');
    assert.equal(hit.length, 1, JSON.stringify(h.map((x) => x.label)));
    assert.equal(hit[0].text, 'AI 新写的');
    assert.equal(hit[0].kind, 'auto');
    // 再存一次就不再存了（这次打开后已经存过）
    cur = (await j('GET', `/api/projects/${pid}/scripts/e101`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e101`, script('e101', '人第三次改', cur.rev))).status, 200);
    assert.equal((await history(pid, 'e101')).length, h.length);
  });

  test('AI 只加建议、批注（不动正文）→ 下一次人存不多存一版', async () => {
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e102`, script('e102', '第一稿', 0))).status, 200);
    let cur = (await j('GET', `/api/projects/${pid}/scripts/e102`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e102`, script('e102', '人改了一回', cur.rev))).status, 200);
    const n0 = (await history(pid, 'e102')).length;
    await app.ctx.store.patchScript(pid, 'e102', (d) => { (d.notes ||= []).push({ id: 'n1', beatId: 'b1', level: '提醒', kind: '节奏', quote: '', fix: '' }); return d; }, { by: 'ai' });
    cur = (await j('GET', `/api/projects/${pid}/scripts/e102`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e102`, { ...script('e102', '人又改了', cur.rev), notes: cur.notes })).status, 200);
    assert.equal((await history(pid, 'e102')).length, n0);
  });

  test('AI 写了初稿（这次打开后人还没存过）→ 人第一次存：标签也是「AI 写完后第一次改之前」', async () => {
    await app.ctx.store.patchScript(pid, 'e103', () => script('e103', 'AI 初稿的字'), { by: 'ai', snapshotLabel: 'AI 重写之前' });
    const cur = (await j('GET', `/api/projects/${pid}/scripts/e103`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e103`, script('e103', '人改了', cur.rev))).status, 200);
    const h = await history(pid, 'e103');
    assert.deepEqual(h.map((x) => [x.label, x.text]), [['AI 写完后第一次改之前', 'AI 初稿的字']]);
  });

  test('剧本 ?keepBefore=1：盘上那份存成手动历史「放回去之前」；不带就不存；内容一样也不存', async () => {
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e104`, script('e104', '旧稿', 0))).status, 200);
    let cur = (await j('GET', `/api/projects/${pid}/scripts/e104`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e104`, script('e104', '人改过', cur.rev))).status, 200);
    await aiRewrite(pid, 'e104', 'AI 重写的那版');
    cur = (await j('GET', `/api/projects/${pid}/scripts/e104`)).d;
    // 放回去：把留着的旧字整个换上来，带 keepBefore
    const r = await j('PUT', `/api/projects/${pid}/scripts/e104?keepBefore=1`, script('e104', '只读期间打的字', cur.rev));
    assert.equal(r.status, 200);
    assert.equal(beat0(r.d), '只读期间打的字');
    const h = await history(pid, 'e104');
    const kb = h.filter((x) => x.label === '放回去之前');
    assert.equal(kb.length, 1, JSON.stringify(h.map((x) => x.label)));
    assert.equal(kb[0].kind, 'manual');
    assert.equal(kb[0].text, 'AI 重写的那版');
    assert.equal(h.filter((x) => x.label === 'AI 写完后第一次改之前').length, 0, '同一份不重复存两版');
    // 点它能恢复
    const back = await j('POST', `/api/projects/${pid}/scripts/e104/restore`, { hid: kb[0].id });
    assert.equal(back.status, 200);
    assert.equal(beat0(back.d), 'AI 重写的那版');
    // 内容一样：带了也不存
    cur = (await j('GET', `/api/projects/${pid}/scripts/e104`)).d;
    const n = (await history(pid, 'e104')).length;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e104?keepBefore=1`, script('e104', 'AI 重写的那版', cur.rev))).status, 200);
    assert.equal((await history(pid, 'e104')).length, n);
    // 不带：不存「放回去之前」
    cur = (await j('GET', `/api/projects/${pid}/scripts/e104`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e104`, script('e104', '再改', cur.rev))).status, 200);
    assert.equal((await history(pid, 'e104')).filter((x) => x.label === '放回去之前').length, 1);
  });

  test('剧本 ?keepBefore=1 但 rev 对不上（409）：不存', async () => {
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e105`, script('e105', '旧稿', 0))).status, 200);
    const cur = (await j('GET', `/api/projects/${pid}/scripts/e105`)).d;
    const r = await j('PUT', `/api/projects/${pid}/scripts/e105?keepBefore=1`, script('e105', '放回去的', cur.rev - 1));
    assert.equal(r.status, 409);
    assert.equal((await history(pid, 'e105')).filter((x) => x.label === '放回去之前').length, 0);
  });

  test('分集 ?keepBefore=1：盘上那份复制成 plan.放回去之前.json 送进回收站，原文件照常换成新的', async () => {
    const p0 = (await j('GET', `/api/projects/${pid}/plan`)).d;
    const ep = (title) => ({ id: 'e001', no: 1, title, chapters: [], pickup: '', core: '讲的事', hook: '钩子？', hookType: '悬念', people: [], places: [], notes: [], targetSec: 120, locked: false, link: { state: 'ok', note: '' }, planHash: '' });
    const { prev: _p, ...b0 } = p0;
    let r = await j('PUT', `/api/projects/${pid}/plan`, { ...b0, episodes: [ep('AI 重出的标题')] });
    assert.equal(r.status, 200);
    assert.equal(trashFiles('plan.放回去之前.json').length, 0, '不带不留');
    const { prev: _q, ...b1 } = r.d;
    r = await j('PUT', `/api/projects/${pid}/plan?keepBefore=1`, { ...b1, episodes: [ep('留着的旧标题')] });
    assert.equal(r.status, 200);
    assert.equal(r.d.episodes[0].title, '留着的旧标题');
    const hits = trashFiles('plan.放回去之前.json');
    assert.equal(hits.length, 1);
    const kept = JSON.parse(fs.readFileSync(path.join(TRASH, hits[0]), 'utf8'));
    assert.equal(kept.episodes[0].title, 'AI 重出的标题');
    assert.equal(fs.existsSync(path.join(DATA, pid, '分集', 'plan.放回去之前.json')), false, '书里不留复制的那份');
    // 409 不留
    const bad = await j('PUT', `/api/projects/${pid}/plan?keepBefore=1`, { ...b1, episodes: [ep('又一个')] });
    assert.equal(bad.status, 409);
    assert.equal(trashFiles('plan.放回去之前.json').length, 1);
  });

  test('档案 ?keepBefore=1：盘上那份复制成 bible.放回去之前.json 送进回收站；内容一样不留', async () => {
    const b0 = (await j('GET', `/api/projects/${pid}/bible`)).d;
    let r = await j('PUT', `/api/projects/${pid}/bible`, { ...b0, logline: 'AI 整理的一句话' });
    assert.equal(r.status, 200);
    r = await j('PUT', `/api/projects/${pid}/bible?keepBefore=1`, { ...r.d, logline: '留着的一句话' });
    assert.equal(r.status, 200);
    assert.equal(r.d.logline, '留着的一句话');
    const hits = trashFiles('bible.放回去之前.json');
    assert.equal(hits.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(TRASH, hits[0]), 'utf8')).logline, 'AI 整理的一句话');
    r = await j('PUT', `/api/projects/${pid}/bible?keepBefore=1`, { ...r.d });
    assert.equal(r.status, 200);
    assert.equal(trashFiles('bible.放回去之前.json').length, 1, '内容一样不留');
  });
});

describe('重切：有卡没档案的书 bibleBackedUp 照实记（规格 20.4 第 2 条）', () => {
  before(async () => {
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'I4-test-'));
    DATA = path.join(tmp, 'data'); TRASH = path.join(tmp, 'trash');
    await mockSettings(DATA);
    app = await createApp({ appDir: APP_UNDER_TEST, dataDir: DATA, trashDir: TRASH, quiet: true, deleteDelayMs: 0 });
    base = `http://127.0.0.1:${await app.listen(0)}`;
  });
  after(async () => {
    await new Promise((r) => app.server.close(r));
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  async function seeded() {
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(import.meta.dirname, 'tools/seed-demo.mjs'), `--base=${base}`, `--data=${DATA}`], { encoding: 'utf8' });
    return JSON.parse(stdout.slice(stdout.indexOf('{'))).pid;
  }

  test('有卡没档案：重切 → bibleBackedUp 假 → 整理出新档案 → 换回原来的切法 → 新档案原样留着', async () => {
    const pid = await seeded();
    const bf = path.join(DATA, pid, '档案', 'bible.json');
    assert.ok(fs.existsSync(bf));
    await app.ctx.store.trash(bf);           // 整理档案那一步没做成：有卡、没档案
    assert.equal(fs.existsSync(bf), false);
    const rs = await j('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'strict', force: true });
    assert.equal(rs.status, 200, JSON.stringify(rs.d));
    assert.equal(rs.d.resplitUndo.bibleBackedUp, false);
    // 之后又整理出新档案
    const b = (await j('GET', `/api/projects/${pid}/bible`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/bible`, { ...b, logline: 'I4-新档案' })).status, 200);
    const info = (await j('GET', `/api/projects/${pid}`)).d;
    const ru = info.resplitUndo ?? info.project?.resplitUndo;
    assert.equal(ru.bibleBackedUp, false, '确认框不说「换回重切前的那一份」');
    assert.equal((await j('POST', `/api/projects/${pid}/resplit/undo`)).status, 200);
    assert.equal((await j('GET', `/api/projects/${pid}/bible`)).d.logline, 'I4-新档案', '新档案原样留着');
  });

  test('有卡有档案：照旧 bibleBackedUp 真，换回时换回原来那份', async () => {
    const pid = await seeded();
    const b0 = (await j('GET', `/api/projects/${pid}/bible`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/bible`, { ...b0, logline: 'I4-原档案' })).status, 200);
    const rs = await j('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'strict', force: true });
    assert.equal(rs.status, 200);
    assert.equal(rs.d.resplitUndo.bibleBackedUp, true);
    assert.equal((await j('POST', `/api/projects/${pid}/resplit/undo`)).status, 200);
    assert.equal((await j('GET', `/api/projects/${pid}/bible`)).d.logline, 'I4-原档案');
  });
});

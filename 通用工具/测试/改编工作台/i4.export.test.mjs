// I4（第四轮修补）：导出时旧文件挪不走，话分三种（规格 20.4 第 3 条，错误码都是 409 fileOpen）。
//   · 以写的方式打不开（PowerShell 真占住，像 WPS 开着）→「「X」正开着（在 WPS / Word 里）。先把它关掉，再点一次导出。」
//   · 文件是只读的 →「「X」被设成了只读。去掉只读，或者把它挪开，再点一次导出。」
//   · 打得开却挪不走（测试替身让挪走那一步失败）→「旧的「X」挪不走。先手动把它改个名或挪到别处，再点一次导出。」
//   三种都：旧文件一个字节都没动、没被挪走。
// 服务在本进程里起（端口让系统随机分，带替身回收站目录），数据目录在系统临时目录下，测完删掉。
// 新旧对打：I4_APP=<一份完整应用的目录> 时测那一份。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.WB_NO_EXPLORER = '1';
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const APP_UNDER_TEST = process.env.I4_APP ? path.resolve(process.env.I4_APP) : APP;
const { createApp } = await import(pathToFileURL(path.join(APP_UNDER_TEST, 'server', 'index.mjs')).href);

const MSG_OPEN = /^「.+_审稿\.docx」正开着（在 WPS \/ Word 里）。先把它关掉，再点一次导出。$/;
const MSG_RO = /^「.+_审稿\.docx」被设成了只读。去掉只读，或者把它挪开，再点一次导出。$/;
const MSG_STUCK = /^旧的「.+_审稿\.docx」挪不走。先手动把它改个名或挪到别处，再点一次导出。$/;

async function startApp(dir) {
  // 开之前就定成演示模式：不去找、不去叫本机的 Claude
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'settings.json'), JSON.stringify({ engine: 'mock' }));
  const app = await createApp({ appDir: APP_UNDER_TEST, dataDir: path.join(dir, 'data'), trashDir: path.join(dir, 'trash'), quiet: true, deleteDelayMs: 0 });
  const port = await app.listen(0);
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json() };
  };
  const pid = (await call('POST', '/api/projects/sample')).data.project.id;
  const { chapters } = (await call('GET', `/api/projects/${pid}/chapters`)).data;
  const real = chapters.filter((c) => !c.hidden);
  const p0 = (await call('GET', `/api/projects/${pid}/plan`)).data;
  const ep = { id: 'e001', no: 1, title: '退潮前', chapters: [real[0].id], pickup: '', core: '讲的事', hook: '钩子？', hookType: '悬念', people: [], places: [], notes: [], targetSec: 120, locked: false, link: { state: 'ok', note: '' }, planHash: '' };
  assert.ok((await call('PUT', `/api/projects/${pid}/plan`, { ...p0, episodes: [ep] })).status < 300);
  const s1 = { episodeId: 'e001', rev: 0, status: 'edited', title: '退潮前', pickup: '', core: '讲的事', hook: '钩子？',
    scenes: [{ id: 's1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [{ id: 'b1', text: '△ 卷帘门响了。\n林见夏：谁？', sec: null, src: null, fidelity: 'orig', origin: 'user', locked: false }] }] };
  assert.ok((await call('PUT', `/api/projects/${pid}/scripts/e001`, s1)).status < 300);
  const exp = () => call('POST', `/api/projects/${pid}/export`, { format: 'review' });
  return { app, exp, trashDir: path.join(dir, 'trash'), close: () => new Promise((r) => app.server.close(r)) };
}

// PowerShell 以 ReadWrite、只许别人读 的方式占住文件（像 WPS 开着）；路径走环境变量
async function lockFile(abs) {
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$f=[IO.File]::Open($env:I4_LOCK,'Open','ReadWrite','Read'); 'locked'; [Console]::In.ReadLine() | Out-Null; $f.Close()"],
  { env: { ...process.env, I4_LOCK: abs }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  await new Promise((res, rej) => {
    ps.stdout.on('data', (d) => { if (String(d).includes('locked')) res(); });
    ps.on('exit', (c) => rej(new Error('PowerShell 没占住文件 ' + c)));
  });
  return () => new Promise((r) => { ps.removeAllListeners('exit'); ps.on('exit', r); ps.stdin.end('\n'); });
}

const docxInTrash = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.docx')).length : 0);

describe('导出时旧文件换不掉：话分三种', () => {
  let tmp;
  before(async () => { tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'I4-test-')); });
  after(async () => { await fsp.rm(tmp, { recursive: true, force: true }); });

  test('正开着（真占住）→ 409 fileOpen「正开着」，旧文件没动、没挪；放开以后导出成功', async () => {
    const t = await startApp(path.join(tmp, 'open'));
    try {
      const r1 = await t.exp();
      assert.equal(r1.status, 200);
      const abs = path.join(r1.data.dir, r1.data.files[0].name);
      const before = fs.readFileSync(abs);
      const release = await lockFile(abs);
      let r2;
      try { r2 = await t.exp(); } finally { await release(); }
      assert.equal(r2.status, 409, JSON.stringify(r2.data));
      assert.equal(r2.data.error.code, 'fileOpen');
      assert.match(r2.data.error.message, MSG_OPEN);
      assert.deepEqual(fs.readFileSync(abs), before, '旧文件没动');
      assert.equal(docxInTrash(t.trashDir), 0, '没被挪走');
      assert.equal((await t.exp()).status, 200);
      assert.equal(docxInTrash(t.trashDir), 1);
    } finally { await t.close(); }
  });

  test('只读 → 409 fileOpen「被设成了只读」，旧文件没动、没挪；去掉只读以后导出成功', async () => {
    const t = await startApp(path.join(tmp, 'ro'));
    try {
      const r1 = await t.exp();
      assert.equal(r1.status, 200);
      const abs = path.join(r1.data.dir, r1.data.files[0].name);
      const before = fs.readFileSync(abs);
      fs.chmodSync(abs, 0o444);
      let r2;
      try { r2 = await t.exp(); } finally { /* 下面再放开 */ }
      assert.equal(r2.status, 409, JSON.stringify(r2.data));
      assert.equal(r2.data.error.code, 'fileOpen');
      assert.match(r2.data.error.message, MSG_RO);
      assert.deepEqual(fs.readFileSync(abs), before, '旧文件没动');
      assert.equal((fs.statSync(abs).mode & 0o222), 0, '还是只读（没人替编剧改属性）');
      assert.equal(docxInTrash(t.trashDir), 0, '没被挪走');
      fs.chmodSync(abs, 0o666);
      assert.equal((await t.exp()).status, 200);
    } finally { await t.close(); }
  });

  test('打得开却挪不走（替身让送回收站失败）→ 409 fileOpen「挪不走」，旧文件没动', async () => {
    const t = await startApp(path.join(tmp, 'stuck'));
    try {
      const r1 = await t.exp();
      assert.equal(r1.status, 200);
      const abs = path.join(r1.data.dir, r1.data.files[0].name);
      const before = fs.readFileSync(abs);
      // 导出时旧文件一批送（store.trashMany，20.11 第 1 条）：送不走的不抛错，回话里说没送走
      const real = t.app.ctx.store.trashMany;
      t.app.ctx.store.trashMany = async (list) => ({ sent: [], failed: list.map((p) => ({ path: p, why: '回收站关掉了' })) });
      const r2 = await t.exp();
      t.app.ctx.store.trashMany = real;
      assert.equal(r2.status, 409, JSON.stringify(r2.data));
      assert.equal(r2.data.error.code, 'fileOpen');
      assert.match(r2.data.error.message, MSG_STUCK);
      assert.deepEqual(fs.readFileSync(abs), before, '旧文件没动');
      assert.equal(docxInTrash(t.trashDir), 0);
      // 整批出错（PowerShell 没开起来）也一样：原处还在的算没送走
      t.app.ctx.store.trashMany = async (list) => ({ sent: [], failed: list.map((p) => ({ path: p, why: '没有代码的错' })) });
      const r3 = await t.exp();
      t.app.ctx.store.trashMany = real;
      assert.equal(r3.status, 409);
      assert.match(r3.data.error.message, MSG_STUCK);
      assert.deepEqual(fs.readFileSync(abs), before);
    } finally { await t.close(); }
  });
});

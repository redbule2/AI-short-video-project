// H4（第三轮修补）：导出时上一份同名文件正开着（规格 19.4 第 2 条）。
//   · 假的 trashMany 说没送走（导出时旧文件一批送，20.11 第 1 条）→ 409 fileOpen，旧文件原样在（不依赖真回收站）
//   · 用 PowerShell 真占住文件（带 / 不带 --trash 各一遍）→ 先探到，409 fileOpen，旧文件没被挪走；放开以后（带 --trash 的）再导出成功
//     不带 --trash 的放开以后不再导出（那会往真回收站里放东西），这一步在 8918 上手动验过。
// 服务在本进程里起（端口让系统随机分），数据目录在系统临时目录下，测完删掉。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createApp } from '../../改编工作台/server/index.mjs';

process.env.WB_NO_EXPLORER = '1';
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const MSG = /^「.+_审稿\.docx」正开着（在 WPS \/ Word 里）。先把它关掉，再点一次导出。$/;

async function startApp(tmp, withTrash) {
  // 开之前就定成演示模式：不去找、不去叫本机的 Claude
  fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'data', 'settings.json'), JSON.stringify({ engine: 'mock' }));
  const app = await createApp({ dataDir: path.join(tmp, 'data'), trashDir: withTrash ? path.join(tmp, 'trash') : null, quiet: true, deleteDelayMs: 0 });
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
  return { app, exp, close: () => new Promise((r) => app.server.close(r)) };
}

// PowerShell 以 ReadWrite、只许别人读 的方式占住文件（像 WPS 开着）；路径走环境变量
async function lockFile(abs) {
  const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$f=[IO.File]::Open($env:H4_LOCK,'Open','ReadWrite','Read'); 'locked'; [Console]::In.ReadLine() | Out-Null; $f.Close()"],
  { env: { ...process.env, H4_LOCK: abs }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  await new Promise((res, rej) => {
    ps.stdout.on('data', (d) => { if (String(d).includes('locked')) res(); });
    ps.on('exit', (c) => rej(new Error('PowerShell 没占住文件 ' + c)));
  });
  return () => new Promise((r) => { ps.removeAllListeners('exit'); ps.on('exit', r); ps.stdin.end('\n'); });
}

describe('导出时上一份同名文件正开着', () => {
  let tmp;
  before(async () => { tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'H4-test-')); });
  after(async () => { await fsp.rm(tmp, { recursive: true, force: true }); });

  // 规格 20.4 第 3 条（I4 改）：打得开却挪不走时话换成「旧的「X」挪不走…」（原来按「正开着」说）
  test('送回收站失败（一批送，回话里说没送走）→ 409 fileOpen，旧文件原样在', async () => {
    const t = await startApp(path.join(tmp, 'fake'), true);
    try {
      const r1 = await t.exp();
      assert.equal(r1.status, 200);
      const abs = path.join(r1.data.dir, r1.data.files[0].name);
      const before = fs.readFileSync(abs);
      t.app.ctx.store.trashMany = async (list) => ({ sent: [], failed: list.map((p) => ({ path: p, why: '没有代码的错' })) });
      const r2 = await t.exp();
      assert.equal(r2.status, 409);
      assert.equal(r2.data.error.code, 'fileOpen');
      assert.match(r2.data.error.message, /^旧的「.+_审稿\.docx」挪不走。先手动把它改个名或挪到别处，再点一次导出。$/);
      assert.deepEqual(fs.readFileSync(abs), before, '旧文件没动');
    } finally { await t.close(); }
  });

  for (const withTrash of [true, false]) {
    test(`真占住文件（${withTrash ? '带' : '不带'} --trash）→ 先探到，409 fileOpen，旧文件没被挪走` + (withTrash ? '；放开以后导出成功' : ''), async () => {
      const t = await startApp(path.join(tmp, withTrash ? 'lockT' : 'lockN'), withTrash);
      try {
        const r1 = await t.exp();
        assert.equal(r1.status, 200);
        const abs = path.join(r1.data.dir, r1.data.files[0].name);
        const size = fs.statSync(abs).size;
        let trashCalls = 0;
        const realTrash = t.app.ctx.store.trashMany;
        t.app.ctx.store.trashMany = async (list) => { trashCalls++; return realTrash(list); };
        const release = await lockFile(abs);
        let r2;
        try { r2 = await t.exp(); } finally { await release(); }
        assert.equal(r2.status, 409, JSON.stringify(r2.data));
        assert.equal(r2.data.error.code, 'fileOpen');
        assert.match(r2.data.error.message, MSG);
        assert.equal(trashCalls, 0, '探到开着就停，没去挪旧文件');
        assert.equal(fs.statSync(abs).size, size);
        if (withTrash) {
          const r3 = await t.exp();
          assert.equal(r3.status, 200);
          assert.equal(trashCalls, 1);
          assert.equal(fs.readdirSync(path.join(tmp, 'lockT', 'trash')).filter((n) => n.endsWith('.docx')).length, 1);
        }
      } finally { await t.close(); }
    });
  }
});

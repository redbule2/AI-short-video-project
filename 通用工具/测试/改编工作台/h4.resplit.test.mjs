// H4（第三轮修补）：读过的书重切，故事档案照确认框说的进回收站（规格 19.4 第 3 条）。
// 四种：（有卡 / 没卡）×（重切之后改没改档案）→ 档案在哪、bibleBackedUp、「换回原来的切法」之后档案是哪一份。
// 服务在本进程里起（端口让系统随机分），数据目录在系统临时目录下，测完删掉。有卡的书用 tools/seed-demo.mjs 灌。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createApp } from '../../改编工作台/server/index.mjs';
import { diskError } from '../../改编工作台/server/lib/http.mjs';

process.env.WB_NO_EXPLORER = '1';
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
let app, base, tmp, DATA, TRASH;
const j = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, d: await r.json() };
};
const inTrash = (mark) => {
  const hits = [];
  if (!fs.existsSync(TRASH)) return hits;
  (function walk(d) { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else if (n.name.endsWith('.json') && fs.readFileSync(p, 'utf8').includes(mark)) hits.push(p); } })(TRASH);
  return hits;
};
const bibleFile = (pid) => path.join(DATA, pid, '档案', 'bible.json');

describe('读过的书重切：档案', () => {
  before(async () => {
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'H4-test-'));
    DATA = path.join(tmp, 'data'); TRASH = path.join(tmp, 'trash');
    // 开之前就定成演示模式：不去找、不去叫本机的 Claude
    await fsp.mkdir(DATA, { recursive: true });
    await fsp.writeFile(path.join(DATA, 'settings.json'), JSON.stringify({ engine: 'mock' }));
    app = await createApp({ dataDir: DATA, trashDir: TRASH, quiet: true, deleteDelayMs: 0 });
    base = `http://127.0.0.1:${await app.listen(0)}`;
  });
  after(async () => {
    await new Promise((r) => app.server.close(r));
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  async function book(withCards) {
    if (!withCards) return (await j('POST', '/api/projects/sample')).d.project.id;
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(import.meta.dirname, 'tools/seed-demo.mjs'), `--base=${base}`, `--data=${DATA}`], { encoding: 'utf8' });
    return JSON.parse(stdout.slice(stdout.indexOf('{'))).pid;
  }

  let n = 0;
  for (const withCards of [true, false]) {
    for (const editAfter of [false, true]) {
      test(`${withCards ? '有卡' : '没卡'} × 重切之后${editAfter ? '改了' : '没改'}档案`, async () => {
        const tag = 'H4T' + (++n) + '-';
        const pid = await book(withCards);
        const b0 = (await j('GET', `/api/projects/${pid}/bible`)).d;
        assert.equal((await j('PUT', `/api/projects/${pid}/bible`, { ...b0, logline: tag + 'ORIG' })).status, 200);
        if (withCards) {
          const no = await j('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto' });
          assert.equal(no.status, 409);
          assert.match(no.d.error.message, /章节卡和故事档案会放进回收站/);
        }
        const rs = await j('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto', force: true });
        assert.equal(rs.status, 200);
        assert.equal(rs.d.resplitUndo.bibleBackedUp, withCards);
        if (withCards) {
          assert.equal(fs.existsSync(bibleFile(pid)), false, '档案送走了');
          assert.equal(inTrash(tag + 'ORIG').length, 1, '在回收站里');
        } else {
          assert.equal((await j('GET', `/api/projects/${pid}/bible`)).d.logline, tag + 'ORIG', '没卡：档案原样');
          assert.equal(inTrash(tag + 'ORIG').length, 0);
        }
        if (editAfter) {
          const b = (await j('GET', `/api/projects/${pid}/bible`)).d;
          assert.equal((await j('PUT', `/api/projects/${pid}/bible`, { ...b, logline: tag + 'NEW' })).status, 200);
        }
        const info = (await j('GET', `/api/projects/${pid}`)).d;
        const ru = info.resplitUndo ?? info.project?.resplitUndo;
        assert.equal(ru.bibleBackedUp, withCards);
        assert.equal(ru.bibleEditedAfter, editAfter);
        assert.equal((await j('POST', `/api/projects/${pid}/resplit/undo`)).status, 200);
        const after = (await j('GET', `/api/projects/${pid}/bible`)).d.logline;
        if (withCards) {
          assert.equal(after, tag + 'ORIG', '换回原来的那份');
          if (editAfter) assert.equal(inTrash(tag + 'NEW').length, 1, '重切之后写的进了回收站');
        } else {
          assert.equal(after, editAfter ? tag + 'NEW' : tag + 'ORIG', '没卡：档案不动');
          assert.equal(inTrash(tag + 'NEW').length, 0);
        }
      });
    }
  }
});

// 重新切章分好几步：中途出错、中途软件被关掉，都要能回到原来的切法（店主手改过的章名、读过的卡、档案都不丢）
describe('重新切章没做完', () => {
  let dir, data, trash, srv, url;
  const call = async (method, u, body) => {
    const r = await fetch(url + u, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, d: await r.json() };
  };
  const open = async () => {
    srv = await createApp({ dataDir: data, trashDir: trash, quiet: true, deleteDelayMs: 0 });
    url = `http://127.0.0.1:${await srv.listen(0)}`;
  };
  const stages = (pid) => fs.readdirSync(path.join(data, pid, '原著')).filter((n) => n.startsWith('.重切中-'));
  before(async () => {
    dir = await fsp.mkdtemp(path.join(TMP_ROOT, 'H4-half-'));
    data = path.join(dir, 'data'); trash = path.join(dir, 'trash');
    await fsp.mkdir(data, { recursive: true });
    await fsp.writeFile(path.join(data, 'settings.json'), JSON.stringify({ engine: 'mock' }));
    await open();
  });
  after(async () => {
    await srv.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  test('存到一半出错（项目信息被别的程序占着）：章节表也换回原来那份（手改的章名还在，rev 往上加），说清楚，不说「过一会儿会自己再存」', async () => {
    const pid = (await call('POST', '/api/projects/sample')).d.project.id;
    const ch0 = (await call('GET', `/api/projects/${pid}/chapters`)).d;
    const cid = ch0.chapters[0].id;
    const text0 = (await call('GET', `/api/projects/${pid}/chapters/${cid}`)).d.text;
    assert.equal((await call('PATCH', `/api/projects/${pid}/chapters/${cid}`, { title: '手改的章名' })).status, 200);
    const rev0 = (await call('GET', `/api/projects/${pid}/chapters`)).d.rev;
    const { store } = srv.ctx;
    const save = store.saveProject;
    store.saveProject = async () => { throw diskError(Object.assign(new Error('被占着'), { code: 'EPERM' })); };
    let r;
    try { r = await call('POST', `/api/projects/${pid}/chapters/resplit`, { rule: 'auto', force: true }); } finally { store.saveProject = save; }
    assert.equal(r.status, 500);
    assert.equal(r.d.error.code, 'resplitFailed');
    assert.match(r.d.error.message, /已经换回原来的切法/);
    assert.doesNotMatch(r.d.error.message, /自己再存/);
    const ch1 = (await call('GET', `/api/projects/${pid}/chapters`)).d;
    assert.equal(ch1.chapters[0].title, '手改的章名', '章节表换回了原来那份');
    assert.ok(ch1.rev > rev0, `rev 往上加（${rev0} → ${ch1.rev}）`);
    assert.equal((await call('GET', `/api/projects/${pid}/chapters/${cid}`)).d.text, text0, '原文也回来了');
    assert.deepEqual(stages(pid), [], '没留下 .重切中');
  });

  test('切到一半软件被关掉（两回）：下次开服务时整套换回最早那份备份——原文、章节卡、章节表、送走了的档案；半成品进回收站', async () => {
    const pid = (await call('POST', '/api/projects/sample')).d.project.id;
    const ch0 = (await call('GET', `/api/projects/${pid}/chapters`)).d;
    const cid = ch0.chapters[0].id;
    const text0 = (await call('GET', `/api/projects/${pid}/chapters/${cid}`)).d.text;
    assert.equal((await call('PATCH', `/api/projects/${pid}/chapters/${cid}`, { title: '手改的章名' })).status, 200);
    const b0 = (await call('GET', `/api/projects/${pid}/bible`)).d;
    assert.equal((await call('PUT', `/api/projects/${pid}/bible`, { ...b0, logline: 'H4HALF-档案' })).status, 200);
    const cardFile = path.join(data, pid, '档案', 'cards', `${cid}.json`);
    await fsp.mkdir(path.dirname(cardFile), { recursive: true });
    await fsp.writeFile(cardFile, JSON.stringify({ chapterId: cid, hash: 'H4HALF-卡' }));
    const { store } = srv.ctx;
    // 第一回：原文、卡挪进备份，档案送走，新原文写了一半、新章节表存上了，然后软件被关掉（不 abort、不 commit）
    await store.beginResplitBackup(pid);
    await store.trashBibleForResplit(pid);
    await store.setChapterText(pid, cid, '半成品');
    const half = await store.getChapters(pid);
    await store.saveChapters(pid, { ...half, chapters: half.chapters.map((c, i) => (i ? c : { ...c, title: '新切的章名' })) });
    const revHalf = (await store.getChapters(pid)).rev;
    await new Promise((r) => setTimeout(r, 30));
    // 第二回：重开以后又点了一次重切，又断了（这份备份里只有半成品）
    await store.beginResplitBackup(pid);
    assert.equal(stages(pid).length, 2);
    await srv.close();
    await open();
    assert.deepEqual(stages(pid), [], '开服务时收拾完了');
    const ch = (await call('GET', `/api/projects/${pid}/chapters`)).d;
    assert.equal(ch.chapters[0].title, '手改的章名');
    assert.ok(ch.rev > revHalf, `rev 往上加（${revHalf} → ${ch.rev}）`);
    assert.equal((await call('GET', `/api/projects/${pid}/chapters/${cid}`)).d.text, text0, '原文回来了');
    assert.match(await fsp.readFile(cardFile, 'utf8'), /H4HALF-卡/, '章节卡回来了');
    assert.equal((await call('GET', `/api/projects/${pid}/bible`)).d.logline, 'H4HALF-档案', '送走的档案换回来了');
    const thrown = fs.readdirSync(trash);
    // 收起来时先改名成 .重切收拾过-*（再也不拿来换，20.10 第 2 条），再送回收站
    assert.equal(thrown.filter((n) => n.includes('.重切收拾过-')).length, 2, '两份备份都进了回收站（不彻底删）');
  });
});

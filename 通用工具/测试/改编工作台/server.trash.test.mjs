// 进回收站（server/lib/trash.mjs）：给了 trashDir 就挪进那个文件夹（测试用）；没给就交给软件共用的 recycle.js
// （.agents\skills\annotate-live\recycle.js 的 send）送进 Windows 回收站，这里不另写一套（开发规范第 1 条）。
// 测试里绝不真往回收站送东西：send 的第二个参数 run（真去送的那一步）一律换成假的。
// 跑法：node --test 通用工具/测试/改编工作台/server.trash.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createTrash, RECYCLE_JS } from '../../改编工作台/server/lib/trash.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHARED = path.resolve(HERE, '..', '..', '..', '.agents', 'skills', 'annotate-live', 'recycle.js'); // 软件共用的那一份
const TMP = path.join(os.tmpdir(), 'gzt-tests', `trash-${process.pid}`); // 临时文件放系统临时目录，不进软件目录
const MSG = '没能把文件放进回收站，可能正被别的程序打开着。关掉它再试一次。';

before(() => fs.mkdirSync(TMP, { recursive: true }));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

let n = 0;
function make(name, text = '旧稿') {
  const p = path.join(TMP, `${++n}`, name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
}

// 假的「真去送」那一步：记下交过来的单子，照 recycle.js 的 runPs 回每一样的返回码（0 是送成了）。
// gone：像回收站收下了一样把原处挪开（挪进测试自己的临时文件夹，什么也不删）；fail：这一步直接出错
function fakeRun({ code = 0, gone = true, fail = null } = {}) {
  const calls = [];
  const run = async (list) => {
    calls.push(list);
    if (fail) throw fail;
    if (gone) for (const p of list) fs.renameSync(p, path.join(TMP, `收下的-${calls.length}-${path.basename(p)}`));
    return list.map(() => code);
  };
  return { run, calls };
}

// 数 recycle.js 的 send 被叫了几次（trash.mjs 每次送都现从 recycle.js 取 send）
function countSend() {
  const shared = require(RECYCLE_JS);
  const real = shared.send;
  const seen = [];
  shared.send = (...a) => { seen.push(a[0]); return real(...a); };
  return { seen, restore: () => { shared.send = real; } };
}

describe('没给 trashDir：交给软件共用的 recycle.js 送进回收站', () => {
  test('用的就是软件共用的那一份（.agents\\skills\\annotate-live\\recycle.js）', () => {
    assert.equal(RECYCLE_JS, SHARED);
    assert.ok(fs.existsSync(RECYCLE_JS));
    assert.equal(typeof require(RECYCLE_JS).send, 'function');
  });

  test('送成了：经 recycle.js 的 send，交过去的是这一样的完整路径；原处没了，回 null', async () => {
    const p = make('第1集.json', '{}');
    const { run, calls } = fakeRun();
    const c = countSend();
    try {
      assert.equal(await createTrash({ recycleRun: run })(p), null);
    } finally { c.restore(); }
    assert.deepEqual(c.seen, [[p]], '走的是 recycle.js 的 send');
    assert.deepEqual(calls, [[p]], '真去送的那一步只叫了一次（假的）');
    assert.ok(!fs.existsSync(p));
  });

  test('文件夹也一样整个送', async () => {
    const p = make(path.join('原著', 'c0001.txt'));
    const dir = path.dirname(p);
    const { run, calls } = fakeRun();
    assert.equal(await createTrash({ recycleRun: run })(dir), null);
    assert.deepEqual(calls, [[dir]]);
    assert.ok(!fs.existsSync(dir));
  });

  test('回收站说收下了、原处却还在（send 送完看原处）：报错，东西原样在', async () => {
    const p = make('b.txt');
    const { run } = fakeRun({ gone: false });
    await assert.rejects(createTrash({ recycleRun: run })(p), (e) => e.message === MSG && e.cause === '原处还在' && !e.code);
    assert.equal(fs.readFileSync(p, 'utf8'), '旧稿');
  });

  test('回收站没收下（返回码不是 0）：报错，原因挂在 cause 上', async () => {
    const p = make('c.txt');
    const { run } = fakeRun({ code: 32, gone: false });
    await assert.rejects(createTrash({ recycleRun: run })(p), (e) => e.message === MSG && /回收站没收下（32）/.test(e.cause));
    assert.ok(fs.existsSync(p));
  });

  test('送的那一步出错（PowerShell 没跑成之类）：报错，原来的错挂在 cause 上', async () => {
    const p = make('d.txt');
    const boom = new Error('送回收站没成：退出码 1');
    const { run } = fakeRun({ fail: boom });
    await assert.rejects(createTrash({ recycleRun: run })(p), (e) => e.message === MSG && e.cause === boom);
    assert.ok(fs.existsSync(p));
  });

  test('东西已经不在了：不送，回 null', async () => {
    const { run, calls } = fakeRun();
    assert.equal(await createTrash({ recycleRun: run })(path.join(TMP, '没有这个.txt')), null);
    assert.deepEqual(calls, []);
  });
});

describe('给了 trashDir：挪进那个文件夹，不碰回收站', () => {
  test('挪进去，名字前面加上时间；回新的位置；recycle.js 一次也不叫', async () => {
    const p = make('第2集.json', '{"rev":1}');
    const dir = path.join(TMP, '替身回收站');
    const { run, calls } = fakeRun();
    const c = countSend();
    let to;
    try {
      to = await createTrash({ trashDir: dir, recycleRun: run })(p);
    } finally { c.restore(); }
    assert.equal(path.dirname(to), dir);
    assert.match(path.basename(to), /^\d{8}-\d{6}_第2集\.json$/);
    assert.equal(fs.readFileSync(to, 'utf8'), '{"rev":1}');
    assert.ok(!fs.existsSync(p));
    assert.deepEqual(c.seen, []);
    assert.deepEqual(calls, []);
  });

  test('同一秒里同名的再来一个：不盖掉前一个', async () => {
    const dir = path.join(TMP, '替身回收站2');
    const trash = createTrash({ trashDir: dir });
    const a = await trash(make('同名.txt', '一'));
    const b = await trash(make('同名.txt', '二'));
    assert.notEqual(a, b);
    assert.deepEqual([fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8')], ['一', '二']);
  });
});

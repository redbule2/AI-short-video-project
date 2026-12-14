// F2：任务记录 jobs.json 读不出来时，先改名成 jobs.坏的.<时间>.json 留着，再写新的（规格 18.1 第 8 条，任务这一半）
// 用真的 store（临时目录），假 runAI，不调 Claude。
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createStore } from '../../改编工作台/server/lib/store.mjs';
import { createJobs } from '../../改编工作台/server/ai/jobs.mjs';
import { importToProject } from '../../改编工作台/server/lib/importer.mjs';

const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });

test('jobs.json 坏了：坏的那份改名留着（内容一个字不动），再写新的；黑窗口记一句人话', async () => {
  const TMP = await fsp.mkdtemp(path.join(TMP_ROOT, 'f2-jobsfile-'));
  try {
    const store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash') });
    const { project } = await importToProject(store, { buf: Buffer.from('第一章 起\n' +'海边的灯塔一闪一闪，渔船慢慢靠了岸。'.repeat(20), 'utf8'), fileName: '坏任务记录.txt' });
    const pid = project.id;
    const file = store.paths(pid).jobs;
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const broken = '{"jobs":[{"id":"j_old1","pid":"' + pid + '","type":"write","state":"paused","progress":{"done":2,"total":5,"doneIds":["e1","e2"]}},{"id":"j_ol';
    await fsp.writeFile(file, broken, 'utf8');
    const logs = [];
    const jobs = createJobs({ store, bus: new EventEmitter(), settings: { get: () => ({ engine: 'mock' }) }, runAI: async () => ({ json: {} }), log: (...a) => logs.push(a.join(' ')) });
    jobs.register('echo', async () => ({ ok: 1 }));
    assert.deepEqual(await jobs.list(pid), []);
    const dir = path.dirname(file);
    const kept = (await fsp.readdir(dir)).filter((n) => /^jobs\.坏的\..+\.json$/.test(n));
    assert.equal(kept.length, 1, '坏的那份改名留着：' + (await fsp.readdir(dir)).join(' '));
    assert.equal(await fsp.readFile(path.join(dir, kept[0]), 'utf8'), broken, '内容一个字不动');
    assert.ok(logs.some((l) => l.includes('任务记录读不出来') && l.includes(kept[0])), logs.join('\n'));
    // 再跑一个任务：写的是新的 jobs.json，留着的那份不动
    const j = await jobs.add(pid, 'echo', {});
    for (let i = 0; i < 200 && (await jobs.get(j.id)).state !== 'done'; i++) await new Promise((r) => setTimeout(r, 5));
    await jobs.flush();
    const fresh = JSON.parse(await fsp.readFile(file, 'utf8'));
    assert.equal(fresh.jobs.length, 1);
    assert.equal(await fsp.readFile(path.join(dir, kept[0]), 'utf8'), broken);
    await jobs.close();
  } finally {
    await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

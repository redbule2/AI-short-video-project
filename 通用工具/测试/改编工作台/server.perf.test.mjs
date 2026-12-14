// 性能：现造一本 100 万字、400 章的假小说，导入不超过 3 秒，搜索不超过 300ms
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../../改编工作台/server/lib/store.mjs';
import { importToProject, searchProject } from '../../改编工作台/server/lib/importer.mjs';

const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const TMP = path.join(TMP_ROOT, `F1-perf-${process.pid}`);

const SENTENCES = [
  '雾从海面上漫过来，把整条老街都吞了进去。',
  '修理铺的灯还亮着，烙铁尖上冒着细细的白烟。',
  '她把信纸翻过来，对着台灯看了很久。',
  '码头那边传来一声汽笛，又长又闷。',
  '阿婆端着一碗面出来，面上卧着一个荷包蛋。',
  '灯塔的光一闪一闪，闪三下，停一会儿。',
  '潮水退下去，礁石上长满了滑溜溜的海藻。',
  '他没有回头，只是把手里的纸攥得更紧了。',
];
const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
function cnNum(n) {
  // 1..999 → 中文
  const h = Math.floor(n / 100); const t = Math.floor((n % 100) / 10); const u = n % 10;
  let s = '';
  if (h) s += CN[h] + '百';
  if (t) s += (t === 1 && !h ? '' : CN[t]) + '十';
  else if (h && u) s += '零';
  if (u) s += CN[u];
  return s;
}

function bigNovel(chapters = 400, perChapter = 2500) {
  const parts = [];
  let k = 0;
  for (let c = 1; c <= chapters; c++) {
    if (c % 100 === 1) parts.push(`第${cnNum(Math.ceil(c / 100))}卷 第${Math.ceil(c / 100)}部分`);
    parts.push(`第${cnNum(c)}章 雾里的第${c}夜`);
    let n = 0;
    let para = '　　';
    while (n < perChapter) {
      const s = SENTENCES[k++ % SENTENCES.length];
      para += s; n += s.length;
      if (para.length > 120) { parts.push(para); para = '　　'; }
    }
    if (para.trim()) parts.push(para);
    if (c === 397) parts.push('　　她在抽屉底下找到一枚生锈的铜纽扣。');
  }
  return parts.join('\r\n');
}

let store;
before(async () => {
  await fsp.mkdir(TMP, { recursive: true });
  store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash') });
});
after(async () => { await fsp.rm(TMP, { recursive: true, force: true }); });

test('100 万字导入 ≤ 3 秒，搜索 ≤ 300ms', async () => {
  const text = bigNovel();
  assert.ok(text.length >= 1_000_000, `只有 ${text.length} 字`);
  const buf = Buffer.from(text, 'utf8');
  const t0 = performance.now();
  const out = await importToProject(store, { buf, fileName: '百万字.txt' });
  const importMs = performance.now() - t0;
  assert.equal(out.chapters.count, 400);
  assert.equal(out.chapters.volumes, 4);
  assert.ok(importMs <= 3000, `导入用了 ${Math.round(importMs)}ms`);

  // 第一次搜索（要从磁盘读）和之后的搜索都要在 300ms 内
  const pid = out.project.id;
  const t1 = performance.now();
  const r1 = await searchProject(store, pid, '铜纽扣');
  const firstMs = performance.now() - t1;
  assert.equal(r1.total, 1);
  assert.equal(r1.hits[0].no, 397);
  const t2 = performance.now();
  const r2 = await searchProject(store, pid, '荷包蛋');
  const secondMs = performance.now() - t2;
  assert.ok(r2.total > 1000);
  assert.equal(r2.hits.length, 50);
  assert.ok(firstMs <= 300, `第一次搜索用了 ${Math.round(firstMs)}ms`);
  assert.ok(secondMs <= 300, `第二次搜索用了 ${Math.round(secondMs)}ms`);
  console.log(`导入 ${Math.round(importMs)}ms，搜索 ${Math.round(firstMs)}ms / ${Math.round(secondMs)}ms`);
});

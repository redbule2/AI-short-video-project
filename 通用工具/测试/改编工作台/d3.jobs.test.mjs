// D3：任务条 / 任务抽屉暂停时显示服务端给的说明；做完的任务不留最后一步的说明
import test from 'node:test';
import assert from 'node:assert/strict';
import { pauseNote, PAUSED_DEFAULT, metaText } from '../../改编工作台/js/views/jobs.js';

const paused = (note) => ({ state: 'paused', progress: { done: 3, total: 10, note } });

test('暂停：服务端给的说明照显示', () => {
  for (const n of ['正在收尾，手上这几章读完就停', '正在收尾，马上停', '已暂停', 'Claude 那边让等一等，30 秒后接着干',
    'Claude 的额度用完了或者太忙，先停在这儿。过一会儿点「继续」，做过的不会重做。']) assert.equal(pauseNote(paused(n)), n);
});

test('暂停：暂停前最后一步的进度不当说明', () => {
  for (const n of ['第 3 章', '第3–4章', '正在读第 1–4 章', '正在写第 2 集', '', undefined]) assert.equal(pauseNote(paused(n)), PAUSED_DEFAULT, String(n));
});

test('抽屉里：暂停照常带进度，做完的不留最后一步的说明', () => {
  assert.match(metaText(paused('已暂停')), /^已暂停 · 做到 3 \/ 10$/);
  const done = { state: 'done', progress: { done: 10, total: 10, note: '正在整理人物' }, endedAt: '2026-12-12 08:00:00' };
  assert.doesNotMatch(metaText(done), /正在整理人物/);
  assert.match(metaText(done), /^做完了/);
});

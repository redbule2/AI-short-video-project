'use strict';
/* .agents/skills/antigravity-chat：拆回复、找项目、挑后台、读参数（不用开 Antigravity） */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const A = require('../../.agents/skills/antigravity-chat/antigravity-chat.cjs');

// 拼 protobuf：[[字段号, 数字|字符串|子消息数组], …]
function pb(list) {
  const vint = n => { const o = []; do { let x = n % 128; n = Math.floor(n / 128); if (n) x |= 128; o.push(x); } while (n); return Buffer.from(o); };
  return Buffer.concat(list.map(([f, v]) => {
    if (typeof v === 'number') return Buffer.concat([vint(f * 8), vint(v)]);
    const b = Array.isArray(v) ? pb(v) : Buffer.from(v);
    return Buffer.concat([vint(f * 8 + 2), vint(b.length), b]);
  }));
}
const step = (idx, step_type, payload, error_details = null) => ({ idx, step_type, step_payload: pb(payload), error_details });
// 回复步：5 是步骤自己的记录（里面也有 20.1，不能认错），20 才是回复
const reply = (idx, t) => step(idx, 15, [[1, 15], [4, 3], [5, [[20, [[1, '轨迹号']]]]], [20, [[1, t], [8, t]]]]);

test('拆 protobuf：顺着字段号取字，坏的不硬拆', () => {
  const b = pb([[1, 15], [5, [[20, [[1, 'x']]]]], [20, [[3, '想法'], [1, '收到']]]]);
  assert.equal(A.text(b, 20, 1), '收到');
  assert.equal(A.text(b, 5, 20, 1), 'x');
  assert.equal(A.text(b, 20, 9), '');
  assert.equal(A.fields(Buffer.from([0x0a, 0x05, 0x41])), null);
});

test('回复取发话之后最后一句有字的', () => {
  const rows = [
    step(0, 14, [[19, [[2, '第一句']]]]),
    step(1, 15, [[20, [[3, '只在想'], [7, [[2, 'read_file']]]]]]), // 只调工具、没写字
    step(2, 132, [[140, [[1, '读文件']]]]),
    reply(3, '做完了'),
    step(4, 101, [[114, [[4, [[4, '接着说']]]]]]),
    reply(5, '好的'),
  ];
  assert.equal(A.replyAfter(rows, -1), '好的');
  assert.equal(A.replyAfter(rows.slice(0, 4), -1), '做完了');
  assert.equal(A.replyAfter(rows.slice(0, 3), -1), '');
  assert.equal(A.replyAfter(rows, 5), '');
});

test('没回复时把出错的字带回来', () => {
  const rows = [step(0, 14, [[19, [[2, '问']]]]), step(1, 15, [], Buffer.from('\x0a\x08额度用完了'))];
  assert.match(A.errorAfter(rows, -1), /额度用完了/);
  assert.equal(A.errorAfter(rows, 1), '');
});

test('文件夹对项目：取最贴身的工作区，编码过的路径也认', () => {
  const rows = [
    { project_id: 'P1', workspace_uris: JSON.stringify(['file:///e%3A/AI%E7%9F%AD%E8%A7%86%E9%A2%91%E9%A1%B9%E7%9B%AE/%E9%80%9A%E7%94%A8%E5%B7%A5%E5%85%B7']), last_modified_time: '2026-12-01 10:00:00' },
    { project_id: 'P2', workspace_uris: JSON.stringify(['file:///e:/AI短视频项目']), last_modified_time: '2026-12-01 11:00:00' },
    { project_id: 'P3', workspace_uris: JSON.stringify(['file:///e:/AI短视频项目']), last_modified_time: '2026-12-01 09:00:00' },
    { project_id: '', workspace_uris: '', last_modified_time: '2026-12-01 12:00:00' },
  ];
  assert.equal(A.projectFor('E:\\AI短视频项目\\通用工具', rows).id, 'P1');
  assert.equal(A.projectFor('E:/AI短视频项目/通用工具/测试/', rows).id, 'P1');
  assert.equal(A.projectFor('E:/AI短视频项目/项目/童晓晓', rows).id, 'P2');
  assert.equal(A.projectFor('E:/AI短视频项目/通用工具2', rows).id, 'P2'); // 名字开头一样不算在里面
  assert.equal(A.projectFor('D:/别处', rows), null);
});

test('挑后台：进程活着、口令齐全，新的在前', () => {
  const list = [
    { pid: 1, httpPort: 10, csrfToken: 'a', mtime: 100 },
    { pid: 2, httpPort: 20, csrfToken: 'b', mtime: 300 },
    { pid: 3, httpPort: 30, csrfToken: 'c', mtime: 200 },
    { pid: 4, httpPort: 40, mtime: 400 },
    null,
  ];
  assert.deepEqual(A.liveHubs(list, pid => pid !== 3).map(h => h.pid), [2, 1]);
});

test('读参数', () => {
  assert.deepEqual(A.parseArgs(['read']), { cmd: 'read', thread: 'last' });
  assert.deepEqual(A.parseArgs(['read', 'abc']), { cmd: 'read', thread: 'abc' });
  const o = A.parseArgs(['--thread', 'last', '--model', 'pro', '--title', '【药膳鸡 · 试 · 一句】', '--no-wait', '你好', '世界']);
  assert.equal(o.thread, 'last');
  assert.equal(o.model, 'pro');
  assert.equal(o.title, '【药膳鸡 · 试 · 一句】');
  assert.equal(o.wait, false);
  assert.deepEqual(o.words, ['你好', '世界']);
  assert.equal(A.parseArgs(['--timeout', '60', '-f', '-']).timeout, 60);
  assert.throws(() => A.parseArgs(['--cwd']));
  assert.throws(() => A.parseArgs(['--timeout', '零']));
});

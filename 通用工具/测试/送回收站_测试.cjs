'use strict';
/* 送回收站（2026-12-08 他定：没出片的提示词删掉、没出片那一版用过的批注，不进历史记录，送回收站；.agents/skills/annotate-live/recycle.js）。
   平常不真送（换成假的 run）：只在临时文件夹里建、删文件。真送一回：ANTOU_REAL_BIN=1 node --test 通用工具/测试/送回收站_测试.cjs */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { send } = require('../../.agents/skills/annotate-live/recycle.js');

const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), '送回收站测试-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('送完看原处：没了算送走，还在的照返回码说为什么；同一样只送一回，空的不叫', async t => {
  const d = tmp(t), a = path.join(d, '1-5.txt'), b = path.join(d, '1-5_写稿.json'), c = path.join(d, '1-5_批注截图');
  fs.writeFileSync(a, '字'); fs.writeFileSync(b, '{}'); fs.mkdirSync(c);
  const calls = [];
  const run = async list => { calls.push(list); fs.rmSync(a); fs.rmSync(c, { recursive: true }); return [0, 2, 0]; };   // b 没送走（返回码 2）
  const r = await send([a, b, c, a], run);
  assert.deepEqual(calls, [[a, b, c]]);
  assert.deepEqual(r, { 送走: [a, c], 没送走: [{ path: b, why: '回收站没收下（2）' }] });
  const r2 = await send([b], async () => [0]);   // 说送成了、原处还在：不算
  assert.deepEqual(r2.没送走, [{ path: b, why: '原处还在' }]);
  let called = false;
  assert.deepEqual(await send([], async () => { called = true; return []; }), { 送走: [], 没送走: [] });
  assert.equal(called, false);
});

test('真送一回（ANTOU_REAL_BIN=1 才跑）：中文路径、文件和文件夹都进回收站，原处没了', { skip: process.env.ANTOU_REAL_BIN !== '1' || process.platform !== 'win32' }, async t => {
  const d = path.join(tmp(t), '中文 文件夹'), f = path.join(d, '试一下_回收站.txt'), sub = path.join(d, '1-5_批注截图');
  fs.mkdirSync(sub, { recursive: true }); fs.writeFileSync(f, '字'); fs.writeFileSync(path.join(sub, 'a.png'), 'x');
  const r = await send([f, sub]);
  assert.deepEqual(r, { 送走: [f, sub], 没送走: [] });
  assert.equal(fs.existsSync(f) || fs.existsSync(sub), false);
});

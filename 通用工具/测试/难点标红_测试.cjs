'use strict';
/* 公用/难点标红.js：〖〗括起来的难点，写稿页画红、出片去括号 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const H = require('../公用/难点标红.js');

test('出片去括号：括号里的字照留，别的一字不动', () => {
  const t = '镜头2：中景。〖一道弹着线从左扫到右，扫到谁谁倒飞〗；后面一排冲上来。<机炮连射声>，{冲啊}【字幕】';
  assert.equal(H.strip(t), '镜头2：中景。一道弹着线从左扫到右，扫到谁谁倒飞；后面一排冲上来。<机炮连射声>，{冲啊}【字幕】');
  assert.equal(H.strip('没有记号的稿\r\n第二行'), '没有记号的稿\r\n第二行');
  assert.equal(H.strip('多出来的〗半个〖也去掉'), '多出来的半个也去掉');
  assert.equal(H.strip(null), '');
});

test('有没有记号', () => {
  assert.equal(H.has('〖难点〗'), true);
  assert.equal(H.has('只剩半个〗'), true);
  assert.equal(H.has('【生成目标】〔待填〕'), false);
});

test('难点的位置：一对一对认，含两头括号；没配上的半个不画', () => {
  const t = '甲〖乙丙〗丁〖戊〗己〗庚〖辛';
  assert.deepEqual(H.spans(t), [{ s: 1, e: 5 }, { s: 6, e: 9 }]);
  assert.equal(t.slice(1, 5), '〖乙丙〗');
  assert.deepEqual(H.spans('一行里没有'), []);
  assert.deepEqual(H.spans('〖跨\n行〗'), [{ s: 0, e: 5 }]);
});

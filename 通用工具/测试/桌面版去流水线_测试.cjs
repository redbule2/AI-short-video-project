'use strict';
/* 小说改编送好剧本以后点「去流水线看」：页面叫 window.desk.openFlow(项目名)，壳子把「流水线」换到那个项目的总览 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const DESK = path.join(__dirname, '../桌面版');
const { flowQuery } = require(path.join(DESK, 'lib/routes.js'));

test('带着项目打开流水线：网址后面接 ?p=项目名，空的什么也不接', () => {
  assert.equal(flowQuery('赛博龙王'), '?p=' + encodeURIComponent('赛博龙王'));
  assert.equal(flowQuery('  a b&c#d  '), '?p=a%20b%26c%23d');
  for (const none of ['', '   ', null, undefined]) assert.equal(flowQuery(none), '');
});

test('页面这头：desk.openFlow 只把项目名（转成字）发给壳子', () => {
  const sent = [];
  let desk;
  const electron = {
    contextBridge: { exposeInMainWorld(name, api) { if (name === 'desk') desk = api; } },
    ipcRenderer: { sendSync: () => null, on() {}, send: (...a) => sent.push(a), invoke: async () => null },
  };
  vm.runInNewContext(fs.readFileSync(path.join(DESK, 'preload.js'), 'utf8'), { require: () => electron });
  desk.openFlow('赛博龙王');
  desk.openFlow();
  assert.deepEqual(sent, [['desk:open-flow', '赛博龙王'], ['desk:open-flow', '']]);
});

test('壳子这头：只认「小说改编」那一页发来的', () => {
  const main = fs.readFileSync(path.join(DESK, 'main.js'), 'utf8');
  const line = main.split('\n').find(l => l.includes("ipcMain.on('desk:open-flow'"));
  assert.ok(line, 'main.js 里接了 desk:open-flow');
  assert.match(line, /if \(from\(e, find\('adapt'\)\.页\)\) openFlow\(project\)/);
});

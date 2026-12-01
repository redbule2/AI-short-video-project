'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const preload = fs.readFileSync(path.join(__dirname, '../桌面版/preload.js'), 'utf8');
const flow = '/通用工具/流水线/剧本.html';

function page(pathname = flow, authorized = true) {
  const listeners = new Map();
  const timers = [];
  const messages = [];
  let observer;
  const root = {
    dataset: {}, isConnected: true, scrollLeft: 0, scrollTop: 0,
    append(node) { document.body = node; },
  };
  const input = {
    value: '还没保存的字', selectionStart: 2, selectionEnd: 4, scrollLeft: 0, scrollTop: 50,
    focus() { document.activeElement = this; },
  };
  const body = { querySelectorAll: () => [input], contains: el => el === input };
  const document = {
    location: new URL(encodeURI(pathname), 'http://127.0.0.1:8766'),
    documentElement: root, body, activeElement: null, scrollingElement: root, readyState: 'loading',
    getElementById: () => null,
    addEventListener: (name, fn) => listeners.set(name, fn),
  };
  const electron = {
    contextBridge: { exposeInMainWorld() {} },
    ipcRenderer: { sendSync: () => authorized ? { 名: '', 纸面: false } : null, on() {} },
  };
  vm.runInNewContext(preload, {
    require: () => electron,
    document,
    console: { error: message => messages.push(message) },
    setTimeout: fn => timers.push(fn),
    MutationObserver: class {
      constructor(fn) { this.fn = fn; }
      observe(target, options) {
        assert.equal(target, root);
        assert.equal(options.childList, true);
        observer = this.fn;
      }
    },
  });
  return {
    root, body, input, document, messages,
    emit(name, event) { listeners.get(name)?.(event); },
    changeBody(node) { document.body = node; observer?.(); },
    flush() { for (const step of timers.splice(0)) step(); },
  };
}

test('流水线内容区被移除后，挂回原内容区并恢复输入、选区、光标和滚动', () => {
  const p = page();
  p.emit('DOMContentLoaded');
  p.input.focus();
  p.emit('focusin', { target: p.input });
  p.emit('scroll', { target: p.input });
  p.root.scrollTop = 30;
  p.emit('scroll', { target: p.document });
  p.changeBody(null);
  p.document.activeElement = null;
  p.input.scrollTop = 0;
  p.root.scrollTop = 0;
  assert.equal(p.document.body, null); // 先让浏览器把被拆下的 iframe 收尾
  p.flush();
  assert.equal(p.document.body, p.body);
  assert.equal(p.document.activeElement, p.input);
  assert.deepEqual([p.input.value, p.input.selectionStart, p.input.selectionEnd], ['还没保存的字', 2, 4]);
  assert.equal(p.input.scrollTop, 50);
  assert.equal(p.root.scrollTop, 30);
  assert.equal(p.messages.length, 1);
});

test('页面已有替换后的内容区时，以新内容区为准；页面卸下时不恢复', () => {
  const p = page();
  p.emit('DOMContentLoaded');
  const replacement = { querySelectorAll: () => [], contains: () => false };
  p.changeBody(replacement);
  p.flush();
  assert.equal(p.messages.length, 0);
  p.changeBody(null);
  p.flush();
  assert.equal(p.document.body, replacement);
  p.changeBody(null);
  p.root.isConnected = false;
  p.flush();
  assert.equal(p.document.body, null);
  assert.equal(p.messages.length, 1);
});

test('只保护桌面版认可的流水线页面', () => {
  for (const p of [page('/通用工具/桌面版/页面/登录.html'), page(flow, false)]) {
    p.emit('DOMContentLoaded');
    p.changeBody(null);
    p.flush();
    assert.equal(p.document.body, null);
    assert.equal(p.messages.length, 0);
  }
});

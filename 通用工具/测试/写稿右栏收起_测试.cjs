'use strict';
/* 公用/写稿右栏收起.js：写稿页右栏「AI 建议与参考」收起、展开（2026-12-01 他说希望可以收起来，别一直占地方）。
   一份假的页面：只够它用的几样（body 的 class、#rail、标题、h()、localStorage），在 node 里跑真的脚本 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const CODE = fs.readFileSync(path.join(__dirname, '..', '公用', '写稿右栏收起.js'), 'utf8');

class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.className = ''; this.attrs = {}; this.listeners = {}; this.hidden = false; this.textContent = ''; this.title = ''; }
  get classList() {
    const el = this, list = () => el.className.split(/\s+/).filter(Boolean);
    return {
      contains: c => list().includes(c),
      toggle: (c, force) => { const has = list().includes(c), want = force === undefined ? !has : !!force; if (want !== has) el.className = (want ? [...list(), c] : list().filter(x => x !== c)).join(' '); return want; },
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; if (k === 'title') this.title = String(v); }
  addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn({ target: this }); }
  append(...ns) { for (const n of ns) this.children.push(n); }
}

/* 一页：#rail 里一个标题。load 跑一遍真的脚本；saved 是这台电脑上记着的（null＝没记过），broken＝存不了也读不了 */
function load({ width = 1500, saved = null, broken = false } = {}) {
  const body = new El('body'), rail = new El('aside'), title = new El('div'), store = new Map();
  title.className = 'rail-title'; rail.append(title);
  if (saved != null) store.set('antou:write:rail', saved);
  const h = (tag, attrs, ...kids) => {
    const el = new El(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...kids);
    return el;
  };
  const localStorage = {
    getItem: k => { if (broken) throw new Error('不让读'); return store.has(k) ? store.get(k) : null; },
    setItem: (k, v) => { if (broken) throw new Error('不让存'); store.set(k, String(v)); },
  };
  let grew = 0;
  const document = {
    body,
    getElementById: id => id === 'rail' ? rail : null,
    querySelector: sel => sel === '#rail .rail-title' ? title : null,
  };
  const window = {};
  vm.runInNewContext(CODE, { window, document, localStorage, innerWidth: width, h, regrow: () => { grew++; } }, { filename: '写稿右栏收起.js' });
  const R = window.RailFold;
  R.init();
  const fold = () => body.classList.contains('norail');
  const btn = () => title.children.find(c => c.tagName === 'BUTTON');
  const strip = () => rail.children.find(c => c.className === 'rail-strip');
  const badge = () => strip().children.find(c => c.tagName === 'EM');
  return { R, fold, btn, strip, badge, title, rail, saved: () => store.get('antou:write:rail') ?? null, grew: () => grew };
}

test('没点过：宽窗格展开，窄窗格（不到 1040）先收起；打开时不记', () => {
  const wide = load({ width: 1500 });
  assert.equal(wide.fold(), false);
  assert.equal(wide.saved(), null);
  assert.equal(load({ width: 1039 }).fold(), true);
  assert.equal(load({ width: 1040 }).fold(), false);
});

test('点过的照点的，不看窗格宽窄', () => {
  assert.equal(load({ width: 1500, saved: 'fold' }).fold(), true);
  assert.equal(load({ width: 900, saved: 'open' }).fold(), false);
});

test('标题上「收起」：收起、记下、文字框重新撑高；窄边点一下展开、记下', () => {
  const p = load();
  assert.deepEqual(p.btn().children, ['收起']);
  const before = p.grew();
  p.btn().click();
  assert.equal(p.fold(), true);
  assert.equal(p.saved(), 'fold');
  assert.ok(p.grew() > before);
  p.strip().click();
  assert.equal(p.fold(), false);
  assert.equal(p.saved(), 'open');
});

test('跳到右栏某一页（加减镜头）：收着就展开，这一下不记', () => {
  const p = load({ saved: 'fold' });
  p.R.open();
  assert.equal(p.fold(), false);
  assert.equal(p.saved(), 'fold');
  p.R.open();   // 已经展开着：什么也不变
  assert.equal(p.fold(), false);
});

test('窄边上标 AI 批注还剩几条：0 条不摆', () => {
  const p = load({ saved: 'fold' });
  assert.equal(p.badge().hidden, true);
  p.R.mark(3);
  assert.equal(p.badge().hidden, false);
  assert.equal(p.badge().textContent, '3');
  assert.match(p.badge().title, /3 条没处理/);
  p.R.mark(0);
  assert.equal(p.badge().hidden, true);
});

test('打开两回不多出按钮；这台电脑存不了也照默认走、不报错', () => {
  const p = load();
  p.R.init();
  assert.equal(p.title.children.filter(x => x.tagName === 'BUTTON').length, 1);
  assert.equal(p.rail.children.filter(x => x.className === 'rail-strip').length, 1);
  const b = load({ width: 900, broken: true });
  assert.equal(b.fold(), true);
  b.strip().click();
  assert.equal(b.fold(), false);
});

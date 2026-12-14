'use strict';
/* 公用/界面.js（window.UI）、公用/底座.js（window.Base）：各页共用的那一套小部件。
   12-14 小说改编并进来，照它要的加了一些（h 的数组 class、对象 style/dataset、驼峰事件；提示条的按钮、停多久、最多三条；
   对话框的 ×、关不掉、焦点、Tab 只在框里转；多行的问话框；菜单；图标；LINK.req 的 status/body/plain/signal；debounce 的 cancel/flush；lsGet/lsSet）。
   守两样：新加的照说的那样；老的写法、老的样子一样不变（各页、写稿页、项目管理都在用）。
   一份假的页面（只够这两个文件用：元素、事件、焦点、几种选择器）和一只假钟，在 node 里跑真的脚本；不开服务、不碰网络和真项目。
   node --test 通用工具/测试/公用界面_测试.cjs */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const KIT = path.join(__dirname, '..', '公用');
const CODE = { base: fs.readFileSync(path.join(KIT, '底座.js'), 'utf8'), ui: fs.readFileSync(path.join(KIT, '界面.js'), 'utf8') };

/* ---------- 假的页面 ---------- */
const kebab = s => s.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
class Ev {
  constructor(type, o = {}) { Object.assign(this, o); this.type = type; this.bubbles = !!o.bubbles; this.cancelable = !!o.cancelable; this.defaultPrevented = false; this._stop = this._now = false; }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
  stopImmediatePropagation() { this._stop = this._now = true; }
}
class Target {
  constructor() { this._ls = {}; }
  addEventListener(t, fn, o) { const cap = o === true || !!(o && o.capture); if (!(this._ls[t] || []).some(l => l.fn === fn && l.cap === cap)) (this._ls[t] = this._ls[t] || []).push({ fn, cap }); }
  removeEventListener(t, fn, o) { const cap = o === true || !!(o && o.capture); this._ls[t] = (this._ls[t] || []).filter(l => !(l.fn === fn && l.cap === cap)); }
  _fire(e, pick) { for (const l of (this._ls[e.type] || []).slice()) { if (!pick(l)) continue; e.currentTarget = this; l.fn.call(this, e); if (e._now) return; } }
  dispatchEvent(e) { e.target = this; this._fire(e, () => true); return !e.defaultPrevented; }   // window 这一类：只有自己
}
class FNode extends Target {
  constructor(doc) { super(); this.ownerDocument = doc; this.parentNode = null; this.childNodes = []; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument; }
  append(...ns) { for (let n of ns) { if (!(n instanceof FNode)) n = this.ownerDocument.createTextNode(String(n)); if (n.parentNode) n.remove(); n.parentNode = this; this.childNodes.push(n); } }
  appendChild(n) { this.append(n); return n; }
  remove() {
    const p = this.parentNode; if (!p) return;
    p.childNodes.splice(p.childNodes.indexOf(this), 1); this.parentNode = null;
    const d = this.ownerDocument; if (d && this.contains(d.activeElement)) d.activeElement = d.body;
  }
  replaceWith(n) { const p = this.parentNode; if (!p) return; if (n.parentNode) n.remove(); p.childNodes.splice(p.childNodes.indexOf(this), 1, n); n.parentNode = p; this.parentNode = null; }
  replaceChildren(...ns) { for (const c of this.childNodes.slice()) c.remove(); this.append(...ns); }
  contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; }
  get textContent() { return this.childNodes.map(c => c.textContent).join(''); }
  set textContent(v) { for (const c of this.childNodes.slice()) c.remove(); if (v != null && v !== '') this.append(String(v)); }
  dispatchEvent(e) {
    e.target = this;
    const up = []; for (let n = this.parentNode; n; n = n.parentNode) up.push(n);
    if (this.isConnected) up.push(this.ownerDocument.defaultView);
    for (const n of up.slice().reverse()) { n._fire(e, l => l.cap); if (e._stop) return !e.defaultPrevented; }
    this._fire(e, l => l.cap); if (!e._now) this._fire(e, l => !l.cap);
    if (e.bubbles && !e._stop) for (const n of up) { n._fire(e, l => !l.cap); if (e._stop) break; }
    return !e.defaultPrevented;
  }
}
class FText extends FNode { constructor(doc, t) { super(doc); this.data = t; } get textContent() { return this.data; } set textContent(v) { this.data = String(v); } }
/* 选择器：标签、#id、.class、[属性]、[属性="值"]、:not(…)、:disabled，空格和 > 两种接法，逗号分开几种 */
function compound(s) {
  const ps = [], re = /^(\*|[a-zA-Z][\w-]*)|^#([\w-]+)|^\.([\w-]+)|^\[([\w-]+)(?:=(?:"([^"]*)"|([^\]]*)))?\]|^:not\(([^)]*)\)|^:([\w-]+)/;
  for (let i = 0; i < s.length;) {
    const m = re.exec(s.slice(i)); if (!m) throw new Error('假页面不认这个选择器：' + s);
    i += m[0].length;
    if (m[1]) { if (m[1] !== '*') { const t = m[1].toUpperCase(); ps.push(el => el.tagName === t); } }
    else if (m[2]) ps.push(el => el.id === m[2]);
    else if (m[3]) ps.push(el => el.classList.contains(m[3]));
    else if (m[4]) { const v = m[5] !== undefined ? m[5] : m[6]; ps.push(el => el.hasAttribute(m[4]) && (v === undefined || el.getAttribute(m[4]) === v)); }
    else if (m[7] !== undefined) { const f = compound(m[7]); ps.push(el => !f(el)); }
    else if (m[8] === 'disabled') ps.push(el => !!el.disabled);
    else throw new Error('假页面不认 :' + m[8]);
  }
  return el => ps.every(p => p(el));
}
function complex(s) {
  const steps = [], parts = s.trim().split(/\s*(>)\s*|\s+/).filter(x => x !== undefined && x !== '');
  let comb = ' ';
  for (const p of parts) { if (p === '>') { comb = '>'; continue; } steps.push({ comb, f: compound(p) }); comb = ' '; }
  const at = (el, i) => {
    if (!(el instanceof FEl) || !steps[i].f(el)) return false;
    if (i === 0) return true;
    if (steps[i].comb === '>') return at(el.parentNode, i - 1);
    for (let p = el.parentNode; p instanceof FEl; p = p.parentNode) if (at(p, i - 1)) return true;
    return false;
  };
  return el => at(el, steps.length - 1);
}
function selectAll(root, sel) {
  const fs_ = sel.split(',').map(complex), out = [];
  const walk = n => { for (const c of n.childNodes) if (c instanceof FEl) { if (fs_.some(f => f(c))) out.push(c); walk(c); } };
  walk(root);
  return out;
}
function makeStyle() {
  const props = {};
  const st = {
    setProperty(k, v) { props[k] = String(v); }, getPropertyValue(k) { return props[k] || ''; },
    get cssText() { return Object.entries(props).map(([k, v]) => k + ': ' + v).join('; '); },
    set cssText(v) { for (const k in props) delete props[k]; for (const d of String(v).split(';')) { const i = d.indexOf(':'); if (i > 0) props[d.slice(0, i).trim()] = d.slice(i + 1).trim(); } },
  };
  return new Proxy(st, {
    get: (t, k) => (k in t ? t[k] : typeof k === 'string' ? props[kebab(k)] || '' : undefined),
    set: (t, k, v) => { if (k === 'cssText') t.cssText = v; else props[kebab(k)] = String(v); return true; },
  });
}
class FEl extends FNode {
  constructor(doc, tag) {
    super(doc); this.tagName = tag.toUpperCase(); this._at = new Map(); this.style = makeStyle(); this.offsetWidth = 120; this.offsetHeight = 40; this.value = '';
    const el = this;
    this.dataset = new Proxy({}, {
      get: (t, k) => (typeof k === 'string' && el.hasAttribute('data-' + kebab(k)) ? el.getAttribute('data-' + kebab(k)) : undefined),
      set: (t, k, v) => { el.setAttribute('data-' + kebab(k), String(v)); return true; },
      has: (t, k) => el.hasAttribute('data-' + kebab(k)),
      deleteProperty: (t, k) => { el.removeAttribute('data-' + kebab(k)); return true; },
    });
  }
  get children() { return this.childNodes.filter(c => c instanceof FEl); }
  setAttribute(k, v) { this._at.set(k, String(v)); }
  getAttribute(k) { return this._at.has(k) ? this._at.get(k) : null; }
  hasAttribute(k) { return this._at.has(k); }
  removeAttribute(k) { this._at.delete(k); }
  get id() { return this.getAttribute('id') || ''; } set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') || ''; } set className(v) { this.setAttribute('class', v); }
  get title() { return this.getAttribute('title') || ''; } set title(v) { this.setAttribute('title', v); }
  get disabled() { return this.hasAttribute('disabled'); } set disabled(v) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get hidden() { return this.hasAttribute('hidden'); } set hidden(v) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get tabIndex() { return this.hasAttribute('tabindex') ? +this.getAttribute('tabindex') : -1; } set tabIndex(v) { this.setAttribute('tabindex', String(v)); }
  get classList() {
    const el = this, list = () => el.className.split(/\s+/).filter(Boolean);
    return {
      contains: c => list().includes(c),
      add: (...cs) => { el.className = [...new Set([...list(), ...cs])].join(' '); },
      remove: (...cs) => { el.className = list().filter(x => !cs.includes(x)).join(' '); },
      toggle: (c, f) => { const has = list().includes(c), want = f === undefined ? !has : !!f; if (want !== has) el.className = (want ? [...list(), c] : list().filter(x => x !== c)).join(' '); return want; },
    };
  }
  set innerHTML(v) { this.replaceChildren(); for (const m of String(v).matchAll(/<(\w+)((?:\s+[\w:-]+="[^"]*")*)\s*\/>/g)) { const c = new FEl(this.ownerDocument, m[1]); for (const a of m[2].matchAll(/([\w:-]+)="([^"]*)"/g)) c.setAttribute(a[1], a[2]); this.append(c); } }
  querySelector(s) { return selectAll(this, s)[0] || null; }
  querySelectorAll(s) { return selectAll(this, s); }
  get offsetParent() { if (!this.isConnected) return null; for (let n = this; n instanceof FEl; n = n.parentNode) if (n.hidden) return null; return this.parentNode; }
  getBoundingClientRect() { return { left: 40, top: 30, right: 160, bottom: 62, width: 120, height: 32 }; }
  focus() { if (this.disabled || !this.isConnected) return; this.ownerDocument._focus(this); }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument._focus(null); }
  click() { if (!this.disabled) this.dispatchEvent(new Ev('click', { bubbles: true, cancelable: true })); }
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
  select() { this.setSelectionRange(0, String(this.value).length); }
}
class FDoc extends FNode {
  constructor(win) {
    super(null); this.ownerDocument = this; this.defaultView = win;
    this.documentElement = new FEl(this, 'html'); this.head = new FEl(this, 'head'); this.body = new FEl(this, 'body');
    this.documentElement.append(this.head, this.body); this.append(this.documentElement); this.activeElement = this.body;
  }
  get isConnected() { return true; }
  createElement(t) { return new FEl(this, t); }
  createElementNS(ns, t) { return new FEl(this, t); }
  createTextNode(t) { return new FText(this, String(t)); }
  getElementById(id) { return selectAll(this, '#' + id)[0] || null; }
  querySelector(s) { return selectAll(this, s)[0] || null; }
  querySelectorAll(s) { return selectAll(this, s); }
  _focus(el) {
    const prev = this.activeElement; if (prev === el) return;
    this.activeElement = el || this.body;
    if (prev && prev !== this.body && prev.isConnected) prev.dispatchEvent(new Ev('focusout', { bubbles: true }));
    if (el) el.dispatchEvent(new Ev('focusin', { bubbles: true }));
  }
}
/* 假钟：setTimeout 排着，tick(毫秒) 往前走 */
function makeClock() {
  let now = 0, id = 0; const q = new Map();
  return {
    setTimeout: (fn, ms, ...a) => { const i = ++id; q.set(i, { at: now + Math.max(0, +ms || 0), fn, a }); return i; },
    clearTimeout: i => { q.delete(i); },
    tick(ms) {
      const end = now + ms;
      for (;;) {
        let nx = null; for (const [i, t] of q) if (t.at <= end && (!nx || t.at < nx[1].at)) nx = [i, t];
        if (!nx) break;
        q.delete(nx[0]); now = nx[1].at; nx[1].fn(...nx[1].a);
      }
      now = end;
    },
  };
}
const flush = () => new Promise(r => setImmediate(r));

/* 开一页：跑真的 底座.js、界面.js。fetch 换成 answer(url, init) 给的；localStorage 是一个 Map */
function page({ answer } = {}) {
  const clock = makeClock(), store = new Map(), calls = [];
  const win = new Target();
  const doc = new FDoc(win);
  const localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: k => { store.delete(k); } };
  const fetch = async (url, init) => { calls.push({ url, init }); if (!answer) throw new TypeError('Failed to fetch'); return answer(url, init); };
  Object.assign(win, {
    document: doc, localStorage, fetch, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, Node: FNode, Element: FEl,
    IntersectionObserver: class { observe() {} unobserve() {} }, location: { protocol: 'http:', search: '' }, URLSearchParams, innerWidth: 1280, innerHeight: 800,
    Core: {}, console,
  });
  win.window = win;
  vm.createContext(win);
  vm.runInContext(CODE.base, win, { filename: '底座.js' });
  vm.runInContext(CODE.ui, win, { filename: '界面.js' });
  const key = (k, o = {}, t) => { const e = new Ev('keydown', { key: k, bubbles: true, cancelable: true, ...o }); (t || doc.activeElement).dispatchEvent(e); return e; };
  const down = t => t.dispatchEvent(new Ev('mousedown', { bubbles: true, cancelable: true }));
  const masks = () => doc.querySelectorAll('#layer > .mask:not(.out)');
  const btn = (id, label = id) => { const b = win.UI.h('button', { id }, label); doc.body.append(b); return b; };
  return { win, doc, UI: win.UI, Base: win.Base, clock, store, calls, key, down, masks, btn };
}
/* 回话：fetch 给的那样 */
const reply = (status, body = '') => ({ ok: status >= 200 && status < 300, status, text: async () => body, json: async () => JSON.parse(body), headers: { get: () => null } });

/* ---------- h、add ---------- */
test('h：老写法照旧（class 字、style 字、事件、value/checked/disabled、true 写成空属性、null/false 不设、子节点摊开）', () => {
  const { UI } = page();
  let n = 0;
  const el = UI.h('div', { class: 'a b', style: 'color: red', id: 'x', 'data-v': '1', onclick: () => n++, flag: true, no: false, nul: null }, 'x', ['y', ['z', UI.h('b', null, 'k')]], null, undefined, false, '', 0);
  el.click();
  assert.equal(el.className, 'a b');
  assert.equal(el.style.color, 'red');
  assert.equal(el.getAttribute('data-v'), '1');
  assert.equal(el.getAttribute('flag'), '');
  assert.ok(!el.hasAttribute('no') && !el.hasAttribute('nul'));
  assert.equal(n, 1);
  assert.equal(el.textContent, 'xyzk0');
  const i = UI.h('input', { value: 'v', checked: 1, disabled: 0 });
  assert.equal(i.value, 'v'); assert.equal(i.checked, true); assert.equal(i.disabled, false);
  const p = UI.h('p');
  assert.equal(UI.add(p, ['a', [UI.h('i', null, 'b')], null]), p);
  assert.equal(p.textContent, 'ab');
});

test('h：class 数组、style 对象、dataset 对象、驼峰事件', () => {
  const { UI } = page();
  let n = 0, m = 0;
  const el = UI.h('div', { class: ['a', null, 'b', false, '', undefined, 'c'], style: { color: 'red', marginTop: '3px', '--k': '7px', 'border-left-width': '2px', gone: null },
    dataset: { fooBar: 1, zero: 0, gone: null, und: undefined }, onClick: () => n++, onDblClick: () => m++ });
  el.click(); el.dispatchEvent(new Ev('dblclick'));
  assert.equal(el.className, 'a b c');
  assert.equal(el.style.color, 'red');
  assert.equal(el.style.marginTop, '3px');
  assert.equal(el.style.getPropertyValue('--k'), '7px');
  assert.equal(el.style.getPropertyValue('border-left-width'), '2px');
  assert.ok(!/gone/.test(el.style.cssText));
  assert.equal(el.getAttribute('data-foo-bar'), '1');
  assert.equal(el.getAttribute('data-zero'), '0');
  assert.ok(!el.hasAttribute('data-gone') && !el.hasAttribute('data-und'));
  assert.equal(n, 1); assert.equal(m, 1);
  assert.ok(!el.hasAttribute('onClick') && !el.hasAttribute('dataset'));
  assert.equal(UI.h('div', { class: [] }).className, '');
});

test('h：selected、indeterminate、readOnly、multiple、hidden 设成元素的属性，tabIndex 照数设；没有 html 这一项', () => {
  const { UI } = page();
  const o = UI.h('option', { selected: true }), s = UI.h('select', { multiple: '' }), c = UI.h('input', { indeterminate: 1 }), r = UI.h('input', { readOnly: true, tabIndex: 3 });
  assert.equal(o.selected, true); assert.equal(s.multiple, true); assert.equal(c.indeterminate, true); assert.equal(r.readOnly, true); assert.equal(r.tabIndex, 3);
  assert.equal(UI.h('div', { hidden: '' }).hidden, true);   // 老页面写 hidden: '' 就是藏起来（流水线.js、镜头表浮窗.js）
  assert.equal(UI.h('div', { hidden: true }).hidden, true);
  assert.equal(UI.h('div', { hidden: false }).hidden, false);
  assert.equal(UI.h('input', { readonly: true }).getAttribute('readonly'), '');   // 小写的照旧写在标签上（copyText 用）
  const x = UI.h('div', { html: '<b>粗</b>' });
  assert.equal(x.children.length, 0);
  assert.equal(x.getAttribute('html'), '<b>粗</b>');
  const k = UI.h('p', null, [['a', [null, ['b']]], true, false, undefined, '', 0]);
  assert.equal(k.textContent, 'ab0');
  assert.equal(k.childNodes.length, 3);
});

/* ---------- 图标 ---------- */
const OLD_ICONS = 'up down plus x dup folder folderOpen book copy check grid chev chevL dockR dockB play pause prev next sound mute film image doc file more refresh cloud sideL sideR pen open zoom clock flow'.split(' ');
const NEW_ICONS = 'search lock unlock spark alert chev-down undo redo focus download upload settings split merge history trash eye list help moon user hook caption note indoor outdoor sun columns grip text blank chev-right chev-left panel'.split(' ');
test('ICON：老的一个不少、一个不变；小说改编要的都有（照公用的 16 格画）；icon() 照旧', () => {
  const { UI } = page();
  const sig = crypto.createHash('sha256').update(JSON.stringify(OLD_ICONS.map(n => [n, UI.ICON[n]]))).digest('hex');
  assert.equal(sig, 'acec9b3a49cdcd25f2ca27482877cf1c7066afdbebd72093aeeb1e3231986127', '老图标变了');
  for (const n of NEW_ICONS) assert.equal(typeof UI.ICON[n], 'string', n);
  for (const n of NEW_ICONS.filter(n => n !== 'blank')) {
    assert.ok(UI.ICON[n].length > 10, n);
    for (const v of UI.ICON[n].matchAll(/(?:\s(?:cx|cy|x|y|width|height)=")([\d.]+)"/g)) assert.ok(+v[1] <= 16, n + ' 出了 16 格');
  }
  assert.equal(UI.ICON['chev-right'], UI.ICON.chev);
  assert.equal(UI.ICON['chev-left'], UI.ICON.chevL);
  assert.equal(UI.ICON.panel, UI.ICON.dockR);
  const s = UI.icon('search', 'big');
  assert.equal(s.getAttribute('class'), 'ic big');
  assert.equal(s.getAttribute('viewBox'), '0 0 16 16');
  assert.equal(s.getAttribute('aria-hidden'), 'true');
  assert.ok(s.querySelector('circle') && s.querySelector('path'));
  assert.equal(UI.icon('blank').childNodes.length, 0);
  assert.equal(UI.icon('没有这个').childNodes.length, 0);
});

/* ---------- 提示条 ---------- */
test('toast：老的两种照旧（普通 3.6 秒淡出、4.1 秒拿掉；err 6 秒、6.5 秒）', () => {
  const { UI, doc, clock } = page();
  UI.toast('普通的话');
  UI.toast('红的', 'err');
  const [a, b] = doc.querySelectorAll('#toasts .toast');
  assert.equal(a.className, 'toast');
  assert.equal(b.className, 'toast err');
  assert.equal(a.querySelector('i').className, 's');
  assert.equal(a.querySelector('span').textContent, '普通的话');
  assert.equal(doc.getElementById('ui-css'), null, '普通提示条不放新样式');
  clock.tick(3599); assert.ok(!a.classList.contains('out'));
  clock.tick(1); assert.ok(a.classList.contains('out'));
  clock.tick(500); assert.ok(!a.isConnected && b.isConnected);
  clock.tick(1900); assert.ok(b.classList.contains('out'));
  clock.tick(500); assert.ok(!b.isConnected);
});

test('toast：type、actions、action、ms、onClose，回 { close, el }', () => {
  const { UI, doc, clock } = page();
  const e = UI.toast('一句', { type: 'error' });
  assert.equal(e.el.className, 'toast err');
  assert.equal(e.el.getAttribute('role'), 'alert');
  assert.equal(UI.toast('二').el.getAttribute('role'), 'status');
  e.close();
  assert.ok(e.el.classList.contains('out'));
  clock.tick(500); assert.ok(!e.el.isConnected);
  let fired = 0, closed = 0;
  const a = UI.toast('删掉了', { actions: [{ label: '撤销', fn: () => fired++ }, null], onClose: () => closed++ });
  const bs = a.el.querySelectorAll('button.toast-act');
  assert.equal(bs.length, 1);
  assert.equal(bs[0].textContent, '撤销');
  assert.equal(bs[0].getAttribute('type'), 'button');
  assert.equal(a.el.className, 'toast act');
  assert.ok(doc.getElementById('ui-css'), '带按钮的放上新样式');
  bs[0].click(); bs[0].click();
  assert.equal(fired, 1, '点了先收起再做，连点只做一回');
  assert.equal(closed, 1);
  let one = 0;
  const s = UI.toast('停着', { action: { label: '好', fn: () => one++ }, ms: 0 });
  clock.tick(60000);
  assert.ok(s.el.isConnected && !s.el.classList.contains('out'), 'ms 0 不自己走');
  s.el.querySelector('button').click();
  assert.equal(one, 1);
  let auto = 0;
  const q = UI.toast('快', { ms: 200, onClose: () => auto++ });
  clock.tick(200);
  assert.ok(q.el.classList.contains('out')); assert.equal(auto, 1);
  q.close(); assert.equal(auto, 1, '关过的再 close 不再叫');
  const d = UI.toast('带按钮的默认', { actions: [{ label: 'x' }] });
  clock.tick(5999); assert.ok(!d.el.classList.contains('out'));
  clock.tick(1); assert.ok(d.el.classList.contains('out'), '带按钮的默认 6 秒');
});

test('toast：最多摞 3 条（挤掉最早的、马上拿掉）；鼠标停着、按钮有焦点不走，挪开从头计；页面自己清掉以后照常摆', () => {
  const { UI, doc, clock } = page();
  const five = [1, 2, 3, 4, 5].map(i => UI.toast('第' + i + '条', { ms: 0 }));
  assert.deepEqual(doc.querySelectorAll('#toasts .toast').map(t => t.textContent), ['第3条', '第4条', '第5条']);
  assert.ok(!five[0].el.isConnected && !five[1].el.isConnected);
  five.forEach(t => t.close()); clock.tick(500);
  const hv = UI.toast('停一停', { actions: [{ label: '看' }], ms: 300 });
  hv.el.dispatchEvent(new Ev('mouseenter'));
  clock.tick(1000); assert.ok(!hv.el.classList.contains('out'));
  hv.el.dispatchEvent(new Ev('mouseleave'));
  clock.tick(299); assert.ok(!hv.el.classList.contains('out'));
  clock.tick(1); assert.ok(hv.el.classList.contains('out'));
  const fc = UI.toast('焦点', { actions: [{ label: '看' }], ms: 300 });
  fc.el.querySelector('button').focus();
  clock.tick(1000); assert.ok(!fc.el.classList.contains('out'));
  fc.el.querySelector('button').blur();
  clock.tick(300); assert.ok(fc.el.classList.contains('out'));
  clock.tick(500);
  const keep = [UI.toast('a', { ms: 0 }), UI.toast('b', { ms: 0 })];
  doc.getElementById('toasts').replaceChildren();   // 页面自己清掉（写稿页换稿时这样做）
  const later = [UI.toast('c', { ms: 0 }), UI.toast('d', { ms: 0 }), UI.toast('e', { ms: 0 })];
  assert.ok(later.every(t => t.el.isConnected) && !keep[0].el.isConnected);
});

/* ---------- 对话框 ---------- */
test('dialog：老的照旧（马上搭好、焦点在 data-focus、Esc 和点外面给 null、按钮给值、两层只关上面那层、关完遮罩拿掉）', async () => {
  const { UI, doc, clock, key, down, masks } = page();
  let built = 0;
  const p = UI.dialog(close => { built++; return UI.dlgShell('标题', '小字', [UI.h('p', null, '正文')], [UI.h('button', { id: 'ok', 'data-focus': '', onclick: () => close('好') }, '好')]); });
  assert.equal(built, 1);
  const m = masks()[0];
  assert.equal(m.parentNode.id, 'layer');
  assert.equal(m.querySelector('.dlg > h3').textContent, '标题');
  assert.equal(m.querySelector('.dlg-sub').textContent, '小字');
  assert.ok(m.querySelector('.dlg-body p') && m.querySelector('.acts #ok'));
  clock.tick(40);
  assert.equal(doc.activeElement.id, 'ok');
  key('Escape');
  assert.equal(await p, null);
  assert.ok(m.classList.contains('out'));
  clock.tick(180); assert.ok(!m.isConnected);
  const p2 = UI.dialog(close => UI.dlgShell('点外面', '', [UI.h('input', { id: 'in' })], [UI.h('button', { id: 'b', onclick: () => close('按钮') }, '好')]));
  clock.tick(40);
  assert.equal(doc.activeElement.id, 'in', '没有 data-focus 就是头一个输入框');
  down(masks()[0].querySelector('.dlg'));
  assert.equal(masks().length, 1, '点框里不关');
  down(masks()[0]);
  assert.equal(await p2, null);
  const p3 = UI.dialog(close => UI.dlgShell('b', '', null, [UI.h('button', { id: 'b3', onclick: () => close('按钮') }, '好')]));
  doc.getElementById('b3').click();
  assert.equal(await p3, '按钮');
  clock.tick(200);
  const q1 = UI.dialog(close => UI.dlgShell('下面', '', null, []));
  const q2 = UI.dialog(close => UI.dlgShell('上面', '', null, []));
  key('Escape', {}, doc.body);
  assert.equal(await q2, null);
  assert.equal(masks().length, 1);
  assert.equal(masks()[0].querySelector('h3').textContent, '下面');
  key('Escape', {}, doc.body);
  assert.equal(await q1, null);
  assert.equal(UI.dlgShell('t', null, null, []).className, 'dlg');
});

test('dialog：x、wide、onClose、focus（选择器、函数、元素）、restore、p.close、p.el、role 和 aria', async () => {
  const { UI, doc, clock, btn } = page();
  const opener = btn('opener'); opener.focus();
  const seen = [];
  const p = UI.dialog(close => UI.dlgShell('新的框', '小字', [UI.h('input', { id: 'a' }), UI.h('input', { id: 'b' })], [UI.h('button', { id: 'ok', onclick: () => close('好') }, '好')]),
    { x: true, wide: true, onClose: v => seen.push(v), focus: '#b', restore: true });
  assert.equal(typeof p.then, 'function');
  assert.equal(typeof p.close, 'function');
  const root = p.el, t = root.querySelector('h3');
  assert.equal(root.getAttribute('role'), 'dialog');
  assert.equal(root.getAttribute('aria-modal'), 'true');
  assert.match(t.id, /^dlg-t\d+$/);
  assert.equal(root.getAttribute('aria-labelledby'), t.id);
  assert.ok(root.classList.contains('wide') && root.classList.contains('has-x'));
  const x = root.querySelector('button.dlg-x');
  assert.equal(x.className, 'btn ghost dlg-x');
  assert.equal(x.getAttribute('aria-label'), '关掉');
  assert.equal(x.getAttribute('type'), 'button');
  assert.ok(x.querySelector('path'));
  assert.ok(doc.getElementById('ui-css'));
  clock.tick(40);
  assert.equal(doc.activeElement.id, 'b');
  x.click();
  assert.equal(await p, null);
  assert.deepEqual(seen, [null]);
  assert.equal(doc.activeElement, opener, 'restore：焦点回到打开前那一处');
  let target;
  const p2 = UI.dialog(() => { target = UI.h('button', null, 'f'); return UI.dlgShell('f', '', [UI.h('input'), target], []); }, { focus: () => target });
  clock.tick(40); assert.equal(doc.activeElement, target);
  p2.close(7); assert.equal(await p2, 7);
  const pre = UI.h('button', null, 'e');
  const p3 = UI.dialog(() => UI.dlgShell('e', '', [UI.h('input'), pre], []), { focus: pre });
  clock.tick(40); assert.equal(doc.activeElement, pre);
  p3.close(); await p3;
  opener.focus();
  const p4 = UI.dialog(() => UI.dlgShell('快关', '', [UI.h('input')], []));
  p4.close(1); clock.tick(40);
  assert.equal(doc.activeElement, opener, '40 毫秒前就关了，不再把焦点放进去');
  const keepRole = UI.dialog(() => UI.h('div', { class: 'dlg', role: 'alertdialog' }, UI.h('p', null, '没有标题')));
  assert.equal(keepRole.el.getAttribute('role'), 'alertdialog', '自己写了 role 的不盖');
  assert.ok(!keepRole.el.hasAttribute('aria-labelledby'));
  keepRole.close();
  assert.equal(UI.dlgShell('t', null, null, [], { wide: true }).className, 'dlg wide');
});

test('dialog：closable false 时 Esc、点外面都不关，也不摆 ×；只能按钮或 p.close 关', async () => {
  const { UI, clock, key, down, masks } = page();
  let n = 0;
  const p = UI.dialog(close => UI.dlgShell('关不掉', '', null, [UI.h('button', { onclick: () => close('按钮') }, '好')]), { closable: false, x: true, onClose: () => n++ });
  key('Escape'); down(masks()[0]); clock.tick(300);
  assert.equal(masks().length, 1);
  assert.equal(p.el.querySelector('.dlg-x'), null);
  assert.equal(n, 0);
  p.close('外面关');
  assert.equal(await p, '外面关');
  assert.equal(n, 1);
});

test('dialog：trap 时 Tab 只在框里转；不 trap 照旧不管 Tab', async () => {
  const { UI, doc, key, btn } = page();
  const out = btn('out');
  const p = UI.dialog(close => UI.dlgShell('转', '', [UI.h('input', { id: 'a' }), UI.h('input', { id: 'h', type: 'hidden' }), UI.h('button', { id: 'dis', disabled: true }, 'x'), UI.h('input', { id: 'b' })],
    [UI.h('button', { id: 'ok', onclick: () => close(1) }, '好')]), { trap: true, x: true });
  const list = ['a', 'b', 'ok'].map(id => doc.getElementById(id)).concat(p.el.querySelector('.dlg-x'));
  list[3].focus();
  let e = key('Tab');
  assert.ok(e.defaultPrevented); assert.equal(doc.activeElement, list[0], '最后一个按 Tab 回到头一个（藏着的、不能点的跳过）');
  e = key('Tab', { shiftKey: true });
  assert.ok(e.defaultPrevented); assert.equal(doc.activeElement, list[3]);
  list[1].focus();
  assert.ok(!key('Tab').defaultPrevented, '中间的照浏览器自己走');
  out.focus();
  e = key('Tab');
  assert.ok(e.defaultPrevented); assert.equal(doc.activeElement, list[0], '焦点跑到外面时拉回来');
  p.close(); await p;
  const q = UI.dialog(() => UI.dlgShell('不 trap', '', [UI.h('input')], []));
  out.focus();
  assert.ok(!key('Tab').defaultPrevented);
  q.close();
});

test('confirmDlg、choiceDlg 照旧', async () => {
  const { UI, doc, clock, key, masks } = page();
  let p = UI.confirmDlg({ title: '删掉？', body: '删了就没了', ok: '删掉', danger: true });
  const bs = masks()[0].querySelectorAll('.acts button');
  assert.deepEqual(bs.map(b => b.className + ':' + b.textContent), ['btn ghost:取消', 'btn zhu:删掉']);
  assert.ok(bs[1].hasAttribute('data-focus'));
  bs[1].click(); assert.equal(await p, true);
  p = UI.confirmDlg({ title: 'b' }); masks()[0].querySelector('.acts button').click();
  assert.equal(await p, false);
  p = UI.confirmDlg({ title: 'c' }); assert.equal(masks()[0].querySelectorAll('.acts button')[1].className, 'btn ink');
  key('Escape', {}, doc.body); assert.equal(await p, null);
  const c = UI.choiceDlg({ title: '挑', body: '', buttons: [{ label: '甲', value: 'a' }, { label: '乙', value: 'b', cls: 'ink', focus: true }] });
  clock.tick(40);
  assert.equal(doc.activeElement.textContent, '乙');
  masks()[0].querySelectorAll('.acts button')[0].click();
  assert.equal(await c, 'a');
});

test('inputDlg：老的单行照旧（选好名字前半、check、回车、取消）；multiline、placeholder、rows', async () => {
  const { UI, doc, clock, key, masks } = page();
  let p = UI.inputDlg({ title: '改名', body: '新名字', label: '名字', value: 'abc.txt', ok: '改', check: v => (v === 'bad' ? '不行' : '') });
  clock.tick(60);
  const inp = masks()[0].querySelector('input.inp');
  assert.equal(doc.activeElement, inp);
  assert.deepEqual([inp.selectionStart, inp.selectionEnd], [0, 3]);
  assert.equal(inp.getAttribute('spellcheck'), 'false');
  assert.ok(!inp.hasAttribute('placeholder'));
  inp.value = 'bad'; key('Enter', {}, inp); await flush();
  assert.equal(masks()[0].querySelector('.fld-err').textContent, '不行');
  inp.dispatchEvent(new Ev('input', { bubbles: true }));
  assert.equal(masks()[0].querySelector('.fld-err').textContent, '');
  inp.value = '  新的.txt  '; key('Enter', {}, inp);
  assert.equal(await p, '新的.txt');
  p = UI.inputDlg({ title: 't', label: 'l', value: 'x' });
  masks()[0].querySelectorAll('.acts button').find(b => b.textContent === '取消').click();
  assert.equal(await p, null);
  clock.tick(200);
  p = UI.inputDlg({ title: '写几句', label: '话', value: '第一行', multiline: true, placeholder: '写在这里' });
  clock.tick(60);
  const ta = masks()[0].querySelector('textarea.inp');
  assert.equal(ta.getAttribute('rows'), '3');
  assert.equal(ta.getAttribute('placeholder'), '写在这里');
  assert.equal(ta.value, '第一行');
  assert.equal(doc.activeElement, ta);
  assert.deepEqual([ta.selectionStart, ta.selectionEnd], [0, 3], '多行的整段选上');
  const e = key('Enter', {}, ta); await flush();
  assert.ok(!e.defaultPrevented, '多行里回车是换行');
  assert.equal(masks().length, 1);
  ta.value = '  一\n二  ';
  key('Enter', { ctrlKey: true }, ta);
  assert.equal(await p, '一\n二');
  p = UI.inputDlg({ title: 't', label: 'l', multiline: true, rows: 6 });
  assert.equal(masks()[0].querySelector('textarea').getAttribute('rows'), '6');
  key('Enter', { metaKey: true }, masks()[0].querySelector('textarea'));
  assert.equal(await p, '');
  p = UI.inputDlg({ title: 't', label: 'l', placeholder: '灰字' });
  assert.equal(masks()[0].querySelector('input.inp').getAttribute('placeholder'), '灰字');
  key('Escape', {}, doc.body); assert.equal(await p, null);
});

/* ---------- 小窗、菜单 ---------- */
test('popover：照旧（摆在 anchor 旁边、Esc、点别处、滚页面收，点 anchor 不收，再开换掉前一个）；回小窗，opt 的 cls、role、onClose', () => {
  const { UI, win, doc, key, down, btn } = page();
  const a = btn('a'), other = btn('o');
  const el = UI.popover(a, close => [UI.h('button', { id: 'in', onclick: close }, '收'), null]);
  assert.ok(el && el.parentNode === doc.body);
  assert.equal(el.className, 'fl-pop');
  assert.equal(el.getAttribute('role'), 'dialog');
  assert.match(el.style.left, /px$/); assert.match(el.style.top, /px$/);
  assert.equal(UI.popOpen, true);
  key('Escape', {}, doc.body);
  assert.ok(!el.isConnected); assert.equal(UI.popOpen, false);
  const e2 = UI.popover(a, () => UI.h('div', null, '二'));
  down(a); assert.ok(e2.isConnected, '点 anchor 不收');
  down(other); assert.ok(!e2.isConnected, '点别处收');
  const e3 = UI.popover(a, () => UI.h('div', null, '三'));
  const e4 = UI.popover(a, close => UI.h('button', { id: 'c4', onclick: close }, '收'));
  assert.ok(!e3.isConnected && e4.isConnected);
  doc.getElementById('c4').click(); assert.equal(UI.popOpen, false);
  UI.popover(a, () => UI.h('div', null, '五'));
  doc.dispatchEvent(new Ev('scroll'));
  assert.equal(UI.popOpen, false, '滚页面收');
  const got = [];
  const e6 = UI.popover(a, () => UI.h('button', { id: 'p6' }, 'q'), { cls: 'x-pop', role: 'listbox', onClose: had => got.push(had) });
  assert.equal(e6.className, 'fl-pop x-pop');
  assert.equal(e6.getAttribute('role'), 'listbox');
  doc.getElementById('p6').focus();
  UI.closePop();
  assert.deepEqual(got, [true], 'onClose(收起时焦点在不在小窗里)');
  UI.popover(a, () => UI.h('div'), { onClose: had => got.push(had) });
  a.focus(); win.dispatchEvent(new Ev('resize'));
  assert.deepEqual(got, [true, false], '改窗口大小也收');
});

test('menu：样子、aria、焦点在头一项，↑↓ Home End（跳过不能点的、到头回转），点了先收再做、焦点回 anchor', () => {
  const { UI, doc, key, btn } = page();
  const a = btn('a'); a.focus();
  const hit = [];
  const items = [{ title: '排序' }, { label: '按时间', icon: 'check', kbd: 'Ctrl+1', fn: () => hit.push('时间') }, { label: '按名字', icon: 'blank', fn: () => hit.push('名字') }, 'sep',
    { label: '不能点', disabled: true, fn: () => hit.push('不能') }, null, false, { label: '删掉', icon: 'trash', danger: true, fn: () => hit.push('删') }];
  const m = UI.menu(a, items), el = m.el;
  assert.equal(el.className, 'fl-pop fl-menu');
  assert.equal(el.getAttribute('role'), 'menu');
  assert.ok(doc.getElementById('ui-css'));
  const its = el.querySelectorAll('.fl-mi');
  assert.equal(its.length, 4);
  assert.ok(its.every(b => b.getAttribute('role') === 'menuitem' && b.getAttribute('tabindex') === '-1' && b.getAttribute('type') === 'button'));
  assert.equal(el.querySelector('.fl-mi-h').textContent, '排序');
  assert.equal(el.querySelector('.fl-mi-h').getAttribute('role'), 'presentation');
  assert.equal(el.querySelector('.fl-mi-sep').getAttribute('role'), 'separator');
  assert.equal(its[0].querySelector('.fl-mi-t').textContent, '按时间');
  assert.equal(its[0].querySelector('.fl-mi-k').textContent, 'Ctrl+1');
  assert.ok(its[0].querySelector('svg.ic') && its[1].querySelector('svg.ic') && !its[2].querySelector('svg'));
  assert.ok(its[2].disabled);
  assert.equal(its[3].className, 'fl-mi zhu');
  assert.equal(a.getAttribute('aria-haspopup'), 'menu');
  assert.equal(a.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, its[0]);
  key('ArrowDown'); assert.equal(doc.activeElement, its[1]);
  key('ArrowDown'); assert.equal(doc.activeElement, its[3], '跳过不能点的');
  key('ArrowDown'); assert.equal(doc.activeElement, its[0], '到底回头');
  key('ArrowUp'); assert.equal(doc.activeElement, its[3]);
  key('Home'); assert.equal(doc.activeElement, its[0]);
  key('End'); assert.equal(doc.activeElement, its[3]);
  its[1].dispatchEvent(new Ev('mousemove', { bubbles: true }));
  assert.equal(doc.activeElement, its[1], '鼠标移上去焦点跟着');
  its[2].click(); assert.deepEqual(hit, [], '不能点的没反应');
  its[1].click();
  assert.deepEqual(hit, ['名字']);
  assert.ok(!el.isConnected); assert.equal(UI.popOpen, false);
  assert.equal(doc.activeElement, a);
  assert.equal(a.getAttribute('aria-expanded'), 'false');
});

test('menu：Esc、Tab、点别处、close() 收；同一个按钮再开一次是收起；换个按钮开前一个收掉；对话框里开的菜单 Esc、Tab 先归它', async () => {
  const { UI, doc, key, down, btn, masks } = page();
  const a = btn('a'), b = btn('b'), items = [{ label: '一', fn() {} }, { label: '二', fn() {} }];
  a.focus();
  let m = UI.menu(a, items); key('Escape');
  assert.ok(!m.el.isConnected); assert.equal(doc.activeElement, a);
  m = UI.menu(a, items); const t = key('Tab');
  assert.ok(t.defaultPrevented && !m.el.isConnected); assert.equal(doc.activeElement, a);
  m = UI.menu(a, items); down(b); assert.ok(!m.el.isConnected);
  m = UI.menu(a, items); m.close(); assert.ok(!m.el.isConnected); m.close();
  m = UI.menu(a, items);
  const again = UI.menu(a, items);
  assert.ok(!m.el.isConnected); assert.equal(again.el, null); assert.equal(UI.popOpen, false);
  again.close();
  m = UI.menu(a, items);
  const n = UI.menu(b, [{ label: '别的', fn() {} }]);
  assert.ok(!m.el.isConnected && n.el.isConnected);
  assert.equal(a.getAttribute('aria-expanded'), 'false'); assert.equal(b.getAttribute('aria-expanded'), 'true');
  key('Escape');
  assert.equal(doc.activeElement, b, '从一个菜单直接换开另一个：收起时焦点回这个按钮');
  assert.equal(UI.menu(a, []).el.querySelectorAll('.fl-mi').length, 0);
  UI.closePop();
  let mb;
  const p = UI.dialog(close => { mb = UI.h('button', { onclick: e => UI.menu(e.currentTarget, items) }, '菜单'); return UI.dlgShell('框里有菜单', '', [mb], []); }, { trap: true });
  mb.focus(); mb.click();
  const el = doc.querySelector('body > .fl-menu');
  const tab = key('Tab');
  assert.ok(tab.defaultPrevented && !el.isConnected && masks().length === 1, 'Tab 先收菜单');
  assert.equal(doc.activeElement, mb);
  mb.click();
  key('Escape');
  assert.equal(masks().length, 1, 'Esc 先收菜单，对话框还在');
  assert.equal(UI.popOpen, false);
  key('Escape');
  assert.equal(await p, null);
});

/* ---------- 底座 ---------- */
test('LINK.req：老的话照旧（404、412、别的照原文、空的说几号错），带上 status、body；连不上照旧是 TypeError', async () => {
  let next = reply(200, 'ok');
  const { Base, calls } = page({ answer: () => next });
  const err = async (...a) => { try { await Base.LINK.req('GET', '/x', ...a); return null; } catch (e) { return e; } };
  const r = await Base.LINK.req('PUT', '/api/fs/a', new Uint8Array(3));
  assert.equal(r.status, 200);
  assert.equal(calls[0].init.headers['X-Antou'], '1');
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(calls[0].init.keepalive, true);
  assert.equal(calls[0].init.method, 'PUT');
  await Base.LINK.req('GET', '/x', null, { 'If-None-Match': '*' });
  assert.deepEqual({ ...calls[1].init.headers }, { 'X-Antou': '1', 'If-None-Match': '*' });
  next = reply(404, '{"error":{"code":"nf","message":"那一章不在了"}}');
  let e = await err();
  assert.equal(e.message, '没有这个文件'); assert.equal(e.status, 404); assert.equal(e.body.error.code, 'nf');
  next = reply(412, 'exists'); e = await err();
  assert.equal(e.message, '同名文件已经存在，已保留原文件'); assert.equal(e.status, 412); assert.equal(e.body, 'exists');
  next = reply(500, '坏了'); e = await err();
  assert.equal(e.message, '坏了'); assert.equal(e.body, '坏了');
  next = reply(500, '{"error":"x"}'); e = await err();
  assert.equal(e.message, '{"error":"x"}', '不 plain 时 JSON 也照原文');
  next = reply(503, ''); e = await err();
  assert.equal(e.message, '本机服务出错 503'); assert.equal(e.body, null);
  next = { ok: false, status: 502, text: async () => { throw new Error('读到一半断了'); } }; e = await err();
  assert.equal(e.message, '本机服务出错 502'); assert.equal(e.status, 502);
  const off = page();
  let te = null; try { await off.Base.LINK.req('GET', '/x'); } catch (x) { te = x; }
  assert.ok(te instanceof TypeError);
  assert.equal(await off.Base.LINK.up(), null);
});

test('LINK.req：plain 不套读写文件的话、照回话说（error.message、error、message、错误）；signal 交给 fetch', async () => {
  let next;
  const { Base, calls } = page({ answer: () => next });
  const err = async o => { try { await Base.LINK.req('GET', '/x', undefined, undefined, o); return null; } catch (e) { return e; } };
  next = reply(404, '{"error":{"code":"nf","message":"那一章不在了"}}');
  assert.equal((await err({ plain: true })).message, '那一章不在了');
  next = reply(412, '同名'); assert.equal((await err({ plain: true })).message, '同名');
  next = reply(500, '{"error":"直接一句"}'); assert.equal((await err({ plain: true })).message, '直接一句');
  next = reply(500, '{"message":"m"}'); assert.equal((await err({ plain: true })).message, 'm');
  next = reply(500, '{"错误":"中文的"}'); assert.equal((await err({ plain: true })).message, '中文的');
  next = reply(500, '[1,2]'); const e = await err({ plain: true });
  assert.equal(e.message, '[1,2]'); assert.deepEqual([...e.body], [1, 2]);
  next = reply(404, '没这个'); assert.equal((await err({ plain: true })).message, '没这个');
  next = reply(500, ''); assert.equal((await err({ plain: true })).message, '本机服务出错 500');
  next = reply(200, 'ok');
  const signal = { aborted: false };
  await Base.LINK.req('GET', '/x', undefined, undefined, { signal });
  assert.equal(calls[calls.length - 1].init.signal, signal);
  await Base.LINK.req('GET', '/x');
  assert.equal(calls[calls.length - 1].init.signal, undefined);
});

test('debounce：老的照旧（只跑最后那回）；cancel 不跑，flush 马上跑、带 this', () => {
  const { Base, clock } = page();
  const calls = [];
  const d = Base.debounce((...a) => calls.push(a), 40);
  d(1); d(2); d(3, 4);
  clock.tick(39); assert.equal(calls.length, 0);
  clock.tick(1); assert.deepEqual(calls, [[3, 4]]);
  const o = { n: 'me', f: Base.debounce(function (...a) { calls.push([this && this.n, ...a]); }, 50) };
  o.f(5); o.f(6); o.f.flush();
  assert.deepEqual(calls[1], ['me', 6]);
  clock.tick(100); assert.equal(calls.length, 2, 'flush 过的不再跑');
  o.f(7); o.f.cancel(); clock.tick(100);
  assert.equal(calls.length, 2, 'cancel 不跑');
  o.f.flush(); assert.equal(calls.length, 2, '没有等着的，flush 不跑');
  o.f(8); clock.tick(50); assert.deepEqual(calls[2], ['me', 8], 'cancel 以后还能用');
});

test('lsGet、lsSet：存成 JSON；没有的、坏的给默认；null 删掉；存不了不出错', () => {
  const { Base, store, win } = page();
  Base.lsSet('k', { a: [1, '二'] });
  assert.equal(store.get('k'), '{"a":[1,"二"]}');
  assert.deepEqual(JSON.parse(JSON.stringify(Base.lsGet('k', null))), { a: [1, '二'] });
  assert.equal(Base.lsGet('none', 7), 7);
  store.set('bad', '{坏'); assert.equal(Base.lsGet('bad', 'd'), 'd');
  Base.lsSet('f', false); assert.equal(Base.lsGet('f', 'd'), false);
  Base.lsSet('k', null); assert.ok(!store.has('k'));
  Base.lsSet('u', undefined); assert.ok(!store.has('u'));
  win.localStorage.setItem = () => { throw new Error('存满了'); };
  win.localStorage.getItem = () => { throw new Error('不让读'); };
  assert.doesNotThrow(() => Base.lsSet('x', 1));
  assert.equal(Base.lsGet('x', 'd'), 'd');
});

test('导出的名字：老的一个不少；新加 UI.menu、Base.HDR/lsGet/lsSet；Base.HDR 只读', () => {
  const { UI, Base } = page();
  for (const k of 'h add icon ICON toast dialog dlgShell confirmDlg choiceDlg chips field inputDlg copyText aiPicker shrink thumbOf thumbImg thumbSize dropThumbs whenSeen hoverable hideHov popover closePop pinUnder menu'.split(' ')) assert.ok(k in UI, 'UI.' + k);
  assert.equal(UI.popOpen, false);
  for (const k of 'C LINK FS askAI CH HOME at projects scanScripts mimeOf two stampNow nowText timeOf debounce isComposing store query pageUrl shellUrl HDR lsGet lsSet'.split(' ')) assert.ok(k in Base, 'Base.' + k);
  assert.deepEqual({ ...Base.HDR }, { 'X-Antou': '1' });
  assert.ok(Object.isFrozen(Base.HDR));
});

test('新样子（提示条按钮、×、菜单）只用 皮肤.css 的变量：没有写死的颜色，背景是纸面', () => {
  const css = /const CSS = `([\s\S]*?)`;/.exec(CODE.ui);
  assert.ok(css, '界面.js 里找不到 CSS 那一段');
  assert.deepEqual([...css[1].matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/g)].map(m => m[0]), []);
  assert.match(css[1], /\.fl-pop\.fl-menu \{[^}]*background: var\(--sheet\)/);
  for (const v of css[1].matchAll(/var\((--[\w-]+)\)/g)) assert.ok(['--sheet', '--line', '--line-2', '--shade', '--ink', '--ink-3', '--ink-4', '--zhu'].includes(v[1]), v[1]);
});

// ui.js · 浮层。提示条、对话框、问一句、菜单用软件共用的那一套（公用/界面.js 的 UI.toast、UI.dialog、UI.inputDlg、UI.menu，
// 样子在 公用/样式.css、提示条.css），这里只把小说改编原来的叫法接过去，各视图照旧从这里拿（12-14 并进软件时换的）。
// 抽屉、页签是这一页自己的（别的页面没有），样子在 app.css。

import { h, iconNode } from './dom.js';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const focusables = (root) => (root ? Array.from(root.querySelectorAll(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement) : []);
const isComposing = (e) => window.Base.isComposing(e);

// 有没有对话框开着（main.js 的快捷键、抽屉的 Esc 判断用）
export function hasModal() { return !!document.querySelector('#layer > .mask:not(.out)'); }
// 换页时收掉开着的菜单、抽屉（对话框不收）
export function closeAll() { window.UI.closePop(); if (openDrawer) openDrawer.close(); }

// ───────── 提示条 ─────────
// toast('已删除第 5 条', { action: { label: '撤销', fn } | actions: [{ label, fn }, …], type: 'error', ms }) → { close, el }
// 带按钮的停 6 秒、报错 6 秒、别的 3.6 秒；ms: 0 = 不自己走（公用/界面.js 的 toast）
const withActs = new Set();   // 还摆着的带按钮的提示条（换页时收掉）
export function toast(msg, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : { type: opts };
  const acts = (Array.isArray(o.actions) ? o.actions : o.action ? [o.action] : []).filter(Boolean);
  let t = null;
  t = window.UI.toast(msg, { type: o.type, ms: o.ms, actions: acts, onClose: () => { withActs.delete(t); if (o.onClose) o.onClose(); } });
  if (acts.length) withActs.add(t);
  return t;
}

// 换页时收掉所有带按钮（撤销之类）的提示条（规格 17.8 第 7 条）；回收掉了几条
export function clearActionToasts() {
  const list = Array.from(withActs);
  for (const t of list) t.close();
  return list.length;
}

// ───────── 对话框 ─────────
// modal({ title, body: 节点, foot: [节点], wide, onClose, initialFocus, closable = true }) → { close, el, body, foot }
// 标题、底下一排按钮钉住，中间滚（样式.css 的 .dlg.pin）；右上角一个 ×；Tab 只在框里转；关了焦点回到打开前那一处
export function modal({ title, body, foot, wide, onClose, initialFocus, closable = true } = {}) {
  const acts = foot == null ? [] : [foot].flat().filter(Boolean);
  let el = null; let bodyEl = null; let footEl = null;
  const p = window.UI.dialog(() => {
    el = window.UI.dlgShell(title || '', null, body ?? [], acts, { wide });
    el.classList.add('pin');
    el.tabIndex = -1;
    bodyEl = el.querySelector(':scope > .dlg-body');
    footEl = el.querySelector(':scope > .acts');
    if (!acts.length) { footEl.remove(); footEl = null; }
    return el;
  }, {
    x: closable, closable, trap: true, restore: true,
    // 通用弹窗稍后才放焦点。人或页面已经在框里选好了，就留在原处。
    focus: () => {
      if (el.contains(document.activeElement)) return document.activeElement;
      return initialFocus || focusables(bodyEl)[0] || focusables(footEl)[0] || el;
    },
    onClose: (v) => { if (onClose) { try { onClose(v); } catch (err) { console.error(err); } } },
  });
  return { close: (v) => p.close(v), el, body: bodyEl, foot: footEl };
}

// confirmDialog({ title, body, ok, cancel, danger }) → Promise<boolean>；要删东西的（danger）先放在「取消」上
export function confirmDialog({ title, body, ok = '好', cancel = '取消', danger = false } = {}) {
  return window.UI.choiceDlg({ title, body, buttons: [
    { label: cancel, value: false, cls: 'ghost', focus: danger },
    { label: ok, value: true, cls: danger ? 'zhu' : 'ink', focus: !danger },
  ] }).then((v) => v === true);
}

// ask({ title, label, value, placeholder, ok, multiline }) → Promise<string|null>（取消 = null，空着点好 = ''）
export function ask({ title, label, value = '', placeholder = '', ok = '好', multiline = false } = {}) {
  return window.UI.inputDlg({ title, label, value, placeholder, ok, multiline });
}

// ───────── 菜单 ─────────
// menu(按钮, items) → { close, el }；items：{ label, icon?, kbd?, danger?, disabled?, fn } | 'sep' | { title }；同一个按钮再点一次 = 收起
export function menu(anchor, items) { return window.UI.menu(anchor, items); }

// ───────── 抽屉（这一页自己的：右边滑出来一栏，点外面、Esc 收起） ─────────
let openDrawer = null;

// drawer({ title, body, onClose, ignore: [元素] }) → { close, el, body }
export function drawer({ title, body, onClose, ignore = [] } = {}) {
  if (openDrawer) openDrawer.close();
  const prevFocus = document.activeElement;
  const id = 'drw-title-' + (++drawerSeq);
  const bodyEl = h('div', { class: 'drawer__body' }, body);
  const el = h('aside', { class: 'drawer', role: 'dialog', 'aria-labelledby': id },
    h('div', { class: 'drawer__head' },
      h('h3', { class: 'grow', id }, title || ''),
      h('button', { class: 'btn ghost sm btn--icon', type: 'button', 'aria-label': '关闭', title: '关闭', onClick: () => close() }, iconNode('x'))),
    bodyEl);
  let closed = false;
  const onDown = (e) => {
    if (el.contains(e.target)) return;
    if (ignore.some((x) => x && x.contains && x.contains(e.target))) return;
    // 抽屉里点开的对话框、菜单、提示条不算「点外面」
    if (e.target.closest && e.target.closest('#layer, .fl-pop, .pop, #toasts')) return;
    close();
  };
  // Esc 收起；上面还开着对话框、菜单时归它们
  const onKey = (e) => {
    if (e.key !== 'Escape' || isComposing(e) || hasModal() || window.UI.popOpen) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  function close() {
    if (closed) return;
    closed = true;
    el.remove();
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    if (openDrawer === api) openDrawer = null;
    if (onClose) { try { onClose(); } catch (err) { console.error(err); } }
    if (prevFocus && prevFocus.isConnected && el.contains(document.activeElement) === false && document.activeElement === document.body) prevFocus.focus();
  }
  document.body.appendChild(el);
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  requestAnimationFrame(() => { if (!closed) (focusables(bodyEl)[0] || el.querySelector('.drawer__head button')).focus(); });
  const api = { close, el, body: bodyEl };
  openDrawer = api;
  return api;
}
let drawerSeq = 0;

// ───────── 页签（这一页自己的：一排字、当前那个底下一道朱线） ─────────
// tabs(el, [{ id, label, count? }], current, onChange) → { set(id), setCount(id, n), update(list), current() }
export function tabs(el, list, current, onChange) {
  el.classList.add('g-tabs');
  el.setAttribute('role', 'tablist');
  let items = list.slice();
  let cur = current;
  let btns = [];

  function render() {
    el.querySelectorAll(':scope > .g-tab').forEach((b) => b.remove());
    const first = el.firstChild;
    btns = items.map((it) => {
      const b = h('button', {
        class: ['g-tab', it.id === cur && 'is-on'], type: 'button', role: 'tab',
        'aria-selected': it.id === cur ? 'true' : 'false', tabindex: it.id === cur ? '0' : '-1',
        dataset: { tab: it.id },
        onClick: () => select(it.id, true),
      }, it.label, it.count != null && it.count !== '' ? h('span', { class: 'g-tab__count' }, String(it.count)) : null);
      el.insertBefore(b, first);
      return b;
    });
  }
  function select(id, fire) {
    if (!items.some((x) => x.id === id)) return;
    const changed = id !== cur;
    cur = id;
    btns.forEach((b) => {
      const on = b.dataset.tab === id;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    if (fire && changed && onChange) onChange(id);
  }
  el.addEventListener('keydown', (e) => {
    const i = btns.indexOf(document.activeElement);
    if (i < 0) return;
    let j = -1;
    if (e.key === 'ArrowRight') j = (i + 1) % btns.length;
    else if (e.key === 'ArrowLeft') j = (i - 1 + btns.length) % btns.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = btns.length - 1;
    if (j < 0) return;
    e.preventDefault();
    btns[j].focus();
    select(btns[j].dataset.tab, true);
  });
  render();
  return {
    set: (id) => select(id, false),
    current: () => cur,
    setCount(id, n) {
      const b = btns.find((x) => x.dataset.tab === id);
      if (!b) return;
      let c = b.querySelector('.g-tab__count');
      if (n == null || n === '' || n === 0) { if (c) c.remove(); return; }
      if (!c) { c = h('span', { class: 'g-tab__count' }); b.appendChild(c); }
      c.textContent = String(n);
    },
    update(newList) { items = newList.slice(); render(); },
  };
}

export const ui = { toast, clearActionToasts, confirmDialog, modal, menu, drawer, tabs, ask, hasModal, closeAll };
export default ui;

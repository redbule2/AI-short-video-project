// bible/common.js · 故事档案页几个页签共用的小零件：章号、出处小标签、就地编辑、按 key 局部更新、闪一下。

import { h, iconNode, autosize } from '../../core/dom.js';

// ───────── 小工具 ─────────
export const TIERS = ['主角', '重要配角', '配角'];
export const tierRank = (t) => { const i = TIERS.indexOf(t); return i < 0 ? 3 : i; };

export function newId(prefix) {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  const buf = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto.getRandomValues(new Uint8Array(8)) : Array.from({ length: 8 }, () => Math.floor(Math.random() * 256));
  for (const b of buf) s += abc[b % abc.length];
  return prefix + '_' + s;
}

export const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
export const uniq = (arr) => [...new Set((arr || []).filter((x) => x != null && x !== ''))];

// 章节表：id → 章；显示用的「第 N 章」
export function chapterIndex(chs) {
  const list = ((chs && chs.chapters) || []).slice();
  const byId = new Map(list.map((c) => [c.id, c]));
  const visible = list.filter((c) => !c.hidden);
  const order = new Map(list.map((c, i) => [c.id, c.order ?? i]));
  return {
    list, byId, visible, order,
    no(id) { const c = byId.get(id); return c && c.no != null ? c.no : null; },
    label(id) {
      const c = byId.get(id);
      if (!c) return '原著';
      if (c.no != null) return '第 ' + c.no + ' 章';
      return c.kind && c.kind !== '正文' ? c.kind : (c.title || '原著');
    },
    range(from, to) {
      const a = this.no(from); const b = this.no(to);
      if (a != null && b != null) return a === b ? '第 ' + a + ' 章' : '第 ' + a + '–' + b + ' 章';
      if (a != null) return '第 ' + a + ' 章起';
      return '章节范围';
    },
    idOfNo(n) { const c = visible.find((x) => x.no === Number(n)); return c ? c.id : null; },
    pos(id) { return order.has(id) ? order.get(id) : 1e9; },
  };
}

// 出处小标签（点了开原著抽屉）
export function srcChip(V, chapterId, { quote, text, title } = {}) {
  if (!chapterId) return null;
  const label = text || V.ch.label(chapterId);
  return h('button', {
    class: 'g-chip g-chip--src', type: 'button',
    title: title || (quote ? '看原文，并把这句标出来' : '看这一章的原文'),
    onClick: (e) => { e.stopPropagation(); V.openSource(chapterId, quote); },
  }, label);
}

export function editedMark(on) {
  return on ? h('span', { class: 'edited-mark', title: '你改过的地方，AI 以后不会覆盖' }, '已手改') : null;
}

// 闪一下（AI 刚更新了这一项）
export function flash(el) {
  if (!el) return;
  el.classList.remove('is-flash');
  void el.offsetWidth;
  el.classList.add('is-flash');
  setTimeout(() => el.classList.remove('is-flash'), 1300);
}

// ───────── 按 key 局部更新一个列表 ─────────
// 只换内容变了的那几个节点；正在编辑的那一个（skip(key) 为真）不动；顺序只挪不在位的节点。
// 返回 { changed: [key] }。
export function reconcile(container, items, { key, sig, render, skip = () => false, flashChanged = false }) {
  const old = container._rc || new Map();
  const next = new Map();
  const changed = [];
  const nodes = [];
  for (const it of items) {
    const k = key(it);
    const s = sig(it);
    let rec = old.get(k);
    if (!rec) {
      rec = { node: render(it), sig: s };
      if (flashChanged && old.size) changed.push(k);
    } else if (rec.sig !== s && !skip(k)) {
      const n = render(it);
      if (rec.node.parentNode === container) container.replaceChild(n, rec.node);
      rec = { node: n, sig: s };
      changed.push(k);
    }
    next.set(k, rec);
    nodes.push(rec.node);
  }
  for (const [k, rec] of old) {
    if (!next.has(k) && rec.node.parentNode === container) {
      if (skip(k)) { next.set(k, rec); continue; }   // 正在改的那一条：先留着，改完再说
      rec.node.remove();
    }
  }
  // 只挪不在位的节点（正在打字的框一般不会被挪，光标不丢）
  let cursor = container.firstChild;
  for (const n of nodes) {
    if (n === cursor) { cursor = cursor.nextSibling; continue; }
    container.insertBefore(n, cursor);
  }
  container._rc = next;
  if (flashChanged) for (const k of changed) flash(next.get(k) && next.get(k).node);
  return { changed };
}

// ───────── 就地编辑 ─────────
// 点了变输入框（自动长高）。打字停 0.8 秒就把字收进档案存一次（打字框不收起，光标、输入法不受影响）；
// Esc、点别处、Ctrl+Enter（单行的回车）都是「写完」：收起打字框，字留着（规格 17.8 第 5、6 条）。
// 要反悔用打字框自带的 Ctrl+Z。
// V.editing = { key, commit } 记着谁在改：AI 的更新到了不冲掉这一条；commit() 把框里的字马上收进档案（存之前、换页前调）。
export const LIVE_MS = 800;

// 纯逻辑：框里的字 → 要收进档案的字；和上次收进去的一样就返回 null（不用收）
export function liveValue(raw, lastCommitted, multiline) {
  const nv = String(raw ?? '').replace(/\s+$/, '');
  const v = multiline ? nv : nv.replace(/\n+/g, ' ').trim();
  const prev = String(lastCommitted ?? '').replace(/\s+$/, '');
  return v === (multiline ? prev : prev.replace(/\n+/g, ' ').trim()) ? null : v;
}

export function inlineText(V, {
  key, tag = 'div', cls = '', value = '', placeholder = '点一下填写', multiline = false, label = '',
  onCommit, display,
}) {
  const shown = (value || '').trim();
  const el = h(tag, {
    class: ['editable', cls, !shown && 'faint', !shown && 'is-empty'], tabindex: '0', role: 'button',
    'aria-label': (label ? label + '：' : '') + (shown || '空着，点一下填写'),
    title: '点一下就能改',
    dataset: { ek: key },
  }, shown ? (display ? display(shown) : shown) : placeholder);
  const start = (e) => {
    if (e && e.target && e.target.closest && e.target.closest('button,a') && e.target !== el) return;
    if (V.editing && V.editing.key === key) return;
    beginEdit();
  };
  el.addEventListener('click', start);
  el.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); start(); }
  });

  function beginEdit() {
    const ta = h('textarea', {
      class: ['textarea textarea--plain textarea--auto', cls], rows: 1,
      'aria-label': (label || '编辑') + '（停手就存；写完按 Esc' + (multiline ? ' 或 Ctrl+Enter' : ' 或回车') + '）',
      style: 'color:inherit;width:calc(100% + 12px);display:block',
      placeholder: multiline ? '停手就存。写完按 Esc、Ctrl+Enter 或点别处' : '停手就存。写完按回车或 Esc',
    });
    // 打字框和原来显示的字一样大、一样粗（一句话梗概还是大字，核心冲突还是小字）
    try {
      const cs = getComputedStyle(el);
      for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing']) ta.style[p] = cs[p];
    } catch { /* 拿不到就用默认的 */ }
    ta.value = value || '';
    let done = false;
    let committed = value || '';     // 上一次收进档案的字
    let liveTimer = null;
    let unhook = null;
    // 把框里的字收进档案（不收起打字框）；返回有没有收
    const commitNow = () => {
      clearTimeout(liveTimer); liveTimer = null;
      const v = liveValue(ta.value, committed, multiline);
      if (v == null) return false;
      committed = v;
      onCommit(v);
      return true;
    };
    const finish = () => {
      if (done) return;
      done = true;
      commitNow();
      if (unhook) { try { unhook(); } catch { /* 没关系 */ } unhook = null; }
      if (V.editing && V.editing.key === key) V.editing = null;
      const refocus = document.activeElement === ta || !document.activeElement || document.activeElement === document.body;
      if (ta.parentNode) ta.replaceWith(el);
      V.afterEdit(key, refocus);
    };
    // 停手 0.8 秒：收进档案并马上存（拼音没选完不收，选完再算）
    const arm = () => {
      clearTimeout(liveTimer);
      liveTimer = setTimeout(() => {
        liveTimer = null;
        if (done || ta.dataset.composing) { if (!done) arm(); return; }
        if (commitNow() && V.sync) V.sync.flush();
      }, LIVE_MS);
    };
    ta.addEventListener('input', (e) => { if (!e.isComposing) arm(); });
    ta.addEventListener('compositionstart', () => { ta.dataset.composing = '1'; clearTimeout(liveTimer); });
    ta.addEventListener('compositionend', () => { delete ta.dataset.composing; arm(); });
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      // Esc = 写完，字留着（全工具统一）
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(); return; }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !multiline)) { e.preventDefault(); finish(); }
    });
    ta.addEventListener('blur', () => finish());
    // Ctrl+S、关页面、换页、发 AI 任务之前的 flush()：先把框里的字收进去（D1b 的 sync.beforeFlush）
    if (V.sync && typeof V.sync.beforeFlush === 'function') unhook = V.sync.beforeFlush(() => { if (!done) commitNow(); });
    V.editing = { key, commit: () => { if (!done) commitNow(); } };
    el.replaceWith(ta);
    autosize(ta);
    ta.focus();
    try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch { /* 没关系 */ }
  }
  return el;
}

// 小浮框里放一个表单（.pop.pop--form）：贴着按钮放，点外面收起，关了焦点回到按钮。
// Esc = 写完（给了 onEsc 就先按写好的存，规格 17.8 第 6 条），没给就只是收起。
let openPop = null;
export function popForm(anchor, content, { label = '', onEsc = null } = {}) {
  if (openPop) openPop.close();
  const pop = h('div', { class: 'pop pop--form', role: 'dialog', 'aria-label': label }, content);
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  const pw = pop.offsetWidth; const ph = pop.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - pw - 8);
  let top = r.bottom + 4;
  if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 4);
  pop.style.left = Math.max(8, left) + 'px';
  pop.style.top = top + 'px';
  let closed = false;
  const onDown = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault(); e.stopPropagation();
    if (onEsc) { try { onEsc(); } catch (err) { console.error(err); } }
    close(true);
  };
  function close(restore) {
    if (closed) return;
    closed = true;
    pop.remove();
    document.removeEventListener('mousedown', onDown, true);
    if (openPop && openPop.el === pop) openPop = null;
    if (restore && anchor.isConnected) anchor.focus();
  }
  pop.addEventListener('keydown', onKey);
  document.addEventListener('mousedown', onDown, true);
  openPop = { close, el: pop };
  return openPop;
}
export function closePop() { if (openPop) openPop.close(); }

// 小按钮（纯图标要有 aria-label 和 title）
export function iconBtn(name, label, onClick, cls = 'btn ghost btn--icon sm') {
  return h('button', { class: cls, type: 'button', 'aria-label': label, title: label, onClick }, iconNode(name));
}

// 等编剧手里的档案追上服务端某个 rev（并人物这类直接调接口的事，等 changed 把新档案带回来）
export async function waitRev(V, rev, ms = 4000) {
  const t0 = Date.now();
  let asked = false;
  while (Date.now() - t0 < ms) {
    if (V.sync.doc && Number(V.sync.doc.rev) >= Number(rev)) return true;
    if (!asked && Date.now() - t0 > 600) { asked = true; V.sync.remote({ rev }); }
    await new Promise((r) => setTimeout(r, 80));
  }
  return V.sync.doc && Number(V.sync.doc.rev) >= Number(rev);
}

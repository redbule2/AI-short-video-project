// dom.js · 建节点、找节点、事件代理、格式化小工具。纯前端，不在模块顶层碰 document、window（方便在 node 里测格式化函数）。
// 12-14：建节点、图标、停手再跑、按字比对用软件共用的那一套（公用/界面.js 的 UI.h、UI.icon，公用/底座.js 的 Base.debounce，
// 公用/核心.js 的 Core.diffChars；index.html 先用经典脚本把它们加载好），这里只转一下，各视图照旧从这里拿。

// h('button', { class: ['btn', on && 'is-on'], onClick: fn, dataset: { id: 1 }, style: { width: '20px' } }, '文字', 节点, [数组], null)
// 写法见 公用/界面.js 的 h()：驼峰的事件、数组的 class、对象的 style 和 dataset 都认；没有 html 这一项（不拼 HTML，规范第 5 条）
export const h = (tag, attrs, ...kids) => window.UI.h(tag, attrs, ...kids);

// 图标节点（16 格的那一套，公用/界面.js 的 UI.ICON）：iconNode('plus')、iconNode('spark', 'ic--lg')
export const iconNode = (name, cls) => window.UI.icon(name, cls);

// 停手 ms 毫秒才跑，只跑最后那一回；回的函数带 cancel()、flush()
export const debounce = (fn, ms) => window.Base.debounce(fn, ms);

// 两段字按字比：[['=', 没动的], ['-', 删的], ['+', 加的]]。比法是 公用/核心.js 的 Core.diffChars（夹在两处改动中间的一两个字
// 并进改动，读起来是一整处；两段改了的部分长×长超过 400 万就整段换）。
// 12-14：Core.diffChars 一格一格（UTF-16）比，扩展区的字（𠮷）、表情占两格，会从中间劈开，画出来是两个坏字。
// 劈开只会在「没动的」和「改了的」交界：把交界上那半个字挪进改动里，删的、加的两边都带上。
export function diffOps(a, b) {
  const parts = [];   // 没动的是字符串，改了的是 { del, ins }
  for (const [op, t] of window.Core.diffChars(String(a ?? ''), String(b ?? ''))) {
    if (op === '=') { parts.push(t); continue; }
    let g = parts[parts.length - 1];
    if (typeof g !== 'object') parts.push(g = { del: '', ins: '' });
    if (op === '-') g.del += t; else g.ins += t;
  }
  const half = (t, i, lo) => { const c = t.charCodeAt(i); return lo ? c >= 0xdc00 && c <= 0xdfff : c >= 0xd800 && c <= 0xdbff; };
  parts.forEach((g, k) => {
    if (typeof g !== 'object') return;
    const p = parts[k - 1], n = parts[k + 1];
    if (p && half(p, p.length - 1, false)) { g.del = p.slice(-1) + g.del; g.ins = p.slice(-1) + g.ins; parts[k - 1] = p.slice(0, -1); }
    if (n && half(n, 0, true)) { g.del += n[0]; g.ins += n[0]; parts[k + 1] = n.slice(1); }
  });
  return parts.flatMap((x) => (typeof x === 'object' ? [['-', x.del], ['+', x.ins]].filter(([, s]) => s) : x ? [['=', x]] : []));
}

// 画成朱批：没动的是字、删的 <del>、加的 <ins>（样子在 app.css 的 .diff）。回一串子节点，交给 h() 放
export function diffNodes(a, b) {
  return diffOps(a, b).map(([op, t]) => (op === '=' ? t : h(op === '-' ? 'del' : 'ins', null, t)));
}

// 按钮在忙：灰着点不了，字前面转一个墨环（公用/等待.js 的 Wait.ring）；不忙了收掉
export function setBusy(btn, busy) {
  if (!btn) return;
  btn.classList.toggle('is-busy', !!busy);
  const ring = btn.querySelector(':scope > .wt-ring');
  if (busy && !ring) btn.prepend(window.Wait.ring());
  else if (!busy && ring) ring.remove();
}

export function $(sel, root) { return (root || document).querySelector(sel); }

// 事件代理：on(列表, 'click', '.row', (e, rowEl) => …) → 返回取消函数
export function on(root, type, selector, fn, opts) {
  const handler = (e) => {
    const t = e.target && e.target.closest ? e.target.closest(selector) : null;
    if (t && root.contains(t)) fn(e, t);
  };
  root.addEventListener(type, handler, opts);
  return () => root.removeEventListener(type, handler, opts);
}

// 打字框随内容长高
export function autosize(ta) {
  if (!ta || ta.dataset.autosize) return ta;
  ta.dataset.autosize = '1';
  const native = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('field-sizing', 'content');
  if (native) {
    ta.style.fieldSizing = 'content';
    return ta;
  }
  const fit = () => {
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 2 + 'px';
  };
  ta.addEventListener('input', fit);
  ta._autosize = fit;
  requestAnimationFrame(fit);
  return ta;
}

// 往光标处插字：优先 execCommand（浏览器自己的撤销还能用）
export function insertAtCursor(ta, text) {
  if (!ta) return;
  if (document.activeElement !== ta) ta.focus();
  let ok = false;
  try { ok = document.execCommand('insertText', false, text); } catch { ok = false; }
  if (!ok) {
    const s = ta.selectionStart ?? ta.value.length;
    const e = ta.selectionEnd ?? s;
    ta.setRangeText(text, s, e, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (ta._autosize) ta._autosize();
}

// 103.2 万 / 2,684
export function fmtChars(n) {
  n = Number(n) || 0;
  if (Math.abs(n) >= 10000) {
    const w = (n / 10000).toFixed(1).replace(/\.0$/, '');
    return w + ' 万';
  }
  return Math.round(n).toLocaleString('en-US');
}

// 1 分 56 秒 / 9 秒 / 2 分钟
export function fmtSec(n) {
  n = Math.max(0, Math.round(Number(n) || 0));
  if (n < 60) return n + ' 秒';
  const m = Math.floor(n / 60);
  const s = n % 60;
  if (s === 0) return m + ' 分钟';
  return m + ' 分 ' + String(s).padStart(2, '0') + ' 秒';
}

// 'YYYY-MM-DD HH:mm:ss'（本地时间）→ 今天 14:02 / 昨天 21:40 / 12-09 08:15 / 2025-12-09
export function parseWhen(str) {
  if (!str) return null;
  if (str instanceof Date) return str;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(str));
  if (!m) { const d = new Date(str); return isNaN(d) ? null : d; }
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
}

export function fmtWhen(str, now = new Date()) {
  const d = parseWhen(str);
  if (!d) return '';
  const p2 = (x) => String(x).padStart(2, '0');
  const hm = p2(d.getHours()) + ':' + p2(d.getMinutes());
  const day0 = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day0(now) - day0(d)) / 86400000);
  if (diff === 0) return '今天 ' + hm;
  if (diff === 1) return '昨天 ' + hm;
  if (d.getFullYear() !== now.getFullYear()) return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  return p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + hm;
}

// 现在的 HH:mm
export function fmtClock(d = new Date()) {
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

// 是不是正在打字的地方（快捷键判断用）
export function isEditable(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !/^(button|checkbox|radio|submit|reset|range|color|file)$/i.test(el.type);
  return !!el.isContentEditable;
}

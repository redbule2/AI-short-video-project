/* ============================================================
   公用 · 界面（window.UI）
   流水线各页共用的小部件：造元素、图标、提示条、对话框、菜单、缩小图、悬停看大图、挨着按钮的小窗。
   看文件的那一页（项目管理.html）、写稿页、小说改编也用这一份（样式在 样式.css；提示条单独在 提示条.css；
   提示条上的按钮、对话框的 ×、菜单这几样新的，样子写在下面 CSS 那一段，头一回用到才放进页面）。
   ============================================================ */
(function () {
'use strict';
const { FS, isComposing } = window.Base;
const box = id => document.getElementById(id) || document.body.appendChild(Object.assign(document.createElement('div'), { id }));
let SEQ = 0;   // 对话框、小窗打开的先后（谁在上面）、对话框标题的编号

/* ---------- DOM 小工具 ----------
   h(标签, 属性, ...子节点)。属性：
     class 写字，或写数组（空的不要，用空格接上）；style 写字，或写对象（'--x'、带横杠的照原名设，别的照 el.style 的叫法）；
     dataset 对象 → data-*（null、undefined 不设）；on 开头给函数就是事件：onclick、onClick 都行（on 后面大写的整个转小写）；
     value、checked、disabled 照旧；selected、indeterminate、readOnly、multiple、hidden 设成元素的属性（写 '' 也算有，和写在标签上一样）；tabIndex 照数设；
     null、undefined、false 不设，true 写成空属性，别的照原样写在标签上。没有 html 这一项：不拼 HTML（规范第 5 条）。
   子节点：数组一层层摊开；null、undefined、false、true、'' 不放；节点照放，别的当字（12-14 为小说改编并进来加的：数组的 class、对象的 style 和 dataset、驼峰的事件、跳过 true） */
const ON_PROPS = new Set(['selected', 'indeterminate', 'readOnly', 'multiple', 'hidden']);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const k in attrs) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else if (k === 'style') {
      if (typeof v !== 'object') el.style.cssText = v;
      else for (const s in v) { if (v[s] == null) continue; if (s.includes('-')) el.style.setProperty(s, String(v[s])); else el.style[s] = v[s]; }
    }
    else if (k === 'dataset' && typeof v === 'object') { for (const d in v) if (v[d] != null) el.dataset[d] = String(v[d]); }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(/^on[A-Z]/.test(k) ? k.slice(2).toLowerCase() : k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled') el[k] = !!v;
    else if (ON_PROPS.has(k)) el[k] = v === '' || !!v;
    else if (k === 'tabIndex') el.tabIndex = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  return add(el, kids);
}
function add(el, kids) {
  for (const c of [kids].flat(Infinity)) {
    if (c == null || c === false || c === true || c === '') continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const ICON = {
  up: '<path d="M8 12.5v-9M4.6 6.9 8 3.5l3.4 3.4"/>',
  down: '<path d="M8 3.5v9M4.6 9.1 8 12.5l3.4-3.4"/>',
  plus: '<path d="M8 3.5v9M3.5 8h9"/>',
  x: '<path d="M4.7 4.7l6.6 6.6M11.3 4.7l-6.6 6.6"/>',
  dup: '<rect x="5.5" y="5.5" width="7" height="7" rx="1.2"/><path d="M10.5 3.5h-6a1 1 0 0 0-1 1v6"/>',
  folder: '<path d="M2.5 4.6a1 1 0 0 1 1-1h2.9l1.4 1.4h4.7a1 1 0 0 1 1 1v5.9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/>',
  folderOpen: '<path d="M2.5 11.9V4.6a1 1 0 0 1 1-1h2.9l1.4 1.4h4.2a1 1 0 0 1 1 1v1"/><path d="M2.5 11.9 4.1 7.8a1 1 0 0 1 .9-.6h8.6a.6.6 0 0 1 .6.8l-1.5 3.9a1 1 0 0 1-.9.6H3.4a.9.9 0 0 1-.9-.6z"/>',
  book: '<path d="M2.8 3.6h3.6c.7 0 1.3.3 1.6.8.3-.5.9-.8 1.6-.8h3.6v8.6H9.6c-.7 0-1.3.3-1.6.8-.3-.5-.9-.8-1.6-.8H2.8z"/><path d="M8 4.4v8.4"/>',
  copy: '<rect x="5.5" y="2.8" width="7.7" height="9.2" rx="1.2"/><path d="M3.2 5.6v6.6a1 1 0 0 0 1 1h5.6"/>',
  check: '<path d="M3.6 8.4 6.5 11.3 12.4 4.7"/>',
  grid: '<rect x="2.8" y="2.8" width="4.2" height="4.2" rx=".6"/><rect x="9" y="2.8" width="4.2" height="4.2" rx=".6"/><rect x="2.8" y="9" width="4.2" height="4.2" rx=".6"/><rect x="9" y="9" width="4.2" height="4.2" rx=".6"/>',
  chev: '<path d="M6 4l4 4-4 4"/>',
  chevL: '<path d="M10 4 6 8l4 4"/>',
  dockR: '<rect x="2.5" y="3" width="11" height="10" rx="1.6"/><path d="M9.6 3v10"/>',   // 摆到右边（写稿页旁边那一格，公用/写稿旁窗.js）
  dockB: '<rect x="2.5" y="3" width="11" height="10" rx="1.6"/><path d="M2.5 9.4h11"/>',   // 摆到下面
  play: '<path d="M5 3.4v9.2L12.6 8z" fill="currentColor"/>',
  pause: '<path d="M5.4 3.6v8.8M10.6 3.6v8.8" stroke-width="2.4"/>',
  prev: '<path d="M4 3.8v8.4" stroke-width="1.8"/><path d="M12.4 3.8 6.6 8l5.8 4.2z" fill="currentColor"/>',
  next: '<path d="M12 3.8v8.4" stroke-width="1.8"/><path d="M3.6 3.8 9.4 8l-5.8 4.2z" fill="currentColor"/>',
  sound: '<path d="M2.8 6.1h2.4l3.3-2.6v9l-3.3-2.6H2.8z"/><path d="M10.7 5.8a3.2 3.2 0 0 1 0 4.4M12.4 4.1a5.6 5.6 0 0 1 0 7.8"/>',
  mute: '<path d="M2.8 6.1h2.4l3.3-2.6v9l-3.3-2.6H2.8z"/><path d="M10.6 6.2l3.4 3.6M14 6.2l-3.4 3.6"/>',
  film: '<rect x="2.6" y="3.2" width="10.8" height="9.6" rx="1.3"/><path d="M5.2 3.2v9.6M10.8 3.2v9.6M2.6 6.4h2.6M2.6 9.6h2.6M10.8 6.4h2.6M10.8 9.6h2.6"/>',
  image: '<rect x="2.6" y="3.2" width="10.8" height="9.6" rx="1.3"/><circle cx="6" cy="6.4" r="1.1"/><path d="m2.9 11.6 3.3-3.2 2.2 2 1.9-1.7 3 2.9"/>',
  doc: '<path d="M4 2.6h5.2l2.8 2.8v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.6a1 1 0 0 1 1-1z"/><path d="M9 2.8v2.8h2.8M5.4 8.2h5.2M5.4 10.6h3.6"/>',
  file: '<path d="M4 2.6h5.2l2.8 2.8v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.6a1 1 0 0 1 1-1z"/><path d="M9 2.8v2.8h2.8"/>',
  more: '<circle cx="3.8" cy="8" r=".9" fill="currentColor"/><circle cx="8" cy="8" r=".9" fill="currentColor"/><circle cx="12.2" cy="8" r=".9" fill="currentColor"/>',
  refresh: '<path d="M12.8 7.4A4.9 4.9 0 1 0 11.4 11"/><path d="M13 3.6v3.8H9.2"/>',
  cloud: '<path d="M4.7 12.6h6.6a2.7 2.7 0 0 0 .5-5.35 3.7 3.7 0 0 0-7.1-.9 3.15 3.15 0 0 0 0 6.25z"/>',
  sideL: '<rect x="2.6" y="3" width="10.8" height="10" rx="1.4"/><path d="M6.4 3v10M10.6 6.4 9 8l1.6 1.6"/>',
  sideR: '<rect x="2.6" y="3" width="10.8" height="10" rx="1.4"/><path d="M6.4 3v10M9.2 6.4 10.8 8l-1.6 1.6"/>',
  pen: '<path d="M10.6 3.2 12.8 5.4 6 12.2l-3 .8.8-3z"/><path d="M9.4 4.4l2.2 2.2"/>',
  open: '<path d="M9.2 3h3.8v3.8M13 3 7.6 8.4"/><path d="M11.4 9.4v2.6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5.6a1 1 0 0 1 1-1h2.6"/>',
  zoom: '<circle cx="7" cy="7" r="4"/><path d="m10 10 3 3M5.4 7h3.2M7 5.4v3.2"/>',
  clock: '<circle cx="8" cy="8" r="5.4"/><path d="M8 5v3.2l2.2 1.4"/>',
  flow: '<rect x="2.4" y="2.6" width="4.6" height="3.6" rx=".9"/><rect x="9" y="6.2" width="4.6" height="3.6" rx=".9"/><rect x="2.4" y="9.8" width="4.6" height="3.6" rx=".9"/><path d="M7 4.4h2.6a1.7 1.7 0 0 1 1.7 1.7M11.3 9.8a1.8 1.8 0 0 1-1.8 1.8H7"/>',
  // 12-14：小说改编（改编工作台）用到、这里原来没有的，照这一套的 16 格、线宽重画（名字照它的叫法）
  search: '<circle cx="7" cy="7" r="4"/><path d="m10 10 3 3"/>',
  lock: '<rect x="3.4" y="7.2" width="9.2" height="6.2" rx="1.3"/><path d="M5.4 7.2V5.4a2.6 2.6 0 0 1 5.2 0v1.8"/>',
  unlock: '<rect x="3.4" y="7.2" width="9.2" height="6.2" rx="1.3"/><path d="M5.4 7.2V5.4a2.6 2.6 0 0 1 5-1.2"/>',
  spark: '<path d="M7.3 2 8.6 5.4 12 6.7 8.6 7.9 7.3 11.3 6 7.9 2.6 6.7 6 5.4z"/><path d="M12.4 10.2v3.6M10.6 12h3.6"/>',
  alert: '<path d="M8 2.7 14 13.3H2z"/><path d="M8 6.6v2.8M8 11.4v.3"/>',
  'chev-down': '<path d="M4 6l4 4 4-4"/>',
  undo: '<path d="M6 4.4 3.2 7.2 6 10"/><path d="M3.2 7.2h6.1a3.1 3.1 0 0 1 0 6.2H7.6"/>',
  redo: '<path d="M10 4.4l2.8 2.8L10 10"/><path d="M12.8 7.2H6.7a3.1 3.1 0 0 0 0 6.2h1.7"/>',
  focus: '<path d="M2.7 6V2.7H6M10 2.7h3.3V6M13.3 10v3.3H10M6 13.3H2.7V10"/>',
  download: '<path d="M8 2.7v7.3M5 7.3l3 3 3-3M3.3 13.3h9.4"/>',
  upload: '<path d="M8 10.7V3.3M5 6.3l3-3 3 3M3.3 13.3h9.4"/>',
  settings: '<circle cx="8" cy="8" r="2"/><path d="M8 1.7v2M8 12.3v2M1.7 8h2M12.3 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M3.5 12.5l1.4-1.4M11.1 4.9l1.4-1.4"/>',
  split: '<path d="M2.7 8h10.6M5.3 4.7 8 2l2.7 2.7M5.3 11.3 8 14l2.7-2.7"/>',
  merge: '<path d="M2.7 8h10.6M5.3 2 8 4.7 10.7 2M5.3 14 8 11.3l2.7 2.7"/>',
  history: '<path d="M3.1 8a4.9 4.9 0 1 0 1.5-3.5"/><path d="M2.8 3.2v3.2H6M8 5.4v2.8l2 1.3"/>',
  trash: '<path d="M3.3 4.7h9.4M6.7 4.7v-2h2.6v2M4.7 4.7l.6 8.6h5.4l.6-8.6"/>',
  eye: '<path d="M2 8s2.3-4.3 6-4.3S14 8 14 8s-2.3 4.3-6 4.3S2 8 2 8z"/><circle cx="8" cy="8" r="1.8"/>',
  list: '<path d="M6 4.7h6.7M6 8h6.7M6 11.3h6.7"/><circle cx="3.4" cy="4.7" r=".6" fill="currentColor"/><circle cx="3.4" cy="8" r=".6" fill="currentColor"/><circle cx="3.4" cy="11.3" r=".6" fill="currentColor"/>',
  help: '<circle cx="8" cy="8" r="5.4"/><path d="M6.4 6.5a1.6 1.6 0 1 1 2.3 1.5c-.5.3-.7.6-.7 1.2M8 11.1v.2"/>',
  moon: '<path d="M13.3 9.7A5.3 5.3 0 0 1 6.3 2.7a5.3 5.3 0 1 0 7 7z"/>',
  user: '<circle cx="8" cy="5.3" r="2.3"/><path d="M3.3 13.3a4.7 4.7 0 0 1 9.4 0"/>',
  hook: '<path d="M10.7 3.4v6.4a2.7 2.7 0 0 1-5.4 0v-.6"/><path d="M5.3 9.2l-1 1.3M5.3 9.2l1.3.8"/><circle cx="10.7" cy="2.7" r=".7"/>',
  caption: '<path d="M3.8 3.8h8.4M8 3.8v8.6M6.2 12.4h3.6"/>',
  note: '<path d="M3.2 3.2h9.6v6.5l-3.1 3.1H3.2z"/><path d="M9.7 12.8V9.7h3.1"/>',
  indoor: '<path d="M2.7 7.7 8 3.3l5.3 4.4"/><path d="M4.3 6.7v6h7.4v-6"/><path d="M7 12.7v-3h2v3"/>',
  outdoor: '<path d="M2 12.7l4-6.3 2.4 3.7 1.6-2.1 4 4.7z"/><circle cx="11.3" cy="4.3" r="1.1"/>',
  sun: '<circle cx="8" cy="8" r="2.4"/><path d="M8 2.3v1.5M8 12.2v1.5M2.3 8h1.5M12.2 8h1.5M4 4l1 1M11 11l1 1M4 12l1-1M11 5l1-1"/>',
  columns: '<rect x="2.5" y="3" width="11" height="10" rx="1.6"/><path d="M6.4 3v10M2.5 6.4h3.9M2.5 9.6h3.9"/>',
  grip: '<circle cx="6" cy="4.3" r=".6" fill="currentColor"/><circle cx="10" cy="4.3" r=".6" fill="currentColor"/><circle cx="6" cy="8" r=".6" fill="currentColor"/><circle cx="10" cy="8" r=".6" fill="currentColor"/><circle cx="6" cy="11.7" r=".6" fill="currentColor"/><circle cx="10" cy="11.7" r=".6" fill="currentColor"/>',
  text: '<path d="M3.3 4.7h9.4M3.3 8h9.4M3.3 11.3h6"/>',
  blank: '',   // 空的：菜单里没打勾的那几项拿它占住图标的位置，字才对得齐
};
/* 小说改编的叫法，和上面同一个图：chev-right 就是 chev，chev-left 就是 chevL，panel 就是 dockR */
ICON['chev-right'] = ICON.chev;
ICON['chev-left'] = ICON.chevL;
ICON.panel = ICON.dockR;
function icon(n, cls) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('class', 'ic' + (cls ? ' ' + cls : '')); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICON[n] || '';
  return s;
}

/* ---------- 新加的几样的样子（12-14）：提示条上的按钮、对话框右上角的 ×、菜单 ----------
   只管这几样自己的类名，别的照旧在 样式.css、提示条.css、流水线.css；颜色只用 皮肤.css 的变量（规范第 31 条）。
   头一回用到才放进 <head>：没用到的页面一点不变；桌面版校样台认纸面会跟着重认一遍 */
const CSS = `
.toast.act { pointer-events: auto; }
.toast-act { flex: none; margin: -3px -9px -3px 0; padding: 3px 9px; border: 0; border-radius: 999px; background: none; color: inherit; font: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.toast-act:hover, .toast-act:focus-visible { outline: none; background: color-mix(in srgb, currentColor 16%, transparent); }
.dlg.has-x { position: relative; }
.dlg.has-x > h3 { padding-right: 34px; }
.dlg.pin.has-x > h3 { padding-right: 62px; }
.dlg-x { position: absolute; top: 14px; right: 14px; width: 32px; height: 32px; padding: 0; }
.fl-pop.fl-menu { position: fixed; z-index: 60; width: auto; min-width: 168px; max-width: min(360px, calc(100vw - 16px)); max-height: min(480px, calc(100vh - 16px)); overflow: auto; display: flex; flex-direction: column; padding: 5px; border-radius: 9px; background: var(--sheet); box-shadow: 0 0 0 1px rgb(from var(--line-2) r g b / .95), 0 18px 44px -16px rgb(from var(--shade) r g b / .5); }
.fl-mi { flex: none; display: flex; align-items: center; gap: 9px; width: 100%; padding: 6px 10px; border: 0; border-radius: 6px; background: none; color: var(--ink); font: inherit; font-size: 13.5px; line-height: 1.4; text-align: left; white-space: nowrap; cursor: pointer; }
.fl-mi:hover, .fl-mi:focus { outline: none; background: rgb(from var(--ink) r g b / .07); }
.fl-mi:disabled { opacity: .45; cursor: default; background: none; }
.fl-mi.zhu { color: var(--zhu); }
.fl-mi > .ic { width: 15px; height: 15px; color: var(--ink-3); }
.fl-mi.zhu > .ic { color: inherit; }
.fl-mi-t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.fl-mi-k { margin-left: 18px; font-size: 12px; color: var(--ink-4); }
.fl-mi-h { flex: none; padding: 7px 10px 3px; font-size: 12px; letter-spacing: .16em; color: var(--ink-3); }
.fl-mi-sep { flex: none; height: 1px; margin: 5px 6px; background: var(--line); }
`;
const css = () => { if (!document.getElementById('ui-css')) document.head.append(h('style', { id: 'ui-css' }, CSS)); };

/* ---------- 提示、对话框 ---------- */
/* 提示条：toast(话)、toast(话, 'err')（红的）照旧；也可以 toast(话, { type, actions, action, ms, onClose })：
     type 'err'（写 'error' 一样）或别的样式名；actions: [{ label, fn }]（只一个写 action）：条上摆按钮，点了先收起再做 fn；
     ms 停多久（0 = 不自己走，等 close()）；不写照旧：红的 6 秒、带按钮的 6 秒、别的 3.6 秒；onClose：走的时候叫一声。
   带按钮的能点（别的照旧点得穿），鼠标停在上面、按钮有焦点时不走，挪开再从头计。最多摞 3 条，再来就把最早那条收掉。
   回 { close(), el } */
const TOASTS = [];   // 还摆着的提示条，最早的在前
function toast(msg, opt) {
  const o = opt && typeof opt === 'object' ? opt : { type: opt };
  const kind = o.type === 'error' ? 'err' : o.type;
  const acts = (Array.isArray(o.actions) ? o.actions : o.action ? [o.action] : []).filter(Boolean);
  const ms = o.ms != null ? o.ms : acts.length || kind === 'err' ? 6000 : 3600;
  const el = h('div', { class: ['toast', kind, acts.length && 'act'], role: kind === 'err' ? 'alert' : 'status' }, h('i', { class: 's' }), h('span', null, msg));
  let timer = 0;
  const t = {
    el,
    close(now) {   // now：马上拿掉（摞多了挤掉的）；不然淡出
      const i = TOASTS.indexOf(t);
      if (i < 0) return;
      TOASTS.splice(i, 1);
      clearTimeout(timer);
      if (now) el.remove(); else { el.classList.add('out'); setTimeout(() => el.remove(), 500); }
      if (o.onClose) o.onClose();
    },
  };
  const arm = () => { clearTimeout(timer); if (ms > 0) timer = setTimeout(() => t.close(), ms); };
  if (acts.length) {
    css();
    for (const a of acts) el.append(h('button', { class: 'toast-act', type: 'button', onclick: () => { if (!TOASTS.includes(t)) return; t.close(); if (a.fn) a.fn(); } }, a.label));   // 已经在淡出的再点不算（连点两下只做一回）
    el.addEventListener('mouseenter', () => clearTimeout(timer));
    el.addEventListener('mouseleave', arm);
    el.addEventListener('focusin', () => clearTimeout(timer));
    el.addEventListener('focusout', arm);
  }
  box('toasts').append(el);
  for (let i = TOASTS.length - 1; i >= 0; i--) if (!TOASTS[i].el.isConnected) TOASTS.splice(i, 1);   // 页面自己清掉的不算
  TOASTS.push(t);
  while (TOASTS.length > 3) TOASTS[0].close(true);
  arm();
  return { close: () => t.close(), el };
}
/* 对话框：dialog(close => 框, 选项) → Promise：关的时候给的那个值（Esc、点外面、× 是 null）。不给选项照旧。
   选项（12-14 加）：closable: false 不许 Esc、点外面关，也不摆 ×（只能框里的按钮关）；x: true 右上角摆个 ×；
     onClose(值) 关的时候叫一声；focus：先放到哪（元素、给元素的函数、或框里的选择器），不写照旧找 [data-focus]、头一个输入框；
     trap: true 按 Tab 只在框里转；restore: true 关了把焦点还给打开前那一处；wide: true 宽一号（样式.css 的 .dlg.wide）。
   框上标好 role="dialog"、aria-modal（有 h3 就拿它当名字）。从这个框里弹出来的小窗、菜单还开着时，Esc、Tab 先归它。
   回的 Promise 上带 close(值)（从外面关）和 el（build 给的那个框） */
const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
function keepIn(e, root) {   // 按 Tab 只在 root 里转
  const list = [...root.querySelectorAll(FOCUSABLE)].filter(x => x.offsetParent !== null || x === document.activeElement);
  if (!list.length) { e.preventDefault(); return; }
  const a = document.activeElement, first = list[0], last = list[list.length - 1];
  if (!root.contains(a)) { e.preventDefault(); first.focus(); }
  else if (e.shiftKey && a === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
}
function dialog(build, opt) {
  const o = opt || {}, closable = o.closable !== false, mine = ++SEQ, prev = document.activeElement;
  let close, root;
  const p = new Promise(resolve => {
    const mask = h('div', { class: 'mask' });
    let done = false;
    close = v => {
      if (done) return; done = true;
      mask.classList.add('out');
      document.removeEventListener('keydown', onKey, true);
      setTimeout(() => mask.remove(), 180);
      if (o.restore && prev && prev.isConnected && prev.focus) prev.focus();
      if (o.onClose) o.onClose(v);
      resolve(v);
    };
    const top = () => mask === [...document.querySelectorAll('#layer > .mask:not(.out)')].pop();   // 叠着两层时，Esc 只关最上面那层
    const onKey = e => {
      if (!top() || (POP && POP.seq > mine)) return;
      if (e.key === 'Escape' && !isComposing(e)) { e.preventDefault(); e.stopPropagation(); if (closable) close(null); }
      else if (e.key === 'Tab' && o.trap) keepIn(e, mask);
    };
    root = build(close);
    mask.append(root);
    if (root instanceof Element) {
      if (!root.hasAttribute('role')) root.setAttribute('role', 'dialog');
      root.setAttribute('aria-modal', 'true');
      const t = root.querySelector('h3');
      if (t) { t.id = t.id || 'dlg-t' + mine; root.setAttribute('aria-labelledby', t.id); }
      if (o.wide) root.classList.add('wide');
      if (o.x && closable) { css(); root.classList.add('has-x'); root.append(h('button', { class: 'btn ghost dlg-x', type: 'button', title: '关掉', 'aria-label': '关掉', onclick: () => close(null) }, icon('x'))); }
    }
    if (closable) mask.addEventListener('mousedown', e => { if (e.target === mask) close(null); });
    document.addEventListener('keydown', onKey, true);
    box('layer').append(mask);
    setTimeout(() => {
      if (done) return;
      const f = (typeof o.focus === 'function' ? o.focus() : typeof o.focus === 'string' ? mask.querySelector(o.focus) : o.focus)
        || mask.querySelector('[data-focus]') || mask.querySelector('input,select,textarea');
      if (f) f.focus();
    }, 40);
  });
  p.close = v => close(v);
  p.el = root;
  return p;
}
/* 搭对话框的样子：标题、小字说明、正文、底下一排按钮；opt.wide：宽一号 */
function dlgShell(title, sub, body, acts, opt) {
  return h('div', { class: ['dlg', opt && opt.wide && 'wide'] }, h('h3', null, title), sub ? h('div', { class: 'dlg-sub' }, sub) : null, body ? h('div', { class: 'dlg-body' }, body) : null, h('div', { class: 'acts' }, acts));
}
function confirmDlg({ title, body, ok = '确定', cancel = '取消', danger }) {
  return dialog(close => dlgShell(title, body, null, [
    h('button', { class: 'btn ghost', onclick: () => close(false) }, cancel),
    h('button', { class: 'btn ' + (danger ? 'zhu' : 'ink'), 'data-focus': '', onclick: () => close(true) }, ok),
  ]));
}
function choiceDlg({ title, body, buttons }) {
  return dialog(close => dlgShell(title, body, null, buttons.map(b => h('button', { class: 'btn ' + (b.cls || ''), 'data-focus': b.focus ? '' : null, onclick: () => close(b.value) }, b.label))));
}
function chips(options, value, onChange) {
  const wrap = h('div', { class: 'chips' });
  let cur = value;
  const paint = () => [...wrap.children].forEach(c => c.classList.toggle('on', cur === c.dataset.v));
  for (const [v, label] of options) {
    wrap.append(h('button', { class: 'chip', type: 'button', 'data-v': v, onclick: () => { cur = v; paint(); onChange && onChange(cur); } }, label));
  }
  paint();
  wrap.get = () => cur;
  return wrap;
}
const field = (label, input, hint) => h('label', { class: 'fld' }, h('span', null, label), input, hint ? h('em', null, hint) : null);
/* 问一个名字：check 返回一句话就是不行，照实写在下面。点「好」回去掉头尾空白的字，取消回 null。
   12-14 加：multiline: true 打字框是多行的（Enter 换行，Ctrl + Enter 交上），rows 几行高（默认 3）；placeholder 框里没字时的灰字 */
function inputDlg({ title, body, label, value = '', ok = '好', check, multiline, placeholder, rows = 3 }) {
  const inp = multiline ? h('textarea', { class: 'inp', rows, placeholder, spellcheck: 'false' }) : h('input', { class: 'inp', value, placeholder, spellcheck: 'false' });
  if (multiline) inp.value = value;
  const err = h('div', { class: 'fld-err' });
  return dialog(close => {
    const done = async () => { const v = inp.value.trim(); const msg = check ? await check(v) : ''; if (msg) { err.textContent = msg; return; } close(v); };
    inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !isComposing(e) && (!multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); done(); } });
    inp.addEventListener('input', () => { err.textContent = ''; });
    setTimeout(() => { inp.focus(); const dot = multiline ? -1 : value.lastIndexOf('.'); inp.setSelectionRange(0, dot > 0 ? dot : value.length); }, 60);
    return dlgShell(title, body, [field(label, inp), err],
      [h('button', { class: 'btn ghost', onclick: () => close(null) }, '取消'), h('button', { class: 'btn ink', onclick: done }, ok)]);
  });
}
async function copyText(text, ok) {
  try { await navigator.clipboard.writeText(text); toast(ok || '复制好了'); return true; }
  catch (e) { /* 浏览器不让写剪贴板：摆出来让人自己复制 */ }
  const inp = h('input', { class: 'inp', value: text, readonly: true, spellcheck: 'false' });
  setTimeout(() => { inp.focus(); inp.select(); }, 60);
  await dialog(close => dlgShell('复制', '浏览器没让直接复制。已经选好了，按 Ctrl + C 复制。', [inp],
    h('button', { class: 'btn ink', onclick: () => close() }, '好了')));
  return false;
}

/* ---------- 「AI 用」那一排：交给哪个 AI，旁边跟着它的模型、推理深度（流水线顶栏、审片台共用；选的记在 底座.js 的 CH）----------
   cls：样式名的头，摆出来是 <cls>-box 包着几个 <cls>，下拉框是 <cls>-sel，定不了的那句是 <cls>-fixed；tip：「AI 用」下拉框上的说明。
   一个 AI 都调不起来就不摆；只有一个就不给选，写「交给 X」 */
function aiPicker(cls, tip) {
  const { CH } = window.Base;
  if (!CH.list.length) return null;
  const box = kids => h('span', { class: cls + '-box' }, kids);
  const pick = (k, label, say) => {   // k：'模型' 或 '深度'；这个 AI 定不了这一样就不出
    const c = CH.info();
    if (!c || !(c[k] || []).length) return null;
    const dn = c['默认' + k + '名'];
    const sel = h('select', { class: cls + '-sel', title: say + (c[k + '说明'] || '') }, h('option', { value: '' }, '默认' + (dn ? '（' + dn + '）' : '')), c[k].map(d => h('option', { value: d.id }, d.名)));
    sel.value = CH.opt(k);
    sel.addEventListener('change', () => { CH.setOpt(c.id, k, sel.value); sel.blur(); toast(CH.say()); });
    return h('label', { class: cls }, label, sel);
  };
  const opts = () => {   // 定不了的合成一句「照 Codex（Terra · 最高）」；给我提示词：用哪个 AI、什么模型你自己定
    const c = CH.info();
    if (!c || c.hand === 'self') return h('span');
    const md = pick('模型', '模型', '用它的哪个模型。'), dp = pick('深度', '推理', '想得多深：越深越慢。');
    const fixed = [!md && c.默认模型名, !dp && c.默认深度名].filter(Boolean).join(' · ');
    const label = !md && !dp ? '模型、推理' : !md ? '模型' : !dp ? '推理' : '';
    const say = [...new Set([!md && c.模型说明, !dp && c.深度说明].filter(Boolean))].join('\n');
    return box([md, dp, label ? h('span', { class: cls, title: say }, label, h('span', { class: cls + '-fixed' }, '照 ' + c.名 + (fixed ? '（' + fixed + '）' : ''))) : null]);
  };
  if (CH.list.length < 2) return box([CH.now() === CH.SELF ? h('span', { class: cls, title: '这台电脑上没找到 Codex、DeepSeek、豆包工作：点了把要交代的话给你，贴进你自己开的对话；它做完告诉项目，这里自动接着做' }, 'AI：复制给你自己的对话') : h('span', { class: cls }, '交给 ' + CH.name()), opts()]);
  const sel = h('select', { class: cls + '-sel', title: tip }, CH.list.map(c => h('option', { value: c.id, title: c.说明 }, c.名)));
  sel.value = CH.now();
  let op = opts();
  sel.addEventListener('change', () => { CH.set(sel.value); sel.blur(); const n = opts(); op.replaceWith(n); op = n; toast(CH.say()); });
  return box([h('label', { class: cls }, 'AI 用', sel), op]);
}

/* 缩小图：一次做两张，做好的留着。w：做多宽（小图 220，悬停看的大一点 640）。各页都用这一份，别另抄 */
const THUMB = new Map(), TQ = [], TSIZE = new Map();
let TBUSY = 0;
function pump() {
  while (TBUSY < 2 && TQ.length) {
    const job = TQ.shift(); TBUSY++;
    makeThumb(job.parts, job.w).then(job.res, job.rej).finally(() => { TBUSY--; pump(); });
  }
}
/* 把一张图缩到 w 宽，给 { url, w, h }。w 是 0、缩不了（不是图）就给原图，w、h 是 0。缩图只用这一份 */
async function shrink(blob, w) {
  if (w) try {
    const bmp = await createImageBitmap(blob, { resizeWidth: w, resizeQuality: 'medium' });
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    c.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
    return { url: URL.createObjectURL(await c.convertToBlob({ type: 'image/jpeg', quality: .84 })), w: c.width, h: c.height };
  } catch (e) { /* 缩不了：给原图 */ }
  return { url: URL.createObjectURL(blob), w: 0, h: 0 };
}
async function makeThumb(parts, w) {
  const { buf } = await FS.read(parts);
  const ext = parts[parts.length - 1].split('.').pop().toLowerCase();
  const t = await shrink(new Blob([buf], { type: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) }), w);
  if (t.w) TSIZE.set(t.url, [t.w, t.h]);
  return t.url;
}
/* 做好的这张多宽多高：先按比例占好位置，图出来不跳 */
const thumbSize = u => TSIZE.get(u) || null;
/* 图重出过（同一个路径换了内容）：做好的缩小图不能再用。parts：只扔这一张；不给就全扔 */
function dropThumbs(parts) {
  const one = parts && parts.join('/');
  for (const [k, p] of THUMB) if (!one || k.slice(0, k.lastIndexOf('@')) === one) {
    THUMB.delete(k);
    p.then(u => setTimeout(() => { URL.revokeObjectURL(u); TSIZE.delete(u); }, 1000), () => {});   // 等一会再收：刚拿到这张的图还在读
  }
}
function thumbOf(parts, w) {
  const k = parts.join('/') + '@' + w;
  if (!THUMB.has(k)) {
    const p = new Promise((res, rej) => { TQ.push({ parts, w, res, rej }); pump(); });
    p.catch(() => { if (THUMB.get(k) === p) THUMB.delete(k); });
    THUMB.set(k, p);
  }
  return THUMB.get(k);
}
/* 露出来（离屏幕 400 像素以内）才做：小图多的地方用。fn 只跑一次 */
const SEEN = new WeakMap();
const SEEN_IO = new IntersectionObserver(es => {
  for (const e of es) if (e.isIntersecting) { SEEN_IO.unobserve(e.target); const fn = SEEN.get(e.target); SEEN.delete(e.target); if (fn) fn(e.target); }
}, { rootMargin: '400px' });
function whenSeen(el, fn) { SEEN.set(el, fn); SEEN_IO.observe(el); return el; }
function thumbImg(parts, w) {
  const img = h('img', { alt: '', draggable: 'false' });
  thumbOf(parts, w || 220).then(u => { img.src = u; }).catch(() => {});
  return img;
}

/* ---------- 弹出来的小东西：悬停看大图、挨着按钮的小窗 ---------- */
let HOV = null, HOV_T = 0;
function hideHov() { clearTimeout(HOV_T); if (HOV) { HOV.remove(); HOV = null; } }
/* 鼠标停在一张小图上：旁边弹出大一点的 */
function hoverable(el, parts, title, sub) {
  el.addEventListener('mouseenter', () => {
    clearTimeout(HOV_T);
    HOV_T = setTimeout(() => {
      if (!el.isConnected) return;
      hideHov();
      const img = thumbImg(parts, 640);
      HOV = h('div', { class: 'fl-hov' }, img, h('div', { class: 'fl-hov-n' }, title || ''), sub ? h('div', { class: 'fl-hov-p' }, sub) : null);
      document.body.append(HOV);
      const put = () => {
        if (!HOV || !el.isConnected) return;
        const r = el.getBoundingClientRect(), w = HOV.offsetWidth, hh = HOV.offsetHeight;
        const left = r.right + 10 + w <= innerWidth - 8 ? r.right + 10 : r.left - 10 - w >= 8 ? r.left - 10 - w : Math.max(8, innerWidth - w - 8);
        HOV.style.left = left + 'px';
        HOV.style.top = Math.max(8, Math.min(r.top - 20, innerHeight - hh - 8)) + 'px';
      };
      put(); img.addEventListener('load', put);
    }, 350);
  });
  el.addEventListener('mouseleave', hideHov);
  el.addEventListener('mousedown', hideHov);
}
let POP = null;
function closePop() {
  if (!POP) return;
  const p = POP; POP = null;
  const had = p.el.contains(document.activeElement);
  p.el.remove();
  document.removeEventListener('mousedown', p.out, true);
  document.removeEventListener('keydown', p.key, true);
  window.removeEventListener('resize', closePop);
  if (p.scroll) window.removeEventListener('scroll', p.scroll, true);
  if (p.onClose) p.onClose(had);
}
/* 挨着 anchor 弹一个小窗；点别处、按 Esc、滚动页面就收起。回这个小窗。
   opt（12-14 加，菜单用）：cls 再加的样式名；role 默认 dialog；onClose(收起时焦点在不在小窗里) 收起时叫一声 */
function popover(anchor, build, opt) {
  const o = opt || {};
  closePop(); hideHov();
  const el = h('div', { class: ['fl-pop', o.cls], role: o.role || 'dialog' });
  const p = { el, anchor, menu: o.role === 'menu', onClose: o.onClose, seq: ++SEQ };
  p.out = e => { if (!el.contains(e.target) && !anchor.contains(e.target)) closePop(); };
  p.key = e => { if (e.key === 'Escape' && !isComposing(e)) { e.preventDefault(); e.stopPropagation(); closePop(); } };
  el.append(...[build(closePop)].flat(Infinity).filter(Boolean));
  document.body.append(el);
  const r = anchor.getBoundingClientRect(), w = el.offsetWidth, hh = el.offsetHeight;
  el.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
  el.style.top = (r.bottom + 6 + hh <= innerHeight - 8 ? r.bottom + 6 : r.top - 6 - hh >= 8 ? r.top - 6 - hh : Math.max(8, innerHeight - hh - 8)) + 'px';
  document.addEventListener('mousedown', p.out, true);
  document.addEventListener('keydown', p.key, true);
  window.addEventListener('resize', closePop);
  p.scroll = e => { if (e.target instanceof Node && el.contains(e.target)) return; closePop(); };   // 滚页面就收起；在小窗自己的清单里滚不算
  window.addEventListener('scroll', p.scroll, true);
  POP = p;
  return el;
}
/* 菜单（12-14 加）：挨着 anchor 弹一列能点的，照 popover 摆、点别处或 Esc 收。items 里每一项：
     { label, icon, kbd, danger, disabled, fn }：icon 是 ICON 里的名字（没打勾的写 'blank' 占位），kbd 右边的小字，danger 红字，点了先收起再做 fn；
     'sep' 一道线；{ title } 一行小标题；空的跳过。
   打开时焦点在头一项；↑↓ 挑，Home、End 到头，回车、空格点，Tab、Esc 收起（焦点回到打开前那一处）；同一个按钮再点一次就收起。
   回 { close(), el } */
function menu(anchor, items) {
  if (POP && POP.menu && POP.anchor === anchor) { closePop(); return { close() {}, el: null }; }
  css();
  const prev = POP && POP.el.contains(document.activeElement) ? anchor : document.activeElement, btns = [];   // 从开着的小窗、菜单里直接换开这个：收起时焦点回这个按钮
  const row = (it, close) => {
    if (it === 'sep') return h('div', { class: 'fl-mi-sep', role: 'separator' });
    if (it.title && !it.fn) return h('div', { class: 'fl-mi-h', role: 'presentation' }, it.title);
    const b = h('button', {
      class: ['fl-mi', it.danger && 'zhu'], type: 'button', role: 'menuitem', tabindex: '-1', disabled: it.disabled,
      onclick: () => { close(); if (it.fn) it.fn(); },
      onmousemove: () => { if (!b.disabled && document.activeElement !== b) b.focus({ preventScroll: true }); },
    }, it.icon ? icon(it.icon) : null, h('span', { class: 'fl-mi-t' }, it.label), it.kbd ? h('span', { class: 'fl-mi-k' }, it.kbd) : null);
    btns.push(b);
    return b;
  };
  const el = popover(anchor, close => (items || []).filter(Boolean).map(it => row(it, close)), {
    cls: 'fl-menu', role: 'menu',
    onClose: had => { anchor.setAttribute('aria-expanded', 'false'); if (had && prev && prev.isConnected && prev.focus) prev.focus(); },
  });
  anchor.setAttribute('aria-haspopup', 'menu');
  anchor.setAttribute('aria-expanded', 'true');
  const go = i => { const on = btns.filter(b => !b.disabled); if (on.length) on[(i % on.length + on.length) % on.length].focus({ preventScroll: true }); };
  el.addEventListener('keydown', e => {
    if (isComposing(e)) return;
    const i = btns.filter(b => !b.disabled).indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); go(i + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); go(i < 0 ? -1 : i - 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(-1); }
    else if (e.key === 'Tab') { e.preventDefault(); closePop(); }
  });
  go(0);
  return { close: () => { if (POP && POP.el === el) closePop(); }, el };
}
/* 钉在另一条下面：el 是 position: sticky 的一条，钉在 above（也钉着的，比如步骤条；窄了会折行，高度不定）下面，照它的底边量；钉住时加 .stuck（底下一道线）。
   滚动、改窗口大小、重画以后各量一回（资产详情.js 的标题行、提示词那一步的筛选都用它） */
function pinUnder(el, above) {
  if (!el) return;
  const pin = above ? (parseFloat(getComputedStyle(above).top) || 0) + above.offsetHeight : 0;
  el.style.top = pin + 'px';
  el.classList.toggle('stuck', el.getBoundingClientRect().top <= pin + 1);
}

window.UI = { h, add, icon, ICON, toast, dialog, dlgShell, confirmDlg, choiceDlg, chips, field, inputDlg, copyText, aiPicker, shrink, thumbOf, thumbImg, thumbSize, dropThumbs, whenSeen, hoverable, hideHov, popover, closePop, menu, pinUnder, get popOpen() { return !!POP; } };
})();

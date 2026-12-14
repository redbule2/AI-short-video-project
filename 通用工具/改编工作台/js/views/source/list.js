// source/list.js · 左栏章节列表：按卷分组（卷名贴顶）、筛选、只看有问题的章、当前章高亮、键盘上下换章。
// 一本 1000 章的书：整列只在章节数据变了时画一次；筛选只改每行的 hidden，换章只改两行的 class，不整列重画。

import { h, fmtChars } from '../../core/dom.js';
import { isFlagged, flagText, makeMatcher } from './model.js';

export function createChapterList({ onPick }) {
  const input = h('input', {
    class: 'input', type: 'search', placeholder: '找章节：标题或第几章',
    'aria-label': '找章节：标题或第几章', autocomplete: 'off', spellcheck: 'false',
  });
  const listEl = h('div', { class: 'ch-list', role: 'listbox', 'aria-label': '章节' });
  const emptyEl = h('div', { class: 'empty', hidden: true, style: 'padding:32px 16px' },
    h('div', { class: 'empty__text small' }, ''));
  const head = h('div', { class: 'col__head' }, input);
  const el = h('aside', { class: 'col col--left', 'aria-label': '章节列表' }, head, listEl, emptyEl);

  let items = [];          // [{ c, row }]
  const byId = new Map();  // id → item
  let vols = [];           // [{ el, items: [] }]
  let currentId = null;
  let matcher = null;
  let onlyFlagged = false;

  // ───────── 画整列（只在章节数据变了时） ─────────
  // 12-14：一行一行用 h() 造（规范第 5 条：不拼 HTML），先攒在一个 DocumentFragment 里，整列一次放上去（一千章也只排一回版）
  function rowEl(c) {
    const flagged = isFlagged(c);
    const tip = flagged ? flagText(c) : '';
    const no = c.hidden || c.no == null ? '—' : String(c.no);
    const chars = c.hidden ? '不算正文' : fmtChars(c.chars || 0);
    const label = (c.hidden ? '不算正文：' : '第 ' + no + ' 章：') + (c.title || '') + (tip ? '。要看一眼：' + tip : '');
    return h('button', { type: 'button', role: 'option', tabindex: '-1', class: ['ch-row', c.hidden && 'is-hidden'], dataset: { id: c.id }, title: tip || null, 'aria-label': label },
      h('span', { class: 'ch-row__no' }, no),
      h('span', { class: 'ch-row__title ellipsis' }, flagged ? h('span', { class: 'ch-row__flag', 'aria-hidden': 'true' }) : null, c.title || c.rawTitle || ''),
      h('span', { class: 'ch-row__chars' }, chars));
  }

  function setData(chapters) {
    const frag = document.createDocumentFragment();
    items = [];
    byId.clear();
    vols = [];
    let vol = null;   // 现在这一卷：{ el（卷名那一行，没卷名是 null）, items }
    for (const c of chapters) {
      const v = c.vol || '';
      if (!vol || v !== vol.name) {
        vol = { name: v, el: v ? h('div', { class: 'ch-vol' }, v) : null, items: [] };
        vols.push(vol);
        if (vol.el) frag.appendChild(vol.el);
      }
      const it = { c, row: rowEl(c), vis: true };
      frag.appendChild(it.row);
      items.push(it);
      byId.set(c.id, it);
      vol.items.push(it);
    }
    listEl.replaceChildren(frag);
    const cur = currentId;
    currentId = null;
    applyFilter();
    if (cur) setCurrent(cur, { scroll: false });
  }

  // ───────── 筛选：只改 hidden ─────────
  function applyFilter() {
    let shown = 0;
    for (const it of items) {
      const vis = (!onlyFlagged || isFlagged(it.c)) && (!matcher || matcher(it.c));
      if (vis !== it.vis) { it.vis = vis; it.row.hidden = !vis; }
      if (vis) shown++;
    }
    for (const v of vols) {
      if (!v.el) continue;
      const any = v.items.some((it) => it.vis);
      if (v.el.hidden === any) v.el.hidden = !any;
    }
    if (!shown && items.length) {
      emptyEl.firstChild.textContent = onlyFlagged && !matcher ? '没有要看一眼的章了。' : '没找到这样的章。换个字试试，或者清空筛选框。';
      emptyEl.hidden = false;
    } else emptyEl.hidden = true;
    return shown;
  }

  function setFilter(text) { matcher = makeMatcher(text); return applyFilter(); }
  function setOnlyFlagged(v) { onlyFlagged = !!v; return applyFilter(); }

  // ───────── 当前章 ─────────
  function setCurrent(cid, { scroll = true, focus = false } = {}) {
    const prev = currentId && byId.get(currentId);
    const it = byId.get(cid);
    if (prev && prev !== it) { prev.row.classList.remove('is-on'); prev.row.tabIndex = -1; prev.row.removeAttribute('aria-selected'); }
    currentId = cid;
    if (!it) { const first = items.find((x) => x.vis); if (first) first.row.tabIndex = 0; return; }
    it.row.classList.add('is-on');
    it.row.tabIndex = 0;
    it.row.setAttribute('aria-selected', 'true');
    if (scroll) ensureVisible(it.row);
    if (focus) it.row.focus({ preventScroll: true });
  }

  // 让这一行在眼前（扣掉贴顶的筛选框和卷名）
  function ensureVisible(row) {
    if (!row || row.hidden || !el.isConnected) return;
    const box = el.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    const top = box.top + head.offsetHeight + (vols.length && vols.some((v) => v.el) ? 34 : 0);
    if (r.top < top) el.scrollTop -= top - r.top + 4;
    else if (r.bottom > box.bottom) el.scrollTop += r.bottom - box.bottom + 4;
  }

  // 相邻的看得见的章（dir = 1 往下，-1 往上）
  function neighbor(cid, dir) {
    let i = items.findIndex((x) => x.c.id === cid);
    if (i < 0) i = dir > 0 ? -1 : items.length;
    for (let j = i + dir; j >= 0 && j < items.length; j += dir) if (items[j].vis) return items[j].c.id;
    return null;
  }
  function edge(dir) {
    const list = dir > 0 ? items : items.slice().reverse();
    const it = list.find((x) => x.vis);
    return it ? it.c.id : null;
  }

  // ───────── 事件 ─────────
  listEl.addEventListener('click', (e) => {
    const row = e.target.closest('.ch-row');
    if (row && listEl.contains(row)) onPick(row.dataset.id, { focus: true, from: 'list' });
  });
  listEl.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    let to = null;
    if (e.key === 'ArrowDown') to = neighbor(currentId, 1);
    else if (e.key === 'ArrowUp') to = neighbor(currentId, -1);
    else if (e.key === 'Home') to = edge(1);
    else if (e.key === 'End') to = edge(-1);
    else if (e.key === 'PageDown' || e.key === 'PageUp') {
      const dir = e.key === 'PageDown' ? 1 : -1;
      to = currentId;
      for (let n = 0; n < 12; n++) { const x = neighbor(to, dir); if (!x) break; to = x; }
    } else return;
    e.preventDefault();
    if (to && to !== currentId) onPick(to, { focus: true, from: 'key' });
  });
  // 筛选框里按 ↓ 进列表，回车打开第一个找到的
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'Enter') {
      const cur = byId.get(currentId);
      const to = cur && cur.vis && e.key === 'ArrowDown' ? currentId : edge(1);
      if (to) { e.preventDefault(); onPick(to, { focus: true, from: 'key' }); }
    } else if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      input.value = '';
      setFilter('');
      if (currentId) ensureVisible(byId.get(currentId)?.row);
    }
  });
  input.addEventListener('input', () => {
    setFilter(input.value);
    const cur = byId.get(currentId);
    if (cur && cur.vis) ensureVisible(cur.row); else el.scrollTop = 0;
  });

  // 卷名贴在筛选框下面：量一下筛选框有多高
  function measure() { el.style.setProperty('--vol-top', head.offsetHeight + 'px'); }

  return {
    el, input, setData, setFilter, setOnlyFlagged, setCurrent, neighbor, measure,
    get currentId() { return currentId; },
    isVisible: (cid) => !!(byId.get(cid) && byId.get(cid).vis),
    firstVisible: () => edge(1),
    rowOf: (cid) => byId.get(cid)?.row || null,
  };
}

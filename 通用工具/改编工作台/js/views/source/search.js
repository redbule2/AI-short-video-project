// source/search.js · 搜原文（弹层）：输入即搜（200ms 内合并），「共 N 处」，上下键选、回车跳过去，Esc 关。
// 结果多时先画 50 条，滚到底再加。

import { h, debounce } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { modal } from '../../core/ui.js';

const FETCH_LIMIT = 500;   // 接口一次最多给 500 条
const PAGE = 50;
let lastQuery = '';         // 这次打开页面里上一次搜的词，再打开时接着用

export function openSearch(ctx, { onPick, onClose, initial } = {}) {
  let seq = 0;
  let hits = [];
  let total = 0;
  let drawn = 0;
  let active = -1;
  let curQ = '';

  const input = h('input', { class: 'input', type: 'search', placeholder: '要找的字，比如一个人名、一句话', 'aria-label': '要找的字', autocomplete: 'off', spellcheck: 'false' });
  const status = h('div', { class: 'small muted', role: 'status', style: 'min-height:20px' }, '');
  const list = h('div', { class: 'stack', role: 'listbox', 'aria-label': '找到的地方', style: 'gap:2px' });
  const more = h('div', { class: 'small faint', style: 'padding:8px 12px', hidden: true }, '');
  // 输入框和「共 N 处」钉在上面，结果跟着对话框滚
  const inputWrap = h('div', { class: 'g-sticky' }, input, status);
  const body = h('div', { class: 'stack', style: 'gap:6px' }, inputWrap, list, more);

  let closed = false;
  const m = modal({ title: '搜原文', body, wide: true, initialFocus: input, onClose: () => { closed = true; search.cancel(); if (onClose) onClose(); } });
  m.el.classList.add('g-search');   // 一样高、搜框钉在上面（app.css）

  function hitEl(hit, i) {
    const where = '第 ' + (hit.no == null ? '—' : hit.no) + ' 章 · ' + (hit.title || '');
    // 12-14：用 h() 造，不拼 HTML（规范第 5 条）
    return h('button', { class: 'hit', type: 'button', role: 'option', id: 'src-hit-' + i, tabindex: '-1', dataset: { i } },
      h('div', { class: 'hit__where' }, where),
      h('div', { class: 'hit__text' }, hit.before ? '…' : '', hit.before, h('mark', null, hit.match), hit.after, hit.after ? '…' : ''));
  }

  function drawMore() {
    if (drawn >= hits.length) return;
    const frag = document.createDocumentFragment();
    const end = Math.min(hits.length, drawn + PAGE);
    for (let i = drawn; i < end; i++) frag.appendChild(hitEl(hits[i], i));
    list.appendChild(frag);
    drawn = end;
    if (total > hits.length && drawn >= hits.length) {
      more.textContent = '先列出了前 ' + hits.length + ' 处。词再具体一点，能找得更准。';
      more.hidden = false;
    } else more.hidden = true;
  }

  function setActive(i, { scroll = true } = {}) {
    const old = list.querySelector('.hit.is-active');
    if (old) { old.classList.remove('is-active'); old.removeAttribute('aria-selected'); }
    if (i < 0 || !hits.length) { active = -1; input.removeAttribute('aria-activedescendant'); return; }
    active = Math.max(0, Math.min(hits.length - 1, i));
    while (active >= drawn) drawMore();
    const b = list.children[active];
    if (b) {
      b.classList.add('is-active');
      b.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', b.id);
      if (scroll) b.scrollIntoView({ block: 'nearest' });
    }
  }

  function pick(i) {
    const hit = hits[i];
    if (!hit) return;
    lastQuery = curQ;
    m.close();
    onPick && onPick(hit, curQ);
  }

  async function run(q) {
    const my = ++seq;
    curQ = q;
    if (!q.trim()) {
      hits = []; total = 0; drawn = 0; list.replaceChildren(); more.hidden = true;
      status.textContent = '输入要找的字，马上就找。';
      return;
    }
    const slow = setTimeout(() => { if (my === seq) status.textContent = '正在找…'; }, 300);
    try {
      const r = await api.get('/api/projects/' + encodeURIComponent(ctx.pid) + '/search', { q, limit: FETCH_LIMIT }, { quiet: true });
      if (my !== seq || closed) return;
      hits = (r && r.hits) || [];
      total = (r && r.total) || 0;
      drawn = 0;
      list.replaceChildren();
      list.scrollTop = 0;
      m.body.scrollTop = 0;
      if (!total) status.textContent = '没找到「' + q + '」。换个说法，或者少打几个字试试。';
      else status.textContent = '共 ' + total.toLocaleString('en-US') + ' 处' + (hits.length ? '，↑↓ 选，回车跳过去' : '');
      drawMore();
      setActive(hits.length ? 0 : -1, { scroll: false });
    } catch (err) {
      if (my !== seq || closed) return;
      status.textContent = '没搜成：' + (err.message || '再试一次。');
    } finally { clearTimeout(slow); }
  }
  const search = debounce((q) => run(q), 200);

  input.addEventListener('input', () => search(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'PageDown') { e.preventDefault(); setActive(active + 8); }
    else if (e.key === 'PageUp') { e.preventDefault(); setActive(active - 8); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (input.value !== curQ) { search.cancel(); run(input.value).then(() => { if (hits.length && !closed) pick(Math.max(0, active)); }); return; }
      if (hits.length) pick(Math.max(0, active));
    }
  });
  list.addEventListener('click', (e) => {
    const b = e.target.closest('.hit');
    if (b) pick(Number(b.dataset.i));
  });
  list.addEventListener('mousemove', (e) => {
    const b = e.target.closest('.hit');
    if (b && Number(b.dataset.i) !== active) setActive(Number(b.dataset.i), { scroll: false });
  });
  // 滚到底再加 50 条
  m.body.addEventListener('scroll', () => {
    const sb = m.body;
    if (sb.scrollTop + sb.clientHeight >= sb.scrollHeight - 120) drawMore();
  }, { passive: true });

  const start = initial != null && initial !== '' ? initial : lastQuery;
  input.value = start || '';
  if (input.value) run(input.value); else status.textContent = '输入要找的字，马上就找。';
  requestAnimationFrame(() => { try { input.select(); } catch { /* 没关系 */ } });

  return { close: () => m.close(), el: m.el, input };
}

// source/reader.js · 右栏：章工具条 + 原文（.reader，段首缩进）。
// 负责画原文、高亮关键词、正文里点一下出「从这里拆开」的线、标题就地改。真正的改动交给 source.js 去发请求。

import { h, fmtChars, iconNode } from '../../core/dom.js';
import { chapterHeading, paragraphsOf } from './model.js';

export function createReader({ onTitle, onMerge, onSplit, onHide, onRetry, onNeedFirstPara }) {
  const noEl = h('b', null, '');
  const charsEl = h('span', { class: 'muted' }, '');
  const btn = (icon, label, fn, title) => h('button', { class: 'btn ghost sm', type: 'button', title: title || label, onClick: fn }, iconNode(icon), h('span', null, label));
  const titleBtn = btn('pen', '改标题', () => editTitle());
  const mergeBtn = btn('merge', '并到上一章', () => onMerge());
  const splitBtn = btn('split', '从光标处拆开', () => onSplit(splitOff), '先在正文里点一下要拆的位置，再点这里');
  const hideLabel = h('span', null, '不算正文');
  const hideBtn = h('button', { class: 'btn ghost sm', type: 'button', onClick: () => onHide() }, iconNode('eye'), hideLabel);
  const tools = h('div', { class: 'row', style: 'gap:2px;flex-wrap:wrap;justify-content:flex-end' }, titleBtn, mergeBtn, splitBtn, hideBtn);
  const head = h('div', { class: 'col__head' }, noEl, charsEl, h('span', { class: 'spacer' }), tools);
  const article = h('article', { class: 'reader', 'aria-live': 'off' });
  const el = h('section', { class: 'col col--paper', 'aria-label': '原文' }, head, article);

  let chapter = null;
  let paras = [];
  let splitOff = null;
  let splitLine = null;
  let editing = null;

  function setTools(c, { busy = false } = {}) {
    const has = !!c;
    titleBtn.disabled = !has || busy;
    mergeBtn.disabled = !has || busy || !!c._first;
    mergeBtn.title = c && c._first ? '这是第一章，前面没有可以并进去的章' : '把这一章接到上一章的末尾';
    splitBtn.disabled = !has || busy;
    hideBtn.disabled = !has || busy;
    hideLabel.textContent = c && c.hidden ? '算回正文' : '不算正文';
    hideBtn.title = c && c.hidden ? '把这一章算回正文' : '这一章不算正文（比如作者的话、请假条），AI 不读它';
  }

  function setHead(c) {
    noEl.textContent = !c ? '' : c.hidden || c.no == null ? '不算正文' : '第 ' + c.no + ' 章';
    charsEl.textContent = c ? fmtChars(c.chars || 0) + ' 字' : '';
  }

  function titleEl(c) {
    return h('h2', { class: 'reader__title' }, chapterHeading(c));
  }

  // 正文 → 一段一段的 <p>（关键词高亮；at = 要跳到的那一处在原文里的位置）。
  // 12-14：用 h() 造，不拼 HTML（规范第 5 条）；先攒在一个 DocumentFragment 里，一回放上去
  function paraNodes(list, q, at) {
    const frag = document.createDocumentFragment();
    for (const p of list) {
      const kids = [];
      let target = false;
      if (q && p.text.includes(q)) {
        let i = 0; let k = p.text.indexOf(q);
        while (k >= 0) {
          const isAt = at != null && p.off + k === at;
          if (isAt) target = true;
          kids.push(p.text.slice(i, k), h('mark', { class: ['kw', isAt && 'is-at'], dataset: { at: isAt ? '1' : null } }, q));
          i = k + q.length;
          k = p.text.indexOf(q, i);
        }
        kids.push(p.text.slice(i));
      } else kids.push(p.text);
      frag.appendChild(h('p', { dataset: { off: p.off }, class: target ? 'hl' : null }, kids));
    }
    return frag;
  }

  function show(c, text, { q = '', at = null, keepScroll = false } = {}) {
    cancelEdit();
    chapter = c;
    clearSplit();
    setHead(c);
    setTools(c);
    paras = paragraphsOf(text);
    const scroller = el;
    const prevTop = scroller.scrollTop;
    article.replaceChildren(titleEl(c));
    article.appendChild(h('div', { class: 'reader__body' },
      paras.length ? paraNodes(paras, q, at) : h('p', { class: 'faint', style: 'text-indent:0' }, '这一章没有正文。')));
    if (q) {
      const target = article.querySelector('mark[data-at]') || article.querySelector('mark.kw');
      if (target) {
        requestAnimationFrame(() => {
          target.scrollIntoView({ block: 'center' });
          target.classList.add('is-flash');
        });
        return { hits: article.querySelectorAll('mark.kw').length };
      }
      scroller.scrollTop = 0;
      return { hits: 0 };
    }
    scroller.scrollTop = keepScroll ? prevTop : 0;
    return { hits: 0 };
  }

  function showLoading(c) {
    cancelEdit();
    chapter = c;
    clearSplit();
    setHead(c);
    setTools(c, { busy: true });
    el.scrollTop = 0;
    article.replaceChildren(titleEl(c),
      h('div', { class: 'stack', 'aria-busy': 'true' },
        h('div', { class: 'skeleton', style: 'width:92%' }), h('div', { class: 'skeleton', style: 'width:86%' }),
        h('div', { class: 'skeleton', style: 'width:95%' }), h('div', { class: 'skeleton', style: 'width:60%' })));
  }

  function showError(c, msg) {
    chapter = c;
    clearSplit();
    setHead(c);
    setTools(c, { busy: true });
    article.replaceChildren(...[c ? titleEl(c) : null].filter(Boolean),
      h('div', { class: 'note note--danger note--bar', role: 'alert' },
        h('span', { class: 'grow' }, msg),
        h('button', { class: 'btn sm', type: 'button', onClick: () => onRetry() }, iconNode('refresh'), '再试一次')));
  }

  function showNone(text) {
    chapter = null;
    clearSplit();
    setHead(null);
    setTools(null);
    article.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'empty__text' }, text)));
  }

  // ───────── 从这里拆开 ─────────
  function clearSplit() {
    if (splitLine) splitLine.remove();
    splitLine = null;
    splitOff = null;
  }
  function markSplit(p) {
    const off = Number(p.dataset.off);
    const first = article.querySelector('.reader__body p[data-off]');
    if (p === first) { clearSplit(); onNeedFirstPara(); return; }
    if (splitOff === off && splitLine) return;
    clearSplit();
    splitOff = off;
    const go = h('button', { class: 'btn zhu sm', type: 'button', onClick: (e) => { e.stopPropagation(); onSplit(splitOff); } }, '拆开');
    const no = h('button', { class: 'btn ghost btn--icon sm', type: 'button', 'aria-label': '不拆了', title: '不拆了（Esc）', onClick: (e) => { e.stopPropagation(); clearSplit(); } }, iconNode('x'));
    splitLine = h('div', { class: 'split-line', role: 'group', 'aria-label': '从这里拆开' }, h('span', null, '从这里拆开'), go, no);
    p.before(splitLine);
  }
  article.addEventListener('click', (e) => {
    if (editing) return;
    const p = e.target.closest('.reader__body p[data-off]');
    if (!p) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && String(sel).trim()) return; // 在选字，不是点位置
    markSplit(p);
  });

  // ───────── 改标题（就地变输入框；回车、Esc、点别处都是「写完」，字留着——规格 17.8 第 6 条） ─────────
  function editTitle(opts = {}) {
    if (!chapter || editing) return;
    const c = chapter;
    const h2 = article.querySelector('.reader__title');
    if (!h2) return;
    const input = h('input', { class: 'input', type: 'text', value: c.title || '', maxlength: 60, 'aria-label': '这一章的标题（回车或 Esc 写完）' });
    const prefix = c.hidden || c.no == null ? '不算正文' : '第 ' + c.no + ' 章';
    const hint = h('div', { class: 'field__hint small faint' }, '回车或 Esc 写完；要反悔，在框里按 Ctrl+Z');
    const box = h('div', { class: 'reader__title-edit' }, h('span', { class: 'nowrap' }, prefix), input, hint);
    h2.replaceWith(box);
    let done = false;
    editing = { c, box, input, finish };
    function finish(save) {
      if (done) return;
      done = true;
      editing = null;
      const v = input.value.trim();
      box.replaceWith(titleEl(c));
      if (save && v && v !== (c.title || '')) onTitle(c, v);
    }
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(true); }
    });
    input.addEventListener('blur', () => { if (!done) finish(true); });
    requestAnimationFrame(() => {
      box.style.scrollMarginTop = (head.offsetHeight + 16) + 'px'; // 别躲到贴顶的工具条底下
      box.scrollIntoView({ block: 'nearest' });
      input.focus({ preventScroll: true });
      if (opts.selectAll !== false) input.select();
    });
  }
  function cancelEdit() { if (editing) editing.finish(false); }
  function commitEdit() { if (editing) editing.finish(true); }

  return {
    el, article, show, showLoading, showError, showNone, editTitle, clearSplit, cancelEdit, commitEdit, setTools,
    get chapter() { return chapter; },
    get splitOff() { return splitOff; },
    get editing() { return !!editing; },
    // 标题改了（服务端回来了）：只换标题和工具条，正文不动
    refreshHead(c) {
      chapter = c;
      setHead(c);
      setTools(c);
      const t = article.querySelector('h2.reader__title');
      if (t) t.textContent = chapterHeading(c);
    },
    textLength() { return paras.length ? paras[paras.length - 1].off + paras[paras.length - 1].text.length : 0; },
  };
}

// script/side-source.js · 右栏「原著」页签
// - 平时：这一集各章的原文，一章一段，按章懒加载（滚到附近才去拉、长章分批画），段落排版照 .src-pane。
// - 光标在某条上（wb 'focus'）且它有出处 → 平滑滚到那一章，把和这条最像的那一段标 .hl；
//   像的程度不够就只滚到章标题。用户自己滚过右栏之后 3 秒内不自动滚。条是「新编」的 → 顶上一行小字。
// - 搜：只在这几章里搜，命中处 mark.kw，回车跳下一个（Shift+回车上一个）。
// - 整章模式：上面出一个能搜章名的选章列表，任选一章看；「放大看」用共用的原著抽屉（openSourceDrawer）。
// - wb 'showSource' → side.js 切到这个页签并调 locate(beatId, { force: true })。

import { h, iconNode, debounce } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { splitParas, openSourceDrawer } from '../parts/source-drawer.js';
import { bestParagraph, findHits, filterChapters, chapterOrderMap } from './side-logic.js';

const FIRST_BATCH = 150;          // 长章先画这么多段，剩下的分批补
const BATCH = 300;
const USER_SCROLL_QUIET = 3000;   // 用户自己滚过之后，这么久不自动滚

export function createSourcePane(S) {
  const { wb } = S;
  const cache = new Map();        // 章 id → Promise<{ chapter, paras }>（整个右栏共用，换集不丢）

  // ───────── 外壳 ─────────
  const qInput = h('input', { class: 'input input--sm', type: 'search', placeholder: '在这几章里搜', 'aria-label': '在这几章的原文里搜' });
  const qInfo = h('span', { class: 'small faint nowrap', 'aria-live': 'polite' });
  const modeBtn = h('button', { class: 'btn ghost sm nowrap', type: 'button', title: '任选一章看', onClick: () => setMode(mode === 'ep' ? 'chapter' : 'ep') }, '整章模式');
  const pickInput = h('input', { class: 'input input--sm', type: 'search', placeholder: '搜章名或章号，比如：12、回家', 'aria-label': '选一章：搜章名或章号' });
  const pickRow = h('div', { class: 'row', hidden: true, style: 'margin-top:8px' }, pickInput);
  const noteEl = h('div', { class: 'small faint', hidden: true, role: 'status', style: 'margin-top:6px' });
  const head = h('div', { class: 'pane__head' },
    h('div', { class: 'row' }, qInput, qInfo, modeBtn), pickRow, noteEl);
  const scroll = h('div', { class: 'col__scroll src-pane', tabindex: '-1' });
  const el = h('div', { class: 'pane' }, head, scroll);

  let mode = 'ep';                // ep：这一集的各章 | chapter：整章模式
  let eid = null;
  let sections = [];              // [{ cid, el, body, state, paras, pNodes, drawn, hl, marks }]
  let io = null;
  let chosen = null;              // 整章模式选中的章 id
  let picking = false;
  let lastUser = 0;               // 用户自己滚右栏的时刻
  let hits = [];
  let hitAt = -1;
  let pendingScroll = null;       // 面板藏着时要滚去的地方（显示出来再滚）
  let focusSeq = 0;
  let curBeatId = null;

  // 用户自己滚：滚轮、触摸、键盘、按住滚动条
  const markUser = () => { lastUser = Date.now(); };
  scroll.addEventListener('wheel', markUser, { passive: true });
  scroll.addEventListener('touchmove', markUser, { passive: true });
  scroll.addEventListener('keydown', markUser);
  scroll.addEventListener('mousedown', (e) => { if (e.target === scroll) markUser(); });

  // ───────── 章的元数据 ─────────
  const chMeta = (cid) => ((wb.chapters && wb.chapters.chapters) || []).find((c) => c.id === cid) || null;
  const chTitle = (cid) => {
    const c = chMeta(cid);
    if (!c) return '原著';
    const no = c.no != null ? '第 ' + c.no + ' 章' : (c.kind && c.kind !== '正文' ? c.kind : '');
    return [no, c.title].filter(Boolean).join('　') || c.rawTitle || '原著';
  };

  function loadChapter(cid) {
    if (!cache.has(cid)) {
      const p = api.get('/api/projects/' + encodeURIComponent(S.pid) + '/chapters/' + encodeURIComponent(cid), null, { quiet: true })
        .then((res) => ({ chapter: res && res.chapter, paras: splitParas((res && res.text) || '') }));
      p.catch(() => cache.delete(cid));   // 失败了下次再拉
      cache.set(cid, p);
    }
    return cache.get(cid);
  }

  // 这一集要列的章：大纲里的章 + 剧本里出处指到的章（按原著顺序）
  function episodeChapterIds() {
    const ids = new Set(((wb.episode && wb.episode.chapters) || []).filter(Boolean));
    const s = wb.script;
    for (const sc of (s && s.scenes) || []) for (const b of sc.beats || []) if (b.src) ids.add(b.src);
    const ord = chapterOrderMap(wb.chapters);
    return [...ids].sort((a, b) => (ord.get(a) ?? 1e9) - (ord.get(b) ?? 1e9) || a.localeCompare(b));
  }

  // ───────── 画章 ─────────
  function makeSection(cid, { big = false } = {}) {
    const bigBtn = h('button', { class: 'btn ghost btn--icon sm', type: 'button', 'aria-label': '放大看这一章', title: '放大看这一章（右侧抽屉）', style: 'float:right;margin-top:-3px', onClick: () => openSourceDrawer(S.ctx, { chapterId: cid, title: chTitle(cid) }) }, iconNode('eye'));
    const h4 = h('h4', { class: 'ellipsis', title: chTitle(cid) }, big ? null : bigBtn, chTitle(cid));
    const body = h('div', { class: big ? 'reader--drawer' : null, style: big ? 'font:inherit' : null },
      h('div', { class: 'skeleton', style: 'margin:8px 0' }), h('div', { class: 'skeleton', style: 'width:80%;margin:8px 0' }));
    const wrapEl = h('section', { dataset: { cid } }, h4, body);
    const sec = { cid, el: wrapEl, h4, body, state: 'idle', paras: null, pNodes: [], drawn: 0, hl: -1, marks: new Map(), waiters: [] };
    wrapEl._sec = sec;
    return sec;
  }

  function ensureLoaded(sec) {
    if (sec.state === 'ready') return Promise.resolve(sec);
    if (sec.state === 'loading') return new Promise((res) => sec.waiters.push(res));
    sec.state = 'loading';
    return loadChapter(sec.cid).then((r) => {
      sec.paras = r.paras;
      sec.state = 'ready';
      sec.body.replaceChildren();
      if (!sec.paras.length) sec.body.appendChild(h('p', { class: 'muted', style: 'text-indent:0' }, '这一章没有正文。'));
      drawUpTo(sec, FIRST_BATCH);
      drawRestLater(sec);
      for (const f of sec.waiters.splice(0)) f(sec);
      return sec;
    }, (err) => {
      sec.state = 'error';
      sec.body.replaceChildren(h('div', { class: 'note note--danger', style: 'font:13px var(--font-ui);margin:6px 0' }, '这一章的原文没拉出来：' + ((err && err.message) || '网络不通') + '。'),
        h('button', { class: 'btn sm', type: 'button', style: 'margin-top:6px', onClick: () => { sec.state = 'idle'; ensureLoaded(sec); } }, iconNode('refresh'), '再试一次'));
      for (const f of sec.waiters.splice(0)) f(sec);
      return sec;
    });
  }

  function paraNode(sec, i) {
    const p = sec.paras[i];
    const marks = sec.marks.get(i);
    const node = h('p', { class: sec.hl === i ? 'hl' : null, dataset: { i: String(i) } });
    if (!marks || !marks.length) node.textContent = p.text;
    else {
      let at = 0;
      for (const m of marks) {
        if (m.start > at) node.appendChild(document.createTextNode(p.text.slice(at, m.start)));
        node.appendChild(h('mark', { class: ['kw', m.k === hitAt && 'is-on'], dataset: { h: String(m.k) } }, p.text.slice(m.start, m.end)));
        at = m.end;
      }
      if (at < p.text.length) node.appendChild(document.createTextNode(p.text.slice(at)));
    }
    return node;
  }

  function drawUpTo(sec, n) {
    if (sec.state !== 'ready') return;
    const end = Math.min(n, sec.paras.length);
    if (end <= sec.drawn) return;
    const frag = document.createDocumentFragment();
    for (let i = sec.drawn; i < end; i++) { const node = paraNode(sec, i); sec.pNodes[i] = node; frag.appendChild(node); }
    sec.drawn = end;
    sec.body.appendChild(frag);
  }
  function drawRestLater(sec) {
    const more = () => {
      if (!S.alive || sec.state !== 'ready' || sec.drawn >= sec.paras.length || !sections.includes(sec)) return;
      drawUpTo(sec, sec.drawn + BATCH);
      requestAnimationFrame(more);
    };
    if (sec.drawn < sec.paras.length) requestAnimationFrame(more);
  }
  function redrawPara(sec, i) {
    if (i < 0 || i >= sec.drawn) return;
    const node = paraNode(sec, i);
    sec.pNodes[i].replaceWith(node);
    sec.pNodes[i] = node;
  }
  function setHl(sec, i) {
    for (const s of sections) {
      if (s === sec || s.hl < 0) continue;
      const old = s.hl; s.hl = -1; redrawPara(s, old);
    }
    if (!sec || sec.hl === i) return;
    const old = sec.hl;
    sec.hl = i;
    redrawPara(sec, old);
    if (i >= 0) { drawUpTo(sec, i + 20); redrawPara(sec, i); }
  }

  // 滚到眼前的章：快要看到时才去拉
  function observe() {
    if (io) io.disconnect();
    if (typeof IntersectionObserver !== 'function') { sections.forEach(ensureLoaded); return; }
    io = new IntersectionObserver((entries) => {
      for (const en of entries) if (en.isIntersecting && en.target._sec) ensureLoaded(en.target._sec);
    }, { root: scroll, rootMargin: '600px 0px' });
    for (const s of sections) io.observe(s.el);
  }

  // ───────── 画整个面板 ─────────
  function render() {
    hits = []; hitAt = -1;
    for (const s of sections) s.marks.clear();
    sections = [];
    pendingScroll = null;
    modeBtn.textContent = mode === 'ep' ? '整章模式' : '回到这一集';
    modeBtn.title = mode === 'ep' ? '任选一章看' : '回到这一集的几章';
    qInput.placeholder = mode === 'ep' ? '在这几章里搜' : '在这一章里搜';
    pickRow.hidden = mode !== 'chapter' || !picking;
    if (mode === 'chapter') {
      if (picking || !chosen) return renderPicker();
      const sec = makeSection(chosen, { big: false });
      const back = h('div', { class: 'row', style: 'font:13px var(--font-ui);margin-bottom:4px' },
        h('button', { class: 'btn ghost sm', type: 'button', onClick: () => { picking = true; render(); requestAnimationFrame(() => pickInput.focus()); } }, iconNode('list'), '换一章'));
      sections = [sec];
      scroll.replaceChildren(back, sec.el);
      scroll.scrollTop = 0;
      ensureLoaded(sec).then(() => runSearch());
      return;
    }
    const ids = episodeChapterIds();
    if (!wb.chapters) {
      scroll.replaceChildren(h('div', { class: 'skeleton', style: 'margin:12px 0' }), h('div', { class: 'skeleton', style: 'width:70%' }));
      return;
    }
    if (!ids.length) {
      scroll.replaceChildren(h('div', { class: 'empty', style: 'padding:40px 8px;font:14px var(--font-ui)' },
        h('div', { class: 'empty__text' }, '这一集在分集大纲里没有标原著章节。'),
        h('button', { class: 'btn sm', type: 'button', onClick: () => setMode('chapter') }, '整章模式：任选一章看')));
      return;
    }
    sections = ids.map((cid) => makeSection(cid));
    scroll.replaceChildren(...sections.map((s) => s.el));
    scroll.scrollTop = 0;
    observe();
    // 第一章马上拉
    ensureLoaded(sections[0]);
    if (qInput.value.trim()) runSearch();
  }

  function renderPicker() {
    const { items, total } = filterChapters((wb.chapters && wb.chapters.chapters) || [], pickInput.value);
    const list = h('div', { role: 'listbox', 'aria-label': '选一章', style: 'font:14px var(--font-ui)' });
    for (const c of items) {
      list.appendChild(h('button', { class: ['hit', c.id === chosen && 'is-active'], type: 'button', role: 'option', 'aria-selected': c.id === chosen ? 'true' : 'false', dataset: { cid: c.id }, onClick: () => pick(c.id) },
        h('div', { class: 'ellipsis' }, (c.no != null ? '第 ' + c.no + ' 章　' : '') + (c.title || c.rawTitle || '')),
        c.vol ? h('div', { class: 'hit__where ellipsis' }, c.vol) : null));
    }
    if (!items.length) list.appendChild(h('div', { class: 'faint small', style: 'padding:12px' }, '没有对得上的章。换个词试试。'));
    if (total > items.length) list.appendChild(h('div', { class: 'faint small', style: 'padding:8px 12px' }, '还有 ' + (total - items.length) + ' 章没列出来，搜章名或章号找。'));
    scroll.replaceChildren(list);
  }

  function pick(cid) {
    chosen = cid;
    picking = false;
    render();
  }

  function setMode(m) {
    mode = m;
    if (m === 'chapter') {
      picking = !chosen;
      if (!chosen) {
        // 默认先选光标那一条的出处，没有就选这一集的第一章
        const b = curBeat();
        chosen = (b && b.src) || ((wb.episode && wb.episode.chapters) || [])[0] || null;
        picking = true;
      }
    }
    noteEl.hidden = true;
    render();
    if (m === 'chapter' && picking) requestAnimationFrame(() => pickInput.focus());
    else if (m === 'ep' && curBeatId) locate(curBeatId, { force: true });
  }

  pickInput.addEventListener('input', debounce(() => { if (mode === 'chapter' && picking) renderPicker(); }, 120));
  pickInput.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { const b = scroll.querySelector('.hit'); if (b) { e.preventDefault(); b.click(); } }
    else if (e.key === 'Escape' && chosen) { e.preventDefault(); e.stopPropagation(); picking = false; render(); }
    else if (e.key === 'ArrowDown') { const b = scroll.querySelector('.hit'); if (b) { e.preventDefault(); b.focus(); } }
  });
  scroll.addEventListener('keydown', (e) => {
    const t = e.target;
    if (!t.classList || !t.classList.contains('hit')) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const all = [...scroll.querySelectorAll('.hit')];
      const i = all.indexOf(t) + (e.key === 'ArrowDown' ? 1 : -1);
      if (i < 0) pickInput.focus(); else if (all[i]) all[i].focus();
    }
  });

  // ───────── 搜 ─────────
  let searchSeq = 0;
  async function runSearch({ jump = false } = {}) {
    const q = qInput.value.trim();
    const seq = ++searchSeq;
    // 先把旧的标记拿掉
    for (const s of sections) {
      const had = [...s.marks.keys()];
      s.marks.clear();
      for (const i of had) redrawPara(s, i);
    }
    hits = []; hitAt = -1;
    if (!q) { qInfo.textContent = ''; return; }
    qInfo.textContent = '正在搜…';
    await Promise.all(sections.map(ensureLoaded));
    if (seq !== searchSeq || !S.alive) return;
    const ready = sections.filter((s) => s.state === 'ready');
    hits = findHits(ready.map((s) => ({ id: s.cid, paras: s.paras.map((p) => p.text) })), q);
    hits.forEach((x, k) => {
      const s = ready.find((y) => y.cid === x.chapterId);
      if (!s.marks.has(x.para)) s.marks.set(x.para, []);
      s.marks.get(x.para).push({ start: x.start, end: x.end, k });
    });
    hitAt = hits.length ? 0 : -1;
    for (const s of ready) for (const i of s.marks.keys()) { drawUpTo(s, i + 1); redrawPara(s, i); }
    qInfo.textContent = hits.length ? '1 / ' + hits.length : '没搜到';
    if (hits.length && jump) goHit(0);
  }
  function goHit(k) {
    if (!hits.length) return;
    const prev = hits[hitAt];
    hitAt = (k + hits.length) % hits.length;
    const cur = hits[hitAt];
    const sOf = (x) => sections.find((s) => s.cid === x.chapterId);
    if (prev) redrawPara(sOf(prev), prev.para);
    const s = sOf(cur);
    drawUpTo(s, cur.para + 1);
    redrawPara(s, cur.para);
    qInfo.textContent = (hitAt + 1) + ' / ' + hits.length;
    const m = s.pNodes[cur.para] && s.pNodes[cur.para].querySelector('mark[data-h="' + hitAt + '"]');
    if (m) scrollToNode(m, { center: true, smooth: true });
  }
  const searchSoon = debounce(() => runSearch({ jump: true }), 200);
  qInput.addEventListener('input', searchSoon);
  qInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.key !== 'Enter') return;
    e.preventDefault();
    if (searchSoon.flush) searchSoon.flush();
    if (!hits.length) { runSearch({ jump: true }); return; }
    goHit(hitAt + (e.shiftKey ? -1 : 1));
  });

  // ───────── 滚动（只滚右栏自己，不碰页面和焦点） ─────────
  function scrollToNode(node, { center = false, smooth = true } = {}) {
    if (!node || !node.isConnected) return;
    if (el.hidden) { pendingScroll = { node, center }; return; }
    const r = node.getBoundingClientRect();
    const box = scroll.getBoundingClientRect();
    let top = r.top - box.top + scroll.scrollTop;
    top = center ? top - Math.max(48, (scroll.clientHeight - r.height) / 2) : top - 4;
    scroll.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
  }

  // ───────── 跟着光标 ─────────
  const curBeat = () => {
    if (!curBeatId || !wb.script) return null;
    for (const sc of wb.script.scenes || []) for (const b of sc.beats || []) if (b.id === curBeatId) return b;
    return null;
  };

  async function locate(beatId, { force = false, scrollIt = true } = {}) {
    const seq = ++focusSeq;
    if (beatId) curBeatId = beatId;
    const b = curBeat();
    if (!b) return;
    // 新编的：顶上小字
    const isNew = b.fidelity === 'new' && !b.src;
    noteEl.hidden = !isNew && !(b.fidelity === 'new' && b.src);
    noteEl.textContent = isNew ? '第 ' + (wb.beatNo(b.id) || '') + ' 条原著里没有，是新编的。' : '第 ' + (wb.beatNo(b.id) || '') + ' 条是新编的，下面是它大概参照的那一章。';
    if (!b.src) { if (mode === 'ep') setHl(null, -1); return; }
    if (mode === 'chapter') {
      if (!force) return;                        // 整章模式里不被光标拽走
      const inEp = episodeChapterIds().includes(b.src);
      if (inEp) { mode = 'ep'; render(); } else { chosen = b.src; picking = false; render(); }
    }
    let sec = sections.find((s) => s.cid === b.src);
    if (!sec) { render(); sec = sections.find((s) => s.cid === b.src); }
    if (!sec) return;
    await ensureLoaded(sec);
    if (seq !== focusSeq || !S.alive || sec.state !== 'ready') return;
    const best = bestParagraph(b.text, sec.paras);
    const idx = best ? best.index : -1;
    const changed = sec.hl !== idx || sections.some((s) => s !== sec && s.hl >= 0);
    setHl(sec, idx);
    if (!scrollIt) return;
    if (!force && Date.now() - lastUser < USER_SCROLL_QUIET) return;
    if (!force && !changed) return;
    if (idx >= 0) scrollToNode(sec.pNodes[idx], { center: true, smooth: !force || !el.hidden });
    else scrollToNode(sec.el, { center: false, smooth: true });
  }

  const onFocus = debounce(({ beatId } = {}) => { if (beatId) locate(beatId); }, 120);
  const offs = [
    wb.on('focus', (d) => onFocus(d || {})),
    // 正文变了（改了这一条的字）：重新找最像的那一段，变了才滚
    wb.on('script', () => {
      if (mode === 'ep') {
        const ids = episodeChapterIds();
        if (ids.join() !== sections.map((s) => s.cid).join()) { render(); }
      }
      if (curBeatId) locate(curBeatId);
    }),
  ];

  return {
    el,
    locate,
    show() {
      if (pendingScroll) { const p = pendingScroll; pendingScroll = null; requestAnimationFrame(() => scrollToNode(p.node, { center: p.center, smooth: false })); }
    },
    hide() {},
    onEpisode() {
      if (wb.eid === eid) {
        // 大纲变了：章列表不一样才重画
        if (mode === 'ep' && episodeChapterIds().join() !== sections.map((s) => s.cid).join()) render();
        return;
      }
      eid = wb.eid;
      curBeatId = null;
      noteEl.hidden = true;
      if (mode === 'chapter' && !chosen) mode = 'ep';
      render();
    },
    destroy() {
      for (const f of offs) f();
      onFocus.cancel();
      searchSoon.cancel();
      if (io) io.disconnect();
    },
  };
}

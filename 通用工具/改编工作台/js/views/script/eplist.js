// script/eplist.js · 顶上的集数条（nav.ep-strip）+「全部集」弹层（.ep-pop）。图纸：设计/03_分集剧本_卡片版.md 第 3 节。
//
// 集数条：一集一个小方块（button.ep-cell），一行排开居中；状态类由 look.stripCell() 给。
//   鼠标停上去 / 键盘走到：条下面出一个小黑签（字放在 nav 的 data-tip 上，nav::after 画出来——
//   格子在横着滚的盒子里，自己的 ::after 会被裁掉，所以签挂在 nav 上，位置用 --tip-x 告诉它）。
//   左右键挪焦点、Home/End、回车打开；Tab 进来落在正在看的那一集上。集多了横着滚，鼠标滚轮直接横滚，两头淡出。
// 弹层：旧的那一列原样搬进来（每集一行 .ep-row、顶上「写后面 N 集」、最底下「不在现在大纲里的旧稿」）。
// 200 集也要顺：格子和行都按集 id 留着，render 只改变了的；弹层关着时不更新行。
// 送进流水线（对接规格 5.3）：弹层里每一行的小字后面标「已送」「改过未送」（parts/pipeline-send.js 的 pipeMarks）。
//   这本书送过（project.pipeline）才问：进这一页时、project.pipeline 变了时问一次 pipeline/plan；问不成就不标。集数条不动。

import { h, iconNode, fmtSec } from '../../core/dom.js';
import { episodeStats } from '../../core/scriptfmt.js';
import { store } from '../../core/store.js';
import * as M from './model.js';
import { stripCell, stripTip, centerScrollLeft, edgeFades } from './look.js';
import { orphansButton } from './orphans.js';
import { pipeMarks, pipeSig, askPlan } from '../parts/pipeline-send.js';

export function createEpList(V) {
  // ───────── 集数条 ─────────
  const allBtn = h('button', { class: 'ep-all', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, iconNode('columns'));
  const cellsEl = h('div', { class: 'ep-cells', role: 'listbox', 'aria-label': '集数', 'aria-orientation': 'horizontal' });
  const el = h('nav', { class: 'ep-strip', 'aria-label': '集数' }, allBtn, cellsEl, h('span', { class: 'ep-strip__pad', 'aria-hidden': 'true' }));
  const cells = new Map();   // eid → { el, sig }
  let lastCur = null;

  // ───────── 弹层（旧的那一列） ─────────
  const popHead = h('b', { class: 'ep-pop__title' });
  const nextBtn = h('button', { class: 'btn btn--ai sm', type: 'button' }, iconNode('spark'), h('span'));
  const list = h('div', { class: 'ep-pop__list', role: 'listbox', 'aria-label': '集列表' });
  const orphans = orphansButton(V);
  const pop = h('div', { class: 'ep-pop', role: 'dialog', 'aria-label': '全部集', hidden: true },
    h('div', { class: 'ep-pop__head' }, popHead, h('span', { class: 'spacer' }), nextBtn), list, orphans.el);
  el.appendChild(pop);
  const rows = new Map();    // eid → { el, dot, t, s, w, sig }
  let nextIds = [];
  let popOpen = false;

  // ───────── 送进流水线：标「已送」「改过未送」 ─────────
  let marks = new Map();   // eid → { text, title, cls }
  let marksFor = '';
  let marksSeq = 0;
  function loadMarks(project) {
    const sig = pipeSig(project);
    if (sig === marksFor) return;
    marksFor = sig;
    const my = ++marksSeq;
    const done = (m) => { if (my !== marksSeq) return; marks = m; if (popOpen) renderPop(); };
    if (!sig) { done(new Map()); return; }
    askPlan(V.pid).then((res) => done(pipeMarks(res)), () => done(new Map()));
  }
  const offProject = store.sub('project', (p, info) => { if (!info.stale) loadMarks(p); });
  loadMarks(store.get('project'));

  // ───────── 每一集的状态 ─────────
  // 这一集正在 / 排着 / 暂停着要写，以及是不是演示模式出的示意稿（规格 18.4 第 8 条）
  // 示意稿：正在看的这一集看稿子的 aiRef.engine；别的集看列表里带的 engine（列表里没有就不标）
  function actOf(eid, cur, sum) {
    const act = { ...V.activeWriteFor(eid) };
    const eng = cur && V.doc ? (V.doc.aiRef && V.doc.aiRef.engine) : sum && (sum.engine || (sum.aiRef && sum.aiRef.engine));
    act.demo = !!sum && M.isDemoScript(eng, V.engine());
    return act;
  }
  function sumOf(ep, cur) {
    return V.summaries.get(ep.id) || (cur && V.doc ? { status: V.doc.status } : null);
  }

  function fillCell(c, ep, cur, sum, act) {
    const no = V.epNo(ep);
    const st = stripCell(sum, act);
    const tip = stripTip(no, ep.title, st.text);
    const sig = [no, tip, st.cls, cur].join('|');
    if (sig === c.sig) return;
    c.sig = sig;
    c.el.className = 'ep-cell' + (st.cls ? ' ' + st.cls : '') + (cur ? ' is-on' : '');
    c.el.textContent = String(no);
    c.el.dataset.tip = tip;
    c.el.setAttribute('aria-label', tip);
    c.el.setAttribute('aria-selected', String(cur));
    c.el.tabIndex = cur ? 0 : -1;
    if (cur && el.dataset.tipFor === ep.id) showTip(c.el);
  }

  function render() {
    const eps = (V.plan && V.plan.episodes) || [];
    el.classList.toggle('is-empty', !eps.length);
    allBtn.hidden = !eps.length;
    const tl = '全部 ' + eps.length + ' 集';
    allBtn.title = tl; allBtn.setAttribute('aria-label', tl);
    const seen = new Set();
    const want = [];
    eps.forEach((ep) => {
      seen.add(ep.id);
      let c = cells.get(ep.id);
      if (!c) { c = { el: h('button', { class: 'ep-cell', type: 'button', role: 'option', tabindex: '-1', dataset: { eid: ep.id } }), sig: '' }; cells.set(ep.id, c); }
      const cur = ep.id === V.eid;
      const sum = sumOf(ep, cur);
      fillCell(c, ep, cur, sum, actOf(ep.id, cur, sum));
      want.push(c.el);
    });
    for (const id of [...cells.keys()]) if (!seen.has(id)) cells.delete(id);
    // 只在顺序变了时才挪
    let same = cellsEl.children.length === want.length;
    if (same) for (let i = 0; i < want.length; i++) if (cellsEl.children[i] !== want[i]) { same = false; break; }
    if (!same) cellsEl.replaceChildren(...want);
    // 正在看的那一集滚到中间
    if (V.eid !== lastCur || !same) {
      lastCur = V.eid;
      requestAnimationFrame(centerCurrent);
    } else {
      updateFades();
    }
    if (popOpen) renderPop();
  }

  // 打字时只更新正在看的这一格（和弹层开着时的这一行）：合并到 150ms 一次，由 paper 调
  function renderCurrent() {
    const ep = V.ep;
    const c = ep && cells.get(ep.id);
    if (!c) return;
    const sum = sumOf(ep, true);
    const act = actOf(ep.id, true, sum);
    fillCell(c, ep, true, sum, act);
    if (popOpen) {
      const r = rows.get(ep.id);
      const i = ((V.plan && V.plan.episodes) || []).indexOf(ep);
      if (r) fillRow(r, ep, i, true, sum, act, curSec());
    }
  }

  function centerCurrent() {
    const c = cells.get(V.eid);
    if (c && c.el.isConnected && cellsEl.clientWidth) {
      cellsEl.scrollLeft = centerScrollLeft(c.el.offsetLeft - cellsEl.offsetLeft, c.el.offsetWidth, cellsEl.clientWidth, cellsEl.scrollWidth);
    }
    updateFades();
  }
  function updateFades() {
    const f = edgeFades(cellsEl.scrollLeft, cellsEl.clientWidth, cellsEl.scrollWidth);
    cellsEl.classList.toggle('is-fade-l', f.l);
    cellsEl.classList.toggle('is-fade-r', f.r);
  }
  cellsEl.addEventListener('scroll', () => { updateFades(); hideTip(); }, { passive: true });
  // 鼠标滚轮直接横着滚（只在放不下时接管）
  cellsEl.addEventListener('wheel', (e) => {
    if (cellsEl.scrollWidth <= cellsEl.clientWidth + 1) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.ctrlKey) return;
    e.preventDefault();
    cellsEl.scrollLeft += e.deltaY;
  }, { passive: false });
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => updateFades()) : null;
  if (ro) ro.observe(cellsEl);

  // ───────── 小黑签 ─────────
  function showTip(cell) {
    el.dataset.tip = cell.dataset.tip || '';
    el.dataset.tipFor = cell.dataset.eid || '';
    const r = cell.getBoundingClientRect();
    const nr = el.getBoundingClientRect();
    el.style.setProperty('--tip-x', Math.round(r.left - nr.left + r.width / 2) + 'px');
    el.classList.add('is-tip');
  }
  function hideTip() {
    el.classList.remove('is-tip');
    delete el.dataset.tipFor;
  }
  cellsEl.addEventListener('pointerover', (e) => { const c = e.target.closest('.ep-cell'); if (c) showTip(c); });
  cellsEl.addEventListener('pointerleave', () => hideTip());
  cellsEl.addEventListener('focusin', (e) => { const c = e.target.closest('.ep-cell'); if (c && c.matches(':focus-visible')) showTip(c); });

  // ───────── 点、键盘 ─────────
  cellsEl.addEventListener('click', (e) => {
    const c = e.target.closest('.ep-cell');
    if (c) V.goEpisode(c.dataset.eid);
  });
  cellsEl.addEventListener('keydown', (e) => {
    const c = e.target.closest('.ep-cell');
    if (!c || e.isComposing) return;
    if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) { e.preventDefault(); V.goEpisode(c.dataset.eid); return; }
    const all = [...cellsEl.children];
    const j = moveIndex(e.key, all.indexOf(c), all.length, 'ArrowLeft', 'ArrowRight');
    if (j < 0) return;
    e.preventDefault();
    // 左右键只挪焦点（不立刻换集，免得一路按过去连着开好几集）；回车再打开
    for (const x of all) x.tabIndex = -1;
    all[j].tabIndex = 0;
    all[j].focus({ preventScroll: true });
    all[j].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    showTip(all[j]);
  });
  cellsEl.addEventListener('focusout', (e) => {
    if (cellsEl.contains(e.relatedTarget)) return;
    hideTip();
    // 焦点离开集数条：Tab 回来时落在正在看的那一集上
    for (const [id, c] of cells) c.el.tabIndex = id === V.eid ? 0 : -1;
  });

  // ───────── 弹层 ─────────
  function makeRow(ep) {
    const dot = h('span', { class: 'g-dot' });
    const t = h('div', { class: 'ep-row__t ellipsis' });
    const s = h('div', { class: 'ep-row__s' });
    const w = h('span', { class: 'btn ghost sm', title: '让 AI 写这一集', dataset: { w: '1' } }, '写');
    const row = h('button', { class: 'ep-row', type: 'button', role: 'option', tabindex: '-1', dataset: { eid: ep.id } }, dot, h('span', { class: 'grow' }, t, s), w);
    const r = { el: row, dot, t, s, w, sig: '' };
    rows.set(ep.id, r);
    return r;
  }

  function curSec() {
    if (!V.doc) return null;
    return episodeStats(V.doc, V.settings).sec;
  }

  function fillRow(r, ep, i, cur, sum, act, liveSec) {
    const mk = marks.get(ep.id);
    const sig = [ep.title, ep.no, i, cur, sum && sum.status, sum && sum.sec, sum && sum.stale, act.busy, act.queued, act.paused, act.demo, liveSec, mk && mk.text, mk && mk.title].join('|');
    if (sig === r.sig) return;
    r.sig = sig;
    const st = M.episodeRowState(sum, act);
    r.dot.className = 'g-dot ' + st.dot;
    r.dot.title = st.text;
    const no = V.epNo(ep);
    r.t.replaceChildren(h('span', { class: 'ep-row__no' }, String(no)), ep.title || '（没起名）');
    const sec = liveSec != null ? liveSec : sum ? sum.sec : null;
    r.s.textContent = st.text + (sum && sec != null && !act.busy ? ' · ' + fmtSec(sec) : '') + (sum && sum.stale ? ' · 大纲改过' : '');
    if (mk) r.s.append(' · ', h('span', { class: 'ep-row__pipe ' + mk.cls, title: mk.title }, mk.text));
    r.w.hidden = !!sum || act.busy || act.queued || act.paused;
    r.el.classList.toggle('is-on', cur);
    r.el.setAttribute('aria-selected', String(cur));
    r.el.tabIndex = cur ? 0 : -1;
    r.el.setAttribute('aria-label', '第 ' + no + ' 集 ' + (ep.title || '') + '，' + st.text);
  }

  function renderPop() {
    const eps = (V.plan && V.plan.episodes) || [];
    popHead.textContent = eps.length ? '全部 ' + eps.length + ' 集' : '还没有分集';
    const written = new Set(V.summaries.keys());
    const seen = new Set();
    const want = [];
    const live = curSec();
    eps.forEach((ep, i) => {
      seen.add(ep.id);
      const r = rows.get(ep.id) || makeRow(ep);
      const cur = ep.id === V.eid;
      const sum = sumOf(ep, cur);
      if (cur && V.doc) written.add(ep.id);
      fillRow(r, ep, i, cur, sum, actOf(ep.id, cur, sum), cur ? live : null);
      want.push(r.el);
    });
    for (const id of [...rows.keys()]) if (!seen.has(id)) rows.delete(id);
    let same = list.children.length === want.length;
    if (same) for (let i = 0; i < want.length; i++) if (list.children[i] !== want[i]) { same = false; break; }
    if (!same) list.replaceChildren(...want);
    // 写后面 N 集
    const busyIds = new Set(eps.filter((e) => { const a = V.activeWriteFor(e.id); return a.busy || a.queued || a.paused; }).map((e) => e.id));
    nextIds = M.nextUnwritten(eps, new Set([...written, ...busyIds]), V.eid, 3);
    nextBtn.hidden = !nextIds.length;
    nextBtn.lastChild.textContent = '写后面 ' + nextIds.length + ' 集';
    nextBtn.title = nextIds.length ? '让 AI 接着写：第 ' + nextIds.map((id) => V.epNo(V.episodeById(id))).join('、') + ' 集' : '';
    orphans.render();
  }

  function openPop() {
    if (popOpen) return;
    popOpen = true;
    hideTip();
    renderPop();
    pop.hidden = false;
    allBtn.setAttribute('aria-expanded', 'true');
    allBtn.classList.add('is-open');
    document.addEventListener('pointerdown', onOutside, true);
    const r = rows.get(V.eid);
    requestAnimationFrame(() => {
      if (!popOpen) return;
      const target = r && r.el.isConnected ? r.el : list.firstElementChild;
      if (r && r.el.isConnected) r.el.scrollIntoView({ block: 'center' });
      if (target) target.focus({ preventScroll: true });
    });
  }
  function closePop({ restore = false } = {}) {
    if (!popOpen) return;
    popOpen = false;
    pop.hidden = true;
    allBtn.setAttribute('aria-expanded', 'false');
    allBtn.classList.remove('is-open');
    document.removeEventListener('pointerdown', onOutside, true);
    if (restore) allBtn.focus();
  }
  function onOutside(e) {
    if (pop.contains(e.target) || allBtn.contains(e.target)) return;
    closePop();
  }
  allBtn.addEventListener('click', () => { if (popOpen) closePop(); else openPop(); });
  pop.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    closePop({ restore: true });
  });
  nextBtn.addEventListener('click', () => { if (nextIds.length) { const ids = nextIds; closePop(); V.writeNext(ids); } });
  // 点「看看旧稿」：先把弹层收了，免得对话框压在弹层下面
  orphans.el.addEventListener('click', () => closePop(), true);

  list.addEventListener('click', (e) => {
    const row = e.target.closest('.ep-row');
    if (!row) return;
    const eid = row.dataset.eid;
    closePop();
    if (e.target.closest('[data-w]') && !rows.get(eid).w.hidden) { V.writeNext([eid]); return; }
    V.goEpisode(eid);
  });
  list.addEventListener('keydown', (e) => {
    const row = e.target.closest('.ep-row');
    if (!row || e.isComposing) return;
    if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) { e.preventDefault(); closePop(); V.goEpisode(row.dataset.eid); return; }
    const all = [...list.children];
    const j = moveIndex(e.key, all.indexOf(row), all.length, 'ArrowUp', 'ArrowDown');
    if (j < 0) return;
    e.preventDefault();
    for (const r of all) r.tabIndex = -1;
    all[j].tabIndex = 0;
    all[j].focus();
    all[j].scrollIntoView({ block: 'nearest' });
  });

  return {
    el, render, renderCurrent,
    closePop,
    destroy() { closePop(); if (ro) ro.disconnect(); offProject(); marksSeq++; },
  };
}

// 键盘在一排里挪：回新的位置，不认的键回 -1
function moveIndex(key, i, n, prevKey, nextKey) {
  if (key === nextKey) return Math.min(n - 1, i + 1);
  if (key === prevKey) return Math.max(0, i - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return -1;
}

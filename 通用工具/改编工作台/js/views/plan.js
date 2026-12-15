// views/plan.js · 分集大纲页（规格第 8 节「分集大纲」，样机 m-plan / m-overlays）。
// 编剧在这一页定「哪几章拍成哪一集、每集讲什么、结尾留什么钩子」。每集一张卡：接、讲、钩。
//
// 数据：大纲用 SyncDoc（createSyncDoc + mergePlan），AI 在检查钩子、重出某一集的时候编剧照样能改别的集，改的不丢（规格 11.1）。
//       拆、并、移、删、改章节范围是纯函数（plan/model.js）；结构改动走撤销栈（core/undo.js），Ctrl+Z / Ctrl+Y。
//       剧本状态来自 store.load(pid, 'scripts')；AI 任务状态来自 store 的 jobs（SSE 就地更新）。
// 拆开的几块：plan/model.js（纯操作）、plan/card.js（一张卡）、plan/ruler.js（章节尺）、plan/side.js（右栏参数）、plan/screens.js（分屏）。
// 中间一栏：标题行 .col__head、任务条和演示提示 .plan-top 不滚；只有卡片那一列 .plan-scroll > .plan-list 滚，
//   有卡片时一屏最多三张，一下翻一屏（公用/分屏.js）。滚到某一集都走 scrollToEp → 分屏的 reveal。

import { h, iconNode, isEditable, debounce, fmtWhen, setBusy } from '../core/dom.js';
import { api } from '../core/api.js';
import { startJob } from '../core/ai.js';
import { bus } from '../core/events.js';
import { store, prefs } from '../core/store.js';
import { toast, menu, modal, confirmDialog, hasModal, clearActionToasts } from '../core/ui.js';
import { createSyncDoc, mergePlan, clone, deepEqual } from '../core/syncdoc.js';
import { createHistory } from '../core/undo.js';
import { mountJobBar } from './parts/jobbar.js';
import { openWriteDialog, askInstruction, openReadDialog } from './parts/ai-dialogs.js';
import { openSourceDrawer } from './parts/source-drawer.js';
import * as M from './plan/model.js';
import { createCard } from './plan/card.js';
import { renderRuler } from './plan/ruler.js';
import { renderSide } from './plan/side.js';
import { createPlanScreens } from './plan/screens.js';

const ACTIVE = ['running', 'queued', 'paused'];
const FIRST_BATCH = 40;          // 第一次先画这么多张卡，剩下的下一帧补上
const JUMP_MIN = 20;             // 集数到这么多才给「跳到第 N 集」
const PLAN_ONE_PRESETS = ['钩子再狠一点', '这一集太满，拆轻一点', '换一个开头'];

export async function mount(el, ctx) {
  const pid = ctx.pid;
  const base = '/api/projects/' + encodeURIComponent(pid);
  let alive = true;
  const unsubs = [];

  // ───────── 外框（照样机：左章节尺 · 中卡片 · 右参数） ─────────
  const rulerEl = h('div', { class: 'ruler' });
  const left = h('aside', { class: 'col col--left', 'aria-label': '章节尺' }, h('div', { class: 'col__head' }, h('b', null, '章节尺')), rulerEl);
  const summary = h('span', { class: 'muted small' });
  const saveEl = h('span', { class: 'save-state', role: 'status' });
  const headBtns = h('span', { class: 'col__head__acts' });
  const head = h('div', { class: 'col__head col__head--wrap col__head--page' },
    h('h3', null, '分集大纲'), summary, h('span', { class: 'spacer' }), saveEl, headBtns);
  // 任务条、演示提示在标题行下面，不跟着滚：往下翻也看得到 AI 在干什么（都空着时这一块不占地方）
  const jobHost = h('div', { class: 'plan-top__job' });
  const decidedHost = h('div');
  const demoHost = h('div');          // 演示模式出的分集：顶上一条（规格 18.4 第 8 条）
  const list = h('div', { class: 'plan-list', 'aria-live': 'off' });
  const topEl = h('div', { class: 'plan-top' }, h('div', { class: 'plan-top__in' }, jobHost, demoHost));
  const scroller = h('div', { class: 'plan-scroll', tabindex: '-1' }, list);   // 只有它滚
  const center = h('section', { class: 'col plan-center', 'aria-label': '分集卡片' }, head, topEl, scroller);
  let scr = null;                     // 分屏（开页拉完数据以后才建）
  const sideBody = h('div', { class: 'col__scroll stack' });
  const sideTitle = h('b', { class: 'grow' }, '这一批怎么分');
  const sideClose = h('button', { class: 'btn ghost btn--icon sm', type: 'button', 'aria-label': '收起右栏', title: '收起', hidden: true, onClick: () => setSideOpen(false) }, iconNode('x'));
  const right = h('aside', { class: 'col col--right', 'aria-label': '分集参数' }, h('div', { class: 'col__head' }, sideTitle, sideClose), sideBody);
  const cols = h('div', { class: 'cols', style: '--left:168px;--right:340px' }, left, center, right);
  el.replaceChildren(cols);
  list.replaceChildren(...skeletonCards(3));

  // ───────── 状态 ─────────
  let visible = [];
  let index = new Map();
  let rInfo = { readCount: 0, lastReadIdx: -1, lastReadNo: 0 };
  let scriptsById = new Map();
  let jobs = [];
  let writing = new Map();
  const staleLocal = new Set();       // 刚改过大纲、剧本还没被服务端标「过期」的集
  const staleToasted = new Set();
  let prevPlan = null;                // 服务端留着的上一版方案 { at, episodes } | null（GET plan 的 prev，规格 16.2 第 3 条）
  const conflictKey = 'plan:conflictMine:' + pid;   // 冲突时没选的那一版，记在这台电脑上（规格 17.8 第 8 条）
  const fixes = new Map();            // epId → AI 写的新「接」（让 AI 接上 → 照改 / 不改）
  const cards = new Map();            // epId → card
  const linkEls = new Map();          // epId → 这一集上面那条钩子线
  let ruler = null;
  let sideOpen = null;                // 有方案以后右栏开没开（null = 还没定，按默认收起）
  let fullRendered = false;
  let decidedOpen = prefs.get('plan:decidedOpen', true);
  let rangePop = null;
  const hist = createHistory({ limit: 100 });
  let histSeq = 0;

  // ───────── 大纲：SyncDoc ─────────
  // GET plan 多回一项 prev（上一版方案）：拿出来单独放，不进文档（不然会跟着存回去、参与合并）
  const takePrev = (d) => {
    if (d && typeof d === 'object' && Object.prototype.hasOwnProperty.call(d, 'prev')) { prevPlan = d.prev && Array.isArray(d.prev.episodes) ? d.prev : null; delete d.prev; }
    return d;
  };
  const sync = createSyncDoc({
    load: async () => takePrev(await api.get(base + '/plan', null, { quiet: true })),
    // 「放回去」的是旧的那份时带 ?keepBefore=1：换下来的那份进回收站（规格 20.4 第 1 条）
    save: async (doc, o) => {
      try { return takePrev(await api.put(base + '/plan' + (o && o.keepBefore ? '?keepBefore=1' : ''), doc, { quiet: true })); } catch (err) {
        if (err && err.data && err.data.current) takePrev(err.data.current);
        throw err;
      }
    },
    merge: mergePlan,
    onState: (state, info) => onSaveState(state, info),
    onChange: (doc, { reason }) => {
      if (!alive) return;
      if (reason === 'load') return;   // 第一次由下面 ready 之后画
      if (reason === 'replaced') for (const c of cards.values()) c.commitEditing();
      renderAll();
    },
  });
  const doc = () => sync.doc || { episodes: [] };
  const eps = () => (doc().episodes || []);

  // ───────── 给卡片、章节尺、右栏用的共用接口 ─────────
  const V = {
    get index() { return index; },
    sideState: {},
    getEp: (id) => eps().find((e) => e.id === id),
    indexOf: (id) => eps().findIndex((e) => e.id === id),
    isBusy: (id) => busyEpisodes().has(id),
    scriptOf: (id) => scriptsById.get(id),
    writingOf: (id) => writing.get(id) || null,
    isStaleLocal: (id) => staleLocal.has(id),
    episodeSec: () => projectSettings().episodeSec || 120,
    edit, committed,
    toggleLock, openMenu, openRange, openHookType, gotoScript,
    openSource: (id) => { const e = V.getEp(id); if (e && (e.chapters || []).length) openSourceDrawer(ctx, { chapterId: e.chapters[0] }); },
    openSourceChapter: (cid) => openSourceDrawer(ctx, { chapterId: cid }),
    scrollToEp, startPlan,
    openRead: () => openReadDialog(ctx),
  };

  function projectSettings() { const p = store.get('project') || ctx.project || {}; return p.settings || {}; }

  // ───────── 保存状态 ─────────
  function onSaveState(state, info) {
    if (!alive) return;
    if (state === 'conflict') { showConflict(info); return; }
    saveEl.textContent = info.text || '';
    saveEl.className = 'save-state' + (state === 'dirty' ? ' is-dirty' : state === 'saving' ? ' is-saving' : state === 'error' ? ' is-error' : '');
    saveEl.title = state === 'error' ? '点一下马上再存一次' : '';
    if (state === 'saved') {
      renderLinks();
      renderDecided();   // 服务端重算的 link 已经并进 doc（自己存回来不走 onChange）
      if (staleLocal.size) refreshScriptsSoon();
    }
  }
  saveEl.addEventListener('click', () => { if (saveEl.classList.contains('is-error')) sync.flush(); });

  let conflictOpen = false;
  function showConflict(info) {
    if (conflictOpen) return;
    conflictOpen = true;
    saveEl.textContent = '和别处的改动撞上了';
    saveEl.className = 'save-state is-error';
    const done = (fn) => { conflictOpen = false; m.close(); fn(); };
    const m = modal({
      title: '分集大纲在别处改过了',
      body: h('div', { class: 'stack' },
        h('p', null, '你这边改的，和别处（比如刚做完的 AI 任务）改到了同一处，没法自动合在一起。'),
        h('p', { class: 'muted' }, '选一份留下。选了「用那边的」，你这边的这一版会先记在这台电脑上，在「我替你定的几件事」底下能换回去。')),
      closable: false,
      foot: [
        h('button', { class: 'btn', type: 'button', onClick: () => done(() => { prefs.set(conflictKey, { at: Date.now(), plan: info.mine }); info.useTheirs(); renderDecided(); toast('换成了那边的那一版。你这边的那一版还留着，在「我替你定的几件事」底下能换回去。'); }) }, '用那边的'),
        h('button', { class: 'btn zhu', type: 'button', onClick: () => done(() => { info.useMine(); }) }, '用我这边的'),
      ],
    });
  }

  // ───────── 改字 ─────────
  function edit(id, field, value) {
    const e = V.getEp(id);
    if (!e || e[field] === value) return;
    e[field] = value;
    // 和服务端同一条规矩：这一集的「接」变了、或上一集的「钩」变了 → 这条钩子线变回「还没检查」
    const i = V.indexOf(id);
    const target = field === 'pickup' ? e : field === 'hook' ? eps()[i + 1] : null;
    if (target && V.indexOf(target.id) > 0 && (!target.link || target.link.state !== 'unknown')) target.link = { state: 'unknown', note: '' };
    sync.touch();
    if (M.touchesHash(field)) noteHashChange([id]);
  }
  function committed(id, field) {
    const c = cards.get(id);
    if (c) c.update();
    if (field === 'pickup' || field === 'hook') renderLinks();
    if (field === 'title') renderSummary();
  }
  // 改了已经写过剧本的集的大纲 → 卡底部变「大纲在这之后改过」，提示一句
  function noteHashChange(ids) {
    const hit = [];
    for (const id of ids) {
      const sc = scriptsById.get(id);
      if (!sc || sc.status === 'final' || sc.stale || staleLocal.has(id)) continue;
      staleLocal.add(id);
      const c = cards.get(id); if (c) c.update();
      if (!staleToasted.has(id)) { staleToasted.add(id); hit.push(id); }
    }
    if (!hit.length) return;
    const n = V.indexOf(hit[0]) + 1;
    toast((hit.length > 1 ? '第 ' + hit.map((x) => V.indexOf(x) + 1).join('、') + ' 集' : '第 ' + n + ' 集') + '的剧本是按旧大纲写的，可以去剧本页让 AI 再写一版。', {
      action: { label: '去剧本页', fn: () => gotoScript(hit[0]) },
    });
  }
  const refreshScriptsSoon = debounce(() => loadScripts(true), 600);

  function toggleLock(id) {
    const e = V.getEp(id);
    if (!e) return;
    e.locked = !e.locked;
    sync.touch();
    cards.get(id)?.update();
    toast(e.locked ? '第 ' + (V.indexOf(id) + 1) + ' 集锁上了：AI 重出时不动它。' : '第 ' + (V.indexOf(id) + 1) + ' 集解锁了。');
  }

  // ───────── 结构改动（拆、并、移、删、改范围）+ 撤销 ─────────
  function planJobActive() { return jobs.some((j) => j.type === 'plan' && ACTIVE.includes(j.state)); }

  function applyOp(label, res, { flash, toastText, undoable = true } = {}) {
    const before = clone(eps());
    const d = doc();
    d.episodes = clone(res.episodes);
    if (res.nextId) d.nextId = Math.max(Number(d.nextId) || 0, Number(res.nextId) || 0);
    const after = clone(d.episodes);
    const entry = { key: ++histSeq, label, before, after };
    hist.push(entry, label);
    sync.touch();
    // 结构改动会改到 chapters：已写过剧本的集要标「大纲改过」
    const old = new Map(before.map((e) => [e.id, e]));
    noteHashChange(after.filter((e) => { const o = old.get(e.id); return o && M.HASH_FIELDS.some((k) => !deepEqual(o[k], e[k])); }).map((e) => e.id));
    renderAll();
    if (flash) for (const id of [].concat(flash)) flashCard(id);
    if (toastText) toast(toastText, undoable ? { action: { label: '撤销', fn: () => undoEntry(entry) } } : {});
    return entry;
  }

  function undoEntry(entry) {
    const top = hist.current();
    if (top && top.key === entry.key) { undo(); return; }
    // 后面又做过别的：单独把这一步放回去，当成新的一步
    const res = M.revertStep(entry.before, entry.after, eps());
    if (!res) { toast('这一步撤不回去了：之后大纲又被改过。', { type: 'error' }); return; }
    applyOp('撤销' + entry.label, { episodes: res }, { toastText: '已撤销：' + entry.label, undoable: false });
  }

  function undo() {
    if (!hist.canUndo()) { toast('没有可以撤销的拆、并、移、删了。'); return; }
    const top = hist.current();
    const res = M.revertStep(top.before, top.after, eps());
    if (!res) { toast('这一步撤不回去了：之后大纲又被改过（比如 AI 刚出了新的集）。', { type: 'error' }); return; }
    hist.undo();
    doc().episodes = res;
    sync.touch();
    renderAll();
    toast('已撤销：' + top.label, { action: { label: '重做', fn: redo } });
  }

  function redo() {
    if (!hist.canRedo()) { toast('没有可以重做的了。'); return; }
    const next = hist.redo();
    const res = M.revertStep(next.after, next.before, eps());
    if (!res) { hist.undo(); toast('这一步重做不了：之后大纲又被改过。', { type: 'error' }); return; }
    doc().episodes = res;
    sync.touch();
    renderAll();
    toast('已重做：' + next.label);
  }

  function structureBlocked() {
    if (planJobActive()) { toast('AI 正在出分集方案，等它做完再拆、并、移、删。'); return true; }
    return false;
  }

  function doSplit(id) {
    if (structureBlocked()) return;
    const n = V.indexOf(id) + 1;
    const r = M.splitEpisode(doc(), id);
    if (!r) return;
    const one = (V.getEp(id).chapters || []).length < 2;
    applyOp('拆成两集', r.plan, { flash: [id, r.newId], toastText: one ? '只有一章，复制了一份大纲成第 ' + (n + 1) + ' 集，你自己改。' : '已拆成第 ' + n + '、' + (n + 1) + ' 集。' });
  }
  function doMerge(id) {
    if (structureBlocked()) return;
    const n = V.indexOf(id) + 1;
    const r = M.mergeWithNext(doc(), id);
    if (!r) return;
    const hadScript = scriptsById.has(r.removedId);
    applyOp('和下一集合并', r.plan, { flash: id, toastText: '已把第 ' + (n + 1) + ' 集并进第 ' + n + ' 集' + (hadScript ? '；它写好的剧本还留着，撤销就能接回来。' : '。') });
  }
  function doMove(id, dir) {
    if (structureBlocked()) return;
    const r = M.moveEpisode(doc(), id, dir);
    if (!r) return;
    applyOp(dir < 0 ? '上移' : '下移', r, { flash: id, toastText: '已' + (dir < 0 ? '上' : '下') + '移到第 ' + (r.episodes.findIndex((e) => e.id === id) + 1) + ' 集。' });
  }
  function doDelete(id) {
    if (structureBlocked()) return;
    const e = V.getEp(id);
    if (!e) return;
    if (e.locked) { toast('这一集锁着，先解锁再删。'); return; }
    const n = V.indexOf(id) + 1;
    const r = M.deleteEpisode(doc(), id);
    if (!r) return;
    const hadScript = scriptsById.has(id);
    applyOp('删除第 ' + n + ' 集', r.plan, { toastText: '已删除第 ' + n + ' 集「' + (e.title || '') + '」' + (hadScript ? '，它的剧本还留着' : '') + '。' });
  }

  // ───────── 卡片的 ⋯ 菜单 ─────────
  function openMenu(id, anchor) {
    const e = V.getEp(id);
    if (!e) return;
    const i = V.indexOf(id);
    const n = eps().length;
    const busy = V.isBusy(id);
    const pj = planJobActive();
    const items = [{ title: '第 ' + (i + 1) + ' 集' + (e.locked ? ' · 锁着：重出、删除要先解锁' : busy ? ' · AI 正在重出' : pj ? ' · AI 正在出方案，先别拆并' : '') }];
    items.push({ label: '让 AI 重出这一集', icon: 'spark', disabled: e.locked || busy || pj, fn: () => planOne(id) });
    items.push('sep');
    items.push({ label: '拆成两集', icon: 'split', disabled: busy || pj, fn: () => doSplit(id) });
    items.push({ label: '和下一集合并', icon: 'merge', disabled: busy || pj || i >= n - 1 || V.isBusy(eps()[i + 1]?.id), fn: () => doMerge(id) });
    items.push({ label: '上移', icon: 'up', disabled: busy || pj || i === 0, fn: () => doMove(id, -1) });
    items.push({ label: '下移', icon: 'down', disabled: busy || pj || i >= n - 1, fn: () => doMove(id, 1) });
    items.push('sep');
    items.push({ label: e.locked ? '解锁' : '锁定（AI 不许动）', icon: e.locked ? 'unlock' : 'lock', disabled: busy, fn: () => toggleLock(id) });
    items.push({ label: '删除这一集', icon: 'trash', danger: true, disabled: e.locked || busy || pj, fn: () => doDelete(id) });
    menu(anchor, items);
  }

  function openHookType(id, anchor) {
    const e = V.getEp(id);
    if (!e || V.isBusy(id)) return;
    menu(anchor, [{ title: '钩子是哪一类' }, ...M.HOOK_TYPES.map((t) => ({
      label: t, icon: t === e.hookType ? 'check' : null,
      fn: () => { edit(id, 'hookType', t); cards.get(id)?.update(); },
    }))]);
  }

  function gotoScript(id) { ctx.navigate('#/p/' + encodeURIComponent(pid) + '/script/' + encodeURIComponent(id)); }

  // ───────── 改章节范围的小框（.pop.pop--form） ─────────
  function closeRange() { if (rangePop) { rangePop.close(); rangePop = null; } }
  function openRange(id, anchor) {
    if (rangePop && rangePop.id === id) { closeRange(); return; }
    closeRange();
    const e = V.getEp(id);
    if (!e) return;
    const span = M.episodeSpan(e, index);
    const maxNo = visible.length ? (visible[visible.length - 1].no ?? visible.length) : 0;
    const a = h('input', { class: 'input input--num input--sm', type: 'number', min: 1, max: maxNo, 'aria-label': '从第几章' });
    const b = h('input', { class: 'input input--num input--sm', type: 'number', min: 1, max: maxNo, 'aria-label': '到第几章' });
    a.value = span ? String(span.fromNo) : ''; b.value = span ? String(span.toNo) : '';
    const msg = h('div', { class: 'small', role: 'alert' });
    const ok = h('button', { class: 'btn zhu sm', type: 'button' }, '好');
    const check = () => {
      const r = M.checkRange(doc(), id, a.value, b.value, visible);
      ok.disabled = !r.ok;
      msg.style.color = r.ok ? 'var(--ink-3)' : 'var(--danger)';
      if (r.ok) {
        const lastNo = index.get(r.chapters[r.chapters.length - 1])?.no || 0;
        msg.textContent = r.chapters.length + ' 章' + (lastNo > rInfo.lastReadNo ? '；第 ' + (rInfo.lastReadNo + 1) + ' 章往后还没读' : '') + '。';
      } else msg.textContent = r.error;
      return r;
    };
    const apply = () => {
      const r = M.setRange(doc(), id, a.value, b.value, visible);
      if (r.error) { check(); return; }
      closeRange();
      if (deepEqual(r.plan.episodes.find((x) => x.id === id).chapters, e.chapters)) return;
      applyOp('改章节范围', r.plan, { flash: id, toastText: '第 ' + (V.indexOf(id) + 1) + ' 集改成了' + M.rangeLabel(V.getEp(id).chapters, index) + '。' });
    };
    ok.addEventListener('click', apply);
    const pop = h('div', { class: 'pop pop--form', role: 'dialog', 'aria-label': '改章节范围' },
      h('div', { class: 'pop__label', style: 'padding:0' }, '第 ' + (V.indexOf(id) + 1) + ' 集用哪几章'),
      h('div', { class: 'range-row' }, h('span', { class: 'muted' }, '第'), a, h('span', { class: 'muted nowrap' }, '到'), b, h('span', { class: 'muted' }, '章')),
      msg,
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost sm', type: 'button', onClick: () => { closeRange(); V.openSource(id); } }, iconNode('book'), '看原文'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn sm', type: 'button', onClick: () => { closeRange(); anchor.focus(); } }, '取消'), ok));
    for (const inp of [a, b]) {
      inp.addEventListener('input', check);
      inp.addEventListener('keydown', (ev) => {
        if (ev.isComposing) return;
        if (ev.key === 'Enter') { ev.preventDefault(); apply(); }
      });
    }
    pop.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeRange(); anchor.focus(); } });
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth; const ph = pop.offsetHeight;
    let x = Math.min(r.left, window.innerWidth - pw - 8);
    let y = r.bottom + 4;
    if (y + ph > window.innerHeight - 8) y = r.top - ph - 4;
    pop.style.left = Math.max(8, x) + 'px'; pop.style.top = Math.max(8, y) + 'px';
    const onDown = (ev) => { if (!pop.contains(ev.target) && !anchor.contains(ev.target)) closeRange(); };
    const onScroll = (ev) => { if (!pop.contains(ev.target)) closeRange(); };
    document.addEventListener('mousedown', onDown, true);
    scroller.addEventListener('scroll', onScroll);
    rangePop = { id, el: pop, close() { pop.remove(); document.removeEventListener('mousedown', onDown, true); scroller.removeEventListener('scroll', onScroll); } };
    check();
    a.focus(); a.select();
  }

  // ───────── AI 任务 ─────────
  function upsertJob(job) {
    if (!job || !job.id) return;
    const arr = (store.get('jobs') || []).slice();
    const i = arr.findIndex((j) => j.id === job.id);
    if (i >= 0) arr[i] = job; else arr.unshift(job);
    store.set('jobs', arr);
  }
  async function postJob(type, params) {
    await sync.flush();
    const job = await startJob(pid, type, params);
    upsertJob(job);
    return job;
  }
  const chapterIdOfNo = (no) => { const c = visible.find((x, i) => (x.no ?? i + 1) === Number(no)); return c ? c.id : null; };

  async function startPlan(mode, { fromNo, toNo, episodeSec, count, requirements }) {
    if (planJobActive()) { toast('AI 已经在出分集方案了，等它做完。'); return; }
    const from = chapterIdOfNo(fromNo); const to = chapterIdOfNo(toNo);
    if (!from || !to) throw new Error('章号不对，改一下再试。');
    await postJob('plan', { from, to, episodeSec, count, requirements, mode });
    if (mode === 'append') setSideOpen(false);
  }

  async function redoAll() {
    if (planJobActive()) return;
    const c = M.redoCounts(doc(), scriptsById);
    if (!c.unlocked) { toast('每一集都锁着，没有可以重出的。先解锁想重出的集。'); return; }
    const body = h('div', { class: 'stack' },
      h('p', null, '没锁的 ' + c.unlocked + ' 集会按原来的范围整批重出一版' + (c.locked ? '；锁着的 ' + c.locked + ' 集不动，留在原来的位置' : '') + '。'),
      // 规格 18.3 第 4 条给的原话
      c.written ? h('p', { class: 'note note--warn' }, M.writtenNote(c.written)) : null,
      // 规格 18.3 第 3 条：留着的上一版会被顶掉，先说一声
      M.prevTrashLine(prevPlan) ? h('p', { class: 'note note--warn' }, M.prevTrashLine(prevPlan)) : null,
      h('p', { class: 'muted small' }, '想留下的集，先点卡片右上角的锁。出来以后不满意，可以换回现在这一版，刷新页面也不丢。'));
    const yes = await confirmDialog({ title: '整批再出一版', body, ok: '重出 ' + c.unlocked + ' 集', cancel: '先不了' });
    if (!yes || !alive) return;
    const p = doc().params || {};
    const span = M.usedSpan(doc(), index);
    const from = p.from && index.has(p.from) ? p.from : (span ? chapterIdOfNo(span.fromNo) : visible[0]?.id);
    const to = p.to && index.has(p.to) ? p.to : (span ? chapterIdOfNo(span.toNo) : visible[rInfo.lastReadIdx]?.id);
    try {
      await postJob('plan', { from, to, episodeSec: p.episodeSec || V.episodeSec(), count: p.count ?? 'auto', requirements: p.requirements || '', mode: 'redo' });
    } catch (e) { toast(e.message || '没发出去，再试一次。', { type: 'error' }); }
  }

  async function appendTen() {
    const start = M.appendStart(doc(), visible, rInfo.lastReadIdx);
    if (start < 0 || planJobActive()) return;
    const p = doc().params || {};
    try {
      await postJob('plan', { from: visible[start].id, to: visible[rInfo.lastReadIdx].id, episodeSec: p.episodeSec || V.episodeSec(), count: 10, requirements: p.requirements || '', mode: 'append' });
    } catch (e) { toast(e.message || '没发出去，再试一次。', { type: 'error' }); }
  }

  async function checkLinks(fixId) {
    try {
      await postJob('links', fixId ? { fix: fixId } : {});
    } catch (e) { toast(e.message || '没发出去，再试一次。', { type: 'error' }); }
  }

  async function planOne(id) {
    const n = V.indexOf(id) + 1;
    const instruction = await askInstruction(ctx, {
      title: '让 AI 重出第 ' + n + ' 集', label: '这次有什么要求', presets: PLAN_ONE_PRESETS,
      placeholder: '比如：开头直接从那场冲突开始', ok: '重出这一集',
    });
    if (instruction == null || !alive) return;
    const e = V.getEp(id);
    if (!e || e.locked) { toast('这一集锁着，先解锁'); return; }
    try {
      await postJob('planOne', { episodeId: id, instruction });
    } catch (err) { toast(err.message || '没发出去，再试一次。', { type: 'error' }); }
  }

  async function writeScripts() {
    const job = await openWriteDialog(ctx, { beforeStart: () => sync.flush() });
    if (job && alive) {
      const first = job.params && job.params.episodeIds && job.params.episodeIds[0];
      ctx.navigate('#/p/' + encodeURIComponent(pid) + '/script' + (first ? '/' + encodeURIComponent(first) : ''));
    }
  }

  // 任务做完
  function onJobDone(job) {
    if (!alive) return;
    const r = job.result || {};
    if (job.type === 'planOne' && r.episodeId) {
      const n = V.indexOf(r.episodeId) + 1;
      scrollToEp(r.episodeId, true);
      toast('第 ' + (n || '?') + ' 集重出好了', r.before ? { action: { label: '撤销', fn: () => restoreOne(r.before) } } : {});
    } else if (job.type === 'links' && job.params && job.params.fix) {
      if (r.episodeId && r.newPickup) { fixes.set(r.episodeId, r.newPickup); renderLinks(); }
    } else if (job.type === 'links') {
      toast('钩子链查完了：' + (r.ok || 0) + ' 处接上了' + (r.warn ? '，' + r.warn + ' 处没接住' : '') + '。');
    } else if (job.type === 'plan' && job.params && job.params.mode === 'redo') {
      // 撤销走服务端留着的上一版（规格 16.2 第 3 条）；对不上的旧剧本说一句是哪几集（17.8 第 2 条）
      const um = M.unmatchedText(r.unmatched || r.orphans || r.unmatchedScripts);
      clearActionToasts(); // 上一次重出留下的「撤销」先收掉，免得叠两条
      toast('整批重出好了，共 ' + (r.total || 0) + ' 集。' + M.unmatchedNote(um),
        { ms: 15000, action: { label: '撤销', fn: () => restorePrev('undo') } });
      setTimeout(() => { if (alive) sync.remote({}); }, 50);
    } else if (job.type === 'plan') {
      // 接着往下分：新的卡画出来以后翻到新的第一张
      if (job.params && job.params.mode === 'append' && (r.added || 0) > 0) revealFrom = Math.max(0, eps().length);
      // new 盖掉已有的集时也会留上一版、也可能有对不上的旧剧本（17.8 第 2 条）
      const um = job.params && job.params.mode === 'append' ? '' : M.unmatchedText(r.unmatched);
      toast(job.params && job.params.mode === 'append' ? '接着分好了，新加了 ' + (r.added || 0) + ' 集。'
        : '分集方案出好了，共 ' + (r.total || 0) + ' 集。' + M.unmatchedNote(um));
      setTimeout(() => { if (alive) sync.remote({}); }, 50);
    }
  }
  function restoreOne(before) {
    const res = M.restoreEpisode(doc(), before);
    if (!res) { toast('这一集已经不在了，没法放回去。', { type: 'error' }); return; }
    M.applyEpisodeFields(V.getEp(before.id), before);
    sync.touch();
    renderAll();
    flashCard(before.id);
    toast('第 ' + (V.indexOf(before.id) + 1) + ' 集放回了重出之前的大纲。');
  }

  // 正在跑的 AI 任务 → 哪些卡忙着
  function busyEpisodes() {
    const set = new Set();
    for (const j of jobs) {
      if (!ACTIVE.includes(j.state)) continue;
      if (j.type === 'planOne' && j.params && j.params.episodeId) set.add(j.params.episodeId);
      if (j.type === 'plan' && j.params && j.params.mode === 'redo') for (const e of eps()) if (!e.locked) set.add(e.id);
    }
    return set;
  }
  function activeJob(type, pred = () => true) { return jobs.find((j) => j.type === type && ACTIVE.includes(j.state) && pred(j)); }

  // ───────── 画 ─────────
  function renderAll() {
    if (!alive || !sync.doc) return;
    renderHead();
    renderSummary();
    renderDecided();
    renderDemo();
    renderList();
    renderRulerNow();
    renderSidePanel();
  }

  function renderSummary() {
    const n = eps().length;
    const span = M.usedSpan(doc(), index);
    const left0 = n && M.appendStart(doc(), visible, rInfo.lastReadIdx) < 0
      ? (rInfo.lastReadIdx < visible.length - 1 ? ' · 读过的章都分完了，往下分要先接着读' : ' · 整本都分完了') : '';
    summary.textContent = n ? '已分 ' + n + ' 集' + (span ? ' · 用到第 ' + span.fromNo + '–' + span.toNo + ' 章' : '') + left0 : '';
  }

  function renderHead() {
    const n = eps().length;
    const pj = planJobActive();
    const lj = activeJob('links');
    const btns = [];
    if (n >= JUMP_MIN) {
      const jump = h('input', { class: 'input input--num input--sm', type: 'number', min: 1, max: n, placeholder: '集号', 'aria-label': '跳到第几集', style: 'width:64px' });
      jump.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        const k = Math.round(Number(jump.value));
        if (k >= 1 && k <= eps().length) scrollToEp(eps()[k - 1].id, true);
        else toast('一共 ' + eps().length + ' 集，填 1 到 ' + eps().length + '。');
      });
      btns.push(h('label', { class: 'row small muted', style: 'gap:4px' }, '跳到第', jump, '集'));
    }
    if (n) {
      btns.push(h('button', { class: 'btn sm', type: 'button', disabled: pj, onClick: redoAll, title: '没锁的集按原来的范围重出' }, iconNode('refresh'), '整批再出一版'));
      btns.push(h('button', { class: 'btn sm', type: 'button', disabled: !!lj || n < 2 || pj, onClick: () => checkLinks(), title: '看看每一集的开头有没有接住上一集的钩子' }, iconNode('hook'), lj && !(lj.params || {}).fix ? '正在检查…' : '检查钩子链'));
      const start = M.appendStart(doc(), visible, rInfo.lastReadIdx);
      const why = start < 0 ? (rInfo.lastReadIdx < visible.length - 1 ? '读过的章都分完了：先去故事档案接着读，再往下分' : '整本书都分完了') : '';
      btns.push(h('span', { title: why || '从第 ' + (start >= 0 ? (visible[start].no ?? start + 1) : '') + ' 章接着往下分' },
        h('button', { class: 'btn btn--ai sm', type: 'button', disabled: start < 0 || pj, onClick: appendTen, 'aria-label': '接着往下分 10 集' + (why ? '（' + why + '）' : '') }, iconNode('spark'), '接着往下分 10 集')));
      btns.push(h('button', { class: ['btn ghost btn--icon sm', sideOpen && 'is-on'], type: 'button', 'aria-label': '再分一批：调参数', title: '再分一批：调参数', 'aria-pressed': sideOpen ? 'true' : 'false', onClick: () => setSideOpen(!sideOpen) }, iconNode('panel')));
      btns.push(h('button', { class: 'btn zhu sm', type: 'button', onClick: writeScripts }, '写剧本', iconNode('chev-right')));
    }
    const fa = document.activeElement;
    const focusLabel = fa && headBtns.contains(fa) ? (fa.getAttribute('aria-label') || fa.textContent) : null;
    headBtns.replaceChildren(...btns);
    if (focusLabel) {
      const again = Array.from(headBtns.querySelectorAll('button,input')).find((b) => (b.getAttribute('aria-label') || b.textContent) === focusLabel);
      if (again) again.focus();
    }
  }

  // 现在的引擎不是演示、大纲里却有演示出的集：顶上一条，带「整批再出一版」
  function renderDemo() {
    const engine = (store.get('settings') || {}).engine;
    const n = sync.doc ? M.demoEpisodes(doc(), engine).length : 0;
    if (!n) { demoHost.replaceChildren(); return; }
    demoHost.replaceChildren(h('div', { class: 'note note--demo note--bar', role: 'status' },
      iconNode('alert'),
      h('span', { class: 'grow' }, M.DEMO_PLAN_NOTE + ' · ',
        h('button', { class: 'linkbtn', type: 'button', disabled: !!planJobActive(), onClick: redoAll }, '整批再出一版'))));
  }

  // 「我替你定的几件事」+ 底下的小字：上一版方案还留着（16.2 第 3 条）、冲突时没选的那一版还留着（17.8 第 8 条）
  const whenText = (at) => { try { return fmtWhen(typeof at === 'number' ? new Date(at) : at); } catch { return ''; } };
  function conflictSaved() {
    const v = prefs.get(conflictKey, null);
    return v && v.plan && Array.isArray(v.plan.episodes) ? v : null;
  }
  function renderDecided() {
    if (!sync.doc) return;
    const list0 = (doc().decided || []).filter(Boolean);
    const prev = prevPlan && prevPlan.episodes.length ? prevPlan : null;
    const mine = conflictSaved();
    if ((!list0.length && !prev && !mine) || !eps().length) { decidedHost.replaceChildren(); return; }
    const fa = document.activeElement;
    const focusLabel = fa && decidedHost.contains(fa) ? (fa.getAttribute('aria-label') || fa.textContent) : null;
    const toggle = list0.length ? h('button', { class: 'btn ghost sm', type: 'button', 'aria-expanded': decidedOpen ? 'true' : 'false', onClick: () => { decidedOpen = !decidedOpen; prefs.set('plan:decidedOpen', decidedOpen); renderDecided(); } },
      decidedOpen ? '收起' : '展开 ' + list0.length + ' 条') : null;
    const ol = list0.length ? h('ol', { hidden: !decidedOpen }, list0.map((t, i) => h('li', null,
      h('span', { class: 'decided__item' }, h('span', null, t),
        h('button', { class: 'decided__x', type: 'button', 'aria-label': '去掉这一条：' + t, title: '去掉这一条', onClick: () => removeDecided(i) }, iconNode('x')))))) : null;
    const pj = planJobActive();
    const foot = [];
    if (prev) {
      foot.push(h('div', { class: 'decided__foot', title: prev.at ? '留下的时间：' + whenText(prev.at) : '' },
        '上一版方案还留着（' + prev.episodes.length + ' 集）· ',
        h('button', { class: 'linkbtn', type: 'button', disabled: pj, 'aria-label': '换回上一版方案（' + prev.episodes.length + ' 集）', onClick: () => restorePrev('foot') }, '换回上一版')));
    }
    if (mine) {
      foot.push(h('div', { class: 'decided__foot', title: mine.at ? '记下的时间：' + whenText(mine.at) : '' },
        '冲突时没选的那一版还留着（' + mine.plan.episodes.length + ' 集）· ',
        h('button', { class: 'linkbtn', type: 'button', disabled: pj, 'aria-label': '换回冲突时没选的那一版（' + mine.plan.episodes.length + ' 集）', onClick: restoreConflict }, '换回去')));
    }
    decidedHost.replaceChildren(h('div', { class: 'decided', style: 'margin-bottom:12px' },
      h('div', { class: 'row' }, h('h4', { class: 'grow', style: 'margin:0' }, '我替你定的几件事', list0.length ? h('span', { class: 'faint small', style: 'font-weight:400;margin-left:8px' }, '不合适就去掉，或者直接改下面的卡') : h('span', { class: 'faint small', style: 'font-weight:400;margin-left:8px' }, '这一版没有')), toggle),
      ol, ...foot));
    if (focusLabel) {
      const again = Array.from(decidedHost.querySelectorAll('button')).find((b) => (b.getAttribute('aria-label') || b.textContent) === focusLabel);
      if (again) again.focus();
    }
  }

  // 换回服务端留着的上一版（现在这份和它对调，所以还能再换回来）
  let restoring = false;
  async function restorePrev() {
    if (restoring || !alive) return;
    if (planJobActive()) { toast('AI 正在出分集方案，等它做完再换。'); return; }
    restoring = true;
    try {
      await sync.flush();
      await api.post(base + '/plan/restore-prev', {}, { quiet: true });
      if (!alive) return;
      sync.remote({});
      // 还挂着的「撤销」提示条（整批重出好了…撤销）点了会再对调一次，和字对不上：先收掉（规格 18.3 第 7 条）
      clearActionToasts();
      toast('换回了上一版方案。刚才那一版也留着，可以再换回来。', { ms: 10000, action: { label: '再换回来', fn: () => restorePrev() } });
    } catch (err) {
      if (!alive) return;
      toast(err && err.status === 404 ? '上一版方案已经不在了，换不回去。' : ((err && err.message) || '没换成，再试一次。'), { type: 'error' });
      sync.remote({});
    } finally { restoring = false; }
  }

  // 换回冲突时没选的那一版：就地换进文档，走正常保存（rev 用手里这份的）
  function restoreConflict() {
    const saved = conflictSaved();
    if (!saved || !alive) return;
    if (planJobActive()) { toast('AI 正在出分集方案，等它做完再换。'); return; }
    for (const c of cards.values()) c.commitEditing();
    const d = doc();
    const before = M.adoptPlan(d, d);
    Object.assign(d, M.adoptPlan(d, saved.plan));
    prefs.set(conflictKey, undefined);
    sync.touch();
    renderAll();
    toast('换回了冲突时没选的那一版（' + eps().length + ' 集）。', { ms: 10000, action: { label: '撤销', fn: () => {
      if (!alive) return;
      Object.assign(doc(), M.adoptPlan(doc(), before));
      prefs.set(conflictKey, saved);
      sync.touch();
      renderAll();
      toast('放回了换之前的那一版。');
    } } });
  }
  function removeDecided(i) {
    const d = doc();
    const arr = (d.decided || []).slice();
    const [gone] = arr.splice(i, 1);
    d.decided = arr;
    sync.touch();
    renderDecided();
    toast('去掉了一条。', { action: { label: '撤销', fn: () => { const a = (doc().decided || []).slice(); a.splice(Math.min(i, a.length), 0, gone); doc().decided = a; sync.touch(); renderDecided(); } } });
  }

  function skeletonCards(n) {
    return Array.from({ length: n }, (_, k) => [k ? h('div', { class: 'ep-link' }) : null, h('article', { class: 'ep is-busy', 'aria-hidden': 'true' },
      h('div', { class: 'ep__head' }, h('div', { class: 'skeleton', style: 'width:60px' }), h('div', { class: 'skeleton', style: 'width:180px' })),
      h('div', { class: 'jjg' },
        h('span', { class: 'jjg__k' }, '接'), h('div', { class: 'jjg__v' }, h('div', { class: 'skeleton', style: 'width:70%;margin-top:5px' })),
        h('span', { class: 'jjg__k' }, '讲'), h('div', { class: 'jjg__v' }, h('div', { class: 'skeleton', style: 'width:85%;margin-top:5px' })),
        h('span', { class: 'jjg__k jjg__k--gou' }, '钩'), h('div', { class: 'jjg__v' }, h('div', { class: 'skeleton', style: 'width:55%;margin-top:5px' }))))]).flat().filter(Boolean);
  }

  let emptyEl = null;
  let skelEls = [];
  function renderList() {
    const all = eps();
    const pj = activeJob('plan');
    // 一章都没读：整页提示先去通读
    if (rInfo.readCount === 0 && !all.length) {
      emptyEl = h('div', { class: 'empty' },
        h('div', { class: 'empty__title' }, '先通读，再分集'),
        h('div', { class: 'empty__text' }, '分集要先知道每一章讲了什么。让 AI 把小说读一遍（先读前 30 章就行），再回来这里。'),
        h('div', { class: 'row' }, h('button', { class: 'btn zhu', type: 'button', onClick: () => openReadDialog(ctx) }, iconNode('spark'), '开始通读'),
          h('button', { class: 'btn', type: 'button', onClick: () => ctx.navigate('#/p/' + encodeURIComponent(pid) + '/bible') }, '去故事档案')));
      reconcile(list, [emptyEl]);
      return;
    }
    if (!all.length) {
      if (pj) { skelEls = skelEls.length ? skelEls : skeletonCards(4); reconcile(list, skelEls); return; }
      emptyEl = h('div', { class: 'empty' },
        h('div', { class: 'empty__title' }, '还没分集'),
        h('div', { class: 'empty__text' }, '这一步把读过的章分成一集一集：每集讲一件事，开头接住上一集，结尾留个钩子。在右边选好范围，点「出分集方案」。'));
      reconcile(list, [emptyEl]);
      return;
    }
    // 有方案
    const limit = fullRendered ? all.length : Math.min(all.length, FIRST_BATCH);
    const nodes = [decidedHost];
    const keep = new Set();
    for (let i = 0; i < limit; i++) {
      const e = all[i];
      keep.add(e.id);
      if (i > 0) nodes.push(linkEl(e.id));
      let c = cards.get(e.id);
      if (!c) { c = createCard(V, e.id); cards.set(e.id, c); }
      c.update();
      nodes.push(c.el);
    }
    for (const id of Array.from(cards.keys())) if (!keep.has(id)) { cards.delete(id); linkEls.delete(id); }
    if (pj && (pj.params || {}).mode === 'append') { skelEls = skelEls.length ? skelEls : skeletonCards(2); nodes.push(h('div', { class: 'ep-link' }), ...skelEls); }
    else skelEls = [];
    reconcile(list, nodes);
    renderLinks();
    if (!fullRendered && limit < all.length) {
      setTimeout(() => { if (!alive) return; fullRendered = true; renderList(); renderRulerNow(); }, 30);
    } else fullRendered = true;
    // 接着往下分完了：新的卡到了就翻到新的第一张
    if (revealFrom != null && all.length > revealFrom && !pj) { const id = all[revealFrom].id; revealFrom = null; setTimeout(() => { if (alive) scrollToEp(id, true); }, 0); }
  }
  let revealFrom = null;

  // 只动该动的节点：正在打字的卡不被挪走（挪走会丢光标）
  function reconcile(parent, nodes) {
    let cur = parent.firstChild;
    for (const n of nodes) {
      if (cur === n) { cur = cur.nextSibling; continue; }
      parent.insertBefore(n, cur);
    }
    while (cur) { const nx = cur.nextSibling; cur.remove(); cur = nx; }
  }

  function linkEl(id) {
    let l = linkEls.get(id);
    if (!l) { l = h('div', { class: 'ep-link', dataset: { for: id } }); linkEls.set(id, l); }
    return l;
  }

  function renderLinks() {
    const all = eps();
    const lj = activeJob('links', (j) => !(j.params || {}).fix);
    for (let i = 1; i < all.length; i++) {
      const e = all[i];
      const l = linkEls.get(e.id);
      if (!l || !l.isConnected) continue;
      const st = (e.link && e.link.state) || 'unknown';
      const fixJob = activeJob('links', (j) => (j.params || {}).fix === e.id);
      const fix = fixes.get(e.id);
      const fa = document.activeElement;
      const hadFocus = fa && l.contains(fa) ? fa.textContent : null;
      l.className = 'ep-link';
      l.removeAttribute('style');
      if (fix != null) {
        l.classList.add('ep-link--tall', 'is-ai');
        const oldPickup = e.pickup || '';
        const take = () => {
          edit(e.id, 'pickup', fix); fixes.delete(e.id); committed(e.id, 'pickup'); flashCard(e.id);
          toast('第 ' + (V.indexOf(e.id) + 1) + ' 集的「接」换成了 AI 写的。', { action: { label: '撤回', fn: () => { if (V.getEp(e.id)) { fixes.set(e.id, fix); edit(e.id, 'pickup', oldPickup); committed(e.id, 'pickup'); } } } });
        };
        l.replaceChildren(iconNode('spark'), h('span', { class: 'ep-link__text' }, 'AI 想的新开头：', h('b', null, fix)),
          h('span', { class: 'ep-link__acts' },
            h('button', { class: 'btn btn--ai sm', type: 'button', onClick: take }, '照改'),
            h('button', { class: 'btn ghost sm', type: 'button', onClick: () => { fixes.delete(e.id); renderLinks(); } }, '不改')));
      } else if (fixJob) {
        l.classList.add('is-ai');
        l.replaceChildren(h('span', { class: 'g-dot g-dot--busy' }), 'AI 正在给下一集想一个接得上的开头…');
      } else if (st === 'ok') {
        l.classList.add('is-ok');
        l.replaceChildren(iconNode('check'), '钩子接上了');
      } else if (st === 'warn') {
        l.classList.add('ep-link--tall', 'is-warn');
        l.replaceChildren(iconNode('alert'), h('span', { class: 'ep-link__text' }, '下一集没接这个钩子', e.link.note ? ' · ' + e.link.note : null),
          h('span', { class: 'ep-link__acts' },
            h('button', { class: 'btn btn--ai sm', type: 'button', disabled: !!activeJob('links') || V.isBusy(e.id), onClick: () => checkLinks(e.id) }, '让 AI 接上')));
      } else if (lj) {
        l.replaceChildren(h('span', { class: 'g-dot g-dot--busy' }), '正在检查…');
      } else {
        l.replaceChildren(iconNode('clock'), '还没检查',
          h('button', { class: 'btn ghost sm', type: 'button', disabled: !!activeJob('links') || planJobActive(), onClick: () => checkLinks() }, '检查一下'));
      }
      if (hadFocus) { const again = Array.from(l.querySelectorAll('button')).find((b) => b.textContent === hadFocus); if (again) again.focus(); }
    }
  }

  function renderRulerNow() {
    if (!sync.doc) return;
    ruler = renderRuler(rulerEl, V, { plan: doc(), visible, lastReadIdx: rInfo.lastReadIdx, availPx: left.clientHeight || 700 });
    lastOn = null;
    onScroll();
  }

  // 右栏：还没分 → 展开「这一批怎么分」；有了 → 「再分一批」，默认收起
  function setSideOpen(open) {
    sideOpen = open;
    renderSidePanel();
    renderHead();
    if (open) requestAnimationFrame(() => { const f = sideBody.querySelector('input,button'); if (f) f.focus(); });
  }
  let sideKind = null;
  function renderSidePanel() {
    const n = eps().length;
    const noRead = rInfo.readCount === 0;
    const showRight = !noRead && (!n || sideOpen);
    cols.classList.toggle('no-right', !showRight);
    sideClose.hidden = !n;
    if (!showRight) { sideKind = null; return; }
    const kind = n ? 'more' : 'first';
    const doneNow = kind === 'more' && M.appendStart(doc(), visible, rInfo.lastReadIdx) < 0;
    if ((sideKind === kind && !doneNow || sideKind === 'done' && doneNow) && sideBody.childElementCount) { syncSideBusy(); return; }
    sideKind = kind;
    sideTitle.textContent = n ? '再分一批' : '这一批怎么分';
    const s = projectSettings();
    const p = doc().params || {};
    const lastNo = rInfo.lastReadNo;
    const maxNo = visible.length ? (visible[visible.length - 1].no ?? visible.length) : 0;
    const span = M.usedSpan(doc(), index);
    const start = M.appendStart(doc(), visible, rInfo.lastReadIdx);
    if (kind === 'more' && start < 0) {
      const more = rInfo.lastReadIdx < visible.length - 1;
      sideBody.replaceChildren(h('div', { class: 'note' }, more
        ? '读过的章都已经分完了。后面还有 ' + (visible.length - 1 - rInfo.lastReadIdx) + ' 章没读，读完再接着分。'
        : '整本书的章都已经分进集里了。'),
      more ? h('button', { class: 'btn', type: 'button', onClick: () => openReadDialog(ctx) }, iconNode('spark'), '接着读') : null);
      sideKind = 'done';
      return;
    }
    renderSide(sideBody, V, {
      kind,
      fromNo: kind === 'first' ? (visible[0]?.no ?? 1) : (start >= 0 ? (visible[start].no ?? start + 1) : (span ? span.toNo + 1 : 1)),
      toNo: lastNo || 1, lastReadNo: lastNo, maxNo, usedToNo: span ? span.toNo : 0,
      episodeSec: Number(p.episodeSec || s.episodeSec) || 120,
      count: kind === 'more' ? 10 : (typeof p.count === 'number' ? p.count : 'auto'),
      requirements: p.requirements || s.requirements || '',
    });
    syncSideBusy();
  }
  function syncSideBusy() {
    const go = sideBody.querySelector('.btn.lg');
    if (!go) return;
    const pj = planJobActive();
    setBusy(go, pj);
    go.title = pj ? 'AI 正在出分集方案，等它做完' : '';
  }

  // ───────── 滚动：章节尺跟着高亮；点章节尺滚到卡 ─────────
  let lastOn = null;
  let scrollRaf = 0;
  function onScroll() {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (!ruler || !alive) return;
      const top = scroller.getBoundingClientRect().top + 24;
      let curId = null;
      for (const e of eps()) {
        const c = cards.get(e.id);
        if (!c || !c.el.isConnected) break;
        const r = c.el.getBoundingClientRect();
        if (r.bottom > top) { curId = e.id; break; }
      }
      if (curId && curId !== lastOn) { lastOn = curId; ruler.highlight(curId); }
    });
  }
  scroller.addEventListener('scroll', onScroll, { passive: true });

  // 翻到这一集所在的那一屏（分屏没开——还没建好——就滚到中间），再闪一下
  function scrollToEp(id, flash) {
    if (!fullRendered) { fullRendered = true; renderList(); }
    const c = cards.get(id);
    if (!c) return;
    if (!(scr && scr.reveal(c.el, { smooth: true }))) c.el.scrollIntoView({ block: 'center' });
    if (flash) flashCard(id);
  }
  function flashCard(id) {
    const c = cards.get(id);
    if (!c) return;
    c.el.classList.remove('is-flash');
    void c.el.offsetWidth;
    c.el.classList.add('is-flash');
    setTimeout(() => c.el.classList.remove('is-flash'), 1300);
  }

  // ───────── 数据：章、读到哪、剧本、任务 ─────────
  async function loadChapters(force = false) {
    const [chs, cardsRes] = await Promise.all([
      store.load(pid, 'chapters', { force, quiet: true }),
      store.load(pid, 'cards', { force, quiet: true }).catch(() => null),
    ]);
    visible = M.visibleChapters(chs);
    index = M.chapterIndex(visible);
    rInfo = M.readInfo(visible, cardsRes ? cardsRes.missing : visible.map((c) => c.id));
  }
  async function loadScripts(force = false) {
    try {
      const list0 = await store.load(pid, 'scripts', { force, quiet: true });
      scriptsById = new Map((Array.isArray(list0) ? list0 : []).map((s) => [s.episodeId, s]));
      if (force) staleLocal.clear();
    } catch { /* 剧本状态拉不到就先不显示 */ }
    if (alive && sync.doc) for (const c of cards.values()) c.update();
  }
  function onJobs(list0) {
    jobs = Array.isArray(list0) ? list0 : [];
    const before = writing;
    writing = M.writingMap(jobs);
    if (!alive || !sync.doc) return;
    renderHead();
    renderDecided();
    renderDemo();
    renderList();
    renderLinks();
    syncSideBusy();
    if (!deepEqual([...before], [...writing])) for (const c of cards.values()) c.update();
  }

  // ───────── 开页：先拉章节、大纲、剧本列表 ─────────
  try {
    await Promise.all([loadChapters(), sync.ready, loadScripts()]);
  } catch (err) {
    if (!alive) return { unmount() {} };
    topEl.hidden = true;
    list.replaceChildren(h('div', { class: 'empty' },
      h('div', { class: 'empty__title' }, '分集大纲没拉出来'),
      h('div', { class: 'empty__text' }, (err && err.message ? err.message + ' ' : '') + '刷新一下再试。'),
      h('button', { class: 'btn', type: 'button', onClick: () => location.reload() }, '刷新')));
    cols.classList.add('no-right');
    return { unmount() { alive = false; sync.dispose(); } };
  }
  if (!alive) return { unmount() {} };
  hist.push({ key: 0, label: '打开' }, '打开');
  jobs = store.get('jobs') || [];
  writing = M.writingMap(jobs);

  const jobbar = mountJobBar(jobHost, ctx, { types: ['plan', 'planOne', 'links'], onDone: onJobDone });
  scr = createPlanScreens({ scroller, list, host: center, decidedHost });
  renderAll();

  // 订阅
  unsubs.push(bus.on('changed', (evt) => { if (evt && evt.what === 'plan') sync.remote(evt); }));
  unsubs.push(bus.on('reconnected', () => { sync.remote({}); loadScripts(true); }));
  unsubs.push(store.sub('jobs', (v) => onJobs(v)));
  unsubs.push(store.sub('settings', () => { if (alive && sync.doc) renderDemo(); }));
  unsubs.push(store.sub('scripts', (v, info) => { if (info.stale) refreshScriptsSoon(); }));
  const reloadChapters = debounce(async () => { try { await loadChapters(true); } catch { return; } if (alive) { renderAll(); sideKind = null; renderSidePanel(); } }, 500);
  unsubs.push(store.sub('chapters', (v, info) => { if (info.stale) reloadChapters(); }));
  unsubs.push(store.sub('cards', (v, info) => { if (info.stale) reloadChapters(); }));
  const onResize = debounce(() => renderRulerNow(), 200);
  window.addEventListener('resize', onResize);

  // Ctrl+Z / Ctrl+Y：结构改动的撤销重做（打字框里的 Ctrl+Z 是浏览器自己的）
  const onKey = (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (isEditable(e.target) || hasModal() || e.isComposing) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
  };
  document.addEventListener('keydown', onKey);

  return {
    async unmount() {
      for (const c of cards.values()) c.commitEditing();
      alive = false;
      closeRange();
      jobbar.unmount();
      unsubs.forEach((u) => u());
      window.removeEventListener('resize', onResize);
      scr.destroy();
      document.removeEventListener('keydown', onKey);
      scroller.removeEventListener('scroll', onScroll);
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      await sync.dispose();
    },
  };
}

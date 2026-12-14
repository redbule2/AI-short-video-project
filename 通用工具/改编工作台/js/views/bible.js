// 故事档案（样机 m-bible，规格第 8 节「故事档案」+ 11.1 + 15）
// AI 读完小说交给编剧的「拆书笔记」：看 AI 读得对不对、改错、点头往下走。
//   顶上：通读任务条（jobbar）/「已读 N / M 章 · 接着读完」/ 一章没读时整页空状态
//   四个页签（地址里带页签名，各记各的滚动位置）：故事大纲 / 人物 / 设定 / 章节卡
//   档案用 SyncDoc 读写（AI 整理档案时编剧照样能改，改的不丢）；章节卡只读。

import { h, iconNode } from '../core/dom.js';
import { api } from '../core/api.js';
import { startJob } from '../core/ai.js';
import { bus } from '../core/events.js';
import { store, prefs } from '../core/store.js';
import { tabs as makeTabs, modal, toast } from '../core/ui.js';
import { createSyncDoc, mergeBible } from '../core/syncdoc.js';
import { mountJobBar } from './parts/jobbar.js';
import { openSourceDrawer } from './parts/source-drawer.js';
import { openReadDialog } from './parts/ai-dialogs.js';
import { chapterIndex, closePop } from './bible/common.js';
import { createOutlineTab } from './bible/outline.js';
import { createPeopleTab } from './bible/people.js';
import { createLoreTab } from './bible/lore.js';
import { createCardsTab } from './bible/cards.js';

const TABS = [
  { id: 'outline', label: '故事大纲' },
  { id: 'people', label: '人物' },
  { id: 'lore', label: '设定' },
  { id: 'cards', label: '章节卡' },
];
const TAB_IDS = TABS.map((t) => t.id);
const ACTIVE = ['running', 'queued', 'paused'];
const CARDS_EVERY_MS = 1000;          // 读的过程中章节卡最多 1 秒重拉一次
const scrollMem = new Map();          // pid:tab → 滚动位置（这次打开工作台期间都记得）

// 档案里有没有东西（「去分集」要不要禁用）
export function bibleHasContent(d) {
  if (!d) return false;
  return !!((d.characters || []).length || (d.arcs || []).length || String(d.logline || '').trim() || String(d.synopsis || '').trim());
}

export async function mount(el, ctx) {
  const pid = ctx.pid;
  const base = '/api/projects/' + encodeURIComponent(pid);
  let alive = true;
  const unsubs = [];
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };

  let tab = TAB_IDS.includes(ctx.params && ctx.params.tab) ? ctx.params.tab : prefs.get('bible:tab:' + pid, 'outline');
  if (!TAB_IDS.includes(tab)) tab = 'outline';
  if (!(ctx.params && ctx.params.tab)) history.replaceState(null, '', '#/p/' + encodeURIComponent(pid) + '/bible/' + tab);

  // ───────── 骨架 ─────────
  const jobHost = h('div');
  const partHost = h('div');
  const headWrap = h('div', { class: 'wrap grow stack', style: 'padding-bottom:0;gap:8px' }, jobHost, partHost);
  const head = h('div', { class: 'view__head', hidden: true }, headWrap);
  const saveState = h('span', { class: 'save-state', role: 'status', 'aria-live': 'polite' });
  const toolsBox = h('div', { class: 'row' });
  const goPlanBtn = h('button', { class: 'btn zhu sm', type: 'button', onClick: () => ctx.navigate('#/p/' + encodeURIComponent(pid) + '/plan') }, '去分集', iconNode('chev-right'));
  const goPlanWrap = h('span', { style: 'display:inline-flex' }, goPlanBtn);
  const tabsEl = h('div', { class: 'g-tabs' });
  const tabBar = h('div', { class: 'tabbar' }, tabsEl, h('div', { class: 'tabbar__tools' }, toolsBox, saveState, goPlanWrap));
  const tabsRow = h('div', { class: 'wrap', style: 'width:100%;padding-bottom:0' }, tabBar);
  const panesWrap = h('div', { class: 'wrap', style: 'padding-top:16px' });
  const body = h('div', { class: 'view__body' }, panesWrap);
  const root = h('div', { class: 'view' }, head, tabsRow, body);
  el.replaceChildren(root);
  panesWrap.append(h('div', { class: 'stack', 'aria-busy': 'true', style: 'padding-top:8px' },
    h('div', { class: 'skeleton', style: 'width:60%;height:24px' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton', style: 'width:80%' })));

  // ───────── 共享给各页签的东西 ─────────
  let sync = null;
  const V = {
    ctx, pid, base,
    get sync() { return sync; },
    get doc() { return sync.doc; },
    ch: chapterIndex(null),
    chVersion: 0,
    cards: null,
    editing: null,
    touch() { sync.touch(); },
    rerender: (reason = 'local') => render(reason),
    afterEdit(key, refocus) {
      render('local');
      if (refocus) {
        const n = panesWrap.querySelector('[data-ek="' + CSS.escape(key) + '"]');
        if (n) n.focus({ preventScroll: true });
      }
    },
    openSource: (chapterId, quote) => openSourceDrawer(ctx, { chapterId, quote }),
    isReading: () => activeJob() != null,
    readMore,
    reread,
    scrollTop: () => { body.scrollTop = 0; },
    flashKey: (kind, id) => { if (kind === 'char') panes.people.flash(id); },
  };

  const panes = {
    outline: createOutlineTab(V),
    people: createPeopleTab(V),
    lore: createLoreTab(V),
    cards: createCardsTab(V),
  };
  const paneEls = {};
  for (const id of TAB_IDS) paneEls[id] = h('div', { role: 'tabpanel', hidden: id !== tab }, panes[id].el);
  const emptyBox = h('div', { hidden: true });
  const dirty = new Set(TAB_IDS);

  const tabsCtl = makeTabs(tabsEl, TABS, tab, (id) => ctx.navigate('#/p/' + encodeURIComponent(pid) + '/bible/' + id));

  // ───────── 任务 ─────────
  function activeJob() {
    return (store.get('jobs') || []).find((j) => j && (j.type === 'read' || j.type === 'bible') && ACTIVE.includes(j.state) && (!j.pid || j.pid === pid)) || null;
  }

  async function readMore() {
    if (sync) await sync.flush();
    const job = await openReadDialog(ctx);
    if (job) noteJob(job);
  }

  // 补读：只读这几章（scope range；读过的会跳过，所以中间夹着的已读章不会重读）
  async function reread(ids) {
    const sorted = ids.slice().sort((a, b) => V.ch.pos(a) - V.ch.pos(b));
    if (!sorted.length) return;
    if (sync) await sync.flush();
    try {
      const job = await startJob(pid, 'read', { scope: 'range', from: sorted[0], to: sorted[sorted.length - 1] });
      noteJob(job);
      toast('开始补读这 ' + sorted.length + ' 章。');
    } catch (err) {
      toast('补读没发出去：' + (err.message || '再点一次试试。'), { type: 'error' });
    }
  }

  // 刚发的任务先放进缓存，界面马上就知道「AI 正在读」（SSE 的 job 事件随后会更新它）
  function noteJob(job) {
    if (!job || !job.id) return;
    const arr = (store.get('jobs') || []).slice();
    if (!arr.some((j) => j.id === job.id)) { arr.unshift(job); store.set('jobs', arr); }
    render('local');
  }

  // ───────── 章节卡、章节表 ─────────
  let cardsTimer = null;
  let cardsLoading = false;
  let cardsAgain = false;
  async function loadCards(force) {
    if (cardsLoading) { cardsAgain = true; return; }
    cardsLoading = true;
    try {
      V.cards = await store.load(pid, 'cards', { force, quiet: true });
    } catch (err) {
      if (!V.cards) V.cards = { cards: [], missing: [], failed: [], error: err.message };
    } finally { cardsLoading = false; }
    if (!alive) return;
    render('cards');
    if (cardsAgain) { cardsAgain = false; scheduleCards(); }
  }
  function scheduleCards() {
    if (cardsTimer) return;
    cardsTimer = later(() => { cardsTimer = null; loadCards(true); }, CARDS_EVERY_MS);
  }
  async function loadChapters(force) {
    try {
      const chs = await store.load(pid, 'chapters', { force, quiet: true });
      V.ch = chapterIndex(chs);
      V.chVersion++;
    } catch { /* 章节表拉不到：章号显示「原著」，不挡别的 */ }
    if (alive) render('local');
  }

  // ───────── 顶上：任务条 / 只读了一部分 / 空状态 ─────────
  function counts() {
    const d = V.cards || { cards: [], missing: [] };
    const total = V.ch.visible.length;
    const miss = new Set((d.missing || []).filter((id) => { const c = V.ch.byId.get(id); return c && !c.hidden; }));
    const read = total ? total - miss.size : (d.cards || []).length;
    return { total, read: Math.max(0, read), unread: miss.size };
  }

  function renderPartial() {
    const { total, read, unread } = counts();
    if (!V.cards || !total || activeJob() || read === 0 || unread === 0) { partHost.replaceChildren(); return; }
    const pct = Math.round(read / total * 100);
    partHost.replaceChildren(h('div', { class: 'runbar is-paused', role: 'status' },
      h('span', { class: 'runbar__text' }, '已读 ' + read + ' / ' + total + ' 章'),
      h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': '通读进度' },
        h('div', { class: 'progress__bar', style: 'width:' + pct + '%' })),
      h('span', { class: 'runbar__note' }, '后面 ' + unread + ' 章读完，人物和大纲会接着补全'),
      h('button', { class: 'btn btn--ai sm', type: 'button', onClick: readMore }, iconNode('spark'), '接着读完')));
  }

  function updateHead() {
    head.hidden = !jobHost.firstChild && !partHost.firstChild;
    tabsRow.style.paddingTop = head.hidden ? '8px' : '0';
  }

  function isEmptyMode() {
    if (!sync || !sync.doc || !V.cards) return false;
    return counts().read === 0 && !activeJob() && !bibleHasContent(sync.doc) && !(V.cards.failed || []).length;
  }

  function renderEmpty() {
    const { total } = counts();
    emptyBox.replaceChildren(h('div', { class: 'empty', style: 'min-height:50vh' },
      iconNode('book', 'ic--lg'),
      h('div', { class: 'empty__title' }, '这本书还没开始读'),
      h('div', { class: 'empty__text' }, 'AI 先把小说通读一遍' + (total ? '（共 ' + total + ' 章）' : '') + '，这里才会有人物、大纲、设定和每一章的章节卡。读的时候你可以随时来看、来改。'),
      h('button', { class: 'btn zhu lg', type: 'button', onClick: readMore }, '开始通读')));
  }

  // ───────── 保存状态 ─────────
  function setSaveState(s, info) {
    saveState.className = 'save-state' + (s === 'saving' ? ' is-saving' : s === 'error' ? ' is-error' : s === 'dirty' ? ' is-dirty' : '');
    saveState.textContent = (info && info.text) || '';
    saveState.title = s === 'error' ? '点一下再存一次' : '';
    saveState.tabIndex = s === 'error' ? 0 : -1;
  }
  saveState.addEventListener('click', () => { if (sync && sync.state === 'error') sync.flush(); });
  saveState.addEventListener('keydown', (e) => { if (e.key === 'Enter' && sync && sync.state === 'error') sync.flush(); });

  let conflictBox = null;
  function onConflict(info) {
    if (conflictBox) return;
    const choose = (fn) => { conflictBox.close(); conflictBox = null; fn(); };
    conflictBox = modal({
      title: '档案在别处也改过了',
      closable: false,
      body: h('div', { class: 'stack' },
        h('p', null, '你改的地方，刚好 AI（或另一个窗口）也改了，合不到一起。'),
        h('p', { class: 'muted' }, '选「用我这边的」会把你现在看到的存上；选「用那边的」会换成那边的版本，你刚才的改动就不要了。')),
      foot: [h('button', { class: 'btn', type: 'button', onClick: () => choose(() => info.useTheirs()) }, '用那边的'),
        h('button', { class: 'btn zhu', type: 'button', onClick: () => choose(() => info.useMine()) }, '用我这边的')],
    });
  }

  // ───────── 画 ─────────
  function render(reason = 'local') {
    if (!alive) return;
    if (!sync || !sync.doc) return;
    if (panesWrap.firstChild && !panesWrap.contains(paneEls.outline)) panesWrap.replaceChildren(emptyBox, ...TAB_IDS.map((id) => paneEls[id]));

    const empty = isEmptyMode();
    emptyBox.hidden = !empty;
    tabsRow.hidden = empty;
    if (empty) renderEmpty();
    for (const id of TAB_IDS) paneEls[id].hidden = empty || id !== tab;

    // 页签上的数字、右边的工具
    tabsCtl.setCount('people', sync.doc.characters ? sync.doc.characters.length : 0);
    tabsCtl.setCount('lore', sync.doc.lore ? sync.doc.lore.length : 0);
    tabsCtl.setCount('cards', V.cards ? counts().read : null);
    const tools = panes[tab].tools();
    if (toolsBox.childElementCount !== tools.length || tools.some((t, i) => toolsBox.children[i] !== t)) toolsBox.replaceChildren(...tools);
    const has = bibleHasContent(sync.doc);
    goPlanBtn.disabled = !has;
    goPlanWrap.title = has ? '' : (V.isReading() ? 'AI 正在读，档案整理出来以后就能分集了' : '档案还是空的：先通读几章，有了人物和大纲再分集');
    goPlanBtn.setAttribute('aria-label', has ? '去分集' : '去分集（' + goPlanWrap.title + '）');

    renderPartial();
    updateHead();

    if (empty) return;
    // 只画眼前这个页签；别的记下「要重画」，切过去时再画
    const flashy = reason === 'remote' || reason === 'merged';
    for (const id of TAB_IDS) {
      if (id === tab) {
        if (reason === 'cards' && id !== 'cards' && !dirty.has(id)) continue;
        panes[id].render(dirty.has(id) ? (flashy ? reason : 'load') : reason);
        dirty.delete(id);
      } else if (reason !== 'cards' || id === 'cards') {
        dirty.add(id);
      }
    }
  }

  function showTab(id) {
    if (!TAB_IDS.includes(id) || id === tab) { tabsCtl.set(tab); return; }
    scrollMem.set(pid + ':' + tab, body.scrollTop);
    closePop();
    tab = id;
    prefs.set('bible:tab:' + pid, id);
    tabsCtl.set(id);
    dirty.add(id);
    render('local');
    body.scrollTop = scrollMem.get(pid + ':' + id) || 0;
  }

  // ───────── 档案：SyncDoc ─────────
  sync = createSyncDoc({
    load: () => api.get(base + '/bible', null, { quiet: true }),
    // 「放回去」的是旧的那份时带 ?keepBefore=1：换下来的那份进回收站（规格 20.4 第 1 条）
    save: (doc, o) => api.put(base + '/bible' + (o && o.keepBefore ? '?keepBefore=1' : ''), doc, { quiet: true }),
    merge: mergeBible,
    onState: (s, info) => {
      if (!alive) return;
      setSaveState(s, info);
      if (s === 'conflict') onConflict(info);
    },
    onChange: (doc, { reason }) => {
      if (!alive) return;
      if (reason === 'load' || reason === 'replaced') for (const id of TAB_IDS) dirty.add(id);
      render(reason);
    },
  });

  // 存之前先把打字框里的字收进档案：靠 sync.beforeFlush（inlineText 里登记）

  // 服务端事件：只把「档案」的 changed 交给 SyncDoc；章节卡合并成 1 秒一次重拉
  unsubs.push(bus.on('changed', (e) => {
    if (!e || (e.pid && e.pid !== pid)) return;
    if (e.what === 'bible') sync.remote(e);
    else if (e.what === 'cards') scheduleCards();
    else if (e.what === 'chapters') loadChapters(true);
  }));
  unsubs.push(bus.on('reconnected', () => { sync.remote({}); scheduleCards(); }));
  unsubs.push(store.sub('jobs', () => render('jobs')));

  const jobbar = mountJobBar(jobHost, ctx, {
    types: ['read', 'bible'],
    onChange: () => { updateHead(); },
    onDone: () => {
      // 做完了：章节卡（补读名单）和档案都再拉一次，保险
      later(() => { loadCards(true); sync.remote({}); }, 300);
    },
  });
  const mo = new MutationObserver(() => updateHead());
  mo.observe(jobHost, { childList: true });
  store.load(pid, 'jobs', { quiet: true }).catch(() => {});

  // 第一次加载
  try {
    await Promise.all([sync.ready, loadChapters(false), loadCards(false)]);
  } catch (err) {
    if (alive) {
      panesWrap.replaceChildren(h('div', { class: 'empty' },
        h('div', { class: 'empty__title' }, '故事档案没拉出来'),
        h('div', { class: 'empty__text' }, (err && err.message) || '本机服务没回话。'),
        h('button', { class: 'btn', type: 'button', onClick: () => location.reload() }, '刷新再试')));
    }
  }
  if (alive && sync.doc) {
    for (const id of TAB_IDS) dirty.add(id);
    render('load');
    body.scrollTop = scrollMem.get(pid + ':' + tab) || 0;
  }

  return {
    update(params) {
      const id = params && params.tab;
      if (TAB_IDS.includes(id)) showTab(id);
      else { history.replaceState(null, '', '#/p/' + encodeURIComponent(pid) + '/bible/' + tab); tabsCtl.set(tab); }
    },
    async unmount() {
      // 打字框里还没收进档案的字先收进去（规格 17.8 第 5 条），再收别的
      try { if (V.editing && V.editing.commit) V.editing.commit(); if (V.editing && V.editing.close) V.editing.close(); } catch (err) { console.error(err); }
      scrollMem.set(pid + ':' + tab, body.scrollTop);
      alive = false;
      closePop();
      unsubs.forEach((u) => u());
      jobbar.unmount();
      mo.disconnect();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      if (conflictBox) { conflictBox.close(); conflictBox = null; }
      await sync.dispose();   // 先把没存的存上
    },
  };
}

export default { mount };

// views/script.js · 分集剧本（主工作台）：集数条、稿纸、建议卡、AI 正在写、纯文本、底下的浮条、右边抽屉的外壳。
// 规格第 8 节「分集剧本」+ 11.1 / 11.2 / 15；样子照 设计/03_分集剧本_卡片版.md（卡片版）。
//
// 整页：div.g-sp > [ nav.ep-strip , div.sp-body > [ section.sp-main > [ header.sc-head , div.sc-scroll , div.sp-dock , div.scr-pager ] , aside.sp-side.col--right ] ]
// 页头 .sc-head（集名、色带、接讲钩）不滚，只有 .sc-scroll 滚；有稿子、分条时一屏最多三张卡片，一下翻一屏（script/screens.js 接公用/分屏.js）。
// 右边抽屉每次进这一页都收着；开着时 div.g-sp 上有 has-side。专注模式是 div.g-sp.is-focus。
//
// 这个文件是「总调度」V：读数据、接 SyncDoc、撤销栈、盯任务和服务端事件、全局快捷键。
// 画稿纸在 script/paper.js；键盘 script/keys.js；建议卡 script/sugg.js；AI 正在写 script/stream.js；
// 纯文本 script/plain.js；浮条和插字条 script/toolbar.js；集数条 script/eplist.js；选中浮条 script/selbar.js；
// 拖动 script/dnd.js；给右栏的接口 script/wb.js（右栏本身是 script/side.js）；分屏 script/screens.js。

import { h, iconNode, isEditable, debounce, setBusy } from '../core/dom.js';
import { api } from '../core/api.js';
import { startJob } from '../core/ai.js';
import { bus } from '../core/events.js';
import { store, prefs } from '../core/store.js';
import { toast, modal, menu, confirmDialog, ask, hasModal } from '../core/ui.js';
import { createSyncDoc, mergeScript } from '../core/syncdoc.js';
import { createHistory } from '../core/undo.js';
import { withDefaults } from '../core/scriptfmt.js';
import { openWriteDialog, askInstruction } from './parts/ai-dialogs.js';
import { openSourceDrawer } from './parts/source-drawer.js';
import * as M from './script/model.js';
import { createPaper } from './script/paper.js';
import { createToolbar, createKit } from './script/toolbar.js';
import { createEpList } from './script/eplist.js';
import { createSelBar } from './script/selbar.js';
import { createPlain, PLAIN_LOST } from './script/plain.js';
import { createWb } from './script/wb.js';
import { attachDnd } from './script/dnd.js';
import { createScriptScreens } from './script/screens.js';

export const REWRITE_PRESETS = ['更口语', '更短', '更有冲突', '加动作画面', '对照原著补细节'];
const FS = { 小: '14px', 中: '15px', 大: '17px' };

export async function mount(el, ctx) {
  const V = createController(el, ctx);
  await V.start(ctx.params && ctx.params.eid);
  return { unmount: () => V.unmount(), update: (params) => V.update(params) };
}

function createController(host, ctx) {
  const pid = ctx.pid;
  const offs = [];              // 整个视图的订阅
  let epOffs = [];              // 这一集的订阅
  let alive = true;
  let lastPartAll = false;      // 最近一次这一集的 changed 是不是动了正文
  let openSeq = 0;
  let finishing = false;

  const V = {
    ctx, pid, eid: null,
    plan: null, chapters: null, bible: null,
    chapterNoMap: new Map(), noToIdMap: new Map(),
    summaries: new Map(),       // 现在大纲里的集写了的：episodeId → 摘要
    orphans: [],                // 不在现在大纲里的旧稿（GET scripts 里 orphan: true），不算进现在的集
    sync: null,
    view: 'loading',            // loading | noplan | unwritten | doc | error
    loadError: null,
    mode: 'beats',              // beats | plain
    hist: createHistory({ limit: 200 }),
    writing: null,              // { jobId, text, rewrite, error, paused, epNo }
    queuedWrite: null,          // 排着队要写这一集的 write 任务
    pending: new Map(),         // AI 正在改的条：jobId → { jobId, beatId, label, text, state, error, params }
    focusBeatId: null,
    lastCaret: null,            // { beatId, start, end }（离开打字框时记下）
    tabState: null,
    prevCache: new Map(),
    sideCounts: {},
    sideMounted: false,
    rightOpen: false,
    focusMode: false,
    conflictOpen: false,
    ui: {},

    get doc() { return V.sync ? V.sync.doc : null; },
    get ep() { return V.episodeById(V.eid); },
    get epIndex() { return ((V.plan && V.plan.episodes) || []).findIndex((e) => e.id === V.eid); },
    get settings() { return withDefaults((store.get('project') || ctx.project || {}).settings); },
    get writingThis() { return !!(V.writing && !V.writing.error); },
    get readOnly() { return !V.doc || V.doc.status === 'final' || V.writingThis; },
    get url() { return '/api/projects/' + encodeURIComponent(pid) + '/scripts/' + encodeURIComponent(V.eid); },
  };

  // 现在的 AI 引擎（GET /api/settings 的 engine：mock 演示 / claude）
  V.engine = () => (store.get('settings') || {}).engine || null;
  V.episodeById = (id) => ((V.plan && V.plan.episodes) || []).find((e) => e.id === id) || null;
  V.epNo = (ep) => (ep ? ep.no || (((V.plan && V.plan.episodes) || []).indexOf(ep) + 1) : '?');
  V.chapterNo = (cid) => (cid && V.chapterNoMap.has(cid) ? V.chapterNoMap.get(cid) : null);
  V.beatNo = (bid) => { const hit = V.doc && M.findBeat(V.doc, bid); return hit ? hit.no : null; };
  V.names = () => M.nameOrder(V.doc, V.ep);

  // ───────── 外壳 ─────────
  const wb = createWb(V);
  V.wb = wb;
  V.emit = wb._emit;
  const toolbar = createToolbar(V);
  const paper = createPaper(V);
  const eplist = createEpList(V);
  const plain = createPlain(V);
  V.toolbar = toolbar; V.paper = paper; V.eplist = eplist; V.plain = plain;
  const selbar = createSelBar(V);
  V.selbar = selbar;

  // 纯文本模式：存之前先把框里的字收回稿子（规格 17.8 第 5 条）。
  // 登记在 sync.beforeFlush 上：SyncDoc 在 Ctrl+S、刷新、关页面、切到后台、换页、发任务前的 flush 都先跑它。
  const collectPlain = () => { if (V.mode === 'plain') plain.apply(); };
  let offBeforeFlush = null;

  // 整页：集数条在上；下面中间一栏（页头不滚 + 稿纸 + 浮在底边的浮条、右下角的页码），右边抽屉平时收着
  const main = h('section', { class: 'sp-main', 'aria-label': '剧本稿纸' }, paper.head, paper.el, toolbar.el);
  const sideTabs = h('div', { class: 'g-tabs', role: 'tablist' });
  const sideBody = h('div', { class: 'col__scroll' });
  const right = h('aside', { class: 'sp-side col--right', 'aria-label': '右栏' }, sideTabs, sideBody);
  const sp = h('div', { class: 'g-sp' }, eplist.el, h('div', { class: 'sp-body' }, main, right));
  V.ui = { root: sp, main, right, sideTabs, sideBody };
  host.replaceChildren(sp);
  // 插字条：只在正在改的那张卡片里出现（paper.js 进打字框时放进去、出来时拿走）
  V.kit = createKit(V);
  toolbar.watch(main);
  // 分屏：一屏最多三张卡片、一下翻一屏，页码挂在中间一栏右下角（只在有稿子、分条时开）
  V.screens = createScriptScreens(V, { scroller: paper.el, host: main, dock: toolbar.el });
  const dnd = attachDnd(V, paper.el);

  // 字号：设在页面根上（--script-fs），入口在浮条「⋯」里
  V.fontSize = prefs.get('script:fs', '中');
  if (!FS[V.fontSize]) V.fontSize = '中';
  V.setFontSize = (k) => {
    if (!FS[k]) return;
    V.fontSize = k;
    prefs.set('script:fs', k);
    sp.style.setProperty('--script-fs', FS[k]);
    toolbar.update();
  };
  sp.style.setProperty('--script-fs', FS[V.fontSize]);

  // 右边抽屉：每次进这一页都收着（不记上次）；这一页里换集保持当时的开合。窗口窄时盖在中间一栏上面（CSS 管）
  V.rightOpen = false;
  V.applyRight = () => {
    sp.classList.toggle('has-side', !!V.rightOpen);
    toolbar.update();
  };
  V.toggleRight = (force) => {
    // 专注模式藏着抽屉：要打开就先退出专注模式（不然按钮按下了、抽屉却看不见）
    const open = force == null ? (V.focusMode || !V.rightOpen) : !!force;
    if (open && V.focusMode) V.setFocus(false);
    if (open === V.rightOpen) return;
    V.rightOpen = open;
    V.applyRight();
    if (open) {
      // 刚打开：让正在显示的那个面板按现在的稿子刷一下（收着时它们不算）
      mountSideOnce().then(() => { if (sideInst && sideInst.switchTo && V.rightOpen) sideInst.switchTo(sideInst.current()); });
    } else if (right.contains(document.activeElement)) {
      // 焦点在抽屉里时收起：交回给浮条上的「对照原著」，不丢到页面最上面
      const b = toolbar.el.querySelector('[data-act=source]');
      if (b && !b.closest('[hidden]')) b.focus({ preventScroll: true });
    }
  };
  // 打开抽屉并切到某个页签（浮条的「对照原著」和「⋯」里那几项）
  V.openSide = async (tab) => {
    if (V.focusMode) V.setFocus(false);
    if (!V.rightOpen) { V.rightOpen = true; V.applyRight(); }
    await mountSideOnce();
    if (!alive || !V.rightOpen) return;
    if (sideInst && sideInst.switchTo) sideInst.switchTo(tab);
  };
  // 「对照原著」：收着 → 打开到原著；开着但在别的页签 → 切到原著；开着且就在原著 → 收起
  V.toggleSource = () => {
    if (V.rightOpen && !V.focusMode && (!sideInst || !sideInst.current || sideInst.current() === 'source')) { V.toggleRight(false); return; }
    V.openSide('source');
  };
  // 抽屉里页签那一行的「x」（side.js 发一个冒泡的 side-close 事件）
  right.addEventListener('side-close', () => V.toggleRight(false));
  const onResize = debounce(() => { selbar.hide(); }, 120);
  window.addEventListener('resize', onResize);
  offs.push(() => window.removeEventListener('resize', onResize));

  // 专注模式：藏起集数条和抽屉（顶栏由 #app.is-focus 藏），浮条留着
  V.setFocus = (on) => {
    V.focusMode = !!on;
    sp.classList.toggle('is-focus', V.focusMode);
    const app = document.getElementById('app');
    if (app) app.classList.toggle('is-focus', V.focusMode);
    if (V.focusMode) eplist.closePop();
    toolbar.update();
  };

  // ───────── 右栏外壳 + side.js ─────────
  const TABS = [{ id: 'source', label: '原著' }, { id: 'bible', label: '档案' }, { id: 'ai', label: 'AI' }, { id: 'check', label: '检查' }, { id: 'history', label: '历史' }];
  let sideInst = null;
  let sidePromise = null;
  const closeSideBtn = () => h('button', { class: 'btn ghost btn--icon sm sp-side__close', type: 'button', title: '收起 Ctrl+\\', 'aria-label': '收起右栏', onClick: () => V.toggleRight(false) }, iconNode('x'));
  function sideShell() {
    const t = h('div', { class: 'g-tabs', role: 'tablist' }, TABS.map((x, i) => h('button', { class: ['g-tab', i === 0 && 'is-on'], type: 'button', role: 'tab', 'aria-selected': i === 0 ? 'true' : 'false', tabindex: i === 0 ? '0' : '-1' }, x.label)), closeSideBtn());
    V.ui.sideTabs.replaceWith(t);
    V.ui.sideTabs = t;
    sideBody.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'empty__text' }, '这一栏马上就好。')));
  }
  // 只挂一次；挂好（或挂不上）以后 resolve
  function mountSideOnce() {
    if (!sidePromise) sidePromise = mountSide();
    return sidePromise;
  }
  async function mountSide() {
    if (!alive) return;
    let mod = null;
    try { mod = await import('./script/side.js'); } catch { mod = null; }
    if (!alive) return;
    if (mod && typeof mod.mountSide === 'function') {
      try {
        // 右栏自己管页签和内容：把整个 aside 交给它
        right.replaceChildren();
        sideInst = await mod.mountSide(right, wb);
        V.sideMounted = true;
        return;
      } catch (err) {
        console.error('右栏出错', err);
        right.replaceChildren(V.ui.sideTabs, sideBody);
      }
    }
    sideShell();
  }

  // ───────── 数据 ─────────
  async function loadBase() {
    const [plan, chs] = await Promise.all([
      store.load(pid, 'plan', { quiet: true }),
      store.load(pid, 'chapters', { quiet: true }).catch(() => null),
      store.load(pid, 'project', { quiet: true }).catch(() => null),
    ]);
    V.plan = plan || { episodes: [] };
    setChapters(chs);
    store.load(pid, 'scripts', { quiet: true }).then(setSummaries).catch(() => {});
    store.load(pid, 'jobs', { quiet: true }).then(() => V.refreshJobs()).catch(() => {});
    store.load(pid, 'bible', { quiet: true }).then((b) => { V.bible = b; V.emit('script'); }).catch(() => {});
  }
  function setChapters(chs) {
    V.chapters = chs;
    V.chapterNoMap = new Map();
    V.noToIdMap = new Map();
    for (const c of (chs && chs.chapters) || []) {
      if (c.no != null) { V.chapterNoMap.set(c.id, c.no); V.noToIdMap.set(c.no, c.id); }
    }
  }
  function setSummaries(list) {
    const { current, orphans } = M.splitOrphans(list);
    V.summaries = new Map(current.map((s) => [s.episodeId, s]));
    V.orphans = orphans;
    eplist.render();
  }

  offs.push(store.sub('plan', (val, info) => {
    if (info.stale) { store.load(pid, 'plan', { force: true, quiet: true }).catch(() => {}); return; }
    if (!val) return;
    V.plan = val;
    eplist.render();
    reloadSummaries();   // 大纲删掉的集，旧稿要算进「不在大纲里的旧稿」（V.orphans）
    paper.renderHeader();
    toolbar.update();
    V.emit('episode');
  }));
  offs.push(store.sub('scripts', (val, info) => {
    if (info.stale) { reloadSummaries(); return; }
    setSummaries(val);
  }));
  const reloadSummaries = debounce(() => { store.load(pid, 'scripts', { force: true, quiet: true }).catch(() => {}); }, 400);
  offs.push(store.sub('chapters', (val, info) => {
    if (info.stale) { store.load(pid, 'chapters', { force: true, quiet: true }).catch(() => {}); return; }
    setChapters(val);
    paper.render();
  }));
  offs.push(store.sub('bible', (val, info) => {
    if (info.stale) { store.load(pid, 'bible', { force: true, quiet: true }).catch(() => {}); return; }
    V.bible = val;
    V.emit('script');
  }));
  offs.push(store.sub('project', (val, info) => {
    if (info.stale || !val) return;
    paper.render();
    toolbar.update();
  }));
  offs.push(store.sub('jobs', () => V.refreshJobs()));
  // 换了引擎：「示意稿」的条和小字跟着变
  offs.push(store.sub('settings', () => { paper.renderBanner(); eplist.render(); }));

  // ───────── 打开一集 ─────────
  V.start = async (eid) => {
    sideShell();
    V.applyRight();
    // 抽屉收着也先挂上（面板收着时不算）：「⋯」里页签上的数字、「看原著」定位都靠它
    mountSideOnce();
    paper.render();
    try {
      await loadBase();
    } catch (err) {
      V.view = 'error';
      V.loadError = (err && err.message) || '分集大纲没拉出来';
      paper.render();
      return;
    }
    if (!alive) return;
    const eps = V.plan.episodes || [];
    if (!eps.length) { V.view = 'noplan'; eplist.render(); paper.render(); toolbar.update(); return; }
    let target = eid && V.episodeById(eid) ? eid : null;
    if (!target) {
      const last = prefs.get('script:last:' + pid, null);
      target = last && V.episodeById(last) ? last : null;
    }
    if (!target) {
      const sums = await store.load(pid, 'scripts', { quiet: true }).catch(() => []);
      const written = new Set(M.splitOrphans(sums).current.map((s) => s.episodeId));
      target = (eps.find((e) => written.has(e.id) && (sums.find((s) => s.episodeId === e.id) || {}).status !== 'final') || eps.find((e) => written.has(e.id)) || eps[0]).id;
    }
    if (eid !== target) history.replaceState(null, '', '#/p/' + encodeURIComponent(pid) + '/script/' + encodeURIComponent(target));
    await V.openEpisode(target);
  };

  V.update = async (params) => {
    const eid = params && params.eid;
    if (!eid || eid === V.eid) return;
    if (!V.plan) return;
    if (!V.episodeById(eid)) { toast('没找到这一集，可能已经从大纲里删掉了。'); return; }
    await V.openEpisode(eid);
  };

  V.goEpisode = (eid) => {
    if (eid === V.eid) return;
    ctx.navigate('#/p/' + encodeURIComponent(pid) + '/script/' + encodeURIComponent(eid));
  };

  V.openEpisode = async (eid) => {
    const seq = ++openSeq;
    await closeEpisode();
    if (seq !== openSeq || !alive) return;
    V.eid = eid;
    prefs.set('script:last:' + pid, eid);
    V.view = 'loading';
    V.mode = 'beats';
    V.hist.clear();
    V.writing = null;
    V.queuedWrite = null;
    V.pending = new Map();
    V.focusBeatId = null;
    V.lastCaret = null;
    lastPartAll = false;
    finishing = false;
    eplist.render();
    paper.render();
    toolbar.update();

    epOffs.push(bus.on('changed', onChanged), bus.on('delta', onDelta), bus.on('job', onJob), bus.on('reconnected', () => { if (V.sync) V.sync.remote({}); else checkWritten(); }));

    let first = null;
    try {
      // 先看列表里有没有这一集：没写过的集不去拉（免得每次打开都有一个 404 的请求）
      if (!(await hasScript(eid))) throw Object.assign(new Error('还没写'), { status: 404 });
      first = await api.get(V.url, null, { quiet: true });
    } catch (err) {
      if (seq !== openSeq) return;
      if (err.status === 404) {
        V.view = 'unwritten';
      } else {
        V.view = 'error';
        V.loadError = err.message || '这一集没拉出来';
      }
    }
    if (seq !== openSeq || !alive) return;
    if (first) startSync(first);
    V.refreshJobs();
    paper.render();
    toolbar.update();
    eplist.render();
    V.emit('episode');
  };

  async function closeEpisode() {
    for (const f of epOffs) f();
    epOffs = [];
    selbar.hide();
    paper.exitEdit({ silent: true });
    if (V.mode === 'plain') plain.leave({ silent: true });
    const s = V.sync;
    V.sync = null;
    const offBf = offBeforeFlush;
    offBeforeFlush = null;
    if (s) {
      if (s.conflict) await saveConflictLoser(s.conflict.mine, s);
      try { await s.dispose(); } catch { /* 后台会接着存 */ }
    }
    if (offBf) offBf();
  }

  function startSync(first) {
    let firstDoc = first;
    const url = V.url;
    const sync = createSyncDoc({
      load: async () => {
        if (firstDoc) { const d = firstDoc; firstDoc = null; return d; }
        return api.get(url, null, { quiet: true });
      },
      // 「放回去」的是旧的那份时带 ?keepBefore=1：换下来的那版存进历史（规格 20.4 第 1 条）
      save: (doc, o) => api.put(url + (o && o.keepBefore ? '?keepBefore=1' : ''), doc, { quiet: true }),
      merge: mergeScript,
      onState: (state, info) => { if (V.sync === sync) onSyncState(state, info); },
      onChange: (doc, { reason }) => { if (V.sync === sync) onSyncChange(reason); },
    });
    V.sync = sync;
    if (typeof sync.beforeFlush === 'function') {
      // 只认这一份：换集后旧的那份不再往新稿子里收字
      offBeforeFlush = sync.beforeFlush(() => { if (V.sync === sync) collectPlain(); }) || null;
    }
    V.view = 'doc';
    return sync.ready;
  }

  function onSyncState(state, info) {
    toolbar.setSave(state, info && info.text);
    if (state === 'conflict') showConflict(info);
  }

  function onSyncChange(reason) {
    if (reason === 'load') {
      V.hist.clear();
      V.hist.push(M.snapshot(V.doc), '打开');
      paper.render();
      toolbar.update();
      V.emit('script');
      V.emit('sugg');
      return;
    }
    if (reason === 'replaced' || lastPartAll) {
      // 正文被别处整份换了（AI 重写、恢复历史、选了那边的）：撤销栈从这里重新开始
      if (reason === 'replaced') paper.exitEdit({ silent: true });
      V.hist.clear();
      V.hist.push(M.snapshot(V.doc), '换稿');
    }
    lastPartAll = false;
    // 建议已经到了的「AI 正在想」卡拿掉
    const arrived = [];
    for (const [jid, p] of V.pending) if ((V.doc.suggestions || []).some((g) => g.jobId === jid)) { V.pending.delete(jid); arrived.push(p.beatId); }
    if (V.mode === 'plain') plain.onRemote(reason);
    else {
      paper.render();
      // AI 改完了：那一条（带着建议卡变高了）翻到眼前；正在别的条里打字就不抢
      const bid = arrived.filter((id) => M.findBeat(V.doc, id)).pop();
      if (bid && !paper.editing) paper.scrollToBeat(bid, { flash: false, nearest: true });
    }
    toolbar.update();
    eplist.render();
    V.emit('script');
    V.emit('sugg');
    if (V.writing && (reason === 'remote' || reason === 'replaced')) maybeFinishWriting();
  }

  // ───────── 冲突 ─────────
  async function saveConflictLoser(script, sync) {
    try {
      await api.post(V.url + '/history', { label: '冲突时没选的那版', script }, { quiet: true });
      return true;
    } catch (err) {
      console.error('没选的那版没存进历史', err);
      return false;
    }
  }

  function showConflict(info) {
    if (V.conflictOpen) return;
    V.conflictOpen = true;
    selbar.hide();
    const err = h('div', { class: 'note note--danger', role: 'alert', hidden: true });
    let busy = false;
    const pick = async (useMine) => {
      if (busy) return;
      busy = true;
      err.hidden = true;
      setBusy(btnTheirs, !useMine);
      setBusy(btnMine, useMine);
      // 两种选择都先把没选的那版存进历史（规格 15 节第 2 条）
      const loser = useMine ? info.theirs : info.mine;
      const ok = await saveConflictLoser(loser);
      setBusy(btnTheirs, false); setBusy(btnMine, false);
      if (!ok) {
        busy = false;
        err.textContent = '没选的那一版没能存进历史，先别选，过一会儿再点一次；也可以先把要留的字复制出来。';
        err.hidden = false;
        return;
      }
      V.conflictOpen = false;
      m.close();
      if (useMine) { await info.useMine(); toast('留下了你这边的稿子。那边那版存进了「历史」。'); }
      else { await info.useTheirs(); toast('换成了那边的稿子。你这边那版存进了「历史」，随时找得回来。'); }
    };
    const btnTheirs = h('button', { class: 'btn', type: 'button', onClick: () => pick(false) }, '用那边的');
    const btnMine = h('button', { class: 'btn zhu', type: 'button', onClick: () => pick(true) }, '用我这边的');
    const m = modal({
      title: '这份稿子在别处改过了',
      body: h('div', { class: 'stack' },
        h('p', { class: 'muted' }, '你这边有还没存上的改动，同时别处也改了这一集的正文（可能是另一个窗口，或者 AI 重写了这一集）。'),
        h('p', { class: 'muted' }, '两份只能留一份。没留的那份会自动存进右栏的「历史」，随时找得回来。'),
        err),
      foot: [btnTheirs, btnMine],
      closable: false,
      initialFocus: btnMine,
    });
  }

  // ───────── 改稿：撤销栈 ─────────
  // 回 true = 这一下记了新的一步（正文变了）；别的情况回 false
  V.commitStep = (label = '改字') => {
    if (!V.doc) return false;
    const cur = V.hist.current();
    if (!cur) { V.hist.push(M.snapshot(V.doc), '打开'); return false; }
    const kind = M.stepKind(V.doc, cur);
    // 记了新的一步就刷一下浮条：改完一条收起打字框（paper.exitEdit）之后没有别的事来刷它，
    // 「撤销」会一直灰着、点不了（要等下一次存盘或别的改动才亮）
    if (kind === 'push') { V.hist.push(M.snapshot(V.doc), label); toolbar.update(); return true; }
    // V3b 联调修：正文没变、但建议/批注在这一步之后变了（AI 后来加的）→ 把「现在这一步」换成最新的样子，
    // 不然撤销「全部照改」时，AI 后加的那几条建议回不到「开着」（applySnapshot 会把快照里没有的建议原样留在已照改）。
    // 就地换（replace），不能「退一步再 push」：那样会把能重做的那几步一起扔掉，撤销完再点重做就没东西了。
    if (kind === 'refresh') V.hist.replace(M.snapshot(V.doc));
    return false;
  };

  const emitScriptSoon = () => V.emit('script');
  V.afterChange = ({ render = true } = {}) => {
    if (!V.sync) return;
    V.sync.touch();
    if (render) paper.render();
    toolbar.update();
    eplist.render();
    emitScriptSoon();
    V.emit('sugg');
  };

  // fn(doc) 做一次结构改动；返回 false/null = 没改
  V.mutate = (label, fn, { render = true } = {}) => {
    if (!V.doc || V.readOnly) {
      if (V.doc && V.doc.status === 'final') toast('这一集已经定稿。要改的话先点「取消定稿」。');
      return null;
    }
    // 在纯文本里：先悄悄收回分条（框里改的字算一步）。这之后不管 fn 改没改、调的人要不要重画，
    // 稿纸都得画回分条 —— 不然模式已经是分条了，屏幕上还留着那个打字框，再打的字就丢了。
    const left = V.mode === 'plain' ? plain.leave({ silent: true }) : null;
    paper.syncEditText();
    V.commitStep();
    const r = fn(V.doc);
    if (left && left.lost) toast(PLAIN_LOST, { ms: 4000 });
    if (r === false || r == null) { if (left) redrawAfterPlain(true); return null; }
    V.hist.push(M.snapshot(V.doc), label);
    V.afterChange({ render: render || !!left });
    return r;
  };

  // 纯文本里按了撤销 / 重做：先悄悄收回分条（silent：不重画）。要是后面发现没有可撤销 / 重做的，
  // 得把页面补画一遍 —— 不然模式已经是分条了，屏幕上却还留着纯文本那个框，再打的字就丢了。
  const redrawAfterPlain = (wasPlain) => { if (wasPlain) { paper.render(); V.emit('sugg'); } toolbar.update(); };
  V.undo = () => {
    if (!V.doc || V.readOnly) return;
    const wasPlain = V.mode === 'plain';
    if (wasPlain) {
      const typed = plain.typed;
      const r = plain.leave({ silent: true });
      // 框里打的字没有记成一步（一场也没认出来，或者只多了空行空格、正文没变）：
      // 这一下「撤销」到此为止，回到分条就行，不再往回多撤一步
      if (typed && !r.stepped) { redrawAfterPlain(true); if (r.lost) toast(PLAIN_LOST, { ms: 4000 }); return; }
    }
    paper.exitEdit({ silent: true });
    V.commitStep();
    const label = V.hist.undoLabel();
    const st = V.hist.undo();
    if (!st) { redrawAfterPlain(wasPlain); toast('没有能撤销的了。'); return; }
    M.applySnapshot(V.doc, st);
    V.afterChange();
    toast('已撤销' + (label ? '：' + label : ''), { ms: 1800 });
  };
  V.redo = () => {
    if (!V.doc || V.readOnly) return;
    const wasPlain = V.mode === 'plain';
    if (wasPlain) {
      // 框里还没拆回条的字先拆回来，才知道正文到底变没变（只多了空行空格的不算改）
      plain.apply();
      // 纯文本里真改过：一收回分条，这些改动就算新的一步，「重做」那一摞本来就该清空。
      // 所以这时候不折腾，留在纯文本里，只说一声（本来就没有能重做的也一样）。
      if (plain.dirty || !V.hist.canRedo()) { toolbar.update(); toast('没有能重做的了。'); return; }
      plain.leave({ silent: true });
    }
    paper.exitEdit({ silent: true });
    V.commitStep();
    const label = V.hist.redoLabel();
    const st = V.hist.redo();
    if (!st) { redrawAfterPlain(wasPlain); toast('没有能重做的了。'); return; }
    M.applySnapshot(V.doc, st);
    V.afterChange();
    toast('已重做' + (label ? '：' + label : ''), { ms: 1800 });
  };

  // ───────── 条和场的操作 ─────────
  V.addBeatAfter = (beatId, { edit = true, text = '' } = {}) => {
    const b = V.mutate('加一条', (d) => M.addBeatAfter(d, beatId, { text }));
    if (b && edit) paper.enterEdit(b.id, { caret: 'end', scroll: true });
    return b;
  };
  V.addBeatAtSceneStart = (sceneId) => {
    const b = V.mutate('加一条', (d) => M.addBeatAtSceneStart(d, sceneId));
    if (b) paper.enterEdit(b.id, { caret: 'end', scroll: true });
  };
  V.addSceneAfter = (sceneId, { edit = true } = {}) => {
    const r = V.mutate('加一场', (d) => {
      const src = sceneId ? M.findScene(d, sceneId) : null;
      return M.addSceneAfter(d, sceneId, { copyFrom: src && src.scene });
    });
    if (r && r.beat && edit) paper.enterEdit(r.beat.id, { caret: 'end', scroll: true });
    return r;
  };
  V.deleteBeat = (beatId, { quiet = false, focusPrev = false } = {}) => {
    const hit = V.doc && M.findBeat(V.doc, beatId);
    if (!hit) return;
    const prev = M.flatBeats(V.doc)[hit.no - 2];
    paper.exitEdit({ silent: true });
    const info = V.mutate('删第 ' + hit.no + ' 条', (d) => M.deleteBeat(d, beatId));
    if (!info) return;
    if (!quiet) {
      toast('已删除第 ' + info.no + ' 条', { action: { label: '撤销', fn: () => {
        const ok = V.mutate('撤销删除', (d) => (M.restoreBeat(d, M.clone(info)) ? true : null));
        if (ok) paper.scrollToBeat(info.beat.id, { flash: true });
      } } });
    }
    if (focusPrev && prev) paper.enterEdit(prev.beat.id, { caret: 'end' });
  };
  V.deleteScene = (sceneId) => {
    const hit = V.doc && M.findScene(V.doc, sceneId);
    if (!hit) return;
    paper.exitEdit({ silent: true });
    const n = (hit.scene.beats || []).length;
    const info = V.mutate('删场 ' + (hit.si + 1), (d) => M.deleteScene(d, sceneId));
    if (!info) return;
    toast('已删除场 ' + (hit.si + 1) + (n ? '（' + n + ' 条）' : ''), { action: { label: '撤销', fn: () => { V.mutate('撤销删除', (d) => (M.restoreScene(d, M.clone(info)) ? true : null)); } } });
  };
  V.moveBeat = (beatId, dir) => {
    const keep = paper.editing && paper.editing.beatId === beatId ? paper.caret() : null;
    const ok = V.mutate(dir < 0 ? '上移' : '下移', (d) => M.moveBeat(d, beatId, dir) || null);
    if (!ok) { toast(dir < 0 ? '已经是第一条了。' : '已经是最后一条了。', { ms: 1500 }); return; }
    if (keep) paper.enterEdit(beatId, { caret: keep.start, end: keep.end });
    else paper.focusBeat(beatId);
    paper.scrollToBeat(beatId, { flash: false, smooth: false, nearest: true });
  };
  V.moveBeatBefore = (beatId, sceneId, beforeId) => {
    const ok = V.mutate('挪位置', (d) => M.moveBeatBefore(d, beatId, sceneId, beforeId) || null);
    if (ok) paper.scrollToBeat(beatId, { flash: true, nearest: true });
  };
  V.moveScene = (sceneId, dir) => {
    const ok = V.mutate(dir < 0 ? '场上移' : '场下移', (d) => M.moveScene(d, sceneId, dir) || null);
    if (!ok) toast(dir < 0 ? '已经是第一场了。' : '已经是最后一场了。', { ms: 1500 });
  };
  V.splitBeat = (beatId) => {
    const hit = V.doc && M.findBeat(V.doc, beatId);
    if (!hit) return;
    let pos = null;
    if (paper.editing && paper.editing.beatId === beatId) pos = paper.caret().start;
    else if (V.lastCaret && V.lastCaret.beatId === beatId) pos = V.lastCaret.start;
    let byMiddle = false;
    if (pos == null || pos <= 0 || pos >= String(hit.beat.text || '').length) { pos = M.middleSplitPos(hit.beat.text); byMiddle = true; }
    if (pos == null || pos < 0) { toast('这一条只有一行，先在要拆开的地方点一下，再选「从光标处拆成两条」。'); return; }
    paper.exitEdit({ silent: true });
    const nb = V.mutate('拆成两条', (d) => M.splitBeat(d, beatId, pos));
    if (!nb) { toast('光标在开头或结尾，拆不出两条。先在要拆开的地方点一下。'); return; }
    if (byMiddle) toast('没找到光标位置，从中间那一行拆开了。不对就按 Ctrl+Z。', { ms: 4000 });
    paper.enterEdit(nb.id, { caret: 'start' });
  };
  V.mergeWithNext = (beatId) => {
    paper.exitEdit({ silent: true });
    const r = V.mutate('和下一条合并', (d) => M.mergeBeatWithNext(d, beatId));
    if (!r) toast('后面没有下一条了。', { ms: 1500 });
    else paper.scrollToBeat(beatId, { flash: true, nearest: true });
  };
  V.mergeScenePrev = (sceneId) => {
    const r = V.mutate('和上一场合并', (d) => M.mergeSceneWithPrev(d, sceneId) || null);
    if (!r) toast('这是第一场，上面没有场可以合并。', { ms: 1800 });
  };
  V.toggleLock = (beatId) => {
    V.mutate('锁定', (d) => { const hit = M.findBeat(d, beatId); if (!hit) return null; hit.beat.locked = !hit.beat.locked; return true; });
    const hit = V.doc && M.findBeat(V.doc, beatId);
    if (hit) toast(hit.beat.locked ? '锁上了：AI 重写、改写都不会动这一条。' : '解锁了。', { ms: 2200 });
  };
  V.setSec = (beatId, sec) => V.mutate('定时长', (d) => { const hit = M.findBeat(d, beatId); return hit && M.setBeatSec(hit.beat, sec) ? true : null; });
  V.setSceneField = (sceneId, key, val, label) => V.mutate(label || '改场景', (d) => {
    const hit = M.findScene(d, sceneId);
    if (!hit || hit.scene[key] === val) return null;
    hit.scene[key] = val;
    return true;
  });

  // ───────── 打字框里的直接改动（不进结构撤销栈，离开打字框时才记一步） ─────────
  V.typeText = (beatId, text) => {
    if (!V.doc || V.readOnly) return;
    const hit = M.findBeat(V.doc, beatId);
    if (!hit || hit.beat.text === text) return;
    const wasAi = hit.beat.origin === 'ai';
    M.setBeatText(hit.beat, text);
    V.sync.touch();
    paper.live(beatId, { originChanged: wasAi });
  };
  V.typeField = (key, val) => {
    if (!V.doc || V.readOnly || V.doc[key] === val) return;
    V.doc[key] = val;
    V.sync.touch();
    if (key === 'title') eplist.render();
    emitScriptSoon();
  };
  V.typeSceneField = (sceneId, key, val) => {
    if (!V.doc || V.readOnly) return;
    const hit = M.findScene(V.doc, sceneId);
    if (!hit || hit.scene[key] === val) return;
    hit.scene[key] = val;
    V.sync.touch();
    emitScriptSoon();
  };

  // ───────── 建议 ─────────
  V.acceptSuggestion = (gid, { toastIt = true } = {}) => {
    const g = V.doc && (V.doc.suggestions || []).find((x) => x.id === gid);
    if (!g) return null;
    const hit = M.findBeat(V.doc, g.beatId);
    paper.exitEdit({ silent: true });
    const info = V.mutate('照改', (d) => M.acceptSuggestion(d, gid));
    if (!info) return null;
    if (toastIt) {
      const what = info.kind === 'add' ? '已加上这一条' : info.kind === 'remove' ? '已删掉第 ' + (hit ? hit.no : '') + ' 条' : '已照改';
      toast(what, { action: { label: '撤回', fn: () => V.mutate('撤回照改', (d) => (M.revertAccept(d, M.clone(info)) ? true : null)) } });
    }
    if (info.kind === 'add' && info.addedId) paper.scrollToBeat(info.addedId, { flash: true, nearest: true });
    else if (info.kind === 'edit') paper.scrollToBeat(info.beatId, { flash: true, nearest: true });
    return info;
  };
  V.rejectSuggestion = (gid) => {
    const g = V.doc && (V.doc.suggestions || []).find((x) => x.id === gid);
    const r = V.mutate('不改', (d) => M.rejectSuggestion(d, gid) || null);
    if (r && g && M.findBeat(V.doc, g.beatId)) paper.scrollToBeat(g.beatId, { flash: false, nearest: true });   // 建议卡收掉、卡片变矮：这一条还在眼前
    return r;
  };
  // 提示条上的「撤回」：只撤它说的那一步。之后在纯文本里又动过字、或者又改了别的，就不出手，说一声
  // （不然撤掉的是后来改的那些，提示条说的那一步还在）
  // 认那一步用它自己的记号，不用名字：连着两次「照批注改」名字一样，点前一张提示条不能撤掉后一步
  const undoThat = () => {
    const id = V.hist.stepId();   // 刚记下的这一步
    return () => {
      if (!wb.undoIf(id)) toast('后面又改过了。要撤回，用下面的「撤销」一步一步退。', { ms: 3500 });
    };
  };
  V.acceptAll = async (jobId) => {
    if (!V.doc || V.readOnly) return 0;
    const n = M.openSuggestionCount(V.doc, jobId);
    if (!n) return 0;
    // 「全部照改」之前自动存一版（规格第 2 节）
    await V.flushAll();
    try { await api.post(V.url + '/history', { label: '全部照改之前' }, { quiet: true }); } catch { /* 存不上也不挡 */ }
    paper.exitEdit({ silent: true });
    const done = V.mutate('全部照改', (d) => M.acceptAll(d, jobId) || null) || 0;
    if (done) toast('已照改 ' + done + ' 条（改之前存了一版）', { action: { label: '撤回', fn: undoThat() } });
    return done;
  };
  V.rejectAll = (jobId) => {
    const done = V.mutate('全部不改', (d) => M.rejectAll(d, jobId) || null) || 0;
    if (done) toast('这 ' + done + ' 条建议都不改了', { action: { label: '撤回', fn: undoThat() } });
    return done;
  };
  V.applyNoteFix = (noteId) => {
    const r = V.mutate('照批注改', (d) => M.applyNoteFix(d, noteId) || null);
    if (r) {
      const n = (V.doc.notes || []).find((x) => x.id === noteId);
      toast('已照批注改', { action: { label: '撤回', fn: undoThat() } });
      if (n) paper.scrollToBeat(n.beatId, { flash: true, nearest: true });
    }
    return !!r;
  };
  V.setNoteState = (noteId, state) => !!V.mutate(state === 'done' ? '看过了' : '不改', (d) => M.setNoteState(d, noteId, state) || null, { render: false });

  // ───────── AI 任务 ─────────
  V.flushAll = async () => {
    paper.syncEditText();
    if (V.mode === 'plain') plain.apply();
    if (V.sync) await V.sync.flush();
  };

  V.startJob = async (type, params) => {
    await V.flushAll();
    return startJob(pid, type, params);
  };

  // 让 AI 改一条（有选中就只改选中的）：preset 给了就直接发，不再问
  V.askRewrite = async (beatId, { selection = null, preset = null } = {}) => {
    const hit = V.doc && M.findBeat(V.doc, beatId);
    if (!hit) return;
    if (V.readOnly) { if (V.doc.status === 'final') toast('这一集已经定稿。要改的话先点「取消定稿」。'); return; }
    if (hit.beat.locked) { toast('这一条锁着，先解锁再让 AI 改。'); return; }
    let instruction = preset;
    if (instruction == null) {
      const sel = selection && selection.end > selection.start ? String(hit.beat.text || '').slice(selection.start, selection.end) : '';
      instruction = await askInstruction(ctx, {
        title: sel ? '让 AI 改选中的这段' : '让 AI 改第 ' + hit.no + ' 条',
        label: sel ? '「' + (sel.length > 24 ? sel.slice(0, 24) + '…' : sel) + '」想怎么改' : '想怎么改',
        presets: REWRITE_PRESETS,
        placeholder: '比如：这句台词再口语一点（可以不填）',
        ok: '让 AI 改',
      });
      if (instruction == null) return;
    }
    const label = REWRITE_PRESETS.includes(instruction) ? instruction : (instruction ? instruction.slice(0, 12) : '改一改');
    await V.rewrite(beatId, { label, instruction, selection });
  };

  V.rewrite = async (beatId, { label, instruction, selection } = {}) => {
    const params = { episodeId: V.eid, beatId, label: label || '改一改', instruction: instruction || '' };
    if (selection && selection.end > selection.start) params.selection = { start: selection.start, end: selection.end };
    let job;
    try { job = await V.startJob('rewrite', params); } catch (err) { toast((err && err.message) || '没发出去，再试一次。', { type: 'error' }); return; }
    if (!job || !job.id) return;
    if (!V.pending.has(job.id)) V.pending.set(job.id, { jobId: job.id, beatId, label: params.label, text: '', state: job.state || 'queued', params });
    paper.renderBeat(beatId);
    if (!paper.editing) paper.scrollToBeat(beatId, { flash: false, nearest: true });   // 「AI 正在想」那张卡出来了，卡片变高：这一条还在眼前
  };

  V.again = (gid) => {
    const g = V.doc && (V.doc.suggestions || []).find((x) => x.id === gid);
    if (!g) return;
    V.mutate('再来一版', (d) => M.rejectSuggestion(d, gid) || null, { render: false });
    V.rewrite(g.beatId, { label: g.label, instruction: g.instruction || g.label });
  };

  V.cancelJob = async (jobId) => {
    try { await api.post('/api/jobs/' + encodeURIComponent(jobId) + '/cancel', {}, { quiet: true }); }
    catch (err) { toast((err && err.message) || '没停下来，再点一次。', { type: 'error' }); }
  };
  V.retryJob = async (jobId) => {
    try { return await api.post('/api/jobs/' + encodeURIComponent(jobId) + '/retry', {}, { quiet: true }); }
    catch (err) { toast((err && err.message) || '没发出去，再试一次。', { type: 'error' }); return null; }
  };
  V.retryPending = async (jobId) => {
    const p = V.pending.get(jobId);
    if (!p) return;
    V.pending.delete(jobId);
    await V.rewrite(p.beatId, { label: p.label, instruction: (p.params && p.params.instruction) || '', selection: p.params && p.params.selection });
  };
  V.dropPending = (jobId) => {
    const p = V.pending.get(jobId);
    V.pending.delete(jobId);
    if (p) paper.renderBeat(p.beatId);
  };

  // 整集再写一版
  V.rewriteEpisode = async () => {
    if (!V.doc) return;
    if (V.doc.status === 'final') { toast('这一集已经定稿。要重写的话先点「取消定稿」。'); return; }
    if (V.writingThis || V.queuedWrite) { toast('AI 已经在写这一集了。'); return; }
    const locked = M.flatBeats(V.doc).filter((x) => x.beat.locked).length;
    const instruction = await askInstruction(ctx, {
      title: '整集再写一版',
      label: '这次有什么要求',
      presets: ['节奏再快一点', '开头 3 秒就出事', '台词更像人说的', '结尾钩子再狠一点'],
      placeholder: '比如：这场戏的对话再口语一点，主角早点出场（可以不填）',
      ok: '开始写',
    });
    if (instruction == null) return;
    let job;
    try { job = await V.startJob('write', instruction ? { episodeIds: [V.eid], instruction } : { episodeIds: [V.eid] }); }
    catch (err) { toast((err && err.message) || '没发出去，再试一次。', { type: 'error' }); return; }
    toast('AI 开始重写这一集。现在这版会先自动存进历史' + (locked ? '，锁定的 ' + locked + ' 条原样留着' : '') + '。', { ms: 4500 });
    if (job) onJob(job);
  };

  V.writeThis = async () => {
    const job = await openWriteDialog(ctx, { preselect: [V.eid], beforeStart: () => V.flushAll() });
    if (job) onJob(job);
  };
  V.writeNext = async (ids) => {
    const job = await openWriteDialog(ctx, { preselect: ids, beforeStart: () => V.flushAll() });
    if (job) onJob(job);
  };

  // 我自己写：建一份空稿（一场一条）
  V.writeMyself = async () => {
    const ep = V.ep;
    if (!ep) return;
    const blank = M.emptyScript({ eid: V.eid, episode: ep });
    let saved;
    try { saved = await api.put(V.url, blank, { quiet: true }); }
    catch (err) {
      if (err.status === 409 && err.data && err.data.current) saved = err.data.current;
      else { toast((err && err.message) || '没建起来，再试一次。', { type: 'error' }); return; }
    }
    await startSync(saved);
    paper.render();
    toolbar.update();
    reloadSummaries();
    const first = M.flatBeats(V.doc)[0];
    if (first) paper.enterEdit(first.beat.id, { caret: 'end' });
  };

  // 定稿 / 取消定稿
  V.toggleFinal = async () => {
    if (!V.doc || V.writingThis) return;
    if (V.doc.status === 'final') {
      V.doc.status = 'edited';
      V.sync.touch();
      paper.render(); toolbar.update(); eplist.render(); V.emit('script');
      await V.sync.flush();
      toast('取消定稿了，可以接着改。', { ms: 2200 });
      return;
    }
    const n = M.openSuggestionCount(V.doc);
    if (n) {
      const ok = await confirmDialog({ title: '定稿', body: '还有 ' + n + ' 条建议没处理，定稿后它们会留着。', ok: '定稿', cancel: '先不定' });
      if (!ok) return;
    }
    paper.exitEdit({ silent: true });
    if (V.mode === 'plain') plain.leave({ silent: true });
    V.commitStep();
    V.doc.status = 'final';
    V.sync.touch();
    selbar.hide();
    paper.render(); toolbar.update(); eplist.render(); V.emit('script');
    await V.sync.flush();
    toast('已定稿。AI 不会再动这一集；要改先点「取消定稿」。', { ms: 3000 });
  };

  // 换回原来那版（恢复最近那份「AI 重写之前」）
  V.restoreBeforeRewrite = async () => {
    try {
      const list = await api.get(V.url + '/history', null, { quiet: true });
      const snap = (list || []).find((x) => x.label === 'AI 重写之前');
      if (!snap) { toast('历史里没找到重写之前那一版。'); return; }
      await api.post(V.url + '/restore', { hid: snap.id }, { quiet: true });
      await V.reload();
      toast('换回了原来那版。AI 写的那版也存进了历史。', { ms: 3500 });
    } catch (err) {
      toast((err && err.message) || '没换回去，再试一次。', { type: 'error' });
    }
  };

  V.reload = async () => {
    try {
      const fresh = await api.get(V.url, null, { quiet: true });
      if (V.sync) V.sync.replace(fresh);
      else { await startSync(fresh); paper.render(); toolbar.update(); }
    } catch (err) {
      if (err.status === 404) { await V.openEpisode(V.eid); return; }
      toast((err && err.message) || '没拉下来，再试一次。', { type: 'error' });
    }
  };

  // ───────── 任务和服务端事件 ─────────
  function onChanged(evt) {
    if (!evt || (evt.pid && evt.pid !== pid)) return;
    if (evt.what === 'script' && evt.id === V.eid) {
      if (V.sync) {
        // AI 动了正文（整集重写）：撤销栈从新稿重新开始（自己存的回声 by 是 user，不算）
        if (evt.part === 'all' && evt.by === 'ai') lastPartAll = true;
        V.sync.remote(evt);
      } else {
        checkWritten();
      }
    } else if (evt.what === 'script' && V.prevCache.has(evt.id)) {
      V.prevCache.delete(evt.id);
    }
  }

  // 这一集原来没写，现在有了（AI 写完、别的窗口点了「我自己写」）
  // 这一集在服务端有没有剧本（拉一次剧本列表来看；列表拉不到时当「有」，照旧去拉这一集）
  async function hasScript(eid) {
    try {
      const sums = await store.load(pid, 'scripts', { force: true, quiet: true });
      if (Array.isArray(sums)) { setSummaries(sums); return sums.some((x) => x.episodeId === eid && !x.orphan); }
    } catch { /* 拉不到就照旧 */ }
    return true;
  }

  async function checkWritten() {
    if (V.sync || V.view === 'loading') return;
    try {
      if (!(await hasScript(V.eid))) return;
      const fresh = await api.get(V.url, null, { quiet: true });
      if (V.sync || !alive) return;
      await startSync(fresh);
      paper.render(); toolbar.update(); eplist.render();
      V.emit('script');
      if (V.writing) maybeFinishWriting();
    } catch { /* 还没有 */ }
  }

  function onDelta(d) {
    if (!d || d.episodeId !== V.eid) return;
    if (d.type === 'write') {
      if (!V.writing || V.writing.jobId !== d.jobId) beginWriting({ id: d.jobId, params: { episodeIds: [V.eid] } });
      if (V.writing.error) return;
      // AI 这一版没过校验、从头再写：先清掉已经显示的字（规格 11.2 之外 S1b 加的 restart）
      if (d.restart) { V.writing.text = ''; paper.resetStream(); }
      V.writing.text += d.text || '';
      if (d.text) paper.appendStream(d.text);
    } else if (d.type === 'rewrite') {
      let p = V.pending.get(d.jobId);
      if (!p) {
        p = { jobId: d.jobId, beatId: d.beatId, label: '', text: '', state: 'running', params: {} };
        V.pending.set(d.jobId, p);
        paper.renderBeat(d.beatId);
      }
      p.state = 'running';
      if (d.restart) p.text = '';
      p.text += d.text || '';
      paper.updatePending(p);
    }
  }

  function beginWriting(job) {
    paper.exitEdit({ silent: true });
    if (V.mode === 'plain') plain.leave({ silent: true });
    selbar.hide();
    if (V.sync) V.sync.flush().catch(() => {});
    V.writing = { jobId: job.id, text: '', rewrite: !!V.doc, error: null, paused: false, epNo: V.epNo(V.ep) };
    V.queuedWrite = null;
    paper.render(); toolbar.update(); eplist.render();
    V.emit('job', job);
  }

  function maybeFinishWriting(job) {
    if (!V.writing || finishing) return;
    if (job && job.result && Array.isArray(job.result.failed)) {
      const f = job.result.failed.find((x) => x.episodeId === V.eid);
      if (f) { V.writing = null; paper.render(); toolbar.update(); eplist.render(); toast('第 ' + V.epNo(V.ep) + ' 集没写成：' + (f.message || '再试一次'), { type: 'error' }); return; }
    }
    // 等正式的条到了手里再换
    if (!V.doc || !(V.doc.aiRef || V.doc.status === 'draft')) {
      if (job) { finishing = true; V.reload().finally(() => { finishing = false; maybeFinishWriting(); }); }
      return;
    }
    const w = V.writing;
    V.writing = null;
    paper.render(); toolbar.update(); eplist.render();
    V.emit('script'); V.emit('sugg');
    toast('第 ' + w.epNo + ' 集写好了', w.rewrite ? { action: { label: '换回原来那版', fn: () => V.restoreBeforeRewrite() }, ms: 8000 } : {});
  }

  function onJob(job) {
    if (!job || (job.pid && job.pid !== pid)) return;
    const p = job.params || {};
    if (job.type === 'rewrite' && p.episodeId === V.eid) onRewriteJob(job);
    if (job.type === 'write' && Array.isArray(p.episodeIds)) {
      if (p.episodeIds.includes(V.eid)) onWriteJob(job);
      eplist.render();
    }
    if ((p.episodeId === V.eid) || (Array.isArray(p.episodeIds) && p.episodeIds.includes(V.eid))) V.emit('job', job);
  }

  function onWriteJob(job) {
    const now = M.writingEpisodeOf(job);
    if (job.state === 'running' && now === V.eid) {
      if (!V.writing || V.writing.jobId !== job.id) beginWriting(job);
      else if (V.writing.paused) { V.writing.paused = false; paper.renderBanner(); eplist.render(); }
      return;
    }
    if (V.writing && V.writing.jobId === job.id) {
      if (job.state === 'error') {
        const failed = job.result && job.result.failed;
        V.writing.error = (job.error && job.error.message) || 'AI 这次没写完，再试一次。';
        if (failed && failed.length) V.writing.error = failed[0].message || V.writing.error;
        paper.render(); toolbar.update(); eplist.render();
        return;
      }
      if (job.state === 'canceled') {
        V.writing = null;
        paper.render(); toolbar.update(); eplist.render();
        toast('已经停下了。这一集还是原来的样子。', { ms: 2500 });
        return;
      }
      // 写到一半暂停了：顶上的条换成「写剧本的任务暂停着」（writing 的稿纸要整个重建，条才换得掉）
      if (job.state === 'paused') { if (!V.writing.paused) { V.writing.paused = true; paper.renderBanner(); eplist.render(); } return; }
      if (job.state === 'done' || (job.state === 'running' && now !== V.eid)) { maybeFinishWriting(job); return; }
      return;
    }
    // 还没轮到这一集（这个任务已经写完的集「继续」时会跳过，不算排着队要重写：规格 17.8 第 1 条、D6 联调）
    const st = M.writeJobEpisodeState(job, V.eid);
    const was = V.queuedWrite && V.queuedWrite.id === job.id;
    const before = V.queuedWrite ? V.queuedWrite.id + ':' + V.queuedWrite.state : '';
    V.queuedWrite = st ? job : (was ? null : V.queuedWrite);
    // 状态没变（还是同一个任务、同一种状态）就不动顶上的条：免得每写完别的一集，稿纸这里闪一下（规格 18.4 第 7 条）
    const after = V.queuedWrite ? V.queuedWrite.id + ':' + V.queuedWrite.state : '';
    if (before !== after) paper.renderBanner();
    toolbar.update();
  }

  function onRewriteJob(job) {
    let p = V.pending.get(job.id);
    if (!p) {
      if (!['queued', 'running'].includes(job.state)) return;
      p = { jobId: job.id, beatId: job.params.beatId, label: job.params.label || '', text: '', state: job.state, params: job.params };
      V.pending.set(job.id, p);
    }
    p.state = job.state;
    if (job.state === 'error') { p.error = (job.error && job.error.message) || 'AI 这次没改成，再试一次。'; paper.renderBeat(p.beatId); return; }
    if (job.state === 'canceled') { V.pending.delete(job.id); paper.renderBeat(p.beatId); return; }
    if (job.state === 'done') {
      if (V.doc && (V.doc.suggestions || []).some((g) => g.jobId === job.id)) { V.pending.delete(job.id); paper.renderBeat(p.beatId); return; }
      // 建议还没到手里：拉一次；3 秒后还没到就不等了
      if (V.sync) V.sync.remote({});
      setTimeout(() => { if (V.pending.get(job.id) === p) { V.pending.delete(job.id); paper.renderBeat(p.beatId); } }, 3000);
      return;
    }
    paper.renderBeat(p.beatId);
  }

  V.refreshJobs = () => {
    const jobs = store.get('jobs') || [];
    for (const j of jobs) {
      const p = j.params || {};
      if (j.type === 'write' && Array.isArray(p.episodeIds) && p.episodeIds.includes(V.eid) && M.WRITE_ACTIVE.includes(j.state)) onWriteJob(j);
      if (j.type === 'rewrite' && p.episodeId === V.eid && ['queued', 'running'].includes(j.state) && !V.pending.has(j.id)) onRewriteJob(j);
    }
    eplist.render();
  };

  V.activeWriteFor = (eid) => {
    const jobs = store.get('jobs') || [];
    let busy = false; let queued = false; let paused = false;
    for (const j of jobs) {
      const st = M.writeJobEpisodeState(j, eid);
      if (st === 'busy') busy = true;
      else if (st === 'queued') queued = true;
      else if (st === 'paused') paused = true;
    }
    if (eid === V.eid && V.writingThis) {
      // 写到一半暂停了：列表写「暂停着」，不说「正在写」（规格 18.4 第 6 条）
      if (V.writing.paused) { busy = false; paused = true; } else busy = true;
    }
    if (busy || queued) paused = false;
    return { busy, queued, paused };
  };

  V.resumeJob = async (jobId) => {
    try { await api.post('/api/jobs/' + encodeURIComponent(jobId) + '/resume', {}, { quiet: true }); }
    catch (err) { toast((err && err.message) || '没接着写起来，再点一次。', { type: 'error' }); }
  };

  // ───────── 看原著 ─────────
  V.showSource = (beatId) => {
    const hit = V.doc && M.findBeat(V.doc, beatId);
    if (!hit) return;
    if (!hit.beat.src) { toast(hit.beat.fidelity === 'new' ? '这一条是新编的，原著里没有。' : '这一条没有标出处。', { ms: 2500 }); return; }
    V.focusBeatId = beatId;
    if (V.sideMounted && wb._has('showSource')) {
      if (!V.rightOpen) V.toggleRight(true);
      V.emit('showSource', { beatId });
      return;
    }
    const no = V.chapterNo(hit.beat.src);
    openSourceDrawer(ctx, { chapterId: hit.beat.src, title: no ? '第 ' + no + ' 章' : null });
  };
  V.showChapter = (cid) => {
    const no = V.chapterNo(cid);
    openSourceDrawer(ctx, { chapterId: cid, title: no ? '第 ' + no + ' 章' : null });
  };

  V.setFocusBeat = (beatId) => {
    if (V.focusBeatId === beatId) return;
    V.focusBeatId = beatId;
    V.emit('focus', { beatId });
  };

  // ───────── 菜单 ─────────
  V.openBeatMenu = (beatId, anchor) => {
    const hit = V.doc && M.findBeat(V.doc, beatId);
    if (!hit) return;
    const ro = V.readOnly;
    const b = hit.beat;
    const flat = M.flatBeats(V.doc);
    menu(anchor, [
      { title: '第 ' + hit.no + ' 条' },
      { label: '让 AI 改这条', icon: 'spark', kbd: 'Ctrl K', disabled: ro || b.locked, fn: () => V.askRewrite(beatId, { selection: V.lastCaret && V.lastCaret.beatId === beatId && V.lastCaret.end > V.lastCaret.start ? V.lastCaret : null }) },
      { label: '看原著出处', icon: 'book', disabled: !b.src, fn: () => V.showSource(beatId) },
      { label: '从光标处拆成两条', icon: 'split', disabled: ro, fn: () => V.splitBeat(beatId) },
      { label: '和下一条合并', icon: 'merge', disabled: ro || hit.no >= flat.length, fn: () => V.mergeWithNext(beatId) },
      { label: '上移', icon: 'up', kbd: 'Alt ↑', disabled: ro || hit.no === 1, fn: () => V.moveBeat(beatId, -1) },
      { label: '下移', icon: 'down', kbd: 'Alt ↓', disabled: ro || hit.no >= flat.length, fn: () => V.moveBeat(beatId, 1) },
      { label: b.locked ? '解锁（让 AI 能动）' : '锁定（AI 不许动）', icon: b.locked ? 'unlock' : 'lock', disabled: ro, fn: () => V.toggleLock(beatId) },
      { label: '自己定时长', icon: 'clock', disabled: ro, fn: () => paper.openSecPop(beatId) },
      'sep',
      { label: '删除这条', icon: 'trash', danger: true, disabled: ro, fn: () => V.deleteBeat(beatId) },
    ]);
  };

  V.openSceneMenu = (sceneId, anchor) => {
    const hit = V.doc && M.findScene(V.doc, sceneId);
    if (!hit) return;
    const ro = V.readOnly;
    const n = V.doc.scenes.length;
    menu(anchor, [
      { title: '场 ' + (hit.si + 1) },
      { label: '在下面加一场', icon: 'plus', disabled: ro, fn: () => V.addSceneAfter(sceneId) },
      { label: '在这一场开头加一条', icon: 'plus', disabled: ro, fn: () => V.addBeatAtSceneStart(sceneId) },
      { label: '上移', icon: 'up', disabled: ro || hit.si === 0, fn: () => V.moveScene(sceneId, -1) },
      { label: '下移', icon: 'down', disabled: ro || hit.si >= n - 1, fn: () => V.moveScene(sceneId, 1) },
      { label: '和上一场合并', icon: 'merge', disabled: ro || hit.si === 0, fn: () => V.mergeScenePrev(sceneId) },
      { label: hit.scene.tag ? '改标签' : '加标签（比如 现在 / 三年前）', icon: 'pen', disabled: ro, fn: () => V.editSceneTag(sceneId) },
      'sep',
      { label: '删除这一场', icon: 'trash', danger: true, disabled: ro, fn: () => V.deleteScene(sceneId) },
    ]);
  };

  V.editSceneTag = async (sceneId) => {
    const hit = V.doc && M.findScene(V.doc, sceneId);
    if (!hit || V.readOnly) return;
    const tags = [...M.tagClassMap(V.doc).keys()];
    const v = await ask({ title: '场 ' + (hit.si + 1) + ' 的标签', label: '时空线标签' + (tags.length ? '（已经用过：' + tags.join('、') + '）' : ''), value: hit.scene.tag || '', placeholder: '比如：现在、三年前、梦里（空着 = 不要标签）', ok: '好' });
    if (v == null) return;
    V.setSceneField(sceneId, 'tag', v.trim(), '改标签');
  };

  V.pickSceneIo = (sceneId, anchor) => {
    if (V.readOnly) return;
    const set = (v) => V.setSceneField(sceneId, 'io', v, '改内外');
    menu(anchor, [{ title: '内景还是外景' }, ...['内', '外', '内外'].map((v) => ({ label: v, fn: () => set(v) })), { label: '不写', fn: () => set('') }]);
  };
  V.pickSceneTime = (sceneId, anchor) => {
    if (V.readOnly) return;
    const set = (v) => V.setSceneField(sceneId, 'time', v, '改时间');
    menu(anchor, [{ title: '什么时候' }, ...['日', '夜', '晨', '昏'].map((v) => ({ label: v, fn: () => set(v) })), { label: '自己写…', fn: async () => {
      const hit = M.findScene(V.doc, sceneId);
      const v = await ask({ title: '场景时间', label: '写一个词就行', value: (hit && hit.scene.time) || '', placeholder: '比如：凌晨、雨夜、三天后' });
      if (v != null) set(v.trim());
    } }, { label: '不写', fn: () => set('') }]);
  };

  // ───────── 全局按键 ─────────
  function onKeydown(e) {
    if (!alive || e.defaultPrevented) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (hasModal()) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (mod && !e.altKey && (k === '.' || e.code === 'Period')) { e.preventDefault(); V.setFocus(!V.focusMode); return; }
    if (mod && !e.altKey && (k === '\\' || e.code === 'Backslash')) { e.preventDefault(); V.toggleRight(); return; }
    if (k === 'Escape' && V.focusMode && !isEditable(e.target) && !document.querySelector('.pop, .fl-pop, .drawer')) { e.preventDefault(); V.setFocus(false); return; }
    if (isEditable(e.target)) return;
    if (mod && !e.altKey && (k === 'z' || k === 'Z') && !e.shiftKey) { e.preventDefault(); V.undo(); return; }
    if (mod && !e.altKey && ((k === 'y' || k === 'Y') || ((k === 'z' || k === 'Z') && e.shiftKey))) { e.preventDefault(); V.redo(); return; }
  }
  document.addEventListener('keydown', onKeydown);
  offs.push(() => document.removeEventListener('keydown', onKeydown));

  // ───────── 卸载 ─────────
  V.unmount = async () => {
    alive = false;
    openSeq++;
    V.setFocus(false);
    selbar.destroy();
    dnd.destroy();
    V.screens.destroy();
    paper.destroy();
    toolbar.destroy();
    eplist.destroy();
    for (const f of offs) f();
    if (sideInst && typeof sideInst.unmount === 'function') { try { sideInst.unmount(); } catch (err) { console.error(err); } }
    wb._clear();
    await closeEpisode();
  };

  return V;
}

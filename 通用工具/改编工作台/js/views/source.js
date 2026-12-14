// views/source.js · 原著页（规格第 8 节「原著」；样子照样机 m-source）。
// 左边章节，右边原文。让编剧放心「章节切对了，可以让 AI 开始读了」。
//   顶部：三个数 +「N 章要看一眼」+ 搜原文 + 换一种切法 + 主按钮（开始通读 / 去故事档案）+ 通读进度一句话
//   左栏：source/list.js；右栏：source/reader.js；搜原文：source/search.js；换切法：source/resplit.js
//   章工具条的改动都即时生效，提示条上给「撤销」。
// 地址：#/p/:pid/source/:cid，可带 ?q=关键词&at=位置（搜索结果跳过来用，见 model.sourceHash）。

import { h, iconNode, fmtChars, isEditable, debounce } from '../core/dom.js';
import { api } from '../core/api.js';
import { toast, hasModal } from '../core/ui.js';
import { openReadDialog } from './parts/ai-dialogs.js';
import { createChapterList } from './source/list.js';
import { createReader } from './source/reader.js';
import { openSearch } from './source/search.js';
import { openResplit, undoResplit } from './source/resplit.js';
import { pauseNote, PAUSED_DEFAULT } from './jobs.js';
import { statsOf, parseCidParam, sourceHash, blockingJob, RESPLIT_BLOCKED_MSG } from './source/model.js';

const TEXT_CACHE_MAX = 40;
const READ_TYPES = ['read', 'bible'];
const ACTIVE = ['running', 'queued', 'paused'];

export async function mount(el, ctx) {
  const { pid, store, prefs } = ctx;
  const base = '/api/projects/' + encodeURIComponent(pid);
  const unsubs = [];
  let alive = true;

  let data = null;            // chapters.json
  let byId = new Map();       // id → { c, i }
  let currentId = null;
  let current = { q: '', at: null };
  let busy = false;
  let loadSeq = 0;
  let onlyFlagged = false;
  let cardIds = null;         // 读过的章（有章节卡的）：拆、并时提醒「要重新读」
  const texts = new Map();    // cid → { hash, text }

  // ───────── 外框 ─────────
  const statsEl = h('div', { class: 'stats' });
  const flagChip = h('button', { class: 'g-chip g-chip--warn', type: 'button', hidden: true, 'aria-pressed': 'false', onClick: () => toggleFlagged() });
  const searchBtn = h('button', { class: 'btn ghost', type: 'button', title: '在整本书里找字（Ctrl+F）', onClick: () => doSearch() }, iconNode('search'), '搜原文');
  const resplitBtn = h('button', { class: 'btn', type: 'button', onClick: () => doResplit() }, iconNode('split'), '换一种切法');
  let barResplitBtn = null;
  const jobNote = h('button', { class: 'runnote', type: 'button', hidden: true, title: '点开看 AI 在忙什么', onClick: () => ctx.openJobs && ctx.openJobs() });
  const primaryBtn = h('button', { class: 'btn zhu', type: 'button', onClick: () => doPrimary() });
  const head = h('div', { class: 'view__head view__head--bar' },
    statsEl, flagChip, h('span', { class: 'spacer' }), searchBtn, resplitBtn, jobNote, primaryBtn);
  const barHost = h('div');
  const list = createChapterList({ onPick: (cid, o) => select(cid, { focus: o.focus }) });
  const reader = createReader({
    onTitle: (c, v) => doTitle(c, v),
    onMerge: () => doMerge(),
    onSplit: (off) => doSplit(off),
    onHide: () => doHide(),
    onRetry: () => { if (currentId) select(currentId, { ...current, force: true }); },
    onNeedFirstPara: () => toast('这是第一段，前面拆不开。点后面的段落。'),
  });
  const cols = h('div', { class: 'cols cols--2', style: 'flex:1;min-height:0' }, list.el, reader.el);
  const view = h('div', { class: 'view' }, head, barHost, cols);
  el.replaceChildren(view);
  list.measure();

  // ───────── 拉数据 ─────────
  async function loadChapters({ force = true } = {}) {
    const d = await store.load(pid, 'chapters', { force, quiet: true });
    return d;
  }

  function apply(d, { keep = true } = {}) {
    data = d;
    byId = new Map((d.chapters || []).map((c, i) => [c.id, { c, i }]));
    // 文本缓存：hash 变了的扔掉
    for (const [cid, t] of texts) { const x = byId.get(cid); if (!x || x.c.hash !== t.hash) texts.delete(cid); }
    list.setData(d.chapters || []);
    if (onlyFlagged) list.setOnlyFlagged(true);
    renderHead();
    renderBar();
    if (keep && currentId && byId.has(currentId)) {
      list.setCurrent(currentId, { scroll: true });
      reader.refreshHead(view_(byId.get(currentId)));
    }
  }
  const view_ = (x) => (x ? { ...x.c, _first: x.i === 0 } : null);

  function renderHead() {
    const s = statsOf(data ? data.chapters : []);
    statsEl.replaceChildren(
      h('div', { class: 'stat' }, h('span', { class: 'stat__num' }, fmtChars(s.chars)), h('span', { class: 'stat__label' }, '字')),
      h('div', { class: 'stat' }, h('span', { class: 'stat__num' }, s.count.toLocaleString('en-US')), h('span', { class: 'stat__label' }, '章' + (s.volumes ? ' · ' + s.volumes + ' 卷' : '') + (s.hidden ? ' · 另有 ' + s.hidden + ' 章不算正文' : ''))),
      h('div', { class: 'stat' }, h('span', { class: 'stat__num' }, fmtChars(s.avg)), h('span', { class: 'stat__label' }, '平均每章字数')));
    if (!s.flagged && onlyFlagged) { onlyFlagged = false; list.setOnlyFlagged(false); }
    flagChip.hidden = !s.flagged;
    flagChip.setAttribute('aria-pressed', onlyFlagged ? 'true' : 'false');
    flagChip.replaceChildren(onlyFlagged ? '只看这 ' + s.flagged + ' 章 · 点了看全部' : s.flagged + ' 章要看一眼');
    flagChip.title = onlyFlagged ? '左边恢复成全部章节' : '左边只列出可能切错的章（太短、太长、章号不对）';
    renderPrimary();
  }

  // 兜底切出来的：顶上一条提示
  function renderBar() {
    const fallback = data && data.log && data.log.rule === 'fallback';
    barHost.replaceChildren(...[fallback ? h('div', { class: 'note note--warn note--bar', role: 'status', style: 'margin:12px 24px' },
      iconNode('alert'),
      h('span', { class: 'grow' }, '没认出章节标题，先按每 3000 字切成了一段一段。如果原书有章节，换一种切法试试。'),
      (barResplitBtn = h('button', { class: 'btn sm', type: 'button', onClick: () => doResplit() }, iconNode('split'), '换一种切法'))) : null].filter(Boolean));
    if (!fallback) barResplitBtn = null;
    renderBlocked();
  }

  // 有任务没结束：两个「换一种切法」变灰，鼠标停上去说为什么（规格 18.3 第 1 条）
  const isBlocked = () => !!blockingJob(store.get('jobs'));
  function renderBlocked() {
    const blocked = isBlocked();
    for (const b of [resplitBtn, barResplitBtn]) {
      if (!b) continue;
      b.classList.toggle('is-blocked', blocked);
      if (blocked) { b.setAttribute('aria-disabled', 'true'); b.title = RESPLIT_BLOCKED_MSG; }
      else { b.removeAttribute('aria-disabled'); b.removeAttribute('title'); }
    }
  }

  // ───────── 主按钮 + 通读进度 ─────────
  function readJob() {
    const jobs = store.get('jobs') || [];
    return jobs.find((j) => READ_TYPES.includes(j.type) && ACTIVE.includes(j.state)) || null;
  }
  function renderPrimary() {
    const pr = store.get('progress') || {};
    const job = readJob();
    const started = (pr.read || 0) > 0 || !!job;
    primaryBtn.replaceChildren(started ? '去故事档案' : '章节没问题，开始通读', iconNode('chev-right'));
    primaryBtn.disabled = !started && !(data && data.chapters && data.chapters.some((c) => !c.hidden));
    if (job) {
      const p = job.progress || {};
      let t;
      if (job.state === 'paused') { const n = pauseNote(job); t = n === PAUSED_DEFAULT ? '通读暂停着' : n; }
      else if (job.state === 'queued') t = '通读排队中';
      else t = p.note || (p.total ? 'AI 正在读 ' + (p.done || 0) + ' / ' + p.total + ' 章' : 'AI 正在读');
      jobNote.replaceChildren(...[job.state === 'running' ? h('i', { class: 'wt-ring', 'aria-hidden': 'true' }) : null, h('span', { class: 'ellipsis' }, t)].filter(Boolean));
      jobNote.hidden = false;
    } else jobNote.hidden = true;
  }
  async function doPrimary() {
    const pr = store.get('progress') || {};
    if ((pr.read || 0) > 0 || readJob()) { ctx.navigate('#/p/' + pid + '/bible'); return; }
    const job = await openReadDialog(ctx);
    if (job && alive) ctx.navigate('#/p/' + pid + '/bible');
  }

  // ───────── 换章 ─────────
  function setHash(cid, { q, at } = {}) {
    const hash = sourceHash(pid, cid, { q, at });
    if (location.hash !== hash) history.replaceState(null, '', hash);
    prefs.set('source:last:' + pid, cid);
    prefs.set('last:' + pid, hash);
  }

  async function fetchText(cid) {
    const x = byId.get(cid);
    const hit = texts.get(cid);
    if (hit && x && hit.hash === x.c.hash) return hit.text;
    const r = await api.get(base + '/chapters/' + encodeURIComponent(cid), null, { quiet: true });
    const text = (r && r.text) || '';
    texts.set(cid, { hash: (r && r.chapter && r.chapter.hash) || (x && x.c.hash), text });
    if (texts.size > TEXT_CACHE_MAX) texts.delete(texts.keys().next().value);
    return text;
  }

  async function select(cid, { q = '', at = null, focus = false, force = false, keepScroll = false } = {}) {
    if (!byId.has(cid)) cid = list.firstVisible() || (data.chapters[0] && data.chapters[0].id);
    if (!cid) { reader.showNone('这本书还没有章节。换一种切法试试。'); return; }
    const same = cid === currentId && !q && !force && !current.q;
    currentId = cid;
    current = { q, at };
    list.setCurrent(cid, { focus });
    setHash(cid, { q, at });
    if (same && !reader.editing && reader.chapter && reader.chapter.id === cid) return;
    const my = ++loadSeq;
    const ch = view_(byId.get(cid));
    if (force) texts.delete(cid);
    const cached = texts.get(cid);
    if (cached && cached.hash === ch.hash) {
      showText(ch, cached.text, { q, at, keepScroll });
      prefetch(cid);
      return;
    }
    const slow = setTimeout(() => { if (my === loadSeq) reader.showLoading(ch); }, 120);
    try {
      const text = await fetchText(cid);
      if (my !== loadSeq || !alive) return;
      showText(ch, text, { q, at, keepScroll });
      prefetch(cid);
    } catch (err) {
      if (my !== loadSeq || !alive) return;
      reader.showError(ch, err.status === 404
        ? '这一章找不到了，可能刚被合并或重新切过。刷新一下章节列表再看。'
        : '这一章的原文没读出来。' + (err.message || '') + ' 点「再试一次」；一直不行，就关掉软件重新打开。');
    } finally { clearTimeout(slow); }
  }
  function showText(ch, text, o) {
    const r = reader.show(ch, text, o);
    if (o.q && r && !r.hits) toast('这一章里没找到「' + o.q + '」，可能刚改过。');
  }
  // 顺手把下一章拉好，键盘往下翻的时候马上就有
  function prefetch(cid) {
    const nxt = list.neighbor(cid, 1);
    if (nxt && !texts.has(nxt)) setTimeout(() => { if (alive) fetchText(nxt).catch(() => {}); }, 60);
  }

  // ───────── 章工具条 ─────────
  async function isRead(ids) {
    const pr = store.get('progress') || {};
    if (!(pr.read > 0)) return false;
    if (!cardIds) {
      try {
        const r = await store.load(pid, 'cards', { quiet: true });
        cardIds = new Set(((r && r.cards) || []).map((c) => c.chapterId));
      } catch { return false; }
    }
    return ids.some((id) => cardIds.has(id));
  }
  const reReadTip = (yes) => (yes ? ' · 这一章要重新读一遍' : '');

  async function act(fn) {
    if (busy) return null;
    busy = true;
    reader.setTools(reader.chapter, { busy: true });
    try { return await fn(); }
    catch (err) {
      toast(err.message || '没改成，再试一次。', { type: 'error' });
      return null;
    } finally {
      busy = false;
      if (alive) reader.setTools(currentId && byId.has(currentId) ? view_(byId.get(currentId)) : null);
    }
  }
  function took(res) {
    if (!res || !Array.isArray(res.chapters)) return;
    const d = { rev: res.rev, nextId: res.nextId, chapters: res.chapters, log: res.log };
    store.set('chapters', d);
    apply(d);
    if (store.invalidate) store.invalidate('progress');
  }

  function doTitle(c, title, { quiet = false } = {}) {
    const old = c.title || '';
    return act(async () => {
      const res = await api.patch(base + '/chapters/' + encodeURIComponent(c.id), { title }, { quiet: true });
      took(res);
      if (!quiet) toast('标题改成了「' + title + '」', { action: { label: '撤销', fn: () => { const x = byId.get(c.id); if (x) doTitle(x.c, old, { quiet: true }).then((r) => r !== null && toast('标题改回去了')); } } });
      return true;
    });
  }

  function doHide() {
    const x = byId.get(currentId);
    if (!x) return;
    const c = x.c;
    const to = !c.hidden;
    const run = (id, hidden) => api.patch(base + '/chapters/' + encodeURIComponent(id), { hidden }, { quiet: true });
    return act(async () => {
      took(await run(c.id, to));
      reader.refreshHead(view_(byId.get(c.id)));
      toast(to ? '这一章不算正文了，AI 不会读它' : '这一章算回正文了', {
        action: { label: '撤销', fn: () => act(async () => { took(await run(c.id, !to)); if (currentId === c.id) reader.refreshHead(view_(byId.get(c.id))); }) },
      });
    });
  }

  function doMerge() {
    const x = byId.get(currentId);
    if (!x) return;
    if (x.i === 0) { toast('这是第一章，前面没有可以并进去的章。'); return; }
    const c = x.c;
    const prev = data.chapters[x.i - 1];
    const myText = texts.get(c.id) && texts.get(c.id).hash === c.hash ? texts.get(c.id).text : null;
    return act(async () => {
      const tail = myText != null ? myText : await fetchText(c.id);
      const wasRead = await isRead([c.id, prev.id]);
      const res = await api.post(base + '/chapters/' + encodeURIComponent(c.id) + '/merge-prev', {}, { quiet: true });
      took(res);
      const into = (res.chapter && res.chapter.id) || prev.id;
      select(into, {});
      toast('已并到上一章' + reReadTip(wasRead), { action: { label: '撤销', fn: () => undoMerge(into, tail, c) } });
    });
  }
  // 撤销「并到上一章」= 按原来的位置再拆开（并的时候中间加了一个换行）
  function undoMerge(into, tail, orig) {
    return act(async () => {
      texts.delete(into);
      const merged = await fetchText(into);
      const off = merged.length - tail.length;
      if (off <= 0 || merged.slice(off) !== tail) throw new Error('这一章后来又改过了，没法按原来的位置拆回去。可以自己点「从光标处拆开」。');
      const res = await api.post(base + '/chapters/' + encodeURIComponent(into) + '/split', { offset: off, title: orig.title || orig.rawTitle, restoreId: orig.id, rawTitle: orig.rawTitle, kind: orig.kind }, { quiet: true });
      took(res);
      let nid = res.chapter && res.chapter.id;
      if (nid && byId.has(nid) && !!byId.get(nid).c.hidden !== !!orig.hidden) {
        took(await api.patch(base + '/chapters/' + encodeURIComponent(nid), { hidden: !!orig.hidden }, { quiet: true }));
      }
      if (nid) select(nid, {});
      toast('拆回去了');
    });
  }

  function doSplit(off) {
    const x = byId.get(currentId);
    if (!x) return;
    if (off == null) { toast('先在正文里点一下要拆的位置'); return; }
    const c = x.c;
    return act(async () => {
      const wasRead = await isRead([c.id]);
      const res = await api.post(base + '/chapters/' + encodeURIComponent(c.id) + '/split', { offset: off, title: '（新的一章）' }, { quiet: true });
      reader.clearSplit();
      took(res);
      const nid = res.chapter && res.chapter.id;
      toast('已从这里拆成两章' + reReadTip(wasRead), {
        action: { label: '撤销', fn: () => act(async () => {
          took(await api.post(base + '/chapters/' + encodeURIComponent(nid) + '/merge-prev', {}, { quiet: true }));
          select(c.id, {});
          toast('合回去了');
        }) },
      });
      if (nid) {
        await select(nid, {});
        if (alive && currentId === nid) reader.editTitle();
      }
    });
  }

  // ───────── 只看有问题的章 ─────────
  function toggleFlagged() {
    onlyFlagged = !onlyFlagged;
    list.setOnlyFlagged(onlyFlagged);
    renderHead();
    if (onlyFlagged && currentId && !list.isVisible(currentId)) {
      const first = list.firstVisible();
      if (first) select(first, {});
    } else if (currentId) list.setCurrent(currentId);
  }

  // ───────── 搜原文 / 换切法 ─────────
  let searchOpen = null;
  function doSearch() {
    if (searchOpen) return;
    searchOpen = openSearch(ctx, {
      onClose: () => { searchOpen = null; },
      onPick: (hit, q) => {
        searchOpen = null;
        if (!byId.has(hit.chapterId)) { toast('这一章刚被改过，刷新一下再搜。'); return; }
        if (onlyFlagged && !list.isVisible(hit.chapterId)) toggleFlagged();
        select(hit.chapterId, { q, at: hit.offset });
      },
    });
  }

  function doResplit() {
    if (isBlocked()) { toast(RESPLIT_BLOCKED_MSG); return; }
    const pr = store.get('progress') || {};
    const project = store.get('project') || ctx.project || {};
    openResplit(ctx, {
      current: { rule: data && data.log && data.log.rule, encoding: (data && data.log && data.log.encoding) || (project.source && project.source.encoding) },
      read: pr.read || 0,
      episodes: pr.episodes || 0,
      onDone: (res) => {
        if (!alive) return;
        afterResplit(res);
        const n = (res.summary && res.summary.count) || (res.chapters || []).length;
        // 重切成功：提示条带「换回原来的切法」，停 15 秒（规格 16.2 第 2 条）
        const u = res.resplitUndo;
        toast('按新的切法切好了，共 ' + n + ' 章', u ? {
          ms: 15000,
          action: { label: '换回原来的切法', fn: async () => { const r = await undoResplit(ctx, u); if (r && alive) afterResplit(r); } },
        } : {});
      },
      onUndone: (res) => { if (alive) afterResplit(res); },
    });
  }
  // 重切 / 换回原来的切法之后：缓存全扔，章节表换成新的，打开第一章
  function afterResplit(res) {
    texts.clear();
    cardIds = null;
    took(res);
    if (store.invalidate) { store.invalidate('project'); store.invalidate('cards'); store.invalidate('bible'); }
    const first = (res.chapters || []).find((c) => !c.hidden) || (res.chapters || [])[0];
    currentId = null;
    if (first) select(first.id, {});
    else reader.showNone('这种切法一章都没切出来。再换一种试试。');
  }

  // ───────── 键盘：Ctrl+F 搜原文（只在这一页拦截）；Esc 收起拆开线 ─────────
  function onKey(e) {
    if (!alive) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'f' || e.key === 'F')) {
      if (hasModal()) return;
      e.preventDefault();
      doSearch();
      return;
    }
    if (e.key === 'Escape' && !hasModal() && reader.splitOff != null && !isEditable(e.target)) reader.clearSplit();
  }
  document.addEventListener('keydown', onKey);
  unsubs.push(() => document.removeEventListener('keydown', onKey));
  const onResize = debounce(() => list.measure(), 150);
  window.addEventListener('resize', onResize);
  unsubs.push(() => window.removeEventListener('resize', onResize));

  // ───────── 服务端说变了 ─────────
  const reloadSoon = debounce(async () => {
    if (!alive || busy) { if (alive && busy) reloadSoon(); return; }
    try {
      const d = await loadChapters({ force: true });
      if (!alive || !d) return;
      if (data && d.rev === data.rev) return; // 自己改的回声
      apply(d);
      if (!byId.has(currentId)) { currentId = null; select(list.firstVisible(), {}); }
      else if (!reader.editing) select(currentId, { keepScroll: true, force: true });
    } catch { /* 下次再说 */ }
  }, 300);
  unsubs.push(store.sub('chapters', (v, info) => { if (info && info.stale) reloadSoon(); }));
  unsubs.push(store.sub('progress', () => renderPrimary()));
  unsubs.push(store.sub('jobs', () => { renderPrimary(); renderBlocked(); }));
  unsubs.push(store.sub('cards', (v, info) => { if (info && info.stale) cardIds = null; }));

  // ───────── 第一次进来 ─────────
  async function start() {
    list.setData([]);
    reader.showLoading(null);
    try {
      const d = await loadChapters({ force: true });
      if (!alive) return;
      apply(d, { keep: false });
    } catch (err) {
      if (!alive) return;
      el.replaceChildren(h('div', { class: 'view' }, h('div', { class: 'empty', style: 'flex:1' },
        h('div', { class: 'empty__title' }, '章节列表没读出来'),
        h('div', { class: 'empty__text' }, (err.message || '出了点问题。') + ' 点下面再试一次；一直不行，就关掉软件重新打开。'),
        h('button', { class: 'btn', type: 'button', onClick: () => { el.replaceChildren(view); start(); } }, iconNode('refresh'), '再试一次'))));
      return;
    }
    store.load(pid, 'jobs', { quiet: true }).then(() => { if (alive) { renderPrimary(); renderBlocked(); } }, () => {});
    const p = parseCidParam(ctx.params && ctx.params.cid);
    let cid = p.cid && byId.has(p.cid) ? p.cid : null;
    if (!cid) { const last = prefs.get('source:last:' + pid, null); if (last && byId.has(last)) cid = last; }
    if (!cid) cid = list.firstVisible();
    if (p.cid && !byId.has(p.cid)) toast('地址里的那一章找不到了，可能被合并或重新切过。先打开第一章。');
    list.measure();
    await select(cid, { q: p.q, at: p.at });
    // 焦点放到当前章上：一进来按上下键就能换章
    const row = list.rowOf(currentId);
    if (row && alive && (document.activeElement === document.body || document.activeElement === document.getElementById('view'))) row.focus({ preventScroll: true });
  }
  await start();

  return {
    update(params) {
      if (!alive || !data) return;
      const p = parseCidParam(params && params.cid);
      if (!p.cid) { if (currentId) setHash(currentId, current); return; }
      if (p.cid === currentId && !p.q && !current.q) return;
      if (!byId.has(p.cid)) { toast('这一章找不到了，可能被合并或重新切过。'); return; }
      if (onlyFlagged && !list.isVisible(p.cid)) toggleFlagged();
      select(p.cid, { q: p.q, at: p.at });
    },
    unmount() {
      alive = false;
      reader.commitEdit(); // 标题改到一半就离开：按改好的存，不丢
      reloadSoon.cancel();
      onResize.cancel();
      for (const u of unsubs) { try { u(); } catch { /* 没关系 */ } }
      if (searchOpen) { try { searchOpen.close(); } catch { /* 没关系 */ } }
    },
  };
}

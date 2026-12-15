// script/paper.js · 稿纸：排好版的卡片 ⇄ 打字框，按 id 就地更新（打字时不整页重画，AI 加建议时不动正在打字的框）。
// 图纸：设计/03_分集剧本_卡片版.md 第 4～7 节、第 10 节。
//
// 结构：页头 header.sc-head（不滚）> .sc-head__in > [.sc-banner] .sc-title（小字 + 集名 + 印章）/ .sc-meta（头像 + 原著）
//        / .sc-dur（时长色带）/ .sc-jjg-wrap > .sc-jjg（接讲钩，收着只露一行）
//        下面 .sc-scroll（只有它滚）> .sc-page > .sc-scenes > .sc-scene… / .sc-add / .sc-ref / .sc-end
// 有稿子、分条（layout === 'doc'）时一屏最多三张卡片，一下翻一屏（公用/分屏.js；这一页怎么用它在 screens.js）：
//   滚到某一条都走 V.screens.reveal，不直接 scrollIntoView / 改 scrollTop。别的样子照原来的滚法。
// 还没写、AI 正在写、纯文本时集名那一块也在页头里（不跟着滚）；载入中、出错、没有大纲时页头空着、不占地方。
// 每一场 section.sc-scene（场景头粘在顶上），每一条一张卡片 .sc-beat：
//   卡片头 .sc-beat__head（条号牌 + 锁 / AI 小圆点 / 新编，右边 让 AI 改 / 看原著 / ⋯ 和时长）
//   卡片身子 .sc-beat__body：.sc-lines（一行一个 p.ln：左边记号，右边字）或打字框 .sc-edit + 插字条 V.kit.el；最下面 .sc-cards（AI 的建议）
// 卡片和卡片之间 .sc-insert（鼠标移进去出一个「＋」）。
//
// 「就地更新」：场和条的元素按 id 留着；每次 render 只重建内容变了的条，然后只挪位置不对的元素。
// 正在打字的那一条（焦点在里面的元素）永远不重建、尽量不挪：AI 加了建议只更新它下面的建议卡。

import { h, iconNode, autosize, insertAtCursor, debounce, fmtSec } from '../../core/dom.js';
import { toast } from '../../core/ui.js';
import { runChecks } from '../../core/checks.js';
import { prefs } from '../../core/store.js';
import * as M from './model.js';
import * as L from './look.js';
import { suggCard, pendingCard, updatePendingCard } from './sugg.js';
import { writingBanner, writingPage, pausedBanner, streamHead } from './stream.js';
import { onEditorKeydown } from './keys.js';
import { avatarEl, lineEl, nameCtx as namesCtx } from './lines.js';

export function createPaper(V) {
  const scroll = h('div', { class: 'sc-scroll', tabindex: '-1' });
  const headIn = h('div', { class: 'sc-head__in' });
  const head = h('header', { class: 'sc-head' }, headIn);   // 页头：提示条、集名、这一集有谁、色带、接讲钩，不跟着滚
  const paged = () => !!(V.screens && V.screens.on);         // 分屏开着（有稿子、分条）
  let backTo = null;          // 切到纯文本前这一屏的那一条：切回分条时回到它那一屏
  let layout = null;          // 现在画的是哪一种（换了才整个重建）
  let els = null;             // doc 视图的固定零件
  const sceneEls = new Map(); // sceneId → { el, head, list, sig }
  const beatEls = new Map();  // beatId → { el, ins, sig, head, body, lines, cards }
  let edit = null;            // { beatId, ta, startText }  startText = 框里和稿子最后一次对上的字（进框时的字，打字交进稿子后跟着更新）
  let suppressBlur = 0;
  let streamEl = null;
  let streamView = null;      // 把 AI 写出来的字一行行排好（stream.js 的 createStreamView）
  let stick = true;           // 流式时自动滚到底（用户自己往上滚了就不抢）
  let secPop = null;

  // ───────── 外层：按状态整个重建 ─────────
  function layoutKey() {
    if (V.view !== 'doc' && V.view !== 'unwritten') return V.view;
    if (V.writing && !V.writing.error) return 'writing';
    if (V.view === 'unwritten') return 'unwritten' + (V.writing ? ':err' : '');
    return V.mode === 'plain' ? 'plain' : 'doc';
  }

  function render() {
    const key = layoutKey();
    if (key !== layout) {
      if (edit) exitEdit({ silent: true });
      const prev = layout;
      if (prev === 'doc' && key === 'plain' && paged()) { const a = V.screens.anchor(); backTo = a ? a.dataset.bid || null : null; }
      else if (key !== 'doc' && key !== 'plain') backTo = null;
      layout = key;
      els = null;
      sceneEls.clear();
      beatEls.clear();
      streamEl = null;
      streamView = null;
      curBanner = null;
      scroll.replaceChildren();
      headIn.replaceChildren();
      closeSecPop();
      if (key === 'loading') return buildLoading();
      if (key === 'error') return buildError();
      if (key === 'noplan') return buildNoPlan();
      if (key === 'writing') return buildWriting();
      if (key.startsWith('unwritten')) { buildUnwritten(); scroll.scrollTop = 0; return; }
      if (key === 'plain') {
        curBanner = bannerEl();
        if (curBanner) headIn.appendChild(curBanner);
        const pl = V.plain.build();
        headIn.appendChild(pl.title);
        scroll.appendChild(pl.page);
        scroll.scrollTop = 0;
        return;
      }
      buildDoc();
      if (layout === 'doc') renderDoc();
      scroll.scrollTop = 0;
      // 从纯文本切回来：回到切过去之前那一条所在的屏（换集、头一回打开：第一屏）
      const back = prev === 'plain' ? backTo : null;
      backTo = null;
      if (back && V.screens && beatEls.has(back)) V.screens.reveal(beatEls.get(back).el);
      return;
    }
    if (layout === 'doc') renderDoc();
    else if (layout === 'plain') renderBanner();
  }

  function buildLoading() {
    scroll.appendChild(h('article', { class: 'sc-page', 'aria-busy': 'true' },
      h('div', { class: 'skeleton', style: 'height:16px;width:60px' }),
      h('div', { class: 'skeleton', style: 'height:34px;width:46%;margin:8px 0 16px' }),
      h('div', { class: 'skeleton', style: 'height:8px;margin-bottom:28px' }),
      ...[0, 1, 2, 3].map(() => h('div', { class: 'skeleton', style: 'height:92px;margin-top:10px;border-radius:10px' }))));
  }
  function buildError() {
    scroll.appendChild(h('div', { class: 'empty' },
      h('div', { class: 'empty__title' }, '这一集没打开'),
      h('div', { class: 'empty__text' }, (V.loadError || '没拉下来') + '。刷新一下再试；还不行就先去别的集。'),
      h('button', { class: 'btn', type: 'button', onClick: () => location.reload() }, '刷新')));
  }
  function buildNoPlan() {
    scroll.appendChild(h('div', { class: 'empty', style: 'min-height:70%' },
      h('div', { class: 'empty__title' }, '还没有分集大纲'),
      h('div', { class: 'empty__text' }, '剧本是一集一集写的。先去「分集大纲」把这本书分成几集，再回来写。'),
      h('button', { class: 'btn zhu', type: 'button', onClick: () => V.ctx.navigate('#/p/' + encodeURIComponent(V.pid) + '/plan') }, '去分集大纲')));
  }

  function bannerEl() {
    if (V.writing) return writingBanner(V);
    if (V.doc && V.doc.status === 'final') {
      return h('div', { class: 'sc-banner sc-banner--final', role: 'status' },
        iconNode('check'), h('span', { class: 'grow' }, '已定稿，整页只读，AI 也不会再动它。'),
        h('button', { class: 'btn sm', type: 'button', dataset: { act: 'unfinal' } }, '取消定稿'));
    }
    if (V.queuedWrite && M.isPausedJob(V.queuedWrite)) return pausedBanner('q');
    if (V.queuedWrite) {
      return h('div', { class: 'sc-banner sc-banner--ai', role: 'status' },
        h('span', { class: 'grow' }, 'AI 排着队要' + (V.doc ? '重写' : '写') + '这一集' + (V.doc ? '：现在这版会先存进历史，锁着的条原样留着' : '') + '。'),
        h('button', { class: 'btn ghost sm', type: 'button', dataset: { act: 'q-cancel' } }, '不写了'));
    }
    // 演示模式出的示意稿、现在的引擎又不是演示（规格 18.4 第 8 条）
    if (V.doc && M.isDemoScript(V.doc.aiRef && V.doc.aiRef.engine, V.engine())) {
      return h('div', { class: 'sc-banner sc-banner--demo', role: 'status' },
        h('span', { class: 'grow' }, '这是演示模式出的示意稿，不是 AI 真写的。'),
        h('button', { class: 'btn btn--ai sm', type: 'button', dataset: { act: 'demo-rewrite' } }, iconNode('spark'), '让 AI 重写'));
    }
    return null;
  }
  let curBanner = null;
  function renderBanner() {
    const b = bannerEl();
    if (curBanner && curBanner.isConnected) curBanner.remove();
    curBanner = b;
    if (b) headIn.insertBefore(b, headIn.firstChild);
    if (layout === 'doc' && els) els.page.classList.toggle('is-readonly', V.readOnly);
    if (layout === 'writing') syncStreamPaused();
  }
  // AI 写到一半暂停 / 继续：卡片头那句就地换掉；刚暂停时页面多半停在最底下，滚回顶上让「继续」看得见
  function syncStreamPaused() {
    const card = scroll.querySelector('.sc-streamcard');
    if (!card) return;
    const paused = !!(V.writing && V.writing.paused);
    if (card.classList.contains('is-paused') === paused) return;
    card.classList.toggle('is-paused', paused);
    const old = card.querySelector('.sc-streamcard__head');
    if (old) old.replaceWith(streamHead(paused));
    if (paused) { stick = false; scroll.scrollTop = 0; }
    else { stick = true; scroll.scrollTop = scroll.scrollHeight; }
  }

  // ───────── 头上共用的小零件 ─────────
  // 这一集的人：头像的颜色和字（头像本身在 lines.js）
  const nameCtx = () => namesCtx(V.names());

  // 小字「第 1 集」+ 集名（input 能改；只读的页面传字）+ 右边的印章
  function titleEl(nameNode, stamp) {
    const no = h('span', { class: 'sc-title__no' }, '第 ' + V.epNo(V.ep) + ' 集');
    return { el: h('div', { class: 'sc-title' }, h('div', { class: 'sc-title__txt' }, no, nameNode), stamp || null), no };
  }

  // 印章：AI 初稿「初稿」、改到一半「在改」、定稿是实心的「定稿」
  function stampEl(d) {
    const st = d && d.status;
    if (st === 'final') return h('span', { class: 'sc-stamp is-final', title: '已定稿' }, '定稿');
    if (st === 'edited') return h('span', { class: 'sc-stamp', title: '改到一半' }, '在改');
    return h('span', { class: 'sc-stamp', title: 'AI 写的初稿' }, '初稿');
  }

  // 这一集有谁（一排头像）+ 原著第几章（点了看原文）
  function metaKids(chIds, nctx) {
    const kids = [];
    if (nctx.names.length) kids.push(h('span', { class: 'sc-meta__who' }, nctx.names.map((n) => avatarEl(n, nctx))));
    const chNos = chIds.map((c) => V.chapterNo(c)).filter((n) => n != null);
    if (chNos.length) kids.push(h('button', { class: 'sc-srclink', type: 'button', title: '看这一集的原文', dataset: { act: 'chapter', cid: chIds[0] } }, iconNode('book'), M.chapterRangeText(chNos)));
    return kids;
  }

  // ───────── 还没写 ─────────
  function buildUnwritten() {
    const ep = V.ep || {};
    const banner = bannerEl();
    if (banner) headIn.appendChild(banner);
    curBanner = banner;
    const busy = !!V.queuedWrite;
    const people = (ep.people || []).map((n) => String(n || '').trim()).filter(Boolean);
    const nctx = namesCtx(people);
    const t = titleEl(h('span', { class: 'sc-title__name' }, ep.title || '（这一集还没起名）'));
    // 集名、这一集有谁在页头；展开的接讲钩是这一页的正文，留在下面
    headIn.append(t.el, h('div', { class: 'sc-meta' }, metaKids(ep.chapters || [], nctx)));
    scroll.appendChild(h('article', { class: 'sc-page' },
      jjgBlock({ pickup: ep.pickup, core: ep.core, hook: ep.hook }, true, null, { first: V.epIndex === 0, open: true }),
      h('div', { class: 'sc-blank' },
        h('div', { class: 'sc-blank__acts' },
          h('button', { class: 'btn zhu lg', type: 'button', disabled: busy, dataset: { act: 'write-this' } }, iconNode('spark'), '让 AI 写这一集'),
          h('button', { class: 'btn lg', type: 'button', disabled: busy, dataset: { act: 'write-myself' } }, iconNode('pen'), '我自己写')),
        h('div', { class: 'sc-blank__note' }, busy
          ? (M.isPausedJob(V.queuedWrite) ? '写剧本的任务暂停着，点上面的「继续」，轮到这一集时这里会一行行出字。' : 'AI 已经排上了，写的时候这里会一行行出字。')
          : 'AI 照上面的大纲先写一版，你再一条条改；也可以从白纸写起。'))));
  }

  // 接 · 讲 · 钩：平时收着只露「讲」那一句；展开三块，小标题在上、内容在下
  // first = 这是第一集：「接」空着时写「（第一集，开门见山）」（规格 17.7 第 5 条）
  // remember = 开合记在本机（还没写的那一页不记，永远展开）
  function jjgBlock(src, readOnly, onField, { first = false, open = false, remember = false } = {}) {
    const core = String(src.core || '').trim();
    const lead = h('span', { class: ['sc-jjg__lead', !core && 'faint'] }, core || '接上集 · 这一集讲 · 结尾钩子');
    const part = (key, label, gou) => {
      const v = src[key] || '';
      const emptyText = first && key === 'pickup' ? '（第一集，开门见山）' : null;
      let val;
      if (readOnly) val = h('div', { class: 'jjg__v' }, v || h('span', { class: 'faint' }, emptyText || '（空）'));
      else {
        val = h('textarea', { class: 'jjg__v textarea textarea--plain textarea--auto', rows: 1, 'aria-label': label, dataset: { field: key }, placeholder: emptyText || '（空着）' });
        val.value = v;
        autosize(val);
        if (onField) onField(val);
        if (key === 'core') val.addEventListener('input', () => setLead(val.value));
      }
      return h('div', { class: 'sc-jjg__part' }, h('div', { class: ['sc-jjg__k', gou && 'is-gou'] }, label), val);
    };
    function setLead(text) {
      const t = String(text || '').trim();
      lead.textContent = t || '接上集 · 这一集讲 · 结尾钩子';
      lead.classList.toggle('faint', !t);
    }
    const el = h('details', { class: 'sc-jjg', open },
      h('summary', { class: 'sc-jjg__sum' }, lead, h('span', { class: 'sc-jjg__fold' }, '收起'), iconNode('chev-down', 'sc-jjg__arrow')),
      h('div', { class: 'sc-jjg__body' }, part('pickup', '接上集'), part('core', '这一集讲'), part('hook', '结尾钩子', true)));
    if (remember) el.addEventListener('toggle', () => prefs.set('script:jjg', el.open ? 'open' : 'closed'));
    el._setLead = setLead;
    return el;
  }

  // ───────── AI 正在写 ─────────
  function buildWriting() {
    const banner = bannerEl();
    curBanner = banner;
    if (banner) headIn.appendChild(banner);
    const w = writingPage(V);
    streamEl = w.streamEl;
    streamView = w.stream;
    headIn.appendChild(w.title);
    scroll.appendChild(w.page);
    const paused = !!(V.writing && V.writing.paused);   // 暂停着：停在顶上，「继续」看得见
    stick = !paused;
    requestAnimationFrame(() => { scroll.scrollTop = paused ? 0 : scroll.scrollHeight; });
  }
  scroll.addEventListener('scroll', () => {
    if (layout === 'writing') stick = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 60;
    V.selbar.hide();
  }, { passive: true });

  function appendStream(text) {
    if (layout !== 'writing') { render(); return; }
    if (!streamEl) return;
    if (streamView && V.writing) streamView.set(V.writing.text);
    else streamEl.appendChild(document.createTextNode(text));
    if (stick) scroll.scrollTop = scroll.scrollHeight;
  }
  // AI 从头再写（restart）：已经排出来的旧字立刻清掉
  function resetStream() {
    if (layout !== 'writing') { render(); return; }
    if (streamView) streamView.set('');
    else if (streamEl) streamEl.replaceChildren();
  }

  // ───────── 有稿子：固定零件 ─────────
  function buildDoc() {
    const titleInput = h('input', { class: 'sc-title__name', 'aria-label': '集标题', placeholder: '这一集叫什么' });
    titleInput.addEventListener('input', () => V.typeField('title', titleInput.value));
    titleInput.addEventListener('change', () => V.commitStep('改标题'));
    titleInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); titleInput.blur(); } });
    const stamp = h('span', { class: 'sc-stamp' });
    const t = titleEl(titleInput, stamp);
    const meta = h('div', { class: 'sc-meta' });
    const dur = h('div', { class: 'sc-dur' });
    const jjgWrap = h('div', { class: 'sc-jjg-wrap' });
    const scenes = h('div', { class: 'sc-scenes' });
    const add = h('div', { class: 'sc-add' },
      h('button', { class: 'btn ghost sm', type: 'button', dataset: { act: 'add-beat-end' } }, iconNode('plus'), '加一条'),
      h('button', { class: 'btn ghost sm', type: 'button', dataset: { act: 'add-scene-end' } }, iconNode('plus'), '加一场'));
    const ref = h('details', { class: 'sc-ref' });
    const end = h('div', { class: 'sc-end' });
    const page = h('article', { class: 'sc-page sc-page--doc' }, scenes, add, ref, end);
    els = { page, titleInput, titleNo: t.no, stamp, meta, dur, jjgWrap, scenes, add, ref, end, jjg: null };
    const banner = bannerEl();
    curBanner = banner;
    if (banner) headIn.appendChild(banner);
    headIn.append(t.el, meta, dur, jjgWrap);
    scroll.appendChild(page);
  }

  function renderHeader() {
    if (layout !== 'doc' || !els || !V.doc) { if (layout && layout.startsWith('unwritten')) { layout = null; render(); } return; }
    const d = V.doc;
    const ro = V.readOnly;
    els.titleNo.textContent = '第 ' + V.epNo(V.ep) + ' 集';
    if (document.activeElement !== els.titleInput && els.titleInput.value !== (d.title || '')) els.titleInput.value = d.title || '';
    els.titleInput.readOnly = ro;
    els.titleInput.title = d.title || '';   // 集名太长时末尾是省略号：鼠标放上去看全名
    const stamp = stampEl(d);
    els.stamp.replaceWith(stamp);
    els.stamp = stamp;
    // 头像 + 原著章节 + 大纲改过
    const ep = V.ep || {};
    const chIds = (ep.chapters && ep.chapters.length ? ep.chapters : (d.aiRef && d.aiRef.chapters) || []);
    const kids = metaKids(chIds, nameCtx());
    if (d.basedOnPlanHash && ep.planHash && d.basedOnPlanHash !== ep.planHash) kids.push(h('span', { class: 'sc-stale', title: '这一集写完以后，分集大纲里它的标题、章节或接讲钩又改过。看看要不要跟着改。' }, '大纲改过'));
    els.meta.replaceChildren(...kids);
    // 接讲钩
    const first = V.epIndex === 0;
    if (!els.jjg || els.jjg._ro !== ro || els.jjg._first !== first) {
      const open = els.jjg ? els.jjg.open : prefs.get('script:jjg', 'closed') === 'open';
      const block = jjgBlock(d, ro, (ta) => {
        ta.addEventListener('input', () => V.typeField(ta.dataset.field, ta.value));
        ta.addEventListener('change', () => V.commitStep('改接讲钩'));
      }, { first, open, remember: true });
      block._ro = ro;
      block._first = first;
      els.jjg = block;
      els.jjgWrap.replaceChildren(block);
    } else {
      for (const ta of els.jjg.querySelectorAll('textarea[data-field]')) {
        const v = d[ta.dataset.field] || '';
        if (document.activeElement !== ta && ta.value !== v) { ta.value = v; if (ta.dataset.field === 'core') els.jjg._setLead(v); }
      }
      if (ro) els.jjg._setLead(d.core);
    }
  }

  // 时长色带：一条一段，超出目标的那一截朱砂；刻度 = 目标时长；下面一行「14 条」和总时长
  function renderDur() {
    if (!els || !V.doc) return;
    const bar = L.durationBar(V.doc, V.settings);
    const tx = L.durationText(bar);
    const segs = bar.segs.map((s) => h('button', {
      class: ['sc-dur__seg', s.alt && 'is-alt', s.overPct >= 100 && 'is-over', s.overPct > 0 && s.overPct < 100 && 'is-cut'],
      type: 'button', tabindex: '-1', title: '第 ' + s.no + ' 条 · ' + s.sec + ' 秒', 'aria-label': '去第 ' + s.no + ' 条',
      dataset: { act: 'dur-seg', bid: s.beatId },
      style: { flexGrow: String(s.pct), '--over': s.overPct + '%' },
    }));
    const rest = bar.fillPct < 100 ? h('span', { class: 'sc-dur__rest', style: { flexGrow: String(Math.max(0, 100 - bar.fillPct)) } }) : null;
    els.dur.replaceChildren(
      h('div', { class: 'sc-dur__bar' }, segs, rest),
      bar.target ? h('span', { class: 'sc-dur__tick', style: { left: bar.tickPct + '%' }, 'aria-hidden': 'true' }) : null,
      h('div', { class: 'sc-dur__foot' },
        h('span', null, tx.count),
        tx.under ? h('span', { class: 'sc-dur__under', style: { left: bar.tickPct + '%' } }, tx.under) : null,
        h('span', { class: ['sc-dur__total', tx.warn && 'is-warn'], title: '按字数估的，自己定过时长的条按你定的算' }, tx.total)));
  }

  function renderFooter() {
    const d = V.doc;
    const ro = V.readOnly;
    els.add.hidden = ro;
    // AI 写这一集时参考了什么
    const r = d.aiRef;
    if (r && (r.chapters || r.chars || r.people)) {
      const nos = (r.chapters || []).map((c) => V.chapterNo(c)).filter((n) => n != null);
      const parts = [];
      if (nos.length) parts.push(M.chapterRangeText(nos) + (r.chars ? '（约 ' + Number(r.chars).toLocaleString('en-US') + ' 字）' : ''));
      if (r.people) parts.push('人物卡 ' + r.people + ' 张（这一集开始时的状态）');
      if (r.prevTail) parts.push('上一集最后 3 条和钩子');
      parts.push('这一集的分集大纲');
      els.ref.hidden = false;
      els.ref.replaceChildren(h('summary', null, 'AI 写这一集时参考了什么'), h('div', { class: 'sc-ref__body' }, parts.join(' · ')));
    } else {
      els.ref.hidden = true;
    }
    // 结尾钩子
    // 钩子检查要对大纲里这一集的「钩」（规格 17.4 第 3 条），所以把这一集的大纲传进去
    let ok = true;
    let hookSub = '';
    try {
      const ep = V.ep;
      // 规格 19.3 第 5 条：钩子去人名要用档案的名字，和右栏「检查」传一样的 bible，两处说法才一致
      const res = runChecks({ script: d, episode: ep ? { ...ep, no: V.epNo(ep) } : undefined, settings: V.settings, bible: V.wb?.bible });
      const hk = res.find((x) => x.id === 'hook');
      ok = !hk || hk.level === 'ok';
      hookSub = (hk && hk.sub) || '';
    } catch { ok = true; }
    const flat = M.flatBeats(d);
    els.end.hidden = !flat.length;
    els.end.classList.toggle('is-warn', !ok);
    els.end.replaceChildren(
      iconNode('hook'),
      h('span', null, ok ? (hookSub ? hookSub + '，下一集要接住它。' : '停在一句话上，下一集要接住它。') : '结尾像是平着收的' + (hookSub ? '（' + hookSub + '）' : '') + '，最好停在一句问话、一个危险或没说完的秘密上。'),
      h('button', { class: 'sc-end__go', type: 'button', dataset: { act: 'goto-last' } }, '去最后一条'));
  }

  // ───────── 场和条：就地更新 ─────────
  function renderDoc() {
    const d = V.doc;
    if (!d || !els) return;
    // 这一集变成只读了（比如别的窗口定稿了）还开着打字框：收起来，免得接着打的字进不了稿子又被丢掉
    if (edit && V.readOnly) exitEdit({ silent: true });
    suppressBlur++;
    try {
      renderBanner();
      renderHeader();
      renderDur();
      if (V.kit) V.kit.render();
      const ro = V.readOnly;
      const st = V.settings;
      const vis = M.visibleSuggestions(d);
      const nctx = nameCtx();
      const tagMap = M.tagClassMap(d);
      const pendByBeat = new Map();
      for (const p of V.pending.values()) { if (!pendByBeat.has(p.beatId)) pendByBeat.set(p.beatId, []); pendByBeat.get(p.beatId).push(p); }
      const ctx = { ro, st, vis, whoMap: nctx.whoMap, avs: nctx.avs, tagMap, pendByBeat };
      const seenScenes = new Set();
      const seenBeats = new Set();
      const wantScenes = [];
      let no = 0;
      (d.scenes || []).forEach((sc, si) => {
        seenScenes.add(sc.id);
        let rec = sceneEls.get(sc.id);
        if (!rec) rec = makeScene(sc.id);
        updateSceneHead(rec, sc, si, ctx);
        const want = [];
        const beats = sc.beats || [];
        for (const b of beats) {
          no++;
          seenBeats.add(b.id);
          let br = beatEls.get(b.id);
          if (!br) br = makeBeat(b.id);
          updateBeat(br, b, no, ctx);
          want.push(br.el, br.ins);
        }
        if (!beats.length) want.push(rec.emptyHint);
        rec.emptyHint.hidden = ro;
        placeChildren(rec.list, want);
        wantScenes.push(rec.el);
      });
      placeChildren(els.scenes, wantScenes);
      for (const id of [...sceneEls.keys()]) if (!seenScenes.has(id)) sceneEls.delete(id);
      for (const id of [...beatEls.keys()]) if (!seenBeats.has(id)) beatEls.delete(id);
      if (edit && !seenBeats.has(edit.beatId)) { edit = null; }
      renderFooter();
    } finally {
      suppressBlur--;
    }
    // 挪位置时打字框丢了焦点：放回去
    if (edit && edit.ta.isConnected && document.activeElement !== edit.ta && !document.querySelector('#layer > .mask')) {
      const { start, end } = edit.sel || { start: edit.ta.selectionStart, end: edit.ta.selectionEnd };
      suppressBlur++;
      edit.ta.focus({ preventScroll: true });
      try { edit.ta.setSelectionRange(start, end); } catch { /* 没关系 */ }
      suppressBlur--;
    }
  }

  // 只挪位置不对的元素；焦点所在的那个元素不挪（挪了会丢焦点、丢输入法），把挡在它前面的先拿开
  function placeChildren(parent, wanted) {
    const active = document.activeElement;
    const prot = active && active !== document.body ? wanted.find((n) => n.contains(active)) : null;
    const hold = document.createDocumentFragment();
    let cursor = parent.firstChild;
    for (const node of wanted) {
      if (node === cursor) { cursor = cursor.nextSibling; continue; }
      if (node === prot && prot.parentNode === parent) {
        while (cursor && cursor !== prot) { const nx = cursor.nextSibling; hold.appendChild(cursor); cursor = nx; }
        cursor = prot.nextSibling;
        continue;
      }
      parent.insertBefore(node, cursor);
    }
    while (cursor) { const nx = cursor.nextSibling; parent.removeChild(cursor); cursor = nx; }
  }

  function makeScene(id) {
    const head = h('header', { class: 'sc-scene__head' });
    const list = h('div', { class: 'sc-scene__beats' });
    const emptyHint = h('div', { class: 'sc-scene__empty' },
      h('button', { class: 'btn ghost sm', type: 'button', dataset: { act: 'scene-add-first', sid: id } }, iconNode('plus'), '这一场还没有条，加一条'));
    const el = h('section', { class: 'sc-scene', dataset: { sid: id } }, head, list);
    const rec = { el, head, list, emptyHint, sig: null, parts: null };
    sceneEls.set(id, rec);
    return rec;
  }

  function sceneSum(sc, st) {
    return { text: (sc.beats || []).length + ' 条', title: '约 ' + fmtSec(M.sceneSec(sc, st)) };
  }

  function updateSceneHead(rec, sc, si, ctx) {
    const sum = sceneSum(sc, ctx.st);
    const sig = JSON.stringify([si, sc.io, sc.place, sc.time, sc.tag, ctx.ro, ctx.tagMap.get(sc.tag) || '']);
    const setSum = () => { rec.parts.sum.textContent = sum.text; rec.parts.sum.title = sum.title; };
    if (rec.sig === sig && rec.parts) { setSum(); return; }
    // 正在改地点：只改别的
    if (rec.parts && rec.head.contains(document.activeElement)) {
      rec.parts.no.textContent = '场 ' + (si + 1);
      setSum();
      return;
    }
    rec.sig = sig;
    const ro = ctx.ro;
    const no = h('span', { class: 'sc-scene__no' }, '场 ' + (si + 1));
    const place = h('input', { class: 'sc-scene__seg sc-scene__place', 'aria-label': '场 ' + (si + 1) + ' 的地点', placeholder: '地点', readOnly: ro, dataset: { sid: sc.id } });
    place.value = sc.place || '';
    // 宽度按字数算（每个字带 .08em 字距），最宽 14em；再长末尾是省略号，鼠标放上去看全名
    const fit = () => { place.style.width = Math.max(3, Math.min(14, [...place.value].length * 1.08 + 1)) + 'em'; place.title = place.value; };
    fit();
    place.addEventListener('input', () => { fit(); V.typeSceneField(sc.id, 'place', place.value); });
    place.addEventListener('change', () => V.commitStep('改地点'));
    place.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); place.blur(); } });
    // 内外、时间：认得出来的画图标，认不出来的照写字
    const ioIc = L.sceneIoIcon(sc.io);
    const ioName = ioIc === 'indoor' ? '内景' : ioIc === 'outdoor' ? '外景' : sc.io;
    const ioTip = sc.io ? ioName + (ro ? '' : '，点一下改') : '内景还是外景，点一下选';
    const io = h('button', { class: ['sc-scene__seg', !sc.io && 'is-unset'], type: 'button', disabled: ro, title: ioTip, 'aria-label': ioTip, dataset: { act: 'scene-io', sid: sc.id } },
      ioIc ? iconNode(ioIc) : sc.io || h('span', { class: 'faint' }, '内/外'));
    const tmIc = L.sceneTimeIcon(sc.time);
    const tmTip = sc.time ? sc.time + (ro ? '' : '，点一下改') : '什么时候，点一下选';
    const time = h('button', { class: ['sc-scene__seg', !sc.time && 'is-unset'], type: 'button', disabled: ro, title: tmTip, 'aria-label': tmTip, dataset: { act: 'scene-time', sid: sc.id } },
      tmIc ? iconNode(tmIc) : sc.time || h('span', { class: 'faint' }, '时间'));
    const tag = sc.tag ? h('button', { class: ['g-chip', ctx.tagMap.get(sc.tag)], type: 'button', disabled: ro, title: '时空线标签，点一下改', dataset: { act: 'scene-tag', sid: sc.id } }, sc.tag) : null;
    const sumEl = h('span', { class: 'sc-scene__sum', title: sum.title }, sum.text);
    const more = ro ? null : h('button', { class: 'btn ghost btn--icon sm sc-scene__more', type: 'button', 'aria-label': '场 ' + (si + 1) + ' 的更多操作', title: '这一场的更多操作', dataset: { act: 'scene-menu', sid: sc.id } }, iconNode('more'));
    rec.head.replaceChildren(...[no, place, io, time, tag, h('span', { class: 'sc-scene__rule', 'aria-hidden': 'true' }), sumEl, more].filter(Boolean));
    rec.parts = { no, sum: sumEl };
  }

  function makeBeat(id) {
    const el = h('div', { class: 'sc-beat', tabindex: '0', dataset: { bid: id } });
    const ins = h('div', { class: 'sc-insert' }, h('button', { class: 'sc-insert__btn', type: 'button', title: '在这里加一条', 'aria-label': '在这里加一条', dataset: { act: 'insert', bid: id } }, '＋'));
    const br = { el, ins, sig: null, head: null, body: null, lines: null, cards: null };
    beatEls.set(id, br);
    return br;
  }

  function beatSig(b, no, ctx) {
    const gs = (ctx.vis.get(b.id) || []).map((g) => [g.id, g.kind, g.newText, g.oldText, g.label, g.why, g.warn]);
    const ps = (ctx.pendByBeat.get(b.id) || []).map((p) => [p.jobId, p.state, p.error, p.label]);
    const names = M.displayLines(b.text).filter((l) => l.who).map((l) => [ctx.whoMap.get(l.who) || '', ctx.avs.get(l.who) || '']);
    return JSON.stringify([b.text, b.sec, b.src, b.fidelity, b.origin, b.locked, no, ctx.ro, gs, ps, names, ctx.st.beatWarnSec, ctx.st.beatMaxSec, ctx.st.speechRate, ctx.st.actionChars, ctx.st.actionSec, ctx.st.subtitleSec, V.chapterNo(b.src)]);
  }

  function updateBeat(br, b, no, ctx) {
    const sig = beatSig(b, no, ctx);
    const editing = edit && edit.beatId === b.id;
    br.el.className = ['sc-beat', b.origin === 'ai' && 'is-ai', b.locked && 'is-locked', (editing || V.focusBeatId === b.id && edit) && 'is-on'].filter(Boolean).join(' ');
    if (br.sig === sig) return;
    br.sig = sig;
    br.el.setAttribute('aria-label', '第 ' + no + ' 条');
    const head = headEl(b, no, ctx);
    const cards = cardsEl(b, ctx);
    if (editing && br.body) {
      // 正在打字：打字框和插字条不动，只换卡片头（条号、时长、工具）和建议卡
      br.head.replaceWith(head);
      br.head = head;
      br.cards.replaceWith(cards);
      br.cards = cards;
      // 稿子里这一条变了（别的窗口、照改建议）：框里的字都已交进稿子的，跟着换；框里还有没交进去的字就不动（交给 SyncDoc 的冲突流程）
      const ta = edit.ta;
      const nt = b.text || '';
      if (nt !== ta.value && ta.value === edit.startText) {
        const s = ta.selectionStart; const e = ta.selectionEnd;
        ta.value = nt;
        edit.startText = nt;
        autosize(ta);
        try { ta.setSelectionRange(Math.min(s, nt.length), Math.min(e, nt.length)); } catch { /* 没关系 */ }
      }
      return;
    }
    const lines = linesEl(b, ctx);
    const body = h('div', { class: 'sc-beat__body' }, lines, cards);
    br.el.replaceChildren(head, body);
    br.head = head; br.body = body; br.cards = cards; br.lines = lines;
  }

  // 卡片头：条号牌（拖动的把手）、锁、AI 小圆点、新编；右边 让 AI 改 / 看原著 / ⋯、时长
  function headEl(b, no, ctx) {
    const si = M.beatSecInfo(b, ctx.st);
    const kids = [h('span', { class: 'sc-beat__no', title: ctx.ro ? null : '按住拖动可以换位置', dataset: { bid: b.id, drag: ctx.ro ? null : '1' }, 'aria-hidden': 'true' }, String(no))];
    if (b.locked) kids.push(h('span', { class: 'sc-beat__lock', title: '锁着：AI 重写、改写都不会动这一条' }, iconNode('lock')));
    // 人一动过 live() 就摘掉 .is-ai，小圆点跟着藏起来（样式里认 .is-ai）
    if (b.origin === 'ai') kids.push(h('span', { class: 'sc-beat__ai', title: 'AI 写的，你还没动过' }));
    if (b.fidelity === 'new') kids.push(h('span', { class: 'sc-beat__new', title: '原著里没有这一条，是新编的' }, '新编'));
    kids.push(h('span', { class: 'sc-beat__gap' }));
    if (!ctx.ro) {
      const n = b.src ? V.chapterNo(b.src) : null;
      kids.push(h('div', { class: 'sc-beat__tools' },
        h('button', { class: 'btn ghost btn--icon sm', type: 'button', disabled: b.locked, 'aria-label': '让 AI 改这一条', title: b.locked ? '这一条锁着，先解锁再让 AI 改' : '让 AI 改这一条（Ctrl+K）', dataset: { act: 'rewrite', bid: b.id } }, iconNode('spark')),
        h('button', { class: 'btn ghost btn--icon sm', type: 'button', disabled: !b.src, 'aria-label': '看原著', title: b.src ? (n ? '出自第 ' + n + ' 章，点开对照' : '看原著出处') : '原著里没有这一条', dataset: { act: 'source', bid: b.id } }, iconNode('book')),
        h('button', { class: 'btn ghost btn--icon sm', type: 'button', 'aria-label': '第 ' + no + ' 条的更多操作', title: '更多操作', dataset: { act: 'beat-menu', bid: b.id } }, iconNode('more'))));
    }
    kids.push(h('button', {
      class: ['sc-beat__sec', si.over && 'is-over', si.over2 && 'is-over2', si.manual && !si.empty && 'is-manual'], type: 'button', disabled: ctx.ro || si.empty,
      title: secTitle(si, ctx.st),
      dataset: { act: 'sec', bid: b.id },
    }, iconNode('clock'), h('span', { class: 'sc-beat__sect' }, L.secText(si.label))));
    return h('div', { class: 'sc-beat__gutter sc-beat__head' }, kids);
  }

  function secTitle(si, st) {
    if (si.empty) return '空的一条，不算时长。写上字以后按字数估';
    const base = si.manual ? '你定的 ' + si.sec + ' 秒' : '按字数估，约 ' + si.sec + ' 秒';
    return base + '。' + (si.over2 ? '超过 ' + st.beatMaxSec + ' 秒，一条拍不完，拆成两条吧' : si.over ? '偏长（超过 ' + st.beatWarnSec + ' 秒）' : si.manual ? '点一下改' : '点一下自己定');
  }

  function cardsEl(b, ctx) {
    const kids = [];
    for (const p of ctx.pendByBeat.get(b.id) || []) kids.push(pendingCard(p));
    for (const g of ctx.vis.get(b.id) || []) kids.push(suggCard(g, b, { readOnly: ctx.ro }));
    return h('div', { class: 'sc-cards' }, kids);
  }

  function linesEl(b, ctx) {
    const lines = M.displayLines(b.text);
    const el = h('div', { class: ['sc-lines', !lines.length && 'is-empty'], 'data-ph': ctx.ro ? '（空）' : '点这里写这一条' });
    for (const ln of lines) el.appendChild(lineEl(ln, ctx));
    return el;
  }

  function renderBeat(beatId) {
    if (layout !== 'doc') return;
    renderDoc();
  }

  // ───────── 打字框 ─────────
  // 点在卡片上哪儿 → 这一条原文里的光标位置。一行里显示的只是正文（「名字：」「△ 」这些记号换成了头像和图标），
  // 所以只量 .ln__t 里点到第几个字，再交给 look.lineCaret 加回原文前面的记号；点在头像、图标、演法上 → 正文开头，点在 OS 小字、行尾 → 行尾
  function caretFromEvent(e, b, linesNode) {
    const text = String(b.text || '');
    let node = null; let off = 0;
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(e.clientX, e.clientY);
      if (p) { node = p.offsetNode; off = p.offset; }
    } else if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (r) { node = r.startContainer; off = r.startOffset; }
    }
    const lnOf = (n) => (n ? (n.nodeType === 1 ? n : n.parentNode).closest('.ln') : null);
    let p = lnOf(node);
    if (!p || !linesNode.contains(p)) {
      // 量不到字，但点在某一行上（比如点在头像、图标上）：按点的那个元素算
      const tp = lnOf(e.target);
      if (tp && linesNode.contains(tp)) { p = tp; node = e.target; off = 0; }
    }
    if (!p || !linesNode.contains(p)) {
      // 点在两行之间或空白处：取上下最近的那一行的末尾
      const ps = [...linesNode.querySelectorAll('.ln')];
      if (!ps.length) return text.length;
      let best = ps[ps.length - 1]; let bestD = Infinity;
      for (const x of ps) {
        const r = x.getBoundingClientRect();
        const dd = e.clientY < r.top ? r.top - e.clientY : e.clientY > r.bottom ? e.clientY - r.bottom : 0;
        if (dd < bestD) { bestD = dd; best = x; }
      }
      const li = Number(best.dataset.li);
      const raw = text.split('\n')[li] || '';
      return M.lineStartOffset(text, li) + L.lineCaret(raw, 0, 0, 'after');
    }
    const li = Number(p.dataset.li);
    const raw = text.split('\n')[li] || '';
    const start = M.lineStartOffset(text, li);
    const t = p.querySelector('.ln__t');
    if (!t) return start + L.lineCaret(raw, 0, 0, 'after');
    const shown = t.textContent.length;
    let side = 'after';
    let n = 0;
    try {
      const rt = document.createRange();
      rt.selectNodeContents(t);
      const cmp = rt.comparePoint(node, off);
      if (cmp === 0) {
        const rng = document.createRange();
        rng.setStart(t, 0);
        rng.setEnd(node, off);
        n = rng.toString().length;
        side = 'text';
      } else side = cmp < 0 ? 'before' : 'after';
    } catch {
      side = 'after';
    }
    return start + L.lineCaret(raw, shown, n, side);
  }

  function enterEdit(beatId, { caret = 'end', end = null, scroll: doScroll = false } = {}) {
    if (V.readOnly || layout !== 'doc') return false;
    if (edit && edit.beatId === beatId && edit.ta.isConnected) {
      setCaret(edit.ta, caret, end);
      edit.ta.focus({ preventScroll: true });
      return true;
    }
    if (edit) exitEdit({ silent: false });
    const hit = M.findBeat(V.doc, beatId);
    const br = beatEls.get(beatId);
    if (!hit || !br || !br.body) return false;
    const b = hit.beat;
    const ta = h('textarea', { class: 'sc-edit', rows: 1, spellcheck: 'false', 'aria-label': '第 ' + hit.no + ' 条' });
    ta.value = b.text || '';
    autosize(ta);
    const y0 = br.el.getBoundingClientRect().top;
    br.lines.replaceWith(ta);
    // 插字条（F 做的 V.kit）跟着打字框走：放进正在改的这张卡片，紧挨着打字框
    if (V.kit && V.kit.el) ta.after(V.kit.el);
    edit = { beatId, ta, startText: b.text || '', sel: null };
    br.el.classList.add('is-on');
    wireEditor(ta, beatId);
    suppressBlur++;
    ta.focus({ preventScroll: true });
    suppressBlur--;
    setCaret(ta, caret, end);
    // 换成打字框以后页面不能跳（分屏开着时由分屏管：卡片撑着最小高度，换了框也还在这一屏）
    const dy = br.el.getBoundingClientRect().top - y0;
    if (dy && !paged()) scroll.scrollTop += dy;
    if (doScroll) scrollIntoViewIfNeeded(br.el, doScroll === 'nearest');
    V.setFocusBeat(beatId);
    if (V.kit) V.kit.render();
    return true;
  }

  function setCaret(ta, caret, end) {
    const len = ta.value.length;
    let s = caret === 'end' ? len : caret === 'start' ? 0 : Math.max(0, Math.min(len, Number(caret) || 0));
    let e2 = end == null ? s : Math.max(s, Math.min(len, end));
    try { ta.setSelectionRange(s, e2); } catch { /* 没关系 */ }
  }

  function wireEditor(ta, beatId) {
    ta.addEventListener('input', () => {
      V.tabState = V.tabState && V.tabState.beatId === beatId ? V.tabState : null;
      V.typeText(beatId, ta.value);
      // 交进稿子了：记下框里和稿子最后一次对上的字（别处再改这一条，框里就跟着换）
      const hit = edit && edit.ta === ta && V.doc ? M.findBeat(V.doc, beatId) : null;
      if (hit && (hit.beat.text || '') === ta.value) edit.startText = ta.value;
    });
    ta.addEventListener('keydown', (e) => onEditorKeydown(V, e, ta, beatId));
    ta.addEventListener('select', () => rememberSel());
    ta.addEventListener('keyup', () => rememberSel());
    ta.addEventListener('mouseup', () => rememberSel());
    ta.addEventListener('paste', (e) => onPaste(e, ta, beatId));
    ta.addEventListener('blur', () => {
      rememberSel();
      if (suppressBlur) return;
      setTimeout(() => {
        if (!edit || edit.ta !== ta) return;
        if (document.activeElement === ta) return;
        if (V.selbar.contains(document.activeElement)) return;
        if (V.kit && V.kit.el && V.kit.el.contains(document.activeElement)) return;   // 点插字条上的按钮不算写完
        if (!document.hasFocus()) return;         // 切到别的窗口不算写完
        exitEdit({ silent: false });
      }, 0);
    });
    function rememberSel() {
      if (!edit || edit.ta !== ta) return;
      edit.sel = { start: ta.selectionStart, end: ta.selectionEnd };
      V.lastCaret = { beatId, start: ta.selectionStart, end: ta.selectionEnd };
    }
  }

  // 粘贴：永远只贴纯文字；像好几条就问一句要不要拆
  function onPaste(e, ta, beatId) {
    const dt = e.clipboardData;
    if (!dt) return;
    e.preventDefault();
    const text = String(dt.getData('text/plain') || '').replace(/\r\n?/g, '\n');
    if (!text) return;
    const start = ta.selectionStart;
    insertAtCursor(ta, text);
    const parts = M.splitPasted(text);
    if (!parts) return;
    toast('贴进来的像是好几条', { ms: 8000, action: { label: '拆成 ' + parts.length + ' 条', fn: () => {
      const cur = M.findBeat(V.doc, beatId);
      if (!cur || String(cur.beat.text || '').slice(start, start + text.length) !== text) { toast('这一条后来又改过了，拆不准。可以用 ⋯ 菜单里的「从光标处拆成两条」。'); return; }
      exitEdit({ silent: true });
      const added = V.mutate('拆成 ' + parts.length + ' 条', (d) => { const r = M.splitBeatByPaste(d, beatId, start, text.length, parts); return r.length ? r : null; });
      if (added && added.length) scrollToBeat(added[added.length - 1].id, { flash: true, nearest: true });
    } } });
  }

  function exitEdit({ silent = false, focusBeat: fb = false } = {}) {
    if (!edit) return;
    const { beatId, ta } = edit;
    edit.sel = { start: ta.selectionStart, end: ta.selectionEnd };
    V.lastCaret = { beatId, start: ta.selectionStart, end: ta.selectionEnd };
    // 先把框里的字交给稿子（正常情况下 input 已经交过了）；框里还是进来时的字 = 人没打过，不写回（免得把别处的改动盖掉）
    if (V.doc && !V.readOnly && ta.value !== edit.startText) {
      const hit = M.findBeat(V.doc, beatId);
      if (hit && hit.beat.text !== ta.value) V.typeText(beatId, ta.value);
    }
    edit = null;
    V.tabState = null;
    V.selbar.hide();
    // 改完一条离开打字框也算一步
    if (V.doc) {
      const hit = M.findBeat(V.doc, beatId);
      V.commitStep(hit ? '改第 ' + hit.no + ' 条' : '改字');
    }
    // 插字条只在正在改的卡片里有
    if (V.kit && V.kit.el && V.kit.el.parentNode) V.kit.el.remove();
    const br = beatEls.get(beatId);
    if (br) {
      br.sig = null;
      if (ta.isConnected && layout === 'doc' && V.doc) {
        const hit = M.findBeat(V.doc, beatId);
        if (hit) {
          suppressBlur++;
          const n = nameCtx();
          const lines = linesEl(hit.beat, { ro: V.readOnly, whoMap: n.whoMap, avs: n.avs });
          const hadFocus = document.activeElement === ta;
          ta.replaceWith(lines);
          br.lines = lines;
          br.el.classList.remove('is-on');
          if (fb || hadFocus) br.el.focus({ preventScroll: true });
          suppressBlur--;
        }
      }
    }
    if (!silent && layout === 'doc') renderDoc();
    if (V.kit) V.kit.render();
  }

  function syncEditText() {
    if (!edit || !V.doc || edit.ta.value === edit.startText) return;
    const hit = M.findBeat(V.doc, edit.beatId);
    if (hit && hit.beat.text !== edit.ta.value && !V.readOnly) V.typeText(edit.beatId, edit.ta.value);
  }

  function caret() {
    if (!edit) return null;
    return { start: edit.ta.selectionStart, end: edit.ta.selectionEnd };
  }

  // 往正在编辑的那一条的光标处插字；line：不在行首就先换行
  function insertText(text, { line = true } = {}) {
    if (V.readOnly) return false;
    if (!edit || !edit.ta.isConnected) {
      // 没在编辑：进最近碰过的那一条（或最后一条）的末尾
      const id = V.focusBeatId && M.findBeat(V.doc, V.focusBeatId) ? V.focusBeatId : (M.flatBeats(V.doc).slice(-1)[0] || {}).beat?.id;
      if (!id || !enterEdit(id, { caret: V.lastCaret && V.lastCaret.beatId === id ? V.lastCaret.start : 'end' })) return false;
    }
    const ta = edit.ta;
    if (document.activeElement !== ta) ta.focus({ preventScroll: true });
    let t = text;
    if (line) {
      const info = M.lineStartInfo(ta.value, ta.selectionStart);
      if (!info.atStart) t = '\n' + t;
    }
    insertAtCursor(ta, t);
    return true;
  }

  // ───────── 打字时只更新这一条的时长、这一场的合计、色带、浮条 ─────────
  const liveRest = debounce(() => {
    if (V.toolbar) V.toolbar.update();
    if (V.eplist && V.eplist.renderCurrent) V.eplist.renderCurrent();
    if (V.kit) V.kit.render();
    if (layout === 'doc' && els && V.doc) { renderDur(); renderFooter(); }
    V.emit('script');
  }, 150);
  function live(beatId, { originChanged = false } = {}) {
    const br = beatEls.get(beatId);
    const hit = V.doc && M.findBeat(V.doc, beatId);
    if (br && hit) {
      const st = V.settings;
      const si = M.beatSecInfo(hit.beat, st);
      const secBtn = br.head && br.head.querySelector('.sc-beat__sec');
      if (secBtn) {
        const t = secBtn.querySelector('.sc-beat__sect');
        if (t) t.textContent = L.secText(si.label);
        secBtn.classList.toggle('is-over', si.over);
        secBtn.classList.toggle('is-over2', si.over2);
        secBtn.classList.toggle('is-manual', si.manual && !si.empty);
        secBtn.disabled = V.readOnly || si.empty;
        secBtn.title = secTitle(si, st);
      }
      if (originChanged) br.el.classList.remove('is-ai');
      const rec = sceneEls.get(hit.scene.id);
      if (rec && rec.parts) { const s = sceneSum(hit.scene, st); rec.parts.sum.textContent = s.text; rec.parts.sum.title = s.title; }
    }
    liveRest();
  }

  function updatePending(p) {
    if (layout !== 'doc') return;
    const card = scroll.querySelector('.sc-sugg[data-job="' + CSS.escape(p.jobId) + '"]');
    if (card && card.classList.contains('is-pending')) updatePendingCard(card, p);
    else renderDoc();
  }

  // ───────── 滚动、闪一下、键盘走到条上 ─────────
  // 上面让出粘着的场景头，下面让出浮着的浮条。分屏开着：翻到这一条所在的那一屏（V.screens.reveal）
  function scrollIntoViewIfNeeded(el, nearest) {
    if (paged()) { V.screens.reveal(el, { smooth: false }); return; }
    const r = el.getBoundingClientRect();
    const sr = scroll.getBoundingClientRect();
    const top = sr.top + 50;
    const bottom = sr.bottom - 80;
    if (r.top < top || r.bottom > bottom) {
      if (nearest && r.height < bottom - top) {
        const dy = r.top < top ? r.top - top : r.bottom - bottom;
        scroll.scrollTop += dy;
      } else {
        el.scrollIntoView({ block: 'center' });
      }
    }
  }
  function scrollToBeat(beatId, { flash = true, nearest = false } = {}) {
    if (layout !== 'doc') return;
    renderDoc();
    const br = beatEls.get(beatId);
    if (!br) return;
    if (paged()) V.screens.reveal(br.el, { smooth: !nearest });
    else if (nearest) scrollIntoViewIfNeeded(br.el, true);
    else br.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (flash) {
      br.el.classList.remove('is-flash');
      void br.el.offsetWidth;
      br.el.classList.add('is-flash');
      setTimeout(() => br.el.classList.remove('is-flash'), 1300);
    }
  }
  function focusBeat(beatId) {
    const br = beatEls.get(beatId);
    if (br) { br.el.focus({ preventScroll: true }); scrollIntoViewIfNeeded(br.el, true); }
  }

  // ───────── 自己定时长的小框 ─────────
  function openSecPop(beatId, anchor) {
    closeSecPop();
    const hit = V.doc && M.findBeat(V.doc, beatId);
    if (!hit || V.readOnly) return;
    const br = beatEls.get(beatId);
    const btn = anchor || (br && br.head && br.head.querySelector('.sc-beat__sec'));
    const si = M.beatSecInfo(hit.beat, V.settings);
    const input = h('input', { class: 'input input--sm input--num', type: 'number', min: 1, max: 600, step: 1, 'aria-label': '秒数' });
    input.value = String(si.sec);
    const apply = () => {
      const v = Math.round(Number(input.value));
      if (!Number.isFinite(v) || v < 1) { input.focus(); return; }
      closeSecPop();
      V.setSec(beatId, v);
    };
    const pop = h('div', { class: 'pop pop--form', role: 'dialog', 'aria-label': '第 ' + hit.no + ' 条多长' },
      h('div', { class: 'pop__label', style: 'padding:0' }, '第 ' + hit.no + ' 条多长'),
      h('div', { class: 'row' }, input, h('span', { class: 'muted' }, '秒'), h('span', { class: 'spacer' }), h('button', { class: 'btn zhu sm', type: 'button', onClick: apply }, '好')),
      h('button', { class: 'btn sm', type: 'button', onClick: () => { closeSecPop(); V.setSec(beatId, null); } }, '按字数估（约 ' + si.estimate + ' 秒）'),
      h('div', { class: 'field__hint' }, si.manual ? '现在是你定的时长。' : '现在是按字数估的。'));
    pop.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSecPop(true); }
      else if (e.key === 'Enter') { e.preventDefault(); apply(); }
    });
    document.body.appendChild(pop);
    const r = (btn || br.el).getBoundingClientRect();
    const pw = pop.offsetWidth; const ph = pop.offsetHeight;
    let left = Math.max(8, Math.min(r.right - pw, window.innerWidth - pw - 8));
    let top = r.bottom + 4;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 4);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
    const onDown = (e) => { if (!pop.contains(e.target)) closeSecPop(); };
    setTimeout(() => document.addEventListener('mousedown', onDown, true), 0);
    secPop = { pop, onDown, btn };
    requestAnimationFrame(() => { input.focus(); input.select(); });
  }
  function closeSecPop(restore) {
    if (!secPop) return;
    secPop.pop.remove();
    document.removeEventListener('mousedown', secPop.onDown, true);
    if (restore && secPop.btn && secPop.btn.isConnected) secPop.btn.focus();
    secPop = null;
  }

  // ───────── 事件代理（稿纸和页头一套：色带的一段、提示条上的按钮、原著第几章都在页头里） ─────────
  function onClick(e) {
    const t = e.target;
    if (V.kit && V.kit.el && V.kit.el.contains(t)) return;   // 插字条自己管自己的按钮
    const actEl = t.closest && t.closest('[data-act]');
    if (actEl && (scroll.contains(actEl) || head.contains(actEl)) && !actEl.disabled) { onAct(actEl.dataset.act, actEl, e); return; }
    const lines = t.closest && t.closest('.sc-lines');
    if (lines && !V.readOnly) {
      const beatEl = lines.closest('.sc-beat');
      const id = beatEl && beatEl.dataset.bid;
      const hit = id && M.findBeat(V.doc, id);
      if (!hit) return;
      // 拖选了一段字（想复制）就不进打字框
      const sel = window.getSelection && window.getSelection();
      if (sel && !sel.isCollapsed && lines.contains(sel.anchorNode)) return;
      enterEdit(id, { caret: caretFromEvent(e, hit.beat, lines) });
    }
  }
  scroll.addEventListener('click', onClick);
  head.addEventListener('click', onClick);

  function onAct(act, el, e) {
    const bid = el.dataset.bid;
    const sid = el.dataset.sid;
    switch (act) {
      case 'insert': V.addBeatAfter(bid); break;
      case 'rewrite': V.askRewrite(bid, { selection: V.lastCaret && V.lastCaret.beatId === bid && V.lastCaret.end > V.lastCaret.start ? V.lastCaret : null }); break;
      case 'source': V.showSource(bid); break;
      case 'beat-menu': V.openBeatMenu(bid, el); break;
      case 'sec': openSecPop(bid, el); break;
      case 'dur-seg': scrollToBeat(bid); break;
      case 'scene-menu': V.openSceneMenu(sid, el); break;
      case 'scene-io': V.pickSceneIo(sid, el); break;
      case 'scene-time': V.pickSceneTime(sid, el); break;
      case 'scene-tag': V.editSceneTag(sid); break;
      case 'scene-add-first': V.addBeatAtSceneStart(sid); break;
      case 'add-beat-end': V.addBeatAfter(null); break;
      case 'add-scene-end': V.addSceneAfter(V.doc && V.doc.scenes.length ? V.doc.scenes[V.doc.scenes.length - 1].id : null); break;
      case 'chapter': V.showChapter(el.dataset.cid); break;
      case 'goto-last': { const last = M.flatBeats(V.doc).slice(-1)[0]; if (last) scrollToBeat(last.beat.id); break; }
      case 'accept': V.acceptSuggestion(el.dataset.gid); break;
      case 'reject': V.rejectSuggestion(el.dataset.gid); break;
      case 'again': V.again(el.dataset.gid); break;
      case 'p-cancel': V.cancelJob(el.dataset.job); break;
      case 'p-retry': V.retryPending(el.dataset.job); break;
      case 'p-drop': V.dropPending(el.dataset.job); break;
      case 'unfinal': V.toggleFinal(); break;
      case 'w-cancel': if (V.writing) V.cancelJob(V.writing.jobId); break;
      case 'q-cancel': if (V.queuedWrite) V.cancelJob(V.queuedWrite.id); break;
      case 'w-resume': if (V.writing) V.resumeJob(V.writing.jobId); break;
      case 'q-resume': if (V.queuedWrite) V.resumeJob(V.queuedWrite.id); break;
      case 'w-retry': if (V.writing) { const id = V.writing.jobId; V.writing = null; render(); V.retryJob(id); } break;
      case 'w-drop': V.writing = null; render(); if (V.toolbar) V.toolbar.update(); if (V.eplist) V.eplist.render(); break;
      case 'write-this': V.writeThis(); break;
      case 'demo-rewrite': V.rewriteEpisode(); break;
      case 'write-myself': V.writeMyself(); break;
      default: break;
    }
  }

  // 条上（不在打字框里）的键盘：回车进去改，↑↓ 换条，Alt+↑↓ 挪位置
  scroll.addEventListener('keydown', (e) => {
    const t = e.target;
    if (!t.classList || !t.classList.contains('sc-beat') || e.isComposing) return;
    const id = t.dataset.bid;
    if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) { e.preventDefault(); if (!V.readOnly) enterEdit(id, { caret: 'end' }); return; }
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); V.moveBeat(id, e.key === 'ArrowUp' ? -1 : 1); return; }
    if (!e.altKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const flat = M.flatBeats(V.doc);
      const i = flat.findIndex((x) => x.beat.id === id);
      const j = i + (e.key === 'ArrowUp' ? -1 : 1);
      if (j >= 0 && j < flat.length) { e.preventDefault(); focusBeat(flat[j].beat.id); }
    }
  });
  scroll.addEventListener('focusin', (e) => {
    const b = e.target.closest && e.target.closest('.sc-beat');
    if (b && b.dataset.bid) V.setFocusBeat(b.dataset.bid);
  });

  return {
    el: scroll,
    head,
    get layout() { return layout; },
    render, renderHeader: () => { if (layout === 'doc') renderHeader(); else if (layout && layout.startsWith('unwritten')) { layout = null; render(); } },
    renderBanner: () => { if (layout === 'doc' || layout === 'plain') renderBanner(); else { layout = null; render(); } },
    renderBeat, live, updatePending, appendStream, resetStream,
    enterEdit, exitEdit, syncEditText, caret, insertText,
    focusBeat, scrollToBeat, openSecPop,
    get editing() { return edit ? { beatId: edit.beatId, ta: edit.ta } : null; },
    destroy() { closeSecPop(); },
  };
}

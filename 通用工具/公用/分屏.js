/* ============================================================
   公用 · 分屏（window.Screens）
   一屏最多摆几张卡片（默认 3 张），滚轮、PageDown / PageUp、页码上的两个箭头一下翻一屏；
   滚动只停在每一屏的开头（这一屏第一张卡片正好露在粘在顶上的那一条下面），拖滚动条停在半中间，停手后自己吸到最近的一屏。
   各页共用这一份：小说改编的「分集剧本」先用上，流水线各页以后也用它。这里只认「滚动的那个盒子」和「一张张卡片」，
   不认哪一页的类名；卡片之间夹着别的东西（场景头、加号空当、两张卡之间的连线）也照量出来的真实位置算。
   样子在 分屏.css（页码那一粒；推开的空白、末尾补的空白）。要先引 公用/界面.js（h()、图标）。

   用法：
     const scr = Screens.create({
       scroller,                 只有它滚
       items: () => [...],       要排的卡片元素，按顺序
       lead: (item) => el,       这一张另起一屏时从哪个元素开始往下推（可不给，默认它自己）
       breakBefore: (item) => b, true = 这一张一定另起一屏（可不给）
       free: (item) => b,        true = 这一张不撑最小高度（可不给；会在它身上标 data-scr-free，各页的 CSS 照它不写 min-height）
       extra: (item) => px,      这一张里「来了又走」的那一截有多高（AI 建议之类；可不给）：分组时不算，建议来了走了哪几张在一屏不变
       count: (item) => b,       false = 这一张不是卡片（空场的占位之类），页码上不数它（可不给，默认都数）
       per: 3,                   一屏最多几张
       inset: () => ({ top, bottom }),  滚动区顶上被粘住的东西盖掉多少像素、底下被浮条盖掉多少
       gap: 10,                  卡片之间的空当（像素；也可以给函数）
       unit: '条',               页码上用
       pagerHost: el,            页码那一粒挂在哪个元素里（得是定位了的元素）
       enabled: () => b,         false = 整个不分屏：最小高度、推开的空白、页码、滚轮和键盘的接管全部撤掉（可不给）
       onChange: (state) => {},  分屏变了、翻到别的屏了（可不给）
     });
     scr.refresh() / go(k, { smooth }) / next() / prev() / reveal(el, { smooth }) / state() / anchor() / pause() / resume() / destroy()
   各页的 CSS：卡片写 min-height: var(--scr-slot, 0px)。每张卡片身上由这里写 --scr-slot（这一屏的「水位」：三张短的撑到一样高正好一屏，
   有一张高的就把另外几张撑到正好填满，放不下第三张就各撑到 slot、下面留空）；滚动的盒子上的 --scr-slot 是标准的 slot，只作参考。
   分组按卡片本来的高（不撑时量的）算；正在卡片里打字时分组冻住，只重算水位和位置（这一屏可能暂时比一整屏高）。
   算法（不碰页面）：Screens.paginate、Screens.slotOf、Screens.levelOf，单元测试直接测它们。
   ============================================================ */
(function () {
'use strict';

const MIN_SLOT = 120;     // 一张卡片最少给多高；窗口矮了放不下三张就降成两张、一张
const WHEEL_STEP = 50;    // 滚轮攒够这么多才翻一屏（鼠标一格一般是 100）
const WHEEL_LOCK = 250;   // 翻了以后这么久不再翻
const SETTLE_MS = 120;    // 拖滚动条停手多久吸到最近的一屏

/* ---------- 算法（纯函数） ---------- */
// 一屏能放几张、每张最少多高：slot = floor((A − (per−1)×gap) / per)，小于 120 就少放一张
function slotOf(A, per, gap) {
  let p = Math.max(1, Math.floor(per) || 1);
  const g = Math.max(0, gap || 0);
  let slot = Math.floor((A - (p - 1) * g) / p);
  while (p > 1 && slot < MIN_SLOT) { p--; slot = Math.floor((A - (p - 1) * g) / p); }
  return { per: p, slot: Math.max(0, slot) };
}

// 一屏里不撑满的卡片撑到多高（「水位」）：这一屏 k 张卡片、能用的高 S（A 减掉卡片之间的空当）。
//   卡片本来的高度加起来已经 ≥ S：不撑（0；超过 S 的这一屏比一整屏高，在里面能滚）。
//   不然找 L，让 Σ max(本来的高, L) = S（free 的照本来的高）；最多撑到 slot，不往上多撑（放不下第三张的那一屏，下面留空）。
function levelOf(nats, frees, S, slot) {
  let sum = 0; let fixed = 0; const xs = [];
  for (let i = 0; i < nats.length; i++) { sum += nats[i]; if (frees && frees[i]) fixed += nats[i]; else xs.push(nats[i]); }
  if (!xs.length || sum >= S) return 0;
  xs.sort((a, b) => a - b);
  const rem = S - fixed;
  let rest = xs.reduce((a, b) => a + b, 0);
  let L = 0;
  for (let j = 0; j < xs.length; j++) {
    rest -= xs[j];                         // 前 j+1 张撑到 L，后面的照本来的高
    L = (rem - rest) / (j + 1);
    if (j + 1 === xs.length || L <= xs[j + 1]) break;
  }
  return Math.max(0, Math.min(slot, Math.floor(L)));
}

// 分屏：给一串卡片本来的高度（不撑最小高度时量的），算每一屏是哪几张、每张撑到多高、每一屏的头要往下推多少、末尾补多少空白。
//   heights[i]  第 i 张本来的高度
//   extras[i]   其中「来了又走」的那一截（AI 建议之类）：分组时不算它，排位置时照算。建议来了、走了，哪几张在一屏不变，这一屏只是变高
//   free[i]     true = 这一张不撑（照本来的高）
//   seps[i]     第 i 张的顶离上一张的底多远（没推开时的样子；默认 gap）；seps[0] = 第一张的顶离滚动内容最上面多远（默认 top）
//   breaks[i]   true = 这一张一定另起一屏
//   groups      [[first, last], …]：照这个分组不重新分（正在打字时冻住，只重算水位和位置）；对不上就照常分
//   H           滚动的盒子多高；top / bottom 顶上、底下被盖掉的；A 一屏能摆卡片的高度（默认 H − top − bottom）
//   per、gap    一屏最多几张、卡片之间的空当（算 slot 用）
//   after       最后一张的底到滚动内容最下面还有多少（结尾那些按钮、留白）
// 回 { per, slot, A, levels, screens: [{ first, last, level, start, end, push, tall, top, bottom }], tail, height }
//   levels[i] 第 i 张撑到的最小高度（free 的是 0）；level 这一屏的水位
//   start    这一屏停在哪（滚动位置）：这一屏第一张的顶 − top
//   end      这一屏能滚到哪：这一屏比一整屏高（tall）时比 start 大，在里面正常滚；不然就等于 start
//   push     这一屏的头要往下推多少（第一屏是 0）：正好落在「上一屏开头 + 一整屏」；
//            上一屏比一整屏高时推 bottom：上一屏滚到底时，下一屏一点都不露出来（不在浮条后面冒个头）
//   tail     最后一屏后面补多少空白，最后一屏也能滚到顶
function paginate(o) {
  const hs = (o && o.heights) || [];
  const n = hs.length;
  const H = Math.max(0, +o.H || 0);
  const top = Math.max(0, +o.top || 0);
  const bottom = Math.max(0, +o.bottom || 0);
  const gap = Math.max(0, +o.gap || 0);
  const A = o.A != null ? Math.max(0, +o.A) : Math.max(0, H - top - bottom);
  const fit = slotOf(A, o.per || 3, gap);
  const sep = (i) => (o.seps && o.seps[i] != null ? +o.seps[i] : i === 0 ? top : gap);
  const flag = (arr, i) => !!(arr && arr[i]);
  const nat = (i) => Math.max(0, +hs[i] || 0);
  const base = (i) => Math.max(0, nat(i) - Math.max(0, +(o.extras && o.extras[i]) || 0));
  const out = { per: fit.per, slot: fit.slot, A, levels: new Array(n).fill(0), screens: [], tail: 0, height: 0 };
  if (!n) return out;
  // 1. 分组：冻住的照旧；不然贪心——最多 per 张，从第一张的顶到最后一张的底（按不算「来了又走」那一截的高）不超过 A；breaks 一定另起
  let groups = null;
  if (Array.isArray(o.groups) && o.groups.length) {
    let next = 0; let okG = true;
    for (const g of o.groups) { if (!g || g[0] !== next || g[1] < g[0] || g[1] >= n) { okG = false; break; } next = g[1] + 1; }
    if (okG && next === n) groups = o.groups.map((g) => ({ first: g[0], last: g[1] }));
  }
  if (!groups) {
    groups = [];
    let g = null;
    for (let i = 0; i < n; i++) {
      if (g && !flag(o.breaks, i)) {
        const ext = g.ext + sep(i) + base(i);
        if (i - g.first < fit.per && ext <= A) { g.last = i; g.ext = ext; continue; }
      }
      g = { first: i, last: i, ext: base(i) };
      groups.push(g);
    }
  }
  // 2. 每一屏：水位、位置（推开的空白算进去）
  let prevBottom = 0;
  groups.forEach((gr, k) => {
    const nats = []; const frees = []; let seps = 0;
    for (let i = gr.first; i <= gr.last; i++) { nats.push(nat(i)); frees.push(flag(o.free, i)); if (i > gr.first) seps += sep(i); }
    const level = levelOf(nats, frees, A - seps, fit.slot);
    let ext = seps;
    for (let i = gr.first; i <= gr.last; i++) {
      const h = flag(o.free, i) ? nat(i) : Math.max(nat(i), level);
      if (!flag(o.free, i)) out.levels[i] = level;
      ext += h;
    }
    const natTop = k === 0 ? sep(0) : prevBottom + sep(gr.first);
    let push = 0;
    if (k > 0) {
      const prev = out.screens[k - 1];
      push = prev.tall ? bottom : Math.max(0, prev.start + H + top - natTop);
    }
    const cardTop = natTop + push;
    const start = k === 0 ? Math.max(0, cardTop - top) : cardTop - top;
    const bot = cardTop + ext;
    const end = Math.max(start, bot + bottom - H);
    out.screens.push({ first: gr.first, last: gr.last, level, start, end, push, tall: end > start, top: cardTop, bottom: bot });
    prevBottom = bot;
  });
  // 3. 结尾：最后一屏后面补够空白；结尾的东西一屏放不下，最后一屏就能在里面接着滚
  const last = out.screens[out.screens.length - 1];
  const contentEnd = prevBottom + Math.max(0, +o.after || 0);
  out.tail = Math.max(0, Math.ceil(last.start + H - contentEnd));
  last.end = Math.max(last.start, contentEnd - H);
  last.tall = last.end > last.start;
  out.height = contentEnd + out.tail;
  return out;
}

/* ---------- 页面上 ---------- */
const reduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
const editable = (t) => !!t && t.nodeType === 1 && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

function create(opts) {
  const sc = opts.scroller;
  const UI = window.UI;
  const per0 = opts.per || 3;
  const unit = opts.unit || '张';
  const gapOf = () => Math.max(0, +(typeof opts.gap === 'function' ? opts.gap() : opts.gap) || 0);
  const insetOf = () => { const r = (opts.inset && opts.inset()) || {}; return { top: Math.max(0, +r.top || 0), bottom: Math.max(0, +r.bottom || 0) }; };
  const isOn = () => (opts.enabled ? !!opts.enabled() : true);

  let on = false;
  let paused = 0;
  let dead = false;
  let items = [];               // 这一回排的卡片
  let screens = [];             // paginate 的 screens
  let inset = { top: 0, bottom: 0 };
  let H = 0;
  let cur = 0;                  // 现在在第几屏
  const screenOf = new Map();   // 卡片 → 第几屏
  const pushed = new Map();     // 推开的元素 → { push（写上去的 margin-top）, m（它原来的 margin-top） }
  let slotPx = null;
  let tailPx = 0;
  const slotted = new Set();    // 身上写了 --scr-slot 的卡片
  let counted = [];             // 第 i 张在页码上是第几（0 = 不数）
  let countTotal = 0;
  let lastSig = '';
  let anim = null;              // 正在平滑滚过去：{ to, k（去第几屏）, rel（落在那一屏开头往下多少：比一屏还高的那一屏里面）, until }
  let settleT = 0;
  let pointerDown = false;
  let wheel = { acc: 0, at: 0, lock: 0 };

  // ----- 页码那一粒 -----
  const btnUp = UI.h('button', { class: 'scr-pager__btn scr-pager__up', type: 'button', 'aria-label': '上一屏', title: '上一屏（PageUp）' }, UI.icon('chev-down'));
  const btnDown = UI.h('button', { class: 'scr-pager__btn scr-pager__down', type: 'button', 'aria-label': '下一屏', title: '下一屏（PageDown）' }, UI.icon('chev-down'));
  const txt = UI.h('span', { class: 'scr-pager__txt', 'aria-live': 'polite' });
  const pager = UI.h('div', { class: 'scr-pager', role: 'group', 'aria-label': '翻屏', hidden: true }, btnUp, txt, btnDown);
  pager.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });   // 点箭头时正在打字的框不丢焦点
  btnUp.addEventListener('click', () => prev({ smooth: true }));
  btnDown.addEventListener('click', () => next({ smooth: true }));
  if (opts.pagerHost) opts.pagerHost.appendChild(pager);

  // ----- 量 -----
  const baseY = () => sc.getBoundingClientRect().top + sc.clientTop - sc.scrollTop;   // 滚动内容最上面在屏幕上的位置
  const docOrder = (a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const affects = (lead, el) => lead === el || lead.contains(el) || !!(lead.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  const leadOf = (it) => (opts.lead && opts.lead(it)) || it;

  // 卡片没推开时的位置（量出来的减掉自己加的边距，不先清掉再量：清掉会让滚动位置被浏览器夹回去）
  function measure() {
    const b = baseY();
    const leads = [...pushed.keys()].filter((l) => l.isConnected).sort(docOrder);
    let j = 0; let shift = 0;
    const tops = []; const bots = [];
    for (const it of items) {
      while (j < leads.length && affects(leads[j], it)) { const p = pushed.get(leads[j]); shift += p.push - p.m; j++; }
      const r = it.getBoundingClientRect();
      tops.push(r.top - b - shift);
      bots.push(r.bottom - b - shift);
    }
    while (j < leads.length) { const p = pushed.get(leads[j]); shift += p.push - p.m; j++; }
    // 滚动内容最下面（不算末尾补的空白）
    let end = 0;
    for (const c of sc.children) {
      const r = c.getBoundingClientRect();
      if (!r.height && !r.width) continue;
      end = Math.max(end, r.bottom + (parseFloat(getComputedStyle(c).marginBottom) || 0) - b);
    }
    end += parseFloat(getComputedStyle(sc).paddingBottom) || 0;
    return { tops, bots, end: end - shift };
  }

  // 量卡片本来的高：卡片身上的 --scr-slot 先都写成 0，量完原样放回去，全在同一段同步代码里（浏览器来不及画，观察者也看不到变化）。
  // 卡片变矮时整页会变短，滚动位置可能被浏览器夹回去：量的时候末尾的空白先垫高到够用
  function measureNatural() {
    const st = sc.scrollTop;
    const keep = items.map((it) => it.style.getPropertyValue('--scr-slot'));
    sc.style.setProperty('--scr-tail', Math.ceil(st + sc.clientHeight + 16) + 'px');
    for (const it of items) it.style.setProperty('--scr-slot', '0px');
    const m = measure();
    m.extras = items.map((it) => Math.max(0, +(opts.extra ? opts.extra(it) : 0) || 0));
    items.forEach((it, i) => { if (keep[i]) it.style.setProperty('--scr-slot', keep[i]); else it.style.removeProperty('--scr-slot'); });
    sc.style.setProperty('--scr-tail', tailPx + 'px');
    if (Math.abs(sc.scrollTop - st) > 0.5) sc.scrollTop = st;
    return m;
  }

  function setVar(el, name, val) {
    if (val == null) { if (el.style.getPropertyValue(name)) el.style.removeProperty(name); return; }
    if (el.style.getPropertyValue(name) !== val) el.style.setProperty(name, val);
  }
  function unpush(lead) {
    lead.removeAttribute('data-scr-start');
    lead.style.removeProperty('--scr-push');
    pushed.delete(lead);
  }

  // ----- 撤掉：不留痕迹 -----
  function teardown() {
    for (const l of [...pushed.keys()]) unpush(l);
    for (const it of items) if (it.hasAttribute && it.hasAttribute('data-scr-free')) it.removeAttribute('data-scr-free');
    for (const it of slotted) it.style.removeProperty('--scr-slot');
    slotted.clear(); counted = []; countTotal = 0;
    setVar(sc, '--scr-slot', null);
    setVar(sc, '--scr-tail', null);
    sc.removeAttribute('data-scr-on');
    slotPx = null; tailPx = 0; lastSig = '';
    items = []; screens = []; screenOf.clear(); cur = 0;
    anim = null;
    clearTimeout(settleT);
    watchItems([]);
    pager.hidden = true;
    if (on) { on = false; emit(); }
  }

  // ----- 重排 -----
  function refresh() {
    if (dead) return;
    raf = 0;
    if (!isOn() || !sc.isConnected) { if (on || pushed.size || sc.hasAttribute('data-scr-on')) teardown(); return; }
    const wasOn = on;
    // 重排前记下要留在眼前的：焦点在某张卡片里就是它；不然是这一屏的第一张（在一屏里面滚到了半中间，记下滚了多少）
    // （焦点所在的卡片已经被人滚出去了——比如点过一张卡片、又翻到别的屏——就不拿它当准，免得 AI 来了建议一重排又被拽回去）
    const fresh = ((opts.items && opts.items()) || []).filter((x) => x && x.isConnected);
    const active = document.activeElement;
    let focusItem = active && sc.contains(active) ? fresh.find((it) => it.contains(active)) || null : null;
    if (focusItem && (!focusItem.isConnected || (on && !inBand(focusItem)))) focusItem = null;
    const typing = !!(focusItem && editable(active));
    const k0 = anim ? anim.k : indexAt(sc.scrollTop);
    const anchorItem = screens[k0] ? items[screens[k0].first] : null;
    const rel = screens[k0] ? sc.scrollTop - screens[k0].start : 0;
    // 正在某张卡片里打字、卡片还是原来那几张原来的顺序：分组冻住（打字的框不跳到别的屏），只重算水位和位置
    const same = fresh.length === items.length && fresh.every((x, i) => x === items[i]);
    const frozen = typing && same && screens.length ? screens.map((s) => [s.first, s.last]) : null;

    on = true;
    if (!sc.hasAttribute('data-scr-on')) sc.setAttribute('data-scr-on', '');
    H = sc.clientHeight;
    inset = insetOf();
    const gap = gapOf();
    const A = Math.max(0, H - inset.top - inset.bottom);
    const fit = slotOf(A, per0, gap);
    const slot = fit.slot + 'px';
    if (slotPx !== slot) { setVar(sc, '--scr-slot', slot); slotPx = slot; }
    for (const it of [...slotted]) if (!fresh.includes(it)) { it.style.removeProperty('--scr-slot'); slotted.delete(it); }
    items = fresh;
    const frees = items.map((it) => !!(opts.free && opts.free(it)));
    items.forEach((it, i) => {
      if (frees[i] !== it.hasAttribute('data-scr-free')) { if (frees[i]) it.setAttribute('data-scr-free', ''); else it.removeAttribute('data-scr-free'); }
    });
    let c = 0;
    counted = items.map((it) => (!opts.count || opts.count(it) ? ++c : 0));
    countTotal = c;
    watchItems(items);
    const m = measureNatural();
    const n = items.length;
    const heights = m.tops.map((t, i) => m.bots[i] - t);
    const seps = m.tops.map((t, i) => (i === 0 ? t : t - m.bots[i - 1]));
    const breaks = items.map((it, i) => i > 0 && !!(opts.breakBefore && opts.breakBefore(it)));
    const res = paginate({ heights, extras: m.extras, free: frees, seps, breaks, groups: frozen, H, top: inset.top, bottom: inset.bottom, per: per0, gap, after: n ? m.end - m.bots[n - 1] : 0 });
    screens = res.screens;
    // 每张卡片撑到这一屏的水位（一样的不写）
    items.forEach((it, i) => {
      if (frees[i]) { if (slotted.has(it)) { it.style.removeProperty('--scr-slot'); slotted.delete(it); } return; }
      setVar(it, '--scr-slot', res.levels[i] + 'px');
      slotted.add(it);
    });
    screenOf.clear();
    screens.forEach((s, k) => { for (let i = s.first; i <= s.last; i++) screenOf.set(items[i], k); });
    // 写推开的空白：只通过 --scr-push + data-scr-start（分屏.css 里统一写 margin-top），一样的不写
    const want = new Map();
    screens.forEach((s, k) => {
      if (k === 0 || s.push <= 0) return;
      const lead = leadOf(items[s.first]);
      const mOrig = pushed.has(lead) ? pushed.get(lead).m : parseFloat(getComputedStyle(lead).marginTop) || 0;
      want.set(lead, { push: Math.round((s.push + mOrig) * 100) / 100, m: mOrig });
    });
    for (const l of [...pushed.keys()]) if (!want.has(l)) unpush(l);
    for (const [l, p] of want) {
      const old = pushed.get(l);
      if (!old || Math.abs(old.push - p.push) > 0.01) {
        l.style.setProperty('--scr-push', p.push + 'px');
        if (!l.hasAttribute('data-scr-start')) l.setAttribute('data-scr-start', '');
      }
      pushed.set(l, p);
    }
    if (tailPx !== res.tail) { setVar(sc, '--scr-tail', res.tail + 'px'); tailPx = res.tail; }

    // 留在眼前
    if (!pointerDown && screens.length) {
      let y = sc.scrollTop;
      const fk = focusItem && screenOf.has(focusItem) ? screenOf.get(focusItem) : null;
      if (fk != null) {
        y = fitIn(screens[fk], y, typing ? active : focusItem);
      } else if (anim) {
        // 正滚过去的时候重排了：目标跟着那一屏挪（在高的那一屏里面照样落在原来那一截）；目标没变就不打断它
        const k = anchorItem && screenOf.has(anchorItem) ? screenOf.get(anchorItem) : Math.min(anim.k, screens.length - 1);
        const s = screens[k];
        const to = Math.round(s.start + Math.max(0, Math.min(s.end - s.start, anim.rel || 0)));
        anim.k = k;
        if (Math.abs(to - anim.to) > 0.5) { anim.to = to; sc.scrollTo({ top: to, behavior: 'smooth' }); }
        y = null;
      } else if (anchorItem && screenOf.has(anchorItem)) {
        // 只把上面重排挪动的找补回来，不在这里吸：人正滚在两屏中间的话，停手以后 settle 再吸
        const s = screens[screenOf.get(anchorItem)];
        y = Math.max(0, s.start + rel);
      } else {
        y = nearest(y);
      }
      if (y != null && Math.abs(sc.scrollTop - y) > 0.5) sc.scrollTop = y;
    }
    cur = indexAt(anim ? anim.to : sc.scrollTop);
    const sig = JSON.stringify([res.per, res.slot, screens.map((s) => [s.first, s.last, s.level, Math.round(s.start), Math.round(s.end)]), cur]);
    paint();
    if (sig !== lastSig || !wasOn) { lastSig = sig; emit(); }
  }

  // 这一屏里，让 el 露在「粘住的那一条底下 ~ 浮条上面」之间：不是比一整屏高的屏就停在这一屏开头。
  // el 自己比这一截还高（很长的打字框）：露着一截就不动（光标由浏览器自己跟），一点没露才挪到露出它离得近的那一头
  function fitIn(s, y, el) {
    if (!s.tall) return s.start;
    let ty = Math.max(s.start, Math.min(s.end, y));
    if (el) {
      const b = baseY();
      const r = el.getBoundingClientRect();
      const t = r.top - b; const bt = r.bottom - b;
      const lo = ty + inset.top; const hi = ty + H - inset.bottom;
      if (bt - t > hi - lo) { if (bt <= lo) ty = bt - (H - inset.bottom); else if (t >= hi) ty = t - inset.top; }
      else if (t < lo) ty = t - inset.top;
      else if (bt > hi) ty = bt - (H - inset.bottom);
      ty = Math.max(s.start, Math.min(s.end, ty));
    }
    return ty;
  }
  // 这个元素现在露没露在「粘住的那一条底下 ~ 浮条上面」之间（露一截也算）
  function inBand(el) {
    const r = el.getBoundingClientRect(); const sr = sc.getBoundingClientRect();
    return r.bottom > sr.top + inset.top && r.top < sr.bottom - inset.bottom;
  }

  // ----- 在哪一屏 -----
  function indexAt(y) {
    let k = 0;
    for (let i = 0; i < screens.length; i++) if (screens[i].start <= y + 1) k = i;
    return k;
  }
  // 最近的停靠位置（在比一整屏高的那一屏里面就不动）
  function nearest(y) {
    let best = y; let d = Infinity;
    for (const s of screens) {
      if (y >= s.start - 0.5 && y <= s.end + 0.5) return y;
      for (const c of s.tall ? [s.start, s.end] : [s.start]) { const dd = Math.abs(c - y); if (dd < d) { d = dd; best = c; } }
    }
    return best;
  }
  const maxScroll = () => Math.max(0, sc.scrollHeight - sc.clientHeight);

  function scrollToY(y, smooth, k) {
    const to = Math.max(0, Math.min(maxScroll(), Math.round(y)));
    if (Math.abs(sc.scrollTop - to) < 0.5) { anim = null; cur = indexAt(to); paint(); emit(); return; }
    if (smooth && !reduced()) {
      const kk = k == null ? indexAt(to) : k;
      // 长距离的平滑滚动浏览器要滚一两秒：等到滚到了、或者 2.5 秒还没到才算完
      anim = { to, k: kk, rel: screens[kk] ? to - screens[kk].start : 0, until: Date.now() + 2500 };
      sc.scrollTo({ top: to, behavior: 'smooth' });
    } else {
      anim = null;
      sc.scrollTop = to;
    }
    cur = k == null ? indexAt(to) : k;
    paint();
    emit();
  }

  function go(k, { smooth = false, atEnd = false } = {}) {
    if (!on || !screens.length) return false;
    const i = Math.max(0, Math.min(screens.length - 1, k | 0));
    const s = screens[i];
    scrollToY(atEnd ? s.end : s.start, smooth, i);
    return true;
  }
  const where = () => (anim ? anim.to : sc.scrollTop);
  const curIdx = () => (anim ? anim.k : indexAt(sc.scrollTop));
  // 比一整屏高的那一屏：先在里面翻（一次挪「一屏能摆卡片的高度」），到了头 / 尾再翻到下一屏
  function next(o = {}) {
    if (!on || !screens.length) return false;
    const k = curIdx(); const s = screens[k]; const y = where();
    if (s.tall && y < s.end - 1) { scrollToY(Math.min(s.end, y + Math.max(40, H - inset.top - inset.bottom)), o.smooth, k); return true; }
    if (k >= screens.length - 1) return false;
    return go(k + 1, o);
  }
  function prev(o = {}) {
    if (!on || !screens.length) return false;
    const k = curIdx(); const s = screens[k]; const y = where();
    if (s.tall && y > s.start + 1) { scrollToY(Math.max(s.start, y - Math.max(40, H - inset.top - inset.bottom)), o.smooth, k); return true; }
    if (k <= 0) return false;
    return go(k - 1, { ...o, atEnd: true });
  }

  // 滚到含这个元素的那一屏；已经在这一屏、元素也露着就不动
  function reveal(el, { smooth = false } = {}) {
    if (!el || dead) return false;
    refresh();
    if (!on || !screens.length) return false;
    let k = 0;
    const own = items.find((it) => it === el || it.contains(el));
    if (own) k = screenOf.get(own) || 0;
    else {
      for (let i = items.length - 1; i >= 0; i--) if (items[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) { k = screenOf.get(items[i]) || 0; break; }
    }
    const s = screens[k];
    const ty = fitIn(s, k === curIdx() ? where() : s.start, el);
    if (k === curIdx() && Math.abs(where() - ty) < 0.5) return true;
    scrollToY(ty, smooth, k);
    return true;
  }

  // ----- 页码 -----
  function paint() {
    const many = on && screens.length > 1;
    if (pager.hidden === many) pager.hidden = !many;
    if (!many) return;
    const k = Math.min(cur, screens.length - 1);
    const s = screens[k];
    const cs = countedOf(s);
    const all = '共 ' + countTotal + ' ' + unit;
    const t = !cs ? all : cs[0] === cs[1] ? '第 ' + cs[0] + ' ' + unit + ' / ' + all : '第 ' + cs[0] + '–' + cs[1] + ' ' + unit + ' / ' + all;
    if (txt.textContent !== t) txt.textContent = t;
    const y = where();
    btnUp.disabled = k === 0 && y <= s.start + 1;
    btnDown.disabled = k === screens.length - 1 && y >= s.end - 1;
  }
  let lastEmit = '';
  function emit() {
    if (!opts.onChange) return;
    const st = state();
    const key = JSON.stringify(st);
    if (key === lastEmit) return;
    lastEmit = key;
    try { opts.onChange(st); } catch (err) { console.error(err); }
  }
  // 这一屏里数得上的卡片是第几到第几（1 起）；一张都没有回 null
  function countedOf(s) {
    let a = 0; let b = 0;
    for (let i = s.first; i <= s.last; i++) if (counted[i]) { if (!a) a = counted[i]; b = counted[i]; }
    return a ? [a, b] : null;
  }
  // first / last / total 是 items 里的下标和张数；counted 是页码上数的（不数 count 为 false 的），level 这一屏的水位
  function state() {
    const s = screens[Math.min(cur, screens.length - 1)];
    const cs = s ? countedOf(s) : null;
    return { on, index: on && s ? Math.min(cur, screens.length - 1) : 0, count: on ? screens.length : 0, first: s ? s.first : -1, last: s ? s.last : -1, total: on ? items.length : 0,
      counted: { first: cs ? cs[0] : 0, last: cs ? cs[1] : 0, total: on ? countTotal : 0 },
      level: on && s ? s.level : 0, per: on ? slotOf(Math.max(0, H - inset.top - inset.bottom), per0, gapOf()).per : 0, slot: on && slotPx ? parseFloat(slotPx) : 0 };
  }
  // 现在要留在眼前的那张卡片：焦点在哪张里就是哪张，不然是这一屏的第一张
  function anchor() {
    if (!on || !screens.length) return null;
    const a = document.activeElement;
    const f = a && sc.contains(a) ? items.find((it) => it.contains(a)) : null;
    return f || items[screens[curIdx()].first] || null;
  }

  // ----- 滚轮：一下翻一屏 -----
  // 鼠标指着一个自己还能往那个方向滚的元素（有滚动条的输入框之类）：不拦
  function innerScrolls(t, dy) {
    for (let el = t; el && el !== sc && el.nodeType === 1; el = el.parentElement) {
      if (el.scrollHeight <= el.clientHeight + 1) continue;
      const oy = getComputedStyle(el).overflowY;
      if (oy !== 'auto' && oy !== 'scroll') continue;
      if (dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true;
    }
    return false;
  }
  function onWheel(e) {
    if (!on || paused || e.ctrlKey || e.defaultPrevented || !screens.length) return;
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * H : e.deltaY;
    if (!dy || Math.abs(e.deltaX) > Math.abs(dy)) return;
    if (innerScrolls(e.target, dy)) return;
    e.preventDefault();
    const now = Date.now();
    const k = curIdx(); const s = screens[k]; const y = where();
    // 这一屏比一整屏高：先在里面正常滚，到了头 / 尾再翻
    if (s.tall && !anim && ((dy > 0 && y < s.end - 1) || (dy < 0 && y > s.start + 1))) {
      sc.scrollTop = Math.max(s.start, Math.min(s.end, y + dy));
      wheel = { acc: 0, at: now, lock: now + WHEEL_LOCK };
      return;
    }
    if (now < wheel.lock) {
      if (Math.abs(dy) < 30) wheel.lock = Math.max(wheel.lock, now + 100);   // 触摸板连着来的小 delta、惯性：接着锁，停一下才算下一下
      wheel.acc = 0; wheel.at = now;
      return;
    }
    if (now - wheel.at > 200 || (wheel.acc && Math.sign(wheel.acc) !== Math.sign(dy))) wheel.acc = 0;
    wheel.at = now;
    wheel.acc += dy;
    if (Math.abs(wheel.acc) >= WHEEL_STEP) {
      const down = wheel.acc > 0;
      wheel = { acc: 0, at: now, lock: now + WHEEL_LOCK };
      if (down) next({ smooth: true }); else prev({ smooth: true });
    }
  }

  // ----- 键盘：PageDown / PageUp 翻一屏，Ctrl+Home / Ctrl+End 到第一屏 / 最后一屏 -----
  function onKey(e) {
    if (!on || paused || dead || e.defaultPrevented || e.altKey || e.isComposing || !screens.length || !sc.isConnected) return;
    const t = e.target;
    if (editable(t)) return;
    const host = opts.pagerHost;
    // 焦点在滚动的盒子、页码那一块里，或者在装着它们的外层（body、整页的根）上才接；在右栏、弹层里不接
    if (!(sc.contains(t) || (host && host.contains(t)) || (t && t.contains && t.contains(sc)))) return;
    if (document.querySelector('[aria-modal="true"]')) return;
    const mod = e.ctrlKey || e.metaKey;
    let done = false;
    if (!mod && !e.shiftKey && e.key === 'PageDown') { next({ smooth: true }); done = true; }
    else if (!mod && !e.shiftKey && e.key === 'PageUp') { prev({ smooth: true }); done = true; }
    else if (mod && !e.shiftKey && e.key === 'Home') { go(0, { smooth: true }); done = true; }
    else if (mod && !e.shiftKey && e.key === 'End') { go(screens.length - 1, { smooth: true, atEnd: true }); done = true; }   // 最后一屏比一屏还高（结尾的按钮）：滚到最底
    if (done) e.preventDefault();
  }

  // ----- 拖滚动条、别的办法滚到半中间：停手 120ms 吸到最近的一屏 -----
  function onScroll() {
    if (!on) return;
    if (anim && (Math.abs(sc.scrollTop - anim.to) < 1 || Date.now() > anim.until)) anim = null;
    if (!anim) cur = indexAt(sc.scrollTop);
    paint();
    emit();
    if (paused || anim) return;
    clearTimeout(settleT);
    settleT = setTimeout(settle, SETTLE_MS);
  }
  function settle() {
    if (!on || paused || dead || anim) return;
    if (pointerDown) return;   // 还按着滚动条：松手再吸
    const y = sc.scrollTop;
    const to = nearest(y);
    if (Math.abs(to - y) > 0.5) scrollToY(to, false);
  }
  const onDown = (e) => { if (e.target === sc) pointerDown = true; };
  const onUp = () => { if (!pointerDown) return; pointerDown = false; clearTimeout(settleT); settleT = setTimeout(settle, SETTLE_MS); };
  // 焦点走到一张看不见的卡片上（Tab、程序里 focus）：翻到它那一屏
  function onFocusIn(e) {
    if (!on || paused) return;
    const t = e.target;
    requestAnimationFrame(() => {
      if (!on || paused || document.activeElement !== t || !items.some((it) => it.contains(t))) return;
      const r = t.getBoundingClientRect(); const sr = sc.getBoundingClientRect();
      if (r.top >= sr.top + inset.top - 1 && r.bottom <= sr.bottom - inset.bottom + 1) return;
      if (r.height > H - inset.top - inset.bottom && r.top < sr.bottom - inset.bottom && r.bottom > sr.top + inset.top) return;   // 比一屏还高、露着一截：不动
      reveal(t, { smooth: false });
    });
  }

  // ----- 什么时候重排：大小变了、内容高度变了、卡片多了少了（合到一帧里做一次） -----
  let raf = 0;
  const schedule = () => { if (!raf && !dead) raf = requestAnimationFrame(refresh); };
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
  const watched = new Set();
  function watchItems(list) {
    if (!ro) return;
    const want = new Set(list);
    for (const c of sc.children) want.add(c);
    for (const el of [...watched]) if (!want.has(el)) { ro.unobserve(el); watched.delete(el); }
    for (const el of want) if (!watched.has(el)) { ro.observe(el); watched.add(el); }
  }
  if (ro) ro.observe(sc);
  const mo = typeof MutationObserver === 'function' ? new MutationObserver((recs) => {
    for (const r of recs) {
      for (const nd of r.addedNodes) if (nd.nodeType === 1) { schedule(); return; }
      for (const nd of r.removedNodes) if (nd.nodeType === 1) { schedule(); return; }
    }
  }) : null;
  if (mo) mo.observe(sc, { childList: true, subtree: true });
  sc.addEventListener('wheel', onWheel, { passive: false });
  sc.addEventListener('scroll', onScroll, { passive: true });
  sc.addEventListener('pointerdown', onDown);
  sc.addEventListener('focusin', onFocusIn);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('blur', onUp);
  document.addEventListener('keydown', onKey);
  // 打字框失焦（写完了）：上一回为它留着的位置可以收回了
  sc.addEventListener('focusout', schedule);

  return {
    refresh, go, next, prev, reveal, state, anchor,
    get on() { return on; },
    get pager() { return pager; },
    // 拖动卡片时：不吸、不翻；松手后重排一次
    pause() { paused++; clearTimeout(settleT); anim = null; },
    resume() {
      if (!paused) return;
      paused--;
      if (paused) return;
      refresh();
      if (on && !pointerDown) { const y = sc.scrollTop; const to = nearest(y); if (Math.abs(to - y) > 0.5) scrollToY(to, false); }
    },
    destroy() {
      if (dead) return;
      teardown();
      dead = true;
      if (raf) cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
      if (mo) mo.disconnect();
      sc.removeEventListener('wheel', onWheel);
      sc.removeEventListener('scroll', onScroll);
      sc.removeEventListener('pointerdown', onDown);
      sc.removeEventListener('focusin', onFocusIn);
      sc.removeEventListener('focusout', schedule);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('blur', onUp);
      document.removeEventListener('keydown', onKey);
      pager.remove();
    },
  };
}

const api = { create, paginate, slotOf, levelOf, MIN_SLOT };
if (typeof window !== 'undefined') window.Screens = api;
if (typeof module === 'object' && module.exports) module.exports = api;
})();

// script/screens.js · 分集剧本页怎么用公用的分屏（公用/分屏.js，window.Screens）。图纸：设计/03_分集剧本_卡片版.md 第 2、5、6 节、第 13 节「分屏」。
// 只在「有稿子、分条」（paper.layout === 'doc'）时开；AI 正在写、纯文本、还没写、载入中都照原来的滚法。
//   一张卡片 = 一条 .sc-beat；每一场的第一条一定另起一屏，连场景头一起推（推的是 section.sc-scene）；
//   别的条从它前面那道加号空当 .sc-insert 推起（加号空当跟着卡片走，不留在上一屏的屁股后面）。
//   还没有条的空场：它的「这一场还没有条，加一条」也是一项（不撑、不数、另起一屏、连场景头一起推），这样它有自己的一屏，「加一场」翻得到。
//   卡片里打开着的 AI 建议（.sc-cards）是「来了又走」的那一截（extra）：分组不算它，建议来了、照改 / 不改了，哪几张在一屏不变。
//   顶上被粘住的 = 场景头（量出来）；底下被盖住的 = 浮条 44 + 下边 16 + 8 的气口 = 68（页码挪到浮条上面那一行时再加一行）。
//   页码挂在 .sp-main 右下角；和浮条挤在一起时（中间一栏窄、右边抽屉开着）挪到浮条上面一行。

const DOCK_ROOM = 68;            // 浮条 44 + 下边 16 + 8 的气口
const PAGER_ROW = 44 + 8;        // 页码挪到浮条上面那一行：再让出一行

export function createScriptScreens(V, { scroller, host, dock }) {
  let up = false;                // 页码挪到浮条上面那一行了
  const sceneOf = (b) => b.closest('.sc-scene');
  const isEmpty = (b) => b.classList.contains('sc-scene__empty');
  const prevBeat = (b) => { let x = b.previousElementSibling; while (x && !x.classList.contains('sc-beat')) x = x.previousElementSibling; return x; };
  // 一场的第一条：往前没有别的条
  const firstInScene = (b) => isEmpty(b) || !prevBeat(b);
  // 从哪推：一场的第一条推整场（场景头跟着走）；别的条推它前面那道加号空当。
  // （还没有条的空场不是卡片：它留在上一屏最后一张卡片底下的空白里）
  function lead(b) {
    if (firstInScene(b)) return sceneOf(b) || b;
    const ins = b.previousElementSibling;
    return ins && ins.classList.contains('sc-insert') ? ins : b;
  }
  const headH = () => { let m = 0; for (const x of scroller.querySelectorAll('.sc-scene__head')) m = Math.max(m, x.offsetHeight); return m; };
  const gapH = () => { const x = scroller.querySelector('.sc-insert'); return x ? x.offsetHeight : 10; };
  // 打开着的 AI 建议那一块连上面的边距
  function extra(b) {
    const c = b.querySelector('.sc-cards');
    if (!c || !c.firstElementChild) return 0;
    return c.offsetHeight + (parseFloat(getComputedStyle(c).marginTop) || 0);
  }

  const scr = window.Screens.create({
    scroller,
    items: () => [...scroller.querySelectorAll('.sc-scenes .sc-beat, .sc-scenes .sc-scene__empty:not([hidden])')],
    lead,
    breakBefore: firstInScene,
    free: isEmpty,
    count: (b) => !isEmpty(b),
    extra,
    per: 3,
    inset: () => ({ top: headH(), bottom: DOCK_ROOM + (up ? PAGER_ROW : 0) }),
    gap: gapH,
    unit: '条',
    pagerHost: host,
    enabled: () => !!V.paper && V.paper.layout === 'doc',
    onChange: () => fitPager(),
  });

  // 页码和浮条叠在一起了（左右撞上）：挪到浮条上面一行；挪了以后底下要多让一行，重排一次
  function fitPager() {
    const p = scr.pager;
    let want = false;
    if (!p.hidden && dock && !dock.hidden) {
      // 只比左右（挪上去只改上下，左右不变）
      const a = p.getBoundingClientRect(); const d = dock.getBoundingClientRect();
      want = a.width > 0 && d.width > 0 && a.left < d.right + 8 && a.right > d.left - 8;
    }
    if (p.classList.contains('is-up') !== want) p.classList.toggle('is-up', want);
    if (want !== up) { up = want; scr.refresh(); }
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fitPager()) : null;
  if (ro) { ro.observe(host); if (dock) ro.observe(dock); }

  return {
    get on() { return scr.on; },
    refresh: () => scr.refresh(),
    reveal: (el, o) => scr.reveal(el, o),
    go: (k, o) => scr.go(k, o),
    next: (o) => scr.next(o),
    prev: (o) => scr.prev(o),
    state: () => scr.state(),
    anchor: () => scr.anchor(),
    pause: () => scr.pause(),
    resume: () => scr.resume(),
    fitPager,
    get pager() { return scr.pager; },
    destroy() { if (ro) ro.disconnect(); scr.destroy(); },
  };
}

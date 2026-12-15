// plan/screens.js · 分集大纲页怎么用公用的分屏（公用/分屏.js，window.Screens）。图纸：设计/02_技术规格.md「分集大纲」、设计/03_分集剧本_卡片版.md 第 13 节「分屏」。
// 一屏最多三张分集卡，滚轮、PageDown / PageUp、页码 ▲▼ 一下翻一屏；页码写「第 4–6 集 / 共 23 集」。
//   排的：「我替你定的几件事」那一块（不撑、不数）+ 每一张 .ep（占位的骨架卡也排，但不数）。
//   从哪推：卡片前面有钩子线 .ep-link 就从钩子线推（线跟着下面那张卡走），不然推卡片自己。不分场，没有一定另起一屏的。
//   顶上让 16 + 钩子线的高：每一屏的头是钩子线（它连着上一屏的最后一集），整条露在页头下面 16，卡片紧跟着；
//   只让 16 的话钩子线会被页头切掉一半、上一屏的底下也会露出下一屏钩子线的一截。
//   底下让 68（页码那一行：下边 16 + 44 + 8 的气口，卡片不压在页码底下；这一页没有浮条）。
//   列表里一张卡都没有（还没通读、还没分集）时不分屏，照原来的滚法。

const TOP = 16;                  // 卡片那一列自己的上边距
const BOTTOM = 16 + 44 + 8;

export function createPlanScreens({ scroller, list, host, decidedHost }) {
  const isEp = (x) => x.classList.contains('ep');
  const linkH = () => { let m = 0; for (const x of list.querySelectorAll(':scope > .ep-link')) m = Math.max(m, x.offsetHeight); return m; };
  return window.Screens.create({
    scroller,
    items: () => [...list.children].filter((x) => (x === decidedHost ? !!x.firstElementChild : isEp(x))),
    lead: (it) => { const p = it.previousElementSibling; return p && p.classList.contains('ep-link') ? p : it; },
    free: (it) => it === decidedHost,
    count: (it) => isEp(it) && !!it.dataset.id,
    per: 3,
    inset: () => ({ top: TOP + linkH(), bottom: BOTTOM }),
    gap: 34,
    unit: '集',
    pagerHost: host,
    enabled: () => !!list.querySelector(':scope > .ep'),
  });
}

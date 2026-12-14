// script/side.js · 分集剧本的右栏：原著 / 档案 / AI / 检查 / 历史 五个页签（规格第 8 节 + 样机 m-script 右栏、m-side）。
// script.js 打开右栏时 import 这个文件并调 mountSide(asideEl, wb)；asideEl 是整个 .col--right，页签由这里自己画。
// 右栏只通过 wb（script/wb.js）读数据、改稿，不自己去动剧本对象。
//
// 五个页签各是一个面板（side-source / side-bible / side-ai / side-check / side-history），切页签只是藏起来，
// 所以各自的滚动位置、输入框里没发出去的字都留着。上次停在哪个页签按项目记在本机。

import { h, iconNode } from '../../core/dom.js';
import { prefs } from '../../core/store.js';
import { tabs } from '../../core/ui.js';
import { createSourcePane } from './side-source.js';
import { createBiblePane } from './side-bible.js';
import { createAiPane } from './side-ai.js';
import { createCheckPane } from './side-check.js';
import { createHistoryPane } from './side-history.js';

const TABS = [
  { id: 'source', label: '原著' },
  { id: 'bible', label: '档案' },
  { id: 'ai', label: 'AI' },
  { id: 'check', label: '检查' },
  { id: 'history', label: '历史' },
];

export async function mountSide(aside, wb) {
  const pid = wb.pid;
  const prefKey = 'script:side:tab:' + pid;
  let cur = prefs.get(prefKey, 'source');
  if (!TABS.some((t) => t.id === cur)) cur = 'source';
  const counts = {};
  const offs = [];
  let alive = true;
  let tabsApi = null;

  const tabsEl = h('div');
  // 面板区：占满页签下面的高度，每个面板自己管滚动（类在 app.css 的 .pane / .pane--rel）
  const wrap = h('div', { class: 'pane pane--rel' });
  aside.replaceChildren(tabsEl, wrap);

  const S = {
    wb,
    get ctx() { return wb.ctx; },
    pid,
    get alive() { return alive; },
    current: () => cur,
    // 抽屉收着（外面的 div.g-sp 上没有 has-side）、专注模式时都算看不见
    isShown: (id) => cur === id && !!aside.closest('.has-side') && !aside.closest('.is-focus'),
    switchTo: (id) => select(id, { fromCode: true }),
    setCount(id, n) {
      counts[id] = n;
      wb.setSideCount(id, n);
      if (tabsApi) tabsApi.setCount(id, n);
    },
    // 没写过的集：AI / 检查 / 历史 先说一句
    notWritten() {
      return h('div', { class: 'empty', style: 'padding:48px 16px' },
        h('div', { class: 'empty__text' }, '这一集写出来之后，这里才有东西。'),
        h('div', { class: 'field__hint' }, '原著和档案两个页签现在就能看，可以对着它们自己动手写。'));
    },
  };

  const panes = {
    source: createSourcePane(S),
    bible: createBiblePane(S),
    ai: createAiPane(S),
    check: createCheckPane(S),
    history: createHistoryPane(S),
  };
  for (const t of TABS) {
    const p = panes[t.id];
    p.el.setAttribute('role', 'tabpanel');
    p.el.setAttribute('aria-label', t.label);
    p.el.hidden = t.id !== cur;
    wrap.appendChild(p.el);
  }

  tabsApi = tabs(tabsEl, TABS.map((t) => ({ ...t, count: counts[t.id] || null })), cur, (id) => select(id));
  // 页签那一行最右一个「x」：收起抽屉（外面 script.js 听 side-close）
  tabsEl.appendChild(h('button', {
    class: 'btn ghost btn--icon sm sp-side__close', type: 'button', title: '收起 Ctrl+\\', 'aria-label': '收起右栏',
    onClick: () => aside.dispatchEvent(new CustomEvent('side-close', { bubbles: true })),
  }, iconNode('x')));

  function select(id, { fromCode = false } = {}) {
    if (!panes[id] || !alive) return;
    if (fromCode) tabsApi.set(id);
    if (id === cur) { panes[id].show && panes[id].show(); return; }
    const prev = cur;
    cur = id;
    prefs.set(prefKey, id);
    panes[prev].el.hidden = true;
    if (panes[prev].hide) panes[prev].hide();
    panes[id].el.hidden = false;
    if (panes[id].show) panes[id].show();
  }

  // 换集：每个面板自己判断是不是真的换了集（'episode' 在大纲变了时也会发）
  offs.push(wb.on('episode', () => { for (const p of Object.values(panes)) p.onEpisode && p.onEpisode(); }));
  // 稿纸那边点了「看原著」→ 切到原著页签并定位
  offs.push(wb.on('showSource', ({ beatId } = {}) => {
    select('source', { fromCode: true });
    panes.source.locate(beatId, { force: true });
  }));

  for (const p of Object.values(panes)) p.onEpisode && p.onEpisode();
  if (panes[cur].show) panes[cur].show();

  return {
    // 外面（浮条、「⋯」）要切页签、知道现在在哪个页签
    switchTo: (id) => select(id, { fromCode: true }),
    current: () => cur,
    unmount() {
      if (!alive) return;
      alive = false;
      for (const f of offs) f();
      for (const p of Object.values(panes)) { try { p.destroy && p.destroy(); } catch (err) { console.error(err); } }
    },
  };
}

export default mountSide;

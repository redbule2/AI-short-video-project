/* 写稿页右栏「AI 建议与参考」收起、展开（2026-12-01 他说「希望可以收起来，而不是一直这样占地方」）。
   原来只有顶栏一个「收起侧栏」，看着像一行字，收了下回打开又展开。现在：右栏标题最右一个「收起」；
   收起后右边只留一条窄边，点它展开；收没收记在这台电脑上，下回打开照旧。没点过的：窗格窄（不到 1040）先收起。
   AI 批注还有没处理的，窄边上标个数。初步剧本整页不摆右栏（公用/写稿自由稿.js），那不是他收的，不记。
   写稿页过了 1500 行，这些放这里；写稿页调 RailFold.init()（打开时）、RailFold.mark(n)（页签重画时）；
   要跳到右栏某一页的（「加减镜头」，公用/写稿改镜头.js）先调 RailFold.open()，这一下不记。样子在 写稿编辑.css「右栏收起」。 */
(function () {
  'use strict';
  const KEY = 'antou:write:rail', NARROW = 1040;
  let BADGE = null;
  const folded = () => document.body.classList.contains('norail');

  function set(fold, keep) {
    document.body.classList.toggle('norail', fold);
    if (keep) try { localStorage.setItem(KEY, fold ? 'fold' : 'open'); } catch (e) { /* 记不住就下回照默认 */ }
    if (typeof regrow === 'function') regrow();   // 稿子变宽变窄：文字框照新的宽重新撑高
  }
  function init() {
    let saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) { /* 读不到就照默认 */ }
    set(saved ? saved === 'fold' : innerWidth > 0 && innerWidth < NARROW, false);
    if (BADGE) return;
    BADGE = h('em', { hidden: true });
    document.querySelector('#rail .rail-title').append(h('button', { class: 'mini-b', type: 'button', title: '收起右边这一栏，写的地方宽一点；右边留一条窄边，点它再展开', onclick: () => set(true, true) }, '收起'));
    document.getElementById('rail').append(h('button', { class: 'rail-strip', type: 'button', title: '展开右边这一栏：资产、批注、校对、剧本', onclick: () => set(false, true) },
      h('i', null, '«'), h('span', null, h('b', null, 'AI'), '建议与参考'), BADGE));
  }
  function mark(n) {   // AI 批注还有几条没处理：收着的时候窄边上看得见
    if (!BADGE) return;
    BADGE.hidden = !n;
    BADGE.textContent = n ? String(n) : '';
    BADGE.title = n ? `AI 批注还有 ${n} 条没处理` : '';
  }
  window.RailFold = { init, open: () => { if (folded()) set(false, false); }, mark };
})();

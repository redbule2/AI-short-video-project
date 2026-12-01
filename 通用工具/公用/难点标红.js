/* 难点标红（2026-11-29 他要：「难拍的点，反复写，并且要实现提示词中标红」）。
 * 提示词里难拍、最怕出不来的那几句用〖〗括起来：写稿页把括号里的字显示成红色；出片时去掉括号，括号里的字照留（括号不能发给即梦）。
 * 用的地方：通用工具/项目管理_写稿试用.html（画红）、annotate-live/jm-video.js（出片去括号）、annotate-live/jobs.js（出片任务书、写稿规矩）。
 * 测试：通用工具/测试/难点标红_测试.cjs
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HardMark = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const OPEN = '〖', CLOSE = '〗';
  const SPAN = /〖[^〖〗]*〗/g;   // 一处难点：一对括号连同里面的字（不跨另一对括号）
  const MARK = /[〖〗]/g;
  /* 出片用的字：去掉括号，括号里的字照留 */
  const strip = text => String(text == null ? '' : text).replace(MARK, '');
  /* 有没有难点记号 */
  const has = text => /[〖〗]/.test(String(text == null ? '' : text));
  /* 一段字里的难点：[{ s, e }]（含两头括号，e 不含），画红用 */
  function spans(text) {
    const t = String(text == null ? '' : text), out = [];
    for (const m of t.matchAll(SPAN)) out.push({ s: m.index, e: m.index + m[0].length });
    return out;
  }
  return Object.freeze({ OPEN, CLOSE, SPAN, MARK, strip, has, spans });
});

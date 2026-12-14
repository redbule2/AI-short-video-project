// script/selbar.js · 在打字框里选中一段字时浮出来的小条（.sel-bar）：让 AI 改… + 几个常用要求（点了直接发）。
// 只在打字框里真有选中时出现；鼠标选的放在松手处，键盘选的放在这一条上面；不挡住选中的字。
// 按钮按下时不抢焦点，打字框里的选中留着。键盘用户按 Ctrl+K 一样能改选中的。

import { h, iconNode } from '../../core/dom.js';
import { REWRITE_PRESETS } from '../script.js';

const BAR_H = 36;

export function createSelBar(V) {
  let bar = null;
  let cur = null;       // { beatId, ta }

  function build() {
    const kids = [h('button', { class: 'btn', type: 'button', dataset: { p: '' } }, iconNode('spark'), '让 AI 改…')];
    for (const p of REWRITE_PRESETS) kids.push(h('button', { class: 'btn', type: 'button', dataset: { p } }, p));
    const el = h('div', { class: 'sel-bar', role: 'toolbar', 'aria-label': '改选中的这段' }, kids);
    el.addEventListener('mousedown', (e) => e.preventDefault());
    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || !cur) return;
      const { beatId, ta } = cur;
      const sel = { start: ta.selectionStart, end: ta.selectionEnd };
      const preset = b.dataset.p || null;
      hide();
      V.paper.exitEdit({ silent: false });
      V.askRewrite(beatId, { selection: sel.end > sel.start ? sel : null, preset });
    });
    return el;
  }

  function show(ta, beatId, at) {
    if (V.readOnly) return;
    const hit = V.doc && V.doc.scenes && V.beatNo(beatId);
    if (!hit) return;
    if (!bar) bar = build();
    if (!bar.isConnected) document.body.appendChild(bar);
    cur = { beatId, ta };
    const bw = bar.offsetWidth || 420;
    let x; let y;
    if (at) {
      x = at.x - bw / 2;
      // 往后拖（松手在选中的末尾）→ 选中的字在松手处上面：条放下面；往前拖 → 放上面
      y = at.forward ? at.y + 18 : at.y - 26 - BAR_H;
    } else {
      const beat = ta.closest('.sc-beat') || ta;
      const r = beat.getBoundingClientRect();
      x = r.left + 40;
      y = r.top - BAR_H - 6;
      if (y < 60) y = r.bottom + 6;
    }
    x = Math.max(8, Math.min(x, window.innerWidth - bw - 8));
    y = Math.max(8, Math.min(y, window.innerHeight - BAR_H - 8));
    bar.style.left = x + 'px';
    bar.style.top = y + 'px';
  }

  function hide() {
    if (bar && bar.isConnected) bar.remove();
    cur = null;
  }

  function check(e, byMouse) {
    const ta = e.target;
    if (!ta || !ta.classList || !ta.classList.contains('sc-edit')) return;
    const ed = V.paper.editing;
    if (!ed || ed.ta !== ta) return;
    if (ta.selectionEnd - ta.selectionStart < 1 || !ta.value.slice(ta.selectionStart, ta.selectionEnd).trim()) { hide(); return; }
    if (byMouse) {
      const forward = ta.selectionDirection !== 'backward';
      show(ta, ed.beatId, { x: e.clientX, y: e.clientY, forward });
    } else {
      show(ta, ed.beatId, null);
    }
  }

  const onUp = (e) => setTimeout(() => check(e, true), 0);
  const onKeyUp = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') { hide(); return; }
    if (e.shiftKey || (e.ctrlKey && (e.key === 'a' || e.key === 'A'))) check(e, false);
    else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) hide();
  };
  const onInput = () => hide();
  const root = V.paper.el;
  root.addEventListener('mouseup', onUp);
  root.addEventListener('keyup', onKeyUp);
  root.addEventListener('input', onInput);
  const onDown = (e) => { if (bar && !bar.contains(e.target)) hide(); };
  document.addEventListener('mousedown', onDown, true);

  return {
    hide,
    contains: (node) => !!(bar && node && bar.contains(node)),
    destroy() {
      hide();
      root.removeEventListener('mouseup', onUp);
      root.removeEventListener('keyup', onKeyUp);
      root.removeEventListener('input', onInput);
      document.removeEventListener('mousedown', onDown, true);
    },
  };
}

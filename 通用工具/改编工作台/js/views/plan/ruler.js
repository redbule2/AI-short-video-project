// plan/ruler.js · 左栏章节尺（样机 m-plan 的 .ruler）。
// 每集一段，高度按章数；章多时整体等比压缩（最少 4 px 一章），可滚动。没用上的章用斜纹。
// 写不下字的段不写，鼠标停上去看（title）；很密时每隔几段写一个，相邻标签不叠。
// renderRuler(el, V, { plan, visible, lastReadIdx, availPx }) → { highlight(epId) }

import { h } from '../../core/dom.js';
import { rulerSegments, skipLabel, rulerUnit, rulerLabelPlan } from './model.js';

const MIN_SEG = 14;     // 一段最矮多少 px（点得到）
const LABEL_MIN = 18;   // 段高过这个才一定写字；矮的段只在很密时每隔几段写一个（规格 16.2 第 5 条）
const LABEL_GAP = 16;   // 相邻两个标签上沿到上沿至少隔这么多（标签 11 号字、14 高）

export function renderRuler(el, V, { plan, visible, lastReadIdx, availPx }) {
  const segs = rulerSegments(plan, visible, lastReadIdx);
  const total = segs.reduce((n, s) => n + s.ids.length, 0);
  const unit = rulerUnit(total, Math.max(200, availPx - 24 - segs.length));
  const byEp = new Map();
  const heights = segs.map((s) => Math.max(MIN_SEG, Math.round(s.ids.length * unit)));
  const withLabel = rulerLabelPlan(heights, { gap: 1, minTall: LABEL_MIN, minGap: LABEL_GAP });
  const nodes = segs.map((s, k) => {
    const hpx = heights[k];
    const range = s.fromNo === s.toNo ? s.fromNo + ' 章' : s.fromNo + '–' + s.toNo + ' 章';
    const tip = s.kind === 'skip' ? skipLabel(s) : '第 ' + s.no + ' 集 · 第 ' + range;
    const b = h('button', {
      class: ['ruler__seg', s.kind === 'skip' && 'is-skip'], type: 'button',
      style: 'height:' + hpx + 'px', title: tip, 'aria-label': tip,
      dataset: { ep: s.epId || '', k: String(k) },
      onClick: () => {
        if (s.kind === 'skip') V.openSourceChapter(s.ids[0], s.titles[0]);
        else V.scrollToEp(s.epId, true);
      },
    },
    h('span', { class: 'ruler__label' }, withLabel[k] ? range : ''),
    h('span', { class: 'ruler__bar' }));
    if (s.epId) { if (!byEp.has(s.epId)) byEp.set(s.epId, []); byEp.get(s.epId).push(b); }
    return b;
  });
  el.replaceChildren(...(nodes.length ? nodes : [h('div', { class: 'small faint', style: 'padding:4px 0' }, '分好集以后，这里能看到哪几章进了哪一集。')]));

  let on = null;
  return {
    highlight(epId) {
      if (on === epId) return;
      for (const b of byEp.get(on) || []) b.classList.remove('is-on');
      on = epId;
      const list = byEp.get(epId) || [];
      for (const b of list) b.classList.add('is-on');
      // 章节尺本身能滚时，把当前那段挪进眼前
      const first = list[0];
      const sc = el.closest('.col');
      if (first && sc && sc.scrollHeight > sc.clientHeight) {
        const r = first.getBoundingClientRect(); const box = sc.getBoundingClientRect();
        if (r.top < box.top + 48 || r.bottom > box.bottom) first.scrollIntoView({ block: 'nearest' });
      }
    },
  };
}

// bible/outline.js · 「故事大纲」页签：一句话梗概、故事大纲、分段大纲（都能点了就地改，自动保存）。

import { h } from '../../core/dom.js';
import { inlineText, editedMark, reconcile, srcChip, flash, iconBtn, popForm } from './common.js';

export function createOutlineTab(V) {
  const el = h('div', { class: 'stack', style: 'gap:28px' });
  const loglineBox = h('section');
  const synopsisBox = h('section');
  const arcsList = h('div');
  const arcsBox = h('section', null,
    h('div', { class: 'row', style: 'margin-bottom:4px' }, h('h3', null, '分段大纲'), h('span', { class: 'muted small' }, '每一段讲什么、冲突是什么。点文字就能改。')),
    arcsList);
  el.append(loglineBox, synopsisBox, arcsBox);
  let last = { logline: null, synopsis: null };

  const waiting = (what) => (V.isReading()
    ? h('div', { class: 'stack', 'aria-busy': 'true', style: 'gap:8px' },
      h('div', { class: 'skeleton', style: 'width:80%' }), h('div', { class: 'skeleton', style: 'width:55%' }),
      h('span', { class: 'small faint' }, 'AI 读完这一批会写' + what + '。'))
    : h('p', { class: 'faint' }, '读完之后这里会有' + what + '。也可以点下面自己先写。'));

  function head(title, desc, edited) {
    return h('div', { class: 'row', style: 'margin-bottom:6px' }, h('h3', null, title), h('span', { class: 'muted small' }, desc), editedMark(edited));
  }

  function renderLogline() {
    const d = V.doc;
    const edited = !!(d.edited && d.edited.logline);
    const field = inlineText(V, {
      key: 'logline', cls: 'logline', value: d.logline, label: '一句话梗概',
      placeholder: '还没有一句话梗概，点这里写一句',
      onCommit: (v) => { V.doc.logline = v; V.doc.edited = { ...(V.doc.edited || {}), logline: true }; V.touch(); },
    });
    loglineBox.replaceChildren(...[head('一句话梗概', '一句话说清这个故事。', edited),
      !d.logline && !edited ? waiting('一句话梗概') : null, field].filter(Boolean));
  }

  function renderSynopsis() {
    const d = V.doc;
    const edited = !!(d.edited && d.edited.synopsis);
    const field = inlineText(V, {
      key: 'synopsis', cls: '', value: d.synopsis, label: '故事大纲', multiline: true,
      placeholder: '还没有故事大纲，点这里写',
      onCommit: (v) => { V.doc.synopsis = v; V.doc.edited = { ...(V.doc.edited || {}), synopsis: true }; V.touch(); },
    });
    field.style.fontSize = 'var(--fs-16)';
    field.style.lineHeight = '1.8';
    synopsisBox.replaceChildren(...[head('故事大纲', '整本书的来龙去脉。', edited),
      !d.synopsis && !edited ? waiting('故事大纲') : null, field].filter(Boolean));
  }

  function arcNode(a) {
    const key = 'arc:' + a.id;
    const set = (field) => (v) => {
      const live = (V.doc.arcs || []).find((x) => x.id === a.id);
      const target = live || (V.doc.arcs = V.doc.arcs || [], V.doc.arcs.push({ ...a }), V.doc.arcs[V.doc.arcs.length - 1]);
      target[field] = v;
      target.edited = true;
      V.touch();
    };
    const rangeBtn = iconBtn('pen', '改这一段的章节范围', (e) => editRange(a, e.currentTarget));
    return h('div', { class: 'arc', dataset: { id: a.id } },
      h('div', null,
        inlineText(V, { key: key + ':title', cls: 'arc__title', value: a.title, label: '这一段的标题', placeholder: '起个标题', onCommit: set('title') }),
        h('div', { class: 'arc__range row', style: 'gap:4px;flex-wrap:wrap' },
          srcChip(V, a.from, { text: V.ch.range(a.from, a.to), title: '看这一段开头那一章的原文' }), rangeBtn),
        editedMark(a.edited)),
      h('div', null,
        inlineText(V, { key: key + ':summary', value: a.summary, label: '这一段讲什么', multiline: true, placeholder: '这一段讲什么', onCommit: set('summary') }),
        h('div', { class: 'muted small row', style: 'gap:4px;align-items:baseline;margin-top:4px' },
          h('span', { class: 'nowrap' }, '核心冲突：'),
          inlineText(V, { key: key + ':conflict', tag: 'span', cls: 'grow', value: a.conflict, label: '核心冲突', placeholder: '点一下写核心冲突', onCommit: set('conflict') }))));
  }

  // 改章节范围：小浮框里两个「第几章」
  function editRange(a, anchor) {
    const from = h('input', { class: 'input input--sm input--num', type: 'number', min: '1', value: V.ch.no(a.from) ?? '', 'aria-label': '从第几章' });
    const to = h('input', { class: 'input input--sm input--num', type: 'number', min: '1', value: V.ch.no(a.to) ?? '', 'aria-label': '到第几章' });
    const err = h('div', { class: 'small', style: 'color:var(--danger)', hidden: true });
    const ok = (quiet) => {
      const f = V.ch.idOfNo(from.value); const t = V.ch.idOfNo(to.value);
      if (quiet === true && f === a.from && t === a.to) return;
      if (!f || !t || V.ch.pos(f) > V.ch.pos(t)) { if (quiet === true) return; err.textContent = '章号不对：要在 1 到 ' + V.ch.visible.length + ' 之间，前面的不能比后面的大。'; err.hidden = false; return; }
      const live = (V.doc.arcs || []).find((x) => x.id === a.id);
      if (live) { live.from = f; live.to = t; live.edited = true; V.touch(); V.rerender(); }
      if (quiet !== true) m.close();
    };
    [from, to].forEach((i) => i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } }));
    const form = h('div', { class: 'stack', style: 'gap:8px' },
      h('div', { class: 'pop__label', style: 'padding:0' }, '这一段从第几章到第几章'),
      h('div', { class: 'row' }, '第', from, '到', to, '章'), err,
      h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { class: 'btn zhu sm', type: 'button', onClick: () => ok() }, '好')));
    // Esc = 写完：章号对就按写好的存，不对就不改（规格 17.8 第 6 条）
    const m = popForm(anchor, form, { label: '改章节范围', onEsc: () => ok(true) });
    requestAnimationFrame(() => from.focus());
  }

  function render(reason) {
    const d = V.doc;
    const flashIt = reason === 'remote' || reason === 'merged';
    const ed = V.editing && V.editing.key;
    if (ed !== 'logline' && (last.logline !== d.logline || reason === 'load' || reason === 'replaced' || reason === 'local')) {
      const changed = last.logline != null && last.logline !== d.logline;
      renderLogline();
      if (flashIt && changed) flash(loglineBox.lastChild);
      last.logline = d.logline;
    }
    if (ed !== 'synopsis' && (last.synopsis !== d.synopsis || reason === 'load' || reason === 'replaced' || reason === 'local')) {
      const changed = last.synopsis != null && last.synopsis !== d.synopsis;
      renderSynopsis();
      if (flashIt && changed) flash(synopsisBox.lastChild);
      last.synopsis = d.synopsis;
    }
    const arcs = (d.arcs || []).slice().sort((x, y) => V.ch.pos(x.from) - V.ch.pos(y.from));
    if (!arcs.length) {
      arcsList._rc = null;
      arcsList.replaceChildren(waiting('分段大纲'));
    } else {
      if (!arcsList._rc) arcsList.replaceChildren();
      reconcile(arcsList, arcs, {
        key: (a) => a.id,
        sig: (a) => JSON.stringify(a) + '|' + V.chVersion,
        render: arcNode,
        skip: (k) => !!(ed && ed.startsWith('arc:' + k + ':')),
        flashChanged: flashIt,
      });
    }
  }

  return { el, render, count: () => null, tools: () => [] };
}

export default createOutlineTab;

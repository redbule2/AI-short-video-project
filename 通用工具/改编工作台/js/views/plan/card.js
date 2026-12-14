// plan/card.js · 一张分集卡（样机 m-plan 的 article.ep）。
// createCard(V, epId) → { el, id, update(), isEditing(), commitEditing(), focusField(field) }
//   V 是分集页的共用状态和动作（plan.js 里建的）：V.getEp(id)、V.edit(id, field, value)、V.openMenu(...)、V.index 等。
//   接 / 讲 / 钩 平时是排好的字，点了变打字框（自动长高；Esc、Ctrl+Enter、点别处都是「写完」，字留着，
//   要反悔用打字框自带的 Ctrl+Z；Tab 在三行之间走）。规格 17.8 第 6 条。

import { h, iconNode, autosize } from '../../core/dom.js';
import { rangeLabel, scriptStatus, HOOK_TYPES, fmtLen } from './model.js';

const FIELDS = [
  { key: 'pickup', k: '接', label: '接上集', ph: '这一集开头怎么接住上一集的钩子' },
  { key: 'core', k: '讲', label: '这一集讲什么', ph: '这一集讲的那一件事' },
  { key: 'hook', k: '钩', label: '结尾钩子', ph: '结尾停在什么上，让人想看下一集', gou: true },
];

export function createCard(V, epId) {
  const no = h('span', { class: 'ep__no' });
  const title = h('input', { class: 'input input--plain ep__title', type: 'text', 'aria-label': '集名', placeholder: '给这一集起个名字', maxlength: 40 });
  const range = h('button', { class: 'g-chip g-chip--src', type: 'button', title: '改这一集用哪几章' });
  const look = h('button', { class: 'btn ghost btn--icon sm', type: 'button', 'aria-label': '看原文', title: '看原文' }, iconNode('book'));
  const lock = h('button', { class: 'btn ghost btn--icon sm', type: 'button' });
  const more = h('button', { class: 'btn ghost btn--icon sm', type: 'button', 'aria-label': '这一集的更多操作', title: '更多操作' }, iconNode('more'));
  const head = h('div', { class: 'ep__head' }, no, title, range, look, h('span', { class: 'spacer' }), lock, more);

  const vals = {};
  const jjg = h('div', { class: 'jjg' });
  for (const f of FIELDS) {
    const v = h('div', { class: 'jjg__v', tabindex: '0', role: 'button', dataset: { field: f.key } });
    vals[f.key] = v;
    jjg.append(h('span', { class: ['jjg__k', f.gou && 'jjg__k--gou'], title: f.label }, f.k), v);
  }
  const notes = h('div', { class: 'small faint', hidden: true });
  const foot = h('div', { class: 'ep__foot' });
  const el = h('article', { class: 'ep', dataset: { id: epId }, 'aria-label': '' }, head, jjg, notes, foot);
  el.style.contentVisibility = 'auto';
  el.style.containIntrinsicSize = 'auto 230px';

  let editing = null;   // { field, ta }
  let lastLocked = null;

  const ep = () => V.getEp(epId);
  const busy = () => V.isBusy(epId);

  // ───────── 集名：一直是输入框（样机），改了就存 ─────────
  title.addEventListener('input', () => V.edit(epId, 'title', title.value));
  title.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); title.blur(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); title.blur(); }
  });

  range.addEventListener('click', () => { if (!busy()) V.openRange(epId, range); });
  look.addEventListener('click', () => V.openSource(epId));
  lock.addEventListener('click', () => V.toggleLock(epId));
  more.addEventListener('click', () => V.openMenu(epId, more));

  // ───────── 接 / 讲 / 钩 就地改 ─────────
  for (const f of FIELDS) {
    const v = vals[f.key];
    v.addEventListener('click', () => startEdit(f.key));
    v.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !e.isComposing) { e.preventDefault(); startEdit(f.key); }
    });
  }

  function startEdit(field, caret = 'end') {
    if (busy()) return;
    if (editing && editing.field === field) { editing.ta.focus(); return; }
    if (editing) finish(true);
    const e = ep();
    if (!e) return;
    const f = FIELDS.find((x) => x.key === field);
    const ta = h('textarea', {
      class: 'textarea textarea--plain textarea--auto jjg__v', rows: 1, placeholder: f.ph,
      'aria-label': f.label + '（Esc 或 Ctrl+Enter 写完，字会留着）',
    });
    ta.value = e[field] || '';
    editing = { field, ta };
    vals[field].replaceWith(ta);
    autosize(ta);
    ta.focus();
    const pos = caret === 'start' ? 0 : ta.value.length;
    ta.setSelectionRange(pos, pos);
    ta.addEventListener('input', () => V.edit(epId, field, ta.value));
    ta.addEventListener('keydown', (ev) => {
      if (ev.isComposing) return;
      // Esc 和 Ctrl+Enter 一样：写完，字留着（规格 17.8 第 6 条）。要反悔用打字框里的 Ctrl+Z。
      if (ev.key === 'Escape' || (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey))) {
        ev.preventDefault();
        if (ev.key === 'Escape') ev.stopPropagation();
        finish(true);
        vals[field].focus();
      } else if (ev.key === 'Tab' && !ev.ctrlKey && !ev.altKey) {
        const i = FIELDS.findIndex((x) => x.key === field) + (ev.shiftKey ? -1 : 1);
        if (i >= 0 && i < FIELDS.length) { ev.preventDefault(); startEdit(FIELDS[i].key); }
        // 第一行再往前 / 最后一行再往后：交给浏览器，走到别的控件（先确认这一格）
        else finish(true, true);
      }
    });
    ta.addEventListener('blur', () => {
      // 点了别处：确认（Tab 走到下一格时，下一格已经接手了，这里不用管）
      setTimeout(() => { if (editing && editing.ta === ta && document.activeElement !== ta) finish(true); }, 0);
    });
  }

  // 收起打字框：改动在打字时已经写进大纲了；keep = 收起后按「改完了」处理（重画钩子线等）
  function finish(keep, keepFocus = false) {
    if (!editing) return;
    const { field, ta } = editing;
    editing = null;
    renderField(field);
    if (ta.isConnected) {
      const hadFocus = document.activeElement === ta;
      ta.replaceWith(vals[field]);
      if (hadFocus && !keepFocus) vals[field].focus({ preventScroll: true });
    }
    if (keep) V.committed(epId, field);
  }

  function renderField(field) {
    const e = ep() || {};
    const v = vals[field];
    const text = e[field] || '';
    const f = FIELDS.find((x) => x.key === field);
    v.classList.remove('muted', 'faint');
    if (busy() && field !== 'pickup') {
      v.replaceChildren(h('div', { class: 'skeleton', style: 'width:' + (field === 'core' ? 80 : 60) + '%;margin-top:5px' }));
      v.setAttribute('aria-label', 'AI 正在重出');
      return;
    }
    if (text) v.textContent = text;
    else if (field === 'pickup' && V.indexOf(epId) === 0) { v.textContent = '（第一集，开门见山）'; v.classList.add('muted'); }
    else { v.textContent = '（还没写，点这里写）'; v.classList.add('faint'); }
    v.setAttribute('aria-label', f.label + '：' + (text || '空') + '。按回车改');
    v.title = '点一下就能改';
  }

  function update() {
    const e = ep();
    if (!e) return;
    const i = V.indexOf(epId);
    const isBusy = busy();
    no.textContent = '第 ' + (i + 1) + ' 集';
    el.setAttribute('aria-label', '第 ' + (i + 1) + ' 集 ' + (e.title || ''));
    el.classList.toggle('is-locked', !!e.locked);
    el.classList.toggle('is-busy', isBusy);
    if (document.activeElement !== title && title.value !== (e.title || '')) title.value = e.title || '';
    title.readOnly = isBusy;
    range.textContent = rangeLabel(e.chapters, V.index);
    range.disabled = isBusy;
    look.hidden = !(e.chapters || []).length;
    if (lastLocked !== !!e.locked) {
      lastLocked = !!e.locked;
      lock.replaceChildren(iconNode(e.locked ? 'lock' : 'unlock'));
      const t = e.locked ? '锁着：AI 重出时不动这一集。点一下解锁' : '锁定：AI 重出时不动这一集';
      lock.title = t;
      lock.setAttribute('aria-label', t);
      lock.setAttribute('aria-pressed', e.locked ? 'true' : 'false');
    }
    lock.hidden = isBusy;
    for (const f of FIELDS) if (!editing || editing.field !== f.key) renderField(f.key);
    if (isBusy && editing) finish(true);
    const ns = (e.notes || []).filter(Boolean);
    notes.hidden = !ns.length || isBusy;
    notes.textContent = ns.length ? 'AI 的改编说明：' + ns.join('；') : '';
    renderFoot(e, isBusy);
  }

  function renderFoot(e, isBusy) {
    if (isBusy) {
      foot.replaceChildren(h('span', { class: 'g-chip g-chip--ai' }, h('span', { class: 'g-dot g-dot--busy' }), 'AI 正在重出这一集'));
      return;
    }
    const sc = V.scriptOf(epId);
    const st = scriptStatus(sc, { writing: V.writingOf(epId), staleLocal: V.isStaleLocal(epId) });
    const people = (e.people || []).slice(0, 6).map((n) => h('span', { class: 'g-chip' }, n));
    const hookBtn = h('button', {
      class: 'g-chip', type: 'button', title: '钩子是哪一类（点了换）', 'aria-label': '钩子类型：' + (e.hookType || '没选') + '，点了换',
      onClick: (ev) => V.openHookType(epId, ev.currentTarget),
    }, '钩子：' + (e.hookType || '没选'), iconNode('chev-down'));
    const len = sc && sc.sec ? '约 ' + fmtLen(sc.sec) + ' · ' + (sc.beats || 0) + ' 条' : '目标 ' + fmtLen(e.targetSec || V.episodeSec());
    const status = h('button', {
      class: st.cls, type: 'button', title: '去剧本页看这一集',
      onClick: () => V.gotoScript(epId),
    }, h('span', { class: 'g-dot ' + st.dot }), st.label);
    foot.replaceChildren(...people, hookBtn, h('span', null, len), h('span', { class: 'spacer' }), status);
  }

  return {
    el, id: epId, update,
    isEditing: () => !!editing || document.activeElement === title,
    commitEditing: () => { if (editing) finish(true); },
    focusField: (field) => startEdit(field),
    focusTitle: () => title.focus(),
  };
}

export { FIELDS, HOOK_TYPES };

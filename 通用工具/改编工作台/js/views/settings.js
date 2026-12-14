// 设置（对话框）：AI 用哪个（软件的「AI 用」，和流水线、审片台同一个，12-14 起）；在项目里时再加「这个项目」的时长设置。颜色跟软件的皮肤走，这里不管。
// 项目的存 PATCH /api/projects/:pid { settings }。改了立刻生效，不用点保存。

import { h, debounce } from '../core/dom.js';
import { api } from '../core/api.js';
import { store } from '../core/store.js';
import { modal, toast } from '../core/ui.js';
import { picker, PRIVACY } from '../core/ai.js';

// 项目默认值（和规格第 2 节 project.json 一致）
export const PROJECT_DEFAULTS = { speechRate: 4, actionSec: 2, actionChars: 12, subtitleSec: 2, beatSec: 10, beatWarnSec: 12, beatMaxSec: 15, episodeSec: 120 };

export const PRESETS = [
  { id: 'ai', label: 'AI 短剧', hint: '每集 2 分钟 · 每条 10 秒（默认）', values: { episodeSec: 120, beatSec: 10, beatWarnSec: 12, beatMaxSec: 15, speechRate: 4 } },
  { id: 'live', label: '真人竖屏短剧', hint: '每集 1.5 分钟 · 每条 10 秒', values: { episodeSec: 90, beatSec: 10, beatWarnSec: 12, beatMaxSec: 15, speechRate: 4 } },
  { id: 'custom', label: '自己定', hint: '下面三个数自己填' },
];

export function presetOf(s) {
  for (const p of PRESETS) {
    if (!p.values) continue;
    if (['episodeSec', 'beatSec', 'speechRate'].every((k) => Number(s[k]) === p.values[k])) return p.id;
  }
  return 'custom';
}

let openNow = null;

export function openSettings(ctx = {}) {
  if (openNow) return openNow;
  const pid = ctx.pid || null;
  const body = h('div', { class: 'stack', style: 'gap:20px' }, h('div', { class: 'skeleton', style: 'height:120px' }));
  const m = modal({
    title: '设置',
    body,
    foot: [h('button', { class: 'btn zhu', type: 'button', onClick: () => m.close() }, '好了')],
    onClose: () => { openNow = null; flushProject(); },
  });
  openNow = m;

  let project = pid ? store.get('project') : null;
  let projSettings = null;
  let forceCustom = false;   // 点了「自己定」：即使数字和某个预设一样，也把三个输入框摆出来
  let saveProjectSoon = null;
  let flushProject = () => {};

  // AI 用哪个：建一回，重画时搬着用（下拉框不重建，正在选的不丢）
  const aiField = h('div', { class: 'field' },
    h('span', { class: 'field__label' }, 'AI 用哪个'),
    h('div', { class: 'ai-pick' }, h('span', { class: 'field__hint' }, '正在问软件有哪些 AI…')),
    h('span', { class: 'field__hint' }, PRIVACY + '。选「给我提示词」就不调 AI：把要交代的话给你，贴进你自己开的对话，想用 Claude 的也选它。'));
  picker().then((p) => aiField.children[1].replaceChildren(p || h('span', { class: 'field__hint' }, '软件里没找到能调的 AI：会把要交代的话给你，贴进你自己开的对话。')),
    () => aiField.children[1].replaceChildren(h('span', { class: 'field__hint' }, '没问到软件有哪些 AI，关掉设置再开一次。')));

  Promise.resolve(pid && !project ? store.load(pid, 'project', { quiet: true }).catch(() => null) : project).then((p) => {
    project = p || project;
    render();
  });

  function seg(items, cur, onPick, label) {
    const wrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
    for (const it of items) {
      const on = String(it.value) === String(cur);
      wrap.appendChild(h('button', {
        class: ['seg__item', on && 'is-on'], type: 'button', role: 'radio', 'aria-checked': on ? 'true' : 'false',
        title: it.title || null, id: 'seg-' + label + '-' + it.value,   // 有 id，重画后焦点能放回原处
        onClick: () => onPick(it.value),
      }, it.label));
    }
    // 左右键在选项间移动
    wrap.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const btns = Array.from(wrap.children);
      const i = btns.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      const j = (i + (e.key === 'ArrowRight' ? 1 : -1) + btns.length) % btns.length;
      btns[j].focus();
      btns[j].click();
    });
    return wrap;
  }

  // ───────── 项目设置 ─────────
  function projectSection() {
    if (!pid || !project) return null;
    if (!projSettings) projSettings = { ...PROJECT_DEFAULTS, ...(project.settings || {}) };
    const s = projSettings;
    const preset = forceCustom ? 'custom' : presetOf(s);
    const inputs = h('div', { hidden: preset !== 'custom' });   // .form-row 自己管行距

    if (!saveProjectSoon) {
      saveProjectSoon = debounce(async () => {
        const next = { ...(project.settings || {}), ...projSettings };
        try {
          const res = await api.patch('/api/projects/' + encodeURIComponent(pid), { settings: next });
          const p = res && (res.project || (res.id ? res : null));
          project = p || { ...project, settings: next };
          if (store.pid === pid) store.set('project', project);
        } catch (err) {
          if (err.status && err.status < 500) toast('这个项目的设置没存上：' + err.message, { type: 'error' });
        }
      }, 500);
      flushProject = () => saveProjectSoon.flush();
    }
    const change = (vals) => { Object.assign(projSettings, vals); saveProjectSoon(); };

    const num = (key, label, hint, { min, max, step = 1, toShow = (x) => x, fromShow = (x) => x }) => {
      const id = 'set-' + key;
      const inp = h('input', { class: 'input input--num', type: 'number', id, min, max, step });
      inp.value = String(toShow(s[key]));
      inp.addEventListener('input', () => {
        const v = Number(inp.value);
        if (!Number.isFinite(v) || v < min || v > max) return;
        const real = fromShow(v);
        const vals = { [key]: real };
        // 每条秒数改了：偏长、太长的线跟着走（默认 10 → 12 / 15 的比例）
        if (key === 'beatSec') { vals.beatWarnSec = Math.round(real * 1.2); vals.beatMaxSec = Math.round(real * 1.5); }
        change(vals);
      });
      return h('div', { class: 'form-row' },
        h('label', { for: id, class: 'muted' }, label), inp,
        h('span', { class: 'form-row__hint' }, hint));
    };

    inputs.append(
      num('beatSec', '每条约几秒', '秒（一条 = 一个主要动作）', { min: 3, max: 30 }),
      num('episodeSec', '每集多长', '分钟', { min: 0.5, max: 15, step: 0.5, toShow: (x) => Math.round(x / 30) / 2, fromShow: (x) => Math.round(x * 60) }),
      num('speechRate', '语速', '每秒说几个字（算台词时长用）', { min: 2, max: 8, step: 0.5 }));

    const presetSeg = seg(PRESETS.map((p) => ({ value: p.id, label: p.label, title: p.hint })), preset, (id) => {
      const p = PRESETS.find((x) => x.id === id);
      forceCustom = id === 'custom';
      if (p.values) change(p.values);
      render();
      if (id === 'custom') requestAnimationFrame(() => { const f = document.getElementById('set-beatSec'); if (f) f.focus(); });
    }, '时长预设');
    if (preset === 'custom') inputs.hidden = false;
    const cur = PRESETS.find((p) => p.id === preset);

    return h('section', { class: 'stack modal-section' },
      h('h3', null, '这个项目：《' + (project.title || '') + '》'),
      h('div', { class: 'field' },
        h('span', { class: 'field__label' }, '每集多长、每条几秒'),
        h('div', null, presetSeg),
        h('span', { class: 'field__hint' }, cur ? cur.hint : '')),
      inputs,
      h('span', { class: 'field__hint' }, '只影响以后的估时和检查，已经写好的剧本不会被改。'));
  }

  function render() {
    if (!body.isConnected && openNow !== m) return;
    const focusedId = document.activeElement && body.contains(document.activeElement) ? document.activeElement.id : null;
    // 注意：replaceChildren(null) 会插进一个字「null」（不在项目里时 projectSection() 是 null），所以先滤掉空的
    body.replaceChildren(...[
      h('section', { class: 'stack', style: 'gap:16px' }, aiField),
      projectSection(),
    ].filter(Boolean));
    if (focusedId) { const f = document.getElementById(focusedId); if (f) f.focus(); }
  }

  return m;
}

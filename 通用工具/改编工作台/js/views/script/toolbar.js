// script/toolbar.js · 底下的浮条（div.sp-dock）和打字时的插字条（div.sc-kit）。图纸：设计/03_分集剧本_卡片版.md 第 8 节、第 6 节。
// 浮条：存盘小灯 / 撤销 / 重做 / ＋ 加一条 / 对照原著 / AI 再写 / ⋯ 更多 / 定稿。时长和条数不在这里（在稿纸头上的色带）。
//   「⋯」里：分条 | 纯文本、字号 小 | 中 | 大、专注模式、检查 / 问 AI / 看历史 / 看档案（= 打开右边抽屉切到那个页签）。
// 插字条：正在改的那张卡片里、打字框下面一行：头像按钮插「名字：」，画面 / 字幕 / 音效 插一行。
// 按钮都用 mousedown 挡掉默认动作，点它们时打字框不丢焦点。update() 打字时 150ms 一次，要轻：这里不算时长。

import { h, iconNode, fmtClock } from '../../core/dom.js';
import { menu } from '../../core/ui.js';
import * as M from './model.js';
import { avatarText, addAfterTarget } from './look.js';

const keep = (e) => e.preventDefault();

// 浮条上的一个按钮：图标 + 字（窄了只留图标，提示还在）
function dockBtn(name, text, title, act, extra) {
  return h('button', { class: ['sp-dock__btn', !text && 'is-icon', extra], type: 'button', title, 'aria-label': title, dataset: { act } },
    iconNode(name), text ? h('span', { class: 'sp-dock__txt' }, text) : null);
}

export function createToolbar(V) {
  const dot = h('span', { class: 'save-state__dot', 'aria-hidden': 'true' });
  const saveText = h('span', { class: 'save-state__text sr-only' });
  const save = h('span', { class: 'save-state', role: 'status', 'aria-live': 'polite' }, dot, saveText);
  const undo = dockBtn('undo', '', '撤销 Ctrl+Z', 'undo');
  const redo = dockBtn('redo', '', '重做 Ctrl+Y', 'redo');
  const add = dockBtn('plus', '加一条', '加一条（加在正在改的那一条后面）', 'add');
  const source = dockBtn('book', '对照原著', '对照原著 Ctrl+\\', 'source');
  const again = dockBtn('spark', 'AI 再写', '整集再写一版', 'again', 'sp-dock__btn--ai');
  const more = dockBtn('more', '', '更多', 'more');
  const finalBtn = h('button', { class: 'sp-dock__final', type: 'button', dataset: { act: 'final' } });
  const sep = () => h('span', { class: 'sp-dock__sep', 'aria-hidden': 'true' });
  const sep1 = sep();
  const el = h('div', { class: 'sp-dock', role: 'toolbar', 'aria-label': '剧本工具条' },
    save, undo, redo, sep1, add, source, again, more, finalBtn);

  el.addEventListener('mousedown', (e) => { if (e.target.closest('button')) keep(e); });
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    switch (b.dataset.act) {
      case 'undo': V.undo(); break;
      case 'redo': V.redo(); break;
      case 'add': addBeat(); break;
      case 'source': V.toggleSource(); break;
      case 'again': V.rewriteEpisode(); break;
      case 'more': openMore(); break;
      case 'final': V.toggleFinal(); break;
      default: break;
    }
  });
  save.addEventListener('click', () => { if (save.classList.contains('is-error') && V.sync) V.sync.flush().catch(() => {}); });

  // ＋ 加一条：正在改 / 最近碰过的那一条后面；都没有就加在最后
  function addBeat() {
    if (!V.doc) return;
    const has = (id) => !!M.findBeat(V.doc, id);
    const last = M.flatBeats(V.doc).slice(-1)[0];
    const editing = V.paper && V.paper.editing ? V.paper.editing.beatId : null;
    V.addBeatAfter(addAfterTarget(editing, V.focusBeatId, last && last.beat.id, has));
  }

  function openMore() {
    const has = !!V.doc && V.view === 'doc';
    const ro = V.readOnly;
    const tick = (on) => (on ? 'check' : 'blank');
    const n = (id) => { const c = V.sideCounts && V.sideCounts[id]; return c ? String(c) : null; };
    menu(more, [
      { title: '怎么看' },
      { label: '分条', icon: tick(V.mode !== 'plain'), disabled: !has, fn: () => V.plain.leave() },
      { label: '纯文本', icon: tick(V.mode === 'plain'), disabled: !has || ro, fn: () => V.plain.enter() },
      { title: '字号' },
      ...['小', '中', '大'].map((k) => ({ label: k, icon: tick(V.fontSize === k), fn: () => V.setFontSize(k) })),
      'sep',
      { label: V.focusMode ? '退出专注模式' : '专注模式', icon: 'focus', kbd: 'Ctrl .', fn: () => V.setFocus(!V.focusMode) },
      'sep',
      { label: '检查这一集', icon: 'alert', kbd: n('check'), fn: () => V.openSide('check') },
      { label: '问 AI', icon: 'spark', kbd: n('ai'), fn: () => V.openSide('ai') },
      { label: '看历史', icon: 'history', kbd: n('history'), fn: () => V.openSide('history') },
      { label: '看档案', icon: 'user', kbd: n('bible'), fn: () => V.openSide('bible') },
    ]);
  }

  let saveState = 'saved';
  function setSave(state, text) {
    saveState = state;
    const err = state === 'error' || state === 'conflict';
    save.classList.toggle('is-dirty', state === 'dirty');
    save.classList.toggle('is-saving', state === 'saving');
    save.classList.toggle('is-error', err);
    let t;
    if (state === 'saved') t = '已存 ' + fmtClock();
    else if (state === 'saving') t = '正在存…';
    else if (state === 'dirty') t = '有改动';
    else if (state === 'conflict') t = '别处也改了';
    // 服务端的话（规格 18.3 第 5 条）本身带句号收尾：后面直接接「点这里重试」，不再加逗号
    else t = text ? (/[。！？…]$/.test(text) ? text + '点这里重试' : text + '，点这里重试') : '没存上，点这里重试';
    saveText.textContent = t;
    // 平时那句话只放进提示里（读屏照样念）；没存上、别处也改了才写出来
    saveText.classList.toggle('sr-only', !err);
    save.title = state === 'error' ? t + '\n会自动再试；也可以按 Ctrl+S 立刻存' : t;
  }

  function update() {
    const d = V.doc;
    const has = !!d && V.view === 'doc';
    const ro = V.readOnly;
    el.hidden = V.view === 'noplan';
    save.hidden = !V.sync;
    if (V.sync && !saveText.textContent) setSave(saveState);
    // 纯文本框里动过字（typed，哪怕只多了个空行）：「撤销」能点，把这些字收回去。
    // 拆回来的正文真变了（dirty）：一收回分条就是新的一步，没有能重做的。
    const inPlain = V.mode === 'plain' && !!V.plain;
    const typed = inPlain && !!V.plain.typed;
    const dirty = inPlain && !!V.plain.dirty;
    // 分条里有还没记成一步的改动（打字框还开着、刚打的字）：「撤销」也能点 —— 点了先记成一步、再撤掉。
    // 不然打开一集后头一回改字，打字框开着时「撤销」是灰的，点了没反应。
    const loose = has && !ro && !inPlain && !V.hist.canUndo() && V.hist.size > 0 && !M.sameBody(d, V.hist.current());
    undo.disabled = !has || ro || !(typed || loose || V.hist.canUndo());
    redo.disabled = !has || ro || dirty || !V.hist.canRedo();
    // 定稿以后整页只读：撤销、重做、加一条、AI 再写都用不上，干脆不摆出来（留着灰的只是占地方）
    const fin = has && d.status === 'final';
    undo.hidden = redo.hidden = !has || fin;
    sep1.hidden = !has || fin;
    add.hidden = !has || fin;
    add.disabled = ro || V.mode === 'plain';
    source.setAttribute('aria-pressed', String(!!V.rightOpen));
    again.hidden = !has || fin;
    again.disabled = !has || d.status === 'final' || V.writingThis || !!V.queuedWrite;
    finalBtn.hidden = !has;
    if (has) {
      finalBtn.classList.toggle('is-final', fin);
      const label = fin ? '取消定稿' : '定稿';
      if (finalBtn.textContent !== label) finalBtn.textContent = label;
      finalBtn.title = fin ? '取消定稿，接着改' : '定稿：整页只读，AI 不再动它';
      finalBtn.disabled = V.writingThis;
    }
    if (V.kit) V.kit.render();
  }

  // 中间一栏窄了（< 620）：按钮上的字藏起来只留图标；插字条的快捷键那行也藏
  let observed = null;
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((ents) => {
    for (const en of ents) {
      const w = en.contentRect.width;
      if (!w) continue;
      const c = w < 620;
      en.target.classList.toggle('is-narrow', c);
      if (V.kit && V.kit.setCompact) V.kit.setCompact(c);
    }
  }) : null;
  // 浮条挂到页面上以后才知道外面那一栏是谁：script.js 搭好外壳后调一次
  function watch(box) {
    if (!ro || !box || observed === box) return;
    if (observed) ro.unobserve(observed);
    observed = box;
    ro.observe(box);
  }

  return { el, update, setSave, watch, get saveState() { return saveState; }, destroy() { if (ro) ro.disconnect(); } };
}

// 插字条：头像 = 在光标处插「名字：」；画面 / 字幕 / 音效 插一行。没在编辑就插进最近碰过的那一条（paper.insertText 管）
export function createKit(V) {
  const names = h('span', { class: 'sc-kit__who' });
  const insBtn = (name, text, ins, title, extra) => h('button', { class: ['sc-kit__btn', extra], type: 'button', title, dataset: { ins } }, iconNode(name), h('span', null, text));
  const el = h('div', { class: 'sc-kit' },
    names,
    h('span', { class: 'sc-kit__sep', 'aria-hidden': 'true' }),
    insBtn('film', '画面', '△ ', '插一行画面（△ 开头）'),
    insBtn('caption', '字幕', '字幕：', '插一行字幕'),
    insBtn('sound', '音效', '音效：', '插一行音效', 'sc-kit__btn--snd'),
    h('span', { class: 'sc-kit__keys', 'aria-hidden': 'true' }, 'Tab 换人　Ctrl+Enter 加一条　Esc 写完'));
  el.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const text = b.dataset.ins;
    if (text == null) return;
    V.paper.insertText(text, { line: true });
  });
  let sig = '';
  function render() {
    const list = V.doc ? V.names() : [];
    const s = list.join('\u0001');
    if (s === sig) return;
    sig = s;
    const who = M.whoClassMap(list);
    const txt = avatarText(list);
    names.replaceChildren(...list.map((n) => {
      const a = txt.get(n) || n.slice(0, 1);
      const tip = '插一句：' + n;
      return h('button', { class: ['av', who.get(n), [...a].length > 1 && 'is-2'], type: 'button', title: tip, 'aria-label': tip, dataset: { ins: n + '：' } }, a);
    }));
    names.hidden = !list.length;
  }
  return { el, render, setCompact(c) { el.classList.toggle('is-compact', !!c); } };
}

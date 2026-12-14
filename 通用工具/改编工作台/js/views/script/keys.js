// script/keys.js · 打字框里的键盘（规格第 8 节「键盘」+ 设计师在意的细节 2、3）。
// 输入法拼音没选完（isComposing）时所有快捷键都不响应。
//   Ctrl+Enter 下面加一条并进去 / Ctrl+Shift+Enter 这一场后面加一场 / Tab 行首起台词、再按换人（Shift+Tab 换上一个）
//   Alt+↑/↓ 上移下移 / ↑ 在开头再按 → 上一条末尾 / ↓ 在末尾再按 → 下一条开头 / 空条 Backspace → 删掉回到上一条
//   Ctrl+K 让 AI 改（有选中就改选中的）/ Esc 写完（Ctrl+S 由 SyncDoc 的全局监听立刻存）

import { insertAtCursor } from '../../core/dom.js';
import { toast } from '../../core/ui.js';
import * as M from './model.js';

export function onEditorKeydown(V, e, ta, beatId) {
  if (e.isComposing || e.keyCode === 229) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key;
  const ss = ta.selectionStart;
  const se = ta.selectionEnd;

  if (k !== 'Tab') V.tabState = null;

  if (k === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    V.paper.exitEdit({ focusBeat: true });
    return;
  }
  if (mod && k === 'Enter') {
    e.preventDefault();
    if (e.shiftKey) {
      const hit = M.findBeat(V.doc, beatId);
      if (hit) V.addSceneAfter(hit.scene.id);
    } else {
      V.addBeatAfter(beatId);
    }
    return;
  }
  if (k === 'Tab' && !mod && !e.altKey) {
    e.preventDefault();            // 不管在不在行首都别让焦点跑掉
    tabName(V, ta, beatId, e.shiftKey ? -1 : 1);
    return;
  }
  if (e.altKey && !mod && (k === 'ArrowUp' || k === 'ArrowDown')) {
    e.preventDefault();
    V.moveBeat(beatId, k === 'ArrowUp' ? -1 : 1);
    return;
  }
  if (!mod && !e.altKey && !e.shiftKey && k === 'ArrowUp' && ss === 0 && se === 0) {
    const flat = M.flatBeats(V.doc);
    const i = flat.findIndex((x) => x.beat.id === beatId);
    if (i > 0) { e.preventDefault(); V.paper.enterEdit(flat[i - 1].beat.id, { caret: 'end', scroll: 'nearest' }); }
    return;
  }
  if (!mod && !e.altKey && !e.shiftKey && k === 'ArrowDown' && ss === ta.value.length && se === ss) {
    const flat = M.flatBeats(V.doc);
    const i = flat.findIndex((x) => x.beat.id === beatId);
    if (i >= 0 && i < flat.length - 1) { e.preventDefault(); V.paper.enterEdit(flat[i + 1].beat.id, { caret: 'start', scroll: 'nearest' }); }
    return;
  }
  if (k === 'Backspace' && !mod && ta.value === '') {
    const flat = M.flatBeats(V.doc);
    if (flat.length <= 1) return;   // 最后一条不删
    e.preventDefault();
    V.deleteBeat(beatId, { quiet: true, focusPrev: true });
    return;
  }
  if (mod && !e.altKey && (k === 'k' || k === 'K')) {
    e.preventDefault();
    const sel = se > ss ? { start: ss, end: se } : null;
    V.paper.exitEdit({ silent: false });
    V.askRewrite(beatId, { selection: sel });
  }
}

// 行首（或空行）按 Tab：插入「名字：」，名字按这一集说话人轮流；紧接着再按换下一个（Shift+Tab 换上一个）
function tabName(V, ta, beatId, dir) {
  const st = V.tabState;
  // 连按 Tab 时名单不跟着变（插进去的名字会改变出场顺序）
  let names = st && st.beatId === beatId && st.names ? st.names : V.names();
  const pos = ta.selectionStart;
  if (st && st.beatId === beatId && ta.selectionStart === ta.selectionEnd && pos === st.start + st.text.length && ta.value.slice(st.start, pos) === st.text && names.length) {
    const idx = (st.idx + dir + names.length) % names.length;
    const text = names[idx] + '：';
    ta.setSelectionRange(st.start, pos);
    insertAtCursor(ta, text);
    V.tabState = { beatId, start: st.start, text, idx, names };
    return;
  }
  if (ta.selectionStart !== ta.selectionEnd) return;
  names = V.names();
  const info = M.lineStartInfo(ta.value, pos);
  if (!info.atStart) return;     // 不在行首：什么都不做
  if (!names.length) {
    toast('这一集还没有人物。先在分集大纲里写上出场的人，或者直接打「名字：」。', { ms: 3500 });
    return;
  }
  let idx = M.firstSpeakerIndex(names, M.lastSpeakerBefore(ta.value, info.lineStart));
  if (dir < 0) idx = (idx - 1 + names.length) % names.length;
  const text = names[idx] + '：';
  // 行首前面的空格一起换掉
  if (pos > info.lineStart) ta.setSelectionRange(info.lineStart, pos);
  insertAtCursor(ta, text);
  V.tabState = { beatId, start: info.lineStart, text, idx, names };
}

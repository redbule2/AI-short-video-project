// script/wb.js · 给右栏（script/side.js，V3b）用的接口。右栏只通过它读数据、改稿，不自己去动剧本对象。
//
// wb = {
//   ctx, pid, eid,
//   episode / prevEpisode / nextEpisode      大纲里的集（可能为 null）
//   script                                  当前剧本（活的对象 = sync.doc；没写过是 null）
//   prevScript                              上一集的剧本：同步取缓存，没拉过会顺手去拉，拉到后发一次 'script'；没有是 null
//   loadPrevScript() → Promise<剧本|null>    想等它就用这个
//   plan / bible / chapters                 已加载的数据（bible 可能晚一点到，到了发 'script'）
//   settings                                项目的时长设置（补齐默认值）
//   readOnly                                定稿，或 AI 正在写这一集
//   focusBeatId                             光标所在的条
//   names                                   这一集的人（说过话的按出场顺序 + 大纲里的人）
//   jobs                                    本项目的任务表（store 里的缓存）
//   chapterNo(chapterId) / beatNo(beatId)   显示用的编号
//   on(type, fn) → 取消函数
//     'episode' 换集了 | 'script' 正文变了（合并到 300ms 一次）| 'focus' { beatId } 光标换条了
//     'sugg' 建议或批注变了 | 'job' Job（和这一集有关的任务变了）| 'showSource' { beatId } 有人点了「看原著」
//   scrollToBeat(beatId, { flash = true, edit = false })
//   acceptSuggestion(id) / rejectSuggestion(id) / acceptAll(jobId?) → Promise<条数> / rejectAll(jobId?) → 条数
//   applyNoteFix(noteId) / setNoteState(noteId, 'done'|'dismissed')
//   insertText(text, { line = true })       往正在编辑的那一条的光标处插字（line：不在行首就先换行）；没在编辑返回 false
//   flush() / reload()                      reload：从服务端重新拿（恢复历史之后用）
//   startJob(type, params) → Promise<Job>   先 flush 再发任务
//   setSideCount(tab, n)                    右栏页签上的数字（tab：source|bible|ai|check|history）；右栏自己画页签时也可以只读 sideCounts
// }
// 这些改稿动作都进撤销栈、触发保存、更新稿纸。定稿或 AI 正在写时改稿动作什么都不做（返回 false / 0）。

import { api } from '../../core/api.js';
import { store } from '../../core/store.js';
import * as M from './model.js';

export function createWb(V) {
  const plainTyped = () => V.mode === 'plain' && !!V.plain && !!V.plain.typed;
  const subs = new Map();
  let scriptTimer = null;

  function on(type, fn) {
    if (!subs.has(type)) subs.set(type, new Set());
    subs.get(type).add(fn);
    return () => { const s = subs.get(type); if (s) s.delete(fn); };
  }
  function fire(type, data) {
    const set = subs.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try { fn(data); } catch (err) { console.error('右栏回调出错', type, err); }
    }
  }
  // 'script' 合并到 300ms 一次；其余的马上发
  function emit(type, data) {
    if (type === 'script') {
      if (scriptTimer) return;
      scriptTimer = setTimeout(() => { scriptTimer = null; fire('script'); }, 300);
      return;
    }
    fire(type, data);
  }

  function prevEpisode() {
    const eps = (V.plan && V.plan.episodes) || [];
    const i = V.epIndex;
    return i > 0 ? eps[i - 1] : null;
  }
  function nextEpisode() {
    const eps = (V.plan && V.plan.episodes) || [];
    const i = V.epIndex;
    return i >= 0 && i < eps.length - 1 ? eps[i + 1] : null;
  }

  async function loadPrevScript() {
    const ep = prevEpisode();
    if (!ep) return null;
    if (V.prevCache.has(ep.id)) return V.prevCache.get(ep.id);
    let s = null;
    // 剧本列表里没有的集（没写过）不去拉，免得多一个 404 的请求
    if (V.summaries instanceof Map && !V.summaries.has(ep.id)) { V.prevCache.set(ep.id, null); return null; }
    try {
      s = await api.get('/api/projects/' + encodeURIComponent(V.pid) + '/scripts/' + encodeURIComponent(ep.id), null, { quiet: true });
    } catch { s = null; }
    V.prevCache.set(ep.id, s);
    return s;
  }

  const wb = {
    get ctx() { return V.ctx; },
    get pid() { return V.pid; },
    get eid() { return V.eid; },
    get episode() { return V.ep; },
    get prevEpisode() { return prevEpisode(); },
    get nextEpisode() { return nextEpisode(); },
    get script() { return V.doc; },
    get prevScript() {
      const ep = prevEpisode();
      if (!ep) return null;
      if (V.prevCache.has(ep.id)) return V.prevCache.get(ep.id);
      loadPrevScript().then(() => emit('script'));
      return null;
    },
    loadPrevScript,
    get plan() { return V.plan; },
    get bible() { return V.bible; },
    get chapters() { return V.chapters; },
    get settings() { return V.settings; },
    get readOnly() { return V.readOnly; },
    get focusBeatId() { return V.focusBeatId; },
    get names() { return V.names(); },
    get jobs() { return store.get('jobs') || []; },
    get sideCounts() { return { ...V.sideCounts }; },
    chapterNo: (cid) => V.chapterNo(cid),
    beatNo: (bid) => V.beatNo(bid),
    on,
    scrollToBeat(beatId, { flash = true, edit = false } = {}) {
      if (!V.doc || !M.findBeat(V.doc, beatId)) return false;
      if (edit && !V.readOnly) V.paper.enterEdit(beatId, { caret: 'end', scroll: true });
      else V.paper.scrollToBeat(beatId, { flash });
      if (!edit) V.setFocusBeat(beatId);
      return true;
    },
    acceptSuggestion: (id) => !!V.acceptSuggestion(id),
    rejectSuggestion: (id) => !!V.rejectSuggestion(id),
    acceptAll: (jobId) => V.acceptAll(jobId || null),
    rejectAll: (jobId) => V.rejectAll(jobId || null),
    applyNoteFix: (noteId) => V.applyNoteFix(noteId),
    setNoteState: (noteId, state) => V.setNoteState(noteId, state),
    insertText: (text, opts) => V.paper.insertText(text, opts),
    flush: () => V.flushAll(),
    reload: () => V.reload(),
    startJob: (type, params) => V.startJob(type, params),
    setSideCount(tab, n) {
      V.sideCounts[tab] = n;
    },
    // V3b 补的：右栏「已全部照改 · 撤回」要知道最近一步是什么、能撤回；档案页签点名字要知道是不是正在编辑
    // 纯文本框里动过字（V.plain.typed）时：这时点撤销，收回的是框里刚打的字，栈顶那一步撤不到 ——
    // undoLabel 回 null（右栏的「撤回」藏起来），undo() 也不出手（不然撤掉的是刚打的字，「全部照改」还在，按钮却没了）。
    get undoLabel() { return V.doc && V.hist.canUndo() && !plainTyped() ? V.hist.undoLabel() : null; },
    undo() {
      if (!V.doc || V.readOnly || !V.hist.canUndo() || plainTyped()) return false;
      V.undo();
      return true;
    },
    // 提示条上的「撤回」：只撤它说的那一步（stepId = 那一步刚记下时 V.hist.stepId() 给的记号；同名的两步记号不一样）。
    // 纯文本里动过字、或者后面又有了别的步（哪怕名字一样）→ 不出手，回 false
    undoIf(stepId) {
      if (!V.doc || V.readOnly || plainTyped() || !V.hist.canUndo() || stepId == null || V.hist.stepId() !== stepId) return false;
      V.undo();
      return true;
    },
    get editingBeatId() { return V.paper && V.paper.editing ? V.paper.editing.beatId : null; },

    // 内部用（script.js）
    _emit: emit,
    _has: (type) => !!(subs.get(type) && subs.get(type).size),
    _clear: () => { clearTimeout(scriptTimer); scriptTimer = null; subs.clear(); },
  };
  return wb;
}

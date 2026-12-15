// script/plain.js · 纯文本模式：整集一个大打字框（规格 3 节的文本格式），停手 0.8 秒就按格式拆回条、存盘。
// 切过去再切回来、字一个没改 → 什么都不变；改了 → 整个算一步撤销（设计师在意的细节 13）。
// 拆回条时，每次都对着「切进来时的那份稿子」拆（M.applyPlainText）：同样的字 = 同一条，出处、锁定、建议都跟着；
// 中途删掉又粘回来的条也认得回来；字改回切进来时的样子，稿子就和切进来时一模一样。认不出的当新条。
// 「改没改」看拆回来的正文（和切进来时比），不看框里的字面：只多了空行空格不算改。

import { h, debounce, autosize } from '../../core/dom.js';
import { toast } from '../../core/ui.js';
import { serializeEpisode, parseEpisodeText } from '../../core/scriptfmt.js';
import * as M from './model.js';

// 离开纯文本时，框里一场正文也拆不出来（整个删空了、只剩集名或接讲钩）：这次改的不算数，原稿不动 —— 告诉一声，别悄悄的
export const PLAIN_LOST = '纯文本框里没有正文，没法拆成一条条。稿子还是清空之前的样子。';

export function createPlain(V) {
  let ta = null;
  let note = null;
  let baseText = '';      // 切进来时的文字
  let applied = '';       // 最近一次拆回条的文字
  let enterSnap = null;   // 切进来时的整份稿子（正文 + 建议 + 批注）：框里的字每次都对着它拆
  let mine = null;        // 我这边最近一次拆完的稿子（别处来了改动时，拿它看正文是不是被别处动了）
  let held = null;        // 这一趟里因为条被删了、暂时拿下来的建议 / 批注（条粘回来时放回去）
  let baseParsed = null;  // baseText 拆出来的样子（用到时才拆）
  let problems = [];
  let shown = 0;          // 浮条上的撤销 / 重做，现在是按哪种情形摆的（dockKey）

  const pending = () => !!ta && ta.value !== applied;                        // 框里有还没拆回条的字
  const bodyChanged = () => !!enterSnap && !M.sameBody(V.doc, enterSnap);     // 拆回来的正文和切进来时不一样
  const touched = () => !!ta && ta.value !== baseText;                        // 框里的字面和切进来时不一样（哪怕只多了个空行）
  // dirty：现在离开纯文本，会记成新的一步（还没拆回条的字先当它会）→「重做」要灰
  const isDirty = () => V.mode === 'plain' && (pending() || bodyChanged());
  // typed：框里动过字 →「撤销」能点；点了只是把这些字收回去（正文没变的，回到分条就停，不再往回多撤）
  const isTyped = () => V.mode === 'plain' && (touched() || pending() || bodyChanged());
  // 这两样一变，浮条跟着变一次。只在变的那一下调，打字不卡。
  const dockKey = () => (isDirty() ? 2 : 0) + (isTyped() ? 1 : 0);
  function syncDock() {
    const k = dockKey();
    if (k === shown) return;
    shown = k;
    V.toolbar.update();
    V.emit('sugg');   // 右栏的「撤回」跟着亮 / 藏
  }

  const parse = (text) => parseEpisodeText(text, { noToChapterId: (k) => V.noToIdMap.get(Number(k)) ?? null });

  function serialize() {
    return serializeEpisode(V.doc, { chapterIdToNo: V.chapterNoMap, no: V.epNo(V.ep), withSec: false });
  }

  function build() {
    ta = h('textarea', { class: 'sc-text', spellcheck: 'false', 'aria-label': '第 ' + V.epNo(V.ep) + ' 集全文' });
    ta.value = applied;
    autosize(ta);
    note = h('div', { class: 'note note--warn note--bar', role: 'status', hidden: true });
    ta.addEventListener('input', () => { applySoon(); syncDock(); });
    ta.addEventListener('blur', () => applyLater());
    watchPress();
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
        // 纯文本里 Tab 打一个全角空格，不让焦点跑掉
        e.preventDefault();
        document.execCommand('insertText', false, '　');
      }
    });
    // 同一个头（小字 + 集名，放进页头、不跟着滚），下面一张卡片里一个大打字框
    const title = h('div', { class: 'sc-title' },
      h('div', { class: 'sc-title__txt' },
        h('span', { class: 'sc-title__no' }, '第 ' + V.epNo(V.ep) + ' 集'),
        h('span', { class: 'sc-title__name' }, (V.doc && V.doc.title) || '')));
    const page = h('article', { class: 'sc-page' },
      h('div', { class: 'sc-plain__hint' }, '「场1｜内｜地点｜日」起一场，「【1】」起一条，△ 画面，「名字：」台词。停手一会儿自动拆回一条条的。'),
      note,
      h('div', { class: 'sc-textcard' }, ta));
    requestAnimationFrame(() => { if (ta && ta.isConnected) { ta.focus({ preventScroll: true }); ta.setSelectionRange(0, 0); } });
    return { title, page };
  }

  function enter() {
    if (!V.doc) return;
    if (V.readOnly) { if (V.doc.status === 'final') toast('这一集已经定稿。要改的话先点「取消定稿」。'); return; }
    if (V.mode === 'plain') return;
    V.paper.exitEdit({ silent: true });
    V.selbar.hide();
    V.commitStep();
    baseText = serialize();
    applied = baseText;
    enterSnap = M.snapshot(V.doc);
    mine = enterSnap;
    held = M.plainHeld();
    baseParsed = null;
    problems = [];
    shown = 0;
    V.mode = 'plain';
    V.paper.render();
    V.toolbar.update();
  }

  // 鼠标正按着没松开（按下的时刻；超过 5 秒就不当它还按着）。
  // 这时候不拆：一拆右栏就跟着重画，鼠标按着的那个按钮正好被换掉，这一下就点空了，得点第二下。
  let downAt = 0;
  let offPress = null;
  const pressing = () => downAt > 0 && Date.now() - downAt < 5000;
  function watchPress() {
    if (offPress) return;
    const down = () => { downAt = Date.now(); };
    const up = () => { downAt = 0; };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', up);
    offPress = () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', up);
      offPress = null;
      downAt = 0;
    };
  }
  // 定时拆（停手 0.8 秒；框失了焦 0.25 秒）：鼠标还按着就再等等
  const timed = () => { if (pressing()) { applyLater(); return; } apply(); };
  const applySoon = debounce(timed, 800);
  const applyLater = debounce(timed, 250);

  // 把框里的字拆回条，写进稿子（不进撤销栈；离开纯文本时整个算一步）
  function apply() {
    if (V.mode !== 'plain' || !ta || !V.doc || V.readOnly) return false;
    const text = ta.value;
    if (text === applied) return false;
    let parsed = null;
    if (text === baseText) {
      problems = [];   // 字改回了切进来时的样子：不用拆，整份放回切进来时的样子
    } else {
      parsed = parse(text);
      problems = parsed.problems || [];
      if (!(parsed.scenes || []).length) {
        showNote('一场也没认出来，先没拆。每一场用「场1｜内｜地点｜日」这样一行起头。');
        return false;
      }
      if (!baseParsed) baseParsed = parse(baseText);
    }
    M.applyPlainText(V.doc, enterSnap, { text, baseText, parsed, baseParsed, newId: M.makeId, held });
    applied = text;
    mine = M.snapshot(V.doc);
    V.sync.touch();
    shown = dockKey();
    V.toolbar.update();
    V.eplist.renderCurrent();
    V.emit('script');
    V.emit('sugg');
    showNote(problems.length ? problems.length + ' 处没认准：' + problems.slice(0, 2).map((p) => '第 ' + p.line + ' 行' + p.msg).join('；') + (problems.length > 2 ? '……' : '') : '');
    return true;
  }

  function showNote(text) {
    if (!note) return;
    note.hidden = !text;
    note.textContent = text || '';
  }

  // 回到分条；字没改过 → 什么都不变。
  // 回 { stepped, lost }：stepped = 纯文本里改的记成了一步「纯文本里改的」（只多了空行空格、正文其实没变的不算）；
  //                    lost = 框里还有一场也没认出来、没拆成条的字（没留下）
  function leave({ silent = false } = {}) {
    if (V.mode !== 'plain') return { stepped: false, lost: false };
    applySoon.cancel();
    applyLater.cancel();
    if (offPress) offPress();
    if (ta) apply();
    const lost = pending();
    const changed = bodyChanged();
    V.mode = 'beats';
    ta = null; note = null;
    shown = 0;
    enterSnap = null; mine = null; held = null; baseParsed = null;
    const stepped = changed ? V.commitStep('纯文本里改的') === true : false;
    if (!silent) {
      V.paper.render();
      V.toolbar.update();
      V.emit('sugg');
      if (lost) toast(PLAIN_LOST, { ms: 4000 });
      else if (problems.length) toast('有 ' + problems.length + ' 处没认准，已经按最接近的意思拆好了，看一眼。', { ms: 4000 });
    }
    problems = [];
    return { stepped, lost };
  }

  // 别处来的改动。只动了建议 / 批注 → 不管（下次拆的时候会带上）；
  // 正文被别处动了 → 往后对着新的这一份拆；框里没有还没拆的字，就把框里的字也换成新的
  function onRemote(reason) {
    if (!ta) return;
    if ((reason !== 'replaced' && reason !== 'remote') || (mine && M.sameBody(V.doc, mine))) { V.toolbar.update(); return; }
    const now = serialize();
    enterSnap = M.snapshot(V.doc);
    mine = enterSnap;
    held = M.plainHeld();
    baseParsed = null;
    baseText = now;
    // 正在改又被换稿：不动框里的字（存盘那一层会走合并 / 冲突）；等它停手自己拆，对着新的这一份
    if (pending()) { syncDock(); return; }
    if (now !== applied) {
      const pos = ta.selectionStart;
      ta.value = now;
      applied = now;
      try { ta.setSelectionRange(Math.min(pos, now.length), Math.min(pos, now.length)); } catch { /* 没关系 */ }
      toast('这一集的稿子换过了，纯文本也换成了最新的。', { ms: 3000 });
    }
    syncDock();
  }

  return { build, enter, leave, apply, onRemote, get active() { return V.mode === 'plain'; }, get dirty() { return isDirty(); }, get typed() { return isTyped(); } };
}

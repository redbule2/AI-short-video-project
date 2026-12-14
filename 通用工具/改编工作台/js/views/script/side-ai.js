// script/side-ai.js · 右栏「AI」页签：对整集提要求
// - 预设小标签（节奏再快一点 / 加强结尾钩子 / 压到 N 条 / 台词更像人说的 / 帮我审一遍）+ 输入框（Ctrl+Enter 发）。
// - 发出去 = wb.startJob('revise', { episodeId, instruction })；等的时候「AI 正在看这一集…」+ 取消；
//   回来显示 job.result.say +「全部照改 / 全部不改」（wb.acceptAll(jobId) / wb.rejectAll(jobId)），点过之后变成一行小字「已全部照改 · 撤回」。
// - 「帮我审一遍」= review 任务，回来后（人还在这个页签上时）自动切到「检查」。
// - 出错写人话 +「再试一次」。对话记录每集各存各的（prefs，每集最多 30 条）。
// - 定稿的集：输入框禁用并说明。底下固定一行小字「AI 只给建议，不会直接改你的稿子。」

import { h, iconNode } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { prefs } from '../../core/store.js';
import { toast } from '../../core/ui.js';
import { pushLog, squeezeTarget } from './side-logic.js';
import { openSuggestionCount, flatBeats } from './model.js';

const REVIEW = '帮我审一遍';

export function createAiPane(S) {
  const { wb } = S;
  const scroll = h('div', { class: 'col__scroll', 'aria-live': 'polite' });
  const presets = h('div', { class: 'ai-presets' });
  const ta = h('textarea', { class: 'textarea', style: 'min-height:72px', placeholder: '对这一集提要求，比如：这场戏的对话再口语一点', 'aria-label': '对这一集提要求' });
  const sendBtn = h('button', { class: 'btn btn--ai', type: 'button', title: '发给 AI（Ctrl+Enter）', onClick: () => sendFromBox() }, iconNode('spark'), '发给 AI');
  const lockNote = h('div', { class: 'note', hidden: true, style: 'padding:6px 10px' });
  const hint = h('span', { class: 'field__hint grow' }, 'AI 只给建议，不会直接改你的稿子。');
  const box = h('div', { class: 'ai-box' }, presets, lockNote, ta, h('div', { class: 'row' }, hint, sendBtn));
  const el = h('div', { class: 'pane' }, scroll, box);

  let eid = null;
  let log = [];
  const drafts = new Map();       // 每集没发出去的字
  let sending = false;

  const key = (e = eid) => 'script:ai:' + S.pid + ':' + e;
  const save = () => { if (eid) prefs.set(key(), log); };
  const update = (entry) => { log = pushLog(log, entry); save(); render(); };
  const entryOf = (jobId) => log.find((x) => x.role === 'ai' && x.jobId === jobId);

  // ───────── 预设 ─────────
  function presetList() {
    const s = wb.script;
    const n = s ? flatBeats(s).length : 0;
    const st = wb.settings || {};
    const target = (wb.episode && wb.episode.targetSec) || st.episodeSec;
    return ['节奏再快一点', '加强结尾钩子', '压到 ' + squeezeTarget(n, target, st.beatSec) + ' 条', '台词更像人说的', REVIEW];
  }
  function renderPresets(disabled) {
    presets.replaceChildren(...presetList().map((p) => h('button', {
      class: 'g-chip g-chip--ai', type: 'button', disabled,
      title: p === REVIEW ? '让 AI 把这一集从头审一遍，意见放进「检查」页签' : '填进输入框',
      onClick: () => {
        if (p === REVIEW) { send(REVIEW, 'review'); return; }
        const v = ta.value.trim();
        ta.value = v ? (v.includes(p) ? v : v.replace(/[，。；\s]+$/, '') + '；' + p) : p;
        drafts.set(eid, ta.value);
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      },
    }, p)));
  }

  // ───────── 能不能发 ─────────
  function blockReason() {
    const s = wb.script;
    if (!s) return '这一集还没写';
    if (s.status === 'final') return '这一集已经定稿，AI 不会再动它。要提要求，先在稿纸上方点「取消定稿」。';
    if (wb.readOnly) return 'AI 正在写这一集，写完再提要求。';
    return '';
  }

  // ───────── 发 ─────────
  function sendFromBox() {
    const v = ta.value.trim();
    if (!v) { ta.focus(); toast('先写一句要求，或者点上面的小标签。', { ms: 2200 }); return; }
    send(v, v === REVIEW ? 'review' : 'revise');
  }

  async function send(text, kind, { reuse = null } = {}) {
    if (sending) return;
    const why = blockReason();
    if (why) { toast(why, { ms: 3000 }); return; }
    if (!reuse && log.some((x) => x.role === 'ai' && x.state === 'wait')) { toast('上一个要求 AI 还在看，等它回来再发，或者先点「取消」。', { ms: 3000 }); return; }
    sending = true;
    const at = Date.now();
    const myEid = eid;
    let entry = reuse;
    if (!entry) {
      log = pushLog(log, { id: 'm' + at, role: 'me', text, at });
      entry = { id: 'a' + at, role: 'ai', kind, instruction: kind === 'review' ? '' : text, state: 'wait', at };
      if (kind !== 'review') { ta.value = ''; drafts.delete(eid); }
    } else {
      entry = { ...entry, state: 'wait', err: null, jobId: null, done: null };
    }
    update(entry);
    scrollEnd();
    try {
      const params = kind === 'review' ? { episodeId: myEid } : { episodeId: myEid, instruction: text };
      const job = await wb.startJob(kind, params);
      if (eid !== myEid) { // 发出去的时候已经换集了：记进那一集的记录
        const other = prefs.get(key(myEid), []);
        prefs.set(key(myEid), pushLog(other, { ...entry, jobId: job && job.id }));
        return;
      }
      entry = { ...entry, jobId: job && job.id };
      update(entry);
      if (job) onJob(job);
      // 发出去之前就做完的（演示模式很快）：从任务表里补一次
      const known = (wb.jobs || []).find((j) => j.id === entry.jobId);
      if (known) onJob(known);
    } catch (err) {
      if (eid === myEid) update({ ...entry, state: 'error', err: (err && err.message) || '没发出去：连不上本机的服务。' });
    } finally {
      sending = false;
    }
  }

  async function cancel(entry) {
    if (!entry.jobId) return;
    try { await api.post('/api/jobs/' + encodeURIComponent(entry.jobId) + '/cancel', {}, { quiet: true }); }
    catch (err) { toast((err && err.message) || '没停下来，再点一次。', { type: 'error' }); }
  }

  // ───────── 任务回来 ─────────
  function onJob(job) {
    if (!job || !['revise', 'review'].includes(job.type)) return;
    const entry = entryOf(job.id);
    if (!entry || entry.state !== 'wait') return;
    if (job.state === 'done') {
      const r = job.result || {};
      const next = { ...entry, state: 'done', say: r.say || '', count: Number(r.count) || 0 };
      update(next);
      scrollEnd();
      if (job.type === 'review' && S.current() === 'ai' && S.isShown('ai')) S.switchTo('check');
    } else if (job.state === 'error') {
      update({ ...entry, state: 'error', err: (job.error && job.error.message) || 'AI 这次没答上来。' });
    } else if (job.state === 'canceled') {
      update({ ...entry, state: 'canceled' });
    }
  }

  // 回到这一集时：等着的那几条，任务可能早就做完了
  function reconcile() {
    for (const e of log) {
      if (e.role !== 'ai' || e.state !== 'wait') continue;
      const j = (wb.jobs || []).find((x) => x.id === e.jobId);
      if (j) onJob(j);
      else if (!e.jobId && Date.now() - (e.at || 0) > 60000) update({ ...e, state: 'error', err: '这个要求没发出去。' });
    }
  }

  // ───────── 画 ─────────
  function scrollEnd() { requestAnimationFrame(() => { scroll.scrollTop = scroll.scrollHeight; }); }

  function aiMsg(e) {
    const kids = [];
    const s = wb.script;
    if (e.state === 'wait') {
      kids.push(h('div', { class: 'row', style: 'gap:8px' }, h('i', { class: 'wt-ring', 'aria-hidden': 'true' }),
        h('span', { class: 'grow' }, e.kind === 'review' ? 'AI 正在审这一集…' : 'AI 正在看这一集…'),
        h('button', { class: 'btn ghost sm', type: 'button', disabled: !e.jobId, onClick: () => cancel(e) }, '取消')));
      return h('div', { class: 'ai-msg ai-msg--ai', 'aria-busy': 'true' }, kids);
    }
    if (e.state === 'error') {
      kids.push(h('div', null, (e.err || 'AI 这次没答上来。').replace(/[。.]?$/, '。') + '可以再试一次；还不行就换个说法，或者过一会儿再发。'),
        h('div', { class: 'ai-msg__acts' }, h('button', { class: 'btn sm', type: 'button', onClick: () => send(e.kind === 'review' ? REVIEW : e.instruction, e.kind, { reuse: e }) }, iconNode('refresh'), '再试一次')));
      return h('div', { class: 'ai-msg ai-msg--ai ai-msg--error', role: 'alert' }, kids);
    }
    if (e.state === 'canceled') return h('div', { class: 'ai-msg ai-msg--ai ai-msg--wait' }, '已经停下了，稿子没动。');
    if (e.kind === 'review') {
      kids.push(h('div', null, e.count ? '审完了，提了 ' + e.count + ' 条意见，都放在「检查」页签里了。只提不改，你看着处理。' : '审完了，没挑出要改的地方。'));
      if (e.count) kids.push(h('div', { class: 'ai-msg__acts' }, h('button', { class: 'btn sm', type: 'button', onClick: () => S.switchTo('check') }, '去「检查」看看')));
      return h('div', { class: 'ai-msg ai-msg--ai' }, kids);
    }
    // revise
    kids.push(h('div', null, e.say || (e.count ? '改好了，放在稿纸上那几条的下面了。' : '看完了，这次没有要改的地方。')));
    const open = s ? openSuggestionCount(s, e.jobId) : 0;
    const ro = !!blockReason();
    if (e.done) {
      const undoable = e.done === wb.undoLabel;
      kids.push(h('div', { class: 'ai-msg__meta' }, e.done === '全部照改' ? '已全部照改' : '已全部不改',
        undoable ? ' · ' : null,
        undoable ? h('button', { class: 'toast__act', type: 'button', style: 'color:inherit', onClick: () => { if (wb.undo()) update({ ...e, done: null }); } }, '撤回') : null));
    } else if (open > 0) {
      kids.push(h('div', { class: 'ai-msg__acts' },
        h('button', { class: 'btn sm', type: 'button', disabled: ro, onClick: async () => { const n = await wb.acceptAll(e.jobId); if (n) update({ ...e, done: '全部照改' }); } }, '全部照改'),
        h('button', { class: 'btn ghost sm', type: 'button', disabled: ro, onClick: () => { const n = wb.rejectAll(e.jobId); if (n) update({ ...e, done: '全部不改' }); } }, '全部不改'),
        h('span', { class: 'small', style: 'opacity:.8;align-self:center' }, '还有 ' + open + ' 条没处理')));
    } else if (e.count) {
      kids.push(h('div', { class: 'ai-msg__meta' }, '这几条建议都处理过了。'));
    }
    return h('div', { class: 'ai-msg ai-msg--ai' }, kids);
  }

  function render() {
    if (!wb.script) {
      scroll.replaceChildren(S.notWritten());
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const why = blockReason();
    ta.disabled = !!why;
    sendBtn.disabled = !!why;
    lockNote.hidden = !why;
    lockNote.textContent = why;
    renderPresets(!!why);
    const atEnd = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 40;
    const kids = [];
    if (!log.length) {
      kids.push(h('div', { class: 'pane__hint' }, '对整集提要求，比如「前 3 条太慢了，一上来就要紧张」。AI 会把改法一条条挂在稿纸上对应的条下面，你看着照改。'));
    }
    for (const e of log) kids.push(e.role === 'me' ? h('div', { class: 'ai-msg ai-msg--me' }, e.text) : aiMsg(e));
    scroll.replaceChildren(...kids);
    if (atEnd) scroll.scrollTop = scroll.scrollHeight;
  }

  ta.addEventListener('input', () => drafts.set(eid, ta.value));
  ta.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendFromBox(); }
  });

  const offs = [
    wb.on('job', (job) => onJob(job)),
    wb.on('sugg', () => render()),
    wb.on('script', () => render()),
  ];

  return {
    el,
    show() { render(); },
    hide() {},
    onEpisode() {
      if (wb.eid === eid) { render(); return; }
      if (eid) drafts.set(eid, ta.value);
      eid = wb.eid;
      log = prefs.get(key(), []);
      if (!Array.isArray(log)) log = [];
      ta.value = drafts.get(eid) || '';
      render();
      reconcile();
      scrollEnd();
    },
    destroy() { for (const f of offs) f(); },
  };
}

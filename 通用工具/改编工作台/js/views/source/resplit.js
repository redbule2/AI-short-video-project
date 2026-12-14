// source/resplit.js · 「换一种切法」对话框：五种规则单选，每种都先算一下能切出几章；照标题的样子写（带 * 的样子）；乱码时换编码。
// 确认时如果已经读过：先把后果说清楚，再点一次才带 force 发出去。
// 上一次重切之前的切法还留着时，顶上一行「上一次的切法还留着（N 章，时间）· 换回去」（规格 16.2 第 2 条）。

import { h, debounce, iconNode, fmtWhen, setBusy } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { modal, toast, confirmDialog } from '../../core/ui.js';
import { blockingJob, RESPLIT_BLOCKED_MSG } from './model.js';

const RULES = [
  { id: 'auto', label: '自动', hint: '认「第X章」「第X卷」、序章、番外这些，大多数小说用它就对。' },
  { id: 'strict', label: '只认「第X章」', hint: '只有「第几章」开头的行才算章节标题，别的都当正文。' },
  { id: 'loose', label: '宽松', hint: '在自动的基础上，「1、标题」「Chapter 1」这种也算。' },
  { id: 'numeric', label: '只认数字标题', hint: '标题只是数字，比如「1」「12. 标题」。' },
  { id: 'custom', label: '照标题的样子写', hint: '前面几种都不对时用：照着这本书标题行的样子写一个。' },
];
// 规格 17.3 第 2 条：四个能点的例子
const EXAMPLES = ['第*章', '第*回', '卷*', 'Chapter *'];
const MAX_STARS = 3;
const ENCODINGS = [
  { id: '', label: '和现在一样' },
  { id: 'utf-8', label: 'UTF-8（现在最常见）' },
  { id: 'gb18030', label: 'GB18030 / GBK（老的简体中文文件）' },
  { id: 'big5', label: 'Big5（繁体中文）' },
  { id: 'utf-16le', label: 'UTF-16 LE（少见）' },
  { id: 'utf-16be', label: 'UTF-16 BE（少见）' },
];

// 「照标题的样子写」浏览器这边先查三样（空的、全是 *、超过 3 个 *），别的等服务端回话（规格 17.3 第 2 条）
export function explainPattern(p) {
  const s = String(p || '').trim();
  if (!s) return '还没写。照着标题行的样子写，会变的地方打一个 *，比如 第*章。';
  if (!s.replace(/\*/g, '').trim()) return '光有 * 认不出标题，前后加上固定的字，比如 第*章';
  if ((s.match(/\*/g) || []).length > MAX_STARS) return '最多打 ' + MAX_STARS + ' 个 *。不会变的字留着，会变的地方合成一个 *。';
  return '';
}

function summaryLine(r) {
  if (!r) return '';
  const parts = ['能切出 ' + r.count + ' 章'];
  if (r.volumes) parts.push(r.volumes + ' 卷');
  parts.push(r.flagged ? r.flagged + ' 章要看一眼' : '没有要看一眼的章');
  return parts.join(' · ');
}

// 「上一次的切法还留着（N 章，时间）· 换回去」那一行的字
export function undoLine(u) {
  if (!u) return '';
  const when = fmtWhen(u.at);
  return '上一次的切法还留着（' + (Number(u.chapters) || 0) + ' 章' + (when ? '，' + when : '') + '）';
}

// 换回去之前要说的话：新切法下已经读过的章会进回收站（没读过就不说）；
// 重切时档案进了回收站、之后档案又改过，多说一句（规格 18.3 第 2 条）。没什么要说的返回 ''（不弹框）。
export const BIBLE_EDITED_WARN = '重切之后改过的故事档案会进回收站，换回重切前的那一份。';
export function undoWarn(u) {
  const n = Number(u && u.readAfter) || 0;
  const lines = [];
  if (n > 0) lines.push('这次切法下读过的 ' + n + ' 章会进回收站，换回去以后这些章要重读。');
  if (u && u.bibleBackedUp && u.bibleEditedAfter) lines.push(BIBLE_EDITED_WARN);
  return lines.join('');
}

// 换回原来的切法（规格 16.2 第 2 条）：读过新章的先问一声；成了返回服务端的结果，没换返回 null
// 有任务没结束时不换，提示条说为什么（规格 18.3 第 1 条）；要说的话按项目信息里最新的 resplitUndo 算
export async function undoResplit(ctx, u) {
  if (ctx.store && blockingJob(ctx.store.get('jobs'))) { toast(RESPLIT_BLOCKED_MSG); return null; }
  try {
    const info = await api.get('/api/projects/' + encodeURIComponent(ctx.pid), null, { quiet: true });
    if (info && info.resplitUndo) u = info.resplitUndo;
  } catch { /* 拉不到就用手上的 */ }
  const warn = undoWarn(u);
  if (warn) {
    const ok = await confirmDialog({ title: '换回原来的切法', body: warn, ok: '换回去', cancel: '先不换' });
    if (!ok) return null;
  }
  try {
    const res = await api.post('/api/projects/' + encodeURIComponent(ctx.pid) + '/resplit/undo', {}, { quiet: true });
    toast('换回原来的切法了，共 ' + ((res && res.chapters) || []).filter((c) => !c.hidden).length + ' 章');
    return res;
  } catch (err) {
    if (err.code === 'jobActive') toast(RESPLIT_BLOCKED_MSG, { type: 'error' });
    else toast('没换回去：' + (err.message || '再试一次。'), { type: 'error' });
    return null;
  }
}

// openResplit(ctx, { current: { rule, encoding }, read, episodes, onDone(result), onUndone(result) })
export function openResplit(ctx, { current = {}, read = 0, episodes = 0, onDone, onUndone } = {}) {
  const pid = ctx.pid;
  const curRule = current.rule && current.rule !== 'fallback' ? current.rule : 'auto';
  const curEnc = current.encoding || '';
  let pick = curRule;
  let pattern = '';
  let enc = '';
  let detail = null;      // 当前选中那种的预览结果
  let detailErr = '';
  let seq = 0;
  let sending = false;
  let warned = false;
  const cache = new Map(); // key → Promise<结果>

  const keyOf = (rule, pat, e) => rule + '|' + (rule === 'custom' ? pat : '') + '|' + (e || '');
  function preview(rule, pat, e) {
    const k = keyOf(rule, pat, e);
    if (!cache.has(k)) {
      const body = { rule };
      if (rule === 'custom') body.pattern = pat;
      if (e) body.encoding = e;
      const p = api.post('/api/projects/' + encodeURIComponent(pid) + '/chapters/preview-split', body, { quiet: true });
      p.catch(() => cache.delete(k));
      cache.set(k, p);
    }
    return cache.get(k);
  }

  // ───────── 五个单选卡 ─────────
  const cards = RULES.map((r) => {
    const input = h('input', { type: 'radio', name: 'resplit-rule', value: r.id, checked: r.id === pick });
    const count = h('span', { class: 'fmt-card__meta' }, '');
    const extra = r.id === curRule && current.rule !== 'fallback' ? h('span', { class: 'g-chip', style: 'margin-left:6px' }, '现在用的') : null;
    const card = h('label', { class: ['fmt-card', r.id === pick && 'is-on'] }, input,
      h('span', null, h('b', null, r.label), extra, count, h('div', { class: 'muted small' }, r.hint)));
    input.addEventListener('change', () => { if (input.checked) choose(r.id); });
    return { r, input, card, count };
  });

  // 自己写规则
  const patInput = h('input', { class: 'input mono', type: 'text', placeholder: '比如 第*章', 'aria-label': '照标题的样子写', spellcheck: 'false' });
  const patErr = h('div', { class: 'small', style: 'color:var(--danger)', role: 'alert' }, '');
  const examples = h('div', { class: 'row row--wrap', style: 'gap:6px' }, h('span', { class: 'small muted' }, '点一个例子：'),
    EXAMPLES.map((x) => h('button', {
      class: 'g-chip mono', type: 'button', title: '填上「' + x + '」',
      onClick: () => { patInput.value = x; patInput.dispatchEvent(new Event('input')); patInput.focus(); },
    }, x)));
  const customBox = h('div', { class: 'stack', style: 'gap:8px;padding:2px 0 2px 32px', hidden: pick !== 'custom' },
    patInput,
    h('div', { class: 'small faint' }, '标题行里会变的地方打一个 *（星号）。一行的开头长这样，就当成一章的标题。'),
    examples, patErr);

  // 预览区
  const sumEl = h('div', { class: 'resplit-sum', style: 'font-weight:600' }, '');
  const noteEl = h('div', { class: 'note note--warn', hidden: true }, '');
  const headList = h('ol', { class: 'rule-preview' });
  const previewBox = h('div', { class: 'modal-section stack', style: 'gap:8px', 'aria-live': 'polite' },
    h('h4', null, '切出来是这样'), sumEl, noteEl, headList);

  // 乱码
  const encSel = h('select', { class: 'select', 'aria-label': '文字编码' }, ENCODINGS.map((e) => h('option', { value: e.id }, e.id === '' && curEnc ? '和现在一样（' + curEnc.toUpperCase() + '）' : e.label)));
  const headEl = h('div', { class: 'note enc-preview' }, '');
  const encBox = h('details', { class: 'modal-section' },
    h('summary', null, '文字是乱码？'),
    h('div', { class: 'stack', style: 'gap:8px' },
      h('div', { class: 'small muted' }, '乱码多半是文件的「编码」认错了。换一种试试，下面是换了之后开头 300 字的样子，看着通顺就对了。'),
      h('div', { class: 'form-row' }, h('label', null, '文字编码'), encSel),
      headEl));

  const warnEl = h('div', { class: 'note note--warn', role: 'alert', hidden: true }, '');
  const errEl = h('div', { class: 'note note--danger', role: 'alert', hidden: true }, '');
  // 上一次的切法还留着：顶上一行「换回去」（拉项目信息看 resplitUndo）
  const undoRow = h('div', { class: 'note note--bar', role: 'status', hidden: true });
  api.get('/api/projects/' + encodeURIComponent(pid), null, { quiet: true }).then((info) => {
    const u = info && info.resplitUndo;
    if (!u || !m.el.isConnected) return;
    undoRow.replaceChildren(iconNode('undo'),
      h('span', { class: 'grow' }, undoLine(u)),
      h('button', { class: 'btn sm', type: 'button', onClick: async () => {
        const res = await undoResplit(ctx, u);
        if (res) { m.close(); onUndone && onUndone(res); }
      } }, '换回去'));
    undoRow.hidden = false;
  }, () => {});
  const body = h('div', { class: 'stack' },
    undoRow,
    h('p', { class: 'muted' }, '章节切得不对（比如几章连在了一起、把正文当成了标题），换一种认标题的办法重新切。重新切是按导入的原文件从头来，在这一页改过的标题、拆开和合并都会回到原样，不合适可以换回来。'),
    h('div', { class: 'stack', role: 'radiogroup', 'aria-label': '切法', style: 'gap:8px' }, cards.map((c) => c.card)),
    previewBox, encBox, warnEl, errEl);
  cards.find((c) => c.r.id === 'custom').card.after(customBox);

  const cancelBtn = h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '不换了');
  const okBtn = h('button', { class: 'btn zhu', type: 'button', onClick: () => submit() }, '按这种切法重切');
  const m = modal({ title: '换一种切法', body, foot: [cancelBtn, okBtn], wide: true, initialFocus: cards.find((c) => c.r.id === pick).input });

  // ───────── 行为 ─────────
  function choose(id) {
    pick = id;
    cards.forEach((c) => c.card.classList.toggle('is-on', c.r.id === id));
    customBox.hidden = id !== 'custom';
    resetWarn();
    if (id === 'custom') requestAnimationFrame(() => patInput.focus());
    refresh();
  }
  function resetWarn() { warned = false; warnEl.hidden = true; errEl.hidden = true; okBtn.textContent = '按这种切法重切'; okBtn.className = 'btn zhu'; }

  function drawDetail() {
    if (detailErr) {
      sumEl.textContent = '';
      noteEl.hidden = false;
      noteEl.textContent = detailErr;
      headList.replaceChildren();
      return;
    }
    if (!detail) {
      sumEl.replaceChildren(h('span', { class: 'skeleton', style: 'display:block;width:240px;height:18px' }));
      noteEl.hidden = true;
      headList.replaceChildren(...Array.from({ length: 4 }, () => h('li', null, h('span', { class: 'skeleton', style: 'display:block;width:60%;height:14px' }))));
      return;
    }
    const r = detail;
    sumEl.textContent = summaryLine(r);
    if (r.rule === 'fallback') {
      noteEl.hidden = false;
      noteEl.textContent = '这种切法一个章节标题都没认出来，只能按每 3000 字左右切成一段一段。换一种试试。';
    } else noteEl.hidden = true;
    const items = (r.sample || []).map((s) => s === '…'
      ? h('li', { class: 'faint' }, '……中间还有 ' + Math.max(0, r.count - 10) + ' 章……')
      : h('li', { class: 'ellipsis', title: s }, s.replace('｜', ' ｜ ')));
    headList.replaceChildren(...items);
    if (r.head != null) headEl.textContent = r.head || '（开头没有文字）';
  }

  async function refresh() {
    const my = ++seq;
    detailErr = '';
    patErr.textContent = '';
    if (pick === 'custom') {
      const why = explainPattern(patInput.value);
      if (why) { patErr.textContent = why; detail = null; detailErr = '规则写好了才能看切出来的样子。'; okBtn.disabled = true; drawDetail(); return; }
    }
    detail = null;
    okBtn.disabled = true;
    drawDetail();
    try {
      const r = await preview(pick, patInput.value, enc);
      if (my !== seq || !m.el.isConnected) return;
      detail = r;
      okBtn.disabled = false;
      const card = cards.find((c) => c.r.id === pick);
      if (card && pick !== 'custom') card.count.textContent = '能切出 ' + r.count + ' 章';
    } catch (err) {
      if (my !== seq || !m.el.isConnected) return;
      if (pick === 'custom' && err.code === 'badPattern') { patErr.textContent = err.message; detailErr = '规则写好了才能看切出来的样子。'; }
      else detailErr = '没算出来：' + (err.message || '再试一次。');
    }
    drawDetail();
  }
  const refreshSoon = debounce(refresh, 300);
  patInput.addEventListener('input', () => { resetWarn(); okBtn.disabled = true; refreshSoon(); });
  patInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); refreshSoon.flush(); } });
  encSel.addEventListener('change', () => {
    enc = encSel.value;
    resetWarn();
    for (const c of cards) c.count.textContent = '';
    countAll();
    refresh();
  });

  // 四种现成的切法都先算一下，卡片上直接写「能切出 N 章」
  function countAll() {
    const e = enc;
    for (const c of cards) {
      if (c.r.id === 'custom') continue;
      c.count.textContent = '正在算…';
      preview(c.r.id, '', e).then((r) => { if (enc === e && m.el.isConnected) c.count.textContent = '能切出 ' + r.count + ' 章'; },
        () => { if (enc === e && m.el.isConnected) c.count.textContent = '没算出来'; });
    }
  }

  async function submit() {
    if (sending || okBtn.disabled) return;
    if (pick === 'custom' && explainPattern(patInput.value)) { patInput.focus(); return; }
    errEl.hidden = true;
    if ((read > 0 || episodes > 0) && !warned) { showWarn(read); return; }
    sending = true;
    setBusy(okBtn, true);
    try {
      const bodyReq = { rule: pick, force: warned };
      if (pick === 'custom') bodyReq.pattern = patInput.value;
      const useEnc = enc || curEnc;
      if (useEnc) bodyReq.encoding = useEnc;
      const res = await api.post('/api/projects/' + encodeURIComponent(pid) + '/chapters/resplit', bodyReq, { quiet: true });
      m.close();
      onDone && onDone(res);
    } catch (err) {
      sending = false;
      if (err.code === 'hasCards') {
        const n = Number((/(\d+)/.exec(err.message || '') || [])[1]) || read;
        showWarn(n);
      } else if (err.code === 'jobActive') {
        errEl.textContent = RESPLIT_BLOCKED_MSG;
        errEl.hidden = false;
      } else {
        errEl.textContent = '没切成：' + (err.message || '再试一次。');
        errEl.hidden = false;
      }
    } finally { setBusy(okBtn, false); }
  }
  function showWarn(n) {
    warned = true;
    const lines = [];
    if (n > 0) lines.push('已经读过的 ' + n + ' 章要重新读，故事档案也会重做；旧的章节卡和档案会放进回收站。');
    if (episodes > 0) lines.push('已经分好的 ' + episodes + ' 集，章节范围会对不上，要回分集大纲重新对一下。');
    lines.push('确定的话，再点一次「确定重切」。');
    warnEl.textContent = lines.join('');
    warnEl.hidden = false;
    okBtn.textContent = '确定重切';
    okBtn.className = 'btn zhu';
    warnEl.scrollIntoView({ block: 'nearest' });
    okBtn.focus();
  }

  countAll();
  refresh();
  return { close: () => m.close(), el: m.el };
}

export { summaryLine };

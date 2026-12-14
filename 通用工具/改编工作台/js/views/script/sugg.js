// script/sugg.js · 挂在条下面的建议卡（.sc-sugg，朱批）和「AI 正在想…」卡。
// 三种建议：edit 改这一条（朱批差异）/ add 建议在这里加一条 / remove 建议删掉这一条。
// 按钮带 data-act，点击由 paper.js 的事件代理交给 V：accept / reject / again / p-cancel / p-retry / p-drop。

import { h, iconNode, diffNodes } from '../../core/dom.js';

function head(text) {
  return h('div', { class: 'sc-sugg__head' }, h('span', { class: 'sc-sugg__seal', 'aria-hidden': 'true' }, '批'), text);
}

// 一张正式的建议卡
export function suggCard(g, beat, { readOnly = false } = {}) {
  const kind = g.kind || 'edit';
  const cur = String((beat && beat.text) || '');
  const label = g.label || g.instruction || '';
  const kids = [head('AI 建议' + (label ? ' · ' + label : ''))];
  if (kind === 'add') {
    kids.push(h('div', { class: 'sc-sugg__lead' }, '建议在这一条后面加一条：'));
    kids.push(h('div', { class: 'sc-sugg__body diff' }, diffNodes('', String(g.newText || ''))));
  } else if (kind === 'remove') {
    kids.push(h('div', { class: 'sc-sugg__body' }, '建议删掉这一条。'));
  } else {
    // 照 11.2：这一条现在的字已经不是 oldText 了，差异按「现在的字 → newText」显示，并标一句
    const changed = g.oldText != null && g.oldText !== '' && g.oldText !== cur;
    kids.push(h('div', { class: 'sc-sugg__body diff' }, diffNodes(cur, String(g.newText ?? ''))));
    if (changed) kids.push(h('div', { class: 'sc-sugg__note' }, '你后来又改过这一条；照改会整条换成 AI 写的这版。'));
  }
  if (g.why) kids.push(h('div', { class: 'sc-sugg__why' }, '原因：' + g.why));
  // 服务端带来的提醒（比如「提到了这一集还没出场的人：某某」，规格 17.5 第 4 条）
  if (g.warn) kids.push(h('div', { class: 'sc-sugg__warn', role: 'note' }, String(g.warn)));
  const acts = h('div', { class: 'sc-sugg__acts' },
    h('button', { class: 'btn zhu sm', type: 'button', dataset: { act: 'accept', gid: g.id }, disabled: readOnly }, kind === 'remove' ? '照删' : '照改'),
    h('button', { class: 'btn sm', type: 'button', dataset: { act: 'reject', gid: g.id }, disabled: readOnly }, '不改'),
    kind === 'edit' ? h('button', { class: 'btn ghost sm', type: 'button', dataset: { act: 'again', gid: g.id }, disabled: readOnly, title: '这版不要了，让 AI 照同样的要求再写一版' }, iconNode('refresh'), '再来一版') : null);
  kids.push(acts);
  return h('div', { class: 'sc-sugg', dataset: { gid: g.id }, role: 'group', 'aria-label': 'AI 建议' }, kids);
}

// 去掉流式文字开头的「原因：…」那一行，只留新写法（原因单独显示）
export function splitReason(text) {
  const t = String(text || '');
  const m = t.match(/^原因[：:]([^\n]*)\n?\n?/);
  if (!m) return { why: '', body: t };
  return { why: m[1].trim(), body: t.slice(m[0].length) };
}

// AI 正在改这一条：流式显示它写的字；出错 → 人话原因 +「再试一次」「算了」
export function pendingCard(p) {
  const label = p.label ? ' · ' + p.label : '';
  if (p.state === 'error') {
    return h('div', { class: 'sc-sugg', dataset: { job: p.jobId }, role: 'alert' },
      head('AI 这次没改成' + label),
      h('div', { class: 'sc-sugg__body' }, p.error || 'AI 这次没答上来，再试一次。'),
      h('div', { class: 'sc-sugg__acts' },
        h('button', { class: 'btn sm', type: 'button', dataset: { act: 'p-retry', job: p.jobId } }, iconNode('refresh'), '再试一次'),
        h('button', { class: 'btn ghost sm', type: 'button', dataset: { act: 'p-drop', job: p.jobId } }, '算了')));
  }
  const { why, body } = splitReason(p.text);
  const bodyEl = h('div', { class: 'sc-sugg__body', dataset: { role: 'stream' } }, body || (p.state === 'queued' ? '排着队，前面的改完就轮到它。' : '…'));
  const whyEl = h('div', { class: 'sc-sugg__why', dataset: { role: 'why' }, hidden: !why }, why ? '原因：' + why : '');
  return h('div', { class: 'sc-sugg is-pending', dataset: { job: p.jobId }, 'aria-live': 'polite' },
    head('AI 正在想…' + label),
    bodyEl, whyEl,
    h('div', { class: 'sc-sugg__note' }, '写完会换成正式的建议，你再决定改不改。'),
    h('div', { class: 'sc-sugg__acts' },
      h('button', { class: 'btn ghost sm', type: 'button', dataset: { act: 'p-cancel', job: p.jobId } }, '停下')));
}

// 流式来了新字：只更新卡里的字，不重画整条
export function updatePendingCard(card, p) {
  const { why, body } = splitReason(p.text);
  const b = card.querySelector('[data-role="stream"]');
  if (b) b.textContent = body || '…';
  const w = card.querySelector('[data-role="why"]');
  if (w) { w.hidden = !why; w.textContent = why ? '原因：' + why : ''; }
}

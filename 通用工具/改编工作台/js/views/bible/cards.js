// bible/cards.js · 「章节卡」页签：一章一行（样机 .digest），筛选、只看有亮点的、点开看详细；
// 读失败的章列在最上面 +「补读」；没读的章不列，底下一句「还有 N 章没读 · 接着读」。章节卡只读。

import { h, iconNode } from '../../core/dom.js';
import { reconcile, srcChip } from './common.js';

// 一张卡在筛选框里能被什么搜到：章号、章名、人名、地点、一句话
export function cardText(card, ch) {
  const c = ch.byId.get(card.chapterId) || {};
  return [c.no != null ? '第' + c.no + '章' : '', c.no, c.title, card.oneLine,
    ...(card.people || []).map((p) => p && p.name), ...(card.people || []).map((p) => p && p.surface), ...(card.places || [])]
    .filter((x) => x != null && x !== '').join(' ').toLowerCase();
}

export function createCardsTab(V) {
  const el = h('div');
  const failBox = h('div');
  const list = h('div', { style: 'border-bottom:1px solid var(--line)' });
  const foot = h('div', { class: 'muted small', style: 'padding:14px 8px' });
  const none = h('div', { class: 'empty', hidden: true });
  el.append(failBox, list, none, foot);

  let query = '';
  let onlyStar = false;
  const open = new Set();

  const filter = h('input', {
    class: 'input input--sm', type: 'search', style: 'width:180px', placeholder: '找章：章名、人名', 'aria-label': '找章节卡：章名、第几章、人名',
    onInput: () => { query = filter.value.trim().toLowerCase(); applyFilter(); },
  });
  const starBox = h('input', { type: 'checkbox', onChange: () => { onlyStar = starBox.checked; applyFilter(); } });
  const starLabel = h('label', { class: 'check small nowrap', title: '只看有「可拍亮点」的章' }, starBox, '只看有亮点的');

  const data = () => V.cards || { cards: [], missing: [], failed: [] };
  // 列出来的卡：没隐藏、不在「没读」名单里的（章改过的卡算没读）
  function shownCards() {
    const d = data();
    const miss = new Set(d.missing || []);
    return (d.cards || []).filter((c) => {
      const ch = V.ch.byId.get(c.chapterId);
      return ch && !ch.hidden && !miss.has(c.chapterId);
    }).sort((a, b) => V.ch.pos(a.chapterId) - V.ch.pos(b.chapterId));
  }

  function verifyMark(v) {
    if (v === 'near') return h('span', { class: 'g-chip', title: '和原文大致对得上，个别字不一样' }, '大致对上');
    if (v === 'no') return h('span', { class: 'g-chip g-chip--unverified', title: 'AI 写的这句话在原文里找不到，别全信' }, '没对上原文');
    return null;
  }

  // 一条带引文的东西：引文旁边标对没对上；没对上的整条变灰
  function quoted(card, main, quote, verified, extra) {
    const off = verified === 'no';
    return h('li', { style: off ? 'color:var(--ink-3)' : '' },
      main, extra || null,
      quote ? h('div', { class: 'row row--wrap', style: 'gap:6px;margin-top:2px' },
        h('span', { class: ['quote', off && 'is-off'] }, quote), verifyMark(verified),
        srcChip(V, card.chapterId, { quote: off ? undefined : quote, text: '看原文', title: off ? '这句没对上，打开这一章原文自己找' : '打开原文，把这句标出来' })) : null);
  }

  function detail(card) {
    const dl = h('dl', { style: 'margin:0' });
    const add = (k, v) => { if (v) dl.append(h('dt', null, k), h('dd', null, v)); };
    add('摘要', card.summary);
    const ul = (items) => (items.length ? h('ul', { style: 'margin:2px 0 0;padding-left:18px;display:flex;flex-direction:column;gap:6px' }, items) : null);
    add('事件', ul((card.events || []).filter((e) => e && e.what).map((e) => quoted(card, e.what,
      e.quote, e.verified, (e.who || []).length ? h('span', { class: 'faint' }, '（' + e.who.join('、') + '）') : null))));
    add('人物变化', ul((card.changes || []).filter((c) => c && c.who).map((c) => quoted(card, h('span', null, h('b', null, c.who), ' · ', c.field || '变化', '：', c.to || ''), c.quote, c.verified))));
    add('亮点', ul((card.highlights || []).filter((x) => x && x.what).map((x) => quoted(card, h('span', null, '★ ', x.what), x.quote, x.verified))));
    add('原话', ul((card.lines || []).filter((x) => x && x.line).map((x) => h('li', null, x.who ? h('b', null, x.who + '：') : null, x.line))));
    add('设定', (card.lore || []).filter((l) => l && l.name).map((l) => l.name + (l.kind ? '（' + l.kind + '）' : '') + (l.desc ? '：' + l.desc : '')).join('；'));
    add('出场的人', (card.people || []).filter((p) => p && p.name).map((p) => p.name + (p.surface && p.surface !== p.name ? '（原文写作「' + p.surface + '」）' : '') + (p.role === '提到' ? '·只提到' : '')).join('、'));
    return h('div', { class: 'digest__detail' }, dl,
      h('div', { style: 'margin-top:10px' }, srcChip(V, card.chapterId, { text: '看这一章原文' })));
  }

  function row(card) {
    const ch = V.ch.byId.get(card.chapterId) || {};
    const isOpen = open.has(card.chapterId);
    const people = (card.people || []).filter((p) => p && p.name && p.role !== '提到').map((p) => p.name);
    const more = [
      people.length ? '出场：' + people.slice(0, 4).join('、') + (people.length > 4 ? '等' : '') : '',
      (card.places || []).length ? '地点：' + card.places.slice(0, 3).join('、') : '',
      card.hook ? '留下的悬念：' + card.hook : '',
    ].filter(Boolean).join(' · ');
    const stars = (card.highlights || []).length;
    const toggle = () => { if (open.has(card.chapterId)) open.delete(card.chapterId); else open.add(card.chapterId); V.rerender(); };
    const node = h('div', {
      class: ['digest digest__head', isOpen && 'is-open'], dataset: { id: card.chapterId }, role: 'button', tabindex: '0', 'aria-expanded': isOpen ? 'true' : 'false',
      style: isOpen ? 'content-visibility:visible' : null,
      onClick: (e) => { if (e.target.closest('button,a,.digest__detail')) return; toggle(); },
      onKeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === node) { e.preventDefault(); toggle(); } },
    },
    h('div', null, h('div', { class: 'digest__ch row', style: 'gap:4px' }, iconNode(isOpen ? 'chev-down' : 'chev-right'), ch.no != null ? '第 ' + ch.no + ' 章' : (ch.kind || '')),
      h('div', { class: 'muted small ellipsis', title: ch.title || '' }, ch.title || '')),
    h('div', null, h('div', { class: 'digest__one' }, card.oneLine || h('span', { class: 'faint' }, '（这一章没有一句话概括）')),
    more ? h('div', { class: 'digest__more' }, more) : null),
    h('div', { class: 'row' }, stars ? h('span', { class: 'star', title: '适合拍出来的名场面' }, '★ 可拍亮点 ' + stars) : null),
    isOpen ? detail(card) : null);
    return node;
  }

  function applyFilter() {
    const cards = shownCards();
    const byId = new Map(cards.map((c) => [c.chapterId, c]));
    let shown = 0;
    for (const node of list.children) {
      const c = byId.get(node.dataset.id);
      const ok = !!c && (!onlyStar || (c.highlights || []).length > 0) && (!query || cardText(c, V.ch).includes(query));
      node.hidden = !ok;
      if (ok) shown++;
    }
    list.hidden = shown === 0;
    none.hidden = !(cards.length && shown === 0);
    if (!none.hidden) none.replaceChildren(h('div', { class: 'empty__text' }, onlyStar && !query ? '读过的章里还没有标出可拍亮点的。' : '没有对得上的章。换个章名或人名试试。'));
  }

  function renderFailed() {
    const failed = (data().failed || []).filter((f) => V.ch.byId.has(f.chapterId));
    if (!failed.length) { failBox.replaceChildren(); return; }
    const busy = V.isReading();
    failBox.replaceChildren(h('div', { class: 'note note--danger note--bar', role: 'alert', style: 'align-items:flex-start' },
      iconNode('alert'),
      h('div', { class: 'grow' },
        h('b', null, '有 ' + failed.length + ' 章没读出来'),
        h('ul', { style: 'margin:4px 0 0;padding-left:18px' }, failed.slice(0, 8).map((f) => h('li', null,
          srcChip(V, f.chapterId), ' ', (V.ch.byId.get(f.chapterId) || {}).title || '', h('span', { class: 'small' }, '　' + (f.message || 'AI 这次没读出来'))))),
        failed.length > 8 ? h('div', { class: 'small' }, '……还有 ' + (failed.length - 8) + ' 章') : null),
      h('button', { class: 'btn sm', type: 'button', disabled: busy, title: busy ? 'AI 正在读，读完再补' : '', onClick: () => V.reread(failed.map((f) => f.chapterId)) },
        iconNode('refresh'), '补读这 ' + failed.length + ' 章')));
  }

  function renderFoot() {
    const d = data();
    const failedIds = new Set((d.failed || []).map((f) => f.chapterId));
    const unread = (d.missing || []).filter((id) => { const c = V.ch.byId.get(id); return c && !c.hidden && !failedIds.has(id); }).length;
    if (!unread) { foot.replaceChildren(shownCards().length ? h('span', { class: 'faint' }, '全部 ' + shownCards().length + ' 章都读过了。') : ''); return; }
    foot.replaceChildren(V.isReading()
      ? h('span', null, '还有 ' + unread + ' 章没读，AI 正在往下读，读完一章这里多一行。')
      : h('span', { class: 'row', style: 'gap:6px' }, '还有 ' + unread + ' 章没读 ·',
        h('button', { class: 'btn ghost sm', type: 'button', onClick: () => V.readMore() }, '接着读', iconNode('chev-right'))));
  }

  function render() {
    const cards = shownCards();
    reconcile(list, cards, {
      key: (c) => c.chapterId,
      sig: (c) => (c.at || '') + '|' + (c.hash || '') + '|' + open.has(c.chapterId) + '|' + V.chVersion,
      render: row,
    });
    renderFailed();
    applyFilter();
    renderFoot();
    if (!cards.length && !(data().failed || []).length) {
      none.hidden = false;
      none.replaceChildren(h('div', { class: 'empty__title' }, V.isReading() ? 'AI 正在读第一批' : '还没有章节卡'),
        h('div', { class: 'empty__text' }, V.isReading() ? '读完一章，这里就多一行。' : '通读之后每一章都会有一张卡：一句话、出场的人、留下的悬念。'));
    }
  }

  return {
    el, render,
    count: () => shownCards().length,
    tools: () => [filter, starLabel],
  };
}

export default createCardsTab;

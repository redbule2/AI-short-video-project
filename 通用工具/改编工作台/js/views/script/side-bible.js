// script/side-bible.js · 右栏「档案」页签
// - 这一集的人物小卡（大纲里的人 + 剧本里说过话的人）：身份、性格、说话方式、「这一集之前」
//   = 截至本集最后一章的最新一条 timeline。
// - 上面一个搜索框：输入就在全部人物和设定里搜。
// - 名字点了 → 在稿纸光标处插入「名字：」（没在编辑就什么都不做）；按下时不抢稿纸的焦点。
// - 档案是空的 → 说一句，给「去故事档案」的链接。

import { h, debounce } from '../../core/dom.js';
import { episodeCharacters, timelineBefore, chapterOrderMap, searchBible, bibleIsEmpty } from './side-logic.js';

export function createBiblePane(S) {
  const { wb } = S;
  const qInput = h('input', { class: 'input input--sm', type: 'search', placeholder: '搜人物、设定', 'aria-label': '在全部人物和设定里搜' });
  const head = h('div', { class: 'pane__head' }, qInput);
  const scroll = h('div', { class: 'col__scroll', style: 'padding-top:4px' });
  const el = h('div', { class: 'pane' }, head, scroll);
  let eid = null;
  let sig = '';

  function lastChapterOfEpisode() {
    const ids = ((wb.episode && wb.episode.chapters) || []).filter(Boolean);
    if (!ids.length) return null;
    const ord = chapterOrderMap(wb.chapters);
    return ids.slice().sort((a, b) => (ord.get(a) ?? 0) - (ord.get(b) ?? 0))[ids.length - 1];
  }

  // 点名字：插入「名字：」。mousedown 里拦住默认行为，稿纸的打字框不会丢焦点
  function nameBtn(name) {
    const b = h('button', {
      type: 'button', class: 'linkbtn linkbtn--strong ellipsis', title: '在稿纸的光标处插入「' + name + '：」',
      onMousedown: (e) => e.preventDefault(),
      // 规格：没在编辑就忽略（不替编剧挑一条进去）
      onClick: () => { if (wb.editingBeatId && !wb.readOnly) wb.insertText(name + '：', { line: true }); },
    }, name);
    return b;
  }

  function charCard(c, name, { lastCid, ord }) {
    const nm = (c && c.name) || name;
    const lead = c && c.tier === '主角';
    const kids = [h('div', { class: 'row', style: 'gap:6px;min-width:0' }, nameBtn(nm), c && c.tier ? h('span', { class: 'faint small nowrap' }, c.tier) : null,
      c && (c.aliases || []).length ? h('span', { class: 'faint small ellipsis', title: '也叫：' + c.aliases.join('、') }, '也叫 ' + c.aliases.join('、')) : null)];
    if (!c) {
      kids.push(h('div', { class: 'faint small' }, '档案里还没有这个人。'));
    } else {
      if (c.identity) kids.push(h('div', { class: 'muted small' }, c.identity));
      const trait = [c.traits, c.voice ? '说话：' + c.voice : ''].filter(Boolean).join('　');
      if (trait) kids.push(h('div', { class: 'muted small' }, trait));
      const tl = timelineBefore(c, lastCid, ord);
      if (tl && tl.what) kids.push(h('div', { class: 'small' }, '这一集之前：' + tl.what));
    }
    return h('div', { class: 'mini-char' }, h('span', { class: ['avatar avatar--sm', lead && 'avatar--lead'], 'aria-hidden': 'true' }, Array.from(nm)[0] || '？'), h('div', { style: 'min-width:0' }, kids));
  }

  function loreRow(l) {
    return h('div', { class: 'mini-char' }, h('span', { class: 'avatar avatar--sm', 'aria-hidden': 'true' }, '设'),
      h('div', { style: 'min-width:0' }, h('div', { class: 'row', style: 'gap:6px' }, h('b', { class: 'ellipsis' }, l.name || '（没起名）'), l.kind ? h('span', { class: 'faint small nowrap' }, l.kind) : null),
        l.desc ? h('div', { class: 'muted small' }, l.desc) : null));
  }

  function render(force = false) {
    const bible = wb.bible;
    const q = qInput.value.trim();
    const names = wb.names || [];
    const s = JSON.stringify([q, names, bible && bible.rev, !!bible, wb.eid, wb.episode && wb.episode.chapters]);
    if (!force && s === sig) return;
    sig = s;
    const keep = scroll.scrollTop;
    const ord = chapterOrderMap(wb.chapters);
    const lastCid = lastChapterOfEpisode();
    const kids = [];
    if (!bible) {
      kids.push(h('div', { class: 'skeleton', style: 'margin:12px 0' }), h('div', { class: 'skeleton', style: 'width:70%' }));
    } else if (bibleIsEmpty(bible)) {
      kids.push(h('div', { class: 'empty', style: 'padding:40px 8px' },
        h('div', { class: 'empty__text' }, '故事档案还是空的。AI 通读原著之后，这里会列出这一集出场的人：身份、性格、说话方式。'),
        h('a', { href: '#/p/' + encodeURIComponent(S.pid) + '/bible', onClick: (e) => { e.preventDefault(); S.ctx.navigate('#/p/' + encodeURIComponent(S.pid) + '/bible'); } }, '去故事档案')));
    } else if (q) {
      const r = searchBible(bible, q);
      if (!r.characters.length && !r.lore.length) kids.push(h('div', { class: 'faint small', style: 'padding:16px 0' }, '人物和设定里都没有「' + q + '」。'));
      if (r.characters.length) {
        kids.push(h('div', { class: 'small faint', style: 'padding:8px 0 0' }, '人物 ' + r.characters.length));
        for (const c of r.characters) kids.push(charCard(c, c.name, { lastCid, ord }));
      }
      if (r.lore.length) {
        kids.push(h('div', { class: 'small faint', style: 'padding:12px 0 0' }, '设定 ' + r.lore.length));
        for (const l of r.lore) kids.push(loreRow(l));
      }
    } else {
      const list = episodeCharacters(bible, names);
      if (!list.length) {
        kids.push(h('div', { class: 'faint small', style: 'padding:16px 0' }, '大纲里没写这一集有谁，剧本里也还没人说话。上面可以搜全部人物。'));
      } else {
        kids.push(h('div', { class: 'small faint', style: 'padding:8px 0 0' }, '这一集的人 · 点名字插进稿纸'));
        for (const x of list) kids.push(charCard(x.character, x.name, { lastCid, ord }));
      }
    }
    scroll.replaceChildren(...kids);
    scroll.scrollTop = keep;
  }

  const renderSoon = debounce(() => render(), 150);
  qInput.addEventListener('input', renderSoon);
  qInput.addEventListener('keydown', (e) => { if (e.key === 'Escape' && qInput.value) { e.preventDefault(); e.stopPropagation(); qInput.value = ''; render(); } });
  const offs = [wb.on('script', () => { if (!el.hidden) render(); })];

  return {
    el,
    show() { render(); },
    hide() {},
    onEpisode() {
      if (wb.eid !== eid) { eid = wb.eid; scroll.scrollTop = 0; }
      if (!el.hidden) render();
    },
    destroy() { for (const f of offs) f(); renderSoon.cancel(); },
  };
}

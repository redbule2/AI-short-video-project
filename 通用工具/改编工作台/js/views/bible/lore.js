// bible/lore.js · 「设定」页签：地点、组织、物品、规则……一条一行：名字、种类、说明、首次出现的章。
// 点了就地改；可加、可删（撤销）。

import { h, iconNode } from '../../core/dom.js';
import { menu, toast } from '../../core/ui.js';
import { inlineText, editedMark, reconcile, srcChip, iconBtn, newId } from './common.js';

const KINDS = ['地点', '组织', '物品', '规则', '称号', '其他'];

export function createLoreTab(V) {
  const el = h('div');
  const list = h('div', { style: 'border-bottom:1px solid var(--line)' });
  const none = h('div', { class: 'empty', hidden: true });
  el.append(list, none);
  const addBtn = h('button', { class: 'btn sm', type: 'button', onClick: () => addOne() }, iconNode('plus'), '加一条设定');

  const items = () => (V.doc.lore || []);
  const live = (id) => items().find((x) => x.id === id);

  function set(l, field) {
    return (v) => {
      let t = live(l.id);
      if (!t) { t = { ...l }; (V.doc.lore = V.doc.lore || []).push(t); }   // 改的时候被删掉了：放回来，不丢字
      t[field] = v;
      t.edited = true;
      V.touch();
    };
  }

  function row(l) {
    const key = 'lore:' + l.id;
    const kindBtn = h('button', {
      class: 'g-chip', type: 'button', title: '换一种', 'aria-label': '种类：' + (l.kind || '没写') + '，点了换',
      onClick: (e) => menu(e.currentTarget, KINDS.map((k) => ({ label: k, icon: k === l.kind ? 'check' : null, fn: () => { set(l, 'kind')(k); V.rerender(); } }))),
    }, l.kind || '种类');
    return h('div', { class: 'lore-row', dataset: { id: l.id } },
      h('div', { class: 'stack', style: 'gap:4px' },
        inlineText(V, { key: key + ':name', cls: 'arc__title', value: l.name, label: '设定的名字', placeholder: '起个名字', onCommit: set(l, 'name') }),
        h('div', { class: 'row row--wrap', style: 'gap:6px' }, kindBtn, l.firstChapter ? srcChip(V, l.firstChapter, { title: '首次出现在这一章，点了看原文' }) : null)),
      h('div', null,
        inlineText(V, { key: key + ':desc', value: l.desc, multiline: true, label: '说明', placeholder: '点一下写说明', onCommit: set(l, 'desc') }),
        h('div', { style: 'margin-top:4px' }, editedMark(l.edited))),
      iconBtn('trash', '删除「' + (l.name || '这条设定') + '」', () => removeOne(l.id)));
  }

  function addOne() {
    const l = { id: newId('l'), name: '', kind: '其他', desc: '', firstChapter: null, edited: true };
    (V.doc.lore = V.doc.lore || []).push(l);
    V.touch();
    V.rerender();
    const n = list.querySelector('[data-ek="lore:' + l.id + ':name"]');
    if (n) { n.scrollIntoView({ block: 'center' }); n.click(); }
  }

  function removeOne(id) {
    const arr = items();
    const i = arr.findIndex((x) => x.id === id);
    if (i < 0) return;
    const [l] = arr.splice(i, 1);
    V.touch();
    V.rerender();
    toast('已删除设定「' + (l.name || '没名字的那条') + '」', {
      action: { label: '撤销', fn: () => { const a = items(); if (!a.some((x) => x.id === l.id)) { a.splice(Math.min(i, a.length), 0, l); V.touch(); V.rerender(); } } },
    });
  }

  function render(reason) {
    const arr = items();
    const ed = V.editing && V.editing.key;
    reconcile(list, arr, {
      key: (l) => l.id,
      sig: (l) => JSON.stringify(l) + '|' + V.chVersion,
      render: row,
      skip: (k) => !!(ed && ed.startsWith('lore:' + k + ':')),
      flashChanged: reason === 'remote' || reason === 'merged',
    });
    none.hidden = arr.length > 0;
    if (!arr.length) {
      none.replaceChildren(h('div', { class: 'empty__title' }, V.isReading() ? 'AI 正在读，设定一会儿就出来' : '还没有设定'),
        h('div', { class: 'empty__text' }, '地点、组织、物品、规矩这些，通读时 AI 会记下来。也可以点「加一条设定」自己加。'));
    }
  }

  return { el, render, count: () => items().length, tools: () => [addBtn] };
}

export default createLoreTab;

// script/orphans.js · 不在现在大纲里的旧稿（规格 18.3 第 4 条的界面一半）
// 「全部集」弹层（.ep-pop）最底下一行 button.ep-orphans → 小对话框：一集一行，「复制全文」「打开文件夹」。不提供删除。

import { h, iconNode } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { modal, toast } from '../../core/ui.js';
import { serializeEpisode } from '../../core/scriptfmt.js';
import * as M from './model.js';

export function orphansButton(V) {
  const btn = h('button', { class: 'ep-orphans', type: 'button', hidden: true });
  btn.addEventListener('click', () => openOrphans(V));
  return {
    el: btn,
    render() {
      const n = (V.orphans || []).length;
      btn.hidden = !n;
      if (n) btn.textContent = '另有 ' + n + ' 集旧稿不在现在的大纲里 · 看看';
    },
  };
}

export function openOrphans(V) {
  const list = (V.orphans || []).slice();
  const ul = h('ul', { class: 'orphan-list' });
  const spare = h('div');
  for (const s of list) {
    const tx = M.orphanRowText(s);
    const copyBtn = h('button', { class: 'btn btn--sm', type: 'button' }, iconNode('copy'), '复制全文');
    const folderBtn = h('button', { class: 'btn btn--ghost btn--sm', type: 'button', title: '在资源管理器里打开这本书的文件夹，旧稿在「剧本」里' }, iconNode('folder'), '打开文件夹');
    copyBtn.addEventListener('click', () => copyOrphan(V, s, spare, copyBtn));
    folderBtn.addEventListener('click', () => openFolder(V));
    ul.appendChild(h('li', { class: 'orphan-row', dataset: { eid: s.episodeId } },
      h('div', { style: 'min-width:0' }, h('div', { class: 'orphan-row__t ellipsis', title: tx.t }, tx.t), h('div', { class: 'orphan-row__s' }, tx.s)),
      h('div', { class: 'orphan-row__acts' }, copyBtn, folderBtn)));
  }
  const body = h('div', null,
    h('p', { class: 'muted', style: 'margin:0 0 var(--sp-3)' }, '分集重出以后对不上的稿子，留在这儿不删。要用哪一段，复制出来贴到现在的集里。'),
    ul, spare);
  const m = modal({ title: '不在大纲里的旧稿', body, foot: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '关上')] });
  return m;
}

async function copyOrphan(V, s, spare, btn) {
  let text = '';
  btn.disabled = true;
  try {
    const script = await api.get('/api/projects/' + encodeURIComponent(V.pid) + '/scripts/' + encodeURIComponent(s.episodeId), null, { quiet: true });
    text = serializeEpisode(script, { chapterIdToNo: V.chapterNoMap, no: s.prevNo != null ? s.prevNo : undefined, withSec: false });
    // 不知道它原来是第几集：第一行不写猜出来的集号
    if (s.prevNo == null) text = text.replace(/^第[^集\n]*集(?:｜([^\n]*))?/, (_, t) => (t ? '旧稿｜' + t : '旧稿'));
  } catch (err) {
    btn.disabled = false;
    toast((err && err.message) || '这份旧稿没拉下来，再点一次。', { type: 'error' });
    return;
  }
  btn.disabled = false;
  try {
    if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('no clipboard');
    await navigator.clipboard.writeText(text);
    toast('复制好了', { ms: 1800 });
  } catch {
    // 剪贴板不让写：把全文放进只读的框里，选好，让编剧自己按 Ctrl+C
    const ta = h('textarea', { class: 'textarea', readonly: true, rows: 10, 'aria-label': '旧稿全文', style: 'width:100%;margin-top:var(--sp-3)' });
    ta.value = text;
    spare.replaceChildren(h('div', { class: 'field__hint', style: 'margin-top:var(--sp-3)' }, '没能直接放进剪贴板。下面已经全选好了，按 Ctrl+C 复制。'), ta);
    ta.focus();
    ta.select();
    ta.scrollTop = 0;
  }
}

async function openFolder(V) {
  try { await api.post('/api/open-folder', { pid: V.pid, what: 'project' }, { quiet: true }); }
  catch (err) { toast((err && err.message) || '文件夹没打开，再点一次。', { type: 'error' }); }
}

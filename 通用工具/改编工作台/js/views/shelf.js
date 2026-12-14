// 书架（样机 m-shelf）：项目卡、导入、示例小说、改名、删除（进回收站）。
// 另导出 importFile(file, ctx)：main.js 的全局拖放也用它。

import { h, iconNode, fmtChars, fmtWhen } from '../core/dom.js';
import { api } from '../core/api.js';
import { store } from '../core/store.js';
import { toast, modal, menu, ask } from '../core/ui.js';

const MAX_BYTES = 80 * 1024 * 1024;
const OK_EXT = /\.(txt|md|markdown|text|docx)$/i;
// 书脊颜色：只用样式表里的变量
const BOOK_COLORS = ['var(--accent)', 'var(--ai)', 'var(--tag-1-ink)', 'var(--tag-2-ink)', 'var(--tag-3-ink)', 'var(--tag-4-ink)', 'var(--tag-5-ink)'];
const STEP_PAGE = { 1: 'source', 2: 'bible', 3: 'plan', 4: 'script', 5: 'export' };

function colorOf(id) {
  let n = 0;
  for (const c of String(id)) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return BOOK_COLORS[n % BOOK_COLORS.length];
}

function charsText(n) {
  const s = fmtChars(n);
  return s.endsWith('万') ? s + '字' : s + ' 字';
}

export function progressText(pr) {
  if (!pr) return '还没开始读';
  const parts = [];
  if (pr.read > 0) parts.push('已读 ' + pr.read + ' 章' + (pr.chapters && pr.read < pr.chapters && !pr.episodes ? '（试读）' : ''));
  if (pr.episodes > 0) parts.push('已分 ' + pr.episodes + ' 集');
  if (pr.written > 0) parts.push('已写 ' + pr.written + ' 集');
  if (pr.final > 0) parts.push('定稿 ' + pr.final + ' 集');
  return parts.length ? parts.join(' · ') : '还没开始读';
}

export function stepText(pr) {
  const s = (pr && pr.step) || 1;
  if (s === 1) return '等着通读';
  if (s === 2) return '等着分集';
  if (s === 3) return '等着写剧本';
  if (s === 4) return '写到第 ' + (pr.written || 0) + ' 集';
  return '导出过了';
}

// ───────── 导入（拖放和选文件都走这里） ─────────
let importing = false;

export async function importFile(file, ctx) {
  if (!file) return;
  if (importing) { toast('正在导入上一本，等它好了再拖。'); return; }
  if (!OK_EXT.test(file.name)) {
    toast('「' + file.name + '」不是 txt、md 或 docx。换成这几种格式再拖进来。', { type: 'error' });
    return;
  }
  if (file.size > MAX_BYTES) {
    toast('这个文件超过 80 MB 了。小说一般用不了这么大，看看是不是拖错了文件。', { type: 'error' });
    return;
  }
  if (file.size === 0) { toast('这个文件是空的。', { type: 'error' }); return; }

  importing = true;
  const ctrl = new AbortController();
  const bar = h('div', { class: 'progress__bar', style: 'width:0%' });
  const prog = h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': '导入进度' }, bar);
  const say = h('div', { class: 'muted small', 'aria-live': 'polite' }, '正在把文件交给小说改编…');
  const cancelBtn = h('button', { class: 'btn', type: 'button', onClick: () => ctrl.abort() }, '取消');
  const m = modal({
    title: '导入《' + file.name.replace(/\.[^.]+$/, '') + '》',
    body: h('div', { class: 'stack' }, prog, say),
    foot: [cancelBtn],
    closable: false,
  });

  try {
    const res = await api.upload('/api/projects/import?name=' + encodeURIComponent(file.name), file, (ratio) => {
      const pct = Math.round(ratio * 100);
      if (pct >= 100) {
        prog.classList.add('progress--indet');
        bar.style.width = '';
        prog.removeAttribute('aria-valuenow');
        say.textContent = '传好了，正在认编码、切章节…';
        cancelBtn.disabled = true;
      } else {
        bar.style.width = pct + '%';
        prog.setAttribute('aria-valuenow', String(pct));
        say.textContent = '正在传 ' + pct + '%（' + fmtChars(file.size) + ' 字节）';
      }
    }, { signal: ctrl.signal, quiet: true });
    m.close();
    afterImport(res, ctx);
  } catch (err) {
    m.close();
    if (err.code !== 'aborted') failDialog('没导入成功', err.message);
  } finally {
    importing = false;
  }
}

function afterImport(res, ctx) {
  const p = res && res.project;
  const ch = (res && res.chapters) || {};
  if (!p || !p.id) { failDialog('没导入成功', '小说改编的后台没说新项目在哪。刷新一下书架看看。'); return; }
  let msg = '切好了：' + (ch.count ?? p.source?.chapters ?? 0) + ' 章';
  if (ch.flagged) msg += '，有 ' + ch.flagged + ' 章要看一眼';
  toast(msg + '。');
  const nav = ctx && ctx.navigate ? ctx.navigate : (hash) => { location.hash = hash; };
  nav('#/p/' + encodeURIComponent(p.id) + '/source');
}

function failDialog(title, message) {
  const m = modal({
    title,
    body: h('div', { class: 'note note--danger' }, message || '再试一次。'),
    foot: [h('button', { class: 'btn zhu', type: 'button', onClick: () => m.close() }, '知道了')],
  });
}

function pickFile(ctx) {
  const input = h('input', { type: 'file', accept: '.txt,.md,.markdown,.text,.docx', hidden: true });
  input.addEventListener('change', () => {
    const f = input.files && input.files[0];
    input.remove();
    if (f) importFile(f, ctx);
  });
  document.body.appendChild(input);
  input.click();
  // 用户取消选择时 change 不来；下次再点会再建一个，这个留着也无害，过一会清掉
  setTimeout(() => { if (input.isConnected && !input.files.length) input.remove(); }, 60000);
}

// ───────── 视图 ─────────
export async function mount(el, ctx) {
  let alive = true;
  const deleting = new Set();   // 正在删的项目 id
  let pollTimer = null;
  const body = h('div');
  const importBtn = h('button', { class: 'btn zhu', type: 'button', onClick: () => pickFile(ctx) }, iconNode('upload'), '导入小说');

  // 标题行和下面的书卡、拖放框放进同一个 .wrap（同一个滚动区里），宽窗口、窄窗口、有没有滚动条都左右对齐
  el.replaceChildren(h('div', { class: 'view' },
    h('div', { class: 'view__body' }, h('div', { class: 'wrap' },
      h('div', { class: 'row row--between', style: 'padding:var(--sp-4) 0' },
        h('div', { class: 'view__title' }, h('h1', null, '我的改编'), h('span', { class: 'view__desc' }, '把小说拖进来，AI 先通读，再一集一集出剧本，你来改。')),
        importBtn),
      body))));

  const unsubs = [];

  function renderLoading() {
    body.replaceChildren(h('div', { class: 'shelf-grid', 'aria-busy': 'true' },
      [0, 1].map(() => h('div', { class: 'book', style: 'pointer-events:none' },
        h('div', { class: 'skeleton', style: 'width:60%;height:20px' }),
        h('div', { class: 'skeleton', style: 'width:80%' }),
        h('div', { class: 'skeleton', style: 'width:50%' })))));
  }

  function renderError(err) {
    body.replaceChildren(h('div', { class: 'empty' },
      h('div', { class: 'empty__title' }, '书架没拉出来'),
      h('div', { class: 'empty__text' }, err.message),
      h('button', { class: 'btn', type: 'button', onClick: () => load() }, iconNode('refresh'), '再试一次')));
  }

  const howto = () => h('div', { class: 'howto' },
    h('div', { class: 'howto__item' }, h('span', { class: 'howto__no' }, '1'), h('div', null, h('b', null, '拖进小说'), h('div', { class: 'muted small' }, '自动切好章节，你扫一眼对不对。'))),
    h('div', { class: 'howto__item' }, h('span', { class: 'howto__no' }, '2'), h('div', null, h('b', null, 'AI 通读、分集'), h('div', { class: 'muted small' }, '先给人物和大纲，再给每一集的「接、讲、钩」。'))),
    h('div', { class: 'howto__item' }, h('span', { class: 'howto__no' }, '3'), h('div', null, h('b', null, '一集一集出剧本'), h('div', { class: 'muted small' }, 'AI 写初稿，你在旁边对着原著改，改完导出 Word。'))));

  function sampleButton() {
    const b = h('button', { class: 'btn', type: 'button' }, iconNode('book'), '用示例小说试试');
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      b.classList.add('is-busy');
      try {
        const res = await api.post('/api/projects/sample');
        afterImport(res, ctx);
      } catch (err) {
        if (err.status && err.status < 500) toast(err.message, { type: 'error' });
      } finally { b.classList.remove('is-busy'); }
    });
    return b;
  }

  function renderEmpty() {
    // 大拖放框：点空白处也能选文件；键盘走里面的两个按钮
    const zone = h('div', { class: 'dropzone dropzone--hero', style: 'cursor:pointer' },
      iconNode('upload', 'ic--lg'),
      h('span', { class: 'dropzone__big' }, '把小说拖到这里'),
      h('span', { class: 'small' }, 'txt、md、docx 都行，一百万字也没问题'),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'btn zhu', type: 'button', onClick: (e) => { e.stopPropagation(); pickFile(ctx); } }, iconNode('upload'), '选一个文件'),
        sampleButton()));
    zone.addEventListener('click', () => pickFile(ctx));
    body.replaceChildren(zone, howto());
  }

  function openProject(p) {
    const last = ctx.prefs && ctx.prefs.get('last:' + p.id, null);
    const page = STEP_PAGE[(p.progress && p.progress.step) || 1] || 'source';
    ctx.navigate(last && String(last).startsWith('#/p/' + p.id + '/') ? last : '#/p/' + encodeURIComponent(p.id) + '/' + page);
  }

  function bookCard(p) {
    const pr = p.progress || {};
    const step = pr.step || 1;
    const bars = [1, 2, 3, 4, 5].map((i) => h('i', { class: step >= 5 ? 'is-done' : i < step ? 'is-done' : i === step ? 'is-on' : null }));
    const moreBtn = h('button', {
      class: 'book__menu btn ghost btn--icon sm', type: 'button', 'aria-label': '《' + p.title + '》的更多操作', title: '更多',
    }, iconNode('more'));
    const card = h('div', {
      class: 'book', role: 'link', tabindex: '0', style: { '--book-color': colorOf(p.id) }, dataset: { pid: p.id },
      'aria-label': '打开《' + p.title + '》',
    },
    h('span', { class: 'book__title' }, p.title || '没起名字'),
    h('span', { class: 'book__meta' }, [
      charsText(p.source?.chars || 0), (p.source?.chapters || 0) + ' 章', p.updatedAt ? fmtWhen(p.updatedAt) + ' 改过' : null,
    ].filter(Boolean).join(' · ')),
    h('span', { class: 'book__meta' }, progressText(pr)),
    h('span', { class: 'book__steps', 'aria-label': '第 ' + Math.min(step, 5) + ' 步' }, bars, h('span', { class: 'ellipsis' }, p.busy || stepText(pr))),
    moreBtn);
    card.addEventListener('click', (e) => { if (!moreBtn.contains(e.target) && card.getAttribute('aria-busy') !== 'true') openProject(p); });
    card.addEventListener('keydown', (e) => { if (e.target === card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openProject(p); } });
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      menu(moreBtn, [
        { label: '打开', icon: 'chev-right', fn: () => openProject(p) },
        { label: '改名', icon: 'pen', fn: () => rename(p) },
        'sep',
        { label: '删除（放进回收站）', icon: 'trash', danger: true, fn: () => remove(p) },
      ]);
    });
    if (deleting.has(p.id)) markDeleting(card);
    return card;
  }

  // 读不出来的书：灰卡，不让它悄悄消失；点不进去，只给「打开文件夹」（规格 17.8 第 4 条）
  function brokenCard(p) {
    const openBtn = h('button', { class: 'btn sm', type: 'button', onClick: () => openBrokenFolder(p) }, iconNode('folder'), '打开文件夹');
    return h('div', { class: 'book is-broken', dataset: { pid: p.id }, role: 'group', 'aria-label': '读不出来的书（' + p.id + '）', style: { '--book-color': 'var(--ink-3)' } },
      h('span', { class: 'book__title' }, '这本书读不出来'),
      h('span', { class: 'book__meta' }, p.message || '这本书的数据文件读不出来，可能被别的程序改坏了。'),
      h('span', { class: 'book__meta' }, '在工作文件夹的「项目\\.改编」里，文件夹名 ' + p.id),
      h('div', { class: 'row', style: 'margin-top:auto' }, openBtn));
  }
  async function openBrokenFolder(p) {
    try {
      await api.post('/api/open-folder', { pid: p.id, what: 'project' }, { quiet: true });
    } catch {
      toast('没能自己打开。这本书在工作文件夹的「项目\\.改编」里，文件夹名是 ' + p.id + '。', { type: 'error', ms: 8000 });
    }
  }

  function markDeleting(card) {
    card.setAttribute('aria-busy', 'true');
    card.setAttribute('aria-disabled', 'true');
    card.style.opacity = '.5';
    card.style.pointerEvents = 'none';
    const st = card.querySelector('.book__steps .ellipsis');
    if (st) st.textContent = '正在删…';
  }

  async function rename(p) {
    const name = await ask({ title: '改名', label: '项目名', value: p.title, ok: '改好了' });
    if (name == null || name === p.title) return;
    if (!name) { toast('名字不能空着。'); return; }
    try {
      await api.patch('/api/projects/' + encodeURIComponent(p.id), { title: name });
      toast('改好了。');
      load();
    } catch (err) {
      if (err.status && err.status < 500) toast(err.message, { type: 'error' });
    }
  }

  // 删除不弹框问，底下出一条「撤销」（铁律 4、样机 m-shelf）。书卡马上消失；服务端先把项目挪到一边，undoMs 内可以撤回。
  async function remove(p) {
    const title = p.title || '没起名字';
    if (deleting.has(p.id)) return;          // 正在删的，别再点一次
    deleting.add(p.id);
    // 有任务正在跑时服务端要先停任务，可能要等 1–3 秒：这期间书卡变灰、写「正在删…」、点不动
    const card = el.querySelector('.book[data-pid="' + CSS.escape(p.id) + '"]');
    if (card) markDeleting(card);
    let res;
    try {
      res = await api.del('/api/projects/' + encodeURIComponent(p.id));
    } catch (err) {
      deleting.delete(p.id);
      if (err.status && err.status < 500) toast(err.message, { type: 'error' });
      if (alive) load();
      return;
    }
    deleting.delete(p.id);
    // 删好了：书卡消失
    const rest = (store.get('projects') || []).filter((x) => x.id !== p.id);
    store.set('projects', rest);
    if (alive) render(rest);
    const last = ctx.prefs ? ctx.prefs.get('last:' + p.id, null) : null;
    if (ctx.prefs) ctx.prefs.set('last:' + p.id, undefined);
    if (!res || !res.undo) { toast('已删除《' + title + '》，已经放进回收站，可以去回收站还原。'); if (alive) load(); return; }
    // 提示条停留 = 服务端给的撤销时间（鼠标停在提示条上会多留一会儿；那时再点撤销，过期了会说清楚）
    const ms = Math.max(2000, Number(res.undoMs) || 15000);
    toast('已删除《' + title + '》', {
      ms,
      action: {
        label: '撤销',
        fn: async () => {
          try {
            await api.post('/api/projects/' + encodeURIComponent(p.id) + '/undelete', {}, { quiet: true });
            if (ctx.prefs && last) ctx.prefs.set('last:' + p.id, last);
            toast('《' + title + '》拿回来了。');
          } catch (err) {
            toast(err.status === 410 ? '来不及了，已经放进回收站，可以去回收站还原。' : err.message, { type: 'error' });
          }
          if (alive) load();
        },
      },
    });
  }

  function render(list) {
    if (!list.length) { renderEmpty(); return; }
    const zone = h('button', { class: 'dropzone', type: 'button', onClick: () => pickFile(ctx), 'aria-label': '把小说拖到这里，或者点一下选文件' },
      iconNode('upload', 'ic--lg'), h('b', null, '把小说拖到这里'), h('span', { class: 'small' }, 'txt、docx 都行，一百万字也没问题'));
    body.replaceChildren(h('div', { class: 'shelf-grid' }, list.map((p) => (p && p.broken ? brokenCard(p) : bookCard(p))), zone), howto());
  }

  async function load() {
    try {
      const list = await api.get('/api/projects', null, { quiet: true });
      if (!alive) return;
      const arr = Array.isArray(list) ? list : (list && list.projects) || [];
      arr.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      store.set('projects', arr);
      render(arr);
      // 有项目在忙：每 10 秒刷新一下进度
      clearTimeout(pollTimer);
      if (arr.some((p) => p.busy)) pollTimer = setTimeout(() => { if (alive) load(); }, 10000);
    } catch (err) {
      if (!alive) return;
      renderError(err);
    }
  }

  renderLoading();
  await load();

  return {
    unmount() {
      alive = false;
      clearTimeout(pollTimer);
      unsubs.forEach((u) => u());
    },
  };
}

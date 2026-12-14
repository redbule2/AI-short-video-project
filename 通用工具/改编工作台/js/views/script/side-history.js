// script/side-history.js · 右栏「历史」页签
// - 列表（新的在前）：自动存的写「自动存的」，手动的写名字；「冲突时没选的那版」「AI 重写之前」这类标签照原样显示。
// - 「现在存一版」：ui.ask 问一个名字（可空）。
// - 「看看」→ 宽对话框：那一版的内容（只读排版，和稿纸同一套类）+ 和现在的差异（按条对，core/dom.js 的 diffNodes 出朱批；
//   整集超过 6000 字就只显示那一版并说明）+「恢复到这一版」（POST …/restore → wb.reload()，提示条「已恢复 · 之前的稿子也存了一版」）。
// - 历史多（60 条以上）也不卡：先画 80 行，剩下的点「再看更早的」。

import { h, iconNode, debounce, fmtWhen, fmtSec, diffNodes, setBusy } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { bus } from '../../core/events.js';
import { toast, modal, ask } from '../../core/ui.js';
import { episodeStats } from '../../core/scriptfmt.js';
import { isAutoSnapshot, scriptChars, alignBeats, headerChanges } from './side-logic.js';
import { displayLines, tagClassMap, nameOrder, beatSecInfo, sceneSec } from './model.js';
import { secText, sceneIoIcon, sceneTimeIcon } from './look.js';
import { lineEl, nameCtx } from './lines.js';

const PAGE = 80;
const DIFF_MAX = 6000;

export function createHistoryPane(S) {
  const { wb } = S;
  const scroll = h('div', { class: 'col__scroll' });
  const el = h('div', { class: 'pane' }, scroll);
  let eid = null;
  let list = null;          // null = 还没拉；数组 = 拉到了
  let loadErr = null;
  let shown = PAGE;
  let loadSeq = 0;
  let dlg = null;           // 开着的对话框

  const url = (e = wb.eid) => '/api/projects/' + encodeURIComponent(S.pid) + '/scripts/' + encodeURIComponent(e);

  async function load() {
    const seq = ++loadSeq;
    const e = wb.eid;
    if (!wb.script) { list = null; render(); return; }
    try {
      const res = await api.get(url(e) + '/history', null, { quiet: true });
      if (seq !== loadSeq || e !== wb.eid) return;
      list = Array.isArray(res) ? res : [];
      loadErr = null;
    } catch (err) {
      if (seq !== loadSeq) return;
      loadErr = (err && err.message) || '没拉下来';
    }
    render();
  }
  const loadSoon = debounce(load, 300);

  async function saveNow() {
    if (!wb.script) return;
    const name = await ask({ title: '现在存一版', label: '给这一版起个名字（可以不填）', placeholder: '比如：给导演看的那版', ok: '存' });
    if (name == null) return;
    try {
      await wb.flush();
      await api.post(url() + '/history', { label: name || '我存的一版' }, { quiet: true });
      toast('存好了。之后怎么改，都能从这里找回这一版。', { ms: 2500 });
      load();
    } catch (err) {
      toast('没存上：' + ((err && err.message) || '连不上本机的服务') + '。过一会儿再点一次。', { type: 'error' });
    }
  }

  function rowSub(it) {
    const parts = [fmtWhen(it.at)];
    parts.push(isAutoSnapshot(it) ? '自动存的' : '我存的');
    if (it.beats) parts.push(it.beats + ' 条');
    if (it.sec) parts.push('约 ' + fmtSec(it.sec));
    return parts.join(' · ');
  }

  function render() {
    if (el.hidden) return;
    const s = wb.script;
    if (!s) { scroll.replaceChildren(S.notWritten()); return; }
    const keep = scroll.scrollTop;
    const st = episodeStats(s, wb.settings);
    const kids = [
      h('div', { class: 'row', style: 'margin-bottom:8px' },
        h('button', { class: 'btn sm', type: 'button', onClick: saveNow }, iconNode('plus'), '现在存一版'),
        h('span', { class: 'field__hint grow', style: 'text-align:right' }, 'AI 动稿子之前会自动存一版')),
      h('div', { class: 'hist' }, h('span', { class: 'hist__t ellipsis' }, '现在的稿子'), h('span', { class: 'g-chip g-chip--ok' }, '当前'),
        h('span', { class: 'hist__s' }, [s.updatedAt ? fmtWhen(s.updatedAt) : '', st.beats + ' 条', '约 ' + fmtSec(st.sec)].filter(Boolean).join(' · '))),
    ];
    if (loadErr) {
      kids.push(h('div', { class: 'note note--danger', style: 'margin-top:10px' }, '历史列表没拉下来：' + loadErr + '。',
        h('div', { style: 'margin-top:6px' }, h('button', { class: 'btn sm', type: 'button', onClick: load }, iconNode('refresh'), '再试一次'))));
    } else if (!list) {
      for (let i = 0; i < 3; i++) kids.push(h('div', { class: 'hist' }, h('div', { class: 'skeleton', style: 'width:60%' }), h('span'), h('div', { class: 'skeleton', style: 'width:40%;grid-column:1' })));
    } else if (!list.length) {
      kids.push(h('div', { class: 'faint small', style: 'padding:16px 6px' }, '还没有存过的版本。AI 重写、全部照改、恢复之前都会自动存一版；你也可以点上面「现在存一版」。'));
    } else {
      for (const it of list.slice(0, shown)) {
        kids.push(h('div', { class: 'hist' },
          h('span', { class: 'hist__t ellipsis', title: it.label || '' }, it.label || (isAutoSnapshot(it) ? '自动存的一版' : '我存的一版')),
          h('button', { class: 'btn sm', type: 'button', 'aria-label': '看看「' + (it.label || '这一版') + '」', onClick: () => openVersion(it) }, '看看'),
          h('span', { class: 'hist__s ellipsis', title: rowSub(it) }, rowSub(it))));
      }
      if (list.length > shown) kids.push(h('div', { style: 'padding:10px 0' }, h('button', { class: 'btn ghost sm', type: 'button', onClick: () => { shown += PAGE * 2; render(); } }, '再看更早的 ' + (list.length - shown) + ' 版')));
    }
    scroll.replaceChildren(...kids);
    scroll.scrollTop = keep;
  }

  // ───────── 只读排版（和稿纸同一套卡片；一行一行由 lines.js 画） ─────────
  function readOnlyPage(script) {
    const st = wb.settings;
    const nctx = nameCtx(nameOrder(script, wb.episode));
    const tagMap = tagClassMap(script);
    const first = !!(wb.episode && wb.episode.no === 1);
    const part = (label, v, empty, gou) => h('div', { class: 'sc-jjg__part' },
      h('div', { class: ['sc-jjg__k', gou && 'is-gou'] }, label),
      h('div', { class: 'jjg__v' }, v || h('span', { class: 'faint' }, empty || '（空）')));
    const kids = [
      h('div', { class: 'sc-title' }, h('div', { class: 'sc-title__txt' },
        h('span', { class: 'sc-title__no' }, '第 ' + ((wb.episode && wb.episode.no) || '?') + ' 集'),
        h('span', { class: 'sc-title__name' }, script.title || '（没起名）'))),
      h('div', { class: 'sc-jjg' }, h('div', { class: 'sc-jjg__body' },
        part('接上集', script.pickup, first ? '（第一集，开门见山）' : ''), part('这一集讲', script.core), part('结尾钩子', script.hook, '', true))),
    ];
    let no = 0;
    (script.scenes || []).forEach((sc, si) => {
      const beats = (sc.beats || []).map((b) => {
        no++;
        const si2 = beatSecInfo(b, st);
        return h('div', { class: ['sc-beat', b.locked && 'is-locked'] },
          h('div', { class: 'sc-beat__head' },
            h('span', { class: 'sc-beat__no' }, String(no)),
            b.locked ? h('span', { class: 'sc-beat__lock', title: '锁着' }, iconNode('lock')) : null,
            h('span', { class: 'sc-beat__gap' }),
            h('span', { class: ['sc-beat__sec', si2.over && 'is-over', si2.over2 && 'is-over2', si2.manual && !si2.empty && 'is-manual'] }, iconNode('clock'), h('span', { class: 'sc-beat__sect' }, secText(si2.label)))),
          h('div', { class: 'sc-beat__body' }, h('div', { class: 'sc-lines' }, displayLines(b.text).map((ln) => lineEl(ln, nctx)))));
      });
      kids.push(h('section', { class: 'sc-scene' },
        h('header', { class: 'sc-scene__head' }, h('span', { class: 'sc-scene__no' }, '场 ' + (si + 1)),
          h('span', { class: 'sc-scene__seg sc-scene__place' }, sc.place || ''),
          // 内外、时间：和正文页一样，认得出来的画图标，认不出来的照写字
          [[sc.io, sceneIoIcon(sc.io)], [sc.time, sceneTimeIcon(sc.time)]].filter(([x]) => x).map(([x, ic]) => h('span', { class: 'sc-scene__seg', title: x }, ic ? iconNode(ic) : x)),
          sc.tag ? h('span', { class: ['g-chip', tagMap.get(sc.tag)] }, sc.tag) : null,
          h('span', { class: 'sc-scene__rule', 'aria-hidden': 'true' }),
          h('span', { class: 'sc-scene__sum', title: '约 ' + fmtSec(sceneSec(sc, st)) }, (sc.beats || []).length + ' 条')),
        h('div', { class: 'sc-scene__beats' }, beats)));
    });
    return h('article', { class: 'sc-page sc-page--plain' }, kids);
  }

  // ───────── 差异：按条对 ─────────
  function diffView(old, cur) {
    const rows = alignBeats(old, cur);
    const heads = headerChanges(old, cur);
    const changed = rows.filter((r) => r.kind !== 'same');
    const same = rows.length - changed.length;
    if (!changed.length && !heads.length) {
      return h('div', { class: 'empty', style: 'padding:40px 0' }, h('div', { class: 'empty__text' }, '这一版和现在的稿子一模一样。'));
    }
    const box = h('article', { class: 'sc-page sc-page--plain' });
    box.appendChild(h('p', { class: 'small muted', style: 'margin-bottom:12px' }, '划掉的字是那一版里有的，红字是现在的稿子里新写的。共 ' + rows.length + ' 条，有 ' + changed.length + ' 条不一样' + (same ? '，其余 ' + same + ' 条没变' : '') + '。'));
    for (const x of heads) {
      box.appendChild(h('div', { class: 'row', style: 'align-items:flex-start;gap:10px;margin:6px 0' }, h('span', { class: 'jjg__k', style: 'margin-top:2px;width:auto;padding:0 6px' }, x.label),
        h('div', { class: 'diff grow', style: 'white-space:pre-wrap' }, diffNodes(x.old, x.now))));
    }
    const showAll = h('input', { type: 'checkbox' });
    const list = h('div');
    const draw = () => {
      list.replaceChildren(...rows.filter((r) => showAll.checked || r.kind !== 'same').map((r) => {
        let tag = null; let diff;
        if (r.kind === 'added') { tag = h('span', { class: 'g-chip g-chip--accent' }, '现在多出来的'); diff = diffNodes('', r.newBeat.text || ''); }
        else if (r.kind === 'removed') { tag = h('span', { class: 'g-chip' }, '那一版有，现在删了'); diff = diffNodes(r.oldBeat.text || '', ''); }
        else if (r.kind === 'changed') { tag = h('span', { class: 'g-chip g-chip--warn' }, '改过'); diff = diffNodes(r.oldBeat.text || '', r.newBeat.text || ''); }
        else diff = diffNodes(r.oldBeat.text || '', r.newBeat.text || '');
        const no = r.newNo || r.oldNo;
        return h('div', { class: 'sc-beat', style: r.kind === 'same' ? 'opacity:.6' : null },
          h('div', { class: 'sc-beat__head' }, h('span', { class: 'sc-beat__no' }, String(no)), tag),
          h('div', { class: 'sc-beat__body' }, h('div', { class: 'sc-lines diff' }, diff)));
      }));
    };
    showAll.addEventListener('change', draw);
    draw();
    if (same) box.appendChild(h('label', { class: 'check small muted', style: 'margin:6px 0 4px' }, showAll, '也显示没变的 ' + same + ' 条'));
    box.appendChild(list);
    return box;
  }

  // ───────── 看看 ─────────
  async function openVersion(it) {
    if (dlg) dlg.close();
    const body = h('div', { class: 'stack' }, h('div', { class: 'skeleton', style: 'height:20px;width:40%' }), h('div', { class: 'skeleton', style: 'height:120px' }));
    const errEl = h('div', { class: 'note note--danger', role: 'alert', hidden: true });
    const restoreBtn = h('button', { class: 'btn zhu', type: 'button', disabled: true }, '恢复到这一版');
    const closeBtn = h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '关闭');
    const m = modal({ title: it.label || '那一版', body: h('div', null, errEl, body), foot: [closeBtn, restoreBtn], wide: true, onClose: () => { if (dlg === m) dlg = null; }, initialFocus: closeBtn });
    dlg = m;
    const e = wb.eid;
    let snap;
    // 框里还没收进稿子的字（纯文本里刚打的、分条里正改着的）先收进来，「和现在比」比的才是真的现在
    try { await wb.flush(); } catch { /* 存不上不挡着看 */ }
    try {
      snap = await api.get(url(e) + '/history/' + encodeURIComponent(it.id), null, { quiet: true });
    } catch (err) {
      body.replaceChildren(h('div', { class: 'note note--danger' }, '这一版没打开：' + ((err && err.message) || '连不上本机的服务') + '。关掉再点一次「看看」。'));
      return;
    }
    if (dlg !== m || e !== wb.eid) return;
    const old = (snap && snap.script) || { scenes: [] };
    const cur = wb.script;
    const tooLong = scriptChars(old) > DIFF_MAX || scriptChars(cur) > DIFF_MAX;
    const meta = h('div', { class: 'small muted' }, [fmtWhen(snap.at || it.at), isAutoSnapshot(it) ? '自动存的' : '我存的', (snap.beats ?? it.beats) + ' 条', '约 ' + fmtSec(snap.sec ?? it.sec ?? 0)].join(' · '));
    const content = h('div', { class: 'hist-view' });
    let view = tooLong || !cur ? 'that' : 'diff';
    const seg = h('div', { class: 'seg', role: 'tablist' });
    const drawSeg = () => {
      seg.replaceChildren(
        h('button', { class: ['seg__item', view === 'diff' && 'is-on'], type: 'button', role: 'tab', 'aria-selected': String(view === 'diff'), disabled: tooLong || !cur, onClick: () => { view = 'diff'; drawSeg(); drawContent(); } }, '和现在比'),
        h('button', { class: ['seg__item', view === 'that' && 'is-on'], type: 'button', role: 'tab', 'aria-selected': String(view === 'that'), onClick: () => { view = 'that'; drawSeg(); drawContent(); } }, '那一版的样子'));
    };
    const drawContent = () => { content.replaceChildren(view === 'diff' ? diffView(old, cur) : readOnlyPage(old)); content.scrollTop = 0; };
    drawSeg();
    drawContent();
    const kids = [h('div', { class: 'row', style: 'flex-wrap:wrap' }, meta, h('span', { class: 'spacer' }), seg)];
    if (tooLong) kids.push(h('div', { class: 'note', style: 'margin-top:8px' }, '这一集超过 6000 字，逐字比对会很慢，这里只显示那一版。'));
    kids.push(content);
    body.replaceChildren(...kids);

    // 恢复
    const why = !wb.script ? '' : wb.script.status === 'final' ? '这一集已经定稿，先在稿纸上方点「取消定稿」再恢复。' : wb.readOnly ? 'AI 正在写这一集，写完再恢复。' : '';
    restoreBtn.disabled = !!why;
    restoreBtn.title = why || '把稿子换回这一版。现在的稿子会先自动存一版，找得回来。';
    if (why) { errEl.className = 'note'; errEl.textContent = why; errEl.hidden = false; }
    restoreBtn.onclick = async () => {
      if (restoreBtn.classList.contains('is-busy')) return;
      setBusy(restoreBtn, true);
      errEl.hidden = true;
      try {
        await wb.flush();
        await api.post(url(e) + '/restore', { hid: it.id }, { quiet: true });
        await wb.reload();
        m.close();
        toast('已恢复 · 之前的稿子也存了一版', { ms: 3500 });
        load();
      } catch (err) {
        setBusy(restoreBtn, false);
        errEl.className = 'note note--danger';
        errEl.textContent = '没恢复成：' + ((err && err.message) || '连不上本机的服务') + '。现在的稿子没动，过一会儿再点一次。';
        errEl.hidden = false;
      }
    };
  }

  const offs = [
    bus.on('changed', (evt) => {
      if (!evt || (evt.pid && evt.pid !== S.pid) || evt.id !== wb.eid) return;
      if (evt.what === 'scripts' || (evt.what === 'script' && evt.part === 'all')) loadSoon();
    }),
    wb.on('script', () => { if (!el.hidden) render(); if (wb.script && list === null && !loadErr) loadSoon(); }),
  ];

  return {
    el,
    show() { if (wb.script && !list) load(); else render(); },
    hide() {},
    onEpisode() {
      if (wb.eid === eid) { if (wb.script && list === null && !loadErr) load(); else render(); return; }
      eid = wb.eid;
      list = null; loadErr = null; shown = PAGE;
      if (dlg) dlg.close();
      scroll.scrollTop = 0;
      render();
      if (wb.script) load();
    },
    destroy() { for (const f of offs) f(); loadSoon.cancel(); if (dlg) dlg.close(); },
  };
}

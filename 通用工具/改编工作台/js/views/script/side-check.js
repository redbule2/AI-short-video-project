// script/side-check.js · 右栏「检查」页签
// - 上半：core/checks.js 的 runChecks 结果（改稿后 500ms 重算），样子照样机的 .chk；有 beatId 的点了滚过去并闪一下。
// - 下半：「让 AI 再审一遍」（review 任务，能取消，出错有人话 +「再试一次」）和审出来的批注卡：
//   位置「第 N 条」、级别、类别、批注、原因；有现成改法的「照改 / 不改」，没有的「看过了」。批注引的那句话点了定位到那一条。
// - 页签上的数字 = warn + bad 的条数 + 没处理的批注数（wb.setSideCount）。

import { h, iconNode, debounce, diffNodes } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { toast } from '../../core/ui.js';
import { runChecks } from '../../core/checks.js';
import { checkCount, openNotes, chapterOrderMap } from './side-logic.js';
import { findBeat } from './model.js';

export function createCheckPane(S) {
  const { wb } = S;
  const scroll = h('div', { class: 'col__scroll' });
  const el = h('div', { class: 'pane' }, scroll);
  let eid = null;
  let results = [];
  let reviewErrSeen = new Set();   // 点过「知道了」的出错任务
  let starting = false;
  let started = null;              // 刚发出去、任务表里可能还没有的那个

  function compute() {
    const s = wb.script;
    if (!s) { results = []; S.setCount('check', null); return; }
    try {
      // 「后面才出场的人」按章节表的顺序比先后（规格 19.3 第 4 条）
      results = runChecks({ script: s, prevScript: wb.prevScript, episode: wb.episode, prevEpisode: wb.prevEpisode, bible: wb.bible, settings: wb.settings, chapterOrder: chapterOrderMap(wb.chapters) });
    } catch (err) {
      console.error('检查出错', err);
      results = [];
    }
    S.setCount('check', checkCount(results, s) || null);
  }

  // 这一集最近一个 review 任务
  function reviewJob() {
    const list = (wb.jobs || []).filter((j) => j && j.type === 'review' && j.params && j.params.episodeId === wb.eid);
    if (started && started.params && started.params.episodeId === wb.eid && !list.some((j) => j.id === started.id)) list.unshift(started);
    const busy = list.find((j) => ['queued', 'running', 'paused'].includes(j.state));
    if (busy) return busy;
    return list.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0] || null;
  }

  async function startReview() {
    if (starting) return;
    const s = wb.script;
    if (!s) return;
    if (s.status === 'final') { toast('这一集已经定稿，AI 不会再动它。要审先点「取消定稿」。', { ms: 3000 }); return; }
    if (wb.readOnly) { toast('AI 正在写这一集，写完再审。', { ms: 2500 }); return; }
    starting = true;
    render();
    try {
      started = await wb.startJob('review', { episodeId: wb.eid });
    } catch (err) {
      toast((err && err.message) || '没发出去：连不上本机的服务，过一会儿再试。', { type: 'error' });
    } finally {
      starting = false;
      render();
    }
  }
  async function cancelJob(id) {
    try { await api.post('/api/jobs/' + encodeURIComponent(id) + '/cancel', {}, { quiet: true }); }
    catch (err) { toast((err && err.message) || '没停下来，再点一次。', { type: 'error' }); }
  }

  function chkRow(r) {
    const ic = iconNode(r.level === 'ok' ? 'check' : 'alert', 'chk__ic');
    const text = h('span', { style: 'min-width:0' }, r.title, r.sub ? h('div', { class: 'chk__sub' }, r.sub) : null);
    if (!r.beatId) return h('div', { class: ['chk', 'chk--' + r.level] }, ic, text);
    const no = wb.beatNo(r.beatId);
    return h('button', { class: ['chk', 'chk--' + r.level], type: 'button', title: '滚到第 ' + (no || '') + ' 条', onClick: () => wb.scrollToBeat(r.beatId, { flash: true }) },
      ic, text, no ? h('span', { class: 'g-chip g-chip--src' }, '去第 ' + no + ' 条') : null);
  }

  function noteCard(n, ro) {
    const s = wb.script;
    const hit = findBeat(s, n.beatId);
    const no = hit ? hit.no : null;
    const goto = () => { if (n.beatId) wb.scrollToBeat(n.beatId, { flash: true }); };
    const lvlChip = h('span', { class: ['g-chip', n.level === '要改' ? 'g-chip--danger' : 'g-chip--warn'] }, n.level || '提醒');
    const headEl = h('div', { class: 'sc-sugg__head' },
      h('span', { class: 'sc-sugg__seal', 'aria-hidden': 'true' }, '批'),
      no ? h('button', { class: 'linkbtn linkbtn--strong', type: 'button', title: '滚到这一条', onClick: goto }, '第 ' + no + ' 条') : null,
      lvlChip, n.kind ? h('span', { class: 'g-chip' }, n.kind) : null);
    const kids = [headEl];
    if (n.quote) {
      kids.push(h('button', { class: 'quote linkbtn linkbtn--block', type: 'button', title: '点一下，到稿纸上这一句', onClick: goto }, n.quote));
    }
    if (n.note) kids.push(h('div', { class: 'sc-sugg__body' }, n.note));
    if (n.fix != null && hit) {
      kids.push(h('div', { class: 'sc-sugg__note', style: 'margin-top:6px' }, '可以这样改：'));
      kids.push(h('div', { class: 'sc-sugg__body diff' }, diffNodes(String(hit.beat.text || ''), String(n.fix))));
    }
    if (n.why) kids.push(h('div', { class: 'sc-sugg__why' }, '原因：' + n.why));
    const acts = n.fix != null && hit
      ? [h('button', { class: 'btn zhu sm', type: 'button', disabled: ro, onClick: () => wb.applyNoteFix(n.id) }, '照改'),
        h('button', { class: 'btn sm', type: 'button', disabled: ro, onClick: () => wb.setNoteState(n.id, 'dismissed') }, '不改')]
      : [h('button', { class: 'btn sm', type: 'button', disabled: ro, onClick: () => wb.setNoteState(n.id, 'done') }, '看过了')];
    kids.push(h('div', { class: 'sc-sugg__acts' }, acts));
    return h('div', { class: 'sc-sugg sc-sugg--note', role: 'group', 'aria-label': '批注' + (no ? '：第 ' + no + ' 条' : '') }, kids);
  }

  function render() {
    if (el.hidden) return;
    const s = wb.script;
    if (!s) { scroll.replaceChildren(S.notWritten()); return; }
    const keep = scroll.scrollTop;
    const ro = wb.readOnly;
    const kids = results.map(chkRow);

    // AI 再审一遍
    const job = reviewJob();
    const busy = starting || (job && ['queued', 'running', 'paused'].includes(job.state));
    const ai = h('div', { style: 'padding:12px 6px 8px;border-top:1px solid var(--line);margin-top:6px' });
    if (busy) {
      ai.appendChild(h('div', { class: 'runbar', style: 'padding:8px 12px;gap:10px' },
        h('i', { class: 'wt-ring', 'aria-hidden': 'true' }), h('span', { class: 'grow small' }, job && job.state === 'queued' ? 'AI 排着队，马上审这一集…' : 'AI 正在审这一集…'),
        job ? h('button', { class: 'btn ghost sm', type: 'button', onClick: () => cancelJob(job.id) }, '取消') : null));
    } else {
      ai.appendChild(h('div', { class: 'row', style: 'flex-wrap:wrap' },
        h('button', { class: 'btn btn--ai', type: 'button', disabled: ro, onClick: startReview }, iconNode('spark'), '让 AI 再审一遍')));
      ai.appendChild(h('div', { class: 'field__hint', style: 'margin-top:6px' }, s.status === 'final' ? '这一集已经定稿，AI 不会再动它。' : '最多提 8 条意见，只提不改。'));
      if (job && job.state === 'error' && !reviewErrSeen.has(job.id)) {
        ai.appendChild(h('div', { class: 'note note--danger', role: 'alert', style: 'margin-top:8px' },
          (job.error && job.error.message ? job.error.message.replace(/[。.]?$/, '。') : 'AI 这次没审完。') + '再试一次；还不行就过一会儿再审。',
          h('div', { class: 'row', style: 'margin-top:6px' },
            h('button', { class: 'btn sm', type: 'button', disabled: ro, onClick: () => { reviewErrSeen.add(job.id); startReview(); } }, iconNode('refresh'), '再试一次'),
            h('button', { class: 'btn ghost sm', type: 'button', onClick: () => { reviewErrSeen.add(job.id); render(); } }, '知道了'))));
      }
    }
    kids.push(ai);

    // 批注卡
    const open = openNotes(s);
    if (open.length) {
      kids.push(h('div', { class: 'small faint', style: 'padding:4px 6px 8px' }, 'AI 审出来的 ' + open.length + ' 条意见'));
      for (const n of open) kids.push(noteCard(n, ro));
    }
    const doneList = (s.notes || []).filter((n) => n && n.state !== 'open' && findBeat(s, n.beatId));
    if (doneList.length) {
      const det = h('details', { class: 'sc-ref', style: 'padding:0 6px' }, h('summary', null, '处理过的 ' + doneList.length + ' 条'),
        doneList.map((n) => {
          const no = wb.beatNo(n.beatId);
          return h('div', { class: 'row', style: 'gap:6px;padding:4px 0' }, h('span', { class: 'nowrap' }, no ? '第 ' + no + ' 条' : ''), h('span', { class: 'grow ellipsis', title: n.note || '' }, n.note || n.quote || ''), h('span', { class: 'nowrap' }, n.state === 'dismissed' ? '不改' : '已处理'));
        }));
      kids.push(det);
    }
    scroll.replaceChildren(...kids);
    scroll.scrollTop = keep;
  }

  const recompute = debounce(() => { compute(); render(); }, 500);
  const offs = [
    wb.on('script', () => recompute()),
    wb.on('sugg', () => { compute(); render(); }),
    wb.on('job', (job) => { if (job && job.type === 'review') render(); }),
  ];

  return {
    el,
    show() { compute(); render(); },
    hide() {},
    onEpisode() {
      if (wb.eid !== eid) { eid = wb.eid; scroll.scrollTop = 0; }
      recompute.cancel();
      compute();
      render();
    },
    destroy() { for (const f of offs) f(); recompute.cancel(); },
  };
}

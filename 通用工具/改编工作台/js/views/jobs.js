// 任务抽屉（样机 m-overlays）：「AI 在忙什么」。每个任务一行：标题、进度条、说明、按钮（暂停/继续/取消/再试一次）。
// 列表跟着 SSE 的 job 事件实时更新（store.js 会就地更新 'jobs' 缓存）。

import { h, iconNode, parseWhen, fmtWhen } from '../core/dom.js';
import { api } from '../core/api.js';
import { store } from '../core/store.js';
import { drawer, toast } from '../core/ui.js';
import { roundText, roundButtons } from '../core/ai.js';

const ACTIVE = { running: 0, queued: 1, paused: 2 };
const MAX_ROWS = 40;

export function sortJobs(jobs) {
  return (jobs || []).slice().sort((a, b) => {
    const aa = a.state in ACTIVE ? ACTIVE[a.state] : 9;
    const bb = b.state in ACTIVE ? ACTIVE[b.state] : 9;
    if (aa !== bb) return aa - bb;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });
}

// 还要多久：按已用时间和进度推算（至少做完 1 个才算）
export function remainText(job, now = Date.now()) {
  const pr = job.progress || {};
  if (job.state !== 'running') return '';
  // 服务端按「要调几次、同时几个、每次多久」算好的剩余秒数（规格 17.7 第 1 条），第一批还没读完时也有；没有再按已用时间线性推
  if (typeof pr.etaSec === 'number' && pr.etaSec >= 0) {
    const m = Math.round(pr.etaSec / 60);
    if (m < 1) return '马上就好';
    if (m < 50) return '大约还要 ' + m + ' 分钟';
    const half = Math.round(pr.etaSec / 1800);
    const h = Math.floor(half / 2);
    return '大约还要 ' + (half % 2 ? (h ? h + ' 个半小时' : '半小时') : h + ' 小时');
  }
  // 写剧本没有 etaSec 时：还剩好几集就说「还剩 N 集」，不说「马上就好」（规格 18.2 第 6 条的界面一半）
  const epsLeft = job.type === 'write' && pr.total > 0 ? Math.max(0, pr.total - (pr.done || 0)) : 0;
  const fallback = epsLeft > 1 ? '还剩 ' + epsLeft + ' 集' : '';
  const start = parseWhen(job.startedAt);
  if (!start || !pr.total || !pr.done || pr.done >= pr.total) return fallback;
  const used = now - start.getTime();
  if (used <= 0) return fallback;
  const left = used / pr.done * (pr.total - pr.done);
  const min = Math.round(left / 60000);
  if (min < 1) return fallback || '马上就好';
  return '大约还要 ' + min + ' 分钟';
}

// 暂停着的任务右边写什么：服务端给的说明（「正在收尾…」「已暂停」），
// 不是这类说明、而是暂停前最后一步的进度（「第 3 章」「正在读第 1–4 章」）就不用，换成默认的那句（规格 16.2 第 6 条、17.9 第 2 条）
export const PAUSED_DEFAULT = '暂停了，点「继续」接着做';
export function pauseNote(job) {
  const note = String((job && job.progress && job.progress.note) || '').trim();
  if (!note || /^(第 ?\d|正在(读|写|整理|出|分|检查|改|审))/.test(note)) return PAUSED_DEFAULT;
  return note;
}

export function metaText(job, queueAhead = 0) {
  const pr = job.progress || {};
  const parts = [];
  switch (job.state) {
    case 'running':
      if (pr.note) parts.push(pr.note);
      else if (pr.total) parts.push((pr.done || 0) + ' / ' + pr.total);
      else parts.push('正在做');
      { const r = remainText(job); if (r) parts.push(r); }
      break;
    case 'queued':
      parts.push(queueAhead > 0 ? '排队中，前面还有 ' + queueAhead + ' 件' : '排队中，马上开始');
      break;
    case 'paused':
      parts.push(pauseNote(job));
      if (pr.total) parts.push('做到 ' + (pr.done || 0) + ' / ' + pr.total);
      break;
    case 'done':
      parts.push('做完了' + (job.endedAt ? ' · ' + fmtWhen(job.endedAt) : ''));
      break;
    case 'error':
      parts.push((job.error && job.error.message) || 'AI 这次没做完，再试一次。');
      break;
    case 'canceled':
      parts.push('取消了' + (job.endedAt ? ' · ' + fmtWhen(job.endedAt) : ''));
      break;
    default:
      if (pr.note) parts.push(pr.note);
  }
  return parts.join(' · ');
}

let current = null;

// openJobs(ctx, { anchor }) → { close }；已经开着再调一次 = 关上
export function openJobs(ctx = {}, opts = {}) {
  if (current) { current.close(); return null; }
  const pid = ctx.pid || null;
  const list = h('div', { 'aria-live': 'polite' });
  const unsubs = [];
  const busy = new Set();
  let tick = null;
  const d = drawer({
    title: 'AI 在忙什么',
    body: list,
    ignore: opts.anchor ? [opts.anchor] : [],
    onClose: () => { current = null; unsubs.forEach((u) => u()); clearInterval(tick); },
  });
  current = d;

  async function act(job, verb) {
    busy.add(job.id);
    render();
    try {
      const res = await api.post('/api/jobs/' + encodeURIComponent(job.id) + '/' + verb);
      // 服务端会通过 SSE 推新状态；它直接回了 Job 的话先用上
      if (res && res.id && store.pid === pid) {
        const arr = (store.get('jobs') || []).slice();
        const i = arr.findIndex((j) => j.id === res.id);
        if (i >= 0) arr[i] = res; else arr.unshift(res);
        store.set('jobs', arr);
      }
    } catch (err) {
      if (err.status && err.status < 500) toast(err.message, { type: 'error' });
    } finally {
      busy.delete(job.id);
      render();
    }
  }

  function btn(job, verb, label, iconName, cls = 'btn sm') {
    return h('button', {
      class: [cls, busy.has(job.id) && 'is-busy'], type: 'button',
      'aria-label': label + '：' + (job.title || ''),
      onClick: () => act(job, verb),
    }, iconName ? iconNode(iconName) : null, label);
  }

  function row(job, ahead) {
    const pr = job.progress || {};
    const btns = [];
    if (job.state === 'running') btns.push(btn(job, 'pause', '暂停', 'pause'), btn(job, 'cancel', '取消', null, 'btn ghost sm'));
    else if (job.state === 'queued') btns.push(btn(job, 'cancel', '取消', null, 'btn ghost sm'));
    else if (job.state === 'paused') btns.push(btn(job, 'resume', '继续', 'play'), btn(job, 'cancel', '取消', null, 'btn ghost sm'));
    else if (job.state === 'error' || job.state === 'canceled') btns.push(btn(job, 'retry', '再试一次', 'refresh'));

    let bar = null;
    if (job.state === 'running' || job.state === 'paused' || job.state === 'queued') {
      if (pr.total) {
        const pct = Math.max(0, Math.min(100, Math.round((pr.done || 0) / pr.total * 100)));
        bar = h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), 'aria-label': '进度' },
          h('div', { class: 'progress__bar', style: 'width:' + pct + '%' }));
      } else if (job.state !== 'paused') {
        bar = h('div', { class: 'progress progress--indet', 'aria-label': '正在做' }, h('div', { class: 'progress__bar' }));
      }
    }
    return h('div', { class: ['job', job.state === 'error' && 'is-error'] },
      h('div', { class: 'row' }, h('span', { class: 'job__title grow' }, job.title || '一件任务'), btns),
      bar,
      h('div', { class: 'job__meta' }, metaText(job, ahead)),
      roundText(job) ? h('div', { class: 'job__round' }, h('span', { class: 'grow' }, roundText(job)), roundButtons(job, render)) : null);
  }

  function renderProjects() {
    const projects = (store.get('projects') || []).filter((p) => p.busy);
    if (!projects.length) {
      list.replaceChildren(h('div', { class: 'empty', style: 'padding:32px 8px' }, h('div', { class: 'empty__text' }, 'AI 现在没活儿。进到一本小说里，能看到它的全部任务。')));
      return;
    }
    list.replaceChildren(...projects.map((p) => h('div', { class: 'job' },
      h('div', { class: 'row' }, h('span', { class: 'job__title grow' }, p.title),
        h('button', { class: 'btn sm', type: 'button', onClick: () => { d.close(); ctx.navigate && ctx.navigate('#/p/' + encodeURIComponent(p.id) + '/source'); } }, '进去看看')),
      h('div', { class: 'progress progress--indet' }, h('div', { class: 'progress__bar' })),
      h('div', { class: 'job__meta' }, p.busy))));
  }

  function render() {
    if (!pid) { renderProjects(); return; }
    const jobs = store.get('jobs');
    if (!jobs) { list.replaceChildren(h('div', { class: 'skeleton', style: 'height:60px;margin-top:8px' })); return; }
    const sorted = sortJobs(jobs).slice(0, MAX_ROWS);
    if (!sorted.length) {
      list.replaceChildren(h('div', { class: 'empty', style: 'padding:32px 8px' }, h('div', { class: 'empty__text' }, 'AI 现在没活儿。')));
      return;
    }
    // 记住焦点在哪个按钮上，重画后放回去
    const fa = document.activeElement;
    const focusKey = fa && list.contains(fa) ? fa.getAttribute('aria-label') : null;
    let ahead = 0;
    const busyCount = sorted.filter((j) => j.state === 'running').length;
    list.replaceChildren(...sorted.map((j) => {
      const r = row(j, j.state === 'queued' ? busyCount + ahead : 0);
      if (j.state === 'queued') ahead++;
      return r;
    }));
    if (focusKey) {
      const again = Array.from(list.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === focusKey);
      (again || d.el.querySelector('.drawer__head button')).focus();
    }
  }

  if (pid) {
    unsubs.push(store.sub('jobs', () => render()));
    store.load(pid, 'jobs', { quiet: true }).then(render, (err) => {
      list.replaceChildren(h('div', { class: 'note note--danger' }, '任务列表没拉出来：' + err.message));
    });
    tick = setInterval(render, 30000); // 「大约还要几分钟」隔一会儿更新一下
  } else {
    unsubs.push(store.sub('projects', () => render()));
  }
  render();
  return d;
}

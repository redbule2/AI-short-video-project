// parts/jobbar.js · 页面顶上的任务条（规格 12.1，样子照样机 m-bible 顶上的 .runbar）。
// mountJobBar(el, ctx, { types, episodeId?, onDone?, onChange? }) → { unmount(), current() }
//   盯着本项目里这些类型的任务。同一时间只画最要紧的一个：在跑的 > 暂停的 > 排队的 > 刚出错的；
//   后面还有排队的就在右边写「后面还有 N 个」。暂停后按钮变「继续」；取消不弹框，给一条提示条（带「撤销」= 重新排上）。
//   出错 → 人话原因 +「再试一次」+「知道了」（知道了 = 这一条以后不再提，记在本机）。都没有 → 清空。
//   任务状态一变调 onChange(job)，做完调 onDone(job)。

import { h, iconNode } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { store, prefs } from '../../core/store.js';
import { bus } from '../../core/events.js';
import { toast } from '../../core/ui.js';
import { remainText, pauseNote } from '../jobs.js';
import { roundText, roundButtons } from '../../core/ai.js';

const RANK = { running: 0, paused: 1, queued: 2 };
const DISMISS_KEY = 'jobbar:dismissed';

function matches(job, pid, types, episodeId) {
  if (!job || !job.id) return false;
  if (pid && job.pid && job.pid !== pid) return false;
  if (types && types.length && !types.includes(job.type)) return false;
  if (episodeId) {
    const p = job.params || {};
    if (p.episodeId !== episodeId && !(Array.isArray(p.episodeIds) && p.episodeIds.includes(episodeId))) return false;
  }
  return true;
}

const when = (j) => String(j.endedAt || j.startedAt || j.createdAt || '');

// 从一堆任务里挑要画的那个 → { job, more }（纯函数，导出方便测）
export function pickJob(jobs, dismissed = []) {
  const active = jobs.filter((j) => j.state in RANK)
    .sort((a, b) => (RANK[a.state] - RANK[b.state]) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  if (active.length) {
    const job = active[0];
    const more = active.filter((j) => j !== job && j.state === 'queued').length;
    return { job, more };
  }
  // 没有在忙的：最新的一个任务是出错的、而且没点过「知道了」→ 画它
  const latest = jobs.slice().sort((a, b) => when(b).localeCompare(when(a)))[0];
  if (latest && latest.state === 'error' && !dismissed.includes(latest.id)) return { job: latest, more: 0 };
  return { job: null, more: 0 };
}

function noteOf(job) {
  const pr = job.progress || {};
  if (job.state === 'queued') return '排队中，前面的做完就开始';
  if (job.state === 'paused') return pauseNote(job);
  if (job.state === 'error') return (job.error && job.error.message) || 'AI 这次没做完，再试一次。';
  const parts = [];
  if (pr.note) parts.push(pr.note);
  else if (pr.total) parts.push((pr.done || 0) + ' / ' + pr.total);
  return parts.join(' · ');
}

export function mountJobBar(el, ctx, { types = [], episodeId = null, onDone, onChange } = {}) {
  const pid = ctx && ctx.pid;
  let alive = true;
  let shown = null;
  const busy = new Set();
  const lastState = new Map();   // id → state（判断「变了」「做完了」）
  const unsubs = [];
  let tick = null;
  const p2 = (n) => String(n).padStart(2, '0');
  const nd = new Date();
  const mountAt = `${nd.getFullYear()}-${p2(nd.getMonth() + 1)}-${p2(nd.getDate())} ${p2(nd.getHours())}:${p2(nd.getMinutes())}:${p2(nd.getSeconds())}`;

  const relevant = () => (store.get('jobs') || []).filter((j) => matches(j, pid, types, episodeId));

  function notice(job) {
    if (!matches(job, pid, types, episodeId)) return;
    const before = lastState.get(job.id);
    const key = job.state + '|' + JSON.stringify(job.progress || {});
    if (before === key) return;
    lastState.set(job.id, key);
    // 第一次见到、已经结束的任务：挂上之前就结束的不算「变了」；挂上之后才结束的（演示任务快，可能一眼就是 done）照样算
    if (before === undefined && !['running', 'queued', 'paused'].includes(job.state) && !(job.endedAt && String(job.endedAt) >= mountAt)) return;
    if (onChange) { try { onChange(job); } catch (err) { console.error(err); } }
    if (job.state === 'done' && !(before || '').startsWith('done|') && onDone) { try { onDone(job); } catch (err) { console.error(err); } }
  }

  async function act(job, verb) {
    if (busy.has(job.id)) return;   // 键盘连按两下：只算一下（K3 验收发现取消会弹两条提示）
    busy.add(job.id);
    render();
    try {
      const res = await api.post('/api/jobs/' + encodeURIComponent(job.id) + '/' + verb);
      if (res && res.id && store.pid === pid) {
        const arr = (store.get('jobs') || []).slice();
        const i = arr.findIndex((j) => j.id === res.id);
        if (i >= 0) arr[i] = res; else arr.unshift(res);
        store.set('jobs', arr);
      }
      if (verb === 'cancel') {
        toast('已取消「' + (job.title || '这件事') + '」。', {
          action: { label: '撤销', fn: () => { if (alive) act({ ...job, state: 'canceled' }, 'retry'); else api.post('/api/jobs/' + encodeURIComponent(job.id) + '/retry').catch(() => {}); } },
        });
      }
    } catch (err) {
      if (err.status && err.status < 500) toast(err.message, { type: 'error' });
    } finally {
      busy.delete(job.id);
      if (alive) render();
    }
  }

  function dismiss(job) {
    const list = prefs.get(DISMISS_KEY, []).filter((x) => typeof x === 'string').slice(-50);
    list.push(job.id);
    prefs.set(DISMISS_KEY, list);
    render();
  }

  function btn(job, verb, label, iconName, cls = 'btn sm') {
    return h('button', {
      class: [cls, busy.has(job.id) && 'is-busy'], type: 'button',
      'aria-label': label + '：' + (job.title || ''),
      onClick: () => act(job, verb),
    }, iconName ? iconNode(iconName) : null, label);
  }

  function render() {
    if (!alive) return;
    const { job, more } = pickJob(relevant(), prefs.get(DISMISS_KEY, []));
    shown = job;
    if (!job) { el.replaceChildren(); return; }
    const pr = job.progress || {};
    const fa = document.activeElement;
    const focusKey = fa && el.contains(fa) ? fa.getAttribute('aria-label') : null;

    let bar = null;
    if (job.state !== 'error') {
      if (pr.total) {
        const pct = Math.max(0, Math.min(100, Math.round((pr.done || 0) / pr.total * 100)));
        bar = h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), 'aria-label': '进度' },
          h('div', { class: 'progress__bar', style: 'width:' + pct + '%' }));
      } else {
        bar = h('div', { class: ['progress', job.state !== 'paused' && 'progress--indet'], 'aria-label': job.state === 'paused' ? '暂停着' : '正在做' }, h('div', { class: 'progress__bar' }));
      }
    }
    const remain = job.state === 'running' ? remainText(job) : '';
    const note = noteOf(job);
    const btns = [...roundButtons(job, render)];   // 这一轮在等你：「交给 AI 的话」「去 Codex 看」
    if (job.state === 'running') btns.push(btn(job, 'pause', '暂停', 'pause'), btn(job, 'cancel', '取消', null, 'btn ghost sm'));
    else if (job.state === 'paused') btns.push(btn(job, 'resume', '继续', 'play'), btn(job, 'cancel', '取消', null, 'btn ghost sm'));
    else if (job.state === 'queued') btns.push(btn(job, 'cancel', '取消', null, 'btn ghost sm'));
    else if (job.state === 'error') {
      btns.push(btn(job, 'retry', '再试一次', 'refresh'),
        h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': '知道了：' + (job.title || ''), onClick: () => dismiss(job) }, '知道了'));
    }

    const title = job.state === 'error' ? '「' + (job.title || '这件事') + '」没做完'
      : job.state === 'paused' ? '暂停着：' + (job.title || '')
      : job.state === 'queued' ? '排队中：' + (job.title || '')
      : (job.title || 'AI 正在做');
    const texts = [note, remain].filter(Boolean).join(' · ');
    const rt = roundText(job);   // 这一轮交给谁、在哪个对话里
    el.replaceChildren(h('div', {
      class: ['runbar', job.state === 'error' && 'is-error', job.state === 'paused' && 'is-paused'],
      role: job.state === 'error' ? 'alert' : 'status',
    },
    h('span', { class: 'runbar__text ellipsis', title }, title),
    job.state === 'error' ? h('span', { class: 'grow small' }, note) : bar,
    job.state !== 'error' && texts ? h('span', { class: 'runbar__note', title: texts }, texts) : null,
    rt ? h('span', { class: 'runbar__round ellipsis', title: rt }, rt) : null,
    more > 0 ? h('span', { class: 'runbar__more' }, '后面还有 ' + more + ' 个') : null,
    btns));
    if (focusKey) {
      const again = Array.from(el.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === focusKey);
      if (again) again.focus();
    }
  }

  // 数据：缓存里的任务表（SSE 的 job 事件会就地更新它）+ 直接听 job 事件判断「变了」「做完了」
  unsubs.push(store.sub('jobs', (list) => {
    for (const j of list || []) notice(j);
    render();
  }));
  unsubs.push(bus.on('job', (job) => { notice(job); }));
  if (pid) {
    store.load(pid, 'jobs', { quiet: true }).then((list) => {
      if (!alive) return;
      for (const j of list || []) if (!lastState.has(j.id)) lastState.set(j.id, j.state + '|' + JSON.stringify(j.progress || {}));
      render();
    }, () => {});
  }
  // 先记下已有任务的状态，免得一挂上就把老的「做完了」当成刚做完
  for (const j of store.get('jobs') || []) lastState.set(j.id, j.state + '|' + JSON.stringify(j.progress || {}));
  tick = setInterval(() => { if (shown && shown.state === 'running') render(); }, 30000);
  render();

  return {
    current: () => shown,
    unmount() {
      alive = false;
      clearInterval(tick);
      unsubs.forEach((u) => u());
      el.replaceChildren();
    },
  };
}

export default mountJobBar;

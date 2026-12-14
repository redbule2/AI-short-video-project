// parts/ai-dialogs.js · 发 AI 任务之前的几个框（规格 12.1，样子照样机 m-overlays 的「开始通读」）。
// openReadDialog(ctx) → Promise<Job|null>
// openWriteDialog(ctx, { preselect?, beforeStart? }) → Promise<Job|null>
// askInstruction(ctx, { title, label?, presets?, placeholder?, ok?, allowEmpty = true }) → Promise<string|null>
// 同一件事在哪一页点，出来的都是同一个框。

import { h, debounce, autosize } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { store } from '../../core/store.js';
import { modal } from '../../core/ui.js';
import { startJob as start, picker, PRIVACY } from '../../core/ai.js';

const ESTIMATE_WAIT_MS = 4000;     // 估算接口超过这么久就不等了（不挡确认）
const FIRST_COUNT = 30;

// 估算：慢或失败都返回 null（界面上就不显示分钟数）
async function estimate(query) {
  try {
    const p = api.get('/api/estimate', query, { quiet: true });
    const timeout = new Promise((res) => setTimeout(() => res(null), ESTIMATE_WAIT_MS));
    const r = await Promise.race([p, timeout]);
    if (!r) return null;
    if (r.note) return r.note.replace(/[。.]$/, '');
    if (Array.isArray(r.minutes)) {
      const [a, b] = r.minutes;
      return a === b ? '大约 ' + a + ' 分钟' : '大约 ' + a + '–' + b + ' 分钟';
    }
    return null;
  } catch { return null; }
}

const startJob = (ctx, type, params) => start(ctx.pid, type, params);

// 「AI 用」那一排（和软件别的页面同一个选择），问到了再摆进来
function aiRow() {
  const row = h('div', { class: 'ai-pick' });
  picker().then((p) => { if (p) row.replaceChildren(p); }, () => {});
  return row;
}

function errNote() { return h('div', { class: 'note note--danger', role: 'alert', hidden: true }); }
function showErr(el, err) {
  el.textContent = (err && err.message) || '没发出去，再点一次试试。';
  el.hidden = false;
}

// 单选卡片（.fmt-card）
function radioCards(name, options, cur, onPick, groupLabel = '') {
  const wrap = h('div', { class: 'stack', role: 'radiogroup', 'aria-label': groupLabel || null });
  const cards = options.map((o) => {
    // 名字写成人话（不然读屏念的是 value，比如「all」）
    const input = h('input', { type: 'radio', name, value: o.id, checked: o.id === cur, 'aria-label': o.label + (o.badge ? '（' + o.badge + '）' : '') });
    const hint = h('div', { class: 'muted small' }, o.hint || '');
    const card = h('label', { class: ['fmt-card', o.id === cur && 'is-on'] }, input,
      h('span', null, h('b', null, o.label), o.badge ? [' ', h('span', { class: 'g-chip g-chip--ai' }, o.badge)] : null, hint));
    input.addEventListener('change', () => {
      if (!input.checked) return;
      cards.forEach((c) => c.card.classList.toggle('is-on', c.o.id === o.id));
      onPick(o.id);
    });
    return { o, card, hint, input };
  });
  wrap.append(...cards.map((c) => c.card));
  return { el: wrap, cards };
}

// ═════════════ 开始通读 ═════════════
export function openReadDialog(ctx) {
  return new Promise((resolve) => {
    let result = null;
    const body = h('div', { class: 'stack' },
      h('p', { class: 'muted' }, 'AI 会把每一章读一遍，整理出人物、大纲和设定。读过的不会重读，中途可以暂停。'),
      h('div', { class: 'skeleton', style: 'height:64px' }), h('div', { class: 'skeleton', style: 'height:64px' }));
    const err = errNote();
    const cancelBtn = h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '先不读');
    const okBtn = h('button', { class: 'btn zhu', type: 'button', disabled: true }, '开始');
    const m = modal({ title: '开始通读', body, foot: [cancelBtn, okBtn], onClose: () => resolve(result) });

    (async () => {
      let chapters = [];
      let read = 0;
      try {
        const [chs, proj, cards] = await Promise.all([
          store.load(ctx.pid, 'chapters', { quiet: true }),
          store.load(ctx.pid, 'project', { quiet: true }).then(() => store.get('progress')).catch(() => null),
          store.load(ctx.pid, 'cards', { force: true, quiet: true }).catch(() => null),
        ]);
        chapters = ((chs && chs.chapters) || []).filter((c) => !c.hidden);
        read = Math.min(chapters.length, Number(proj && proj.read) || 0);
        if (cards && Array.isArray(cards.missing)) {
          // 以章节卡为准：没读的都在 missing 里
          const miss = new Set(cards.missing);
          read = chapters.filter((c) => !miss.has(c.id)).length;
        }
      } catch (e) {
        body.replaceChildren(h('div', { class: 'note note--danger' }, '章节列表没拉出来：' + (e.message || '关掉再试一次。')));
        return;
      }
      if (!m.el.isConnected) return;
      const total = chapters.length;
      const rest = total - read;
      const first = chapters[0];
      const last = chapters[total - 1];
      const opts = [];
      if (read > 0 && rest > 0) {
        opts.push({ id: 'rest', label: '接着读完剩下的 ' + rest + ' 章', badge: '推荐', explain: '已经读了 ' + read + ' 章，接着往下读。可以关掉这个页面，它自己在后面读。', params: { scope: 'rest' } });
      }
      if (read < FIRST_COUNT && total > FIRST_COUNT) {
        opts.push({ id: 'first', label: '先读前 ' + FIRST_COUNT + ' 章试试', badge: read > 0 ? null : '推荐', explain: read > 0 ? '只把前 ' + FIRST_COUNT + ' 章里没读的补上。' : '先看看整理得对不对。', params: { scope: 'first', count: FIRST_COUNT } });
      }
      // 读过一部分时「全部」和「接着读完」是一回事（读过的会跳过），就不重复列了
      if (!(read > 0 && rest > 0)) {
        opts.push({ id: 'all', label: '全部 ' + total + ' 章', badge: total <= FIRST_COUNT && read === 0 ? '推荐' : null,
          explain: rest === 0 && total > 0 ? '都读过了，这次只会重新整理人物和大纲。' : '可以关掉这个页面，它自己在后面读。',
          params: first && last ? { scope: 'range', from: first.id, to: last.id } : { scope: 'range' } });
      }
      let pick = opts[0] && opts[0].id;
      const rc = radioCards('read-scope', opts.map((o) => ({ ...o, hint: o.explain })), pick, (id) => { pick = id; }, '读哪些章');
      body.replaceChildren(body.firstChild, total ? rc.el : h('div', { class: 'note' }, '这本书还没有能读的章节。'), err, aiRow(), h('p', { class: 'small faint' }, PRIVACY + '。'));
      okBtn.disabled = !total;
      // 每个选项旁边写「大约 N–M 分钟」：估算慢或失败就不写，也不挡确认
      for (const c of rc.cards) {
        estimate({ pid: ctx.pid, type: 'read', ...c.o.params }).then((t) => {
          if (t && c.hint.isConnected) c.hint.textContent = t + '。' + c.o.explain;
        });
      }
      // 正在发的时候再点 / 再按回车不算数（pointer-events 只挡得住鼠标，挡不住键盘和 click()，K3 验收发现会发出两个任务）
      let sending = false;
      okBtn.onclick = async () => {
        const o = opts.find((x) => x.id === pick);
        if (!o || sending) return;
        sending = true;
        okBtn.classList.add('is-busy');
        err.hidden = true;
        try {
          result = await startJob(ctx, 'read', o.params);
          m.close();
        } catch (e) {
          showErr(err, e);
          sending = false;
        } finally { okBtn.classList.remove('is-busy'); }
      };
      requestAnimationFrame(() => { if (m.el.isConnected && !okBtn.disabled) okBtn.focus(); });
    })();
  });
}

// ═════════════ 写剧本 ═════════════
const STATUS = {
  none: { label: '没写', cls: 'g-chip' },
  draft: { label: '初稿', cls: 'g-chip g-chip--ai' },
  edited: { label: '改过', cls: 'g-chip g-chip--warn' },
  final: { label: '定稿', cls: 'g-chip g-chip--ok' },
};

export function openWriteDialog(ctx, { preselect, beforeStart } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const body = h('div', { class: 'stack' }, h('div', { class: 'skeleton', style: 'height:180px' }));
    const err = errNote();
    const cancelBtn = h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '先不写');
    const okBtn = h('button', { class: 'btn zhu', type: 'button', disabled: true }, '开始写');
    const m = modal({ title: '写剧本', body, foot: [cancelBtn, okBtn], onClose: () => resolve(result) });

    (async () => {
      let episodes = [];
      let scripts = [];
      try {
        const [plan, sc] = await Promise.all([
          store.load(ctx.pid, 'plan', { quiet: true }),
          store.load(ctx.pid, 'scripts', { force: true, quiet: true }).catch(() => []),
        ]);
        episodes = (plan && plan.episodes) || [];
        scripts = Array.isArray(sc) ? sc : [];
      } catch (e) {
        body.replaceChildren(h('div', { class: 'note note--danger' }, '分集大纲没拉出来：' + (e.message || '关掉再试一次。')));
        return;
      }
      if (!m.el.isConnected) return;
      if (!episodes.length) {
        body.replaceChildren(h('div', { class: 'note' }, '还没有分集大纲。先去「分集大纲」出一版，再来写剧本。'));
        return;
      }
      const stOf = new Map(scripts.map((s) => [s.episodeId, s.status || 'draft']));
      const rows = episodes.map((ep, i) => ({ ep, no: ep.no || i + 1, status: stOf.get(ep.id) || 'none' }));
      const writtenAny = rows.some((r) => r.status !== 'none');
      const checked = new Set();
      if (Array.isArray(preselect) && preselect.length) {
        for (const id of preselect) { const r = rows.find((x) => x.ep.id === id); if (r && r.status !== 'final') checked.add(id); }
      } else if (!writtenAny) {
        checked.add(rows[0].ep.id);
      } else {
        const next = rows.find((r) => r.status === 'none');
        if (next) checked.add(next.ep.id);
      }

      const boxes = new Map();
      const list = h('div', { class: 'pick-list', role: 'group', 'aria-label': '选要写的集' });
      for (const r of rows) {
        const st = STATUS[r.status] || STATUS.draft;
        const final = r.status === 'final';
        const box = h('input', { type: 'checkbox', checked: checked.has(r.ep.id), disabled: final, 'aria-label': '第 ' + r.no + ' 集' });
        box.addEventListener('change', () => { if (box.checked) checked.add(r.ep.id); else checked.delete(r.ep.id); refresh(); });
        boxes.set(r.ep.id, box);
        list.appendChild(h('label', {
          class: ['pick-list__row', final && 'is-off'],
          title: final ? '定稿的集不能重写，先在剧本页取消定稿' : null,
        }, box,
        h('span', { class: 'pick-list__no' }, '第 ' + r.no + ' 集'),
        h('span', { class: 'grow ellipsis' }, r.ep.title || ''),
        h('span', { class: st.cls }, st.label)));
      }

      const nInput = h('input', { class: 'input input--num input--sm', type: 'number', min: 1, max: rows.length, value: String(Math.min(5, rows.length)), 'aria-label': '前几集' });
      const setChecked = (pred) => {
        checked.clear();
        for (const r of rows) if (r.status !== 'final' && pred(r)) checked.add(r.ep.id);
        for (const [id, b] of boxes) b.checked = checked.has(id);
        refresh();
      };
      const tools = h('div', { class: 'row row--wrap', style: 'gap:6px' },
        h('button', { class: 'btn sm', type: 'button', onClick: () => setChecked((r) => r.status === 'none') }, '全选没写的'),
        h('span', { class: 'row', style: 'gap:4px' },
          h('button', { class: 'btn sm', type: 'button', onClick: () => { const n = Math.max(1, Math.min(rows.length, Math.round(Number(nInput.value) || 1))); setChecked((r) => rows.indexOf(r) < n); } }, '只选前'),
          nInput, h('span', { class: 'small muted' }, '集')),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn ghost sm', type: 'button', onClick: () => setChecked(() => false) }, '全不选'));

      const tip = h('div', { class: 'note note--ai', hidden: true }, '先写一集看看味道，满意了再写后面的。');
      const warn = h('div', { class: 'note note--warn', hidden: true }, '勾了已经写过的集：会先自动存一版旧的，找得回来。');
      const est = h('span', { class: 'small muted' });
      const instrId = 'write-instr-' + Date.now();
      const instr = h('input', { class: 'input', id: instrId, type: 'text', placeholder: '比如：节奏再快一点，开头就出事（可以不填）' });
      instr.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); okBtn.click(); } });
      const fine = h('p', { class: 'small faint' }, '一集一集接着写，每集都带上上一集的结尾。写的时候别的集照常能改。' + PRIVACY + '。');

      body.replaceChildren(tools, list,
        h('div', { class: 'row' }, h('span', { class: 'grow' }, tip, warn), est),
        h('div', { class: 'field' }, h('label', { class: 'field__label', for: instrId }, '这次有什么要求'), instr),
        err, aiRow(), fine);

      const orderIds = () => rows.filter((r) => checked.has(r.ep.id)).map((r) => r.ep.id);
      let estSeq = 0;
      const updateEst = debounce(() => {
        const ids = orderIds();
        const my = ++estSeq;
        if (!ids.length) { est.textContent = ''; return; }
        estimate({ pid: ctx.pid, type: 'write', episodeIds: ids.join(','), count: ids.length }).then((t) => {
          if (my === estSeq) est.textContent = t || '';
        });
      }, 250);
      function refresh() {
        const ids = orderIds();
        okBtn.disabled = !ids.length;
        okBtn.textContent = ids.length ? '写 ' + ids.length + ' 集' : '先勾要写的集';
        tip.hidden = writtenAny || ids.length !== 1;
        warn.hidden = !rows.some((r) => checked.has(r.ep.id) && r.status !== 'none');
        updateEst();
      }
      refresh();

      // 正在发的时候（包括在等 beforeStart）再点 / 再按回车不算数，免得发出两个任务（K3 验收发现）
      let sending = false;
      okBtn.onclick = async () => {
        const ids = orderIds();
        if (!ids.length || sending) return;
        sending = true;
        okBtn.classList.add('is-busy');
        err.hidden = true;
        try {
          if (typeof beforeStart === 'function') await beforeStart(ids);
          const params = { episodeIds: ids };
          const t = instr.value.trim();
          if (t) params.instruction = t;
          result = await startJob(ctx, 'write', params);
          m.close();
        } catch (e) {
          showErr(err, e);
          sending = false;
        } finally { okBtn.classList.remove('is-busy'); }
      };
      // 打开时把第一个勾上的滚到眼前
      requestAnimationFrame(() => {
        const first = orderIds()[0];
        const b = first && boxes.get(first);
        if (b) { b.scrollIntoView({ block: 'nearest' }); b.focus(); }
      });
    })();
  });
}

// ═════════════ 问一句要求 ═════════════
export function askInstruction(ctx, { title = '有什么要求', label, presets = [], placeholder = '', ok = '好', allowEmpty = true, value = '' } = {}) {
  return new Promise((resolve) => {
    let answer = null;
    const id = 'ask-instr-' + Date.now();
    const ta = h('textarea', { class: 'textarea', id, rows: 3, placeholder });
    ta.value = value || '';
    autosize(ta);
    const okBtn = h('button', { class: 'btn zhu', type: 'button', onClick: () => submit() }, ok);
    const sync = () => { okBtn.disabled = !allowEmpty && !ta.value.trim(); };
    ta.addEventListener('input', sync);
    function submit() {
      const v = ta.value.trim();
      if (!allowEmpty && !v) { ta.focus(); return; }
      answer = v;
      m.close();
    }
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
    });
    const chips = presets.length ? h('div', { class: 'ai-presets' }, presets.map((p) => {
      const text = typeof p === 'string' ? p : p.text || p.label;
      const lab = typeof p === 'string' ? p : p.label || p.text;
      return h('button', {
        class: 'g-chip', type: 'button',
        onMouseDown: (e) => e.preventDefault(),    // 点小标签不抢输入框的光标
        onClick: () => {
          const cur = ta.value.trim();
          ta.value = !cur ? text : (cur.includes(text) ? cur : cur.replace(/[，。；,;\s]+$/, '') + '；' + text);
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        },
      }, lab);
    })) : null;
    const body = h('div', { class: 'stack' },
      chips,
      h('div', { class: 'field' }, label ? h('label', { class: 'field__label', for: id }, label) : null, ta,
        h('span', { class: 'field__hint' }, (allowEmpty ? '可以不填。' : '') + '按 Ctrl+Enter 发出去，Esc 取消。')));
    const m = modal({
      title, body,
      foot: [h('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'), okBtn],
      initialFocus: ta,
      onClose: () => resolve(answer),
    });
    sync();
    requestAnimationFrame(() => { ta.setSelectionRange(ta.value.length, ta.value.length); });
  });
}

export default { openReadDialog, openWriteDialog, askInstruction };

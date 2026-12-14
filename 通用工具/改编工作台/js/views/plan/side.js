// plan/side.js · 右栏「这一批怎么分」/「再分一批」的参数（样机 m-plan 右栏）。
// renderSide(el, V, { kind: 'first'|'more', fromNo, toNo, lastReadNo, maxNo, episodeSec, count, requirements })
//   kind first：还没分集时，主按钮「出分集方案」（mode new）
//   kind more ：有了方案以后「再分一批」（mode append），从用到的最后一章之后接着分
// 参数改了记在 V.sideState 里（切走再回来还在）。

import { h, iconNode, autosize, setBusy } from '../../core/dom.js';

const LENS = [{ v: 60, label: '1 分钟' }, { v: 120, label: '2 分钟' }, { v: 180, label: '3 分钟' }];

export function renderSide(el, V, opt) {
  const st = V.sideState;
  if (st.fromNo == null || st.kind !== opt.kind) {
    Object.assign(st, {
      kind: opt.kind, fromNo: opt.fromNo, toNo: opt.toNo,
      sec: opt.episodeSec || 120, customSec: !LENS.some((x) => x.v === (opt.episodeSec || 120)),
      countMode: opt.kind === 'more' ? 'fixed' : (typeof opt.count === 'number' ? 'fixed' : 'auto'),
      count: typeof opt.count === 'number' ? opt.count : 10,
      requirements: opt.requirements || '',
    });
  }
  const uid = 'side-' + Math.random().toString(36).slice(2, 7);

  // 做哪一段
  const fromIn = h('input', { class: 'input input--num input--sm', type: 'number', min: 1, max: opt.maxNo, id: uid + '-from', 'aria-label': '从第几章' });
  const toIn = h('input', { class: 'input input--num input--sm', type: 'number', min: 1, max: opt.maxNo, 'aria-label': '到第几章' });
  fromIn.value = String(st.fromNo ?? '');
  toIn.value = String(st.toNo ?? '');
  const rangeWarn = h('div', { class: 'note note--warn', hidden: true });
  const rangeField = h('div', { class: 'field' },
    h('label', { class: 'field__label', for: uid + '-from' }, '做哪一段'),
    h('div', { class: 'range-row' }, h('span', { class: 'muted' }, '第'), fromIn, h('span', { class: 'muted nowrap' }, '章 到 第'), toIn, h('span', { class: 'muted' }, '章')),
    h('span', { class: 'field__hint' }, opt.lastReadNo ? '已通读到第 ' + opt.lastReadNo + ' 章。' : '还没通读。'),
    rangeWarn);

  // 每集多长
  const secIn = h('input', { class: 'input input--num input--sm', type: 'number', min: 20, max: 1200, step: 10, 'aria-label': '每集多少秒' });
  secIn.value = String(st.sec);
  const secRow = h('div', { class: 'row', hidden: !st.customSec }, secIn, h('span', { class: 'muted small' }, '秒一集'));
  const lenSeg = seg([...LENS.map((x) => ({ id: String(x.v), label: x.label })), { id: 'custom', label: '自己定' }],
    st.customSec ? 'custom' : String(st.sec), (id) => {
      st.customSec = id === 'custom';
      secRow.hidden = !st.customSec;
      if (!st.customSec) st.sec = Number(id); else { st.sec = Math.round(Number(secIn.value) || st.sec); secIn.focus(); }
    }, '每集多长');
  secIn.addEventListener('input', () => { st.sec = Math.round(Number(secIn.value) || 0); });

  // 分几集
  const countIn = h('input', { class: 'input input--num input--sm', type: 'number', min: 1, max: 300, 'aria-label': '分几集' });
  countIn.value = String(st.count);
  const countRow = h('div', { class: 'row', hidden: st.countMode !== 'fixed' }, h('span', { class: 'muted small' }, '分'), countIn, h('span', { class: 'muted small' }, '集'));
  const countSeg = seg([{ id: 'auto', label: 'AI 看着分' }, { id: 'fixed', label: '我来定' }], st.countMode, (id) => {
    st.countMode = id; countRow.hidden = id !== 'fixed';
    if (id === 'fixed') countIn.focus();
  }, '分几集');
  countIn.addEventListener('input', () => { st.count = Math.round(Number(countIn.value) || 0); });

  // 改编要求
  const req = h('textarea', { class: 'textarea', id: uid + '-req', rows: 3, placeholder: '比如：前三集要快；感情线提前；这场戏别删' });
  req.value = st.requirements;
  req.addEventListener('input', () => { st.requirements = req.value; });

  const go = h('button', { class: 'btn btn--ai lg', type: 'button' }, iconNode('spark'), opt.kind === 'first' ? '出分集方案' : '按这些再分一批');
  const err = h('div', { class: 'note note--danger', role: 'alert', hidden: true });

  function check() {
    const f = Math.round(Number(fromIn.value)); const t = Math.round(Number(toIn.value));
    st.fromNo = f; st.toNo = t;
    let msg = ''; let block = false;
    if (!f || !t) { msg = '起止章号要填数字。'; block = true; }
    else if (f > t) { msg = '开始的章号不能比结束的大。'; block = true; }
    else if (f < 1 || t > opt.maxNo) { msg = '章号要在 1 到 ' + opt.maxNo + ' 之间。'; block = true; }
    else if (f > opt.lastReadNo) { msg = '第 ' + f + ' 章往后还没读，先去读完。'; block = true; }
    else if (t > opt.lastReadNo) msg = '第 ' + (opt.lastReadNo + 1) + ' 章往后还没读，先去读完；不然这几章 AI 只能看原文硬分。';
    else if (opt.kind === 'more' && opt.usedToNo && f <= opt.usedToNo) msg = '第 ' + opt.usedToNo + ' 章以前已经分过了，会从第 ' + (opt.usedToNo + 1) + ' 章接着分。';
    rangeWarn.replaceChildren(...[msg, t > opt.lastReadNo && f <= opt.maxNo
      ? h('button', { class: 'btn sm', type: 'button', style: 'margin-left:8px', onClick: () => V.openRead() }, '去接着读') : null].filter(Boolean));
    rangeWarn.hidden = !msg;
    go.disabled = block;
    return !block;
  }
  fromIn.addEventListener('input', check);
  toIn.addEventListener('input', check);

  go.addEventListener('click', async () => {
    if (!check()) return;
    const sec = st.sec;
    if (!(sec >= 20 && sec <= 1200)) { err.textContent = '每集的秒数要在 20 到 1200 之间。'; err.hidden = false; secIn.focus(); return; }
    if (st.countMode === 'fixed' && !(st.count >= 1)) { err.textContent = '分几集要填一个数。'; err.hidden = false; countIn.focus(); return; }
    err.hidden = true;
    setBusy(go, true);
    try {
      await V.startPlan(opt.kind === 'first' ? 'new' : 'append', {
        fromNo: st.fromNo, toNo: Math.min(st.toNo, opt.maxNo), episodeSec: sec,
        count: st.countMode === 'fixed' ? st.count : 'auto', requirements: st.requirements.trim(),
      });
    } catch (e) {
      err.textContent = (e && e.message) || '没发出去，再点一次试试。';
      err.hidden = false;
    } finally { setBusy(go, false); }
  });

  el.replaceChildren(
    rangeField,
    h('div', { class: 'field' }, h('span', { class: 'field__label' }, '每集多长'), lenSeg, secRow),
    h('div', { class: 'field' }, h('span', { class: 'field__label' }, '分几集'), countSeg, countRow),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: uid + '-req' }, '改编要求（可不填）'), req),
    go, err,
    h('div', { class: 'note' }, opt.kind === 'first' ? '先分 10 集看看味道对不对，再接着往下分。' : '新分出来的集接在最后一集后面，前面的不动。'));
  autosize(req);
  check();
}

// 分段按钮（.seg）：方向键能换
function seg(items, cur, onPick, label) {
  const wrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  const btns = items.map((it) => h('button', {
    class: ['seg__item', it.id === cur && 'is-on'], type: 'button', role: 'radio',
    'aria-checked': it.id === cur ? 'true' : 'false', tabindex: it.id === cur ? '0' : '-1',
    onClick: () => pick(it.id, true),
  }, it.label));
  function pick(id, fire) {
    items.forEach((it, i) => {
      const on = it.id === id;
      btns[i].classList.toggle('is-on', on);
      btns[i].setAttribute('aria-checked', on ? 'true' : 'false');
      btns[i].tabIndex = on ? 0 : -1;
    });
    if (fire) onPick(id);
  }
  wrap.addEventListener('keydown', (e) => {
    const i = btns.indexOf(document.activeElement);
    if (i < 0) return;
    const j = e.key === 'ArrowRight' ? Math.min(btns.length - 1, i + 1) : e.key === 'ArrowLeft' ? Math.max(0, i - 1) : -1;
    if (j < 0) return;
    e.preventDefault();
    btns[j].focus();
    pick(items[j].id, true);
  });
  wrap.append(...btns);
  return wrap;
}

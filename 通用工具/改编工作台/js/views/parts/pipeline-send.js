// parts/pipeline-send.js · 「送进流水线」（对接规格 5.1–5.3）：写好的每一集送进流水线某个项目，当一段「初步剧本」。
// 后台两个接口（server/api/pipeline.mjs）：POST /api/projects/:pid/pipeline/plan 只算不写，…/pipeline/send 真送。
//   openPipelineSend(ctx, { title, maxNo, lastNo, onOpen }) → Promise<送好了的回话 | null>（关了才回）：弹窗（页面的 modal，公用/界面.js 那一套）；
//     maxNo 大纲最后一集、lastNo 最后一集写好的（默认范围 1 到它）、onOpen 框摆出来时叫一声
//   serviceTooOld()：本机服务是 35 版以前的（还不会收稿）→ 导出页那个按钮不开弹窗，提示条说 OLD_SERVICE_MSG
//   下面那些不碰页面的小函数（默认选哪个项目、新项目名称、范围、底下那句、能不能送、送好了怎么说、导出页那一行、「全部集」里标什么）
//   单独导出，测试在 通用工具/测试/改编工作台/pipeline.ui.test.mjs。

import { h, iconNode, debounce, fmtWhen, setBusy } from '../../core/dom.js';
import { api, serviceVersion } from '../../core/api.js';
import { store } from '../../core/store.js';
import { modal } from '../../core/ui.js';

export const PIPE_SERVICE_V = 35;   // 本机服务第 35 版起会收稿（POST /api/pf-intake）
export const OLD_SERVICE_MSG = '本机服务是旧版，还不会收剧本。关掉软件再开一次；还是不行，就重启一下电脑。';
export const NEW_PROJECT = ' new';   // 下拉里「＋ 新建项目…」那一项的值（项目名去了头尾空白，不会是它）
export const NEW_LABEL = '＋ 新建项目…';
// 和流水线「新建项目」同一条规矩、同一句话（流水线/流水线.js 的 newProject）
export const NAME_RULE_MSG = '名称不能空着，不能有 \\ / : * ? " < > |，结尾不能是点或空格';

// 清单上的小牌子（类都是 app.css 现成的 g-chip）
export const ACTS = {
  new: { label: '新建', cls: 'g-chip g-chip--ai' },
  update: { label: '更新', cls: 'g-chip g-chip--warn' },
  same: { label: '已是最新', cls: 'g-chip g-chip--ok' },
  keep: { label: '不动', cls: 'g-chip' },
  unwritten: { label: '送不了', cls: 'g-chip g-chip--unverified' },
};
const KINDS = Object.keys(ACTS);

const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

// 盘上的项目里和 name 只差大小写的那个（回盘上的名字），没有回 null
export function findProject(projects, name) {
  const v = String(name || '').trim();
  if (!v) return null;
  return (projects || []).find((p) => p === v) || (projects || []).find((p) => sameName(p, v)) || null;
}

// 默认选哪个：这本书上回送到的（还在的话）→ 和书同名的项目 →「＋ 新建项目…」（名称先填书名）
export function defaultProject({ linked, title, projects }) {
  const hit = (linked && findProject(projects, linked)) || findProject(projects, title);
  return hit ? { pick: hit, newName: '' } : { pick: NEW_PROJECT, newName: String(title || '').trim() };
}

// 新项目名称合不合规矩：合的回 ''
export function nameProblem(name) {
  const v = String(name || '').trim();
  if (!v || /[\\/:*?"<>|\u0000-\u001f]/.test(v) || /[. ]$/.test(v) || /^\.+$/.test(v)) return NAME_RULE_MSG;
  return '';
}

// 这回送到哪：{ project, create } 或 { error }。选了「新建」但填的名字已经有了 → 当成选了那个项目
export function pickTarget({ pick, newName, projects }) {
  if (pick !== NEW_PROJECT) return { project: pick, create: false };
  const error = nameProblem(newName);
  if (error) return { error };
  const hit = findProject(projects, newName);
  return hit ? { project: hit, create: false } : { project: String(newName).trim(), create: true };
}

// 哪几集：和导出页一样，超出大纲的按最后一集算，倒着填的换过来；没填好回 null
export function readRange(fromValue, toValue, maxNo) {
  const a = parseInt(fromValue, 10);
  const b = parseInt(toValue, 10);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 1 || b < 1) return null;
  const top = Math.max(1, Number(maxNo) || 1);
  const x = Math.min(a, top);
  const y = Math.min(b, top);
  return x <= y ? [x, y] : [y, x];
}
// 格子里的数夹回 1 到最后一集（导出页 change 时的做法）
export const clampNo = (v, maxNo) => Math.max(1, Math.min(Math.max(1, Number(maxNo) || 1), v));

// 清单里五种各几行
export function countRows(rows) {
  const c = { new: 0, update: 0, same: 0, keep: 0, unwritten: 0 };
  for (const r of rows || []) if (r && KINDS.includes(r.act)) c[r.act]++;
  return c;
}

// 底下那一句：是 0 的不写
export function summaryText(c) {
  return [
    c.new && `新建 ${c.new} 段`,
    c.update && `更新 ${c.update} 段`,
    c.same && `已是最新 ${c.same} 段`,
    c.keep && `不动 ${c.keep} 段`,
    c.unwritten && `没写 ${c.unwritten} 集`,
  ].filter(Boolean).join(' · ');
}

// 「送过去」能不能点：能点回 ''，不能点回为什么
export function blockReason(c) {
  if (c.new + c.update > 0) return '';
  if (c.keep > 0) return '这几段流水线里都动过了，这回不动它们。要另放一份，项目选「＋ 新建项目…」。';
  if (c.same > 0) return '都送过了，没有变化。';
  return '这几集还没写剧本。';
}

// 送好了怎么说：一行一句
export function resultLines(res, canOpen) {
  const d = (res && res.done) || {};
  const parts = [d.made && `新建 ${d.made} 段`, d.updated && `更新 ${d.updated} 段`].filter(Boolean);
  const lines = [parts.length ? `送好了：${parts.join('，')}。` : '送好了。'];
  const people = Array.isArray(d.people) ? d.people.filter(Boolean) : [];
  if (people.length) lines.push(`人物表里加了：${people.join('、')}。`);
  for (const w of (res && res.warnings) || []) if (w) lines.push(String(w));
  if (!canOpen) lines.push(`在左边菜单点「流水线」，项目换成「${projectOf(res)}」就能看到。`);
  return lines;
}
const projectOf = (res) => (res && ((res.pipeline && res.pipeline.project) || res.project)) || '';

// 壳子能不能直接打开流水线（新版软件才有）
export const canOpenFlow = (w = globalThis.window) => !!(w && w.desk && typeof w.desk.openFlow === 'function');

// 导出页那一行：上次送到「赛博龙王」· 12-14 10:20（· 有 1 集改过，还没再送）；没送过回 ''
export function pipeLine(pipeline, updates = 0, now = new Date()) {
  if (!pipeline || !pipeline.project) return '';
  // 后台记的是本机时间「YYYY-MM-DD HH:mm:ss」（store.now()）；万一是带 Z / 时差的 ISO，先换成本机时间再说（fmtWhen 认字面）
  const at = typeof pipeline.at === 'string' && /(Z|[+-]\d\d:?\d\d)$/.test(pipeline.at) ? new Date(pipeline.at) : pipeline.at;
  const tail = [at ? fmtWhen(at, now) : '', updates > 0 ? `有 ${updates} 集改过，还没再送` : ''].filter(Boolean);
  return `上次送到「${pipeline.project}」` + (tail.length ? '· ' + tail.join(' · ') : '');
}

// 「全部集」里每一集标什么：episodeId → { text, title, cls }。same、或者 keep 而且 mine →「已送」；update →「改过未送」
export function pipeMarks(plan) {
  const out = new Map();
  if (!plan || !plan.project || !Array.isArray(plan.rows)) return out;
  for (const r of plan.rows) {
    if (!r || !r.id) continue;
    const sent = r.act === 'same' || (r.act === 'keep' && r.mine);
    if (!sent && r.act !== 'update') continue;
    out.set(r.id, { text: sent ? '已送' : '改过未送', cls: sent ? 'is-sent' : 'is-changed', title: `已送进流水线「${plan.project}」第${r.seg}段` });
  }
  return out;
}

// 记着的「送到哪」变没变（导出页、「全部集」看它决定要不要再问一次）
export const pipeSig = (project) => (project && project.pipeline ? [project.pipeline.project, project.pipeline.at].join('|') : '');

// 只算不写：不带 project 就照这本书记着的
export const askPlan = (pid, body = {}, client = api) => client.post(`/api/projects/${encodeURIComponent(pid)}/pipeline/plan`, body, { quiet: true });

// 本机服务旧不旧：问得到版本、又比 35 小才算旧（问不到不挡，后台会照实说）
export async function serviceTooOld() {
  const L = window.Base.LINK;
  const v = L.on ? Number(L.v) || 0 : await serviceVersion();
  return v != null && v < PIPE_SERVICE_V;
}

// ═════════════ 弹窗 ═════════════
let seqId = 0;
export async function openPipelineSend(ctx, { title = '', maxNo = 1, lastNo = 1, onOpen } = {}) {
  const books = ctx.store || store;
  const projects = await window.Base.projects();
  const book = books.get('project') || {};
  const def = defaultProject({ linked: book.pipeline && book.pipeline.project, title: title || book.title, projects });
  const id = 'pl-' + (++seqId);
  const client = ctx.api || api;

  return new Promise((resolve) => {
    let result = null;
    let busy = false;
    let closed = false;
    let seq = 0;
    let plan = null;

    // ── 上面：送到哪个项目、哪几集；选了新建多一格名称 ──
    const sel = h('select', { class: 'select', id: id + '-p' },
      projects.map((n) => h('option', { value: n }, n)), h('option', { value: NEW_PROJECT }, NEW_LABEL));
    sel.value = def.pick;
    const nameIn = h('input', { class: 'input', id: id + '-n', type: 'text', spellcheck: 'false', autocomplete: 'off' });
    nameIn.value = def.newName;
    const nameErr = h('div', { class: 'fld-err', role: 'alert' });
    const nameRow = h('div', { class: 'field' }, h('label', { class: 'field__label', for: id + '-n' }, '新项目名称'), nameIn, nameErr);
    const fromIn = h('input', { class: 'input input--num', type: 'number', min: 1, max: maxNo, step: 1, inputmode: 'numeric', 'aria-label': '从第几集' });
    const toIn = h('input', { class: 'input input--num', type: 'number', min: 1, max: maxNo, step: 1, inputmode: 'numeric', 'aria-label': '到第几集' });
    fromIn.value = '1';
    toIn.value = String(clampNo(lastNo, maxNo));
    const form = h('div', { class: 'pl-form' },
      h('div', { class: 'field pl-form__p' }, h('label', { class: 'field__label', for: id + '-p' }, '送到哪个项目'), sel),
      h('div', { class: 'field' }, h('span', { class: 'field__label' }, '哪几集'),
        h('div', { class: 'range-row' }, fromIn, h('span', { class: 'muted' }, '到'), toIn)));

    // ── 中间：清单（集多了自己滚）；没送成时上面一行红字 ──
    const sendErr = h('div', { class: 'note note--danger', role: 'alert', hidden: true });
    const list = h('div', { class: 'pick-list pl-list', role: 'list', 'aria-label': '每一集怎么送' }, h('div', { class: 'skeleton', style: 'height:120px;margin:4px 12px' }));
    const listErr = h('div', { class: 'note note--danger', role: 'alert', hidden: true });

    // ── 底下：一句话 + 为什么不能点 + 两个按钮 ──
    const sumEl = h('div', { class: 'pl-foot__sum' });
    const whyEl = h('div', { class: 'pl-foot__why', role: 'status' });
    const cancelBtn = h('button', { class: 'btn', type: 'button', onClick: () => { if (!busy) m.close(); } }, '取消');
    const sendBtn = h('button', { class: 'btn zhu', type: 'button', disabled: true, onClick: () => send() }, '送过去');
    const foot = [h('div', { class: 'pl-foot' }, sumEl, whyEl), cancelBtn, sendBtn];

    const body = h('div', { class: 'stack' }, form, nameRow, sendErr, list, listErr);
    const m = modal({ title: '送进流水线', body, foot, wide: true, initialFocus: sel, onClose: () => { closed = true; recalc.cancel(); unguard(); resolve(result); } });
    const xBtn = m.el.querySelector('.dlg-x');
    if (onOpen) onOpen();

    // 在送的时候：Esc、点框外面、右上角 × 都不关（公用的对话框在 document 上捉 Esc，这里在 window 上先拦下）
    const onKey = (e) => { if (busy && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); } };
    const onDown = (e) => { if (busy && e.target === m.el.parentElement) e.stopPropagation(); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    function unguard() { window.removeEventListener('keydown', onKey, true); window.removeEventListener('mousedown', onDown, true); }

    const target = () => pickTarget({ pick: sel.value, newName: nameIn.value, projects });
    const range = () => readRange(fromIn.value, toIn.value, maxNo);

    function paintRows(rows) {
      list.replaceChildren(...rows.map((r) => {
        const a = ACTS[r.act] || ACTS.keep;
        return h('div', { class: 'pl-row', role: 'listitem' },
          h('span', { class: 'pl-row__no' }, `第${r.no}集`),
          h('span', { class: 'pl-row__t ellipsis', title: r.title || null }, r.title || ''),
          h('span', { class: 'pl-row__seg' }, h('span', { class: 'faint', 'aria-hidden': 'true' }, '→ '), `第${r.seg}段`),
          h('span', { class: 'pl-row__why ellipsis', title: r.why || null }, r.why || ''),
          h('span', { class: a.cls }, a.label));
      }));
      list.hidden = !rows.length;
    }

    function paintFoot() {
      if (!plan) { sumEl.textContent = ''; whyEl.textContent = ''; sendBtn.disabled = true; return; }
      const c = countRows(plan.rows);
      const why = blockReason(c);
      sumEl.textContent = summaryText(c);
      whyEl.textContent = why;
      sendBtn.disabled = !!why;
    }

    // 项目、范围一变：清单先半透明、「送过去」先不能点，停手 300ms 再算
    function changed() {
      if (busy || closed) return;
      sendErr.hidden = true;
      list.classList.add('is-loading');
      sendBtn.disabled = true;
      recalc();
    }
    const recalc = debounce(async () => {
      if (closed) return;
      const my = ++seq;
      const t = target();
      const r = range();
      nameRow.hidden = sel.value !== NEW_PROJECT;
      nameErr.textContent = t.error || '';
      if (t.error || !r) {
        plan = null;
        list.classList.remove('is-loading');
        list.hidden = true;
        listErr.hidden = true;
        paintFoot();
        if (!r) whyEl.textContent = '填上从第几集到第几集。';
        return;
      }
      list.classList.add('is-loading');
      list.setAttribute('aria-busy', 'true');
      try {
        const res = await askPlan(ctx.pid, { project: t.project, from: r[0], to: r[1] }, client);
        if (closed || my !== seq) return;
        plan = res && Array.isArray(res.rows) ? res : { rows: [] };
        listErr.hidden = true;
        paintRows(plan.rows);
      } catch (err) {
        if (closed || my !== seq) return;
        plan = null;
        list.hidden = true;
        listErr.textContent = (err && err.message) || '没算出来，改一下再试。';
        listErr.hidden = false;
      } finally {
        if (!closed && my === seq) { list.classList.remove('is-loading'); list.removeAttribute('aria-busy'); paintFoot(); }
      }
    }, 300);

    sel.addEventListener('change', () => {
      nameRow.hidden = sel.value !== NEW_PROJECT;
      changed();
    });
    nameIn.addEventListener('input', changed);
    for (const inp of [fromIn, toIn]) {
      inp.addEventListener('input', changed);
      inp.addEventListener('change', () => {
        const v = parseInt(inp.value, 10);
        if (Number.isFinite(v)) inp.value = String(clampNo(v, maxNo));
        changed();
      });
    }
    nameRow.hidden = sel.value !== NEW_PROJECT;

    // 在送的时候别的都不许动
    function lock(on) {
      for (const x of [sel, nameIn, fromIn, toIn, cancelBtn, xBtn]) if (x) x.disabled = on;
      setBusy(sendBtn, on);
    }

    async function send() {
      if (busy || closed || !plan || sendBtn.disabled) return;
      const t = target();
      const r = range();
      if (t.error || !r) return;
      busy = true;
      lock(true);
      sendErr.hidden = true;
      try {
        const res = await client.post(`/api/projects/${encodeURIComponent(ctx.pid)}/pipeline/send`,
          { project: t.project, create: t.create, from: r[0], to: r[1] }, { quiet: true });
        result = res || {};
        // 导出页「上次送到…」、顶栏第 5 步「做过」跟着变
        const cur = books.get('project');
        if (cur && result.pipeline) books.set('project', { ...cur, pipeline: result.pipeline });
        busy = false;
        showDone(result);
      } catch (err) {
        busy = false;
        lock(false);
        sendErr.textContent = (err && err.message) || '这次没送过去，再点一次试试。';
        sendErr.hidden = false;
      }
    }

    // 送好了：框里换成结果；新版软件多一个「去流水线看」
    function showDone(res) {
      const canOpen = canOpenFlow();
      const name = projectOf(res) || target().project;
      m.body.replaceChildren(h('div', { class: 'stack pl-done', role: 'status' },
        resultLines(res, canOpen).map((t, i) => h('p', { class: i ? 'muted' : 'pl-done__head' }, t))));
      const okBtn = h('button', { class: canOpen ? 'btn' : 'btn zhu', type: 'button', onClick: () => m.close() }, '好');
      const kids = [okBtn];
      let first = okBtn;
      if (canOpen) {
        const goBtn = h('button', { class: 'btn zhu', type: 'button', onClick: () => { try { window.desk.openFlow(name); } finally { m.close(); } } }, iconNode('flow'), '去流水线看');
        kids.push(goBtn);
        first = goBtn;
      }
      m.foot.replaceChildren(...kids);
      if (xBtn) xBtn.disabled = false;
      requestAnimationFrame(() => { if (!closed) first.focus(); });
    }

    recalc();
    recalc.flush();
  });
}

// 导出页（规格第 8 节「导出」+ 第 9 节）。
// 左边最上面「送进流水线」（对接规格 5.1：按钮开 parts/pipeline-send.js 的弹窗，底下一行「上次送到…」）；
// 下面：导哪几集、只导定稿的、两种样式、两个选项、「导出 N 集」、上次导出；右边：导出来的样子（参数一变 300ms 后重取）。
import { h, iconNode, debounce, fmtWhen, setBusy } from '../core/dom.js';
import { openPipelineSend, serviceTooOld, OLD_SERVICE_MSG, pipeLine, pipeSig, askPlan } from './parts/pipeline-send.js';

// ───────── 审稿 Word 的预览：后台给排好的块（server/export/review-docx.mjs 的 reviewPreviewBlocks），这里照块画 ─────────
// 12-14（开发规范第 5、31 条）：不收 HTML，颜色只从皮肤来。这张纸哪套皮肤都是白的，字色取 app.css 里纸上的那几样（--doc-*）；
// 字幕、音效的橙、绿用皮肤的 --cheng、--lv 压深一点（四套皮肤在白纸上、浅底上对比度都过 4.5），app.css 以后给了 --doc-sub、--doc-sfx 就用它的。
// Word 文件里的颜色照旧写定（review-docx.mjs 的 C），不跟皮肤变。
export const PREVIEW_INK = {
  main: 'var(--doc-danger)',   // 朱砂压深一点（就是纸上出错提示那个红）：钩子、集号、场次
  ink: 'var(--doc-ink)',
  faint: 'var(--doc-faint)',
  sub: 'var(--doc-sub, color-mix(in srgb, var(--cheng) 55%, var(--night)))',
  sfx: 'var(--doc-sfx, color-mix(in srgb, var(--lv) 55%, var(--night)))',
};
const INK = PREVIEW_INK;
const TAG_BG = [INK.faint, INK.main, INK.sfx];   // 场景标签的底，按出场先后（和 Word 里一样三种），字是纸的白
const css = (o) => Object.entries(o).filter(([, v]) => v != null && v !== false).map(([k, v]) => `${k}:${v}`).join(';');
const tx = (text, o = {}) => h('span', { style: css({ color: o.color, 'font-weight': o.bold ? 700 : null, 'font-size': o.size }) }, text);
const small = (text, color = INK.faint) => tx(text, { color, size: 'var(--fs-12)' });

function lineNode(l) {
  if (l.kind === 'line') {
    return h('div', null, tx(l.who, { color: l.lead ? INK.main : INK.ink, bold: true }),
      l.hint ? tx(l.hint, { color: INK.faint, size: 'var(--fs-14)' }) : null, tx(l.say, { color: INK.ink }));
  }
  const look = { sub: { color: INK.sub, bold: true, size: 'var(--fs-14)' }, sfx: { color: INK.sfx, size: 'var(--fs-14)' }, vo: { color: INK.faint } }[l.kind];
  return h('div', null, tx(l.text, look || { color: INK.ink }));
}

const DRAW = {
  cover: (b) => h('div', { style: 'text-align:center;margin-bottom:24px' },
    h('div', null, tx(b.kicker, { color: INK.main, bold: true, size: 'var(--fs-13)' })),
    h('h1', { style: 'margin:6px 0 4px' }, b.title),
    h('div', null, tx(b.range, { color: INK.ink, bold: true, size: 'var(--fs-18)' })),
    h('div', null, small(b.sub))),
  stats: (b) => h('table', null, h('tbody', null, h('tr', null, b.items.map((s) => h('td', { style: 'background:var(--doc-head);text-align:center' },
    h('div', null, tx(s.n, { color: INK.main, bold: true, size: 'var(--fs-22)' })), h('div', null, small(s.label))))))),
  heading: (b) => h('h2', null, tx('▍', { color: INK.main }), b.text, ' ', small(b.small)),
  list: (b) => h('ol', { style: 'padding-left:2em;margin:0 0 12px' }, b.items.map((d) => h('li', null, d))),
  overview: (b) => h('table', null,
    h('colgroup', null, h('col', { style: 'width:120px' }), h('col', { style: 'width:44px' }), h('col')),
    h('tbody', null, b.rows.flatMap((r) => [
      ['接', INK.main, r.pickup, { color: INK.main }],
      ['讲', INK.faint, r.core, { color: INK.ink }],
      ['钩', INK.main, r.hook, { color: INK.main, bold: true }],
    ].map(([k, kc, t, look], j) => h('tr', null,
      j === 0 ? h('td', { rowspan: 3 }, tx(r.name, { color: INK.main, bold: true }), h('br'), small(r.sec)) : null,
      h('td', { style: 'text-align:center' }, tx(k, { color: kc, bold: true })),
      h('td', null, tx(t, look))))))),
  episode: (b) => h('h2', { style: 'margin-top:36px' }, tx(b.no, { color: INK.main }), '　', b.title),
  info: (b) => h('table', { style: 'background:var(--doc-head)' },
    h('colgroup', null, h('col', { style: 'width:76px' }), h('col')),
    h('tbody', null, b.rows.map((r) => h('tr', null,
      h('td', { style: 'border:0' }, tx(r.k, { color: INK.faint, bold: true, size: 'var(--fs-13)' })),
      h('td', { style: 'border:0' }, tx(r.v, r.tone === 'hook' ? { color: INK.main, bold: true } : { color: r.tone === 'warn' ? INK.sub : INK.ink })))))),
  beats: (b) => h('table', null,
    h('colgroup', null, h('col', { class: 'c-no' }), h('col', { class: 'c-tag' }), h('col')),
    h('tbody', null, b.scenes.flatMap((sc) => [
      h('tr', null, h('td', { colspan: 3, style: 'background:var(--doc-danger-soft)' }, tx(sc.title, { color: INK.main, bold: true }))),
      ...sc.rows.map((r) => h('tr', null,
        h('td', { class: 'c-no', style: 'text-align:center' },
          h('div', { style: css({ color: INK.ink, 'font-weight': 700, 'font-size': 'var(--fs-18)' }) }, String(r.n)),
          r.sec ? h('div', null, small(r.sec)) : null,
          r.marks.map((mk) => h('div', null, tx(mk.text, { color: INK.main, bold: mk.strong, size: 'var(--fs-12)' })))),
        h('td', { class: 'c-tag', style: css({ background: TAG_BG[r.tone] || TAG_BG[0], color: 'var(--doc-paper)', 'vertical-align': 'middle' }) }, r.tag),
        h('td', null, r.lines.map(lineNode), r.src ? h('div', null, small(r.src)) : null))),
    ]))),
  none: (b) => h('p', { style: css({ color: INK.faint }) }, b.text),
  end: (b) => h('p', { style: css({ 'text-align': 'center', color: INK.faint, 'font-size': 'var(--fs-13)', 'margin-top': '12px' }) }, b.text),
  more: (b) => h('p', { style: css({ 'text-align': 'center', color: INK.faint, 'font-size': 'var(--fs-13)', 'margin-top': '24px' }) }, b.text),
};

// 块 → 节点（认不出的块跳过：后台新加了一种、页面还是旧的，也不出错）
export function previewNodes(blocks) {
  return (Array.isArray(blocks) ? blocks : []).map((b) => (b && DRAW[b.t] ? DRAW[b.t](b) : null)).filter(Boolean);
}

const FORMATS = [
  { id: 'review', name: '审稿 Word（好看版）', desc: '前面是封面和每集的接、讲、钩总览，后面每集一张分条表格。给导演、制片审稿用。' },
  { id: 'text', name: '纯文本', desc: '能直接贴进别的软件，也能再导回小说改编。' },
];
const FORMAT_IDS = FORMATS.map((f) => f.id);

const baseName = (p) => String(p || '').split('/').pop();

// 「第 3、5 集写完后分集大纲改过，导出的是写的时候的稿子」（集多了只列前 8 个）
export function staleText(nos) {
  const list = nos.slice(0, 8).join('、') + (nos.length > 8 ? ' 等 ' + nos.length : '');
  return `第 ${list} 集写完后分集大纲改过，导出的是写的时候的稿子`;
}

// 导好以后怎么说（files = 后台回的 [{ name }]，name 是导出文件夹里的相对路径）。
// 不下载、不弹「另存为」：后台已经把文件写进这本书的导出文件夹了，不用再存一遍。
// 几个文件都一样：左栏留这句话和主按钮「打开文件夹」，一直摆着（人改参数或再导一回时收掉）；提示条带「打开文件夹」，停几秒自己走，不挡预览。
// 一个文件只说文件名（不说路径）
export function doneSay(files) {
  const list = files || [];
  if (!list.length) return '导好了，在导出文件夹里。';
  if (list.length === 1) return `导好了：${baseName(list[0].name)}，在导出文件夹里。`;
  return `导好了，共 ${list.length} 个文件，都在导出文件夹里。`;
}

export async function mount(el, ctx) {
  const { pid, api, store, prefs, ui } = ctx;
  let alive = true;
  const unsubs = [];
  let previewSeq = 0;
  let previewAbort = null;
  let busy = false;
  let doneToast = null;   // 上一回导好的提示条（停几秒自己走）：还在的时候再导一回、改参数，先收掉，不叠着
  let doneBlock = null;   // 左栏「导好了」那一块：它在的时候不再摆「上次导出」那一行（同一个文件名不说两遍）

  const state = {
    from: 1, to: 1, onlyFinal: false,
    format: FORMAT_IDS.includes(prefs.get('export.format', 'review')) ? prefs.get('export.format', 'review') : 'review',
    withSec: !!prefs.get('export.withSec', true),
    withSrc: !!prefs.get('export.withSrc', false),
  };
  let eps = [];          // 大纲里的集（按集号）
  let byEp = new Map();  // episodeId → 剧本摘要
  let rangeTouched = false;

  el.replaceChildren(h('div', { class: 'empty', 'aria-busy': 'true' }, h('div', { class: 'skeleton' })));

  async function loadData(force = false) {
    const [plan, scripts] = await Promise.all([
      store.load(pid, 'plan', { force }),
      store.load(pid, 'scripts', { force }),
    ]);
    if (!store.get('project')) await store.load(pid, 'project').catch(() => {});
    eps = (plan?.episodes || []).filter((e) => Number.isFinite(e.no)).slice().sort((a, b) => a.no - b.no);
    // 不在现在大纲里的旧稿（orphan）不算现在的集，也不导出（规格 18.3 第 4 条）
    byEp = new Map((scripts || []).filter((s) => s && !s.orphan).map((s) => [s.episodeId, s]));
  }

  const written = () => eps.filter((e) => byEp.has(e.id));
  const finals = () => written().filter((e) => byEp.get(e.id).status === 'final');
  const lastWrittenNo = () => { const w = written(); return w.length ? w[w.length - 1].no : 1; };
  const maxNo = () => (eps.length ? eps[eps.length - 1].no : 1);

  // ───────── 节点 ─────────
  const fromIn = h('input', { class: 'input input--num', type: 'number', min: 1, step: 1, 'aria-label': '从第几集', inputmode: 'numeric' });
  const toIn = h('input', { class: 'input input--num', type: 'number', min: 1, step: 1, 'aria-label': '到第几集', inputmode: 'numeric' });
  const countHint = h('span', { class: 'field__hint' });
  const staleEl = h('div', { class: 'export-stale', role: 'status', hidden: true });
  const onlyFinalIn = h('input', { type: 'checkbox' });
  const fmtCards = FORMATS.map((f) => {
    const input = h('input', { type: 'radio', name: 'x1-format', value: f.id });
    const card = h('label', { class: 'fmt-card' }, input,
      h('span', null, h('b', null, f.name), h('div', { class: 'muted small' }, f.desc)));
    input.addEventListener('change', () => { if (input.checked) { state.format = f.id; prefs.set('export.format', f.id); changed(); } });
    return { f, input, card };
  });
  const secIn = h('input', { type: 'checkbox' });
  const srcIn = h('input', { type: 'checkbox' });
  const secLabel = h('label', { class: 'check' }, secIn, '带上每条的时长');
  const srcLabel = h('label', { class: 'check' }, srcIn, '带上「出自第几章」');
  const goBtn = h('button', { class: 'btn btn--primary btn--lg', type: 'button' });
  const goHint = h('span', { class: 'field__hint', hidden: true, role: 'status' });
  const resultBox = h('div', { class: 'stack', style: 'gap:var(--sp-2)' });
  const lastBox = h('div');
  const docEl = h('article', { class: 'doc', 'aria-live': 'polite', style: 'transition:opacity .15s' });
  const previewCol = h('section', { class: 'col', 'aria-label': '导出来的样子' }, docEl);

  // 送进流水线：普通按钮（这一页的主按钮还是「导出 N 集」），送过才有底下那一行
  const pipeBtn = h('button', { class: 'btn', type: 'button' }, iconNode('flow'), '送进流水线');
  const pipeState = h('div', { class: 'small muted', role: 'status', hidden: true });
  const pipeBlock = h('section', { class: 'stack pipe-block', 'aria-label': '送进流水线' },
    h('h2', null, '送进流水线'),
    h('p', { class: 'muted small' }, '写好的每一集，送进流水线当一段「初步剧本」，接着在那边提炼分镜、出资产、出片。'),
    h('div', null, pipeBtn),
    pipeState);

  const left = h('aside', { class: 'col col--left' }, h('div', { class: 'col__scroll stack', style: 'padding:20px' },
    pipeBlock,
    h('h2', null, '导出'),
    h('div', { class: 'field' },
      h('span', { class: 'field__label' }, '导哪几集'),
      h('div', { class: 'range-row' },
        h('span', { class: 'muted' }, '第'), fromIn, h('span', { class: 'muted' }, '集 到 第'), toIn, h('span', { class: 'muted' }, '集')),
      countHint,
      staleEl,
      h('label', { class: 'check' }, onlyFinalIn, '只导定稿的')),
    h('div', { class: 'field', role: 'radiogroup', 'aria-label': '什么样式' },
      h('span', { class: 'field__label' }, '什么样式'),
      fmtCards.map((c) => c.card)),
    h('div', { class: 'stack', style: 'gap:var(--sp-2)' }, secLabel, srcLabel),
    h('div', { class: 'stack', style: 'gap:6px' }, goBtn, goHint),
    resultBox,
    lastBox));

  // ───────── 读输入 ─────────
  function readRange() {
    const a = parseInt(fromIn.value, 10);
    const b = parseInt(toIn.value, 10);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < 1 || b < 1) return null;
    // 超出大纲的集号按最后一集算
    const top = maxNo();
    const x = Math.min(a, top);
    const y = Math.min(b, top);
    return x <= y ? [x, y] : [y, x];
  }

  function pickCount() {
    const r = readRange();
    if (!r) return { n: 0, reason: '填上从第几集到第几集。', eps: [] };
    const inRange = written().filter((e) => e.no >= r[0] && e.no <= r[1]);
    const ok = state.onlyFinal ? inRange.filter((e) => byEp.get(e.id).status === 'final') : inRange;
    if (ok.length) return { n: ok.length, range: r, eps: ok };
    const words = r[0] === r[1] ? `第 ${r[0]} 集` : `第 ${r[0]}–${r[1]} 集`;
    if (state.onlyFinal && inRange.length) return { n: 0, range: r, reason: `${words}里还没有定稿的。取消「只导定稿的」就能导。` };
    return { n: 0, range: r, reason: `${words}还没写剧本。换个范围，或者先去把这几集写出来。` };
  }

  // ───────── 画左栏 ─────────
  function renderLeft() {
    const w = written().length;
    const f = finals().length;
    countHint.textContent = `写了 ${w} 集，其中 ${f} 集定稿`;
    fromIn.max = String(maxNo());
    toIn.max = String(maxNo());
    onlyFinalIn.checked = state.onlyFinal;
    for (const c of fmtCards) {
      c.input.checked = state.format === c.f.id;
      c.card.classList.toggle('is-on', c.input.checked);
    }
    secIn.checked = state.withSec;
    srcIn.checked = state.withSrc;
    const { n, reason } = pickCount();
    goBtn.replaceChildren(iconNode('download'), n ? `导出 ${n} 集` : '导出');
    goBtn.disabled = !n || busy;
    goHint.hidden = !!n;
    goHint.textContent = n ? '' : (reason || '');
    renderStale();
  }

  // 要导的集里，写完后分集大纲又改过的：一行提醒 + 「去看看」（规格 18.4 第 2 条）。
  // 判断用剧本列表里的 stale，和剧本页左边「大纲改过」是同一个。
  function renderStale() {
    const { eps: picked = [] } = pickCount();
    const stale = picked.filter((e) => byEp.get(e.id) && byEp.get(e.id).stale);
    if (!stale.length) { staleEl.hidden = true; staleEl.replaceChildren(); return; }
    const go = h('a', { class: 'link nowrap', href: `#/p/${encodeURIComponent(pid)}/script/${encodeURIComponent(stale[0].id)}` }, '去看看');
    staleEl.replaceChildren(staleText(stale.map((e) => e.no)), go);
    staleEl.hidden = false;
  }

  // 「上次导出」那一行：平时摆着；刚导好、左栏有「导好了」那一块时藏起来，那块收掉了再露出来
  function renderLast() {
    lastBox.hidden = !!doneBlock;
    const p = store.get('project');
    const le = p && p.lastExport;
    if (!le || !Array.isArray(le.files) || !le.files.length) { lastBox.replaceChildren(); return; }
    const what = baseName(le.files[0]) + (le.files.length > 1 ? ` 等 ${le.files.length} 个文件` : '');
    const link = h('a', { href: '#', role: 'button' }, '打开文件夹');
    link.addEventListener('click', (e) => { e.preventDefault(); openFolder(); });
    lastBox.replaceChildren(h('div', { class: 'note' },
      '上次导出：', h('span', { style: 'word-break:break-all' }, what),
      le.at ? h('span', { class: 'faint' }, ' · ' + fmtWhen(le.at)) : null,
      ' · ', link));
  }

  // ───────── 送进流水线 ─────────
  // 底下那一行：送过才有；有「改过没再送」的集（只算不写问一次，不带项目 = 这本书上回送到的）接半句。问不成就不说那半句
  let pipeUpdates = 0;
  let pipeAsked = '';
  let pipeSeq = 0;
  function renderPipe({ recount = false } = {}) {
    const p = store.get('project');
    const sig = pipeSig(p);
    pipeState.textContent = pipeLine(p && p.pipeline, pipeUpdates);
    pipeState.hidden = !pipeState.textContent;
    if (!sig) { pipeUpdates = 0; pipeAsked = ''; return; }
    if (sig === pipeAsked && !recount) return;
    pipeAsked = sig;
    const my = ++pipeSeq;
    askPlan(pid, {}, api).then((res) => {
      if (!alive || my !== pipeSeq) return;
      pipeUpdates = ((res && res.rows) || []).filter((r) => r && r.act === 'update').length;
      pipeState.textContent = pipeLine(store.get('project') && store.get('project').pipeline, pipeUpdates);
      pipeState.hidden = !pipeState.textContent;
    }, () => {});
  }

  // 本机服务是旧的：不开弹窗，提示条说清；别的照弹窗走
  let pipeOpening = false;
  async function openPipe() {
    if (pipeOpening) return;
    pipeOpening = true;
    setBusy(pipeBtn, true);
    try {
      if (await serviceTooOld()) { ui.toast(OLD_SERVICE_MSG, { type: 'error' }); return; }
      const p = store.get('project');
      await openPipelineSend(ctx, { title: p && p.title, maxNo: maxNo(), lastNo: lastWrittenNo(), onOpen: () => setBusy(pipeBtn, false) });
    } catch (err) {
      ui.toast((err && err.message) || '没打开，再点一次试试。', { type: 'error' });
    } finally {
      pipeOpening = false;
      setBusy(pipeBtn, false);
    }
  }

  // ───────── 预览 ─────────
  const loadPreview = debounce(async () => {
    const seq = ++previewSeq;
    if (previewAbort) previewAbort.abort();
    previewAbort = new AbortController();
    const r = readRange();
    docEl.style.opacity = '.5';
    try {
      const res = await api.post(`/api/projects/${encodeURIComponent(pid)}/export/preview`, {
        format: state.format, from: r ? r[0] : undefined, to: r ? r[1] : undefined,
        onlyFinal: state.onlyFinal, withSec: state.withSec, withSrc: state.withSrc,
      }, { quiet: true, signal: previewAbort.signal });
      if (!alive || seq !== previewSeq) return;
      showPreview(res);
    } catch (err) {
      if (!alive || seq !== previewSeq || err.code === 'aborted') return;
      docEl.className = 'doc';
      docEl.replaceChildren(h('div', { class: 'note note--danger' }, '预览没出来：' + err.message + ' 改一下参数会再试一次。'));
    } finally {
      if (alive && seq === previewSeq) docEl.style.opacity = '';
    }
  }, 300);

  function showPreview(res) {
    if (res.empty) {
      docEl.className = 'doc';
      docEl.replaceChildren(h('div', { class: 'empty', style: 'padding:40px 0' },
        h('div', { class: 'empty__title' }, '这里还没有能导的集'),
        h('div', { class: 'empty__text' }, res.message || '')));
      return;
    }
    if (state.format === 'review') {
      docEl.className = 'doc';
      docEl.replaceChildren(...previewNodes(res.blocks));
    } else {
      docEl.className = 'doc doc--text';
      const more = res.count > 2 ? `\n……预览只显示前 2 集，导出的文件里是全部 ${res.count} 集。\n` : '';
      docEl.textContent = (res.text || '') + more;
    }
  }

  function changed() {
    // 参数变了，上一次导出的「导好了」和跳过提醒就不作数了：左栏那块、提示条一起收掉，露出「上次导出」那一行
    if (!busy) {
      resultBox.replaceChildren();
      if (doneToast) { doneToast.close(); doneToast = null; }
      doneBlock = null;
      renderLast();
    }
    renderLeft();
    loadPreview();
  }

  // ───────── 导出 ─────────
  async function doExport() {
    const { n, range } = pickCount();
    if (!n || busy) return;
    busy = true;
    goBtn.classList.add('is-busy');
    goBtn.disabled = true;
    resultBox.replaceChildren();
    if (doneToast) { doneToast.close(); doneToast = null; }
    doneBlock = null;
    renderLast();
    try {
      const res = await api.post(`/api/projects/${encodeURIComponent(pid)}/export`, {
        format: state.format, from: range[0], to: range[1], onlyFinal: state.onlyFinal,
        withSec: state.withSec, withSrc: state.withSrc,
      }, { quiet: true });
      if (!alive) return;
      // 文件后台已经写进导出文件夹：不下载。左栏那句话一直摆着（主按钮「打开文件夹」）；提示条照带按钮的停几秒，不一直挡着右边的预览
      const said = doneSay(res.files);
      doneToast = ui.toast(said, { actions: [{ label: '打开文件夹', fn: openFolder }] });
      const blocks = [h('div', { class: 'note', role: 'status' }, h('div', { style: 'word-break:break-all' }, said),
        h('button', { class: 'btn btn--primary', type: 'button', style: 'margin-top:8px', onClick: openFolder }, '打开文件夹'))];
      const lines = [];
      if (res.skipped && res.skipped.length) {
        lines.push('跳过了：' + res.skipped.map((s) => `第 ${s.no} 集（${s.reason}）`).join('、'));
      }
      for (const w of res.warnings || []) lines.push(w);
      if (lines.length) {
        blocks.push(h('div', { class: 'note note--warn', role: 'status' },
          lines.map((t, i) => h('div', { style: i ? 'margin-top:4px' : null }, t))));
      }
      resultBox.replaceChildren(...blocks);
      doneBlock = blocks[0];
      // 顶栏第 5 步变成「做过」、上次导出跟着变（后台没记上时回的是旧的那份）
      const p = store.get('project');
      if (p) store.set('project', { ...p, lastExport: res.lastExport });
      renderLast();
      ctx.refresh && ctx.refresh();
    } catch (err) {
      if (!alive) return;
      ui.toast(err.message || '这次没导出来，再试一次。', { type: 'error' });
      resultBox.replaceChildren(h('div', { class: 'note note--danger', role: 'alert' }, err.message || '这次没导出来，再试一次。'));
    } finally {
      busy = false;
      if (alive) { goBtn.classList.remove('is-busy'); renderLeft(); }
    }
  }

  // 导出的文件全不在了：后台回 404，照它说的弹出来；少了几个：照样打开，补一句
  async function openFolder() {
    try {
      const r = await api.post('/api/open-folder', { pid }, { quiet: true });
      const missing = r && Array.isArray(r.missing) ? r.missing : [];
      if (missing.length) ui.toast(`上次导出的文件少了 ${missing.length} 个（可能被删了或挪走了）。再点一次「导出」就齐了。`);
    } catch (err) {
      ui.toast(err.message || '没能打开文件夹。', { type: 'error' });
    }
  }

  // ───────── 整页 ─────────
  function renderPage() {
    if (!written().length) {
      el.replaceChildren(h('div', { class: 'view' }, h('div', { class: 'empty', style: 'flex:1' },
        iconNode('download', 'ic--lg'),
        h('div', { class: 'empty__title' }, '还没有能导出的剧本'),
        h('div', { class: 'empty__text' }, '先去「分集剧本」写出至少一集，写好了回来，这里就能导出审稿用的 Word 和纯文本。'),
        h('button', { class: 'btn btn--primary', type: 'button', onClick: () => ctx.navigate(`#/p/${pid}/script`) }, '去写剧本'))));
      return false;
    }
    if (!rangeTouched) {
      fromIn.value = '1';
      toIn.value = String(lastWrittenNo());
    }
    el.replaceChildren(h('div', { class: 'cols cols--2 cols--export' }, left, previewCol));   // 左栏多宽在 app.css（窄了改成上下排）
    renderLeft();
    renderLast();
    renderPipe();
    loadPreview();
    return true;
  }

  // ───────── 事件 ─────────
  const onRange = () => { rangeTouched = true; changed(); };
  fromIn.addEventListener('input', onRange);
  toIn.addEventListener('input', onRange);
  for (const inp of [fromIn, toIn]) {
    inp.addEventListener('change', () => {
      const v = parseInt(inp.value, 10);
      if (Number.isFinite(v)) inp.value = String(Math.max(1, Math.min(maxNo(), v)));
      changed();
    });
  }
  onlyFinalIn.addEventListener('change', () => { state.onlyFinal = onlyFinalIn.checked; changed(); });
  secIn.addEventListener('change', () => { state.withSec = secIn.checked; prefs.set('export.withSec', state.withSec); changed(); });
  srcIn.addEventListener('change', () => { state.withSrc = srcIn.checked; prefs.set('export.withSrc', state.withSrc); changed(); });
  goBtn.addEventListener('click', doExport);
  pipeBtn.addEventListener('click', openPipe);

  // 剧本或大纲在别处变了：重新拉，重新算
  const reload = debounce(async () => {
    try { await loadData(true); } catch { return; }
    if (!alive) return;
    const hadPage = !!el.querySelector('.cols');
    if (!hadPage || !written().length) renderPage();
    else { renderLeft(); loadPreview(); }
    renderPipe({ recount: true });   // 剧本改了：「有几集改过，还没再送」重数
  }, 400);
  unsubs.push(store.sub('scripts', (v, info) => { if (info.stale) reload(); }));
  unsubs.push(store.sub('plan', (v, info) => { if (info.stale) reload(); }));
  unsubs.push(store.sub('project', (v, info) => { if (!info.stale) { renderLast(); renderPipe(); } }));

  let loaded = false;
  try {
    await loadData();
    loaded = true;
  } catch (err) {
    if (alive) el.replaceChildren(h('div', { class: 'view' }, h('div', { class: 'empty', style: 'flex:1' },
      h('div', { class: 'empty__title' }, '导出页没打开'),
      h('div', { class: 'empty__text' }, (err && err.message ? err.message + ' ' : '') + '刷新一下再试。'),
      h('button', { class: 'btn', type: 'button', onClick: () => location.reload() }, '刷新'))));
  }
  if (alive && loaded) renderPage();

  return {
    unmount() {
      alive = false;
      loadPreview.cancel();
      reload.cancel();
      if (previewAbort) previewAbort.abort();
      for (const u of unsubs) u();
    },
  };
}

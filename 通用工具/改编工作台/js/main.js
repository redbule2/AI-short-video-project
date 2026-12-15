// main.js · 外壳：顶栏、hash 路由、视图动态加载、五步状态、任务小条、快捷键表、全局拖放导入、后台没开好时的等候页。
// 颜色跟桌面软件的皮肤走（公用/皮肤.css，在软件的「设置」里换），这一页不另管深浅。
//
// 路由：#/ 书架；#/p/:pid/source[/:cid]；#/p/:pid/bible[/:tab]；#/p/:pid/plan；#/p/:pid/script[/:eid]；#/p/:pid/export
// 视图：export async function mount(el, ctx) → { unmount(), update?(params) }
//   ctx = { pid, params, navigate(hash), api, bus, store, ui, prefs, settings, project, refresh() }
//   同一个项目同一页、只换了参数（比如换一章）时：视图有 update(params) 就调它，没有就整页重新 mount。

import { h, $, iconNode, isEditable, debounce, setBusy } from './core/dom.js';
import { api, notUp, whyDown, serviceVersion, OLD_SERVICE_TIP } from './core/api.js';
import { watchRound } from './core/ai.js';
import { bus } from './core/events.js';
import { store, prefs } from './core/store.js';
import { ui, toast, modal, hasModal, closeAll, clearActionToasts } from './core/ui.js';

const STEPS = [
  { page: 'source', label: '原著' },
  { page: 'bible', label: '故事档案' },
  { page: 'plan', label: '分集大纲' },
  { page: 'script', label: '分集剧本' },
  { page: 'export', label: '导出' },
];
const PAGES = STEPS.map((s) => s.page);
const PARAM_NAME = { source: 'cid', bible: 'tab', script: 'eid' };

const viewEl = $('#view');
const els = {
  brand: $('#brand'), brandText: $('#brandText'), crumb: $('#crumb'), crumbTitle: $('#crumbTitle'),
  spacer: $('#topSpacer'), steps: $('#steps'), jobpill: $('#jobpill'), jobpillText: $('#jobpillText'),
  help: $('#helpBtn'), settings: $('#settingsBtn'),
};
els.help.appendChild(iconNode('help'));
els.settings.appendChild(iconNode('settings'));

// ───────── 路由 ─────────
export function parseHash(hash) {
  const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  if (!parts.length) return { page: 'shelf', pid: null, params: {} };
  if (parts[0] === 'p' && parts[1]) {
    const page = parts[2] || 'source';
    const params = {};
    if (PARAM_NAME[page] && parts[3]) params[PARAM_NAME[page]] = parts[3];
    return { page, pid: parts[1], params };
  }
  return { page: 'unknown', pid: null, params: {} };
}

export function navigate(hash) {
  if (!hash.startsWith('#')) hash = '#' + hash;
  if (location.hash === hash) route();
  else location.hash = hash;
}

let current = { page: null, pid: null, key: null, instance: null, seq: 0 };

async function route() {
  if (waiting) return;   // 后台还没开好（见最下面「开页」）：先不开页面
  const r = parseHash(location.hash);
  const seq = ++current.seq;
  closeAll();

  // 同页只换参数 → update
  if (current.instance && current.page === r.page && current.pid === r.pid && typeof current.instance.update === 'function') {
    try { current.instance.update(r.params); } catch (err) { console.error(err); }
    current.params = r.params;
    if (current.ctx) current.ctx.params = r.params;
    if (r.pid) prefs.set('last:' + r.pid, location.hash);
    renderSteps();
    return;
  }

  await unmountCurrent();
  if (seq !== current.seq) return;

  // 进出项目
  if (r.pid !== current.pid) {
    if (r.pid) await enterProject(r.pid);
    else leaveProject();
    if (seq !== current.seq) return;
    if (r.pid && !store.get('project')) return; // 进项目失败（已经跳回书架）
  }
  current.page = r.page;
  current.pid = r.pid;
  current.params = r.params;
  if (r.pid) {
    if (!PAGES.includes(r.page)) { showEmpty('没有这一页', '地址不对。点下面回到这个项目的原著页。', () => navigate('#/p/' + r.pid + '/source'), '回原著'); renderShell(); return; }
    prefs.set('last:' + r.pid, location.hash);
  }
  renderShell();
  if (r.page === 'unknown') { showEmpty('没有这一页', '地址不对，回书架看看。', () => navigate('#/'), '回书架'); return; }
  await mountView(r, seq);
}

async function unmountCurrent() {
  const inst = current.instance;
  // 换页时收掉带「撤销」这类动作按钮的提示条（规格 17.8 第 7 条）：旧页面卸载以后再点，改的是已经不在的那份
  if (inst) clearActionToasts();
  current.instance = null;
  current.ctx = null;
  if (inst && typeof inst.unmount === 'function') {
    try { await inst.unmount(); } catch (err) { console.error('视图卸载出错', err); }
  }
}

async function mountView(r, seq) {
  const file = r.page === 'shelf' ? './views/shelf.js' : './views/' + r.page + '.js';
  viewEl.replaceChildren(h('div', { class: 'empty', 'aria-busy': 'true' }, h('div', { class: 'skeleton' })));
  let mod;
  try {
    mod = await import(file);
  } catch (err) {
    console.error('视图加载失败', file, err);
    if (seq !== current.seq) return;
    const toSource = r.pid && r.page !== 'source';
    showEmpty('这一页还没做好', '这一步的界面还在做。可以先去别的步骤看看。', () => navigate(toSource ? '#/p/' + r.pid + '/source' : '#/'), toSource ? '回原著' : '回书架');
    return;
  }
  if (seq !== current.seq) return;
  const host = h('div', { class: 'view-host', style: 'height:100%' });
  viewEl.replaceChildren(host);
  try {
    if (typeof mod.mount !== 'function') throw new Error('视图没有导出 mount');
    const ctx = makeCtx(r);
    current.ctx = ctx;
    const inst = await mod.mount(host, ctx);
    if (seq !== current.seq) { if (inst && inst.unmount) inst.unmount(); return; }
    current.instance = inst || null;
  } catch (err) {
    console.error('视图出错', file, err);
    if (seq !== current.seq) return;
    showEmpty('这一页出了点问题', '刷新一下再试；还不行就先去别的步骤。', () => location.reload(), '刷新');
  }
  if (document.activeElement === document.body) viewEl.focus({ preventScroll: true });
}

function showEmpty(title, text, fn, btnLabel) {
  viewEl.replaceChildren(h('div', { class: 'view' }, h('div', { class: 'empty', style: 'flex:1' },
    h('div', { class: 'empty__title' }, title),
    h('div', { class: 'empty__text' }, text),
    fn ? h('button', { class: 'btn', type: 'button', onClick: fn }, btnLabel || '回去') : null)));
}

function makeCtx(r) {
  return {
    pid: r.pid,
    params: r.params,
    navigate,
    api, bus, store, ui, prefs,
    settings: store.get('settings') || {},
    project: r.pid ? store.get('project') : null,
    health: store.get('health') || null,
    refresh: () => refreshProject(),
    openJobs: () => openJobsDrawer(),
    openSettings: () => openSettingsDialog(),
  };
}

// ───────── 项目进出 ─────────
let unsubs = [];

async function enterProject(pid) {
  leaveProject();
  store.reset(pid);
  bus.connect(pid);
  try {
    await store.load(pid, 'project', { quiet: true });
  } catch (err) {
    bus.disconnect();
    store.reset(null);
    current.pid = null;
    if (err.status === 404) toast('找不到这个项目，可能已经放进回收站了。', { type: 'error' });
    else toast(err.message, { type: 'error' });
    navigate('#/');
    return;
  }
  store.load(pid, 'jobs', { quiet: true }).catch(() => {});
  const refreshSoon = debounce(() => refreshProject(), 400);
  unsubs.push(
    store.sub('project', (p, info) => { if (info.stale) refreshSoon(); else renderShell(); }),
    store.sub('progress', (v, info) => { if (info.stale) refreshSoon(); else renderSteps(); }),
    bus.on('reconnected', () => { store.load(pid, 'jobs', { force: true, quiet: true }).catch(() => {}); }),
  );
}

function leaveProject() {
  for (const u of unsubs) u();
  unsubs = [];
  if (bus.pid) bus.disconnect();
  if (store.pid) store.reset(null);
  current.pid = null;
}

function refreshProject() {
  const pid = current.pid;
  if (!pid) return Promise.resolve();
  return store.load(pid, 'project', { force: true, quiet: true }).catch(() => {});
}

// ───────── 顶栏 ─────────
function renderShell() {
  const inProject = !!current.pid;
  const project = inProject ? store.get('project') : null;
  els.brandText.hidden = inProject;
  els.crumb.hidden = !inProject;
  els.steps.hidden = !inProject;
  els.spacer.hidden = inProject;
  if (project) {
    els.crumbTitle.textContent = project.title || '';
    els.crumbTitle.title = project.title || '';
    document.title = (project.title || '') + ' · 小说改编';
  } else {
    document.title = '小说改编';
  }
  renderSteps();
  renderJobpill();
}

// 五步状态：有数据 = is-done；当前 = is-on；前一步没数据 = is-off（点不了）
export function stepStates(progress, project, page) {
  const p = progress || {};
  const done = [
    true,                                                   // 原著：导入就算
    (p.read || 0) >= 1,                                     // 档案：读过 ≥1 章
    (p.episodes || 0) >= 1,                                 // 分集：有 ≥1 集
    (p.written || 0) >= 1,                                  // 剧本：写了 ≥1 集
    !!(project && (project.lastExport || project.pipeline)) || (p.step || 0) >= 5, // 导出：导出过，或者送过流水线
  ];
  return STEPS.map((s, i) => {
    if (s.page === page) return 'is-on';
    if (i > 0 && !done[i - 1]) return 'is-off';
    return done[i] ? 'is-done' : '';
  });
}

function renderSteps() {
  if (!current.pid) { els.steps.replaceChildren(); return; }
  const states = stepStates(store.get('progress'), store.get('project'), current.page);
  const kids = [];
  STEPS.forEach((s, i) => {
    const st = states[i];
    const no = st === 'is-done' ? iconNode('check') : String(i + 1);
    const btn = h('button', {
      class: ['step', st], type: 'button', disabled: st === 'is-off',
      'aria-current': st === 'is-on' ? 'step' : null,
      title: st === 'is-off' ? '先把上一步做完' : s.label,
      onClick: () => navigate('#/p/' + current.pid + '/' + s.page),
    }, h('span', { class: 'step__no', 'aria-hidden': 'true' }, no), h('span', { class: 'step__label' }, s.label),
    st === 'is-done' ? h('span', { class: 'sr-only' }, '（做过了）') : null);
    kids.push(btn);
    if (i < STEPS.length - 1) kids.push(h('span', { class: 'step__sep', 'aria-hidden': 'true' }));
  });
  els.steps.replaceChildren(...kids);
}

// ───────── 任务小条 ─────────
const seenErrors = new Set();   // 这次打开以后出错的任务（打开抽屉看过就清掉）
const JOB_ORDER = { running: 0, queued: 1, paused: 2 };

export function pickJobForPill(jobs) {
  const list = (jobs || []).filter((j) => j && j.state in JOB_ORDER);
  if (!list.length) return null;
  list.sort((a, b) => (JOB_ORDER[a.state] - JOB_ORDER[b.state]) || String(b.startedAt || b.createdAt || '').localeCompare(String(a.startedAt || a.createdAt || '')));
  return list[0];
}

export function jobPillText(job) {
  if (!job) return 'AI 空闲';
  const pr = job.progress || {};
  if (job.state === 'running') {
    if (pr.note) return pr.note;
    if (pr.total) return (job.title || 'AI 在忙') + ' · ' + (pr.done || 0) + ' / ' + pr.total;
    return job.title || 'AI 在忙';
  }
  if (job.state === 'queued') return '排队中：' + (job.title || '');
  if (job.state === 'paused') return '暂停着：' + (job.title || '');
  return 'AI 空闲';
}

function renderJobpill() {
  let text = 'AI 空闲';
  let cls = 'is-idle';
  if (current.pid) {
    const jobs = store.get('jobs') || [];
    const job = pickJobForPill(jobs);
    const errs = jobs.filter((j) => j.state === 'error' && seenErrors.has(j.id));
    if (job) { text = jobPillText(job); cls = job.state === 'paused' ? 'is-idle' : ''; }
    else if (errs.length) { text = '有任务没做完，点开看看'; cls = 'is-error'; }
  } else {
    // 书架上：看各项目有没有在忙的（书架拉列表时放进 store 'projects'）
    const busy = (store.get('projects') || []).find((p) => p.busy);
    if (busy) { text = busy.busy; cls = ''; }
  }
  els.jobpill.className = 'jobpill' + (cls ? ' ' + cls : '');
  els.jobpillText.textContent = text;
  els.jobpill.title = text === 'AI 空闲' ? 'AI 空闲，点开看做过的任务' : text + '（点开看全部任务）';
  els.jobpill.setAttribute('aria-label', 'AI 任务：' + text);
}

// 给我提示词、豆包工作的那一轮：话备好了弹出来（core/ai.js，每一轮只弹一回）
store.sub('jobs', (list) => { for (const j of list || []) watchRound(j); renderJobpill(); });
store.sub('projects', () => { if (!current.pid) renderJobpill(); });
bus.on('job', (job) => {
  watchRound(job);
  if (job && job.state === 'error') { seenErrors.add(job.id); renderJobpill(); }
});

async function openJobsDrawer() {
  seenErrors.clear();
  renderJobpill();
  try {
    const mod = await import('./views/jobs.js');
    mod.openJobs(makeCtx({ pid: current.pid, params: current.params || {} }), { anchor: els.jobpill });
  } catch (err) {
    console.error(err);
    toast('任务列表打不开，刷新一下再试。', { type: 'error' });
  }
}

async function openSettingsDialog() {
  try {
    const mod = await import('./views/settings.js');
    mod.openSettings(makeCtx({ pid: current.pid, params: current.params || {} }));
  } catch (err) {
    console.error(err);
    toast('设置打不开，刷新一下再试。', { type: 'error' });
  }
}

// ───────── 快捷键表（规格第 8 节「分集剧本」的键盘说明） ─────────
const KEYS = [
  { title: '所有打字框里（剧本、大纲、故事档案）', rows: [
    [['Esc'], '写完，收起打字框，字留着'],
    [['Ctrl', 'Z'], '反悔刚打的字'],
    [['Ctrl', 'S'], '立刻保存（停手也会自己存）'],
  ] },
  { title: '写剧本时（在打字框里）', rows: [
    [['Ctrl', 'Enter'], '在下面加一条并进去'],
    [['Ctrl', 'Shift', 'Enter'], '在这一场后面加一场'],
    [['Tab'], '在行首起台词（插入「名字：」），再按换下一个人'],
    [['Shift', 'Tab'], '换回上一个人'],
    [['Alt', '↑'], '这一条上移'],
    [['Alt', '↓'], '这一条下移'],
    [['↑'], '光标在这一条最开头时：进上一条末尾'],
    [['↓'], '光标在这一条末尾时：进下一条开头'],
    [['Backspace'], '空条里按：删掉它，回到上一条'],
    [['Ctrl', 'K'], '让 AI 改（有选中就只改选中的）'],
  ] },
  { title: '不在打字框里', rows: [
    [['Ctrl', 'Z'], '撤销（加、删、移、拆、并、照改、改标题这类改动）'],
    [['Ctrl', 'Y'], '重做（Ctrl+Shift+Z 也行）'],
    [['Tab'], '走到这一条上的小按钮，再往下是下一条（换条用 ↑↓ 更快）'],
    [['Enter'], '在选中的这一条上：进去改'],
    [['↑'], '在选中的这一条上：换到上一条（↓ 换到下一条）'],
    [['Alt', '↑'], '在选中的这一条上：上移（Alt+↓ 下移）'],
    [['PageDown'], '剧本稿纸、分集大纲：翻到下一屏（PageUp 上一屏；滚轮一下也是一屏）'],
    [['Ctrl', 'Home'], '剧本稿纸、分集大纲：回到第一屏（Ctrl+End 到最后一屏）'],
    [['Ctrl', '.'], '专注模式（只留稿纸；Esc 也能退出）'],
    [['Ctrl', '\\'], '收起或打开右栏'],
    [['?'], '看这张快捷键表'],
  ] },
  { title: '左边的集列表', rows: [
    [['↑'], '挪到上一集（↓ 下一集，Home / End 到头到尾）'],
    [['Enter'], '打开挪到的这一集'],
  ] },
];

let helpOpen = null;
function openHelp() {
  if (helpOpen) return;
  const body = h('div', { class: 'stack' },
    h('div', { class: 'keys' },
      KEYS.map((g) => [
        h('h4', { class: 'keys__h' }, g.title),
        g.rows.map(([keys, what]) => [
          h('span', { class: 'keys__k' }, keys.map((k) => h('kbd', null, k))),
          h('span', { class: 'muted' }, what),
        ]),
      ])),
    h('p', { class: 'small faint' }, '删东西不会弹框问，底下会出一条「撤销」。'));
  helpOpen = modal({
    title: '快捷键',
    body,
    foot: [h('button', { class: 'btn zhu', type: 'button', onClick: () => helpOpen && helpOpen.close() }, '知道了')],
    onClose: () => { helpOpen = null; },
  });
}

// ───────── 设置和后台在不在 ─────────
// 两样一起问。后台开着回 null；没开好回那个错（连不上本机服务、本机服务说正在开、它是旧版还不认识小说改编……
// 见 core/api.js 的 whyDown），有一样这样就算没开好；后台回了话，哪怕是报错，都算开好了
async function loadSettings() {
  const [s, hl] = await Promise.allSettled([
    api.get('/api/settings', null, { quiet: true }),
    api.get('/api/health', null, { quiet: true }),
  ]);
  store.set('settings', s.status === 'fulfilled' ? s.value || {} : store.get('settings') || {});
  if (hl.status === 'fulfilled') store.set('health', hl.value);
  const down = [s, hl].find((r) => r.status === 'rejected' && notUp(r.reason));
  return down ? down.reason : null;
}

// ───────── 全局拖放导入 ─────────
let dragDepth = 0;
let dropLayer = null;
function hasFiles(e) {
  const t = e.dataTransfer && e.dataTransfer.types;
  return !!t && Array.from(t).includes('Files');
}
function showDrop() {
  if (dropLayer) return;
  dropLayer = h('div', { class: 'mask', style: 'padding:40px', 'aria-hidden': 'true' },   // 12-14：蒙层的样子用软件共用的 .mask（公用/样式.css）；不放进 #layer，不算开着对话框
    h('div', { class: 'dropzone dropzone--hero dropzone--page is-over' },
      iconNode('upload', 'ic--lg'),
      h('span', { class: 'dropzone__big' }, '松手就导入'),
      h('span', { class: 'small' }, 'txt、md、docx 都行，一百万字也没问题')));
  document.body.appendChild(dropLayer);
}
function hideDrop() { dragDepth = 0; if (dropLayer) { dropLayer.remove(); dropLayer = null; } }

window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  showDrop();
});
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', (e) => {
  if (!dropLayer) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0 || e.relatedTarget === null && e.clientX <= 0 && e.clientY <= 0) hideDrop();
});
window.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  hideDrop();
  const files = Array.from(e.dataTransfer.files || []);
  if (!files.length) return;
  if (files.length > 1) toast('一次导入一本，先导入「' + files[0].name + '」。');
  try {
    const mod = await import('./views/shelf.js');
    await mod.importFile(files[0], makeCtx({ pid: null, params: {} }));
  } catch (err) {
    console.error(err);
    toast('导入没成功，刷新一下再试。', { type: 'error' });
  }
});

// ───────── 按键与按钮 ─────────
document.addEventListener('keydown', (e) => {
  // 认 ?、中文输入法下的 ？，以及 Shift+/ 这个键位本身
  const isQ = e.key === '?' || e.key === '？' || (e.code === 'Slash' && e.shiftKey);
  if (isQ && !e.ctrlKey && !e.metaKey && !e.altKey && !isEditable(e.target) && !hasModal()) {
    e.preventDefault();
    openHelp();
  }
});
els.brand.addEventListener('click', () => navigate('#/'));
els.help.addEventListener('click', openHelp);
els.settings.addEventListener('click', openSettingsDialog);
els.jobpill.addEventListener('click', openJobsDrawer);
window.addEventListener('hashchange', route);

// 调试钩子（规格 12.1）：window.__wb.ctx = 当前视图的 ctx。
// 12-14：只给测试用，平常打开不挂。测试开页前在这台浏览器里记一笔 gzt:test（T/tools/e2e-browser/driver.mjs、desk-trial.mjs 这么做）。
// 留着是因为联调要看这一页自己的推送连没连上、收到了几条，页面上别处看不到。
if (prefs.get('test')) {
  window.__wb = {
    get ctx() { return current.ctx || null; },
  };
}

// ───────── 开页：先问后台在不在 ─────────
// 存书、叫 AI 的后台由软件的本机服务开着（头一回有人问时才开，要等几秒；本机服务停了软件会自己重开它）。
// 还没开好：整页说一声。等一等会好的（正在开、在别处开着），隔几秒自己再问一遍，开好了照常开页面；
// 等多久都不会好的（本机服务是旧版、小说改编没装好），照实说怎么办，不自己再问，只留「再看一次」。
const WAIT_MS = 3000;
// 没装好时怎么办：这个状态粘在正开着的本机服务上，它不一定是这个软件开的（重装、重开软件都出不去），所以也说怎么重开它
const MISSING_TIP = '重新装一遍软件再试；装过了还是这一页，' + OLD_SERVICE_TIP;
const DOWN_PAGES = {
  wait: { title: '小说改编的后台还没开好', text: '软件正在开它（或者刚重开），等几秒会自己连上。一直不行，就关掉软件重新打开。', poll: true },
  elsewhere: { title: '小说改编已经在别处开着', text: '同一个工作文件夹另有一份本机服务开着小说改编。先关掉那一份，这里会自己接上。', poll: true },
  old: { title: '软件的本机服务是旧版，还没有小说改编', text: '它是更新软件以前开的，关掉软件再开也还是接着用它。' + OLD_SERVICE_TIP, poll: false },
  missing: { title: '小说改编没装好', text: '软件的本机服务没能加载小说改编（少了文件，或者加载时出了错）。' + MISSING_TIP, poll: false },
  moved: { title: '放书的文件夹被改了名', text: '「项目」里放书的那个文件夹（.改编）名字被改过。把名字改回「.改编」再试。', poll: false },
};
let waiting = false;    // 正摆着「后台没开好」那一页
let waitingKey = '';    // 摆的是哪一种（换了才重画，按钮上的焦点和提示留着）
let waitTimer = 0;
let startRun = null;    // 正在问后台：同一时刻只问一遍

function showWaiting(why, err) {
  const page = DOWN_PAGES[why] || DOWN_PAGES.wait;
  let title = page.title;
  let text = page.text;
  const said = err && err.data && typeof err.data === 'object' && err.message;   // 后台（挂接那一层）说了原因
  if (why === 'old' && Number.isFinite(err && err.serviceV)) title = `软件的本机服务是旧版（第 ${err.serviceV} 版），还没有小说改编`;
  if ((why === 'elsewhere' || why === 'moved') && said) text = said;
  if (why === 'missing' && said) text = said + MISSING_TIP;   // 挂接那一层说了少了哪个文件
  // 歇着的时候：照它说的（歇半分钟以后会自己再试），不再接「等几秒会自己连上」
  if (why === 'wait' && err && err.code === 'resting' && said) text = said + ' 一直不行，就关掉软件重新打开。';
  const key = why + '|' + title + '|' + text;
  if (waiting && waitingKey === key) return;  // 已经摆着同一页了：不重画
  waiting = true;
  waitingKey = key;
  els.settings.disabled = true;
  els.jobpill.disabled = true;
  renderShell();
  const hint = h('div', { class: 'small faint', role: 'status' }, page.poll ? '开好以后这一页会自己接上，不用点。' : '照上面做完，点「再看一次」。');
  const again = h('button', { class: 'btn', type: 'button' }, iconNode('refresh'), page.poll ? '再试一次' : '再看一次');
  again.addEventListener('click', async () => {
    setBusy(again, true);
    again.disabled = true;
    await start();
    if (!waiting || !again.isConnected) return;
    setBusy(again, false);
    again.disabled = false;
    hint.textContent = page.poll ? '还没接上，再等几秒。' : '还是一样。照上面做完再点。';
  });
  viewEl.replaceChildren(h('div', { class: 'view' }, h('div', { class: 'empty', style: 'flex:1' },
    h('div', { class: 'empty__title' }, title),
    h('div', { class: 'empty__text' }, text),
    again, hint)));
}

function start() {
  if (!startRun) startRun = connect().finally(() => { startRun = null; });
  return startRun;
}

async function connect() {
  clearTimeout(waitTimer);
  const down = await loadSettings();
  if (down) {
    const why = whyDown(down) || 'wait';
    if (why === 'old') down.serviceV = await serviceVersion();   // 说得出是第几版就说
    showWaiting(why, down);
    if (DOWN_PAGES[why].poll) waitTimer = setTimeout(start, WAIT_MS);
    return;
  }
  if (waiting) {
    waiting = false;
    waitingKey = '';
    els.settings.disabled = false;
    els.jobpill.disabled = false;
  }
  route();
}

viewEl.replaceChildren(h('div', { class: 'empty', 'aria-busy': 'true' }, h('div', { class: 'skeleton' })));   // 问后台的这一下先有个影子，不留白
start();

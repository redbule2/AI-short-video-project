// 送进流水线：页面这一头（对接规格 5.1–5.3）。不碰真页面：弹窗、导出页、「全部集」要算的东西都是 parts/pipeline-send.js 里的纯函数；
// 导出页那一块用一个够用的小假页面开一回（本机服务旧了不开弹窗、「上次送到…」那一行、送完跟着变）。
// 跑法：node --test 通用工具/测试/改编工作台/pipeline.ui.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { kit } from './tools/公用.mjs';
kit();
const P = await import('../../改编工作台/js/views/parts/pipeline-send.js');
const { mount: mountExport } = await import('../../改编工作台/js/views/export.js');

const APP = path.resolve(import.meta.dirname, '..', '..', '改编工作台');
const read = (...p) => fs.readFileSync(path.join(APP, ...p), 'utf8');

describe('弹窗：默认选哪个项目、新项目名称', () => {
  const projects = ['童晓晓', '赛博龙王', 'Demo'];
  test('上回送到的还在 → 选它；不在了 → 和书同名的；再没有 →「＋ 新建项目…」，名称先填书名', () => {
    assert.deepEqual(P.defaultProject({ linked: '童晓晓', title: '赛博龙王', projects }), { pick: '童晓晓', newName: '' });
    assert.deepEqual(P.defaultProject({ linked: '早删了', title: '赛博龙王', projects }), { pick: '赛博龙王', newName: '' });
    assert.deepEqual(P.defaultProject({ linked: null, title: '  雾港来信 ', projects }), { pick: P.NEW_PROJECT, newName: '雾港来信' });
    assert.deepEqual(P.defaultProject({ linked: null, title: 'demo', projects }), { pick: 'Demo', newName: '' }, '只差大小写的算同名，用盘上的名字');
    assert.deepEqual(P.defaultProject({ linked: null, title: '', projects: [] }), { pick: P.NEW_PROJECT, newName: '' });
    assert.equal(P.NEW_LABEL, '＋ 新建项目…');
    assert.ok(!projects.includes(P.NEW_PROJECT) && P.NEW_PROJECT !== P.NEW_PROJECT.trim(), '「新建」那一项的值不会和项目名撞上');
  });

  test('名称的规矩和流水线「新建项目」一样：不能空着、不能有 \\ / : * ? " < > |、结尾不能是点或空格；话也一样', () => {
    assert.equal(P.NAME_RULE_MSG, '名称不能空着，不能有 \\ / : * ? " < > |，结尾不能是点或空格');
    assert.ok(read('..', '流水线', '流水线.js').includes("'" + P.NAME_RULE_MSG.replace(/\\/g, '\\\\') + "'"), '和流水线.js 里那句一字不差');
    for (const bad of ['', '   ', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'ab.', '...', 'a\u0001b']) assert.equal(P.nameProblem(bad), P.NAME_RULE_MSG, JSON.stringify(bad));
    for (const ok of ['赛博龙王', ' 雾港来信 ', 'a.b', '第1季']) assert.equal(P.nameProblem(ok), '', ok);
  });

  test('送到哪：选了现成的就是它；新建的名字不合规矩回 error（清单不算）；填的名字已经有了 → 当成选了那个项目，不新建', () => {
    const projects2 = ['赛博龙王'];
    assert.deepEqual(P.pickTarget({ pick: '赛博龙王', newName: 'x', projects: projects2 }), { project: '赛博龙王', create: false });
    assert.deepEqual(P.pickTarget({ pick: P.NEW_PROJECT, newName: 'a/b', projects: projects2 }), { error: P.NAME_RULE_MSG });
    assert.deepEqual(P.pickTarget({ pick: P.NEW_PROJECT, newName: ' 新书 ', projects: projects2 }), { project: '新书', create: true });
    assert.deepEqual(P.pickTarget({ pick: P.NEW_PROJECT, newName: '赛博龙王', projects: projects2 }), { project: '赛博龙王', create: false });
    assert.equal(P.findProject(['Abc'], ' abc '), 'Abc');
    assert.equal(P.findProject(['Abc', 'abc'], 'abc'), 'abc', '一模一样的先认');
    assert.equal(P.findProject(['Abc'], ''), null);
  });

  test('哪几集：越界的照导出页那样夹回去；倒着填的换过来；没填好回 null', () => {
    assert.deepEqual(P.readRange('1', '6', 10), [1, 6]);
    assert.deepEqual(P.readRange('3', '99', 10), [3, 10]);
    assert.deepEqual(P.readRange('8', '2', 10), [2, 8]);
    assert.equal(P.readRange('', '2', 10), null);
    assert.equal(P.readRange('0', '2', 10), null);
    assert.equal(P.clampNo(0, 10), 1);
    assert.equal(P.clampNo(99, 10), 10);
    assert.equal(P.clampNo(4, 10), 4);
  });
});

describe('弹窗：清单、底下那句、能不能送、送好了怎么说', () => {
  test('五种小牌子：新建、更新、已是最新、不动、送不了；颜色用页面现成的 g-chip', () => {
    assert.deepEqual(Object.fromEntries(Object.entries(P.ACTS).map(([k, v]) => [k, v.label])), { new: '新建', update: '更新', same: '已是最新', keep: '不动', unwritten: '送不了' });
    const css = read('css', 'app.css');
    for (const a of Object.values(P.ACTS)) for (const c of a.cls.split(' ')) assert.ok(css.includes('.' + c + ' ') || css.includes('.' + c + '{') || css.includes('.' + c + ','), '没有这个样式：' + c);
  });

  test('底下那句：是 0 的不写；same 写「已是最新 d 段」，unwritten 写「没写 e 集」', () => {
    const c = P.countRows([{ act: 'new' }, { act: 'new' }, { act: 'update' }, { act: 'keep' }, { act: 'keep' }, { act: 'unwritten' }, { act: '认不出' }, null]);
    assert.deepEqual(c, { new: 2, update: 1, same: 0, keep: 2, unwritten: 1 });
    assert.equal(P.summaryText(c), '新建 2 段 · 更新 1 段 · 不动 2 段 · 没写 1 集');
    assert.equal(P.summaryText({ new: 0, update: 0, same: 3, keep: 0, unwritten: 0 }), '已是最新 3 段');
    assert.equal(P.summaryText(P.countRows([])), '');
  });

  test('「送过去」new + update > 0 才能点；不能点时说为什么', () => {
    const c = (o) => ({ new: 0, update: 0, same: 0, keep: 0, unwritten: 0, ...o });
    assert.equal(P.blockReason(c({ new: 1 })), '');
    assert.equal(P.blockReason(c({ update: 1, keep: 3 })), '');
    assert.equal(P.blockReason(c({ same: 4 })), '都送过了，没有变化。');
    assert.equal(P.blockReason(c({ keep: 2 })), '这几段流水线里都动过了，这回不动它们。要另放一份，项目选「＋ 新建项目…」。');
    assert.equal(P.blockReason(c({ keep: 2, same: 1, unwritten: 1 })), '这几段流水线里都动过了，这回不动它们。要另放一份，项目选「＋ 新建项目…」。');
    assert.equal(P.blockReason(c({ unwritten: 3 })), '这几集还没写剧本。');
    assert.equal(P.blockReason(c({})), '这几集还没写剧本。');
  });

  test('送好了：是 0 的不写；有新加的人物多一句；warnings 一条一行；没有 openFlow 的多一句「在左边菜单点…」', () => {
    const res = { project: '赛博龙王', done: { made: 2, updated: 1, people: ['弦', '龙王'] }, warnings: ['送好了，『上次送到哪』这次没记上。'], pipeline: { project: '赛博龙王' } };
    assert.deepEqual(P.resultLines(res, true), ['送好了：新建 2 段，更新 1 段。', '人物表里加了：弦、龙王。', '送好了，『上次送到哪』这次没记上。']);
    assert.deepEqual(P.resultLines({ ...res, done: { made: 0, updated: 3, people: [] }, warnings: [] }, false),
      ['送好了：更新 3 段。', '在左边菜单点「流水线」，项目换成「赛博龙王」就能看到。']);
    assert.deepEqual(P.resultLines({ project: '新书', done: { made: 1, updated: 0 } }, true), ['送好了：新建 1 段。']);
  });

  test('有没有「去流水线看」：window.desk.openFlow 是个函数才算', () => {
    assert.equal(P.canOpenFlow({}), false);
    assert.equal(P.canOpenFlow({ desk: {} }), false);
    assert.equal(P.canOpenFlow({ desk: { openFlow: 'x' } }), false);
    assert.equal(P.canOpenFlow({ desk: { openFlow() {} } }), true);
  });

  test('本机服务 35 版以前的算旧：问得到版本又小于 35 才挡；问不到不挡；话照规格', async (t) => {
    assert.equal(P.OLD_SERVICE_MSG, '本机服务是旧版，还不会收剧本。关掉软件再开一次；还是不行，就重启一下电脑。');
    const L = window.Base.LINK;
    const was = { on: L.on, v: L.v, up: L.up };
    t.after(() => Object.assign(L, was));
    Object.assign(L, { on: true, v: 34 });
    assert.equal(await P.serviceTooOld(), true);
    Object.assign(L, { on: true, v: 35 });
    assert.equal(await P.serviceTooOld(), false);
    Object.assign(L, { on: false, v: 0, up: async () => null });
    assert.equal(await P.serviceTooOld(), false, '问不到：不挡，后台会照实说');
    Object.assign(L, { on: false, v: 0, up: async () => ({ v: 30 }) });
    assert.equal(await P.serviceTooOld(), true);
  });
});

describe('导出页那一行、「全部集」里的标', () => {
  const now = new Date(2026, 11, 15, 9, 0, 0);
  test('上次送到「X」· 时间；有改过没再送的接半句；没送过是空的', () => {
    const at = '2026-12-14 10:20:30';   // 后台 store.now()：本机时间
    assert.equal(P.pipeLine({ project: '赛博龙王', at }, 0, now), '上次送到「赛博龙王」· 昨天 10:20');
    assert.equal(P.pipeLine({ project: '赛博龙王', at: '2026-12-10 08:05:00' }, 0, now), '上次送到「赛博龙王」· 12-10 08:05');
    assert.equal(P.pipeLine({ project: '赛博龙王', at: new Date(2026, 11, 10, 8, 5).toISOString() }, 0, now), '上次送到「赛博龙王」· 12-10 08:05', '带 Z 的 ISO 换成本机时间');
    assert.equal(P.pipeLine({ project: '赛博龙王', at }, 1, now), '上次送到「赛博龙王」· 昨天 10:20 · 有 1 集改过，还没再送');
    assert.equal(P.pipeLine({ project: '赛博龙王' }, 2, now), '上次送到「赛博龙王」· 有 2 集改过，还没再送');
    assert.equal(P.pipeLine({ project: '赛博龙王' }, 0, now), '上次送到「赛博龙王」');
    assert.equal(P.pipeLine(null, 3, now), '');
    assert.equal(P.pipeLine({}, 0, now), '');
  });

  test('「全部集」：same、或 keep 而且 mine →「已送」；update →「改过未送」；别的不标；title 说送到哪个项目第几段；没送过一个都不标', () => {
    const plan = { linked: '赛博龙王', project: '赛博龙王', rows: [
      { no: 1, id: 'e001', seg: '1-1', act: 'same', mine: true },
      { no: 2, id: 'e002', seg: '2-1', act: 'keep', mine: true, why: '这一段已经写了提示词' },
      { no: 3, id: 'e003', seg: '3-1', act: 'keep', mine: false },
      { no: 4, id: 'e004', seg: '4-1', act: 'update', mine: true },
      { no: 5, id: 'e005', seg: '5-1', act: 'new', mine: false },
      { no: 6, id: 'e006', seg: '6-1', act: 'unwritten' },
    ] };
    const m = P.pipeMarks(plan);
    assert.deepEqual([...m.keys()], ['e001', 'e002', 'e004']);
    assert.deepEqual(m.get('e001'), { text: '已送', cls: 'is-sent', title: '已送进流水线「赛博龙王」第1-1段' });
    assert.equal(m.get('e002').text, '已送');
    assert.deepEqual(m.get('e004'), { text: '改过未送', cls: 'is-changed', title: '已送进流水线「赛博龙王」第4-1段' });
    assert.equal(P.pipeMarks({ linked: null, project: null, rows: [] }).size, 0);
    assert.equal(P.pipeMarks(null).size, 0);
  });

  test('记着的「送到哪」变没变：项目名和时间', () => {
    assert.equal(P.pipeSig(null), '');
    assert.equal(P.pipeSig({ pipeline: null }), '');
    assert.equal(P.pipeSig({ pipeline: { project: 'a', at: 't1' } }), 'a|t1');
  });

  test('接上了：「全部集」弹层里标；导出页摆这一块；顶栏第 5 步送过也算做过；样式只用皮肤的变量', () => {
    const ep = read('js', 'views', 'script', 'eplist.js');
    assert.match(ep, /import \{ pipeMarks, pipeSig, askPlan \} from '\.\.\/parts\/pipeline-send\.js'/);
    assert.match(ep, /r\.s\.append\(' · ', h\('span', \{ class: 'ep-row__pipe ' \+ mk\.cls, title: mk\.title \}, mk\.text\)\)/);
    assert.match(ep, /offProject\(\)/, '换页时退订');
    assert.match(read('js', 'main.js'), /project && \(project\.lastExport \|\| project\.pipeline\)/);
    assert.ok(read('js', 'views', 'script.js').split('\n').length <= 1500);
    const css = read('css', 'app.css');
    const mine = css.slice(css.indexOf('/* ───────── 23. 送进流水线'), css.indexOf('/* 软件开着「设置」栏'));
    assert.ok(mine.length > 200);
    assert.ok(!/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i.test(mine), '颜色只从皮肤的变量来');
  });
});

// ───────── 导出页那一块（小假页面） ─────────
function fakeDom(t) {
  class El {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.nodeType = 1;
      this.children = [];
      this.attrs = {};
      this.dataset = {};
      this.on = {};
      this.className = '';
      this.style = { setProperty() {} };
      const names = () => this.className.split(/\s+/).filter(Boolean);
      this.classList = {
        add: (...c) => { this.className = [...new Set([...names(), ...c])].join(' '); },
        remove: (...c) => { this.className = names().filter((x) => !c.includes(x)).join(' '); },
        toggle: (c, want = !names().includes(c)) => { if (want) this.classList.add(c); else this.classList.remove(c); return want; },
        contains: (c) => names().includes(c),
      };
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(type, fn) { (this.on[type] ||= []).push(fn); }
    removeEventListener() {}
    appendChild(c) { this.children.push(c); return c; }
    append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? { nodeType: 3, text: c } : c); }
    prepend(c) { this.children.unshift(c); }
    replaceChildren(...cs) { this.children = []; for (const c of cs) this.appendChild(c); }
    set textContent(v) { this.children = [{ nodeType: 3, text: String(v) }]; }
    get textContent() { return this.children.map((c) => (c.nodeType === 3 ? c.text : c.textContent)).join(''); }
    querySelector() { return null; }
    all(f) { return this.children.filter((c) => c.nodeType === 1).flatMap((c) => [...(f(c) ? [c] : []), ...c.all(f)]); }
  }
  const real = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = { createElement: (tag) => new El(tag), createElementNS: (_ns, tag) => new El(tag), createTextNode: (text) => ({ nodeType: 3, text: String(text) }) };
  t.after(() => { if (real) Object.defineProperty(globalThis, 'document', real); else delete globalThis.document; });
  return new El('div');
}

async function openExport(t, { pipeline = null, planRows = [], version = 35 } = {}) {
  const root = fakeDom(t);
  const calls = [];
  const toasts = [];
  let project = { id: 'p1', title: '雾港来信', lastExport: null, pipeline };
  const subs = [];
  const api = {
    async post(p, body) {
      calls.push({ path: p, body });
      if (p.endsWith('/export/preview')) return { text: '预览', count: 1 };
      if (p.endsWith('/pipeline/plan')) return { linked: pipeline && pipeline.project, project: pipeline && pipeline.project, rows: planRows };
      throw new Error('没备这个接口：' + p);
    },
  };
  const store = {
    async load(pid, what) {
      if (what === 'plan') return { episodes: [{ id: 'e001', no: 1 }, { id: 'e002', no: 2 }, { id: 'e003', no: 3 }] };
      if (what === 'scripts') return [{ episodeId: 'e001', status: 'final' }, { episodeId: 'e002', status: 'draft' }];
      return project;
    },
    get: (k) => (k === 'project' ? project : null),
    set: (k, v) => { if (k === 'project') { project = v; for (const f of subs) f(v, { stale: false }); } },
    sub: (k, f) => { if (k === 'project') subs.push(f); return () => {}; },
  };
  const ui = { toast: (msg, opts = {}) => { toasts.push({ msg, opts }); return { close() {} }; } };
  const L = window.Base.LINK;
  const was = { on: L.on, v: L.v, projects: window.Base.projects };
  Object.assign(L, { on: true, v: version });
  let askedProjects = 0;
  window.Base.projects = async () => { askedProjects++; throw new Error('测试里不开弹窗'); };
  t.after(() => { Object.assign(L, { on: was.on, v: was.v }); window.Base.projects = was.projects; });
  const view = await mountExport(root, { pid: 'p1', api, store, prefs: { get: (k, d) => d, set() {} }, ui, refresh() {}, navigate() {} });
  t.after(() => view.unmount());
  const settle = () => new Promise((r) => setTimeout(r, 0));
  await settle();
  const block = root.all((x) => x.classList.contains('pipe-block'))[0];
  const btn = block.all((x) => x.tagName === 'BUTTON')[0];
  const state = block.all((x) => x.getAttribute('role') === 'status')[0];
  return { root, calls, toasts, block, btn, state, settle, store, asked: () => askedProjects };
}

describe('导出页左栏最上面「送进流水线」那一块', () => {
  test('在「导出」上面：标题、一句小字、普通按钮（不是主按钮）；没送过不摆「上次送到」那一行，也不问后台', async (t) => {
    const p = await openExport(t);
    const left = p.root.all((x) => x.classList.contains('col__scroll'))[0];
    assert.equal(left.children[0], p.block, '在左栏最上面');
    assert.deepEqual(p.block.all((x) => x.tagName === 'H2').map((x) => x.textContent), ['送进流水线']);
    assert.equal(p.block.all((x) => x.tagName === 'P')[0].textContent, '写好的每一集，送进流水线当一段「初步剧本」，接着在那边提炼分镜、出资产、出片。');
    assert.equal(p.btn.textContent, '送进流水线');
    assert.ok(p.btn.classList.contains('btn') && !p.btn.classList.contains('btn--primary') && !p.btn.classList.contains('zhu'), '普通按钮');
    assert.equal(p.state.hidden, true);
    assert.equal(p.calls.filter((c) => c.path.includes('/pipeline/')).length, 0);
  });

  test('送过：「上次送到「X」· 时间」，有改过没再送的接「· 有 N 集改过，还没再送」；送完 store 里换了 pipeline 跟着变', async (t) => {
    const d = new Date();
    const two = (x) => String(x).padStart(2, '0');
    const at = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:00`;
    const p = await openExport(t, { pipeline: { project: '赛博龙王', at, made: 2, updated: 0 }, planRows: [{ id: 'e001', act: 'update' }, { id: 'e002', act: 'same' }] });
    await p.settle();
    assert.match(p.state.textContent, /^上次送到「赛博龙王」· 今天 \d\d:\d\d · 有 1 集改过，还没再送$/);
    assert.equal(p.state.hidden, false);
    assert.deepEqual(p.calls.filter((c) => c.path.includes('/pipeline/')).map((c) => [c.path, c.body]), [['/api/projects/p1/pipeline/plan', {}]], '不带项目问一次');
    p.store.set('project', { ...p.store.get('project'), pipeline: { project: '新书', at, made: 1, updated: 0 } });
    await p.settle();
    assert.match(p.state.textContent, /^上次送到「新书」/);
    assert.equal(p.calls.filter((c) => c.path.includes('/pipeline/plan')).length, 2, '送到的地方变了再问一次');
  });

  test('本机服务是旧的：点了不开弹窗，提示条（错误样子）说清', async (t) => {
    const p = await openExport(t, { version: 34 });
    for (const f of p.btn.on.click) f({});
    await p.settle(); await p.settle();
    assert.deepEqual(p.toasts.map((x) => [x.msg, x.opts.type]), [[P.OLD_SERVICE_MSG, 'error']]);
    assert.equal(p.asked(), 0, '没去拿项目列表（弹窗没开）');
  });
});

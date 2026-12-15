'use strict';
/* 写稿页：出过片的那一版（公用/写稿出过片.js）。11-23 晚他定：「另存成改N」不看审片、批注；
   「另存以后…如果发现提示词、素材都没有变，则不允许保存」。点了另存放开这一页照它改，改了头一回存就另存成下一版（POST /api/filmed），
   这一页换成新的一版；没改的不存（服务回 422，写稿交互.js 的 saveEditor 照它不存、不挡着离开）。
   照审片批注另存、按批注改提示词（别处交的）做完，换到另存的那一版，没存上的字（恢复草稿）跟过去。
   11-24 他说「放开看图」：锁着也能看图，资产栏不锁（插入、挂上的钮藏起来），正文里点、停在图上转给那张图。
   页面的东西都用假的（h、$、fetch……），不开浏览器。node --test 通用工具/测试/写稿出过片_测试.cjs */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const FILE = path.join(__dirname, '..', '公用', '写稿出过片.js');
const SAVE_FILE = path.join(__dirname, '..', '公用', '写稿交互.js');
const Core = require('../公用/核心.js');

const KIND = '照审片批注另存';
const OPEN = '项目/试/提示词/第1段/11.txt';
const BASE = { 名: '11.txt', 出过片: true, 片: ['11.mp4'], 历史: [], 在出: false, 下一版: '11_改1.txt', 最新: '11.txt', 不能另存: '', 批注: [] };
const LOCK = ['#pane-ai', '#pane-lint', '#pane-shots'], OFF = ['#askAll', '#sendNotes'];
const FREE = ['#pane-assets', '#editor-mode', '#sheet'];   // 锁着也不锁：资产栏照常点图、钉住；左上角分镜模式、自由模式照常切着看（11-28）；正文不整块锁，字能选、能复制（11-28，fix、guard）
function page(f, { svc = 25, live = [], hash = '' } = {}) {
  const els = new Map(), locks = new Map(), store = new Map(), cur = { f, post: null };
  const calls = { toast: [], status: [], fetch: [], retarget: [], retitle: [], recover: 0, ask: 0, send: 0, fin: 0 };
  for (const s of [...LOCK, ...OFF, ...FREE]) locks.set(s, { inert: false, disabled: false });
  const cls = () => { const set = new Set(); return { has: c => set.has(c), classList: { toggle: (c, on) => { if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c); }, add: c => set.add(c), remove: c => set.delete(c) } }; };
  const body = cls(), canvas = Object.assign(cls(), { prepend: x => els.set('#filmedBar', x) }), listeners = [];
  const node = (tag, attrs, children) => {
    const n = { tag, attrs: attrs || {}, children: children.flat(Infinity).filter(x => x != null), dataset: {}, disabled: false, inert: false };
    if (n.attrs['data-sig'] != null) n.dataset.sig = n.attrs['data-sig'];
    if (n.attrs.id) els.set('#' + n.attrs.id, n);
    n.replaceWith = x => { els.set('#' + n.attrs.id, x); };
    n.remove = () => { els.delete('#' + n.attrs.id); };
    return n;
  };
  const box = {
    h: (tag, attrs, ...children) => node(tag, attrs, children),
    $: sel => els.get(sel) || locks.get(sel) || (sel === '#canvas' ? canvas : null),
    $$: sel => (box.SHEET && box.SHEET[sel]) || [], SHEET: null,
    document: { head: { append() {} }, body },
    addEventListener: (t, fn, cap) => listeners.push([t, fn, cap]),
    MOS: [], MutationObserver: class { constructor(cb) { this.cb = cb; this.on = []; box.MOS.push(this); } observe(el, o) { this.on.push([el, o]); } },
    toast: t => calls.toast.push(t), setStatus: t => calls.status.push(t),
    fetch: async (url, opts) => {
      calls.fetch.push([url, opts]);
      if (opts && opts.method === 'POST') return cur.post;
      return { ok: true, json: async () => cur.f };
    },
    HDR: { 'X-Antou': '1' }, PJ: '试', SEGDIR: '第1段', STEM: '11', OPENPATH: OPEN, HNF: ['项目', '试', '提示词', '第1段', '11_批注.md'],
    JOBS: { live }, SVC: svc, Core, vpShort: s => s,
    SNAP: { 写法: '分镜', 分镜稿: '原文', 挂图: {} },
    editorSnapshot: () => JSON.parse(JSON.stringify(box.SNAP)),
    draftKey: () => 'xiegao:draft:' + box.OPENPATH,
    offerRecovery: () => { calls.recover++; },
    setAsk: () => { calls.ask++; }, paintSend: () => { calls.send++; }, Finish: { paint: () => { calls.fin++; } },
    ShotEdit: { retarget: (name, was) => { calls.retarget.push([name, was]); box.OPENPATH = [...was.split('/').slice(0, -1), name].join('/'); box.STEM = name.replace(/\.txt$/, ''); } },
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { hash },
  };
  box.window = box;
  box.parent = { retitleWrite: (a, b) => calls.retitle.push([a, b]) };   // 在流水线里开的
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(FILE, 'utf8'), box, { filename: FILE });
  const bar = () => els.get('#filmedBar');
  const btn = () => { const walk = n => !n || typeof n !== 'object' ? null : n.tag === 'button' ? n : n.children.map(walk).find(Boolean) || null; return walk(bar()); };
  const text = n => typeof n === 'string' ? n : n && n.children ? n.children.map(text).join('') : '';
  const locked = () => Object.fromEntries([...LOCK.map(s => [s, locks.get(s).inert]), ...OFF.map(s => [s, locks.get(s).disabled])]);
  return { box, cur, calls, store, bar, btn, text, locked, locks, body, canvas, listeners, F: box.Filmed };
}
const allLocked = Object.fromEntries([...LOCK, ...OFF].map(s => [s, true]));
const allOpen = Object.fromEntries([...LOCK, ...OFF].map(s => [s, false]));
const lockOpen = { ...allOpen, '#askAll': true, '#sendNotes': true };   // 改的地方全放开；请 AI 批、交给 AI 改的按钮由写稿页 setAsk、Finish.paint 照它们自己的条件放开
const pendLocked = { ...allOpen, '#pane-shots': true, '#askAll': true, '#sendNotes': true };   // 另存还没存成：只关加减镜头、请 AI 批、交给 AI 改

test('出过片的那一版：整页锁着；「另存成…」不用先写批注就能点', async () => {
  const { F, btn, bar, text, locked, calls } = page(BASE);
  assert.equal(await F.init(), true);
  assert.equal(F.on(), true);
  assert.equal(F.pending(), '');
  assert.deepEqual(locked(), allLocked);
  assert.equal(text(btn()), '另存成「11 改1」');
  assert.equal(btn().disabled, false);
  assert.match(btn().attrs.title, /改了提示词或素材才存成「11_改1\.txt」，一处没改就不另存/);
  assert.match(text(bar()), /要改就点「另存」.*改了提示词或素材才存成新的一版/);
  assert.doesNotMatch(text(bar()), /审片|批注/);
  assert.equal(calls.recover, 0);   // 锁着的不问恢复草稿（写稿页照 init 给的 true 不问）
});

test('点了另存：改字、挂图的地方放开，加减镜头、请 AI 批、交给 AI 改还关着；横条换成「正在另存」，接着问恢复草稿', async () => {
  const { F, btn, bar, text, locked, calls, box } = page(BASE);
  await F.init();
  btn().attrs.onclick();
  assert.equal(F.on(), false);
  assert.match(F.pending(), /还没另存成「11 改1」：先改一处提示词或素材/);
  assert.deepEqual(locked(), pendLocked);
  assert.match(text(bar()), /正在另存成「11 改1」，原稿「11」不动。/);
  assert.match(text(bar()), /一处没改不另存，回到流水线也不会多出一版/);
  assert.equal(btn(), null);
  assert.equal(F.base(), JSON.stringify(box.SNAP));   // 点另存那一刻的样子：存的时候和它比
  assert.equal(calls.recover, 1);
  assert.match(calls.status.at(-1), /另存成「11 改1」：改了才存/);
  F.paint();   // 每秒都来：照旧只锁那几样
  assert.deepEqual(locked(), pendLocked);
});

test('网址带 fork=1（流水线那一行点「另存成改N」开的）：一打开就是另存，init 给 false（写稿页接着问恢复草稿）', async () => {
  const { F, locked, calls } = page(BASE, { hash: '#open=' + encodeURIComponent('项目') + '/x&fork=1' });
  assert.equal(await F.init(), false);
  assert.match(F.pending(), /11 改1/);
  assert.deepEqual(locked(), pendLocked);
  assert.equal(calls.recover, 0);   // 写稿页自己问
  const no = page(BASE, { hash: '#open=x&fork=12' });
  assert.equal(await no.F.init(), true);   // 不是 fork=1
  assert.equal(no.F.pending(), '');
});

test('另存不了的：AI 正在做这一条、本机服务是旧的、不是最新一版、正在出片', async () => {
  const busy = page(BASE, { live: [{ 名: '11.txt' }] });
  await busy.F.init();
  assert.equal(busy.btn().disabled, true);
  assert.match(busy.text(busy.bar()), /AI 正在做这一条/);
  busy.btn().attrs.onclick();
  assert.equal(busy.F.pending(), '');
  const old = page(BASE, { svc: 24 });   // 本机服务还是第 24 版：不会带着字另存
  await old.F.init();
  assert.equal(old.btn().disabled, true);
  assert.match(old.text(old.bar()), /本机服务是旧的/);
  const url = page(BASE, { svc: 24, hash: '#open=x&fork=1' });
  assert.equal(await url.F.init(), true);   // 网址带了也不放开
  assert.equal(url.F.pending(), '');
  const top = page({ ...BASE, 下一版: '', 最新: '11_改1.txt', 不能另存: '这一条已经有更新的「11_改1.txt」了：去改那一版' });
  await top.F.init();
  assert.equal(top.text(top.btn()), '打开最新的「11 改1」');
  const on = page({ ...BASE, 在出: true, 下一版: '', 不能另存: '这一版正在出片：出完再另存成新的一版' });
  await on.F.init();
  assert.match(on.text(on.bar()), /这一版正在出片，原稿不能改/);
  assert.equal(on.btn(), null);
});

test('锁着能看图：资产栏不锁；插入、挂上的钮藏起来（body 挂 filmed-ro），点了另存、另存成了就露出来', async () => {
  const s = page(BASE);
  await s.F.init();
  assert.equal(s.locks.get('#pane-assets').inert, false);
  assert.equal(s.body.has('filmed-ro'), true);
  s.F.paint();
  assert.equal(s.locks.get('#pane-assets').inert, false);
  s.btn().attrs.onclick();   // 点另存：能插了
  assert.equal(s.body.has('filmed-ro'), false);
  s.F.paint();
  assert.equal(s.body.has('filmed-ro'), false);
  s.F.made({ 名: '11_改1.txt' });
  assert.equal(s.body.has('filmed-ro'), false);
  const t = page({ ...BASE, 出过片: false, 片: [], 下一版: '' });   // 没出过片的：不挂
  assert.equal(await t.F.init(), false);
  assert.equal(t.body.has('filmed-ro'), false);
  const u = page(BASE);   // 存稿撞上 423 锁上的：一样藏
  await u.F.hit('这一版刚出了片');
  assert.equal(u.body.has('filmed-ro'), true);
});

/* 11-28 他说「不能编辑，但是允许复制啊」：正文不整块锁，字能选、能复制；改字、点按钮的路子都拦下 */
const RO = '#sheet textarea, #sheet input:not([type=checkbox]):not([type=radio])', CE = '#sheet [contenteditable="true"]',
  IN = '#sheet button, #sheet select, #sheet input[type=checkbox], #sheet input[type=radio], #sheet .shot-handle';
function fields(s) {   // 正文里的几样：文字框、写稿页自己设了只读的框、AI 写的一行、按钮、只换着看的钮（顶上各区入口这些）；$$ 照 fix 用的几个选择器给
  const mk = more => ({ readOnly: false, inert: false, dataset: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, matches: () => false, ...more });
  const f = { ta: mk(), own: mk({ readOnly: true }), ed: mk({ attrs: { contenteditable: 'true' } }), btn: mk(), look: mk({ matches: sel => sel.split(',').map(x => x.trim()).includes('[data-common]') }) };
  const all = Object.values(f);
  s.box.SHEET = {
    get [RO]() { return [f.ta, f.own]; },
    get [CE]() { return all.filter(x => x.attrs.contenteditable === 'true'); },
    get [IN]() { return [f.btn, f.look]; },
    get ['#sheet [data-filmed]']() { return all.filter(x => x.dataset.filmed); },
  };
  return f;
}
test('锁着：正文不整块锁，字能选能复制——文字框只读、AI 写的行关掉可编辑、按钮这些 inert；点了另存只还原自己改的', async () => {
  const s = page(BASE);
  const f = fields(s);
  await s.F.init();
  assert.equal(s.locks.get('#sheet').inert, false);
  assert.equal(f.ta.readOnly, true); assert.equal(f.ed.attrs.contenteditable, 'false'); assert.equal(f.btn.inert, true);
  assert.equal(f.look.inert, false); assert.equal(f.look.dataset.filmed, undefined);   // 顶上各区入口、收起展开这些只换着看：照样能点（12-07）
  assert.equal(f.own.readOnly, true); assert.equal(f.own.dataset.filmed, undefined);   // 写稿页自己设的只读：不记、不还原
  s.btn().attrs.onclick();   // 点另存：放开
  assert.equal(f.ta.readOnly, false); assert.equal(f.ed.attrs.contenteditable, 'true'); assert.equal(f.btn.inert, false);
  assert.equal(f.own.readOnly, true);
  assert.deepEqual([f.ta, f.ed, f.btn].map(x => x.dataset.filmed), [undefined, undefined, undefined]);
  const u = page(BASE), g = fields(u);   // 存稿撞上 423 锁上的：一样只读
  await u.F.hit('这一版刚出了片');
  assert.equal(g.ta.readOnly, true); assert.equal(g.btn.inert, true);
});
test('锁着时正文重摆了（换写法、外面改了换上）：新摆的框照样只读；放开以后不管', async () => {
  const s = page(BASE);
  const f = fields(s);
  await s.F.init();
  const ob = s.box.MOS.find(m => m.on.some(([el, o]) => el === s.locks.get('#sheet') && o.childList && o.subtree));
  assert.ok(ob);
  f.ta.readOnly = false; delete f.ta.dataset.filmed;   // 像是换写法新摆的一个框
  ob.cb();
  assert.equal(f.ta.readOnly, true);
  s.btn().attrs.onclick();
  ob.cb();
  assert.equal(f.ta.readOnly, false);
});
test('锁着：按键、粘贴、拖放、松开鼠标、点字点按钮都拦下，写稿页自己的不接着走；点 @图片N、按住 Ctrl 点字看大图照常；Ctrl+S 不弹浏览器另存', async () => {
  const s = page(BASE);
  await s.F.init();
  const guard = s.listeners.find(l => l[0] === 'keydown' && l[2] === true)[1];
  for (const t of ['keyup', 'paste', 'drop', 'mouseup', 'click', 'dblclick']) assert.ok(s.listeners.some(l => l[0] === t && l[1] === guard && l[2] === true));
  const at = (...cls) => ({ closest: sel => sel.split(',').some(x => cls.includes(x.trim())) ? {} : null });   // 落在哪：#sheet、.wr-ta、.ref、.ed……
  const ev = (type, target, more) => ({ type, target, key: '', ctrlKey: false, metaKey: false, stopped: 0, prevented: 0, stopPropagation() { this.stopped++; }, preventDefault() { this.prevented++; }, ...more });
  const run = e => { guard(e); return [e.prevented, e.stopped]; };
  const ta = at('#sheet', '.wr-ta'), out = at('#rail');
  assert.deepEqual(run(ev('keydown', ta, { key: 'a' })), [0, 1]);   // 打字：写稿页的不走，字本来就只读
  assert.deepEqual(run(ev('keydown', ta, { key: 'c', ctrlKey: true })), [0, 1]);   // 复制：浏览器照常复制
  assert.deepEqual(run(ev('keyup', ta, { key: 'ArrowLeft' })), [0, 1]);
  assert.deepEqual(run(ev('mouseup', ta)), [0, 1]);   // 选完字松开：不开 @ 选图
  for (const t of ['paste', 'cut', 'drop', 'dragstart', 'beforeinput']) assert.deepEqual(run(ev(t, ta)), [1, 1]);
  assert.deepEqual(run(ev('dragover', ta)), [0, 1]);   // 不 preventDefault：那样反倒是「可以放」
  assert.deepEqual(run(ev('click', at('#sheet', '.blk'))), [1, 1]);   // 点字、点按钮：不写批注、不加镜头
  assert.deepEqual(run(ev('click', ta)), [1, 1]);
  assert.deepEqual(run(ev('click', at('#sheet', '.ref'))), [0, 0]);   // 点 @图片N 小牌子：看大图
  assert.deepEqual(run(ev('click', at('#sheet', '.rc-pic'))), [0, 0]);   // 点素材卡片上的图：看大图（12-07）
  for (const c of ['[data-common]', '.fold-b', '.fold-me', '.peek', '.sum']) assert.deepEqual(run(ev('click', at('#sheet', c))), [0, 0], c);   // 顶上各区入口、收起展开：只换着看（12-07 他说顶上那排点不动）
  for (const c of ['.linkb', '.mini-b', '.zchip']) assert.deepEqual(run(ev('click', at('#sheet', c))), [1, 1], c);   // 整体批注、上移下移删除、换写法：照旧拦
  assert.deepEqual(run(ev('click', ta, { ctrlKey: true })), [0, 0]);   // 按住 Ctrl 点字里的 @图片N：看大图
  assert.deepEqual(run(ev('click', at('#sheet', '.ed'), { metaKey: true })), [0, 0]);
  assert.deepEqual(run(ev('keydown', out, { key: 's', ctrlKey: true })), [1, 1]);   // Ctrl+S：哪里按都拦
  assert.deepEqual(run(ev('keydown', out, { key: 'a' })), [0, 0]);   // 正文外面（右栏搜资产）：不管
  assert.deepEqual(run(ev('paste', {})), [0, 0]);   // 落在不是元素的地方：不管
  s.btn().attrs.onclick();   // 点了另存：放开，都不拦
  assert.deepEqual(run(ev('keydown', ta, { key: 'a' })), [0, 0]);
  assert.deepEqual(run(ev('keydown', ta, { key: 's', ctrlKey: true })), [0, 0]);   // 存稿照写稿页自己的
});

/* 11-28 他说「为什么不能切换自由模式，应该可以切，至少不能改而已」：左上角两种写法锁着也能切，只换着看 */
test('锁着能切分镜模式、自由模式：左上角不锁，点了另存、另存成了也不锁；「带入分镜文字」带 data-ins（锁着藏起来）', async () => {
  const s = page(BASE);
  await s.F.init();
  assert.equal(s.locks.get('#editor-mode').inert, false);
  s.F.paint();
  assert.equal(s.locks.get('#editor-mode').inert, false);
  s.btn().attrs.onclick();
  assert.equal(s.locks.get('#editor-mode').inert, false);
  s.F.made({ 名: '11_改1.txt' });
  assert.equal(s.locks.get('#editor-mode').inert, false);
  assert.match(fs.readFileSync(SAVE_FILE, 'utf8'), /id: 'importStructured', class: 'mini-b', 'data-ins': ''/);
});
test('锁上、放开的那一下重摆「交给 AI 写完」（锁着灰掉）；每秒的 paint 没变不重摆', async () => {
  const s = page(BASE);
  await s.F.init();
  assert.equal(s.calls.fin, 1);
  s.F.paint(); s.F.paint();
  assert.equal(s.calls.fin, 1);
  s.btn().attrs.onclick();   // 点另存：放开
  assert.equal(s.calls.fin, 2);
  const t = page({ ...BASE, 出过片: false, 片: [], 下一版: '' });   // 没出过片的：不管
  await t.F.init();
  assert.equal(t.calls.fin, 0);
});
test('交给 AI 写完（公用/写稿写完.js）：出过片锁着灰掉，换到自由模式也不亮；放开了照常亮', async () => {
  let locked = true;
  const el = () => { const set = new Set(); return { inert: false, disabled: false, title: '', dataset: {}, has: c => set.has(c), classList: { toggle: (c, on) => { if (on) set.add(c); else set.delete(c); } }, replaceChildren() {} }; };
  const els = { '#sheet': el(), '#editor-mode': el(), '#sendNotes': el(), '#finBtn': el() };
  const box = {
    $: q => els[q] || null, h: () => ({}), setAsk() {}, JOBS: { live: [] }, READY: true, RECOVERY_PENDING: false, MODE: '自由', DOC: { shotsPre: [], event: '', keep: '', basic: [] },
    PromptDraft: { isLook: () => false }, FLOW: null, Core: { isPF: () => false, scriptFinal: () => true }, SEGDIR: '第1段', STEM: '11', PJ: '试', HOME: 'h', BOM: /^\uFEFF/,
    FS: { text: async () => ({ text: JSON.stringify({ 场: [{ 段: '1', 剧本定稿: 1 }] }) }), stat: async () => ({ mtime: 0 }) },
    Filmed: { on: () => locked },
  };
  box.window = box;
  vm.createContext(box);
  const FIN_FILE = path.join(__dirname, '..', '公用', '写稿写完.js');
  vm.runInContext(fs.readFileSync(FIN_FILE, 'utf8'), box, { filename: FIN_FILE });
  const b = els['#finBtn'];
  await box.Finish.init();
  assert.equal(b.disabled, true); assert.equal(b.has('dian'), false);
  locked = false;   // 点了另存
  box.Finish.paint();
  assert.equal(b.disabled, false); assert.equal(b.has('dian'), true);
});
function switcher(locked) {   // 写稿交互.js 的 switchMode：锁着的只换着看
  const calls = { save: 0, touch: 0, render: 0, toast: [] };
  const box = { READY: true, MODE: '分镜', DOC: { shots: [] }, FREE: '', LASTF: 1, LAST: 1, Filmed: { on: () => locked, pending: () => '' } };
  box.window = box;
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(SAVE_FILE, 'utf8'), box, { filename: SAVE_FILE });
  Object.assign(box, {   // 写稿交互.js 自己也有 renderShotEditor：跑完再换成记一笔
    save: async () => { calls.save++; return true; }, touch: () => { calls.touch++; }, renderShotEditor: () => { calls.render++; },
    collect: () => box.DOC, freeText: () => '自由稿的字', closeAt() {}, setAsk() {}, paintMarks() {}, renderNotes() {}, toast: t => calls.toast.push(t),
  });
  return { box, calls };
}
test('切写法：锁着的只换着看（不存、不记恢复草稿）；没锁的照旧先存、切完再存', async () => {
  const look = switcher(true);
  await look.box.switchMode('自由');
  assert.equal(look.box.MODE, '自由');
  assert.equal(look.calls.render, 1);
  assert.equal(look.calls.save, 0); assert.equal(look.calls.touch, 0);
  await look.box.switchMode('分镜');   // 切回来：自由稿的字记着，照旧不存
  assert.equal(look.box.MODE, '分镜'); assert.equal(look.box.FREE, '自由稿的字');
  assert.equal(look.calls.render, 2); assert.equal(look.calls.save, 0); assert.equal(look.calls.touch, 0);
  const edit = switcher(false);
  await edit.box.switchMode('自由');
  assert.equal(edit.box.MODE, '自由');
  assert.equal(edit.calls.save, 2); assert.equal(edit.calls.touch, 1);
});

test('写稿页：插入、挂上的钮都带 data-ins（锁着藏起来），看图那一格的「插入」也带；insertFromRail 锁着拦下', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '项目管理_写稿试用.html'), 'utf8');
  const btns = src.match(/h\('button', \{[^}]*insertFromRail\(a\)[^}]*\}/g) || [];
  assert.equal(btns.length, 4);
  for (const b of btns) assert.match(b, /'data-ins': ''/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', '公用', '写稿看图.js'), 'utf8'), /'data-ins': '', title: '放到稿子里光标停的地方'/);
  assert.match(fs.readFileSync(FILE, 'utf8'), /\.filmed-ro \[data-ins\]\{display:none!important\}/);
  const fn = src.match(/\nfunction insertFromRail\(a\) \{[\s\S]*?\n\}\n/)[0];
  const run = locked => {
    const box = { Filmed: { on: () => locked }, toasts: [], ins: [], LASTF: { isConnected: true, selectionStart: 1, selectionEnd: 1 }, LAST: null, isVoice: () => false };
    box.toast = t => box.toasts.push(t); box.insertAsset = (a, w) => box.ins.push(a);
    vm.createContext(box); vm.runInContext(fn + 'insertFromRail({ path: \'a.png\' });', box);
    return box;
  };
  const on = run(true);
  assert.deepEqual(on.ins, []);
  assert.match(on.toasts[0], /出过片，原稿不能改/);
  const off = run(false);
  assert.equal(off.ins.length, 1); assert.deepEqual(off.toasts, []);
});

test('post：带着这一页的字和写稿资料 POST 到 /api/filmed（问的是出过片的那一版）', async () => {
  const { F, calls, cur } = page(BASE);
  await F.init();
  cur.post = { status: 200 };
  assert.equal(await F.post('新字', { 写法: '分镜' }), cur.post);
  const [url, opts] = calls.fetch.at(-1);
  assert.equal(url, '/api/filmed?p=' + encodeURIComponent('试') + '&s=1&n=11.txt');
  assert.equal(opts.method, 'POST');
  assert.equal(opts.headers['X-Antou'], '1');
  assert.deepEqual(JSON.parse(opts.body), { text: '新字', side: { 写法: '分镜' } });
});

test('made：另存成了，这一页换成新的一版接着写：retarget、流水线顶上那一行换名字、全放开、横条拿掉', async () => {
  const s = page(BASE);
  await s.F.init();
  s.btn().attrs.onclick();   // 点另存
  s.F.made({ 名: '11_改1.txt' });
  assert.deepEqual(s.calls.retarget, [['11_改1.txt', OPEN]]);
  assert.deepEqual(s.calls.retitle, [['11.txt', '11.txt'], ['11.txt', '11_改1.txt']]);   // 点另存那一下先叫一回（流水线「进去看」开的：顶上「只能看」换成「另存」，11-24），存成了再换名字
  assert.equal(s.F.pending(), ''); assert.equal(s.F.on(), false); assert.equal(s.F.base(), '');
  assert.deepEqual(s.locked(), lockOpen);
  assert.equal(s.bar(), undefined);
  assert.ok(s.calls.ask && s.calls.send && s.calls.fin);
  assert.match(s.calls.toast.at(-1), /另存成「11 改1」了：原稿「11」和它出的样片都不动/);
  s.F.paint();   // 之后每秒照常：不再锁
  assert.deepEqual(s.locked(), lockOpen);
});

test('made：网址带 fork=1 开的，顶上那一行一开始就写着下一版，名字没变不改；改了名（miss 以后）照改', async () => {
  const s = page(BASE, { hash: '#open=x&fork=1' });
  await s.F.init();
  s.F.made({ 名: '11_改1.txt' });
  assert.deepEqual(s.calls.retitle, []);
  const t = page(BASE, { hash: '#open=x&fork=1' });
  await t.F.init();
  t.cur.f = { ...BASE, 下一版: '11_改2.txt' };
  await t.F.miss('「11_改1.txt」刚有了：刷新再试');
  t.F.made({ 名: '11_改2.txt' });
  assert.deepEqual(t.calls.retitle, [['11_改1.txt', '11_改2.txt']]);
});

test('miss：名字被占了照新排的名字接着另存；另存不了的锁回去；不算出过片了的全放开', async () => {
  const s = page(BASE);
  await s.F.init();
  s.btn().attrs.onclick();
  s.cur.f = { ...BASE, 下一版: '11_改2.txt' };
  await s.F.miss('「11_改1.txt」刚有了：刷新再试');
  assert.match(s.F.pending(), /11 改2/);
  assert.deepEqual(s.locked(), pendLocked);
  assert.equal(s.calls.toast.at(-1), '没另存成：「11_改1.txt」刚有了：刷新再试');
  assert.match(s.calls.status.at(-1), /你写的留在浏览器里/);
  s.cur.f = { ...BASE, 在出: true, 下一版: '', 不能另存: '这一版正在出片：出完再另存成新的一版' };
  await s.F.miss('这一版正在出片');
  assert.equal(s.F.pending(), ''); assert.equal(s.F.on(), true);
  assert.deepEqual(s.locked(), allLocked);
  const g = page(BASE);
  await g.F.init();
  g.btn().attrs.onclick();
  g.cur.f = { ...BASE, 出过片: false, 片: [], 下一版: '' };
  await g.F.miss('这一版还没出片，直接改就行');
  assert.equal(g.F.pending(), ''); assert.equal(g.F.on(), false);
  assert.deepEqual(g.locked(), lockOpen);
  assert.ok(g.calls.ask && g.calls.send && g.calls.fin);
  assert.equal(g.bar(), undefined);
});

test('照审片批注另存、按批注改提示词做完：换到另存的那一版，没存上的字跟过去；没成的、别的条的不换', async () => {
  const { F, box, store, calls } = page({ ...BASE, 批注: ['成片/第1段/11_批注.md'] });
  await F.init();
  store.set('xiegao:draft:' + OPEN, '没存上的字');
  assert.equal(F.done({ 事: KIND, 状态: '没成', 名: '11.txt' }), false);
  assert.equal(F.done({ 事: KIND, 状态: '做完', 名: '12_改1.txt' }), false);   // 别的一条
  assert.equal(F.done({ 事: '另写一种', 状态: '做完', 名: '11_改1.txt' }), false);
  assert.equal(F.done({ 事: KIND, 状态: '做完', 名: '11_改1.txt', 结果: '改好了' }), true);
  assert.equal(box.location.hash, 'open=' + ['项目', '试', '提示词', '第1段', '11_改1.txt'].map(encodeURIComponent).join('/'));
  assert.equal(store.get('xiegao:draft:项目/试/提示词/第1段/11_改1.txt'), '没存上的字');
  assert.equal(store.has('xiegao:draft:' + OPEN), false);
  assert.deepEqual(calls.retitle, [['11.txt', '11_改1.txt']]);
  assert.equal(F.done({ 事: '按批注改提示词', 状态: '做完', 名: '11_改1.txt' }), true);   // 按批注改的另存也照旧换
});

/* ---------- 写稿页存稿（公用/写稿交互.js 的 saveEditor）：另存还没存成的走 Filmed.post；服务回 422 不存、不挡着离开 ---------- */
function saver({ pend = '', base = null } = {}) {
  const calls = { post: [], made: [], miss: [], draft: [], status: [], remember: 0, conflict: 0 };
  const store = new Map([['k', '恢复草稿']]);
  const res = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => typeof body === 'string' ? body : JSON.stringify(body), json: async () => body });
  const box = {
    READY: true, CONFLICT: false, RECOVERY_PENDING: false, PULLING: false, SAVE_PROMISE: null, AGAIN: false, SAVING: false, SAVE_RETRY: false,
    VER: 0, SAVEDVER: 0, LASTTEXT: '原文', MTIME: 1, SIDE_MT: 1, SIDE: { 挂图: {} }, BASE_EDITOR: { 写法: '分镜' }, SAVED_AT: null, ST: 0,
    SNAP: { 写法: '分镜' }, TEXT: '原文', next: null, HDR: {},
    editorSnapshot: () => JSON.parse(JSON.stringify(box.SNAP)), activeText: () => box.TEXT, editorPart: s => ({ 写法: s.写法 }),
    dirty: () => box.VER !== box.SAVEDVER, api: () => '/api/fs/x?draft', PROMPT: [], save: () => {},
    fetch: async (url, opts) => { calls.draft.push(JSON.parse(opts.body)); return box.next; },
    rememberDraft: () => { calls.remember++; }, setStatus: (t, err) => calls.status.push([t, !!err]),
    savedText: () => '已保存', draftKey: () => 'k', structuredClone,
    localStorage: { getItem: k => store.get(k) || null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
    clearTimeout() {}, setTimeout() {},
    Filmed: {
      on: () => false, pending: () => box.pend ? '还没另存成「11 改1」' : '', base: () => base || JSON.stringify({ 写法: '分镜' }),
      post: async (text, side) => { calls.post.push({ text, side }); return box.next; },
      made: r => { calls.made.push(r); box.pend = ''; }, miss: async m => { calls.miss.push(m); }, hit: async () => {},
    },
    pend,
  };
  box.window = box;
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(SAVE_FILE, 'utf8'), box, { filename: SAVE_FILE });
  box.reportConflict = () => { calls.conflict++; };   // 写稿交互.js 自己也有一个（要摆冲突条），换成记一笔
  return { box, calls, store, res };
}
test('存稿：另存还没存成、没改过（和点另存那一刻一样）不存，也不另存', async () => {
  const { box, calls } = saver({ pend: '11_改1.txt' });
  assert.equal(await box.saveEditor(), true);
  assert.deepEqual(calls.post, []); assert.deepEqual(calls.draft, []);
});
test('存稿：另存还没存成，拨了合并、分区这类（没打字，写稿资料变了）也算改过，走另存', async () => {
  const { box, calls, res } = saver({ pend: '11_改1.txt' });
  box.SNAP = { 写法: '分镜', 镜头写法: '合并' }; box.TEXT = '换了写法的字';
  box.next = res(200, { 名: '11_改1.txt', side: { 写法: '分镜', 镜头写法: '合并' }, mtime: 5, sideMtime: 6 });
  assert.equal(await box.saveEditor(), true);
  assert.deepEqual(calls.post, [{ text: '换了写法的字', side: { 写法: '分镜', 镜头写法: '合并' } }]);
  assert.equal(calls.made.length, 1);
});
test('存稿：另存还没存成、改了字：POST 另存，成了换成新的一版接着记（字、修改时间、写稿资料）', async () => {
  const { box, calls, store, res } = saver({ pend: '11_改1.txt' });
  box.VER = 1; box.TEXT = '新字';
  box.next = res(200, { 名: '11_改1.txt', side: { 写法: '分镜', 挂图: {} }, mtime: 9, sideMtime: 10 });
  assert.equal(await box.saveEditor(), true);
  assert.deepEqual(calls.post, [{ text: '新字', side: { 写法: '分镜' } }]);
  assert.deepEqual(calls.draft, []);   // 不走普通存稿
  assert.deepEqual(calls.made.map(r => r.名), ['11_改1.txt']);
  assert.equal(box.LASTTEXT, '新字'); assert.equal(box.MTIME, 9); assert.equal(box.SIDE_MT, 10);
  assert.equal(box.SAVEDVER, 1);
  assert.equal(store.has('k'), false);
});
test('存稿：提示词、素材都没变（服务回 422）：不存、不挡着离开，说一句；恢复草稿清掉', async () => {
  const { box, calls, store, res } = saver({ pend: '11_改1.txt' });
  box.VER = 3; box.next = res(422, '提示词和素材都和出过片的「11.txt」一样：一处没改的不存成新的一版。改了提示词或换了素材再存');
  assert.equal(await box.saveEditor(), true);
  assert.equal(box.SAVEDVER, 3);
  assert.deepEqual(calls.made, []);
  assert.deepEqual(calls.status.at(-1), ['提示词和素材都和出过片的「11.txt」一样：一处没改的不存成新的一版。改了提示词或换了素材再存', true]);
  assert.equal(store.has('k'), false);
  assert.equal(box.LASTTEXT, '原文');   // 文件没动：照旧拿它当底
  const after = saver();   // 另存出来的一版改回原样：普通存稿回 422，一样处理
  after.box.VER = 2; after.box.next = after.res(422, '一样');
  assert.equal(await after.box.saveEditor(), true);
  assert.equal(after.box.SAVEDVER, 2);
  assert.equal(after.calls.draft.length, 1);
});
test('存稿不留历史记录（12-08 他定：没出片之前不存）：存稿的请求里不带 archive', async () => {
  const { box, calls, res } = saver();
  box.VER = 1; box.TEXT = '改了字'; box.next = res(200, { side: { 写法: '分镜', 挂图: {} }, mtime: 2, sideMtime: 3 });
  assert.equal(await box.saveEditor(), true);
  assert.equal(calls.draft.length, 1); assert.equal('archive' in calls.draft[0], false); assert.equal('archiveOnlyChanged' in calls.draft[0], false);
});
test('请 AI 批（12-08）：不留历史记录：上一轮的 AI 批注送回收站（老服务不会送就删掉），字不另存一版', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '项目管理_写稿试用.html'), 'utf8');
  const fn = src.match(/\nasync function askAI\(\) \{[\s\S]*?\n\}\n/)[0];
  const run = async (notes, svc) => {
    const box = { AI: { busy: false }, READY: true, LASTTEXT: '现在的字', HIST: ['历史记录'], STEM: '1-2', NOTESF: ['提示词', '第1段', '1-2_AI批注.md'], OPENPATH: 'x', ST: 0,
      NOTES: [], NOTES_MT: 0, NOTES_SUM: '', writes: [], moves: [], removes: [], posts: [], HDR: { 'X-Antou': '1' } };
    Object.assign(box, {
      $$: () => [{ value: '有字' }], evName: () => '生成目标', isPe: () => true, toast() {}, setAsk() {}, clearTimeout() {}, save: async () => true, stampNow: () => '20261130-120000',
      api: (parts, q) => '/api/fs/' + parts.join('/') + (q || ''), fetch: async (url, opts) => { box.posts.push([url, JSON.parse(opts.body)]); return svc; },
      FS: { write: async (p, t) => { box.writes.push([p.join('/'), t]); }, move: async (a, b) => { box.moves.push(b.join('/')); }, remove: async p => { box.removes.push(p.join('/')); } }, has: async () => notes,
      renderNotes() {}, paintMarks() {}, tellAI: async () => ({ online: true }), showRail() {}, paintAi() {}, paintSteps() {},
    });
    vm.createContext(box); vm.runInContext(fn + 'globalThis.p = askAI();', box); await box.p;
    return box;
  };
  const none = await run(false, null);
  assert.deepEqual([none.writes, none.moves, none.removes, none.posts], [[], [], [], []]);
  const sent = await run(true, { ok: true, json: async () => ({ 送走: ['1-2_AI批注.md'], 没送走: [] }) });
  assert.deepEqual(sent.posts, [['/api/fs/提示词/第1段?recycle', { names: ['1-2_AI批注.md'] }]]);
  assert.deepEqual([sent.writes, sent.moves, sent.removes], [[], [], []]);
  const old = await run(true, { ok: false, status: 405, json: async () => ({}) });   // 老服务：不会送，直接删
  assert.deepEqual(old.removes, ['提示词/第1段/1-2_AI批注.md']); assert.deepEqual([old.writes, old.moves], [[], []]);
});
test('存稿：另存撞上名字刚被占（409）：交给 Filmed.miss，字记进恢复草稿，这回没存上', async () => {
  const { box, calls, res } = saver({ pend: '11_改1.txt' });
  box.VER = 1; box.next = res(409, '「11_改1.txt」刚有了：刷新再试');
  assert.equal(await box.saveEditor(), false);
  assert.deepEqual(calls.miss, ['「11_改1.txt」刚有了：刷新再试']);
  assert.equal(calls.remember, 1); assert.equal(calls.conflict, 0);
  assert.equal(box.SAVEDVER, 0);
  const plain = saver();   // 不是另存：409 照旧当冲突
  plain.box.VER = 1; plain.box.next = plain.res(409, '冲突');
  assert.equal(await plain.box.saveEditor(), false);
  assert.equal(plain.calls.conflict, 1); assert.deepEqual(plain.calls.miss, []);
});

'use strict';
/* 流水线/审片弹窗.js（2026-11-22 他定：审片改成提示词那一步每条上的弹窗，只摆这一条出的样片；「这条不要了」移进历史记录） */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const TOOLS = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(TOOLS, f), 'utf8');
const P = (key, ...more) => ({ key, name: more.length ? more[more.length - 1] : key, vers: [key, ...more], label: key });

/* 一页：成片里 here（名字 → 修改时间）、历史记录里 hist（名字 → 修改时间）、成片文件夹里还有 extra（批注、截图） */
function page({ here = {}, hist = {}, extra = [], jobs = [], sel = null, moveFail = null, v = 27, pairs = { 提示词: [], 片: [], 挪了: [], 没挪: [] }, pairsFail = '', saveErr = '' } = {}) {
  const log = [], els = [];
  const el = (tag, attrs, ...kids) => ({ tag, attrs: attrs || {}, children: kids.flat(Infinity).filter(x => x != null), listeners: {}, removed: false,
    addEventListener(t, fn) { this.listeners[t] = fn; }, remove() { this.removed = true; log.push(['收起', tag]); } });
  const ctx = {
    URLSearchParams, TextEncoder, TextDecoder, Map, Set, console,
    h: (tag, attrs, ...kids) => { const x = el(tag, attrs, ...kids); els.push(x); return x; },
    toast: (t, k) => log.push(['提示', t, k || '']), closePop: () => {}, hideHov: () => {}, icon: () => null,
    SHELL: null, F: { name: '试验' }, PAGE: { sides: w => log.push(['重读', [...w].join()]) },
    refresh: async () => { log.push(['刷新']); },
    clipsOf: () => ({ vids: Object.keys(here), all: new Set([...Object.keys(here), ...extra]), time: new Map(Object.entries(here)) }),
    shotRecOf: () => null,
    HistView: { clips: () => ({ items: Object.entries(hist).map(([name, mtime]) => ({ name, mtime, stamp: /__\d{8}-\d{6}/.test(name) ? 'x' : '' })) }), drop: () => log.push(['历史记录重读']) },
    document: { body: { append: x => log.push(['盖上', x.attrs.class]), classList: { add: c => log.push(['加', c]), remove: c => log.push(['去', c]) } } },
    AI: { jobs }, jobLive: () => true, segName: s => '第' + s + '段', at: parts => parts.join('/'),
    lister: () => { const fn = async () => [...Object.keys(here), ...extra].map(name => ({ name, kind: /截图$/.test(name) ? 'directory' : 'file' })); fn.failed = false; return fn; },
    FS: { move: async (a, b) => { if (moveFail && moveFail(a)) throw new Error(moveFail(a)); log.push(['挪', a, b]); } },
    touch: () => log.push(['改了流水线']), flush: async () => { ctx.F.err = saveErr; log.push(['存流水线']); },   // saveErr：流水线没存上（11-27 定稿用）
    LINK: { v, req: async (m, u) => { log.push(['叫服务', m, decodeURIComponent(u)]); if (pairsFail) throw new Error(pairsFail); return { json: async () => pairs }; } },   // 同进同出（11-26）：/api/pairs
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['公用/核心.js', '公用/样片归属.js', '流水线/审片弹窗.js']) vm.runInContext(read(f), ctx, { filename: f });
  const s = { 段: '3-4', 选定: sel || {} };
  return { ctx, log, els, s, RP: ctx.ReviewPop };
}
const L = [P('11-12.txt', '11-12_改1.txt', '11-12_改2.txt'), P('11-13.txt', '11-13_改1.txt', '11-13_改2.txt'), P('8-9.txt', '8-9_改1.txt', '8-9_改2.txt')];
const plain = x => JSON.parse(JSON.stringify(x));   // 审片弹窗.js 在另一个 vm 里跑：它给的数组比之前先换成这边的
const srcOf = els => { const f = els.find(x => x.tag === 'iframe'); return f ? new URLSearchParams(f.attrs.src.split('?')[1]) : null; };

test('只摆这一条出的样片：几版出的、历史记录里的都算，别的提示词的、删掉那一版的（带时间）不算', () => {
  const { RP, s } = page({ here: { '11-13_改2.mp4': 5, '11-13_改2_2.mp4': 9, '11-12_改1.mp4': 3, '8-9_改2.mp4': 1 }, hist: { '11-13_改1.mp4': 2, '11-13.mp4': 1, '11-13_改2__20261122-101010.mp4': 4 } });
  assert.deepEqual(plain(RP.clipsFor(s, L[1], L).map(x => [x.vid, x.ver, x.old, x.mtime])), [
    ['11-13_改2.mp4', '11-13_改2.txt', false, 5], ['11-13_改2_2.mp4', '11-13_改2.txt', false, 9],
    ['11-13_改1.mp4', '11-13_改1.txt', true, 2], ['11-13.mp4', '11-13.txt', true, 1]]);
  assert.deepEqual(plain(RP.clipsFor(s, L[0], L).map(x => x.vid)), ['11-12_改1.mp4']);   // 最新一版（改2）没出片，改1 出的照样摆
});

test('「审片」：最新这一版没出片是灰的（前几版出过也灰）；出过片的说成片里、历史记录里各几条', () => {
  const none = page();
  const b0 = none.RP.btn(none.s, L[1], L);
  assert.equal(b0.attrs.disabled, true);
  assert.match(b0.attrs.title, /还没出片/);
  const prev = page({ here: { '11-13_改1.mp4': 3 }, hist: { '11-13.mp4': 1 } });
  const bp = prev.RP.btn(prev.s, L[1], L);
  assert.equal(bp.attrs.disabled, true, '最新一版（改2）没出片：前几版出过也灰掉（11-22 晚他定）');
  assert.match(bp.attrs.title, /「11-13\.txt」还没出片.*前几版/);
  const gone = page({ hist: { '11-13_改2.mp4': 4 } });
  assert.equal(gone.RP.btn(gone.s, L[1], L).attrs.disabled, false, '最新一版出的片审完收进历史记录了：照样能点');
  const one = page({ here: { '11-13_改2.mp4': 5 }, hist: { '11-13_改1.mp4': 2 } });
  const b1 = one.RP.btn(one.s, L[1], L);
  assert.equal(b1.attrs.disabled, false);
  assert.match(b1.attrs.title, /成片里 1 条、历史记录里 1 条/);
  assert.deepEqual(b1.children, ['审片']);
});

test('madeOf：最新这一版出的样片，成片、历史记录里的都算；前几版的、删掉那一版的（带时间）不算。提示词页筛选、标签照它（11-24）', () => {
  const a = page({ hist: { '11-13_改2.mp4': 4, '11-13_改1.mp4': 2 } });
  assert.deepEqual(plain(a.RP.madeOf(a.s, L[1], L).map(x => [x.vid, x.old])), [['11-13_改2.mp4', true]]);
  assert.equal(a.RP.btn(a.s, L[1], L).attrs.disabled, false, '和「审片」能不能点对得上');
  const b = page({ here: { '11-13_改1.mp4': 3 }, hist: { '11-13_改2__20261122-101010.mp4': 4 } });
  assert.deepEqual(plain(b.RP.madeOf(b.s, L[1], L)), []);
  assert.equal(b.RP.btn(b.s, L[1], L).attrs.disabled, true);
  const c = page({ here: { '11-13_改2.mp4': 5 }, hist: { '11-13_改2_2.mp4': 6 } });
  assert.deepEqual(plain(c.RP.madeOf(c.s, L[1], L).map(x => [x.vid, x.old])), [['11-13_改2.mp4', false], ['11-13_改2_2.mp4', true]]);
});

test('点开：先放成片里新的一版最后出的那条；网址带这一条的原稿名（k）、哪一版（pr）', () => {
  const { RP, s, els, log, ctx } = page({ here: { '11-13_改1.mp4': 9, '11-13_改2.mp4': 5, '11-13_改2_2.mp4': 7 } });
  RP.open(s, L[1], L);
  const q = srcOf(els);
  assert.deepEqual([q.get('p'), q.get('s'), q.get('v'), q.get('k'), q.get('pr'), q.get('old')], ['试验', '3-4', '11-13_改2_2.mp4', '11-13.txt', '11-13_改2.txt', null]);
  assert.equal(ctx.SHELL.attrs.class, 'wf-shell wf-rv');
  assert.ok(log.some(x => x[0] === '加' && x[1] === 'wf-covered'));
  assert.equal(typeof ctx.DESK_HOST.close, 'function');
  assert.equal(typeof ctx.DESK_HOST.retire, 'function');
  assert.equal(typeof ctx.SHELL.leave, 'function');   // 换页、换项目以前先存批注（流水线.js 的 go、pickProject）
});

test('成片里没有、只在历史记录里的：照样打开，网址带 old=1', () => {
  const { RP, s, els } = page({ hist: { '11-13_改1.mp4': 2 } });
  RP.open(s, L[1], L);
  const q = srcOf(els);
  assert.equal(q.get('v'), '11-13_改1.mp4');
  assert.equal(q.get('old'), '1');
});

const textOf = n => typeof n === 'string' ? n : Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' ? n.children.map(textOf).join('') : '';

test('「已出片」标签：审完收进历史记录的也算（11-24），全在历史记录里的写「片在历史记录」；成片里老名字的照旧标第几条；历史记录里的一版只写「已出片」（11-25）', () => {
  const { RP } = page();
  assert.equal(RP.tag([]), null);
  const hist = RP.tag([{ vid: '11-12_改5.mp4', old: true }]);
  assert.equal(textOf(hist), '已出片 · 片在历史记录');
  assert.match(hist.attrs.title, /11-12_改5\.mp4（在历史记录里）/);
  assert.equal(textOf(RP.tag([{ vid: '第3-4段_第14条_镜头1-5改6_样片480p.mp4', old: false }, { vid: '1-5_改6.mp4', old: true }])), '已出片 第14条');
  assert.equal(textOf(RP.tag([{ vid: '1-5.mp4', old: false }])), '已出片');
  const inHist = RP.tag([{ vid: '11-12_改5.mp4', old: true }], true);
  assert.equal(textOf(inHist), '已出片', '历史记录那一页那一排都是历史记录里的，不再写「片在历史记录」');
  assert.match(inHist.attrs.title, /^这一版出的样片：\n11-12_改5\.mp4（在历史记录里）$/);
});

test('历史记录里的一版「审片」（11-25）：没出过片是灰的；点开网址带 hp＝那一版的文件、v＝它出的头一条，不带 k、pr', () => {
  const { RP, s, els, ctx } = page();
  const it = { file: '历史记录/提示词/第3-4段/11-13_改1__20261120-101010.txt', label: '镜头11-13 改1', name: '11-13_改1__20261120-101010.txt' };
  const b0 = RP.oldBtn(s, it, []);
  assert.equal(b0.attrs.disabled, true);
  assert.equal(b0.attrs.title, '这一版没出过片');
  const b1 = RP.oldBtn(s, it, [{ vid: '11-13_改1.mp4', old: false, mtime: 9 }, { vid: '11-13_改1_2.mp4', old: true, mtime: 5 }]);
  assert.equal(b1.attrs.disabled, false);
  assert.match(b1.attrs.title, /成片里 1 条、历史记录里 1 条.*这一版的字/);
  b1.attrs.onclick();
  const q = srcOf(els);
  assert.deepEqual([q.get('p'), q.get('s'), q.get('v'), q.get('hp'), q.get('k'), q.get('pr'), q.get('old')], ['试验', '3-4', '11-13_改1.mp4', it.file, null, null, null]);
  assert.match(els.find(x => x.tag === 'iframe').attrs.title, /镜头11-13 改1/);
  assert.equal(typeof ctx.DESK_HOST.close, 'function');
  RP.oldBtn(s, it, [{ vid: '11-13_改1_2.mp4', old: true, mtime: 5 }]).attrs.onclick();
  assert.equal(srcOf(els.filter(x => x.tag === 'iframe').slice(-1)).get('old'), '1', '头一条在历史记录里：带 old=1');
});

test('收起：先问审片台（没存的批注先存上），它说不行就留着；收起以后重读', async () => {
  const { RP, s, els, log, ctx } = page({ here: { '11-13_改2.mp4': 5 } });
  RP.open(s, L[1], L);
  const frame = els.find(x => x.tag === 'iframe');
  let ok = false;
  frame.contentWindow = { DESK: { leave: async () => ok } };
  await ctx.DESK_HOST.close();
  assert.notEqual(ctx.SHELL, null, '审片台说不行：不收');
  ok = true;
  await ctx.DESK_HOST.close();
  assert.equal(ctx.SHELL, null);
  assert.equal(ctx.DESK_HOST, null);
  assert.ok(log.some(x => x[0] === '去' && x[1] === 'wf-covered'));
  assert.ok(log.some(x => x[0] === '刷新') && log.some(x => x[0] === '重读' && x[1] === '*'));
});

test('这条不要了：样片和它的批注、截图移进 历史记录/成片/第N段，名字不改；后期补的片子、别的版本的批注不动；选定跟着去掉', async () => {
  const { RP, s, log } = page({ here: { '11-13_改2.mp4': 5, '11-13_改2_后期补.mp4': 6, '11-13_改2_2.mp4': 7 }, extra: ['11-13_改2_批注.md', '11-13_改2_批注截图', '11-13_改2_2_批注.md'], sel: { '11-13.txt': '11-13_改2.mp4' } });
  assert.equal(await RP.retire(s, '11-13_改2.mp4'), '');
  assert.deepEqual(log.filter(x => x[0] === '挪').map(x => [x[1], x[2]]), [
    ['试验/成片/第3-4段/11-13_改2.mp4', '试验/历史记录/成片/第3-4段/11-13_改2.mp4'],
    ['试验/成片/第3-4段/11-13_改2_批注.md', '试验/历史记录/成片/第3-4段/11-13_改2_批注.md'],
    ['试验/成片/第3-4段/11-13_改2_批注截图', '试验/历史记录/成片/第3-4段/11-13_改2_批注截图']]);
  assert.deepEqual({ ...s.选定 }, {});
  assert.ok(log.some(x => x[0] === '改了流水线'));
  assert.deepEqual(plain(log.filter(x => x[0] === '叫服务')), [['叫服务', 'POST', '/api/pairs?p=试验&s=3-4']], '挪完片子叫本机服务理一遍（同进同出）');
  assert.doesNotMatch(log.filter(x => x[0] === '提示').at(-1)[1], /提示词/, '这一版还有片在成片里：提示词没动，不提');
});

test('这条不要了（11-26 同进同出）：本机服务把出它的提示词收进去了，说一声，沿用里它的几项去掉；服务挪不成、连不上的照实说；老服务不叫', async () => {
  const a = page({ here: { '8-9.mp4': 1 }, pairs: { 提示词: ['8-9.txt'], 片: [], 挪了: ['提示词/第3-4段/8-9.txt → 历史记录/提示词/第3-4段/8-9__20261126-160000.txt'], 没挪: [] } });
  a.s.沿用 = { '提示词/8-9.txt': 1, '白模/8-9.txt': 1, '样片/8-9.mp4': 1, '提示词/11-12.txt': 1 };
  assert.equal(await a.RP.retire(a.s, '8-9.mp4'), '');
  assert.deepEqual({ ...a.s.沿用 }, { '提示词/11-12.txt': 1 });
  assert.deepEqual(plain(a.log.filter(x => x[0] === '提示').at(-1)), ['提示', '「8-9.mp4」移进 历史记录 / 成片 / 第3-4段 了；出它的提示词 8-9.txt 也跟着进了 历史记录 / 提示词 / 第3-4段', '']);
  const b = page({ here: { '8-9.mp4': 1 }, pairs: { 提示词: [], 片: [], 挪了: [], 没挪: ['提示词「8-9.txt」：那里已经有同名的了'] } });
  assert.equal(await b.RP.retire(b.s, '8-9.mp4'), '');
  assert.match(b.log.filter(x => x[0] === '提示').at(-1)[1], /没跟上：提示词「8-9\.txt」：那里已经有同名的了/);
  const c = page({ here: { '8-9.mp4': 1 }, pairsFail: '本机服务出错 500' });
  assert.equal(await c.RP.retire(c.s, '8-9.mp4'), '', '片子挪好了就算挪好');
  assert.match(c.log.filter(x => x[0] === '提示').at(-1)[1], /出它的提示词没跟上（本机服务出错 500）/);
  const d = page({ here: { '8-9.mp4': 1 }, v: 26 });
  assert.equal(await d.RP.retire(d.s, '8-9.mp4'), '');
  assert.ok(!d.log.some(x => x[0] === '叫服务'), '本机服务还是老的：不叫');
});

test('这条不要了，挪不成的说为什么：已经不在了、AI 在用、剪映占着', async () => {
  const a = page({ here: { '1.mp4': 1 } });
  assert.match(await a.RP.retire(a.s, '2.mp4'), /已经不在成片里了/);
  const b = page({ here: { '1.mp4': 1 }, jobs: [{ 段: '3-4', 视频: '1.mp4' }] });
  assert.match(await b.RP.retire(b.s, '1.mp4'), /AI 正在照这条样片做事/);
  const c = page({ here: { '1.mp4': 1 }, moveFail: () => 'EBUSY: resource busy or locked' });
  assert.match(await c.RP.retire(c.s, '1.mp4'), /没移走：EBUSY.*剪映/);
  const d = page({ here: { '1.mp4': 1 }, moveFail: () => '那里已经有同名的了' });
  assert.doesNotMatch(await d.RP.retire(d.s, '1.mp4'), /剪映/);
});

/* ---------- 定稿（11-27 他要加回来：11-22 跟审片那一页一起拿掉的） ---------- */
test('定稿：记在这一场的「选定」（原稿名 → 样片名）、马上存；一条提示词只定一条，再定别的就换过去；撤回只撤这一条', async () => {
  const { RP, s, log } = page({ here: { '11-13_改2.mp4': 5, '11-13_改2_2.mp4': 7, '11-12_改1.mp4': 3 } });
  assert.equal(RP.finalOf(s, L[1]), '');
  assert.equal(await RP.final(s, L[1], '11-13_改2.mp4', true), '');
  assert.deepEqual({ ...s.选定 }, { '11-13.txt': '11-13_改2.mp4' });
  assert.deepEqual(log.map(x => x[0]), ['改了流水线', '存流水线']);
  assert.equal(RP.finalOf(s, L[1]), '11-13_改2.mp4');
  assert.equal(RP.finalOf(s, L[0]), '', '别的提示词不受影响');
  assert.equal(await RP.final(s, L[1], '11-13_改2_2.mp4', true), '');
  assert.deepEqual({ ...s.选定 }, { '11-13.txt': '11-13_改2_2.mp4' }, '再定另一条：换过去');
  assert.equal(await RP.final(s, L[1], '11-13_改2.mp4', false), '');
  assert.deepEqual({ ...s.选定 }, { '11-13.txt': '11-13_改2_2.mp4' }, '撤回的不是定稿那条：不动');
  assert.equal(await RP.final(s, L[1], '11-13_改2_2.mp4', false), '');
  assert.deepEqual({ ...s.选定 }, {});
});

test('定稿：只有留在成片里的能定；收进历史记录以后不再算定稿；老数据没有「选定」也能定', async () => {
  const a = page({ here: { '11-13_改2.mp4': 5 }, hist: { '11-13_改1.mp4': 2 } });
  assert.match(await a.RP.final(a.s, L[1], '11-13_改1.mp4', true), /不在成片里：留在成片里的才能定稿/);
  assert.deepEqual({ ...a.s.选定 }, {});
  assert.ok(!a.log.some(x => x[0] === '改了流水线'));
  const b = page({ hist: { '11-13_改2.mp4': 4 }, sel: { '11-13.txt': '11-13_改2.mp4' } });
  assert.equal(b.RP.finalOf(b.s, L[1]), '', '定稿的那条已经不在成片里');
  const c = page({ here: { '8-9.mp4': 1 } });
  delete c.s.选定;
  assert.equal(c.RP.finalOf(c.s, L[2]), '');
  assert.equal(await c.RP.final(c.s, L[2], '8-9.mp4', true), '');
  assert.deepEqual({ ...c.s.选定 }, { '8-9.txt': '8-9.mp4' });
});

test('定稿：流水线没存上就改回去、说为什么（别这边写着定稿、盘上没有）', async () => {
  const a = page({ here: { '11-13_改2.mp4': 5, '11-13_改2_2.mp4': 7 }, sel: { '11-13.txt': '11-13_改2.mp4' }, saveErr: '本机服务连不上' });
  assert.equal(await a.RP.final(a.s, L[1], '11-13_改2_2.mp4', true), '流水线没存上，这回没记：本机服务连不上');
  assert.deepEqual({ ...a.s.选定 }, { '11-13.txt': '11-13_改2.mp4' });
  assert.match(await a.RP.final(a.s, L[1], '11-13_改2.mp4', false), /没存上/);
  assert.deepEqual({ ...a.s.选定 }, { '11-13.txt': '11-13_改2.mp4' });
  const b = page({ here: { '8-9.mp4': 1 }, saveErr: '盘满了' });
  assert.match(await b.RP.final(b.s, L[2], '8-9.mp4', true), /盘满了/);
  assert.deepEqual({ ...b.s.选定 }, {});
});

test('「已定稿」标签：定稿的那条是这一版出的、还在成片里才标（实底的 fin）；别的照旧标「已出片」', () => {
  const { RP } = page();
  const fin = RP.tag([{ vid: '11-13_改2.mp4', old: false }, { vid: '11-13_改2_2.mp4', old: false }], false, '11-13_改2_2.mp4');
  assert.equal(textOf(fin), '已定稿');
  assert.equal(fin.attrs.class, 'fs-state fin');
  assert.match(fin.attrs.title, /^定稿的样片：11-13_改2_2\.mp4\n这一版出的样片：\n11-13_改2\.mp4\n11-13_改2_2\.mp4$/);
  assert.equal(textOf(RP.tag([{ vid: '第1-1段_第3条_提示词01改2_样片480p.mp4', old: false }], false, '第1-1段_第3条_提示词01改2_样片480p.mp4')), '已定稿 第3条', '老名字的写明第几条');
  const other = RP.tag([{ vid: '11-13_改1.mp4', old: false }], false, '11-13_改2.mp4');
  assert.equal(textOf(other), '已出片', '定稿的是别的一版出的：这一行照旧');
  assert.equal(other.attrs.class, 'fs-state ok');
  assert.equal(textOf(RP.tag([{ vid: '11-13_改2.mp4', old: true }], false, '11-13_改2.mp4')), '已出片 · 片在历史记录', '片在历史记录里：不算定稿');
  assert.equal(RP.tag([], false, '11-13_改2.mp4'), null);
});

test('定稿的那一版（11-28 他定：删不了、筛选里单独一栏「已定稿」）：finalHere 和「已定稿」标签同一套', async () => {
  const { RP, s } = page({ here: { '11-13_改2.mp4': 5, '11-13_改1.mp4': 3, '11-12_改1.mp4': 2 }, hist: { '11-13.mp4': 1 } });
  const prev = { ...L[1], name: '11-13_改1.txt', old: '11-13_改2.txt' };   // 前几版那一行（提示词.html 的 oldVer）
  const cur = RP.madeOf(s, L[1], L), pm = RP.madeOf(s, prev, L), same = (e, made) => !!RP.finalHere(s, e, made) === /已定稿/.test(textOf(RP.tag(made, false, RP.finalOf(s, e))));
  assert.equal(RP.finalHere(s, L[1], cur), '', '还没定稿');
  await RP.final(s, L[1], '11-13_改2.mp4', true);
  assert.equal(RP.finalHere(s, L[1], cur), '11-13_改2.mp4');
  assert.equal(RP.finalHere(s, prev, pm), '', '定稿的是改2 出的：改1 那一行照旧算已出片');
  assert.equal(RP.finalHere(s, L[0], RP.madeOf(s, L[0], L)), '', '别的提示词不受影响');
  assert.ok(same(L[1], cur) && same(prev, pm));
  await RP.final(s, L[1], '11-13_改1.mp4', true);
  assert.equal(RP.finalHere(s, L[1], cur), '');
  assert.equal(RP.finalHere(s, prev, pm), '11-13_改1.mp4', '定的是前一版出的：前一版那一行是定稿的');
  assert.ok(same(L[1], cur) && same(prev, pm));
  const h = page({ hist: { '11-13_改2.mp4': 4 }, sel: { '11-13.txt': '11-13_改2.mp4' } });
  assert.equal(h.RP.finalHere(h.s, L[1], h.RP.madeOf(h.s, L[1], L)), '', '定稿的那条收进了历史记录：不算');
});

test('弹窗给审片台的 DESK_HOST：从提示词那一行点开的能定稿（final 记到这一条名下）；历史记录里的一版不给', async () => {
  const a = page({ here: { '11-13_改2.mp4': 5 } });
  a.RP.open(a.s, L[1], L);
  assert.equal(typeof a.ctx.DESK_HOST.final, 'function');
  assert.equal(await a.ctx.DESK_HOST.final('11-13_改2.mp4', true), '');
  assert.deepEqual({ ...a.s.选定 }, { '11-13.txt': '11-13_改2.mp4' });
  const prev = page({ here: { '11-13_改1.mp4': 5 } });   // 前几版那一行（提示词.html 的 oldVer：照最新那一版的样子换成这一版，key 不变）
  prev.RP.open(prev.s, { ...L[1], name: '11-13_改1.txt', old: '11-13_改2.txt' }, L);
  assert.equal(await prev.ctx.DESK_HOST.final('11-13_改1.mp4', true), '');
  assert.deepEqual({ ...prev.s.选定 }, { '11-13.txt': '11-13_改1.mp4' }, '记在原稿名下，不是这一版的名字');
  const b = page();
  b.RP.oldBtn(b.s, { file: '历史记录/提示词/第3-4段/11-13_改1__20261120-101010.txt', label: '镜头11-13 改1', name: '11-13_改1__20261120-101010.txt' }, [{ vid: '11-13_改1.mp4', old: false, mtime: 9 }]).attrs.onclick();
  assert.equal(b.ctx.DESK_HOST.final, undefined);
});

test('这条不要了：定稿的那条移走，定稿跟着撤掉', async () => {
  const { RP, s } = page({ here: { '11-13_改2.mp4': 5 } });
  await RP.final(s, L[1], '11-13_改2.mp4', true);
  assert.equal(await RP.retire(s, '11-13_改2.mp4'), '');
  assert.deepEqual({ ...s.选定 }, {});
});

test('提示词那一页引了它；审片那一整页（第五步）删了', () => {
  assert.match(read('流水线/提示词.html'), /<script src="审片弹窗\.js"><\/script>/);
  assert.ok(!fs.existsSync(path.join(TOOLS, '流水线', '审片.html')));
  assert.doesNotMatch(read('流水线/流水线.js'), /\['审片', '五', '审片'\]/);
});

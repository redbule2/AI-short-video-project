'use strict';
/* 流水线/历史记录.js（HistView）：历史记录只展示有样片的版本，点「审片」（左边放片、右边那一版的字） */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const TOOLS = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(TOOLS, f), 'utf8');
const T = require('../公用/历史记录.js').ms;
const plain = x => JSON.parse(JSON.stringify(x));   // 另一个 vm 里造的：比之前换成这边的
const textOf = n => typeof n === 'string' ? n : Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' ? textOf(n.children) : '';
const all = (n, out = []) => { if (Array.isArray(n)) n.forEach(x => all(x, out)); else if (n && typeof n === 'object') { out.push(n); all(n.children, out); } return out; };
const tick = () => new Promise(r => setTimeout(r, 0));

/* 一页：dirs 是 { 项目里的文件夹: { 名字: 修改时间 } }；cur：提示词/第N段 里现在的几条；here：成片里（名字 → 修改时间） */
function page({ dirs = {}, cur = [], here = {} } = {}) {
  const cl = { vids: Object.keys(here), time: new Map(Object.entries(here)) };   // 流水线.js 的 clipsOf：读好了是同一个
  const ctx = {
    URLSearchParams, Map, Set, console, TextEncoder, TextDecoder,
    F: { name: '试验', names: new Map([['3-4', { set: new Set([...cur, '1-5_写稿.json']) }]]) },
    segName: s => '第' + s + '段', stemOf: n => n.replace(/\.[^.]+$/, ''),
    lister: () => async dir => Object.entries(dirs[dir] || {}).map(([name, mtime]) => ({ name, kind: 'file', mtime })),
    clipsOf: () => cl,
    nowName: (seg, o) => o, promptsOf: () => cur.map(n => ({ key: n, name: n })),
    h: (tag, attrs, ...kids) => ({ tag, attrs: attrs || {}, children: kids.flat(Infinity).filter(x => x != null) }),
    toast: () => {}, vpLabel: n => n,
    ReviewPop: {   // 它自己的测试在 审片弹窗_测试.cjs：这里只看给它的是哪几条
      tag: (made, inHist) => (made.length ? { tag: 'span', attrs: { class: 'fs-state ok', inHist }, children: ['已出片'] } : null),
      oldBtn: (s, it, items) => ({ tag: 'button', attrs: { disabled: !items.length, hp: it.file, vids: items.map(x => x.vid) }, children: ['审片'] }),
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['公用/核心.js', '公用/资产路径.js', '公用/样片归属.js', '公用/历史记录.js', '流水线/历史记录.js']) vm.runInContext(read(f), ctx, { filename: f });
  return { ctx, HV: ctx.HistView, s: { 段: '3-4' } };
}
const PD = '历史记录/提示词/第3-4段', CD = '历史记录/成片/第3-4段';
const DIRS = { [PD]: { '1-5__20261120-100000.txt': 1, '1-5__20261122-100000.txt': 1, '1-5_写稿__20261120-100000.json': 1, '2-1__20261121-000000.txt': 1 }, [CD]: { '1-5_3.mp4': T('20261119-090000'), '1-5_3_批注.md': 1 } };
const HERE = { '1-5_2.mp4': T('20261121-090000'), '1-5.mp4': T('20261123-090000') };
const rowsOf = v => all(v).filter(x => x.attrs && x.attrs['data-hist']).map(x => x.attrs['data-hist']);

test('先等两边读完，按钮的数、行和「审片」都只认有对应样片的版本', async () => {
  const { HV, s } = page({ dirs: DIRS, cur: ['1-5.txt'], here: HERE });
  assert.equal(HV.count(HV.prompts(s)), null);
  await tick();
  const c = HV.prompts(s), v = HV.promptView(s, c);
  assert.equal(HV.count(c), 2);
  assert.deepEqual(rowsOf(v), [PD + '/1-5__20261122-100000.txt', PD + '/1-5__20261120-100000.txt']);
  assert.match(textOf(v), /共 2 版/);
  assert.deepEqual(plain(all(v).filter(x => x.tag === 'button' && textOf(x) === '审片').map(b => [b.attrs.hp.split('/').pop(), b.attrs.disabled, b.attrs.vids])), [
    ['1-5__20261122-100000.txt', false, ['1-5_2.mp4']], ['1-5__20261120-100000.txt', false, ['1-5_3.mp4']]]);
  assert.equal(all(v).filter(x => x.attrs && x.attrs.class === 'fs-state ok' && x.attrs.inHist === true).length, 2);
  assert.equal(HV.prompts(s), c, '没变就复用');
  HV.drop();
  assert.equal(HV.count(HV.prompts(s)), null);
});

test('只有两版没出片的稿时显示零条，补进改1的片以后只显示改1', async () => {
  const name = '1-4_改1__20261212-190527.txt';
  const dirs = { [PD]: { '1-4__20261212-190527.txt': 1, [name]: 2, '1-4_写稿__20261212-190527.json': 3, '1-4_出片任务__20261212-190527.txt': 4 } };
  const { HV, s } = page({ dirs });
  HV.prompts(s);
  await tick();
  const c = HV.prompts(s);
  assert.equal(HV.count(c), 0);
  assert.deepEqual(rowsOf(HV.promptView(s, c)), []);
  assert.match(textOf(HV.promptView(s, c)), /还没有出过片的历史稿/);
  dirs[CD] = { '1-4_改1__20261212-190527.mp4': 1 };
  HV.drop(); HV.prompts(s);
  await tick();
  assert.deepEqual(rowsOf(HV.promptView(s, HV.prompts(s))), [PD + '/' + name]);
});

test('样片还没读好时不闪现没出片的旧版，目录读取出错时也不显示错误数字', async () => {
  const { HV, ctx, s } = page({ dirs: DIRS, cur: ['1-5.txt'], here: HERE }), ls = ctx.lister;
  ctx.lister = name => dir => dir === CD ? new Promise(() => {}) : ls(name)(dir);
  HV.prompts(s);
  await tick();
  const c = HV.prompts(s);
  assert.equal(HV.count(c), null);
  assert.deepEqual(rowsOf(HV.promptView(s, c)), []);
  assert.match(textOf(HV.promptView(s, c)), /正在看历史记录/);
  HV.drop();
  ctx.lister = () => Object.assign(async () => [], { failed: true });
  HV.prompts(s);
  await tick();
  assert.match(textOf(HV.promptView(s, HV.prompts(s))), /历史记录读不了/);
});

test('批注右栏同样只列本项目本段这条提示词出过片的历史版本，不把 1 和 10 混在一起', async () => {
  const html = read('项目管理.html'), begin = html.indexOf('async function historyView()');
  const it = { old: true, p: '试验', seg: '1', orig: '1.txt', name: '1__20261210-120000.txt', clips: ['1.mp4'] };
  const list = [it, { ...it, old: false }, { ...it, p: '其他' }, { ...it, seg: '2' }, { ...it, orig: '10.txt' }, { ...it, clips: [] }];
  const ctx = {
    S: { ed: { target: ['试验', '提示词', '第1段', '1.txt'], kind: 'prompt', entry: { seg: '1' } } },
    LINK: { req: async () => ({ json: async () => ({ list }) }) }, C: require('../公用/核心.js'), RE_VIDEO_PROMPT: require('../公用/核心.js').RE_VP,
    archiveOf: () => ({ dir: ['旧'], ext: '.txt', base: '1' }), fmtStamp: s => s,
    h: (tag, attrs, ...children) => ({ tag, attrs, children, append(x) { this.children.push(x); } }),
  };
  vm.runInNewContext(html.slice(begin, html.indexOf('async function compareVersion', begin)), ctx);
  const v = await ctx.historyView();
  assert.equal(all(v).filter(x => x.tag === 'button').length, 1);
  assert.match(textOf(v), /20261210-120000/);
});

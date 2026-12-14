// L2：卡片版剧本页的骨架（集数条、浮条、抽屉、插字条）
// 纯算法在 look.js 里测；页面那一半只读源码看几条约定（不跑 DOM）。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as L from '../../改编工作台/js/views/script/look.js';
import { kit } from './tools/公用.mjs';
kit();   // 软件的公用零件（公用/*.js）：页面里 index.html 先引好的那几样，h()、请求、弹窗都靠它们

const APP = path.resolve(import.meta.dirname, '..', '..', '改编工作台');
const read = (...p) => fs.readFileSync(path.join(APP, ...p), 'utf8');

describe('集数条的小黑签', () => {
  test('集号 + 集名 + 状态', () => {
    assert.equal(L.stripTip(6, '港务站不信', '还没写'), '第 6 集　港务站不信 · 还没写');
  });
  test('没起名、没状态：不写空的那一截', () => {
    assert.equal(L.stripTip(12, '', '定稿'), '第 12 集 · 定稿');
    assert.equal(L.stripTip(1, '  ', ''), '第 1 集');
    assert.equal(L.stripTip(2, null, null), '第 2 集');
  });
});

describe('集数条横着滚', () => {
  test('滚到正中间', () => {
    // 格子在 500，宽 28；看得见 300 宽；整条 2000 → 500 - (300-28)/2 = 364
    assert.equal(L.centerScrollLeft(500, 28, 300, 2000), 364);
  });
  test('不出两头', () => {
    assert.equal(L.centerScrollLeft(10, 28, 300, 2000), 0);
    assert.equal(L.centerScrollLeft(1990, 28, 300, 2000), 1700);
    assert.equal(L.centerScrollLeft(100, 28, 800, 600), 0);     // 放得下：不滚
  });
  test('两头淡出：哪头还有没露出来的', () => {
    assert.deepEqual(L.edgeFades(0, 300, 300), { l: false, r: false });
    assert.deepEqual(L.edgeFades(0, 300, 900), { l: false, r: true });
    assert.deepEqual(L.edgeFades(600, 300, 900), { l: true, r: false });
    assert.deepEqual(L.edgeFades(300, 300, 900), { l: true, r: true });
    assert.deepEqual(L.edgeFades(599, 300, 900), { l: true, r: false });   // 差一两个像素不算
  });
});

describe('浮条「＋ 加一条」加在谁后面', () => {
  const has = (id) => ['a', 'b', 'c'].includes(id);
  test('正在改的 → 最近碰过的 → 最后一条', () => {
    assert.equal(L.addAfterTarget('a', 'b', 'c', has), 'a');
    assert.equal(L.addAfterTarget(null, 'b', 'c', has), 'b');
    assert.equal(L.addAfterTarget(null, null, 'c', has), 'c');
  });
  test('最近碰过的那一条已经删了：跳过它', () => {
    assert.equal(L.addAfterTarget(null, 'gone', 'c', has), 'c');
  });
  test('一条都没有：null（加在最后，没有场就新建一场）', () => {
    assert.equal(L.addAfterTarget(null, null, null, has), null);
  });
});

describe('骨架的约定（读源码）', () => {
  const script = read('js', 'views', 'script.js');
  const eplist = read('js', 'views', 'script', 'eplist.js');
  const toolbar = read('js', 'views', 'script', 'toolbar.js');
  const css = read('css', 'script.css');

  test('页面的根是 div.g-sp（12-14 起带 g-，和软件的零件分开），不再用三栏的 .cols / .col--left；抽屉开着 = has-side（旧的 no-right 不用了）', () => {
    assert.match(script, /h\('div', \{ class: 'g-sp' \}/);
    assert.match(script, /class: 'sp-side col--right'/);
    assert.ok(!/class: 'cols'|col--left|'no-right'/.test(script + eplist));
    assert.match(script, /classList\.toggle\('has-side'/);
  });

  test('抽屉每次进这一页都收着：不再从 prefs 读「上次开着」', () => {
    assert.ok(!script.includes("'script:right'"));
    assert.match(script, /V\.rightOpen = false;/);
  });

  test('字号：小 14 / 中 15 / 大 17，设在页面根上', () => {
    assert.match(script, /const FS = \{ 小: '14px', 中: '15px', 大: '17px' \}/);
    assert.match(script, /sp\.style\.setProperty\('--script-fs'/);
  });

  test('浮条不再算时长和条数（打字时 150ms 调一次，要轻）', () => {
    assert.ok(!/episodeStats|fmtDuration/.test(toolbar));
    assert.match(toolbar, /class: 'sp-dock', role: 'toolbar', 'aria-label': '剧本工具条'/);
  });

  test('插字条：头像按钮 + 画面 / 字幕 / 音效；不再有人名牌、△ 按钮、字号', () => {
    assert.ok(!/namecard|insbtn|data-fs|dataset: \{ fs/.test(toolbar));
    for (const ins of ["'△ '", "'字幕：'", "'音效：'"]) assert.ok(toolbar.includes(ins), ins);
    assert.match(toolbar, /class: \['av', who\.get\(n\)/);
  });

  test('集数条：nav.ep-strip > button.ep-all + div.ep-cells[role=listbox] > button.ep-cell[role=option]', () => {
    assert.match(eplist, /h\('nav', \{ class: 'ep-strip', 'aria-label': '集数' \}/);
    assert.match(eplist, /class: 'ep-cells', role: 'listbox'/);
    assert.match(eplist, /class: 'ep-cell', type: 'button', role: 'option'/);
    assert.match(eplist, /class: 'ep-row'/);       // 弹层里还是旧的那一行
  });

  test('骨架的样式只用变量；字重 600 不出现；纸面底写 var(--sheet)', () => {
    const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.deepEqual([...body.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g)].map((m) => m[0]), []);
    assert.ok(!/font-weight:\s*600|\b600 \d/.test(body));
    // 700 只跟着宋体（标题、数字牌）
    for (const m of body.matchAll(/font:\s*700[^;]*;/g)) assert.match(m[0], /var\(--font-head\)/, m[0]);
    for (const sel of ['.sp-dock {', '.ep-pop {', '.ep-cell.is-w {']) {
      const i = body.indexOf(sel);
      assert.ok(i >= 0, sel);
      assert.match(body.slice(i, body.indexOf('}', i)), /background: var\(--sheet\)/, sel);
    }
  });
});

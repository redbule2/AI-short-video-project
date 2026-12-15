// 公用/分屏.js 的算法（Screens.paginate、Screens.slotOf、Screens.levelOf）：给一串卡片本来的高度 → 每一屏是哪几张、每张撑到多高、
// 每一屏的头要推多少、末尾补多少空白。纯函数，不碰页面；页面上真滚、真翻的那一套在 tools/seam-browser 的 screens 那一组。
//   node --test 通用工具/测试/改编工作台/screens.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const SRC = new URL('../../公用/分屏.js', import.meta.url);
const S = require(fileURLToPath(SRC));
const { paginate, slotOf, levelOf } = S;

// 分集剧本页 1856×992 那样：滚动的盒子 700 高，顶上粘着的场景头 46，底下浮条让 68，卡片之间 10 → A = 586，slot = 188
const BASE = { H: 700, top: 46, bottom: 68, per: 3, gap: 10 };
const groups = (r) => r.screens.map((s) => [s.first, s.last]);

describe('一张卡片最少多高（slot）', () => {
  test('一屏三张：(A − 2×gap) / 3，取整', () => {
    assert.deepEqual(slotOf(586, 3, 10), { per: 3, slot: 188 });
  });
  test('窗口矮了：不到 120 就少放一张，还不够再少一张', () => {
    assert.deepEqual(slotOf(370, 3, 10), { per: 2, slot: 180 });   // 三张只有 116，不到 120
    assert.deepEqual(slotOf(380, 3, 10), { per: 3, slot: 120 });   // 正好 120 还算三张
    assert.deepEqual(slotOf(216, 3, 10), { per: 1, slot: 216 });
    assert.deepEqual(slotOf(80, 3, 10), { per: 1, slot: 80 });     // 只剩一张也照实给
    assert.deepEqual(slotOf(-20, 3, 10), { per: 1, slot: 0 });
  });
});

describe('水位（一屏里不够高的卡片撑到多高）', () => {
  test('三张短的：撑到一样高，正好一屏（不超过 slot）', () => {
    assert.equal(levelOf([117, 117, 84], [], 566, 188), 188);
  });
  test('一张高的 + 两张短的：短的撑到正好填满', () => {
    assert.equal(levelOf([275, 84, 117], [], 566, 188), 145);   // 275 + 145.5 × 2 = 566
  });
  test('只放得下两张：各撑到 slot，不往上多撑（下面留空）', () => {
    assert.equal(levelOf([150, 150], [], 576, 188), 188);
  });
  test('本来就满了（或者超了）：不撑', () => {
    assert.equal(levelOf([300, 300], [], 576, 188), 0);
    assert.equal(levelOf([400], [], 400, 188), 0);
  });
  test('不撑的那几张（free）照本来的高算进去，只撑别的', () => {
    assert.equal(levelOf([40, 100, 100], [true, false, false], 566, 400), 263);   // 40 + 263 × 2 = 566
    assert.equal(levelOf([40], [true], 566, 188), 0);
  });
});

describe('分屏', () => {
  test('三张短的一屏：六张分两屏，都撑到 slot；第二屏的头推到「第一屏开头 + 一整屏」，末尾补够空白', () => {
    const r = paginate({ ...BASE, heights: [100, 100, 100, 100, 100, 100] });
    assert.equal(r.per, 3);
    assert.equal(r.slot, 188);
    assert.deepEqual(groups(r), [[0, 2], [3, 5]]);
    assert.deepEqual(r.levels, [188, 188, 188, 188, 188, 188]);
    const [a, b] = r.screens;
    assert.equal(a.start, 0);
    assert.equal(a.push, 0);
    assert.equal(a.top, 46);
    assert.equal(b.start, 700);                    // 正好一整屏
    assert.equal(b.top - b.start, 46);
    assert.equal(b.push, 700 + 46 - (46 + 188 * 3 + 20 + 10));
    assert.equal(a.tall || b.tall, false);
    assert.equal(r.tail, 700 + 700 - b.bottom);   // 最后一屏也能滚到顶
    assert.equal(r.height, b.start + 700);
  });

  test('按本来的高分组：一张比 slot 高一点的不会把第三张挤走', () => {
    // 以前按撑过的高（188）分：200 那张 + 两张 188 放不下，一屏只剩两张
    const r = paginate({ ...BASE, heights: [120, 200, 120, 120] });
    assert.deepEqual(groups(r), [[0, 2], [3, 3]]);
    assert.equal(r.screens[0].level, 183);        // 200 + 183 × 2 + 20 = 586
    assert.equal(r.screens[0].tall, false);
  });

  test('第 2 集那样（AI 建议在第 3、4 条上）：第 1–3 条一屏（高出一截，在里面滚）、第 4–6 条一屏（275/145/145）、第 7–8 条一屏', () => {
    const heights = [117, 117, 357, 275, 84, 117, 84, 117];
    const extras = [0, 0, 240, 158, 0, 0, 0, 0];
    const breaks = [false, false, false, false, false, false, true, false];
    const r = paginate({ ...BASE, heights, extras, breaks });
    assert.deepEqual(groups(r), [[0, 2], [3, 5], [6, 7]]);
    const [a, b, c] = r.screens;
    assert.equal(a.level, 0);
    assert.equal(a.tall, true);                    // 117 + 117 + 357 + 20 = 611 > 586
    assert.equal(a.end - a.start, 611 - 586);
    assert.equal(b.level, 145);
    assert.equal(b.tall, false);
    assert.equal(c.level, 188);
    assert.deepEqual(r.levels.slice(3, 6), [145, 145, 145]);   // 275 那张撑到 145 等于不撑
  });

  test('AI 建议来了、走了：哪几张在一屏不变（建议那一截不算进分组），只是这一屏变高', () => {
    const plain = paginate({ ...BASE, heights: [117, 117, 117, 117] });
    const withSugg = paginate({ ...BASE, heights: [117, 357, 117, 117], extras: [0, 240, 0, 0] });
    assert.deepEqual(groups(withSugg), groups(plain));
    assert.equal(withSugg.screens[0].tall, true);
  });

  test('一屏最多 per 张：再矮也不多放', () => {
    const r = paginate({ ...BASE, heights: [60, 60, 60, 60, 60] });
    assert.deepEqual(groups(r), [[0, 2], [3, 4]]);
  });

  test('breakBefore 的那张一定另起一屏（新的一场）；没放满的那一屏各撑到 slot、下面留空', () => {
    const r = paginate({ ...BASE, heights: [100, 100, 100, 100], breaks: [false, false, true, false] });
    assert.deepEqual(groups(r), [[0, 1], [2, 3]]);
    assert.equal(r.screens[0].level, 188);
    // 换场：两张之间隔着场景头（seps 照量出来的给），推的照样落在「上一屏开头 + 一整屏」
    const r2 = paginate({ ...BASE, heights: [100, 100, 100], seps: [46, 10, 66], breaks: [false, false, true] });
    assert.equal(r2.screens[1].start, 700);
    assert.equal(r2.screens[1].push, 746 - (46 + 188 + 10 + 188 + 66));
  });

  test('一张比一屏还高：单独一屏，在里面能滚；下一屏推开「底下被盖住的」那么多，滚到底时一点都不露出来', () => {
    const r = paginate({ ...BASE, heights: [100, 900, 100] });
    assert.deepEqual(groups(r), [[0, 0], [1, 1], [2, 2]]);
    const [, tall, after] = r.screens;
    assert.equal(tall.start, 700);
    assert.equal(tall.tall, true);
    assert.equal(tall.level, 0);
    assert.equal(tall.end, tall.bottom + 68 - 700);   // 滚到底：这张的底正好露在浮条上面
    assert.equal(after.push, 68);
    assert.equal(after.top, tall.bottom + 10 + 68);
    assert.ok(after.top >= tall.end + 700, '高的那一屏滚到底时，下一屏的卡片还在看得见的下面');
    assert.equal(after.start, after.top - 46);
  });

  test('窗口矮：三张放不下 120 就降成两张、一张（页码照实际写）', () => {
    const r = paginate({ H: 484, top: 46, bottom: 68, per: 3, gap: 10, heights: [150, 150, 150, 150] });
    assert.equal(r.per, 2);
    assert.equal(r.slot, 180);
    assert.deepEqual(groups(r), [[0, 1], [2, 3]]);
    const r1 = paginate({ H: 330, top: 46, bottom: 68, per: 3, gap: 10, heights: [150, 150, 150] });
    assert.equal(r1.per, 1);
    assert.deepEqual(groups(r1), [[0, 0], [1, 1], [2, 2]]);
  });

  test('空的：一屏都没有，不补空白', () => {
    const r = paginate({ ...BASE, heights: [] });
    assert.deepEqual(r.screens, []);
    assert.deepEqual(r.levels, []);
    assert.equal(r.tail, 0);
    assert.equal(r.per, 3);
  });

  test('只有一张：一屏，撑到 slot，补到一整屏', () => {
    const r = paginate({ ...BASE, heights: [100], after: 120 });
    assert.deepEqual(groups(r), [[0, 0]]);
    assert.equal(r.levels[0], 188);
    assert.equal(r.screens[0].tall, false);
    assert.equal(r.tail, 700 - (46 + 188 + 120));
    assert.equal(r.height, 700);
  });

  test('最后一屏后面补的空白：结尾的东西放得下就补到一整屏；放不下就不补，最后一屏能在里面接着滚', () => {
    const fit = paginate({ ...BASE, heights: [100, 100, 100, 100], after: 120 });
    const last = fit.screens[1];
    assert.equal(fit.tail, last.start + 700 - (last.bottom + 120));
    assert.equal(last.end, last.start);
    const long = paginate({ ...BASE, heights: [100, 100, 100, 100, 100, 100], after: 400 });
    const l2 = long.screens[1];
    assert.equal(long.tail, 0);
    assert.equal(l2.tall, true);
    assert.equal(l2.end, l2.bottom + 400 - 700);
  });

  test('分组冻住（正在打字）：照给的分组排，只重算水位和位置；给的分组对不上就照常分', () => {
    const r = paginate({ ...BASE, heights: [100, 100, 400, 100], groups: [[0, 2], [3, 3]] });
    assert.deepEqual(groups(r), [[0, 2], [3, 3]]);
    assert.equal(r.screens[0].tall, true);         // 100 + 100 + 400 + 20 = 620 > 586
    assert.equal(r.screens[0].level, 0);
    const bad = paginate({ ...BASE, heights: [100, 100, 400, 100], groups: [[0, 1], [3, 3]] });   // 漏了第 3 张
    assert.deepEqual(groups(bad), [[0, 1], [2, 3]]);
  });

  test('不撑的那几张（空场的占位）：照本来的高，另起一屏时也能单独一屏', () => {
    const r = paginate({ ...BASE, heights: [100, 100, 40, 100], free: [false, false, true, false], breaks: [false, false, true, true] });
    assert.deepEqual(groups(r), [[0, 1], [2, 2], [3, 3]]);
    assert.equal(r.levels[2], 0);
    assert.equal(r.screens[1].bottom - r.screens[1].top, 40);
  });

  test('卡片之间夹着别的东西（分集大纲两张卡之间的连线）：照 seps 算，放不下就另起', () => {
    const r = paginate({ ...BASE, heights: [180, 180, 180], seps: [46, 40, 40] });
    assert.deepEqual(groups(r), [[0, 1], [2, 2]]);   // 180×3 + 80 = 620 > 586
    assert.equal(r.screens[1].start, 700);
  });

  test('第一张上面没有粘着的东西（top 比第一张离顶还多）：第一屏还是停在 0', () => {
    const r = paginate({ H: 700, top: 46, bottom: 68, per: 3, gap: 10, heights: [100, 100], seps: [0, 10] });
    assert.equal(r.screens[0].start, 0);
  });
});

test('公用件的规矩：不出现改编的词和类名，不依赖改编的 js/core；挂 window.Screens', () => {
  const src = fs.readFileSync(SRC, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.ok(!/剧本|集|场|sc-|sp-|ep-|core\//.test(src), '分屏.js 里出现了改编的词、类名或 js/core');
  assert.match(src, /window\.Screens = api/);
  assert.ok(!/innerHTML|<svg/.test(src), '图标用 UI.icon，不拼字符串');
  const css = fs.readFileSync(new URL('../../公用/分屏.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/sc-|sp-|ep-/.test(css));
  assert.match(css, /\.scr-pager \{[^}]*background: var\(--sheet\)/);
  assert.match(css, /\[data-scr-start\] \{ margin-top: var\(--scr-push, 0px\) !important; \}/);
});

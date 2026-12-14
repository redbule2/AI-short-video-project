// 按字比对的测试。12-14：比法换成软件共用的 公用/核心.js 的 Core.diffChars，
// 小说改编只在 js/core/dom.js 里转一手（diffOps：补上劈开的半个字；diffNodes：画成 <del>/<ins> 节点，不拼 HTML）。
// 这里在 node 里把真的 核心.js 挂到假的 window 上跑。
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const Core = createRequire(import.meta.url)("../../公用/核心.js");
// 假的 UI.h：只记下标签和子节点，够看 diffNodes 造了什么
globalThis.window = { Core, UI: { h: (tag, attrs, ...kids) => ({ tag, attrs, kids }) } };
const { diffOps, diffNodes } = await import("../../改编工作台/js/core/dom.js");

// 从差异还原出两边
function sides(ops) {
  let a = "";
  let b = "";
  for (const [op, t] of ops) {
    if (op !== "+") a += t;
    if (op !== "-") b += t;
  }
  return [a, b];
}
// 没动的和改了的轮着来：两个「没动的」不挨着；改了的一处里先删后加
function wellFormed(ops) {
  for (let i = 0; i < ops.length; i++) {
    assert.ok(ops[i][1].length > 0, "没有空的片段");
    if (i && ops[i][0] === "=") assert.notEqual(ops[i - 1][0], "=");
    if (i && ops[i][0] === "-") assert.equal(ops[i - 1][0], "=");
    if (i && ops[i][0] === "+") assert.notEqual(ops[i - 1][0], "+");
  }
}
// 每一片都是整字：不以前半个字结尾、不以后半个字开头
function wholeChars(ops) {
  for (const [, t] of ops) {
    assert.ok(!/[\uD800-\uDBFF]$/.test(t), "片段末尾是半个字：" + JSON.stringify(t));
    assert.ok(!/^[\uDC00-\uDFFF]/.test(t), "片段开头是半个字：" + JSON.stringify(t));
  }
}

test("相同、空", () => {
  assert.deepEqual(diffOps("", ""), []);
  assert.deepEqual(diffOps("一样", "一样"), [["=", "一样"]]);
  assert.deepEqual(diffOps("", "新"), [["+", "新"]]);
  assert.deepEqual(diffOps("旧", ""), [["-", "旧"]]);
  assert.deepEqual(diffOps(null, undefined), []);
});

test("基本改动，按字", () => {
  assert.deepEqual(diffOps("今晚别去", "今晚别走"), [["=", "今晚别"], ["-", "去"], ["+", "走"]]);
  assert.deepEqual(diffOps("他来了", "他已经来了"), [["=", "他"], ["+", "已经"], ["=", "来了"]]);
});

test("夹在两处改动中间、一两个字的相同片段并进改动；三个字的留着", () => {
  assert.deepEqual(diffOps("前甲X乙后", "前丙X丁后"), [["=", "前"], ["-", "甲X乙"], ["+", "丙X丁"], ["=", "后"]]);
  assert.deepEqual(diffOps("前甲XY乙后", "前丙XY丁后"), [["=", "前"], ["-", "甲XY乙"], ["+", "丙XY丁"], ["=", "后"]]);
  assert.ok(diffOps("前甲XYZ乙后", "前丙XYZ丁后").some(([op, t]) => op === "=" && t === "XYZ"));
  // 开头、结尾的一个字不并
  assert.deepEqual(diffOps("A甲", "A乙")[0], ["=", "A"]);
  assert.deepEqual(diffOps("甲A", "乙A").at(-1), ["=", "A"]);
});

test("性质：还原两边、片段轮着来、不劈开字", () => {
  let x = 7;
  const r = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pool = Array.from("林见夏阿婆周屿，。？！ab\n𠮷𠮸😀😃");
  for (let k = 0; k < 300; k++) {
    const mk = () => Array.from({ length: Math.floor(r() * 30) }, () => pool[Math.floor(r() * pool.length)]).join("");
    const a = mk();
    const b = r() < 0.5 ? mk() : a.slice(0, 5) + mk() + a.slice(10);
    const ops = diffOps(a, b);
    assert.deepEqual(sides(ops), [a, b]);
    wellFormed(ops);
    // 随手拼的 a.slice(0, 5) 自己就可能切在半个字上，那样的不查整字
    if (!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(a + "|" + b)) wholeChars(ops);
  }
});

test("码点：扩展区汉字和表情不被劈开", () => {
  assert.deepEqual(diffOps("𠀾好", "𠀾坏"), [["=", "𠀾"], ["-", "好"], ["+", "坏"]]);
  // 前半个字一样、后半个字不一样
  assert.deepEqual(diffOps("😀a", "😃a"), [["-", "😀"], ["+", "😃"], ["=", "a"]]);
  assert.deepEqual(diffOps("他叫𠮷", "他叫𠮸"), [["=", "他叫"], ["-", "𠮷"], ["+", "𠮸"]]);
  // 后半个字一样、前半个字不一样（😀 和 🨀）
  const a = "x😀y";
  const b = "x🨀y";
  assert.deepEqual(diffOps(a, b), [["=", "x"], ["-", "😀"], ["+", "🨀"], ["=", "y"]]);
  // 开头那段没动的只有半个字：挪进改动里，空了就不要
  const c = diffOps("😀😀甲", "😃😃乙");
  assert.deepEqual(c, [["-", "😀😀甲"], ["+", "😃😃乙"]]);
  assert.deepEqual(sides(c), ["😀😀甲", "😃😃乙"]);
  wellFormed(c);
  wholeChars(c);
});

test("改了的部分太长（长×长超过 400 万）就整段换，不卡", () => {
  const a = "甲".repeat(2100);
  const b = "乙".repeat(2100);
  assert.deepEqual(diffOps(a, b), [["-", a], ["+", b]]);
  // 两头一样的照样留着，只比中间
  assert.deepEqual(diffOps("头" + a + "尾", "头" + b + "尾"), [["=", "头"], ["-", a], ["+", b], ["=", "尾"]]);
  // 两三千字里改一个字：照常细比
  const c = "甲乙丙丁".repeat(750);
  const d = c.slice(0, 1500) + "改" + c.slice(1501);
  const t = Date.now();
  const ops = diffOps(c, d);
  assert.ok(Date.now() - t < 3000);
  assert.deepEqual(sides(ops), [c, d]);
  assert.equal(ops.length, 4);
});

test("diffNodes：没动的是字，删的、加的是 <del>/<ins> 节点（不拼 HTML，尖括号照原样是字）", () => {
  const nodes = diffNodes("a<b>", "a<c>");
  assert.deepEqual(nodes, ["a<", { tag: "del", attrs: null, kids: ["b"] }, { tag: "ins", attrs: null, kids: ["c"] }, ">"]);
  assert.deepEqual(diffNodes("林见夏：阿婆，你今晚哪儿都别去。", "林见夏：阿婆，你今晚别去。"),
    ["林见夏：阿婆，你今晚", { tag: "del", attrs: null, kids: ["哪儿都"] }, "别去。"]);
  assert.deepEqual(diffNodes("", ""), []);
  assert.deepEqual(diffNodes("\"x\" & 'y'", "\"x\" & 'y'"), ["\"x\" & 'y'"]);
});

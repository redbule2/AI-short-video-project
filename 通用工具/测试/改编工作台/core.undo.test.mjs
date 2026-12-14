// undo.js 的测试
import test from "node:test";
import assert from "node:assert/strict";
import { createHistory } from "../../改编工作台/js/core/undo.js";

test("基本的撤销、重做", () => {
  const h = createHistory();
  assert.equal(h.canUndo(), false);
  assert.equal(h.undo(), null);
  assert.equal(h.redo(), null);
  h.push({ n: 0 }, "打开");
  assert.equal(h.canUndo(), false);
  h.push({ n: 1 }, "加一条");
  h.push({ n: 2 }, "删一条");
  assert.equal(h.undoLabel(), "删一条");
  assert.deepEqual(h.undo(), { n: 1 });
  assert.deepEqual(h.undo(), { n: 0 });
  assert.equal(h.undo(), null);
  assert.equal(h.canRedo(), true);
  assert.equal(h.redoLabel(), "加一条");
  assert.deepEqual(h.redo(), { n: 1 });
  assert.deepEqual(h.redo(), { n: 2 });
  assert.equal(h.redo(), null);
});

test("push 新状态清空重做栈", () => {
  const h = createHistory();
  h.push("a"); h.push("b"); h.push("c");
  h.undo(); h.undo();
  h.push("x");
  assert.equal(h.canRedo(), false);
  assert.equal(h.redo(), null);
  assert.equal(h.undo(), "a");
});

test("存进去、取出来的都是拷贝", () => {
  const h = createHistory();
  const s = { scenes: [{ beats: [{ text: "甲" }] }] };
  h.push(s);
  s.scenes[0].beats[0].text = "被外面改了";
  h.push({ scenes: [] });
  const back = h.undo();
  assert.equal(back.scenes[0].beats[0].text, "甲");
  back.scenes[0].beats[0].text = "取出来再改";
  h.redo();
  assert.equal(h.undo().scenes[0].beats[0].text, "甲");
});

test("limit：最多撤销 limit 步", () => {
  const h = createHistory({ limit: 3 });
  for (let i = 0; i < 10; i++) h.push(i);
  let n = 0;
  while (h.undo() !== null) n++;
  assert.equal(n, 3);
  assert.equal(h.current(), 6);
});

test("clear", () => {
  const h = createHistory();
  h.push(1); h.push(2);
  h.clear();
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);
  assert.equal(h.current(), null);
});

test("带函数的状态退回 JSON 拷贝", () => {
  const h = createHistory();
  h.push({ a: 1, f() {} });
  h.push({ a: 2 });
  assert.deepEqual(h.undo(), { a: 1 });
});

test("stepId：每一步有自己的记号；同名的两步不一样；撤销再重做回来还是它；replace 不换", () => {
  const h = createHistory();
  assert.equal(h.stepId(), null);
  h.push({ n: 0 }, "打开");
  h.push({ n: 1 }, "照批注改");
  const a = h.stepId();
  h.push({ n: 2 }, "照批注改");
  const b = h.stepId();
  assert.notEqual(a, b);
  h.undo();
  assert.equal(h.stepId(), a);
  h.redo();
  assert.equal(h.stepId(), b);
  h.replace({ n: 2, more: true });
  assert.equal(h.stepId(), b);
  h.undo();
  h.push({ n: 3 }, "照批注改"); // 撤销后又做了一步同名的：是新的一步
  assert.notEqual(h.stepId(), b);
  assert.notEqual(h.stepId(), a);
  h.clear();
  assert.equal(h.stepId(), null);
});

test("replace：把现在这一步换掉，步数不变，能重做的留着", () => {
  const h = createHistory();
  h.push({ n: 0 }, "打开");
  h.push({ n: 1 }, "改第 1 条");
  h.push({ n: 2 }, "改第 2 条");
  h.undo();                                   // 现在在 n:1，后面还有一步能重做
  h.replace({ n: 1, notes: ["AI 后来加的"] });
  assert.equal(h.size, 3);
  assert.equal(h.canRedo(), true);
  assert.equal(h.undoLabel(), "改第 1 条");     // 不给 label 就沿用原来的
  assert.deepEqual(h.current(), { n: 1, notes: ["AI 后来加的"] });
  assert.deepEqual(h.redo(), { n: 2 });
  assert.deepEqual(h.undo(), { n: 1, notes: ["AI 后来加的"] });
  assert.deepEqual(h.undo(), { n: 0 });
});

test("replace：给了 label 就换 label；一步都没有时等于 push；存的是拷贝", () => {
  const h = createHistory();
  const s = { a: 1 };
  h.replace(s, "打开");
  s.a = 99;
  assert.equal(h.size, 1);
  assert.equal(h.canUndo(), false);
  assert.deepEqual(h.current(), { a: 1 });
  h.push({ a: 2 }, "旧名字");
  h.replace({ a: 3 }, "新名字");
  assert.equal(h.undoLabel(), "新名字");
  assert.deepEqual(h.current(), { a: 3 });
  assert.deepEqual(h.undo(), { a: 1 });
});

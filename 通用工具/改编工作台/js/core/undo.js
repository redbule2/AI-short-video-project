// 撤销栈（纯函数模块）
// 用法：打开时 push(初始状态)；每做完一次结构改动 push(改动后的状态, "加一条")。
// undo() 返回上一个状态（拷贝），redo() 返回下一个状态（拷贝）；没有可退的返回 null。

function clone(v) {
  if (v === undefined) return undefined;
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(v);
    } catch {
      // 带函数之类的退回 JSON
    }
  }
  return JSON.parse(JSON.stringify(v));
}

export function createHistory({ limit = 100 } = {}) {
  const max = Math.max(1, Math.floor(Number(limit) || 100));
  let states = []; // [{ state, label, id }]
  let pos = -1; // 当前状态的下标
  let seq = 0; // 每一步自己的记号（只增不减；replace 不换记号）

  return {
    push(state, label = "") {
      states = states.slice(0, pos + 1); // 新改动：重做栈清空
      states.push({ state: clone(state), label: String(label ?? ""), id: ++seq });
      // 最多能撤销 limit 步 → 最多留 limit + 1 个状态
      while (states.length > max + 1) states.shift();
      pos = states.length - 1;
    },
    // 把「现在这一步」换成新的样子：步数不变，后面能重做的那几步留着。不给 label 就沿用原来的；还一步都没有时等于 push。
    replace(state, label) {
      if (pos < 0) {
        states = [{ state: clone(state), label: String(label ?? ""), id: ++seq }];
        pos = 0;
        return;
      }
      states[pos] = { state: clone(state), label: label == null ? states[pos].label : String(label), id: states[pos].id };
    },
    undo() {
      if (pos <= 0) return null;
      pos--;
      return clone(states[pos].state);
    },
    redo() {
      if (pos >= states.length - 1) return null;
      pos++;
      return clone(states[pos].state);
    },
    canUndo() {
      return pos > 0;
    },
    canRedo() {
      return pos < states.length - 1;
    },
    // 撤销/重做会撤掉哪一步（给按钮提示用，比如「撤销：加一条」）
    undoLabel() {
      return pos > 0 ? states[pos].label : null;
    },
    redoLabel() {
      return pos < states.length - 1 ? states[pos + 1].label : null;
    },
    // 现在这一步自己的记号：同名的两步记号不一样；撤销再重做回来还是原来那个记号；replace 不换
    stepId() {
      return pos >= 0 ? states[pos].id : null;
    },
    // 现在这一步的状态（拷贝）
    current() {
      return pos >= 0 ? clone(states[pos].state) : null;
    },
    clear() {
      states = [];
      pos = -1;
    },
    get size() {
      return states.length;
    },
  };
}

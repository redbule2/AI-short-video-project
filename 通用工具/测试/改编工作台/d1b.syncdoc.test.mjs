// D1b 修补：sync.beforeFlush(fn)（规格 17.8 第 5 条）
// flush()、Ctrl+S、关页面 / 刷新 / 切到后台时的强存、dispose() 都先跑登记的函数；不绕成死循环；取消登记后不再跑。
// 用一个假的 document / window（Node 自带的 EventTarget）代替浏览器，假时钟，不起服务。
import test from 'node:test';
import assert from 'node:assert/strict';

// 先装假的 document / window：syncdoc 在第一次 createSyncDoc 时才挂全局监听
const doc = new EventTarget();
doc.visibilityState = 'visible';
const win = new EventTarget();
globalThis.document = doc;
globalThis.window = win;

const { createSyncDoc } = await import('../../改编工作台/js/core/syncdoc.js');

const clone = (x) => JSON.parse(JSON.stringify(x));
async function settle() { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); }
function fakeTimers() {
  let seq = 0;
  const q = new Map();
  return {
    setTimeout(fn, ms = 0) { const id = ++seq; q.set(id, { fn, ms }); return id; },
    clearTimeout(id) { q.delete(id); },
    get pending() { return q.size; },
  };
}

function setup() {
  const T = fakeTimers();
  const srv = { doc: { rev: 1, text: '' }, puts: [] };
  const sync = createSyncDoc({
    load: async () => clone(srv.doc),
    save: async (d) => { srv.puts.push(clone(d)); srv.doc = { ...clone(d), rev: srv.doc.rev + 1 }; return clone(srv.doc); },
    merge: () => null,
    timers: T,
  });
  return { T, srv, sync };
}

// 一个「打字框」：box 里的字还没收进文档；钩子把它收进去
function attachBox(sync) {
  const box = { value: '' };
  let calls = 0;
  const off = sync.beforeFlush(() => {
    calls++;
    if (sync.doc.text !== box.value) { sync.doc.text = box.value; sync.touch(); }
    // 钩子里再 flush 也不该绕回来
    sync.flush();
  });
  return { box, off, get calls() { return calls; } };
}

const key = (k, extra = {}) => Object.assign(new Event('keydown', { cancelable: true }), { key: k, ctrlKey: true, metaKey: false, altKey: false, ...extra });

test('flush()：先跑钩子把框里的字收进文档，再存', async () => {
  const { srv, sync } = setup();
  await sync.ready;
  const b = attachBox(sync);
  b.box.value = '停手前打的字';
  await sync.flush();
  await settle();
  assert.equal(b.calls, 1, '钩子在钩子里调 flush 不重入');
  assert.equal(srv.doc.text, '停手前打的字');
  assert.equal(srv.puts.length, 1);
  // 没新字：钩子照跑，但不多存
  await sync.flush();
  await settle();
  assert.equal(b.calls, 2);
  assert.equal(srv.puts.length, 1);
  await sync.dispose();
});

test('Ctrl+S、切到后台、pagehide、beforeunload 都先跑钩子', async () => {
  const { srv, sync } = setup();
  await sync.ready;
  const b = attachBox(sync);

  b.box.value = 'Ctrl+S 之前';
  const e = key('s');
  doc.dispatchEvent(e);
  assert.equal(e.defaultPrevented, true);
  await settle();
  assert.equal(srv.doc.text, 'Ctrl+S 之前');

  b.box.value = '切到后台之前';
  doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  doc.visibilityState = 'visible';
  await settle();
  assert.equal(srv.doc.text, '切到后台之前');

  b.box.value = '关页面之前';
  win.dispatchEvent(new Event('pagehide'));
  await settle();
  assert.equal(srv.doc.text, '关页面之前');

  b.box.value = '刷新之前';
  const bu = new Event('beforeunload', { cancelable: true });
  win.dispatchEvent(bu);
  assert.equal(sync.dirty, true, '钩子同步跑完，文档已经有改动、正在存');
  await settle();
  assert.equal(srv.doc.text, '刷新之前');
  await sync.dispose();
});

test('失焦时的顺手存不跑钩子', async () => {
  const { sync } = setup();
  await sync.ready;
  const b = attachBox(sync);
  doc.dispatchEvent(new Event('focusout'));
  await new Promise((r) => setTimeout(r, 5));
  await settle();
  assert.equal(b.calls, 0);
  await sync.dispose();
});

test('dispose()：先跑钩子再存；之后钩子全部清掉', async () => {
  const { srv, sync } = setup();
  await sync.ready;
  const b = attachBox(sync);
  b.box.value = '换页之前';
  await sync.dispose();
  await settle();
  assert.equal(srv.doc.text, '换页之前');
  assert.equal(b.calls, 1);
  doc.dispatchEvent(key('s'));
  await settle();
  assert.equal(b.calls, 1, 'dispose 之后不再跑');
  assert.equal(typeof sync.beforeFlush(() => {}), 'function', 'dispose 之后登记也不报错');
});

test('取消登记后不再跑；一个钩子出错不挡别的，照样存', async () => {
  const { srv, sync } = setup();
  await sync.ready;
  const b = attachBox(sync);
  const origErr = console.error;
  console.error = () => {};
  const off2 = sync.beforeFlush(() => { throw new Error('坏钩子'); });
  try {
    b.box.value = '有坏钩子也存';
    await sync.flush();
    await settle();
    assert.equal(srv.doc.text, '有坏钩子也存');
  } finally {
    console.error = origErr;
  }
  b.off();
  off2();
  b.box.value = '取消后不收';
  await sync.flush();
  await settle();
  assert.equal(srv.doc.text, '有坏钩子也存');
  await sync.dispose();
});

test('冲突中：钩子照跑，改动记下等编剧选，不自动存', async () => {
  const T = fakeTimers();
  let server = { rev: 1, text: '' };
  const sync = createSyncDoc({
    load: async () => clone(server),
    save: async (d) => {
      if (d.rev !== server.rev) { const e = new Error('冲突'); e.status = 409; e.data = { current: clone(server) }; throw e; }
      server = { ...clone(d), rev: server.rev + 1 }; return clone(server);
    },
    merge: () => null,
    timers: T,
  });
  await sync.ready;
  server = { rev: 5, text: '别处改的' };
  const b = attachBox(sync);
  b.box.value = '我的';
  await sync.flush();
  await settle();
  assert.ok(sync.conflict, '进了冲突');
  b.box.value = '冲突后又打的';
  await sync.flush();
  await settle();
  assert.equal(sync.doc.text, '冲突后又打的');
  assert.equal(sync.conflict.mine.text, '冲突后又打的');
  assert.equal(server.text, '别处改的');
  await sync.conflict.useMine();
  await settle();
  assert.equal(server.text, '冲突后又打的');
  await sync.dispose();
});

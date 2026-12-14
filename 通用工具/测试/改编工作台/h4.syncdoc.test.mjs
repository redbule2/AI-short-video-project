// H4（第三轮修补）：留着的那份没存上的字什么时候才许清（规格 19.4 第 1 条）。
// 假的 document / window / localStorage，假时钟，不起服务。
import test from 'node:test';
import assert from 'node:assert/strict';

const fakeDoc = new EventTarget();
fakeDoc.visibilityState = 'visible';
const fakeWin = new EventTarget();
globalThis.document = fakeDoc;
globalThis.window = fakeWin;

const { createSyncDoc } = await import('../../改编工作台/js/core/syncdoc.js');

const clone = (x) => JSON.parse(JSON.stringify(x));
async function settle() { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); }
function fakeTimers() {
  let seq = 0;
  const q = new Map();
  return {
    setTimeout(fn, ms = 0) { const id = ++seq; q.set(id, { fn, ms }); return id; },
    clearTimeout(id) { q.delete(id); },
    async runAll() { const all = [...q.entries()]; q.clear(); for (const [, t] of all) t.fn(); await settle(); },
  };
}
function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
let keyNo = 0;
const newKey = () => 'wb:unsaved:p_h4_' + (++keyNo) + ':script:e001';
function server(doc) {
  const srv = { doc: clone(doc), fail: false };
  srv.load = async () => clone(srv.doc);
  srv.save = async (d) => {
    if (srv.fail) throw Object.assign(new Error('文件被占着'), { status: 500, code: 'diskBusy' });
    if (d.rev !== srv.doc.rev) throw Object.assign(new Error('rev'), { status: 409, data: { current: clone(srv.doc) } });
    srv.doc = { ...clone(d), rev: srv.doc.rev + 1 };
    return clone(srv.doc);
  };
  return srv;
}
const script = (t1, rev = 3, t2 = '第二条') => ({ rev, episodeId: 'e001', title: '一', scenes: [{ id: 's1', beats: [{ id: 'b1', text: t1 }, { id: 'b2', text: t2 }] }] });
const stashed = (st, key) => {
  const o = JSON.parse(st.getItem(key) || 'null');
  return o ? [o, ...(o.older || [])].map((e) => e.doc.scenes[0].beats[0].text) : [];
};
async function open(st, srv, T, key, extra = {}) {
  const offers = [];
  const sync = createSyncDoc({ load: srv.load, save: srv.save, timers: T, storage: st, stashKey: key, onUnsaved: (i) => offers.push(i), ...extra });
  await sync.ready;
  return { sync, offers, last: () => offers[offers.length - 1] || null };
}

test('G2 第 1 条：提示挂着时先在别的条打字、自动存上 → 留着的那份还在；再点放回去 → 回来并存上，才清', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('盘上的'));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, at: 1, doc: script('只读期间打的字') }));
  const { sync, last, offers } = await open(st, srv, T, key);
  assert.equal(offers.length, 1);
  sync.doc.scenes[0].beats[1].text = '第二条丙';
  sync.touch();
  await T.runAll();
  assert.equal(srv.doc.scenes[0].beats[1].text, '第二条丙', '自己打的字存上了');
  assert.deepEqual(stashed(st, key), ['只读期间打的字'], '留着的那份没被清');
  assert.equal(offers.length, 1, '提示条还是那一条');
  assert.equal(last().useIt(), true);
  assert.equal(sync.doc.scenes[0].beats[0].text, '只读期间打的字');
  assert.deepEqual(stashed(st, key), ['只读期间打的字'], '没存上之前还留着');
  await T.runAll();
  assert.equal(srv.doc.scenes[0].beats[0].text, '只读期间打的字', '盘上有了');
  assert.deepEqual(stashed(st, key), [], '存上了才清');
  await sync.dispose();
});

test('rev 对不上：照样提示（话不一样），放回去 = 整个换上来，能撤销', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('接口改过', 5));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, at: 1, doc: script('留着的', 3, '旧的第二条') }));
  const { sync, last } = await open(st, srv, T, key);
  assert.equal(last().text, '上次有一段字没存上（之后这份稿子又变过）');
  assert.equal(last().useIt(), true);
  assert.equal(sync.doc.rev, 5);
  assert.deepEqual(sync.doc.scenes[0].beats.map((b) => b.text), ['留着的', '旧的第二条'], '整个换上来');
  await T.runAll();
  assert.equal(srv.doc.scenes[0].beats[0].text, '留着的');
  assert.equal(srv.doc.rev, 6);
  await sync.dispose();
});

test('撤销：存上之前撤销 → 回到换之前、留着的照旧、提示再出来；存上之后撤销 → 回到换之前、留着的那份放回来', async () => {
  for (const savedFirst of [false, true]) {
    const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('盘上的'));
    st.setItem(key, JSON.stringify({ v: 1, rev: 3, doc: script('留着的') }));
    const { sync, last, offers } = await open(st, srv, T, key);
    const o = last();
    o.useIt();
    if (savedFirst) { await T.runAll(); assert.deepEqual(stashed(st, key), []); assert.equal(srv.doc.scenes[0].beats[0].text, '留着的'); }
    assert.equal(o.undo(), true);
    assert.equal(o.undo(), false, '只撤一次');
    assert.equal(sync.doc.scenes[0].beats[0].text, '盘上的');
    await T.runAll();
    assert.equal(srv.doc.scenes[0].beats[0].text, '盘上的', String(savedFirst));
    assert.deepEqual(stashed(st, key), ['留着的'], String(savedFirst));
    assert.equal(offers.length, 2, '提示条再出来');
    await sync.dispose();
  }
});

test('放回去以后存不上 → 留着的不清（只留一份）；后来存上了才清', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('盘上的'));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, doc: script('留着的') }));
  const { sync, last } = await open(st, srv, T, key);
  srv.fail = true;
  last().useIt();
  await T.runAll();
  assert.equal(sync.state, 'error');
  assert.deepEqual(stashed(st, key), ['留着的']);
  srv.fail = false;
  await T.runAll();
  assert.equal(srv.doc.scenes[0].beats[0].text, '留着的');
  assert.deepEqual(stashed(st, key), []);
  await sync.dispose();
});

test('提示挂着时这一页又有没存上的 → 两份都留（新的在前）；再打开一份一份问', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('盘上的'));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, doc: script('第一次留的') }));
  const a = await open(st, srv, T, key);
  srv.fail = true;
  a.sync.doc.scenes[0].beats[1].text = '第二次没存上';
  a.sync.touch();
  await T.runAll();
  fakeWin.dispatchEvent(new Event('pagehide'));
  const o = JSON.parse(st.getItem(key));
  assert.equal(o.doc.scenes[0].beats[1].text, '第二次没存上');
  assert.equal(o.older[0].doc.scenes[0].beats[0].text, '第一次留的');
  // 那一页关了（不再重试），盘照旧；再打开（换一个页面：另一个 localStorage、另一个键装同一份）
  const key2 = newKey();
  const st2 = memStorage(); st2.setItem(key2, st.getItem(key));
  const b = await open(st2, server(script('盘上的')), fakeTimers(), key2);
  assert.equal(b.offers.length, 1);
  assert.equal(b.last().doc.scenes[0].beats[1].text, '第二次没存上');
  b.last().drop();
  assert.equal(b.offers.length, 2, '接着问下一份');
  assert.equal(b.last().doc.scenes[0].beats[0].text, '第一次留的');
  b.last().drop();
  assert.equal(st2.getItem(key2), null);
  await b.sync.dispose();
});

test('提示挂着时视图 replace / 冲突里用对方的 → 留着的照旧；冲突中点放回去 → 不放，提示照旧', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('盘上的'));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, doc: script('留着的') }));
  const { sync, last } = await open(st, srv, T, key, { merge: () => null });
  sync.replace(script('换成的', 3));
  assert.deepEqual(stashed(st, key), ['留着的']);
  // 弄一个冲突
  srv.doc = script('别处改的', 4);
  sync.doc.scenes[0].beats[1].text = '我也改了';
  sync.touch();
  await T.runAll();
  assert.equal(sync.state, 'conflict');
  const before = last();
  assert.equal(before.useIt(), false);
  assert.equal(sync.doc.scenes[0].beats[0].text, '换成的');
  assert.deepEqual(stashed(st, key), ['留着的']);
  await sync.conflict.useTheirs();
  assert.deepEqual(stashed(st, key), ['留着的']);
  assert.equal(last().useIt(), true, '选完以后放得回去');
  await T.runAll();
  assert.equal(srv.doc.scenes[0].beats[0].text, '留着的');
  assert.deepEqual(stashed(st, key), []);
  await sync.dispose();
});

test('留着的和盘上一模一样 → 打开就清，不问（不管 rev）；离开页面没选 → 留着', async () => {
  for (const rev of [3, 2]) {
    const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('盘上的'));
    st.setItem(key, JSON.stringify({ v: 1, rev, doc: script('盘上的', rev) }));
    const { sync, offers } = await open(st, srv, T, key);
    assert.equal(offers.length, 0);
    assert.equal(st.getItem(key), null);
    await sync.dispose();
  }
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('盘上的'));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, doc: script('留着的') }));
  const { sync } = await open(st, srv, T, key);
  await sync.dispose();
  assert.deepEqual(stashed(st, key), ['留着的']);
});

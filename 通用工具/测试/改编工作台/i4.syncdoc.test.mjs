// I4（第四轮修补）：「放回去」时带 keepBefore（规格 20.4 第 1 条，浏览器那一头）。
//   · 提示是「之后这份稿子又变过」时，放回去之后的保存带 { keepBefore: true }，直到存上（存不上、409 合并后再存都还带）
//   · 存上之前撤销了就不带；盘上没变过时不带
//   · 提示的话：剧本「放回去了，换下来的那版在「历史」里」，分集、档案「放回去了，换下来的那份进了回收站」，没变过照旧「放回去了」
// 假的 document / window / localStorage，假时钟，不起服务。
// 新旧对打：I4_SYNCDOC=<另一份 syncdoc.js 的路径> 时测那一份。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const fakeDoc = new EventTarget();
fakeDoc.visibilityState = 'visible';
const fakeWin = new EventTarget();
globalThis.document = fakeDoc;
globalThis.window = fakeWin;

const SD = process.env.I4_SYNCDOC ? pathToFileURL(path.resolve(process.env.I4_SYNCDOC)).href : '../../改编工作台/js/core/syncdoc.js';
const mod = await import(SD);
const { createSyncDoc } = mod;

// 提示条的话：syncdoc 在页面里用 ui.js 的 toast 显示。这里把 ui.js 换不掉，就看 putBackText 给的话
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
const newKey = (kind = 'script:e001') => 'wb:unsaved:p_i4_' + (++keyNo) + ':' + kind;
function server(doc) {
  const srv = { doc: clone(doc), fail: false, calls: [], bump: null };
  srv.load = async () => clone(srv.doc);
  srv.save = async (d, o) => {
    srv.calls.push({ keepBefore: !!(o && o.keepBefore), text: d.scenes ? d.scenes[0].beats[0].text : (d.episodes ? d.episodes[0].title : d.logline) });
    if (srv.bump) { const f = srv.bump; srv.bump = null; f(); }
    if (srv.fail) throw Object.assign(new Error('文件被占着'), { status: 500, code: 'diskBusy' });
    if (d.rev !== srv.doc.rev) throw Object.assign(new Error('rev'), { status: 409, data: { current: clone(srv.doc) } });
    srv.doc = { ...clone(d), rev: srv.doc.rev + 1 };
    return clone(srv.doc);
  };
  return srv;
}
const script = (t1, rev = 3, t2 = '第二条') => ({ rev, episodeId: 'e001', title: '一', scenes: [{ id: 's1', beats: [{ id: 'b1', text: t1 }, { id: 'b2', text: t2 }] }] });
const plan = (t, rev = 3) => ({ rev, episodes: [{ id: 'e001', title: t }, { id: 'e002', title: '第二集' }] });
const bible = (t, rev = 3) => ({ rev, logline: t, characters: [] });
async function open(st, srv, T, key, extra = {}) {
  const offers = [];
  const sync = createSyncDoc({ load: srv.load, save: srv.save, timers: T, storage: st, stashKey: key, onUnsaved: (i) => offers.push(i), ...extra });
  await sync.ready;
  return { sync, offers, last: () => offers[offers.length - 1] || null };
}

test('之后又变过：放回去之后的那次保存带 keepBefore；存上之后再改就不带了', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('AI 重写的', 5));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, at: 1, doc: script('只读期间打的字', 3) }));
  const { sync, last } = await open(st, srv, T, key);
  assert.equal(last().changedSince, true);
  assert.equal(last().useIt(), true);
  await T.runAll();
  assert.deepEqual(srv.calls, [{ keepBefore: true, text: '只读期间打的字' }]);
  sync.doc.scenes[0].beats[1].text = '又打了几个字';
  sync.touch();
  await T.runAll();
  assert.deepEqual(srv.calls.map((c) => c.keepBefore), [true, false]);
  await sync.dispose();
});

test('盘上没变过：放回去不带 keepBefore', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('盘上的', 3));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, at: 1, doc: script('没存上的', 3) }));
  const { sync, last } = await open(st, srv, T, key);
  assert.equal(last().changedSince, false);
  last().useIt();
  await T.runAll();
  assert.deepEqual(srv.calls, [{ keepBefore: false, text: '没存上的' }]);
  await sync.dispose();
});

test('存不上：重试时还带 keepBefore，直到存上', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('AI 重写的', 5));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, at: 1, doc: script('留着的', 3) }));
  const { sync, last } = await open(st, srv, T, key);
  srv.fail = true;
  last().useIt();
  await T.runAll();
  assert.equal(sync.state, 'error');
  srv.fail = false;
  await T.runAll();
  assert.equal(srv.doc.scenes[0].beats[0].text, '留着的');
  assert.deepEqual(srv.calls.map((c) => c.keepBefore), [true, true]);
  sync.doc.scenes[0].beats[1].text = '再改';
  sync.touch();
  await T.runAll();
  assert.equal(srv.calls.at(-1).keepBefore, false);
  await sync.dispose();
});

test('409 合并后接着存：还带 keepBefore', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('AI 重写的', 5));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, at: 1, doc: script('留着的', 3) }));
  const merge = (b, m, t) => ({ ...clone(m), rev: t.rev });
  const { sync, last } = await open(st, srv, T, key, { merge });
  // 第一次保存的时候别处（比如 AI 加了条批注）又存了一次
  srv.bump = () => { srv.doc = { ...srv.doc, rev: srv.doc.rev + 1 }; };
  last().useIt();
  await T.runAll();
  assert.deepEqual(srv.calls.map((c) => c.keepBefore), [true, true]);
  assert.equal(srv.doc.scenes[0].beats[0].text, '留着的');
  await sync.dispose();
});

test('存上之前撤销了：不带 keepBefore（撤销后的那次保存）', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('AI 重写的', 5));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, at: 1, doc: script('留着的', 3) }));
  const { sync, last } = await open(st, srv, T, key);
  const info = last();
  info.useIt();
  assert.equal(info.undo(), true);
  await T.runAll();
  assert.deepEqual(srv.calls.map((c) => c.keepBefore), [false]);
  assert.equal(srv.doc.scenes[0].beats[0].text, 'AI 重写的');
  await sync.dispose();
});

test('存不上时撤销：之后重试也不带', async () => {
  const T = fakeTimers(); const st = memStorage(); const key = newKey(); const srv = server(script('AI 重写的', 5));
  st.setItem(key, JSON.stringify({ v: 1, rev: 3, at: 1, doc: script('留着的', 3) }));
  const { sync, last } = await open(st, srv, T, key);
  srv.fail = true;
  const info = last();
  info.useIt();
  await T.runAll();
  assert.equal(srv.calls.at(-1).keepBefore, true);
  info.undo();
  srv.fail = false;
  await T.runAll();
  assert.equal(srv.calls.at(-1).keepBefore, false);
  assert.equal(srv.doc.scenes[0].beats[0].text, 'AI 重写的');
  await sync.dispose();
});

test('分集、档案也一样带 keepBefore', async () => {
  for (const [kind, mk] of [['plan:', plan], ['bible:', bible]]) {
    const T = fakeTimers(); const st = memStorage(); const key = newKey(kind); const srv = server(mk('AI 重出的', 6));
    st.setItem(key, JSON.stringify({ v: 1, rev: 4, at: 1, doc: mk('留着的', 4) }));
    const { sync, last } = await open(st, srv, T, key);
    assert.equal(last().changedSince, true);
    last().useIt();
    await T.runAll();
    assert.deepEqual(srv.calls, [{ keepBefore: true, text: '留着的' }], kind);
    await sync.dispose();
  }
});

test('提示的话（规格 20.4 第 1 条）', () => {
  assert.equal(typeof mod.putBackText, 'function');
  assert.equal(mod.putBackText(script('x')), '放回去了，换下来的那版在「历史」里');
  assert.equal(mod.putBackText(plan('x')), '放回去了，换下来的那份进了回收站');
  assert.equal(mod.putBackText(bible('x')), '放回去了，换下来的那份进了回收站');
});

// F4（第二轮修补）：没存上的字在浏览器里留一份（规格 18.3 第 6 条；H4 按 19.4 第 1 条改了两条）。
// 假的 document / window / localStorage，假时钟，不起服务。
import test from 'node:test';
import assert from 'node:assert/strict';

const fakeDoc = new EventTarget();
fakeDoc.visibilityState = 'visible';
const fakeWin = new EventTarget();
globalThis.document = fakeDoc;
globalThis.window = fakeWin;

const { createSyncDoc, stashKeyFor, STASH_MAX_BYTES } = await import('../../改编工作台/js/core/syncdoc.js');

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
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), map: m };
}
const KEY = 'wb:unsaved:p_test:script:e001';

// 一个假服务端：fail = true 时 PUT 回 500 diskBusy
function server(doc) {
  const srv = { doc: clone(doc), fail: false, puts: [] };
  srv.load = async () => clone(srv.doc);
  srv.save = async (d) => {
    srv.puts.push(clone(d));
    if (srv.fail) throw Object.assign(new Error('文件被别的程序占着，或者被设成了只读（杀毒软件、同步盘常这样）。字还在这一页上，先别关，过一会儿会自己再存。'), { status: 500, code: 'diskBusy' });
    srv.doc = { ...clone(d), rev: srv.doc.rev + 1 };
    return clone(srv.doc);
  };
  return srv;
}
const script = (text, rev = 3) => ({ rev, episodeId: 'e001', title: '一', scenes: [{ id: 's1', beats: [{ id: 'b1', text }] }] });

test('键：书的 id 从地址取，种类看文档的样子', () => {
  assert.equal(stashKeyFor(script('x'), '#/p/p_ab/script/e001'), 'wb:unsaved:p_ab:script:e001');
  assert.equal(stashKeyFor({ rev: 1, episodes: [] }, '#/p/p_ab/plan'), 'wb:unsaved:p_ab:plan:');
  assert.equal(stashKeyFor({ rev: 1, logline: '', characters: [] }, '#/p/p_ab/bible'), 'wb:unsaved:p_ab:bible:');
  assert.equal(stashKeyFor(script('x'), '#/'), null);
  assert.equal(stashKeyFor({ rev: 1, foo: 1 }, '#/p/p_ab/x'), null);
});

test('存盘失败 → 整份连同 rev 放进 localStorage，状态条用服务端的原话；存上了就清掉', async () => {
  const T = fakeTimers(); const st = memStorage(); const srv = server(script('原来的'));
  const states = [];
  const sync = createSyncDoc({ load: srv.load, save: srv.save, timers: T, storage: st, stashKey: KEY, onState: (s, i) => states.push([s, i.text]) });
  await sync.ready;
  srv.fail = true;
  sync.doc.scenes[0].beats[0].text = '新打的字';
  sync.touch();
  await T.runAll();
  const saved = JSON.parse(st.getItem(KEY));
  assert.equal(saved.rev, 3);
  assert.equal(saved.doc.scenes[0].beats[0].text, '新打的字');
  const err = states.find((s) => s[0] === 'error');
  assert.ok(err[1].startsWith('没存上：文件被别的程序占着'), err[1]);
  assert.ok(!err[1].includes('黑窗口'));
  srv.fail = false;
  await T.runAll();   // 5 秒后的重试
  assert.equal(srv.doc.scenes[0].beats[0].text, '新打的字');
  assert.equal(st.getItem(KEY), null, '存上了就清掉');
  await sync.dispose();
});

test('再打开：rev 对得上 → 提示；放回去 = 一次普通改动（replaced 重画 + 自动存）；能撤销', async () => {
  const T = fakeTimers(); const st = memStorage(); const srv = server(script('盘上的'));
  st.setItem(KEY, JSON.stringify({ v: 1, rev: 3, at: 1, doc: script('没存上的那段') }));
  let offer = null; const reasons = [];
  const sync = createSyncDoc({ load: srv.load, save: srv.save, timers: T, storage: st, stashKey: KEY, onUnsaved: (i) => { offer = i; }, onChange: (d, { reason }) => reasons.push(reason) });
  const docRef = await sync.ready;
  assert.ok(offer, '给了提示');
  assert.equal(sync.doc.scenes[0].beats[0].text, '盘上的', '没点之前不动');
  assert.equal(offer.useIt(), true);
  assert.equal(sync.doc, docRef, '还是同一个对象');
  assert.equal(sync.doc.scenes[0].beats[0].text, '没存上的那段');
  assert.equal(sync.doc.rev, 3);
  assert.deepEqual(reasons, ['load', 'replaced']);
  assert.equal(sync.dirty, true);
  await T.runAll();
  assert.equal(srv.doc.scenes[0].beats[0].text, '没存上的那段', '照常存上了');
  assert.equal(srv.doc.rev, 4);
  assert.equal(st.getItem(KEY), null);
  await sync.dispose();
});

test('内容和盘上一样 → 不提示，清掉；rev 对不上 → 照样提示（话不一样，规格 19.4 第 1 条）；不要了 → 清掉', async () => {
  for (const stash of [{ v: 1, rev: 3, doc: script('盘上的') }, { v: 1, rev: 2, doc: script('盘上的', 2) }]) {
    const T = fakeTimers(); const st = memStorage(); const srv = server(script('盘上的'));
    st.setItem(KEY, JSON.stringify(stash));
    let offer = null;
    const sync = createSyncDoc({ load: srv.load, save: srv.save, timers: T, storage: st, stashKey: KEY, onUnsaved: (i) => { offer = i; } });
    await sync.ready;
    assert.equal(offer, null, '内容一样');
    assert.equal(st.getItem(KEY), null, '内容一样');
    await sync.dispose();
  }
  {
    const T = fakeTimers(); const st = memStorage(); const srv = server(script('盘上的'));
    st.setItem(KEY, JSON.stringify({ v: 1, rev: 2, doc: script('旧的', 2) }));
    let offer = null;
    const sync = createSyncDoc({ load: srv.load, save: srv.save, timers: T, storage: st, stashKey: KEY, onUnsaved: (i) => { offer = i; } });
    await sync.ready;
    assert.ok(offer, 'rev 不对也提示');
    assert.equal(offer.text, '上次有一段字没存上（之后这份稿子又变过）');
    assert.ok(st.getItem(KEY), '没选之前留着');
    await sync.dispose();
  }
  const T = fakeTimers(); const st = memStorage(); const srv = server(script('盘上的'));
  st.setItem(KEY, JSON.stringify({ v: 1, rev: 3, doc: script('另一段') }));
  let offer = null;
  const sync = createSyncDoc({ load: srv.load, save: srv.save, timers: T, storage: st, stashKey: KEY, onUnsaved: (i) => { offer = i; } });
  await sync.ready;
  assert.equal(offer.text, '上次有一段字没存上');
  offer.drop();
  assert.equal(st.getItem(KEY), null);
  assert.equal(sync.doc.scenes[0].beats[0].text, '盘上的');
  assert.equal(srv.puts.length, 0);
  await sync.dispose();
});

test('点「放回去」之前稿子又变了 → 照样放得回去（整个换上来），存上了才清掉', async () => {
  const T = fakeTimers(); const st = memStorage(); const srv = server(script('盘上的'));
  st.setItem(KEY, JSON.stringify({ v: 1, rev: 3, doc: script('没存上的') }));
  let offer = null;
  const sync = createSyncDoc({ load: srv.load, save: srv.save, timers: T, storage: st, stashKey: KEY, onUnsaved: (i) => { offer = i; } });
  await sync.ready;
  srv.doc = script('AI 改过的', 4);
  sync.remote({ rev: 4 });
  await settle();
  assert.equal(sync.doc.rev, 4);
  assert.ok(st.getItem(KEY), '稿子变了也留着');
  assert.equal(offer.useIt(), true);
  assert.equal(sync.doc.scenes[0].beats[0].text, '没存上的');
  assert.ok(st.getItem(KEY), '还没存上，留着');
  await T.runAll();
  assert.equal(srv.doc.scenes[0].beats[0].text, '没存上的');
  assert.equal(st.getItem(KEY), null, '存上了才清');
  await sync.dispose();
});

test('关页时还有没存上的改动 → 留一份；超过 2 MB 不放', async () => {
  const T = fakeTimers(); const st = memStorage(); const srv = server(script('盘上的'));
  let hold = null;
  srv.save = () => new Promise((r) => { hold = r; });   // 存的请求一直没回来
  const sync = createSyncDoc({ load: srv.load, save: srv.save, timers: T, storage: st, stashKey: KEY });
  await sync.ready;
  sync.doc.scenes[0].beats[0].text = '刚打的';
  sync.touch();
  const ev = new Event('beforeunload', { cancelable: true });
  fakeWin.dispatchEvent(ev);
  assert.equal(JSON.parse(st.getItem(KEY)).doc.scenes[0].beats[0].text, '刚打的');
  // 太大的不放（更旧的那份也清掉）
  sync.doc.scenes[0].beats[0].text = 'x'.repeat(STASH_MAX_BYTES / 2 + 10);
  sync.touch();
  fakeWin.dispatchEvent(new Event('pagehide'));
  assert.equal(st.getItem(KEY), null);
  hold?.({ ...script('x', 4) });
  await settle();
});

test('没有 localStorage / 认不出键（Node 里、测试里）：什么都不做', async () => {
  const T = fakeTimers(); const srv = server(script('盘上的'));
  srv.fail = true;
  const sync = createSyncDoc({ load: srv.load, save: srv.save, timers: T });
  await sync.ready;
  sync.doc.title = '改';
  sync.touch();
  await T.runAll();
  assert.equal(sync.state, 'error');
});

// 推送（js/core/events.js）：本机服务只认带 X-Antou 头的请求，推送改用 fetch 一块一块读。
// 这里换掉 fetch，自己往回话里一块一块塞字，看：怎么切段（块切在一行、一个换行、一个字的中间）、
// 什么时候算连上 / 断了、断了按 1、2、5 秒再连、再连上发 reconnected、disconnect 和换项目掐得干净。
// 跑法：node --test 通用工具/测试/改编工作台/client.events.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { kit } from './tools/公用.mjs';
kit();   // 软件的公用零件（公用/*.js）：页面里 index.html 先引好的那几样，h()、请求、弹窗都靠它们

const EVENTS = new URL('../../改编工作台/js/core/events.js', import.meta.url).href;
let seq = 0;
const fresh = () => import(EVENTS + '?case=' + (++seq));   // 每个测试一份新的总线（模块里记着连没连上）
const enc = new TextEncoder();
const settle = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const REAL_FETCH = globalThis.fetch;

// 假的本机服务：每次请求记下来；回话由测试给：open(请求, { status, type }) 给回话头，send 塞字，end 读到头，fail 连不上
function fakeServer(t) {
  const reqs = [];
  globalThis.fetch = (url, init = {}) => new Promise((resolve, reject) => {
    const r = { url: String(url), init, headers: new Headers(init.headers), resolve, reject, ctl: null };
    reqs.push(r);
    init.signal?.addEventListener('abort', () => {
      const e = new DOMException('This operation was aborted', 'AbortError');
      reject(e);
      try { r.ctl?.error(e); } catch { /* 已经关了 */ }
    });
  });
  t.after(() => { globalThis.fetch = REAL_FETCH; });
  return {
    reqs,
    last: () => reqs[reqs.length - 1],
    open(r, { status = 200, type = 'text/event-stream; charset=utf-8' } = {}) {
      const body = new ReadableStream({ start(c) { r.ctl = c; } });
      r.resolve(new Response(body, { status, headers: { 'content-type': type } }));
    },
    send(r, chunk) { r.ctl.enqueue(typeof chunk === 'string' ? enc.encode(chunk) : chunk); },
    end(r) { r.ctl.close(); },
    fail(r) { r.reject(new TypeError('fetch failed')); },
  };
}

describe('读 SSE（sseParser）', () => {
  const run = async (chunks) => {
    const { sseParser } = await fresh();
    const out = [];
    const push = sseParser((type, data) => out.push([type, data]));
    for (const c of chunks) push(c);
    return out;
  };

  test('一段切在好几块里：名字、data 都拼得回来', async () => {
    assert.deepEqual(await run(['event: jo', 'b\ndata: {"id"', ':"j1"}\n', '\n']), [['job', '{"id":"j1"}']]);
    assert.deepEqual(await run(['event: job\ndata: 1\n\nevent: delta\nda', 'ta: 2\n\n']), [['job', '1'], ['delta', '2']]);
  });

  test('\\r\\n 换行；\\r 和 \\n 切在两块里也只算一个换行；只用 \\r 的也认', async () => {
    assert.deepEqual(await run(['event: delta\r\ndata: a\r', '\ndata: b\r\n\r', '\n']), [['delta', 'a\nb']]);
    assert.deepEqual(await run(['event: ping\rdata: {}\r\r']), [['ping', '{}']]);
    assert.deepEqual(await run(['data: x\r', '', '\n\r\n']), [['message', 'x']], '中间来了个空块，记着的 \\r 照样算数');
  });

  test('冒号开头的是注释；没有 data 的段不算事件；data 有好几行用 \\n 接起来；冒号后面没空格也行', async () => {
    assert.deepEqual(await run([': 连上了\n\n', 'event: changed\n\n', 'data: 第一行\ndata: 第二行\ndata:\n\n', 'event: job\ndata:{"a":1}\n\n']),
      [['message', '第一行\n第二行\n'], ['job', '{"a":1}']]);
  });

  test('别的字段（id、retry）不管；没写冒号的整行当字段名；值前面只去掉一个空格', async () => {
    assert.deepEqual(await run(['id: 7\nretry: 100\ndata:  两个空格\nevent\ndata\n\n']), [['message', ' 两个空格\n']]);
  });

  test('还没收到空行的那一段先不发', async () => {
    assert.deepEqual(await run(['event: job\ndata: {"id":"j9"}\n']), []);
  });
});

describe('推送的连接（bus）', () => {
  test('连上：地址在 /api/adapt/events 下带 pid，带 X-Antou 和 Accept，不缓存；回话头到了才算连上', async (t) => {
    const { bus } = await fresh();
    const srv = fakeServer(t);
    const log = [];
    bus.on('*', (type, data) => log.push([type, data]));
    bus.connect('p 1');
    assert.equal(srv.reqs.length, 1);
    const r = srv.last();
    assert.equal(r.url, '/api/adapt/events?pid=p%201');
    assert.equal(r.headers.get('x-antou'), '1');
    assert.equal(r.headers.get('accept'), 'text/event-stream');
    assert.equal(r.init.cache, 'no-store');
    assert.ok(r.init.signal instanceof AbortSignal);
    assert.equal(bus.pid, 'p 1');
    assert.equal(bus.connected, false, '回话头还没到');
    srv.open(r);
    await settle();
    assert.equal(bus.connected, true);
    assert.deepEqual(log, [['connection', { state: 'open', pid: 'p 1' }]]);
    bus.disconnect();
  });

  test('服务端事件照名字转到总线：job、delta、changed（没带 pid 的补上）、ping；别的名字不转；一个字切在两块里也对', async (t) => {
    const { bus } = await fresh();
    const srv = fakeServer(t);
    const got = [];
    for (const type of ['job', 'delta', 'changed', 'ping', 'message', 'other']) bus.on(type, (d) => got.push([type, d]));
    bus.connect('p1');
    const r = srv.last();
    srv.open(r);
    await settle();
    srv.send(r, ': 连上了\n\nevent: job\ndata: {"id":"j1","state":"running"}\n\nevent: cha');
    srv.send(r, 'nged\r\ndata: {"what":"plan"}\r\n\r\n');
    const delta = enc.encode('event: delta\ndata: {"text":"雾港"}\n\n');
    const cut = enc.encode('event: delta\ndata: {"text":"').length + 1;   // 「雾」的三个字节中间
    srv.send(r, delta.slice(0, cut));
    srv.send(r, delta.slice(cut));
    srv.send(r, 'event: changed\ndata: {"what":"bible","pid":"p9"}\n\nevent: other\ndata: {}\n\ndata: 没名字\n\nevent: ping\ndata: {"t":1}\n\nevent: delta\ndata: 不是 JSON\n\n');
    await settle();
    assert.deepEqual(got, [
      ['job', { id: 'j1', state: 'running' }],
      ['changed', { what: 'plan', pid: 'p1' }],
      ['delta', { text: '雾港' }],
      ['changed', { what: 'bible', pid: 'p9' }],
      ['ping', { t: 1 }],
      ['delta', '不是 JSON'],
    ]);
    bus.disconnect();
  });

  test('读到头（服务端关了）：标断了，1 秒后再连；再连上发 reconnected', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { bus } = await fresh();
    const srv = fakeServer(t);
    const log = [];
    bus.on('*', (type, data) => log.push([type, data]));
    bus.connect('p1');
    srv.open(srv.last());
    await settle();
    srv.end(srv.last());
    await settle();
    assert.deepEqual(log, [['connection', { state: 'open', pid: 'p1' }], ['connection', { state: 'lost', pid: 'p1' }]]);
    assert.equal(bus.connected, false);
    t.mock.timers.tick(999);
    await settle();
    assert.equal(srv.reqs.length, 1, '还没到 1 秒');
    t.mock.timers.tick(1);
    await settle();
    assert.equal(srv.reqs.length, 2);
    assert.equal(srv.last().url, '/api/adapt/events?pid=p1');
    srv.open(srv.last());
    await settle();
    assert.deepEqual(log.slice(2), [['connection', { state: 'open', pid: 'p1' }], ['reconnected', { pid: 'p1' }]]);
    assert.equal(bus.connected, true);
    bus.disconnect();
  });

  test('读到一半断了（连接出错）：也算断了，照样再连', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { bus } = await fresh();
    const srv = fakeServer(t);
    const log = [];
    bus.on('connection', (d) => log.push(d.state));
    bus.connect('p1');
    const r = srv.last();
    srv.open(r);
    await settle();
    srv.send(r, 'event: job\ndata: {"id"');
    r.ctl.error(new TypeError('terminated'));
    await settle();
    assert.deepEqual(log, ['open', 'lost']);
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(srv.reqs.length, 2);
    bus.disconnect();
  });

  test('回话不是 2xx、不是推送、根本连不上：都算断了，按 1、2、5、5 秒再连；断着时只报一次', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { bus } = await fresh();
    const srv = fakeServer(t);
    const log = [];
    bus.on('connection', (d) => log.push(d.state));
    bus.connect('p1');
    srv.open(srv.last(), { status: 503, type: 'text/plain; charset=utf-8' });   // 本机服务说正在开
    srv.end(srv.last());   // 这句话说完了（不是 2xx 时 公用/底座.js 先把回话读完再报错）
    await settle();
    assert.deepEqual(log, ['lost']);
    const waits = [];
    for (const how of ['html', 'fail', 'fail', 'fail']) {
      const n = srv.reqs.length;
      let waited = 0;
      while (srv.reqs.length === n) {
        t.mock.timers.tick(500);
        waited += 500;
        await settle();
        assert.ok(waited <= 10000, '等了太久还没再连');
      }
      waits.push(waited);
      if (how === 'html') srv.open(srv.last(), { status: 200, type: 'text/html; charset=utf-8' });
      else srv.fail(srv.last());
      await settle();
    }
    assert.deepEqual(waits, [1000, 2000, 5000, 5000]);
    assert.deepEqual(log, ['lost']);
    assert.equal(bus.connected, false);
    bus.disconnect();
  });

  test('disconnect：正在连的、连着的都掐掉；不报断了，也不再连', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { bus } = await fresh();
    const srv = fakeServer(t);
    const log = [];
    bus.on('connection', (d) => log.push(d.state));
    bus.connect('p1');
    const pending = srv.last();
    bus.disconnect();
    assert.equal(pending.init.signal.aborted, true, '回话头还没到就掐');
    assert.equal(bus.pid, null);
    await settle();
    bus.connect('p2');
    const r = srv.last();
    srv.open(r);
    await settle();
    assert.equal(bus.connected, true);
    bus.disconnect();
    assert.equal(r.init.signal.aborted, true, '连着的也掐');
    assert.equal(bus.connected, false);
    await settle();
    t.mock.timers.tick(10000);
    await settle();
    assert.equal(srv.reqs.length, 2, '掐掉以后不再连');
    assert.deepEqual(log, ['open'], '自己掐的不算断了');
  });

  test('同一个项目再 connect 不重连；换项目：掐掉旧的、连新的，旧的那条后来断了也不管', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { bus } = await fresh();
    const srv = fakeServer(t);
    const log = [];
    bus.on('connection', (d) => log.push([d.state, d.pid]));
    bus.connect('p1');
    bus.connect('p1');
    assert.equal(srv.reqs.length, 1, '正在连：不再起一条');
    const old = srv.last();
    srv.open(old);
    await settle();
    bus.connect('p1');
    assert.equal(srv.reqs.length, 1, '连着：不再起一条');
    bus.connect('p2');
    assert.equal(old.init.signal.aborted, true);
    assert.equal(srv.reqs.length, 2);
    assert.equal(srv.last().url, '/api/adapt/events?pid=p2');
    assert.equal(bus.pid, 'p2');
    srv.open(srv.last());
    await settle();
    t.mock.timers.tick(10000);
    await settle();
    assert.equal(srv.reqs.length, 2);
    assert.deepEqual(log, [['open', 'p1'], ['open', 'p2']], '新项目头一回连上不发 reconnected，旧的也不报断');
    bus.disconnect();
  });

  test('不在项目里（没有 pid）：地址不带问号', async (t) => {
    const { bus } = await fresh();
    const srv = fakeServer(t);
    bus.connect(null);
    assert.equal(srv.last().url, '/api/adapt/events');
    bus.disconnect();
  });
});

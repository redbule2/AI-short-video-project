// 并进桌面软件以后的页面这头（接手 K1 里前端那几样）：
// 接口都经本机服务的 /api/adapt（base.js）；请求、上传都带 X-Antou: 1（api.js）；导出不下载，文件就在导出文件夹里（export.js）；
// 出错说人话（连不上、本机服务正在开、它还不认识小说改编）；首页只接软件的皮肤和随身带的宋体；
// 颜色只走皮肤的变量；单开那一套（8799、.bat、深色模式、gzt:api）一点不留。推送（events.js）在 client.events.test.mjs。
// 跑法：node --test 通用工具/测试/改编工作台/client.inapp.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as base from '../../改编工作台/js/core/base.js';
import { api, ApiError, notUp, whyDown, serviceVersion } from '../../改编工作台/js/core/api.js';
import { doneSay, mount as mountExport } from '../../改编工作台/js/views/export.js';
import { startJob, roundText, roundButtons, watchRound } from '../../改编工作台/js/core/ai.js';
import { store } from '../../改编工作台/js/core/store.js';
import { kit } from './tools/公用.mjs';
kit();   // 软件的公用零件（公用/*.js）：页面里 index.html 先引好的那几样，h()、请求、弹窗都靠它们

const { apiUrl, HDR } = base;
const APP = path.resolve(import.meta.dirname, '..', '..', '改编工作台');
const TOOLS = path.resolve(APP, '..');
const read = (...p) => fs.readFileSync(path.join(APP, ...p), 'utf8');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
const rel = (f) => path.relative(APP, f).split(path.sep).join('/');
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const plain = (status, text) => new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

// 测试里换掉的几样，原来的先记下，每个测试完换回来（一个测试里换几次也只认最早那一份）
const REAL = { fetch: globalThis.fetch, XMLHttpRequest: Object.getOwnPropertyDescriptor(globalThis, 'XMLHttpRequest'), document: Object.getOwnPropertyDescriptor(globalThis, 'document') };
function putBack(name) {
  if (name === 'fetch') { globalThis.fetch = REAL.fetch; return; }
  if (REAL[name]) Object.defineProperty(globalThis, name, REAL[name]); else delete globalThis[name];
}

// 换掉 fetch：记下每次怎么发的（地址、init、整理过的头），回话由 answer(地址, init) 给
function stubFetch(t, answer) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, headers: new Headers(init.headers) });
    return answer(String(url), init);
  };
  t.after(() => putBack('fetch'));
  return calls;
}

// 换掉 XMLHttpRequest（上传用）：onSend(xhr) 里决定怎么回
function stubXhr(t, onSend) {
  const made = [];
  class FakeXhr {
    constructor() { this.headers = {}; this.upload = {}; this.sent = false; made.push(this); }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(body) { this.sent = true; this.body = body; onSend(this); }
    abort() { this.aborted = true; }
  }
  globalThis.XMLHttpRequest = FakeXhr;
  t.after(() => putBack('XMLHttpRequest'));
  return made;
}

describe('接口在哪（base.js）', () => {
  test('/api/x → /api/adapt/x；光写名字 → /api/adapt/x；问号后面照带', () => {
    assert.equal(apiUrl('/api/projects'), '/api/adapt/projects');
    assert.equal(apiUrl('/api/projects/p1/scripts/e1?keepBefore=1'), '/api/adapt/projects/p1/scripts/e1?keepBefore=1');
    assert.equal(apiUrl('/api/events?pid=p1'), '/api/adapt/events?pid=p1');
    assert.equal(apiUrl('settings'), '/api/adapt/settings');
    assert.equal(apiUrl('health'), '/api/adapt/health');
  });

  test('写全了的（http、https 开头）原样回；两个斜杠开头的也留在本机服务上，不会跑到别的网站去', () => {
    assert.equal(apiUrl('http://127.0.0.1:1/x'), 'http://127.0.0.1:1/x');
    assert.equal(apiUrl('https://example.test/y'), 'https://example.test/y');
    assert.equal(apiUrl('//evil.example/x'), '/api/adapt/evil.example/x');
  });

  test('只剩 apiUrl：不看页面开在哪、不看 localStorage（单开那一套删了）；那个头只在软件的 Base.HDR（公用/底座.js）', () => {
    assert.deepEqual(Object.keys(base).sort(), ['apiUrl']);
    const HDR = window.Base.HDR;
    assert.deepEqual({ ...HDR }, { 'X-Antou': '1' });
    assert.ok(Object.isFrozen(HDR), '头是定死的，谁也改不了');
    assert.ok(!/X-Antou'\s*:/.test(read('js', 'core', 'base.js') + read('js', 'core', 'api.js')), '小说改编自己不另写这个头');
  });
});

describe('发请求（api.js）：都带 X-Antou: 1，地址都在 /api/adapt 下', () => {
  test('get 带查询、post / put / patch / del 带 JSON；都经 Base.LINK.req 发，keepalive 不开', async (t) => {
    const calls = stubFetch(t, () => json(200, { ok: 1 }));
    assert.deepEqual(await api.get('/api/projects', { q: '雾港', n: 2, skip: null }), { ok: 1 });
    await api.post('/api/settings', { engine: 'mock' });
    await api.put('/api/projects/p1/plan', { rev: 3 });
    await api.patch('/api/projects/p1', { settings: {} });
    await api.del('/api/projects/p1');
    await api.put('/api/projects/p1/bible', { rev: 1 });
    assert.deepEqual(calls.map((c) => [c.init.method, c.url]), [
      ['GET', '/api/adapt/projects?q=%E9%9B%BE%E6%B8%AF&n=2'],
      ['POST', '/api/adapt/settings'],
      ['PUT', '/api/adapt/projects/p1/plan'],
      ['PATCH', '/api/adapt/projects/p1'],
      ['DELETE', '/api/adapt/projects/p1'],
      ['PUT', '/api/adapt/projects/p1/bible'],
    ]);
    for (const c of calls) {
      assert.equal(c.headers.get('x-antou'), '1', c.url);
      assert.equal(c.headers.get('accept'), 'application/json', c.url);
    }
    assert.equal(calls[0].init.body, undefined);
    assert.equal(calls[1].headers.get('content-type'), 'application/json');
    assert.equal(calls[1].init.body, '{"engine":"mock"}');
    assert.equal(calls[4].init.body, undefined, 'del 没给请求体就不带');
    for (const c of calls) assert.ok(!c.init.keepalive, c.url);
    assert.ok(!/keepalive/.test(read('js', 'core', 'api.js')), 'api.js 里不再有 keepalive');
    assert.match(read('js', 'core', 'api.js'), /window\.Base\.LINK\.req\(/, '请求都经软件的 LINK.req（公用/底座.js）');
  });

  test('204 回 null；取消用的 signal 交给 fetch', async (t) => {
    const calls = stubFetch(t, () => new Response(null, { status: 204 }));
    const ac = new AbortController();
    assert.equal(await api.post('/api/jobs/j1/pause', null, { signal: ac.signal }), null);
    assert.equal(calls[0].init.signal, ac.signal);
    assert.equal(calls[0].headers.get('x-antou'), '1');
  });
});

describe('出错说人话（api.js）', () => {
  // 给人看的话里不许有的：.bat、黑窗口、端口、重开「工作台」
  const FORBIDDEN = /\.bat|黑窗口|端口|8799|127\.0\.0\.1|工作台|启动/;
  async function fail(t, answer, call = () => api.get('/api/projects', null, { quiet: true })) {
    stubFetch(t, answer);
    const err = await call().then(() => null, (e) => e);
    assert.ok(err instanceof ApiError, '要抛 ApiError：' + err);
    assert.doesNotMatch(err.message, FORBIDDEN);
    return err;
  }

  test('连不上本机服务：说它会自己重开、等几秒；一直不行就关掉软件重新打开。算「后台还没开好」', async (t) => {
    const err = await fail(t, () => { throw new TypeError('fetch failed'); });
    assert.equal(err.code, 'network');
    assert.equal(err.status, 0);
    assert.match(err.message, /连不上软件的本机服务/);
    assert.match(err.message, /自己重开/);
    assert.match(err.message, /关掉软件重新打开/);
    assert.equal(notUp(err), true);
  });

  test('取消了：aborted，不算后台没开好', async (t) => {
    const err = await fail(t, () => { throw new DOMException('aborted', 'AbortError'); });
    assert.equal(err.code, 'aborted');
    assert.equal(notUp(err), false);
  });

  test('后台说了原因（JSON）：照它说的；没说的照状态码补一句', async (t) => {
    let err = await fail(t, () => json(404, { error: { code: 'notFound', message: '找不到这个项目。' } }));
    assert.deepEqual([err.status, err.code, err.message, notUp(err)], [404, 'notFound', '找不到这个项目。', false]);
    err = await fail(t, () => json(400, { error: { code: 'badSetting', message: '同时读几章，要在 1 到 8 之间。' } }));
    assert.deepEqual([err.code, err.message], ['badSetting', '同时读几章，要在 1 到 8 之间。']);
    err = await fail(t, () => json(409, { current: { rev: 4 } }));
    assert.deepEqual([err.code, err.message], ['conflict', '这份东西在别处改过了。']);
    assert.deepEqual(err.data, { current: { rev: 4 } });
    err = await fail(t, () => json(404, {}));
    assert.equal(err.message, '没找到要的东西，可能已经被删了。');
    assert.equal(notUp(err), false, '后台回的 404 是真没有，不是没开好');
  });

  test('本机服务自己先答的（不是 JSON）：403 不认、404 是旧版还不认识小说改编、503 正在开、503「没装上」', async (t) => {
    let err = await fail(t, () => plain(403, '缺少 X-Antou'));
    assert.deepEqual([err.status, err.code], [403, 'http403']);
    assert.match(err.message, /本机服务不认这个请求/);
    assert.equal(notUp(err), false);
    assert.equal(whyDown(err), null);
    err = await fail(t, () => plain(404, '没有这个接口'));
    assert.match(err.message, /本机服务是旧版，还不认识小说改编/);
    assert.match(err.message, /重启一下电脑，再打开这一页/, '12-14 起不叫人去 Claude 里说（不一定用 Claude）');
    assert.doesNotMatch(err.message, /关掉软件重新打开/, '旧版的本机服务不是软件开的，关掉软件再开还是它：不许这么说');
    assert.equal(notUp(err), true);
    assert.equal(whyDown(err), 'old');
    err = await fail(t, () => plain(503, ''));
    assert.match(err.message, /本机服务正在开或刚重开/);
    assert.equal(notUp(err), true);
    assert.equal(whyDown(err), 'wait');
    err = await fail(t, () => plain(503, '小说改编没装上，看服务的输出'));
    assert.match(err.message, /小说改编没装好/);
    assert.doesNotMatch(err.message, /正在开|等几秒/, '没装上等多久都不会好');
    assert.equal(whyDown(err), 'missing');
  });

  test('为什么连不上（whyDown）：挂接那一层的 503 分「等一等」「在别处开着」「放书的文件夹被改了名」；后台自己的错不算', async (t) => {
    let err = await fail(t, () => json(503, { error: { code: 'down', message: '小说改编的后台没开起来，过一会儿再试。' } }));
    assert.equal(whyDown(err), 'wait');
    err = await fail(t, () => json(503, { error: { code: 'resting', message: '小说改编的后台刚才接连出错，歇半分钟以后会自己再试。' } }));
    assert.equal(whyDown(err), 'wait');
    err = await fail(t, () => json(503, { error: { code: 'slow', message: '小说改编的后台这一下做得太久，页面先不等了，它多半还在接着做。过一会儿刷新看看结果，先别再点一次。' } }));
    assert.equal(whyDown(err), 'wait', '做得太久先不等了：后台开着');
    err = await fail(t, () => json(503, { error: { code: 'missing', message: '小说改编没装全（少了文件 server/lib/ids.mjs），后台开不起来。' } }));
    assert.equal(whyDown(err), 'missing', '挂接那一层说后台没装全：等多久都不会好，出「没装好」那一页（以前当成正在开，一直等）');
    assert.match(err.message, /server\/lib\/ids\.mjs/, '照它说的少了哪个文件');
    err = await fail(t, () => json(503, { error: { code: 'stuck', message: '小说改编的后台好一阵没回话了，正在重开，过一会儿再试。' } }));
    assert.equal(whyDown(err), 'wait', '卡住了正在重开：等一等');
    err = await fail(t, () => json(503, { error: { code: 'elsewhere', message: '小说改编已经在另一份本机服务里开着。' } }));
    assert.equal(whyDown(err), 'elsewhere');
    assert.equal(notUp(err), true);
    err = await fail(t, () => json(503, { error: { code: 'moved', message: '放书的文件夹「项目\\.改编」不见了，「项目\\改编的书」像是它（名字被改过）。把名字改回「.改编」再试。' } }));
    assert.equal(whyDown(err), 'moved');
    assert.match(err.message, /改编的书/, '照挂接那一层说的：是哪个文件夹');
    err = await fail(t, () => json(503, { error: { code: 'lost', message: '和小说改编的后台断开了，再试一次。' } }));
    assert.equal(whyDown(err), 'wait', '别的 503 一律先当还没好（照原来的 notUp）');
    err = await fail(t, () => json(500, { error: { code: 'internal', message: '后台出错了。' } }));
    assert.equal(whyDown(err), null);
    err = await fail(t, () => { throw new TypeError('fetch failed'); });
    assert.equal(whyDown(err), 'wait');
    assert.equal(whyDown(null), null);
  });

  test('本机服务是第几版（serviceVersion）：问它自己的 /api/ping（带 X-Antou，不经 /api/adapt）；问不到回 null', async (t) => {
    let calls = stubFetch(t, () => json(200, { root: 'root', v: 33 }));
    assert.equal(await serviceVersion(), 33);
    assert.equal(calls[0].url, '/api/ping');
    assert.equal(calls[0].headers.get('x-antou'), '1');
    calls = stubFetch(t, () => plain(403, '缺少 X-Antou'));
    assert.equal(await serviceVersion(), null);
    calls = stubFetch(t, () => { throw new TypeError('fetch failed'); });
    assert.equal(await serviceVersion(), null);
    calls = stubFetch(t, () => json(200, {}));
    assert.equal(await serviceVersion(), null, '回话里没有版本号');
  });

  test('挂接那一层回的 503（JSON，带原因）：照它说的，也算还没开好；别的 5xx 不算', async (t) => {
    let err = await fail(t, () => json(503, { error: { code: 'adaptDown', message: '小说改编的后台连着出了几次错，半分钟后再试。' } }));
    assert.deepEqual([err.code, err.message, notUp(err)], ['adaptDown', '小说改编的后台连着出了几次错，半分钟后再试。', true]);
    for (const status of [500, 502]) {
      err = await fail(t, () => plain(status, 'boom'));
      assert.match(err.message, /本机服务出了点问题/);
      assert.match(err.message, /关掉软件重新打开/);
      assert.equal(notUp(err), false, String(status));
    }
  });
});

describe('上传（api.upload）', () => {
  test('带 X-Antou: 1，原始字节，地址在 /api/adapt 下；回 JSON', async (t) => {
    const made = stubXhr(t, (x) => { x.status = 200; x.responseText = '{"project":{"id":"p1"}}'; x.onload(); });
    const file = { size: 3, name: '雾港来信.txt' };
    const res = await api.upload('/api/projects/import?name=' + encodeURIComponent(file.name), file);
    assert.deepEqual(res, { project: { id: 'p1' } });
    assert.equal(made[0].method, 'POST');
    assert.equal(made[0].url, '/api/adapt/projects/import?name=%E9%9B%BE%E6%B8%AF%E6%9D%A5%E4%BF%A1.txt');
    assert.equal(made[0].headers['X-Antou'], '1');
    assert.equal(made[0].headers['Content-Type'], 'application/octet-stream');
    assert.equal(made[0].body, file);
  });

  test('连不上 → network；本机服务说正在开 → 503 说人话；还没发就取消 → aborted，不发', async (t) => {
    stubXhr(t, (x) => x.onerror());
    let err = await api.upload('/api/projects/import', { size: 1 }, null, { quiet: true }).then(() => null, (e) => e);
    assert.deepEqual([err.code, notUp(err)], ['network', true]);
    stubXhr(t, (x) => { x.status = 503; x.responseText = ''; x.onload(); });
    err = await api.upload('/api/projects/import', { size: 1 }, null, { quiet: true }).then(() => null, (e) => e);
    assert.match(err.message, /本机服务正在开或刚重开/);
    const made = stubXhr(t, () => assert.fail('取消了还发出去'));
    const ac = new AbortController();
    ac.abort();
    err = await api.upload('/api/projects/import', { size: 1 }, null, { quiet: true, signal: ac.signal }).then(() => null, (e) => e);
    assert.equal(err.code, 'aborted');
    assert.equal(made[0].sent, false);
  });
});

describe('导好以后（export.js）：不下载、不弹「另存为」，文件就在这本书的导出文件夹里', () => {
  // 够导出页用的小假页面：建节点、挂子节点、往下找、点按钮。往 body 上挂的东西记着（下载要往上挂一个 <a download>，不该有）
  function fakeDom(t) {
    const body = { kids: [], appendChild(el) { this.kids.push(el); return el; } };
    class El {
      constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.nodeType = 1;
        this.children = [];
        this.attrs = {};
        this.dataset = {};
        this.on = {};
        this.className = '';
        this.style = { cssText: '', setProperty(k, v) { this[k] = v; } };
        this.content = { firstElementChild: null };   // <template>：node 里没有图标，iconNode 换成空的字
        const names = () => this.className.split(/\s+/).filter(Boolean);
        this.classList = {
          add: (...c) => { this.className = [...new Set([...names(), ...c])].join(' '); },
          remove: (...c) => { this.className = names().filter((x) => !c.includes(x)).join(' '); },
          toggle: (c, want = !names().includes(c)) => { if (want) this.classList.add(c); else this.classList.remove(c); return want; },
          contains: (c) => names().includes(c),
        };
      }
      setAttribute(k, v) { this.attrs[k] = String(v); }
      getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
      addEventListener(type, fn) { (this.on[type] ||= []).push(fn); }
      removeEventListener(type, fn) { this.on[type] = (this.on[type] || []).filter((f) => f !== fn); }
      appendChild(c) { this.children.push(c); return c; }
      append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? { nodeType: 3, text: c } : c); }   // 公用/界面.js 的 h() 用 append
      replaceChildren(...cs) { this.children = []; for (const c of cs) this.appendChild(c); }
      set innerHTML(v) { this.children = []; this.html = String(v); }
      set textContent(v) { this.children = [{ nodeType: 3, text: String(v) }]; }
      get textContent() { return this.children.map((c) => (c.nodeType === 3 ? c.text : c.textContent)).join(''); }
      click() { for (const f of this.on.click || []) f({ preventDefault() {}, target: this }); }
      // 往下找：test(节点) 为真的都要
      all(test) { return this.children.filter((c) => c.nodeType === 1).flatMap((c) => [...(test(c) ? [c] : []), ...c.all(test)]); }
      querySelector(sel) { return this.all((n) => n.classList.contains(sel.replace(/^\./, '')))[0] || null; }
    }
    globalThis.document = { body, createElement: (tag) => new El(tag), createElementNS: (_ns, tag) => new El(tag), createTextNode: (text) => ({ nodeType: 3, text: String(text) }) };   // 图标是 svg（公用/界面.js 的 UI.icon）
    t.after(() => putBack('document'));
    return { body, root: new El('div') };
  }

  // 导出页要的几样：接口（预览、导出、打开文件夹）每一次都记下；提示条每一条都记下（带 close）
  // files：这一回导出后台回的文件名（导出文件夹里的相对路径）；exportFails / openFails：让那一下出错
  function fakeCtx({ format = 'review', files = [], skipped = [], warnings = [], exportFails = null, openFails = null, openAnswer = null }) {
    const calls = [];
    const toasts = [];
    let project = { id: 'p1', title: '雾港来信', lastExport: null };
    const api = {
      async post(p, body, opts) {
        calls.push({ path: p, body, opts });
        if (p.endsWith('/export/preview')) return { html: '<p>预览</p>', text: '预览', count: 2 };
        if (p.endsWith('/export')) {
          if (exportFails) throw exportFails;
          const list = Array.isArray(files[0]) ? files.shift() : files;   // 给了几组就一回用一组
          return { dir: 'X:/书/导出', files: list.map((name) => ({ name })), skipped, warnings, count: 2,
            lastExport: { at: '2026-12-13 10:00:00', format: body.format, from: 1, to: 2, files: list } };
        }
        if (p === '/api/open-folder') { if (openFails) throw openFails; return openAnswer || { ok: true, dir: 'X:/书/导出', opened: false }; }
        throw new Error('没备这个接口：' + p);
      },
    };
    const store = {
      async load(pid, what) {
        if (what === 'plan') return { episodes: [{ id: 'e001', no: 1 }, { id: 'e002', no: 2 }] };
        if (what === 'scripts') return [{ episodeId: 'e001', status: 'final' }, { episodeId: 'e002', status: 'draft' }];
        return project;
      },
      get: (k) => (k === 'project' ? project : null),
      set: (k, v) => { if (k === 'project') project = v; },
      sub: () => () => {},
    };
    const prefs = { get: (k, d) => (k === 'export.format' ? format : d), set: () => {} };
    const ui = { toast: (msg, opts = {}) => { const one = { msg, opts, closed: 0, close() { this.closed++; } }; toasts.push(one); return one; } };
    return { ctx: { pid: 'p1', api, store, prefs, ui, refresh: () => {}, navigate: () => {} }, calls, toasts };
  }

  // 开导出页：页面自己取东西（fetch）、做下载用的 blob: 地址，都记下来（都不该有）
  async function openPage(t, opts) {
    const dom = fakeDom(t);
    const f = fakeCtx(opts);
    const fetches = stubFetch(t, () => { throw new Error('导出页不该自己取东西'); });
    const made = URL.createObjectURL.mock ? URL.createObjectURL : t.mock.method(URL, 'createObjectURL', () => 'blob:x');
    const blobs = { get length() { return made.mock.callCount(); } };
    const view = await mountExport(dom.root, f.ctx);
    t.after(() => view.unmount());
    const goBtn = dom.root.all((n) => n.classList.contains('btn--lg'))[0];
    assert.ok(goBtn && !goBtn.disabled, '「导出」按钮在、能点');
    const settle = () => new Promise((r) => setTimeout(r, 0));
    const go = async () => { goBtn.click(); await settle(); await settle(); };
    // 左栏结果区里「导好了」那一块：{ text, btn（主按钮） }
    const doneNote = () => {
      const n = dom.root.all((x) => x.classList.contains('note') && x.textContent.startsWith('导好了'));
      return n.map((x) => ({ text: x.children[0].textContent, btn: x.all((b) => b.tagName === 'BUTTON')[0] }));
    };
    return { ...dom, ...f, view, goBtn, go, fetches, blobs, doneNote, settle };
  }

  test('怎么说（doneSay）：一个文件只说文件名（不带路径）；几个文件说都在导出文件夹里（「给流水线」那种导出 12-14 删了，不再数「流水线」里的 Word）', () => {
    assert.equal(doneSay([{ name: '雾港来信_第1-2集_审稿.docx' }]), '导好了：雾港来信_第1-2集_审稿.docx，在导出文件夹里。');
    assert.equal(doneSay([{ name: '雾港来信_第1集.txt' }]), '导好了：雾港来信_第1集.txt，在导出文件夹里。');
    assert.equal(doneSay([{ name: '子文件夹/第1集.txt' }]), '导好了：第1集.txt，在导出文件夹里。', '只给文件名，不带文件夹');
    assert.equal(doneSay(['雾港来信_第1-3集.txt', '流水线/第1-1段/第1-1段_剧本.docx'].map((name) => ({ name }))), '导好了，共 2 个文件，都在导出文件夹里。');
    assert.equal(doneSay([{ name: 'a.txt' }, { name: 'b.txt' }]), '导好了，共 2 个文件，都在导出文件夹里。');
    assert.equal(doneSay([]), '导好了，在导出文件夹里。');
    assert.equal(doneSay(undefined), '导好了，在导出文件夹里。');
  });

  test('一个文件（审稿 Word）：只调导出接口，不取文件、不下载；提示条带「打开文件夹」，照带按钮的停几秒（不一直挡着预览）；左栏留同一句话和主按钮「打开文件夹」', async (t) => {
    const p = await openPage(t, { files: ['雾港来信_第1-2集_审稿.docx'] });
    await p.go();
    const ex = p.calls.filter((c) => c.path.endsWith('/export'));
    assert.equal(ex.length, 1);
    assert.equal(ex[0].path, '/api/projects/p1/export');
    assert.deepEqual(ex[0].body, { format: 'review', from: 1, to: 2, onlyFinal: false, withSec: true, withSrc: false });
    const said = '导好了：雾港来信_第1-2集_审稿.docx，在导出文件夹里。';
    assert.equal(p.toasts.length, 1);
    assert.equal(p.toasts[0].msg, said);
    assert.equal(p.toasts[0].opts.ms, undefined, '提示条用带按钮的默认时长（停几秒、鼠标放上去不走），不一直挡着右边的预览');
    assert.deepEqual(p.toasts[0].opts.actions.map((a) => a.label), ['打开文件夹']);
    assert.equal(p.toasts[0].opts.type, undefined);
    const note = p.doneNote();
    assert.equal(note.length, 1, '左栏留一份');
    assert.equal(note[0].text, said);
    assert.equal(note[0].btn.textContent, '打开文件夹');
    assert.ok(note[0].btn.classList.contains('btn--primary'), '是主按钮');
    // 不下载：页面没自己取东西、没做 blob: 地址、没往页面上挂 <a download>
    assert.equal(p.fetches.length, 0);
    assert.equal(p.blobs.length, 0);
    assert.equal(p.body.kids.length, 0);
    assert.ok(!p.goBtn.disabled && !p.goBtn.classList.contains('is-busy'), '导完按钮回来');
    // 两个「打开文件夹」都调 /api/open-folder（带这本书的 pid）
    note[0].btn.click();
    p.toasts[0].opts.actions[0].fn();
    await p.settle();
    assert.deepEqual(p.calls.filter((c) => c.path === '/api/open-folder').map((c) => [c.body, c.opts]), [[{ pid: 'p1' }, { quiet: true }], [{ pid: 'p1' }, { quiet: true }]]);
    assert.equal(p.toasts.length, 1, '打开文件夹没出错就不出声');
  });

  test('纯文本也一样：提示条停几秒、左栏留一份；跳过的集、提醒照旧显示；再导一回先收掉上一条提示条', async (t) => {
    const p = await openPage(t, { format: 'text', files: [['雾港来信_第1-2集.txt'], ['雾港来信_第1集.txt']], skipped: [{ no: 3, reason: '还没写' }], warnings: ['第 2 集有一条太长'] });
    await p.go();
    const said = '导好了：雾港来信_第1-2集.txt，在导出文件夹里。';
    assert.equal(p.calls.find((c) => c.path.endsWith('/export')).body.format, 'text');
    assert.equal(p.toasts[0].msg, said);
    assert.equal(p.toasts[0].opts.ms, undefined);
    assert.deepEqual(p.toasts[0].opts.actions.map((a) => a.label), ['打开文件夹']);
    assert.deepEqual(p.doneNote().map((x) => x.text), [said]);
    const warn = p.root.all((x) => x.classList.contains('note--warn'));
    assert.equal(warn.length, 1);
    assert.match(warn[0].textContent, /跳过了：第 3 集（还没写）/);
    assert.match(warn[0].textContent, /第 2 集有一条太长/);
    assert.equal(p.fetches.length + p.blobs.length + p.body.kids.length, 0, '不下载');
    await p.go();
    assert.equal(p.toasts[0].closed, 1, '再导一回：上一条先收掉，不叠着');
    assert.equal(p.toasts.length, 2);
    assert.equal(p.toasts[1].msg, '导好了：雾港来信_第1集.txt，在导出文件夹里。');
    assert.deepEqual(p.doneNote().map((x) => x.text), [p.toasts[1].msg], '左栏也只留新的那一句');
  });

  test('「给流水线」那种导出删了：样式只剩审稿 Word、纯文本；记着的偏好是 pipeline 的落回审稿；时长、出处两项不再变灰；页面里没有它的话术', async (t) => {
    const p = await openPage(t, { format: 'pipeline', files: ['雾港来信_第1-2集_审稿.docx'] });
    const cards = p.root.all((x) => x.classList.contains('fmt-card'));
    assert.deepEqual(cards.map((c) => c.children[1].children[0].textContent), ['审稿 Word（好看版）', '纯文本']);
    const boxes = p.root.all((x) => x.tagName === 'LABEL' && x.classList.contains('check')).map((l) => l.children.find((c) => c.tagName === 'INPUT'));
    assert.ok(boxes.length >= 3 && boxes.every((b) => !b.disabled));
    await p.go();
    assert.equal(p.calls.find((c) => c.path.endsWith('/export')).body.format, 'review');
    const src = read('js', 'views', 'export.js');
    assert.ok(!/给流水线|optHint|'pipeline'/.test(src) && !src.includes('/^流水线'), 'export.js 里没有「给流水线」那种导出的分支和话');
    assert.match(src, /这里就能导出审稿用的 Word 和纯文本。/);
  });

  test('出错照后台的话说（人话）：导出没成不说「导好了」；「打开文件夹」没打开（比如书已经进了回收站）弹红条', async (t) => {
    const busy = new ApiError({ status: 409, code: 'fileOpen', message: '「雾港来信_第1-2集_审稿.docx」正开着（在 WPS / Word 里）。先把它关掉，再点一次导出。' });
    let p = await openPage(t, { exportFails: busy });
    await p.go();
    assert.deepEqual(p.toasts.map((x) => [x.msg, x.opts.type]), [[busy.message, 'error']]);
    assert.equal(p.doneNote().length, 0);
    assert.ok(p.root.all((x) => x.classList.contains('note--danger')).some((x) => x.textContent === busy.message));
    const gone = new ApiError({ status: 404, code: 'notFound', message: '找不到这个项目，可能已经放进回收站了。回书架看看。' });
    p = await openPage(t, { files: ['雾港来信_第1集.txt'], openFails: gone });
    await p.go();
    p.doneNote()[0].btn.click();
    await p.settle();
    assert.deepEqual(p.toasts.slice(1).map((x) => [x.msg, x.opts.type]), [[gone.message, 'error']]);
  });

  test('导好以后改了参数：提示条和左栏「导好了」一起收掉，「上次导出」那一行露出来；刚导完时它先收起来（同一个文件名不在左栏说两遍）', async (t) => {
    const p = await openPage(t, { files: ['雾港来信_第1-2集_审稿.docx'] });
    // 「上次导出」那一行所在的那一格（左栏最下面）
    const lastBox = () => p.root.all((x) => x.children.some((c) => c.nodeType === 1 && c.classList.contains('note') && c.textContent.startsWith('上次导出')))[0];
    assert.equal(lastBox(), undefined, '还没导过：没有这一行');
    await p.go();
    assert.equal(p.doneNote().length, 1);
    assert.ok(lastBox(), '刚导的那一次记成了「上次导出」');
    assert.equal(lastBox().hidden, true, '刚导完：左栏已经有「导好了」，「上次导出」先收起来');
    // 改一个参数（只导定稿的）
    const label = p.root.all((x) => x.tagName === 'LABEL' && x.textContent.includes('只导定稿的'))[0];
    const box = label.children.find((c) => c.tagName === 'INPUT');
    box.checked = true;
    for (const f of box.on.change) f({ target: box });
    assert.equal(p.toasts[0].closed, 1, '提示条收掉（不再摆着一句对不上的「导好了」）');
    assert.equal(p.doneNote().length, 0, '左栏「导好了」和它的「打开文件夹」一起收掉');
    assert.equal(lastBox().hidden, false, '「上次导出」那一行露出来，还能从那儿打开文件夹');
  });

  test('打开文件夹：上次导出的文件少了几个 → 照样打开，补一句少了几个；全不在了 → 照后台的话弹红条', async (t) => {
    const p = await openPage(t, { files: ['雾港来信_第1集.txt'], openAnswer: { ok: true, dir: 'X:/书/导出', opened: false, missing: ['流水线/第1-1段/第1-1段_剧本.docx', 'b.txt'] } });
    await p.go();
    p.doneNote()[0].btn.click();
    await p.settle();
    assert.deepEqual(p.toasts.slice(1).map((x) => [x.msg, x.opts.type]), [['上次导出的文件少了 2 个（可能被删了或挪走了）。再点一次「导出」就齐了。', undefined]]);
    const gone = new ApiError({ status: 404, code: 'exportGone', message: '导出的文件不在了，可能被删了或挪走了。再点一次「导出」就有了。' });
    const q = await openPage(t, { files: ['雾港来信_第1集.txt'], openFails: gone });
    await q.go();
    q.doneNote()[0].btn.click();
    await q.settle();
    assert.deepEqual(q.toasts.slice(1).map((x) => [x.msg, x.opts.type]), [[gone.message, 'error']]);
  });

  test('下载那一套删干净了：export.js 里没有 saveFile、download、<a download>、blob、自己写的 fetch；api.js 里没有 blob', () => {
    const src = read('js', 'views', 'export.js');
    assert.ok(!/saveFile|function download|download:|createObjectURL|\bblob\b|\bfetch\(/.test(src));
    assert.ok(!/apiUrl|core\/base\.js/.test(src), '地址都交给 api.js 拼');
    assert.match(src, /api\.post\('\/api\/open-folder', \{ pid \}/, '打开文件夹照旧走接口，带这本书的 pid');
    assert.ok(!('blob' in api), 'api 里没有 blob 了（只给导出存文件用过）');
    assert.ok(!/\bblob\b/.test(read('js', 'core', 'api.js')));
    assert.ok(!/--left:372px/.test(src), '左栏宽度不写在 style 里（窄屏那一档管不到）');
    assert.match(src, /class: 'cols cols--2 cols--export'/);
  });

  test('窄的时候（软件开着「设置」栏）：顶栏右边三样一直露着，导出页改成上下排（实测：ui-shot 476、540、836 宽，五页都不出界）', () => {
    const css = read('css', 'app.css');
    const narrow = /@media \(max-width: 720px\) \{([\s\S]*?)\n\}/.exec(css);
    assert.ok(narrow, '要有 720 那一档');
    for (const rule of ['.g-crumb { display: none; }', '.step.is-on .step__label { display: none; }', '.topbar__right { flex: none; }', '.jobpill { max-width: 96px; }',
      '.steps { min-width: 0; overflow: hidden; }', '.cols--export { display: block; overflow: auto; }', '.cols--export > .col { overflow: visible; }', '.cols--export .doc { padding: 16px;']) {
      assert.ok(narrow[1].includes(rule), '少了 ' + rule);
    }
    // 和 1180 那两档分量一样：要排在它们后面才压得过
    assert.ok(css.indexOf('@media (max-width: 720px)') > css.lastIndexOf('@media (max-width: 1180px)'));
    assert.ok(css.indexOf('.cols--export { --left: 372px; }') > css.lastIndexOf('@media (max-width: 1180px)'));
    assert.match(css, /@media \(max-width: 900px\) \{ \.jobpill \{ max-width: 220px; \} \}/, '不开设置栏、任务名很长时任务条也不挤掉设置钮');
  });
});

describe('首页（index.html）', () => {
  const html = read('index.html');

  test('先接软件共用的样式（它再引皮肤）、公用的分屏和随身带的宋体，再接自己的，都是普通的 <link>，文件都在', () => {
    const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]);
    assert.deepEqual(links, ['../公用/样式.css', '../公用/分屏.css', '../公用/字体/思源宋体粗体/思源宋体粗体.css', 'css/app.css', 'css/script.css']);
    assert.match(fs.readFileSync(path.join(TOOLS, '公用', '样式.css'), 'utf8'), /@import url\("皮肤\.css"\)/, '皮肤由 样式.css 引进来');
    for (const href of links) assert.ok(fs.existsSync(path.resolve(APP, href)), '没有这个文件：' + href);
  });

  test('没有 document.write、没有写在页面里的脚本（原来按深浅色上色那一段）；先引软件共用的五个和分屏，再引 main.js', () => {
    assert.ok(!html.includes('document.write'));
    assert.ok(!/gzt:theme|data-theme|localStorage/.test(html));
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].map((m) => [m[1].trim(), m[2].trim()]);
    assert.deepEqual(scripts, [...['核心', '底座', '界面', '交给AI', '等待', '分屏'].map((n) => ['src="../公用/' + n + '.js"', '']), ['type="module" src="js/main.js"', '']]);
    for (const [src] of scripts) { const f = /src="([^"]+)"/.exec(src)[1]; assert.ok(fs.existsSync(path.resolve(APP, f)), '没有这个文件：' + f); }
  });
});

describe('样式：颜色只走软件的皮肤（公用/皮肤.css）', () => {
  const skin = fs.readFileSync(path.join(TOOLS, '公用', '皮肤.css'), 'utf8');
  const files = fs.readdirSync(path.join(APP, 'css')).filter((n) => n.endsWith('.css')).sort();
  const body = noComments(files.map((n) => read('css', n)).join('\n'));
  const app = noComments(read('css', 'app.css'));
  // 第一个「选择器 {」那一段的里面
  const block = (src, sel) => { const i = src.indexOf(sel + ' {'); assert.ok(i >= 0, '没有 ' + sel); return src.slice(i + sel.length + 2, src.indexOf('}', i)); };
  const rule = (sel) => { const m = new RegExp('(?:^|\\n)' + sel.replace(/[.:]/g, '\\$&') + ' \\{([^}]*)\\}').exec(body); assert.ok(m, '没有 ' + sel + ' 这一条'); return m[1]; };
  const names = (text) => [...text.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]);

  test('一处颜色都不写死（:root 里也没有），没有 data-theme、深色模式那一段', () => {
    assert.deepEqual([...body.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g)].map((m) => m[0]), []);
    assert.ok(!body.includes('data-theme'));
  });

  test('皮肤给了的颜色这里不再写：各个 :root 里没有和皮肤同名的', () => {
    const fromSkin = new Set(names(block(skin, ':root')));
    for (const n of files) {
      const own = names(block(noComments(read('css', n)), ':root'));
      assert.deepEqual(own.filter((v) => fromSkin.has(v)), [], n);
    }
  });

  test('用到的变量都有出处（自己算的、皮肤给的、软件共用的样式给的）；没出处的得带默认值', () => {
    const kitCss = fs.readFileSync(path.join(TOOLS, '公用', '样式.css'), 'utf8');   // --sans、--serif、--mono 这几样字体在它里面
    const defined = new Set(names(body + '\n' + skin + '\n' + kitCss));
    const bad = [...body.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g)].filter((m) => !defined.has(m[1]) && !m[2]).map((m) => m[1]);
    assert.deepEqual([...new Set(bad)], []);
  });

  test('纸面的底只用 --sheet / --white / --warm；不再有 --surface 这个名字', () => {
    assert.ok(!/var\(--surface\)/.test(body));
    assert.ok((body.match(/background(?:-color)?:\s*var\(--sheet\)/g) || []).length >= 25);
    assert.ok(!/background(?:-color)?:\s*var\(--doc-paper\)/.test(body), '预览那张纸也照规矩写 --white');
  });

  test('导出预览那张纸：哪套皮肤都是白纸黑字；底照规矩写 --white，纸里的 --white 换成预览纸的白', () => {
    const doc = rule('.doc');
    assert.match(doc, /background:\s*var\(--white\)/);
    assert.match(doc, /--white:\s*var\(--doc-paper\)/);
    assert.match(doc, /(?:^|[;\s])color:\s*var\(--doc-ink\)/);
    // 纸里的东西（.empty 用 --ink / --ink-2，出错提示用 --danger / --danger-soft）照纸上的墨色：深色皮肤下不能是白纸上的浅字
    for (const [name, to] of [['--ink', '--doc-ink'], ['--ink-2', '--doc-faint'], ['--ink-3', '--doc-faint'], ['--danger', '--doc-danger'], ['--danger-soft', '--doc-danger-soft']]) {
      assert.ok(new RegExp(`${name}:\\s*var\\(${to}\\)`).test(doc), `.doc 里要把 ${name} 换成 ${to}`);
    }
    assert.ok(!/color-scheme/.test(doc), '带底色的那一条里不写 color-scheme');
    const light = rule(':root .doc');
    assert.match(light, /color-scheme:\s*light/);
    assert.ok(!/background/.test(light), '这一条不能带底色');
    // 纸上的颜色只从皮肤里「哪套都一样」的几个算（--on-shade 白，--night 一组），出错的红是朱砂压深一点
    const root = block(app, ':root');
    const STEADY = ['on-shade', 'night', 'night-ink', 'night-ink-2'];
    for (const n of ['doc-paper', 'doc-ink', 'doc-line', 'doc-head', 'doc-faint', 'doc-danger']) {
      const m = new RegExp(`--${n}:\\s*([^;]+);`).exec(root);
      assert.ok(m, '少了 --' + n);
      for (const v of m[1].matchAll(/var\(--([\w-]+)\)/g)) {
        assert.ok(STEADY.includes(v[1]) || v[1].startsWith('doc-') || (n === 'doc-danger' && v[1] === 'zhu'), `--${n} 用了会跟着皮肤变的 --${v[1]}`);
      }
    }
    // 皮肤那头：这几个名字只在头一段 :root 里写，哪套皮肤都不换
    const skins = [...noComments(skin).matchAll(/(?:^|\n):root\[data-skin[^\]]*\]\s*\{([^}]*)\}/g)];
    assert.ok(skins.length >= 4);
    for (const m of skins) for (const n of STEADY) assert.ok(!new RegExp(`--${n}\\s*:`).test(m[1]), '有一套皮肤换了 --' + n);
  });
});

describe('单开那一套一点不留', () => {
  const files = [path.join(APP, 'index.html'), ...walk(path.join(APP, 'css')), ...walk(path.join(APP, 'js'))];

  test('页面、样式、脚本里没有 8799、.bat、黑窗口、gzt:api / gzt:theme、IN_APP、EventSource、深色模式……', () => {
    const BAD = /8799|\.bat\b|黑窗口|启动|重新打开工作台|重启工作台|gzt:api|gzt:theme|IN_APP|DEFAULT_API|API_BASE|friend|EventSource|data-theme|深色模式|applyTheme/;
    const hits = [];
    for (const f of files) {
      fs.readFileSync(f, 'utf8').split('\n').forEach((ln, i) => { if (BAD.test(ln)) hits.push(`${rel(f)}:${i + 1} ${ln.trim().slice(0, 80)}`); });
    }
    assert.deepEqual(hits, []);
  });

  test('脚本里不写本机地址和端口：地址都由 apiUrl 拼，走本机服务', () => {
    const hits = [];
    for (const f of files.filter((x) => x.endsWith('.js'))) {
      fs.readFileSync(f, 'utf8').split('\n').forEach((ln, i) => { if (/127\.0\.0\.1|localhost|端口/.test(ln)) hits.push(`${rel(f)}:${i + 1} ${ln.trim().slice(0, 80)}`); });
    }
    assert.deepEqual(hits, []);
  });

  test('设置里没有深色模式那一项；等后台的那一页说人话，隔 3 秒自己再问；调试钩子 window.__wb 留着', () => {
    assert.ok(!/theme/.test(read('js', 'views', 'settings.js')));
    assert.ok(!/\.switch\b/.test(read('css', 'app.css')), '开关只给深色模式用过，跟着删了');
    const main = read('js', 'main.js');
    assert.match(main, /'小说改编的后台还没开好'/);
    assert.match(main, /一直不行，就关掉软件重新打开/);
    assert.match(main, /const WAIT_MS = 3000;/);
    assert.match(main, /notUp\(r\.reason\)/, '503、连不上、本机服务还不认识小说改编都算没开好（不是「开好了、书架是空的」）');
    assert.match(main, /window\.__wb = \{/);
  });

  test('等后台的那一页分五种：正在开、在别处开着隔 3 秒自己再问；本机服务是旧版、小说改编没装好、放书的文件夹被改了名不自己问，照实说怎么办', () => {
    const main = read('js', 'main.js');
    const pages = /const DOWN_PAGES = \{([\s\S]*?)\n\};/.exec(main);
    assert.ok(pages, '要有 DOWN_PAGES');
    const line = (k) => { const m = new RegExp(`\\n  ${k}: \\{([^\\n]*)\\},`).exec(pages[1]); assert.ok(m, '少了 ' + k); return m[1]; };
    assert.match(line('wait'), /poll: true/);
    assert.match(line('elsewhere'), /poll: true/);
    assert.match(line('old'), /poll: false/);
    assert.match(line('old'), /OLD_SERVICE_TIP/, '旧版：说「重开项目管理服务」或者重启电脑');
    assert.doesNotMatch(line('old'), /等几秒|自己连上|关掉软件重新打开/);
    assert.match(line('missing'), /poll: false/);
    assert.match(line('missing'), /MISSING_TIP/);
    assert.match(main, /const MISSING_TIP = '重新装一遍软件再试；装过了还是这一页，' \+ OLD_SERVICE_TIP;/, '这个状态粘在正开着的本机服务上：装过了还不行，照旧版那一页的办法重开它');
    assert.match(main, /if \(why === 'missing' && said\) text = said \+ MISSING_TIP;/, '挂接那一层说了少了哪个文件：照它说');
    assert.doesNotMatch(line('missing'), /等几秒|自己连上/);
    assert.match(line('moved'), /poll: false/);
    assert.match(line('moved'), /改回「\.改编」/);
    assert.match(main, /if \(DOWN_PAGES\[why\]\.poll\) waitTimer = setTimeout\(start, WAIT_MS\);/, '只有等得好的才自己再问');
    assert.match(main, /serviceVersion\(\)/, '旧版的说得出是第几版');
    assert.ok(!/uiCore|D1b 在 core\/ui\.js/.test(main), '外包一层的 clearActionToasts 删了，直接用 ui.js 的');
    assert.ok(!/offGlobal|typeof sync\.beforeFlush !== 'function'/.test(read('js', 'views', 'bible.js')), 'bible.js 里永远跑不到的那一段删了');
  });
});

describe('交给哪个 AI（core/ai.js，12-14 起）：不再自己叫本机的 Claude，跟着软件的「AI 用」走', () => {
  const CH = () => window.Base.CH;
  // 这台电脑上调得起来的 AI（和本机服务 GET /api/job?channels 回的一个样子）
  const LIST = [
    { id: 'codex', 名: 'Codex', ok: true },
    { id: 'deepseek', 名: 'DeepSeek', ok: true, 深度: [{ id: 'high', 名: '高' }, { id: 'max', 名: '最高' }] },
    { id: '自己交给 AI', 名: '给我提示词', ok: true, hand: 'self' },
  ];
  // 浏览器里记的「AI 用」（底座.js 读写 localStorage）：每个测试一份新的
  function fakeLS(t, init = {}) {
    const m = new Map(Object.entries(init));
    const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) } });
    t.after(() => { if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage; });
    return m;
  }
  // HandAI（公用/交给AI.js）真的会弹窗：这里只记下叫了谁
  function fakeHand(t) {
    const H = window.HandAI, had = { open: H.open, buttons: H.buttons };
    const log = { open: [], buttons: [] };
    H.open = (r) => { log.open.push(r.id); };
    H.buttons = (r, refresh) => { log.buttons.push([r.id, refresh]); return ['按钮:' + r.id]; };
    t.after(() => Object.assign(H, had));
    return log;
  }
  const NAME = '赛博龙王 · 通读 · 第1-5章';
  const job = (state, round) => ({ id: 'j1', state, round });
  const round = (more) => ({ id: 'r1', 状态: '在做', 渠道: 'codex', 渠道名: 'Codex', 名: NAME, 交给: { 方式: 'codex', 会话: 'c1' }, ...more });

  test('开任务都从 startJob 走，带上「AI 用」里选的那个（推理深度照它记的）；一个 AI 都没问到就不带，后台照「给我提示词」', async (t) => {
    fakeLS(t, { 'antou:flow:channel': 'deepseek', 'antou:flow:depth:deepseek': 'high' });
    const calls = stubFetch(t, (url) => (url === '/api/job?channels' ? json(200, { channels: LIST }) : json(200, { id: 'j9', state: 'queued' })));
    await CH().ready();
    CH().list = LIST.slice();
    await startJob('赛博 龙王', 'read', { scope: 'range', from: 'c1', to: 'c5' });
    const post = calls.at(-1);
    assert.equal(post.url, '/api/adapt/projects/' + encodeURIComponent('赛博 龙王') + '/jobs');
    assert.equal(post.init.method, 'POST');
    assert.equal(post.headers.get('x-antou'), '1');
    assert.deepEqual(JSON.parse(post.init.body), { type: 'read', params: { scope: 'range', from: 'c1', to: 'c5' }, 渠道: 'deepseek', 深度: 'high' });
    CH().list = [];
    await startJob('p1', 'write', { episodeIds: ['e1'] });
    assert.deepEqual(JSON.parse(calls.at(-1).init.body), { type: 'write', params: { episodeIds: ['e1'] } }, '没问到有哪些 AI：不带渠道');
    const others = walk(path.join(APP, 'js')).filter((f) => f.endsWith('.js') && rel(f) !== 'js/core/ai.js')
      .filter((f) => /'\/jobs', \{/.test(fs.readFileSync(f, 'utf8'))).map(rel);
    assert.deepEqual(others, [], '别处不许自己 POST /jobs（会漏掉选的 AI）');
    for (const f of [['views', 'bible.js'], ['views', 'plan.js'], ['views', 'script.js'], ['views', 'parts', 'ai-dialogs.js']]) assert.match(read('js', ...f), /startJob\(/, f.join('/'));
  });

  test('任务条、任务列表上那半句：这一轮交给谁、在哪个对话里；没在等、任务不在跑就不说', () => {
    assert.equal(roundText(job('running', round())), '交给 Codex，对话「' + NAME + '」');
    assert.equal(roundText(job('paused', round({ 状态: '排队' }))), '交给 Codex，对话「' + NAME + '」');
    assert.equal(roundText(job('running', round({ 交给: { 方式: 'self' }, 渠道: window.HandAI.SELF }))), '等你把话贴进你自己的 AI，对话名「' + NAME + '」');
    assert.equal(roundText(job('running', round({ 交给: { 方式: 'doubao' }, 渠道: 'doubao' }))), '在豆包工作里做，对话名「' + NAME + '」');
    assert.equal(roundText(job('running', round({ 交给: null, 渠道: window.HandAI.SELF, 名: '' }))), '交给 你自己的 AI');
    assert.equal(roundText(job('running', round({ 格式错: '少了第 3 章' }))), '回复的格式不对，等 AI 改好再交：少了第 3 章');
    assert.equal(roundText(job('done', round())), '', '任务做完了');
    assert.equal(roundText(job('running', round({ 状态: '完成' }))), '', '这一轮交回来了');
    assert.equal(roundText(job('running', null)), '');
    assert.equal(roundText(null), '');
  });

  test('小按钮（交给 AI 的话、去 Codex 看）只给在等的那一轮；给我提示词、豆包工作的那一轮话备好就弹，同一轮只弹一回', (t) => {
    const log = fakeHand(t);
    const refresh = () => {};
    assert.deepEqual(roundButtons(job('running', round()), refresh), ['按钮:r1']);
    assert.deepEqual(log.buttons, [['r1', refresh]]);
    assert.deepEqual(roundButtons(job('canceled', round()), refresh), [], '任务停了');
    assert.deepEqual(roundButtons(job('running', round({ 状态: '出错' })), refresh), []);
    watchRound(job('running', round()));
    assert.deepEqual(log.open, [], 'Codex 那边自己开对话，不弹');
    const self = (id) => job('running', round({ id, 交给: { 方式: 'self' }, 渠道: window.HandAI.SELF }));
    watchRound(self('s1'));
    watchRound(self('s1'));
    watchRound(job('running', round({ id: 'd1', 交给: { 方式: 'doubao' } })));
    watchRound(self('s2'));
    watchRound(job('done', round({ id: 's3', 交给: { 方式: 'self' } })));
    assert.deepEqual(log.open, ['s1', 'd1', 's2']);
  });

  test('设置、开始通读、写剧本的框里摆「AI 用」那一排（公用/界面.js 的 aiPicker）；本机 Claude、演示模式那一套删干净', () => {
    const settings = read('js', 'views', 'settings.js');
    assert.match(settings, /'AI 用哪个'/);
    assert.match(settings, /picker\(\)/);
    const dialogs = read('js', 'views', 'parts', 'ai-dialogs.js');
    assert.equal((dialogs.match(/aiRow\(\)/g) || []).length, 3, '定义一回，通读、写剧本的框里各摆一回');
    assert.match(read('js', 'core', 'ai.js'), /window\.UI\.aiPicker\('ai-ch'/);
    const css = read('css', 'app.css');
    for (const c of ['.ai-ch-sel', '.ai-ch-box', '.runbar__round', '.job__round']) assert.ok(css.includes(c), 'app.css 少了 ' + c);
    const main = read('js', 'main.js');
    assert.match(main, /store\.sub\('jobs', \(list\) => \{ for \(const j of list \|\| \[\]\) watchRound\(j\);/);
    assert.match(main, /watchRound\(job\);/);
    for (const f of walk(path.join(APP, 'js')).filter((x) => x.endsWith('.js'))) {
      const src = fs.readFileSync(f, 'utf8');
      assert.ok(!/NO_CLAUDE_TEXT|findClaudeAgain|engineSection|engineNote|DEMO_TIP|health\?refresh=1|isDemo\(ctx\)/.test(src), rel(f) + ' 还留着本机 Claude、演示模式那一套');
    }
    const doc = read('设计', '01_工作流程与界面.md');
    assert.ok(!/settings\.json|claudePath/.test(doc), '说明里不再叫人改 项目\.改编 里的设置文件');
  });
});

describe('样式：橙色提醒字看得清、窄屏焦点框不被切掉', () => {
  const skin = noComments(fs.readFileSync(path.join(TOOLS, '公用', '皮肤.css'), 'utf8'));
  const app = noComments(read('css', 'app.css'));
  const hex = (h) => { let s = h.replace('#', ''); if (s.length === 3) s = [...s].map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)); };
  const mix = (a, b, p) => a.map((v, i) => v * p + b[i] * (1 - p));   // color-mix(in srgb, a p, b)
  const lum = (c) => { const f = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const contrast = (a, b) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const val = (blk, name) => { const m = new RegExp(`${name}:\\s*([^;]+);`).exec(blk); assert.ok(m, '皮肤里少了 ' + name); return m[1].trim(); };
  // light-dark(纸上, 桌上)：i = 0 取前一个，1 取后一个；不是 light-dark 的原样
  const pick = (v, i) => { const m = /^light-dark\(\s*(#[0-9a-fA-F]+)\s*,\s*(#[0-9a-fA-F]+)\s*\)$/.exec(v); return m ? m[1 + i] : v; };

  test('--warn-ink（橙和墨调出来的）在每套皮肤的纸上、页面底上、淡橙底上，对比度都够 4.5:1；提醒条、设置里那句都用它', () => {
    const root = /(?:^|\n):root\s*\{([^}]*)\}/.exec(app)[1];
    const ink = /--warn-ink:\s*color-mix\(in srgb, var\(--cheng\) (\d+)%, var\(--ink\)\)/.exec(root);
    assert.ok(ink, '--warn-ink 要从 --cheng 和 --ink 调（颜色只走皮肤的变量）');
    const soft = /--warn-soft:\s*color-mix\(in srgb, var\(--cheng\) (\d+)%, transparent\)/.exec(root);
    assert.ok(soft, '--warn-soft 的写法变了，这里跟着改');
    const p = Number(ink[1]) / 100;
    const q = Number(soft[1]) / 100;
    assert.match(app, /\.note--warn \{[^}]*color: var\(--warn-ink\)/);
    assert.match(app, /\.field__hint--warn \{ color: var\(--warn-ink\); \}/);
    // 每套皮肤：宣纸（不写 data-skin）+ 各套；light-dark 的（校样台）纸面取前一个、桌面取后一个
    const skins = [['宣纸', /(?:^|\n):root\s*\{([^}]*)\}/.exec(skin)[1]], ...[...skin.matchAll(/(?:^|\n):root\[data-skin="([^"]+)"\]\s*\{([^}]*)\}/g)].map((m) => [m[1], m[2]])];
    assert.ok(skins.length >= 4, '至少四套皮肤');
    const bad = [];
    for (const [name, blk] of skins) {
      const two = /light-dark/.test(val(blk, '--cheng'));
      const ctxs = two ? [['纸', 0, ['--sheet', '--paper']], ['桌', 1, ['--paper']]] : [['', 0, ['--sheet', '--paper']]];
      for (const [where, i, bgs] of ctxs) {
        const text = mix(hex(pick(val(blk, '--cheng'), i)), hex(pick(val(blk, '--ink'), i)), p);
        for (const bgName of bgs) {
          const bg = hex(pick(val(blk, bgName), i));
          for (const [what, under] of [['底', bg], ['淡橙底', mix(hex(pick(val(blk, '--cheng'), i)), bg, q)]]) {
            const c = contrast(text, under);
            if (c < 4.5) bad.push(`${name}${where} ${bgName} ${what}：${c.toFixed(2)}`);
          }
        }
      }
    }
    assert.deepEqual(bad, []);
  });

  test('窗口窄（≤720）时：顶栏步骤按钮的焦点框画在按钮里面（.steps 的 overflow:hidden 会切掉外面那一圈）', () => {
    const css = read('css', 'app.css');
    const narrow = /@media \(max-width: 720px\) \{([\s\S]*?)\n\}/.exec(css);
    assert.ok(narrow);
    assert.ok(narrow[1].includes('.steps { min-width: 0; overflow: hidden; }'));
    assert.ok(narrow[1].includes('.step:focus-visible { outline-offset: -2px; }'), '焦点框往里收');
  });
});

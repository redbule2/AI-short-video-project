'use strict';
/* 流水线.js openWrite：写稿页盖上来，点「回到流水线」先存没存的字。
   11-26：本机服务断了两分钟，那会儿点开的写稿页没打开，框里是浏览器的出错页（不算同一网站，contentDocument 是 null，
   一读 contentWindow.save 就报 cross-origin）。原来当成「草稿没存上」拦着不让回，点几次弹几条。
   现在：没打开的不拦；顶上说一声，隔两秒问一回本机服务，回来了自己再开一次。
   11-28：6.txt 合并进 6-8.txt、挪进了历史记录，开着的写稿页一存就报「找不到文件」（ENOENT），「回到流水线」一直拦着、点一次弹一条。
   现在：写稿页（公用/写稿交互.js）认出稿子不在了，顶上说清挪去了哪、不再存；没改什么的直接回，改了的、别的原因存不上的问一句回去还是留下。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const fn = /^function openWrite\([\s\S]*?^\}$/m.exec(fs.readFileSync(path.join(__dirname, '../流水线/流水线.js'), 'utf8'));
assert.ok(fn, '流水线.js 里找不到 openWrite');

const CROSS = "Failed to read a named property 'save' from 'Window': Blocked a frame with origin \"http://127.0.0.1:8766\" from accessing a cross-origin frame.";
const DEAD = { contentDocument: null, contentWindow: { get save() { throw new Error(CROSS); } } };   // 出错页：一碰就报错

function page() {
  const log = [], els = [], timers = [], P = { up: null, asks: 0, opened: 0 };
  let gone = false;
  const h = (tag, attrs, ...kids) => {
    const children = kids.flat(Infinity).filter(k => k != null);
    const x = { tag, attrs: attrs || {}, children, className: (attrs || {}).class || '', textContent: children.filter(k => typeof k === 'string').join(''), listeners: {},
      addEventListener(t, f) { this.listeners[t] = f; }, remove() { gone = true; log.push(['收起']); } };
    els.push(x);
    return x;
  };
  const ctx = {
    encodeURI, encodeURIComponent, Set, h,
    setTimeout: (f, ms) => { timers.push([f, ms]); },
    toast: (t, k) => log.push(['提示', t, k || '']), closePop() {}, hideHov() {},
    SHELL: null, F: { name: '试验' }, PAGE: { sides: () => log.push(['重读']) }, C: { isPfFile: n => n === '初步剧本.txt' },
    LINK: { up: async () => { P.asks++; return P.up; } },
    segName: s => '第' + s + '段', vpLabel: n => n.replace(/\.txt$/, ''),
    refresh: async () => { log.push(['刷新']); },
    document: { body: { append() {}, classList: { add() {}, remove: c => log.push(['去', c]) } } },
  };
  vm.createContext(ctx);
  vm.runInContext(fn[0] + '\nglobalThis.openWrite = openWrite;', ctx, { filename: '流水线.js' });
  ctx.openWrite('1-1', '初步剧本.txt');
  const frame = els.find(x => x.tag === 'iframe');
  Object.defineProperty(frame, 'isConnected', { get: () => !gone });
  frame.parentNode = { append: x => { assert.equal(x, frame); P.opened++; } };   // 再开一次：把框拿下来再放回去
  const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r)); };
  return Object.assign(P, { ctx, log, frame, timers,
    back: els.find(x => x.tag === 'button' && x.children.includes('← 回到流水线')).attrs.onclick,
    note: els.find(x => x.tag === 'span' && x.className === 'fn-note'),
    load: async over => { Object.assign(frame, over); frame.listeners.load(); await settle(); },
    tick: async () => { for (const [f] of timers.splice(0)) f(); await settle(); } });   // 两秒到了
}

test('写稿页没打开（出错页）：点「回到流水线」照样回去，不弹「草稿没存上」；回去以后不再问服务', async () => {
  const p = page();
  await p.load(DEAD);
  assert.equal(p.note.className, 'fn-note warn');
  assert.match(p.note.textContent, /本机服务断了，写稿页没打开/);
  assert.equal(await p.ctx.SHELL.leave(), true, '换页、换项目（go、pickProject）也不拦');
  await p.back();
  assert.equal(p.ctx.SHELL, null);
  assert.ok(p.log.some(x => x[0] === '收起') && p.log.some(x => x[0] === '刷新'));
  assert.ok(!p.log.some(x => x[0] === '提示'), JSON.stringify(p.log));
  await p.tick();
  assert.deepEqual([p.asks, p.opened, p.timers.length], [0, 0, 0]);
});

test('写稿页没打开：隔两秒问一回本机服务，回来了自己再开一次；打开了，顶上那句换回来', async () => {
  const p = page(), tip = p.note.textContent;
  assert.match(tip, /这是初稿/);
  await p.load(DEAD);
  assert.deepEqual(p.timers.map(x => x[1]), [2000]);
  await p.tick();
  assert.deepEqual([p.asks, p.opened], [1, 0], '服务还没回来：接着等');
  p.up = { v: 29 };
  await p.tick();
  assert.deepEqual([p.asks, p.opened, p.timers.length], [2, 1, 0], '服务回来了：把框拿下来再放回去（照原网址再走一遍出错页活不过来，实测过），不再问');
  await p.load({ contentDocument: {}, contentWindow: { leaveCheck: async () => '' } });
  assert.deepEqual([p.note.className, p.note.textContent], ['fn-note', tip]);
  assert.equal(p.timers.length, 0);
});

test('写稿页打开了：存好了直接回；存不上问一句（写稿页给的话），点「留下」留着，点「不存了，回去」才回；不再一条条弹提示', async () => {
  const p = page(), tip = p.note.textContent, asked = [];
  let say = '', answer = false;
  p.ctx.confirmDlg = async o => { asked.push(o); return answer; };
  await p.load({ contentDocument: {}, contentWindow: { leaveCheck: async () => { if (say instanceof Error) throw say; return say; } } });
  assert.deepEqual([p.note.className, p.note.textContent, p.timers.length], ['fn-note', tip, 0], '打开了的不改顶上那句，也不问服务');
  say = '这一条已经不在了：挪进了历史记录（6__20261128-190806.txt），这里改的存不回去。现在回去，改的就不要了。';
  await p.back();
  assert.notEqual(p.ctx.SHELL, null, '点「留下」：留在写稿页');
  assert.deepEqual([asked.length, asked[0].body, asked[0].ok, asked[0].cancel, asked[0].danger], [1, say, '不存了，回去', '留下', true]);
  say = new Error('Failed to fetch');   // 写稿页那边出了岔子：照样问，不卡死
  assert.equal(await p.ctx.SHELL.leave(), false, '换页、换项目（go、pickProject）也是问了才走');
  assert.match(asked[1].body, /^草稿没存上：Failed to fetch。/);
  answer = true;
  await p.back();
  assert.equal(p.ctx.SHELL, null, '点「不存了，回去」：回去');
  assert.ok(p.log.some(x => x[0] === '收起') && p.log.some(x => x[0] === '刷新'));
  assert.ok(!p.log.some(x => x[0] === '提示'), JSON.stringify(p.log));
  const q = page();   // 存好了（或没有要存的）：不问，直接回
  q.ctx.confirmDlg = async () => { throw new Error('存好了不该问'); };
  await q.load({ contentDocument: {}, contentWindow: { leaveCheck: async () => '' } });
  await q.back();
  assert.equal(q.ctx.SHELL, null);
});

/* ---------- 写稿页这边（公用/写稿交互.js 的 saveEditor、leaveCheck）：稿子不在原处了 ---------- */
const SAVE_FILE = path.join(__dirname, '..', '公用', '写稿交互.js');
const ENOENT = "ENOENT: no such file or directory, open 'E:\\AI短视频项目\\项目\\试\\提示词\\第1-2段\\6.txt'";
function writer({ names = ['6-8.txt'], hist = ['6__20261128-190806.txt', '6_写稿__20261128-190806.json', '7__20261128-190806.txt'], listErr = '' } = {}) {
  const calls = { post: 0, lists: 0, remember: 0, status: [] };
  const store = new Map([['k', '恢复草稿']]);
  const box = {
    READY: true, CONFLICT: false, RECOVERY_PENDING: false, PULLING: false, SAVE_PROMISE: null, AGAIN: false, SAVING: false, SAVE_RETRY: false,
    VER: 1, SAVEDVER: 0, LASTTEXT: '原文', BASE_EDITOR: { 写法: '分镜', 写法范围: '分镜', 分镜稿: '原文' }, SIDE: {}, ARCHIVED: true, ST: 0, HDR: {},
    SNAP: { 写法: '分镜', 写法范围: '分镜', 分镜稿: '原文', 挂图: {} }, TEXT: '原文', down: false,   // SNAP 多一个空的挂图：老的写稿资料没这一项，页面一读就补上（11-28 实情就是这样）
    EDITOR_KEYS: ['写法', '写法范围', '分镜稿', '自由稿', '镜头信息', '挂图', '镜头写法'],
    PROMPT: ['项目', '试', '提示词', '第1-2段', '6.txt'], DIR: ['项目', '试', '提示词', '第1-2段'], HIST: ['项目', '试', '历史记录', '提示词', '第1-2段'], STEM: '6', OPENPATH: '试/提示词/第1-2段/6.txt',
    editorSnapshot: () => JSON.parse(JSON.stringify(box.SNAP)), activeText: () => box.TEXT, editorPart: s => s,
    dirty: () => box.VER !== box.SAVEDVER, api: () => '/api/fs/x?draft', save: () => box.saveEditor(),
    fetch: async () => { calls.post++; if (box.down) throw new TypeError('Failed to fetch'); return { ok: false, status: 500, text: async () => ENOENT }; },
    Base: { FS: { list: async () => { calls.lists++; if (box.down) throw new TypeError('Failed to fetch'); if (listErr) throw new Error(listErr); return names.map(name => ({ name })); } } },
    FS: { list: async () => hist.map(name => ({ name })) },
    rememberDraft: () => { calls.remember++; }, setStatus: (t, err) => calls.status.push([t, !!err]), savedText: () => '已保存', draftKey: () => 'k', structuredClone,
    localStorage: { getItem: k => store.get(k) || null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
    clearTimeout() {}, setTimeout() {},
  };
  box.window = box;
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(SAVE_FILE, 'utf8'), box, { filename: SAVE_FILE });
  return { box, calls, store };
}
const GONE6 = '这一条已经不在了：挪进了历史记录（6__20261128-190806.txt），这里改的存不回去';

test('稿子挪进了历史记录、页面上没改什么（11-28 实情）：顶上说清挪去了哪，算存好了，回流水线不问；不再往服务存', async () => {
  const { box, calls, store } = writer();
  assert.equal(await box.saveEditor(), true);
  assert.deepEqual(calls.status.at(-1), [GONE6, true]);
  assert.deepEqual([box.SAVEDVER, box.SAVE_RETRY, store.has('k'), calls.remember], [1, false, false, 0], '没什么要存的：恢复草稿清掉，也不再试');
  assert.equal(await box.leaveCheck(), '');
  box.VER = 2;   // 又点了点（没改字）：照旧不往服务存
  assert.equal(await box.saveEditor(), true);
  assert.deepEqual([calls.post, calls.lists], [1, 1]);
});

test('稿子挪走了、页面上改了字：不存、不再试，回流水线时给一句话（挪去了哪、回去改的就不要了）', async () => {
  const { box, calls, store } = writer();
  box.TEXT = '改过的字';
  assert.equal(await box.saveEditor(), false);
  assert.deepEqual(calls.status.at(-1), [GONE6, true]);
  assert.deepEqual([box.SAVEDVER, box.SAVE_RETRY, store.has('k')], [0, false, true], '改的字留在恢复草稿里');
  assert.equal(await box.leaveCheck(), GONE6 + '。现在回去，改的就不要了。');
  assert.equal(calls.post, 1, '认出不在了以后不再往服务存');
  box.SNAP.镜头信息 = [{ no: '1', 标题: '新标题' }]; box.TEXT = '原文';   // 只改了镜头标题（不进正文、记在写稿资料里）也算改了
  assert.equal(await box.saveEditor(), false);
});

test('整段的文件夹都不在了：也算不在；历史记录里找不到它就说挪走了或者改了名', async () => {
  const { box, calls } = writer({ listErr: '没有这个文件', hist: [] });
  assert.equal(await box.saveEditor(), true);
  assert.deepEqual(calls.status.at(-1), ['这一条已经不在了：挪走了，或者改了名，这里改的存不回去', true]);
});

test('不是稿子不在：服务断了照旧等它回来再存；稿子还在、别的原因存不上照旧说原因；回流水线给另一句', async () => {
  const off = writer();
  off.box.down = true;
  assert.equal(await off.box.saveEditor(), false);
  assert.deepEqual(off.calls.status.at(-1), ['没存上：暂时连不上本机保存服务，恢复后会自动重试；输入已保留', true]);
  assert.deepEqual([off.box.SAVE_RETRY, off.calls.remember], [true, 1]);
  assert.equal(await off.box.leaveCheck(), '这页上还有没存上的字。现在回去，它们留在这台电脑的浏览器里，下回打开这一条会问你要不要恢复。');
  off.box.down = false;
  await off.box.saveEditor();
  assert.equal(off.calls.post, 3, '服务回来了接着试（不是认定不在了就不试）');
  const here = writer({ names: ['6.txt', '6-8.txt'] });
  assert.equal(await here.box.saveEditor(), false);
  assert.deepEqual(here.calls.status.at(-1), ['没存上：' + ENOENT + '；输入已保留', true]);
  assert.equal(here.box.SAVE_RETRY, true);
});

test('写稿页没打开好（稿子读不出来）：没有要存的，回流水线不问', async () => {
  const { box, calls } = writer();
  box.READY = false;
  assert.equal(await box.leaveCheck(), '');
  assert.equal(calls.post, 0);
});

/* ---------- 恢复草稿（写稿页的 rememberDraft、draftKey ＋ 公用/写稿交互.js 的 offerRecovery、followDraft） ----------
   11-28 晚：旧 6.txt 19:08 合进 6-8、挪进了历史记录，开着的写稿页在浏览器里留了一份恢复草稿（和旧稿一字不差，一个字没改）；
   20:14 6-8 又拆开，原处新建了同名的 6.txt，一打开就弹「发现此前未保存的浏览器草稿」，拿旧稿的字问要不要恢复。
   现在：草稿记下照的是存好的哪一版，和那一版一样的不问、直接清掉；稿子挪走了，草稿跟着挪到历史记录那一份名下，原处的新稿不认它。 */
const PAGE = fs.readFileSync(path.join(__dirname, '..', '项目管理_写稿试用.html'), 'utf8');
const KEY_SRC = /^const draftKey = (.+?);(\s*\/\/.*)?$/m.exec(PAGE), REMEMBER_SRC = /^function rememberDraft\(\) \{[\s\S]*?^\}$/m.exec(PAGE);
assert.ok(KEY_SRC && REMEMBER_SRC, '写稿页里找不到 draftKey、rememberDraft');
function pageDraft(w) {   // 换上写稿页自己的 draftKey、rememberDraft（不用桩子），浏览器存的先清空
  vm.runInContext('globalThis.draftKey = ' + KEY_SRC[1] + ';\n' + REMEMBER_SRC[0] + '\nglobalThis.rememberDraft = rememberDraft;', w.box);
  w.store.clear();
  return w;
}
const HERE = 'xiegao:recovery:试/提示词/第1-2段/6.txt', THERE = 'xiegao:recovery:试/历史记录/提示词/第1-2段/6__20261128-190806.txt';

test('恢复草稿记下照的哪一版；和那一版一模一样的（一个字没改，11-28 晚旧 6.txt 留下的那种）：同名的新稿打开时不问、直接清掉', async () => {
  const { box, store } = pageDraft(writer());
  box.rememberDraft();   // 旧 6.txt：页面上和存好的一样，只是顺手记了一份
  const kept = JSON.parse(store.get(HERE));
  assert.deepEqual([kept.baseText, kept.baseEditor], ['原文', box.BASE_EDITOR]);
  Object.assign(box, { LASTTEXT: '新稿', BASE_EDITOR: { 写法: '分镜', 写法范围: '分镜', 分镜稿: '新稿' }, SNAP: { 写法: '分镜', 写法范围: '分镜', 分镜稿: '新稿', 挂图: {} } });   // 原处换成了同名的新稿
  await box.offerRecovery();
  assert.deepEqual([box.RECOVERY_PENDING, store.has(HERE)], [false, false]);
});

test('恢复草稿里真有没存上的字：照旧问；只改了镜头作用（不进正文）也算；没记照的哪一版的老草稿也照旧问', async () => {
  const bars = [], base = { 写法: '分镜', 写法范围: '分镜', 分镜稿: '原文' };
  for (const draft of [
    { baseText: '原文', baseEditor: base, editor: { ...base, 分镜稿: '原文加了字' } },
    { baseText: '原文', baseEditor: base, editor: { ...base, 镜头信息: [{ no: '1', 作用: '新写的作用' }] } },
    { baseText: '原文', editor: { ...base } },
  ]) {
    const { box, store } = pageDraft(writer());
    Object.assign(box, { SNAP: { ...base, 分镜稿: '新稿', 挂图: {} }, $: () => ({ prepend: x => bars.push(x) }), h: (...a) => a, btn: (...a) => a });
    store.set(HERE, JSON.stringify(draft));
    await box.offerRecovery();
    assert.deepEqual([box.RECOVERY_PENDING, store.has(HERE)], [true, true], JSON.stringify(draft));
  }
  assert.equal(bars.length, 3);
});

test('稿子挪进了历史记录、页面上改了字：恢复草稿跟着挪到历史记录那一份名下，原处以后同名的新稿不认它；没改什么的，挪过去的也清掉', async () => {
  const { box, store } = pageDraft(writer());
  box.TEXT = '改过的字'; box.SNAP.分镜稿 = '改过的字';
  box.rememberDraft();
  assert.ok(store.has(HERE));
  assert.equal(await box.saveEditor(), false);
  assert.deepEqual([store.has(HERE), JSON.parse(store.get(THERE)).editor.分镜稿], [false, '改过的字']);
  box.SNAP.分镜稿 = '又改了'; box.rememberDraft();   // 后来再记（接着打字、关页面）也记在那边
  assert.deepEqual([store.has(HERE), JSON.parse(store.get(THERE)).editor.分镜稿], [false, '又改了']);
  const quiet = pageDraft(writer());   // 没改什么：认出不在了就算存好，挪过去的恢复草稿也清掉
  quiet.box.rememberDraft();
  assert.equal(await quiet.box.saveEditor(), true);
  assert.equal(quiet.store.size, 0);
  const lost = pageDraft(writer({ hist: [] }));   // 历史记录里找不到它（挪去了别处、改了名）：另起一个名，也不留在原处
  lost.box.TEXT = '改过的字'; lost.box.SNAP.分镜稿 = '改过的字';
  lost.box.rememberDraft();
  assert.equal(await lost.box.saveEditor(), false);
  assert.ok(!lost.store.has(HERE) && [...lost.store.keys()].some(k => k.startsWith(HERE + '__不在了')), JSON.stringify([...lost.store.keys()]));
});

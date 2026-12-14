// syncdoc.js 的测试：三个合并函数的每条规则（正反例）+ SyncDoc 的回声、保存中来 remote、连续 remote、
// 409 后自动合并重存、合不了走 conflict 的两种选择、dispose 前 flush、出错 5 秒重试、100 轮随机交错。
// 全部用假的 load/save 和可控的时钟，不起服务、不碰浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncDoc, mergeScript, mergePlan, mergeBible, deepEqual, scriptBody } from '../../改编工作台/js/core/syncdoc.js';

const clone = (x) => JSON.parse(JSON.stringify(x));

// ───────── 可控的时钟 ─────────
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const q = new Map();
  return {
    setTimeout(fn, ms = 0) { const id = ++seq; q.set(id, { at: now + Math.max(0, ms), fn, seq: id }); return id; },
    clearTimeout(id) { q.delete(id); },
    get now() { return now; },
    get pending() { return q.size; },
    // 往前走 ms 毫秒，到点的回调按时间顺序跑，每跑一个都把微任务清空
    async tick(ms) {
      const end = now + ms;
      for (;;) {
        await settle();
        let next = null;
        for (const [id, t] of q) if (t.at <= end && (!next || t.at < next.t.at || (t.at === next.t.at && t.seq < next.t.seq))) next = { id, t };
        if (!next) break;
        q.delete(next.id);
        now = next.t.at;
        next.t.fn();
      }
      now = end;
      await settle();
    },
  };
}
async function settle() { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); }

function conflictError(current) {
  const e = new Error('这份东西在别处改过了。');
  e.status = 409; e.code = 'conflict'; e.data = { current: clone(current) };
  return e;
}

// ───────── 假服务端 ─────────
// put 按 rev 检查（不对 → 409 带 current）；patch = AI 写入（rev+1）。
// latency：请求在路上多久；evLatency：changed 事件多久到；都走假时钟。
function fakeServer(T, initial, { latency = () => 0, respLatency = () => 0, evLatency = () => 0 } = {}) {
  const srv = {
    doc: clone(initial),
    loads: 0, puts: 0, conflicts: 0,
    listeners: [],
    failNext: 0,
    beforePut: null,
    emit(by) {
      const evt = { rev: srv.doc.rev, by };
      for (const fn of srv.listeners) T.setTimeout(() => fn(evt), evLatency());
    },
    patch(mutator) {
      const d = clone(srv.doc);
      mutator(d);
      d.rev = srv.doc.rev + 1;
      srv.doc = d;
      srv.emit('ai');
      return d;
    },
    load: () => new Promise((res) => T.setTimeout(() => { srv.loads++; const d = clone(srv.doc); T.setTimeout(() => res(d), respLatency()); }, latency())),
    save: (d) => new Promise((res, rej) => T.setTimeout(() => {
      srv.puts++;
      if (srv.beforePut) srv.beforePut(srv);
      if (srv.failNext > 0) { srv.failNext--; const e = new Error('连不上本机的服务'); e.status = 0; T.setTimeout(() => rej(e), respLatency()); return; }
      if (d.rev !== srv.doc.rev) { srv.conflicts++; const cur = clone(srv.doc); T.setTimeout(() => rej(conflictError(cur)), respLatency()); return; }
      const saved = clone(d);
      saved.rev = srv.doc.rev + 1;
      srv.doc = saved;
      srv.emit('user');
      const out = clone(saved);
      T.setTimeout(() => res(out), respLatency());
    }, latency())),
  };
  return srv;
}

function script(over = {}) {
  return {
    episodeId: 'e001', rev: 1, status: 'draft', title: '退潮前拆开', pickup: '', core: '见夏收到一封信', hook: '信是谁写的？',
    scenes: [
      { id: 's_1', io: '内', place: '修理铺', time: '夜', tag: '',
        beats: [
          { id: 'b_1', text: '△ 见夏拧亮台灯。', sec: null, src: 'c0001', fidelity: 'orig', origin: 'ai', locked: false },
          { id: 'b_2', text: '林见夏：谁？', sec: null, src: 'c0001', fidelity: 'orig', origin: 'ai', locked: false },
          { id: 'b_3', text: '△ 门外没人。', sec: null, src: 'c0001', fidelity: 'orig', origin: 'ai', locked: false },
        ] },
    ],
    suggestions: [], notes: [], aiRef: null, basedOnPlanHash: 'h1',
    ...over,
  };
}

function setup(initial, opts = {}) {
  const T = fakeTimers();
  const srv = fakeServer(T, initial, opts.server);
  const states = [];
  const changes = [];
  const sync = createSyncDoc({
    load: srv.load, save: srv.save, merge: opts.merge || mergeScript, timers: T, delay: 900,
    onState: (s, info) => states.push({ s, info }),
    onChange: (d, info) => changes.push(info.reason),
  });
  srv.listeners.push((evt) => sync.remote(evt));
  return { T, srv, sync, states, changes, last: () => states[states.length - 1] };
}

// ═════════════ mergeScript ═════════════
test('mergeScript：对方只加了建议 → 正文用我的，建议取并集', () => {
  const base = script();
  const mine = clone(base); mine.scenes[0].beats[0].text = '△ 见夏拧亮台灯，手在抖。';
  const theirs = clone(base); theirs.rev = 2; theirs.suggestions.push({ id: 'g_1', kind: 'edit', beatId: 'b_2', state: 'open', newText: '林见夏（低声）：谁？' });
  const m = mergeScript(base, mine, theirs);
  assert.ok(m);
  assert.equal(m.scenes[0].beats[0].text, '△ 见夏拧亮台灯，手在抖。');
  assert.equal(m.suggestions.length, 1);
  assert.equal(m.rev, 2);
});

test('mergeScript：同一条建议，我改过 state 用我的，没改用对方的', () => {
  const base = script({ suggestions: [{ id: 'g_1', state: 'open', newText: 'A' }, { id: 'g_2', state: 'open', newText: 'B' }] });
  const mine = clone(base); mine.suggestions[0].state = 'rejected';
  const theirs = clone(base); theirs.rev = 2;
  theirs.suggestions[0].newText = 'A2';          // 对方动了 g_1，但我改过 state → 我的
  theirs.suggestions[1].newText = 'B2';          // 对方动了 g_2，我没改 → 对方的
  const m = mergeScript(base, mine, theirs);
  assert.equal(m.suggestions.find((x) => x.id === 'g_1').state, 'rejected');
  assert.equal(m.suggestions.find((x) => x.id === 'g_2').newText, 'B2');
});

test('mergeScript：对方动了正文、我没动 → 用对方正文，再把我改过的建议状态套上', () => {
  const base = script({ suggestions: [{ id: 'g_1', state: 'open' }] });
  const mine = clone(base); mine.suggestions[0].state = 'accepted';
  const theirs = clone(base); theirs.rev = 3; theirs.scenes[0].beats.push({ id: 'b_4', text: '△ 风把门吹开。', sec: null, src: null, fidelity: 'new', origin: 'ai', locked: false });
  const m = mergeScript(base, mine, theirs);
  assert.equal(m.scenes[0].beats.length, 4);
  assert.equal(m.suggestions[0].state, 'accepted');
});

test('mergeScript：两边都动了正文（不一样）→ null；动得一模一样 → 能合', () => {
  const base = script();
  const mine = clone(base); mine.title = '我的标题';
  const theirs = clone(base); theirs.rev = 2; theirs.scenes[0].beats[1].text = '林见夏：门外是谁？';
  assert.equal(mergeScript(base, mine, theirs), null);
  const t2 = clone(base); t2.rev = 2; t2.title = '我的标题';
  assert.ok(mergeScript(base, mine, t2));
});

test('mergeScript：正文字段每一项都算正文（标题、接讲钩、状态、场、条的各字段、顺序）', () => {
  const base = script();
  const edits = [
    (d) => { d.title = 'x'; }, (d) => { d.pickup = 'x'; }, (d) => { d.core = 'x'; }, (d) => { d.hook = 'x'; }, (d) => { d.status = 'final'; },
    (d) => { d.scenes[0].io = '外'; }, (d) => { d.scenes[0].place = '灯塔'; }, (d) => { d.scenes[0].time = '晨'; }, (d) => { d.scenes[0].tag = '回忆'; },
    (d) => { d.scenes[0].beats[0].text = 'x'; }, (d) => { d.scenes[0].beats[0].sec = 9; }, (d) => { d.scenes[0].beats[0].src = 'c0002'; },
    (d) => { d.scenes[0].beats[0].fidelity = 'new'; }, (d) => { d.scenes[0].beats[0].origin = 'user'; }, (d) => { d.scenes[0].beats[0].locked = true; },
    (d) => { d.scenes[0].beats.reverse(); }, (d) => { d.scenes[0].beats.pop(); }, (d) => { d.scenes.push({ id: 's_2', beats: [] }); },
  ];
  for (const [i, f] of edits.entries()) {
    const mine = clone(base); f(mine);
    const theirs = clone(base); theirs.rev = 2; theirs.scenes[0].beats[2].text = '对方改了第三条';
    if (i === 16) theirs.scenes[0].beats[1].text = '对方改了第二条';   // pop 掉第三条时换一条改
    assert.equal(mergeScript(base, mine, theirs), null, '第 ' + i + ' 种改法应当算动了正文');
  }
});

test('mergeScript：只动 suggestions/notes/aiRef/basedOnPlanHash/updatedAt 不算动正文', () => {
  const base = script();
  const theirs = clone(base); theirs.rev = 2;
  theirs.aiRef = { chapters: ['c0001'], chars: 100 }; theirs.basedOnPlanHash = 'h2'; theirs.updatedAt = '2026-12-11 10:00:00';
  theirs.notes = [{ id: 'n_1', state: 'open', note: '节奏慢' }];
  const mine = clone(base); mine.scenes[0].beats[0].text = '我改的';
  const m = mergeScript(base, mine, theirs);
  assert.ok(m);
  assert.equal(m.scenes[0].beats[0].text, '我改的');
  assert.equal(m.basedOnPlanHash, 'h2');
  assert.deepEqual(m.aiRef, theirs.aiRef);
  assert.equal(m.notes.length, 1);
  assert.equal(deepEqual(scriptBody(base), scriptBody(theirs)), true);
});

test('mergeScript：看结构不看引用、不看键的顺序', () => {
  const base = script();
  const reordered = (o) => {   // 深层把键倒过来排
    if (Array.isArray(o)) return o.map(reordered);
    if (o && typeof o === 'object') return Object.fromEntries(Object.keys(o).reverse().map((k) => [k, reordered(o[k])]));
    return o;
  };
  const mine = { ...clone(base) };                         // 新对象，内容一样
  const theirs = clone(base); theirs.rev = 2; theirs.title = '对方改标题';
  mine.scenes = mine.scenes.map((s) => reordered(s));      // 键换了顺序
  const m = mergeScript(base, mine, theirs);
  assert.ok(m, '内容一样只是引用和键顺序不同，不该当成我改过');
  assert.equal(m.title, '对方改标题');
});

test('mergeScript：审稿清掉了 open 的批注 → 我处理过的留着，我没动的跟着删', () => {
  const base = script({ notes: [{ id: 'n_1', state: 'open' }, { id: 'n_2', state: 'open' }] });
  const mine = clone(base); mine.notes[0].state = 'done';
  const theirs = clone(base); theirs.rev = 2; theirs.notes = [{ id: 'n_9', state: 'open', note: '新的' }];
  const m = mergeScript(base, mine, theirs);
  const ids = m.notes.map((n) => n.id).sort();
  assert.deepEqual(ids, ['n_1', 'n_9']);
  assert.equal(m.notes.find((n) => n.id === 'n_1').state, 'done');
});

// ═════════════ mergePlan ═════════════
function plan() {
  const ep = (n) => ({ id: 'e00' + n, no: n, title: '第' + n + '集', chapters: ['c000' + n], pickup: '接' + n, core: '讲' + n, hook: '钩' + n, hookType: '悬念', people: [], places: [], notes: [], targetSec: 120, locked: false, link: { state: 'ok', note: '' }, planHash: 'p' + n });
  return { rev: 1, nextId: 4, params: { from: 'c0001', to: 'c0003' }, decided: ['一件事'], episodes: [ep(1), ep(2), ep(3)], skipped: [] };
}

test('mergePlan：两边改了不同的集 → 都留着', () => {
  const base = plan();
  const mine = clone(base); mine.episodes[0].hook = '我改的钩';
  const theirs = clone(base); theirs.rev = 2; theirs.episodes[2].link = { state: 'warn', note: '没接住' };
  const m = mergePlan(base, mine, theirs);
  assert.equal(m.episodes[0].hook, '我改的钩');
  assert.equal(m.episodes[2].link.state, 'warn');
  assert.equal(m.rev, 2);
});

test('mergePlan：两边改了同一集 → 按字段；link 一律用对方的', () => {
  const base = plan();
  const mine = clone(base); mine.episodes[1].title = '我起的名'; mine.episodes[1].link = { state: 'ok', note: '我这边的' };
  const theirs = clone(base); theirs.rev = 2; theirs.episodes[1].core = 'AI 重出的讲'; theirs.episodes[1].link = { state: 'warn', note: '对方的' };
  const m = mergePlan(base, mine, theirs);
  assert.equal(m.episodes[1].title, '我起的名');
  assert.equal(m.episodes[1].core, 'AI 重出的讲');
  assert.equal(m.episodes[1].link.note, '对方的');
});

test('mergePlan：我改过「接」的集，link 记 unknown；没改「接」不记', () => {
  const base = plan();
  const mine = clone(base); mine.episodes[1].pickup = '我改的接';
  const theirs = clone(base); theirs.rev = 2; theirs.episodes[1].link = { state: 'ok', note: '对上了' }; theirs.episodes[2].link = { state: 'ok', note: 'x' };
  const m = mergePlan(base, mine, theirs);
  assert.equal(m.episodes[1].link.state, 'unknown');
  assert.equal(m.episodes[1].pickup, '我改的接');
  assert.equal(m.episodes[2].link.state, 'ok');
});

test('mergePlan：只有一边动了顺序/增删 → 用那一边；对方往后接了几集、我在改前面的 → 都在', () => {
  const base = plan();
  const mine = clone(base); mine.episodes.reverse();
  const theirs = clone(base); theirs.rev = 2; theirs.episodes[0].hook = 'AI 检查后改的';
  let m = mergePlan(base, mine, theirs);
  assert.deepEqual(m.episodes.map((e) => e.id), ['e003', 'e002', 'e001']);
  assert.equal(m.episodes[2].hook, 'AI 检查后改的');

  const mine2 = clone(base); mine2.episodes[0].title = '我改名';
  const theirs2 = clone(base); theirs2.rev = 2; theirs2.nextId = 6;
  theirs2.episodes.push({ ...clone(base.episodes[2]), id: 'e004', no: 4 }, { ...clone(base.episodes[2]), id: 'e005', no: 5 });
  m = mergePlan(base, mine2, theirs2);
  assert.deepEqual(m.episodes.map((e) => e.id), ['e001', 'e002', 'e003', 'e004', 'e005']);
  assert.equal(m.episodes[0].title, '我改名');
  assert.equal(m.nextId, 6);
});

test('mergePlan：两边都动了顺序/增删 → null；动得一样 → 能合', () => {
  const base = plan();
  const mine = clone(base); mine.episodes.splice(1, 1);
  const theirs = clone(base); theirs.rev = 2; theirs.episodes.push({ ...clone(base.episodes[0]), id: 'e004' });
  assert.equal(mergePlan(base, mine, theirs), null);
  const t2 = clone(base); t2.rev = 2; t2.episodes.splice(1, 1);
  assert.ok(mergePlan(base, mine, t2));
});

test('mergePlan：对方删掉了一集而我改过它 → null（不悄悄丢掉人的改动）；我没改过 → 跟着删', () => {
  const base = plan();
  const theirs = clone(base); theirs.rev = 2; theirs.episodes.splice(2, 1);
  const mine = clone(base); mine.episodes[2].hook = '我刚改的钩';
  assert.equal(mergePlan(base, mine, theirs), null);
  const mine2 = clone(base); mine2.episodes[0].hook = '改的是别的集';
  const m = mergePlan(base, mine2, theirs);
  assert.deepEqual(m.episodes.map((e) => e.id), ['e001', 'e002']);
});

test('mergePlan：decided / params / skipped 我没改用对方的，我改了用我的', () => {
  const base = plan();
  const theirs = clone(base); theirs.rev = 2; theirs.decided = ['AI 新定的']; theirs.params = { from: 'c0001', to: 'c0009' }; theirs.skipped = ['c0004'];
  let m = mergePlan(base, clone(base), theirs);
  assert.deepEqual(m.decided, ['AI 新定的']);
  assert.equal(m.params.to, 'c0009');
  assert.deepEqual(m.skipped, ['c0004']);
  const mine = clone(base); mine.decided = ['我删成一条'];
  m = mergePlan(base, mine, theirs);
  assert.deepEqual(m.decided, ['我删成一条']);
  assert.deepEqual(m.skipped, ['c0004']);
});

// ═════════════ mergeBible ═════════════
function bible() {
  return {
    rev: 1, read: { count: 12, lastChapterId: 'c0012' }, logline: '一句话', synopsis: '大纲', edited: { logline: false, synopsis: false },
    arcs: [{ id: 'a_1', title: '雾起', summary: 's', edited: false }],
    characters: [
      { id: 'ch_1', name: '林见夏', identity: '修理铺店主', voice: '短句', timeline: [], edited: false, locked: false },
      { id: 'ch_2', name: '周屿', identity: '邮差', voice: '慢', timeline: [], edited: false, locked: false },
    ],
    mergeAsks: [{ id: 'm_1', a: 'ch_1', b: 'ch_2', state: 'ask' }],
    lore: [{ id: 'l_1', name: '潮位表', desc: 'd', edited: false }],
  };
}

test('mergeBible：logline / synopsis / edited 按字段', () => {
  const base = bible();
  const mine = clone(base); mine.logline = '我改的一句话'; mine.edited.logline = true;
  const theirs = clone(base); theirs.rev = 2; theirs.synopsis = 'AI 新大纲'; theirs.read = { count: 30, lastChapterId: 'c0030' };
  const m = mergeBible(base, mine, theirs);
  assert.equal(m.logline, '我改的一句话');
  assert.equal(m.synopsis, 'AI 新大纲');
  assert.equal(m.edited.logline, true);
  assert.equal(m.read.count, 30);
  // 两边都改了同一个字段 → 我的
  const t2 = clone(theirs); t2.logline = 'AI 的一句话';
  assert.equal(mergeBible(base, mine, t2).logline, '我改的一句话');
});

test('mergeBible：同一个人两边都改 → 按字段，我改的字段用我的', () => {
  const base = bible();
  const mine = clone(base); mine.characters[0].voice = '我写的说话方式'; mine.characters[0].edited = true;
  const theirs = clone(base); theirs.rev = 2; theirs.characters[0].timeline = [{ from: 'c0020', what: '开始主动查' }]; theirs.characters[0].voice = 'AI 的';
  const m = mergeBible(base, mine, theirs);
  assert.equal(m.characters[0].voice, '我写的说话方式');
  assert.equal(m.characters[0].timeline.length, 1);
  assert.equal(m.characters[0].edited, true);
});

test('mergeBible：对方加了人物和设定、我在改别的人 → 都在；我点了「是同一个人」也在', () => {
  const base = bible();
  const mine = clone(base); mine.characters[1].identity = '其实是灯塔看守'; mine.mergeAsks[0].state = 'different';
  const theirs = clone(base); theirs.rev = 2;
  theirs.characters.push({ id: 'ch_3', name: '陈阿婆' }); theirs.lore.push({ id: 'l_2', name: '退潮钟' });
  const m = mergeBible(base, mine, theirs);
  assert.deepEqual(m.characters.map((c) => c.id), ['ch_1', 'ch_2', 'ch_3']);
  assert.equal(m.characters[1].identity, '其实是灯塔看守');
  assert.equal(m.lore.length, 2);
  assert.equal(m.mergeAsks[0].state, 'different');
});

test('mergeBible（K3）：两边都只是加 / 删人物（原有的没挪位置）→ 合得了：对方的在前、我加的在后、删的删掉；挪了位置 → null', () => {
  const base = bible();
  const mine = clone(base); mine.characters.splice(1, 1);                       // 我删了周屿
  const theirs = clone(base); theirs.rev = 2; theirs.characters.push({ id: 'ch_3', name: '陈阿婆' });   // AI 加了一个人
  assert.deepEqual(mergeBible(base, mine, theirs).characters.map((c) => c.id), ['ch_1', 'ch_3']);
  const mine3 = clone(base); mine3.characters.push({ id: 'ch_9', name: '编剧加的人' });
  const m3 = mergeBible(base, mine3, theirs);
  assert.deepEqual(m3.characters.map((c) => c.id), ['ch_1', 'ch_2', 'ch_3', 'ch_9']);
  assert.equal(m3.characters[3].name, '编剧加的人');
  const mine4 = clone(base); mine4.characters.reverse(); mine4.characters.push({ id: 'ch_9', name: 'x' });   // 我挪了顺序又加了人
  assert.equal(mergeBible(base, mine4, theirs), null);
});

test('mergeBible：对方删了我改过的人 → null', () => {
  const base = bible();
  const mine2 = clone(base); mine2.characters[1].voice = '改了';
  const theirs2 = clone(base); theirs2.rev = 2; theirs2.characters.splice(1, 1);
  assert.equal(mergeBible(base, mine2, theirs2), null);
});

test('三个合并函数都不改传进来的对象（纯函数）', () => {
  for (const [fn, mk, edit] of [
    [mergeScript, script, (d) => { d.title = '我'; }],
    [mergePlan, plan, (d) => { d.episodes[0].title = '我'; }],
    [mergeBible, bible, (d) => { d.logline = '我'; }],
  ]) {
    const b = mk(); const m = mk(); edit(m); const t = mk(); t.rev = 2;
    const snap = clone([b, m, t]);
    fn(b, m, t);
    assert.deepEqual([b, m, t], snap);
  }
});

// ═════════════ SyncDoc ═════════════
test('SyncDoc：load → onChange(load)；改了停 900 毫秒存；状态 dirty → saving → saved', async () => {
  const { T, srv, sync, states, changes } = setup(script());
  await T.tick(100); await sync.ready;
  assert.deepEqual(changes, ['load']);
  const docRef = sync.doc;
  sync.doc.scenes[0].beats[0].text = '△ 改一下';
  sync.touch();
  assert.equal(sync.dirty, true);
  assert.equal(states.at(-1).s, 'dirty');
  assert.equal(states.at(-1).info.text, '有改动，停一下就存');
  await T.tick(800);
  assert.equal(srv.puts, 0, '还没停够 900 毫秒');
  await T.tick(200);
  assert.equal(srv.puts, 1);
  assert.deepEqual(states.map((x) => x.s), ['dirty', 'saving', 'saved']);
  assert.match(states.at(-1).info.text, /^已存 \d\d:\d\d$/);
  assert.equal(sync.doc, docRef, '自己存好只是 rev 变了，doc 还是同一个对象');
  assert.equal(sync.doc.rev, 2);
  assert.equal(sync.base.rev, 2);
  assert.deepEqual(changes, ['load'], '自己保存成功不通知 onChange');
  assert.equal(sync.dirty, false);
});

test('SyncDoc：回声——changed 比 PUT 的响应先到，也不再拉一遍', async () => {
  const { T, srv, sync, changes } = setup(script(), { server: { respLatency: () => 50, evLatency: () => 5 } });
  await T.tick(100); await sync.ready;
  const loads0 = srv.loads;
  sync.doc.title = '新标题'; sync.touch();
  await T.tick(2000);
  assert.equal(srv.puts, 1);
  assert.equal(srv.loads, loads0, '自己的回声不该触发拉取');
  assert.deepEqual(changes, ['load']);
  // 事件比响应晚到也一样
  sync.doc.title = '又改'; sync.touch();
  await T.tick(2000);
  assert.equal(srv.loads, loads0);
});

test('SyncDoc：保存中来的 remote（AI 加了建议）先排着，存回来后拉一次，正文不丢', async () => {
  const { T, srv, sync, changes } = setup(script(), { server: { latency: () => 30, respLatency: () => 30 } });
  await T.tick(100); await sync.ready;
  sync.doc.scenes[0].beats[1].text = '林见夏：谁在外面？'; sync.touch();
  await T.tick(905);                 // 存已经发出去了，还在路上
  // AI 在我的 PUT 到达之后写入 → 我的 PUT 成功（rev 2），AI 是 rev 3
  await T.tick(30);
  srv.patch((d) => { d.suggestions.push({ id: 'g_1', state: 'open' }); });
  await T.tick(1000);
  assert.equal(srv.doc.rev, 3);
  assert.equal(sync.doc.rev, 3);
  assert.equal(sync.doc.suggestions.length, 1);
  assert.equal(sync.doc.scenes[0].beats[1].text, '林见夏：谁在外面？');
  assert.equal(srv.doc.scenes[0].beats[1].text, '林见夏：谁在外面？');
  assert.ok(changes.includes('remote'));
});

test('SyncDoc：连着来好几个 remote 只拉一次最新的', async () => {
  const { T, srv, sync } = setup(script(), { server: { latency: () => 20 } });
  await T.tick(100); await sync.ready;
  const loads0 = srv.loads;
  for (let i = 0; i < 5; i++) srv.patch((d) => { d.suggestions.push({ id: 'g_' + i, state: 'open' }); });
  await T.tick(500);
  assert.equal(srv.loads - loads0, 1);
  assert.equal(sync.doc.suggestions.length, 5);
  assert.equal(sync.doc.rev, 6);
  // 拉的过程中又来了 → 最多再拉一次
  srv.patch((d) => { d.suggestions.push({ id: 'g_a', state: 'open' }); });
  await T.tick(5);
  srv.patch((d) => { d.suggestions.push({ id: 'g_b', state: 'open' }); });
  srv.patch((d) => { d.suggestions.push({ id: 'g_c', state: 'open' }); });
  await T.tick(500);
  assert.ok(srv.loads - loads0 <= 3);
  assert.equal(sync.doc.suggestions.length, 8);
});

test('SyncDoc：remote 时我没改动 → 直接换（reason remote），按 id 对得上的条还是原来的对象', async () => {
  const { T, srv, sync, changes } = setup(script());
  await T.tick(100); await sync.ready;
  const beat = sync.doc.scenes[0].beats[1];
  const scenes = sync.doc.scenes;
  srv.patch((d) => { d.scenes[0].beats[1].text = 'AI 改了'; d.scenes[0].beats.unshift({ id: 'b_0', text: '△ 新开头' }); });
  await T.tick(100);
  assert.deepEqual(changes, ['load', 'remote']);
  assert.equal(sync.doc.scenes, scenes);
  assert.equal(sync.doc.scenes[0].beats[2], beat);
  assert.equal(beat.text, 'AI 改了');
  assert.deepEqual(sync.doc, srv.doc);
  assert.deepEqual(sync.base, srv.doc);
});

test('SyncDoc：remote 时我有没存的改动 → merge → 换成合并结果（reason merged）→ 接着存', async () => {
  const { T, srv, sync, changes } = setup(script());
  await T.tick(100); await sync.ready;
  sync.doc.scenes[0].beats[0].text = '我写的'; sync.touch();
  srv.patch((d) => { d.suggestions.push({ id: 'g_1', state: 'open' }); });
  await T.tick(10);
  assert.ok(changes.includes('merged'));
  assert.equal(srv.doc.scenes[0].beats[0].text, '我写的', '合完马上接着存了，不用等 900 毫秒');
  assert.equal(srv.doc.suggestions.length, 1);
  assert.equal(sync.dirty, false);
});

test('SyncDoc：存的时候 409 → 合并 → 再存', async () => {
  const { T, srv, sync, states } = setup(script());
  await T.tick(100); await sync.ready;
  sync.doc.title = '我的标题'; sync.touch();
  // AI 悄悄写入，但事件丢了（模拟 SSE 断线）
  srv.listeners.length = 0;
  srv.patch((d) => { d.notes.push({ id: 'n_1', state: 'open' }); });
  await T.tick(1000);
  assert.equal(srv.conflicts, 1);
  assert.equal(srv.doc.title, '我的标题');
  assert.equal(srv.doc.notes.length, 1);
  assert.equal(sync.doc.notes.length, 1);
  assert.equal(states.at(-1).s, 'saved');
});

test('SyncDoc：merge 之后再存又 409 → 再合；连合超过 3 次 → conflict', async () => {
  const { T, srv, sync, states } = setup(script());
  await T.tick(100); await sync.ready;
  srv.listeners.length = 0;
  let n = 0;
  srv.beforePut = (s) => { n++; s.doc = { ...clone(s.doc), rev: s.doc.rev + 1, suggestions: [...s.doc.suggestions, { id: 'g_' + n, state: 'open' }] }; };
  sync.doc.title = '我的'; sync.touch();
  await T.tick(1000);
  assert.equal(srv.puts, 4, '第一次 + 合了 3 次后各存一次');
  assert.equal(states.at(-1).s, 'conflict');
  assert.equal(sync.conflict.text, '这份稿子在别处改过了');
  // 冲突后不再自动存
  srv.beforePut = null;
  sync.doc.title = '我又改'; sync.touch();
  await T.tick(20000);
  assert.equal(srv.puts, 4);
  assert.equal(states.at(-1).s, 'conflict');
  // 选「用我的」→ 带上对方的 rev 再存
  const pm = sync.conflict.useMine();
  await T.tick(100);
  await pm;
  assert.equal(srv.doc.title, '我又改');
  assert.equal(states.at(-1).s, 'saved');
  assert.equal(sync.conflict, null);
});

test('SyncDoc：两边都改了正文合不了 → conflict；useTheirs 换成对方的', async () => {
  const { T, srv, sync, states, changes } = setup(script());
  await T.tick(100); await sync.ready;
  sync.doc.scenes[0].beats[0].text = '我改的第一条'; sync.touch();
  srv.patch((d) => { d.scenes[0].beats[0].text = '对方改的第一条'; });
  await T.tick(10);
  assert.equal(states.at(-1).s, 'conflict');
  const info = states.at(-1).info;
  assert.equal(info.mine.scenes[0].beats[0].text, '我改的第一条');
  assert.equal(info.theirs.scenes[0].beats[0].text, '对方改的第一条');
  await T.tick(10000);
  assert.equal(srv.puts, 0, '冲突时不自动存');
  const p = info.useTheirs();
  await T.tick(10);
  await p;
  assert.equal(sync.doc.scenes[0].beats[0].text, '对方改的第一条');
  assert.equal(changes.at(-1), 'replaced');
  assert.equal(sync.dirty, false);
  assert.equal(states.at(-1).s, 'saved');
  // 之后正常存
  sync.doc.title = '再改'; sync.touch();
  await T.tick(1000);
  assert.equal(srv.doc.title, '再改');
});

test('SyncDoc（K3）：冲突弹出后编剧又打了字 → info.mine 取到的是最新的那份（useTheirs 前存历史不丢字）', async () => {
  const { T, srv, sync, states } = setup(script());
  await T.tick(100); await sync.ready;
  sync.doc.scenes[0].beats[0].text = '我改的第一条'; sync.touch();
  srv.patch((d) => { d.scenes[0].beats[0].text = '对方改的第一条'; });
  await T.tick(10);
  const info = states.at(-1).info;
  assert.equal(states.at(-1).s, 'conflict');
  sync.doc.scenes[0].beats[0].text = '我改的第一条，冲突框出来以后又补了半句'; sync.touch();
  assert.equal(info.mine.scenes[0].beats[0].text, '我改的第一条，冲突框出来以后又补了半句');
  assert.notEqual(info.mine, sync.doc, '给的是拷贝，不是手里那份本身');
  assert.equal(sync.conflict.mine.scenes[0].beats[0].text, '我改的第一条，冲突框出来以后又补了半句');
  assert.equal(srv.puts, 0, '冲突中照样不自动存');
});

test('SyncDoc：dispose 前先 flush（没等够 900 毫秒也存）；之后的 remote 和 touch 不理', async () => {
  const { T, srv, sync, changes } = setup(script());
  await T.tick(100); await sync.ready;
  sync.doc.title = '走之前改的'; sync.touch();
  const p = sync.dispose();
  await T.tick(10);
  await p;
  assert.equal(srv.doc.title, '走之前改的');
  srv.patch((d) => { d.title = 'AI'; });
  await T.tick(100);
  assert.deepEqual(changes, ['load']);
  sync.touch();
  await T.tick(2000);
  assert.equal(srv.puts, 1);
});

test('SyncDoc：flush() 立刻存，并等存完', async () => {
  const { T, srv, sync } = setup(script(), { server: { latency: () => 40 } });
  await T.tick(100); await sync.ready;
  sync.doc.title = 'A'; sync.touch();
  let done = false;
  sync.flush().then(() => { done = true; });
  await T.tick(10);
  assert.equal(done, false);
  await T.tick(50);
  assert.equal(done, true);
  assert.equal(srv.doc.title, 'A');
  // 没改动时 flush 也能 await
  const p2 = sync.flush(); await T.tick(10); await p2;
});

test('SyncDoc：存不上（不是 409）→ error，每 5 秒自动再试，存上为止', async () => {
  const { T, srv, sync, states } = setup(script());
  await T.tick(100); await sync.ready;
  srv.failNext = 2;
  sync.doc.title = 'A'; sync.touch();
  await T.tick(1000);
  assert.equal(states.at(-1).s, 'error');
  assert.match(states.at(-1).info.text, /^没存上：/);
  assert.equal(sync.dirty, true);
  sync.doc.title = 'AB'; sync.touch();     // 失败期间继续打字：不另排，等重试那一下
  assert.equal(states.at(-1).s, 'error');
  await T.tick(5000);
  assert.equal(srv.puts, 2);
  assert.equal(states.at(-1).s, 'error');
  await T.tick(5000);
  assert.equal(srv.puts, 3);
  assert.equal(states.at(-1).s, 'saved');
  assert.equal(srv.doc.title, 'AB');
});

test('SyncDoc：视图卸载时这次没存上 → 后台接着每 5 秒再试', async () => {
  const { T, srv, sync } = setup(script());
  await T.tick(100); await sync.ready;
  srv.failNext = 1;
  sync.doc.title = '最后一笔'; sync.touch();
  const p = sync.dispose();
  await T.tick(10);
  await p;
  assert.notEqual(srv.doc.title, '最后一笔');
  await T.tick(5000);
  assert.equal(srv.doc.title, '最后一笔');
});

test('SyncDoc：保存期间又打了字 → 服务端改的字段（rev、status）跟上，我后来打的字不被盖掉', async () => {
  const T = fakeTimers();
  let serverDoc = script();
  const sync = createSyncDoc({
    timers: T, merge: mergeScript,
    load: async () => clone(serverDoc),
    save: (d) => new Promise((res) => T.setTimeout(() => {
      serverDoc = { ...clone(d), rev: serverDoc.rev + 1, status: 'edited', updatedAt: 'x' };
      res(clone(serverDoc));
    }, 50)),
  });
  await T.tick(100); await sync.ready;
  sync.doc.scenes[0].beats[0].text = '第一笔'; sync.touch();
  await T.tick(920);
  sync.doc.scenes[0].beats[1].text = '保存中打的第二笔'; sync.touch();
  await T.tick(40);
  assert.equal(sync.doc.status, 'edited');
  assert.equal(sync.doc.updatedAt, 'x');
  assert.equal(sync.doc.rev, 2);
  assert.equal(sync.doc.scenes[0].beats[1].text, '保存中打的第二笔');
  assert.equal(sync.dirty, true);
  await T.tick(2000);
  assert.equal(serverDoc.scenes[0].beats[1].text, '保存中打的第二笔');
  assert.equal(serverDoc.rev, 3);
});

test('SyncDoc：replace() 整份换掉（reason replaced），不触发保存', async () => {
  const { T, srv, sync, changes } = setup(script());
  await T.tick(100); await sync.ready;
  const restored = clone(srv.doc); restored.title = '恢复的版本'; restored.rev = 5;
  sync.replace(restored);
  assert.equal(changes.at(-1), 'replaced');
  assert.equal(sync.doc.title, '恢复的版本');
  assert.equal(sync.base.rev, 5);
  await T.tick(2000);
  assert.equal(srv.puts, 0);
});

test('SyncDoc：大纲也能用（mergePlan），AI 写 link 时人在改标题', async () => {
  const { T, srv, sync } = setup(plan(), { merge: mergePlan });
  await T.tick(100); await sync.ready;
  sync.doc.episodes[0].title = '人改的名'; sync.touch();
  srv.patch((d) => { d.episodes.forEach((e) => { e.link = { state: 'ok', note: '查过' }; }); });
  await T.tick(1000);
  assert.equal(srv.doc.episodes[0].title, '人改的名');
  assert.ok(srv.doc.episodes.every((e) => e.link.note === '查过'));
});

// ═════════════ 100 轮随机交错 ═════════════
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

for (const seed of [1, 7, 42, 2026]) {
  test('SyncDoc：100 轮随机交错（人改正文 + AI 加建议）之后什么都不丢 · seed ' + seed, async (t) => {
    const r = rng(seed);
    const ri = (n) => Math.floor(r() * n);
    const { T, srv, sync, states } = setup(script(), {
      server: { latency: () => ri(40), respLatency: () => ri(40), evLatency: () => ri(60) },
    });
    await T.tick(100); await sync.ready;
    const humanTokens = [];     // [beatId, token]
    const aiIds = [];
    const decided = new Map();  // 人处理过的建议 → state
    // 三成的 PUT 刚到服务端时，AI 抢先写了一条建议 → 这次 PUT 会 409，要合并后重存
    let race = 0;
    let lastRaced = false;     // 不连着抢两次（连合 3 次就转冲突，那条规则另有测试）
    srv.beforePut = (s) => {
      const go = !lastRaced && r() < 0.3;
      lastRaced = go;
      if (go) {
        const id = 'g_race' + (++race);
        s.doc = { ...clone(s.doc), rev: s.doc.rev + 1, suggestions: [...s.doc.suggestions, { id, kind: 'add', beatId: 'b_1', state: 'open', newText: '抢先' }] };
        aiIds.push(id);
        s.emit('ai');
      }
    };
    for (let round = 0; round < 100; round++) {
      const act = r();
      if (act < 0.45) {
        // 人改正文：在某条末尾追加一个记号
        const beats = sync.doc.scenes.flatMap((s) => s.beats);
        const b = beats[ri(beats.length)];
        const tok = '〈人' + round + '〉';
        b.text += tok;
        b.origin = 'user';
        humanTokens.push([b.id, tok]);
        sync.touch();
      } else if (act < 0.55) {
        // 人加一条
        const sc = sync.doc.scenes[0];
        const id = 'b_h' + round;
        const tok = '〈新条' + round + '〉';
        sc.beats.splice(ri(sc.beats.length + 1), 0, { id, text: tok, sec: null, src: null, fidelity: 'new', origin: 'user', locked: false });
        humanTokens.push([id, tok]);
        sync.touch();
      } else if (act < 0.65) {
        // 人处理一条建议（不改 / 照改的状态）
        const open = sync.doc.suggestions.filter((g) => g.state === 'open');
        if (open.length) {
          const g = open[ri(open.length)];
          g.state = r() < 0.5 ? 'rejected' : 'accepted';
          decided.set(g.id, g.state);
          sync.touch();
        }
      } else if (act < 0.9) {
        // AI 往服务端加一条建议
        const id = 'g_' + round;
        const beats = srv.doc.scenes.flatMap((s) => s.beats);
        srv.patch((d) => { d.suggestions.push({ id, kind: 'edit', beatId: beats[ri(beats.length)].id, state: 'open', newText: '建议' + round }); });
        aiIds.push(id);
      } else {
        const pf = sync.flush();
        await T.tick(3000);
        await pf;
      }
      await T.tick(ri(1200));
    }
    await T.tick(3000);
    const pf = sync.flush();
    await T.tick(3000);
    await pf;
    await T.tick(3000);

    assert.ok(!states.some((x) => x.s === 'conflict'), '人只改正文、AI 只加建议，永远不该走到冲突');
    const finalBeats = new Map(srv.doc.scenes.flatMap((s) => s.beats).map((b) => [b.id, b.text]));
    for (const [id, tok] of humanTokens) {
      assert.ok(finalBeats.has(id), '条 ' + id + ' 不见了');
      assert.ok(finalBeats.get(id).includes(tok), '人的改动 ' + tok + ' 丢了');
    }
    const finalSugg = new Map(srv.doc.suggestions.map((g) => [g.id, g]));
    for (const id of aiIds) assert.ok(finalSugg.has(id), 'AI 的建议 ' + id + ' 丢了');
    for (const [id, st] of decided) assert.equal(finalSugg.get(id).state, st, '人处理过的建议 ' + id + ' 状态丢了');
    assert.deepEqual(scriptBody(sync.doc), scriptBody(srv.doc), '最后界面里的正文和服务端一样');
    assert.equal(sync.doc.rev, srv.doc.rev);
    assert.equal(sync.dirty, false);
    const merges = states.length;
    t.diagnostic(`存 ${srv.puts} 次，409 ${srv.conflicts} 次，拉 ${srv.loads} 次，AI 写 ${aiIds.length} 次，人改 ${humanTokens.length} 处，状态回调 ${merges} 次`);
    assert.ok(srv.puts >= 10 && aiIds.length >= 10 && humanTokens.length >= 20, '随机过程要真的有来有回');
    sync.dispose();
  });
}

// ═════════════ mergeBible：removed（第 15 节第 6 条，V1b 加） ═════════════
test('mergeBible：removed 我改过就用我的，否则用对方的；没有这个字段当空数组', () => {
  const base = { rev: 3, characters: [], removed: ['甲'] };
  // 我删了一个人（removed 多了名字），对方（AI）没动 removed → 用我的
  const mine1 = { ...clone(base), removed: ['甲', '乙', '小乙'] };
  const theirs1 = { ...clone(base), rev: 4, logline: 'AI 写的' };
  const m1 = mergeBible(base, mine1, theirs1);
  assert.deepEqual(m1.removed, ['甲', '乙', '小乙']);
  assert.equal(m1.logline, 'AI 写的');
  // 我没动 removed，对方改了 → 用对方的
  const theirs2 = { ...clone(base), rev: 4, removed: ['甲', '丙'] };
  assert.deepEqual(mergeBible(base, clone(base), theirs2).removed, ['甲', '丙']);
  // 两边都改了 → 用我的
  assert.deepEqual(mergeBible(base, mine1, theirs2).removed, ['甲', '乙', '小乙']);
  // base 和对方都没有这个字段，我撤销删除后变回空数组 → 当成没改，结果不凭空多出字段
  const b3 = { rev: 1, characters: [] };
  const m3 = mergeBible(b3, { ...clone(b3), removed: [] }, { ...clone(b3), rev: 2 });
  assert.ok(m3.removed === undefined || deepEqual(m3.removed, []));
  // base 没有，我加了 → 用我的
  assert.deepEqual(mergeBible(b3, { ...clone(b3), removed: ['丁'] }, { ...clone(b3), rev: 2 }).removed, ['丁']);
  // 不改传进来的对象
  const snap = clone(mine1);
  mergeBible(base, mine1, theirs2);
  assert.deepEqual(mine1, snap);
});

test('mergeBible：编剧删了一个人（removed 加名字）的同时 AI 加了新人物 → 都在，删掉的不回来', () => {
  const c = (id, name) => ({ id, name, aliases: [], edited: false });
  const base = { rev: 5, characters: [c('ch_a', '甲'), c('ch_b', '乙')], removed: [] };
  const mine = { ...clone(base), characters: [c('ch_a', '甲')], removed: ['乙'] };
  const theirs = { ...clone(base), rev: 6, characters: [c('ch_a', '甲'), c('ch_b', '乙'), c('ch_c', '丙')] };
  const m = mergeBible(base, mine, theirs);
  assert.deepEqual(m.characters.map((x) => x.id), ['ch_a', 'ch_c']);
  assert.deepEqual(m.removed, ['乙']);
  assert.equal(m.rev, 6);
});

// 接缝验收 · 一屏三张（12-14，设计/03_分集剧本_卡片版.md 第 13 节「分屏」）：真本机服务 + 无界面 Chrome，
// 分集剧本页、分集大纲页，在 1856×992 和 1366×768 两个窗口里各走一遍。每一条检查都是 ok / not ok，带量出来的数。
// run.mjs 的 --suite=screens（或 all，放在 pipeline 前面）跑它；自己灌一本演示书（不改 seed-demo 的默认）。
//   0. 演示书原样的第 2 集（1856×992）：「第 1–3 条」（带 AI 建议，高出一截在里面滚）、「第 4–6 条」、「第 7–8 条」三屏；
//      第一屏滚到底时第二屏一点都不露；点「不改」收掉 AI 建议，哪几张在一屏不变、不翻页。
//   然后把第 2 集加到 14 条、4 场（第 3 场是还没有条的空场），分集大纲加到 21 集：
//   1. 页头：集名、这一集有谁、色带、接讲钩在 .sc-head 里，高不超过 200（1856×992）；翻页、滚动时页头一个像素不动。
//   2. 每一站：整张露出来的卡片不超过 3 张；露着的（整张、半截）都是这一屏的；页码「第 a–b 条 / 共 N 条」和露出来的对得上。
//   3. PageDown 一站一站翻到底、再按不动；PageUp 翻回来；滚轮一下一屏；页码的 ▲▼ 也是一屏，到头变灰；Ctrl+End / Ctrl+Home。
//   4. 停在两屏中间（拖滚动条、方向键）：一会儿以后自己靠到最近的一屏。
//   5. 点色带的一段 → 那一条整张露出来；点「加一条」→ 新的一条在眼前、光标在里面；打字 + 回车十几行 → 光标那一行一直看得见，
//      字一个不丢，这一屏还是那几张（分组冻住）；还没有条的空场有自己的一屏（页码只写「共 N 条」），连场景头整个露着。
//   6. 纯文本：不分屏、页码不见、集名还在页头；切回分条回到切走前那一屏。换一集回第一屏。
//   7. AI 正在写、还没写：集名在页头，不分屏，页码不见。
//   8. 右边抽屉开着：页码和浮条不叠。
//   9. 分集大纲：一屏最多 3 张分集卡、露着的都是这一屏的、页码「第 a–b 集 / 共 21 集」；翻页时标题行、任务条不动；
//      点章节尺、「跳到第 N 集」→ 那一集整张露着；右栏开着页码不压卡片；在卡片里打字卡片不挪。
import { parseOpts } from '../app-service.mjs';

const OPTS = parseOpts();
const J = JSON.stringify;
const SIZES = OPTS['scr-sizes'] ? String(OPTS['scr-sizes']).split(',').map((s) => s.split('x').map(Number)) : [[1856, 992], [1366, 768]];
const beat = (id, text) => ({ id, text, sec: null, src: null, fidelity: 'orig', origin: 'user', locked: false });
const MORE = [
  '△ 灯塔顶上的玻璃全碎了，海风灌进来，周屿的外套被吹得猎猎作响。',
  '林见夏：你说三年后？那你现在站在这里，算什么？\n周屿：算一个来得太早的人。',
  '△ 周屿把信纸递过来。纸角烧焦了一块，上面是见夏自己的字。',
  '林见夏（愣住）：这是我的字……我什么时候写过这个？',
  '△ 楼下传来铁门被撞开的声音。两人同时看向楼梯口。\n音效：脚步声越来越近',
  '周屿：没时间了。记住，退潮的时候，别让阿婆去码头。\n△ 他转身从另一边的铁梯翻了下去。',
];

export const SCREENS = [{ name: 'screens', title: '分集剧本一屏三张：页头不动、一下一屏、打字不跳', run }];

async function run(h) {
  const checks = [];
  const ok = (name, cond, detail) => { checks.push({ name, ok: !!cond, detail }); return !!cond; };
  const svc = h.service;
  const ev = (expr) => h.evalJS(expr);
  const E0 = { p: h.cdp.pageErrors.length };
  async function waitFor(expr, ms = 10000) {
    for (const end = Date.now() + ms; Date.now() < end; await h.sleep(80)) {
      try { if (await ev(`!!(${expr})`)) return true; } catch { /* 换页中 */ }
    }
    return false;
  }
  // 滚动停稳：连着几回 scrollTop 不变
  async function still(ms = 2500) {
    let last = null, same = 0;
    for (const end = Date.now() + ms; Date.now() < end; await h.sleep(70)) {
      const t = await ev(`(document.querySelector('.sc-scroll') || {}).scrollTop`);
      if (t === last) { if (++same >= 4) return t; } else { same = 0; last = t; }
    }
    return last;
  }
  const rawKey = async (key, vk, mods = 0) => {
    const base = { key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods };
    await h.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await h.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await h.sleep(60);
  };
  const PGDN = () => rawKey('PageDown', 34), PGUP = () => rawKey('PageUp', 33);
  const CEND = () => rawKey('End', 35, 2), CHOME = () => rawKey('Home', 36, 2);
  const focusScroll = () => ev(`(document.activeElement && document.activeElement.blur && document.activeElement.blur(), document.querySelector('.sc-scroll').focus({ preventScroll: true }), true)`);
  async function wheel(dy = 100) {
    const r = await ev(`(() => { const b = document.querySelector('.sc-scroll').getBoundingClientRect(); return { x: b.left + 60, y: b.top + b.height / 2 }; })()`);
    await h.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: r.x, y: r.y, button: 'none' });
    await h.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: r.x, y: r.y, deltaX: 0, deltaY: dy });
  }
  async function clickSel(sel) {
    const r = await ev(`(() => { const e = document.querySelector(${J(sel)}); if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    if (!r) throw new Error('找不到 ' + sel);
    await h.clickAt(r.x, r.y);
  }
  async function menuPick(text) {
    await clickSel('.sp-dock [data-act=more]');
    if (!(await waitFor(`document.querySelector('.fl-pop')`, 3000))) throw new Error('「更多」菜单没出来');
    const r = await ev(`(() => { const e = [...document.querySelectorAll('.fl-pop button, .fl-pop [role=menuitem]')].find(x => x.textContent.includes(${J(text)})); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    if (!r) throw new Error('菜单里没有「' + text + '」');
    await h.clickAt(r.x, r.y);
  }

  // 量这一站：页头、看得见的带子（上面让出粘着的场景头，下面到浮条/页码为止）、每张卡片露了多少、页码
  const look = () => ev(`(() => {
    const sc = document.querySelector('.sc-scroll'), head = document.querySelector('.sc-head');
    const r = sc.getBoundingClientRect(), hr = head.getBoundingClientRect();
    let headH = 0; for (const x of sc.querySelectorAll('.sc-scene__head')) headH = Math.max(headH, x.offsetHeight);
    const dock = document.querySelector('.sp-dock'), pager = document.querySelector('.scr-pager');
    let limit = r.bottom;
    if (dock && dock.getClientRects().length) limit = Math.min(limit, dock.getBoundingClientRect().top);
    if (pager && !pager.hidden && pager.classList.contains('is-up')) limit = Math.min(limit, pager.getBoundingClientRect().top);
    const top = r.top + headH, band = limit - top;
    const beats = [...sc.querySelectorAll('.sc-scenes .sc-beat')];
    const full = [], part = [];
    beats.forEach((b, i) => {
      const x = b.getBoundingClientRect();
      const isFull = x.top >= top - 1 && x.bottom <= limit + 1;
      const meets = x.top < limit - 2 && x.bottom > top + 2;
      if (isFull) full.push(i); else if (meets) part.push({ i, h: Math.round(x.height), tall: x.height > band - 2 });
    });
    const pr = pager && !pager.hidden ? pager.getBoundingClientRect() : null, dr = dock ? dock.getBoundingClientRect() : null;
    return { st: Math.round(sc.scrollTop), max: sc.scrollHeight - sc.clientHeight, on: sc.hasAttribute('data-scr-on'),
      head: { top: hr.top, h: Math.round(hr.height * 10) / 10, text: head.innerText.slice(0, 200) },
      band: Math.round(band), full, part, total: beats.length,
      pager: pager && !pager.hidden ? { text: pager.querySelector('.scr-pager__txt').textContent, up: pager.querySelector('.scr-pager__up').disabled, down: pager.querySelector('.scr-pager__down').disabled, up2: pager.classList.contains('is-up') } : null,
      overlap: !!(pr && dr && dr.width && pr.left < dr.right && pr.right > dr.left && pr.top < dr.bottom && pr.bottom > dr.top),
      ids: beats.map(b => b.dataset.bid) };
  })()`);
  // 页码上的「第 a–b 条」（0 起的下标）；只写「共 N 条」的回 null
  const rangeOf = (L, unit = '条') => {
    const m = L.pager && new RegExp('^第 (\\d+)(?:–(\\d+))? ' + unit + ' \\/ 共 (\\d+) ' + unit + '$').exec(L.pager.text);
    return m ? { a: +m[1] - 1, b: m[2] ? +m[2] - 1 : +m[1] - 1, n: +m[3] } : null;
  };
  const seenOf = (L) => [...L.full, ...L.part.map((p) => p.i)].sort((x, y) => x - y);
  // 页码和露出来的对得上：露着的（整张、半截）都在「第 a–b」里；在这一屏开头（inner = false）时露着的头一张就是第 a 张，
  // 这一屏不比一整屏高（没有露半截的）时最后一张整张露着的就是第 b 张
  const onlyTotal = (L, unit = '条') => !!L.pager && new RegExp('^共 \\d+ ' + unit + '$').test(L.pager.text);
  function pagerMatches(L, inner = false, unit = '条') {
    if (onlyTotal(L, unit)) return !seenOf(L).length;   // 这一屏没有数得上的卡片（空场）：一张都不露
    const g = rangeOf(L, unit);
    if (!g || g.n !== L.total) return false;
    const seen = seenOf(L);
    if (!seen.length || !seen.every((i) => i >= g.a && i <= g.b)) return false;
    if (inner) return true;
    if (seen[0] !== g.a) return false;
    return L.part.length > 0 || L.full[L.full.length - 1] === g.b;
  }
  // 一站：整张露出来的不超过 3 张；露着的都是这一屏的（下一屏、上一屏的一点都不露）
  const stopOk = (L, unit = '条') => {
    const seen = seenOf(L);
    if (onlyTotal(L, unit)) return !seen.length;
    if (L.full.length > 3 || !seen.length) return false;
    const g = rangeOf(L, unit);
    return !L.pager || (!!g && seen.every((i) => i >= g.a && i <= g.b));
  };
  const brief = (L) => ({ st: L.st, full: L.full, part: L.part, pager: L.pager && L.pager.text, band: L.band });

  // ---------- 灌一本书：第 2 集加一场六条（14 条、3 场），第 3 集交给 AI 写，第 4 集起还没写 ----------
  const { pid, episodes } = await svc.seed();
  const e2 = await svc.api('GET', `/api/projects/${pid}/scripts/e002`);
  const scenes = JSON.parse(J(e2.scenes || []));
  // 第 2、3 场之间夹一场还没有条的空场：它要有自己的一屏（页码只写「共 N 条」）
  scenes.push({ id: 's_scr0', io: '外', place: '码头', time: '夜', tag: '', beats: [] });
  scenes.push({ id: 's_scr5', io: '内', place: '灯塔顶层', time: '晨', tag: '现在', beats: MORE.map((t, i) => beat('b_scr' + (501 + i), t)) });
  // 每个窗口开始前都放回这 14 条（上一个窗口里打的字、加的条不留）
  async function reset() {
    const cur = await svc.api('GET', `/api/projects/${pid}/scripts/e002`);
    await svc.api('PUT', `/api/projects/${pid}/scripts/e002`, { ...cur, scenes, suggestions: e2.suggestions, notes: e2.notes, rev: cur.rev, status: cur.status === 'final' ? 'edited' : cur.status });
  }
  const N = scenes.reduce((n, s) => n + s.beats.length, 0);
  const unwritten = episodes[3];
  const url = (eid) => svc.page + '#/p/' + encodeURIComponent(pid) + '/script/' + eid;
  async function open(eid) {
    // 已经在这一集：重新载入（只改 # 后面一样的网址，页面不会重开）
    if ((await ev('location.href').catch(() => '')) === url(eid)) { await h.cdp.send('Page.reload', {}); await h.sleep(300); await waitFor(`document.readyState === 'complete'`, 10000); }
    else await h.goto(url(eid));
    if (!(await waitFor(`document.querySelector('.sc-head') && (document.querySelector('.sc-scroll[data-scr-on] .sc-beat') || document.querySelector('.sc-head .sc-title'))`, 15000))) throw new Error(eid + ' 没打开');
    await h.sleep(400);
    await still();
  }

  // 0. 演示书原样的第 2 集（8 条，第 3、4 条带着 AI 建议）
  {
    await h.viewport(1856, 992);
    await open('e002');
    await focusScroll();
    const texts = [];
    let L0 = await look();
    const first = L0;
    for (let i = 0; i < 8; i++) {
      if (!texts.includes(L0.pager && L0.pager.text)) texts.push(L0.pager && L0.pager.text);
      await PGDN(); const t = await still();
      const L1 = await look();
      if (t === L0.st) break;
      L0 = L1;
    }
    ok('1856×992 第 2 集原样：三屏「第 1–3 条」「第 4–6 条」「第 7–8 条」', J(texts) === J(['第 1–3 条 / 共 8 条', '第 4–6 条 / 共 8 条', '第 7–8 条 / 共 8 条']), texts);
    await CHOME(); await still();
    await PGDN(); await still();   // 第一屏比一整屏高：先在里面滚到底
    const peek = await ev(`(() => { const sc = document.querySelector('.sc-scroll'), r = sc.getBoundingClientRect(); const b = document.querySelectorAll('.sc-scenes .sc-beat')[3].getBoundingClientRect(); return { pager: document.querySelector('.scr-pager__txt').textContent, nextTop: Math.round(b.top - r.bottom) }; })()`);
    ok('1856×992 第一屏滚到底：还在第 1–3 条，第 4 条一点都不露', peek.pager.startsWith('第 1–3 条') && peek.nextTop >= 0, peek);
    await CHOME(); await still();
    await clickSel('.sc-beat[data-bid="b_demo203"] [data-act=reject]');
    await h.sleep(600); const t0 = await still();
    const L2 = await look();
    ok('1856×992 第 3 条点「不改」收掉 AI 建议：还是「第 1–3 条」这一屏、没翻页', first.pager && L2.pager && L2.pager.text === first.pager.text && t0 === 0 && L2.full.includes(2), { was: brief(first), now: brief(L2) });
  }

  for (const [W, H] of SIZES) {
    const tag = W + '×' + H + ' ';
    await reset();
    await h.viewport(W, H);
    await open('e002');
    await focusScroll();

    // 1. 页头
    let L = await look();
    const head0 = L.head;
    ok(tag + '分屏开着、第一屏停在顶上', L.on && L.st === 0, brief(L));
    ok(tag + '页头里有集名、色带、接讲钩', await ev(`!!(document.querySelector('.sc-head .sc-title') && document.querySelector('.sc-head .sc-dur') && document.querySelector('.sc-head .sc-jjg')) && !document.querySelector('.sc-scroll .sc-title')`), head0);
    if (W === 1856) ok(tag + '页头不高于 200', head0.h <= 200, head0.h);

    // 2 + 3. PageDown 一站一站翻到底
    const stops = [];
    let moved = true, guard = 0, headSame = true, cardsOk = true, pagerOk = true;
    const bad = [];
    while (guard++ < 30) {
      L = await look();
      if (Math.abs(L.head.top - head0.top) > 0.5 || Math.abs(L.head.h - head0.h) > 0.5 || L.head.text !== head0.text) { headSame = false; bad.push({ head: L.head }); }
      const inner = stops.length > 0 && !!L.pager && stops[stops.length - 1].pager?.text === L.pager.text;
      if (!stopOk(L)) { cardsOk = false; bad.push(brief(L)); }
      if (!pagerMatches(L, inner)) { pagerOk = false; bad.push({ pager: L.pager, full: L.full, part: L.part }); }
      if (onlyTotal(L)) L.empty = await ev(`(() => { const x = [...document.querySelectorAll('.sc-scenes .sc-scene__empty')].find((y) => !y.hidden); if (!x) return null; const sc = document.querySelector('.sc-scroll').getBoundingClientRect(), d = document.querySelector('.sp-dock').getBoundingClientRect(), r = x.getBoundingClientRect(), hd = x.closest('.sc-scene').querySelector('.sc-scene__head').getBoundingClientRect();
        return { top: Math.round(r.top - sc.top), room: Math.round(d.top - r.bottom), head: Math.round(hd.top - sc.top) }; })()`);
      stops.push(L);
      await PGDN();
      const t = await still();
      if (t === L.st) { moved = false; break; }
    }
    const last = stops[stops.length - 1];
    ok(tag + `PageDown 翻了 ${stops.length} 站，到底再按不动`, !moved && stops.length >= 4, stops.map((s) => s.st).concat(['max ' + Math.round(last.max)]));
    ok(tag + '每一站：整张露出来的不超过 3 张、露着的都是这一屏的', cardsOk, bad.slice(0, 4));
    ok(tag + '每一站：页码和露出来的对得上（共 ' + N + ' 条）', pagerOk && last.total === N, bad.filter((b) => b.pager || b.full).slice(0, 4));
    ok(tag + '翻页时页头一个像素不动', headSame, head0);
    ok(tag + '到最后一屏：▼ 变灰、▲ 能点；最后一条整张露出来过', last.pager && last.pager.down && !last.pager.up && stops.some((s) => s.full.includes(N - 1)), last.pager);
    ok(tag + '相邻两站往下走（比一整屏高的那一屏里面一次挪一截）', stops.slice(1).every((s, i) => s.st - stops[i].st > 0), stops.map((s) => s.st));
    const es = stops.find((s) => s.empty !== undefined);
    ok(tag + '还没有条的空场有自己的一屏：场景头和「加一条」整个露着，页码只写「共 N 条」', !!es && !!es.empty && es.empty.head >= 0 && es.empty.top >= 0 && es.empty.room >= 0, es ? { pager: es.pager && es.pager.text, ...es.empty } : null);

    // 每一屏的开头（页码换了的那一站）、比一整屏高的那几屏（下一站页码没换）能滚到哪
    const starts = stops.filter((s, i) => i === 0 || s.pager?.text !== stops[i - 1].pager?.text).map((s) => s.st);
    const ranges = starts.map((s) => { const same = stops.filter((x) => x.pager?.text === stops.find((y) => y.st === s).pager?.text); return [s, Math.max(...same.map((x) => x.st))]; });
    const onStop = (t) => ranges.some(([a, b]) => t >= a - 1 && t <= b + 1);
    // 找两屏挨着、前一屏不比一整屏高的地方试滚轮、▲▼、吸
    const k0 = Math.max(0, ranges.findIndex(([a, b], i) => a === b && i + 1 < ranges.length));
    const [s0] = ranges[k0], [s1] = ranges[k0 + 1] || [s0];

    // PageUp 一站一站回来：每一屏的开头都停过
    const back = [];
    for (let i = 0; i < stops.length + 4; i++) { back.push((await look()).st); await PGUP(); await still(); }
    L = await look();
    ok(tag + 'PageUp 一屏一屏回到顶（每一屏的开头都停过），顶上再按不动；▲ 变灰', L.st === 0 && L.pager && L.pager.up && !L.pager.down && starts.every((t) => back.includes(t)), { back, starts });

    const goY = async (y) => { await ev(`(document.querySelector('.sc-scroll').scrollTop = ${y}, true)`); await h.sleep(150); return still(); };
    // 滚轮：一下一屏
    await goY(s0);
    await wheel(100); let t1 = await still();
    await wheel(-100); let t2 = await still();
    ok(tag + '滚轮一下一屏（往下一下、往上一下）', t1 === s1 && t2 === s0, { t1, t2, want: [s1, s0] });

    // 页码的 ▲▼
    await clickSel('.scr-pager__down'); t1 = await still();
    await clickSel('.scr-pager__up'); t2 = await still();
    ok(tag + '页码 ▼ / ▲ 各翻一屏', t1 === s1 && t2 === s0, { t1, t2, want: [s1, s0] });
    await focusScroll();
    await CEND(); t1 = await still();
    await CHOME(); t2 = await still();
    ok(tag + 'Ctrl+End 到最后一屏的底、Ctrl+Home 回第一屏', t1 === last.st && t2 === 0, { t1, t2, last: last.st });

    // 4. 停在两屏中间：自己靠过去
    t1 = await goY(s0 + 150);
    ok(tag + '停在两屏中间（往下多了 150）：靠回最近的那一屏', t1 === s0, { t1, want: s0 });
    t1 = await goY(s1 - 120);
    ok(tag + '停在两屏中间（差 120 到下一屏）：靠到下一屏', t1 === s1, { t1, want: s1 });
    await focusScroll();
    await rawKey('ArrowDown', 40); await h.sleep(150); t1 = await still();
    ok(tag + '方向键 ↓ 滚一小下：停下以后还在某一屏上（不留半张）', onStop(t1) && stopOk(await look()), { t1, ranges });

    // 页头经过上面这一通：还是一个像素不动
    L = await look();
    ok(tag + '滚轮、拖、方向键之后页头不动', Math.abs(L.head.top - head0.top) <= 0.5 && Math.abs(L.head.h - head0.h) <= 0.5, { now: L.head.h, was: head0.h });

    // 5a. 点色带的一段 → 那一条整张露出来
    await CHOME(); await still();
    const target = L.ids[N - 3];
    await clickSel(`.sc-head .sc-dur__seg[data-bid="${target}"]`);
    await h.sleep(200); await still();
    L = await look();
    ok(tag + '点色带倒数第三段：那一条整张露着、停在某一屏上', L.full.includes(N - 3) && onStop(L.st), brief(L));

    // 5b. 第一屏中间那一条里打字 + 回车：卡片不跳、光标一直看得见、字不丢
    await CHOME(); await still();
    const midId = L.ids[1];
    await clickSel(`.sc-beat[data-bid="${midId}"] .sc-beat__body`);
    if (!(await waitFor(`document.activeElement && document.activeElement.matches('textarea.sc-edit')`, 3000))) ok(tag + '点第二条进打字框', false);
    await rawKey('End', 35, 2);
    const top0 = await ev(`document.querySelector('.sc-beat[data-bid="${midId}"]').getBoundingClientRect().top`);
    const pager0 = await ev(`document.querySelector('.scr-pager__txt').textContent`);
    const typed = [];
    let caretSeen = true, focusKept = true, jumped = 0, pagerSame = true;
    for (let i = 1; i <= 14; i++) {
      await h.key('Enter');
      const s = '△ 打字第' + i + '行';
      typed.push(s);
      await h.typeText(s);
      await h.sleep(90);
      const v = await ev(`(() => { const a = document.activeElement, sc = document.querySelector('.sc-scroll'); if (!a || !a.matches('textarea.sc-edit')) return { focus: false };
        const r = a.getBoundingClientRect(), s = sc.getBoundingClientRect(), dock = document.querySelector('.sp-dock').getBoundingClientRect(), kit = document.querySelector('.sc-kit');
        const lim = Math.min(s.bottom, dock.top, kit && kit.getClientRects().length ? kit.getBoundingClientRect().top : 1e9);
        return { focus: true, bottom: r.bottom, lim, top: document.querySelector('.sc-beat[data-bid="${midId}"]').getBoundingClientRect().top }; })()`);
      if (!v.focus) { focusKept = false; break; }
      if (v.bottom > v.lim + 2) caretSeen = false;   // 光标在最后一行：打字框的底就是光标那一行
      jumped = Math.max(jumped, Math.abs(v.top - top0));
      if ((await ev(`document.querySelector('.scr-pager__txt').textContent`)) !== pager0) pagerSame = false;
    }
    ok(tag + '打字 + 回车：这一屏还是那几张（分组冻住，页码不变）', pagerSame, pager0);
    const val = await ev(`(document.activeElement && document.activeElement.value) || ''`);
    ok(tag + '打字 + 回车 14 行：光标一直在打字框里', focusKept);
    ok(tag + '打字 + 回车 14 行：光标那一行一直看得见（不钻到浮条底下）', caretSeen);
    ok(tag + '打字 + 回车：卡片没被挪到下一屏（顶上那条线只因为「看得见光标」往上让）', jumped < H, Math.round(jumped));
    await h.key('Escape'); await h.sleep(500);
    const saved = await ev(`document.querySelector('.sc-beat[data-bid="${midId}"]').innerText`);
    // 卡片上「△」画成了动作行的样子（不是字），只比后面的字；「第1行」不能被「第10行」顶替
    const has = (txt, i) => new RegExp('打字第' + i + '行(?!\d)').test(txt);
    const lost = typed.map((_, i) => i + 1).filter((i) => !has(val, i) || !has(saved, i));
    ok(tag + '打的 14 行一个字不丢（打字框里、退出以后卡片上）', !lost.length, { lost });
    await still();
    L = await look();
    ok(tag + '退出打字以后：还停在一屏上、没有露半张的', stopOk(L), brief(L));

    // 5c. 「加一条」：新的一条在眼前、光标在里面
    await focusScroll();
    await CEND(); await still();
    for (let i = 0; i < 4 && !(await ev(`(() => { const b = document.querySelector('.sc-add [data-act=add-beat-end]'); if (!b) return false; const r = b.getBoundingClientRect(), d = document.querySelector('.sp-dock').getBoundingClientRect(); return r.bottom <= d.top && r.top >= document.querySelector('.sc-scroll').getBoundingClientRect().top; })()`)); i++) { await PGDN(); await still(); }
    const before = (await look()).total;
    await clickSel('.sc-add [data-act=add-beat-end]');
    const gotNew = await waitFor(`document.querySelectorAll('.sc-scenes .sc-beat').length === ${before + 1} && document.activeElement && document.activeElement.matches('textarea.sc-edit')`, 3000);
    await h.typeText('△ 新加的这一条');
    await h.sleep(300); await still();
    const nv = await ev(`(() => { const a = document.activeElement; if (!a || !a.matches('textarea.sc-edit')) return null; const r = a.getBoundingClientRect(), s = document.querySelector('.sc-scroll').getBoundingClientRect(), d = document.querySelector('.sp-dock').getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, sTop: s.top, lim: Math.min(s.bottom, d.top), last: a.closest('.sc-beat') === [...document.querySelectorAll('.sc-scenes .sc-beat')].pop(), v: a.value }; })()`);
    ok(tag + '「加一条」：多了一条、光标在新的那一条里、它整个在眼前', gotNew && nv && nv.last && nv.top >= nv.sTop && nv.bottom <= nv.lim + 2 && nv.v.includes('新加的这一条'), nv);
    await h.key('Escape'); await h.sleep(600);

    // 6. 纯文本 ⇄ 分条
    await open('e002');
    await focusScroll();
    await PGDN(); await still(); await PGDN(); await still();
    const before6 = await look();
    await menuPick('纯文本');
    const inPlain = await waitFor(`document.querySelector('textarea.sc-text')`, 4000);
    L = await look();
    ok(tag + '纯文本：不分屏、页码不见、集名还在页头', inPlain && !L.on && !L.pager && (await ev(`!!document.querySelector('.sc-head .sc-title')`)), { on: L.on, pager: L.pager });
    await menuPick('分条');
    await waitFor(`document.querySelector('.sc-scroll[data-scr-on] .sc-beat')`, 4000);
    await h.sleep(200); t1 = await still();
    L = await look();
    // 同一屏：页码一样（切走前在比一屏还高的那一屏里面滚到半中间的话，回来停在这一屏的开头）
    ok(tag + '切回分条：回到切走前那一屏', !!L.pager && L.pager.text === before6.pager.text && stopOk(L), { was: brief(before6), now: brief(L), t1 });
    // 换一集回第一屏，再换回来也是第一屏
    await h.goto(url('e001')); await waitFor(`document.querySelector('.sc-scroll .sc-beat')`, 8000); await h.sleep(300);
    t1 = await still();
    await h.goto(url('e002')); await waitFor(`document.querySelector('.sc-scroll[data-scr-on] .sc-beat')`, 8000); await h.sleep(300);
    t2 = await still();
    ok(tag + '换一集回第一屏（第 1 集、再回第 2 集都停在顶上）', t1 === 0 && t2 === 0, { t1, t2 });

    // 8. 右边抽屉开着：页码和浮条不叠，卡片还是一站最多三张
    await menuPick('检查这一集');
    await h.sleep(800);
    await focusScroll(); await PGDN(); await still();
    L = await look();
    ok(tag + '右边抽屉开着：页码和浮条不叠、这一站照样不露半张', !L.overlap && stopOk(L), { overlap: L.overlap, up: L.pager && L.pager.up2, ...brief(L) });
    await h.key('Escape'); await h.sleep(300);

    // 7. 还没写
    await open(unwritten);
    L = await ev(`(() => { const sc = document.querySelector('.sc-scroll'), p = document.querySelector('.scr-pager');
      return { on: sc.hasAttribute('data-scr-on'), pager: !!(p && !p.hidden), title: !!document.querySelector('.sc-head .sc-title'), titleInScroll: !!sc.querySelector('.sc-title'), jjg: !!sc.querySelector('.sc-jjg'), headH: document.querySelector('.sc-head').getBoundingClientRect().height }; })()`);
    ok(tag + '还没写：集名在页头、接讲钩在下面、不分屏、没有页码', L.title && !L.titleInScroll && L.jjg && !L.on && !L.pager, L);
  }

  // 7. AI 正在写（假通道）：集名在页头，下面是正在写的字，不分屏
  const writeEp = episodes[2];
  const job = await svc.api('POST', `/api/projects/${pid}/jobs`, { type: 'write', params: { episodeIds: [writeEp] }, 渠道: 'mock' });
  await h.viewport(SIZES[0][0], SIZES[0][1]);
  await open(writeEp);
  const wOk = await waitFor(`document.querySelector('.sc-streamcard')`, 8000);
  const W1 = await ev(`(() => { const sc = document.querySelector('.sc-scroll'), p = document.querySelector('.scr-pager');
    return { on: sc.hasAttribute('data-scr-on'), pager: !!(p && !p.hidden), title: !!document.querySelector('.sc-head .sc-title'), titleInScroll: !!sc.querySelector('.sc-title'), stream: !!sc.querySelector('.sc-streamcard') }; })()`);
  ok('AI 正在写：集名在页头、写出来的字在下面、不分屏、没有页码', wOk && W1.title && !W1.titleInScroll && W1.stream && !W1.on && !W1.pager, W1);
  try { await svc.api('POST', `/api/jobs/${(job && (job.id || job.job?.id)) || ''}/cancel`); } catch { /* 已经写完了 */ }

  await planChecks();

  ok('这一组里页面没报错', h.cdp.pageErrors.length === E0.p, h.cdp.pageErrors.slice(E0.p, E0.p + 3));
  return checks;

  // ---------- 9. 分集大纲 ----------
  async function planChecks() {
    // 21 集：后面 17 集照前 4 集的样子（不带章，章节尺上只有前 4 集）
    const plan = await svc.api('GET', `/api/projects/${pid}/plan`);
    const base = plan.episodes;
    const more = Array.from({ length: 17 }, (_, k) => { const s = base[k % base.length]; return { ...JSON.parse(J(s)), id: 'e' + String(101 + k), title: s.title + '（续 ' + (k + 1) + '）', chapters: [], locked: false }; });
    const { prev: _p, ...rest } = plan;
    await svc.api('PUT', `/api/projects/${pid}/plan`, { ...rest, episodes: [...base, ...more], rev: plan.rev });
    const NE = base.length + more.length;
    const planUrl = svc.page + '#/p/' + encodeURIComponent(pid) + '/plan';
    const pl = () => ev(`(() => {
      const sc = document.querySelector('.plan-scroll'), r = sc.getBoundingClientRect(), pager = document.querySelector('.plan-center .scr-pager');
      const top = r.top + 16, limit = r.bottom - 68, band = limit - top;
      const eps = [...sc.querySelectorAll('.plan-list > .ep[data-id]')];
      const full = [], part = [];
      eps.forEach((b, i) => { const x = b.getBoundingClientRect(); if (x.top >= top - 1 && x.bottom <= limit + 1) full.push(i); else if (x.top < r.bottom - 2 && x.bottom > r.top + 2) part.push({ i, h: Math.round(x.height), tall: x.height > band - 2 }); });
      const cut = [...sc.querySelectorAll('.plan-list > .ep-link')].filter((l) => { const x = l.getBoundingClientRect(); return x.bottom > r.top + 1 && x.top < r.bottom - 1 && (x.top < r.top - 1 || x.bottom > r.bottom + 1); }).length;
      const hd = document.querySelector('.plan-center > .col__head').getBoundingClientRect(), tp = document.querySelector('.plan-top').getBoundingClientRect();
      const pr = pager && !pager.hidden ? pager.getBoundingClientRect() : null;
      const under = pr ? eps.filter((b) => { const x = b.getBoundingClientRect(); return x.left < pr.right && x.right > pr.left && x.top < pr.bottom && x.bottom > pr.top; }).length : 0;
      return { st: Math.round(sc.scrollTop), on: sc.hasAttribute('data-scr-on'), full, part, cut, total: eps.length, ids: eps.map((b) => b.dataset.id),
        head: Math.round(hd.top * 10) / 10 + ',' + Math.round(hd.height * 10) / 10 + ',' + Math.round(tp.top * 10) / 10 + ',' + Math.round(tp.height * 10) / 10,
        pager: pager && !pager.hidden ? { text: pager.querySelector('.scr-pager__txt').textContent, up: pager.querySelector('.scr-pager__up').disabled, down: pager.querySelector('.scr-pager__down').disabled } : null, under };
    })()`);
    const stillP = async (ms = 2500) => { let last = null, same = 0; for (const end = Date.now() + ms; Date.now() < end; await h.sleep(70)) { const t = await ev(`document.querySelector('.plan-scroll').scrollTop`); if (t === last) { if (++same >= 4) return t; } else { same = 0; last = t; } } return last; };
    for (const [W, H] of SIZES) {
      const tag = W + '×' + H + ' 分集大纲 ';
      await h.viewport(W, H);
      if ((await ev('location.href').catch(() => '')) === planUrl) { await h.cdp.send('Page.reload', {}); await h.sleep(300); await waitFor(`document.readyState === 'complete'`, 10000); }
      else await h.goto(planUrl);
      if (!(await waitFor(`document.querySelector('.plan-scroll[data-scr-on] .ep[data-id]') && document.querySelectorAll('.plan-list > .ep[data-id]').length === ${NE}`, 15000))) { ok(tag + '打开', false); continue; }
      await h.sleep(500); await stillP();
      await ev(`(document.activeElement && document.activeElement.blur && document.activeElement.blur(), document.querySelector('.plan-scroll').focus({ preventScroll: true }), true)`);
      let L = await pl();
      const head0 = L.head;
      const stops = []; const bad = []; let headSame = true; let guard = 0;
      while (guard++ < 30) {
        L = await pl();
        if (L.head !== head0) headSame = false;
        const inner = stops.length > 0 && !!L.pager && stops[stops.length - 1].pager?.text === L.pager.text;
        if (!stopOk(L, '集') || !pagerMatches(L, inner, '集') || L.cut) bad.push({ st: L.st, full: L.full, part: L.part, cut: L.cut, pager: L.pager && L.pager.text });
        stops.push(L);
        await PGDN();
        const t = await stillP();
        if (t === L.st) break;
      }
      const last = stops[stops.length - 1];
      ok(tag + `PageDown 一屏一屏翻到底（${stops.length} 站）、到底 ▼ 变灰`, stops.length >= 7 && last.pager && last.pager.down && stops.some((s) => s.full.includes(NE - 1)), stops.map((s) => s.pager && s.pager.text));
      ok(tag + '每一站：整张露出来的分集卡不超过 3 张、露着的都是这一屏的、钩子线不被切半截、页码对得上（共 ' + NE + ' 集）', !bad.length && last.total === NE, bad.slice(0, 4));
      ok(tag + '翻页时标题行、任务条一个像素不动', headSame, head0);
      ok(tag + '页码不压在卡片上', stops.every((s) => !s.under), stops.map((s) => s.under));
      // 章节尺：点第 2 集那一段 → 第 2 集整张露着
      const seg = await ev(`(() => { const b = document.querySelector('.ruler__seg[data-ep="${L.ids[1]}"]'); return !!b; })()`);
      if (seg) {
        await clickSel(`.ruler__seg[data-ep="${L.ids[1]}"]`);
        await h.sleep(300); await stillP();
        L = await pl();
        ok(tag + '点章节尺上第 2 集 → 翻回去、第 2 集整张露着', L.full.includes(1) && stopOk(L, '集'), { full: L.full, pager: L.pager && L.pager.text });
      } else ok(tag + '章节尺上有第 2 集那一段', false);
      // 跳到第 N 集（20 集以上才有）
      const jump = await ev(`!!document.querySelector('.plan-center .col__head input[type=number]')`);
      if (jump) {
        await clickSel('.plan-center .col__head input[type=number]');
        await h.typeText(String(NE - 2));
        await h.key('Enter');
        await h.sleep(300); await stillP();
        L = await pl();
        ok(tag + '「跳到第 ' + (NE - 2) + ' 集」→ 那一集整张露着', L.full.includes(NE - 3) && stopOk(L, '集'), { full: L.full, pager: L.pager && L.pager.text });
      } else ok(tag + '20 集以上有「跳到第 N 集」', false);
      // 在一张卡片的集名里打字：卡片不挪、页码不变
      await ev(`(document.activeElement && document.activeElement.blur && document.activeElement.blur(), true)`);
      const vis = L.full[0];
      const before = await ev(`(() => { const c = document.querySelectorAll('.plan-list > .ep[data-id]')[${vis}]; return { top: Math.round(c.getBoundingClientRect().top), pager: document.querySelector('.plan-center .scr-pager__txt').textContent }; })()`);
      await clickSel(`.plan-list > .ep[data-id="${L.ids[vis]}"] .ep__title`);
      await rawKey('End', 35);
      await h.typeText('改');
      await h.sleep(500);
      const after = await ev(`(() => { const c = document.querySelectorAll('.plan-list > .ep[data-id]')[${vis}]; return { top: Math.round(c.getBoundingClientRect().top), pager: document.querySelector('.plan-center .scr-pager__txt').textContent, focus: document.activeElement && document.activeElement.classList.contains('ep__title') }; })()`);
      ok(tag + '在卡片的集名里打字：卡片不挪、页码不变、光标还在', after.top === before.top && after.pager === before.pager && after.focus, { before, after });
      await h.key('Backspace'); await h.key('Escape'); await h.sleep(300);
      // 右栏开着：页码不压卡片
      await clickSel('.plan-center .col__head [aria-label="再分一批：调参数"]');
      await h.sleep(700);
      await ev(`(document.activeElement && document.activeElement.blur && document.activeElement.blur(), document.querySelector('.plan-scroll').focus({ preventScroll: true }), true)`);
      await PGDN(); await stillP();
      L = await pl();
      ok(tag + '右栏开着：一屏照样最多 3 张、页码不压卡片', stopOk(L, '集') && !L.under && !document_hidden(L), { full: L.full, part: L.part, under: L.under, pager: L.pager && L.pager.text });
      await clickSel('.plan-center .col__head [aria-label="再分一批：调参数"]');
      await h.sleep(300);
    }
  }
  function document_hidden(L) { return !L.on; }
}

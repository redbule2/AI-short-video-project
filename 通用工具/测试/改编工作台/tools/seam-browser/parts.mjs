// 三个共用零件（规格 12.1）的验收：键盘、连点两次、估算接口挂掉、200 集的写剧本框、默认皮肤 / 墨夜 / 1040 宽截图。
// 由 run.mjs --suite=parts 跑；截图要给 --shots=K3-shots（放系统临时目录 gzt-tests 下）。
// 换皮肤：照桌面软件壳子的做法往 <html data-skin> 上写「墨夜」（桌面版/preload.js）；真的从软件设置里换，离了桌面软件试不了。

// ---------- 页面里用的小工具 ----------
async function pSetup(S) {
  // 估算接口（经本机服务是 /api/adapt/estimate）：normal | fail（回 500）| hang（一直不回）
  if (!window.__origFetch) window.__origFetch = window.fetch;
  S.estimateMode = 'normal';
  window.fetch = (u, i) => {
    if (String(u).includes('/api/adapt/estimate')) {
      if (S.estimateMode === 'fail') return Promise.resolve(new Response('{"error":{"code":"boom","message":"估算坏了"}}', { status: 500, headers: { 'content-type': 'application/json' } }));
      if (S.estimateMode === 'hang') return new Promise(() => {});
    }
    return window.__origFetch(u, i);
  };
  S.dialogs = await import(S.at('js/views/parts/ai-dialogs.js'));
  S.drawerMod = await import(S.at('js/views/parts/source-drawer.js'));
  S.jobbarMod = await import(S.at('js/views/parts/jobbar.js'));
  S.store = (await import(S.at('js/core/store.js'))).store;
  S.ctx = () => ({ pid: S.pid, params: {}, navigate: (x) => { S.navigated = x; }, api: S.api, bus: S.bus, store: S.store, settings: {} });
  S.skin = (name) => { if (name) document.documentElement.dataset.skin = name; else delete document.documentElement.dataset.skin; };
  S.jobCount = async (type) => (await S.get('/jobs')).jobs.filter((j) => j.type === type).length;
  S.cancelActive = async () => {
    for (const j of (await S.get('/jobs')).jobs) if (['queued', 'running', 'paused'].includes(j.state)) await S.api.post(`/api/jobs/${j.id}/cancel`, {}, { quiet: true }).catch(() => {});
  };
  S.okBtn = () => [...document.querySelectorAll('.dlg .acts .zhu')].pop();
  S.waitOk = async () => {
    for (let i = 0; i < 200; i++) {
      const b = S.okBtn();
      if (b && !b.disabled) {
        // 两个弹窗都在启用按钮后用 requestAnimationFrame 放焦点。等同一帧里的回调跑完再读。
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (b.isConnected && !b.disabled) return true;
      }
      await S.sleep(20);
    }
    return false;
  };
  return true;
}

async function pOpenRead(S, { mode = 'normal' } = {}) {
  S.estimateMode = mode;
  const t0 = performance.now();
  S.dlg = { result: undefined };
  S.dlg.p = S.dialogs.openReadDialog(S.ctx()).then((j) => { S.dlg.result = j; return j; });
  const ok = await S.waitOk();
  return { ok, ms: Math.round(performance.now() - t0), focus: document.activeElement && document.activeElement.textContent, text: document.querySelector('.dlg')?.innerText || '' };
}

async function pDialogState(S) {
  const m = document.querySelector('.dlg');
  const a = document.activeElement;
  return { open: !!m, inside: !!(m && m.contains(a)), focus: a && (a.textContent || a.getAttribute('aria-label') || a.tagName), result: S.dlg && S.dlg.result === undefined ? 'pending' : S.dlg && S.dlg.result };
}

// ---------- 通读框 ----------
async function readDialog(h) {
  const out = [];
  const ck = (name, ok, detail) => out.push(detail === undefined ? { name, ok: !!ok } : { name, ok: !!ok, detail });
  await h.page(pSetup);
  // 正常打开（演示数据读过 12/17 章 → 读过一部分）
  let r = await h.page(pOpenRead, { mode: 'normal' });
  await h.sleep(600);
  r = { ...r, text: await h.evalJS(`document.querySelector('.dlg')?.innerText || ''`) };
  ck('通读框：读过一部分时默认「接着读完剩下的 N 章」', /接着读完剩下的 5 章/.test(r.text) && /推荐/.test(r.text), r.text.slice(0, 120));
  ck('通读框：写明小说内容交给谁', r.text.includes('小说内容会交给你在「AI 用」里选的那个 AI'));
  ck('通读框：有「大约 / 几秒钟」的估算', /几秒钟|大约/.test(r.text));
  ck('通读框：打开时焦点在「开始」', r.focus === '开始', r.focus);
  ck('通读框：弹窗稳定后焦点仍在「开始」', await h.page(S => document.activeElement === S.okBtn()));
  await h.shot('final-K3-read-light');
  await h.page((S) => S.skin('墨夜'));
  await h.shot('final-K3-read-moye');
  await h.page((S) => S.skin(''));
  for (let i = 0; i < 6; i++) await h.key('Tab');
  let st = await h.page(pDialogState);
  ck('通读框：Tab 走一圈焦点不出框', st.open && st.inside, st.focus);
  await h.key('Tab', { shift: true });
  st = await h.page(pDialogState);
  ck('通读框：Shift+Tab 也不出框', st.inside, st.focus);
  await h.key('Escape');
  await h.sleep(150);
  st = await h.page(pDialogState);
  ck('通读框：Esc 关掉，返回 null', !st.open && st.result === null, st);

  // 回车两下（焦点在「开始」）→ 只发一个任务
  let before = await h.page((S) => S.jobCount('read'));
  await h.page(pOpenRead, { mode: 'normal' });
  await h.page(async (S) => { S.okBtn().focus(); });
  await h.key('Enter');
  await h.key('Enter');
  await h.sleep(800);
  let after = await h.page((S) => S.jobCount('read'));
  ck('通读框：回车连按两下只发一个任务', after - before === 1, `${before}→${after}`);
  await h.page((S) => S.cancelActive());
  // 代码里连点两次（不经过鼠标，pointer-events 拦不住）
  before = after;
  await h.page(pOpenRead, { mode: 'normal' });
  await h.page(async (S) => { const b = S.okBtn(); b.click(); b.click(); await S.sleep(800); });
  after = await h.page((S) => S.jobCount('read'));
  ck('通读框：「开始」连点两次只发一个任务', after - before === 1, `${before}→${after}`);
  await h.page((S) => S.cancelActive());
  await h.page((S) => document.querySelector('.dlg') && S.okBtn() && document.querySelector('.dlg .acts .btn:not(.zhu)').click());

  // 估算接口挂掉：回 500 / 一直不回 → 不挡「开始」，只是不写分钟数，不报错
  r = await h.page(pOpenRead, { mode: 'fail' });
  await h.sleep(500);
  let text = await h.evalJS(`document.querySelector('.dlg')?.innerText || ''`);
  ck('通读框：估算回 500 → 「开始」照样能点、不写分钟、不弹错', r.ok && r.ms < 1500 && !/分钟|几秒钟/.test(text) && !document_has_error(text), { ms: r.ms });
  await h.shot('final-K3-read-estimate-fail');
  await h.key('Escape');
  r = await h.page(pOpenRead, { mode: 'hang' });
  ck('通读框：估算一直不回 → 「开始」马上能点', r.ok && r.ms < 1500, { ms: r.ms });
  await h.sleep(4500);
  text = await h.evalJS(`document.querySelector('.dlg')?.innerText || ''`);
  ck('通读框：估算一直不回 → 4 秒后也不写分钟', !/分钟|几秒钟/.test(text));
  await h.key('Escape');
  await h.page((S) => { S.estimateMode = 'normal'; });
  // 1040 宽
  await h.viewport(1040, 800);
  await h.page(pOpenRead, { mode: 'normal' });
  await h.sleep(500);
  await h.shot('final-K3-read-1040');
  await h.key('Escape');
  await h.viewport();
  return out;
}
function document_has_error(text) { return /坏了|出错|没拉出来/.test(text); }

// ---------- 写剧本框：200 集 ----------
async function pMake200(S) {
  const imp = await S.api.post('/api/projects/sample', {}, { quiet: true });
  await S.connect(imp.project.id);
  const ch = (await S.get('/chapters')).chapters.filter((c) => !c.hidden);
  const p0 = await S.get('/plan');
  const eps = Array.from({ length: 200 }, (_, i) => ({
    id: 'e' + String(i + 1).padStart(3, '0'), no: i + 1, title: i % 7 === 3 ? '一个很长很长很长很长很长很长很长很长的标题，看看会不会把状态挤掉' : '第 ' + (i + 1) + ' 集的标题',
    chapters: [ch[i % ch.length].id], pickup: '', core: '讲', hook: '钩', hookType: '悬念', people: [], places: [], notes: [], targetSec: 120, locked: false,
  }));
  await S.api.put(S.P('/plan'), { ...p0, episodes: eps, nextId: 201 }, { quiet: true });
  const mk = (eid, status) => ({ episodeId: eid, status, title: 't', pickup: '', core: '', hook: '', scenes: [{ id: 's_1', io: '内', place: '铺子', time: '夜', tag: '', beats: [{ id: 'b_1', text: '△ 门开了。', sec: null, src: null, fidelity: 'orig', origin: 'ai', locked: false }] }], suggestions: [], notes: [] });
  const s1 = await S.api.put(S.P('/scripts/e001'), mk('e001', 'edited'), { quiet: true });
  await S.api.put(S.P('/scripts/e001'), { ...s1, status: 'final' }, { quiet: true });
  await S.api.put(S.P('/scripts/e002'), mk('e002', 'draft'), { quiet: true });
  return S.pid;
}
async function pOpenWrite(S, { mode = 'normal' } = {}) {
  S.estimateMode = mode;
  S.before = [];
  const t0 = performance.now();
  S.dlg = { result: undefined };
  S.dlg.p = S.dialogs.openWriteDialog(S.ctx(), { beforeStart: async (ids) => { S.before.push({ ids, at: performance.now() }); await S.sleep(300); } }).then((j) => { S.dlg.result = j; return j; });
  const ok = await S.waitOk();
  const boxes = [...document.querySelectorAll('.dlg input[type=checkbox]')];
  return { ok, ms: Math.round(performance.now() - t0), rows: boxes.length, checked: boxes.filter((b) => b.checked).map((b) => b.getAttribute('aria-label')), disabled: boxes.filter((b) => b.disabled).length, focus: document.activeElement && document.activeElement.getAttribute('aria-label') };
}
async function pWriteState(S) {
  const boxes = [...document.querySelectorAll('.dlg input[type=checkbox]')];
  const list = boxes[0] && boxes[0].closest('[role=group]');
  return { checked: boxes.filter((b) => b.checked).length, ok: S.okBtn() && S.okBtn().textContent, okDisabled: S.okBtn() && S.okBtn().disabled, scrolls: list ? list.scrollHeight > list.clientHeight + 10 : false, est: [...document.querySelectorAll('.dlg .row')].find((r) => r.querySelector(':scope > .grow'))?.lastElementChild?.textContent || '' };
}
async function writeDialog(h) {
  const out = [];
  const ck = (name, ok, detail) => out.push(detail === undefined ? { name, ok: !!ok } : { name, ok: !!ok, detail });
  await h.page(pSetup);
  await h.page(pMake200);
  let r = await h.page(pOpenWrite, { mode: 'normal' });
  ck('写剧本框：200 集 1.5 秒内能点', r.ok && r.rows === 200 && r.ms < 1500, { rows: r.rows, ms: r.ms });
  ck('写剧本框：写过几集时默认勾第一个没写的（第 3 集）', r.checked.length === 1 && r.checked[0] === '第 3 集', r.checked);
  ck('写剧本框：定稿的勾不了', r.disabled === 1);
  ck('写剧本框：打开时焦点在勾上的那一集', r.focus === '第 3 集', r.focus);
  await h.sleep(500);
  ck('写剧本框：弹窗稳定后焦点仍在勾选的第 3 集', await h.page(() => document.activeElement === document.querySelector('.dlg input[type=checkbox]:checked')));
  let st = await h.page(pWriteState);
  ck('写剧本框：列表能滚、估算写出来了', st.scrolls && /几秒钟|大约/.test(st.est), st);
  await h.shot('final-K3-write200-light');
  await h.page((S) => S.skin('墨夜'));
  await h.shot('final-K3-write200-moye');
  await h.page((S) => S.skin(''));
  await h.page(async (S) => [...document.querySelectorAll('.dlg .btn')].find((b) => b.textContent === '全选没写的').click());
  st = await h.page(pWriteState);
  ck('写剧本框：「全选没写的」= 198 集', st.checked === 198 && st.ok === '写 198 集', st);
  await h.page(async (S) => [...document.querySelectorAll('.dlg .btn')].find((b) => b.textContent === '全不选').click());
  st = await h.page(pWriteState);
  ck('写剧本框：「全不选」后按钮不能点', st.checked === 0 && st.okDisabled && st.ok === '先勾要写的集', st);
  await h.page(async (S) => { const n = document.querySelector('.dlg input[type=number]'); n.value = '7'; [...document.querySelectorAll('.dlg .btn')].find((b) => b.textContent === '只选前').click(); });
  st = await h.page(pWriteState);
  ck('写剧本框：「只选前 7 集」= 6 集（第 1 集定稿跳过）', st.checked === 6, st);
  // 空格勾选（键盘）
  await h.page(async (S) => document.querySelector('.dlg input[type=checkbox][aria-label="第 9 集"]').focus());
  await h.key(' ');
  st = await h.page(pWriteState);
  ck('写剧本框：空格能勾', st.checked === 7, st);
  // 要求框里回车两下 → 只发一个任务，并且先等 beforeStart
  const before = await h.page((S) => S.jobCount('write'));
  await h.page(async (S) => document.querySelector('.dlg input.input[type=text]').focus());
  await h.typeText('节奏快一点');
  await h.key('Enter');
  await h.key('Enter');
  await h.sleep(900);
  const after = await h.page((S) => S.jobCount('write'));
  const bs = await h.page(async (S) => ({ calls: S.before.length, ids: S.before[0] && S.before[0].ids.length, result: S.dlg.result && S.dlg.result.params }));
  ck('写剧本框：回车连按两下只发一个任务', after - before === 1, `${before}→${after}`);
  ck('写剧本框：beforeStart 只等了一次、拿到要写的 7 集', bs.calls === 1 && bs.ids === 7, bs);
  ck('写剧本框：发出去的参数 = { episodeIds, instruction }', bs.result && bs.result.episodeIds.length === 7 && bs.result.instruction === '节奏快一点', bs.result);
  await h.page((S) => S.cancelActive());
  // 连点两次
  await h.page(pOpenWrite, { mode: 'normal' });
  const b2 = await h.page((S) => S.jobCount('write'));
  await h.page(async (S) => { const b = S.okBtn(); b.click(); b.click(); await S.sleep(900); });
  const a2 = await h.page((S) => S.jobCount('write'));
  ck('写剧本框：「写 N 集」连点两次只发一个任务', a2 - b2 === 1, `${b2}→${a2}`);
  await h.page((S) => S.cancelActive());
  // 估算挂掉
  r = await h.page(pOpenWrite, { mode: 'fail' });
  await h.sleep(600);
  st = await h.page(pWriteState);
  ck('写剧本框：估算回 500 → 能点、不写分钟', r.ok && !st.est, st);
  await h.key('Escape');
  await h.sleep(100);
  ck('写剧本框：Esc 关掉', !(await h.evalJS('!!document.querySelector(".dlg")')));
  await h.viewport(1040, 800);
  await h.page(pOpenWrite, { mode: 'normal' });
  await h.sleep(400);
  await h.shot('final-K3-write200-1040');
  await h.key('Escape');
  await h.viewport();
  await h.page(async (S, pid) => S.connect(pid), h.pid);
  return out;
}

// ---------- 要求框 ----------
async function pOpenAsk(S, { allowEmpty = true } = {}) {
  S.dlg = { result: undefined };
  S.dlg.p = S.dialogs.askInstruction(S.ctx(), { title: '让 AI 改这一条', label: '想怎么改', presets: ['更口语', '更短', '更有冲突'], placeholder: '比如：台词更狠一点', allowEmpty }).then((v) => { S.dlg.result = v; return v; });
  await S.sleep(200);
  const ta = document.querySelector('.dlg textarea');
  return { focus: document.activeElement === ta, ok: S.okBtn() && !S.okBtn().disabled };
}
async function askDialog(h) {
  const out = [];
  const ck = (name, ok, detail) => out.push(detail === undefined ? { name, ok: !!ok } : { name, ok: !!ok, detail });
  await h.page(pSetup);
  let r = await h.page(pOpenAsk, {});
  ck('要求框：打开时焦点在输入框', r.focus);
  await h.click('.dlg .ai-presets .g-chip', 1);
  await h.typeText('，别超过一行');
  let v = await h.evalJS(`[document.querySelector('.dlg textarea').value, document.activeElement === document.querySelector('.dlg textarea')]`);
  ck('要求框：点预设小标签填进去、光标还在输入框', v[0] === '更短，别超过一行' && v[1], v);
  await h.shot('final-K3-ask-light');
  await h.page((S) => S.skin('墨夜'));
  await h.shot('final-K3-ask-moye');
  await h.page((S) => S.skin(''));
  await h.key('Enter', { ctrl: true });
  await h.sleep(150);
  let st = await h.page(pDialogState);
  ck('要求框：Ctrl+Enter 确认', !st.open && st.result === '更短，别超过一行', st);
  await h.page(pOpenAsk, {});
  await h.key('Escape');
  await h.sleep(150);
  st = await h.page(pDialogState);
  ck('要求框：Esc 取消 → null', !st.open && st.result === null, st);
  r = await h.page(pOpenAsk, { allowEmpty: false });
  await h.key('Enter', { ctrl: true });
  await h.sleep(150);
  st = await h.page(pDialogState);
  ck('要求框：不许空时空着按 Ctrl+Enter 不关', !r.ok && st.open, st);
  await h.key('Enter');
  st = await h.page(pDialogState);
  ck('要求框：普通回车是换行，不确认', st.open);
  await h.viewport(1040, 800);
  await h.shot('final-K3-ask-1040');
  await h.key('Escape');
  await h.viewport();
  return out;
}

// ---------- 原著抽屉 ----------
async function pDrawer(S, { cid, quote, title }) {
  S.drawerMod.openSourceDrawer(S.ctx(), { chapterId: cid, quote, title });
  for (let i = 0; i < 100; i++) { if (document.querySelector('.drawer .reader')) break; await S.sleep(30); }
  await S.sleep(300);
  const hl = document.querySelector('.drawer .hl');
  const r = hl && hl.getBoundingClientRect();
  return { drawers: document.querySelectorAll('.drawer').length, hl: hl && hl.textContent, inView: !!r && r.top >= 0 && r.bottom <= innerHeight, note: document.querySelector('.drawer .note')?.textContent || '', title: document.querySelector('.drawer .drawer__head h3')?.textContent };
}
async function drawerPart(h) {
  const out = [];
  const ck = (name, ok, detail) => out.push(detail === undefined ? { name, ok: !!ok } : { name, ok: !!ok, detail });
  await h.page(pSetup);
  const info = await h.page(async (S) => {
    const ch = (await S.get('/chapters')).chapters.filter((c) => !c.hidden && c.kind === '正文');
    const t = (await S.get('/chapters/' + ch[3].id)).text;
    const paras = t.split('\n').map((x) => x.trim()).filter((x) => x.length > 30);
    const p = paras[Math.floor(paras.length * 0.8)];
    return { a: ch[3].id, b: ch[5].id, quote: p.slice(4, 24), loose: p.slice(4, 24).replace(/[，。]/g, ' ') };
  });
  let r = await h.page(pDrawer, { cid: info.a, quote: info.quote });
  ck('抽屉：逐字找到引文、包 .hl、滚到眼前', r.hl === info.quote && r.inView, r);
  ck('抽屉：标题是「第 N 章 · 章名」', /^第 \d+ 章 · /.test(r.title || ''), r.title);
  await h.shot('final-K3-drawer-light');
  r = await h.page(pDrawer, { cid: info.a, quote: info.loose });
  ck('抽屉：空白标点不一样也能找到', !!r.hl && r.drawers === 1, r);
  r = await h.page(pDrawer, { cid: info.b, quote: '这一句原文里根本没有出现过的话' });
  ck('抽屉：再开一次只换内容，不叠两层', r.drawers === 1, r.drawers);
  ck('抽屉：对不上的引文给一句话、不报错', !r.hl && /没对上/.test(r.note), r.note);
  await h.page((S) => S.skin('墨夜'));
  await h.page(pDrawer, { cid: info.a, quote: info.quote });
  await h.shot('final-K3-drawer-moye');
  await h.page((S) => S.skin(''));
  await h.key('Escape');
  await h.sleep(200);
  ck('抽屉：Esc 关掉', !(await h.evalJS('!!document.querySelector(".drawer")')));
  await h.viewport(1040, 800);
  await h.page(pDrawer, { cid: info.a, quote: info.quote });
  await h.shot('final-K3-drawer-1040');
  await h.key('Escape');
  await h.viewport();
  return out;
}

// ---------- 任务条 ----------
async function pMountBar(S) {
  if (S.bar) S.bar.unmount();
  let host = document.getElementById('k3-bar');
  if (!host) { host = document.createElement('div'); host.id = 'k3-bar'; host.style.padding = '12px 24px'; document.querySelector('#view').prepend(host); }
  S.barDone = [];
  await S.store.load(S.pid, 'jobs', { force: true, quiet: true });
  S.bar = S.jobbarMod.mountJobBar(host, S.ctx(), { types: ['write', 'rewrite'], onDone: (j) => S.barDone.push(j.id) });
  return true;
}
async function pBarState(S) {
  const rb = document.querySelector('#k3-bar .runbar');
  return { text: rb ? rb.innerText.replace(/\s+/g, ' ') : '', cls: rb ? rb.className : '', toasts: document.querySelectorAll('#toasts .toast').length, toastText: [...document.querySelectorAll('#toasts .toast')].map((t) => t.innerText.replace(/\s+/g, ' ')) };
}
async function jobbarPart(h) {
  const out = [];
  const ck = (name, ok, detail) => out.push(detail === undefined ? { name, ok: !!ok } : { name, ok: !!ok, detail });
  await h.page(pSetup);
  await h.page(async (S, pid) => S.connect(pid), h.pid);
  await h.page(pMountBar);
  const j = await h.page(async (S) => S.startJob('write', { episodeIds: ['e003', 'e004'] }));
  await h.page(async (S) => S.startJob('write', { episodeIds: ['e004'] }));   // 同一个项目的 write 排队
  await h.sleep(900);
  let st = await h.page(pBarState);
  ck('任务条：在跑 → 标题、进度、暂停/取消', /写第 3–4 集剧本/.test(st.text) && /暂停/.test(st.text) && /取消/.test(st.text), st.text);
  ck('任务条：后面排着的写「后面还有 1 个」', /后面还有 1 个/.test(st.text), st.text);
  await h.shot('final-K3-jobbar-running');
  await h.page((S) => S.skin('墨夜'));
  await h.shot('final-K3-jobbar-running-moye');
  await h.page((S) => S.skin(''));
  await h.click('#k3-bar .runbar button');
  await h.sleep(600);
  st = await h.page(pBarState);
  ck('任务条：暂停后按钮变「继续」', /继续/.test(st.text) && /is-paused/.test(st.cls), st.text);
  await h.shot('final-K3-jobbar-paused');
  // 取消连点两次（键盘回车两下）
  await h.page(async (S) => [...document.querySelectorAll('#k3-bar button')].find((b) => b.textContent === '取消').focus());
  await h.key('Enter');
  await h.key('Enter');
  await h.sleep(700);
  st = await h.page(pBarState);
  ck('任务条：取消不弹框、给一条提示条（连按两下也只一条）', st.toastText.filter((t) => t.includes('已取消')).length === 1, st.toastText);
  await h.shot('final-K3-jobbar-cancel-toast');
  await h.page((S) => S.cancelActive());   // 排着的那个也取消，下面看出错的样子
  // 出错
  await h.page(async (S) => S.startJob('rewrite', { episodeId: 'e002', beatId: 'b_demo203', label: '更短', instruction: '出错' }));
  await h.sleep(3500);
  st = await h.page(pBarState);
  ck('任务条：出错 → 人话原因 + 再试一次 + 知道了', /is-error/.test(st.cls) && /AI 这次没答上来/.test(st.text) && /再试一次/.test(st.text) && /知道了/.test(st.text), st.text);
  await h.shot('final-K3-jobbar-error');
  await h.page((S) => S.skin('墨夜'));
  await h.shot('final-K3-jobbar-error-moye');
  await h.page((S) => S.skin(''));
  await h.viewport(1040, 800);
  await h.shot('final-K3-jobbar-error-1040');
  await h.viewport();
  await h.page(async (S) => [...document.querySelectorAll('#k3-bar button')].find((b) => b.textContent === '知道了').click());
  await h.sleep(200);
  st = await h.page(pBarState);
  ck('任务条：点「知道了」→ 清空', !st.text, st.text);
  const done = await h.page(async (S) => { await S.cancelActive(); S.bar.unmount(); document.getElementById('k3-bar')?.remove(); return S.barDone.length; });
  ck('（记录）onDone 次数', true, done);
  void j;
  return out;
}

// ---------- 提示条：鼠标停在上面不消失（K2 留的疑问） ----------
async function toastHover(h) {
  const out = [];
  const ck = (name, ok, detail) => out.push(detail === undefined ? { name, ok: !!ok } : { name, ok: !!ok, detail });
  await h.hover(null);
  await h.page(async () => { const { toast } = await import(window.__seam.at('js/core/ui.js')); window.__k3toast = toast('鼠标停在我上面，我就不走', { ms: 1200, action: { label: '撤销', fn: () => {} } }); window.__k3toast.el.id = 'k3-toast'; });
  await h.sleep(300);
  await h.hover('#k3-toast'); // 停在这一条上：前一出（任务条取消）留下的提示条可能还在最上面
  await h.sleep(2200);
  ck('提示条：鼠标停在上面时不消失', await h.evalJS('!!(window.__k3toast && window.__k3toast.el.isConnected)'));
  await h.hover(null);
  await h.sleep(1700);
  ck('提示条：鼠标移开后照常消失', await h.evalJS('!(window.__k3toast && window.__k3toast.el.isConnected)'));
  return out;
}

export const PARTS = [
  { name: 'read-dialog', title: '通读框', run: readDialog },
  { name: 'write-dialog', title: '写剧本框（200 集）', run: writeDialog },
  { name: 'ask', title: '要求框', run: askDialog },
  { name: 'drawer', title: '原著抽屉', run: drawerPart },
  { name: 'jobbar', title: '任务条', run: jobbarPart },
  { name: 'toast', title: '提示条悬停', run: toastHover },
];

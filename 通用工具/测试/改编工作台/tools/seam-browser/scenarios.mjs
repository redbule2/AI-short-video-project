// 接缝验收的几出戏（run.mjs 逐出跑）。page(fn, arg) 里的函数是在浏览器里跑的：只能用参数和 window 上的东西。
// 每出返回 [{ name, ok, detail? }]。

// ---------- 装到页面上的小工具（window.__seam） ----------
// 页面在 /通用工具/改编工作台/index.html：模块照页面自己的地址找（和 main.js 引的是同一份，bus 也是同一个）
export async function installSeam(pid) {
  const at = (p) => new URL(p, document.baseURI).href;
  const sd = await import(at('js/core/syncdoc.js'));
  const fmt = await import(at('js/core/scriptfmt.js'));
  const { api } = await import(at('js/core/api.js'));
  const { bus } = await import(at('js/core/events.js'));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const TERMINAL = ['done', 'error', 'canceled'];
  const S = { sd, fmt, api, bus, sleep, pid, events: [], jobs: new Map(), TERMINAL };
  bus.on('*', (type, data) => {
    if (type === 'ping') return;
    S.events.push({ at: performance.now(), type, data: data && typeof data === 'object' ? structuredClone(data) : data });
    if (type === 'job' && data && data.id) S.jobs.set(data.id, data);
  });
  S.connect = async (p) => {
    S.pid = p;
    bus.connect(p);
    for (let i = 0; i < 100 && !bus.connected; i++) await sleep(50);
  };
  await S.connect(pid);
  S.P = (p) => `/api/projects/${S.pid}${p}`;
  S.get = (p) => api.get(S.P(p), null, { quiet: true });
  S.beats = (doc) => ((doc && doc.scenes) || []).flatMap((s) => s.beats || []);
  S.sameBody = (a, b) => sd.deepEqual(sd.scriptBody(a), sd.scriptBody(b));
  S.checker = () => {
    const list = [];
    const ck = (name, ok, detail) => { list.push(detail === undefined ? { name, ok: !!ok } : { name, ok: !!ok, detail }); return !!ok; };
    return { list, ck };
  };

  // 视图的接法（规格 11.1）：load/save 接真接口，bus 的 changed 接到 sync.remote，断线重连后 remote({}) 拉一次
  S.makeSync = (kind, eid, { delay = 300 } = {}) => {
    const url = { script: () => S.P(`/scripts/${eid}`), plan: () => S.P('/plan'), bible: () => S.P('/bible') }[kind];
    const merge = { script: sd.mergeScript, plan: sd.mergePlan, bible: sd.mergeBible }[kind];
    const rec = { states: [], changes: [], loads: 0, saves: 0, c409: 0 };
    rec.sync = sd.createSyncDoc({
      load: async () => { rec.loads++; return api.get(url(), null, { quiet: true }); },
      save: async (doc) => {
        rec.saves++;
        if (rec.hold) await rec.hold;   // 模拟网慢：这一次存先卡住

        try { return await api.put(url(), doc, { quiet: true }); } catch (e) { if (e.status === 409) rec.c409++; throw e; }
      },
      merge,
      onState: (s) => rec.states.push(s),
      onChange: (d, { reason }) => rec.changes.push(reason),
      delay,
    });
    const offs = [
      bus.on('changed', (e) => { if (e && e.what === kind && (kind !== 'script' || e.id === eid)) rec.sync.remote(e); }),
      bus.on('reconnected', () => rec.sync.remote({})),
    ];
    rec.dispose = async () => { offs.forEach((f) => f()); await rec.sync.dispose(); };
    return rec;
  };

  S.startJob = (type, params) => api.post(S.P('/jobs'), { type, params, 渠道: 'mock' }, { quiet: true });   // 交给假通道（不带渠道时后台照「给我提示词」等人）
  // 等任务结束：先看 SSE 收到的；每秒问一次服务端兜底（SSE 断开的那一出要靠它）
  S.waitJob = async (id, timeout = 90000) => {
    const t0 = Date.now();
    let lastAsk = 0;
    for (;;) {
      const j = S.jobs.get(id);
      if (j && TERMINAL.includes(j.state)) return j;
      if (Date.now() - lastAsk > 1000) {
        lastAsk = Date.now();
        try {
          const x = (await S.get('/jobs')).jobs.find((y) => y.id === id);
          if (x && TERMINAL.includes(x.state) && !bus.connected) return x;
        } catch { /* 服务不在 */ }
      }
      if (Date.now() - t0 > timeout) throw new Error(`等任务超时 ${id} ${j && j.state}`);
      await sleep(40);
    }
  };
  // 等这份文档安静下来：没有没存的、一段时间里没有新的拉和存
  S.settle = async (rec, quiet = 700) => {
    const t0 = Date.now();
    let sig = null;
    for (;;) {
      await rec.sync.flush();
      const now = `${rec.loads}/${rec.saves}/${rec.changes.length}`;
      if (now === sig && !rec.sync.dirty) return;
      sig = now;
      await sleep(quiet);
      if (Date.now() - t0 > 20000) return;
    }
  };
  // 一边打字（每 gap 毫秒改一次）一边等任务做完；返回最后打的字
  S.typeWhile = async (id, edit, { gap = 150, tail = 0 } = {}) => {
    let k = 0;
    while (!(S.jobs.get(id) && TERMINAL.includes(S.jobs.get(id).state))) {
      await sleep(gap);
      edit(k++);
      if (k > 600) break;
    }
    for (let t = 0; t < tail; t += gap) { await sleep(gap); edit(k++); }
    return k;
  };
  S.at = at;
  window.__seam = S;
  return true;
}

// ---------- 1. 人改一条 + 同时 rewrite ----------
async function pRewrite(S) {
  const { list, ck } = S.checker();
  const r = S.makeSync('script', 'e002');
  await r.sync.ready;
  const b = S.beats(r.sync.doc).find((x) => !x.locked);
  const base = b.text;
  b.text = base + '\n△ 人加的一行。';
  r.sync.touch();
  const job = await S.startJob('rewrite', { episodeId: 'e002', beatId: b.id, label: '更口语', instruction: '' });
  await S.typeWhile(job.id, (k) => { b.text = base + `\n△ 人加的一行，改到第 ${k} 次。`; r.sync.touch(); });
  const mine = b.text;
  const done = await S.waitJob(job.id);
  await S.settle(r);
  const disk = await S.get('/scripts/e002');
  const gid = done.result && done.result.suggestionId;
  ck('rewrite 做完', done.state === 'done', done.state);
  ck('人的字还在（盘上）', S.beats(disk).find((x) => x.id === b.id)?.text === mine);
  ck('人的字还在（手里，还是原来那个条对象）', S.beats(r.sync.doc).find((x) => x.id === b.id) === b && b.text === mine);
  ck('建议进了盘', (disk.suggestions || []).some((g) => g.id === gid));
  ck('建议进了手里', (r.sync.doc.suggestions || []).some((g) => g.id === gid));
  ck('建议带 jobId', (disk.suggestions || []).find((g) => g.id === gid)?.jobId === job.id);
  ck('没有冲突', !r.states.includes('conflict'), r.states.join(','));
  ck('盘上 rev = 手里 rev', disk.rev === r.sync.doc.rev, `${disk.rev}/${r.sync.doc.rev}`);
  ck('手里正文 = 盘上正文', S.sameBody(disk, r.sync.doc));
  const ai = S.events.filter((e) => e.type === 'changed' && e.data.what === 'script' && e.data.id === 'e002' && e.data.by === 'ai');
  ck('AI 的 changed：by=ai、part=sugg', ai.length > 0 && ai.every((e) => e.data.part === 'sugg'), ai.map((e) => e.data.part));
  const c409 = r.c409; const loads = r.loads;
  b.text = mine + '（再改）';
  r.sync.touch();
  await r.sync.flush();
  await S.sleep(700);
  await S.settle(r);
  const disk2 = await S.get('/scripts/e002');
  ck('再改再存不 409', r.c409 === c409, `${c409}→${r.c409}`);
  ck('自己存的回声不多拉一次', r.loads === loads, `${loads}→${r.loads}`);
  ck('再存后盘上是新字、rev 对齐', S.beats(disk2).find((x) => x.id === b.id)?.text === mine + '（再改）' && disk2.rev === r.sync.doc.rev);
  ck('状态是「已存」', r.sync.state === 'saved', r.sync.state);
  await r.dispose();
  return list;
}

// ---------- 2. 连改 20 次 + 穿插 5 个 rewrite/review ----------
async function pInterleave(S) {
  const { list, ck } = S.checker();
  const r = S.makeSync('script', 'e002');
  await r.sync.ready;
  const free = S.beats(r.sync.doc).filter((x) => !x.locked);
  const expect = new Map();
  const jobs = [];
  const plan = { 2: 'rewrite', 6: 'review', 10: 'rewrite', 14: 'review', 18: 'rewrite' };
  let handled = null;
  for (let i = 0; i < 20; i++) {
    const b = free[i % free.length];
    b.text = b.text.replace(/·改\d+$/, '') + '·改' + i;
    expect.set(b.id, b.text);
    // 第 9 次：顺手处理一条建议（不改），看状态保不保得住
    if (i === 9) {
      const g = (r.sync.doc.suggestions || []).find((x) => x.state === 'open');
      if (g) { g.state = 'rejected'; handled = g.id; }
    }
    r.sync.touch();
    const t = plan[i];
    if (t) {
      const target = free[(i + 3) % free.length];
      jobs.push(await S.startJob(t, t === 'rewrite' ? { episodeId: 'e002', beatId: target.id, label: '更短', instruction: '' } : { episodeId: 'e002' }));
    }
    await S.sleep(60 + Math.floor(Math.random() * 320));
  }
  const finals = [];
  for (const j of jobs) finals.push(await S.waitJob(j.id));
  await S.sleep(500);
  await S.settle(r);
  const disk = await S.get('/scripts/e002');
  ck('5 个任务都做完', finals.every((j) => j.state === 'done'), finals.map((j) => j.type + ':' + j.state));
  const lost = [...expect].filter(([id, t]) => S.beats(disk).find((x) => x.id === id)?.text !== t).map(([id]) => id);
  ck('盘上的正文 = 人最后的版本', !lost.length, lost);
  ck('手里正文 = 盘上正文', S.sameBody(disk, r.sync.doc));
  const rw = finals.filter((j) => j.type === 'rewrite');
  ck('3 条改写建议一条不少（盘上）', rw.every((j) => (disk.suggestions || []).some((g) => g.id === j.result?.suggestionId)));
  ck('3 条改写建议一条不少（手里）', rw.every((j) => (r.sync.doc.suggestions || []).some((g) => g.id === j.result?.suggestionId)));
  const rv = finals.filter((j) => j.type === 'review');
  const last = rv[rv.length - 1];
  ck('最后一次审稿的批注都在（盘上）', last.result.count > 0 && (disk.notes || []).filter((n) => n.jobId === last.id).length === last.result.count);
  ck('最后一次审稿的批注都在（手里）', (r.sync.doc.notes || []).filter((n) => n.jobId === last.id).length === last.result.count);
  ck('前一次审稿没处理的批注按 11.2 被这次换掉', !(disk.notes || []).some((n) => n.jobId === rv[0].id && n.state === 'open'));
  if (handled) ck('人处理过的建议状态保住', (disk.suggestions || []).find((g) => g.id === handled)?.state === 'rejected');
  ck('没有冲突', !r.states.includes('conflict'), r.states.filter((s) => s !== 'dirty' && s !== 'saving').join(','));
  ck('盘上 rev = 手里 rev', disk.rev === r.sync.doc.rev, `${disk.rev}/${r.sync.doc.rev}`);
  ck('（记录）合并/409/拉/存次数', true, { merged: r.changes.filter((x) => x === 'merged').length, remote: r.changes.filter((x) => x === 'remote').length, c409: r.c409, loads: r.loads, saves: r.saves });
  await r.dispose();
  return list;
}

// ---------- 2b. 网慢：人的 PUT 还在路上，AI 先写进去了 → 409 → 合并 → 再存 ----------
async function pSave409(S, { kind }) {
  const { list, ck } = S.checker();
  const r = S.makeSync(kind, 'e002');
  await r.sync.ready;
  let release;
  r.hold = new Promise((res) => (release = res));
  let mine; let job;
  if (kind === 'script') {
    const b = S.beats(r.sync.doc).find((x) => !x.locked);
    b.text += '（网慢时打的一笔）';
    mine = () => S.beats(r.sync.doc).find((x) => x.id === b.id).text;
    r.sync.touch();
    var fl = r.sync.flush();
    job = await S.startJob('review', { episodeId: 'e002' });
  } else {
    const ep2 = r.sync.doc.episodes[1];
    ep2.core = ep2.core.replace(/（.*）$/, '') + '（网慢时改的讲）';
    mine = () => r.sync.doc.episodes[1].core;
    r.sync.touch();
    var fl = r.sync.flush();
    job = await S.startJob('links', {});
  }
  const want = mine();
  const done = await S.waitJob(job.id);
  await S.sleep(600);          // AI 的 changed 在「存」还没回来时到了
  r.hold = null;
  release();
  await fl;
  await S.settle(r);
  const disk = await S.get(kind === 'script' ? '/scripts/e002' : '/plan');
  ck(`${job.type} 做完`, done.state === 'done', done.state);
  ck('真的走到了 409', r.c409 >= 1, r.c409);
  ck('没有冲突', !r.states.includes('conflict'), r.states.filter((x) => x !== 'dirty' && x !== 'saving').join(','));
  ck('合并过（reason merged）', r.changes.includes('merged'), r.changes);
  if (kind === 'script') {
    ck('人的字在盘上', S.beats(disk).find((x) => x.text === want));
    ck('AI 的批注在盘上、在手里', (disk.notes || []).filter((n) => n.jobId === job.id).length === done.result.count && (r.sync.doc.notes || []).filter((n) => n.jobId === job.id).length === done.result.count);
    ck('手里正文 = 盘上正文', S.sameBody(disk, r.sync.doc));
  } else {
    ck('人改的讲在盘上', disk.episodes[1].core === want);
    ck('AI 写的 link 都在', disk.episodes.every((e, i) => e.link.state === (i > 0 && i % 4 === 3 ? 'warn' : 'ok')), disk.episodes.map((e) => e.link.state));
    ck('手里 = 盘上', S.sd.deepEqual(disk, r.sync.doc));
  }
  ck('盘上 rev = 手里 rev', disk.rev === r.sync.doc.rev, `${disk.rev}/${r.sync.doc.rev}`);
  await r.dispose();
  return list;
}

// ---------- 4b. 检查钩子链的过程中，编剧改了第 3 集的「接」并且已经存上了 → 这一集的 link 不能被旧结论盖成 ok ----------
async function pLinksPickup(S) {
  const { list, ck } = S.checker();
  const r = S.makeSync('plan');
  await r.sync.ready;
  const job = await S.startJob('links', {});
  await S.sleep(250);
  const ep3 = r.sync.doc.episodes[2];
  ep3.pickup = '编剧在检查过程中重写的接：见夏一把攥住那封信。';
  r.sync.touch();
  await r.sync.flush();
  const done = await S.waitJob(job.id);
  await S.sleep(300);
  await S.settle(r);
  const disk = await S.get('/plan');
  ck('links 做完', done.state === 'done', done.state);
  ck('改过的「接」在盘上', disk.episodes[2].pickup === ep3.pickup);
  ck('改过「接」的那一集 link = unknown（没被旧的检查结论盖掉）', disk.episodes[2].link.state === 'unknown', disk.episodes[2].link);
  ck('别的集照常写回', disk.episodes[1].link.state === 'ok' && disk.episodes[3].link.state === 'warn', disk.episodes.map((e) => e.link.state));
  ck('手里 = 盘上', S.sd.deepEqual(disk, r.sync.doc));
  await r.dispose();
  return list;
}

// ---------- 3a. 有没存的正文改动时直接发整集重写（没先 flush）→ 应该 conflict ----------
async function pWriteNoFlush(S) {
  const { list, ck } = S.checker();
  const r = S.makeSync('script', 'e002');
  await r.sync.ready;
  const b = S.beats(r.sync.doc).find((x) => !x.locked);
  const lockedIds = S.beats(r.sync.doc).filter((x) => x.locked).map((x) => x.id);
  const base = b.text;
  b.text = base + '（没存的改动）';
  r.sync.touch();
  const job = await S.startJob('write', { episodeIds: ['e002'] });
  await S.typeWhile(job.id, (k) => { b.text = base + `（没存的改动 ${k}）`; r.sync.touch(); });
  const mine = b.text;
  const done = await S.waitJob(job.id);
  await S.sleep(1500);
  ck('write 做完', done.state === 'done', done.state);
  ck('弹冲突（调用方没先 flush）', r.states.includes('conflict'), r.states.filter((s) => s !== 'dirty').join(','));
  const info = r.sync.conflict;
  ck('冲突里「我的」带着没存的字', !!info && S.beats(info.mine).find((x) => x.id === b.id)?.text === mine);
  ck('冲突中不自动存', r.sync.dirty && r.sync.state === 'conflict');
  if (!info) { await r.dispose(); return list; }
  // 视图该做的：没选的那版（我的）存进历史，再用那边的
  let hid = null;
  try {
    const h = await S.api.post(S.P('/scripts/e002/history'), { label: '冲突时没选的那版', script: info.mine }, { quiet: true });
    hid = h && h.id;
  } catch (e) { ck('POST history 带 script 能存「没选的那版」', false, e.message); }
  await info.useTheirs();
  await S.settle(r);
  const disk = await S.get('/scripts/e002');
  ck('选「用那边的」后手里 = 盘上', S.sameBody(disk, r.sync.doc) && disk.rev === r.sync.doc.rev, `${disk.rev}/${r.sync.doc.rev}`);
  ck('盘上是 AI 新稿（draft、条 origin ai）', disk.status === 'draft' && S.beats(disk).every((x) => x.locked || x.origin === 'ai'));
  ck('锁定的条原样留着', lockedIds.every((id) => S.beats(disk).some((x) => x.id === id && x.locked)));
  const hist = await S.get('/scripts/e002/history');
  ck('历史里多一版「AI 重写之前」', hist.some((x) => x.label === 'AI 重写之前'));
  if (hid) {
    const snap = await S.get('/scripts/e002/history/' + hid);
    ck('没选的那版（带没存的字）在历史里找得回来', S.beats(snap.script).find((x) => x.id === b.id)?.text === mine);
  }
  const nb = S.beats(r.sync.doc).find((x) => !x.locked);
  nb.text += '（选完接着改）';
  r.sync.touch();
  await r.sync.flush();
  await S.settle(r);
  const disk2 = await S.get('/scripts/e002');
  ck('选完之后接着改能存上', S.beats(disk2).find((x) => x.id === nb.id)?.text === nb.text && r.sync.state === 'saved', r.sync.state);
  await r.dispose();
  return list;
}

// ---------- 3b. 按规矩先 flush 再发整集重写 → 不 conflict，写完手里换成新稿 ----------
async function pWriteFlush(S) {
  const { list, ck } = S.checker();
  const r = S.makeSync('script', 'e002');
  await r.sync.ready;
  const b = S.beats(r.sync.doc).find((x) => !x.locked);
  b.text += '（写之前存好的）';
  const mine = b.text;
  r.sync.touch();
  await r.sync.flush();
  const job = await S.startJob('write', { episodeIds: ['e002'] });
  const done = await S.waitJob(job.id);
  await S.sleep(300);
  await S.settle(r);
  const disk = await S.get('/scripts/e002');
  ck('write 做完', done.state === 'done', done.state);
  ck('没有冲突', !r.states.includes('conflict'), r.states.join(','));
  ck('手里换成了新稿（reason remote）', r.changes.includes('remote') && S.sameBody(disk, r.sync.doc) && disk.rev === r.sync.doc.rev);
  const ai = S.events.filter((e) => e.type === 'changed' && e.data.what === 'script' && e.data.id === 'e002' && e.data.by === 'ai' && e.data.rev === disk.rev);
  ck('写完收到 changed { by: ai, part: all }', ai.length === 1 && ai[0].data.part === 'all', ai.map((e) => e.data));
  const hist = await S.get('/scripts/e002/history');
  const top = hist.find((x) => x.label === 'AI 重写之前');
  const snap = top && (await S.get('/scripts/e002/history/' + top.id));
  ck('「AI 重写之前」那一版里有人先存好的字', !!snap && S.beats(snap.script).some((x) => x.text === mine));
  await r.dispose();
  return list;
}

// ---------- 4. 大纲：人改第 2 集的「讲」，同时 links / planOne ----------
async function pPlan(S, { type, target }) {
  const { list, ck } = S.checker();
  const r = S.makeSync('plan');
  await r.sync.ready;
  const before = structuredClone(r.sync.doc);
  const ep2 = r.sync.doc.episodes[1];
  const base = ep2.core.replace(/（人改.*）$/, '');
  ep2.core = base + '（人改）';
  r.sync.touch();
  const params = type === 'links' ? {} : { episodeId: before.episodes[target].id, instruction: '开头更快一点' };
  const job = await S.startJob(type, params);
  await S.typeWhile(job.id, (k) => { ep2.core = base + `（人改 ${k}）`; r.sync.touch(); });
  const mine = ep2.core;
  const done = await S.waitJob(job.id);
  await S.sleep(300);
  await S.settle(r);
  const disk = await S.get('/plan');
  ck(`${type} 做完`, done.state === 'done', done.state + (done.error ? ' ' + done.error.message : ''));
  ck('人改的「讲」保住（盘上）', disk.episodes[1].core === mine, disk.episodes[1].core);
  ck('手里 = 盘上（整份）', S.sd.deepEqual(disk, r.sync.doc));
  ck('没有冲突', !r.states.includes('conflict'), r.states.filter((s) => s !== 'dirty' && s !== 'saving').join(','));
  if (type === 'links') {
    const want = disk.episodes.map((e, i) => (i > 0 && i % 4 === 3 ? 'warn' : 'ok'));
    ck('AI 写回的 link 都保住', disk.episodes.every((e, i) => e.link.state === want[i]), disk.episodes.map((e) => e.link.state));
    ck('result = { ok, warn }', done.result && done.result.ok + done.result.warn === disk.episodes.length, done.result);
  } else {
    const t = disk.episodes[target];
    ck('planOne 改的那一集换成了新的', t.notes.some((n) => n.includes('开头更快一点')), t.notes);
    ck('result.before = 改之前的那一集', done.result && done.result.episodeId === before.episodes[target].id && done.result.before?.title === before.episodes[target].title);
    if (target === 1) {
      // 演示任务的新「接」固定以「开场先给」开头；真任务（--real）的写法不同，只要求换成了新的
      const aiPickup = S.real ? t.pickup !== before.episodes[1].pickup && !!t.pickup : t.pickup.startsWith('开场先给');
      ck('同一集按字段合：AI 的标题/接/钩/notes 进来了', t.notes.some((n) => n.includes('开头更快一点')) && aiPickup, { title: t.title, pickup: t.pickup });
    }
  }
  ck('盘上 rev = 手里 rev', disk.rev === r.sync.doc.rev);
  await r.dispose();
  return list;
}

// ---------- 5. 档案：人改一个人物的「想要什么」，同时 bible 重整 ----------
async function pBible(S) {
  const { list, ck } = S.checker();
  const r = S.makeSync('bible');
  await r.sync.ready;
  const before = structuredClone(r.sync.doc);
  const c = r.sync.doc.characters.find((x) => x.name === '周屿');
  const lin = before.characters.find((x) => x.name === '林见夏');
  c.want = '人改的：想把那封信烧掉';
  r.sync.touch();
  const job = await S.startJob('bible', {});
  await S.typeWhile(job.id, (k) => { c.want = `人改的：想把那封信烧掉（${k}）`; r.sync.touch(); });
  const mine = c.want;
  const done = await S.waitJob(job.id);
  await S.sleep(300);
  await S.settle(r);
  const disk = await S.get('/bible');
  const dc = disk.characters.find((x) => x.id === c.id);
  const bc = before.characters.find((x) => x.id === c.id);
  ck('bible 做完', done.state === 'done', done.state);
  ck('人改的「想要什么」保住', dc.want === mine, dc.want);
  // 演示任务每次都整条重写没标 edited 的人物；真任务（S1a）只给出场数变了的人重写小传，这次没有新章，所以不动他
  if (S.real) ck('真任务：没有新材料，这个人的小传不重写（只有人改的那一格变了）', dc.identity === bc.identity && dc.traits === bc.traits, { identity: dc.identity });
  else ck('这个人别的字段 AI 更新了', dc.identity !== bc.identity && dc.traits !== bc.traits, { identity: dc.identity });
  ck('一句话梗概更新了（没标 edited）', disk.logline !== before.logline);
  ck('标了 edited 的人物（林见夏）没被覆盖', disk.characters.find((x) => x.id === lin.id).want === lin.want);
  ck('手里 = 盘上（整份）', S.sd.deepEqual(disk, r.sync.doc));
  ck('没有冲突', !r.states.includes('conflict'), r.states.filter((s) => s !== 'dirty' && s !== 'saving').join(','));
  ck('result = { characters, arcs, asks }', done.result && ['characters', 'arcs', 'asks'].every((k) => typeof done.result[k] === 'number'), done.result);
  await r.dispose();
  return list;
}

// ---------- 6. 断网重连 ----------
async function pNetA(S) {
  const r = S.makeSync('script', 'e002');
  S.net = { r };
  await r.sync.ready;
  const b = S.beats(r.sync.doc).find((x) => !x.locked);
  S.net.b = b;
  b.text += '（断网前）';
  r.sync.touch();
  await r.sync.flush();
  return [{ name: '断网前能存', ok: r.sync.state === 'saved', detail: r.sync.state }];
}
async function pNetB(S) {
  const { r, b } = S.net;
  b.text += '（断网时打的字）';
  S.net.mine = b.text;
  r.sync.touch();
  await S.sleep(1500);
  return [{ name: '服务停了：存不上，显示「没存上」', ok: r.sync.state === 'error', detail: r.sync.state }];
}
async function pNetC(S) {
  const { list, ck } = S.checker();
  const { r, b } = S.net;
  const t0 = Date.now();
  while (r.sync.state !== 'saved' && Date.now() - t0 < 15000) await S.sleep(200);
  const disk = await S.get('/scripts/e002');
  ck('服务回来后 5 秒内自动存上', r.sync.state === 'saved' && S.beats(disk).find((x) => x.id === b.id)?.text === S.net.mine, `${r.sync.state} ${Date.now() - t0}ms`);
  const t1 = Date.now();
  while (!S.bus.connected && Date.now() - t1 < 10000) await S.sleep(200);
  ck('SSE 自己连回来了', S.bus.connected, `${Date.now() - t1}ms`);
  const j = await S.startJob('rewrite', { episodeId: 'e002', beatId: b.id, label: '更短', instruction: '' });
  const done = await S.waitJob(j.id);
  await S.sleep(500);
  await S.settle(r);
  ck('重连后 AI 的建议照样进到手里', (r.sync.doc.suggestions || []).some((g) => g.id === done.result?.suggestionId));
  // 只关 EventSource（服务没停）：这期间 AI 的 changed 收不到 → 重新连上后人一存（409 → 合并）也能对上
  S.bus.disconnect();
  const j2 = await S.startJob('review', { episodeId: 'e002' });
  const d2 = await S.waitJob(j2.id);
  await S.connect(S.pid);
  b.text += '（重连后又改）';
  r.sync.touch();
  await r.sync.flush();
  await S.settle(r);
  const disk2 = await S.get('/scripts/e002');
  ck('断开期间漏掉的批注，下一次存时合并进来', (r.sync.doc.notes || []).filter((n) => n.jobId === j2.id).length === d2.result?.count && d2.result.count > 0);
  ck('断开后人改的字存上了', S.beats(disk2).find((x) => x.id === b.id)?.text === b.text);
  ck('没有冲突、rev 对齐', !r.states.includes('conflict') && disk2.rev === r.sync.doc.rev, `${disk2.rev}/${r.sync.doc.rev}`);
  await r.dispose();
  return list;
}

// ---------- 7. 演示任务走一遍完整流程，按顺序记下 SSE 事件检查 ----------
// 12-14 起一轮交完才有字、不再一边写一边吐字（没有 delta）：暂停、取消看的是进度停没停、剧本写没写出来
async function pFlow(S) {
  const { list, ck } = S.checker();
  const imp = await S.api.post('/api/projects/sample', {}, { quiet: true });
  await S.connect(imp.project.id);
  const from = S.events.length;
  const run = async (type, params) => S.waitJob((await S.startJob(type, params)).id, 120000);
  // 等到这个 write 任务真的在写（推送来的说明是「正在写第 N 集」）
  const writing = async (id, timeout = 20000) => {
    const t0 = Date.now();
    for (;;) {
      const j = S.jobs.get(id);
      if (j && j.state === 'running' && /^正在写第/.test(j.progress?.note || '')) return true;
      if (Date.now() - t0 > timeout) throw new Error(`等不到任务 ${id} 开始写：${j && j.state}「${(j && j.progress?.note) || ''}」`);
      await S.sleep(20);
    }
  };
  const runningAfter = (id, t) => S.events.filter((e) => e.type === 'job' && e.data.id === id && e.at > t + 200 && e.data.state === 'running').length;
  const jobs = {};
  jobs.read = await run('read', { scope: 'first', count: 30 });
  jobs.bible = await run('bible', {});
  jobs.plan = await run('plan', { mode: 'new', count: 'auto', episodeSec: 120, requirements: '' });
  const plan = await S.get('/plan');
  const E = plan.episodes.map((e) => e.id);
  jobs.write = await run('write', { episodeIds: [E[0], E[1]] });
  const s1 = await S.get('/scripts/' + E[0]);
  const bt = S.beats(s1)[1];
  jobs.rewrite = await run('rewrite', { episodeId: E[0], beatId: bt.id, label: '更口语', instruction: '更口语' });
  jobs.revise = await run('revise', { episodeId: E[0], instruction: '节奏再快一点，台词更狠' });
  jobs.review = await run('review', { episodeId: E[0] });
  // 出错
  jobs.err = await run('write', { episodeIds: [E[2]], instruction: '出错' });
  let e3Missing = false;
  try { await S.get('/scripts/' + E[2]); } catch (e) { e3Missing = e.status === 404; }
  // 暂停 → 继续
  const pj = await S.startJob('write', { episodeIds: [E[2]] });
  await writing(pj.id);
  await S.api.post(`/api/jobs/${pj.id}/pause`, {}, { quiet: true });
  const tPause = performance.now();
  await S.sleep(1500);
  const pausedEvt = S.jobs.get(pj.id);
  const runWhilePaused = runningAfter(pj.id, tPause);
  let e3WhilePaused = false;
  try { await S.get('/scripts/' + E[2]); } catch (e) { e3WhilePaused = e.status === 404; }
  await S.api.post(`/api/jobs/${pj.id}/resume`, {}, { quiet: true });
  jobs.paused = await S.waitJob(pj.id);
  // 取消 → 再试
  const cj = await S.startJob('write', { episodeIds: [E[3]] });
  await writing(cj.id);
  await S.api.post(`/api/jobs/${cj.id}/cancel`, {}, { quiet: true });
  const tCancel = performance.now();
  const canceled = await S.waitJob(cj.id);
  await S.sleep(1200);
  let e4Missing = false;
  try { await S.get('/scripts/' + E[3]); } catch (e) { e4Missing = e.status === 404; }
  const runAfterCancel = runningAfter(cj.id, tCancel);
  await S.api.post(`/api/jobs/${cj.id}/retry`, {}, { quiet: true });
  await S.sleep(200);
  jobs.retried = await S.waitJob(cj.id);
  await S.sleep(800);

  const ev = S.events.slice(from);
  const jobEv = (id) => ev.filter((e) => e.type === 'job' && e.data.id === id).map((e) => e);
  const server = (await S.get('/jobs')).jobs;

  // 通用：进度单调、最后一次状态收到了且和服务端一致
  for (const [k, j] of Object.entries(jobs)) {
    const es = jobEv(j.id);
    let prev = -1; let bad = null;
    for (const e of es) {
      if (e.data.state === 'queued') { prev = -1; continue; }
      if (e.data.progress.done < prev) bad = `${prev}→${e.data.progress.done}`;
      prev = e.data.progress.done;
    }
    ck(`${k}：进度单调`, !bad, bad);
    const lastE = es[es.length - 1];
    const sv = server.find((x) => x.id === j.id);
    ck(`${k}：最后一次状态收到了（SSE）且和服务端一致`, lastE && S.TERMINAL.includes(lastE.data.state) && lastE.data.state === sv?.state, `${lastE && lastE.data.state}/${sv && sv.state}`);
  }
  // read
  const rd = jobEv(jobs.read.id).map((e) => e.data.progress.note);
  // job 事件每个任务每秒最多 4 次、到时候发最新的：中间的说明可能被跳过，只要求看得到「读第 N 章」和后面整理档案的某一步
  const BIBLE_NOTES = ['正在整理人物', '正在写分段大纲', '正在写故事大纲', '正在核对名字像的人'];
  ck('read：note 先「正在读第 N 章」再是整理档案的某一步', rd.some((n) => /^正在读第 \d+(–\d+)? 章$/.test(n)) && rd.some((n) => BIBLE_NOTES.includes(n)), [...new Set(rd)].slice(-4));
  ck('read：result = { read, failed, characters }', jobs.read.result && typeof jobs.read.result.read === 'number' && Array.isArray(jobs.read.result.failed) && typeof jobs.read.result.characters === 'number', jobs.read.result);
  ck('read：total = 读的章数', jobs.read.progress.total === jobs.read.result.read + jobs.read.result.failed.length, jobs.read.progress);
  ck('bible：result = { characters, arcs, asks }', jobs.bible.result && ['characters', 'arcs', 'asks'].every((x) => typeof jobs.bible.result[x] === 'number'), jobs.bible.result);
  // job 事件每秒最多 4 次，跑得快时中间的说明会被合并掉；做完时说明清空（17.7 第 6 条）：出现过的说明都得是这两种
  ck('plan：note「正在排第 N–M 章」或「正在把分集方案写进大纲」、result = { added, total, reused, unmatched }', jobEv(jobs.plan.id).map((e) => e.data.progress.note).filter((n) => n && n !== '排队中').every((n) => /^正在排第 \d+–\d+ 章$|^正在把分集方案/.test(n)) && jobs.plan.result.total === E.length && Array.isArray(jobs.plan.result.unmatched), { result: jobs.plan.result, notes: [...new Set(jobEv(jobs.plan.id).map((e) => e.data.progress.note))] });
  // write：每一集都存下了、记的是这个任务；推送的说明「正在写第 N 集」= episodeIds[progress.done] 那一集（界面照这个算正在写哪一集）
  for (const wj of [jobs.write, jobs.paused, jobs.retried]) {
    const ids = wj.params.episodeIds;
    const label = wj === jobs.write ? 'write' : wj === jobs.paused ? '暂停后继续的 write' : '取消后再试的 write';
    for (const eid of ids) {
      const saved = await S.get('/scripts/' + eid);
      ck(`${label}：${eid} 存下了，记的是这个任务`, S.beats(saved).length > 0 && saved.aiRef?.jobId === wj.id, { beats: S.beats(saved).length, jobId: saved.aiRef?.jobId });
    }
    let seen = 0; let mism = 0;
    for (const e of jobEv(wj.id)) {
      const m = /^正在写第 (\d+) 集$/.exec(e.data.progress?.note || '');
      if (!m || e.data.state !== 'running') continue;
      seen++;
      if (String(plan.episodes.find((x) => x.id === ids[e.data.progress.done])?.no) !== m[1]) mism++;
    }
    ck(`${label}：说明「正在写第 N 集」= episodeIds[progress.done] 那一集（${seen} 次）`, seen > 0 && mism === 0, mism);
  }
  ck('write：result = { written, failed }', S.sd.deepEqual(jobs.write.result.written, [E[0], E[1]]) && Array.isArray(jobs.write.result.failed));
  const wch = ev.filter((e) => e.type === 'changed' && e.data.what === 'script' && [E[0], E[1]].includes(e.data.id) && e.data.by === 'ai' && e.at < jobEv(jobs.write.id).pop().at);
  ck('write：每集写完一个 changed { by: ai, part: all }', wch.length === 2 && wch.every((e) => e.data.part === 'all'), wch.map((e) => e.data));
  const s2 = await S.get('/scripts/' + E[1]);
  ck('write：第 2 集 aiRef.prevTail、basedOnPlanHash、status draft', s2.aiRef && s2.aiRef.prevTail === true && s2.basedOnPlanHash === plan.episodes[1].planHash && s2.status === 'draft');
  // rewrite
  const s1b = await S.get('/scripts/' + E[0]);
  const g = s1b.suggestions.find((x) => x.id === jobs.rewrite.result.suggestionId);
  ck('rewrite：建议挂在发起的那一条上，带原因和新写法', !!g && g.beatId === bt.id && !!g.why && !!g.newText, g && { beatId: g.beatId, why: !!g.why, newText: !!g.newText });
  ck('rewrite：oldText = 发起时那一条全文', g && g.oldText === bt.text && g.kind === 'edit' && g.jobId === jobs.rewrite.id);
  const rvs = s1b.suggestions.filter((x) => x.jobId === jobs.revise.id);
  ck('revise：result = { say, count }，count = 建议条数', jobs.revise.result.count === rvs.length && /第 \d+ 条/.test(jobs.revise.result.say), jobs.revise.result);
  ck('revise：label = 要求的前 12 个字', rvs.every((x) => x.label === '节奏再快一点，台词更狠'.slice(0, 12)));
  ck('revise：edit/add/remove 都有', ['edit', 'add', 'remove'].every((k) => rvs.some((x) => x.kind === k)), rvs.map((x) => x.kind));
  const nts = s1b.notes.filter((x) => x.jobId === jobs.review.id);
  ck('review：result.count = 批注条数，≤8，quote 在那一条里', nts.length === jobs.review.result.count && nts.length <= 8 && nts.every((n) => !n.quote || S.beats(s1b).find((x) => x.id === n.beatId)?.text.includes(n.quote)));
  ck('review：有一条带 fix，有一条不带', nts.some((n) => n.fix) && nts.some((n) => !n.fix));
  const sug = ev.filter((e) => e.type === 'changed' && e.data.what === 'script' && e.data.id === E[0] && e.data.by === 'ai' && e.data.part === 'sugg').length;
  ck('rewrite/revise/review：changed 都是 part=sugg', sug >= 3, sug);
  // 出错
  ck('出错：状态 error，人话原因', jobs.err.state === 'error' && jobs.err.error?.message === 'AI 这次没答上来，再试一次', jobs.err.error);
  ck('出错：半截没写进剧本', e3Missing);
  // 暂停
  ck('暂停：状态 paused、说明「已暂停」', pausedEvt?.state === 'paused' && pausedEvt.progress.note === '已暂停', pausedEvt && { state: pausedEvt.state, note: pausedEvt.progress.note });
  ck('暂停：之后不再往下做、剧本没写出来', runWhilePaused === 0 && e3WhilePaused, { runWhilePaused, e3WhilePaused });
  ck('暂停后继续：做完', jobs.paused.state === 'done');
  // 取消
  ck('取消：状态 canceled、什么都没写', canceled.state === 'canceled' && e4Missing, { state: canceled.state, e4Missing });
  ck('取消：之后不再往下做', runAfterCancel === 0, runAfterCancel);
  ck('取消后再试：做完', jobs.retried.state === 'done' && jobs.retried.result.written.includes(E[3]));
  return list;
}

export const SCENARIOS = [
  { name: 'rewrite', title: '人改一条 + 同时 rewrite', run: (h) => h.page(pRewrite) },
  { name: 'interleave', title: '连改 20 次 + 穿插 5 个 rewrite/review', run: (h) => h.page(pInterleave) },
  { name: 'save-409', title: '网慢：人的存还在路上 AI 先写了（剧本）→ 409 → 合并', run: (h) => h.page(pSave409, { kind: 'script' }) },
  { name: 'plan-409', title: '网慢：人的存还在路上 AI 先写了（大纲）→ 409 → 合并', run: (h) => h.page(pSave409, { kind: 'plan' }) },
  { name: 'write-noflush', title: '没 flush 就整集重写 → 冲突', run: (h) => h.page(pWriteNoFlush) },
  { name: 'write-flush', title: '先 flush 再整集重写 → 不冲突', run: (h) => h.page(pWriteFlush) },
  { name: 'plan-links', title: '大纲：人改第 2 集的讲 + links', run: (h) => h.page(pPlan, { type: 'links' }) },
  { name: 'links-pickup', title: '检查钩子链时编剧改了「接」', run: (h) => h.page(pLinksPickup) },
  { name: 'plan-one-other', title: '大纲：人改第 2 集 + planOne 第 3 集', run: (h) => h.page(pPlan, { type: 'planOne', target: 2 }) },
  { name: 'plan-one-same', title: '大纲：人改第 2 集 + planOne 第 2 集', run: (h) => h.page(pPlan, { type: 'planOne', target: 1 }) },
  { name: 'bible', title: '档案：人改「想要什么」+ bible 重整', run: (h) => h.page(pBible) },
  {
    name: 'reconnect', title: '断网重连之后接着存',
    run: async (h) => {
      const out = [...(await h.page(pNetA))];
      await h.stopServer();
      out.push(...(await h.page(pNetB)));
      await h.startServer();
      out.push(...(await h.page(pNetC)));
      return out;
    },
  },
  { name: 'flow', title: '演示任务完整流程 + SSE 事件检查', run: (h) => h.page(pFlow) },
];

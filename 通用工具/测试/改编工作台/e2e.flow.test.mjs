// I1 联调：接口层全流程（规格 5、11.2、15）。
// 起两种真服务（临时端口、临时数据目录、--trash、测试用的假引擎、MOCK_DELAY_MS=0）：
//   一种带 WB_DEVSIM=1（演示任务，tools/devsim.mjs），一种不带（真任务，server/ai/stages）。
// 同一条流程分别跑一遍，每一步记下「对外表现」（11.2 那张表的每一格），逐格断言，最后要求两边记下的形状完全一样。
// 流程：导入示例小说 → read（前 30 章）→ 章节卡齐、档案有人物有大纲 → 人改一个人物（PUT）→ 再 bible，人改的没被冲掉
//   → plan → 改第 2 集的讲 → links → links(fix) → planOne → write 第 1、2 集（存下的剧本有正文；第 2 集 prevTail）
//   → 人改第 1 集一条（PUT）→ rewrite → 照改（PUT）→ revise → review → 锁定的条 rewrite 报错 → 定稿第 1 集
//   → 再 write 第 1 集被跳过、rewrite/revise/review 报错 → 导出三种格式并核对 → 删项目。
// 12-14 起 AI 一轮一轮交出去、整份收回来（ai/hand.mjs），不再一个字一个字推 delta：整条流程 SSE 里一条 delta 都没有。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseEpisodeText } from '../../改编工作台/js/core/scriptfmt.js';
import { checkDocx } from '../../改编工作台/server/export/docx-write.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
await fsp.mkdir(TMP_ROOT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flat = (s) => (s?.scenes || []).flatMap((sc) => sc.beats || []);
const keys = (o) => (o && typeof o === 'object' ? Object.keys(o).sort() : o === null ? null : typeof o);
const BIBLE_NOTES = ['正在整理人物', '正在写分段大纲', '正在写故事大纲', '正在核对名字像的人'];

async function waitFor(fn, ms = 20000, what = '条件') {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`等太久了：${what}`);
    await sleep(15);
  }
}

export async function startServer(env, tag) {
  await fsp.mkdir(TMP_ROOT, { recursive: true });
  const TMP = await fsp.mkdtemp(path.join(TMP_ROOT, `I1-e2e-${tag}-`));
  // 起服务之前就定成测试用的假引擎（settings.json 的 engine: mock 只在没接上本机服务时认）：叫不了任何真的 AI
  await fsp.mkdir(path.join(TMP, 'data'), { recursive: true });
  await fsp.writeFile(path.join(TMP, 'data', 'settings.json'), JSON.stringify({ engine: 'mock' }));
  const logs = [];
  const child = spawn(process.execPath, [
    path.join(APP, 'server', 'index.mjs'), '--port=0', `--data=${path.join(TMP, 'data')}`, `--trash=${path.join(TMP, 'trash')}`, '--delete-delay=0',
  ], { cwd: APP, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_ENV: '', WB_DEVSIM: '', DEVSIM_FAST: '', MOCK_DELAY_MS: '0', ...env } });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  const port = await waitFor(() => { const m = /127\.0\.0\.1:(\d+)/.exec(logs.join('')); return m && Number(m[1]); }, 15000, '服务起来');
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json().catch(() => null) : Buffer.from(await r.arrayBuffer());
    return { status: r.status, data, headers: r.headers };
  };
  const ok = async (method, url, body) => {
    const r = await call(method, url, body);
    if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const sseOpen = async (pid) => {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/api/events?pid=${pid}`, { signal: ctrl.signal });
    const evs = [];
    (async () => {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let k;
          while ((k = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, k); buf = buf.slice(k + 2);
            const ev = /^event: (.*)$/m.exec(block)?.[1];
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (ev && data) evs.push({ event: ev, data: JSON.parse(data), at: Date.now() });
          }
        }
      } catch { /* 关掉了 */ }
    })();
    return { evs, close: () => ctrl.abort() };
  };
  const job = async (pid, type, params) => ok('POST', `/api/projects/${pid}/jobs`, { type, params });
  const getJob = async (pid, id) => (await ok('GET', `/api/projects/${pid}/jobs`)).jobs.find((j) => j.id === id);
  const finish = async (pid, id, ms = 60000) => waitFor(async () => { const j = await getJob(pid, id); return ['done', 'error', 'canceled'].includes(j.state) && j; }, ms, `任务 ${id} 结束`);
  const runJob = async (pid, type, params) => finish(pid, (await job(pid, type, params)).id);
  const stop = async () => {
    child.kill();
    await new Promise((r) => (child.exitCode != null ? r() : child.once('exit', r)));
    await fsp.rm(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  };
  return { TMP, logs, base, call, ok, sseOpen, job, getJob, finish, runJob, stop };
}

// 跑一遍全流程：每一步的断言直接 assert；同时把「对外表现」记进 shape，最后两种服务比对
async function runFlow(S) {
  const shape = {};
  const rec = (k, v) => { shape[k] = v; };
  const imp = await S.ok('POST', '/api/projects/sample');
  const pid = imp.project.id;
  const P = (p) => `/api/projects/${pid}${p}`;
  const sse = await S.sseOpen(pid);
  await sleep(80);
  const evOf = (jid, ev) => sse.evs.filter((e) => e.event === ev && (e.data.jobId === jid || e.data.id === jid));
  const jobEvs = (jid) => sse.evs.filter((e) => e.event === 'job' && e.data.id === jid).map((e) => e.data);
  const changedBetween = (t0, t1) => sse.evs.filter((e) => e.event === 'changed' && e.at >= t0 && e.at <= t1).map((e) => e.data);
  // 任务跑完后等最后一个 job 事件到（SSE 比轮询慢一点）
  const run = async (type, params) => {
    const t0 = Date.now();
    const j = await S.runJob(pid, type, params);
    await waitFor(() => jobEvs(j.id).some((e) => e.state === j.state), 5000, `SSE 收到 ${type} 的最后状态`);
    await sleep(60);
    const t1 = Date.now();
    const es = jobEvs(j.id);
    let prev = -1; let mono = true;
    for (const e of es) { if (e.state === 'queued') continue; if (e.progress.done < prev) mono = false; prev = e.progress.done; }
    assert.ok(mono, `${type}：进度单调`);
    return { j, t0, t1, notes: [...new Set(es.map((e) => e.progress?.note).filter((n) => n && n !== '排队中'))], deltas: evOf(j.id, 'delta').map((e) => e.data), changed: changedBetween(t0, t1) };
  };
  const chaps = (await S.ok('GET', P('/chapters'))).chapters.filter((c) => !c.hidden);

  // ---------- read ----------
  const rd = await run('read', { scope: 'first', count: 30 });
  assert.equal(rd.j.state, 'done', JSON.stringify(rd.j.error));
  const cards = await S.ok('GET', P('/cards'));
  assert.equal(cards.missing.length, 0, '章节卡齐了');
  assert.equal(rd.j.progress.total, rd.j.result.read + rd.j.result.failed.length, 'read：total = 读的章数');
  // job 事件每秒最多 4 次（15 节第 8 条），跑得快时中间的说明会被合并掉；做完时说明清空（17.7 第 6 条）：只要求出现过的说明都是这两类，最后一条说明是空的
  const readNoteOk = (n) => /^正在读第 \d+(–\d+)? 章$/.test(n) || BIBLE_NOTES.includes(n);
  assert.equal(rd.j.progress.note || '', '', 'read：做完后不留说明（17.7 第 6 条）');
  assert.ok(rd.notes.every(readNoteOk), 'read：note 只有「正在读第 N 章」和整理档案的 4 步：' + rd.notes.join('/'));
  let bible = await S.ok('GET', P('/bible'));
  assert.ok(bible.characters.length >= 2 && bible.logline && bible.synopsis && bible.arcs.length >= 1, '档案有人物、有梗概和大纲');
  rec('read', {
    state: rd.j.state, result: keys(rd.j.result), resultTypes: { read: typeof rd.j.result.read, failed: Array.isArray(rd.j.result.failed), characters: typeof rd.j.result.characters },
    totalIsChapters: rd.j.progress.total === chaps.length, delta: rd.deltas.length > 0,
    notesOk: rd.notes.every(readNoteOk),
    changedCards: rd.changed.some((c) => c.what === 'cards'), changedBible: rd.changed.some((c) => c.what === 'bible' && c.by === 'ai'),
    cardsComplete: cards.missing.length === 0,
  });
  // 卡的形状（第 2 节）
  const c0 = cards.cards[0];
  rec('card', keys(c0).filter((k) => !['at'].includes(k)));
  assert.ok(c0.events.every((e) => ['yes', 'near', 'no'].includes(e.verified)));

  // ---------- 人改一个人物 → 再 bible ----------
  const who = bible.characters[0];
  who.want = '人改的：想把那封信的来历查清楚';
  who.edited = true;
  bible = await S.ok('PUT', P('/bible'), bible);
  const bb = await run('bible', {});
  assert.equal(bb.j.state, 'done', JSON.stringify(bb.j.error));
  const bible2 = await S.ok('GET', P('/bible'));
  const who2 = bible2.characters.find((c) => c.id === who.id);
  assert.equal(who2?.want, '人改的：想把那封信的来历查清楚', 'bible 重整没冲掉人改的');
  rec('bible', {
    state: bb.j.state, result: keys(bb.j.result), stepsIsTotal: bb.j.progress.total >= 1 && bb.j.progress.done === bb.j.progress.total,
    notes: BIBLE_NOTES.filter((n) => bb.notes.includes(n)).length > 0, delta: bb.deltas.length > 0,
    changedBible: bb.changed.some((c) => c.what === 'bible' && c.by === 'ai'), keptEdit: who2?.want === who.want,
  });

  // ---------- plan ----------
  const pl = await run('plan', { mode: 'new', count: 'auto', episodeSec: 120, requirements: '' });
  assert.equal(pl.j.state, 'done', JSON.stringify(pl.j.error));
  let plan = await S.ok('GET', P('/plan'));
  assert.ok(plan.episodes.length >= 3, '至少分出 3 集');
  rec('plan', {
    state: pl.j.state, result: keys(pl.j.result), totalOk: pl.j.result.total === plan.episodes.length,
    note: pl.notes.some((n) => /^正在排第 \d+–\d+ 章$/.test(n)), delta: pl.deltas.length > 0,
    changedPlan: pl.changed.some((c) => c.what === 'plan' && c.by === 'ai'),
    epKeys: keys(plan.episodes[0]), link1ok: plan.episodes[0].link?.state === 'ok', decided: Array.isArray(plan.decided) && plan.decided.length <= 5,
    chaptersCovered: plan.episodes.every((e) => e.chapters.length >= 1),
  });
  const [e1, e2, e3] = plan.episodes.map((e) => e.id);

  // ---------- 改第 2 集的讲 → links ----------
  plan.episodes[1].core = '人改的讲：她把信摊在潮位表下面，一条一条对日期';
  plan = await S.ok('PUT', P('/plan'), plan);
  const lk = await run('links', {});
  assert.equal(lk.j.state, 'done', JSON.stringify(lk.j.error));
  plan = await S.ok('GET', P('/plan'));
  assert.equal(plan.episodes[1].core, '人改的讲：她把信摊在潮位表下面，一条一条对日期', 'links 没冲掉人改的讲');
  rec('links', {
    state: lk.j.state, result: keys(lk.j.result), sum: lk.j.result.ok + lk.j.result.warn === plan.episodes.length,
    allChecked: plan.episodes.every((e) => ['ok', 'warn'].includes(e.link?.state)), delta: lk.deltas.length > 0,
    changedPlan: lk.changed.some((c) => c.what === 'plan' && c.by === 'ai'), keptCore: plan.episodes[1].core.startsWith('人改的讲'),
  });
  const rev0 = plan.rev;
  const lf = await run('links', { fix: e3 });
  assert.equal(lf.j.state, 'done', JSON.stringify(lf.j.error));
  const planAfterFix = await S.ok('GET', P('/plan'));
  rec('linksFix', {
    state: lf.j.state, result: keys(lf.j.result), episodeId: lf.j.result.episodeId === e3, newPickup: typeof lf.j.result.newPickup === 'string' && lf.j.result.newPickup.length > 0,
    planUntouched: planAfterFix.rev === rev0, delta: lf.deltas.length > 0,
  });

  // ---------- planOne ----------
  const before1 = structuredClone(plan.episodes.find((e) => e.id === e1));
  const po = await run('planOne', { episodeId: e2, instruction: '开头换成码头' });
  assert.equal(po.j.state, 'done', JSON.stringify(po.j.error));
  const plan2 = await S.ok('GET', P('/plan'));
  const after1 = plan2.episodes.find((e) => e.id === e1);
  rec('planOne', {
    state: po.j.state, result: keys(po.j.result), before: po.j.result.before?.id === e2 && po.j.result.before.core.startsWith('人改的讲'),
    othersUntouched: after1.title === before1.title && after1.core === before1.core && after1.hook === before1.hook,
    sameCount: plan2.episodes.length === plan.episodes.length, delta: po.deltas.length > 0,
    changedPlan: po.changed.some((c) => c.what === 'plan' && c.by === 'ai'),
  });
  plan = plan2;

  // ---------- write 第 1、2 集 ----------
  const wr = await run('write', { episodeIds: [e1, e2] });
  assert.equal(wr.j.state, 'done', JSON.stringify(wr.j.error));
  assert.deepEqual(wr.j.result.written, [e1, e2]);
  const s1 = await S.ok('GET', P(`/scripts/${e1}`));
  const s2 = await S.ok('GET', P(`/scripts/${e2}`));
  // 12-14 起不推 delta：一集整份收回来、校验过才存
  assert.equal(wr.deltas.length, 0, 'write：不再一个字一个字推 delta');
  for (const [eid, s] of [[e1, s1], [e2, s2]]) assert.ok(flat(s).length >= 6 && flat(s).every((b) => b.text.trim()), `${eid}：存下的剧本有正文`);
  assert.equal(s2.aiRef?.prevTail, true, '第 2 集 aiRef.prevTail 为真（同一轮里写的，上一集就是 AI 刚写的那一集）');
  const wch = wr.changed.filter((c) => c.what === 'script' && [e1, e2].includes(c.id));
  rec('write', {
    state: wr.j.state, result: keys(wr.j.result), progress: { done: wr.j.progress.done, total: wr.j.progress.total },
    delta: wr.deltas.length > 0, note: wr.notes.some((n) => /^正在写第 \d+(–\d+)? 集/.test(n)),
    changedAll: wch.filter((c) => c.by === 'ai' && c.part === 'all').length >= 2,
    status: [s1.status, s2.status], origin: flat(s1).every((b) => b.origin === 'ai'),
    aiRef: keys(s1.aiRef), prevTail: [s1.aiRef?.prevTail, s2.aiRef?.prevTail],
    planHash: s1.basedOnPlanHash === plan.episodes[0].planHash, beats: flat(s1).length >= 6,
    beatKeys: keys(flat(s1)[0]), sceneKeys: keys(s1.scenes[0]),
  });
  // 12-14 起连着的几集一轮交给 AI（一轮最多 caps.write 集，stages/write.mjs 的 roundsOf），不再要求一集一集串着写

  // ---------- 人改第 1 集一条 → rewrite → 照改 ----------
  let sc = await S.ok('GET', P(`/scripts/${e1}`));
  const b1 = flat(sc)[1];
  b1.text = b1.text + '\n△ 人加的一句：她把烙铁搁回架子上。';
  b1.origin = 'user';
  sc = await S.ok('PUT', P(`/scripts/${e1}`), sc);
  assert.equal(sc.status, 'edited', '人改过 → edited');
  const rw = await run('rewrite', { episodeId: e1, beatId: b1.id, label: '更口语', instruction: '更口语' });
  assert.equal(rw.j.state, 'done', JSON.stringify(rw.j.error));
  sc = await S.ok('GET', P(`/scripts/${e1}`));
  const g = sc.suggestions.find((x) => x.id === rw.j.result.suggestionId);
  assert.ok(g, 'rewrite：建议存进去了');
  assert.equal(g.oldText, b1.text, 'rewrite：oldText = 发起时这一条（含人改的字）');
  assert.equal(flat(sc)[1].text, b1.text, 'rewrite：不动 beat.text');
  rec('rewrite', {
    state: rw.j.state, result: keys(rw.j.result), sugg: keys(g).filter((k) => k !== 'at'),
    kind: g.kind, stateOpen: g.state === 'open', jobId: g.jobId === rw.j.id, label: g.label === '更口语',
    delta: rw.deltas.length > 0, newText: typeof g.newText === 'string' && g.newText.trim().length > 0,
    partSugg: rw.changed.some((c) => c.what === 'script' && c.id === e1 && c.by === 'ai' && c.part === 'sugg'),
    textKept: flat(sc)[1].text === b1.text,
  });
  // 照改（界面做的事：改正文、origin user、建议 accepted）
  flat(sc)[1].text = g.newText;
  flat(sc)[1].origin = 'user';
  g.state = 'accepted';
  sc = await S.ok('PUT', P(`/scripts/${e1}`), sc);
  assert.equal(flat(sc)[1].text, g.newText);

  // ---------- revise ----------
  const rv = await run('revise', { episodeId: e1, instruction: '节奏再快一点，台词更狠' });
  assert.equal(rv.j.state, 'done', JSON.stringify(rv.j.error));
  sc = await S.ok('GET', P(`/scripts/${e1}`));
  const rvs = sc.suggestions.filter((x) => x.jobId === rv.j.id);
  rec('revise', {
    state: rv.j.state, result: keys(rv.j.result), count: rv.j.result.count === rvs.length && rvs.length >= 1, say: typeof rv.j.result.say === 'string' && rv.j.result.say.length > 0,
    suggKeys: keys(rvs[0]).filter((k) => k !== 'at'), label: rvs.every((x) => x.label === '节奏再快一点，台词更狠'.slice(0, 12)), kinds: rvs.every((x) => ['edit', 'add', 'remove'].includes(x.kind)),
    delta: rv.deltas.length > 0, partSugg: rv.changed.some((c) => c.what === 'script' && c.id === e1 && c.part === 'sugg'),
    textKept: flat(sc)[1].text === g.newText,
  });

  // ---------- review ----------
  const rvw = await run('review', { episodeId: e1 });
  assert.equal(rvw.j.state, 'done', JSON.stringify(rvw.j.error));
  sc = await S.ok('GET', P(`/scripts/${e1}`));
  const nts = sc.notes.filter((x) => x.jobId === rvw.j.id);
  rec('review', {
    state: rvw.j.state, result: keys(rvw.j.result), count: rvw.j.result.count === nts.length, max8: nts.length <= 8 && nts.length >= 1,
    noteKeys: keys(nts[0]),
    quoteOk: nts.every((n) => !n.quote || flat(sc).find((x) => x.id === n.beatId)?.text.includes(n.quote)),
    openOnlyThisJob: sc.notes.filter((n) => n.state === 'open').every((n) => n.jobId === rvw.j.id),
    delta: rvw.deltas.length > 0, partSugg: rvw.changed.some((c) => c.what === 'script' && c.id === e1 && c.part === 'sugg'),
  });
  // 再审一遍：原来 open 的批注被换掉
  const rvw2 = await run('review', { episodeId: e1 });
  sc = await S.ok('GET', P(`/scripts/${e1}`));
  shape.review.replacesOpen = sc.notes.filter((n) => n.state === 'open').every((n) => n.jobId === rvw2.j.id);

  // ---------- 15 节第 10 条：锁着的条、没写的集 ----------
  const lockSc = await S.ok('GET', P(`/scripts/${e2}`));
  flat(lockSc)[0].locked = true;
  await S.ok('PUT', P(`/scripts/${e2}`), lockSc);
  const lockErr = await run('rewrite', { episodeId: e2, beatId: flat(lockSc)[0].id, label: '更短', instruction: '' });
  const noScript = await run('revise', { episodeId: e3, instruction: '快一点' });
  rec('errors', {
    locked: [lockErr.j.state, lockErr.j.error?.message], unwritten: [noScript.j.state, noScript.j.error?.message],
  });
  assert.equal(lockErr.j.error?.message, '这一条锁着，先解锁再让 AI 改');
  assert.equal(noScript.j.error?.message, '这一集还没写，先写出来再改');

  // ---------- 定稿第 1 集 → 再 write 被跳过；rewrite/revise/review 报错 ----------
  sc = await S.ok('GET', P(`/scripts/${e1}`));
  sc = await S.ok('PUT', P(`/scripts/${e1}`), { ...sc, status: 'final' });
  const finalRev = sc.rev;
  const wf = await run('write', { episodeIds: [e1] });
  const fe = [];
  for (const [type, params] of [['rewrite', { episodeId: e1, beatId: flat(sc)[0].id, label: '更短', instruction: '' }], ['revise', { episodeId: e1, instruction: '' }], ['review', { episodeId: e1 }]]) {
    const r = await run(type, params);
    fe.push([r.j.state, r.j.error?.message]);
  }
  const afterFinal = await S.ok('GET', P(`/scripts/${e1}`));
  assert.equal(afterFinal.rev, finalRev, '定稿后 AI 没碰过');
  rec('final', {
    write: [wf.j.state, wf.j.result?.written?.length, wf.j.result?.failed?.[0]?.episodeId === e1, typeof wf.j.result?.failed?.[0]?.message],
    others: fe, untouched: afterFinal.rev === finalRev,
  });
  assert.deepEqual(wf.j.result.written, []);
  assert.equal(wf.j.result.failed[0].episodeId, e1);
  for (const [st, msg] of fe) { assert.equal(st, 'error'); assert.equal(msg, '这一集已经定稿，先取消定稿'); }
  const hist = await S.ok('GET', P(`/scripts/${e1}/history`));
  rec('history', Array.isArray(hist));

  // ---------- 导出三种 ----------
  const exp = {};
  for (const format of ['review', 'pipeline', 'text']) {
    const r = await S.ok('POST', P('/export'), { format, from: 1, to: 2, onlyFinal: false, withSec: true, withSrc: true });
    assert.ok(r.files.length >= 1, `${format}：有文件`);
    // 页面不下载、后台也不发文件：导好的文件就在导出文件夹里
    const first = { data: await fsp.readFile(path.join(r.dir, r.files[0].name)) };
    assert.ok(first.data.length > 0, `${format}：文件在导出文件夹里`);
    if (format === 'review') {
      const chk = await checkDocx(first.data);
      assert.ok(chk.ok, `审稿 docx 自查：${chk.errors?.join('；')}`);
      assert.match(r.files[0].name, /_第1-2集_审稿\.docx$/);
    } else if (format === 'pipeline') {
      assert.match(r.files[0].name, /_流水线\.txt$/);
      const txt = first.data.toString('utf8');
      assert.ok(txt.includes('梗概：') && txt.includes('正文') && !/【\d+】/.test(txt), '流水线：有梗概、正文，没有条号');
      const docs = r.files.filter((f) => f.name.endsWith('.docx'));
      assert.equal(docs.length, 2, '流水线：每集一个 docx');
      for (const f of docs) assert.ok((await checkDocx(await fsp.readFile(path.join(r.dir, f.name)))).ok);
    } else {
      const txt = first.data.toString('utf8');
      assert.ok(txt.includes('第1集') || txt.includes('第 1 集') || /第\d+集｜/.test(txt));
      const parsed = parseEpisodeText(txt.split(/\n\n\n/)[0]);
      assert.ok(parsed.scenes.flatMap((x) => x.beats).length >= 6, '纯文本能读回来');
    }
    exp[format] = r.files.length;
  }
  const proj = await S.ok('GET', P(''));
  assert.equal(proj.progress.step, 5, '导出过 → 第 5 步');
  rec('export', { formats: Object.keys(exp), step: proj.progress.step });

  // ---------- 删项目 ----------
  assert.equal(sse.evs.filter((e) => e.event === 'delta').length, 0, '12-14 起整条流程不推 delta');
  sse.close();
  await S.ok('DELETE', P(''));
  const gone = await waitFor(async () => (await S.call('GET', P(''))).status === 404, 10000, '项目删掉');
  assert.ok(gone);
  const list = await S.ok('GET', '/api/projects');
  assert.ok(!list.some((p) => p.id === pid), '书架上没有了');
  const trash = await waitFor(async () => { try { return (await fsp.readdir(path.join(S.TMP, 'trash'))).length > 0; } catch { return false; } }, 10000, '进了回收站');
  rec('delete', !!trash);
  return shape;
}

describe('全流程（接口层）：真任务和演示任务对外一致', () => {
  const shapes = {};
  for (const [tag, env] of [['devsim', { WB_DEVSIM: '1', DEVSIM_FAST: '1' }], ['real', {}]]) {
    test(`${tag === 'real' ? '真任务（server/ai/stages + 演示引擎）' : '演示任务（WB_DEVSIM=1）'}：从导入到删项目走通`, async () => {
      const S = await startServer(env, tag);
      try {
        if (tag === 'real') assert.ok(!S.logs.join('').includes('演示任务已启用'), '真任务模式不该加载演示任务');
        shapes[tag] = await runFlow(S);
      } catch (e) {
        e.message += '\n--- 服务日志 ---\n' + S.logs.join('').slice(-2000);
        throw e;
      } finally {
        await S.stop();
      }
    });
  }
  test('两种服务记下的形状一样（规格 11.2 那张表逐格）', () => {
    assert.ok(shapes.devsim && shapes.real, '两边都跑完了');
    for (const k of Object.keys(shapes.devsim)) assert.deepEqual(shapes.real[k], shapes.devsim[k], `「${k}」这一步两边不一样`);
    assert.deepEqual(Object.keys(shapes.real).sort(), Object.keys(shapes.devsim).sort());
    if (process.env.E2E_DUMP) console.log(JSON.stringify(shapes.real));
  });
});

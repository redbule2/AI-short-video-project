// 小说改编交给软件的 AI 任务（12-14 起，R1–R11）：真的本机服务（.agents\skills\annotate-live\server.js，带着改编的后台子进程），一轮一轮走它的 /api/job。
// 测：
//   1. 假通道：通读 6 章 → 分集 → 写第 1、2 集，每一轮都是本机服务里的一件「改编」（渠道 mock，模型、深度照页面选的），
//      一轮一个文件夹（项目\.改编\历史记录\AI任务\<时间>_改编，里面有任务书、答卷），临时的任务书都读走删了；估算照渠道的分档说几轮。
//   2. 给我提示词：本机服务那件等你交（不开窗口、不动剪贴板）；对话名【书名 · 查钩子 · 第a–b集】（话的头一行、页面看的 job.round.名 是同一个）；
//      经 POST /api/job/<号>?reply 先贴一份格式不对的 → 本机服务说「没按要的格式」、页面 job.round.格式错 照实说、接着等；改好再贴 → 做完，结论写进大纲。
//   3. 取消：改编任务停了，交出去的那一件在本机服务里也停了。
//   4. 暂停：手上这一轮做完就「已暂停」，暂停着不再交新的一轮；继续以后接着交，做完。
//   5. 本机服务重开（改编的后台跟着重开）：任务「上次没跑完，点继续」、记着上回那一轮；点继续接着等同一件（不新开文件夹），贴回回复就做完。
//   6. 书架只认书：历史记录（AI 任务的文件夹、本机服务的任务清单）、.交给AI 都不当成书。
// 跑法：bash 阶段3-联调/run-suite.sh 通用工具/测试/改编工作台/交给AI.service.test.mjs
// 本机服务用 tools/app-service.mjs 的 createService：临时的总文件夹，端口在 8890–8899 里从下往上挑空着的（服务并入 用 8880–8889；不碰 8766）；
// 带假通道 mock（ANTOU_MOCK_DIR，答卷由改编的后台每一轮先写好）、假的 codex-chat（ANTOU_CODEX_CHAT）。改编的任务只选「假的」和「给我提示词」：
// 一件真的 AI 都不叫，回复由测试贴回去。停服务只按 PID 关自己开的那一个（后台子进程跟着退，不用 taskkill /T）。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createService, pickPort, SERVICE_JS, sleep } from './tools/app-service.mjs';

const MISSING = fs.existsSync(SERVICE_JS) ? false : `找不到本机服务：${SERVICE_JS}`;
const TMP = path.join(os.tmpdir(), 'gzt-tests', `ai-svc-${process.pid}`);
const SELF = '自己交给 AI';
const A = { 'X-Antou': '1' };
const flat = (s) => (s?.scenes || []).flatMap((sc) => sc.beats || []);

async function waitFor(fn, ms = 30000, what = '条件') {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`等太久了：${what}`);
    await sleep(50);
  }
}

// 开本机服务：挑中的端口被别人抢先占了就换一个（最多三回）
async function startSvc() {
  let last = null;
  for (let tries = 0; tries < 3; tries++) {
    const port = await pickPort([8890, 8899]);
    const svc = createService({ dir: TMP, port, env: { ANTOU_MOCK_MS: '150' } });
    try { fs.writeFileSync(svc.log, ''); } catch { /* 还没有 */ }
    try {
      await svc.start();
      return svc;
    } catch (e) {
      last = e;
      await svc.stop().catch(() => {});
      const log = fs.existsSync(svc.log) ? fs.readFileSync(svc.log, 'utf8') : '';
      if (!/EADDRINUSE|已经被占了/.test(log)) break;   // 不是端口被占：不再换（本机服务自己说「端口 N 已经被占了」）
    }
  }
  throw last;
}

describe('小说改编交给软件的 AI 任务（真的本机服务、假通道和给我提示词）', { skip: MISSING }, () => {
  let svc;
  let pid;
  let TITLE;
  const P = (p) => `/api/projects/${pid}${p}`;
  const G = (method, url, body) => svc.api(method, url, body);   // 改编的后台（经本机服务的 /api/adapt/…）
  // 本机服务自己的接口（/api/job…）：回复是纯文字，别的是 JSON
  async function S(method, url, body) {
    const text = typeof body === 'string';
    const r = await fetch(svc.base + url, {
      method,
      headers: { ...A, ...(body != null ? { 'Content-Type': text ? 'text/plain; charset=utf-8' : 'application/json' } : {}) },
      body: body == null ? undefined : text ? body : JSON.stringify(body),
    });
    const t = await r.text();
    if (!r.ok) throw Object.assign(new Error(`${method} ${url} → ${r.status} ${t}`), { status: r.status });
    return JSON.parse(t);
  }
  const jobOf = async (id) => (await G('GET', P('/jobs'))).jobs.find((j) => j.id === id);
  const finish = (id, ms = 90000) => waitFor(async () => { const j = await jobOf(id); return ['done', 'error', 'canceled'].includes(j?.state) && j; }, ms, `改编任务 ${id} 结束`);
  const start = (type, params, ai) => G('POST', P('/jobs'), { type, params, ...ai });
  const jobsOf = async () => (await S('GET', '/api/job?p=' + encodeURIComponent('.改编'))).jobs;   // 本机服务里小说改编的那几件
  const taskDirs = () => {
    const base = path.join(svc.data, '历史记录', 'AI任务');
    return fs.existsSync(base) ? fs.readdirSync(base).filter((d) => /^\d{8}-\d{6}_改编$/.test(d)).sort() : [];
  };
  const waiting = (id) => waitFor(async () => { const j = await jobOf(id); return j?.round?.方式 === 'self' && j.round.等 === '你' && j; }, 30000, '这一轮交给你了');
  // 钩子链的回复：每一集（第 2 集起）都接上了
  const linksReply = async () => {
    const plan = await G('GET', P('/plan'));
    return `【第1份】\n${JSON.stringify({ results: plan.episodes.slice(1).map((e) => ({ no: e.no, ok: true, note: '' })) })}\n`;
  };

  before(async () => {
    fs.mkdirSync(TMP, { recursive: true });
    svc = await startSvc();
    const imp = await G('POST', '/api/projects/sample');
    pid = imp.project.id;
    TITLE = imp.project.title;
  });
  after(async () => {
    await svc?.stop().catch(() => {});
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  test('健康检查说接上了本机服务；估算照渠道的分档说几轮', async () => {
    const h = await G('GET', '/api/health');
    assert.equal(h.linked, true);
    assert.equal('engine' in h, false);
    const est = async (q) => G('GET', '/api/estimate?' + new URLSearchParams({ pid, ...q }));
    const w1 = await est({ type: 'write', count: '7', 渠道: 'codex' });
    assert.equal(w1.rounds, 3, 'Codex 一轮连写 3 集：7 集分 3 轮');
    assert.match(w1.note, /^分 3 轮交给 AI，大约 \d+(–\d+)? 分钟$/);
    assert.equal((await est({ type: 'write', count: '7', 渠道: 'mock' })).rounds, 4, '假通道一轮 2 集');
    assert.equal((await est({ type: 'write', count: '7' })).rounds, 1, '没说渠道：照给我提示词（一轮 8 集）');
  });

  test('假通道：通读 6 章 → 分集 → 写第 1、2 集，一轮一轮都是本机服务里的一件「改编」（渠道 mock），一轮一个文件夹', async () => {
    assert.equal(TITLE, '雾港来信');
    const rd = await start('read', { scope: 'first', count: 6 }, { 渠道: 'mock', 模型: 'mock-a', 深度: 'high' });
    assert.deepEqual(rd.ai, { 渠道: 'mock', 模型: 'mock-a', 深度: 'high' }, '开任务时页面「AI 用」选的跟着任务走');
    const r1 = await finish(rd.id);
    assert.equal(r1.state, 'done', JSON.stringify(r1.error));
    assert.ok(r1.result.read >= 1 && r1.result.failed.length === 0, JSON.stringify(r1.result));
    assert.equal(r1.round?.渠道, 'mock');
    assert.equal(r1.round.状态, '做完');
    assert.match(r1.round.名, /^雾港来信 · 整理档案 · /, '最后一轮是整理档案');
    const afterRead = await jobsOf();
    assert.ok(afterRead.length >= 3, `通读 + 整理档案至少 3 轮，实际 ${afterRead.length}`);
    assert.ok(afterRead.some((j) => /^通读 · 第\d+(–\d+)?章$/.test(j.标题)), afterRead.map((j) => j.标题).join('｜'));
    assert.ok(afterRead.some((j) => /^整理档案 · /.test(j.标题)));
    for (const j of afterRead) {
      assert.equal(j.渠道, 'mock', j.标题);
      assert.equal(j.模型, 'mock-a', '模型照页面选的交给本机服务');
      assert.equal(j.深度, 'high', '深度照页面选的交给本机服务');
    }
    const cards = await G('GET', P('/cards'));
    assert.ok(cards.cards.length >= 1);

    const pl = await finish((await start('plan', { mode: 'new', count: 'auto', episodeSec: 120, requirements: '' }, { 渠道: 'mock' })).id);
    assert.equal(pl.state, 'done', JSON.stringify(pl.error));
    const plan = await G('GET', P('/plan'));
    assert.ok(plan.episodes.length >= 2, `分出 ${plan.episodes.length} 集`);
    const [e1, e2] = plan.episodes.map((e) => e.id);
    const wr = await finish((await start('write', { episodeIds: [e1, e2] }, { 渠道: 'mock' })).id);
    assert.equal(wr.state, 'done', JSON.stringify(wr.error));
    assert.deepEqual(wr.result.written, [e1, e2]);
    for (const e of [e1, e2]) {
      const s = await G('GET', P(`/scripts/${e}`));
      assert.ok(flat(s).length >= 6 && flat(s).every((b) => b.text.trim()), `${e}：存下的剧本有正文`);
      assert.equal(s.aiRef?.engine, 'mock', '剧本页「参考了什么」记着交给的渠道');
    }
    const all = await jobsOf();
    assert.equal(all.filter((j) => j.标题 === '写剧本 · 第1–2集').length, 1, '连着的两集一轮交（假通道一轮最多 2 集）：' + all.map((j) => j.标题).join('｜'));
    assert.ok(all.some((j) => /^分集 · 第\d+(–\d+)?章$/.test(j.标题)));
    for (const j of all) {
      assert.equal(j.事, '改编');
      assert.equal(j.项目, '.改编');
      assert.equal(j.渠道, 'mock');
      assert.equal(j.状态, '做完', `${j.标题}：${j.错误 || ''}`);
      assert.match(j.记录, /^项目\/\.改编\/历史记录\/AI任务\/\d{8}-\d{6}_改编$/);
      const d = path.join(svc.root, ...j.记录.split('/'));
      assert.ok(fs.readFileSync(path.join(d, '任务书.md'), 'utf8').startsWith('# 小说改编 · '), j.记录);
      assert.match(fs.readFileSync(path.join(d, '答卷.md'), 'utf8'), /^【第1份】/m);
    }
    assert.equal(taskDirs().length, all.length, '一轮一个文件夹');
    const tmp = path.join(svc.data, '.交给AI');
    assert.deepEqual(fs.existsSync(tmp) ? fs.readdirSync(tmp) : [], [], '临时的任务书都被本机服务读走删了');
  });

  test('给我提示词：本机服务那件等你交；对话名【书名 · 查钩子 · 第a–b集】；贴回格式不对的 → 格式错照实说、接着等；改好再贴 → 做完', async () => {
    let plan = await G('GET', P('/plan'));
    if (plan.episodes.slice(1).some((e) => !e.pickup)) {   // 每一集都有「接」：钩子链一对不落
      for (const e of plan.episodes.slice(1)) if (!e.pickup) e.pickup = '紧接上一集的钩子往下演。';
      plan = await G('PUT', P('/plan'), plan);
    }
    const nos = plan.episodes.slice(1).map((e) => e.no);
    const which = nos.length > 1 ? `第${nos[0]}–${nos.at(-1)}集` : `第${nos[0]}集`;
    const want = `${TITLE} · 查钩子 · ${which}`;
    const dirs0 = taskDirs();
    const lk = await start('links', {}, { 渠道: SELF });
    assert.deepEqual(lk.ai, { 渠道: SELF });
    const w = await waiting(lk.id);
    const rid = w.round.id;
    assert.equal(w.round.渠道, SELF);
    const sj = await S('GET', `/api/job/${rid}`);
    assert.equal(sj.事, '改编');
    assert.equal(sj.渠道, SELF);
    assert.equal(sj.状态, '在做');
    assert.deepEqual(sj.交给, { 方式: 'self', 等: '你' });
    const msg = await S('GET', `/api/job/${rid}?msg`);
    assert.equal(msg.对话名, want, '对话名：书名 · 做什么 · 哪一样');
    assert.equal(w.round.名, want, '页面看的对话名和话的头一行是同一个');
    assert.ok(msg.话.startsWith(`【${want}】先给这个对话改名`), msg.话.split('\n')[0]);
    assert.equal(msg.方式, 'self');
    const roundDir = path.dirname(msg.回复);
    assert.equal(path.dirname(roundDir), path.join(svc.data, '历史记录', 'AI任务'), '回复写进这一轮的文件夹');
    assert.ok(msg.话.includes(path.join(roundDir, '任务书.md')), '话里说读哪份任务书');

    const bad = await S('POST', `/api/job/${rid}?reply`, '【第1份】\n这不是 JSON\n');
    assert.equal(bad.格式错, '没按要的格式：【第1份】的 JSON 读不了');
    const g1 = await waitFor(async () => { const j = await jobOf(lk.id); return j?.round?.格式错 && j; }, 15000, '页面看到格式错');
    assert.equal(g1.round.格式错, '没按要的格式：【第1份】的 JSON 读不了');
    assert.equal(g1.state, 'running', '接着等 AI 改好');

    const good = await S('POST', `/api/job/${rid}?reply`, await linksReply());
    assert.equal(good.格式错, '');
    assert.equal(good.状态, '做完');
    const done = await finish(lk.id);
    assert.equal(done.state, 'done', JSON.stringify(done.error));
    assert.equal(done.round.id, rid);
    assert.equal(done.round.格式错, '');
    assert.equal(done.round.状态, '做完');
    const plan2 = await G('GET', P('/plan'));
    assert.ok(plan2.episodes.every((e) => e.link?.state === 'ok'), '贴回来的结论写进了大纲');
    assert.equal(taskDirs().length, dirs0.length + 1, '这一轮一个文件夹');
    assert.match(fs.readFileSync(path.join(roundDir, '答卷.md'), 'utf8'), /"results"/, '答卷是改好的那一份');
  });

  test('取消：改编任务停了，交出去的那一件在本机服务里也停了', async () => {
    const c = await start('links', {}, { 渠道: SELF });
    const w = await waiting(c.id);
    await G('POST', `/api/jobs/${c.id}/cancel`);
    assert.equal((await finish(c.id)).state, 'canceled');
    const sj = await waitFor(async () => { const j = await S('GET', `/api/job/${w.round.id}`); return j.状态 === '停了' && j; }, 15000, '本机服务那一件停了');
    assert.equal(sj.错误, '你点了停');
  });

  test('暂停：手上这一轮做完就「已暂停」，暂停着不再交新的一轮；继续以后接着交，做完', async () => {
    const chaps = (await G('GET', P('/chapters'))).chapters.filter((c) => !c.hidden);
    assert.ok(chaps.length >= 12);
    const n0 = (await jobsOf()).length;
    const rd = await start('read', { scope: 'range', from: chaps[6].id, to: chaps[11].id }, { 渠道: 'mock' });
    await waitFor(async () => (await jobOf(rd.id))?.round?.id, 20000, '交出去头一轮');
    await G('POST', `/api/jobs/${rd.id}/pause`);
    const p = await waitFor(async () => { const j = await jobOf(rd.id); return j?.state === 'paused' && j.progress.note === '已暂停' && j; }, 30000, '已暂停');
    assert.equal(p.state, 'paused');
    const list1 = await jobsOf();
    assert.deepEqual(list1.filter((j) => ['排队', '在做'].includes(j.状态)).map((j) => j.标题), [], '手上那一轮做完了');
    assert.ok(list1.length > n0);
    await sleep(1500);
    assert.equal((await jobsOf()).length, list1.length, '暂停着不交新的一轮');
    await G('POST', `/api/jobs/${rd.id}/resume`);
    const d = await finish(rd.id);
    assert.equal(d.state, 'done', JSON.stringify(d.error));
    assert.ok((await jobsOf()).length > list1.length, '继续以后接着交');
  });

  test('本机服务重开（改编的后台跟着重开）：「继续」接着等上回那一轮（同一个号、不新开文件夹），贴回回复就做完', async () => {
    const l2 = await start('links', {}, { 渠道: SELF });
    const w = await waiting(l2.id);
    const rid = w.round.id;
    const dirs0 = taskDirs();
    await sleep(1000);   // 改编的后台隔 300 毫秒存一次任务（job.round 跟着存）
    await svc.stop();
    await svc.start();
    const pj = await waitFor(async () => { const j = await jobOf(l2.id); return j?.state === 'paused' && j; }, 20000, '重开以后暂停着');
    assert.equal(pj.progress.note, '上次没跑完，点继续');
    assert.equal(pj.round?.id, rid, '记着上回那一轮');
    await waitFor(async () => {
      try { const j = await S('GET', `/api/job/${rid}`); return j.状态 === '在做' && j.交给?.等 === '你'; } catch { return false; }
    }, 20000, '本机服务重开以后接着等那一件（同一个号）');
    await G('POST', `/api/jobs/${l2.id}/resume`);
    await sleep(1200);   // 改编的后台接上那一件（凑齐的那一会儿 + 问一回）
    await S('POST', `/api/job/${rid}?reply`, await linksReply());
    const done = await finish(l2.id, 60000);
    assert.equal(done.state, 'done', JSON.stringify(done.error));
    assert.equal(done.round.id, rid, '还是上回那一轮');
    assert.deepEqual(taskDirs(), dirs0, '没有新开一轮');
    const same = (await jobsOf()).filter((j) => j.id === rid);
    assert.equal(same.length, 1);
    assert.equal(same[0].状态, '做完');
  });

  test('书架只认书：历史记录（AI 任务的文件夹、本机服务的任务清单）、.交给AI 都不当成书；交出去的都是假通道或给我提示词', async () => {
    const list = await G('GET', '/api/projects');
    assert.deepEqual(list.map((p) => p.id), [pid]);
    assert.ok(list.every((p) => !p.broken));
    assert.ok(fs.existsSync(path.join(svc.data, '历史记录', 'AI任务', '任务清单.json')), '本机服务的任务清单也在这儿');
    const all = await jobsOf();
    assert.ok(all.length >= 8);
    assert.deepEqual([...new Set(all.map((j) => j.渠道))].sort(), [SELF, 'mock'].sort());
    for (const j of all) assert.ok(['做完', '停了'].includes(j.状态), `${j.标题}：${j.状态} ${j.错误 || ''}`);
  });
});

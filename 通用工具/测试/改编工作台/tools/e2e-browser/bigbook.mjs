// I1 联调：大书压一压（400 章、约 100 万字；真任务 server/ai/stages + 演示引擎）。
// 一句话跑法（在软件目录下，就是 通用工具 的上一层）：node 通用工具/测试/改编工作台/tools/e2e-browser/bigbook.mjs
//   可选 --chapters=400 --port=<本机服务端口，默认 8880–8899 里空着的> --chrome=<调试端口，默认 9430–9449 里空着的> --keep
// 做的事：开桌面软件的本机服务（../app-service.mjs）→ 现编一本书 → 导入 → 通读全部 → 档案 → 出前 60 章的分集 → 写前 3 集；
//        记每步用时、后台子进程的内存峰值；再开无界面 Chrome（不许下载）量原著页、章节卡页签、章节尺的打开 / 滚动 / 筛选用时。
//        结果打在屏幕上，也写进系统临时目录 gzt-tests/I1-shots/bigbook.json。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TMP_ROOT, sleep, createService, createBrowser, pickPort, parseOpts, SERVICE_PORTS, CHROME_PORTS } from './driver.mjs';

const opts = parseOpts();
const N = Number(opts.chapters || 400);
const SHOTS = path.join(TMP_ROOT, 'I1-shots');
fs.mkdirSync(SHOTS, { recursive: true });
const TMP = fs.mkdtempSync(path.join(TMP_ROOT, 'I1-bigbook-'));

// ---------- 现编一本书 ----------
let seed = 7;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed >>> 8) % n; };   // 低位周期很短，取高位
const pick = (a) => a[rnd(a.length)];
const WHO = ['沈砚', '顾青禾', '老周', '阿蛮', '韩七', '陆知秋', '苏掌柜', '小满'];
const WHERE = ['渡口', '盐仓', '城隍庙', '药铺后院', '码头的货栈', '旧城墙下', '茶楼二层', '河堤'];
const DO = ['压低了声音', '把灯吹灭了', '回头看了一眼', '攥紧了袖子里的信', '半天没说话', '笑了一下', '把门闩上', '往火盆里添了块炭'];
const SAY = ['这事不能让第三个人知道。', '你来晚了。', '东西还在不在？', '我早就说过，他靠不住。', '今晚走，明天就来不及了。', '账本上少了三页。', '你怕什么？', '先别声张。'];
const VOL = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
function chapterText(i) {
  const ps = [];
  let len = 0;
  while (len < 2450) {
    const a = pick(WHO); const b = pick(WHO.filter((x) => x !== a));
    const p = rnd(3) === 0
      ? `“${pick(SAY)}”${a}对${b}说。${b}${pick(DO)}，过了一会儿才答：“${pick(SAY)}”`
      : `第${i}章里，${a}在${pick(WHERE)}${pick(DO)}。${b}跟在后头，${pick(DO)}。天色一点点暗下来，${pick(WHERE)}那边传来几声狗叫。`;
    ps.push('　　' + p); len += p.length;
  }
  return ps.join('\n');
}
const lines = ['大书压测', '作者：测试', ''];
for (let i = 1; i <= N; i++) {
  if ((i - 1) % 50 === 0) lines.push('', `第${VOL[Math.floor((i - 1) / 50)] || (Math.floor((i - 1) / 50) + 1)}卷　河上`, '');
  lines.push(`第${i}章　${pick(WHERE)}的${pick(['夜', '雨', '信', '账', '灯', '人'])}`, '', chapterText(i), '');
}
const book = lines.join('\n');

const env = { MOCK_DELAY_MS: '0', MOCK_CALL_MS: '0' };
const server = createService({ dir: TMP, port: await pickPort(SERVICE_PORTS, opts.port), env });
const out = { chapters: N, chars: book.length, steps: {}, ui: {} };
let peak = 0;
let child = null;   // 改编的后台子进程（书在它那儿）：量它的内存
const rss = () => {
  if (!child) return 0;
  try {
    const csv = execFileSync('tasklist', ['/FI', `PID eq ${child}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
    const kb = Number((/"([\d,.]+) K"/.exec(csv)?.[1] || '0').replace(/[,.]/g, ''));
    return Math.round(kb / 1024);
  } catch { return 0; }
};
const timer = setInterval(() => { peak = Math.max(peak, rss()); }, 500);
const P = (pid, p) => `/api/projects/${pid}${p}`;
async function runJob(pid, type, params) {
  const t0 = Date.now();
  const j = await server.api('POST', P(pid, '/jobs'), { type, params, 渠道: 'mock' });   // 交给假通道（不带渠道时后台照「给我提示词」等人）
  for (;;) {
    await sleep(300);
    const cur = (await server.api('GET', P(pid, '/jobs'))).jobs.find((x) => x.id === j.id);
    if (['done', 'error', 'canceled'].includes(cur.state)) {
      const ms = Date.now() - t0;
      out.steps[type] = { state: cur.state, ms, result: cur.result && JSON.stringify(cur.result).slice(0, 200), error: cur.error?.message, rssMB: rss() };
      console.log(`${type}：${cur.state}，${(ms / 1000).toFixed(1)} 秒，后台内存 ${out.steps[type].rssMB} MB`);
      return cur;
    }
  }
}

let B = null;
let code = 0;
// 量一段操作时页面 JS 把时间花在哪（CPU 采样，按函数合计自身用时，取前几名）
// 页面里自己量：改地址 → 等到 sel 出现（不含驱动的轮询和等待）
const hashOpen = (hash, sel, min = 1) => B.eval(`new Promise((res) => { const t = performance.now(); location.hash = ${JSON.stringify(hash)};
  const tick = () => { if (document.querySelectorAll(${JSON.stringify(sel)}).length >= ${min}) res(Math.round(performance.now() - t)); else if (performance.now() - t > 30000) res(-1); else requestAnimationFrame(tick); }; tick(); })`);
async function hot(fn) {
  await B.send('Profiler.enable'); await B.send('Profiler.setSamplingInterval', { interval: 500 }); await B.send('Profiler.start');
  await fn();
  const { profile } = await B.send('Profiler.stop');
  const self = new Map(); const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples.forEach((id, i) => { const n = byId.get(id); const cf = n.callFrame; const k = (cf.functionName || '(匿名)') + ' ' + cf.url.replace(/^.*\/js\//, '') + ':' + (cf.lineNumber + 1); self.set(k, (self.get(k) || 0) + (profile.timeDeltas[i] || 0)); });
  return [...self].filter(([k]) => !/^\((idle|program|garbage collector)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, us]) => k + ' ' + Math.round(us / 1000) + 'ms');
}
// 这一页打开时最慢的几个请求（看时间花在哪）
const slowest = async () => B.eval(`performance.getEntriesByType('resource').filter((e) => e.name.includes('/api/')).sort((a, b) => b.duration - a.duration).slice(0, 4).map((e) => e.name.replace(location.origin, '') + ' ' + Math.round(e.duration) + 'ms ' + Math.round(e.transferSize / 1024) + 'KB')`);
try {
  await server.start();
  child = await server.childPid();
  console.log(`书：${N} 章，${book.length.toLocaleString()} 字，${(Buffer.byteLength(book) / 1048576).toFixed(1)} MB；后台子进程 ${child}`);
  let t0 = Date.now();
  const r = await server.fetch('/api/projects/import?name=' + encodeURIComponent('大书压测.txt'), { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from(book, 'utf8') });
  const imp = await r.json();
  if (!r.ok) throw new Error('导入失败：' + JSON.stringify(imp));
  const pid = imp.project.id;
  out.steps.import = { ms: Date.now() - t0, chapters: imp.chapters.count, rssMB: rss() };
  console.log(`导入：${imp.chapters.count} 章，${out.steps.import.ms} ms`);
  const chs = (await server.api('GET', P(pid, '/chapters'))).chapters.filter((c) => !c.hidden);
  const read = await runJob(pid, 'read', { scope: 'rest' });
  if (read.state !== 'done') throw new Error('通读没读完');
  const cards = await server.api('GET', P(pid, '/cards'));
  out.steps.read.cards = cards.cards.length; out.steps.read.missing = cards.missing.length;
  const bible = await server.api('GET', P(pid, '/bible'));
  out.steps.read.bible = { characters: bible.characters.length, arcs: bible.arcs.length, synopsisChars: (bible.synopsis || '').length };
  await runJob(pid, 'bible', {});
  await runJob(pid, 'plan', { mode: 'new', count: 'auto', episodeSec: 120, from: chs[0].id, to: chs[59].id, requirements: '' });
  const plan = await server.api('GET', P(pid, '/plan'));
  out.steps.plan.episodes = plan.episodes.length;
  out.steps.plan.lastChapter = Math.max(...plan.episodes.flatMap((e) => e.chapters.map((id) => chs.findIndex((c) => c.id === id) + 1)));
  await runJob(pid, 'write', { episodeIds: plan.episodes.slice(0, 3).map((e) => e.id) });
  out.steps.write.beats = await Promise.all(plan.episodes.slice(0, 3).map(async (e) => (await server.api('GET', P(pid, `/scripts/${e.id}`))).scenes.flatMap((s) => s.beats).length));

  // ---------- 界面 ----------
  B = await createBrowser({ port: await pickPort(CHROME_PORTS, opts.chrome), profile: path.join(TMP, 'chrome') });
  await B.viewport(1480, 900);
  const ui = out.ui;
  t0 = Date.now();
  await B.goto(`${server.page}#/p/${pid}/source`);
  await B.waitFor(`document.querySelectorAll('.ch-row').length >= ${N}`, { timeout: 30000, what: '原著页 400 行' });
  ui.sourceOpenMs = Date.now() - t0;
  ui.sourceSlow = await slowest();
  ui.sourceRows = await B.eval(`document.querySelectorAll('.ch-row').length`);
  ui.sourceScroll = await B.eval(`(async () => {
    const el = document.querySelector('.ch-list').closest('.col') ; const sc = [el, ...el.querySelectorAll('*')].find((x) => x.scrollHeight > x.clientHeight + 10 && getComputedStyle(x).overflowY !== 'visible');
    const fr = []; let last = performance.now();
    for (let i = 0; i <= 30; i++) { sc.scrollTop = sc.scrollHeight * i / 30; await new Promise((r) => requestAnimationFrame(r)); const n = performance.now(); fr.push(n - last); last = n; }
    sc.scrollTop = 0; return { frames: fr.length, maxFrameMs: Math.round(Math.max(...fr)), avgFrameMs: Math.round(fr.reduce((a, b) => a + b, 0) / fr.length) };
  })()`);
  ui.sourceFilter = await B.eval(`(async () => {
    const inp = document.querySelector('input[placeholder^="找章节"]'); const res = {};
    for (const q of ['3', '渡口', '第 399 章', '']) { const t = performance.now(); inp.value = q; inp.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => requestAnimationFrame(r));
      res[q || '清空'] = { ms: Math.round(performance.now() - t), shown: [...document.querySelectorAll('.ch-row')].filter((x) => !x.hidden && x.offsetParent).length }; }
    return res; })()`);
  t0 = Date.now();
  const lastRow = await B.eval(`(() => { const r = [...document.querySelectorAll('.ch-row')].at(-1); r.scrollIntoView({ block: 'center', behavior: 'instant' }); r.click(); return r.innerText.split('\\n')[0]; })()`);
  await B.waitFor(`/第\\s*${N}\\s*章/.test((document.querySelector('.col--main, main') || document.body).innerText)`, { timeout: 10000, what: '点最后一章正文出来' }).catch(() => null);
  ui.sourceJumpLastMs = Date.now() - t0;
  await B.shot(path.join(SHOTS, 'big-01-source.png'));

  t0 = Date.now();
  ui.cardsHot = await hot(async () => {
    await B.goto(`${server.page}#/p/${pid}/bible`);
    await B.click({ text: '章节卡' });
    await B.waitSel('.digest', { timeout: 30000 });
  });
  ui.cardsTabMs = Date.now() - t0;
  ui.cardsSlow = await slowest();
  ui.cardsShown = await B.eval(`document.querySelectorAll('.digest').length`);
  ui.cardsFoot = await B.eval(`(document.querySelector('.digest')?.parentElement?.parentElement?.innerText || '').split('\\n').filter((x) => /显示|共|还有|再看/.test(x)).slice(-2).join(' / ')`);
  ui.cardsFilter = await B.eval(`(async () => { const inp = document.querySelector('input[placeholder^="找章"]'); const t = performance.now(); inp.value = '399'; inp.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 300)); await new Promise((r) => requestAnimationFrame(r));
    const ms = Math.round(performance.now() - t - 300); const n = document.querySelectorAll('.digest').length; inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true })); return { msAfterDebounce: ms, shown: n }; })()`);
  ui.cardsScroll = await B.eval(`(async () => { const sc = document.scrollingElement; const els = [...document.querySelectorAll('*')].filter((x) => x.scrollHeight > x.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(x).overflowY)); const s = els.sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || sc;
    const fr = []; let last = performance.now(); for (let i = 0; i <= 20; i++) { s.scrollTop = s.scrollHeight * i / 20; await new Promise((r) => requestAnimationFrame(r)); const n = performance.now(); fr.push(n - last); last = n; } s.scrollTop = 0; return { maxFrameMs: Math.round(Math.max(...fr)), scrollHeight: s.scrollHeight }; })()`);
  await B.shot(path.join(SHOTS, 'big-02-cards.png'));

  t0 = Date.now();
  await B.goto(`${server.page}#/p/${pid}/plan`);
  await B.waitSel('.ruler__seg', { timeout: 30000 });
  ui.planOpenMs = Date.now() - t0;
  ui.planSlow = await slowest();
  ui.ruler = await B.eval(`(async () => { const segs = document.querySelectorAll('.ruler__seg'); const r = segs[0].closest('[class*=ruler]').parentElement; const s = [r, ...document.querySelectorAll('.ruler, .ruler *, aside, aside *')].find((x) => x.scrollHeight > x.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(x).overflowY));
    const res = { segs: segs.length, skip: document.querySelectorAll('.ruler__seg.is-skip').length };
    if (s) { const fr = []; let last = performance.now(); for (let i = 0; i <= 20; i++) { s.scrollTop = s.scrollHeight * i / 20; await new Promise((q) => requestAnimationFrame(q)); const n = performance.now(); fr.push(n - last); last = n; } s.scrollTop = 0; res.maxFrameMs = Math.round(Math.max(...fr)); res.scrollHeight = s.scrollHeight; }
    const t = performance.now(); segs[segs.length - 1].click(); await new Promise((q) => requestAnimationFrame(q)); res.clickLastSegMs = Math.round(performance.now() - t); return res; })()`);
  await sleep(600);
  await B.shot(path.join(SHOTS, 'big-03-plan-ruler.png'));
  t0 = Date.now();
  ui.scriptHot = await hot(async () => {
    await B.goto(`${server.page}#/p/${pid}/script/${plan.episodes[0].id}`);
    await B.waitSel('.sc-beat', { timeout: 30000 });
  });
  ui.scriptOpenMs = Date.now() - t0;
  await B.goto(`${server.page}#/`); await B.waitSel('.book');
  ui.inPage = {
    source: await hashOpen(`#/p/${pid}/source`, '.ch-row', N),
    bible: await hashOpen(`#/p/${pid}/bible`, '[role=tab]', 1),
    plan: await hashOpen(`#/p/${pid}/plan`, '.ruler__seg', 1),
    script: await hashOpen(`#/p/${pid}/script/${plan.episodes[0].id}`, '.sc-beat', 1),
  };
  await B.goto(`${server.page}#/p/${pid}/bible`); await B.waitSel('[role=tab]');
  ui.inPage.cardsTab = await B.eval(`new Promise((res) => { const tab = [...document.querySelectorAll('[role=tab]')].find((x) => x.innerText.includes('章节卡')); const t = performance.now(); tab.click();
    const tick = () => { if (document.querySelectorAll('.digest').length >= ${N}) res(Math.round(performance.now() - t)); else if (performance.now() - t > 30000) res(-1); else requestAnimationFrame(tick); }; tick(); })`);
  ui.note = '…OpenMs / cardsTabMs 是驱动从发指令到等到元素的总时间（含 CDP 来回、goto 固定等 0.5 秒、轮询间隔），inPage 是页面里自己量的「改地址/点页签 → 元素画出来」毫秒数';
  ui.scriptSlow = await slowest();
  await B.shot(path.join(SHOTS, 'big-04-script.png'));
  ui.heapMB = await B.eval(`performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null`);
  ui.pageErrors = B.errs.page.length; ui.consoleErrors = B.errs.console.length; ui.failedRequests = B.errs.requests.length;
  if (B.errs.page.length + B.errs.console.length + B.errs.requests.length) ui.errors = [...B.errs.page, ...B.errs.console, ...B.errs.requests].slice(0, 5);
} catch (e) {
  code = 1;
  out.error = String(e.stack || e).slice(0, 600);
  console.log('没跑完：', e.stack || e);
} finally {
  clearInterval(timer);
  out.serverPeakMB = Math.max(peak, rss());
  await B?.close();
  await server.stop();
  fs.writeFileSync(path.join(SHOTS, 'bigbook.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  await sleep(500);
  if (!opts.keep) { try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* */ } }
  else console.log('临时目录留着：', TMP);
}
process.exit(code);

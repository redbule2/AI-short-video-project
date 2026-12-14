// I1 联调：浏览器里像编剧一样从头点到尾（真任务 server/ai/stages + 演示引擎，不带 WB_DEVSIM）。
// 一句话跑法（在软件目录下，就是 通用工具 的上一层）：node 通用工具/测试/改编工作台/tools/e2e-browser/run.mjs
//   可选：--suite=main|risky|wide|skin|app|all（默认 all）  --shots=I1-shots（放系统临时目录 gzt-tests 下）
//         --port=<本机服务端口，默认 8880–8899 里空着的>  --chrome=<调试端口，默认 9430–9449 里空着的>  --keep（留临时目录）  --skip=export（id 里带这些字的步不跑）
// 它会：建临时目录 → 开桌面软件的本机服务（../app-service.mjs；MOCK_DELAY_MS=12、MOCK_CALL_MS=250，像真的在想；书架是空的）→ 起无界面 Chrome（不许下载）→
//       打开 /通用工具/改编工作台/index.html，一步一步点、每步截图（shots 目录，编号按顺序）→ 每步核对页面报错 / 控制台 error / 失败的请求 →
//       打印每一步过没过 → 收掉本机服务（连同后台子进程）和 Chrome。
// 退出码：全部通过 0，有没过的 1。截图要用 Read 看一遍。
import fs from 'node:fs';
import path from 'node:path';
import { TMP_ROOT, sleep, createService, createBrowser, pickPort, parseOpts, SERVICE_PORTS, CHROME_PORTS } from './driver.mjs';
import { MAIN, RISKY, WIDE, SKIN, APP } from './flows.mjs';

const opts = parseOpts();
const SHOTS = path.resolve(TMP_ROOT, String(opts.shots || 'I1-shots'));
const SUITE = String(opts.suite || 'all');
fs.mkdirSync(TMP_ROOT, { recursive: true });
const TMP = fs.mkdtempSync(path.join(TMP_ROOT, 'I1-browser-'));
const env = { MOCK_DELAY_MS: '12', MOCK_CALL_MS: '250', MOCK_FAIL_MARK: '出错' };
const server = createService({ dir: TMP, port: await pickPort(SERVICE_PORTS, opts.port), env });

const report = [];
let failed = 0;
let B = null;
try {
  await server.start();
  B = await createBrowser({ port: await pickPort(CHROME_PORTS, opts.chrome), profile: path.join(TMP, 'chrome') });
  await B.viewport(1480, 900);
  const ctx = { B, server, TMP, SHOTS, base: server.base, page: server.page, env, state: {} };
  const suites = { main: MAIN, risky: RISKY, wide: WIDE, skin: SKIN, app: APP };
  const order = SUITE === 'all' ? ['main', 'risky', 'wide', 'skin', 'app'] : SUITE.split(',');
  const bad = order.filter((x) => !suites[x]);
  if (bad.length) throw new Error('没有这几组：' + bad.join('、') + '（有 ' + Object.keys(suites).join('、') + '）');
  let n = 0;
  // --skip=export,skin-on：id 里带这些字的步跳过（比如不想让它点「导出」）
  const SKIP = opts.skip ? String(opts.skip).split(',').filter(Boolean) : [];
  for (const name of order) {
    for (const st of suites[name]) {
      if (SKIP.some((w) => st.id.includes(w))) { console.log(`- 跳过 ${name}-${st.id}  ${st.title}`); continue; }
      n++;
      const tag = String(n).padStart(2, '0') + '-' + name + '-' + st.id;
      const before = { p: B.errs.page.length, c: B.errs.console.length, r: B.errs.requests.length };
      const t0 = Date.now();
      let ok = true; let note = st.note || ''; let shot = null;
      try {
        const r = await st.run(ctx);
        if (typeof r === 'string') note = r;
      } catch (e) {
        ok = false; note = String(e.message || e).slice(0, 400);
      }
      try { shot = await B.shot(path.join(SHOTS, tag + '.png')); } catch { /* 截不到 */ }
      const newErr = [...B.errs.page.slice(before.p), ...B.errs.console.slice(before.c).filter((x) => !(st.allowConsole && st.allowConsole.test(x))), ...B.errs.requests.slice(before.r)];
      if (newErr.length) { ok = false; note += ' ｜ 报错：' + newErr.join(' ； ').slice(0, 400); }
      if (!ok) failed++;
      report.push({ step: tag, title: st.title, ok, note, ms: Date.now() - t0, shot });
      console.log(`${ok ? '✓' : '✗'} ${tag}  ${st.title}  ${Date.now() - t0} ms${note ? '  —  ' + note : ''}`);
      if (!ok && st.critical) { console.log('关键一步没过，后面的跳过'); break; }
    }
  }
} catch (e) {
  failed++;
  console.log('没跑起来：', e.stack || e);
} finally {
  await B?.close();
  await server.stop();
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify(report, null, 2));
  await sleep(500);
  if (!opts.keep) { try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* Chrome 还占着 */ } }
  else console.log('临时目录留着：', TMP);
}
console.log(failed ? `有 ${failed} 步没过` : '全部通过');
process.exit(failed ? 1 : 0);

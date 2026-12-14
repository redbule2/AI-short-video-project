// 小说改编叫 AI（12-14 起，R1–R11）：一律交给软件的 AI 任务——本机服务的 /api/job，事「改编」（server/交给AI.cjs）。
// 一个改编任务开一个 session：阶段代码同时问的几份（runPool 里同时跑的那几个、连着的几集）凑成「一轮」——
//   写一份任务书（交给AI.cjs 的样子）→ POST /api/job 开一件「改编」（渠道、模型、深度照这个改编任务开的时候页面「AI 用」选的）→
//   每秒看一眼它到哪了，照抄进 job.round（页面照它说交给谁、在哪个对话里、等谁）→
//   做完了读它文件夹里的 答卷.md，照【第N份】拆开，一份一份交回给问的那一处（引擎再照说明书查，不对的下一轮带着原因再问）。
// 一轮最多几份看 CAPS（照「AI 用」选的那个分档）；同一种活才凑一轮（任务书的「要求」只写一回）；凑的时候等 QUIET_MS 让同时问的都到齐。
// 暂停：手上这一轮做完再停，新的一轮等「继续」。取消：手上这一轮也叫停（POST /api/job/<号>?cancel）。
// 服务重开以后点「继续」（取消以后点「再试一次」也一样）：上回那一轮（job.round）还在等 → 接着等（等到最后被停了、没做成，再开一轮）；
//   做完了 → 直接拿它的答卷；别的 → 再开一轮。照每一份的 key（活 + 哪一样）认。
// 试验服务（环境变量 ANTOU_MOCK_DIR）：假通道的一轮开之前，先把各份的假答卷（说明书的 mock）照「回复的格式」写进 <ANTOU_MOCK_DIR>/改编.txt
//   （本机服务的假通道照它交卷），假通道一次只跑一轮，答卷不会串；试验服务上只许用假通道、给我提示词（和装了假 codex-chat 的 Codex），不开真的 AI 窗口。
//   和测试用的假引擎一样认 MOCK_FAIL_MARK：编剧的要求里带这几个字的那一份当场算没答上（看出错的样子）。
// 问它到哪了：头几下问得勤（假通道、小活几百毫秒就做完），之后每 POLL_MS 问一回。
// 本机服务的请求一律带 X-Antou: 1、Host 127.0.0.1:<端口>（端口由 接入.cjs 带进来，不写死）。

import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { EngineError, MESSAGES, abortableSleep } from './engine.mjs';
import { failMarked } from './mock.mjs';

const require = createRequire(import.meta.url);
const Round = require('../交给AI.cjs');

export const SELF = '自己交给 AI';
// 一轮最多几份（12-14 定）：read = 通读几个单元、readChars = 通读这一轮的任务书最多多少字；write = 连着写几集；other = 别的活几份
export const CAPS = Object.freeze({
  codex: Object.freeze({ read: 4, readChars: 32000, write: 3, other: 6 }),
  deepseek: Object.freeze({ read: 6, readChars: 48000, write: 3, other: 8 }),
  self: Object.freeze({ read: 20, readChars: 160000, write: 8, other: 20 }),   // 给我提示词、豆包工作、Claude
  mock: Object.freeze({ read: 3, readChars: Infinity, write: 2, other: 4 }),   // 测试用的假通道
});
export const capsOf = (ch) => CAPS[ch] || CAPS.self;
export const WARM_UP = 3;   // 通读头一轮最多几个单元：先读几章攒出人物表，后面的轮次照分档
export const sizeOf = (spec) => (spec?.name === 'card' ? 'read' : spec?.name === 'write' ? 'write' : 'other');
// 对话名里的「做什么」
export const DOING = { card: '通读', people: '整理档案', arcs: '整理档案', book: '整理档案', merge: '整理档案', plan: '分集', planOne: '重出大纲', links: '查钩子', linksFix: '接钩子', write: '写剧本', rewrite: '重写', revise: '按要求改', review: '审稿' };
export const QUIET_MS = 300;
export const POLL_MS = 1000;
const LINK_TRIES = 30;   // 连着这么多回问不着本机服务（约半分钟）：算断开了
const LIVE = new Set(['排队', '在做']);
const ENDS = new Set(['做完', '没成', '停了']);
const FORMAT_SAY = '还差一点，等 AI 改好再告诉项目：';   // jobs.js 的 sayOf：回复格式不对、在等 AI 改

// 几份的「哪一样」并成一句：「第1–3章」「第4–6章」→「第1–6章」；认不出的用「、」连起来
export function whichText(labels) {
  const list = [...new Set((labels || []).map((s) => String(s || '').trim()).filter(Boolean))];
  const m = list.map((s) => /^第(\d+)(?:[–-](\d+))?(章|集)$/.exec(s));
  if (list.length && m.every((x) => x && x[3] === m[0][3])) {
    const lo = Math.min(...m.map((x) => Number(x[1])));
    const hi = Math.max(...m.map((x) => Number(x[2] || x[1])));
    return lo === hi ? `第${lo}${m[0][3]}` : `第${lo}–${hi}${m[0][3]}`;
  }
  return Round.clip(list.join('、'), 30);
}

// 交给 AI 的那件「改编」在等 AI 改格式时，步骤里那半句（页面照它说「还差一点」）
export const formatErrOf = (step) => (String(step || '').startsWith(FORMAT_SAY) ? String(step).slice(FORMAT_SAY.length) : '');

// 问本机服务：→ 回话的 JSON；4xx/5xx → 抛错（带 status，message 是它说的那句话）
export function callService(port, method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      host: '127.0.0.1', port, method, path: url, agent: false, timeout: 30000,
      headers: { Host: `127.0.0.1:${port}`, 'X-Antou': '1', Accept: 'application/json', ...(data ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length } : {}) },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let j = null;
        try { j = JSON.parse(text); } catch { /* 出错时回的是一句话 */ }
        if (res.statusCode >= 400) {
          const msg = (j && (j.error?.message || (typeof j.error === 'string' ? j.error : ''))) || text.trim() || `本机服务回了 ${res.statusCode}`;
          return reject(Object.assign(new Error(String(msg).slice(0, 300)), { status: res.statusCode }));
        }
        resolve(j);
      });
    });
    req.on('timeout', () => req.destroy(new Error('本机服务没回话')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const keyOf = (spec, what, prompt) => `${spec?.name || '?'}|${what || '#' + createHash('sha1').update(String(prompt)).digest('hex').slice(0, 12)}`;
const sameRound = (a, b) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);

// port：本机服务的端口；root：总文件夹（答卷在 <root>/<记录>/答卷.md）；data：放书的文件夹（任务书先写在它的 .交给AI 里）
export function createHand({ port, root, data, log = () => {}, mockDir = process.env.ANTOU_MOCK_DIR || '', fakeCodex = !!process.env.ANTOU_CODEX_CHAT, quietMs = QUIET_MS, pollMs = POLL_MS, call = callService } = {}) {
  if (!port || !root || !data) throw new Error('交给 AI 要知道本机服务的端口、总文件夹和放书的文件夹');
  const tmpDir = path.join(data, Round.TMP);
  const answerBase = path.resolve(root, '项目', Round.项目, '历史记录', 'AI任务');
  const api = (method, url, body) => call(port, method, url, body);
  let mockLock = Promise.resolve();   // 假通道一次只跑一轮（答卷都写在同一个 改编.txt 里）
  const serial = (fn) => {
    const p = mockLock.then(fn, fn);
    mockLock = p.catch(() => {});
    return p;
  };
  // 试验服务上能用的：假通道、给我提示词；Codex 只在装的是假 codex-chat 时
  const testOk = (ch) => ch === 'mock' || ch === SELF || (ch === 'codex' && fakeCodex);

  async function readAnswer(j) {
    const dir = path.resolve(root, String(j.记录 || ''));
    const rel = path.relative(answerBase, dir);
    if (!j.记录 || !rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new EngineError('round', '这一轮的答卷不在该在的地方，点「再试一次」接着做');
    let t;
    try { t = await fsp.readFile(path.join(dir, '答卷.md'), 'utf8'); } catch { throw new EngineError('round', '这一轮的答卷没找到，点「再试一次」接着做'); }
    return t.replace(/^\uFEFF/, '');
  }

  // 假答卷：各份照说明书的 mock 造，照「回复的格式」拼好
  async function mockAnswer(items, listed) {
    const L = [];
    for (let k = 0; k < items.length; k++) {
      let out = '';
      try { out = await items[k].spec.mock(items[k].input); } catch { out = ''; }
      L.push(`【${listed[k].id}】`, typeof out === 'string' ? out.trim() : JSON.stringify(out ?? ''));
    }
    return L.join('\n') + '\n';
  }

  /* 一个改编任务一个。job：ai/jobs.mjs 的任务（job.ai = { 渠道, 模型?, 深度? }，job.round = 现在这一轮）；
     changed()：job.round 变了叫一声（落盘、推给页面）；waitResume()：暂停着就等「继续」（取消了抛 aborted）；bookName()：书名 */
  function session({ job, signal, changed = () => {}, waitResume = async () => {}, bookName = async () => '' }) {
    const ch = String(job.ai?.渠道 || SELF);
    const queue = [];
    let timer = null;
    let running = null;
    let closed = false;
    let carry = job.round && job.round.id ? job.round : null;   // 服务重开以前那一轮：先看接不接得上
    const failAll = (list, e) => { for (const it of list) it.reject(e); };
    const onAbort = () => { clearTimeout(timer); timer = null; failAll(queue.splice(0), new EngineError('aborted')); };
    signal?.addEventListener('abort', onAbort, { once: true });

    function ask({ spec, input, prompt, what = '' }) {
      return new Promise((resolve, reject) => {
        if (closed || signal?.aborted) return reject(new EngineError('aborted'));
        queue.push({ spec, input, prompt: String(prompt), what: String(what || '').trim(), key: keyOf(spec, what, prompt), resolve, reject });
        kick();
      });
    }
    function kick() {
      if (running || timer || !queue.length || closed) return;
      timer = setTimeout(() => {
        timer = null;
        if (running || !queue.length) return;
        running = launch().finally(() => { running = null; kick(); });
      }, quietMs);
    }
    // 同一种活、按分档取几份（通读另看任务书字数）
    function take() {
      const head = queue[0];
      const caps = capsOf(ch);
      const size = sizeOf(head.spec);
      const max = Math.max(1, caps[size] || 1);
      const maxChars = size === 'read' ? caps.readChars : Infinity;
      const out = [];
      let chars = 0;
      for (let i = 0; i < queue.length && out.length < max;) {
        const it = queue[i];
        if (it.spec?.name !== head.spec?.name) { i++; continue; }
        if (out.length && chars + it.prompt.length > maxChars) break;
        out.push(it);
        chars += it.prompt.length;
        queue.splice(i, 1);
      }
      return out;
    }
    async function launch() {
      try { await waitResume(); } catch (e) { failAll(queue.splice(0), e); return; }   // 暂停着：手上那一轮已经做完，新的一轮等「继续」
      if (signal?.aborted || closed) { failAll(queue.splice(0), new EngineError('aborted')); return; }
      if (carry) {
        const c = carry;
        carry = null;
        if (await attach(c)) return;
      }
      const items = take();
      if (!items.length) return;
      try { await round(items); } catch (e) { failAll(items, e); }
    }

    // job.round：页面看的这一轮（照本机服务那件「改编」抄）；条 = 各份的标记和 key（服务重开后接着等时认）
    function mirror(j, listed, name) {
      const r = {
        id: j.id, 名: name || job.round?.名 || '', 标题: j.标题 || '', 渠道: j.渠道 || ch, 渠道名: j.渠道名 || '',
        方式: j.交给?.方式 || '', 等: j.交给?.等 || '', 格式错: formatErrOf(j.步骤), 状态: j.状态 || '', 步骤: j.步骤 || '', 错误: j.错误 || '',
        交给: j.交给 || null, 条: listed,
      };
      if (!sameRound(r, job.round)) { job.round = r; changed(); }
    }
    // 跟着这一轮直到它了结（做完、没成、停了）；改编任务取消了就叫停它
    async function follow(id, listed, name0) {
      let fails = 0;
      let name = name0;
      let asked = false;
      for (let n = 0; ; n++) {
        if (signal?.aborted) {
          await api('POST', `/api/job/${id}?cancel`).catch(() => {});
          throw new EngineError('aborted');
        }
        let j = null;
        try {
          j = await api('GET', `/api/job/${id}`);
          fails = 0;
        } catch (e) {
          if (e.status === 404) throw new EngineError('round', '这一轮在软件的 AI 任务里找不到了（多半是软件重开过），点「再试一次」接着做，做好的不会重做');
          if (++fails >= LINK_TRIES) throw new EngineError('link');
        }
        if (j) {
          if (j.交给 && !asked) {   // 交给人的：对话名照本机服务给的（话的头一行就是它）
            asked = true;
            try { name = (await api('GET', `/api/job/${id}?msg`))?.对话名 || name; } catch { asked = false; }
          }
          mirror(j, listed, name);
          if (ENDS.has(j.状态)) return j;
        }
        try { await abortableSleep(Math.min(pollMs, 100 * 2 ** n), signal); } catch { /* 取消了：下一圈去叫停 */ }
      }
    }
    function deliver(final, listed, items, text) {
      const { parts, missing } = Round.splitReply(text, listed);
      if (missing.length) log(`[${job.id}] 这一轮 ${final.id} 有 ${missing.length} 份没交回来，下一轮再要`);
      items.forEach((it, k) => it.resolve({ text: parts.get(listed[k].id) || '', engine: final.渠道 || ch, round: final.id }));
    }
    const endError = (j) => new EngineError('round', (j.状态 === '停了' ? '这一轮在软件的 AI 任务里被停了' : `这一轮 AI 没做成：${j.错误 || '没说原因'}`) + '。点「再试一次」接着做，做好的不会重做');

    async function round(all) {
      if (mockDir && !testOk(ch)) throw new EngineError('round', '试验服务上只用「假的」或「给我提示词」，不开真的 AI 窗口');
      let items = all;
      const mark = ch === 'mock' && mockDir ? process.env.MOCK_FAIL_MARK : '';
      if (mark) {   // 要求里带 MOCK_FAIL_MARK 的：当场算没答上，不交出去
        items = all.filter((it) => !failMarked(it.input, mark));
        for (const it of all) if (!items.includes(it)) it.reject(new EngineError('failed', MESSAGES.failed, { detail: `假通道按 MOCK_FAIL_MARK 报错（spec ${it.spec?.name || '?'}）` }));
        if (!items.length) return;
      }
      const spec = items[0].spec;
      const listed = items.map((it, k) => ({ id: Round.idOf(k), what: it.what, json: !!spec.schema, key: it.key }));
      const 做什么 = DOING[spec.name] || '帮忙';
      const 哪一样 = whichText(items.map((it) => it.what));
      const text = Round.bookText({ 做什么, 哪一样, system: spec.system, schema: spec.schema, items: listed.map((x, k) => ({ ...x, prompt: items[k].prompt })) });
      const rid = Date.now().toString(36) + randomBytes(4).toString('hex');
      const file = path.join(tmpDir, rid + '.md');
      const title = String((await bookName().catch(() => '')) || '').trim() || '小说改编';
      const body = { 事: Round.事, 项目: Round.项目, 渠道: ch, 名: title, 参数: { 轮: rid, 做什么, 哪一样, 书: file, 条: listed.map(({ id, json, what }) => ({ id, json, what })) } };
      if (job.ai?.模型) body.模型 = job.ai.模型;
      if (job.ai?.深度) body.深度 = job.ai.深度;
      const once = async () => {
        await fsp.mkdir(tmpDir, { recursive: true });
        await fsp.writeFile(file, text, 'utf8');
        if (ch === 'mock' && mockDir) await fsp.writeFile(path.join(mockDir, Round.事 + '.txt'), await mockAnswer(items, listed), 'utf8');
        let made = null;
        try {
          for (let i = 0; ; i++) {
            try { made = await api('POST', '/api/job', body); break; } catch (e) {
              if (e.status && e.status < 500) throw new EngineError('round', `这一轮没交出去：${e.message}`);
              if (signal?.aborted) throw new EngineError('aborted');
              if (i >= 4) throw new EngineError('link');
              await abortableSleep(1000 * (i + 1), signal);
            }
          }
          mirror(made, listed, `${title} · ${made.标题 || [做什么, 哪一样].join(' · ')}`);
          return await follow(made.id, listed, job.round?.名);
        } finally {
          fsp.unlink(file).catch(() => {});   // 本机服务开工时已经读走了；没开工就了结的，这里收拾
        }
      };
      const final = ch === 'mock' && mockDir ? await serial(once) : await once();
      if (final.状态 !== '做完') throw endError(final);
      deliver(final, listed, items, await readAnswer(final));
    }

    // 服务重开以前那一轮：key 对得上的几份，还在等就接着等，做完了直接拿答卷；对不上、没成、找不到的再开一轮
    async function attach(c) {
      const byKey = new Map((c.条 || []).map((x) => [x.key, x]));
      const hit = queue.filter((it) => byKey.has(it.key));
      if (!hit.length) return false;
      let j = null;
      try { j = await api('GET', `/api/job/${c.id}`); } catch { return false; }
      if (!j || !(LIVE.has(j.状态) || j.状态 === '做完')) return false;
      for (const it of hit) queue.splice(queue.indexOf(it), 1);
      const listed = (c.条 || []).map((x) => ({ id: x.id, what: x.what || '', json: !!x.json, key: x.key }));
      try {
        const final = LIVE.has(j.状态) ? await follow(c.id, listed, c.名) : j;
        if (final.状态 !== '做完') {   // 接着等的那一轮最后被停了、没做成（比如上回点了取消，它还在收尾）：这几份再开一轮，不算错
          queue.unshift(...hit);
          log(`[${job.id}] 上回那一轮 ${c.id} ${final.状态}，这 ${hit.length} 份再开一轮`);
          return true;
        }
        mirror(final, listed, c.名);
        const { parts } = Round.splitReply(await readAnswer(final), listed);
        for (const it of hit) it.resolve({ text: parts.get(byKey.get(it.key).id) || '', engine: final.渠道 || ch, round: final.id });
        log(`[${job.id}] 接上了服务重开以前那一轮 ${c.id}（${hit.length} 份）`);
      } catch (e) {
        failAll(hit, e);
      }
      return true;
    }

    function close() {
      closed = true;
      clearTimeout(timer);
      timer = null;
      signal?.removeEventListener('abort', onAbort);
      failAll(queue.splice(0), new EngineError('aborted'));
    }
    return { ask, close, channel: ch, caps: capsOf(ch) };
  }

  return { session, capsOf, linked: true };
}

export default createHand;

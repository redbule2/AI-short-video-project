// 任务：read —— 通读：一章一张章节卡，读完在同一个任务里接着整理故事档案（规格 6.4 read、11.2、15 节第 9 条）
// params：{ scope: 'first'|'rest'|'range', count?: 30, from?, to? }
// ① 没隐藏的章按顺序打包成单元（3000–8000 字，不跨卷；单章超 8000 自成一个单元；超 20000 切段分别读再并成一张卡）
// ② 12-14 起交给 AI 是一轮一轮的（ai/hand.mjs）：头一轮最多 3 个单元（先攒出「已知人物表」），之后每轮照「AI 用」那一档同时读几个（tools.caps.read）；
//    每个单元开始前 checkPaused()
// ③ 一个单元一次调用，AI 按「第 N 篇」交回每章的卡；章号和 id 由程序填；引文程序核对；存卡；进度按读成的章数
// ④ 单元失败重试 1 次（格式一直不对的不再重试：引擎里已经带着原因重试过了），还不行记进 result.failed，不挡别的；
//    连着 3 个单元都没读出来就停下报错；失败的单元满 5 个、并且不比成功的少也停（规格 18.2 第 4 条）；一章都没读成也报错，不说「读完了」（规格 17.9 第 1 条）
// ⑤ 有卡、且 hash、promptVersion 都对得上的章跳过（可续跑）；测试用的假引擎读的卡（engine: mock），换成真的 AI 以后算没读（规格 17.9 第 3 条）
// ⑥ 说明写同时在读的那几章的范围，每读成一章数字就动；progress.etaSec 是还要多少秒（规格 17.7 第 1、2 条）
// 日志只写编号和数量。

import cardSpec from '../prompts/card.mjs';
import {
  packUnits, splitText, createRoster, rosterAdd, rosterAddCard, rosterText, aliasMap, sanitizeCard, mergePieceCards, runPool, str,
  poolSeconds, unitSec, bibleEstimateSec, bibleCallPlan, bibleSeconds, chapterPrint, printTooFar,
} from '../readlib.mjs';
import { EngineError } from '../engine.mjs';
import { WARM_UP } from '../hand.mjs';
import { buildBible, getSettings, isAbort, isFatal } from './bible.mjs';

export const FAIL_STREAK = 3; // 连着几个单元没读出来就停
export const FAIL_MANY = 5; // 失败的单元满这么多、并且不比成功的少，也停（规格 18.2 第 4 条）
export const FAIL_MESSAGE = '这一章 AI 没读出来，点「补读」再试一次';
export const STOP_MESSAGE = '连着几段都没读出来，先停下了。过一会儿点「再试一次」，读过的不会重读。';
export const MANY_FAIL_MESSAGE = '读不出来的段太多了，先停下了。过一会儿点「再试一次」，读过的不会重读。';
export const READ_VOID_MESSAGE = '章节换过切法了，这次通读作废。重新点通读。';
export const NONE_MESSAGE = '这几章都没读出来，先停下了。过一会儿点「再试一次」，读过的不会重读。';
export const ETA_TICK_MS = 10000;
export const MOCK_SEC = 2; // 测试用的假引擎每次调用的经验数

// 现在用的是哪个：测试用的假引擎 'mock'，否则 'ai'（真的 AI：交给「AI 用」选的那个，卡上记的是那一轮的渠道，见 hand.mjs）
export const engineOf = (settings) => (settings?.engine === 'mock' ? 'mock' : 'ai');

// 这一章算不算读过：有卡、hash 和提示词版本对得上；假引擎读的卡（engine: mock），换成真的 AI 以后算没读
export function isCardRead(card, chapter, { engine = 'ai', version = cardSpec.version } = {}) {
  if (!card || !chapter) return false;
  if (card.hash !== chapter.hash || card.promptVersion !== version) return false;
  if (card.engine === 'mock' && engine !== 'mock') return false;
  return true;
}

// 给 GET cards 用（D1b 照回）：没读的章（按章的顺序）+ 其中有几章是「假引擎读的、现在要用真的 AI 重读」
// chapters：章节表里的章；cards：全部章节卡；settings 或 engine：现在的引擎
export function cardStatus(chapters, cards, { engine = null, settings = null, version = cardSpec.version } = {}) {
  const eng = engine || engineOf(settings);
  const byId = new Map((cards || []).map((c) => [c.chapterId, c]));
  const missing = [];
  let mockRead = 0;
  for (const c of chapters || []) {
    if (!c || c.hidden) continue;
    const k = byId.get(c.id);
    if (isCardRead(k, c, { engine: eng, version })) continue;
    missing.push(c.id);
    if (k && k.engine === 'mock' && eng !== 'mock' && k.hash === c.hash) mockRead++;
  }
  return { missing, mockRead };
}

export function pickChapters(visible, params = {}, isRead = () => false) {
  const scope = params?.scope || 'first';
  if (scope === 'rest') return visible.filter((c) => !isRead(c));
  if (scope === 'range') {
    const i = params.from ? visible.findIndex((c) => c.id === params.from) : 0;
    const j = params.to ? visible.findIndex((c) => c.id === params.to) : visible.length - 1;
    return visible.slice(Math.max(0, i), (j < 0 ? visible.length - 1 : j) + 1);
  }
  return visible.slice(0, Math.max(1, Number(params?.count) || 30));
}

// 「正在读第 1–9 章」：同时在读的那几章的范围
export function readingNote(nos) {
  const a = (nos || []).filter((n) => Number.isFinite(n));
  if (!a.length) return '';
  const lo = Math.min(...a);
  const hi = Math.max(...a);
  return lo === hi ? `正在读第 ${lo} 章` : `正在读第 ${lo}–${hi} 章`;
}

function stopError(message, result) {
  return Object.assign(new EngineError('failed', message, { detail: 'read stop' }), { result });
}
function voidError() {
  return Object.assign(new EngineError('failed', READ_VOID_MESSAGE, { detail: 'chapters changed' }), { voided: true });
}

export async function runRead(job, tools) {
  const { store } = tools;
  const pid = job.pid;
  const settings = await getSettings(tools);
  const engine = engineOf(settings);
  const chData = await store.getChapters(pid);
  // 开工时的章节表指纹（规格 18.2 第 7 条）：每张卡落盘前、整理档案前都和现在的比
  const print0 = chapterPrint(chData.chapters);
  const visible = (chData.chapters || []).filter((c) => !c.hidden);
  const existing = new Map((await store.listCards(pid)).map((c) => [c.chapterId, c]));
  const isRead = (c) => isCardRead(existing.get(c.id), c, { engine });
  const todo = pickChapters(visible, job.params || {}, isRead).filter((c) => !isRead(c));
  const total = todo.length;

  // 已知人物表：档案里的人（编剧删掉的不要）+ 已有的卡（假引擎的卡换成真的 AI 以后不算）
  const bible0 = await store.getBible(pid);
  const removed = new Set((bible0.removed || []).map(str));
  const roster = createRoster();
  for (const c of bible0.characters || []) rosterAdd(roster, c.name, c.aliases || [], Math.max(1, Number(c.chapterCount) || 1), removed);
  for (const c of existing.values()) if (!(c.engine === 'mock' && engine !== 'mock')) rosterAddCard(roster, c, removed);

  // 一轮同时读几个单元：照「AI 用」那一档（tools.caps.read）；头一轮最多 WARM_UP 个
  const conc = Math.max(1, Number(tools.caps?.read) || WARM_UP);
  const warm = Math.min(WARM_UP, conc);
  const bconc = Math.max(1, Number(tools.caps?.other) || 4); // 整理档案一轮几份
  const units = packUnits(todo);
  const failed = [];
  let read = 0;
  let streak = 0; // 连着没读出来的单元
  let unitsOk = 0;
  let unitsBad = 0;
  const skipped = []; // 章节表里这一章变了（编剧并了、拆了）：卡不写
  // 现在的章节表：差得多（换了切法）→ 这次通读作废；否则返回 id → hash
  async function tableNow() {
    const now = chapterPrint((await store.getChapters(pid)).chapters);
    if (printTooFar(print0, now)) throw voidError();
    return now;
  }
  const inflight = new Map(); // 单元 → { nos, t0 }
  const started = new Set();
  const measured = { real: 0, est: 0 }; // 读成的单元：实际用了多少秒、照字数估的是多少秒

  // 还要多少秒（规格 18.2 第 6 条，和 /api/estimate 同一套：readlib.estimateRead）：
  // 每个单元照字数估（25 秒 + 每千字 18 秒，最多 150 秒；假引擎每次 2 秒），没读完的按「conc 个一轮」排（粗估：交给人的要看人什么时候贴回来），
  // 读成过的单元按「实际 ÷ 估的」把剩下的一起放缩；再加整理档案 min(原来的算法, 20 + 每章 3 秒)
  const est = (u) => unitSec(u, { perCall: engine === 'mock' ? MOCK_SEC : null });
  const scale = () => (measured.est > 0 ? Math.min(4, Math.max(0.25, measured.real / measured.est)) : 1);
  const bibleSec = () => {
    // 读完时一共有几章有卡：已有的 + 这次要读的，减去没读出来的
    const n = Math.max(1, new Set([...existing.keys(), ...todo.map((c) => c.id)]).size - failed.length);
    return engine === 'mock' ? bibleSeconds(bibleCallPlan(n), { conc: bconc, per: MOCK_SEC }) : bibleEstimateSec(n, { conc: bconc }) * scale();
  };
  function etaSec() {
    const k = scale();
    const left = units.filter((u) => !started.has(u) || inflight.has(u));
    const secs = left.map((u) => {
      const e = est(u) * k;
      const me = inflight.get(u);
      return me ? Math.max(e * 0.1, e - (Date.now() - me.t0) / 1000) : e;
    });
    return Math.max(0, poolSeconds(secs, { conc })) + bibleSec();
  }
  // 没有在读的章（一批刚读完、下一批还没开始）：说明不动（undefined = 保持上一句）
  const noteNow = () => {
    const nos = [...inflight.values()].flatMap((u) => u.nos);
    if (nos.length) return readingNote(nos);
    const next = units.find((u) => !started.has(u));
    return next ? readingNote(next.chapters.map((c) => c.no)) : undefined;
  };
  const report = () => tools.progress({ done: read, total, note: noteNow(), etaSec: etaSec() });
  tools.progress({ done: 0, total, note: total ? readingNote(units[0].chapters.map((c) => c.no)) : '这一段都读过了，接着整理档案', etaSec: total ? etaSec() : bibleSec() });
  // 一批要读一分多钟：每 10 秒更新一次「还要多久」
  const ticker = total ? setInterval(() => inflight.size && report(), ETA_TICK_MS) : null;
  ticker?.unref?.();

  async function readUnit(unit) {
    const nos = unit.chapters.map((c) => c.no);
    const me = { nos, t0: Date.now() };
    inflight.set(unit, me);
    started.add(unit);
    tools.busy?.(+1);
    let got = 0;
    try {
      report();
      const names = aliasMap(roster);
      const rosterStr = rosterText(roster, 1500);
      const texts = await Promise.all(unit.chapters.map((c) => store.getChapterText(pid, c.id)));
      const at = () => store.now();
      let cards = null;
      if (unit.split) {
        const pieces = splitText(texts[0], 8000);
        const parts = [];
        for (let k = 0; k < pieces.length; k++) {
          if (k) await tools.checkPaused();
          const json = await call({ chapters: [{ idx: 1, title: unit.chapters[0].title, text: pieces[k] }], roster: rosterStr, piece: { k: k + 1, n: pieces.length } }, `第${nos[0]}章（第${k + 1}段）`);
          if (!json) {
            parts.length = 0;
            break;
          }
          parts.push(sanitizeCard(json.cards?.[0], { chapter: unit.chapters[0], text: texts[0], at: at(), version: cardSpec.version, names, engine }));
        }
        if (parts.length) cards = [mergePieceCards(parts)];
      } else {
        const input = {
          chapters: unit.chapters.map((c, i) => ({ idx: i + 1, title: c.title, text: texts[i] })),
          roster: rosterStr,
          piece: null,
        };
        const json = await call(input, nos.length > 1 ? `第${Math.min(...nos)}–${Math.max(...nos)}章` : `第${nos[0]}章`);
        if (json) {
          cards = unit.chapters.map((c, i) => {
            const raw = (json.cards || []).find((x) => Number(x?.idx) === i + 1);
            return raw ? sanitizeCard(raw, { chapter: c, text: texts[i], at: at(), version: cardSpec.version, names, engine }) : null;
          });
        }
      }
      if (cards) {
        measured.real += (Date.now() - me.t0) / 1000;
        measured.est += est(unit);
      }
      for (let i = 0; i < unit.chapters.length; i++) {
        const c = unit.chapters[i];
        const card = cards?.[i];
        if (!card) {
          failed.push({ chapterId: c.id, message: FAIL_MESSAGE });
          continue;
        }
        // 落盘前再对一次：现在的章节表里有这一章、正文 hash 也一样，才写
        const now = await tableNow();
        if (now.get(c.id) !== card.hash) {
          skipped.push(c.id);
          me.nos = me.nos.filter((x) => x !== c.no);
          continue;
        }
        await store.saveCard(pid, card);
        existing.set(c.id, card);
        rosterAddCard(roster, card, removed);
        read++;
        got++;
        me.nos = me.nos.filter((n) => n !== c.no);
        report(); // 每读成一章数字就动
      }
    } finally {
      inflight.delete(unit);
      tools.busy?.(-1);
      report();
    }
    // 连着没读出来就停（读成了一章也算这一段读出来了）
    if (!got && unit.chapters.every((c) => skipped.includes(c.id))) return; // 整个单元都跳过了：不算读不出来
    if (got) {
      streak = 0;
      unitsOk++;
      return;
    }
    unitsBad++;
    if (++streak >= FAIL_STREAK) throw stopError(STOP_MESSAGE, resultNow());
    if (unitsBad >= FAIL_MANY && unitsBad >= unitsOk) throw stopError(MANY_FAIL_MESSAGE, resultNow());
  }

  const resultNow = () => ({ read, failed: [...failed], characters: (bible0.characters || []).length });

  // 一次调用；失败重试 1 次；还不行返回 null。中止和「整个用不了」直接抛。
  // 格式一直不对（引擎已经带着原因重试过 2 次）不再重试，免得两层叠起来一个单元调 6 次
  // what：这一份是哪几章（对话名、任务书的小标题用）
  async function call(input, what) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await tools.runAI({ spec: cardSpec, input, what });
        return r.json;
      } catch (e) {
        if (isAbort(e, tools) || isFatal(e)) throw e;
        tools.log?.(`读单元没成功 第 ${attempt + 1} 次 ${e?.code || e?.name || ''}${e?.validation ? ' 格式不对' : ''}`);
        if (e?.validation) break;
      }
    }
    return null;
  }

  try {
    // 每个单元开始前：暂停在这里生效；继续以后先核对章节表，换了切法就不再往下读
    const before = async () => { await tools.checkPaused(); await tableNow(); };
    // 头一轮最多 WARM_UP 个单元（读完攒出人物表，后面的单元带着它读），之后一轮 conc 个
    await runPool(units.slice(0, warm), { conc: warm, before }, readUnit);
    await runPool(units.slice(warm), { conc, before }, readUnit);
  } finally {
    if (ticker) clearInterval(ticker);
  }
  tools.log?.(`通读：读了 ${read} 章，失败 ${failed.length} 章，单元 ${units.length} 个${skipped.length ? `，章节变了没写卡 ${skipped.length} 章` : ''}`);

  // 一章都没读成：报错，不说「读完了」
  if (total && !read) throw stopError(NONE_MESSAGE, resultNow());

  // 读完接着整理档案（同一个任务里，进度停在读成的章数上，只换说明）
  if (!read && !existing.size) return resultNow();
  await tools.checkPaused();
  await tableNow();
  const res = await buildBible(job, tools, { done: read, total, print0, voidMessage: READ_VOID_MESSAGE });
  return { read, failed, characters: res.characters };
}

export function register(jobs) {
  jobs.register('read', runRead);
}

export default { register };

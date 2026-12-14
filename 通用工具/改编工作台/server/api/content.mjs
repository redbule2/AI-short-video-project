// 内容接口：章节、搜索、章节卡、故事档案、分集大纲、剧本（含历史和恢复）
import { httpError } from '../lib/http.mjs';
import {
  patchChapter, mergePrev, splitChapter, resplit, previewSplit, searchProject, RULES, RESPLIT_BUSY,
} from '../lib/importer.mjs';
import { scriptContent, ConflictError } from '../lib/store.mjs';
import { cardStatus } from '../ai/stages/read.mjs';

// 大纲的重算（no / planHash / link）挪进了 store.mjs，人存（savePlan）和 AI 存（patchPlan）共用一套；这里转出去，老的引用照样能用
export { planHashOf, recomputePlan } from '../lib/store.mjs';

// 档案：把 drop 并进 keep
export function mergeCharacters(bible, keepId, dropId, chapterOrder = new Map()) {
  const chars = bible.characters || [];
  const keep = chars.find((c) => c.id === keepId);
  const drop = chars.find((c) => c.id === dropId);
  if (!keep || !drop) throw httpError(404, 'notFound', '找不到这两个人物里的一个，可能刚被改过。刷新一下。');
  if (keep === drop) throw httpError(400, 'same', '不能把一个人并到他自己身上。');
  const ord = (cid) => chapterOrder.get(cid) ?? Number(String(cid || '').replace(/\D/g, '')) ?? 0;
  const uniq = (arr) => [...new Set(arr.filter(Boolean))];
  keep.aliases = uniq([...(keep.aliases || []), drop.name, ...(drop.aliases || [])]).filter((n) => n !== keep.name);
  keep.refs = uniq([...(keep.refs || []), ...(drop.refs || [])]).sort((a, b) => ord(a) - ord(b));
  keep.timeline = [...(keep.timeline || []), ...(drop.timeline || [])].sort((a, b) => ord(a.from) - ord(b.from));
  const rel = new Map();
  for (const r of [...(keep.relations || []), ...(drop.relations || [])]) {
    if (!r || r.with === keep.name || r.with === drop.name) continue;
    if (!rel.has(r.with)) rel.set(r.with, r);
  }
  keep.relations = [...rel.values()];
  keep.samples = uniq([...(keep.samples || []), ...(drop.samples || [])]).slice(0, 12);
  const firsts = [keep.firstChapter, drop.firstChapter].filter(Boolean).sort((a, b) => ord(a) - ord(b));
  keep.firstChapter = firsts[0] || keep.firstChapter || null;
  keep.chapterCount = keep.refs.length || (keep.chapterCount || 0) + (drop.chapterCount || 0);
  for (const f of ['identity', 'want', 'traits', 'voice', 'look']) if (!keep[f] && drop[f]) keep[f] = drop[f];
  keep.mergedFrom = uniq([...(keep.mergedFrom || []), drop.name, ...(drop.mergedFrom || [])]);
  bible.characters = chars.filter((c) => c !== drop);
  // 别人关系里写的旧名字改成留下的名字
  for (const c of bible.characters) {
    for (const r of c.relations || []) if (r.with === drop.name) r.with = keep.name;
  }
  // 牵涉到被并掉的人的「可能是同一个人」处理掉
  bible.mergeAsks = (bible.mergeAsks || []).map((m) => {
    const pair = [m.a, m.b];
    if (pair.includes(keepId) && pair.includes(dropId)) return { ...m, state: 'same' };
    return m;
  }).filter((m) => m.state === 'same' || (m.a !== dropId && m.b !== dropId));
  return bible;
}

// 「放回去」之后的那次保存带 ?keepBefore=1：换下来的那份留一份（规格 20.4 第 1 条）
const keepBeforeOf = (query) => String(query?.keepBefore ?? '') === '1';

// 重新切章没收拾好的书：还在收拾时不许动（规格 20.10）
const PENDING_MSG = '上次重新切章还没收拾好（有文件被别的程序占着，比如 WPS、杀毒软件），软件正在把它换回原来的切法。关掉那个程序，过一会儿再试。';
const SETTLE_FIRST_MS = 3000;
const SETTLE_MAX_MS = 30000;

export default async function register(router, ctx) {
  const { store } = ctx;

  // ---------- 重新切章没做完、没收拾好的（规格 20.10） ----------
  // 同一本书的重切、换回、收拾一个接一个做：后台隔几秒再收拾的那一下，不会碰上正在切的那份备份
  const bookQueues = new Map();
  function serial(pid, fn) {
    const prev = bookQueues.get(pid) || Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    bookQueues.set(pid, tail);
    tail.then(() => { if (bookQueues.get(pid) === tail) bookQueues.delete(pid); });
    return run;
  }
  // 收拾一回（不排队，调的一方已经在这本书的队里）→ 收拾完了没有
  async function settleNow(pid) {
    const r = await store.recoverResplit(pid).catch((error) => ({ reverted: false, pending: true, error }));
    if (r.reverted) console.log(`[重切] ${pid} 上次重新切章没做完，已经换回原来的切法`);
    if (r.pending) console.error(`[重切] ${pid} 上次重新切章还没收拾好，过一会儿再试：${(r.error && (r.error.code || r.error.message)) || ''}`);
    return !r.pending;
  }
  // 收拾不了（有文件被占着）：后台隔几秒再试，越隔越久（最多半分钟），收拾好为止。软件关了就不再试
  const settleTimers = new Map();
  function settleLater(pid, ms = SETTLE_FIRST_MS) {
    if (settleTimers.has(pid) || ctx.closing) return;
    const t = setTimeout(async () => {
      settleTimers.delete(pid);
      const ok = await serial(pid, () => settleNow(pid)).catch(() => false);
      if (!ok) settleLater(pid, Math.min(ms * 2, SETTLE_MAX_MS));
    }, ms);
    t.unref?.();
    settleTimers.set(pid, t);
  }
  ctx.stopResplitRetry = () => { for (const t of settleTimers.values()) clearTimeout(t); settleTimers.clear(); };
  // 动这本书之前（重切、换回、改章节、开任务）：上次重新切章没收拾好就先收拾；还收拾不了 → 409，后台接着收拾
  async function settledNow(pid) {
    if (!(await store.resplitPending(pid))) return;
    if (await settleNow(pid)) return;
    settleLater(pid);
    throw httpError(409, 'resplitPending', PENDING_MSG);
  }
  const mustSettled = (pid) => serial(pid, () => settledNow(pid));
  ctx.mustSettled = mustSettled;

  // 开服务时先收拾一遍再接请求：上次重新切章没做完（中途软件被关掉、断电）的整套换回原来的切法，切完了只差改名的换成「重切前」
  for (const r of (await store.recoverResplits?.().catch(() => [])) || []) {
    if (r.reverted) console.log(`[重切] ${r.pid} 上次重新切章没做完，已经换回原来的切法`);
    if (r.pending) {
      console.error(`[重切] ${r.pid} 上次重新切章还没收拾好，过一会儿再试：${(r.error && (r.error.code || r.error.message)) || ''}`);
      settleLater(r.pid);
    }
  }

  async function mustProject(pid) {
    const p = await store.getProject(pid);
    if (!p) throw httpError(404, 'notFound', '找不到这个项目，可能已经删掉了。回书架看看。');
    return p;
  }

  // ---------- 章节 ----------
  router.get('/api/projects/:pid/chapters', async (req, res, { params }) => {
    await mustProject(params.pid);
    return store.getChapters(params.pid);
  });

  // 这本书有任务没结束（跑着、排着、等着、正在停、暂停着）时不许换切法、不许换回（规格 18.3 第 1 条）
  const JOB_ACTIVE = ['running', 'queued', 'waiting', 'pausing', 'paused'];
  async function mustNoActiveJob(pid) {
    let list = [];
    try { list = ctx.jobs?.list ? await ctx.jobs.list(pid) : []; } catch { list = []; }
    const arr = Array.isArray(list) ? list : (list?.jobs || []);
    if (arr.some((j) => j && JOB_ACTIVE.includes(j.state))) {
      throw httpError(409, 'jobActive', 'AI 的任务还没结束（或者暂停着）。先在右上角把它取消，再换切法。');
    }
  }

  router.post('/api/projects/:pid/chapters/resplit', async (req, res, { params, body }) => {
    await mustProject(params.pid);
    const rule = body.rule || 'auto';
    if (!RULES.includes(rule)) throw httpError(400, 'badRule', '不认识这种切法。');
    const pid = params.pid;
    await mustNoActiveJob(pid);
    return serial(pid, () => doResplit(pid, { rule, pattern: body.pattern, encoding: body.encoding, force: !!body.force }));
  });

  // 没切成时怎么说（页面前面会加「没切成：」）：不说「字还在这一页上…会自己再存」（那是写稿时的说法），说清切法现在是哪一种
  const FAILED_BACK = '有文件被别的程序占着（比如杀毒软件、WPS），已经换回原来的切法。关掉那个程序再试一次。';
  const FAILED_STUCK = '原来的切法也没能马上换回来（有文件被别的程序占着，比如 WPS、杀毒软件）。软件会隔几秒自己再换回去：关掉那个程序，过一会儿再动这本书。';
  const FAILED_PLAIN = '有文件被别的程序占着（比如杀毒软件、WPS），这次没切完。关掉那个程序再试一次。';

  async function doResplit(pid, opts) {
    await settledNow(pid);
    // 有卡又没带 force：resplit 自己会回 409 hasCards，不用留备份
    const hadCards = (await store.listCardIds(pid)).length > 0;
    if (!opts.force && hadCards) return resplit(store, pid, opts);
    // 重切之前把这本书的章节表、各章原文、章节卡留一份（规格 16.2 第 2 条；只留最近一次）。留不下就不切（一个字都不动）
    let stage = null;
    try { stage = await store.beginResplitBackup(pid); } catch (e) {
      console.error('[重切前留备份没成功]', e && (e.code || e.message));
      if (e && e.stageLeft) { settleLater(pid); throw httpError(500, 'resplitFailed', FAILED_STUCK); }
      throw httpError(409, 'resplitBusy', RESPLIT_BUSY);
    }
    let out;
    try {
      out = await resplit(store, pid, opts);
    } catch (e) {
      if (!stage) {
        if (e?.status && e.status < 500) throw e;
        throw httpError(500, 'resplitFailed', FAILED_PLAIN);
      }
      const back = await store.abortResplitBackup(pid, stage).then(() => true, (x) => { console.error('[重切备份挪回去没成功]', x && (x.code || x.message)); return false; });
      if (back && e?.status && e.status < 500) throw e;   // 切法不对这类：照原样说
      if (!back) settleLater(pid);   // 后台隔几秒接着换回去；没换回去之前这本书不许动
      throw httpError(500, 'resplitFailed', back ? FAILED_BACK : FAILED_STUCK);
    }
    if (!stage) return { ...out, resplitUndo: await store.getResplitUndo(pid).catch(() => null) };
    // 切成了：先在备份里落一个「做完了」，之后哪一步没成、软件被关掉，开服务时都不会往回换
    await store.markResplitDone(pid, stage, { rev: out.rev }).catch((x) => console.error('[重切] 「做完了」没记上：', x && (x.code || x.message)));
    // 读过的书（有卡）重切：照确认框说的，故事档案和章节卡一起进回收站（规格 19.4 第 3 条）。卡已经挪进备份了，
    // resplit 看不到卡就不会送档案，这里送；档案也复制进了备份，换回原来的切法时换回来。只有真送走了 bibleBackedUp 才是真。
    // 记下重切刚做完时档案的样子，好认出之后又改过
    let bibleBackedUp = false;
    if (hadCards) {
      try { bibleBackedUp = (await store.trashBibleForResplit(pid)) === true; } catch (e) { console.error('[重切时档案没送进回收站]', e && (e.code || e.message)); }
    }
    try {
      await store.commitResplitBackup(pid, stage, { bibleBackedUp, bibleAfter: await store.bibleMark(pid).catch(() => null) });
    } catch (x) {
      // 备份没改名成「重切前」（旧的那份被占着）：后台隔几秒接着改；「换回」照这一次的备份说
      console.error('[重切备份没留住，过一会儿再试]', x && (x.code || x.message));
      settleLater(pid);
      return { ...out, resplitUndo: await store.getResplitUndo(pid, stage).catch(() => null) };
    }
    return { ...out, resplitUndo: await store.getResplitUndo(pid).catch(() => null) };
  }

  // 换回上一次重切之前的切法：重切之后新读的卡进回收站
  router.post('/api/projects/:pid/resplit/undo', async (req, res, { params }) => {
    await mustProject(params.pid);
    await mustNoActiveJob(params.pid);
    return serial(params.pid, async () => {
      await settledNow(params.pid);
      const saved = await store.undoResplit(params.pid);
      return { ...saved, resplitUndo: null };
    });
  });

  router.post('/api/projects/:pid/chapters/preview-split', async (req, res, { params, body }) => {
    const rule = body.rule || 'auto';
    if (!RULES.includes(rule)) throw httpError(400, 'badRule', '不认识这种切法。');
    return previewSplit(store, params.pid, { rule, pattern: body.pattern, encoding: body.encoding });
  });

  router.get('/api/projects/:pid/chapters/:cid', async (req, res, { params }) => {
    await mustProject(params.pid);
    const data = await store.getChapters(params.pid);
    const chapter = data.chapters.find((c) => c.id === params.cid);
    if (!chapter) throw httpError(404, 'notFound', '找不到这一章，可能刚被合并或重切过。刷新一下。');
    return { chapter, text: await store.getChapterText(params.pid, params.cid) };
  });

  router.patch('/api/projects/:pid/chapters/:cid', async (req, res, { params, body }) => {
    await mustProject(params.pid);
    await mustSettled(params.pid);
    return patchChapter(store, params.pid, params.cid, { title: body.title, hidden: body.hidden, kind: body.kind });
  });

  router.post('/api/projects/:pid/chapters/:cid/merge-prev', async (req, res, { params }) => {
    await mustProject(params.pid);
    await mustSettled(params.pid);
    return mergePrev(store, params.pid, params.cid);
  });

  router.post('/api/projects/:pid/chapters/:cid/split', async (req, res, { params, body }) => {
    await mustProject(params.pid);
    await mustSettled(params.pid);
    return splitChapter(store, params.pid, params.cid, { offset: body.offset, title: body.title, restoreId: body.restoreId, rawTitle: body.rawTitle, kind: body.kind });
  });

  router.get('/api/projects/:pid/search', async (req, res, { params, query }) => {
    await mustProject(params.pid);
    const q = String(query.q || '');
    if (q.length > 200) throw httpError(400, 'badQuery', '搜的字太长了，控制在 200 字以内。');
    return searchProject(store, params.pid, q, { limit: query.limit });
  });

  // ---------- 章节卡 ----------
  router.get('/api/projects/:pid/cards', async (req, res, { params }) => {
    await mustProject(params.pid);
    // 任务表先看内存里的（jobs.json 最多晚 300 毫秒才落盘，通读刚做完就来拉会拿到旧的「补读」名单）
    const jobsNow = ctx.jobs?.list
      ? ctx.jobs.list(params.pid).then((list) => ({ jobs: list.slice().reverse() }), () => store.getJobs(params.pid))
      : store.getJobs(params.pid);
    const [cards, ch, jobs] = await Promise.all([
      store.listCards(params.pid), store.getChapters(params.pid), jobsNow,
    ]);
    const byId = new Map(cards.map((c) => [c.chapterId, c]));
    // 读没读和通读任务用同一个判断（read.mjs 的 cardStatus）：hash、提示词版本对得上；演示模式读的卡，换成 Claude 以后算没读（规格 17.9 第 3 条）
    const { missing, mockRead } = cardStatus(ch.chapters, cards, { settings: ctx.settings?.get?.() || {} });
    // 读失败的章：看最近一个通读任务的 result.failed
    let failed = [];
    const reads = (jobs.jobs || []).filter((j) => j.type === 'read' && Array.isArray(j.result?.failed));
    if (reads.length) {
      const last = reads[reads.length - 1];
      failed = last.result.failed.filter((f) => f && f.chapterId && missing.includes(f.chapterId))
        .map((f) => ({ chapterId: f.chapterId, message: String(f.message || 'AI 这次没读出来') }));
    }
    return { cards, missing, failed, mockRead };
  });

  // ---------- 故事档案 ----------
  router.get('/api/projects/:pid/bible', async (req, res, { params }) => {
    await mustProject(params.pid);
    return store.getBible(params.pid);
  });

  router.put('/api/projects/:pid/bible', async (req, res, { params, body, query }) => {
    await mustProject(params.pid);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'badBody', '发过来的档案不完整。刷新页面再试。');
    const { rev, ...rest } = body;
    return store.saveBible(params.pid, rest, { expectRev: rev ?? 0, by: 'user', keepBefore: keepBeforeOf(query) });
  });

  async function chapterOrder(pid) {
    const ch = await store.getChapters(pid);
    return new Map(ch.chapters.map((c) => [c.id, c.order]));
  }

  // 并人物、回答「是不是同一个人」：在档案的写队列里对最新的那份做（patchBible），
  // 不再「先读再带着刚读到的 rev 存」——AI 正好在中间往档案里写了东西时，编剧不会白挨一个 409（K1 留的问题，K3 修）。
  // 请求里带了 rev 才按 rev 检查（和 PUT 一样）。
  const checkRev = (d, rev) => { if (rev != null && Number(rev) !== (d.rev ?? 0)) throw new ConflictError(d); };

  router.post('/api/projects/:pid/bible/merge', async (req, res, { params, body }) => {
    await mustProject(params.pid);
    if (!body.keep || !body.drop) throw httpError(400, 'badBody', '要说清楚留下谁、并掉谁。');
    const order = await chapterOrder(params.pid);
    return store.patchBible(params.pid, (bible) => {
      checkRev(bible, body.rev);
      mergeCharacters(bible, body.keep, body.drop, order);
    }, { by: 'user' });
  });

  router.post('/api/projects/:pid/bible/ask', async (req, res, { params, body }) => {
    await mustProject(params.pid);
    if (!['same', 'different'].includes(body.answer)) throw httpError(400, 'badBody', '回答只能是「是同一个人」或「不是」。');
    const order = await chapterOrder(params.pid);
    return store.patchBible(params.pid, (bible) => {
      checkRev(bible, body.rev);
      const ask = (bible.mergeAsks || []).find((m) => m.id === body.id);
      if (!ask) throw httpError(404, 'notFound', '这条提示已经处理过了。刷新一下。');
      if (body.answer === 'same') {
        // 出场多的那个留下
        const a = bible.characters.find((c) => c.id === ask.a);
        const b = bible.characters.find((c) => c.id === ask.b);
        const [keep, drop] = (b && a && (b.chapterCount || 0) > (a.chapterCount || 0)) ? [ask.b, ask.a] : [ask.a, ask.b];
        mergeCharacters(bible, keep, drop, order);
        const m = bible.mergeAsks.find((x) => x.id === body.id);
        if (m) m.state = 'same';
      } else {
        ask.state = 'different';
      }
    }, { by: 'user' });
  });

  // ---------- 分集大纲 ----------
  // 读大纲时带上一版：prev = { at, episodes } | null（规格 16.2 第 3 条）
  async function planWithPrev(pid, plan) {
    const prev = await store.getPlanPrev(pid).catch(() => null);
    return { ...plan, prev: prev ? { at: prev.at, episodes: prev.plan.episodes } : null };
  }

  router.get('/api/projects/:pid/plan', async (req, res, { params }) => {
    await mustProject(params.pid);
    return planWithPrev(params.pid, await store.getPlan(params.pid));
  });

  router.put('/api/projects/:pid/plan', async (req, res, { params, body, query }) => {
    await mustProject(params.pid);
    if (!body || !Array.isArray(body.episodes)) throw httpError(400, 'badBody', '发过来的分集大纲不完整。刷新页面再试。');
    const { rev, prev: _prev, ...rest } = body;
    // 重算 no / planHash / link 在 store.savePlan 里（锁里按盘上最新的那份算）
    return planWithPrev(params.pid, await store.savePlan(params.pid, rest, { expectRev: rev ?? 0, by: 'user', keepBefore: keepBeforeOf(query) }));
  });

  // 现在这份和留着的上一版对调（换回去之后还能再换回来）；算人改的
  router.post('/api/projects/:pid/plan/restore-prev', async (req, res, { params }) => {
    await mustProject(params.pid);
    return planWithPrev(params.pid, await store.swapPlanPrev(params.pid, { by: 'user' }));
  });

  // ---------- 剧本 ----------
  router.get('/api/projects/:pid/scripts', async (req, res, { params }) => {
    await mustProject(params.pid);
    return store.listScripts(params.pid);
  });

  async function mustScript(pid, eid) {
    const s = await store.getScript(pid, eid);
    if (!s) throw httpError(404, 'notWritten', '这一集还没写。');
    return s;
  }

  router.get('/api/projects/:pid/scripts/:eid', async (req, res, { params }) => {
    await mustProject(params.pid);
    return mustScript(params.pid, params.eid);
  });

  router.put('/api/projects/:pid/scripts/:eid', async (req, res, { params, body, query }) => {
    await mustProject(params.pid);
    if (!body || !Array.isArray(body.scenes)) throw httpError(400, 'badBody', '发过来的剧本不完整。刷新页面再试。');
    const old = await store.getScript(params.pid, params.eid);
    const { rev, ...rest } = body;
    const next = { ...rest, episodeId: params.eid };
    if (!['draft', 'edited', 'final'].includes(next.status)) next.status = old?.status || 'edited';
    if (old) {
      if (old.status === 'final' && next.status === 'final') {
        throw httpError(409, 'final', '这一集已经定稿了。要改的话先点「取消定稿」。', { current: old });
      }
      const contentChanged = scriptContent(old) !== scriptContent(next);
      if (contentChanged && next.status === 'draft') next.status = 'edited';
    }
    return store.saveScript(params.pid, next, { expectRev: rev ?? (old ? undefined : 0), by: 'user', keepBefore: keepBeforeOf(query) });
  });

  router.get('/api/projects/:pid/scripts/:eid/history', async (req, res, { params }) => {
    await mustProject(params.pid);
    return store.listHistory(params.pid, params.eid);
  });

  router.get('/api/projects/:pid/scripts/:eid/history/:hid', async (req, res, { params }) => {
    await mustProject(params.pid);
    const s = await store.getSnapshot(params.pid, params.eid, params.hid);
    if (!s) throw httpError(404, 'notFound', '找不到这一版，可能已经被清掉了。');
    return s;
  });

  router.post('/api/projects/:pid/scripts/:eid/history', async (req, res, { params, body }) => {
    await mustProject(params.pid);
    await mustScript(params.pid, params.eid);
    const label = String(body.label || '').trim().slice(0, 60) || '手动存的一版';
    // 可以带一份 script：存这一份（冲突时没选的那版只在浏览器里）；不带就存盘上现在的
    let script = null;
    if (body.script != null) {
      if (typeof body.script !== 'object' || !Array.isArray(body.script.scenes)) throw httpError(400, 'badBody', '要存的那一版不完整。刷新页面再试。');
      const { rev: _r, ...rest } = body.script;
      script = rest;
    }
    return store.snapshot(params.pid, params.eid, { kind: 'manual', label, script });
  });

  router.post('/api/projects/:pid/scripts/:eid/restore', async (req, res, { params, body }) => {
    await mustProject(params.pid);
    const cur = await mustScript(params.pid, params.eid);
    const snap = body.hid ? await store.getSnapshot(params.pid, params.eid, body.hid) : null;
    if (!snap || !snap.script) throw httpError(404, 'notFound', '找不到这一版，可能已经被清掉了。');
    await store.snapshot(params.pid, params.eid, { kind: 'auto', label: '恢复之前' });
    // 在剧本的写队列里换（规格 11.1：不「先读再存」），对着那一刻最新的那份决定定稿状态
    return store.patchScript(params.pid, params.eid, (latest) => {
      const { rev: _r, ...body } = snap.script;
      const restored = { ...body, episodeId: params.eid };
      if (restored.status === 'final' && (latest || cur).status !== 'final') restored.status = 'edited';
      return restored;
    }, { by: 'restore' });
  });
}

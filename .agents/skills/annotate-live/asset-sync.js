'use strict';
/* ============================================================
   资产改了自动核对（2026-12-01 他定方案 A；12-02 审过重写）
   资产改了，用到它的提示词要再对一遍（公用/资产改过.js）。以前要人到提示词页一条一条点「照新资产改」或「还对得上，沿用」，不点就锁着批准出片。
   现在本机服务盯着资产（资产/人物和道具、资产/场景 里的图和音色，全局资产的字和场景描述，流水线.json），静下来 quiet 以后自己对：
     对哪几条：各段最新那一版、没出过片的提示词，只看这一条真用到的资产（参考素材映射挂的、镜头表那几镜出场的；同一地方的变体共用场景描述）
     谁来对：DeepSeek 接口在后台做（jobs.js 的 silentAsk），不开窗口、不抢焦点；本机没配 DeepSeek 就不自动，页面照旧手点
     对完：都对得上（AI 回 []）一字不动，只把稿子的时间更新，批准出片就开了；对不上的只改那几处（改前那一版不留历史记录，12-08 他定：没出片之前不存），
           写稿资料的分镜稿、参考素材映射跟着换（落盘借「按批注改提示词」，在稿子的锁里比一遍原文，核对的时候人改过字就不动）
     不碰：出过片、正在出片的；有任务在做这一条的；旁边有批注没交的；手写稿、自由稿；剧本重新定稿、换了拍摄风格的（这两样要人看）
     不翻旧账：每个项目头一回看时记下「起点」，起点以前就改了的不自动（页面照旧手点，或点重试）
     一次只对一条：做完一条再看下一条，不占满任务位、不挡人点的活
   记录：项目/<P>/历史记录/AI任务/自动联动.json：{ 起点, items: { 段/名: { sig, 状态, 时间, 资产, 摘要, 改了, 改动, 错误, 任务, 已读 } } }
     状态：在核对 → 无冲突 / 已同步 / 未完成。同一版稿、同一批改动（sig）只对一次，没成的不自己重来（页面点重试）；服务重开时没对完的再对一回。
   接口（server.js 查过 X-Antou）：
     GET  /api/asset-sync?p=项目[&s=段]      { autoOk, 起点, items }
     POST /api/asset-sync?p=项目&ack=段/名    那一行「知道了」
     POST /api/asset-sync?p=项目&s=段&n=名    马上对这一条（不看起点、不看对过没有：页面「重试」）
   关掉：环境变量 ANTOU_ASSET_SYNC=0。测试：node --test 通用工具/测试/资产自动联动_测试.cjs
   ============================================================ */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const KIND = '自动照新资产改';
const FILE = ['历史记录', 'AI任务', '自动联动.json'];
const KEEP = 200;   // 一个项目最多记这么多条
const MEDIA_RE = /\.(png|jpe?g|webp|wav|mp3|m4a|ogg|aac|flac)$/i;
const CAND_RE = /_(候选|白模帧)\.[^.]+$/i;
const WORD_RE = /(_提示词\.txt|_场景描述\.md|_GEO底稿\.md)$/i;   // _GEO底稿.md：老的场景描述，照认
const two = n => String(n).padStart(2, '0');
const nowText = (d = new Date()) => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
const timeOf = t => { const n = Date.parse(String(t || '').trim().replace(' ', 'T')); return isNaN(n) ? 0 : n; };
const unbom = s => String(s).replace(/^\uFEFF/, '');
const str = v => typeof v === 'string' ? v : '';

/* 记录：任务那头（kinds，jobs.js 里）和本机服务这头共用；读、写都在同一把锁里。
   Windows 上别的程序（杀毒、索引）正开着它时读、换会撞 EPERM：歇一下再来，一共等约 6 秒（照 jm-video.js 的 move；12-02 试的时候撞上过，记录没写上） */
const BUSY = /^(EPERM|EBUSY|EACCES)$/;
async function patient(fn) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) { if (i >= 12 || !BUSY.test(e.code)) throw e; await new Promise(r => setTimeout(r, i * 100)); }
  }
}
function makeRecs(pj, withLocks) {
  const at = p => pj(p, ...FILE);
  async function load(p) {   // 还没有、坏了的当空的；读不了的报出来（不拿空的盖掉原来的）
    let raw;
    try { raw = await patient(() => fsp.readFile(at(p), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return { items: {} }; throw e; }
    try { const d = JSON.parse(unbom(raw)); if (d && typeof d === 'object' && d.items && typeof d.items === 'object' && !Array.isArray(d.items)) return d; } catch (e) { /* 坏了 */ }
    return { items: {} };
  }
  const edit = (p, fn) => withLocks([at(p)], async () => {
    const d = await load(p), tmp = at(p) + '.antou-tmp';
    fn(d);
    const ks = Object.keys(d.items);
    if (ks.length > KEEP) for (const k of ks.sort((a, b) => timeOf(d.items[a].时间) - timeOf(d.items[b].时间)).slice(0, ks.length - KEEP)) delete d.items[k];
    await fsp.mkdir(path.dirname(at(p)), { recursive: true });
    await fsp.writeFile(tmp, JSON.stringify(d, null, 2) + '\n', 'utf8');
    await patient(() => fsp.rename(tmp, at(p))).catch(async e => { await fsp.unlink(tmp).catch(() => {}); throw e; });
    return d;
  });
  return { load: p => withLocks([at(p)], () => load(p)), edit };
}

/* ---------- 任务那头：jobs.js 在 PF.wrap 以前登记（和 review-fork.js 一样借「按批注改提示词」的 book、apply） ----------
   ask：jobs.js 的 silentAsk（后台问 DeepSeek，不开窗口）。做完一条叫 after（本机服务挂上：接着看下一条） */
function kinds({ pj, fail, exists, nameOk, RE_VP, vpPath, filmed, withFileLocks, today, nowText: now = nowText, edit, ask, log = () => {} }) {
  const { book: editBook, apply: editApply } = edit;   // 这会儿先拿住：后面 PF.wrap 包的是这一样自己的 book
  const Recs = makeRecs(pj, withFileLocks);
  const par = j => j.参数 && typeof j.参数 === 'object' ? j.参数 : {};
  const put = (j, rec) => Recs.edit(j.项目, d => {
    d.items[j.段 + '/' + j.名] = { sig: str(par(j).sig), 时间: now(), 资产: str(par(j).资产), ...rec, 任务: j.dir ? path.relative(pj(j.项目), j.dir).split(path.sep).join('/') : '', 已读: false };
  }).catch(e => log('资产改了自动核对：' + j.项目 + ' ' + j.段 + '/' + j.名 + ' 的记录没写上（' + e.message + '）'));
  const next = () => { if (K.after) setTimeout(K.after, 50); };
  const failed = async (j, e) => { await put(j, { 状态: '未完成', 错误: j.停 ? '你点了停' : e.message || String(e) }); next(); throw e; };
  const K = {
    title: j => '资产改了自动核对 · ' + str(j.名).replace(/\.txt$/i, ''), need: ['段'], key: j => j.段 + '/' + j.名, file: j => j.段 + '/' + j.名,   // file 和按批注改提示词一样：同一份稿一次只做一件
    async prep(j) {
      if (!nameOk(str(j.名)) || !RE_VP.test(j.名)) throw fail('要说清是哪一条视频提示词');
      if (!(await exists(vpPath(j)))) throw fail('这一条提示词不在了');
      const f = filmed ? await filmed.state(j.项目, j.段, j.名) : null;
      if (f && f.出过片) throw fail('这一版出过片了，自动核对不动它');
      if (typeof par(j).baseRaw !== 'string' || !str(par(j).note).trim()) throw fail('自动核对是本机服务自己开的，缺材料');
      j.images = (Array.isArray(par(j).images) ? par(j).images : []).filter(x => typeof x === 'string');
    },
    book: j => editBook(j, { note: str(par(j).note), head: [
      '# 任务：资产改了，对一遍这条视频提示词（后台自动核对）',
      '',
      '今天 ' + today() + '。下面这份 Seedance 视频提示词「' + j.名 + '」写好以后，它用到的资产又改过（见下面「批注」）。照新的对一遍：只改对不上的地方，别的一字不动；都对得上就回 []。',
      ...(str(par(j).scene) ? ['这一条用的场景是「' + par(j).scene + '」。场景描述里写到同一个地方别的时候、别的朝向的（比如人散以后、朝西反打），这一条用不上的不往里加。'] : []),
    ] }),
    async ask(j, book, files, images) {
      try { if (!ask) throw fail('本机没配 DeepSeek，后台核对不了：到提示词页点「照新资产改」'); return await ask(j, book, files, images); }
      catch (e) { return failed(j, e); }
    },
    async apply(j, text) {
      const p = par(j);
      let r;
      try { r = await editApply(j, text, { baseRaw: p.baseRaw, note: str(p.note), noFork: true }); }
      catch (e) { return failed(j, e); }
      const n = r.改了 || 0;
      await put(j, n ? { 状态: '已同步', 摘要: '照「' + str(p.资产) + '」改了 ' + n + ' 处', 改了: n, 改动: (r.改动 || []).slice(0, 30) }
        : { 状态: '无冲突', 摘要: '对过「' + str(p.资产) + '」，都对得上：一字没改，批准出片开了', 改了: 0 });
      next();
      return r;
    },
    after: null,
  };
  return { KINDS: { [KIND]: K } };
}

/* ---------- 本机服务这头：盯着资产、找出要对的、一条一条交给上面那样事 ---------- */
function makeAssetSync({ ROOT, TOOLS, jobs, filmed, withLocks = (ps, fn) => fn(), log = () => {}, quiet = 60e3, tick = 60e3, clock = () => Date.now() }) {
  const Core = require(path.join(TOOLS, '公用', '核心.js'));
  const SB = require(path.join(TOOLS, '公用', '关键帧绑定.js'));
  const AP = require(path.join(TOOLS, '公用', '资产路径.js'));
  const AssetEdit = require(path.join(TOOLS, '公用', '资产改过.js'));
  const PromptDraft = require(path.join(TOOLS, '公用', '写稿状态.js'));
  const Voice = (() => { try { return require(path.join(TOOLS, '公用', '音色.js')); } catch (e) { return null; } })();
  const TxtWord = (() => { try { return require(path.join(TOOLS, '公用', '文字描写.js')); } catch (e) { return null; } })();
  const HOME = path.join(ROOT, '项目');
  const pj = (p, ...parts) => path.join(HOME, p, ...parts);
  const Recs = makeRecs(pj, withLocks);
  const BOOT = clock();
  const segOk = s => /^[0-9]+(?:-[0-9]+)*$/.test(String(s || ''));
  const segDir = s => '第' + s + '段';
  const baseOf = f => str(f).replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, '');
  const err = (status, msg) => Object.assign(new Error(msg), { status });
  const exists = p => fsp.stat(p).then(() => true, () => false);
  const mtimeOf = async p => { try { const st = await fsp.stat(p); return st.isFile() ? Math.floor(st.mtimeMs) : 0; } catch (e) { return 0; } };
  const readJson = async p => { try { return JSON.parse(unbom(await fsp.readFile(p, 'utf8'))); } catch (e) { return null; } };
  const ok = () => !!(jobs && jobs.silentOk && jobs.silentOk());
  const K = jobs && jobs.KINDS ? jobs.KINDS[KIND] : null;
  if (K) K.after = () => kick();
  const isScene = e => e.改了 === 'GEO底稿' || ['场景', '场景图', '场景文字'].includes(e.类别);
  /* 换了拍摄风格：跟着全片的看全片换的时间，另选了的看这一场换的时间（和 流水线.js 的 styleChangedAt 一样） */
  const styleAt = (flow, s) => Math.max(str(s.风格).trim() ? 0 : flow.风格 && str(flow.风格.名).trim() ? timeOf(flow.风格.换) : 0, timeOf(s.风格换));

  /* 这一场用到的资产各是什么时候改的：和页面 流水线.js 的 assetEdits 同一个算法（那边从资产格子算，这边从文件算） */
  async function editsOf(p, flow, s) {
    const list = k => (Array.isArray(s[k]) ? s[k] : []).filter(x => typeof x === 'string' && x);
    const entryOf = (k, n) => (Array.isArray(flow[k]) ? flow[k] : []).find(x => x && str(x.名) === n) || null;
    const times = new Map(), fileTime = async rel => { const k = str(rel).replace(/\\/g, '/'); if (!times.has(k)) times.set(k, k ? await mtimeOf(pj(p, ...k.split('/'))) : 0); return times.get(k); };
    const words = new Map(), items = [];
    const inCat = (cat, f) => { const q = str(f).split('/'); return q.length === 3 && q[0] === '资产' && q[1] === AP.dirName(cat) && Core.nameOk(q[2]); };
    const word = async (it, cat, stem) => {   // 这一格的字：只用文字的文字描写，场景的场景描述（页面 wordOf）
      if (!Core.nameOk(stem)) return;
      const dir = '提示词/全局资产/' + cat + '/', txtOnly = !!it.只字, txt = dir + stem + '_提示词.txt', gNew = dir + stem + Core.SCENE_DOC, gOld = dir + stem + Core.SCENE_DOC_OLD;
      const geo = !(cat === '场景' && !txtOnly && !Core.noGeo(s, stem)) ? '' : !(await fileTime(gNew)) && (await fileTime(gOld)) ? gOld : gNew;   // 场景描述：新的没有、老的 GEO 底稿还在，就认老的（和页面的 sceneDocAt 一样）
      words.set(it, { cat, name: it.名称 || stem, txtOnly, txt, hasTxt: (await fileTime(txt)) > 0, geo, hasGeo: !!geo && (await fileTime(geo)) > 0 });
    };
    const img = async (类别, 名称, f) => { const it = { 类别, 名称, at: (await fileTime(f)) ? f : '', 文件: f, own: true }; items.push(it); return it; };
    for (const k of ['人物', '道具']) for (const n of list(k)) {
      if (k === '人物' && Voice && n === Voice.NARRATOR) continue;   // 旁白是画外音，资产格子里没有它
      const e = entryOf(k, n), imgs = e && Array.isArray(e.资产) ? e.资产.filter(x => typeof x === 'string' && x) : [];
      for (const f of imgs) { const it = await img(k, n, f); if (inCat(k, f)) await word(it, k, baseOf(f)); }
      if (!imgs.length) { const it = { 类别: k, 名称: n, at: '', own: true, ...(Core.noImg(s, k, n) ? { 只字: true } : {}) }; items.push(it); await word(it, k, n); }
    }
    for (const field of ['人物图', '道具图']) for (const f of list(field)) await img(field, baseOf(f), f);   // 这一段的图当人物、道具用的：只看图
    for (const f of list('场景图')) { const it = await img('场景图', baseOf(f), f); if (inCat('场景', f)) await word(it, '场景', baseOf(f)); }
    for (const t of [...new Set(list('场景文字'))]) {
      const stem = Core.sceneStem(t), it = { 类别: '场景文字', 名称: stem, at: '', 文字: t, own: true, ...(Core.noImg(s, '场景', stem) ? { 只字: true } : {}) };
      items.push(it);
      if (stem) await word(it, '场景', stem);
    }
    const rows = ['人物', '道具'].flatMap(k => list(k).map(n => { const e = entryOf(k, n); return e ? { 类别: k, 名称: n, 改: timeOf(e.改), 描写改: timeOf(e.描写改), 描写: str(e.描写) } : null; })).filter(Boolean);
    const scMod = flow.场景改 && typeof flow.场景改 === 'object' ? flow.场景改 : {}, lines = str(flow.场景).split(/\r?\n/).map(x => x.trim()).filter(Boolean);   // 全片场景里那一句改过（11-23）
    const scRows = [...new Set([...list('场景文字').map(Core.sceneStem), ...list('场景图').map(baseOf)])].filter(n => n && scMod[n]).map(n => ({ 类别: '场景', 名称: n, 改: 0, 描写改: timeOf(scMod[n]), 描写: lines.find(l => Core.sceneStem(l) === n) || '' }));
    const edits = [...AssetEdit.rowEdits([...rows, ...scRows]), ...(s.出场改 ? [{ 类别: '', 名称: '', 改了: '出场', 时间: timeOf(s.出场改) }] : []),
      ...AssetEdit.editsOf(items, it => words.get(it) || null, f => times.get(str(f).replace(/\\/g, '/')) || 0)];
    return { items, words, edits, entryOf };
  }
  /* 交给 AI 的批注：和提示词页「照新资产改」（fixByAssets）写的一样；换过的图让 AI 打开看 */
  async function noteOf(p, info, ed) {
    const full = rel => pj(p, ...str(rel).replace(/\\/g, '/').split('/')), list = [], images = [];
    const look = async rel => { const a = full(rel); if (/\.(png|jpe?g|webp)$/i.test(a) && !images.includes(a) && await exists(a)) images.push(a); };
    for (const e of ed) {
      let t = null;
      if (e.改了 === '描写') t = str(e.字);
      else if (e.改了 === '图') { t = full(e.文件); await look(e.文件); }
      else if (e.改了 === '图或音色') { const row = info.entryOf(e.类别, e.名称); t = AssetEdit.rowText(row, full); for (const f of row && Array.isArray(row.资产) ? row.资产 : []) await look(f); }
      else if (e.改了 === '出场') t = AssetEdit.castText(info.items, it => info.words.get(it) || null, full);
      else { const raw = await fsp.readFile(full(e.文件), 'utf8').catch(() => null); t = raw == null ? null : e.改了 === '文字描写' && TxtWord ? TxtWord.bodyOf(unbom(raw)) : unbom(raw); }
      if (t && t.trim()) list.push({ ...e, 字: t });
    }
    return { text: list.length ? AssetEdit.general(list) : '', images };
  }

  /* 一个项目里要对的：{ ready: [要对的，一条一项], skipped: [{ key, 原因 }], wait: 有过一会儿再看的 }。
     force：页面点的重试，不看起点、不看对过没有、不等静下来 */
  async function scan(p, { seg = '', name = '', force = false } = {}) {
    const out = { ready: [], skipped: [], wait: false };
    const flow = await readJson(pj(p, '定稿的剧本', '流水线.json'));
    if (!flow || !Array.isArray(flow.场)) return out;
    const map = (await readJson(pj(p, '资产', '参考素材映射.json'))) || {}, prompts = map.prompts && typeof map.prompts === 'object' ? map.prompts : {};
    let d = await Recs.load(p);
    if (!timeOf(d.起点)) d = await Recs.edit(p, x => { if (!timeOf(x.起点)) x.起点 = nowText(new Date(clock())); });   // 头一回看这个项目：记下起点，以前改的不翻
    const from = timeOf(d.起点), live = jobs && jobs.liveJobs ? jobs.liveJobs() : [];
    const skip = (key, why, later) => { out.skipped.push({ key, 原因: why }); if (later) out.wait = true; };
    for (const s of flow.场) {
      if (!s || !segOk(s.段) || (seg && s.段 !== seg)) continue;
      const dir = pj(p, '提示词', segDir(s.段));
      let names = [];
      try { names = (await fsp.readdir(dir, { withFileTypes: true })).filter(e => e.isFile()).map(e => e.name); } catch (e) { continue; }
      const latest = Core.vpFams(names).map(f => f.vers[f.vers.length - 1]).filter(n => !name || n === name);
      if (!latest.length) continue;
      const info = await editsOf(p, flow, s);
      if (!info.edits.length) continue;
      const paras = (Array.isArray(s.段落) ? s.段落 : []).filter(x => x && typeof x === 'object'), nos = SB.nosOf(paras), rows = paras.map((x, i) => ({ ...x, 号: nos[i] }));
      const kept = s.沿用 && typeof s.沿用 === 'object' && !Array.isArray(s.沿用) ? s.沿用 : {};
      const other = Math.max(timeOf(s.剧本定稿), styleAt(flow, s));
      for (const n of latest) {
        const key = s.段 + '/' + n, abs = path.join(dir, n), mt = await mtimeOf(abs);
        if (!mt) continue;
        const since = Math.max(mt, timeOf(kept['提示词/' + n])), ent = prompts['提示词/' + segDir(s.段) + '/' + n];
        const scope = AssetEdit.promptScope({ refs: ent && Array.isArray(ent.references) ? ent.references : [], shots: SB.shotsOf(Core.vpCode(n), n, nos), paras: rows, flow, seg: s, place: Core.sceneStem });
        const ed = AssetEdit.after(AssetEdit.forPrompt(info.edits, scope), since);
        if (!ed.length) continue;   // 这一条没用到改过的
        const sig = AssetEdit.editSig(mt, ed), rec = d.items[key];
        if (!force && rec && rec.sig === sig && !(rec.状态 === '在核对' && timeOf(rec.时间) < BOOT)) { skip(key, '对过了'); continue; }   // 服务重开前没对完的，再对一回
        if (!force && !ed.some(e => e.时间 > from + 999)) { skip(key, '起点以前改的'); continue; }
        if (other > since + 999) { skip(key, '剧本重新定稿或换了拍摄风格，要人看'); continue; }
        const f = filmed ? await filmed.state(p, s.段, n) : null;
        if (f && f.出过片) { skip(key, f.在出 ? '正在出片' : '出过片'); continue; }
        if (live.some(x => x.项目 === p && x.段 === s.段 && (!x.名 || x.名 === n || Core.taskVp(str(x.名)) === n))) { skip(key, '有任务在做', true); continue; }
        const side = await readJson(abs.replace(/\.txt$/i, '_写稿.json'));
        if (side && (side.写法 === '自由' || PromptDraft.isHand(side))) { skip(key, '手写稿'); continue; }
        if (await exists(abs.replace(/\.txt$/i, '_批注.md'))) { skip(key, '有批注没交'); continue; }
        if (!force && clock() - mt < quiet) { skip(key, '刚改过', true); continue; }
        const note = await noteOf(p, info, ed);
        if (!note.text) { skip(key, '没有能对的'); continue; }
        out.ready.push({ 项目: p, 段: s.段, 名: n, key, sig, 资产: AssetEdit.say(ed), note: note.text, images: note.images, baseRaw: await fsp.readFile(abs, 'utf8'), scene: ed.some(isScene) ? [...scope.场景].join('、') : '' });
      }
    }
    return out;
  }

  /* 开一件：先记「在核对」（同一批改动不会再开），开不成记「未完成」 */
  async function start(r, why = '') {
    await Recs.edit(r.项目, d => { d.items[r.key] = { sig: r.sig, 状态: '在核对', 时间: nowText(new Date(clock())), 资产: r.资产, 已读: false }; });
    try {
      const j = await jobs.create({ 事: KIND, 渠道: 'deepseek', 项目: r.项目, 段: r.段, 名: r.名, 参数: { sig: r.sig, 资产: r.资产, note: r.note, images: r.images, baseRaw: r.baseRaw, scene: r.scene } });
      log('资产改了，后台自动核对：' + r.项目 + ' 第' + r.段 + '段 ' + r.名 + '（' + r.资产 + '）' + why);
      return j;
    } catch (e) {
      await Recs.edit(r.项目, d => { d.items[r.key] = { ...(d.items[r.key] || {}), 状态: '未完成', 错误: e.message || String(e), 时间: nowText(new Date(clock())) }; });
      log('资产改了，后台自动核对没开成（' + r.项目 + ' ' + r.key + '）：' + e.message);
      return null;
    }
  }
  /* 一次只对一条：有一件在做就等它做完（做完叫 kick）；没在做的从要看的项目里挑下一条 */
  const dirty = new Set();
  let running = false, rerun = false;
  const busy = () => !!(jobs && jobs.liveJobs && jobs.liveJobs().some(x => x.事 === KIND));
  async function kick() {
    if (running) { rerun = true; return; }
    running = true;
    try {
      do {
        rerun = false;
        if (!ok()) { dirty.clear(); break; }   // 本机没配 DeepSeek：不自动，页面照旧手点
        for (const p of [...dirty]) {
          if (busy()) break;
          let r = null;
          try { r = await scan(p); } catch (e) { log('资产改了自动核对没看成（' + p + '）：' + e.message); }
          if (!r || (!r.wait && r.ready.length <= 1)) dirty.delete(p);
          if (r && r.ready.length) await start(r.ready[0]);
        }
      } while (rerun);
    } catch (e) { log('资产改了自动核对出错：' + e.message); }
    finally { running = false; }
  }

  /* 项目文件夹里哪个文件动了（pair-keeper.js 那一个 fs.watch 一起交过来）：是资产的给项目名，别的给 '' */
  function seen(rel) {
    const q = String(rel || '').split(/[\\/]/).filter(Boolean), file = q[q.length - 1] || '';
    if (q.length < 3 || !Core.nameOk(q[0]) || /\.antou-/i.test(file)) return '';
    if (q[1] === '定稿的剧本' && q.length === 3 && file === '流水线.json') return q[0];
    if (q[1] === '资产' && (q[2] === AP.CP || q[2] === AP.SC) && q.length === 4 && MEDIA_RE.test(file) && !CAND_RE.test(file)) return q[0];
    if (q[1] === '提示词' && q[2] === '全局资产' && q.length === 5 && WORD_RE.test(file)) return q[0];
    return '';
  }
  const timers = new Map();
  let ticker = null, closed = false;
  function onRel(rel) {   // 一个项目静下来 quiet 毫秒再看
    const p = seen(rel);
    if (!p || closed) return;
    clearTimeout(timers.get(p));
    const t = setTimeout(() => { timers.delete(p); dirty.add(p); kick(); }, quiet);
    if (t.unref) t.unref();
    timers.set(p, t);
  }
  /* 服务开起来：各项目看一遍（关着的时候改的，起点以后的也对上）；以后每 tick 看一眼还有没有等着的 */
  function begin({ sweepAfter = 8e3 } = {}) {
    if (closed || process.env.ANTOU_ASSET_SYNC === '0') return;
    const t = setTimeout(async () => {
      try { for (const e of await fsp.readdir(HOME, { withFileTypes: true })) if (e.isDirectory() && Core.nameOk(e.name)) dirty.add(e.name); } catch (e) { return; }
      kick();
    }, sweepAfter);
    if (t.unref) t.unref();
    ticker = setInterval(() => { if (dirty.size) kick(); }, tick);
    if (ticker.unref) ticker.unref();
  }
  function close() { closed = true; clearInterval(ticker); for (const t of timers.values()) clearTimeout(t); timers.clear(); dirty.clear(); if (K) K.after = null; }

  async function handle(req, res, url, { json }) {
    const q = url.searchParams, p = str(q.get('p')), seg = str(q.get('s')), n = str(q.get('n')), ack = str(q.get('ack'));
    if (!Core.nameOk(p) || !(await exists(pj(p)))) throw err(400, '没有这个项目');
    if (seg && !segOk(seg)) throw err(400, '段号不对');
    if (req.method === 'GET') {
      const d = await Recs.load(p), items = {};
      for (const [k, v] of Object.entries(d.items)) if (!seg || k.startsWith(seg + '/')) items[k] = v;
      return json(res, { autoOk: ok(), 起点: str(d.起点), items });
    }
    if (req.method !== 'POST') throw err(405, '只能看（GET），或者「知道了」、马上对一条（POST）');
    if (ack) { await Recs.edit(p, d => { if (d.items[ack]) d.items[ack].已读 = true; }); return json(res, { ok: true }); }
    if (!seg || !Core.nameOk(n)) throw err(400, '要说清第几段（s）、哪一条（n）');
    if (!ok()) return json(res, { autoOk: false, started: [], skipped: [] });
    const r = await scan(p, { seg, name: n, force: true }), started = [];
    for (const x of r.ready) if (await start(x, '（页面点的重试）')) started.push({ key: x.key, 资产: x.资产 });
    return json(res, { autoOk: true, started, skipped: r.skipped });
  }
  return { KIND, seen, scan, kick, onRel, begin, close, handle, load: Recs.load };
}

module.exports = makeAssetSync;
module.exports.kinds = kinds;
module.exports.KIND = KIND;

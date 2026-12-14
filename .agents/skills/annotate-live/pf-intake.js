'use strict';
/* 收初步剧本：小说改编写好的剧本送进流水线（2026-12-14 他定「把小说改编对接到流水线」，方案他看过点了「照这个做」）。
   一集一段，当这一段的「初步剧本」收进来（pf = 初步剧本，见 prompt-first.js）：第 N 集 → 第N-1段（段号由小说改编那头给）。
   只往前送，不往回改：流水线里动过的段（出过片、写了提示词、提炼过分镜、人改过初步剧本）一律不碰。
   约定全文在规格里（三头共用）：E:\童大圣药膳鸡\临时_对接流水线\对接规格.md 第 3 节。
     POST /api/pf-intake  { 项目, 新建?, 试?, 来自: { 改编, 书 }, 人物: [{ 名, 描写 }], 段: [{ 段, 集, 名, 指纹, 文本 }] }
       试：只算不写，回每一段「会怎么做」；不是试：真写，回「做了什么」。
       回 { 项目, 有项目, 建了项目, 段: [{ 段, 集, 做: 新建|更新|一样|不动, 自己的, 为什么 }], 人物: [加进人物表的名字] }
       出错：400 请求不对、404 没有这个项目、409 流水线读不出来、413 太大（一句大白话，由 server.js 的 handle 发）。
   只有这里写流水线的文件；小说改编那头只经 HTTP 叫它，这里不读不写 项目\.改编。
   真写时整件事在一把锁里（流水线.json 和这回各段的初步剧本，和页面存稿、AI 任务同一把），锁里重新读、重新定。
   写的先后：旧稿先挪进历史记录 → 写流水线.json → 写新的初步剧本。半路断了，下回再送照「稿没了」算更新，自己补上。
   用法：const pfIntake = require('./pf-intake.js')({ ROOT, TOOLS, log, withLocks })；handle(req, res, url, { json, readBody, httpErr })；
         run(body) 是不带 HTTP 的那一层（测试直接调）。
   测试：node --test 通用工具/测试/收初步剧本_测试.cjs */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

module.exports = function makePfIntake({ ROOT, TOOLS, log = () => {}, withLocks = async (paths, fn) => fn() }) {
  const Core = require(path.join(TOOLS, '公用', '核心.js'));
  const { PJ_DIRS } = require(path.join(TOOLS, '公用', '命名规则.js'));
  const Hist = require(path.join(TOOLS, '公用', '历史记录.js'));
  const HOME = path.join(ROOT, '项目');
  const MAX_BODY = 32 * 1024 * 1024, MAX_SEGS = 400, MAX_TEXT = 300000, MAX_NAME = 60, MAX_PROJECT = 60;
  const VIDEO = /\.(mp4|m4v|mov|webm)$/i;
  const SEG_RE = /^[0-9]+(-[0-9]+)*$/;
  const SHA_RE = /^[0-9a-f]{64}$/i;
  const SAY = {   // 原样回给页面的话（规格 3.2）
    filmed: '这一段已经出过片', other: '这个段号已经有别的剧本', none: '流水线里还没有', prompts: '这一段已经写了提示词',
    distilled: '这一段已经提炼过分镜', edited: '你在流水线里改过这一段的初步剧本', same: '送过了，没变', changed: '送过，后来剧本改了',
  };
  const EMPTY_FLOW = () => ({ 梗概: '', 人物: [], 场景: '', 场景图: [], 道具: [], 场: [], 可用: {} });

  const two = n => String(n).padStart(2, '0');
  const nowText = (d = new Date()) => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());   // 和 jobs.js 一样：本机时间
  const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
  const chars = s => [...s].length;   // 几个字（不按 UTF-16 算）
  const str = v => typeof v === 'string' ? v : '';
  const plainObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const hidden = n => n.startsWith('.') || n.startsWith('~$');
  const segDir = seg => '第' + seg + '段';
  const ls = p => fsp.readdir(p, { withFileTypes: true }).catch(e => { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return []; throw e; });
  const exists = p => fsp.stat(p).then(() => true, () => false);
  async function writeFile(p, data) {   // 先写在旁边，写完再换上：原处不留半截文件
    await fsp.mkdir(path.dirname(p), { recursive: true });
    const tmp = p + '.antou-tmp';
    try { await fsp.writeFile(tmp, data); await fsp.rename(tmp, p); }
    catch (e) { await fsp.unlink(tmp).catch(() => {}); throw e; }
  }

  /* ---------- 查请求（规格 3.1） ---------- */
  /* 项目名：Windows 文件名里不许有的字、藏起来的（. $ ~$ 开头）、设备名都不要 */
  function projectWhy(name) {
    if (!name) return '项目名不能空着';
    if (chars(name) > MAX_PROJECT) return '项目名最多 ' + MAX_PROJECT + ' 个字';
    if (/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name)) return '项目名里不能有 \\ / : * ? " < > | 这些字';
    if (/[. ]$/.test(name)) return '项目名结尾不能是点或空格';
    if (/^\.+$/.test(name) || /^(\.|\$|~\$)/.test(name)) return '项目名不能以点、$、~$ 开头';
    if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(name)) return '「' + name + '」是 Windows 留着自己用的名字，换一个';   // 自己加的（规格没写）：这种名字建不了文件夹
    return '';
  }
  function check(body, fail, dry) {
    if (!plainObj(body)) fail(400, '请求要是一个 JSON 对象');
    if (typeof body.项目 !== 'string') fail(400, '要写送到哪个项目（项目）');
    const 项目 = body.项目.trim(), why = projectWhy(项目);
    if (why) fail(400, why);
    for (const k of ['新建', '试']) if (body[k] !== undefined && typeof body[k] !== 'boolean') fail(400, k + ' 只能是 true 或 false');
    const from = body.来自;
    if (!plainObj(from) || typeof from.改编 !== 'string' || !from.改编.trim()) fail(400, '要写是哪本书送来的（来自.改编）');
    if (from.书 !== undefined && typeof from.书 !== 'string') fail(400, '书名（来自.书）要是文字');
    if (body.人物 !== undefined && !Array.isArray(body.人物)) fail(400, '人物 要是一个列表');
    const people = [];
    for (const p of body.人物 || []) {
      if (!plainObj(p) || typeof p.名 !== 'string' || (p.描写 !== undefined && typeof p.描写 !== 'string')) fail(400, '人物 里每一个要写 名（文字），描写 也只能是文字');
      if (p.名.trim()) people.push({ 名: p.名.trim(), 描写: str(p.描写) });
    }
    if (!Array.isArray(body.段) || !body.段.length) fail(400, '要送至少一段（段）');
    if (body.段.length > MAX_SEGS) fail(400, '一回最多送 ' + MAX_SEGS + ' 段');
    const seen = new Set(), segs = [];
    for (const x of body.段) {
      if (!plainObj(x) || typeof x.段 !== 'string') fail(400, '段 里每一段要写段号（段）');
      const seg = Core.normSeg(x.段);
      if (!SEG_RE.test(seg)) fail(400, '段号不对：「' + x.段 + '」（只能是数字和 -，如 3-1）');
      if (seen.has(seg)) fail(400, '第' + seg + '段 送了两回');
      seen.add(seg);
      if (!Number.isInteger(x.集) || x.集 < 1) fail(400, '第' + seg + '段 的集号（集）要是正整数');
      if (typeof x.名 !== 'string' || chars(x.名) > MAX_NAME) fail(400, '第' + seg + '段 的名字（名）要是文字，最多 ' + MAX_NAME + ' 个字');
      if (typeof x.指纹 !== 'string' || !SHA_RE.test(x.指纹)) fail(400, '第' + seg + '段 的指纹不对（要 64 位十六进制）');
      const 指纹 = x.指纹.toLowerCase();
      let text = null;
      if (!dry) {
        if (typeof x.文本 !== 'string' || !x.文本.trim()) fail(400, '第' + seg + '段 没带剧本的字（文本）');
        if (chars(x.文本) > MAX_TEXT) fail(400, '第' + seg + '段 的剧本太长了（最多 ' + MAX_TEXT + ' 字）');
        text = Buffer.from(x.文本, 'utf8');
        if (sha256(text) !== 指纹) fail(400, '第' + seg + '段 的字和指纹对不上：没收，重新送一回');
      }
      segs.push({ 段: seg, 集: x.集, 名: x.名, 指纹, text });
    }
    return { 项目, dry: !!dry, 新建: body.新建 === true, 来自: { 改编: from.改编.trim(), 书: str(from.书).trim() }, people, segs };
  }

  /* ---------- 项目在哪 ---------- */
  /* 盘上已经有只差大小写的同名文件夹：用盘上那个名字；没有给 null */
  async function findProject(name) {
    const dirs = (await ls(HOME)).filter(e => e.isDirectory() && !hidden(e.name));
    const hit = dirs.find(e => e.name === name) || dirs.find(e => e.name.toLowerCase() === name.toLowerCase());
    return hit ? hit.name : null;
  }
  /* 项目里的路径：拼出来必须还在 项目/<名>/ 里面（名字、段号前面查过，这里再兜一道） */
  function inProject(name, ...parts) {
    const base = path.join(HOME, name), p = path.join(base, ...parts), rel = path.relative(base, p);
    if (path.relative(HOME, base).split(path.sep).length !== 1 || rel.startsWith('..') || path.isAbsolute(rel)) throw Object.assign(new Error('路径不对'), { status: 400 });
    return p;
  }
  const flowPath = name => inProject(name, '定稿的剧本', '流水线.json');

  /* 流水线.json：没有给 null；有但读不出来、样子不对 → 409，没敢动 */
  async function readFlow(name, fail) {
    let buf;
    try { buf = await fsp.readFile(flowPath(name)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    let flow;
    try { flow = JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, '')); } catch (e) { flow = null; }
    if (!plainObj(flow) || (flow.场 !== undefined && !Array.isArray(flow.场)) || (flow.人物 !== undefined && !Array.isArray(flow.人物))) fail(409, '这个项目的流水线读不出来，没敢动');
    return flow;
  }

  /* 这一段在盘上什么样（规格 3.2）：出过片、写了提示词、有老剧本、有初步剧本（和它的指纹） */
  async function lookSeg(name, seg) {
    const vids = async (...parts) => (await ls(inProject(name, ...parts))).some(e => e.isFile() && VIDEO.test(e.name));
    const filmed = await vids('成片', segDir(seg)) || await vids('历史记录', '成片', segDir(seg));
    const inPrompt = await ls(inProject(name, '提示词', segDir(seg)));
    const names = inPrompt.map(e => e.name);
    const pfName = Core.pfFileIn(names);
    const pfSide = new Set(Core.PF_FILES.map(n => n.replace(/\.txt$/i, '_写稿.json')));
    // 初步剧本、它的写稿资料、藏起来的、正在写的半截（.antou-tmp；页面存稿的 .antou-draft-….tmp 也算）以外还有东西：写了提示词
    const prompts = names.some(n => !Core.isPfFile(n) && !pfSide.has(n) && !hidden(n) && !/\.antou-(tmp|draft-.*\.tmp)$/.test(n));
    const oldDocx = (await ls(inProject(name, '定稿的剧本', segDir(seg)))).some(e => e.isFile() && /\.docx$/i.test(e.name));
    const pfAbs = inProject(name, '提示词', segDir(seg), pfName);
    let draft = null;
    if (inPrompt.some(e => e.isFile() && e.name === pfName)) {
      const buf = await fsp.readFile(pfAbs);
      if (buf.length > 0) draft = sha256(buf);
    }
    return { filmed, prompts, oldDocx, pfName, pfAbs, draft };
  }

  const rowOf = (flow, seg) => flow && (flow.场 || []).find(s => plainObj(s) && Core.normSeg(String(s.段 ?? '')) === seg);
  const mineOf = (row, from, x) => !!row && plainObj(row.来源) && row.来源.改编 === from.改编 && Number(row.来源.集) === x.集;

  /* 这一段这回怎么办（规格 3.2 那张表，头一条对上的算数） */
  function decide(row, st, mine, x) {
    if (!row) {
      if (st.filmed) return ['不动', SAY.filmed];
      if (st.prompts || st.oldDocx || st.draft) return ['不动', SAY.other];
      return ['新建', SAY.none];
    }
    if (!mine) return ['不动', st.filmed ? SAY.filmed : SAY.other];
    if (st.filmed) return ['不动', SAY.filmed];
    if (st.prompts) return ['不动', SAY.prompts];
    if (str(row.剧本定稿).trim() || str(row.定稿).trim() || (Array.isArray(row.段落) && row.段落.length)) return ['不动', SAY.distilled];
    if (!Core.isPF(row)) return ['不动', SAY.other];
    if (st.draft && st.draft !== row.来源.指纹) return ['不动', SAY.edited];
    if (st.draft && st.draft === x.指纹 && (row.名 === x.名 || row.名 !== row.来源.名)) return ['一样', SAY.same];
    return ['更新', SAY.changed];
  }

  /* 项目里每一段都看一遍、定下来；flow 为 null 是还没有流水线.json；name 为 null 是项目还不在（全是新建） */
  async function plan(name, flow, req) {
    const out = [];
    for (const x of req.segs) {
      const row = name ? rowOf(flow, x.段) : null, mine = mineOf(row, req.来自, x);
      const st = name ? await lookSeg(name, x.段) : null;
      const [做, 为什么] = name ? decide(row, st, mine, x) : ['新建', SAY.none];
      out.push({ x, row, st, mine, 做, 为什么 });
    }
    return out;
  }
  /* 人物表要加的：这回有新建、更新的才加；盘上已有同名（名去空白后相同）的不加 */
  function newPeople(flow, req, acts) {
    if (!acts.some(a => a.做 === '新建' || a.做 === '更新')) return [];
    const have = new Set(((flow && flow.人物) || []).filter(plainObj).map(p => str(p.名).trim()));
    const add = [];
    for (const p of req.people) if (!have.has(p.名)) { have.add(p.名); add.push(p); }
    return add;
  }
  const reply = (name, has, made, acts, people) => ({
    项目: name, 有项目: has, 建了项目: made,
    段: acts.map(a => ({ 段: a.x.段, 集: a.x.集, 做: a.做, 自己的: a.mine, 为什么: a.为什么 })),
    人物: people.map(p => p.名),
  });

  /* ---------- 真写（规格 3.3） ---------- */
  async function commit(req, fail) {
    const outer = (await findProject(req.项目)) || req.项目;
    const locks = [flowPath(outer), ...req.segs.flatMap(x => Core.PF_FILES.map(n => inProject(outer, '提示词', segDir(x.段), n)))];   // 两种名字都锁上：老段的初步剧本叫 自由稿.txt
    return withLocks(locks, async () => {
      let name = await findProject(req.项目), made = false;   // 锁里重新认、重新读、重新定
      const had = !!name;
      if (!name) {
        if (!req.新建) fail(404, '没有这个项目');
        name = req.项目;
        for (const d of PJ_DIRS) await fsp.mkdir(inProject(name, d), { recursive: true });
        made = true;
      }
      const old = had ? await readFlow(name, fail) : null;
      const acts = await plan(name, old, req);
      const people = newPeople(old, req, acts);
      const work = acts.filter(a => a.做 === '新建' || a.做 === '更新');
      if (work.length) {
        const flow = old || EMPTY_FLOW();
        if (!Array.isArray(flow.场)) flow.场 = [];
        const time = nowText(), stamp = Hist.stampOf();
        const writes = [];
        for (const a of work) {
          const { x } = a, src = { 改编: req.来自.改编, 书: req.来自.书, 集: x.集, 名: x.名, 指纹: x.指纹, 时间: time };
          if (a.做 === '新建') {
            flow.场.push({ 段: x.段, 名: x.名, 人物: [], 道具: [], 场景图: [], 表达: '', 段落: [], 定稿: '', 剧本定稿: '', 先写提示词: true, 来源: src });   // 照总览页 addSceneDlg → putScene；不写剧本定稿、定稿（人点「提炼分镜」「定下来」才有）
            writes.push([inProject(name, '提示词', segDir(x.段), Core.PF_FILE), x.text]);
            continue;
          }
          if (a.st.draft !== x.指纹) {   // 字变了（或者稿没了）：旧稿先挪进历史记录，再写新的
            if (a.st.draft) {
              const dir = inProject(name, '历史记录', '提示词', segDir(x.段));
              let dst = path.join(dir, Hist.dated(a.st.pfName, stamp));
              if (await exists(dst)) dst = path.join(dir, Hist.dated(a.st.pfName, stamp + '-' + crypto.randomBytes(3).toString('hex')));   // 同一秒送了两回：别盖住上一份
              await fsp.mkdir(dir, { recursive: true });
              await fsp.rename(a.st.pfAbs, dst);
            }
            writes.push([a.st.pfAbs, x.text]);
          }
          if (a.row.名 === a.row.来源.名) a.row.名 = x.名;   // 人没改过名才换
          a.row.来源 = src;
        }
        if (people.length) {
          if (!Array.isArray(flow.人物)) flow.人物 = [];
          for (const p of people) flow.人物.push({ 名: p.名, 描写: p.描写, 资产: '' });
        }
        flow.场.sort((a, b) => Core.segCompare(String(plainObj(a) ? a.段 ?? '' : ''), String(plainObj(b) ? b.段 ?? '' : '')));
        await writeFile(flowPath(name), JSON.stringify(flow, null, 2) + '\n');   // 照 jobs.js 的 noteSrc；别的键原样留着
        for (const [p, buf] of writes) await writeFile(p, buf);
      }
      const n = acts.filter(a => a.做 === '新建').length, m = acts.filter(a => a.做 === '更新').length;
      log('收初步剧本：项目「' + name + '」新建 ' + n + ' 段、更新 ' + m + ' 段（小说改编' + (req.来自.书 ? '《' + req.来自.书 + '》' : ' ' + req.来自.改编) + '）');
      return reply(name, had, made, acts, people);
    });
  }

  /* 不带 HTTP 的那一层：body 是解开的 JSON；出错抛带 .status 的 Error */
  async function run(body, { httpErr } = {}) {
    const fail = (status, msg) => { throw (httpErr ? httpErr(status, msg) : Object.assign(new Error(msg), { status })); };
    const req = check(body, fail, plainObj(body) && body.试 === true);
    if (!req.dry) return commit(req, fail);
    const name = await findProject(req.项目);
    if (!name) { const acts = await plan(null, null, req); return reply(req.项目, false, false, acts, newPeople(null, req, acts)); }
    const flow = await readFlow(name, fail), acts = await plan(name, flow, req);
    return reply(name, true, false, acts, newPeople(flow, req, acts));
  }

  async function handle(req, res, url, { json, readBody, httpErr }) {
    if (req.method !== 'POST') throw httpErr(405, '只认 POST');
    let body;
    try { body = JSON.parse((await readBody(req, MAX_BODY)).toString('utf8').replace(/^\uFEFF/, '')); }
    catch (e) {
      if (e.status === 413) throw httpErr(413, '一回送来的太多了（最多 32 MB），少送几集再试');
      if (e.status) throw e;
      throw httpErr(400, '送来的不是有效的 JSON');
    }
    return json(res, await run(body, { httpErr }));
  }

  return { handle, run };
};

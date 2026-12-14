// 送进流水线（12-14，对接规格第 4 节）：写好的每一集当流水线某个项目里的一段「初步剧本」（第 N 集 → 第N-1段）。
//   POST /api/projects/:pid/pipeline/plan  { project?, from?, to? }          只算不写：问本机服务「会怎么做」
//   POST /api/projects/:pid/pipeline/send  { project, create?, from?, to? }  真送：叫本机服务收，成了在 project.json 里记 pipeline
// 这里不碰流水线的任何文件：一集排成字（export/draft.mjs），交给本机服务的 POST /api/pf-intake（ai/hand.mjs 的 callService），
// 认项目、认每一段现在什么样、建段、换稿都是它的事。范围的认法和导出一样（export/model.mjs 的 pickEpisodes，不看定稿没有）。
import { httpError } from '../lib/http.mjs';
import { callService } from '../ai/hand.mjs';
import { pickEpisodes, buildModel } from '../export/model.mjs';
import { draftSeg, draftPeople } from '../export/draft.mjs';

const INTAKE = '/api/pf-intake';
const MAX_SEGS = 400;   // 本机服务一回最多收这么多段
const ACT = { 新建: 'new', 更新: 'update', 一样: 'same', 不动: 'keep' };
const UNWRITTEN = { 还没写: '剧本还没写', 剧本的数据文件读不出来: '剧本的数据文件读不出来' };
const zero = () => ({ new: 0, update: 0, same: 0, keep: 0, unwritten: 0 });

const NO_SERVICE = '这一份小说改编没接上软件，送不了流水线。';
const CANT_REACH = '连不上本机服务，过一会儿再试。';
const OLD_SERVICE = '本机服务是旧版，还不会收剧本。关掉软件再开一次；还是不行，就重启一下电脑。';

function toInt(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}

export default function register(router, ctx) {
  const { store } = ctx;
  // 每本书同时只送一回（和导出的 exporting 一样）
  const sending = new Set();

  function mustService() {
    const svc = ctx.service;
    if (!svc || !svc.port) throw httpError(503, 'noService', NO_SERVICE);
    return svc;
  }

  async function mustProject(pid) {
    const p = await store.getProject(pid);
    if (!p) throw httpError(404, 'notFound', '找不到这个项目，可能已经放进回收站了。回书架看看。');
    return p;
  }

  // 范围里大纲上的每一集 → rows（还没排 act 的）+ 能送的段 + 人物
  async function draftsOf(pid, body) {
    const plan = await store.getPlan(pid);
    const nos = (plan.episodes || []).map((e) => e.no).filter(Number.isFinite);
    const from = toInt(body?.from) ?? 1;
    const to = toInt(body?.to) ?? (nos.length ? Math.max(...nos) : 1);
    const sel = await pickEpisodes(store, pid, { from, to });
    const model = sel.picked.length ? buildModel(sel) : null;
    const bySkip = new Map(sel.skipped.map((s) => [s.no, s.reason]));
    const byNo = new Map((model?.episodes || []).map((e) => [e.no, e]));
    const eps = (sel.plan.episodes || []).filter((e) => Number.isFinite(e.no) && e.no >= sel.from && e.no <= sel.to).sort((a, b) => a.no - b.no);
    const rows = [];
    const segs = [];
    const sent = [];
    for (const ep of eps) {
      const e = byNo.get(ep.no);
      const seg = e ? draftSeg(e) : null;
      const row = { no: ep.no, id: ep.id, title: String(e?.title || ep.title || '').trim(), seg: `${ep.no}-1` };
      if (!seg) {
        rows.push({ ...row, act: 'unwritten', mine: false, why: e ? '剧本是空的' : (UNWRITTEN[bySkip.get(ep.no)] || '剧本还没写') });
        continue;
      }
      rows.push(row);
      segs.push(seg);
      sent.push(e);
    }
    if (segs.length > MAX_SEGS) throw httpError(400, 'tooMany', `一回最多送 ${MAX_SEGS} 集。把「哪几集」的范围缩小一点，分几回送。`);
    const people = draftPeople(model?.characters, sent);
    return { from: sel.from, to: sel.to, rows, segs, people, title: String(sel.project?.title || '').trim() };
  }

  // 问本机服务；它的错照规格 4 节换成这边的话
  async function intake(body) {
    const svc = mustService();
    try {
      return await callService(svc.port, 'POST', INTAKE, body);
    } catch (e) {
      const st = e && e.status;
      if (!st) throw httpError(503, 'noService', CANT_REACH);
      if (st === 404 && e.message === '没有这个接口') throw httpError(409, 'oldService', OLD_SERVICE);
      throw httpError(st, 'pipeline', e.message || `本机服务回了 ${st}`);
    }
  }

  // 本机服务的回话 → rows 里每一段的 act / mine / why；counts；people
  function merge(rows, reply) {
    const got = Array.isArray(reply?.段) ? reply.段 : [];
    const bySeg = new Map(got.map((x) => [String(x?.段), x]));
    let k = 0;
    const out = rows.map((r) => {
      if (r.act === 'unwritten') return r;
      const x = got[k] && String(got[k].段) === r.seg ? got[k] : bySeg.get(r.seg);
      k++;
      return { ...r, act: ACT[x?.做] || 'keep', mine: !!x?.自己的, why: String(x?.为什么 || '') };
    });
    const counts = zero();
    for (const r of out) counts[r.act]++;
    return { rows: out, counts, people: Array.isArray(reply?.人物) ? reply.人物.map(String) : [] };
  }

  const linkOf = (project) => ({ linked: project?.pipeline?.project || null, linkedAt: project?.pipeline?.at || null });

  router.post('/api/projects/:pid/pipeline/plan', async (req, res, { params, body }) => {
    const pid = params.pid;
    const project = await mustProject(pid);
    mustService();
    const link = linkOf(project);
    const name = String(body?.project ?? '').trim() || link.linked;
    if (!name) return { ...link, project: null, exists: false, rows: [], counts: zero(), people: [] };
    const d = await draftsOf(pid, body);
    // 范围里一集写好的都没有：照样回 200，不问本机服务（它一回至少要一段），这时不知道项目在不在
    if (!d.segs.length) {
      return { ...link, project: name, exists: null, from: d.from, to: d.to, ...merge(d.rows, null) };
    }
    const reply = await intake({
      项目: name, 新建: false, 试: true,
      来自: { 改编: pid, 书: d.title },
      人物: d.people,
      段: d.segs.map(({ 文本, ...s }) => s),
    });
    return { ...link, project: String(reply?.项目 || name), exists: !!reply?.有项目, from: d.from, to: d.to, ...merge(d.rows, reply) };
  });

  router.post('/api/projects/:pid/pipeline/send', async (req, res, { params, body }) => {
    const pid = params.pid;
    const name = String(body?.project ?? '').trim();
    await mustProject(pid);
    mustService();
    if (!name) throw httpError(400, 'noProject', '先选一个要送去的项目。');
    if (sending.has(pid)) throw httpError(409, 'sendBusy', '上一回还在送，等它送完。');
    sending.add(pid);
    try {
      return await sendNow(pid, name, body);
    } finally {
      sending.delete(pid);
    }
  });

  async function sendNow(pid, name, body) {
    const d = await draftsOf(pid, body);
    if (!d.segs.length) throw httpError(400, 'nothing', '这几集都还没写剧本，没有能送的。');
    const reply = await intake({
      项目: name, 新建: !!body?.create,
      来自: { 改编: pid, 书: d.title },
      人物: d.people,
      段: d.segs,
    });
    const m = merge(d.rows, reply);
    const projectName = String(reply?.项目 || name);
    const pipeline = { project: projectName, at: store.now(), made: m.counts.new, updated: m.counts.update };
    const warnings = [];
    // 送好了，只是「上次送到哪」没记上：照样算送好了，提醒一句；回旧的那份
    let kept = pipeline;
    const project = await store.getProject(pid);
    if (project) {
      try { await store.saveProject({ ...project, pipeline }); } catch (e) {
        console.error('[上次送到哪没记上]', e && (e.sysCode || e.code || e.message));
        warnings.push('送好了，『上次送到哪』这次没记上。');
        kept = project.pipeline || null;
      }
    }
    return {
      ...linkOf({ pipeline: kept }),
      project: projectName, exists: true, from: d.from, to: d.to, ...m,
      done: { made: m.counts.new, updated: m.counts.update, people: m.people, createdProject: !!reply?.建了项目 },
      warnings, pipeline: kept,
    };
  }
}

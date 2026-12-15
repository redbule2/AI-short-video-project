'use strict';
/* annotate-live/jm-video.js（11-21）：流水线自己出片，不再交给 Codex。
   认素材（同名直接用、老名字先改名、没有才传）、存视频草稿、报价、确认积分、提交一次、等出完、下载核对、记生成记录；
   出错就停、说清花没花积分；服务重开后照 出片进度.json 接着做，提交过的只等、只下载。
   假的即梦命令行（照 dreamina-canvas 1.4.2 回话的样子：查节点叫 node ls、查模型叫 model ls），真的临时文件夹；不连即梦、不花积分。 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const make = require('../../.agents/skills/annotate-live/jm-video.js');
const { missing } = require('../../.agents/skills/annotate-live/jm-cmds.js');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const CID = '7bec76b5-4184-4d2c-9b1e-a332e7317853', NAME = '试片', TOKEN = 'TOKEN-只给这一回-9f8e7d';
const BOM = String.fromCharCode(0xFEFF);
const PROMPT = '【基础设定】\r\n写实。\r\n\r\n【素材】\r\n洪七公@图片1，砂锅@图片2，首帧@图片3。\r\n\r\n【事件脚本】\r\n0-10秒：洪七公把草药投进砂锅。\r\n';
const MODELS = JSON.parse(fs.readFileSync(path.join(__dirname, '即梦视频模型_样本.json'), 'utf8')).items;   // 假的 model ls 照 12-11 真回的那 17 个（HappyWan 清晰度写大写 P、挂素材至少要有图或视频……）

/* 一个临时项目：一份提示词、三张图（洪七公、砂锅、首帧），和照它排的出片计划（出片任务书同一回写的那份） */
function project() {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), '流水线出片-'));
  const HOME = path.join(TMP, '项目'), P = (...x) => path.join(HOME, NAME, ...x);
  const put = (rel, buf) => { const f = P(...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); return buf; };
  const prompt = put('提示词/第1-1段/4-6.txt', Buffer.from(BOM + PROMPT));
  const imgs = { 洪七公: put('资产/人物和道具/洪七公.png', Buffer.from('洪七公图')), 砂锅: put('资产/人物和道具/砂锅.png', Buffer.from('砂锅图')), 首帧: put('资产/关键帧/第1-1段/镜头1_首帧.png', Buffer.from('首帧图')) };
  const plan = { 说明: '测试', 任务书: '提示词/第1-1段/4-6_出片任务.txt', 任务书SHA: 'a'.repeat(64), 项目: NAME, 段: '1-1', 画布: 'https://jimeng.jianying.com/ai-tool/ai-canvas/' + CID, 画布号: CID, 登录位: '',
    账号: '测试号', 画布名: '测试画布', 节点名: '第1-1段｜4-6｜样片480p｜10秒', 模型: 'Seedance 2.5 样片', 清晰度: '480p', 秒数: 10, 积分上限: 0,
    提示词: { 路径: '提示词/第1-1段/4-6.txt', sha256: sha(prompt) }, 存到: '成片/第1-1段/4-6.mp4',
    素材: [
      { ref: '@图片1', name: '洪七公', path: '资产/人物和道具/洪七公.png', sha256: sha(imgs.洪七公), 节点名: '人物和道具_洪七公', 老名: ['人物_洪七公', '道具_洪七公'] },
      { ref: '@图片2', name: '砂锅', path: '资产/人物和道具/砂锅.png', sha256: sha(imgs.砂锅), 节点名: '人物和道具_砂锅', 老名: ['人物_砂锅', '道具_砂锅'] },
      { ref: '@图片3', name: '镜头1_首帧', path: '资产/关键帧/第1-1段/镜头1_首帧.png', sha256: sha(imgs.首帧), 节点名: '第1-1段_镜头1_首帧', 老名: [] }] };
  const dirOf = tag => { const d = P('历史记录', 'AI任务', '20261121-1200' + tag + '_出片_第1-1段'); fs.mkdirSync(d, { recursive: true }); return d; };
  return { TMP, HOME, P, put, plan, dir: dirOf('00'), dirOf, imgs };
}

/* 假的即梦命令行。o.hook(命令, 参数, ctx)：回一个结果就顶替这一条（ctx.def() 照常做），回 undefined 照常做 */
function fakeJimeng(o = {}) {
  const nodes = new Map(), res = new Map(), ops = new Map(), calls = [];
  let seq = 0;
  const nid = () => 'node_t' + String(++seq).padStart(9, '0');
  const addNode = x => { nodes.set(x.nodeId, { status: 'success', resources: [], upstreamNodeIds: [], ...x }); return x.nodeId; };
  const addImage = title => { const rid = crypto.randomUUID(); res.set(rid, { resourceId: rid, type: 'image', status: 'success' }); return addNode({ nodeId: nid(), type: 'image', title, resources: [{ resourceId: rid, type: 'image', status: 'success' }] }); };
  const finish = op => {
    op.state = 'succeeded';
    Object.assign(res.get(op.rid), { status: 'success' });
    Object.assign(nodes.get(op.node), { status: 'success', resources: [{ resourceId: op.rid, type: 'video', status: 'success' }] });
  };
  const addVideo = (title, gen, state) => {   // 画布上早就有的视频节点（state：草稿 / 在出 / 出好）
    const id = addNode({ nodeId: nid(), type: 'video', title, status: 'empty', upstreamNodeIds: gen.references.map(r => r.id), generation: gen });
    if (state !== '草稿') {
      const rid = crypto.randomUUID(), op = { state: 'running', rid, polls: o.polls == null ? 2 : o.polls, node: id };
      res.set(rid, { resourceId: rid, type: 'video', status: 'running', creditsAmount: 90, video: { durationSeconds: 10.04 } });
      Object.assign(nodes.get(id), { status: 'running', resources: [{ resourceId: rid, type: 'video', status: 'running' }], op });
      if (state === '出好') finish(op);
    }
    return id;
  };
  const meta = () => ({ requestId: 'req-' + calls.length });
  const ok = data => ({ code: 0, out: JSON.stringify({ ok: true, data, meta: meta() }), err: '' });
  const bad = (code, message, extra = {}) => ({ code, out: JSON.stringify({ ok: false, error: { message, ...extra }, meta: meta() }), err: '' });
  function handle(a) {
    const f = k => { const i = a.indexOf(k); return i < 0 ? undefined : a[i + 1]; }, all = k => a.flatMap((x, i) => x === k ? [a[i + 1]] : []);
    const cmd = a[0] + ' ' + a[1];
    if (cmd === 'model ls') return ok({ items: MODELS });
    if (cmd === 'auth account') return o.credits === '查不到' ? bad(1, 'network error') : ok({ displayName: '测试号', availableCredits: String(o.credits == null ? 52643 : o.credits) });   // 这个号还剩多少积分
    if (cmd === 'node ls') {   // 和真的一样：名字、提示词里带这个词的都算
      const t = f('--name'), ty = f('--type'), off = +f('--offset') || 0;
      const hit = [...nodes.values()].filter(x => x.type === ty && (x.title.includes(t) || String((x.generation || {}).prompt || '').includes(t)));
      return ok({ items: hit.slice(off, off + 50).map(x => ({ nodeId: x.nodeId, type: x.type, title: x.title, status: x.status })), hasMore: off + 50 < hit.length });
    }
    if (cmd === 'node show') {
      return ok({ nodes: all('--node-id').map(id => {
        const x = nodes.get(id);
        if (!x) return { result: 'NOT_FOUND', nodeId: id };
        if (x.op && x.op.state === 'running' && !(x.op.polls-- > 0)) finish(x.op);   // 画布上早就提交过的：看几回就出好
        const { op, ...pub } = x;
        return { result: 'FOUND', node: JSON.parse(JSON.stringify(pub)) };
      }) });
    }
    if (cmd === 'resource upload') {
      const rid = f('--resource-id'), b = fs.readFileSync(f('--file'));
      res.set(rid, { resourceId: rid, type: f('--type'), status: 'success', sha: sha(b) });
      return ok({ resourceId: rid, status: 'success' });
    }
    if (cmd === 'resource get') { const r = res.get(a[2]); return r ? ok(r) : bad(1, 'resource not found'); }
    if ((cmd === 'node create' || cmd === 'node edit') && a[2] === 'video' && f('--mode')) {   // 视频草稿
      const id = f('--node-id'), had = nodes.get(id);
      if (cmd === 'node create' && had) return bad(1, 'node already exists');
      if (cmd === 'node edit' && !had) return bad(1, 'node not found');
      if (had && had.status !== 'empty') return bad(1, 'node is not editable');
      const refs = all('--ref').map(r => ({ kind: 'node', id: r.slice(5), type: 'image' }));
      nodes.set(id, { ...(had || {}), nodeId: id, type: 'video', title: f('--title'), status: 'empty', resources: [], upstreamNodeIds: refs.map(r => r.id),
        generation: { mode: f('--mode'), model: f('--model'), prompt: f('--prompt'), references: refs, ratio: f('--ratio'), resolution: f('--resolution'), durationSeconds: +f('--duration'), outputCount: +f('--count') } });
      return ok({ nodeId: id });
    }
    if (cmd === 'node create') {   // 素材节点
      const id = f('--node-id');
      if (nodes.has(id)) return bad(1, 'node already exists');
      if (!res.has(f('--resource-id'))) return bad(1, 'resource not found');
      addNode({ nodeId: id, type: a[2], title: f('--title'), resources: [{ resourceId: f('--resource-id'), type: a[2], status: 'success' }] });
      return ok({ nodeId: id });
    }
    if (cmd === 'node edit') { const x = nodes.get(f('--node-id')); if (!x) return bad(1, 'node not found'); x.title = f('--title'); return ok({ nodeId: x.nodeId }); }   // 改名
    if (cmd === 'node quote') { const q = o.quote == null ? 90 : o.quote; return ok({ consumptionSubject: { kind: o.team ? 'team' : 'personal', userId: '1' }, totalMaxCredits: q, items: [{ nodeId: f('--node-id'), maxCredits: q }], confirmable: true, confirmationRequired: true }); }
    if (cmd === 'node confirm') return ok({ creditConfirmationToken: TOKEN, creditCeiling: +f('--credit-ceiling'), expiresAt: '2026-11-21T12:10:00Z' });
    if (cmd === 'node run') {
      assert.equal(f('--credit-token'), TOKEN);
      const sid = f('--submit-id'), id = f('--node-id'), x = nodes.get(id);
      if (o.reject) return ok({ items: [{ nodeId: id, state: 'rejected', error: { message: 'blocked by copyright policy' } }] });
      const rid = crypto.randomUUID();
      res.set(rid, { resourceId: rid, type: 'video', status: 'running', creditsAmount: 90, video: { durationSeconds: 10.04 } });
      const op = { state: 'running', rid, polls: o.polls == null ? 2 : o.polls, node: id };
      Object.assign(x, { status: 'running', resources: [{ resourceId: rid, type: 'video', status: 'running' }], op });   // 等出完：查提交编号、看节点都会往前走
      ops.set(sid, op);
      return ok({ items: [{ nodeId: id, state: 'accepted', resources: [{ resourceId: rid }] }] });
    }
    if (cmd === 'operation wait') {
      const op = ops.get(a[2]);
      if (!op) return bad(1, 'operation not found');
      if (op.state === 'running' && op.polls-- > 0) return bad(20, 'operation not finished before timeout', { code: 40011 });
      if (op.state === 'running') finish(op);
      return ok({ state: 'succeeded', resources: [{ resourceId: op.rid, state: 'succeeded' }] });
    }
    if (cmd === 'operation status') {
      const op = ops.get(a[2]);
      if (!op) return bad(1, 'operation not found');
      if (op.state === 'running' && !(op.polls-- > 0)) finish(op);
      return ok({ state: op.state, resources: [{ resourceId: op.rid, state: op.state }] });
    }
    if (cmd === 'resource download') {
      const b = Buffer.from('片子:' + a[2]);
      fs.writeFileSync(f('--output'), b);
      return ok({ resourceId: a[2], path: f('--output'), size: b.length, sha256: sha(b) });
    }
    return { code: 2, out: '', err: '没想到的命令：' + a.join(' ') };
  }
  async function run(exe, full) {
    assert.equal(full[0], '--non-interactive');
    assert.deepEqual(full.slice(-2), ['--format', 'json']);
    let a = full.slice(1, -2);
    if (a[0] === '--profile') a = a.slice(2);
    assert.equal(missing(a), '');   // 流水线用到的命令都要记在 jm-cmds.js 的 USED 里（出片前拿它和命令行自己的清单对）
    calls.push(a);
    const ctx = { nodes, res, ops, calls, def: () => handle(a) };
    const r = o.hook && await o.hook(a[0] + ' ' + a[1] + (a[0] === 'node' && /^(create|edit)$/.test(a[1]) ? ' ' + a[2] : ''), a, ctx);
    return r || handle(a);
  }
  const canvas = { each: async (list, n, fn) => Promise.all(list.map(fn)), versions: o.versions || (async () => { throw new Error('这一条不该再认版本'); }) };
  const named = c => calls.filter(a => (a[0] + ' ' + a[1] + (a[0] === 'node' && /^(create|edit)$/.test(a[1]) ? ' ' + a[2] : '')) === c);
  return { run, canvas, nodes, res, ops, calls, named, addImage, addVideo, nid };
}
/* 和 draft-store.js 的 withLocks 一样：同一把锁的排着做 */
function locks() {
  const pending = new Map();
  return (paths, work) => {
    const keys = [...new Set(paths.map(p => path.resolve(p).toLowerCase()))].sort();
    const result = Promise.all(keys.map(k => pending.get(k)).filter(Boolean).map(p => p.catch(() => {}))).then(work);
    const tail = result.catch(() => {});
    for (const k of keys) pending.set(k, tail);
    return result;
  };
}
const go = (pr, jm, { plan = pr.plan, dir = pr.dir, j = { id: 'j1' }, lock, now, cmds, marks } = {}) =>
  make({ JM: 'dreamina-canvas', run: jm.run, HOME: pr.HOME, canvas: jm.canvas, PAUSE: 0, TICK: 0, withFileLocks: lock, ...(now ? { now } : {}), ...(cmds ? { cmds } : {}), ...(marks ? { marks } : {}) }).go(j, plan, dir);
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const gen = (pr, refs, over = {}) => ({ mode: 'm2v', model: 'seedance_2.5_draft', prompt: PROMPT, references: refs.map(id => ({ kind: 'node', id, type: 'image' })), ratio: '16:9', resolution: '480p', durationSeconds: 10, outputCount: 1, ...over });

const T = (name, fn) => test(name, { timeout: 30e3 }, fn);   // 卡住的不等到天亮

T('顺利出片：同名的直接用、老名字的先改名、没有的才传；报价、确认、只提交一次；下载核对，记生成记录；凭证和提示词全文不进记录', async () => {
  const pr = project(), jm = fakeJimeng();
  const man = jm.addImage('人物和道具_洪七公'), pot = jm.addImage('道具_砂锅');
  jm.addImage('人物和道具_洪七公_旧');   // 名字里带这个词的：不是同名，不用
  const r = await go(pr, jm);
  assert.match(r.结果, /^出好了：4-6\.mp4（10 秒，扣 90 积分）；新传了 1 样素材，画布上 1 个节点改了名$/);
  assert.deepEqual(r.产出, ['成片/第1-1段/4-6.mp4']);
  assert.equal(jm.nodes.get(pot).title, '人物和道具_砂锅');   // 老名字改成新名字，不重传
  const ups = jm.named('resource upload');
  assert.equal(ups.length, 1);
  const up = ups[0], upRid = up[up.indexOf('--resource-id') + 1];
  assert.equal(jm.res.get(upRid).sha, sha(pr.imgs.首帧));
  const frame = [...jm.nodes.values()].find(x => x.title === '第1-1段_镜头1_首帧');
  assert.ok(frame && frame.type === 'image');
  const A = [...jm.nodes.values()].find(x => x.type === 'video');
  assert.equal(A.title, '第1-1段｜4-6｜样片480p｜10秒');
  assert.match(A.nodeId, /^node_[0-9abcdefghjkmnpqrstvwxyz]{10}$/);   // 即梦命令行自己核的格式
  assert.equal(A.generation.prompt, PROMPT);   // 提示词原样（去掉开头的 BOM，换行照旧）
  assert.deepEqual(A.generation.references.map(x => x.id), [man, pot, frame.nodeId]);   // 照 @图片1、2、3 的先后挂
  assert.deepEqual([A.generation.mode, A.generation.model, A.generation.resolution, A.generation.durationSeconds, A.generation.ratio], ['m2v', 'seedance_2.5_draft', '480p', 10, '16:9']);
  const order = jm.calls.map(a => a[0] + ' ' + a[1]).filter(c => /quote|confirm|node run/.test(c));
  assert.deepEqual(order, ['node quote', 'node confirm', 'node run']);   // 只提交一次
  assert.equal(jm.named('node confirm')[0][jm.named('node confirm')[0].indexOf('--credit-ceiling') + 1], '90');   // 没填上限：照报价
  const out = pr.P('成片', '第1-1段', '4-6.mp4');
  assert.equal(fs.readFileSync(out, 'utf8'), '片子:' + A.resources[0].resourceId);
  assert.deepEqual(fs.readdirSync(pr.dir).filter(f => /\.part$|antou-tmp/.test(f)), []);
  const log = fs.readFileSync(path.join(pr.dir, '出片记录.log'), 'utf8'), stText = fs.readFileSync(path.join(pr.dir, '出片进度.json'), 'utf8');
  for (const t of [log, stText]) { assert.ok(!t.includes(TOKEN), '积分凭证不记'); assert.ok(!t.includes('洪七公把草药投进砂锅'), '提示词全文不记'); }
  assert.match(log, /--credit-token <略>/);
  assert.match(log, /--prompt <提示词 \d+ 字>/);
  const st = JSON.parse(stText);
  assert.equal(st.已提交, true);
  assert.deepEqual(st.文件, { 路径: '成片/第1-1段/4-6.mp4', 大小: fs.statSync(out).size, sha256: sha(fs.readFileSync(out)), 秒: 10.04, 积分: 90 });
  const recText = fs.readFileSync(pr.P('资产', '生成记录.json'), 'utf8'), rec = JSON.parse(recText)['出片_第1-1段_4-6'];
  assert.match(recText, /^\{\n  "出片_第1-1段_4-6": \{/);   // 和 Codex 记的同一个样子（两格缩进）
  assert.equal(rec.status, 'downloaded_verified');
  assert.equal(rec.nodeId, A.nodeId);
  assert.equal(rec.submitId, st.提交);
  assert.deepEqual(rec.references.map(x => x.method), ['reused', 'reused', 'uploaded_cli']);
  assert.ok(!recText.includes(TOKEN));
});

T('报价超过填的上限：停在草稿，不确认积分、不提交', async () => {
  const pr = project(), jm = fakeJimeng({ quote: 90 });
  await assert.rejects(go(pr, jm, { plan: { ...pr.plan, 积分上限: 50 } }), /报价 90 积分，超过你填的上限 50：停在草稿，没花积分/);
  assert.equal(jm.named('node confirm').length + jm.named('node run').length, 0);
  assert.equal([...jm.nodes.values()].filter(x => x.type === 'video' && x.status === 'empty').length, 1);
});

T('传素材回话不明（超时）：用同一个编号再传一回，不传出两份', async () => {
  const pr = project();
  let once = false;
  const jm = fakeJimeng({ hook: c => { if (c === 'resource upload' && !once) { once = true; return { code: -1, out: '', err: '等了 10 分钟还没好，停掉了' }; } } });
  await go(pr, jm);
  const ups = jm.named('resource upload').map(a => a[a.indexOf('--resource-id') + 1]);
  assert.equal(ups.length, 4);   // 三张都没有：头一张传两回，后两张各一回
  assert.equal(ups[0], ups[1]);
  assert.equal(jm.named('node create image').length, 3);
  assert.equal(new Set([...jm.nodes.values()].filter(x => x.type === 'image').map(x => x.title)).size, 3);
});

T('存视频草稿头一回「参数不对」：歇一下同样的再存一回，成了接着走', async () => {
  const pr = project();
  let once = false;
  const jm = fakeJimeng({ hook: c => { if (c === 'node create video' && !once) { once = true; return { code: 1, out: JSON.stringify({ ok: false, error: { message: 'The request parameters are invalid' } }), err: '' }; } } });
  const r = await go(pr, jm);
  assert.match(r.结果, /^出好了/);
  const mk = jm.named('node create video');
  assert.equal(mk.length, 2);
  assert.deepEqual(mk.map(a => a[a.indexOf('--update-id') + 1] + a[a.indexOf('--node-id') + 1]), [0, 1].map(i => mk[0][mk[0].indexOf('--update-id') + 1] + mk[0][mk[0].indexOf('--node-id') + 1]));
});

T('存上去回读和稿子对不上（提示词被截了）：停在草稿，不报价', async () => {
  const pr = project();
  const jm = fakeJimeng({ hook: (c, a, ctx) => { if (c === 'node create video') { const r = ctx.def(); const x = ctx.nodes.get(a[a.indexOf('--node-id') + 1]); x.generation.prompt = x.generation.prompt.slice(0, 20); return r; } } });
  await assert.rejects(go(pr, jm), /回读，和稿子对不上（提示词不是一字不差/);
  assert.equal(jm.named('node quote').length, 0);
});

T('即梦没收（版权这类）：停下说原因，不再提交、不等', async () => {
  const pr = project(), jm = fakeJimeng({ reject: true });
  await assert.rejects(go(pr, jm), /即梦没收这一条：blocked by copyright policy（请求号 req-\d+）。没扣积分/);
  assert.equal(jm.named('node run').length, 1);
  assert.equal(jm.named('operation wait').length, 0);
});

T('本机先核：成片里已有同名的、提示词或素材在排好任务书以后改过、提示词里有 {{，都不连即梦就停', async () => {
  let pr = project(), jm = fakeJimeng();
  pr.put('成片/第1-1段/4-6.mp4', Buffer.from('上一条'));
  await assert.rejects(go(pr, jm), /成片里已经有 4-6\.mp4 了：没出片、没花积分/);
  pr = project(); pr.put('提示词/第1-1段/4-6.txt', Buffer.from(PROMPT + '多一句。'));
  await assert.rejects(go(pr, jm), /提示词在排好任务书以后又改过/);
  pr = project(); pr.put('资产/人物和道具/砂锅.png', Buffer.from('换过的砂锅'));
  await assert.rejects(go(pr, jm), /素材「砂锅」在排好任务书以后又换过/);
  pr = project(); const b = pr.put('提示词/第1-1段/4-6.txt', Buffer.from(PROMPT + '{{node:x}}'));
  await assert.rejects(go(pr, jm, { plan: { ...pr.plan, 提示词: { ...pr.plan.提示词, sha256: sha(b) } } }), /提示词里有「\{\{」/);
  assert.equal(jm.calls.length, 0);
});

T('即梦不收这样出（样片只有 480p）：认素材之前就停，不传、不建', async () => {
  const pr = project(), jm = fakeJimeng();
  await assert.rejects(go(pr, jm, { plan: { ...pr.plan, 清晰度: '720p' } }), /即梦不收这样出：Seedance 2\.5 样片 只出 480p/);
  assert.equal(jm.named('resource upload').length + jm.named('node create video').length, 0);
});

T('HappyWan（12-11 加进弹窗）：模型发 dreamina_happywan，清晰度照即梦的写法发 480P', async () => {
  const pr = project(), jm = fakeJimeng();
  const r = await go(pr, jm, { plan: { ...pr.plan, 模型: 'HappyWan', 节点名: '第1-1段｜4-6｜HappyWan480p｜10秒' } });
  assert.match(r.结果, /^出好了/);
  const A = [...jm.nodes.values()].find(x => x.type === 'video');
  assert.deepEqual([A.title, A.generation.model, A.generation.resolution], ['第1-1段｜4-6｜HappyWan480p｜10秒', 'dreamina_happywan', '480P']);
});

T('时长上限照即梦的模型清单（12-11）：HappyWan 能出 45 秒，样片过了 30 秒认素材之前就停，不传、不建', async () => {
  const pr = project(), jm = fakeJimeng();
  await go(pr, jm, { plan: { ...pr.plan, 模型: 'HappyWan', 秒数: 45, 节点名: '第1-1段｜4-6｜HappyWan480p｜45秒' } });
  assert.equal([...jm.nodes.values()].find(x => x.type === 'video').generation.durationSeconds, 45);
  const pr2 = project(), jm2 = fakeJimeng();
  await assert.rejects(go(pr2, jm2, { plan: { ...pr2.plan, 秒数: 31 } }), /即梦不收这样出：Seedance 2\.5 样片 只能出 4～30 秒。没出片、没花积分/);
  assert.equal(jm2.named('resource upload').length + jm2.named('node create video').length + jm2.named('node quote').length, 0);
  await assert.rejects(go(project(), fakeJimeng(), { plan: { ...pr2.plan, 秒数: 0 } }), /时长或清晰度不对：没出片、没花积分/);   // 不像个秒数的：不连即梦就停
});

T('模型照出片计划记的型号发（12-11 起出片任务书写「模型号」）；以前的计划没记，照叫法到即梦现在的清单里认；认不出、即梦没有的都停', async () => {
  const pr = project(), jm = fakeJimeng();
  await go(pr, jm, { plan: { ...pr.plan, 模型: 'HappyWan Prime', 模型号: 'dreamina_happywan_prime', 清晰度: '720p', 秒数: 45, 节点名: '第1-1段｜4-6｜HappyWanPrime720p｜45秒' } });
  const A = [...jm.nodes.values()].find(x => x.type === 'video');
  assert.deepEqual([A.generation.model, A.generation.resolution, A.generation.durationSeconds], ['dreamina_happywan_prime', '720P', 45]);
  assert.equal(JSON.parse(fs.readFileSync(pr.P('资产', '生成记录.json'), 'utf8'))['出片_第1-1段_4-6'].model, 'dreamina_happywan_prime');   // 生成记录照即梦的型号记
  const jm2 = fakeJimeng();
  await assert.rejects(go(project(), jm2, { plan: { ...pr.plan, 模型: '没有的模型' } }), /认不出「没有的模型」是即梦的哪个模型：没出片、没花积分/);
  assert.equal(jm2.named('resource upload').length + jm2.named('node create video').length, 0);
  await assert.rejects(go(project(), fakeJimeng(), { plan: { ...pr.plan, 模型: '下架了', 模型号: 'gone_model' } }), /即梦不收这样出：即梦现在没有「下架了」这个模型。没出片、没花积分/);
  const pr3 = project(), mp4 = pr3.put('资产/第1-1段/白模.mp4', Buffer.from('白模')), jm3 = fakeJimeng();   // Vidu 只收图：挂了白模（视频）的认素材之前就停
  const plan3 = { ...pr3.plan, 模型: 'Vidu Q2', 模型号: 'dreamina_vidu_q2', 清晰度: '720p', 素材: [...pr3.plan.素材, { ref: '@视频1', name: '白模', path: '资产/第1-1段/白模.mp4', sha256: sha(mp4), 节点名: '第1-1段_白模', 老名: [] }] };
  await assert.rejects(go(pr3, jm3, { plan: plan3 }), /即梦不收这样出：Vidu Q2 不收视频。没出片、没花积分/);
  assert.equal(jm3.named('resource upload').length + jm3.named('node create video').length, 0);
});

T('挂素材至少要有哪样照 model ls（HappyWan 只挂录音不收）：认素材之前就停，不传、不建', async () => {
  const pr = project(), jm = fakeJimeng();
  const wav = pr.put('资产/人物和道具/旁白_音色.wav', Buffer.from('录音'));
  const plan = { ...pr.plan, 模型: 'HappyWan', 素材: [{ ref: '@音频1', name: '旁白_音色', path: '资产/人物和道具/旁白_音色.wav', sha256: sha(wav), 节点名: '人物和道具_旁白_音色', 老名: [] }] };
  await assert.rejects(go(pr, jm, { plan }), /即梦不收这样出：HappyWan 挂素材时至少要挂图或视频。没出片、没花积分/);
  assert.equal(jm.named('resource upload').length + jm.named('node create video').length, 0);
});

T('提交的回话丢了：用原编号只读查到收了，只等、不重提', async () => {
  const pr = project();
  const jm = fakeJimeng({ hook: (c, a, ctx) => { if (c === 'node run') { ctx.def(); return { code: -1, out: '', err: '等了 2 分钟还没好，停掉了' }; } } });
  const r = await go(pr, jm);
  assert.match(r.结果, /^出好了/);
  assert.equal(jm.named('node run').length, 1);
  assert.equal(jm.named('operation status').length, 1);
});

T('等出片时点了停：说清已经提交、即梦照样在出；服务重开后照进度接着等，只下载，不再报价、提交', async () => {
  const pr = project(), j = { id: 'j1' };
  const jm = fakeJimeng({ polls: 3, hook: c => { if (c === 'operation wait' && jm.named('operation wait').length === 1) j.停 = true; } });
  await assert.rejects(go(pr, jm, { j }), /停掉了：已经提交了，即梦那边照样在出（节点 node_[0-9a-z]{10}）。出好以后再点「批准出片」会直接下载，不再扣积分/);
  const before = jm.calls.length;
  const r = await go(pr, jm, { plan: null, j: { id: 'j1' } });   // 服务重开后接着做：plan 传 null，照 出片进度.json
  assert.match(r.结果, /^出好了：4-6\.mp4/);
  const again = jm.calls.slice(before).map(a => a[0] + ' ' + a[1]);
  assert.ok(!again.some(c => /quote|confirm|node run|upload|node create|node ls/.test(c)), again.join('，'));
  assert.ok(fs.existsSync(pr.P('成片', '第1-1段', '4-6.mp4')));
});

T('停掉以后再点批准出片（新的一回）：画布上同名的那条照样在出，接着等它，出好直接下载，不再扣积分', async () => {
  const pr = project(), j = { id: 'j1' };
  const jm = fakeJimeng({ polls: 2, hook: c => { if (c === 'operation wait') j.停 = true; } });
  await assert.rejects(go(pr, jm, { j }), /停掉了：已经提交了/);
  const before = jm.calls.length;
  const r = await go(pr, jm, { dir: pr.dirOf('30'), j: { id: 'j2' } });
  assert.match(r.结果, /^出好了：4-6\.mp4/);
  const again = jm.calls.slice(before).map(a => a[0] + ' ' + a[1]);
  assert.ok(!again.some(c => /quote|confirm|node run|upload/.test(c)), again.join('，'));
});

T('画布上同名的视频节点早就出好了（稿子一样）：直接下载，不报价、不提交', async () => {
  const pr = project(), jm = fakeJimeng();
  const ids = [jm.addImage('人物和道具_洪七公'), jm.addImage('人物和道具_砂锅'), jm.addImage('第1-1段_镜头1_首帧')];
  jm.addVideo(pr.plan.节点名, gen(pr, ids), '出好');
  const r = await go(pr, jm);
  assert.match(r.结果, /^出好了：4-6\.mp4（10 秒，扣 90 积分）；画布上同名的这一条早就出好了，直接下载$/);
  assert.equal(jm.named('node quote').length + jm.named('node run').length + jm.named('node create video').length + jm.named('node edit video').length, 0);
});

T('画布上同名的视频节点提交过、稿子不一样：停下叫人改名，不动它', async () => {
  const pr = project(), jm = fakeJimeng();
  const ids = [jm.addImage('人物和道具_洪七公'), jm.addImage('人物和道具_砂锅'), jm.addImage('第1-1段_镜头1_首帧')];
  jm.addVideo(pr.plan.节点名, gen(pr, ids, { prompt: '别的稿' }), '在出');
  await assert.rejects(go(pr, jm), /已经有叫「第1-1段｜4-6｜样片480p｜10秒」的视频节点，提交过，和这回的稿不一样（提示词不是一字不差/);
  assert.equal(jm.named('node run').length + jm.named('node edit video').length, 0);
});

T('画布上同名的还是草稿：在它上面接着存，不另建', async () => {
  const pr = project(), jm = fakeJimeng();
  const ids = [jm.addImage('人物和道具_洪七公'), jm.addImage('人物和道具_砂锅'), jm.addImage('第1-1段_镜头1_首帧')];
  const draft = jm.addVideo(pr.plan.节点名, gen(pr, ids, { prompt: '上回存了一半' }), '草稿');
  await go(pr, jm);
  assert.equal(jm.named('node create video').length, 0);
  assert.equal(jm.named('node edit video')[0][jm.named('node edit video')[0].indexOf('--node-id') + 1], draft);
  assert.equal([...jm.nodes.values()].filter(x => x.type === 'video').length, 1);
});

T('同名的素材节点有两个：不知道用哪个，停下', async () => {
  const pr = project(), jm = fakeJimeng();
  jm.addImage('人物和道具_洪七公'); jm.addImage('人物和道具_洪七公');
  await assert.rejects(go(pr, jm), /画布上有 2 个叫「人物和道具_洪七公」的节点，不知道该用哪个/);
  assert.equal(jm.named('resource upload').length, 0);
});

T('文件换过新的：画布上的旧版改成「名字__那一版的时间」，再传新的；多出排任务书时没有的同名节点就停', async () => {
  const pr = project(), jm = fakeJimeng();
  const old = jm.addImage('第1-1段_镜头1_首帧');
  const plan = { ...pr.plan, 素材: pr.plan.素材.map(r => r.ref === '@图片3' ? { ...r, 换: [{ t: '20261117-085959', f: 'x', sha: 'b'.repeat(64) }], 节点: [{ node: old, 版: '20261117-085959', 凭: '画面' }] } : r) };
  await go(pr, jm, { plan });
  assert.equal(jm.nodes.get(old).title, '第1-1段_镜头1_首帧__20261117-085959');
  const now = [...jm.nodes.values()].filter(x => x.title === '第1-1段_镜头1_首帧');
  assert.equal(now.length, 1);
  assert.notEqual(now[0].nodeId, old);
  const pr2 = project(), jm2 = fakeJimeng();
  const o2 = jm2.addImage('第1-1段_镜头1_首帧'); jm2.addImage('第1-1段_镜头1_首帧');
  const plan2 = { ...pr2.plan, 素材: pr2.plan.素材.map(r => r.ref === '@图片3' ? { ...r, 换: [{ t: '20261117-085959', f: 'x', sha: 'b'.repeat(64) }], 节点: [{ node: o2, 版: '20261117-085959' }] } : r) };
  await assert.rejects(go(pr2, jm2, { plan: plan2 }), /画布上又多出了叫「第1-1段_镜头1_首帧」的节点/);
  assert.equal(jm2.named('node edit image').length, 0);
});

T('两条一起出、要传同一张图：同一张画布一次只一条认素材，只传一回', async () => {
  const pr = project(), jm = fakeJimeng();
  jm.addImage('人物和道具_洪七公'); jm.addImage('人物和道具_砂锅');
  const b = pr.put('提示词/第1-1段/4-7.txt', Buffer.from(PROMPT.replace('投进砂锅', '搅了搅砂锅')));
  const planB = { ...pr.plan, 节点名: '第1-1段｜4-7｜样片480p｜10秒', 提示词: { 路径: '提示词/第1-1段/4-7.txt', sha256: sha(b) }, 存到: '成片/第1-1段/4-7.mp4' };
  const lock = locks();
  const [r1, r2] = await Promise.all([go(pr, jm, { lock }), go(pr, jm, { plan: planB, dir: pr.dirOf('10'), j: { id: 'j2' }, lock })]);
  assert.match(r1.结果, /^出好了：4-6\.mp4/);
  assert.match(r2.结果, /^出好了：4-7\.mp4/);
  assert.equal(jm.named('resource upload').length, 1);
  const vids = [...jm.nodes.values()].filter(x => x.type === 'video');
  assert.equal(vids.length, 2);
  assert.equal(vids[0].generation.references[2].id, vids[1].generation.references[2].id);
});

T('等满 40 分钟改查原单，超过 40 分钟出好也自动下载，只提交一次', async () => {
  const pr = project(), j = { id: 'j1' }, start = Date.now();
  let t = start;
  const jm = fakeJimeng({ polls: 3, hook: cmd => {
    if (cmd === 'operation wait') t += 20 * 60e3;
    if (cmd === 'operation status') {
      assert.equal(t >= start + 40 * 60e3, true);
      assert.equal(j.出片等起, start);
      assert.equal(j.等即梦, true);
      assert.match(j.步骤, /每 2 分钟查一次/);
      t += 120e3;
    }
  } });
  await go(pr, jm, { j, now: () => t });
  assert.equal(jm.named('node run').length, 1);
  assert.equal(jm.named('operation wait').length, 2);
  assert.deepEqual(jm.named('operation status').map(a => a[2]), Array(2).fill([...jm.ops.keys()][0]));
  const log = fs.readFileSync(path.join(pr.dir, '出片记录.log'), 'utf8');
  assert.match(log, /operation status .*查到 running/);
  assert.match(log, /operation status .*查到 succeeded/);
  assert.equal(jm.named('resource download').length, 1);
  assert.equal(j.出片等起, undefined);
  assert.equal(j.等即梦, false);
});

T('真正的等待超时从 stderr 回来，连续多次仍查同一单，日志不记成生成失败', async () => {
  const pr = project();
  const jm = fakeJimeng({ polls: 6, hook: (cmd, a, ctx) => {
    if (cmd !== 'operation wait') return;
    const r = ctx.def();
    return r.code === 20 ? { code: 20, out: '', err: r.out } : r;
  } });
  await go(pr, jm);
  const log = fs.readFileSync(path.join(pr.dir, '出片记录.log'), 'utf8');
  assert.equal((log.match(/还没有结果/g) || []).length, 6);
  assert.doesNotMatch(log, /没成/);
  assert.equal(jm.named('node run').length, 1);
  assert.equal(jm.named('resource download').length, 1);
});

T('服务重开已等 50 分钟，原单断网一次又恢复，直接低频查到下载，不从头等', async () => {
  const pr = project(), j = { id: 'j1' }, start = Date.now();
  const jm = fakeJimeng({ polls: 2, hook: cmd => {
    if (cmd === 'operation wait') j.停 = true;
    if (cmd === 'operation status' && jm.named(cmd).length === 1) return { code: 1, out: '', err: 'offline' };
  } });
  await assert.rejects(go(pr, jm, { j, now: () => start }), /停掉了/);
  const at = jm.calls.length;
  await go(pr, jm, { plan: null, now: () => start + 50 * 60e3 });
  assert.deepEqual(jm.calls.slice(at).map(a => a.slice(0, 2).join(' ')),
    ['operation status', 'operation status', 'operation status', 'resource get', 'resource download']);
  assert.equal(jm.named('node run').length, 1);
});

T('低频检查时平台明确失败，或者一直查不到，停下说清，不下载也不重提', async () => {
  for (const failed of [true, false]) {
    const pr = project(), j = { id: 'j1' };
    let t = Date.now();
    const jm = fakeJimeng({ polls: 9, hook: cmd => {
      if (cmd === 'operation wait') t += 40 * 60e3;
      if (cmd === 'operation status') return failed
        ? { code: 0, out: JSON.stringify({ ok: true, data: { state: 'running', resources: [{ state: 'failed', message: '原片未通过' }] } }) }
        : { code: 20, out: '', err: JSON.stringify({ ok: false, error: { code: 40012, message: 'unknown' } }) };
    } });
    await assert.rejects(go(pr, jm, { j, now: () => t }), failed ? /即梦没出成：原片未通过/ : /一直查不到出片进度.*不要重复提交/);
    assert.equal(jm.named('operation status').length, failed ? 1 : 5);
    assert.equal(jm.named('node run').length, 1);
    assert.equal(jm.named('resource download').length, 0);
    assert.equal(j.出片等起, undefined);
  }
});

T('服务重开时提交结果不明，原单查不到，绝不回到确认积分那一步', async () => {
  const pr = project(), sid = crypto.randomUUID();
  fs.writeFileSync(path.join(pr.dir, '出片进度.json'), JSON.stringify({ 计划: pr.plan, 提交: sid, 节点: { id: 'node_1234567890' } }));
  const jm = fakeJimeng();
  await assert.rejects(go(pr, jm, { plan: null }), /已保留原编号，没有重提/);
  assert.deepEqual(jm.calls, [['operation', 'status', sid, '--project-id', CID]]);
});

T('沿用已提交的画布视频，长等、重开后只认原视频，不能误下同节点的新片', async () => {
  const pr = project(), j = { id: 'j1' }, start = Date.now();
  const jm = fakeJimeng({ polls: 8, hook: cmd => { if (cmd === 'node show' && j.等即梦) j.停 = true; } });
  const ids = [jm.addImage('人物和道具_洪七公'), jm.addImage('人物和道具_砂锅'), jm.addImage('第1-1段_镜头1_首帧')];
  const id = jm.addVideo(pr.plan.节点名, gen(pr, ids), '在出');
  await assert.rejects(go(pr, jm, { j, now: () => start }), /停掉了：已经提交了/);
  const node = jm.nodes.get(id);
  assert.equal(readJson(path.join(pr.dir, '出片进度.json')).等资源, node.resources[0].resourceId);
  node.resources = [{ type: 'video', status: 'success', resourceId: crypto.randomUUID() }];
  const at = jm.calls.length;
  await assert.rejects(go(pr, jm, { plan: null, now: () => start + 50 * 60e3 }), /找不到原来那条视频/);
  assert.equal(jm.calls.length, at + 1);
  assert.deepEqual(jm.calls.at(-1).slice(0, 2), ['node', 'show']);
  assert.equal(jm.named('node run').length, 0);
});

T('生成记录：原来的条目照留、换行照原文件（CRLF 的还是 CRLF）；读不懂的不冲掉，片子照样算出好', async () => {
  let pr = project(), jm = fakeJimeng();
  pr.put('资产/生成记录.json', Buffer.from('{\r\n  "出片_第1-1段_4-5": {\r\n    "status": "downloaded_verified"\r\n  }\r\n}\r\n'));
  await go(pr, jm);
  const t = fs.readFileSync(pr.P('资产', '生成记录.json'), 'utf8');
  assert.equal(t.split('\n').length - 1, t.split('\r\n').length - 1);   // 全是 CRLF
  assert.deepEqual(Object.keys(JSON.parse(t)), ['出片_第1-1段_4-5', '出片_第1-1段_4-6']);
  pr = project(); jm = fakeJimeng();
  pr.put('资产/生成记录.json', Buffer.from('{ 写坏了'));
  const r = await go(pr, jm);
  assert.match(r.结果, /^出好了/);
  assert.equal(fs.readFileSync(pr.P('资产', '生成记录.json'), 'utf8'), '{ 写坏了');
});

T('纯文字出片（没挂素材）：t2v，不带 --ref', async () => {
  const pr = project(), jm = fakeJimeng();
  const b = pr.put('提示词/第1-1段/4-6.txt', Buffer.from('【事件脚本】\r\n0-10秒：大雪落在空街上。\r\n'));
  await go(pr, jm, { plan: { ...pr.plan, 素材: [], 提示词: { ...pr.plan.提示词, sha256: sha(b) } } });
  const mk = jm.named('node create video')[0];
  assert.equal(mk[mk.indexOf('--mode') + 1], 't2v');
  assert.ok(!mk.includes('--ref'));
});

/* 11-26：即梦命令行升级后改了命令名（node find 改叫 node ls），回回停在「没查成…过一会儿再点」。现在出片前先对命令（jm-cmds.js） */
T('即梦命令行不认流水线的命令了：一条命令都不跑就停，明说再点也没用、没花积分；提交过的说清即梦照样在出', async () => {
  const gap = '即梦命令行升级了（现在是 9.9.9 版），流水线有 1 处它不认了：「node ls」。再点也没用，把这句话发给 AI，让它照新版改';
  const cmds = { check: async () => gap };
  const pr = project(), jm = fakeJimeng();
  await assert.rejects(go(pr, jm, { cmds }), e => e.plain && e.message === gap + '。还没提交，没花积分');
  assert.equal(jm.calls.length, 0);
  assert.ok(!fs.existsSync(pr.P('成片', '第1-1段', '4-6.mp4')));
  const pr2 = project(), j = { id: 'j1' }, jm2 = fakeJimeng({ polls: 3, hook: c => { if (c === 'operation wait') j.停 = true; } });
  await assert.rejects(go(pr2, jm2, { j }), /停掉了：已经提交了/);
  const before = jm2.calls.length;
  await assert.rejects(go(pr2, jm2, { plan: null, j: { id: 'j1' }, cmds }), e => e.plain && e.message.startsWith(gap + '。已经提交了，即梦那边照样在出（节点 node_'));
  assert.equal(jm2.calls.length, before);
});

/* 11-26 他要：原来的号没积分了，弹窗问要不要换个号出。报完价先看这个号够不够：不够停在草稿、把差多少记在任务上（页面照它弹窗） */
T('积分不够：报完价就停在草稿，不确认、不提交；任务上记下差多少、原来怎么出的（页面照它问换不换号）', async () => {
  const pr = project(), jm = fakeJimeng({ credits: 50 }), j = { id: 'j1' };
  await assert.rejects(go(pr, jm, { j }), e => e.plain && e.message === '积分不够：这一条报价 90 积分，默认号「测试号」只剩 50。停在草稿，没花积分。换个号出，或者充好积分再点「批准出片」');
  assert.deepEqual(j.缺积分, { 要: 90, 有: 50, 登录位: '', 账号: '测试号', 参数: { 模型: 'Seedance 2.5 样片', 清晰度: '480p', 秒数: 10, 积分上限: 0 } });
  assert.equal(jm.named('node confirm').length + jm.named('node run').length, 0);
  assert.equal(jm.named('node create video').length, 1, '草稿留在画布上，充了积分再点接着用');
  const pr2 = project(), jm2 = fakeJimeng({ credits: 50 }), j2 = { id: 'j2' };
  await assert.rejects(go(pr2, jm2, { j: j2, plan: { ...pr2.plan, 登录位: 'benpao', 账号: '奔跑' } }), /，「benpao」号「奔跑」只剩 50。/);
  assert.equal(j2.缺积分.登录位, 'benpao');
});

T('积分刚好够、余额查不到、花的是团队空间的积分：都照常出，不拦', async () => {
  for (const o of [{ credits: 90 }, { credits: '查不到' }, { credits: 0, team: true }]) {
    const pr = project(), jm = fakeJimeng(o), j = { id: 'j1' };
    const r = await go(pr, jm, { j });
    assert.match(r.结果, /^出好了/, JSON.stringify(o));
    assert.equal(j.缺积分, undefined);
    assert.equal(jm.named('auth account').length, o.team ? 0 : 1, '团队空间的不查个人余额');
  }
});

T('换到新号的空画布：素材一样一样全传上去，接着出（不动原来那张画布）', async () => {
  const pr = project(), old = fakeJimeng({ credits: 10 }), j = { id: 'j1' };
  old.addImage('人物和道具_洪七公'); old.addImage('人物和道具_砂锅'); old.addImage('第1-1段_镜头1_首帧');
  await assert.rejects(go(pr, old, { j }), /积分不够/);
  const fresh = fakeJimeng(), NEW = '11111111-2222-4333-8444-555555555555';   // 新号上刚建的画布：一个节点都没有
  const r = await go(pr, fresh, { dir: pr.dirOf('30'), j: { id: 'j2' }, plan: { ...pr.plan, 画布号: NEW, 登录位: 'benpao', 账号: '奔跑' } });
  assert.match(r.结果, /^出好了：4-6\.mp4（10 秒，扣 90 积分）；新传了 3 样素材$/);
  assert.equal(fresh.named('resource upload').length, 3);
  assert.ok(fresh.calls.every(a => a.includes(NEW) || !a.includes('--project-id')), '每一句都落在新画布上');
  assert.equal(old.named('resource upload').length, 0);
  assert.equal(readJson(pr.P('资产', '生成记录.json'))['出片_第1-1段_4-6'].profile, 'benpao');
});

/* 11-28 药膳鸡 1-2 镜头6：存出片进度时 Windows 报 EPERM（杀毒、索引这类正开着它），认素材到一半整条没成 */
T('存文件撞上别的程序正开着（EPERM）：歇一下再换，照常出；一直换不上才停，说清没花积分、不留临时文件', async () => {
  const real = fs.promises.rename, tries = new Map();
  const eperm = () => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
  try {
    fs.promises.rename = async (a, b) => {   // 出片进度、成片：每回头两下换不上，第三下才成
      const k = path.basename(b), n = (tries.get(k) || 0) + 1;
      tries.set(k, n);
      if (/^(出片进度\.json|4-6\.mp4)$/.test(k) && n % 3) throw eperm();
      return real(a, b);
    };
    const pr = project(), jm = fakeJimeng();
    const r = await go(pr, jm);
    assert.match(r.结果, /^出好了：4-6\.mp4/);
    assert.ok(tries.get('出片进度.json') > 9 && tries.get('4-6.mp4') === 3);
    assert.equal(readJson(path.join(pr.dir, '出片进度.json')).已提交, true);
    assert.deepEqual(fs.readdirSync(pr.dir).filter(f => /\.part$|antou-tmp/.test(f)), []);
    fs.promises.rename = async (a, b) => { if (path.basename(b) === '出片进度.json') throw eperm(); return real(a, b); };   // 一直换不上
    const pr2 = project(), jm2 = fakeJimeng();
    await assert.rejects(go(pr2, jm2), e => e.plain && e.message === '出片进度没存上（EPERM，多半是杀毒软件或别的程序正开着它）：还没提交，没花积分。过一会儿再点「批准出片」');
    assert.equal(jm2.calls.length, 0);
    assert.deepEqual(fs.readdirSync(pr2.dir), []);
  } finally { fs.promises.rename = real; }
});

T('难点标红的〖〗不发给即梦：去掉括号、括号里的字照留；没装上去括号的那一份就停，不连即梦', async () => {
  const H = require('../公用/难点标红.js');
  const marked = PROMPT.replace('洪七公把草药投进砂锅', '〖洪七公把草药投进砂锅〗');
  assert.notEqual(marked, PROMPT);
  let pr = project(), jm = fakeJimeng();
  jm.addImage('人物和道具_洪七公'); jm.addImage('道具_砂锅');
  let b = pr.put('提示词/第1-1段/4-6.txt', Buffer.from(marked));
  await go(pr, jm, { plan: { ...pr.plan, 提示词: { ...pr.plan.提示词, sha256: sha(b) } }, marks: H });
  const A = [...jm.nodes.values()].find(x => x.type === 'video');
  assert.equal(A.generation.prompt, PROMPT);   // 括号去掉了，别的一字不动
  pr = project(); jm = fakeJimeng();
  b = pr.put('提示词/第1-1段/4-6.txt', Buffer.from(marked));
  await assert.rejects(go(pr, jm, { plan: { ...pr.plan, 提示词: { ...pr.plan.提示词, sha256: sha(b) } } }), /〖〗难点记号/);
  assert.equal(jm.named('node create video').length, 0);
});

T('画面比例（11-30 他要能出竖屏）：出片计划记了 9:16 就照它建草稿，生成记录也写 9:16；以前的计划没记照 16:9；不认的比例不出片', async () => {
  const pr = project(), jm = fakeJimeng();
  jm.addImage('人物和道具_洪七公'); jm.addImage('道具_砂锅');
  await go(pr, jm, { plan: { ...pr.plan, 比例: '9:16' } });
  const A = [...jm.nodes.values()].find(x => x.type === 'video');
  assert.equal(A.generation.ratio, '9:16');
  assert.equal(JSON.parse(fs.readFileSync(pr.P('资产', '生成记录.json'), 'utf8'))['出片_第1-1段_4-6'].ratio, '9:16');
  const pr2 = project(), jm2 = fakeJimeng();
  await assert.rejects(go(pr2, jm2, { plan: { ...pr2.plan, 比例: '4:3' } }), /画面比例不对（4:3）：没出片、没花积分/);
  assert.equal(jm2.named('node create video').length, 0);
});

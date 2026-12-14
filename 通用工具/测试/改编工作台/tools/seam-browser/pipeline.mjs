// 接缝验收 · 送进流水线（12-14，对接规格 §5 + §7）：真本机服务（server.js + 改编的后台）+ 无界面 Chrome，从小说改编那一页送，
// 到流水线的总览、剧本、写稿页看，再回来送。每一条检查都是 ok / not ok，带细节；页面真把文件改了就照实说改了什么，不替它圆。
// run.mjs 的 --suite=pipeline（或 all，放最后）跑它；--pipe-shots=<文件夹> 时把总览、写稿页各截一张（20_ 开头）。
//   1. 改编页「送进流水线」→ 框（默认「＋ 新建项目…」，名称 = 书名）→ 各行「新建」→ 送过去 → 结果（没有 window.desk：说「在左边菜单点…」）；
//      盘上：初步剧本.txt 的字 = 后台排的字（sha256 = 流水线.json 里 来源.指纹；UTF-8 不带 BOM、只有 \n、结尾正好一个 \n），
//      流水线.json 新行 先写提示词、没有 剧本定稿/定稿，来源 六个键；人物表加了；项目\.改编 里只有这本书的 project.json 变（只多了 pipeline）。
//   2. 总览：送来的段标「改编 · 第N集」（title 对），自己加的段没有；段名长了省略号、标签整个露着（量出来的）；点送来的段 → 初步剧本那一步，摆的就是送来的字。
//   3. 打开送来那一段的写稿页、等过自动存的那一会儿、回来：文件一个字节不变，再问还是「已是最新」。
//   4. 流水线里存一回（改段名）：送来的各行 来源 六个键都在；改了名以后再送标题改过的那一集：row.名 不动，来源.名 换新。
//   5. 总览开着没刷新，另送一集，再让这一页存一回：新送来的那一行还在。
//   6. 改编里改一集的剧本 → 框里这一集「更新」、别的「已是最新」→ 送 → 旧稿进 历史记录\提示词\第N-1段\初步剧本__<时间>.txt，新的在原处，来源.指纹 换新。
//   7. 写稿页里改过的段：框里「不动」「你在流水线里改过这一段的初步剧本」，送过去照 blockReason；送了文件也不换。
//   8. 导出页那一行（上次送到「X」· … · 有 N 集改过，还没再送）、「全部集」里 已送 / 改过未送、顶上第 5 步做过。
//   9. 这一组里页面没报错、请求没失败。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseOpts } from '../app-service.mjs';
import { createStore } from '../../../../改编工作台/server/lib/store.mjs';
import { pickEpisodes, buildModel } from '../../../../改编工作台/server/export/model.mjs';
import { draftSeg } from '../../../../改编工作台/server/export/draft.mjs';

const OPTS = parseOpts();
const SHOT_DIR = OPTS['pipe-shots'] && OPTS['pipe-shots'] !== true ? path.resolve(String(OPTS['pipe-shots'])) : null;
const J = JSON.stringify;
const SRC_KEYS = ['改编', '书', '集', '名', '指纹', '时间'];
const STORE_KEYS = ['pipeline', 'rev', 'updatedAt'];   // 送一回 project.json 里能变的：pipeline，和 store.saveProject 自己记的版本号、时间
const NEW_PROJECT = ' new';
const RENAMED = '流水线里改的名';
const LONG_TITLE = '潮水退去以后灯塔下面那封没有邮戳的旧信终于被人拆开了';   // 30 个字以上：段名会被截到 30 个字
const E2_TITLE = '你认识的人（改）';

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const readBuf = (f) => { try { return fs.readFileSync(f); } catch { return null; } };
const shaOf = (f) => { const b = readBuf(f); return b ? sha(b) : null; };
const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// 一个文件夹底下每个文件 → 指纹（相对路径用 /）
function tree(dir) {
  const out = new Map();
  const walk = (d, rel) => {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(d, e.name), r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) out.set(r, shaOf(p));
    }
  };
  walk(dir, '');
  return out;
}
function treeDiff(a, b) {
  const out = [];
  for (const [k, v] of b) if (!a.has(k)) out.push('+' + k); else if (a.get(k) !== v) out.push('~' + k);
  for (const k of a.keys()) if (!b.has(k)) out.push('-' + k);
  return out;
}
// 两份 project.json 哪些键不一样
function keyDiff(a, b) {
  const ks = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  return [...ks].filter((k) => J(a?.[k]) !== J(b?.[k]));
}

// 后台照什么排字：和 server/api/pipeline.mjs 同一套（pickEpisodes → buildModel → draftSeg），只读
async function drafts(dataDir, pid, from, to) {
  const store = createStore({ dataDir });
  const sel = await pickEpisodes(store, pid, { from, to });
  const m = buildModel(sel);
  return new Map(m.episodes.map((e) => [e.no, draftSeg(e)]));
}

const beat = (id, text) => ({ id, text, sec: null, src: null, fidelity: 'orig', origin: 'user', locked: false });

export const PIPELINE = [{ name: 'pipeline', title: '送进流水线：改编页送 → 流水线各页 → 再送', run }];

async function run(h) {
  const checks = [];
  const ok = (name, cond, detail) => { checks.push({ name, ok: !!cond, detail }); return !!cond; };
  const svc = h.service;
  const E0 = { c: h.cdp.consoleErrors.length, p: h.cdp.pageErrors.length, f: h.cdp.failedRequests.length };

  // ---------- 在页面里找、点 ----------
  const ev = (expr) => h.evalJS(expr);
  async function waitFor(expr, ms = 10000) {
    for (const end = Date.now() + ms; Date.now() < end; await h.sleep(100)) {
      try { if (await ev(`!!(${expr})`)) return true; } catch { /* 换页中 */ }
    }
    return false;
  }
  // 看得见的 sel 里，字（去掉空白）含 text 的头一个：滚到中间、点它中心
  async function clickEl(sel, text = null) {
    const r = await ev(`(() => { const t = ${J(text)}; const e = [...document.querySelectorAll(${J(sel)})].find(x => x.getClientRects().length && (t == null || x.textContent.replace(/\\s+/g, '').includes(t)));
      if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    if (!r) throw new Error('找不到 ' + sel + (text ? '「' + text + '」' : ''));
    await h.clickAt(r.x, r.y);
  }
  async function snap(name) {
    if (!SHOT_DIR) return h.shot(name);
    await h.sleep(250);
    const r = await h.cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const f = path.join(SHOT_DIR, name + '.png');
    fs.writeFileSync(f, Buffer.from(r.data, 'base64'));
    console.log('    截图 ' + f);
    return f;
  }

  // ---------- 灌一本新书 ----------
  const { pid } = await svc.seed();
  const proj = await svc.api('GET', `/api/projects/${pid}`);
  const title = String(proj?.title ?? proj?.project?.title ?? '').trim();
  const name = title;   // 新建项目的默认名 = 书名
  const ROOT = svc.root, DATA = svc.data;
  const PJ = path.join(ROOT, '项目', name);
  const FLOW = path.join(PJ, '定稿的剧本', '流水线.json');
  const pfFile = (seg) => path.join(PJ, '提示词', '第' + seg + '段', '初步剧本.txt');
  const rowOf = (flow, seg) => (flow?.场 || []).find((s) => s && String(s.段) === seg);
  const projFile = path.join(DATA, pid, 'project.json');
  const adaptPage = (view) => svc.page + '#/p/' + encodeURIComponent(pid) + '/' + view;
  const flowPage = (page, q) => svc.base + '/通用工具/流水线/' + encodeURIComponent(page) + '.html?' + new URLSearchParams(q).toString();

  // 改编那一页的框：等清单算好，读出来
  const dlgState = () => ev(`(() => {
    const sel = document.querySelector('.pl-form select'), name = document.querySelector('.pl-form ~ .field input, .field input.input[type=text]');
    const send = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '送过去');
    return { pick: sel && sel.value, name: name && name.value, nameShown: !!(name && name.closest('.field') && !name.closest('.field').hidden),
      rows: [...document.querySelectorAll('.pl-row')].map(r => ({ no: r.querySelector('.pl-row__no').textContent, t: r.querySelector('.pl-row__t').textContent,
        seg: r.querySelector('.pl-row__seg').textContent.replace('→ ', ''), why: r.querySelector('.pl-row__why').textContent, act: r.lastElementChild.textContent })),
      sum: (document.querySelector('.pl-foot__sum') || {}).textContent, why: (document.querySelector('.pl-foot__why') || {}).textContent,
      sendOff: send ? send.disabled : null };
  })()`);
  async function openDialog() {
    await h.goto(adaptPage('export'));
    if (!(await waitFor(`document.querySelector('.pipe-block button') && !document.querySelector('.pipe-block button').disabled`, 15000))) throw new Error('导出页没有「送进流水线」');
    await clickEl('.pipe-block button');
    if (!(await waitFor(`document.querySelector('.pl-list') && !document.querySelector('.pl-list.is-loading') && document.querySelectorAll('.pl-row').length && document.querySelector('.pl-foot__sum').textContent`, 15000))) throw new Error('框里的清单没算出来');
    return dlgState();
  }
  async function sendInDialog() {
    await clickEl('button', '送过去');
    if (!(await waitFor(`document.querySelector('.pl-done')`, 20000))) {
      const err = await ev(`[...document.querySelectorAll('.note--danger')].filter(n => !n.hidden).map(n => n.textContent).join(' / ')`);
      throw new Error('没送好：' + err);
    }
    const text = await ev(`document.querySelector('.pl-done').innerText`);
    await clickEl('button', '好');
    await h.sleep(300);
    return text;
  }
  const plan = (from, to) => svc.api('POST', `/api/projects/${pid}/pipeline/plan`, { project: name, from, to });

  // =============== 1. 从改编页送到一个新项目 ===============
  const pre1 = tree(DATA), proj0 = readJSON(projFile);
  const d1 = await openDialog();
  ok('1 框：默认「＋ 新建项目…」，名称 = 书名', d1.pick === NEW_PROJECT && d1.name === title && d1.nameShown, { pick: d1.pick, name: d1.name, title, nameShown: d1.nameShown });
  ok('1 框：各行「新建」', d1.rows.length >= 2 && d1.rows.every((r) => r.act === '新建'), d1.rows);
  const done1 = await sendInDialog();
  ok('1 结果：没有 window.desk，说「在左边菜单点…」', done1.includes('在左边菜单点「流水线」') && done1.includes('「' + name + '」'), done1);
  const exp1 = await drafts(DATA, pid, 1, 2);
  const flow1 = readJSON(FLOW);
  for (const [no, x] of exp1) {
    const seg = no + '-1', buf = readBuf(pfFile(seg)), row = rowOf(flow1, seg), text = buf ? buf.toString('utf8') : '';
    ok(`1 第${seg}段 初步剧本.txt = 后台排的字`, buf && buf.equals(Buffer.from(x.文本, 'utf8')), buf ? { bytes: buf.length, want: Buffer.byteLength(x.文本) } : '没有这个文件');
    ok(`1 第${seg}段 指纹 = 来源.指纹`, buf && sha(buf) === row?.来源?.指纹 && x.指纹 === row?.来源?.指纹, { file: buf && sha(buf), src: row?.来源?.指纹 });
    ok(`1 第${seg}段 UTF-8 不带 BOM、只有 \\n、结尾正好一个 \\n`, buf && buf[0] !== 0xef && !text.includes('\r') && text.endsWith('\n') && !text.endsWith('\n\n'), { bom: buf && buf[0] === 0xef, cr: text.includes('\r'), tail: J(text.slice(-3)) });
    ok(`1 第${seg}段 行：先写提示词、没有 剧本定稿/定稿、来源六个键`, row && row.先写提示词 === true && !String(row.剧本定稿 || '').trim() && !String(row.定稿 || '').trim()
      && J(Object.keys(row.来源 || {}).sort()) === J([...SRC_KEYS].sort()) && row.来源.改编 === pid && row.来源.书 === title && row.来源.集 === no && row.来源.名 === x.名 && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(row.来源.时间),
    row ? { 名: row.名, 先写提示词: row.先写提示词, 剧本定稿: row.剧本定稿, 定稿: row.定稿, 来源: row.来源 } : '流水线.json 里没有这一行');
  }
  ok('1 人物表加了', (flow1?.人物 || []).length > 0, (flow1?.人物 || []).map((p) => p.名));
  const dif1 = treeDiff(pre1, tree(DATA));
  const proj1 = readJSON(projFile);
  ok('1 项目\\.改编 里只动了这本书的 project.json，只多了 pipeline（rev、updatedAt 是存 project.json 自己记的）', dif1.every((x) => x === '~' + pid + '/project.json') && keyDiff(proj0, proj1).includes('pipeline') && keyDiff(proj0, proj1).every((k) => STORE_KEYS.includes(k)),
    { changed: dif1, keys: keyDiff(proj0, proj1), pipeline: proj1?.pipeline });

  // =============== 2 / 5. 总览：标签；开着不刷新时另送一集、再让它存 ===============
  const ovUrl = flowPage('总览', { p: name });
  await h.goto(ovUrl);
  await waitFor(`document.querySelectorAll('.wf-row .nm').length >= 2`, 15000);
  // 5：这一页开着，改编那头写好第 3 集（名字很长）、单送第 3 集
  const e3 = await svc.api('GET', `/api/projects/${pid}/scripts/e003`).catch(() => null);
  await svc.api('PUT', `/api/projects/${pid}/scripts/e003`, { episodeId: 'e003', rev: e3?.rev ?? 0, status: 'edited', title: LONG_TITLE, pickup: '', core: '', hook: '', notes: [], suggestions: [],
    scenes: [{ id: 's_pipe3', io: '外', place: '灯塔', time: '夜', tag: '', beats: [beat('b_pipe31', '△ 灯塔下面，风很大。\n林见夏：这封信是谁放的？')] }] });
  const sent3 = await svc.api('POST', `/api/projects/${pid}/pipeline/send`, { project: name, from: 3, to: 3 });
  ok('5 另送第 3 集（经接口）', sent3?.rows?.[0]?.act === 'new', sent3?.rows);
  // 开着的总览加一段（自己加的）→ 它存一回
  await clickEl('button', '添加剧本');
  await waitFor(`document.querySelectorAll('.dlg input.inp').length >= 2`);
  await ev(`(() => { const i = document.querySelectorAll('.dlg input.inp')[0]; i.focus(); i.select(); return true; })()`);
  await h.typeText('9');
  await ev(`(() => { const i = document.querySelectorAll('.dlg input.inp')[1]; i.focus(); return true; })()`);
  await h.typeText('自己加的一段');
  await clickEl('.dlg .acts button', '加上');
  await waitFor(`location.pathname.includes(encodeURIComponent('剧本'))`, 10000);
  await h.sleep(1500);
  const flow5 = readJSON(FLOW);
  ok('5 总览没刷新就存：新送来的第 3-1 段还在，自己加的第 9 段也在', rowOf(flow5, '3-1')?.来源?.集 === 3 && !!rowOf(flow5, '9') && !!rowOf(flow5, '1-1')?.来源 && !!rowOf(flow5, '2-1')?.来源,
    (flow5?.场 || []).map((s) => ({ 段: s.段, 名: s.名, 来源: s.来源 ? s.来源.集 : null })));

  // 2：重开总览看标签
  await h.goto(ovUrl);
  await waitFor(`document.querySelectorAll('.wf-row .nm').length >= 4`, 15000);
  await h.viewport(1280, 860);
  const tags = await ev(`[...document.querySelectorAll('.wf-row:not(.head) .nm')].map(b => { const sp = b.querySelector('.fs-no + span'), t = b.querySelector('small');
    const bb = b.getBoundingClientRect(), tb = t && t.getBoundingClientRect();
    return { seg: b.querySelector('.fs-no').textContent, name: sp.textContent, cut: sp.scrollWidth > sp.clientWidth + 1,
      tag: t ? t.textContent : null, tagTitle: t ? t.title : null, tagWhole: t ? t.scrollWidth <= t.clientWidth + 1 && tb.right <= bb.right + 1 && tb.width > 0 : null }; })`);
  const byNo = new Map(tags.map((t) => [t.seg, t]));
  const flow2 = readJSON(FLOW);
  for (const no of [1, 2, 3]) {
    const t = byNo.get('第' + no + '-1段'), row = rowOf(flow2, no + '-1');
    ok(`2 第${no}-1段 标「改编 · 第${no}集」，title 对`, t && t.tag === '改编 · 第' + no + '集' && t.tagTitle === `来自小说改编《${title}》第 ${no} 集，${row?.来源?.时间} 送来` && t.name === row?.名, t);
  }
  ok('2 自己加的第 9 段没有标签', byNo.get('第9段') && byNo.get('第9段').tag === null, byNo.get('第9段'));
  const long = byNo.get('第3-1段');
  ok('2 段名长了省略号，标签整个露着（量的）', long && long.cut && long.tagWhole, long);
  await snap('20_总览_改编标签');
  await h.viewport();

  // 点送来的段 → 初步剧本那一步，摆的是送来的字
  await clickEl('.wf-row .nm', '第1-1段');
  await waitFor(`document.querySelector('pre.pf-text')`, 15000);
  const shown = await ev(`({ url: decodeURIComponent(location.pathname + location.search), text: document.querySelector('pre.pf-text').textContent })`);
  const file11 = readBuf(pfFile('1-1'));
  ok('2 点第 1-1 段 → 初步剧本那一步，摆的是送来的字', shown.url.includes('剧本.html') && shown.url.includes('s=1-1') && file11 && shown.text === file11.toString('utf8'), { url: shown.url, same: file11 && shown.text === file11.toString('utf8') });

  // =============== 3. 打开写稿页、等、回来：文件不许变 ===============
  const dir11 = path.dirname(pfFile('1-1'));
  const before3 = tree(dir11), sha3 = shaOf(pfFile('1-1'));
  const f0 = h.cdp.failedRequests.length;
  await clickEl('pre.pf-text');
  await waitFor(`document.querySelector('.wf-shell-frame')`, 10000);
  const changedAt = [];
  for (let i = 0; i < 12; i++) { await h.sleep(500); const s = shaOf(pfFile('1-1')); if (s !== sha3 && !changedAt.length) changedAt.push((i + 1) * 500 + ' ms'); }
  const frame = await ev(`(() => { const f = document.querySelector('.wf-shell-frame'); let d = null; try { d = f && f.contentDocument; } catch (e) {}
    const ta = d && d.getElementById('freeText');
    return { src: f && decodeURIComponent(f.getAttribute('src')), freeText: !!ta, same: ta ? ta.value : null, body: d && d.body ? d.body.innerText.slice(0, 160) : null }; })()`);
  const pageMiss = h.cdp.failedRequests.slice(f0).filter((x) => /写稿试用/.test(x.url));
  await snap('20_写稿页_送来的初步剧本');
  ok('3 写稿页打开了（框里有写字的地方）', frame.freeText, frame.freeText ? { src: frame.src } : { src: frame.src, 框里: frame.body, 请求: pageMiss });
  if (frame.freeText) ok('3 写稿页里摆的是送来的字', frame.same === file11.toString('utf8') || frame.same === file11.toString('utf8').replace(/\n$/, ''), { 长度: frame.same.length, 文件: file11.length });
  await clickEl('.wf-shell-h button', '回到流水线');
  await h.sleep(800);
  const ask3 = await ev(`(() => { const d = document.querySelector('.dlg'); return d ? d.innerText.slice(0, 200) : null; })()`);
  if (ask3) { await clickEl('.dlg .acts button', '不存了'); await h.sleep(500); }
  await h.sleep(1000);
  const after3 = tree(dir11), sha3b = shaOf(pfFile('1-1'));
  const buf3 = readBuf(pfFile('1-1'));
  ok('3 打开、等、回来：初步剧本.txt 一个字节没变', sha3b === sha3, sha3b === sha3 ? { 等了: '6 s' } : {
    before: sha3, after: sha3b, 什么时候变的: changedAt, bom: buf3 && buf3[0] === 0xef, cr: buf3 && buf3.includes(13), 尾巴: buf3 && J(buf3.toString('utf8').slice(-6)), 原尾巴: J(file11.toString('utf8').slice(-6)), 长度: [file11.length, buf3 && buf3.length] });
  ok('3 回来时没问「这页还没存上」', !ask3, ask3);
  // 写稿页一打开会在旁边记一份自己的写稿资料（初步剧本_写稿.json，draft-store.js）：稿没动，收稿那头也不把它当「写了提示词」
  ok('3 那一段的文件夹里只多了写稿页自己的写稿资料，别的没动', treeDiff(before3, after3).every((x) => x === '+初步剧本_写稿.json'), treeDiff(before3, after3));
  const p3 = await plan(1, 3);
  ok('3 再问：第 1 集还是「已是最新」', p3.rows.find((r) => r.no === 1)?.act === 'same', p3.rows.map((r) => [r.no, r.act, r.why]));

  // =============== 4. 流水线里存一回（改段名）：来源不丢 ===============
  await h.goto(flowPage('剧本', { p: name, s: '2-1' }));
  await waitFor(`document.querySelector('.sbx-name')`, 15000);
  await ev(`(() => { const i = document.querySelector('.sbx-name'); i.focus(); i.select(); return true; })()`);
  await h.typeText(RENAMED);
  await h.sleep(2500);
  const flow4 = readJSON(FLOW);
  ok('4 改段名存上了', rowOf(flow4, '2-1')?.名 === RENAMED, rowOf(flow4, '2-1')?.名);
  ok('4 流水线存过以后，送来的各行 来源 六个键都在', ['1-1', '2-1', '3-1'].every((s) => J(Object.keys(rowOf(flow4, s)?.来源 || {}).sort()) === J([...SRC_KEYS].sort())),
    ['1-1', '2-1', '3-1'].map((s) => [s, rowOf(flow4, s)?.来源]));

  // =============== 6 / 8. 改编里改第 2 集（字和名都改）→ 导出页、全部集 → 框里「更新」→ 送 ===============
  const e2 = await svc.api('GET', `/api/projects/${pid}/scripts/e002`);
  const scenes2 = JSON.parse(J(e2.scenes || []));
  scenes2[0].beats.push(beat('b_pipe21', '△ 海风从门缝里灌进来。'));
  await svc.api('PUT', `/api/projects/${pid}/scripts/e002`, { ...e2, title: E2_TITLE, scenes: scenes2, rev: e2.rev, status: e2.status === 'final' ? 'edited' : e2.status });
  // 8：导出页那一行
  await h.goto(adaptPage('export'));
  await waitFor(`(() => { const s = document.querySelector('.pipe-block [role=status]'); return s && !s.hidden && s.textContent.includes('改过'); })()`, 15000);
  const line8 = await ev(`(() => { const s = document.querySelector('.pipe-block [role=status]'); return s ? s.textContent : null; })()`);
  ok('8 导出页：上次送到「X」· … · 有 1 集改过，还没再送', line8 && line8.startsWith(`上次送到「${name}」`) && line8.includes('有 1 集改过，还没再送'), line8);
  // 8：全部集的标记、第 5 步
  await h.goto(adaptPage('script'));
  await waitFor(`document.querySelector('.ep-all')`, 15000);
  await clickEl('.ep-all');
  await waitFor(`document.querySelectorAll('.ep-row .ep-row__pipe').length >= 3`, 15000);
  const marks = await ev(`Object.fromEntries([...document.querySelectorAll('.ep-row')].map(r => { const m = r.querySelector('.ep-row__pipe'); return [r.dataset.eid, m ? m.textContent + '|' + m.className : null]; }))`);
  ok('8 全部集：第 1、3 集「已送」，第 2 集「改过未送」，第 4 集没标', /^已送\|.*is-sent/.test(marks.e001 || '') && /^改过未送\|.*is-changed/.test(marks.e002 || '') && /^已送\|.*is-sent/.test(marks.e003 || '') && marks.e004 === null, marks);
  const step5 = await ev(`(() => { const b = [...document.querySelectorAll('.step')].find(x => x.textContent.includes('导出')); return b ? b.className : null; })()`);
  ok('8 顶上第 5 步「导出」做过', /is-done/.test(step5 || ''), step5);
  await h.key('Escape');
  // 6：框里
  const old2 = readBuf(pfFile('2-1'));
  const pre6 = tree(DATA), projA = readJSON(projFile);
  const d6 = await openDialog();
  const act6 = Object.fromEntries(d6.rows.map((r) => [r.no, r.act]));
  ok('6 框：默认就是上回送去的项目', d6.pick === name, d6.pick);
  ok('6 框：第 2 集「更新」，第 1、3 集「已是最新」', act6['第2集'] === '更新' && act6['第1集'] === '已是最新' && act6['第3集'] === '已是最新', d6.rows);
  await sendInDialog();
  const exp6 = (await drafts(DATA, pid, 2, 2)).get(2);
  const new2 = readBuf(pfFile('2-1'));
  const histDir = path.join(PJ, '历史记录', '提示词', '第2-1段');
  const hist = (() => { try { return fs.readdirSync(histDir).filter((n) => /^初步剧本__.+\.txt$/.test(n)); } catch { return []; } })();
  const flow6 = readJSON(FLOW), row6 = rowOf(flow6, '2-1');
  ok('6 旧稿进了 历史记录\\提示词\\第2-1段\\初步剧本__<时间>.txt', hist.length === 1 && shaOf(path.join(histDir, hist[0])) === sha(old2), hist);
  ok('6 新稿在原处 = 后台排的字', new2 && new2.equals(Buffer.from(exp6.文本, 'utf8')) && !new2.equals(old2), { bytes: new2 && new2.length });
  ok('6 来源.指纹 换新', row6?.来源?.指纹 === sha(new2) && row6.来源.指纹 !== sha(old2), row6?.来源);
  ok('4 流水线里改过名，再送改了标题的那集：row.名 不动，来源.名 换新', row6?.名 === RENAMED && row6?.来源?.名 === E2_TITLE, { 名: row6?.名, 来源名: row6?.来源?.名 });
  const dif6 = treeDiff(pre6, tree(DATA));
  ok('6 项目\\.改编 里只动了 project.json 的 pipeline（rev、updatedAt 是存 project.json 自己记的）', dif6.every((x) => x === '~' + pid + '/project.json') && keyDiff(projA, readJSON(projFile)).every((k) => STORE_KEYS.includes(k)), { changed: dif6, keys: keyDiff(projA, readJSON(projFile)) });

  // =============== 7. 写稿页里改过的段：不动 ===============
  await h.goto(flowPage('剧本', { p: name, s: '1-1' }));
  await waitFor(`document.querySelector('pre.pf-text')`, 15000);
  const s7 = shaOf(pfFile('1-1'));
  await clickEl('pre.pf-text');
  await waitFor(`document.querySelector('.wf-shell-frame')`, 10000);
  await h.sleep(2500);
  const hasTa = await ev(`(() => { try { return !!document.querySelector('.wf-shell-frame').contentDocument.getElementById('freeText'); } catch (e) { return false; } })()`);
  let how7;
  if (hasTa) {
    how7 = '在写稿页里打字';
    await ev(`(() => { const t = document.querySelector('.wf-shell-frame').contentDocument.getElementById('freeText'); t.focus(); t.selectionStart = t.selectionEnd = t.value.length; return true; })()`);
    await h.typeText('补一句。');
    for (let i = 0; i < 40 && shaOf(pfFile('1-1')) === s7; i++) await h.sleep(250);
    await clickEl('.wf-shell-h button', '回到流水线');
    await h.sleep(1000);
  } else {
    how7 = '写稿页没打开（见第 3 条），照它存稿的样子直接改文件：在结尾补一句';
    await clickEl('.wf-shell-h button', '回到流水线');
    await h.sleep(800);
    fs.writeFileSync(pfFile('1-1'), Buffer.concat([readBuf(pfFile('1-1')), Buffer.from('补一句。\n', 'utf8')]));
  }
  const touched = shaOf(pfFile('1-1'));
  ok('7 那一段的初步剧本改过了（' + how7 + '）', touched !== s7, { how: how7 });
  const d7 = await openDialog();
  const r7 = d7.rows.find((r) => r.no === '第1集');
  ok('7 框：第 1 集「不动」「你在流水线里改过这一段的初步剧本」', r7 && r7.act === '不动' && r7.why === '你在流水线里改过这一段的初步剧本', r7);
  const c7 = { new: 0, update: 0, keep: 0, same: 0 };
  for (const r of d7.rows) c7[{ 新建: 'new', 更新: 'update', 不动: 'keep', 已是最新: 'same' }[r.act]] = (c7[{ 新建: 'new', 更新: 'update', 不动: 'keep', 已是最新: 'same' }[r.act]] || 0) + 1;
  const want7 = c7.new + c7.update > 0 ? '' : c7.keep > 0 ? '这几段流水线里都动过了，这回不动它们。要另放一份，项目选「＋ 新建项目…」。' : '都送过了，没有变化。';
  ok('7 「送过去」照 blockReason', d7.sendOff === !!want7 && d7.why === want7, { sendOff: d7.sendOff, why: d7.why, want: want7, counts: c7 });
  await clickEl('button', '取消');
  const sent7 = await svc.api('POST', `/api/projects/${pid}/pipeline/send`, { project: name, from: 1, to: 3 });
  ok('7 硬送一回（经接口）：第 1 集还是不动，文件没换', shaOf(pfFile('1-1')) === touched && sent7.rows.find((r) => r.no === 1)?.act === 'keep', sent7.rows.map((r) => [r.no, r.act, r.why]));

  // =============== 9. 这一组里页面没报错、请求没失败 ===============
  // 不算的：浏览器自己要的 favicon；流水线各页问「这个文件、这个文件夹有没有」（/api/fs/… 回 404 = 没有，新项目里资产、定稿的剧本都还空着，页面就是这么问的）
  const ce = h.cdp.consoleErrors.slice(E0.c), pe = h.cdp.pageErrors.slice(E0.p);
  const all = h.cdp.failedRequests.slice(E0.f);
  const asked = (x) => x.status === 404 && /\/api\/fs\//.test(x.url);
  const fr = all.filter((x) => !/\/favicon\.ico$/.test(x.url) && !asked(x));
  ok('9 页面没报错', !pe.length, pe);
  ok('9 控制台没有 error', !ce.length, ce);
  ok('9 请求没失败', !fr.length, { 失败: fr, 不算的: all.filter((x) => !fr.includes(x)).map((x) => (x.status || x.error) + ' ' + x.url) });
  return checks;
}

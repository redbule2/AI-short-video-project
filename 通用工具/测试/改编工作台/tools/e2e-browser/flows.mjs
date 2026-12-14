// I1 联调：浏览器里要走的几条路。每一步 { id, title, run(ctx) }；run 抛错 = 这一步没过；返回字符串 = 说明。
// ctx = { B（浏览器）, server（本机服务，../app-service.mjs）, base（本机服务的地址）, page（小说改编那一页的地址）, state, SHOTS, TMP, env }
// c.server.api / c.server.fetch 的地址照后台自己的写法（/api/x），它换成 /api/adapt/x、带上 X-Antou。
import fs from 'node:fs';
import path from 'node:path';
import { sleep } from './driver.mjs';
import { waitGone } from '../app-service.mjs';

const P = (c, p) => `/api/projects/${c.state.pid}${p}`;
// 经接口开任务也交给假通道：不带渠道时后台照「给我提示词」等人贴回复，试验里永远等不完
const startJob = (c, type, params) => c.server.api('POST', P(c, '/jobs'), { type, params, 渠道: 'mock' });
const jobs = async (c) => (await c.server.api('GET', P(c, '/jobs'))).jobs;
async function waitJob(c, type, { states = ['done'], timeout = 60000, after = 0 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const j = (await jobs(c)).find((x) => x.type === type && Date.parse(x.createdAt.replace(' ', 'T')) >= after - 2000);
    if (j && states.includes(j.state)) return j;
    if (j && ['error', 'canceled'].includes(j.state) && !states.includes(j.state)) throw new Error(`${type} 任务 ${j.state}：${j.error?.message || ''}`);
    if (Date.now() - t0 > timeout) throw new Error(`等 ${type} 任务太久：${j ? j.state : '没有'}`);
    await sleep(200);
  }
}
// 写到一半（12-14 起没有流式的字了，字是一轮做完一下子出来的）：后台这一轮交给假通道、还在排队 / 在做，剧本页摆着「AI 正在写」那张卡
async function roundLive(c, type, after, timeout = 20000) {
  const t0 = Date.now();
  for (;;) {
    const j = (await jobs(c)).find((x) => x.type === type && Date.parse(x.createdAt.replace(' ', 'T')) >= after - 2000);
    const live = !!j && j.state === 'running' && !!j.round && ['排队', '在做'].includes(j.round.状态);
    if (live && (await c.B.eval(`!!document.querySelector('.sc-streamcard')`))) {
      if (j.ai?.渠道 !== 'mock') throw new Error(`${type} 任务交给的不是假通道：` + JSON.stringify(j.ai));
      return j;
    }
    if (Date.now() - t0 > timeout) throw new Error(`等不到 ${type} 任务交给 AI 的那一轮：${j ? j.state + ' ' + JSON.stringify(j.round || null).slice(0, 120) : '没有'}`);
    await sleep(150);
  }
}
const hash = (c) => c.B.eval('location.hash');
const go = (c, h) => c.B.goto(c.page + h);
// 页面上看得见的提示条文字
const toasts = (c) => c.B.eval(`[...document.querySelectorAll('.toast')].map((t) => t.innerText).join(' | ')`);
const ZIP_HEAD = '80,75,3,4';   // PK\x03\x04：Word（docx）是个压缩包
// 导出文件夹（这一回的临时总文件夹里，不是店主的）里一个文件的字节：大小、头 4 个字节、前面的字
const exportDir = (c) => path.join(c.server.data, c.state.pid, '导出');
function exportBytes(c, rel) {
  const b = fs.readFileSync(path.join(exportDir(c), ...rel.split('/')));
  return { size: b.length, head: [...b.subarray(0, 4)].join(','), text: b.subarray(0, 6000).toString('utf8') };
}
// 页面点「打开文件夹」时本机服务回的话记进 window.__e2eOpen（WB_NO_EXPLORER=1：只回文件夹在哪，不真开资源管理器）
const HOOK_OPEN = `(() => {
  if (window.__e2eOpen) return 'had';
  window.__e2eOpen = [];
  const f0 = window.fetch;
  window.fetch = async (...a) => {
    const r = await f0(...a);
    if (/\\/open-folder$/.test(String(a[0]))) r.clone().json().then((d) => window.__e2eOpen.push({ status: r.status, ...d }), () => window.__e2eOpen.push({ status: r.status }));
    return r;
  };
  return 'new';
})()`;
// 点一个「打开文件夹」（q 照 B.click 的写法），等本机服务回话 → { status, ok, dir, opened, error? }
async function clickOpen(c, q) {
  await c.B.eval(HOOK_OPEN);
  const n = await c.B.eval('window.__e2eOpen.length');
  await c.B.click(q);
  return c.B.waitFor(`window.__e2eOpen.length > ${n} ? window.__e2eOpen[${n}] : null`, { what: '打开文件夹的回话', timeout: 8000 });
}
const samePath = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
// 页面上现在的提示条：[{ text（说的话）, acts（按钮） }]
const liveToasts = (c) => c.B.eval(`[...document.querySelectorAll('.toast:not(.out)')].map((t) => ({ text: (t.querySelector('span') || t).innerText.trim(), acts: [...t.querySelectorAll('.toast-act')].map((b) => b.innerText.trim()) }))`);
// 左栏结果区「导好了」那一块：{ text, btn（主按钮的字） }
const leftDone = (c) => c.B.eval(`(() => { const n = [...document.querySelectorAll('.col--left .note')].find((x) => x.innerText.trim().startsWith('导好了'));
  if (!n) return null; const b = n.querySelector('button.btn--primary'); return { text: n.firstElementChild.innerText.trim(), btn: b ? b.innerText.trim() : '' }; })()`);
// 推送连上了没有（页面里 bus.connected；书架上没连项目的推送）
const linked = (B) => B.eval(`!!(window.__wb && window.__wb.ctx && window.__wb.ctx.bus.connected)`);
const inProject = (B) => B.eval(`!!(window.__wb && window.__wb.ctx && window.__wb.ctx.pid)`);

// ═════════════ 主流程 ═════════════
export const MAIN = [
  { id: 'shelf-empty', title: '打开书架（还没有项目）', critical: true, run: async (c) => {
    await go(c, '#/');
    await c.B.waitText('用示例小说试试');
  } },
  { id: 'sample', title: '点「用示例小说试试」→ 进原著页', critical: true, run: async (c) => {
    await c.B.click('用示例小说试试');
    await c.B.waitFor(`/^#\\/p\\/[^/]+\\/source/.test(location.hash)`, { what: '进原著页' });
    c.state.pid = (await hash(c)).split('/')[2];
    await c.B.waitText('章节没问题，开始通读');
    await c.B.waitSel('.reader p');
    return 'pid ' + c.state.pid;
  } },
  // D6：规格 17.3 第 2 条（照标题的样子写）+ 16.2 第 2 条（换回原来的切法）
  { id: 'resplit-star', title: '换一种切法 →「照标题的样子写」点例子「第*章」→ 重切 → 提示条「换回原来的切法」换回来', run: async (c) => {
    const count = async () => (await c.server.api('GET', P(c, '/chapters'))).chapters.filter((x) => !x.hidden).length;
    const n0 = await count();
    await c.B.click({ sel: 'button', text: '换一种切法' });
    await c.B.waitSel('.dlg .fmt-card');
    await c.B.click({ within: '.dlg', sel: 'label.fmt-card', text: '照标题的样子写' });
    await c.B.click({ within: '.dlg', sel: 'button.g-chip', text: '第*章' });
    await c.B.waitFor(`/\\d+ ?章/.test((document.querySelector('.dlg .resplit-sum') || {}).innerText || '')`, { what: '预览出了章数' });
    const sum = await c.B.eval(`document.querySelector('.dlg .resplit-sum').innerText`);
    await c.B.click({ within: '.dlg', sel: 'button', text: '按这种切法重切' });
    await c.B.waitText('换回原来的切法', { timeout: 15000 });
    const n1 = await count();
    await c.B.click({ sel: '.toast button', text: '换回原来的切法' });
    await c.B.waitFor(`document.body.innerText.includes('换回原来的切法了')`, { what: '换回去的提示', timeout: 15000 });
    const n2 = await count();
    if (n2 !== n0) throw new Error(`换回去以后章数不对：${n0} → ${n1} → ${n2}`);
    await c.B.waitSel('.reader p');
    return `预览「${sum.replace(/\s+/g, ' ').slice(0, 30)}」；${n0} 章 → 重切 ${n1} 章 → 换回 ${n2} 章`;
  } },
  { id: 'read-dialog', title: '点「章节没问题，开始通读」→ 确认框', critical: true, run: async (c) => {
    await c.B.click('章节没问题，开始通读');
    await c.B.waitSel('.dlg .fmt-card');
    const t = await c.B.eval(`document.querySelector('.dlg').innerText`);
    if (!/全部 \d+ 章|前 30 章/.test(t)) throw new Error('确认框里没有读多少章的选项：' + t.slice(0, 200));
    if (!t.includes('小说内容会交给你在「AI 用」里选的那个 AI')) throw new Error('确认框里没写小说内容交给谁');
    // 「AI 用」那一排（问到有哪些 AI 才摆出来）；试验里钉的是假通道，绝不交给真的 AI
    await c.B.waitSel('.dlg .ai-pick select');
    const ch = await c.B.eval(`document.querySelector('.dlg .ai-pick select').selectedOptions[0].innerText`);
    if (!ch.includes('假的')) throw new Error('「AI 用」选的不是假通道：' + ch);
    return `AI 用「${ch}」；` + t.replace(/\s+/g, ' ').slice(0, 100);
  } },
  { id: 'reading', title: '点「开始」→ 跳到故事档案，看到通读进度', critical: true, run: async (c) => {
    c.state.readAt = Date.now();
    await c.B.click({ within: '.dlg', sel: 'button', text: '开始' });
    await c.B.waitFor(`/\\/bible/.test(location.hash)`, { what: '跳到档案页' });
    await c.B.waitSel('.runbar', { timeout: 8000 });
    return await c.B.eval(`document.querySelector('.runbar').innerText.replace(/\\s+/g,' ')`);
  } },
  { id: 'read-done', title: '等通读读完（档案自动出来）', critical: true, run: async (c) => {
    await waitJob(c, 'read', { timeout: 90000 });
    await c.B.waitNoText('正在读', { timeout: 15000 });
    await sleep(800);
    const t = await c.B.eval('document.querySelector(".main").innerText');
    if (!t.includes('一句话梗概')) throw new Error('故事大纲页签没出来');
  } },
  // D6：规格 17.8 第 5、6 条：档案打字框停手就存；Esc = 写完，字留着
  { id: 'bible-esc', title: '故事大纲：点开改一句，按 Esc → 字留着、存上了', run: async (c) => {
    await c.B.click({ sel: '[data-ek="synopsis"]' });
    await c.B.waitFor(`!!document.activeElement && /TEXTAREA|INPUT/.test(document.activeElement.tagName)`, { what: '进了打字框' });
    await c.B.key('End', { ctrl: true });
    await c.B.type('（编剧补的一句）');
    await c.B.key('Escape');
    await sleep(1500);
    const shown = await c.B.eval(`(document.querySelector('[data-ek="synopsis"]') || {}).innerText || ''`);
    if (!shown.includes('（编剧补的一句）')) throw new Error('按 Esc 后页面上的字没了');
    const bible = await c.server.api('GET', P(c, '/bible'));
    if (!bible.synopsis.includes('（编剧补的一句）')) throw new Error('按 Esc 后没存上');
    return '页面和服务端都有这句';
  } },
  ...['故事大纲', '人物', '设定', '章节卡'].map((tab, i) => ({ id: 'bible-tab' + (i + 1), title: `故事档案：点「${tab}」页签`, run: async (c) => {
    await c.B.click({ sel: '[role=tab]', text: tab });
    await sleep(500);
    const t = await c.B.eval('document.querySelector(".main").innerText');
    if (tab === '人物' && !(await c.B.eval('document.querySelectorAll(".char, .card, article").length'))) throw new Error('人物页签是空的');
    if (tab === '章节卡' && !/第 ?1 ?章/.test(t)) throw new Error('章节卡页签没有第 1 章');
    return t.replace(/\s+/g, ' ').slice(0, 80);
  } })),
  { id: 'to-plan', title: '点「去分集」→ 分集大纲（还没分）', critical: true, run: async (c) => {
    await c.B.click('去分集');
    await c.B.waitFor(`/\\/plan/.test(location.hash)`, { what: '到分集页' });
    await c.B.waitText('出分集方案');
  } },
  { id: 'plan-run', title: '点「出分集方案」→ 骨架占位 → 分集卡出来', critical: true, run: async (c) => {
    c.state.planAt = Date.now();
    await c.B.click({ sel: 'button', text: '出分集方案' });
    await waitJob(c, 'plan', { after: c.state.planAt });
    await c.B.waitSel('.ep .jjg__v', { timeout: 15000 });
    const n = await c.B.eval('document.querySelectorAll(".ep[data-id], .ep").length');
    if (n < 3) throw new Error('分集卡少于 3 张：' + n);
    return n + ' 张分集卡';
  } },
  { id: 'plan-edit', title: '改第 2 张卡的「讲」→ 自动存', run: async (c) => {
    await c.B.click({ sel: '.ep .jjg__v', nth: 4 });
    await c.B.waitSel('.ep textarea.jjg__v');
    await c.B.key('End', { ctrl: true });
    await c.B.type('（编剧补一句：先让她发现日期对不上）');
    await c.B.key('Enter', { ctrl: true });
    await sleep(1600);
    const plan = await c.server.api('GET', P(c, '/plan'));
    if (!plan.episodes[1].core.includes('编剧补一句')) throw new Error('盘上的第 2 集「讲」没变：' + plan.episodes[1].core);
  } },
  { id: 'write-dialog', title: '点「写剧本」→ 对话框（默认只勾第 1 集）', critical: true, run: async (c) => {
    await c.B.click({ sel: 'button', text: '写剧本' });
    await c.B.waitSel('.dlg .pick-list, .dlg input[type=checkbox]');
    const t = await c.B.eval(`document.querySelector('.dlg').innerText`);
    if (!t.includes('先写一集看看味道')) throw new Error('没写过时应该提示「先写一集看看味道」');
    const n = await c.B.eval(`document.querySelectorAll('.dlg input[type=checkbox]:checked').length`);
    if (n !== 1) throw new Error('默认勾了 ' + n + ' 集');
  } },
  { id: 'write-start', title: '点「写 1 集」→ 跳到剧本页：这一轮交给 AI（「AI 正在写」那张卡；假通道快，可能已经写好）', critical: true, run: async (c) => {
    c.state.writeAt = Date.now();
    await c.B.click({ within: '.dlg', sel: 'button.zhu', text: '写 1 集' });
    await c.B.waitFor(`/\\/script/.test(location.hash)`, { what: '跳到剧本页' });
    await c.B.waitFor(`!!document.querySelector('.sc-streamcard, .sc-beat')`, { what: '「AI 正在写」那张卡或写好的条', timeout: 10000 });
    const card = await c.B.eval(`!!document.querySelector('.sc-streamcard')`);
    const j = (await jobs(c)).find((x) => x.type === 'write' && Date.parse(x.createdAt.replace(' ', 'T')) >= c.state.writeAt - 2000);
    if (!j) throw new Error('后台没有写剧本的任务');
    if (j.ai?.渠道 !== 'mock') throw new Error('写剧本交给的不是假通道：' + JSON.stringify(j.ai));
    return `${card ? '摆着「AI 正在写」' : '已经写好'}；任务 ${j.state}，交给 ${j.ai.渠道}`;
  } },
  { id: 'write-done', title: '写完 → 换成正式的条', critical: true, run: async (c) => {
    await waitJob(c, 'write', { after: c.state.writeAt });
    await c.B.waitSel('.sc-beat', { timeout: 15000 });
    await c.B.waitFor(`!document.querySelector('.sc-stream')`, { what: '流式框收掉' });
    const n = await c.B.eval('document.querySelectorAll(".sc-beat").length');
    c.state.eid = (await hash(c)).split('/')[4];
    return n + ' 条';
  } },
  { id: 'edit-beat', title: '点第 2 条改几个字 → 自动存；「撤销」跟着亮（打字框开着时、收起以后都是）', run: async (c) => {
    const undoOff = () => c.B.eval(`document.querySelector('.sp-dock [data-act=undo]').disabled`);
    await c.B.click({ sel: '.sc-beat .sc-beat__body', nth: 1 });
    await c.B.waitSel('.sc-edit');
    if (!(await undoOff())) throw new Error('刚打开这一集、还没改字，「撤销」该是灰的');
    await c.B.key('End', { ctrl: true });
    await c.B.type('\n△ 她把烙铁搁回架子上。');
    await sleep(400);
    if (await undoOff()) throw new Error('打字框开着、打了字，「撤销」该能点');
    await sleep(2200);   // 等自动存过一次再收起打字框：这以后没有别的事来刷浮条，以前「撤销」会一直灰着
    await c.B.key('Escape');
    await sleep(300);
    if (await undoOff()) throw new Error('改完一条收起打字框，「撤销」还是灰的');
    await sleep(1300);
    const s = await c.server.api('GET', P(c, `/scripts/${c.state.eid}`));
    const b = s.scenes.flatMap((x) => x.beats)[1];
    if (!b.text.includes('烙铁搁回架子')) throw new Error('盘上第 2 条没变');
    if (s.status !== 'edited') throw new Error('状态应该是 edited：' + s.status);
  } },
  { id: 'ask-rewrite', title: '点这条的「让 AI 改」→ 问要求的小框', run: async (c) => {
    await c.B.hover({ sel: '.sc-beat', nth: 1 });
    await c.B.click({ sel: '.sc-beat [data-act=rewrite]', nth: 1 });
    await c.B.waitSel('.dlg');
    await c.B.click({ within: '.dlg', text: '更口语' });
  } },
  { id: 'rewrite-card', title: '发出去 → 建议卡（朱批差异）', run: async (c) => {
    await c.B.click({ within: '.dlg', sel: 'button', text: '让 AI 改' });
    await c.B.waitSel('.sc-sugg:not(.is-pending)', { timeout: 20000 });
    return await c.B.eval(`document.querySelector('.sc-sugg').innerText.replace(/\\s+/g, ' ').slice(0, 80)`);
  } },
  { id: 'accept', title: '点「照改」→ 底部「已照改 · 撤回」', run: async (c) => {
    await c.B.click({ within: '.sc-sugg', sel: 'button', text: '照改' });
    await sleep(400);
    const t = await toasts(c);
    if (!t.includes('撤回')) throw new Error('没有「撤回」提示条：' + t);
  } },
  { id: 'undo-accept', title: '点「撤回」→ 建议卡回来', run: async (c) => {
    await c.B.click({ within: '.toast', sel: 'button', text: '撤回' });
    await c.B.waitSel('.sc-sugg');
    await sleep(1500);
  } },
  ...['原著', '档案', 'AI', '检查', '历史'].map((tab, i) => ({ id: 'side' + (i + 1), title: `右栏：点「${tab}」页签`, run: async (c) => {
    // 卡片版：右边抽屉每次进页面都收着，先按 Ctrl+\ 打开
    if (!(await c.B.eval(`!!document.querySelector('.g-sp.has-side')`))) await c.B.key('\\', { ctrl: true });
    await c.B.waitSel('.col--right [role=tab]', { timeout: 5000 });
    await c.B.click({ within: '.col--right', sel: '[role=tab]', text: tab });
    await sleep(700);
    const t = await c.B.eval(`document.querySelector('.col--right').innerText`);
    if (t.trim().length < 10) throw new Error('右栏是空的');
    return t.replace(/\s+/g, ' ').slice(0, 80);
  } })),
  { id: 'revise', title: '右栏 AI：提要求（Ctrl+Enter 发）→ AI 回一句话 +「全部照改」', run: async (c) => {
    await c.B.click({ within: '.col--right', sel: '[role=tab]', text: 'AI' });
    await c.B.click({ within: '.col--right', sel: 'textarea' });
    await c.B.type('节奏再快一点，台词更狠');
    await c.B.key('Enter', { ctrl: true });
    await c.B.waitFor(`[...document.querySelectorAll('.col--right button')].some((b) => b.innerText.includes('全部照改') && !b.disabled)`, { what: '「全部照改」按钮', timeout: 20000 });
  } },
  { id: 'accept-all', title: '点「全部照改」', run: async (c) => {
    await c.B.click({ within: '.col--right', sel: 'button', text: '全部照改' });
    await sleep(1500);
    const s = await c.server.api('GET', P(c, `/scripts/${c.state.eid}`));
    const open = s.suggestions.filter((g) => g.state === 'open' && g.label?.startsWith('节奏再快')).length;
    if (open) throw new Error('还有 ' + open + ' 条没照改');
    return await toasts(c);
  } },
  { id: 'review', title: '「帮我审一遍」→ 检查页签出批注', run: async (c) => {
    await c.B.click({ within: '.col--right', sel: 'button', text: '帮我审一遍' });
    await waitJob(c, 'review', { after: Date.now() - 3000 });
    await c.B.waitFor(`document.querySelector('.col--right').innerText.includes('看过了') || document.querySelector('.col--right').innerText.includes('照改')`, { what: '批注卡', timeout: 15000 });
  } },
  { id: 'plain-redo', title: 'AI 审过以后改一条：撤销、重做都好使；纯文本里打了字「重做」变灰，字存得上、撤得掉、重做得回', run: async (c) => {
    const off = (act) => c.B.eval(`document.querySelector('.sp-dock [data-act=${act}]').disabled`);
    const onPage = (word) => c.B.eval(`document.querySelector('.sc-scroll').innerText.includes(${JSON.stringify(word)})`);
    const saved = async () => JSON.stringify(await c.server.api('GET', P(c, `/scripts/${c.state.eid}`)));
    const toPlain = async () => {
      await c.B.click({ sel: '.sp-dock [data-act=more]' });
      await c.B.click({ within: '.fl-pop', text: '纯文本' });
      await c.B.waitSel('textarea.sc-text');
    };
    // 1) 上一步「帮我审一遍」刚让 AI 加了批注。这时候改第 1 条 → 撤销 → 重做 → 再撤销，都得好使
    //    （以前：撤销完点重做会说「没有能重做的了」—— 记步子的时候把能重做的那一步一起扔了）
    await c.B.click({ sel: '.sc-beat .sc-beat__body', nth: 0 });
    await c.B.waitSel('.sc-edit');
    await c.B.key('End', { ctrl: true });
    await c.B.type('多打的几个字');
    await c.B.key('Escape');
    await sleep(300);
    await c.B.click({ sel: '.sp-dock [data-act=undo]' });
    await sleep(400);
    if (await onPage('多打的几个字')) throw new Error('撤销之后，改的字还在');
    if (await off('redo')) throw new Error('撤销之后「重做」应该能点');
    await c.B.click({ sel: '.sp-dock [data-act=redo]' });
    await sleep(400);
    let t = await toasts(c);
    if (!t.includes('已重做')) throw new Error('撤销完点重做，该说「已重做」：' + t);
    if (!(await onPage('多打的几个字'))) throw new Error('重做之后，改的字没回来');
    await c.B.click({ sel: '.sp-dock [data-act=undo]' });
    await sleep(400);
    if (await onPage('多打的几个字')) throw new Error('再撤销，改的字还在');
    if (await off('redo')) throw new Error('再撤销之后「重做」应该能点');
    // 2) 只是切到纯文本看一眼（一个字没改）：「重做」不该变灰
    await toPlain();
    await sleep(300);
    if (await off('redo')) throw new Error('只是切到纯文本，「重做」不该变灰');
    // 框有整集那么高，鼠标点它的中间会点到屏幕外面去：直接把光标放到最后
    const caretEnd = () => c.B.eval(`(() => { const ta = document.querySelector('textarea.sc-text'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); return document.activeElement === ta; })()`);
    // 2b) 在框尾只多敲一个空行（正文其实没变）再点「撤销」：只把这个空行收回去，回到分条就停，
    //     不把之前的一步也撤掉，能重做的那一步也还在
    await caretEnd();
    await c.B.type('\n');
    await sleep(250);
    if (!(await off('redo'))) throw new Error('框里刚敲了字（还没拆回条），「重做」该先灰着');
    if (await off('undo')) throw new Error('框里刚敲了字，「撤销」该能点');
    await sleep(1100);
    if (await off('redo')) throw new Error('拆回条以后正文没变（只多了个空行），「重做」该又能点');
    if (await off('undo')) throw new Error('框里多了个空行，「撤销」该能点（点了把空行收回去）');
    await c.B.click({ sel: '.sp-dock [data-act=undo]' });
    await c.B.waitSel('.sc-beat');
    await sleep(400);
    if (await c.B.eval(`!!document.querySelector('textarea.sc-text')`)) throw new Error('敲了空行点撤销，该回到分条');
    if (await off('redo')) throw new Error('只敲了个空行就撤销，「重做」（改第 1 条那一步）应该还在');
    await c.B.click({ sel: '.sp-dock [data-act=redo]' });
    await sleep(400);
    t = await toasts(c);
    if (!t.includes('已重做：改第 1 条') || !(await onPage('多打的几个字'))) throw new Error('敲了空行再撤销之后，重做回来的不是「改第 1 条」：' + t);
    await c.B.click({ sel: '.sp-dock [data-act=undo]' });
    await sleep(400);
    if (await onPage('多打的几个字')) throw new Error('重做完再撤销，改的字还在');
    // 2c) 敲一个空行、等它拆回条（正文其实没变）：「重做」又亮了，点了真能重做
    await sleep(2000);
    await toPlain();
    await caretEnd();
    await c.B.type('\n');
    await sleep(1300);
    if (await off('redo')) throw new Error('只多了一个空行、正文没变，「重做」该还能点');
    await c.B.click({ sel: '.sp-dock [data-act=redo]' });
    await c.B.waitSel('.sc-beat');
    await sleep(400);
    t = await toasts(c);
    if (!t.includes('已重做：改第 1 条') || !(await onPage('多打的几个字'))) throw new Error('只多了空行时点重做，该把「改第 1 条」重做回来：' + t);
    await c.B.click({ sel: '.sp-dock [data-act=undo]' });
    await sleep(2800);
    // 2d) 打几个字、等它拆回条、再删回原样：稿子和打字前一模一样（条的编号、出处、锁定、建议、批注都不变），「重做」照样好使
    const pick = (str) => { const d = JSON.parse(str); const x = d.script || d; return JSON.stringify([x.title, x.pickup, x.core, x.hook, x.scenes, x.suggestions, x.notes]); };
    const before = pick(await saved());
    await toPlain();
    await caretEnd();
    await c.B.type('PPP');
    await sleep(1300);
    if (!(await off('redo'))) throw new Error('纯文本里真改了字，「重做」该变灰');
    await sleep(1700);   // 拆回条（0.8 秒）之后再过 0.9 秒才存盘
    if (!(await saved()).includes('PPP')) throw new Error('纯文本里打的字没存上');
    for (let i = 0; i < 3; i++) await c.B.key('Backspace');
    await sleep(1300);
    if (await c.B.eval(`document.querySelector('textarea.sc-text').value.includes('PPP')`)) throw new Error('退格没把 PPP 删掉');
    if (await off('redo')) throw new Error('字删回原样了，「重做」该又能点');
    await c.B.click({ sel: '.sp-dock [data-act=redo]' });
    await c.B.waitSel('.sc-beat');
    await sleep(400);
    t = await toasts(c);
    if (!t.includes('已重做：改第 1 条') || !(await onPage('多打的几个字'))) throw new Error('字删回原样后点重做，该把「改第 1 条」重做回来：' + t);
    await c.B.click({ sel: '.sp-dock [data-act=undo]' });
    await sleep(2800);
    if (pick(await saved()) !== before) throw new Error('打了字又删回原样，盘上的稿子和打字前不一样了（编号 / 出处 / 锁定 / 建议变了）');
    await toPlain();
    await sleep(300);
    // 3) 在框里打字：这些字算新的一步 →「重做」马上变灰、「撤销」能点；接着打的字存得上
    await caretEnd();
    await c.B.type('\n△ 纯文本里加的一句');
    await sleep(300);
    if (!(await off('redo'))) throw new Error('纯文本里打了字，「重做」该变灰');
    if (await off('undo')) throw new Error('纯文本里打了字，「撤销」该能点');
    if (!(await c.B.eval(`!!document.querySelector('textarea.sc-text')`))) throw new Error('纯文本框没了');
    await c.B.type('再接半句');
    await sleep(2800);
    if (!(await saved()).includes('纯文本里加的一句再接半句')) throw new Error('纯文本里接着打的字没存上');
    // 4) 点浮条上的「撤销」：回到分条，纯文本里加的字整个撤掉；再点「重做」：加的字回来
    await c.B.click({ sel: '.sp-dock [data-act=undo]' });
    await c.B.waitSel('.sc-beat');
    await sleep(400);
    t = await toasts(c);
    if (await c.B.eval(`!!document.querySelector('textarea.sc-text')`)) throw new Error('在纯文本里点撤销，该回到分条');
    if (!t.includes('已撤销：纯文本里改的')) throw new Error('该说「已撤销：纯文本里改的」：' + t);
    if (await onPage('纯文本里加的一句')) throw new Error('撤销之后，纯文本里加的字还在');
    if (await off('redo')) throw new Error('撤销了纯文本里改的，「重做」应该能点');
    await c.B.click({ sel: '.sp-dock [data-act=redo]' });
    await sleep(400);
    if (!(await onPage('纯文本里加的一句再接半句'))) throw new Error('重做之后，纯文本里加的字没回来');
    // 5) 收拾：撤掉加的那句（后面的步骤照原来的稿子走），核对盘上也没有了
    await c.B.click({ sel: '.sp-dock [data-act=undo]' });
    await sleep(2800);
    const s = await saved();
    if (s.includes('纯文本里加的一句') || s.includes('多打的几个字')) throw new Error('收拾完，盘上还留着试的时候加的字');
  } },
  { id: 'plain-note', title: '纯文本里点批注卡的「看过了 / 不改」：马上回到分条，不留一个失效的打字框；框里刚打的字还在、存得上', run: async (c) => {
    const hasTa = () => c.B.eval(`!!document.querySelector('textarea.sc-text')`);
    const onPage = (word) => c.B.eval(`document.querySelector('.sc-scroll').innerText.includes(${JSON.stringify(word)})`);
    const doc = () => c.server.api('GET', P(c, `/scripts/${c.state.eid}`));
    const noteStates = (d) => (d.notes || []).map((n) => n.id + ':' + n.state).join(',');
    await c.B.click({ within: '.col--right', sel: '[role=tab]', text: '检查' });
    await sleep(500);
    const label = await c.B.eval(`(() => { const b = [...document.querySelectorAll('.col--right .sc-sugg--note button')].find((x) => ['看过了', '不改'].includes(x.innerText.trim()) && !x.disabled); return b ? b.innerText.trim() : ''; })()`);
    if (!label) throw new Error('检查页签里没有带「看过了 / 不改」的批注卡');
    const before = noteStates(await doc());
    await c.B.click({ sel: '.sp-dock [data-act=more]' });
    await c.B.click({ within: '.fl-pop', text: '纯文本' });
    await c.B.waitSel('textarea.sc-text');
    await c.B.eval(`(() => { const ta = document.querySelector('textarea.sc-text'); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); return true; })()`);
    await c.B.type('\n△ 点按钮之前打的一句');
    await sleep(200);   // 还没到「停手拆回条」的时候就去点右边的按钮
    await c.B.click({ within: '.col--right', sel: '.sc-sugg--note button', text: label });
    await sleep(300);
    if (await hasTa()) throw new Error('点了批注卡的「' + label + '」，纯文本的打字框还留在屏幕上（这时在里面打的字会丢）');
    if (!(await c.B.eval(`!!document.querySelector('.sc-beat')`))) throw new Error('点了批注卡的按钮，没回到分条');
    if (!(await onPage('点按钮之前打的一句'))) throw new Error('点按钮之前在框里打的字没留下');
    if (await c.B.eval(`document.querySelector('.sp-dock [data-act=undo]').disabled`)) throw new Error('这时「撤销」该能点');
    await sleep(2800);
    let d = await doc();
    if (!JSON.stringify(d).includes('点按钮之前打的一句')) throw new Error('点按钮之前打的字没存上');
    if (noteStates(d) === before) throw new Error('批注的状态没变：' + before);
    // 收拾：撤掉「看过了 / 不改」和「纯文本里改的」这两步，后面的步骤照原来的稿子走
    await c.B.click({ sel: '.sp-dock [data-act=undo]' });
    await sleep(500);
    await c.B.click({ sel: '.sp-dock [data-act=undo]' });
    await sleep(2800);
    d = await doc();
    if (JSON.stringify(d).includes('点按钮之前打的一句')) throw new Error('收拾完，盘上还留着试的时候加的字');
    if (noteStates(d) !== before) throw new Error('收拾完，批注的状态没回到原来：' + noteStates(d) + ' ≠ ' + before);
  } },
  { id: 'final', title: '点「定稿」→ 整页只读，顶上「已定稿」', run: async (c) => {
    await c.B.click({ within: '[aria-label=剧本工具条]', sel: 'button', text: '定稿' });
    await sleep(500);
    if (await c.B.eval(`!!document.querySelector('.dlg')`)) await c.B.click({ within: '.dlg', sel: 'button', text: '定稿' });
    await c.B.waitSel('.sc-banner--final', { timeout: 8000 });
    await sleep(1200);
    const s = await c.server.api('GET', P(c, `/scripts/${c.state.eid}`));
    if (s.status !== 'final') throw new Error('盘上不是定稿：' + s.status);
  } },
  // 导出不下载（Chrome 设成不许下载；页面真要下载，那一下会记进 B.downloads）：三种样式点「导出」以后一次下载都没有。
  // 文件就在这本书的导出文件夹里，读盘核对：Word 是 PK 开头的压缩包；文本里有定稿那一集的字。
  // 提示条带「打开文件夹」，停几秒自己走（审稿那一回等过 7.5 秒已经没了，不一直挡着预览）；左栏留同一句话和主按钮「打开文件夹」，一直摆着，点了开的是这本书的导出文件夹；
  // 纯文本那一回趁提示条还在，点它上面的「打开文件夹」
  // 一个文件只说文件名；给流水线的说清每集的 Word 在「流水线」里
  ...[['审稿', 'review', '.docx'], ['流水线', 'pipeline', '_流水线.txt'], ['纯文本', 'text', '.txt']].map(([label, fmt, ext], i) => ({ id: 'export-' + fmt, title: `导出：选「${label}」→ 预览 → 导出（不下载：文件在导出文件夹里，左栏留话，带「打开文件夹」）`, run: async (c) => {
    if (i === 0) { await go(c, `#/p/${c.state.pid}/export`); await c.B.waitSel('.fmt-card'); }
    await c.B.click({ sel: '.fmt-card', text: label });
    await sleep(900);
    const n0 = c.B.downloads.length;
    await c.B.click({ sel: 'button', text: '导出 ' });
    await c.B.waitFor(`[...document.querySelectorAll('.toast')].some((t) => t.innerText.includes('导好了'))`, { what: '导出好了的提示条', timeout: 15000 });
    const seenAt = Date.now();
    const files = (await c.server.api('GET', P(c, ''))).project.lastExport.files;
    const main = files.find((f) => f.endsWith(ext));
    const words = files.filter((f) => /^流水线\/.+\.docx$/.test(f));
    if (!main || files.length !== (fmt === 'pipeline' ? words.length + 1 : 1) || (fmt === 'pipeline' && !words.length)) throw new Error('导出的文件不对：' + files.join('、'));
    // 提示条和左栏说的话：一个文件只说文件名；给流水线的说清每集的 Word 在「流水线」里
    const toast = (await liveToasts(c)).find((t) => t.text.startsWith('导好了'));
    const want = fmt === 'pipeline' ? null : `导好了：${path.basename(main)}，在导出文件夹里。`;
    const sayOk = want ? toast.text === want : toast.text.startsWith(`导好了，共 ${files.length} 个文件，都在导出文件夹里`) && toast.text.includes(`每集一个 Word（${words.length} 个）在「流水线」`);
    if (!sayOk) throw new Error('提示条说的不对：' + toast.text);
    if (toast.acts.join('、') !== '打开文件夹') throw new Error('提示条上的按钮不对：' + toast.acts.join('、'));
    const left = await leftDone(c);
    if (!left || left.text !== toast.text || left.btn !== '打开文件夹') throw new Error('左栏没留下同一句话和主按钮「打开文件夹」：' + JSON.stringify(left));
    // 盘上的文件：第 1 条头一行去掉「△」「谁：」这类开头（给流水线的会重写这些），取 8 个字
    const line = (await c.server.api('GET', P(c, `/scripts/${c.state.eid}`))).scenes.flatMap((x) => x.beats)[0].text.split('\n')[0];
    const head = line.replace(/^[△\s]+/, '').replace(/^[^：:]{1,12}[：:]/, '').trim().slice(0, 8);
    const got = exportBytes(c, main);
    if (fmt === 'review') {
      if (got.head !== ZIP_HEAD || got.size < 2000) throw new Error(`导出文件夹里的不像 Word：${got.size} 字节，开头 ${got.head}`);
    } else if (!head || !got.text.includes(head)) throw new Error(`导出的文本里没有第 1 条的字「${head}」：` + got.text.slice(0, 120));
    for (const w of words) {
      const b = exportBytes(c, w);
      if (b.head !== ZIP_HEAD || !b.size) throw new Error(`${w} 不像 Word：${b.size} 字节，开头 ${b.head}`);
    }
    // 提示条停几秒自己走：审稿那一回等过 7.5 秒，提示条没了、左栏那句还在；纯文本那一回趁它还在，点它上面的「打开文件夹」（点了就收）
    let fromToast = null;
    if (fmt === 'review') {
      await sleep(Math.max(0, 7500 - (Date.now() - seenAt)));
      if ((await liveToasts(c)).some((t) => t.text === toast.text)) throw new Error('提示条过了 7.5 秒还在（该停几秒自己走）');
      const kept = await leftDone(c);
      if (!kept || kept.text !== toast.text) throw new Error('提示条走了，左栏那句也没了：' + JSON.stringify(kept));
    } else if (fmt === 'text') {
      fromToast = await clickOpen(c, { sel: '.toast .toast-act', text: '打开文件夹' });
      if (fromToast.status !== 200 || !samePath(fromToast.dir, exportDir(c))) throw new Error('提示条上的「打开文件夹」开的不对：' + JSON.stringify(fromToast));
      await sleep(300);
      if ((await liveToasts(c)).some((t) => t.text === toast.text)) throw new Error('点了提示条上的「打开文件夹」，提示条还在');
    } else await sleep(1200);
    if (c.B.downloads.length !== n0) throw new Error('页面下载了：' + c.B.downloads[n0].name);
    // 左栏的「打开文件夹」：开的是这本书的导出文件夹，不报错
    const opened = await clickOpen(c, { within: '.col--left', sel: 'button.btn--primary', text: '打开文件夹' });
    if (opened.status !== 200 || !samePath(opened.dir, exportDir(c))) throw new Error('打开文件夹开的不对：' + JSON.stringify(opened));
    await sleep(300);
    const bad = (await liveToasts(c)).filter((t) => /没能打开/.test(t.text));
    if (bad.length) throw new Error('打开文件夹报错：' + bad.map((t) => t.text).join(' | '));
    return `没下载；导出文件夹里 ${files.length} 个文件（${fmt === 'review' ? `${got.size} 字节，PK 开头` : '有第 1 条的字'}${words.length ? `，每集的 Word ${words.length} 个` : ''}）；` +
      `提示条和左栏都说「${toast.text}」${fmt === 'review' ? '；7.5 秒后提示条自己走了，左栏那句还在' : ''}；「打开文件夹」开的是这本书的导出文件夹${fromToast ? '（提示条上的、左栏的都点了）' : ''}`;
  } })),
  { id: 'export-gone', title: '导出文件夹被人删了（这里是挪走）再点左栏的「打开文件夹」：说文件不在了、叫人再导一次，不建一个空文件夹', run: async (c) => {
    const dir = exportDir(c);
    const away = dir + '_挪走';
    const gone404 = /\/open-folder$/;   // 文件不在了，本机服务回 404 是预期的
    fs.renameSync(dir, away);
    c.B.ignoreReq.push(gone404);
    let got = null, said = [], remade = -1;
    try {
      const before = (await liveToasts(c)).length;
      got = await clickOpen(c, { within: '.col--left', sel: 'button.btn--primary', text: '打开文件夹' });
      await sleep(800);
      said = (await liveToasts(c)).slice(before).map((t) => t.text);
      remade = fs.existsSync(dir) ? fs.readdirSync(dir).length : -1;
    } finally {
      c.B.ignoreReq.splice(c.B.ignoreReq.indexOf(gone404), 1);
      if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);   // 万一又建了个空的（不该有）
      if (!fs.existsSync(dir)) fs.renameSync(away, dir);
    }
    const RAW = /Error|ENOENT|EPERM|errno|undefined|null|\[object|\bat \S+ \(/i;
    if (said.some((x) => RAW.test(x))) throw new Error('页面说了怪话：' + said.join(' | '));
    if (got.status !== 404 || !got.error || got.error.code !== 'exportGone') throw new Error('本机服务回的不是「文件不在了」：' + got.status + ' ' + JSON.stringify(got.error || got));
    if (!said.includes('导出的文件不在了，可能被删了或挪走了。再点一次「导出」就有了。')) throw new Error('页面没说文件不在了：' + (said.join(' | ') || '没出声'));
    if (remade !== -1) throw new Error(`后台又建了导出文件夹（人看到的是空文件夹）：里面 ${remade} 个`);
    return `本机服务回 ${got.status}「${got.error.message}」；页面照说；导出文件夹没重建`;
  } },
  { id: 'back-shelf', title: '回书架：书卡五格进度都满', run: async (c) => {
    await c.B.click({ sel: 'a, button', text: '书架' }).catch(async () => go(c, '#/'));
    await c.B.waitSel('.book');
    const t = await c.B.eval(`document.querySelector('.book').innerText`);
    return t.replace(/\s+/g, ' ');
  } },
];

// ═════════════ 容易出事的路 ═════════════
// 假通道一轮 3 秒（ANTOU_MOCK_MS）：来得及在一轮做到一半时暂停、取消、停服务
const SLOW = { ANTOU_MOCK_MS: '3000' };
// 停本机服务（连同后台子进程）→ 再开（同一个总文件夹）；这几秒里页面连不上是预期的，不记报错
async function restart(c, extraEnv = SLOW) {
  c.B.errs.muted = true;
  await c.server.stop();
  await sleep(800);
  await c.server.start(extraEnv);
  c.state.svcEnv = extraEnv;   // 后面再开本机服务时照这一套
  // 等页面的推送重连上（events.js 1s→2s→5s 重试）；在书架上没有推送，等够 6.5 秒
  if (await inProject(c.B)) await c.B.waitFor(`window.__wb.ctx.bus.connected`, { what: '推送连回来', timeout: 15000 });
  else await sleep(6500);
  await sleep(500);
  c.B.errs.muted = false;
}
const pill = (c) => c.B.eval(`document.getElementById('jobpillText').innerText`);
const beatText = async (c, eid, i) => (await c.server.api('GET', P(c, `/scripts/${eid}`))).scenes.flatMap((x) => x.beats)[i].text;
async function startWriteFromPage(c) {
  await c.B.click({ sel: '[data-act=write-this]' });
  await sleep(500);
  if (await c.B.eval(`!!document.querySelector('.dlg')`)) await c.B.click({ within: '.dlg', sel: 'button.zhu' });
}

export const RISKY = [
  { id: 'slow-server', title: '假通道换慢一点（一轮 3 秒）重启服务，开一本新的示例小说', critical: true, run: async (c) => {
    await restart(c);
    const imp = await c.server.api('POST', '/api/projects/sample');
    c.state.mainPid = c.state.pid;
    c.state.pid = imp.project.id;
    await go(c, `#/p/${c.state.pid}/source`);
    await c.B.waitText('章节没问题，开始通读');
  } },
  { id: 'read-pause', title: '通读到一半点「暂停」', critical: true, run: async (c) => {
    await c.B.click('章节没问题，开始通读');
    await c.B.waitSel('.dlg .fmt-card');
    await c.B.click({ within: '.dlg', sel: 'button', text: '开始' });
    await c.B.waitFor(`/\\/bible/.test(location.hash)`);
    await c.B.waitFor(`[...document.querySelectorAll('.runbar button')].some((b) => b.innerText.includes('暂停'))`, { what: '暂停按钮' });
    await waitJob(c, 'read', { states: ['running'] });
    await sleep(1800);
    await c.B.click({ within: '.runbar', sel: 'button', text: '暂停' });
    const j = await waitJob(c, 'read', { states: ['paused'] });
    c.state.readPausedAt = j.progress.done;
    await sleep(400);
    return `暂停在 ${j.progress.done} / ${j.progress.total} 章：${j.progress.note}`;
  } },
  { id: 'read-reload', title: '刷新页面：任务条还是「暂停着」，顶栏小药丸写「暂停着：任务名」', run: async (c) => {
    await c.B.reload();
    await c.B.waitFor(`[...document.querySelectorAll('.runbar button')].some((b) => b.innerText.includes('继续'))`, { what: '继续按钮' });
    const t = await pill(c);
    if (!t.startsWith('暂停着：')) throw new Error('小药丸写的是：' + t);
    // 暂停时已经发出去的那几个单元还会读完存卡（规格 6.3：在单元之间才停），所以进度可能还会多几章，但不会再往下读
    const j = await waitJob(c, 'read', { states: ['paused'] });
    if (j.progress.done < c.state.readPausedAt) throw new Error('刷新后进度倒退了');
    await sleep(4000);
    const j2 = await waitJob(c, 'read', { states: ['paused'] });
    if (j2.progress.done !== j.progress.done) throw new Error('暂停着还在往下读：' + j.progress.done + '→' + j2.progress.done);
    return '小药丸：' + t;
  } },
  { id: 'jobs-drawer-paused', title: '点小药丸打开任务抽屉：暂停的任务写「已暂停」', run: async (c) => {
    await c.B.click({ sel: '#jobpill' });
    await c.B.waitSel('.drawer');
    await sleep(400);
    const t = await c.B.eval(`document.querySelector('.drawer').innerText`);
    if (!t.includes('已暂停')) throw new Error('抽屉里没写「已暂停」：' + t.replace(/\s+/g, ' ').slice(0, 200));
    await c.B.shot(path.join(c.SHOTS, 'x-jobs-drawer-paused.png'));
    await c.B.key('Escape');
    await sleep(300);
  } },
  { id: 'read-resume', title: '点「继续」→ 接着读完', run: async (c) => {
    await c.B.click({ within: '.runbar', sel: 'button', text: '继续' });
    await waitJob(c, 'read', { timeout: 120000 });
    await c.B.waitNoText('正在读', { timeout: 20000 });
    const b = await c.server.api('GET', P(c, '/bible'));
    if (!b.characters.length) throw new Error('档案里没人物');
    const cards = await c.server.api('GET', P(c, '/cards'));
    if (cards.missing.length) throw new Error('还有 ' + cards.missing.length + ' 章没读');
  } },
  { id: 'plan-slow', title: '（接口）出分集方案，准备写剧本', run: async (c) => {
    const t0 = Date.now();
    await startJob(c, 'plan', { mode: 'new', count: 'auto', episodeSec: 120, requirements: '' });
    await waitJob(c, 'plan', { after: t0, timeout: 60000 });
    const plan = await c.server.api('GET', P(c, '/plan'));
    c.state.E = plan.episodes.map((e) => e.id);
  } },
  { id: 'write-cancel', title: '剧本页：让 AI 写第 1 集，写到一半点「取消」', run: async (c) => {
    await go(c, `#/p/${c.state.pid}/script/${c.state.E[0]}`);
    await c.B.waitSel('[data-act=write-this]');
    c.state.wAt = Date.now();
    await startWriteFromPage(c);
    await roundLive(c, 'write', c.state.wAt);
    await c.B.click({ sel: '[data-act=w-cancel]' });
    await waitJob(c, 'write', { states: ['canceled'], after: c.state.wAt });
    await sleep(800);
    const r = await c.server.fetch(P(c, `/scripts/${c.state.E[0]}`));
    if (r.status !== 404) throw new Error('取消了却写进去了');
    return await toasts(c);
  } },
  { id: 'write-retry', title: '任务抽屉里点「再试一次」→ 写完', run: async (c) => {
    await c.B.click({ sel: '#jobpill' });
    await c.B.waitSel('.drawer');
    await c.B.click({ within: '.drawer', sel: 'button', text: '再试一次' });
    await c.B.key('Escape');
    await waitJob(c, 'write', { after: c.state.wAt, timeout: 90000 });
    await c.B.waitSel('.sc-beat', { timeout: 20000 });
    return (await c.B.eval('document.querySelectorAll(".sc-beat").length')) + ' 条';
  } },
  { id: 'restart-mid-write', title: '写第 2 集写到一半，服务停了又起来 → 任务变成「上次没跑完，点继续」', run: async (c) => {
    await go(c, `#/p/${c.state.pid}/script/${c.state.E[1]}`);
    await c.B.waitSel('[data-act=write-this]');
    c.state.w2At = Date.now();
    await startWriteFromPage(c);
    await roundLive(c, 'write', c.state.w2At);
    await restart(c);
    await c.B.waitFor(`document.getElementById('jobpillText').innerText.startsWith('暂停着')`, { what: '小药丸「暂停着」', timeout: 20000 });
    const j = (await jobs(c)).find((x) => x.type === 'write' && x.state === 'paused');
    if (!j || j.progress.note !== '上次没跑完，点继续') throw new Error('任务说明：' + JSON.stringify(j && j.progress));
    await c.B.click({ sel: '#jobpill' });
    await c.B.waitSel('.drawer');
    await sleep(300);
    const t = await c.B.eval(`document.querySelector('.drawer').innerText`);
    if (!t.includes('上次没跑完，点继续')) throw new Error('抽屉里没写「上次没跑完，点继续」');
    return '小药丸：' + (await pill(c));
  } },
  { id: 'restart-continue', title: '点「继续」→ 第 2 集写完', run: async (c) => {
    await c.B.click({ within: '.drawer', sel: 'button', text: '继续' });
    await c.B.key('Escape');
    await waitJob(c, 'write', { after: c.state.w2At, timeout: 90000 });
    await c.B.waitSel('.sc-beat', { timeout: 20000 });
    return (await c.B.eval('document.querySelectorAll(".sc-beat").length')) + ' 条';
  } },
  { id: 'type-while-ai', title: '正在改第 2 集一条时，AI 往第 2 集加建议：不弹冲突框、不丢字', run: async (c) => {
    // 上一步「继续」写完后，页面还会收到几次 changed、重拉一次稿子、重画稿纸；赶在重画的那一刻点，这一下会落空（D6 联调看到 3 次里 2 次）。
    // 等稿纸静下来再点；还落空就记下来再点一次（编剧那边就是再点一下）
    await sleep(2000);
    let retried = '';
    for (let k = 0; k < 2; k++) {
      await c.B.click({ sel: '.sc-beat .sc-beat__body', nth: 2 });
      try { await c.B.waitSel('.sc-edit', { timeout: 4000 }); break; } catch (e) {
        const d = await c.B.eval(`JSON.stringify({ sel: String(getSelection()), act: document.activeElement && (document.activeElement.className || document.activeElement.tagName), focus: document.hasFocus(), modal: !!document.querySelector('.dlg,.drawer,.fl-pop'), banner: (document.querySelector('.sc-banner')||{}).innerText })`);
        if (k) throw new Error('点了两次都没进打字框：' + d + ' 盖住：' + c.B.lastCovered);
        retried = '（第一次点没进打字框：' + d + '，又点了一次）';
      }
    }
    await c.B.key('End', { ctrl: true });
    await c.B.type('（编剧正在打');
    const t0 = Date.now();
    await startJob(c, 'revise', { episodeId: c.state.E[1], instruction: '台词更口语' });
    for (let i = 0; i < 12; i++) { await c.B.type('字'); await sleep(250); }
    await waitJob(c, 'revise', { after: t0, timeout: 60000 });
    await c.B.type('，打完了）');
    await sleep(600);
    const focused = await c.B.eval(`!!document.activeElement && document.activeElement.classList.contains('sc-edit')`);
    if (!focused) throw new Error('打字框丢了焦点');
    await c.B.shot(path.join(c.SHOTS, 'x-type-while-ai.png'));
    await c.B.key('Escape');
    await sleep(1800);
    if (await c.B.eval(`!!document.querySelector('.dlg')`)) throw new Error('弹了框');
    const txt = await beatText(c, c.state.E[1], 2);
    if (!txt.includes('（编剧正在打字字字字字字字字字字字字，打完了）')) throw new Error('盘上的字不对：' + txt.slice(-40));
    const s = await c.server.api('GET', P(c, `/scripts/${c.state.E[1]}`));
    const n = s.suggestions.filter((g) => g.state === 'open' && g.label === '台词更口语').length;
    if (!n) throw new Error('AI 的建议没进来');
    const shown = await c.B.eval('document.querySelectorAll(".sc-sugg").length');
    return `字保住了；AI 建议 ${n} 条，稿纸上 ${shown} 张建议卡${retried}`;
  } },
  { id: 'two-tabs-mine', title: '两个标签页同时改同一条 → 冲突框 → 选「用我这边的」', run: async (c) => {
    const url = c.page + `#/p/${c.state.pid}/script/${c.state.E[1]}`;
    c.state.tabB = await c.B.newTab(url);
    const T = c.state.tabB;
    await T.waitSel('.sc-beat');
    // A 先打字（还没存），B 紧接着改同一条并立刻存
    await c.B.click({ sel: '.sc-beat .sc-beat__body', nth: 4 });
    await c.B.waitSel('.sc-edit');
    await c.B.key('End', { ctrl: true });
    await c.B.type('【A 标签页写的】');
    await T.click({ sel: '.sc-beat .sc-beat__body', nth: 4 });
    await T.waitSel('.sc-edit');
    await T.key('End', { ctrl: true });
    await T.type('【B 标签页写的】');
    await T.key('Escape');
    await T.key('S', { ctrl: true });
    await c.B.waitFor(`[...document.querySelectorAll('.dlg button')].some((b) => b.innerText.includes('用我这边的'))`, { what: '冲突框', timeout: 15000 });
    await c.B.shot(path.join(c.SHOTS, 'x-two-tabs-conflict.png'));
    await c.B.click({ within: '.dlg', sel: 'button', text: '用我这边的' });
    await sleep(2500);
    const txt = await beatText(c, c.state.E[1], 4);
    if (!txt.includes('【A 标签页写的】') || txt.includes('【B 标签页写的】')) throw new Error('盘上不是 A 的：' + txt.slice(-40));
    const hist = await c.server.api('GET', P(c, `/scripts/${c.state.E[1]}/history`));
    const h = hist.find((x) => x.label === '冲突时没选的那版');
    if (!h) throw new Error('历史里没有「冲突时没选的那版」');
    const snap = await c.server.api('GET', P(c, `/scripts/${c.state.E[1]}/history/${h.id}`));
    if (!JSON.stringify(snap.script).includes('【B 标签页写的】')) throw new Error('没选的那版不是 B 的');
    await sleep(1500);
    const tb = await T.eval(`document.querySelectorAll('.sc-beat')[4].innerText`);
    return 'B 标签页现在显示：' + (tb.includes('【A 标签页写的】') ? 'A 的（跟上了）' : '还是旧的');
  } },
  { id: 'two-tabs-theirs', title: '再来一次 → 选「用那边的」', run: async (c) => {
    const T = c.state.tabB;
    await c.B.click({ sel: '.sc-beat .sc-beat__body', nth: 5 });
    await c.B.waitSel('.sc-edit');
    await c.B.key('End', { ctrl: true });
    await c.B.type('【A 第二次】');
    await T.click({ sel: '.sc-beat .sc-beat__body', nth: 5 });
    await T.waitSel('.sc-edit');
    await T.key('End', { ctrl: true });
    await T.type('【B 第二次】');
    await T.key('Escape');
    await T.key('S', { ctrl: true });
    await c.B.waitFor(`[...document.querySelectorAll('.dlg button')].some((b) => b.innerText.includes('用那边的'))`, { what: '冲突框', timeout: 15000 });
    await c.B.click({ within: '.dlg', sel: 'button', text: '用那边的' });
    await sleep(2500);
    const txt = await beatText(c, c.state.E[1], 5);
    if (!txt.includes('【B 第二次】') || txt.includes('【A 第二次】')) throw new Error('盘上不是 B 的：' + txt.slice(-40));
    const shown = await c.B.eval(`document.querySelectorAll('.sc-beat')[5].innerText`);
    if (!shown.includes('【B 第二次】')) throw new Error('A 标签页没换成那边的');
    const hist = await c.server.api('GET', P(c, `/scripts/${c.state.E[1]}/history`));
    const hs = hist.filter((x) => x.label === '冲突时没选的那版');
    const snap = await c.server.api('GET', P(c, `/scripts/${c.state.E[1]}/history/${hs[0].id}`));
    if (!JSON.stringify(snap.script).includes('【A 第二次】')) throw new Error('A 的那版没存进历史');
    await T.closeTab();
    return `历史里「冲突时没选的那版」${hs.length} 份`;
  } },
];

// ═════════════ 1040 宽、换皮肤：各页走一遍 ═════════════
function pages(prefix) {
  return [
    { id: prefix + 'source', title: '原著页', run: async (c) => { await go(c, `#/p/${c.state.pid}/source`); await c.B.waitSel('.reader p'); } },
    { id: prefix + 'bible', title: '故事档案（人物）', run: async (c) => { await go(c, `#/p/${c.state.pid}/bible/people`); await c.B.waitText('主角'); } },
    { id: prefix + 'plan', title: '分集大纲', run: async (c) => { await go(c, `#/p/${c.state.pid}/plan`); await c.B.waitSel('.ep .jjg__v'); } },
    { id: prefix + 'script', title: '分集剧本', run: async (c) => { await go(c, `#/p/${c.state.pid}/script/${c.state.E[1]}`); await c.B.waitSel('.sc-beat'); } },
    { id: prefix + 'script-side', title: '分集剧本 + 右栏（检查）', run: async (c) => {
      if (!(await c.B.eval(`!!document.querySelector('.col--right [role=tab]') && document.querySelector('.col--right').getBoundingClientRect().width > 100`))) await c.B.key('\\', { ctrl: true });
      await c.B.waitSel('.col--right [role=tab]', { timeout: 5000 });
      await c.B.click({ within: '.col--right', sel: '[role=tab]', text: '检查' });
      await sleep(500);
    } },
    { id: prefix + 'export', title: '导出', run: async (c) => { await go(c, `#/p/${c.state.pid}/export`); await c.B.waitSel('.fmt-card'); await sleep(800); } },
    { id: prefix + 'shelf', title: '书架', run: async (c) => { await go(c, '#/'); await c.B.waitSel('.book'); } },
  ];
}
export const WIDE = [
  { id: 'wide-on', title: '窗口换成 1040 宽', run: async (c) => { await c.B.viewport(1040, 800); } },
  ...pages('w-'),
  { id: 'wide-off', title: '窗口换回 1480 宽', run: async (c) => { await c.B.viewport(1480, 900); } },
];
// 颜色跟桌面软件的皮肤走（公用/皮肤.css）：壳子把皮肤名写在 <html data-skin> 上（桌面版/preload.js），这里照样写上深色的「墨夜」，各页走一遍。
// 只是照壳子的做法写这一格：真的从软件「设置」里换皮肤、校样台那种要壳子另外标纸面的，离了桌面软件试不了。
const lum = (rgb) => { const [r, g, b] = (String(rgb).match(/[\d.]+/g) || []).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
export const SKIN = [
  { id: 'skin-on', title: '换成「墨夜」皮肤（照壳子的做法写 <html data-skin>）', run: async (c) => {
    await c.B.eval(`document.documentElement.dataset.skin = '墨夜'`);
    await sleep(300);
    const [bg, ink] = await c.B.eval(`[getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color]`);
    if (!(lum(bg) < 0.3 && lum(ink) > 0.6)) throw new Error(`换了墨夜，页面的底、字不是深底浅字：${bg} / ${ink}`);
    return `底 ${bg}，字 ${ink}`;
  } },
  ...pages('s-'),
  { id: 'skin-off', title: '换回默认的「宣纸」', run: async (c) => { await c.B.eval(`delete document.documentElement.dataset.skin`); } },
];

// ═════════════ 并进桌面软件：后台是本机服务带着的子进程 ═════════════
// 杀掉后台子进程（本机服务还在）、整个本机服务停了又开、后台接连出错本机服务歇着的时候开页面：页面都要自己接上，不用点；打的字不丢。
// 接着 risky 跑（用它那本书）；单独跑（--suite=app）时自己先备一本。
const isIdle = (t) => t === 'AI 空闲';
// 假通道一轮 8 秒：看到这一轮在做再去杀后台，第 3 集还没写完
const APP_SLOW = { ANTOU_MOCK_MS: '8000' };
export const APP = [
  { id: 'app-setup', title: '准备：一本读过、分好集、写了第 1 集的书；假通道换成更慢的（一轮 8 秒）；另一个标签页打开第 1 集，点开第 2 条打几个字', critical: true, run: async (c) => {
    if (!c.state.E || c.state.E.length < 3) {
      const imp = await c.server.api('POST', '/api/projects/sample');
      c.state.pid = imp.project.id;
      for (const [type, params] of [['read', { scope: 'rest' }], ['plan', { mode: 'new', count: 'auto', episodeSec: 120, requirements: '' }]]) {
        const t0 = Date.now();
        await startJob(c, type, params);
        await waitJob(c, type, { after: t0, timeout: 120000 });
      }
      c.state.E = (await c.server.api('GET', P(c, '/plan'))).episodes.map((e) => e.id);
      const t0 = Date.now();
      await startJob(c, 'write', { episodeIds: [c.state.E[0]] });
      await waitJob(c, 'write', { after: t0, timeout: 120000 });
    }
    if (c.state.E.length < 3) throw new Error('分集方案不到 3 集：' + c.state.E.length);
    if (c.state.svcEnv !== APP_SLOW) await restart(c, APP_SLOW);
    // 先把另一个标签页摆好（等会儿杀后台时它的打字框开着）：写第 3 集要赶在写完之前杀，到时候没空再开标签页
    const T = await c.B.newTab(c.page + `#/p/${c.state.pid}/script/${c.state.E[0]}`);
    c.state.tabK = T;
    await T.waitSel('.sc-beat');
    await T.click({ sel: '.sc-beat .sc-beat__body', nth: 1 });
    await T.waitSel('.sc-edit');
    await T.key('End', { ctrl: true });
    await T.type('【杀后台之前打的】');
    return `书 ${c.state.pid}，${c.state.E.length} 集`;
  } },
  { id: 'app-live', title: '剧本页让 AI 写第 3 集：这一轮交给假通道，任务进度推到页面上（推送用 fetch 读，经本机服务转）', critical: true, run: async (c) => {
    c.state.child1 = await c.server.childPid();
    if (!c.state.child1) throw new Error('找不到本机服务开出来的后台子进程');
    await go(c, `#/p/${c.state.pid}/script/${c.state.E[2]}`);
    await c.B.waitSel('[data-act=write-this]');
    await c.B.eval(`(() => { window.__e2eJob = 0; window.__wb.ctx.bus.on('job', () => { window.__e2eJob++; }); return true; })()`);
    c.state.w3At = Date.now();
    await startWriteFromPage(c);
    const j = await roundLive(c, 'write', c.state.w3At);
    await c.B.waitFor(`window.__e2eJob > 0`, { what: '任务进度推到页面上', timeout: 5000 });
    const p = await pill(c);
    if (isIdle(p)) throw new Error('任务在跑，顶栏小药丸却写「' + p + '」');
    const kinds = [...new Set(c.B.streams.map((s) => s.type))];
    if (!kinds.length || kinds.some((k) => k !== 'Fetch')) throw new Error('推送不是用 fetch 读的：' + kinds.join('、'));
    return `这一轮${j.round.状态}（${j.round.渠道名 || j.round.渠道}）；页面收到任务推送 ${await c.B.eval('window.__e2eJob')} 回；小药丸「${p}」；推送请求 ${c.B.streams.length} 次，都是 ${kinds.join('、')}`;
  } },
  { id: 'app-kill-child', title: '写到一半杀掉后台子进程（本机服务还在）→ 页面自己接上，任务变成「上次没跑完，点继续」；另一个标签页里打的字一个不丢', critical: true, run: async (c) => {
    const T = c.state.tabK;
    if (!(await c.B.eval(`!!document.querySelector('.sc-streamcard')`))) throw new Error('第 3 集已经写完了，来不及杀');
    c.B.errs.muted = true;
    process.kill(c.state.child1);   // 只杀自己开的本机服务开出来的那个（PID 从锁里读，核对过父进程）
    if (!(await waitGone(c.state.child1))) throw new Error('后台子进程杀不掉');
    await sleep(200);
    await T.type('【杀后台之后打的】');
    await c.B.waitFor(`document.getElementById('jobpillText').innerText.startsWith('暂停着')`, { what: '小药丸「暂停着」', timeout: 20000 });
    await c.B.waitFor(`window.__wb.ctx.bus.connected`, { what: '推送连回来', timeout: 15000 });
    await T.key('Escape');
    await sleep(2500);
    c.B.errs.muted = false;
    const j = (await jobs(c)).find((x) => x.type === 'write' && x.state === 'paused');
    if (!j || j.progress.note !== '上次没跑完，点继续') throw new Error('任务说明：' + JSON.stringify(j && j.progress));
    const child2 = await c.server.childPid();
    if (!child2 || child2 === c.state.child1) throw new Error('本机服务没有重开后台子进程');
    const txt = await beatText(c, c.state.E[0], 1);
    if (!txt.includes('【杀后台之前打的】【杀后台之后打的】')) throw new Error('打的字没存全：' + txt.slice(-60));
    const shown = await T.eval(`document.querySelectorAll('.sc-beat')[1].innerText`);
    if (!shown.includes('【杀后台之前打的】【杀后台之后打的】')) throw new Error('另一个标签页上的字不全：' + shown.slice(-60));
    return `后台 ${c.state.child1} → ${child2}；小药丸「${await pill(c)}」；字都存上了`;
  } },
  { id: 'app-continue', title: '点小药丸 → 抽屉里写「上次没跑完，点继续」→ 点「继续」→ 第 3 集写完', run: async (c) => {
    await c.state.tabK?.closeTab();
    c.state.tabK = null;
    await c.B.click({ sel: '#jobpill' });
    await c.B.waitSel('.drawer');
    await sleep(300);
    const t = await c.B.eval(`document.querySelector('.drawer').innerText`);
    if (!t.includes('上次没跑完，点继续')) throw new Error('抽屉里没写「上次没跑完，点继续」');
    await c.B.click({ within: '.drawer', sel: 'button', text: '继续' });
    await c.B.key('Escape');
    await waitJob(c, 'write', { after: c.state.w3At, timeout: 90000 });
    await c.B.waitSel('.sc-beat', { timeout: 20000 });
    return (await c.B.eval('document.querySelectorAll(".sc-beat").length')) + ' 条';
  } },
  { id: 'app-service', title: '整个本机服务停了又开（桌面软件把它重开）：页面不刷新、不用点，推送自己连回来；停着时打的字开回来以后存上；接着能干活', run: async (c) => {
    await sleep(1500);
    await c.B.click({ sel: '.sc-beat .sc-beat__body', nth: 0 });
    await c.B.waitSel('.sc-edit');
    await c.B.key('End', { ctrl: true });
    await c.B.type('【停服务之前打的】');
    c.B.errs.muted = true;
    await c.server.stop();
    await sleep(300);
    await c.B.type('【停着的时候打的】');
    await sleep(1500);
    if (await linked(c.B)) throw new Error('本机服务停了，推送还说连着');
    await c.server.start(c.state.svcEnv || {});
    await c.B.waitFor(`window.__wb.ctx.bus.connected`, { what: '推送连回来', timeout: 20000 });
    await c.B.key('Escape');
    await sleep(2500);
    c.B.errs.muted = false;
    const txt = await beatText(c, c.state.E[2], 0);
    if (!txt.includes('【停服务之前打的】【停着的时候打的】')) throw new Error('打的字没存全：' + txt.slice(-60));
    const t0 = Date.now();
    await startJob(c, 'review', { episodeId: c.state.E[2] });
    await c.B.waitFor(`document.getElementById('jobpillText').innerText !== 'AI 空闲'`, { what: '小药丸跟着新任务动', timeout: 10000 });
    await waitJob(c, 'review', { after: t0, timeout: 60000 });
    return '推送连回来了；字存上了；新任务页面看得到';
  } },
  { id: 'app-waiting', title: '后台接连三回刚开就退（本机服务歇半分钟）时刷新页面 →「小说改编的后台还没开好」等候页；歇完自己接上，不用点', run: async (c) => {
    c.B.errs.muted = true;
    let kills = 0;
    let said = null;
    for (let i = 0; i < 10 && !said; i++) {
      const r = await c.server.fetch('/api/health');
      const d = await r.json().catch(() => null);
      if (r.status === 503) { if (d?.error?.code === 'resting') said = d; else await sleep(500); continue; }
      const pid = await c.server.childPid();
      if (!pid) { await sleep(300); continue; }
      process.kill(pid);   // 本机服务开出来的子进程（核对过父进程）
      await waitGone(pid);
      kills++;
    }
    if (!said) throw new Error(`杀了 ${kills} 回，本机服务没歇`);
    await c.B.reload();
    await c.B.waitText('小说改编的后台还没开好', { timeout: 10000 });
    await c.B.shot(path.join(c.SHOTS, 'x-app-waiting.png'));
    await c.B.waitSel('.sc-beat', { timeout: 60000 });
    await c.B.waitNoText('小说改编的后台还没开好', { timeout: 5000 });
    await c.B.waitFor(`window.__wb.ctx.bus.connected`, { what: '推送连上', timeout: 15000 });
    c.B.errs.muted = false;
    return `杀了 ${kills} 回后本机服务说「${said.error.message}」；等候页摆出来，歇完自己接上了`;
  } },
  { id: 'app-export', title: '导出（经本机服务）：文件写进这本书的导出文件夹、字节对，页面不下载，回话里只有文件名；不带 X-Antou 的请求本机服务不收', run: async (c) => {
    const no403 = /\/api\/adapt\/projects\/[^/?]+$/;   // 故意不带头问一回这本书，本机服务回 403 是预期的
    c.B.ignoreReq.push(no403);
    const n0 = c.B.downloads.length;
    const r = await c.B.eval(`(async () => {
      const { api } = window.__wb.ctx;
      const res = await api.post('/api/projects/${c.state.pid}/export', { format: 'review', from: 1, to: 3, onlyFinal: false, withSec: true, withSrc: false }, { quiet: true });
      const f = res.files[0];
      const raw = await fetch('/api/adapt/projects/${c.state.pid}');
      return { name: f.name, keys: Object.keys(f), dir: res.dir, rawStatus: raw.status };
    })()`).finally(() => c.B.ignoreReq.splice(c.B.ignoreReq.indexOf(no403), 1));
    if (!samePath(r.dir, exportDir(c))) throw new Error('后台写进的不是这本书的导出文件夹：' + r.dir);
    const got = exportBytes(c, r.name);
    if (got.head !== ZIP_HEAD || got.size < 2000) throw new Error(`导出文件夹里的不像 Word：${got.size} 字节，开头 ${got.head}`);
    if (r.keys.join() !== 'name') throw new Error('导出的回话里不只文件名（取文件的地址拿掉了）：' + r.keys.join('、'));
    if (r.rawStatus !== 403) throw new Error('不带 X-Antou 也问到了：' + r.rawStatus);
    await sleep(800);
    if (c.B.downloads.length !== n0) throw new Error('页面下载了：' + c.B.downloads[n0].name);
    return `${r.name}：导出文件夹里 ${got.size} 字节，PK 开头；没下载；回话里只有文件名；不带头问这本书 ${r.rawStatus}`;
  } },
];

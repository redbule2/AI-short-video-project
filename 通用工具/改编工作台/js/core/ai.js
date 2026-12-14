// ai.js · 交给哪个 AI（12-14 起）：小说改编不再自己在后台叫 Claude，每一轮都交给软件的 AI 任务（交给谁、在哪个对话里都看得见）。
// 用哪个 AI 照软件的「AI 用」（公用/底座.js 的 Base.CH，和流水线、审片台是同一个选择）：Codex、DeepSeek、豆包工作、给我提示词；
// 要用 Claude 的选「给我提示词」，把话贴进 Claude。
//   startJob(pid, type, params)：开改编任务的唯一入口（通读、分集、写剧本、改稿、审稿都从这里开），带上选的 AI
//   picker()：「AI 用」那一排（公用/界面.js 的 UI.aiPicker），设置、开始通读、写剧本的框里摆
//   roundText(job)：这一轮交给谁、在哪个对话里（任务条、任务列表上那半句）
//   roundButtons(job, refresh)：「交给 AI 的话」「去 Codex 看」这些小按钮（公用/交给AI.js 的 HandAI.buttons）
//   watchRound(job)：给我提示词、豆包工作的那一轮，话备好了就弹出来（每一轮只弹一回；关上了从任务条上再打开）
import { api } from './api.js';

// 小说内容交给谁（设置、开始通读、写剧本的框里都这么说）
export const PRIVACY = '小说内容会交给你在「AI 用」里选的那个 AI（交给谁、在哪个对话里，都看得见）';

// 开任务时带上的 { 渠道, 模型?, 深度? }；一个 AI 都没问到（本机服务没回话）就不带，后台照「给我提示词」
export async function aiBody() {
  const CH = window.Base.CH;
  await CH.ready();
  return CH.list.length ? CH.fill({ 渠道: CH.now() }) : {};
}

export async function startJob(pid, type, params) {
  return api.post('/api/projects/' + encodeURIComponent(pid) + '/jobs', { type, params, ...(await aiBody()) }, { quiet: true });
}

// 问到有哪些 AI 再画；一个都没有回 null
export async function picker() {
  await window.Base.CH.ready();
  return window.UI.aiPicker('ai-ch', '点「开始通读」「写剧本」这些的时候交给谁。选「给我提示词」就不调 AI：把要交代的话给你，贴进你自己开的对话（Claude 也行），它做完告诉软件');
}

const live = (job) => !!job && ['running', 'paused', 'queued'].includes(job.state);
const waiting = (r) => !!r && !!r.id && ['排队', '在做'].includes(r.状态);

export function roundText(job) {
  const r = job && job.round;
  if (!live(job) || !waiting(r)) return '';
  if (r.格式错) return '回复的格式不对，等 AI 改好再交：' + r.格式错;
  const name = r.名 ? '「' + r.名 + '」' : '';
  if (r.交给 && r.交给.方式 === 'self') return '等你把话贴进你自己的 AI' + (name ? '，对话名' + name : '');
  if (r.交给 && r.交给.方式 === 'doubao') return '在豆包工作里做' + (name ? '，对话名' + name : '');
  return '交给 ' + (r.渠道 === window.HandAI?.SELF ? '你自己的 AI' : r.渠道名 || 'AI') + (name ? '，对话' + name : '');
}

export function roundButtons(job, refresh) {
  const r = job && job.round;
  return live(job) && waiting(r) && window.HandAI ? window.HandAI.buttons(r, refresh) : [];
}

const popped = new Set();
export function watchRound(job) {
  const r = job && job.round;
  if (!live(job) || !waiting(r) || popped.has(r.id) || !window.HandAI) return;
  if (!r.交给 || !['self', 'doubao'].includes(r.交给.方式)) return;
  popped.add(r.id);
  window.HandAI.open(r);
}

// 提示词说明书：重出一集的大纲（章节范围不变，换讲法）。规格 6.2 / 11.2。
// input = { no, instruction, logline, synopsis, episode: { title, pickup, core, hook, hookType, people, places, notes },
//           chapters: [{ no, title, brief }], prev: { no, title, hook, hookType } | null, prevPrevHookType, next: { no, title, pickup, core } | null,
//           names: [主要人物正式名字], episodeSec }

import { HOOK_TYPES, clipAt } from '../writelib.mjs';

const SYSTEM = `你是竖屏短剧（AI 短剧）的总编剧。编剧对分集大纲里的某一集不满意，让你按他的要求重出这一集的大纲。章节范围不变，只换讲法。只根据下面给的原著各章提要，不推测原著以外的情节。只写故事里的事，不写任何关于这份工作的说明。

【规矩】
1. 一集只讲一件事：core 一句话说清（谁、做了什么、结果怎样），不超过 60 个字。
2. 要有冲突、有观众新知道的东西、有结尾钩子。
3. hook 写这一集「停在哪一刻」（最后一个画面或最后一句话），不超过 40 个字；hookType 从「${HOOK_TYPES.join('、')}」里选，别和上一集、上上一集都一样（不要连着 3 集同一种）。
4. pickup（接）= 回应上一集钩子的第一个画面或第一件事，不是把钩子原话抄一遍；第 1 集写空字符串，开头要一上来就出事。
5. 下一集的「接」是接这一集的钩子的，新钩子要让它还接得上（实在接不上就在 notes 里说一句）。
6. title 不超过 12 个字，白话。people 用主要人物里的正式名字；places 1–3 个。
7. notes（改编说明）最多 3 条：说清这次改了什么、为什么；只说故事上的取舍，不指定旁白、字幕、机位这类拍法。
8. 照编剧的要求改；要求没提到的地方，能保留就保留。

只输出 JSON。`;

export const schema = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    pickup: { type: 'string' },
    core: { type: 'string' },
    hook: { type: 'string' },
    hookType: { type: 'string', enum: HOOK_TYPES },
    people: { type: 'array', items: { type: 'string' } },
    places: { type: 'array', items: { type: 'string' } },
    notes: { type: 'array', items: { type: 'string' } },
  },
  required: ['title', 'pickup', 'core', 'hook', 'hookType', 'people', 'places', 'notes'],
};

export function build(input) {
  const e = input.episode || {};
  const L = [];
  L.push(`【编剧的要求】${input.instruction || '换一种讲法，开头更快进事，钩子更狠'}`);
  L.push('', `【第 ${input.no} 集现在的大纲】（每集约 ${input.episodeSec} 秒）`);
  L.push(`标题：${e.title}\n接：${e.pickup || '（无）'}\n讲：${e.core}\n钩：${e.hook}（${e.hookType || '其他'}）`);
  if (e.people?.length) L.push(`人物：${e.people.join('、')}`);
  if (e.places?.length) L.push(`地点：${e.places.join('、')}`);
  if (e.notes?.length) L.push(`说明：${e.notes.join('；')}`);
  if (input.prev) L.push('', `【上一集（第 ${input.prev.no} 集）】${input.prev.title}\n钩：${input.prev.hook}（${input.prev.hookType || '其他'}）`);
  if (input.prevPrevHookType) L.push(`上上一集的钩子类型：${input.prevPrevHookType}`);
  if (input.next) L.push('', `【下一集（第 ${input.next.no} 集）】${input.next.title}\n接：${input.next.pickup || '（无）'}\n讲：${input.next.core}`);
  L.push('', '【这一集用的章】');
  for (const c of input.chapters || []) L.push(`第${c.no}章 ${c.title}\n${c.brief || '（没有章节卡）'}`);
  L.push('', '【故事梗概】');
  if (input.logline) L.push(input.logline);
  L.push(input.synopsis || '（没有）');
  if (input.names?.length) L.push('', `【主要人物】${input.names.join('、')}`);
  return L.join('\n');
}

export function validate(json) {
  const errs = [];
  for (const k of ['title', 'core', 'hook']) if (!String(json?.[k] ?? '').trim()) errs.push(`缺少 ${k}`);
  if ([...String(json?.title ?? '')].length > 12) errs.push('title 超过 12 个字');
  return errs;
}

export function mock(input) {
  const e = input.episode || {};
  const c = (input.chapters || [])[Math.floor((input.chapters || []).length / 2)] || {};
  const last = (input.chapters || []).slice(-1)[0] || {};
  const ins = String(input.instruction || '').trim();
  const types = HOOK_TYPES.slice(0, 6);
  return {
    title: [...(last.title && last.title !== e.title ? last.title : `${e.title || '无题'}（新）`)].slice(0, 12).join(''),
    pickup: input.no > 1 ? clipAt(`开场就是${e.people?.[0] || '主角'}：${e.pickup || input.prev?.hook || ''}`, 40) : '',
    core: clipAt(`换个角度讲：${c.brief ? c.brief.split('\n')[0].replace(/^[^：]*：/, '') : e.core}`, 60),
    hook: clipAt(e.hook || '事情还没完', 40),
    hookType: types[(types.indexOf(e.hookType) + 1 + types.length) % types.length],
    people: e.people || [],
    places: e.places || [],
    notes: [ins ? `按你说的「${[...ins].slice(0, 16).join('')}」重出了这一集` : '换了一种讲法，开头更快进事'],
  };
}

export default {
  name: 'planOne',
  version: 'planOne-2',
  system: SYSTEM,
  build,
  schema,
  validate,
  mock,
};

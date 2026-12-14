// 提示词说明书：出分集大纲（一窗章节 → 若干集）。规格 6.2 / 6.4 / 11.2。
// 章节用「这一窗里的序号」给 AI（1..N），AI 用序号交回每集的范围；程序换成章 id（server/ai/stages/plan.mjs）。
// 规格 17.4 第 7 条：给 AI 的话里不出现「材料」「资料」「编号」这类词。
// input = {
//   episodeSec, count: 'auto'|数字, requirements, logline, synopsis, mainPeople: [{ name, line }],
//   items: [{ n, no, title, oneLine, summary, hook, highlights }],
//   locked: [{ after: n（这一集锁定的集紧跟在第 n 号后面；0 = 在最前面）, title, pickup, core, hook }],
//   prev: [{ no, title, pickup, core, hook, hookType }]（前面已经有的最后几集）, decided: [], firstEmpty, allowTail, fix?: [],
//   wholeOne?: true（集数比分窗数少时，程序已经按字数切好，这一段整段就是一集，规格 17.6 第 3 条）,
//   totalCount?: 编剧指定的总集数（演示模式的示意话说总集数，规格 18.5 第 8 条）
// }

import { HOOK_TYPES, chars, clipAt } from '../writelib.mjs';

const SYSTEM = `你是竖屏短剧（AI 短剧）的总编剧，负责把小说拆成一集一集的「分集大纲」。只根据下面给的原著各章提要，不推测原著以外的情节。只写故事里的事，不写任何关于这份工作的说明。

【怎么分】
1. 章数不等于集数：水的章合并，事多的章拆开（一章的事可以在相邻两集里讲，但每一章只能归到一集）；和主线无关的章（作者感言、请假条、纯过渡、重复交代）列进 skipped。
2. 集数是「auto」时按内容定，宁可少而紧；给了数字就正好分那么多集。
3. 一集只讲一件事：core 用一句话说清这一集发生了什么（谁、做了什么、结果怎样），不超过 60 个字。
4. 每集都要有冲突、有观众新知道的东西、有结尾钩子。
5. hook：写这一集「停在哪一刻」——最后一个画面或最后一句话，不是总结。不超过 40 个字。
6. hookType：从「${HOOK_TYPES.join('、')}」里选一个；不要连着 3 集都是同一种。
7. pickup（接）：这一集开头的第一个画面或第一件事，要回应上一集的钩子；不是把钩子原话抄一遍。第 1 集没有上一集，pickup 写空字符串，但第 1 集的开头要一上来就出事。编剧锁定的集后面那一集，要接住锁定集的钩子。
8. title：不超过 12 个字，白话，别用生僻词。
9. people：这一集出场的主要人物，用「主要人物」里的正式名字；places：1–3 个地点。
10. notes（改编说明）：最多 3 条，写给编剧看：这一集删了什么、并了什么、改了什么（没有就空数组）。只说故事上的取舍，不指定旁白、字幕、机位这类拍法（那是写剧本时的事），也不提章的序号。
11. decided：最多 5 条，你替编剧拿的几个要紧主意（比如从哪里开场、哪些章不要、哪条线压缩），每条一句大白话，只说故事上的事。

【章节范围怎么交】
- 每章前面有一个序号【n】（不是章名里的第几章）。每集用 from、to 给出它用的序号范围。
- 各集按顺序排，范围不重叠：后一集的 from 大于前一集的 to。
- 范围内的每一个序号，要么在某一集的范围里，要么列进 skipped（skipped 也用序号）。
- 编剧锁定的集已经占了位置（下面标着），你的集不能跨过它，要分在它两边。

只输出 JSON。`;

export const schema = {
  type: 'object',
  properties: {
    episodes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          from: { type: 'integer' },
          to: { type: 'integer' },
          title: { type: 'string' },
          pickup: { type: 'string' },
          core: { type: 'string' },
          hook: { type: 'string' },
          hookType: { type: 'string', enum: HOOK_TYPES },
          people: { type: 'array', items: { type: 'string' } },
          places: { type: 'array', items: { type: 'string' } },
          notes: { type: 'array', items: { type: 'string' } },
        },
        required: ['from', 'to', 'title', 'pickup', 'core', 'hook', 'hookType', 'people', 'places', 'notes'],
      },
    },
    skipped: { type: 'array', items: { type: 'integer' } },
    decided: { type: 'array', items: { type: 'string' } },
  },
  required: ['episodes', 'skipped', 'decided'],
};

export function build(input) {
  const N = input.items.length;
  const L = [];
  L.push('【这次要分的】');
  L.push(`这次的章，序号 1–${N}。${input.wholeOne ? '这一段整段就是一集：from 写 1，to 写 ' + N + '，skipped 写空数组；这一集要讲的章很多，只挑主线写接、讲、钩。' : typeof input.count === 'number' ? `正好分成 ${input.count} 集。` : '集数按内容定（auto），宁可少而紧。'}每集约 ${input.episodeSec} 秒（一集大约能拍 ${Math.max(1, Math.round(input.episodeSec / 10))} 个 10 秒的镜头段落，事情别塞太多）。`);
  if (input.allowTail) L.push('这次只要接着往下分出这几集：从序号 1 开始往后分，分够集数就停，后面没分到的章不用管，也不用列进 skipped。');
  if (input.requirements) L.push(`编剧的要求：${input.requirements}`);
  L.push('', '【故事梗概】');
  if (input.logline) L.push(`一句话：${input.logline}`);
  L.push(input.synopsis || '（没有）');
  if (input.mainPeople?.length) {
    L.push('', '【主要人物（用这些正式名字）】');
    for (const p of input.mainPeople) L.push(`· ${p.name}${p.line ? `：${p.line}` : ''}`);
  }
  if (input.prev?.length) {
    L.push('', '【前面已经有的最后几集（接着它们往下分；第一集的 pickup 要接住最后一集的钩子）】');
    for (const e of input.prev) L.push(`第${e.no}集｜${e.title}\n  接：${e.pickup || '（无）'}\n  讲：${e.core}\n  钩：${e.hook}（${e.hookType || '其他'}）`);
  }
  if (input.decided?.length) {
    L.push('', '【前面已经定下的主意（照着来，decided 里不用重复）】');
    for (const d of input.decided) L.push(`- ${d}`);
  }
  L.push('', '【这几章的提要】（作者感言、请假条这类不是正文的章已经去掉了，章号不连续是正常的）');
  const lockedAt = new Map();
  for (const l of input.locked || []) { if (!lockedAt.has(l.after)) lockedAt.set(l.after, []); lockedAt.get(l.after).push(l); }
  const lockText = (l) => `〔编剧锁定的一集，已经占了位置，不要动它：「${l.title}」 讲：${l.core} 钩：${l.hook}〕`;
  for (const l of lockedAt.get(0) || []) L.push(lockText(l));
  for (const it of input.items) {
    L.push(`【${it.n}】第${it.no}章 ${it.title}`);
    if (it.oneLine) L.push(`  一句话：${it.oneLine}`);
    if (it.summary) L.push(`  摘要：${it.summary}`);
    if (it.highlights?.length) L.push(`  亮点：${it.highlights.join('；')}`);
    if (it.hook) L.push(`  章末悬念：${it.hook}`);
    if (it.raw) L.push(`  （这一章还没读过，下面是开头）${it.raw}`);
    for (const l of lockedAt.get(it.n) || []) L.push(lockText(l));
  }
  if (input.fix?.length) {
    L.push('', '【上一次的回答有下面这些问题，这次改正后重新完整输出】');
    for (const f of input.fix) L.push(`- ${f}`);
  }
  return L.join('\n');
}

export function validate(json) {
  if (!Array.isArray(json?.episodes)) return ['缺少 episodes 数组'];
  if (!json.episodes.length) return ['一集都没有分出来'];
  return [];
}

// ---------- 演示模式：每 2–3 章一集（给了数字就正好那么多集），锁定的集两边各自分 ----------
export function mock(input) {
  const N = input.items.length;
  const cuts = new Set((input.locked || []).map((l) => l.after).filter((k) => k > 0 && k < N));
  const runs = [];
  let run = [];
  for (const it of input.items) { run.push(it.n); if (cuts.has(it.n)) { runs.push(run); run = []; } }
  if (run.length) runs.push(run);
  const groups = [];
  const count = input.wholeOne ? 1 : typeof input.count === 'number' ? input.count : null;
  let left = count;
  runs.forEach((r, i) => {
    if (count) {
      const share = i === runs.length - 1 ? left : Math.max(1, Math.round((count * r.length) / N));
      left -= share;
      const k = Math.max(1, Math.min(share, r.length));
      for (let g = 0; g < k; g++) groups.push(r.slice(Math.floor((g * r.length) / k), Math.floor(((g + 1) * r.length) / k)));
    } else {
      let j = 0;
      while (j < r.length) {
        let size = (r[j] % 2) ? 2 : 3;
        if (r.length - j - size === 1) size++;
        groups.push(r.slice(j, j + size));
        j += size;
      }
    }
  });
  const byN = new Map(input.items.map((it) => [it.n, it]));
  const people = (input.mainPeople || []).map((p) => p.name).slice(0, 2);
  let prevHook = input.prev?.length ? input.prev[input.prev.length - 1].hook : null;
  const episodes = groups.filter((g) => g.length).map((g, i) => {
    const a = byN.get(g[0]); const b = byN.get(g[g.length - 1]);
    const firstOne = clipAt(a.oneLine || a.title, 26);
    const lastOne = clipAt(b.oneLine || b.title, 26);
    const hook = clipAt(b.hook || b.oneLine || b.title, 36);
    const pickup = i === 0 && input.firstEmpty ? '' : `${clipAt(prevHook || a.title, 18)}，${firstOne}。`;
    prevHook = hook;
    return {
      from: g[0], to: g[g.length - 1],
      title: [...a.title].slice(0, 12).join(''),
      pickup,
      core: g.length > 1 ? `${firstOne}；后来${lastOne}。` : `${firstOne}。`,
      hook,
      hookType: HOOK_TYPES[i % 6],
      people,
      places: [],
      notes: g.length > 1 ? [`把第 ${a.no}–${b.no} 章并成一集`] : [],
    };
  });
  const covered = new Set(groups.flat());
  const skipped = input.items.map((it) => it.n).filter((n) => !covered.has(n) && !input.allowTail);
  return {
    episodes,
    skipped,
    // 各窗说的话一模一样，合起来只留一句（规格 18.5 第 8 条：说总集数，不说这一窗分了几集）
    decided: [
      // 规格 19.3 第 10 条：章不够、分不出要的集数时不说「一共分成 X 集」（程序会说只分得出几集）
      count ? (episodes.length < count ? '' : `按你说的一共分成 ${input.totalCount ?? count} 集。`) : '大约每 2–3 章一集。',
      `每集按 ${input.episodeSec} 秒写，结尾都停在钩子上。`,
    ].filter((d) => chars(d).length > 0),
  };
}

export default {
  name: 'plan',
  version: 'plan-2',
  system: SYSTEM,
  build,
  schema,
  validate,
  mock,
};

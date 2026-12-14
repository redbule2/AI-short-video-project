// script/look.js · 卡片版剧本页「画成什么样」的纯逻辑（设计/03_分集剧本_卡片版.md 第 12 节）。
// 只算、不碰页面：集数条每一格的样子、时长色带、头像上的字、场景头的小图标、台词后面的小字。
// 测试：通用工具/测试/改编工作台/l1.look.test.mjs

import { beatSec, withDefaults } from '../../core/scriptfmt.js';
import { fmtDuration } from '../../core/checks.js';
import { episodeRowState } from './model.js';

// 集数条的一格：{ cls, text }。cls 是加在 .ep-cell 上的状态类，text 给鼠标提示和读屏用。
//   还没写 → ''　　AI 正在写 → is-busy　　排着队 → is-queued　　暂停着 → is-paused
//   AI 初稿 → is-w　　改到一半 → is-w is-edited　　定稿 → is-w is-final
export function stripCell(summary, act = {}) {
  const st = episodeRowState(summary, act);
  let cls = '';
  if (st.status === 'busy') cls = 'is-busy';
  else if (st.status === 'none') cls = act.paused ? 'is-paused' : act.queued ? 'is-queued' : '';
  else if (st.status === 'final') cls = 'is-w is-final';
  else if (st.status === 'edited') cls = 'is-w is-edited';
  else cls = 'is-w';
  return { cls, text: st.text };
}

// 时长色带：一条一段，段宽照秒数；整条的宽 = max(整集时长, 目标时长)。
//   segs[i] = { beatId, no, sec, pct, scene, alt, overPct }
//     pct     这一段占整条的百分比（空的一条 0 秒，不出段）
//     scene   第几场（0 起）；alt = 场号是不是单数（隔一场换一个颜色）
//     overPct 这一段里超出目标的那一截占这一段的百分比（0 = 没超，100 = 整段都超了）
//   tickPct 目标时长那道刻度在整条的什么位置（整集没到目标时是 100）
//   fillPct 所有段加起来占整条多少（没到目标时小于 100，后面是空槽）
//   over    整集有没有超过目标；warn = 超过目标的 115%（和工具条原来变色的规矩一样）
//   near    刻度太靠右（≥ 75%），刻度下面的「目标 X」放不下，改成和总时长写在一起
export function durationBar(script, settings) {
  const s = withDefaults(settings);
  const target = Number(s.episodeSec) > 0 ? Number(s.episodeSec) : 0;
  const list = [];
  let no = 0;
  let total = 0;
  (script && Array.isArray(script.scenes) ? script.scenes : []).forEach((sc, si) => {
    for (const b of (sc && sc.beats) || []) {
      no++;
      const sec = beatSec(b, s);
      list.push({ beatId: b.id, no, sec, scene: si, alt: si % 2 === 1, start: total });
      total += sec;
    }
  });
  const scale = Math.max(total, target, 1);
  const segs = list.filter((x) => x.sec > 0).map((x) => {
    const end = x.start + x.sec;
    const overSec = target ? Math.max(0, end - Math.max(x.start, target)) : 0;
    return {
      beatId: x.beatId, no: x.no, sec: x.sec, scene: x.scene, alt: x.alt,
      pct: round2((x.sec / scale) * 100),
      overPct: round2((overSec / x.sec) * 100),
    };
  });
  const tickPct = target ? round2((target / scale) * 100) : 100;
  return {
    total, target, beats: no, segs,
    tickPct,
    fillPct: round2((total / scale) * 100),
    over: !!target && total > target,
    warn: !!target && total > target * 1.15,
    near: !target || tickPct >= 75,
  };
}

function round2(n) { return Math.round(n * 100) / 100; }

// 头像上写什么：默认取名字的第一个字；这一集里有两个人第一个字一样，就都写前两个字。
// 英文名取首字母大写，撞了取前两个字母。返回 Map(名字 → 1～2 个字)。
export function avatarText(names) {
  const list = [...new Set((names || []).map((n) => String(n || '').trim()).filter(Boolean))];
  const first = (n) => { const c = [...n][0] || ''; return /[a-z]/i.test(c) ? c.toUpperCase() : c; };
  const two = (n) => { const cs = [...n]; const a = first(n); return cs.length > 1 ? a + cs[1] : a; };
  const groups = new Map();
  for (const n of list) { const k = first(n); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(n); }
  // 撞了第一个字：第一个字 + 往后第一个和同组别人在同一位上不一样的字（林见夏 / 林见秋 → 林夏 / 林秋）
  const pick = (n, group) => {
    const cs = [...n];
    for (let i = 1; i < cs.length; i++) {
      if (group.every((o) => o === n || [...o][i] !== cs[i])) return first(n) + cs[i];
    }
    return two(n);
  };
  const out = new Map();
  for (const n of list) { const g = groups.get(first(n)); out.set(n, g.length > 1 ? pick(n, g) : first(n)); }
  return out;
}

// 场景头：内 / 外 画成小图标。认不出来的（「内外」、空着、别的写法）回 null，照原样写字。
export function sceneIoIcon(io) {
  const t = String(io || '').trim();
  if (t === '内' || t === '内景') return 'indoor';
  if (t === '外' || t === '外景') return 'outdoor';
  return null;
}

// 场景头：白天 / 夜里 画成小图标。别的（黄昏、傍晚、空着…）回 null，照原样写字。
const DAY = new Set(['日', '白天', '晨', '清晨', '早晨', '早', '上午', '中午', '正午', '下午']);
const NIGHT = new Set(['夜', '夜晚', '晚', '晚上', '深夜', '半夜', '凌晨']);
export function sceneTimeIcon(time) {
  const t = String(time || '').trim();
  if (DAY.has(t)) return 'sun';
  if (NIGHT.has(t)) return 'moon';
  return null;
}

// 时长色带下面那一行小字：{ count, total, under, warn }
//   count 左边「14 条」；total 右边的总时长；刻度离右边远时 under =「目标 2 分钟」写在刻度正下方，
//   刻度太靠右（near）时 under 空着，目标并进右边：「2 分 45 秒 / 目标 2 分钟」。没有目标就只写总时长。
export function durationText(bar) {
  const b = bar || {};
  const total = fmtDuration(b.total || 0);
  const target = b.target ? '目标 ' + fmtDuration(b.target) : '';
  return {
    count: (b.beats || 0) + ' 条',
    total: b.near && target ? total + ' / ' + target : total,
    under: !b.near && target ? target : '',
    warn: !!b.warn,
  };
}

// 卡片头上的时长：不要「约」字（估的还是定的放进提示里说）
export function secText(label) {
  return String(label || '').replace(/^约\s*/, '');
}

// 点稿纸上一行的哪儿 → 这一行原文里的光标位置（从这一行开头数）。
//   raw   这一行的原文（打字框里的写法，带「△ 」「名字：」「字幕：」这些记号）
//   shown 这一行正文显示出来几个字（只算正文那一段，不算头像、图标、演法、OS 小字）
//   off   点在正文的第几个字后面
//   side  'text' 点在正文上；'before' 点在正文前面的东西上（图标、头像、演法）→ 正文开头；
//         'after' 点在正文后面（OS 小字、行尾空白）→ 这一行末尾
// 显示的正文和原文的结尾是对齐的（记号都在前面，结尾的空白不算），所以正文在原文里从「原文长 - 正文长」开始。
export function lineCaret(raw, shown, off, side = 'text') {
  const r = String(raw || '').replace(/\s+$/, '');
  const start = Math.max(0, r.length - Math.max(0, Number(shown) || 0));
  if (side === 'before') return start;
  if (side === 'after') return r.length;
  return Math.max(start, Math.min(r.length, start + Math.max(0, Number(off) || 0)));
}

// ───────── 骨架用的（集数条、浮条） ─────────

// 集数条格子上的小黑签：「第 6 集　港务站不信 · 还没写」。没起名的不写名字。
export function stripTip(no, title, stateText) {
  const t = String(title || '').trim();
  const s = String(stateText || '').trim();
  return '第 ' + no + ' 集' + (t ? '　' + t : '') + (s ? ' · ' + s : '');
}

// 集数条横着滚：让某一格落在正中间，该滚到哪儿（不出两头）
export function centerScrollLeft(cellLeft, cellWidth, viewWidth, scrollWidth) {
  const max = Math.max(0, (Number(scrollWidth) || 0) - (Number(viewWidth) || 0));
  const want = (Number(cellLeft) || 0) - ((Number(viewWidth) || 0) - (Number(cellWidth) || 0)) / 2;
  return Math.round(Math.max(0, Math.min(max, want)));
}

// 集数条两头的淡出遮边：左边还有没露出来的 → l；右边还有 → r。差一两个像素不算
export function edgeFades(scrollLeft, viewWidth, scrollWidth) {
  const left = Number(scrollLeft) || 0;
  const rest = (Number(scrollWidth) || 0) - (Number(viewWidth) || 0) - left;
  return { l: left > 2, r: rest > 2 };
}

// 浮条上「＋ 加一条」加在谁后面：正在改的那一条 → 最近碰过的那一条 → 最后一条；都没有回 null（加在最后）
// has(id) 说这一条还在不在稿子里
export function addAfterTarget(editingId, focusId, lastId, has = () => true) {
  for (const id of [editingId, focusId, lastId]) if (id && has(id)) return id;
  return null;
}

// 台词后面的小字：OS = 心里话，VO = 画外音；别的写法原样给回去，没有就是空串
export function voiceLabel(voice) {
  const v = String(voice || '').trim();
  if (!v) return '';
  if (v === 'OS') return '心里话';
  if (v === 'VO') return '画外音';
  return v;
}

// ───────── 行首的小色块、AI 正在写时一行是什么 ─────────

// 画面行开头的小标签：「【里】」「【外】」这种（一两个字，不是纯数字）。拿出来当行首的小色块，正文里不再写一遍。
// 没有就回 null；rest = 标签后面的字（紧跟的空格不要）。正文的结尾和原文还是对齐的，点字换算光标（lineCaret）不用改。
export function lineTag(text) {
  const s = String(text ?? '');
  const m = /^【([^【】\s]{1,2})】[ \t　]*/.exec(s);
  if (!m || /^\d+$/.test(m[1])) return null;
  return { tag: m[1], rest: s.slice(m[0].length) };
}

// 小色块什么颜色：里 = 紫，外 = 蓝，别的 = 灰（颜色跟着字走，哪一集都一样）
export function lineTagClass(tag) {
  return tag === '里' ? 'tag-in' : tag === '外' ? 'tag-out' : 'tag-x';
}

// AI 正在写的原稿，一行是什么（只认、不改字）：
//   { kind: 'gap' }                      空行
//   { kind: 'title', no, text }          「第 2 集｜你认识的人」
//   { kind: 'jjg', key, text }           「接：…」「讲：…」「钩：…」
//   { kind: 'scene', no, place, rest }   「场1｜内｜修理铺｜夜｜现在」→ 地点 修理铺，rest = ['内', '夜', '现在']；只写一段时那一段就是地点
//   { kind: 'beat', no, src }            「【3】〔第6章〕」「【4】〔新编〕」「【5】」
//   { kind: 'line' }                     别的（画面、台词、字幕、音效、备注）
export function streamLineKind(line) {
  const s = String(line ?? '').replace(/\s+$/, '');
  if (!s.trim()) return { kind: 'gap' };
  let m = /^第\s*(\d+)\s*集\s*[｜|]\s*(.*)$/.exec(s);
  if (m) return { kind: 'title', no: Number(m[1]), text: m[2] };
  m = /^(接|讲|钩)\s*[：:]\s*(.*)$/.exec(s);
  if (m) return { kind: 'jjg', key: m[1], text: m[2] };
  m = /^场\s*(\d+)\s*[｜|]\s*(.*)$/.exec(s);
  if (m) {
    const f = m[2].split(/\s*[｜|]\s*/).map((x) => x.trim());
    if (f.length === 1) return { kind: 'scene', no: Number(m[1]), place: f[0], rest: [] };
    const [io, place, ...more] = f;
    return { kind: 'scene', no: Number(m[1]), place: place || '', rest: [io, ...more].filter(Boolean) };
  }
  m = /^[【\[［]\s*(\d+)\s*[】\]］]\s*(?:[〔（(]\s*(.*?)\s*[〕）)])?\s*$/.exec(s);
  if (m) return { kind: 'beat', no: Number(m[1]), src: m[2] || '' };
  return { kind: 'line' };
}

// 流式那块盒子已经排好了 laid 这几整行，新来的原稿写完的整行是 lines：
// 新原稿还是以排好的那几行开头 → 回 laid.length（接着往后排）；不是（AI 从头再写、换了一版）→ 回 0（清掉从头排）
export function streamKeep(laid, lines) {
  const a = laid || [];
  const b = lines || [];
  if (b.length < a.length) return 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return 0;
  return a.length;
}

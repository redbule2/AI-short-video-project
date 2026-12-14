// source/model.js · 原著页用的纯函数（不碰 DOM）：统计、问题章的人话、筛选、地址里的章 id 和关键词。

// 有问题的章：没隐藏、带 flag 的（隐藏掉的算已经处理过了）
export function isFlagged(c) {
  return !!c && !c.hidden && Array.isArray(c.flags) && c.flags.length > 0;
}

// flag → 鼠标停上去的那句人话（几个 flag 用「；」连起来）
export function flagText(c) {
  if (!c || !Array.isArray(c.flags) || !c.flags.length) return '';
  const f = new Set(c.flags);
  const n = Math.round(c.chars || 0).toLocaleString('en-US');
  const out = [];
  if (f.has('adLike')) out.push('只有 ' + n + ' 字，像是作者的话');
  else if (f.has('short')) out.push('只有 ' + n + ' 字，比别的章短很多');
  if (f.has('long')) out.push(n + ' 字，可能两章连在一起了');
  if (f.has('dupNo')) out.push('章号重复了');
  if (f.has('gapNo')) out.push('章号跳了，中间可能少了一章');
  return out.join('；');
}

// 顶部三个数：字数、章数和卷数、平均每章字数（只算正文，隐藏的不算）
export function statsOf(chapters) {
  const vis = (chapters || []).filter((c) => !c.hidden);
  const chars = vis.reduce((n, c) => n + (c.chars || 0), 0);
  const vols = new Set(vis.map((c) => c.vol).filter(Boolean));
  return {
    chars,
    count: vis.length,
    volumes: vols.size,
    avg: vis.length ? Math.round(chars / vis.length) : 0,
    flagged: vis.filter(isFlagged).length,
    hidden: (chapters || []).length - vis.length,
  };
}

// 中文数字 → 整数（筛选框里写「第十二章」也能找）
const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNIT = { 十: 10, 百: 100, 千: 1000 };
export function cnToInt(s) {
  s = String(s || '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  if (!/^[零〇一二两三四五六七八九十百千]+$/.test(s)) return null;
  if (!/[十百千]/.test(s)) {
    let n = '';
    for (const ch of s) n += CN_DIGIT[ch];
    return Number(n);
  }
  let total = 0; let num = 0;
  for (const ch of s) {
    if (ch in CN_DIGIT) num = CN_DIGIT[ch];
    else { total += (num || 1) * CN_UNIT[ch]; num = 0; }
  }
  return total + num;
}

// 筛选词 → 判断函数。纯数字或「第 N 章」= 找第 N 章（显示的章号）；同时标题里包含这几个字的也算
export function makeMatcher(query) {
  const q = String(query || '').trim();
  if (!q) return null;
  const lower = q.toLowerCase();
  let no = null;
  const m = /^第?\s*([0-9零〇一二两三四五六七八九十百千]+)\s*[章回节]?$/.exec(q);
  if (m) no = cnToInt(m[1]);
  return (c) => {
    if (no != null && c.no === no) return true;
    const t = String(c.title || '').toLowerCase();
    if (t.includes(lower)) return true;
    const r = String(c.rawTitle || '').toLowerCase();
    return !!r && r.includes(lower);
  };
}

// 地址里的章参数：「c0003」或「c0003?q=关键词&at=120」
export function parseCidParam(raw) {
  const s = String(raw || '');
  const i = s.indexOf('?');
  const cid = (i >= 0 ? s.slice(0, i) : s).trim() || null;
  const out = { cid, q: '', at: null };
  if (i >= 0) {
    const sp = new URLSearchParams(s.slice(i + 1));
    out.q = sp.get('q') || '';
    const at = sp.get('at');
    if (at != null && /^\d+$/.test(at)) out.at = Number(at);
  }
  return out;
}

export function sourceHash(pid, cid, { q, at } = {}) {
  let hash = '#/p/' + encodeURIComponent(pid) + '/source';
  if (!cid) return hash;
  if (!q) return hash + '/' + encodeURIComponent(cid);
  const qs = '?q=' + encodeURIComponent(q) + (at != null ? '&at=' + at : '');
  // main.js 先按「/」切、再逐节解码一次。关键词里有 / ? & = + % # 这些时，整段再编码一层，免得切坏；
  // 平常的字只编码一层，地址看着干净（#/p/…/source/c0003?q=阿婆&at=240）
  if (/[/?&=+%#]/.test(q)) return hash + '/' + encodeURIComponent(cid + qs);
  return hash + '/' + encodeURIComponent(cid) + qs;
}

// 章标题的显示：「第 2 章　没有邮戳的信」；隐藏的「不算正文　请假条」
export function chapterHeading(c) {
  if (!c) return '';
  const t = c.title || c.rawTitle || '';
  if (c.hidden || c.no == null) return '不算正文　' + t;
  return '第 ' + c.no + ' 章　' + t;
}

// 原文 → 段落：[{ off, text }]，off 是这一段在原文里的起点（拆章、搜索定位用）。空行不成段。
export function paragraphsOf(text) {
  const out = [];
  const s = String(text || '');
  let start = 0;
  while (start <= s.length) {
    let end = s.indexOf('\n', start);
    if (end < 0) end = s.length;
    const line = s.slice(start, end);
    const lead = line.length - line.replace(/^[\s　]+/, '').length;
    const body = line.trim();
    if (body) out.push({ off: start + lead, text: body });
    if (end >= s.length) break;
    start = end + 1;
  }
  return out;
}

// 有任务没结束（跑着、排队、等着、正在暂停、暂停着）时不许换切法，也不许换回原来的切法（规格 18.3 第 1 条）
export const RESPLIT_BLOCK_STATES = ['running', 'queued', 'waiting', 'pausing', 'paused'];
export const RESPLIT_BLOCKED_MSG = 'AI 的任务还没结束（或者暂停着）。先在右上角把它取消，再换切法。';
export function blockingJob(jobs) {
  return (Array.isArray(jobs) ? jobs : []).find((j) => j && RESPLIT_BLOCK_STATES.includes(j.state)) || null;
}

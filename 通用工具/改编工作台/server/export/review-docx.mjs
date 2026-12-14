// 审稿 Word（好看版）：规格 9.A。另给导出页右边的预览一份排好的「块」（reviewPreviewBlocks，12-14 起不再给 HTML）：
// 字、分组、哪一行是什么都在块里，颜色由页面照皮肤配（开发规范第 5、31 条）；Word 里的颜色照下面 C 写定，不跟皮肤变。
import { doc, p, run, tab, table, cell, bookmark, linkTo, field } from './docx-write.mjs';
import { parseLines, beatSec } from '../../js/core/scriptfmt.js';
import { srcLabel, safeName, rangeTag, pickupText } from './model.mjs';

// 写完后分集大纲改过的集：信息表多一行（规格 18.4 第 2 条）
const STALE_ROW = ['提醒', '这一集写完后，分集大纲改过'];

// 颜色（原版式里 5B21B6/6D28D9 的位置都换成朱砂主色）
// faint 是最浅的小字（时长、「讲」、「— 第 N 集完 —」、页眉页脚）：纸一直是白的，原来的 9CA3AF 对比度只有 2.5，看不清，改成和 note 一样深（约 4.8）
const C = {
  main: 'B8392A', title: '111827', body: '374151', note: '6B7280', faint: '6B7280',
  line: 'E5E7EB', soft: 'F5F6F8', sub: 'B45309', sfx: '0F766E', group: 'F7E9E6',
};
const TAG_COLORS = ['64748B', C.main, '0F766E'];
const TEXT_W = 9638;

const line1 = { val: 'single', sz: 6, color: C.line };

function rangeText(a, b) {
  return a === b ? `第 ${a} 集剧本` : `第 ${a}–${b} 集剧本`;
}

// 场景标签：有 tag 用 tag 前两个字，没有就写内外
function sceneLabel(sc) {
  const t = String(sc.tag || '').trim();
  if (t) return Array.from(t).slice(0, 2).join('');
  return String(sc.io || '').trim();
}

function sceneTitle(sc, i) {
  const bits = [sc.io, sc.place, sc.time].map((x) => String(x || '').trim()).filter(Boolean);
  return `场 ${i + 1}` + (bits.length ? '　' + bits.join('·') : '');
}

// 台词的提示：（低声）；OS/VO 写成「内心」「画外」
function hintOf(ln) {
  const bits = [];
  if (ln.voice === 'OS') bits.push('内心');
  if (ln.voice === 'VO') bits.push('画外');
  if (ln.how) bits.push(ln.how);
  return bits.join('，');
}

// 一集里每种标签第几个出现 → 颜色
function tagColorMap(ep) {
  const m = new Map();
  for (const sc of ep.scenes) {
    const l = sceneLabel(sc);
    if (!m.has(l)) m.set(l, TAG_COLORS[Math.min(m.size, TAG_COLORS.length - 1)]);
  }
  return m;
}

// ---------- docx ----------
function sectionHeading(titleText, small, { pageBreakBefore } = {}) {
  return p([
    run('▍', { size: 13, bold: true, color: C.main }),
    run(titleText, { size: 13, bold: true, color: C.title }),
    small ? run('　' + small, { size: 9.5, color: C.note }) : '',
  ], { before: 320, after: 120, line: 440, keepNext: true, outline: 1, pageBreakBefore });
}

// 封面第四行：日期 · 改编自原著第几章（Word 和预览同一句）
function coverSub(m) {
  return m.chapterRange
    ? `${m.date} · 改编自原著第 ${m.chapterRange[0]}–${m.chapterRange[1]} 章`.replace(/第 (\d+)–\1 章/, '第 $1 章')
    : m.date;
}

function coverParas(m) {
  const sub = coverSub(m);
  return [
    p(run('剧本 · 待审稿', { size: 10, bold: true, color: C.main }), { after: 80, line: 320 }),
    p(run(`《${m.title}》`, { size: 22, bold: true, color: C.title }), { line: 680 }),
    p(run(rangeText(m.from, m.to), { size: 16, bold: true, color: C.title }), { after: 80, line: 520 }),
    p(run(sub, { size: 9.5, color: C.note }), { after: 200, line: 320 }),
  ];
}

function statNumbers(m) {
  const secs = m.episodes.map((e) => e.sec);
  const total = secs.reduce((a, b) => a + b, 0);
  const beats = m.episodes.reduce((a, e) => a + e.beats, 0);
  const lo = Math.min(...secs);
  const hi = Math.max(...secs);
  return [
    { n: String(m.episodes.length), label: '集' },
    { n: String(beats), label: '条' },
    { n: `约 ${Math.max(1, Math.round(total / 60))}`, label: '分钟' },
    { n: lo === hi ? String(lo) : `${lo}～${hi}`, label: '每集秒数' },
  ];
}

function statsTable(m) {
  const cells = statNumbers(m).map((s) => cell([
    p(run(s.n, { size: 20, bold: true, color: C.main }), { align: 'center', line: 560 }),
    p(run(s.label, { size: 9, color: C.note }), { align: 'center', line: 280 }),
  ], { shade: C.soft, vAlign: 'center', margins: { top: 60, bottom: 60, left: 60, right: 60 } }));
  return table({ widths: [2409, 2409, 2409, 2409], rows: [{ cells, cantSplit: true }] });
}

function decidedParas(m) {
  if (!m.decided.length) return [];
  return [
    sectionHeading('我替你定的几件事', '不合适就改'),
    ...m.decided.map((d, i) => p([
      run(String(i + 1), { size: 10.5, bold: true, color: C.main }),
      tab({ size: 10.5 }),
      run(d, { size: 10.5, color: C.body }),
    ], { indent: { left: 680, hanging: 340 }, tabs: [{ pos: 680 }], after: 60, line: 380 })),
  ];
}

function overviewTable(m) {
  const rows = [];
  const lastIdx = m.episodes.length - 1;
  m.episodes.forEach((e, i) => {
    const anchor = `ep${e.no}`;
    const isLast = i === lastIdx;
    const lineP = { line: 340 };
    const kinds = [
      { k: '接', kc: C.main, text: pickupText(e), style: { size: 10.5, color: C.main } },
      { k: '讲', kc: C.faint, text: e.core || '—', style: { size: 10.5, color: C.body } },
      { k: '钩', kc: C.main, text: e.hook || '—', style: { size: 10.5, color: C.main, bold: true } },
    ];
    kinds.forEach((r, j) => {
      const top = j === 0 ? { top: line1 } : {};
      const bottom = isLast && j === 2 ? { bottom: line1 } : {};
      const borders = { ...top, ...bottom };
      const first = j === 0
        ? cell([
          p(linkTo(anchor, run(`${e.no}　${e.title || '（没起名）'}`, { size: 10.5, bold: true, color: C.main })), lineP),
          p(run(`${e.sec} 秒`, { size: 8.5, color: C.faint }), lineP),
        ], { vMerge: 'restart', borders })
        : cell([p([], lineP)], { vMerge: 'continue', borders });
      rows.push({ cantSplit: true, cells: [
        first,
        cell([p(run(r.k, { size: 10, bold: true, color: r.kc }), { ...lineP, align: 'center' })], { borders }),
        cell([p(run(r.text, r.style), lineP)], { borders }),
      ] });
    });
  });
  return table({
    widths: [1361, 567, 7710], indent: 113,
    margins: { top: 28, bottom: 28, left: 113, right: 113 },
    rows,
  });
}

function infoTable(e, m) {
  const label = (t) => p(run(t, { size: 9.5, bold: true, color: C.note }), { line: 340 });
  const val = (t, opt = {}) => p(run(t || '—', { size: 10.5, color: C.body, ...opt }), { line: 340 });
  const rows = [
    ['讲什么', val(e.core)],
    ['接钩子', val(pickupText(e))],
    ['留钩子', val(e.hook, { color: C.main, bold: true })],
    ['多长', val(`约 ${e.sec} 秒，${e.beats} 条`)],
    ['出场', val(e.people.join('、'))],
    ...(e.stale ? [[STALE_ROW[0], val(STALE_ROW[1], { color: C.sub })]] : []),
  ].map(([k, v]) => ({ cantSplit: true, cells: [cell([label(k)], { shade: C.soft }), cell([v], { shade: C.soft })] }));
  return table({ widths: [1077, 8561], indent: 142, margins: { top: 34, bottom: 34, left: 142, right: 142 }, rows });
}

// 一条的正文 → 段落
function beatParas(beat, e, m) {
  const out = [];
  const pp = { after: 40, line: 380 };
  const firstSpeaker = e.speakers[0];
  for (const ln of parseLines(beat.text)) {
    if (ln.type === 'note') continue;
    if (ln.type === 'action') out.push(p(run(ln.text, { size: 10.5, color: C.body }), pp));
    else if (ln.type === 'subtitle') out.push(p(run('字幕：' + ln.text, { size: 10, bold: true, color: C.sub }), pp));
    else if (ln.type === 'sfx') out.push(p(run('音效：' + ln.text, { size: 10, color: C.sfx }), pp));
    else if (ln.type === 'vo') out.push(p(run('旁白：' + ln.text, { size: 10.5, color: C.note }), pp));
    else if (ln.type === 'dialog') {
      const hint = hintOf(ln);
      out.push(p([
        run(ln.who, { size: 11, bold: true, color: ln.who === firstSpeaker ? C.main : C.title }),
        hint ? run(`（${hint}）`, { size: 10, color: C.note }) : '',
        run('：' + ln.text, { size: 11, color: C.title }),
      ], pp));
    }
  }
  if (m.withSrc) {
    const s = srcLabel(beat, m.chapterNo);
    if (s) out.push(p(run(s, { size: 8, color: C.faint }), pp));
  }
  if (!out.length) out.push(p([], pp));
  return out;
}

function bodyTable(e, m) {
  const colors = tagColorMap(e);
  const total = e.scenes.reduce((a, sc) => a + (sc.beats || []).length, 0);
  const rows = [];
  let n = 0;
  e.scenes.forEach((sc, si) => {
    rows.push({ cantSplit: true, cells: [cell([
      p(run(sceneTitle(sc, si), { size: 10.5, bold: true, color: C.main }), { line: 380, keepNext: true }),
    ], { gridSpan: 3, shade: C.group, borders: { top: line1 } })] });
    for (const b of sc.beats || []) {
      n++;
      const no = [p(run(String(n), { size: 14, bold: true, color: C.title }), { align: 'center', line: 400 })];
      if (m.withSec) no.push(p(run(`约${beatSec(b, m.settings)}秒`, { size: 8, color: C.faint }), { align: 'center', line: 220 }));
      if (n === 1) no.push(p(run('接钩子', { size: 8, color: C.main }), { align: 'center', line: 220 }));
      if (n === total) no.push(p(run('留钩子', { size: 8, bold: true, color: C.main }), { align: 'center', line: 220 }));
      const lab = sceneLabel(sc);
      rows.push({ cantSplit: true, cells: [
        cell(no, { borders: { top: line1 } }),
        cell([p(run(lab, { size: 10.5, bold: true, color: 'FFFFFF' }), { align: 'center', line: 380 })],
          { shade: colors.get(lab) || TAG_COLORS[0], vAlign: 'center', borders: { top: line1 } }),
        cell(beatParas(b, e, m), { borders: { top: line1 } }),
      ] });
    }
  });
  if (!rows.length) return null;
  // 表的最后一行画下边线
  const last = rows[rows.length - 1];
  for (const c of last.cells) c.opts.borders = { ...(c.opts.borders || {}), bottom: line1 };
  return table({ widths: [850, 454, 8334], margins: { top: 45, bottom: 45, left: 113, right: 113 }, rows });
}

function headerParas(m, e) {
  const left = run(`${m.title} · 剧本（待审）`, { size: 8.5, color: C.faint });
  const border = { bottom: { val: 'single', sz: 4, color: C.line, space: 4 } };
  if (!e) return [p(left, { border, line: 260 })];
  return [p([
    left, tab({ size: 8.5 }),
    run(`第 ${e.no} 集　${e.title}`, { size: 8.5, bold: true, color: C.note }),
  ], { border, tabs: [{ val: 'right', pos: TEXT_W }], line: 260 })];
}

function footerParas() {
  const o = { size: 8.5, color: C.faint };
  return [p([run('第 ', o), field('PAGE', o), run(' 页 / 共 ', o), field('NUMPAGES', o), run(' 页', o)], { align: 'center', line: 260 })];
}

// m = buildModel(...) 的结果 → { buffer, name, documentXml }（异步：打包交给 公用/核心.js）
export async function buildReviewDocx(m) {
  if (!m.episodes.length) throw new Error('没有要导出的集');
  const footer = footerParas();
  const first = [
    ...coverParas(m),
    statsTable(m),
    ...decidedParas(m),
    sectionHeading('总览', '每集的接、讲、钩；点集名跳到那一集', { pageBreakBefore: true }),
    overviewTable(m),
  ];
  const sections = [{ header: headerParas(m, null), footer, children: first }];
  for (const e of m.episodes) {
    const kids = [
      p(bookmark(`ep${e.no}`, [
        run(`第 ${e.no} 集`, { size: 22, bold: true, color: C.main }),
        run(`　${e.title}`, { size: 22, bold: true, color: C.title }),
      ]), { line: 680, after: 120, outline: 0, keepNext: true }),
      infoTable(e, m),
      p([], { line: 160, markSize: 4 }),
    ];
    const body = bodyTable(e, m);
    if (body) kids.push(body);
    else kids.push(p(run('（这一集还没有内容）', { size: 10.5, color: C.faint }), { line: 380 }));
    kids.push(p(run(`— 第 ${e.no} 集完 —`, { size: 9.5, color: C.faint }), { align: 'center', before: 200, line: 320 }));
    sections.push({ header: headerParas(m, e), footer, children: kids });
  }
  const d = doc({ sections, title: `${m.title} · ${rangeText(m.from, m.to)}` });
  return {
    buffer: await d.toBuffer(),
    documentXml: d.documentXml,
    name: `${safeName(m.title)}_${rangeTag(m.from, m.to)}_审稿.docx`,
  };
}

// ---------- 导出页的预览：排好的块（只排前 max 集 + 总览） ----------
// 12-14 起不给 HTML（开发规范第 5 条）：页面（js/views/export.js previewNodes）照块画，颜色照皮肤配（第 31 条）。字都在块里，页面不另编字。
// 块（t 说是哪一种；tone 说要强调成什么样，页面照它配色）：
//   { t: 'cover', kicker, title, range, sub }                     封面四行
//   { t: 'stats', items: [{ n, label }] }                         集、条、分钟、每集秒数
//   { t: 'heading', text, small }                                 小节标题，后面跟一句灰的小字
//   { t: 'list', items: [字] }                                    我替你定的几件事
//   { t: 'overview', rows: [{ name, sec, pickup, core, hook }] }  总览：每集的接、讲、钩
//   { t: 'episode', no, title }                                   第 N 集　集名
//   { t: 'info', rows: [{ k, v, tone? }] }                        这一集的信息表；tone：'hook' 留钩子（朱砂加粗）、'warn' 写完后大纲改过
//   { t: 'beats', scenes: [{ title, rows: [{ n, sec?, marks: [{ text, strong? }], tag, tone, lines, src? }] }] }
//       tag 是场景标签，tone 是它的颜色排第几（0–2，和 Word 里一样按出场先后）；
//       lines：{ kind: 'action' | 'sub' | 'sfx' | 'vo', text } 或 { kind: 'line', who, hint, say, lead }（lead：这一集头一个说话的人）
//   { t: 'none', text }                                           这一集还没有内容
//   { t: 'end', text }                                            — 第 N 集完 —
//   { t: 'more', text }                                           预览只排了前几集
function previewLines(b, e) {
  const out = [];
  for (const ln of parseLines(b.text)) {
    if (ln.type === 'note') continue;
    if (ln.type === 'action') out.push({ kind: 'action', text: ln.text });
    else if (ln.type === 'subtitle') out.push({ kind: 'sub', text: '字幕：' + ln.text });
    else if (ln.type === 'sfx') out.push({ kind: 'sfx', text: '音效：' + ln.text });
    else if (ln.type === 'vo') out.push({ kind: 'vo', text: '旁白：' + ln.text });
    else if (ln.type === 'dialog') {
      const hint = hintOf(ln);
      out.push({ kind: 'line', who: ln.who, hint: hint ? `（${hint}）` : '', say: '：' + ln.text, lead: ln.who === e.speakers[0] });
    }
  }
  return out;
}

function previewBeats(e, m) {
  const tones = tagColorMap(e);
  const order = [...tones.keys()];
  const total = e.scenes.reduce((a, sc) => a + (sc.beats || []).length, 0);
  let n = 0;
  const scenes = e.scenes.map((sc, si) => ({
    title: sceneTitle(sc, si),
    rows: (sc.beats || []).map((b) => {
      n++;
      const marks = [];
      if (n === 1) marks.push({ text: '接钩子' });
      if (n === total) marks.push({ text: '留钩子', strong: true });
      const tag = sceneLabel(sc);
      // 第四种往后的标签和 Word 里一样用第三种颜色（tagColorMap）
      const row = { n, marks, tag, tone: Math.min(Math.max(0, order.indexOf(tag)), TAG_COLORS.length - 1), lines: previewLines(b, e) };
      if (m.withSec) row.sec = `约${beatSec(b, m.settings)}秒`;
      if (m.withSrc) { const s = srcLabel(b, m.chapterNo); if (s) row.src = s; }
      return row;
    }),
  }));
  return { n, scenes };
}

export function reviewPreviewBlocks(m, { max = 2 } = {}) {
  const out = [];
  out.push({ t: 'cover', kicker: '剧本 · 待审稿', title: `《${m.title}》`, range: rangeText(m.from, m.to), sub: coverSub(m) });
  out.push({ t: 'stats', items: statNumbers(m) });
  if (m.decided.length) {
    out.push({ t: 'heading', text: '我替你定的几件事', small: '不合适就改' });
    out.push({ t: 'list', items: [...m.decided] });
  }
  out.push({ t: 'heading', text: '总览', small: '每集的接、讲、钩' });
  out.push({ t: 'overview', rows: m.episodes.map((e) => ({
    name: `${e.no}　${e.title || '（没起名）'}`, sec: `${e.sec} 秒`, pickup: pickupText(e), core: e.core || '—', hook: e.hook || '—',
  })) });
  for (const e of m.episodes.slice(0, max)) {
    out.push({ t: 'episode', no: `第 ${e.no} 集`, title: e.title || '' });
    const rows = [
      { k: '讲什么', v: e.core || '—' },
      { k: '接钩子', v: pickupText(e) || '—' },
      { k: '留钩子', v: e.hook || '—', tone: 'hook' },
      { k: '多长', v: `约 ${e.sec} 秒，${e.beats} 条` },
      { k: '出场', v: e.people.join('、') || '—' },
    ];
    if (e.stale) rows.push({ k: STALE_ROW[0], v: STALE_ROW[1], tone: 'warn' });
    out.push({ t: 'info', rows });
    const body = previewBeats(e, m);
    if (body.n || e.scenes.length) out.push({ t: 'beats', scenes: body.scenes });
    else out.push({ t: 'none', text: '（这一集还没有内容）' });
    out.push({ t: 'end', text: `— 第 ${e.no} 集完 —` });
  }
  if (m.episodes.length > max) {
    out.push({ t: 'more', text: `预览只排了前 ${max} 集，导出的文件里是全部 ${m.episodes.length} 集。` });
  }
  return out;
}

/* 提示词导出 PDF（2026-12-07 他要：写稿页能把提示词导出成 PDF，阅读体验参考他给的手册 包子铺抢包_定稿提示词与资产.pdf，「可以适当优化」）。
 * 排成一份 A4 手册：头上一块深色封面（片名、几个镜头、多长、挂了几样素材，下面是生成目标），
 * 再照稿子的先后一区一区排：参考素材（图摆在说它的那一句上面，人物、道具的图两张一排）、基础设定、主体与关系、
 * 事件脚本（一镜一张卡）、保持一致；最后附原文（去掉难点记号〖〗，出片时交给即梦的就是这些字）。
 * 排法照写稿页定下的（写稿好读.css）：栏名在上、正文在下，标题粗宋体、正文微软雅黑，台词黄底、音效蓝灰字。字一个不改，只上色、摆牌子。
 * 这里排的是一整份文档、不是页面上的界面，所以拼字串（Node 里也能跑）：测试 通用工具/测试/提示词手册_测试.cjs。
 * 打成 PDF 交给本机服务（annotate-live/pdf.js，POST /api/pdf）：它在看不见的 Edge（开不起来换 Chrome）里打印，存进「下载\提示词PDF」再打开。
 * 样子在 公用/提示词手册.css；服务先打开的底页是 公用/提示词手册.html（和服务同一个地址，样式、随软件带的宋体才取得到）。
 * 页面：项目管理_写稿试用.html 顶上「导出 PDF」，调 PromptBook.wire(按钮, () => 这一页的几样)。
 */
(function (root, factory) {
  'use strict';
  const node = typeof module === 'object' && module.exports;
  const api = node ? factory(require('./核心.js'), require('./写稿状态.js'), require('./难点标红.js')) : factory(root.Core, root.PromptDraft, root.HardMark);
  if (node) module.exports = api;
  else root.PromptBook = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Core, PD, Hard) {
  'use strict';
  const BOM = String.fromCharCode(0xfeff);
  const NBSP = '&nbsp;';   // 编号牌和标题之间：排版上就是那道空，PDF 左边的目录里才不连成「01参考素材」（牌子和标题是两样，中间的普通空格会被吃掉）
  const R = '@(?:图片|视频|音频)\\s*[0-9]+';
  const RE_REF = new RegExp(R, 'g');
  const MARK = new RegExp('\\{[^{}]*\\}|<[^<>]*>|' + R, 'g');   // 台词、音效、素材编号：和写稿页上色同一套（项目管理_写稿试用.html 的 m-say、m-sfx）
  const LIST = '(?:' + R + '(?:\\s*(?:[、，,和及与至到]|以及)\\s*)?)+';
  const OWN_HEAD = new RegExp('^(' + R + ')\\s*(?:用于|作为|定义|是|为|对应|参考|[：:])');   // 「@图片1用于……」「@图片11作为首帧」
  const OWN_MAP = new RegExp('^[^@，。；：,;:]{1,24}?(?:对应|参考)\\s*(' + LIST + ')');      // 「宋远桥对应@图片1」「武当山脚集市参考@图片12」
  const OWN_SAME = new RegExp('^(' + LIST + ')共同定义');                                     // 「@图片8、@图片1共同定义我军士兵」
  const TITLE = {
    pe: { event: '生成目标', refs: '参考素材', basic: '基础设定', seg: '主体与关系', shots: '事件脚本', keep: '保持一致' },
    merged: { event: '本段事件', refs: '素材', basic: '基础设定', seg: '本段', shots: '分镜', keep: '保持一致' },
  };
  const KIND = { 图片: '张图', 视频: '段视频', 音频: '段音频' };

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const cssStr = s => '"' + String(s).replace(/[\\"]/g, '\\$&').replace(/</g, '\\3c ').replace(/[\r\n]+/g, ' ') + '"';   // 页脚那句：CSS 字串，摆在 <style> 里，尖括号也转掉
  const norm = r => r.replace(/\s+/g, '');
  const refsIn = t => (String(t).match(RE_REF) || []).map(norm);
  const plainText = t => Hard.strip(String(t == null ? '' : t).replace(BOM, '')).replace(/\r\n?/g, '\n');
  const refRank = r => { const m = /^@(图片|视频|音频)([0-9]+)$/.exec(r); return m ? ['图片', '视频', '音频'].indexOf(m[1]) * 1e4 + Number(m[2]) : 1e9; };
  const byRef = (a, b) => refRank(a) - refRank(b);

  /* 一段字 → HTML：台词黄底、音效蓝灰、@图片N 做成牌子；难点的〖〗去掉（出片也去掉），字照留 */
  function inline(text) {
    const t = Hard.strip(text);
    let out = '', at = 0;
    for (const m of t.matchAll(MARK)) {
      const s = m[0];
      out += esc(t.slice(at, m.index)) + '<span class="' + (s[0] === '{' ? 'say' : s[0] === '<' ? 'sfx' : 'ref') + '">' + esc(s) + '</span>';
      at = m.index + s.length;
    }
    return out + esc(t.slice(at));
  }
  /* 一行：「栏名：正文」的栏名摆上面、正文摆下面（他定的：不左右排）；别的就是一段 */
  function field(line, cls) {
    const f = Core.splitLabel(Hard.strip(line));
    if (!f || !f.value.trim()) return '<p' + (cls ? ' class="' + cls + '"' : '') + '>' + inline(line) + '</p>';
    return '<div class="fld' + (cls ? ' ' + cls : '') + '"><div class="lab">' + esc(f.label) + '</div><p>' + inline(f.value.trim()) + '</p></div>';
  }
  const fieldBlock = (label, text, cls) => '<div class="fld' + (cls ? ' ' + cls : '') + '"><div class="lab">' + esc(label) + '</div>'
    + String(text).split('\n').map(l => l.trim()).filter(Boolean).map(l => '<p>' + inline(l) + '</p>').join('') + '</div>';

  /* ---------- 素材：哪一句摆哪几张图 ----------
     先认「说它是什么」的那一句（@图片N用于／作为／定义……、X对应／参考@图片N、……共同定义），没有就第一次提到它的那一句；一张只摆一回。
     素材里一句都没提到、却挂着的，排在这一区最后。 */
  function owns(line) {
    const t = Hard.strip(line).trim();
    let m;
    if ((m = OWN_SAME.exec(t)) || (m = OWN_HEAD.exec(t)) || (m = OWN_MAP.exec(t))) return refsIn(m[1]);
    return [];
  }
  function assign(lines, known) {
    const owner = new Map();
    lines.forEach((l, i) => { for (const r of owns(l)) if (known.has(r) && !owner.has(r)) owner.set(r, i); });
    lines.forEach((l, i) => { for (const r of refsIn(Hard.strip(l))) if (known.has(r) && !owner.has(r)) owner.set(r, i); });
    const per = lines.map(() => []);
    for (const [r, i] of owner) per[i].push(r);
    per.forEach(list => list.sort(byRef));
    return { per, rest: [...known.keys()].filter(r => !owner.has(r)).sort(byRef) };
  }
  const half = a => a && a.type === '图片' && /(^|\/)人物和道具\//.test(a.path || '');   // 人物、道具的图两张一排；场景、关键帧、视频整行
  function card(list, refs, caption) {
    const items = list.map(r => ({ r, a: refs.get(r) }));
    const pics = items.filter(x => x.a.src);
    const narrow = items.length === 1 && half(items[0].a);
    const head = items.map(x => '<span class="ref">' + esc(x.r) + '</span><b>' + esc(x.a.name || '') + '</b>').join('<i class="sep"></i>')
      + (items.length === 1 && items[0].a.path ? '<small>' + esc(items[0].a.path) + '</small>' : '');
    const body = pics.length ? '<div class="pics n' + pics.length + '">' + pics.map(x => '<img src="' + esc(x.a.src) + '" alt="' + esc(x.r) + '">').join('') + '</div>'
      : '<div class="nopic">' + items.map(x => esc(x.a.type === '音频' ? '音频，PDF 里放不了声音' : x.a.type === '视频' ? '视频，没取到画面' : '图没读出来')).filter((v, i, s) => s.indexOf(v) === i).join('；') + '</div>';
    return { narrow, html: '<figure class="card' + (narrow ? ' half' : '') + '"><div class="card-h">' + head + '</div>' + body + (caption ? '<figcaption>' + caption + '</figcaption>' : '') + '</figure>' };
  }
  /* 卡片排起来：挨着的两张窄卡并成一排 */
  function flow(blocks) {
    let out = '', row = [];
    const flush = () => { if (row.length) out += '<div class="grid">' + row.join('') + '</div>'; row = []; };
    for (const b of blocks) { if (b.narrow) row.push(b.html); else { flush(); out += b.html; } }
    flush();
    return out;
  }
  function refsSection(lines, refs) {
    const { per, rest } = assign(lines, refs);
    const blocks = [];
    lines.forEach((line, i) => {
      const t = line.replace(/\s+/g, '');
      if (/^【[^】]*】$/.test(t)) { if (!(i === 0 && t === '【参考素材职责】')) blocks.push({ html: '<h3 class="grp">' + esc(t.slice(1, -1)) + '</h3>' }); return; }
      blocks.push(per[i].length ? card(per[i], refs, inline(line)) : { html: '<p class="aside">' + inline(line) + '</p>' });
    });
    if (rest.length) {
      blocks.push({ html: '<h3 class="grp">其他挂上的素材</h3>' });
      for (const r of rest) blocks.push(card([r], refs, ''));
    }
    return flow(blocks);
  }

  /* ---------- 镜头卡 ---------- */
  function shotCard(s, info, pe) {
    const z = pe ? PD.Zoned.of(s.lines) : null;
    const title = pe ? info.title : s.title;
    let h = '<section class="shot"><h3 class="shot-h"><span class="no">镜头 ' + esc(s.no) + '</span>' + (title ? '<span class="tt">' + NBSP + esc(title) + '</span>' : '')
      + (info.sec && !(z && z.lead) ? '<span class="sec">约 ' + info.sec + ' 秒</span>' : '') + '</h3>';
    if (info.purpose) h += '<p class="why">' + esc(info.purpose) + '</p>';
    if (z) {
      if (z.lead) h += '<p class="lead">' + inline(z.lead) + '</p>';
      const put = (box, keys) => keys.filter(k => String((box || {})[k] || '').trim()).map(k => fieldBlock(k, box[k], /^(音效|环境音)$/.test(k) ? 'snd' : '')).join('');
      if (z.flat) h += put(z.head, PD.Zoned.FLAT);
      else {
        h += put(z.head, PD.Zoned.HEAD);
        (z.subs || []).forEach((sub, i) => { h += '<div class="sub"><div class="sub-h">' + esc(sub.name || PD.Zoned.subName(i)) + '</div>' + put(sub.f, PD.Zoned.SUB) + '</div>'; });
        h += put(z.tail, PD.Zoned.TAIL);
      }
    } else h += s.lines.map(l => field(l)).join('');
    return h + '</section>';
  }

  /* ---------- 整份稿 → 几区 ----------
     认得出的（照 sd2.5PE 写的、标准旧稿）照 写稿状态.js 读成几区，再照文件里的先后排；认不出的老稿照【…】分区、「镜头N：」分镜头，字照排 */
  function linesOf(part) {
    const ls = part.tokens.map(t => t.text.trim());
    if (part.header) { const f = Core.splitLabel(ls[0]); ls[0] = f ? f.value.trim() : ''; }   // 段名那一行：【生成目标】不要；「本段事件：……」留后半句
    return ls.filter(Boolean);
  }
  function structured(text) {
    const doc = PD.parse(text);
    const keys = doc._source.parts.map(p => p.key);
    if (doc.fmt !== 'pe' && keys.join(',') !== 'pre,event,refs,basic,seg,shots,keep') return null;
    const names = TITLE[doc.fmt === 'pe' ? 'pe' : 'merged'];
    const parts = doc._source.parts.map(p => ({ key: p.key, lines: linesOf(p) }));
    return { doc, names, parts };
  }
  function loose(text) {
    const secs = [];
    let cur = { title: '', lines: [], shots: [] }, shot = null;
    secs.push(cur);
    for (const raw of text.split('\n')) {
      const t = raw.trim();
      if (!t) continue;
      const head = /^【([^】]+)】$/.exec(t.replace(/\s+/g, ''));
      if (head) { cur = { title: head[1], lines: [], shots: [] }; secs.push(cur); shot = null; continue; }
      const m = /^镜头\s*([0-9０-９]+)\s*[｜|：:]?\s*(.*)$/.exec(t);
      if (m) { shot = { no: m[1], title: '', lines: m[2] ? [m[2]] : [] }; cur.shots.push(shot); continue; }
      if (shot) shot.lines.push(t); else cur.lines.push(t);
    }
    return secs.filter(s => s.lines.length || s.shots.length);
  }

  /* 要排的东西 → 整份 HTML。
     input：{ text 稿子全文, project 项目, seg 第N段, label 这一条的叫法（镜头6-8）, refs [{ ref, type, name, path, src(图的 data: 地址) }],
              shots { 镜头号: { title, purpose, sec } }, secs 这一条约几秒（镜头表估的）, date 导出那天, model 模型名 } */
  function html(input) {
    const text = plainText(input.text);
    const refs = new Map((input.refs || []).filter(r => r && r.ref).map(r => [norm(r.ref), r]));
    const info = no => (input.shots || {})[String(Number(no))] || (input.shots || {})[String(no)] || {};
    const name = '《' + (input.project || '') + '》' + (input.seg || '') + (input.label ? ' · ' + input.label : '');
    const used = [...new Set(refsIn(text))].filter(r => refs.has(r));
    const st = structured(text);
    const shotCount = st ? st.doc.shots.length : loose(text).reduce((n, s) => n + s.shots.length, 0);
    const kinds = Object.keys(KIND).map(k => [k, used.filter(r => refs.get(r).type === k).length]).filter(([, n]) => n).map(([k, n]) => n + ' ' + KIND[k]);
    const chips = [shotCount ? shotCount + ' 个镜头' : '', input.secs ? '约 ' + input.secs + ' 秒' : '', kinds.length ? '参考素材 ' + kinds.join(' · ') : '', input.date ? input.date + ' 导出' : ''].filter(Boolean);
    const useRefs = new Map(used.map(r => [r, refs.get(r)]));
    let goal = '', body = '', no = 0;
    const sec = (title, inner, cls) => { if (!inner) return; no++; const n = String(no).padStart(2, '0'); body += '<section class="part' + (cls ? ' ' + cls : '') + '"><h2><span class="no">' + n + '</span>' + NBSP + esc(title) + '</h2>' + inner + '</section>'; };
    if (st) {
      const { doc, names, parts } = st, pe = doc.fmt === 'pe';
      for (const p of parts) {
        if (p.key === 'pre') { if (p.lines.length) body += '<section class="part">' + p.lines.map(l => field(l)).join('') + '</section>'; }
        else if (p.key === 'event') goal = p.lines.length ? '<div class="goal"><div class="lab">' + esc(names.event) + '</div>' + p.lines.map(l => '<p>' + inline(l) + '</p>').join('') + '</div>' : '';
        else if (p.key === 'refs') sec(names.refs, refsSection(p.lines, useRefs));
        else if (p.key === 'basic' || p.key === 'seg') sec(names[p.key], p.lines.map(l => field(l)).join(''));
        else if (p.key === 'shots') sec(names.shots, doc.shotsPre.map(l => field(l)).join('') + doc.shots.map(s => shotCard(s, info(s.no), pe)).join(''), 'shots');
        else if (p.key === 'look') body += '<div class="note">' + p.lines.map(l => (/^声音包括/.test(l) ? '<div class="lab">全片声音</div>' : '') + '<p>' + inline(l) + '</p>').join('') + '</div>';
        else if (p.key === 'keep') sec(names.keep, p.lines.length ? '<div class="keep">' + p.lines.map(l => '<p>' + inline(l) + '</p>').join('') + '</div>' : '');
      }
    } else {
      for (const s of loose(text)) sec(s.title || '提示词', s.lines.map(l => field(l)).join('') + s.shots.map(x => shotCard(x, info(x.no), false)).join(''), s.shots.length ? 'shots' : '');
    }
    const raw = '<section class="part raw"><h2><span class="no">附</span>' + NBSP + '提示词原文</h2><p class="hint">'
      + (Hard.has(input.text) ? '去掉了难点记号〖〗，' : '') + '出片时交给即梦的就是这些字。</p><pre>' + esc(text.trim()) + '</pre></section>';
    const cover = '<header class="cover"><div class="eyebrow">' + esc((input.model || 'Seedance 2.5').toUpperCase()) + ' · 视频提示词</div><h1>' + esc(name) + '</h1>'
      + (chips.length ? '<div class="chips">' + chips.map(c => '<span>' + esc(c) + '</span>').join('') + '</div>' : '') + goal + '</header>';
    return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + esc(name + ' · 视频提示词') + '</title>'
      + '<link rel="stylesheet" href="/通用工具/公用/皮肤.css"><link rel="stylesheet" href="/通用工具/公用/提示词手册.css">'
      + '<style>@page { @bottom-left { content: ' + cssStr(name + ' · 视频提示词') + '; } }</style></head><body>' + cover + body + raw + '</body></html>';
  }

  /* ---------- 页面上：点「导出 PDF」 ----------
     get() 给这一页的几样：{ text, project, seg, stem, refs: [{ ref, type, name, path, parts }], shots, flow（这一场的镜头表）, pic(素材) → 图的地址 } */
  const dataUrl = async u => { const b = await (await fetch(u)).blob(); return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(b); }); };
  const today = () => { const d = new Date(), two = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()); };
  /* 镜头表估的秒数：这一条拍的那几镜都估了才写；镜头表的镜数和稿子里的一样多，才一镜一镜对上（6-8 写成五镜的，对不上就只写总数） */
  function secsOf(ctx, count) {
    const W = typeof window !== 'undefined' && window.WriteShots;
    if (!W || !Array.isArray(ctx.flow) || !ctx.flow.length) return { total: 0, per: [] };
    const mine = W.view(ctx.flow, ctx.stem + '.txt', Core.vpCode(ctx.stem + '.txt')).rows.filter(r => r.me);
    if (!mine.length || mine.some(r => !r.sec)) return { total: 0, per: [] };
    return { total: mine.reduce((n, r) => n + r.sec, 0), per: mine.length === count ? mine.map(r => r.sec) : [] };
  }
  async function build(ctx) {
    const text = String(ctx.text || ''), used = new Set(refsIn(plainText(text)));
    const refs = await Promise.all((ctx.refs || []).filter(r => used.has(norm(r.ref))).map(async r => {   // 一起要：缩图那边一次做两张（公用/界面.js thumbOf），一张一张等要慢一倍
      let src = '';
      try { const u = await ctx.pic(r); if (u) src = await dataUrl(u); } catch (e) { /* 图读不出来：照样排，卡上写一句 */ }
      return { ref: r.ref, type: r.type, name: r.name, path: r.path, src };
    }));
    const doc = PD.parse(plainText(text)), s = secsOf(ctx, doc.shots.length), shots = {};
    doc.shots.forEach((x, i) => {
      const m = (ctx.shots || []).find(y => String(Number(y.no)) === String(Number(x.no))) || {};
      shots[String(Number(x.no))] = { title: m.title || '', purpose: m.purpose || '', sec: s.per[i] || 0 };
    });
    return html({ text, project: ctx.project, seg: ctx.seg, label: Core.vpLabel(ctx.stem + '.txt'), refs, shots, secs: s.total, date: today() });
  }
  async function exportPdf(ctx) {
    const doc = await build(ctx);
    const r = await fetch('/api/pdf', { method: 'POST', headers: { 'X-Antou': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ html: doc, name: [ctx.project, ctx.seg, ctx.stem].filter(Boolean).join('_'), open: true }) });
    if (r.status === 404) throw new Error('本机服务是老版本，没有导出 PDF：关掉软件再开一次就有了');
    if (!r.ok) throw new Error((await r.text()) || '本机服务出错 ' + r.status);
    return r.json();
  }
  function wire(btn, get) {
    if (!btn) return;
    btn.onclick = async () => {
      if (btn.disabled) return;
      const label = btn.textContent, UI = window.UI;
      btn.disabled = true;
      btn.replaceChildren(window.Wait ? window.Wait.el('正在导出') : '正在导出…');
      try { const r = await exportPdf(await get()); UI.toast('PDF 导出好了，已经打开：下载\\提示词PDF\\' + r.file); }
      catch (e) { UI.toast('PDF 没导出来：' + e.message, 'err'); }
      finally { btn.disabled = false; btn.textContent = label; }
    };
  }

  return Object.freeze({ html, inline, owns, assign, build, wire });
});

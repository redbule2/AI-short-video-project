// parts/source-drawer.js · 原著抽屉（规格 12.1）：哪一页点「出处」都是这一个。
// openSourceDrawer(ctx, { chapterId, quote?, title? }) → { close }
//   右侧抽屉：章标题 + 原文（.reader 的排版）。给了 quote：先逐字找，找不到按「去掉空白标点」找，再找不到就不标；
//   找到的那段包 .hl 并滚到眼前。底下一个链接「到原著页看这一章」。
//   抽屉开着时再调一次 = 换内容（同一个抽屉，不叠两层）。

import { h, iconNode } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { drawer } from '../../core/ui.js';

const FIRST_BATCH = 120;      // 先画这么多段，剩下的分批补上（长章也能立刻出来）
const BATCH = 300;

let cur = null;               // { d, seq }

// ───────── 找引文（纯函数，导出给测试和别的页用） ─────────
const SKIP = /[\s　\p{P}\p{S}]/u;

// 在 text 里找 quote → { start, end } | null。先逐字；再去掉空白和标点后找，再映射回原文位置。
export function findQuote(text, quote) {
  if (!text || !quote) return null;
  const q = String(quote).trim();
  if (!q) return null;
  const i = text.indexOf(q);
  if (i >= 0) return { start: i, end: i + q.length };
  const map = [];
  let norm = '';
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (SKIP.test(c)) continue;
    norm += c;
    map.push(k);
  }
  let nq = '';
  for (const c of q) if (!SKIP.test(c)) nq += c;
  if (nq.length < 2) return null;
  const j = norm.indexOf(nq);
  if (j < 0) return null;
  return { start: map[j], end: map[j + nq.length - 1] + 1 };
}

// 原文切成段：[{ text, start }]（start = 在整章里的位置），去掉段首缩进
export function splitParas(text) {
  const out = [];
  const re = /[^\n]+/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const raw = m[0];
    const lead = raw.match(/^[\s　]*/)[0].length;
    const body = raw.slice(lead).replace(/\s+$/, '');
    if (body) out.push({ text: body, start: m.index + lead });
  }
  return out;
}

function paraNode(p, hit) {
  if (!hit || hit.end <= p.start || hit.start >= p.start + p.text.length) return h('p', null, p.text);
  const a = Math.max(0, hit.start - p.start);
  const b = Math.min(p.text.length, hit.end - p.start);
  return h('p', null, p.text.slice(0, a), h('span', { class: 'hl' }, p.text.slice(a, b)), p.text.slice(b));
}

function chapterTitle(ch, fallback) {
  if (!ch) return fallback || '原著';
  const no = ch.no != null ? '第 ' + ch.no + ' 章' : (ch.kind && ch.kind !== '正文' ? ch.kind : '');
  return [no, ch.title].filter(Boolean).join(' · ') || ch.rawTitle || fallback || '原著';
}

export function openSourceDrawer(ctx, { chapterId, quote, title } = {}) {
  const pid = ctx && ctx.pid;
  const seq = cur ? cur.seq + 1 : 1;
  const body = h('div', { class: 'stack' });

  // 已经开着：只换内容
  let d;
  if (cur && cur.d.el.isConnected) {
    d = cur.d;
    d.body.replaceChildren(body);
    d.body.scrollTop = 0;
  } else {
    d = drawer({ title: title || '原著', body, onClose: () => { if (cur && cur.d === d) cur = null; } });
  }
  cur = { d, seq };
  const setTitle = (t) => { const el = d.el.querySelector('.drawer__head h3'); if (el) { el.textContent = t; el.title = t; } };
  setTitle(title || '原著');

  const alive = () => cur && cur.seq === seq && d.el.isConnected;

  async function load() {
    body.replaceChildren(h('div', { class: 'stack', 'aria-busy': 'true' },
      h('div', { class: 'skeleton', style: 'width:50%;height:20px' }),
      h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton', style: 'width:70%' })));
    let res;
    try {
      res = await api.get('/api/projects/' + encodeURIComponent(pid) + '/chapters/' + encodeURIComponent(chapterId), null, { quiet: true });
    } catch (err) {
      if (!alive()) return;
      body.replaceChildren(h('div', { class: 'note note--danger' }, '这一章的原文没拉出来：' + (err.message || '再试一次。')),
        h('div', null, h('button', { class: 'btn sm', type: 'button', onClick: load }, iconNode('refresh'), '再试一次')));
      return;
    }
    if (!alive()) return;
    const ch = res && res.chapter;
    const text = (res && res.text) || '';
    const head = chapterTitle(ch, title);
    setTitle(title || head);

    const paras = splitParas(text);
    const hit = quote ? findQuote(text, quote) : null;
    // 高亮那段在第几段：先画到它（再多画一些），保证能立刻滚过去
    let firstN = FIRST_BATCH;
    if (hit) {
      const k = paras.findIndex((p) => p.start + p.text.length > hit.start);
      if (k >= 0) firstN = Math.max(firstN, k + 20);
    }
    const reader = h('div', { class: 'reader reader--drawer' });
    if (title && head !== title) reader.appendChild(h('div', { class: 'muted small', style: 'margin-bottom:8px' }, head));
    if (!paras.length) reader.appendChild(h('p', { class: 'muted' }, '这一章没有正文。'));
    const frag = document.createDocumentFragment();
    for (const p of paras.slice(0, firstN)) frag.appendChild(paraNode(p, hit));
    reader.appendChild(frag);

    const status = quote && !hit
      ? h('div', { class: 'note', role: 'status' }, '这句话在原文里没对上，下面是这一章的全文。')
      : null;
    const goBtn = h('a', {
      href: '#/p/' + encodeURIComponent(pid) + '/source/' + encodeURIComponent(chapterId),
      class: 'row', style: 'gap:4px',
      onClick: (e) => { e.preventDefault(); d.close(); ctx.navigate('#/p/' + encodeURIComponent(pid) + '/source/' + encodeURIComponent(chapterId)); },
    }, '到原著页看这一章', iconNode('chev-right'));
    const foot = h('div', { class: 'small', style: 'padding:8px 0 16px;border-top:1px solid var(--line)' }, goBtn);
    body.replaceChildren(...[status, reader, foot].filter(Boolean));

    // 剩下的段分批补上，不卡界面
    let i = firstN;
    const more = () => {
      if (!alive() || i >= paras.length) return;
      const f = document.createDocumentFragment();
      for (const p of paras.slice(i, i + BATCH)) f.appendChild(paraNode(p, hit));
      i += BATCH;
      reader.appendChild(f);
      requestAnimationFrame(more);
    };
    if (i < paras.length) requestAnimationFrame(more);

    if (hit) {
      requestAnimationFrame(() => {
        const el = reader.querySelector('.hl');
        if (el && alive()) el.scrollIntoView({ block: 'center' });
      });
    }
  }

  load();
  return { close: () => d.close() };
}

export default openSourceDrawer;

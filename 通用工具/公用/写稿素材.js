/* 写稿页「素材」一区排成图卡（2026-12-07）。
   他说「目前素材的阅读体验太差了，要提高」，截的是素材那一区：一句话中间夹一个深色小牌子，图只有指甲盖大，认不出是谁；行距还被牌子撑得忽大忽小。
   现在：说一张图是什么的那一句排成一张卡，图在上、那一句在下，两张一排；几张图的、分组名（【人物】……）、没挂图的句子占整行。
   哪一句摆哪几张，和导出 PDF 同一套（公用/提示词手册.js 的 assign）：先认说它是什么的那一句，没有就第一次提到它的那一句；一张只摆一回。
   字一个不改：图摆在那一行的文字框外面，点不进去，也不算这一行的字（编号、说明都是样式画的）；字照旧点进去直接改、照旧批注，存的还是原来那一行。
   改了字、换了编号，卡片跟着换。点图在稿子旁边看大图，这一区的图能左右翻。
   同一天他又问「素材的文字阅读体验还可以提高吗」：一张卡先看名字再看要点——
     图下面标上它叫什么（照 公用/素材名字.js 认的称谓，认不出用文件名，样式画的、不算字）；
     开头「宋远桥对应@图片1，只采用」、好几张卡都有的同一句（「图里几格是同一个人。」）画淡，要点照常深色；字一个不改。
   写稿页过了 1500 行，这些放这里；写稿页只调 RefCards.init(...)，样子在 写稿素材.css。 */
(function () {
  'use strict';
  const SEC = 'section[data-sec="refs"]', LIST = SEC + ' > .blist';
  const REF = /@(?:图片|视频|音频)[0-9]+/g;
  const GROUP = /^【[^】]*】$/;
  const KINDS = ['grp', 'txt', 'one', 'many'];
  const R = '@(?:图片|视频|音频)[0-9]+', RS = R + '(?:\\s*[、，,和与及]\\s*' + R + ')*';
  const LEAD = new RegExp('^\\s*(?:(?<who>[^@，。；：\\s]{1,20}?)(?:对应|参考)' + RS + '[，,]?\\s*(?:只采用|只取)?'
    + '|' + RS + '\\s*只?用于[^@，。；：]{1,12}?的|' + RS + '\\s*共同定义[^@，。；：]{1,16}[：:，,]?)');   // 画淡的开头：宋远桥对应@图片1，只采用｜@图片1用于咖啡师的｜@图片8、@图片1共同定义我军士兵：
  const CLAUSE = /[^。；;]+[。；;]?/g, ZWS = /[\s\u200b]+/g;
  let O = null, T = 0;

  /* 每一行排成什么：grp 分组名、one 一张图的卡（两张一排）、many 几张图的卡（整行）、txt 没挂图的一行字 */
  function plan(lines, assetOf) {
    const known = new Map();
    for (const l of lines) for (const r of String(l).match(REF) || []) if (!known.has(r)) { const a = assetOf(r); if (a) known.set(r, a); }
    const { per } = PromptBook.assign(lines, known);
    return lines.map((l, i) => {
      if (GROUP.test(String(l).replace(/\s+/g, ''))) return { kind: 'grp', refs: [] };
      const refs = per[i].map(r => ({ r, a: known.get(r) }));
      return { kind: !refs.length ? 'txt' : refs.length === 1 ? 'one' : 'many', refs };
    });
  }

  /* 这一区摆着的图、视频：看大图时左右翻 */
  function shown() {
    const out = [];
    for (const b of document.querySelectorAll(LIST + ' .rc-pic:not(.snd)')) { const a = O.assetOf(b.dataset.ref); if (a && !out.includes(a)) out.push(a); }
    return out;
  }
  function pic({ r, a }) {
    const kind = a.type === '音频' ? 'snd' : a.type === '视频' ? 'vid' : '';
    const b = h('button', { class: 'rc-pic' + (kind ? ' ' + kind : ''), type: 'button', tabindex: '-1', 'data-ref': r,
      title: r + ' · ' + O.nameOf(a) + '（' + (kind === 'snd' ? '点一下听' : kind === 'vid' ? '点一下看' : '点一下看大图') + '）\n' + a.path,
      onmousedown: e => e.preventDefault(),   // 光标留在原来写的地方：大图那边点「插入」还插在那里
      onclick: () => O.open(a, shown()) });
    if (kind === 'snd') return b;
    const img = h('img', { alt: '', draggable: 'false' });
    b.append(img);
    UI.whenSeen(img, () => Promise.resolve(O.pic(a)).then(u => { if (u) img.src = u; else b.classList.add('bad'); }, () => b.classList.add('bad')));
    return b;
  }
  /* 卡片叫什么：这一句说的称谓（宋远桥、长剑、张三丰……，照 素材名字.js 认）；认不出的，「××对应、参考@图片N」的××；再没有（首帧、白模）用文件名 */
  function title(line, files) {
    const got = MatNames.fromLines([line])[0], m = LEAD.exec(line);
    if (got || (m && m.groups.who)) return got ? got.name : m.groups.who;
    const ns = [...new Set(files.map(n => String(n).replace(/_/g, ' ')))];
    return ns.length > 3 ? ns.slice(0, 3).join('、') + ' 等' : ns.join('、');
  }
  /* 画淡哪几截（[起, 止] 在这一行字里的位置）：开头那一截（后面还有要点才画）、seen 里出现三行以上的同一句 */
  function faint(t, seen) {
    const out = [], m = LEAD.exec(t), e0 = m && t.length - m[0].length >= 6 ? m[0].length : 0;
    if (e0) out.push([0, e0]);
    for (const c of t.matchAll(CLAUSE)) { const k = c[0].replace(ZWS, ''); if (k.length > 4 && (seen.get(k) || 0) >= 3 && c.index >= e0) out.push([c.index, c.index + c[0].length]); }
    return out;
  }
  const keys = t => new Set((t.match(CLAUSE) || []).map(c => c.replace(ZWS, '')));
  function rangeOf(ed, s, e) {   // 这一行字里第 s～e 个字（小牌子里的字一起数）
    const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    let at = 0, r = null, n;
    while ((n = w.nextNode())) {
      const len = n.data.length;
      if (!r && s < at + len) { r = new Range(); r.setStart(n, s - at); }
      if (r && e <= at + len) { r.setEnd(n, e - at); return r; }
      at += len;
    }
    return null;
  }
  function dim(cards) {
    if (!window.Highlight || !window.CSS || !CSS.highlights) return;
    const seen = new Map();
    for (const { t } of cards) for (const k of keys(t)) seen.set(k, (seen.get(k) || 0) + 1);
    const rs = [];
    for (const { ed, t } of cards) for (const [s, e] of faint(t, seen)) { const r = rangeOf(ed, s, e); if (r) rs.push(r); }
    const hl = new Highlight(...rs);
    hl.priority = -1;   // 和写稿页自己画的（台词、难点、校对）叠在一起时让它们
    CSS.highlights.set('rc-dim', hl);
  }
  function dress(b, p) {
    for (const k of KINDS) b.classList.toggle('rc-' + k, p.kind === k);
    const key = p.refs.map(x => x.r + '=' + x.a.path).join('|');
    let fig = b.querySelector(':scope > .rc-fig');
    if (fig && fig.dataset.key !== key) { fig.remove(); fig = null; }
    if (key && !fig) b.prepend(fig = h('div', { class: 'rc-fig n' + Math.min(p.refs.length, 3), contenteditable: 'false', 'data-key': key }, p.refs.map(pic)));
    const ed = b.querySelector(':scope > .ed');
    if (!fig || !ed) return null;
    const t = ed.textContent, name = title(t, p.refs.map(x => O.nameOf(x.a)));
    if (fig.dataset.name !== name) fig.dataset.name = name;
    return { ed, t };
  }
  function paint() {
    T = 0;
    const list = document.querySelector(LIST);
    if (!list) return;
    list.classList.add('rc');
    const blks = [...list.children].filter(el => el.classList.contains('blk'));
    const ps = plan(blks.map(O.lineOf), O.assetOf);
    dim(blks.map((b, i) => dress(b, ps[i])).filter(Boolean));
  }
  const later = () => { if (!T) T = setTimeout(paint, 60); };
  const fig = n => n.nodeType === 1 && n.classList.contains('rc-fig');
  const hasSec = n => n.nodeType === 1 && (n.matches(SEC) || !!n.querySelector(SEC));
  /* 素材这一区有一点变动（重画了、改了字、插了图、AI 换了一行），稍等一下重排；自己摆图、换图那一下不算 */
  function watch(root) {
    new MutationObserver(ms => {
      for (const m of ms) {
        const nodes = [...m.addedNodes, ...m.removedNodes];
        if (m.type === 'childList' && nodes.length && nodes.every(fig)) continue;
        const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        if (!el || el.closest('.rc-fig')) continue;
        if (el.closest(SEC) || nodes.some(hasSec)) return later();
      }
    }).observe(root, { childList: true, subtree: true, characterData: true });
  }
  /* o：root 正文那一大块；lineOf(行) 这一行的原话；assetOf('@图片1') 挂的是哪个文件；nameOf(文件) 叫什么；pic(文件) 小图、封面的地址；open(文件, 一组) 看大图 */
  function init(o) { O = o; watch(o.root); paint(); }
  window.RefCards = { init, paint, plan, title, faint, keys };
})();

/* 写稿页写「初步剧本」（2026-11-21 他定先写提示词、第一步叫自由稿；11-26 他定改回先写剧本，叫初步剧本：只是初稿，成片照它二次创作）。
   存成 提示词/第N段/初步剧本.txt（11-26 以前建的段叫 自由稿.txt，照认：公用/核心.js 的 isPfFile）。
   整页一张稿纸，别的都不摆（素材这些分区、右栏、请 AI 批、交给 AI 写完）；标题右边一个「提炼分镜」：先存好，再叫流水线那头
   （流水线/剧本.html 的 wfFreeExtract）记下时间、交给 AI 照它提炼分镜。
   11-26 他要「写的舒服，开心」：字大、一行不太长；顶上一句打气的话，跟着写了多少换；人物小牌子点一下插名字（空行里点直接起一句台词）；
   底下写了多少字、这回多写了多少、存好没有；写在最后时，光标那一行不贴着屏幕底边。样子在 写稿自由稿.css。
   11-26 晚他又要「输入体验再好一点」：打开就回到上次写到的地方（光标、滚到哪，记在这台电脑上）；写到哪都让光标那一行停在屏幕大半截以上，
   不光是写在最后；Ctrl+S 立刻存一下；字号小、中、大三档；选了字，底下写选中多少字。
   11-26 夜他批了「再改五处」（设计稿 项目/初步剧本编辑页_设计稿.png）：人物小牌子挪到标题那一行，钉在顶上；空行按 Tab 起一句台词、再按换人，
   引号里写完按回车落到引号后面另起一行；说话的人名字带淡底色、一人一色；点纸上空白处光标不丢；稿里有英文标点时出现「换中文标点」。
   写稿页过了 1500 行，这些放这里；写稿页里调的是 window.FreeDraft 的几样（init、nav、dress、HINT、marks） */
(function () {
  'use strict';
  const is = () => typeof STEM === 'string' && Core.isPfFile(STEM + '.txt');
  const HINT = '想到哪写到哪，不用分镜头，也不用管格式。比如：\n面馆门口，傍晚。老周把面端到小男孩面前：“吃吧，不要钱。”小男孩埋头吃，老周在一旁看着笑。\n在哪、谁、做什么、说什么，写下来就好；想好的机位、声音也可以写。';
  const CHEER = [[1000, '写了一大段，真不少！写完了点右上角「提炼分镜」。'], [500, '越写越顺了，人和事都在纸上了。'], [150, '戏出来了。想到什么写什么，写错不要紧。'], [1, '开头有了，接着往下写。'], [0, '第一句最难，随便写一句，后面就顺了。']];
  const SPEAK = /^[ \t　]*([一-龥A-Za-z0-9·]{1,8})[：:][ \t　]*[“"「]/gm;   // 一行开头「名字：“」：这个人说了话
  const STUB = /^([ \t　]*)(?:([一-龥A-Za-z0-9·]{1,8})：)?“”[ \t　]*$/;   // 一句起好了还没写字的台词：「名字：“”」，没有名字就是「“”」
  const HAN = /[一-龥]/, NEAR = /[一-龥，。！？：；、）】》”’…—]/;   // NEAR：半角标点前面挨着这些，就算中文句子里的
  const WIDE = { ',': '，', ':': '：', ';': '；', '?': '？', '!': '！' };
  const MAX_CHIPS = 10, TINTS = 5;   // 底色五种轮着用（写稿自由稿.css 的 .pf-w0～4）
  let START = null, CHEER_AT = -1, SAVE_OB = null;

  function init() {   // 打开的是初步剧本：右栏收起，用不上的按钮、说明藏起来，换上稿纸的样子
    document.body.classList.add('free-draft', 'norail');
    if (document.getElementById('free-draft-css')) return;
    const css = document.createElement('style');
    css.id = 'free-draft-css';
    css.textContent = '.free-draft #askAll, .free-draft #previewBtn, .free-draft #refBtn, .free-draft #sendNotes, .free-draft #rail, .free-draft .editor-side, .free-draft .free-footer, .free-draft .whole-note, .free-draft #tip { display: none !important; }';
    document.head.append(css, h('link', { rel: 'stylesheet', href: '公用/写稿自由稿.css' }));
  }
  function nav() {   // 标题右边：人物小牌子（跟标题一起钉在顶上，不跟着纸滚走），最右「提炼分镜」
    return [h('div', { id: 'pfChips', class: 'pf-chips', role: 'toolbar', 'aria-label': '点一下插到光标处' }),
      h('nav', { class: 'pf-nav' }, h('button', { id: 'pfBtn', class: 'btn sm fin-b dian', type: 'button', title: '先存好，再交给 AI 照它分镜头、列出场的人物场景道具', onclick: extract }, '提炼分镜'))];
  }
  async function extract() {
    if (!READY) return;
    if (CONFLICT) return toast('这份稿有修改冲突：先在上面处理好');
    if (!String(freeText()).trim()) return toast('初步剧本还空着：先写好这一段的戏');
    clearTimeout(ST);
    if (!await save()) return toast('还没存上，先存好再提炼');
    const go = window.parent !== window && typeof window.parent.wfFreeExtract === 'function' ? window.parent.wfFreeExtract : null;
    if (!go) return toast('存好了。回流水线，在这一段的「初步剧本」那一步点「提炼分镜」');
    go();
  }

  /* ---------- 只算字、不碰页面的几样（测试/初步剧本页_测试.cjs）。
     改法一律回 { s, e, text, caret }：把第 s 到 e 个字换成 text，光标放到 caret；不用改回 null ---------- */
  const countOf = v => v.replace(/\s/g, '').length;   // 字数：空格、换行不算
  const times = (s, c) => s.split(c).length - 1;
  function lineOf(v, at) {   // 第 at 个字在哪一行
    const s = v.lastIndexOf('\n', at - 1) + 1, e = v.indexOf('\n', at);
    return { s, e: e < 0 ? v.length : e, text: v.slice(s, e < 0 ? v.length : e) };
  }
  /* 说过话的人，照头一回开口的先后排：一人一种底色，后来谁说得多颜色也不换 */
  function speakers(v) {
    const out = [];
    for (const m of String(v).matchAll(SPEAK)) if (!out.includes(m[1])) out.push(m[1]);
    return out;
  }
  /* 小牌子上的名字：这份稿里说过话的（说得多的在前），再接全片人物表里的；最多十个 */
  function names(v) {
    const hit = new Map();
    for (const m of String(v).matchAll(SPEAK)) hit.set(m[1], (hit.get(m[1]) || 0) + 1);
    const cast = typeof FLOW_ALL !== 'undefined' && FLOW_ALL && Array.isArray(FLOW_ALL.人物) ? FLOW_ALL.人物.map(e => e && String(e.名 || '').trim()).filter(Boolean) : [];
    return [...new Set([...[...hit].sort((a, b) => b[1] - a[1]).map(x => x[0]), ...cast])].slice(0, MAX_CHIPS);
  }
  /* 每句台词开头的名字：影子层上垫一块淡底色（写稿页 paintMarks 里接） */
  function marks(v) {
    const who = speakers(v), out = [];
    for (const m of String(v).matchAll(SPEAK)) { const s = m.index + m[0].indexOf(m[1]); out.push({ s, e: s + m[1].length, c: 'm-who pf-w' + who.indexOf(m[1]) % TINTS }); }
    return out;
  }
  /* 空行按 Tab 起一句台词，先给谁：两个人你一句我一句，先轮到上上句那个人，再是上一句的；后面接别的开过口的、全片人物表里的 */
  function tabNames(v, at) {
    const said = [...new Set([...String(v).slice(0, at).matchAll(SPEAK)].map(m => m[1]).reverse())];   // 这一行以前开过口的，近的在前
    return [...new Set([...(said.length > 1 ? [said[1], said[0]] : said), ...said, ...names(v)])].slice(0, MAX_CHIPS);
  }
  function stubAt(v, at) {   // 光标正在一句还没写字的台词的两个引号中间：回这一句从哪到哪、是谁
    const L = lineOf(v, at), m = STUB.exec(L.text);
    if (!m) return null;
    const s = L.s + m[1].length, q = s + (m[2] ? m[2].length + 1 : 0) + 1;
    return at === q ? { s, e: q + 1, name: m[2] || '' } : null;
  }
  const sayOf = (n, s) => ({ text: (n ? n + '：' : '') + '“”', caret: s + (n ? n.length + 1 : 0) + 1 });
  function tabEdit(v, s, e, back) {   // Tab：空行里起一句台词；起好了还没写字，再按换下一个人（Shift+Tab 换回上一个）
    if (s !== e) return null;
    const L = lineOf(v, s), list = tabNames(v, L.s), st = stubAt(v, s);
    if (st) {
      const i = list.indexOf(st.name), n = list.length ? list[i < 0 ? 0 : (i + (back ? list.length - 1 : 1)) % list.length] : st.name;
      return n === st.name ? null : { s: st.s, e: st.e, ...sayOf(n, st.s) };
    }
    return L.text.trim() ? null : { s: L.s, e: L.e, ...sayOf(list[0] || '', L.s) };
  }
  function enterEdit(v, s, e) {   // 回车：光标后面紧挨着后引号、引号后面这一行没字了，就落到引号后面另起一行（不把后引号劈到下一行）
    if (s !== e) return null;
    const st = stubAt(v, s);
    if (st) return { s: st.s, e: st.e, text: '', caret: st.s };   // 起好了一个字没写就按回车：这一句不要了，留下空行
    const L = lineOf(v, s), c = v[s] || '', head = v.slice(L.s, s);
    if (!c || !'”」"'.includes(c) || v.slice(s + 1, L.e).trim()) return null;
    const open = c === '”' ? times(head, '“') - times(head, '”') : c === '」' ? times(head, '「') - times(head, '」') : times(head, '"') % 2;
    return open > 0 ? { s: s + 1, e: s + 1, text: '\n', caret: s + 2 } : null;
  }
  function backEdit(v, s, e) {   // 退格：没写字的台词整句删掉；别处一对空引号一起删，不留下半个
    if (s !== e) return null;
    const st = stubAt(v, s);
    if (st) return { s: st.s, e: st.e, text: '', caret: st.s };
    return v[s - 1] === '“' && v[s] === '”' ? { s: s - 1, e: s + 1, text: '', caret: s - 1 } : null;
  }
  function overEdit(v, at) {   // 刚自己打了后引号，后面紧跟着还有一个（点牌子、按 Tab 配好的）：多出来的那个去掉
    const L = lineOf(v, at), head = v.slice(L.s, Math.max(L.s, at - 1));
    if (v[at] !== '”' || times(head, '“') - times(head, '”') !== 1) return null;
    if (v[at - 1] === '”') return { s: at, e: at + 1, text: '', caret: at };
    return v[at - 1] === '"' ? { s: at - 1, e: at + 1, text: '”', caret: at } : null;
  }
  /* 换中文标点：英文的逗号、冒号、分号、问号、叹号、引号、括号，点点点。只动中文句子里的；12:30、3,000、网址、整行英文不动；
     一行里配不上对的英文引号不猜。回换好的字和换了几处 */
  function tidy(v) {
    let n = 0;
    const text = String(v).split('\n').map(line => {
      if (!HAN.test(line)) return line;
      let s = line.replace(/\.{3,}|。{3,}|…+/g, m => m === '……' ? m : (n++, '……'));
      let open = false, ours = false, got = 0, q = '';
      for (const c of s) {
        if (c === '“') { open = true; ours = false; } else if (c === '”') open = false;
        if (c !== '"') { q += c; continue; }
        if (open) { q += '”'; if (!ours) got++; open = false; } else { q += '“'; got++; open = true; ours = true; }
      }
      if (got && !open) { s = q; n += got; }
      s = s.replace(/\(([^()]*)\)/g, (m, inner) => HAN.test(inner) ? (n++, '（' + inner + '）') : m);
      let out = '';
      for (let i = 0; i < s.length; i++) {
        const c = s[i], b = s[i + 1] || '';
        if (WIDE[c] && (NEAR.test(out.slice(-1)) || HAN.test(b) || (b && '“‘（《【'.includes(b)))) { out += WIDE[c]; n++; } else out += c;
      }
      return out;
    }).join('\n');
    return { text, n };
  }

  /* ---------- 稿纸上加的几样：dress 在 renderFree 换好文字框以后调（写稿交互.js） ---------- */
  const ta = () => document.getElementById('freeText');
  const atOpen = () => typeof AT !== 'undefined' && !!AT;   // 写稿页 @ 选资产的小窗开着
  function put(t, ed) {   // 照一条改法改：像打字一样，Ctrl+Z 撤得回
    typeInto(t, ed.s, ed.e, ed.text);
    t.setSelectionRange(ed.caret, ed.caret);
    paintSel(); remember();
  }
  /* 点名字：空行开头点，写成「名字：“”」光标停在引号里；别的地方点，只插名字 */
  function putName(n) {
    const t = ta(); if (!t) return;
    const v = t.value, s = t.selectionStart, e = t.selectionEnd, head = v.slice(v.lastIndexOf('\n', s - 1) + 1, s);
    if (s === e && !head.trim()) put(t, { s, e, ...sayOf(n, s) });
    else typeInto(t, s, e, n);
  }
  function putQuote() {   // 选了字就加上引号，没选就放一对引号、光标在中间
    const t = ta(); if (!t) return;
    const s = t.selectionStart, e = t.selectionEnd, sel = t.value.slice(s, e);
    typeInto(t, s, e, '“' + sel + '”');
    if (!sel) t.setSelectionRange(s + 1, s + 1);
  }
  function doTidy() {   // 换中文标点：整份一次换完，按一下 Ctrl+Z 就换回来；光标、滚到哪不动
    const t = ta(); if (!t) return;
    const r = tidy(t.value); if (!r.n) return;
    const box = document.getElementById('canvas'), top = box ? box.scrollTop : 0, at = Math.min(tidy(t.value.slice(0, t.selectionStart)).text.length, r.text.length);
    put(t, { s: 0, e: t.value.length, text: r.text, caret: at });
    if (box) box.scrollTop = top;
    toast('换了 ' + r.n + ' 处标点。想换回来，按 Ctrl+Z');
  }
  const chip = (label, title, fn, cls) => h('button', { class: 'pf-chip' + (cls ? ' ' + cls : ''), type: 'button', title, onmousedown: ev => ev.preventDefault(), onclick: fn }, label);   // 按下去不抢光标
  function paintChips() {
    const box = document.getElementById('pfChips'), t = ta();
    if (!box || !t) return;
    const list = names(t.value), who = speakers(t.value), fix = tidy(t.value).n, key = list.map(n => n + who.indexOf(n)).join('|') + '#' + fix;
    if (box.dataset.key === key && box.firstChild) return;
    box.dataset.key = key;
    box.replaceChildren(...[h('span', { class: 'pf-chips-l' }, '插入'),
      ...list.map(n => { const k = who.indexOf(n); return chip([k < 0 ? null : h('i', { class: 'pf-dot' }), n], '插进「' + n + '」。在空行开头点，直接写成「' + n + '：“”」', () => putName(n), k < 0 ? '' : 'pf-w' + k % TINTS); }),   // 说过话的：带上他那种底色的小点
      chip('“ ”', '加一对引号：选了字就把它括起来', putQuote, 'q'),
      fix ? chip(['换中文标点 ', h('b', null, String(fix))], '稿里有 ' + fix + ' 处英文的逗号、引号、点点点：点一下全换成中文的。想换回来，按 Ctrl+Z', doTidy, 'pf-tidy') : null,
      list.length ? null : h('span', { class: 'pf-chips-tip' }, '写一句台词（比如 老周：“吃吧。”），老周就会排到这里，以后点一下就能写他的台词')].filter(Boolean));   // replaceChildren 收到 null 会写出「null」
  }
  /* 光标那一行的小提示：空行里「Tab 写台词」，起好了还没写字「Tab 换人」。只是摆在文字框上面的一行淡字，不进稿子 */
  function paintGhost() {
    const g = document.getElementById('pfGhost'), t = ta();
    if (!g || !t) return;
    const v = t.value, at = t.selectionStart, on = document.activeElement === t && at === t.selectionEnd && !!v && !atOpen() && typeof mirrorRect === 'function';
    const st = on ? stubAt(v, at) : null, say = !on ? '' : st ? (tabEdit(v, at, at, false) ? '换人' : '') : lineOf(v, at).text.trim() ? '' : '写台词';
    const r = say ? mirrorRect(t, st ? at : Math.min(at, v.length)) : null, w = t.parentNode.getBoundingClientRect();
    if (!r || !r.height || r.height > 80) { g.hidden = true; return; }   // 量不到光标在哪（给的是整个框）：不摆
    g.replaceChildren(h('kbd', null, 'Tab'), say);
    g.style.cssText = 'left:' + Math.round((st ? r.right : r.left) - w.left + 10) + 'px;top:' + Math.round(r.top - w.top) + 'px;height:' + Math.round(r.height) + 'px';
    g.hidden = false;
  }
  function onKey(e) {   // Tab、回车、退格：照上面那几条改法；输入法正在选字、@ 的小窗开着时不管
    if (e.isComposing || e.keyCode === 229 || atOpen() || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target, v = t.value, s = t.selectionStart, n = t.selectionEnd;
    if (e.key === 'Tab') e.preventDefault();   // Tab 一律留在稿纸里，不把光标带到别的按钮上
    const ed = e.key === 'Tab' ? tabEdit(v, s, n, e.shiftKey) : e.shiftKey ? null : e.key === 'Enter' ? enterEdit(v, s, n) : e.key === 'Backspace' ? backEdit(v, s, n) : null;
    if (!ed) return;
    e.preventDefault();
    put(t, ed);
  }
  function over(t) {
    const ed = t.selectionStart === t.selectionEnd ? overEdit(t.value, t.selectionStart) : null;
    if (ed) put(t, ed);
  }
  function onPaper(e) {   // 点纸上空白的地方（字下面、左右两边）：光标不丢。字下面落到最后，两边落到那一行，纸顶上留在原处
    const t = ta();
    if (!t || e.button !== 0 || e.target.closest('.wr-ta, button, a, .pf-stat')) return;   // 右下角那一条虽然悬在外面，也算在纸里：不管
    e.preventDefault();
    const r = t.getBoundingClientRect();
    t.focus({ preventScroll: true });
    if (e.clientY >= r.top) { const at = e.clientY >= r.bottom ? t.value.length : indexAt(t, Math.max(r.left + 2, Math.min(e.clientX, r.right - 2)), e.clientY); t.setSelectionRange(at, at); }
    paintSel(); paintGhost(); remember();
  }
  function paintCount() {
    const t = ta(), cnt = document.getElementById('pfCount'), dl = document.getElementById('pfDelta'), ch = document.getElementById('pfCheer');
    if (!t || !cnt) return;
    const n = countOf(t.value);
    if (START === null) START = n;
    cnt.replaceChildren('已写 ', h('b', null, String(n)), ' 字');
    dl.textContent = n > START ? '这回 +' + (n - START) : '';
    const at = CHEER.findIndex(([k]) => n >= k);
    if (ch && at !== CHEER_AT) {   // 换一句打气的话：轻轻浮上来
      CHEER_AT = at; ch.textContent = CHEER[at][1];
      ch.classList.remove('new'); void ch.offsetWidth; ch.classList.add('new');
    }
  }
  function paintSave() {   // 写稿页顶上那个「存好没有」搬到稿纸底下（顶上那一行藏起来了）
    const src = document.getElementById('save'), out = document.getElementById('pfSave');
    if (!src || !out) return;
    const t = src.textContent.trim(), bad = src.classList.contains('err');
    out.textContent = t;
    out.classList.toggle('err', bad);
    out.classList.toggle('ok', !bad && !/正在|保存中/.test(t));
  }
  /* 光标那一行别贴着屏幕底边：打字时走到屏幕六成往下，就往上挪到六成（11-26 晚起写在中间也管，以前只管写在最后）。
     mid：刚打开、回到上次写到的地方时，光标那一行不在屏幕中段就挪到四成高的地方 */
  function follow(mid) {
    const t = ta(), box = document.getElementById('canvas');
    if (!t || !box || typeof mirrorRect !== 'function') return;
    const at = mirrorRect(t, t.selectionStart), r = box.getBoundingClientRect(), want = r.top + r.height * 0.62;   // 光标在哪：到影子里量（量不到给的是整个框，不挪）
    if (!at || at.height > 80) return;
    if (mid) { if (at.bottom > want || at.top < r.top + r.height * 0.15) box.scrollTop += at.top - (r.top + r.height * 0.4); return; }
    if (at.bottom > want) box.scrollTop += at.bottom - want;
  }
  /* ---------- 回到上次写到的地方：光标停在第几个字、稿纸滚到哪，照这份稿记在这台电脑上 ---------- */
  const SPOT = () => 'antou:pf-spot:' + (typeof OPENPATH === 'string' && OPENPATH ? OPENPATH : STEM);
  let BACK = false;   // 这一回打开已经放回去过：后面重画文字框（存盘撞车、换了别的写法）不再挪光标
  function remember() {
    const t = ta(), box = document.getElementById('canvas');
    if (!t || !BACK) return;
    try { localStorage.setItem(SPOT(), JSON.stringify({ at: t.selectionStart, top: box ? Math.round(box.scrollTop) : 0 })); } catch (e) { /* 记不住就算了 */ }
  }
  function goBack() {
    const t = ta(), box = document.getElementById('canvas');
    if (!t || BACK) return;
    BACK = true;
    let m = null;
    try { m = JSON.parse(localStorage.getItem(SPOT()) || 'null'); } catch (e) { m = null; }
    const at = Math.max(0, Math.min(m && Number.isFinite(m.at) ? m.at : t.value.length, t.value.length));   // 没记过：放到最后，接着往下写
    t.focus({ preventScroll: true });
    t.setSelectionRange(at, at);
    if (box && m && Number.isFinite(m.top)) box.scrollTop = m.top;
    requestAnimationFrame(() => { follow(true); paintGhost(); });
  }
  /* ---------- 字号：小、中、大，记在这台电脑上；文字框和底下那层影子一起换（--pf-fs，写稿自由稿.css） ---------- */
  const SIZE_KEY = 'antou:pf-font', SIZES = [['小', 16], ['中', 18], ['大', 20]];
  function sizeNow() { let v = 0; try { v = Number(localStorage.getItem(SIZE_KEY)); } catch (e) { v = 0; } return SIZES.some(x => x[1] === v) ? v : 18; }
  function setSize(px) {
    try { localStorage.setItem(SIZE_KEY, String(px)); } catch (e) { /* 记不住就只管这一回 */ }
    paintSize();
    const t = ta();
    if (t && typeof grow === 'function') grow(t);
    requestAnimationFrame(() => { follow(true); paintGhost(); });
  }
  function paintSize() {
    const sec = document.querySelector('.free-section'), px = sizeNow();
    if (sec) sec.style.setProperty('--pf-fs', px + 'px');
    for (const b of document.querySelectorAll('.pf-sz')) b.classList.toggle('on', Number(b.dataset.px) === px);
  }
  function paintSel() {   // 选了字：写选中多少字
    const t = ta(), out = document.getElementById('pfSel');
    if (!t || !out) return;
    const n = t.selectionEnd > t.selectionStart ? countOf(t.value.slice(t.selectionStart, t.selectionEnd)) : 0;
    out.textContent = n ? '选中 ' + n + ' 字' : '';
  }
  /* Ctrl+S：立刻存一下（本来就边写边存，按了心里踏实）。浏览器自己那个「另存网页」不弹 */
  function saveKey(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || String(e.key).toLowerCase() !== 's' || !is()) return;
    e.preventDefault();
    if (typeof save !== 'function') return;
    if (typeof ST !== 'undefined') clearTimeout(ST);
    save();
  }
  let KEYS_ON = false;
  function dress() {
    const t = ta(), sec = t && t.closest('.free-section');
    if (!t || !sec) return;
    const k = document.querySelector('#sheet .doc-kicker'), seg = document.querySelector('#sheet .doc-seg');
    if (k) k.textContent = '初 步 剧 本';
    if (seg && !seg.querySelector('.pf-kind')) seg.append(h('small', { class: 'pf-kind' }, '初步剧本'));   // 文件名藏起来了：标题后面写明这是哪一份
    t.setAttribute('aria-label', '初步剧本');
    sec.prepend(h('div', { class: 'pf-head' }, h('p', { id: 'pfCheer', class: 'pf-cheer' })));
    t.parentNode.append(h('div', { id: 'pfGhost', class: 'pf-ghost', hidden: true, 'aria-hidden': 'true' }));
    sec.append(h('div', { class: 'pf-stat', 'aria-live': 'polite' }, h('span', { id: 'pfCount' }), h('span', { id: 'pfDelta', class: 'pf-delta' }), h('span', { id: 'pfSel', class: 'pf-sel' }), h('span', { id: 'pfSave', class: 'pf-save' }),
      h('span', { class: 'pf-size', role: 'group', 'aria-label': '字号' }, ...SIZES.map(([l, px]) => h('button', { class: 'pf-sz', type: 'button', 'data-px': String(px), title: '字号：' + l + '（记在这台电脑上）', onmousedown: ev => ev.preventDefault(), onclick: () => setSize(px) }, l)))));
    paintSize();
    t.addEventListener('keydown', onKey);
    t.addEventListener('input', e => {
      if (!e.isComposing && /[”"]$/.test(e.data || '')) over(t);
      paintCount(); paintChips(); paintSel(); remember();
      requestAnimationFrame(() => { follow(); paintGhost(); });   // 影子是写稿页接着才重画的：等它画好再量光标在哪
    });
    t.addEventListener('compositionend', e => { if (/[”"]$/.test(e.data || '')) setTimeout(() => over(t), 0); });   // 输入法打出来的后引号
    for (const ev of ['keyup', 'mouseup', 'select', 'focus', 'blur']) t.addEventListener(ev, () => { paintSel(); paintGhost(); remember(); });
    sec.addEventListener('mousedown', onPaper);
    const box = document.getElementById('canvas');
    if (box && !box.dataset.pfSpot) { box.dataset.pfSpot = '1'; let tm = 0; box.addEventListener('scroll', () => { clearTimeout(tm); tm = setTimeout(remember, 200); }, { passive: true }); }
    if (!KEYS_ON) { KEYS_ON = true; document.addEventListener('keydown', saveKey); window.addEventListener('pagehide', remember); window.addEventListener('resize', paintGhost); }
    setTimeout(goBack, 60);   // 文字框撑开（grow）以后再放光标、滚过去
    t.addEventListener('focus', paintChips);
    CHEER_AT = -1; paintCount(); paintChips(); paintSave();
    setTimeout(paintChips, 1500);   // 全片人物表是另外读的，读好了再摆一遍
    const src = document.getElementById('save');
    if (src && !SAVE_OB) { SAVE_OB = new MutationObserver(paintSave); SAVE_OB.observe(src, { subtree: true, childList: true, characterData: true, attributes: true }); }
  }
  window.FreeDraft = Object.freeze({ is, init, nav, dress, HINT, names, countOf, speakers, marks, tabNames, stubAt, tabEdit, enterEdit, backEdit, overEdit, tidy });
})();

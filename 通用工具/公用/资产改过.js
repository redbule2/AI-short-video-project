/* 资产改过（2026-11-17 他要：资产改了，提示词还是旧的，流水线的逻辑就不对了）。
   提示词写好以后（或者你点了「沿用」以后），这一段用到的资产又改了：那条提示词标「资产改了，待核对」，批准出片按不动；照它出的样片也标待核对。
   算「改了」的：只用文字的文字描写、场景的场景描述、图文件换过、人物道具那一行（描写、图、音色）、这一场换了出场的（含只用文字、不写场景描述的切换）。
   一键「照新资产改」：页面把改过的写进这一条的批注（提示词/第N段/名_批注.md，「整体」那一段带 MARK），交给 AI 按批注改提示词：
   改过的字（文字描写、场景描述、描写）写新字；换过的图写图在哪（AI 打开看）；那一行换过图或音色写现在的；换了出场的写现在出场的。
   11-17 晚他问「资产改了，怎么没有按钮更新提示词」：以前换图、换音色、换出场的不给按钮，现在哪一种都给。
   11-18：换了图，这一条镜头里看得见它、还没挂的，AI 照 sd25-pe 挂上、在【素材登记】里登记；挂图那句写清图里要照的东西（药膳鸡 2-3 砂锅那句只写了外形，出片锅里是空的）。
   AI 只改对不上的地方，都对得上就回 []：本机服务不改字，只把稿子的时间更新（不再标待核对），批注照旧收进历史记录。
   12-01 他定（12-02 审过）：只标这一条真用到的（promptScope：镜头表那几镜标的出场、参考素材映射挂的；同一地方的变体共用场景描述）；
   本机服务盯着资产，后台静默自动对（asset-sync.js），对不上的才要人点。
   用到的：流水线.js（upTime、assetEdits、assetCheckTime）、提示词.html（标签、按钮）、本机服务 jobs.js（按批注改提示词 回 [] 时）、asset-sync.js（自动核对）。测试：node 通用工具/测试/资产改过_测试.cjs */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AssetEdit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const MARK = '资产改了：这份批注是流水线照改过的资产写的';
  /* 「GEO底稿」这个记号是老叫法（12-05 起场景照 scene-desc 写场景描述）：记号照旧，说出来叫场景描述 */
  const SAY = { 文字描写: '文字描写', GEO底稿: '场景描述', 描写: '描写', 图: '图', 图或音色: '图或音色', 出场: '出场的' };
  const KIND = { 场景图: '场景', 人物图: '人物', 道具图: '道具', 场景文字: '场景' };
  const num = v => (typeof v === 'number' && isFinite(v) ? v : 0);
  const str = v => String(v == null ? '' : v).trim();
  const normPath = f => str(f).replace(/\\/g, '/').toLowerCase();
  const baseOf = f => str(f).replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, '');
  const sceneNameOf = t => { const s = str(t), i = s.search(/[：:]/); return i > 0 ? s.slice(0, i).trim() : s; };
  const isAudio = f => /\.(wav|mp3|m4a|ogg|aac|flac)$/i.test(str(f));
  const sceneMatch = (a, b) => { const x = str(a), y = str(b); return !!x && !!y && (x === y || x.startsWith(y + '_') || y.startsWith(x + '_')); };

  /* 一条提示词真用到哪些资产（12-01 他定：资产改了只标真用到它的那几条；流水线.js、asset-sync.js 共用）：
     镜头表里这一条拍的那几镜标的人物、道具、场景，加上参考素材映射里挂的图和音色。镜头表那几镜没标出场的（老段）认不出，known 是假：照以前整场算。
     place：场景的地方名怎么取（核心.js 的 sceneStem；不给就取冒号前那几个字）。castBroken：用到的现在不出场了，换出场的才算它的 */
  function promptScope({ refs, shots, paras, flow, seg, place } = {}) {
    const pl = typeof place === 'function' ? t => str(place(t)) || sceneNameOf(t) : sceneNameOf;
    const 人物 = new Set(), 道具 = new Set(), 场景 = new Set(), files = new Set(), imgFiles = new Set();
    const addScene = (set, n) => { const a = str(n), b = pl(n); if (a) set.add(a); if (b) set.add(b); };   // 图名、地方名两样都记：长名字的地方名会截短
    const s = seg && typeof seg === 'object' ? seg : {}, fl = flow && typeof flow === 'object' ? flow : {}, arr = v => Array.isArray(v) ? v : [];
    const segImgs = new Set([...arr(s.场景图), ...arr(s.人物图), ...arr(s.道具图)].map(normPath).filter(Boolean));
    const charRows = arr(fl.人物).filter(x => x && str(x.名)), propRows = arr(fl.道具).filter(x => x && str(x.名));
    const byFile = new Map(), addMap = (f, cat, nm) => { const k = normPath(f); if (!k) return; if (!byFile.has(k)) byFile.set(k, []); byFile.get(k).push([cat, nm]); };
    for (const r of charRows) { for (const f of arr(r.资产)) addMap(f, '人物', str(r.名)); if (str(r.音色)) addMap(r.音色, '人物', str(r.名)); }
    for (const r of propRows) for (const f of arr(r.资产)) addMap(f, '道具', str(r.名));
    for (const [k, cat] of [['人物图', '人物'], ['道具图', '道具'], ['场景图', '场景']]) for (const f of arr(s[k])) addMap(f, cat, baseOf(f));
    const scSet = new Set();   // 这一场现在出场的场景
    for (const f of arr(s.场景图)) addScene(scSet, baseOf(f));
    for (const t of arr(s.场景文字)) addScene(scSet, t);
    const rows = Array.isArray(shots) && shots.length && Array.isArray(paras) ? paras.filter(r => r && shots.some(x => str(x).toLowerCase() === str(r.号).toLowerCase())) : [];
    const known = rows.some(r => ['人物', '道具', '场景'].some(k => Array.isArray(r[k])));
    for (const r of rows) {
      for (const n of arr(r.人物)) if (str(n)) 人物.add(str(n));
      for (const n of arr(r.道具)) if (str(n)) 道具.add(str(n));
      for (const n of arr(r.场景)) addScene(场景, n);
    }
    for (const r of Array.isArray(refs) ? refs : []) {
      const p = typeof r === 'string' ? r : str(r && (r.path || r.文件)), k = normPath(p);
      if (!k || (/^资产\/关键帧\//.test(k) && !segImgs.has(k))) continue;   // 关键帧另有一套（只管挂了它的那一条）
      files.add(k);
      if (!isAudio(k)) imgFiles.add(k);
      let hit = false;
      for (const [cat, nm] of byFile.get(k) || []) { hit = true; if (cat === '场景') addScene(场景, nm); else (cat === '人物' ? 人物 : 道具).add(nm); }
      if (/^资产\/场景\//.test(k)) { addScene(场景, baseOf(p)); hit = true; }
      const rn = !hit && r && typeof r === 'object' ? str(r.name).replace(/_音色$/, '') : '';
      if (rn && charRows.some(x => str(x.名) === rn)) 人物.add(rn);
      else if (rn && propRows.some(x => str(x.名) === rn)) 道具.add(rn);
      else if (rn && [...scSet].some(x => sceneMatch(rn, x))) addScene(场景, rn);
    }
    let castBroken = false;
    if (known) {
      const curChar = new Set([...arr(s.人物).map(str), ...arr(s.人物图).map(baseOf)].filter(Boolean)), curProp = new Set([...arr(s.道具).map(str), ...arr(s.道具图).map(baseOf)].filter(Boolean));
      const noImg = k => new Set(arr(s.不出图 && s.不出图[k]).map(str)), noC = noImg('人物'), noP = noImg('道具');
      const hung = (cat, n) => [...imgFiles].some(f => (byFile.get(f) || []).some(([c, m]) => c === cat && m === n));   // 挂着它的图
      const curImgFiles = new Set(segImgs);
      for (const r of charRows) if (curChar.has(str(r.名))) for (const f of arr(r.资产)) curImgFiles.add(normPath(f));
      for (const r of propRows) if (curProp.has(str(r.名))) for (const f of arr(r.资产)) curImgFiles.add(normPath(f));
      castBroken = [...人物].some(n => !curChar.has(n) || (noC.has(n) && hung('人物', n))) || [...道具].some(n => !curProp.has(n) || (noP.has(n) && hung('道具', n)))
        || [...场景].some(n => !scSet.has(n)) || [...imgFiles].some(f => !curImgFiles.has(f));
    }
    return { known, 人物, 道具, 场景, files, castBroken, place: pl };
  }
  const hasScene = (scope, n) => scope.场景.has(str(n)) || scope.场景.has(scope.place(n));

  /* 这一样改动算不算这一条的：图认到文件或本名；场景的字（场景描述、描写）同一个地方的变体也算（武当山脚集市_人散后 共用 武当山脚集市 的场景描述） */
  function matchEdit(edit, scope) {
    if (!edit) return false;
    if (!scope || !scope.known) return true;
    if (edit.改了 === '出场') return !!scope.castBroken;
    const cat = KIND[edit.类别] || edit.类别, name = str(edit.名称);
    if (edit.改了 === '图') {
      if (edit.文件 && scope.files.has(normPath(edit.文件))) return true;
      return cat === '人物' ? scope.人物.has(name) : cat === '道具' ? scope.道具.has(name) : cat === '场景' && hasScene(scope, name);
    }
    if (edit.改了 === 'GEO底稿' || cat === '场景') return [...scope.场景].some(sc => sceneMatch(sc, name) || sceneMatch(sc, scope.place(name)));
    return cat === '人物' ? scope.人物.has(name) : cat === '道具' && scope.道具.has(name);
  }
  const forPrompt = (edits, scope) => (Array.isArray(edits) ? edits : []).filter(e => matchEdit(e, scope));

  /* 资产格子（assetsOf）里哪几张图算这一条用到的（assetCheckTime 用） */
  function matchItem(it, scope) {
    if (!it || it.类别 === '关键帧') return false;
    if (!scope || !scope.known) return true;
    if (it.at && scope.files.has(normPath(it.at))) return true;
    const cat = KIND[it.类别] || it.类别, name = str(it.名称);
    return cat === '人物' ? scope.人物.has(name) : cat === '道具' ? scope.道具.has(name) : cat === '场景' && hasScene(scope, name);
  }

  /* 同一版提示词、同一批改动只自动对一次（asset-sync.js） */
  function editSig(promptMtime, edits) {
    const parts = (Array.isArray(edits) ? edits : []).map(e => [e.类别 || '', e.名称 || '', e.改了 || '', Math.floor(num(e.时间))].join('/')).sort();
    return Math.floor(num(promptMtime)) + '|' + parts.join(';');
  }

  /* 资产格子（页面 assetsOf 给的）各是什么时候改的。look(it)：这一格的字（页面 wordOf 给的：txtOnly、txt、hasTxt、geo、hasGeo），没有给 null；
     time(文件)：文件的修改时间。关键帧不算（它只管挂了它的那一条，另有一套）；AI 另外列的（own 是假）不算 */
  function editsOf(items, look, time) {
    const out = [];
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || !it.own || it.类别 === '关键帧') continue;
      const w = look ? look(it) : null, cat = (w && w.cat) || KIND[it.类别] || it.类别, name = (w && w.name) || it.名称;
      const add = (改了, 文件) => { const t = num(time(文件)); if (t) out.push({ 类别: cat, 名称: name, 改了, 时间: t, 文件 }); };
      if (w && w.txtOnly) { if (w.hasTxt) add('文字描写', w.txt); continue; }
      if (it.at) add('图', it.at);
      if (w && w.geo && w.hasGeo) add('GEO底稿', w.geo);
    }
    return out;
  }
  /* 出场的人物、道具那一行：rows [{ 类别, 名称, 改, 描写改, 描写 }]（时间是毫秒）。描写改了带上新的描写；那一行后来又动过（图、音色）另算一样 */
  function rowEdits(rows) {
    const out = [];
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r || !str(r.名称)) continue;
      const a = num(r.改), d = num(r.描写改);
      if (d) out.push({ 类别: r.类别, 名称: str(r.名称), 改了: '描写', 时间: d, 字: str(r.描写) });
      if (a > d + 999) out.push({ 类别: r.类别, 名称: str(r.名称), 改了: '图或音色', 时间: a });
    }
    return out;
  }
  /* since 以后改的：同一样同一种只留最后一回，按先后排 */
  function after(parts, since) {
    const t = num(since), best = new Map();
    for (const p of Array.isArray(parts) ? parts : []) {
      if (!p || num(p.时间) <= t + 999) continue;
      const k = p.类别 + '/' + p.名称 + '/' + p.改了, o = best.get(k);
      if (!o || p.时间 > o.时间) best.set(k, p);
    }
    return [...best.values()].sort((a, b) => a.时间 - b.时间);
  }
  /* 一句话说改了哪几样：「洪七公、竹棍的文字描写；破庙的场景描述；换了出场的」 */
  function say(list, max) {
    const m = max || 6, groups = new Map();
    for (const p of Array.isArray(list) ? list : []) {
      if (!groups.has(p.改了)) groups.set(p.改了, []);
      const ns = groups.get(p.改了);
      if (p.名称 && !ns.includes(p.名称)) ns.push(p.名称);
    }
    return [...groups].map(([k, ns]) => k === '出场' ? '换了出场的' : (ns.length > m ? ns.slice(0, m).join('、') + '等 ' + ns.length + ' 样' : ns.join('、')) + '的' + SAY[k]).join('；');
  }
  /* 这一场现在出场的（「换了出场的」那一样写进批注用）。items、look 同 editsOf；full(文件)：AI 打得开的路径（页面给 E:\ 开头的）。
     一类一行：「人物：洪七公（图 项目/…/洪七公.png）、竹棍（只用文字，文字描写 项目/…）」。关键帧、AI 另外列的不算 */
  function castText(items, look, full) {
    const f = full || (x => x), rows = new Map([['人物', []], ['道具', []], ['场景', []]]);
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || !it.own || it.类别 === '关键帧') continue;
      const w = look ? look(it) : null, cat = KIND[it.类别] || it.类别, txt = w && w.hasTxt ? '，文字描写 ' + f(w.txt) : '';
      const how = it.文字 ? '文字写的：' + str(it.文字) + txt : it.只字 ? '只用文字' + (txt || '，还没写文字描写') : it.at ? '图 ' + f(it.at) : str(it.状态) || '还没有图';
      if (!rows.has(cat)) rows.set(cat, []);
      rows.get(cat).push(str(it.名称) + (it.sub && !KIND[it.类别] ? '·' + it.sub : '') + '（' + how + '）');   // 人物、道具那一行的 sub 是哪个样子；这一段的图 sub 写的是「这一段的」，不带
    }
    return [...rows].filter(([, xs]) => xs.length).map(([k, xs]) => k + '：' + xs.join('、')).join('\n');
  }
  /* 人物、道具那一行现在的图和音色（「图或音色」那一样写进批注用）。e：流水线.json 里那一行 */
  function rowText(e, full) {
    const f = full || (x => x), imgs = e && Array.isArray(e.资产) ? e.资产.filter(Boolean) : [];
    return ['图：' + (imgs.length ? imgs.map(f).join('、') : '没有'), ...(e && typeof e.音色 === 'string' ? ['音色：' + (e.音色 ? f(e.音色) : '不用')] : [])].join('\n');
  }
  /* 批注里一样一段的头一句 */
  function headOf(p) {
    if (p.改了 === '出场') return '这一场出场的（换过了，现在的）';
    const who = p.类别 ? p.类别 + '「' + p.名称 + '」' : p.名称;
    return who + (p.改了 === '图' ? '的图（换过了，打开看现在这张）' : p.改了 === '图或音色' ? '那一行的图或音色（换过了，现在的）' : '的' + SAY[p.改了] + '（现在的）');
  }
  /* 批注「整体」那一段：MARK 开头，说怎么改，一样一段（缩进两格：底稿里的「## 」不会被当成批注的段头）。list 里每一样带「字」：新字、图的路径、现在的样子，空的不写 */
  /* 11-17 第二版：第一版写「同一样各镜头写成一样」，AI 把长相整段抄进每个镜头、人名换成「他」，校对一下报了 15 处。改成：长相只改一处，镜头只改打架的词、写名字 */
  function general(list) {
    const xs = (Array.isArray(list) ? list : []).filter(p => p && SAY[p.改了] && str(p.字)), has = (...ks) => xs.some(p => ks.includes(p.改了));
    return [MARK + '。这一条写好以后，下面几样又改过。照新的对一遍，只改对不上的：',
      '- 人物、道具的长相、衣着、样子、颜色、材质：只改写它样子的那一行（挂了图的在素材句里，没挂图的在【主体与关系】里）。有图人物按人物短句写，只挑一两处好认的外貌，换图不改年龄、性格和嗓音。道具和纯文字描写照新的写全。',
      '- 场景里有什么、哪边是什么、什么时辰、光从哪来：改【主体与关系】最前面讲场景的那几行，和【基础设定】的光色基调。老稿把这些写在素材的场景句里、这回又要改到的：挪到【主体与关系】最前面，场景句只留这张图管什么、不要什么（场景只写一处）。',
      ...(has('图', '图或音色') ? ['- 换过的图：先打开下面写的那张图看；这一条写到它的样子，和新图对不上的照上面两条改。',
        '- 挂图照 sd25-pe：这一条镜头里看得见它、还没挂它的图的，挂上，编号接着往后编，登记进【素材登记】；素材里那一句写清图里要照的东西，装着东西的写上里面的。已经挂了的，那一句没写全的补上。'] : []),
      ...(has('出场') ? ['- 换了出场的：只看这一条已经写到的人物、道具、场景，现在不出场了、改成只用文字了的照现在的改；这一条没写到的不加。'] : []),
      '- 【事件脚本】：只改和新的打架的词（颜色、时辰、东西不对），不把长相、衣着、场景描写抄进镜头。镜头里指人写名字，不写他、她（台词、旁白里的照原文）。',
      '- 已经挂的 @图片、@视频、@音频，编号和文件不动。别的一字不动。都对得上，就回一个空列表 []。',
      ...xs.map((p, i) => (i + 1) + '. ' + headOf(p) + '：\n' + str(p.字).split(/\r?\n/).map(l => '  ' + l).join('\n'))].join('\n');
  }
  /* 写进批注文件的整份 Markdown。Core：公用/核心.js（notesToMd、parseNotes）；o：{ title, file, list, old：原来的批注（没有给 ''） }。
     原来人写的批注照留（逐条的、整体的都留）；原来是这里写过的整体，换成新的 */
  function noteMd(Core, o) {
    const old = o.old ? Core.parseNotes(o.old) : { general: '', items: [] };
    const keep = old.general && !isAuto(old.general) ? old.general : '';
    return Core.notesToMd({ title: o.title, file: o.file, general: general(o.list) + (keep ? '\n\n' + keep : ''), items: old.items });
  }
  const isAuto = md => str(md).includes(MARK);
  /* 这份批注只有这里写的整体、没有人写的逐条：AI 回 [] 就是都对得上（本机服务照这个不改字、只更新时间） */
  const onlyAuto = md => isAuto(md) && !/^##\s*\d+/m.test(String(md || ''));
  return Object.freeze({ MARK, SAY, editsOf, rowEdits, after, say, castText, rowText, general, noteMd, isAuto, onlyAuto, sceneMatch, promptScope, matchEdit, forPrompt, matchItem, editSig });
});

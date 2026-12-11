/* ============================================================
   即梦视频模型（2026-12-11 他要：「批准出片」的模型下拉要全，以后自己能更新）
   清单：公用/即梦视频模型.json，存的是即梦命令行 `model ls --type video` 回的 items（原样，一个字不改），加上什么时候拉的。
   「批准出片」弹窗里模型旁边的「更新」，叫本机服务照即梦现在的重拉一遍（annotate-live/jm-models.js，不花积分）。
   这里只管读这份清单：页面上叫什么、能怎么出（清晰度、秒数、比例、提示词多长、能挂几样素材）、这一条收不收。
   出片弹窗（流水线/出片模型.js）、出片任务书（jobs.js）、流水线出片（jm-video.js 照出片时现拉的清单再核一遍）同一套。
   测试：通用工具/测试/即梦模型_测试.cjs
   ============================================================ */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JmModels = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const SAY = { image: '图', video: '视频', audio: '音频' };
  const KIND = { 图片: 'image', 视频: 'video', 音频: 'audio' };
  const RATIO = { '16:9': '横屏 16:9', '9:16': '竖屏 9:16' };
  const low = v => String(v).toLowerCase();
  const num = v => v == null || v === '' || !isFinite(+v) ? null : +v;
  /* 页面上的叫法：去掉开头的「即梦 」，「(样片模式)」写成「样片」——Seedance 2.5 样片、Seedance 2.5、HappyWan Prime、影灵4.0……
     以前写死的五个叫法（Seedance 2.5 样片、2.5、2.0 mini、2.0 VIP、HappyWan）照这样算出来一字不差，老的出片计划还认得上 */
  const nameOf = m => String((m && (m.displayName || m.model)) || '').replace(/^即梦\s*/, '').replace(/\s*[（(]样片模式[)）]\s*$/, ' 样片').trim();
  /* 认得出的清单：命令行原样的回话、{ items }、或者就是那一串；只留视频模型 */
  function itemsOf(d) {
    const x = Array.isArray(d) ? d : d && (d.items || d.models || (d.data && (d.data.items || d.data.models)));
    return Array.isArray(x) ? x.filter(m => m && typeof m.model === 'string' && m.model && Array.isArray(m.modes) && (!m.type || m.type === 'video')) : [];
  }
  /* 清单文件读出来：{ 更新于, items }；不像清单（坏了、一个模型也没有）回 null */
  function parse(text) {
    let d;
    try { d = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return null; }
    const items = itemsOf(d);
    return items.length ? { 更新于: (d && d.更新于) || '', items } : null;
  }
  /* 下拉里的几项 { 名, 模型（即梦的型号）, 组, m }：Seedance 一组，版本新的在前，同一版样片打头、短名字在前（2.5 样片、2.5、2.5 Flash、2.0 VIP……）；
     别家一组照名字（英文在前，数字照大小）；两个模型叫法一样的，名字后面带上型号 */
  function list(items) {
    const all = itemsOf(items).map(m => ({ 名: nameOf(m), 模型: m.model, 组: /^Seedance\b/i.test(nameOf(m)) ? 'Seedance' : '别家', m }));
    const seen = {};
    for (const x of all) seen[x.名] = (seen[x.名] || 0) + 1;
    for (const x of all) if (seen[x.名] > 1) x.名 += '（' + x.模型 + '）';
    const abc = (a, b) => a.名.localeCompare(b.名, 'en', { numeric: true, sensitivity: 'base' });
    const ver = x => +((/\d+(?:\.\d+)?/.exec(x.名) || [0])[0]), draft = x => /样片/.test(x.名) ? 0 : 1;
    const sd = (a, b) => ver(b) - ver(a) || draft(a) - draft(b) || a.名.length - b.名.length || abc(a, b);
    return [...all.filter(x => x.组 === 'Seedance').sort(sd), ...all.filter(x => x.组 !== 'Seedance').sort(abc)];
  }
  /* 找这个模型：页面上的叫法、即梦的型号、别名都认；找不到回 null */
  function find(items, key) {
    const k = low(key == null ? '' : key).trim();
    if (!k) return null;
    const hit = list(items).find(x => low(x.名) === k);
    return hit ? hit.m : itemsOf(items).find(m => low(m.model) === k || (m.aliases || []).some(a => low(a) === k)) || null;
  }
  /* 这个模型这种出法（m2v 挂素材、t2v 纯文字）的规格；没有这种出法回 null。
     清晰度：小写（页面、任务书都这么写）；原样：即梦的写法（HappyWan 480P、Seedance 480p）；秒数 { min, max, values }（values：只能挑那几个）；
     比例；字数：提示词最多几个字（0＝没说）；素材 { max, 各样: { image: 50, … }（null＝没说）, need: 挂素材时至少要有其中一样 } */
  function spec(m, mode) {
    const md = m && (m.modes || []).find(x => x && (x.name || x.mode) === mode);
    if (!md) return null;
    const fl = k => (md.flags || []).find(x => x && x.flag === '--' + k) || {};
    const r = fl('resolution'), d = fl('duration'), rf = md.references || {};
    const dv = Array.isArray(d.values) ? d.values.map(Number).filter(n => isFinite(n)) : [];
    return {
      清晰度: (r.values || []).map(low), 原样: (r.values || []).map(String),
      秒数: dv.length ? { min: Math.min(...dv), max: Math.max(...dv), values: dv } : { min: num(d.min), max: num(d.max), values: null },
      比例: (fl('ratio').values || []).map(String), 字数: num(fl('prompt').maxLength) || 0,
      素材: { max: num(rf.max), 各样: Array.isArray(rf.types) && rf.types.length ? Object.fromEntries(rf.types.filter(t => t && t.mediaType).map(t => [t.mediaType, num(t.max)])) : null,
        need: Array.isArray(rf.requireAnyOfTypes) ? rf.requireAnyOfTypes : [] },
    };
  }
  /* 挂了几样素材：['@图片1', '@视频1', …] → { total: 2, image: 1, video: 1 }（同一个编号只算一回） */
  function countOf(refs) {
    const n = { total: 0 };
    for (const r of new Set(refs || [])) { const k = KIND[(/^@(图片|视频|音频)\d+$/.exec(String(r)) || [])[1]]; if (k) { n[k] = (n[k] || 0) + 1; n.total++; } }
    return n;
  }
  /* 收不收这一条：回一句为什么不收（开头是模型名；弹窗下拉里去掉模型名，写在括号里），收回空。
     o：名（说的时候用，没给照 nameOf）、n（挂了几样素材，countOf；没挂是 { total: 0 }，就是纯文字出）、字数、比例、清晰度、秒数——没给的那几样不核 */
  function gap(m, o = {}) {
    const nm = o.名 || nameOf(m), n = o.n || { total: 0 };
    if (!m) return '即梦现在没有「' + nm + '」这个模型';
    const s = spec(m, n.total ? 'm2v' : 't2v');
    if (!s) return nm + ' 不能' + (n.total ? '挂素材' : '纯文字') + '出片';
    if (o.清晰度 != null && s.清晰度.length && !s.清晰度.includes(low(o.清晰度))) return nm + ' 只出 ' + s.清晰度.join('、');
    const d = s.秒数, t = o.秒数 == null ? null : +o.秒数;
    if (t != null && (d.values ? !d.values.includes(t) : (d.min != null && t < d.min) || (d.max != null && t > d.max))) return nm + ' 只能出 ' + (d.values ? d.values.join('、') : (d.min != null ? d.min : 1) + '～' + (d.max != null ? d.max : '')) + ' 秒';
    if (o.比例 && s.比例.length && !s.比例.includes(String(o.比例))) return nm + ' 出不了' + (RATIO[o.比例] || o.比例);
    if (o.字数 && s.字数 && o.字数 > s.字数) return nm + ' 最多收 ' + s.字数 + ' 字的提示词（这一份 ' + o.字数 + ' 字）';
    if (n.total) {
      const f = s.素材;
      for (const k of ['image', 'video', 'audio']) {
        if (!n[k]) continue;
        const mx = f.各样 ? f.各样[k] : null;
        if ((f.各样 && mx === undefined) || mx === 0) return nm + ' 不收' + SAY[k];
        if (mx != null && n[k] > mx) return nm + ' 最多挂 ' + mx + ' 个' + SAY[k];
      }
      if (f.max != null && n.total > f.max) return nm + ' 最多挂 ' + f.max + ' 个素材';
      if (f.need.length && !f.need.some(k => n[k])) return nm + ' 挂素材时至少要挂' + f.need.map(k => SAY[k] || k).join('或');
    }
    return '';
  }
  /* 清晰度照即梦自己的写法发：HappyWan 写 480P，Seedance 写 480p；清单里没有照原样 */
  const resName = (m, mode, r) => { const s = spec(m, mode), i = s ? s.清晰度.indexOf(low(r)) : -1; return i >= 0 ? s.原样[i] : String(r); };
  /* 画布上视频节点名里写哪个模型（第1-1段｜4-6｜样片480p｜10秒）：样片写「样片」；Seedance 2.5、2.0 mini、2.0 VIP 照以前不写（画布上同名的草稿还认得上）；
     别的写模型名，去掉空格（HappyWan480p、HappyWanPrime720p） */
  const tagOf = name => /样片/.test(name) ? '样片' : /^Seedance (2\.5|2\.0 mini|2\.0 VIP)$/.test(name) ? '' : String(name || '').replace(/\s+/g, '');
  return Object.freeze({ nameOf, itemsOf, parse, list, find, spec, countOf, gap, resName, tagOf });
});

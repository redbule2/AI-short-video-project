/* 稿子里的称谓对的是哪几份素材：从素材那几句里认。
 * 2026-11-26 他要：素材挂上了名字，后面的字里（主体与关系、事件脚本……）光标停到这个名字上就出小图。
 *   「我军士兵对应@图片8，只采用……」「山顶观测站参考@图片4，只采用……」        称谓 → 这一张（主图）
 *   「@图片1用于咖啡师的五官、短发和棕色围裙，不采用图片背景。」                  称谓 → 这一张
 *   「我军士兵的军装参考@图片1……」「@图片8、@图片1共同定义我军士兵这一群人……」   补给已经认出的称谓，排在主图后面
 * 关键帧、白模那几句不是称谓，不认。
 * fromLines(素材那几行) → [{ name, refs: ['@图片8', '@图片1'] }]
 * spots(一段字, 名字们) → [{ s, e, name }]：名字在这段字里的位置，长的先占、不重叠，照先后排
 * 用的地方：通用工具/项目管理_写稿试用.html（画虚线、光标停上去出小图）。测试：通用工具/测试/素材名字_测试.cjs
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MatNames = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const R = '@(?:图片|视频|音频)\\s*[0-9]+';
  const OWN_WAY = /首帧|尾帧|关键帧|第[一二三四五六七八九十0-9]+帧|白模/;
  const BAD = /[，。；：、,.;:{}<>〔〕（）()\s@【】「」]/;
  const okName = n => n.length >= 2 && n.length <= 12 && !BAD.test(n);
  const refsIn = t => (String(t).match(new RegExp(R, 'g')) || []).map(r => r.replace(/\s+/g, ''));
  const USE = new RegExp('^(' + R + ')用于(.+?)的'), MAP = new RegExp('^([^@，。；：]+?)(对应|参考)(' + R + ')');
  const SAME = new RegExp('^((?:' + R + '[、，,和及与\\s]*)+)共同定义(.+?)(?:[：:，,；;。]|$)');
  const bare = s => s.replace(/^同一(?:个|位|名|把|只|辆|艘|架|群|身|张)?/, '');   // 「共同定义同一把旧木椅」里的称谓是旧木椅

  function fromLines(lines) {
    const got = new Map(), later = [];
    const add = (name, refs) => { if (!okName(name)) return; const a = got.get(name) || []; for (const r of refs) if (!a.includes(r)) a.push(r); got.set(name, a); };
    for (const line of Array.isArray(lines) ? lines : []) {
      const t = String(line == null ? '' : line).trim();
      if (!t || /^【[^】]*】$/.test(t) || OWN_WAY.test(t)) continue;
      let m;
      if ((m = USE.exec(t))) add(m[2].trim(), refsIn(m[1]));
      else if ((m = SAME.exec(t))) later.push([bare(m[2].trim()), refsIn(m[1])]);
      else if ((m = MAP.exec(t))) { const s = m[1].trim(); if (m[2] === '对应' || !s.includes('的')) add(s, refsIn(m[3])); else later.push([s, refsIn(m[3])]); }
    }
    for (const [s, refs] of later) {   // 补充的：归到已经认出的称谓上（「我军士兵握刀的姿势」归「我军士兵」）；还没有的，拿「的」前面那一截当称谓
      const known = [...got.keys()].filter(n => s.startsWith(n)).sort((a, b) => b.length - a.length)[0];
      add(known || (s.includes('的') ? s.slice(0, s.indexOf('的')) : s), refs);
    }
    return [...got].map(([name, refs]) => ({ name, refs }));
  }
  function spots(text, names) {
    const t = String(text == null ? '' : text), out = [], taken = [];
    const list = [...new Set((Array.isArray(names) ? names : []).map(String).filter(Boolean))].sort((a, b) => b.length - a.length);
    for (const name of list) for (let i = t.indexOf(name); i >= 0; i = t.indexOf(name, i + name.length)) {
      const e = i + name.length;
      if (taken.some(x => i < x.e && e > x.s)) continue;
      taken.push({ s: i, e }); out.push({ s: i, e, name });
    }
    return out.sort((a, b) => a.s - b.s);
  }
  return Object.freeze({ fromLines, spots });
});

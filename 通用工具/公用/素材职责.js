/* 素材那几块只写「哪份素材管什么、不要什么」（sd25-pe「4. 建立素材职责和主体映射」）。
 * 2026-11-26 他定：整个流水线不许再把戏补进素材句。AI 交稿时程序先查一遍，不合格的打回去重写。
 * 程序看得出的查三样，只查 sd2.5PE 稿：
 *   tail  素材句后面多出来的半句（站位、在做什么）：分号、句号后面的，不是「只采用」「不采用」「只属于」「全程只有一台」这类、也没在说这张图的
 *   bare  素材块里没挂素材的行（没图的样子、场景空间、开场站位）
 *   av    【动作与声音】里没有视频、录音（这一组只放它们管什么）
 * 关键帧、白模、录音那几句有自己的写法（sd25-pe「关键帧锚点」「白模参考与渲染」、公用/音色.js），不查。
 * 【主体与关系】写不写不查：官方是用得上才写（「只保留当前任务需要的段落」），素材分没分组都一样。
 *   归谁、有几个可以留在道具那一句里（官方多素材的例子：「便携记录仪对应@图片3，只属于巡检员，全程只有一台。」）。
 * 用的地方：annotate-live/jobs.js（写提示词、按批注改提示词）、pe-finish.js（交给 AI 写完）。
 * 测试：通用工具/测试/素材职责_测试.cjs
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RefDuty = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const PE_MARKS = ['【生成目标】', '【基础设定】', '【主体与关系】', '【事件脚本】', '【保持一致】'];
  const GROUPS = ['【人物】', '【道具】', '【场景】', '【动作与声音】'];   // 素材多于五份时的分组
  const BLOCKS = ['【参考素材职责】', ...GROUPS];
  const REF = /@(?:图片|视频|音频)\s*[0-9]+/, AV = /@(?:视频|音频)\s*[0-9]+/;
  const OWN_WAY = /首帧|尾帧|关键帧|第[一二三四五六七八九十0-9]+帧|白模/;   // 关键帧、白模那几句
  const SWAP = /不(?:互相)?交换/;   // 「两人的外貌、服装、动作、站位和台词不互相交换。」
  const NOTE = /^[（(][^（）()]*[）)][。.]?$/;   // 整行一个括号的说明：「（这一段还没有资产图）」
  /* 分号、句号后面还算职责的半句：采用什么、不采用什么、归谁、一共几个（只这一句、不带别的），在说这张图，或者写明这一样照事件脚本 */
  const DUTY = /^(?:只|仅|不)采用|^不(?:参考|沿用|照搬)|^(?:只|仅|都)(?:属于|归|在[^，。；]*手[里中上])|^(?:全程|全片|这一条|这一镜)?(?:只有|共有?|一共)[^，。；]{1,12}$|^每[^，。；]{1,6}[一二两三四五六七八九十0-9]+[^，。；]{1,3}$|共同定义|(?:这张|这幅|该|此)图|图(?:里|上|中|内|片)|@(?:图片|视频|音频)\s*[0-9]+|照(?:事件脚本|文字)/;
  const COUNT = /副本|各不相同|不重复|来回重复|成片[里中]|一共|只有|同一[个位名群]/;   // 「共同定义」那一句后面说人数、说不是复制的
  const headOf = line => { const t = String(line).trim().replace(/\s+/g, ''); return /^【[^】]+】$/.test(t) ? t : ''; };
  const short = (t, n = 30) => (t.length > n ? t.slice(0, n) + '…' : t);
  const flat = t => String(t == null ? '' : t).replace(/\s+/g, '');
  /* 每一样怎么改（同一样只说一遍，后面列是哪几句） */
  const HOW = {
    tail: '素材句只写哪份素材管什么、不要什么（归谁、一共几个可以带一句），后面多出来的半句不算（是样子就并进前面管什么的那一串里，是规模、站位、空间就挪到【主体与关系】，是动作就挪到【事件脚本】）',
    bare: '素材那几块里有没挂素材的行（样子、人数、站位、空间写进【主体与关系】，动作、声音写进【事件脚本】）',
    av: '【动作与声音】只放视频、录音管什么：这一条没挂视频、录音，这一组不写；里面讲动作怎么发生的挪到【事件脚本】，讲整体质感的并进【基础设定】',
  };

  /* 给一份稿，回哪几处不对：[{ code, sec 哪一块, line 整行, part 不对的那半句, msg 说给 AI 听的话 }] */
  function check(text) {
    const whole = String(text == null ? '' : text);
    const lines = (whole.charCodeAt(0) === 0xFEFF ? whole.slice(1) : whole).split(/\r\n|\n|\r/);
    const heads = lines.map(headOf);
    if (!heads.some(h => PE_MARKS.includes(h))) return [];   // 旧格式的稿不查
    const out = [], add = (code, sec, line, part) => out.push({ code, sec, line, part, msg: HOW[code] + (part ? '：' + (code === 'bare' ? sec : '') + '「' + short(part) + '」' : '') });
    let sec = '', rows = [];
    const flush = () => {
      if (!BLOCKS.includes(sec)) return;
      const body = rows.filter(Boolean);
      if (sec === '【动作与声音】' && !body.some(r => AV.test(r))) { if (body.length) add('av', sec, '', ''); return; }
      for (const row of body) {
        if (OWN_WAY.test(row) || AV.test(row) || NOTE.test(row)) continue;
        if (!REF.test(row)) { if (!SWAP.test(row)) add('bare', sec, row, row); continue; }
        const parts = row.split(/[；;。]/).map(p => p.trim()).filter(Boolean);
        /* 「……共同定义这一群人：」后面：成片里是几个人、不是复制出来的可以写（sd25-pe：声明共同定义同一实体，不生成多个副本，并明确成片中的实体数量）；站位、在做什么不行 */
        const same = /共同定义/.test(row), ok = p => DUTY.test(p) || (same && COUNT.test(p));
        const m = /共同定义[^：:]*[：:](.+)$/.exec(parts[0] || '');
        if (m && !ok(m[1])) add('tail', sec, row, m[1].trim());
        for (const p of parts.slice(1)) if (!ok(p)) add('tail', sec, row, p);
      }
    };
    lines.forEach((line, i) => {
      if (heads[i]) { flush(); sec = heads[i]; rows = []; return; }
      const t = line.trim(), prev = rows[rows.length - 1];
      /* 一段话折成几行的（上一行停在逗号、分号、顿号、冒号上）先接回一段 */
      if (t && prev && /[，；：、]$/.test(prev) && !/^@|^[^，。；：、]{0,12}(?:对应|参考)@/.test(t)) rows[rows.length - 1] = prev + t;
      else rows.push(t);
    });
    flush();
    return out;
  }
  const keyOf = x => x.code + '|' + x.part;
  /* 这一回新出的毛病：改以前就有的不算（按批注改只动批注说到的地方，老毛病不逼着一起改）；
     said：人写的批注——整行照抄在批注里的，是人自己要这么写，也不算 */
  function fresh(after, before, said) {
    const old = new Set(check(before).map(keyOf)), dict = flat(said);
    return check(after).filter(x => !old.has(keyOf(x)) && !(x.line && dict.includes(flat(x.line))));
  }
  /* 说给 AI 听：同一样只说一遍怎么改，后面列是哪几句，一样最多列 n 句 */
  function say(list, n = 3) {
    const by = new Map();
    for (const x of list) by.set(x.code, [...(by.get(x.code) || []), x.part].filter(Boolean));
    return [...by].map(([code, ps]) => HOW[code] + (ps.length ? '：' + ps.slice(0, n).map(p => '「' + short(p) + '」').join('') + (ps.length > n ? ' 等 ' + ps.length + ' 处' : '') : '')).join('；');
  }
  return Object.freeze({ check, fresh, say, BLOCKS, GROUPS });
});

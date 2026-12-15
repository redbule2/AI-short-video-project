/* 人物素材写成简短的人物介绍，其他素材写清参考范围。
 * 2026-11-26 他定：整个流水线不许再把戏补进素材句。AI 交稿时程序先查一遍，不合格的打回去重写。
 * 只查 sd2.5PE 稿：
 *   person 交稿时传入人物名单，查人物图和录音是否还在套用旧句式。单独核对其他规则时不要求老稿改版。
 *   tail  素材句后面多出来的半句（站位、在做什么）：分号、句号后面的，不是「只采用」「不采用」「只属于」「全程只有一台」这类、也没在说这张图的
 *   bare  素材块里没挂素材的行（没图的样子、场景空间、开场站位）
 *   av    【动作与声音】里没有视频、录音（这一组只放它们管什么）
 *   scene 场景句里写了哪边是什么、从哪往哪看（2026-12-05 他定：场景只写一处，【主体与关系】最前面的方向、锚点、要用的场地）
 *   same  同一个场景挂了几张图，素材里没有一句点明它们是同一个场景（2026-12-06 他定；
 *         sd25-pe「多份素材共同定义同一实体时必须显式说明」，官方 2.0 指南「多素材同主体……应统一绑定」，主体含场景）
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
  /* 场景句：【场景】组里挂图的句子，和不分组时讲场景、空间、布局的句子。只说这张图管什么、不要什么；
     方位话（哪边是什么、从哪往哪看）不写在这里。场景名（「〔场景名〕朝东参考@图片N」里 @ 前面的）和「不采用……」那半句不看 */
  const SCENE_ROW = /场景|空镜|空间|布局/;
  const WHERE = /[东南西北](?:头|侧|边|面|端|段|翼)|[左右](?:侧|边|手边)|[左右正][前后]方|远处|近处|尽头|纵深|(?:往|朝|向)[^，。；、]{0,12}(?:看|拍)|从[^，。；、]{1,16}(?:看|拍)/;
  const sceneBody = row => row.replace(/^[^@，。；]*?(?:参考|对应)(?=@图片)/, '').replace(/^@图片\s*[0-9]+用于.*?的(?=空间|布局)/, '');
  const whereIn = row => sceneBody(row).split(/[，,；;。]/).map(p => p.trim()).some(p => p && !/^不/.test(p) && WHERE.test(p));
  /* 同一个场景的几张图：场景名去掉说哪一面的话（「朝东」「朝西反打」「反方向」「（俯视）」）以后一样的算同一个场景。
     名字不一样的程序认不出是不是同一处，不管（宁可漏、不错点） */
  const VIEW = /(?:[（(][^（）()]*[）)]|朝[东南西北]+|[正反背侧][面向]|反打|反方向|另一[头侧面边]|全景|远景|近景|俯视|俯瞰|细节|局部)+$/;
  const sceneName = row => { const m = /^([^@，。；]*?)(?:参考|对应)@图片/.exec(row) || /^@图片\s*[0-9]+用于(.+)的(?:空间|布局)/.exec(row.split(/[，,；;。]/)[0]); return m ? m[1].trim().replace(VIEW, '').replace(/的$/, '') : ''; };
  const picsOf = row => (row.match(/@图片\s*[0-9]+/g) || []).map(s => s.replace(/\D/g, ''));
  const SAME = /同一|共同定义/;
  const headOf = line => { const t = String(line).trim().replace(/\s+/g, ''); return /^【[^】]+】$/.test(t) ? t : ''; };
  const short = (t, n = 30) => (t.length > n ? t.slice(0, n) + '…' : t);
  const flat = t => String(t == null ? '' : t).replace(/\s+/g, '');
  // 不分组时只认明确的称谓或人物外貌词，避免把「不采用图中人物」的场景、道具句也点出来。
  function oldPerson(sec, row, people) {
    const t = flat(row);
    if (!/(?:用于|只采用|仅采用|不采用)/.test(t)) return false;
    if (/^@音频\d+/.test(t)) return /^@音频\d+只?用于(?!.*旁白).+?的音色/.test(t);
    if (!/@图片\d+/.test(t)) return false;
    if (sec === '【人物】') return true;
    if (sec !== '【参考素材职责】') return false;
    const name = /^@图片\d+只?用于(.+?)的/.exec(t)?.[1] || /^([^@，。]+?)(?:对应|参考)@图片/.exec(t)?.[1];
    return !!name && (people.has(name) || /五官|发型|脸型|嗓音/.test(t.split(/[，,；;。]不采用/)[0]));
  }
  /* 每一样怎么改（同一样只说一遍，后面列是哪几句） */
  const HOW = {
    person: '人物素材直接写人，去掉用途和排除项。例「爸爸对应@图片1，四十来岁，短发蓝衫，嘴硬心软，嗓音低沉微哑。」不开口省掉嗓音，录音另写「爸爸参考@音频1的音色和口音，原话和说法照事件脚本。」',
    tail: '素材句不接戏。人物的年龄、外貌、性格和嗓音合成一句，规模、站位、空间挪到【主体与关系】，动作挪到【事件脚本】',
    bare: '素材那几块里有没挂素材的行（样子、人数、站位、空间写进【主体与关系】，动作、声音写进【事件脚本】）',
    av: '【动作与声音】只放视频、录音管什么：这一条没挂视频、录音，这一组不写；里面讲动作怎么发生的挪到【事件脚本】，讲整体质感的并进【基础设定】',
    scene: '场景只写一处：方向、锚点、场地在哪都写在【主体与关系】最前面；素材里的场景句只说这张图管什么、不要什么（「〔场景名〕参考@图片N，只采用空间、布局和光线，不采用图中人物。」），哪边是什么、从哪往哪看不写在这一句里',
    same: '同一个场景挂了几张图的，这几句后面要再加一句点明它们是同一个场景（「@图片4、@图片5共同定义〔场景名〕，是同一个场景。」）',
  };

  /* 给一份稿，回哪几处不对：[{ code, sec 哪一块, line 整行, part 不对的那半句, msg 说给 AI 听的话 }] */
  function check(text, names) {
    const people = names && new Set(names.map(flat));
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
        if (people && !OWN_WAY.test(row) && oldPerson(sec, row, people)) add('person', sec, row, row);
        if (OWN_WAY.test(row) || AV.test(row) || NOTE.test(row)) continue;
        if (!REF.test(row)) { if (!SWAP.test(row)) add('bare', sec, row, row); continue; }
        if ((sec === '【场景】' || (sec === '【参考素材职责】' && SCENE_ROW.test(row))) && whereIn(row)) add('scene', sec, row, row);
        const parts = row.split(/[；;。]/).map(p => p.trim()).filter(Boolean);
        /* 「……共同定义这一群人：」后面：成片里是几个人、不是复制出来的可以写（sd25-pe：声明共同定义同一实体，不生成多个副本，并明确成片中的实体数量）；站位、在做什么不行 */
        const same = /共同定义/.test(row), ok = p => DUTY.test(p) || (same && COUNT.test(p));
        const m = /共同定义[^：:]*[：:](.+)$/.exec(parts[0] || '');
        if (m && !ok(m[1])) add('tail', sec, row, m[1].trim());
        for (const p of parts.slice(1)) if (!ok(p)) add('tail', sec, row, p);
      }
      /* 同一个场景挂了几张图：一张一句以外，还要有一句点着这几张图说它们是同一个场景 */
      const byName = new Map();
      for (const row of body) {
        if (OWN_WAY.test(row) || AV.test(row) || NOTE.test(row) || !REF.test(row)) continue;
        if (sec !== '【场景】' && !(sec === '【参考素材职责】' && SCENE_ROW.test(row.split(/[，,]/)[0]))) continue;
        const name = sceneName(row);
        if (name) byName.set(name, [...(byName.get(name) || []), picsOf(row)]);
      }
      for (const [name, lists] of byName) {
        const pics = [...new Set(lists.flat())];
        if (lists.length < 2 || pics.length < 2) continue;
        const said = body.some(r => SAME.test(r) && pics.filter(n => new RegExp('@图片\\s*' + n + '(?![0-9])').test(r)).length >= 2);
        if (!said) add('same', sec, '', name);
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
  // 批注只换衣服颜色等细节时，同一编号原有的旧句式不算本次新增。
  const keyOf = x => x.code + '|' + (x.code === 'person' ? flat(x.line.match(REF)[0]) : x.part);
  /* 这一回新出的毛病：改以前就有的不算（按批注改只动批注说到的地方，老毛病不逼着一起改）；
     said：人写的批注——整行照抄在批注里的，是人自己要这么写，也不算 */
  function fresh(after, before, said, names) {
    const old = new Set(check(before, names).map(keyOf)), dict = flat(said);
    return check(after, names).filter(x => !old.has(keyOf(x)) && !(x.line && dict.includes(flat(x.line))));
  }
  /* 说给 AI 听：同一样只说一遍怎么改，后面列是哪几句，一样最多列 n 句 */
  function say(list, n = 3) {
    const by = new Map();
    for (const x of list) by.set(x.code, [...(by.get(x.code) || []), x.part].filter(Boolean));
    return [...by].map(([code, ps]) => HOW[code] + (ps.length ? '：' + ps.slice(0, n).map(p => '「' + short(p) + '」').join('') + (ps.length > n ? ' 等 ' + ps.length + ' 处' : '') : '')).join('；');
  }
  return Object.freeze({ check, fresh, say, BLOCKS, GROUPS });
});

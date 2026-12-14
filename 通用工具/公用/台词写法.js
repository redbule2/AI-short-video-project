/* 台词写法（2026-11-30 他定，审阅页十四块全同意）：唱歌、对话专用的视频提示词写法，照骑手困境第1-1段「只给台词、镜头交给模型」改。
   块名一个不变，还叫【事件脚本】，只是里面不写「镜头N：」，写三段：
     节奏：谁快谁慢、哪几句一句顶一句、最重那句被什么点着、哪里停一拍
     镜头原则：对话、唱歌各一套固定的十条，照抄；后面一行「轴线：」，要的话再一行「可以带到：」
     台词：（唱歌写「唱词：」）一句一行「01 谁（怎么说）：{原话}」；一定要的运镜、动作写在那一句下面「画面：……」，没写的交给模型
   最后照旧「声音包括……」。写稿状态.js 照样读写：这几行全在事件脚本「镜头前面那一段」（shotsPre）里，原样写回。
   秒数不让 AI 估：唱歌照唱段录音长度，对话照台词字数、每秒七个字（骑手困境量过：每秒超过八个字开始吞字、念错）。
   台词写法和分区、合并不来回换（意思会丢），要换就新写一条。
   用的地方：写稿页（公用/写稿交互.js）、提示词那一步（流水线/提示词.html）、本机服务（annotate-live/taici.js，接进 jobs.js、pe-finish.js）。
   测试：通用工具/测试/台词写法_测试.cjs、台词写法_任务测试.js */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Taici = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const KINDS = ['对话', '唱歌'];
  const HEAD = { 对话: '台词：', 唱歌: '唱词：' };
  const HOW = ['声音状态', '停顿方式', '重音位置', '句尾处理'];
  const SPOKEN = '谁（' + HOW.join('，') + '）：{原话}';
  const DELIVERY = '每句开口处写成「' + SPOKEN + '」。括号里依次写四个具体短语，中文逗号隔开。写出声音听起来怎样、在哪个字后停多久或一口气说完、重读哪个字或词、最后怎么收声。依剧情逐句设计，不写栏目名。例：爸爸（声音压低，“别怕”后停半拍，重读“爸”，“在”字轻轻落下）：{别怕，有爸在。}';
  const PER = 7;   // 对话每秒几个字
  /* 两套镜头原则（对话照骑手困境 1-1 的六条改，唱歌照药膳鸡门店 3 号稿的改），一字照抄进稿子 */
  const RULES = Object.freeze({
    对话: Object.freeze([
      '第一句一开口，镜头就动。',
      '换人说话、话锋一转、有人语塞，镜头就变一次。',
      '画面上始终有正在说话的人；听的人被这句话打中那一下，才拍他的反应。',
      '每次运动都有终点，到了就停稳。',
      '平静时慢而连贯，情绪顶上来时更果断。',
      '最重的那句落在说话人脸上：切近或推近。',
      '镜头可以停，但要有一张够大、在说话的脸，或一次明确的反应。',
      '宽景只用来重新交代人的位置。',
      '参考图是空间基准，不是固定机位。',
      '台词下面写了画面的，那一句照它拍。',
    ]),
    唱歌: Object.freeze([
      '第一句一开口，镜头就动。',
      '每到一句开头、一次换气、一个高音，镜头就变一次。',
      '唱歌的人是主角：单人镜头只拍正在唱的人，听的人在同框里拍。',
      '每次运动都有终点，到了就停稳。',
      '平稳的句子慢而连贯，唱到高处更果断。',
      '每句开头、高音和长音，都落在唱的人脸上，看清口型。',
      '离开唱的人只在换气处，半句以内，带完就回到脸上。',
      '以连贯的运动为主，少用硬切。',
      '参考图是空间基准，不是固定机位。',
      '唱词下面写了画面的，那一句照它拍。',
    ]),
  });
  const SHOT = /^镜头\s*[0-9０-９]+/;
  const LINE = /^([0-9０-９]{1,3})\s*([^\s：:{}（）()][^：:{}（）()]*?)\s*(?:[（(]([^）)]*)[）)])?\s*[：:]\s*(.*)$/;   // 01 谁（怎么说）：{原话}
  const SAY = /\{([^}]*)\}/g;
  const flat = s => String(s == null ? '' : s).replace(/\s+/g, '');
  const kindOk = k => KINDS.includes(k);

  /* 【事件脚本】那一块的行（去掉首尾空白、空行）；没有这一块给 null */
  function scriptLines(text) {
    let on = false, seen = false;
    const out = [];
    for (const raw of String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)) {
      const t = raw.trim(), h = flat(t);
      if (/^【[^】]+】$/.test(h)) { on = h === '【事件脚本】'; seen = seen || on; continue; }
      if (on && t) out.push(t);
    }
    return seen ? out : null;
  }
  /* 是不是台词写法：事件脚本里没有「镜头N」、有「台词：」或「唱词：」那一行 */
  function is(text) {
    const ls = scriptLines(text);
    return !!ls && !ls.some(l => SHOT.test(l)) && ls.some(l => l === HEAD.对话 || l === HEAD.唱歌);
  }
  const kindOf = text => (scriptLines(text) || []).includes(HEAD.唱歌) ? '唱歌' : '对话';
  /* 一句一句的台词：{ no 编号, who 谁, how 怎么说, says {} 里的原话, line 整行 }；「画面：」那一行记在上一句的 pic 里 */
  function linesOf(text) {
    const out = [];
    let on = false;
    for (const l of scriptLines(text) || []) {
      if (l === HEAD.对话 || l === HEAD.唱歌) { on = true; continue; }
      if (!on || /^声音包括/.test(l)) continue;
      if (/^画面[：:]/.test(l)) { if (out.length) out[out.length - 1].pic.push(l.replace(/^画面[：:]\s*/, '')); continue; }
      const m = LINE.exec(l);
      if (m) out.push({ no: m[1], who: m[2].trim(), how: (m[3] || '').trim(), says: [...m[4].matchAll(SAY)].map(x => x[1]), line: l, pic: [] });
    }
    return out;
  }
  /* 念出来的字数：{} 里的汉字、数字、字母（标点不算） */
  const count = text => linesOf(text).reduce((n, x) => n + x.says.join('').replace(/[^\p{L}\p{N}]/gu, '').length, 0);
  /* 整条几秒：唱歌给录音长度（秒）就照它，对话照字数每秒七个字；算不出给 null */
  function secs(text, audio) {
    if (kindOf(text) === '唱歌') return audio > 0 ? Math.ceil(audio) : null;
    const n = count(text);
    return n ? Math.max(1, Math.ceil(n / PER)) : null;
  }
  const numbered = kind => RULES[kindOk(kind) ? kind : '对话'].map((r, i) => (i + 1) + '. ' + r);
  /* 我来写的空稿：事件脚本里先放的样子（〔〕里的你来填，交给 AI 写完前要填好） */
  function skeleton(kind) {
    const k = kindOk(kind) ? kind : '对话', sing = k === '唱歌';
    return ['节奏：', sing ? '〔怎么唱：开头轻还是重、在哪越唱越投入、高音长音时什么样；听的人什么样〕' : '〔谁快谁慢；哪几句一句顶一句；最重那句被什么点着、身体怎么使劲、声音怎么往上冲；哪儿确实需要停顿〕',
      '镜头原则：', ...numbered(k), sing ? '轴线：〔镜头在哪一边；绕的话往哪边绕〕' : '轴线：〔机位始终在谁和谁连线的哪一边〕',
      HEAD[k], sing ? '01 〔谁〕（〔怎么唱〕）：{〔这一句的词〕}' : '01 〔谁〕（〔' + HOW.join('〕，〔') + '〕）：{〔原话〕}'];
  }
  /* 稿子合不合台词写法（AI 交的稿、交给 AI 写完前查）：给一串说给人听的毛病，没毛病给 [] */
  function check(text) {
    const ls = scriptLines(text), bad = [];
    if (!ls || !ls.length) return ['没有【事件脚本】，或者它还空着'];
    if (ls.some(l => SHOT.test(l))) bad.push('台词写法的事件脚本不写「镜头N：」');
    if (ls.some(l => /〔[^〕]*〕/.test(l))) bad.push('事件脚本里还有〔〕没填');
    for (const h of ['节奏：', '镜头原则：']) if (!ls.includes(h)) bad.push('少了「' + h + '」那一段（段名单独占一行）');
    const kind = kindOf(text);
    if (!ls.includes(HEAD.对话) && !ls.includes(HEAD.唱歌)) bad.push('少了「台词：」那一段（唱歌写「唱词：」，段名单独占一行）');
    const miss = RULES[kind].filter(r => !ls.some(l => flat(l).endsWith(flat(r))));
    if (miss.length) bad.push('镜头原则要把' + kind + '那十条一字照抄（少了「' + miss[0] + '」）');
    if (!ls.some(l => /^轴线[：:]/.test(l))) bad.push('镜头原则后面少了「轴线：」那一行');
    const xs = linesOf(text);
    if (!xs.length) bad.push('台词要一句一行，写成「01 ' + (kind === '唱歌' ? '谁（怎么唱）：{原话}' : SPOKEN) + '」');
    for (const x of xs) {
      if (!x.says.length) { bad.push('第 ' + x.no + ' 句的原话没放进 {}'); continue; }
      if (/[0-9０-９]/.test(x.says.join(''))) bad.push('第 ' + x.no + ' 句的数字要写成汉字');
    }
    if (!ls.some(l => /^声音包括/.test(l))) bad.push('事件脚本最后少了「声音包括……」那一行');
    return bad;
  }
  /* 给 AI 的任务书里那一节（写提示词、交给 AI 写完、按批注改、批注提示词共用） */
  function bookPart(kind) {
    const k = kindOk(kind) ? kind : '对话';
    const example = k === '唱歌' ? '谁（怎么唱）：{原话}' : SPOKEN;
    return ['## 台词写法（这一条是' + k + '，照它写；和上面「提示词格式」不一样的地方，以这里为准）',
      '1. 别的几块照「提示词格式」写。【事件脚本】不一镜一行、不写「镜头N：」，写三段，段名各占一行：「节奏：」「镜头原则：」「' + HEAD[k] + '」。',
      k === '唱歌' ? '2. 节奏：谁快谁慢；哪几句一句顶一句；最重那句被什么点着、身体怎么使劲、声音怎么往上冲；哪里停一拍；最后一句说完停一拍。'
        : '2. 节奏：默认明快。谁快谁慢，哪几句一句顶一句，最重那句被什么点着、身体怎么使劲、声音怎么往上冲。只在确有需要的地方停，结尾不固定多等一拍。',
      '3. 镜头原则：下面那十条一字照抄；接着一行「轴线：」写' + (k === '唱歌' ? '镜头在哪一边、绕的话往哪边绕' : '机位始终在谁和谁连线的哪一边') + '；可以带到的东西另写一行「可以带到：」，用不着不写。',
      '4. ' + HEAD[k] + '一句一行「01 ' + example + '」，编号两位、从 01 连着编；只有 {} 里的念出来，原话照剧本一字不改；数字写汉字；画外的话括号最前面加「画外，」。',
      '5. 一定要有的运镜、一定要看见的动作，写在那一句下面另起一行「画面：……」；没写画面的交给模型拍。一个人连着说、又没新事发生的，每句配一个画面。',
      '6. 最后一行照旧「声音包括……」：写明谁说（唱），没有旁白，无背景音乐，画面不显示字幕。',
      '7. 关键帧只挂首帧：「@图片N作为首帧。」放在素材最前（sd25-pe「首帧加其他参考」）；不挂每一镜的关键帧。',
      '8. 不写【秒数】：时长流水线自己算（唱歌照唱段录音的长度，对话照台词字数，每秒约七个字）。',
      '9. 批注、按批注改的时候：「原文」抄事件脚本里的一整行（节奏、镜头原则、台词、画面那几行都行），位置写「事件脚本」。',
      '', '镜头原则（' + k + '，一字照抄）：', ...numbered(k),
      '', '事件脚本的样子：', '【事件脚本】', '节奏：', '……', '镜头原则：', '1. ……（十条照抄）', '轴线：……', HEAD[k], '01 ' + example, '画面：……（用不着不写）', '02 ' + example, '声音包括……。'];
  }
  return Object.freeze({ KINDS, HEAD, PER, RULES, HOW, SPOKEN, DELIVERY, kindOk, scriptLines, is, kindOf, linesOf, count, secs, numbered, skeleton, check, bookPart });
});

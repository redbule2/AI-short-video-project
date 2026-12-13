'use strict';
/* ============================================================
   出片用哪种分镜写法（2026-11-30 他要：「生视频的时候，可以传合并提示词去生，可以选择是分区提示词还是合并提示词」）
   一条提示词的分镜两种都留着（公用/写稿分区.js）：提示词里放挑中的那种，另一种存在写稿资料「镜头信息」里（另一种、另一种据）。
   「批准出片」弹窗多一格「分镜写法」，默认是提示词里现在那种。挑另一种：出片前先把这一条整条换过去——和写稿页拨「合并｜分区」一样，
   原来那一版直接盖、不留历史记录（12-08 他定：没出片之前不存；存盘走 提示词.html 的 editDraft）；出的片和换好的字对得上，审片、另存看到的就是出片用的那一份。
   另一种还没写、旧了（写好以后又改过镜头）的不能挑，写明去写稿页点哪个按钮。
   11-30 晚他又要：「针对每条提示词，增加一个标签，能看明白是那种写法」——提示词那一步每一行（连前几版）摆一个写法标签（tag）。
   只提示词页用，要 公用/写稿状态.js 的 PromptDraft、公用/台词写法.js 的 Taici。测试 测试/出片写法_测试.cjs
   ============================================================ */
const ShotWay = (() => {
  const other = s => s === '合并' ? '分区' : '合并';
  const noOf = n => String(Number(n) || n);
  const LOOK = { 合并: '一镜写成一段话', 分区: '一镜分几栏写：机位、动作、台词……' };
  /* raw：提示词全文（带不带 BOM 都行）；side：写稿资料。自由模式、不是 PE 稿、还没镜头的给 null（弹窗不摆这一格）。
     给 { cur：提示词里现在那种, to：另一种, ok：另一种每一镜都有、都是照现在这版写的, lack、stale：缺的、旧了的镜头号,
          text：换成另一种以后的全文（ok 才有）, patch：写稿资料跟着换的几样（镜头信息、镜头写法、分镜稿） } */
  function of(raw, side) {
    const Z = PromptDraft.Zoned;
    side = side && typeof side === 'object' ? side : {};
    if (side.写法 === '自由' || typeof raw !== 'string') return null;   // 自由模式：事件脚本是人写的一大段，没有两种
    const doc = PromptDraft.parse(raw), shots = doc.shots.filter(s => s.lines.length);
    if (doc.fmt !== 'pe' || !shots.length) return null;
    const cur = shots.some(s => Z.isZoned(s.lines)) ? '分区' : '合并', to = other(cur);   // 照提示词里真写成的样子认：出片发的就是它
    const meta = Array.isArray(side.镜头信息) ? side.镜头信息 : [], lack = [], stale = [], swap = new Map();
    for (const s of shots) {
      const m = meta.find(x => x && String(x.no) === String(s.no)), alt = m && Array.isArray(m.另一种) ? m.另一种.map(String).filter(l => l.trim()) : [];
      if (!alt.length || Z.isZoned(alt) !== (to === '分区')) lack.push(noOf(s.no));
      else if (m.另一种据 !== Z.key(s.lines)) stale.push(noOf(s.no));
      else swap.set(s, { m, alt });
    }
    const st = { cur, to, ok: !lack.length && !stale.length, lack, stale, text: '', patch: null };
    if (!st.ok) return st;
    doc.shots = doc.shots.map(s => swap.has(s) ? { no: s.no, title: '', lines: swap.get(s).alt } : s);   // 镜头号、先后、事件脚本别的字和别几块都不动；换上的照新写的样子排（和本机服务 shot-styles.js 的 withShots 一样），来回换不走样
    st.text = PromptDraft.serialize(doc);
    const back = new Map([...swap].map(([s, x]) => [x.m, { 另一种: s.lines, 另一种据: Z.key(x.alt) }]));   // 原来那种存成另一种，「据」照换上的这一版
    st.patch = { 镜头信息: meta.map(m => back.has(m) ? { ...m, ...back.get(m) } : m), 镜头写法: to,
      ...(typeof side.分镜稿 === 'string' ? { 分镜稿: st.text.replace(/^\uFEFF/, '') } : {}) };   // 分镜模式写稿页照分镜稿摆：和提示词一样
    return st;
  }
  /* 另一种为什么换不了；去写稿页点哪个按钮（和 公用/写稿分区.js 那一条上的按钮同名） */
  const gap = st => st.ok ? '' : st.lack.length ? '镜头' + st.lack.join('、') + ' 还没有' + st.to + '的' : '镜头' + st.stale.join('、') + ' 的' + st.to + '旧了（' + st.cur + '后来改过）';
  const fixBtn = st => '「照' + st.cur + (st.lack.length && !st.stale.length ? '写一份' : '重写') + st.to + '」';
  /* 下拉里一项的字 */
  const label = (st, v) => v + (v === st.cur ? '（提示词里现在是这种）' : st.ok ? '' : st.lack.length ? '（还没写，不能选）' : '（旧了，不能选）');
  /* 下拉下面那句：挑了 v 会怎样 */
  function say(st, v) {
    if (v !== st.cur) return '出片前先把这一条整条换成' + v + '（' + LOOK[v] + '）。出的片和换好的字对得上。';
    if (st.ok) return '照提示词里现在的' + st.cur + '出（' + LOOK[st.cur] + '）。要出' + st.to + '，在这里换。';
    return '照提示词里现在的' + st.cur + '出。' + gap(st) + '：要出' + st.to + '，先到写稿页点' + fixBtn(st) + '，写好再来。';
  }
  /* 提示词那一行的写法标签：照字认（出片发的就是它），写稿资料只用来认自由模式。
     给 { t：标签上的字, tip：鼠标停上去的说明, bad：写稿页记着分镜、字里却没有一镜一镜的镜头——点进去是空的（11-30 3_改3 就是这样）}；raw 不是字给 null */
  const TIP = {
    分区写法: '一镜分几栏写（机位、构图、灯光、动作、音效），出片发的就是它',
    合并写法: '一镜写成一段话，出片发的就是它',
    '台词写法·唱歌': '只写节奏、镜头原则和一句一行的唱词，镜头交给模型；时长照唱段录音算',
    '台词写法·对话': '只写节奏、镜头原则和一句一行的台词，镜头交给模型；时长照台词字数算',
    自由模式: '事件脚本是人写的一大段，没拆成一镜一镜',
    '分镜·还没写镜头': '分镜写法的稿，事件脚本里还没有镜头',
    老格式: '不是现在这几种写法：像「一、基础设定」「二、场景与人物」那样整篇写的，或者 11 月中以前的老稿；写稿页整页摆着改',
  };
  function tag(raw, side) {
    if (typeof raw !== 'string') return null;
    side = side && typeof side === 'object' ? side : {};
    const T = typeof Taici === 'object' && Taici ? Taici : null, tai = !!T && T.is(raw);
    const doc = PromptDraft.parse(raw), shots = doc.shots.filter(s => s.lines.length);
    const t = tai || side.写法 === '台词' ? '台词写法·' + (tai ? T.kindOf(raw) : T && T.kindOk(side.台词) ? side.台词 : '对话')
      : doc.fmt !== 'pe' ? '老格式' : side.写法 === '自由' ? '自由模式'
      : shots.length ? (shots.some(s => PromptDraft.Zoned.isZoned(s.lines)) ? '分区写法' : '合并写法')
      : side.写法 === '分镜' ? '分镜·还没写镜头' : '自由模式';
    const bad = side.写法 === '分镜' && !shots.length && (tai || doc.fmt !== 'pe');
    return { t, bad, tip: t + '：' + TIP[t] + (bad ? '。可写稿页记着这一条是分镜，字里又没有一镜一镜的镜头：点进去会是空的，叫 AI 对一下' : '') };
  }
  return { of, label, say, gap, fixBtn, tag };
})();

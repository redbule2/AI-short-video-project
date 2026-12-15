'use strict';
/* 公用/提示词手册.js、提示词手册.css：写稿页「导出 PDF」排的那份 A4 手册（2026-12-07 他要，样子参考他给的 包子铺抢包_定稿提示词与资产.pdf）。
   守几样：字一个不少、只上色摆牌子；难点记号〖〗去掉；稿里的尖括号不变成网页标签；图摆在说它是什么的那一句；
   老格式、认不出的稿也排得出来；样式只走皮肤变量、栏名在上正文在下、标题和正文两种字体；写稿页和本机服务挂上了 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const Book = require('../公用/提示词手册.js');
const Hard = require('../公用/难点标红.js');

const DIR = path.join(__dirname, '..');
const PIC = 'data:image/png;base64,iVBORw0KGgo=';
const PE = [
  '【生成目标】',
  '武当七侠摆开真武七截阵，宋远桥〖一剑劈开〗二老。',
  '',
  '【人物】',
  '先说一句：宋远桥和@图片2里的街一起出场。',
  '宋远桥对应@图片1，只采用方脸、黑长须。',
  '俞莲舟对应@图片3，只采用国字脸。',
  '以上两位人物各只出现一位。',
  '',
  '【场景】',
  '武当山脚集市参考@图片2，只采用黄土长街。',
  '',
  '【动作与声音】',
  '@音频1只用于提取宋远桥的音色。',
  '',
  '【基础设定】',
  '影像风格：九十年代港产武侠片质感。',
  '摄影：广角近景、低角度仰拍。',
  '',
  '【主体与关系】',
  '方向：在@图片2的画面里，远处是东。',
  '开场承接真武七截阵七位亮阵。',
  '',
  '【事件脚本】',
  '镜头1：',
  '机位/景别/角度：牌楼前街心偏西低角。',
  '构图：左中右兼前后构图。',
  '灯光：强逆光自东头斜照过来。',
  '动作：宋远桥〖凌空劈下〗，喝道{开！}<剑劲炸土的闷响>。',
  '音效：<长剑撕空厉啸>',
  '',
  '镜头2：',
  '机位/景别/角度：街心偏南低角。',
  '构图：上下兼左中右构图。',
  '灯光：日光从画面右后上方照过来。',
  '动作：俞莲舟横剑扫过，<script>alert(1)</script>照字显示。',
  '音效：<剑鸣>',
  '',
  '声音包括秋风声、剑鸣声，画面不显示字幕。',
  '',
  '【保持一致】',
  '保持两位人物的外貌、服装。',
].join('\r\n');
const REFS = [
  { ref: '@图片1', type: '图片', name: '宋远桥', path: '资产/人物和道具/宋远桥.png', src: PIC },
  { ref: '@图片2', type: '图片', name: '集市', path: '资产/场景/集市.png', src: PIC },
  { ref: '@图片3', type: '图片', name: '俞莲舟', path: '资产/人物和道具/俞莲舟.png', src: PIC },
  { ref: '@图片9', type: '图片', name: '没用到的', path: '资产/场景/没用到的.png', src: PIC },
  { ref: '@音频1', type: '音频', name: '宋远桥_音色', path: '资产/人物和道具/宋远桥_音色.wav' },
];
const make = (over = {}) => Book.html({ text: PE, project: '药膳鸡', seg: '第2-2段', label: '镜头6-8', refs: REFS, date: '2026-12-07', ...over });

/* 正文（不含最后附的原文）里看得见的字：去掉标签、还原转义、去掉空白 */
const bodyOf = h => h.slice(h.indexOf('<body>'), h.indexOf('<section class="part raw"'));
const textOf = h => h.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, '');
const all = (h, re) => [...h.matchAll(re)].map(m => textOf(m[1]));

test('照 sd2.5PE 写的稿：字一个不少，几区照文件里的先后排', () => {
  const out = make(), seen = textOf(bodyOf(out));
  for (const raw of Hard.strip(PE).split('\r\n')) {
    const line = raw.trim();
    if (!line || /^【[^】]+】$/.test(line) || /^镜头\d+：$/.test(line)) continue;
    const m = /^([^：]{1,12})：(.+)$/.exec(line);
    for (const piece of m ? [m[1], m[2]] : [line]) assert.ok(seen.includes(piece.replace(/\s+/g, '')), '正文里少了：' + piece);
  }
  assert.deepEqual(all(out, /<h2>([\s\S]*?)<\/h2>/g), ['01参考素材', '02基础设定', '03主体与关系', '04事件脚本', '05保持一致', '附提示词原文']);
  assert.deepEqual(all(out, /<h3 class="grp">([\s\S]*?)<\/h3>/g), ['人物', '场景', '动作与声音']);
  assert.match(out, /<h1>《药膳鸡》第2-2段 · 镜头6-8<\/h1>/);
  assert.deepEqual(all(/<div class="chips">([\s\S]*?)<\/div>/.exec(out)[1], /<span>([\s\S]*?)<\/span>/g), ['2个镜头', '参考素材3张图·1段音频', '2026-12-07导出']);
  assert.match(textOf(out.slice(out.indexOf('<div class="goal">'))), /^生成目标武当七侠/);
  assert.match(out, /<div class="note"><div class="lab">全片声音<\/div><p>声音包括秋风声/);
});

test('镜头卡：五栏照先后一栏一栏往下排，音效那一栏蓝灰；镜头表里的标题、作用、秒数摆在卡头', () => {
  const out = make({ shots: { 1: { title: '劈土分开二老', purpose: '先声夺人', sec: 3 } } });
  const cards = out.split('<section class="shot">').slice(1).map(c => c.slice(0, c.indexOf('</section>')));
  assert.equal(cards.length, 2);
  assert.deepEqual(all(cards[1], /<div class="lab">([\s\S]*?)<\/div>/g), ['机位/景别/角度', '构图', '灯光', '动作', '音效']);
  assert.match(cards[0], /<div class="fld snd"><div class="lab">音效<\/div>/);
  assert.match(cards[0], /<span class="tt">&nbsp;劈土分开二老<\/span><span class="sec">约 3 秒<\/span>/);
  assert.match(cards[0], /<p class="why">先声夺人<\/p>/);
  assert.doesNotMatch(cards[1], /class="(tt|why|sec)"/);
});

test('台词黄底、音效蓝灰、素材编号做成牌子；尖括号照字显示，变不成网页标签', () => {
  const out = make({ project: '药膳鸡"<b>"\n第二行' });
  assert.match(out, /<span class="say">\{开！\}<\/span>/);
  assert.match(out, /<span class="sfx">&lt;剑劲炸土的闷响&gt;<\/span>/);
  assert.match(out, /<span class="ref">@图片1<\/span>/);
  assert.doesNotMatch(out, /<script/i);
  assert.ok(!out.includes('"<b>"'));
  assert.match(out, /<h1>《药膳鸡&quot;&lt;b&gt;&quot;/);
  assert.match(out, /@bottom-left \{ content: "《药膳鸡\\"\\3c b>\\" 第二行》第2-2段 · 镜头6-8 · 视频提示词"; \}/);   // 页脚那句是 CSS 字串：引号、尖括号转义，换行变空格
});

test('难点记号〖〗去掉（出片也去掉），原文附在最后、说一声', () => {
  const out = make();
  assert.doesNotMatch(bodyOf(out), /[〖〗]/);
  const pre = /<pre>([\s\S]*?)<\/pre>/.exec(out)[1];
  assert.equal(pre.replace(/&lt;/g, '<').replace(/&gt;/g, '>'), Hard.strip(PE).replace(/\r\n/g, '\n').trim());
  assert.match(out, /<p class="hint">去掉了难点记号〖〗，出片时交给即梦的就是这些字。<\/p>/);
  assert.match(Book.html({ text: PE.replace(/[〖〗]/g, '') }), /<p class="hint">出片时交给即梦的就是这些字。<\/p>/);
});

test('素材图摆在说它是什么的那一句：先认「对应／参考／用于／共同定义」，没有才是第一次提到的；一张只摆一回', () => {
  const known = new Map(['@图片1', '@图片2', '@图片3', '@图片4', '@图片5', '@图片6', '@图片7'].map(r => [r, {}]));
  const lines = [
    '先说一句：@图片2里的街和@图片6一起出场。',
    '宋远桥对应@图片1，衣服照@图片3。',
    '武当山脚集市参考@图片2。',
    '@图片3用于俞莲舟的五官。',
    '@图片4、@图片5共同定义我军士兵。',
  ];
  const { per, rest } = Book.assign(lines, known);
  assert.deepEqual(per, [['@图片6'], ['@图片1'], ['@图片2'], ['@图片3'], ['@图片4', '@图片5']]);
  assert.deepEqual(rest, ['@图片7']);
  assert.deepEqual(Book.owns('〖宋远桥〗对应@图片1'), ['@图片1']);
  assert.deepEqual(Book.owns('只是提到@图片1'), []);
});

test('人物和道具的图两张一排、场景整行；音频放不了图就写一句；稿里没用到的不摆', () => {
  const out = make();
  const grid = /<div class="grid">([\s\S]*?)<\/figure><\/div>/.exec(out);
  assert.ok(grid, '人物两张该并成一排');
  assert.equal((grid[0].match(/<figure class="card half">/g) || []).length, 2);
  assert.match(out, /<figure class="card"><div class="card-h"><span class="ref">@图片2<\/span><b>集市<\/b>/);
  assert.match(out, /<span class="ref">@音频1<\/span><b>宋远桥_音色<\/b>[\s\S]*?<div class="nopic">音频，PDF 里放不了声音<\/div>/);
  assert.doesNotMatch(out, /没用到的/);
  const lost = make({ refs: REFS.map(r => r.ref === '@图片3' ? { ...r, src: '' } : r) });
  assert.match(lost, /<span class="ref">@图片3<\/span><b>俞莲舟<\/b>[\s\S]*?<div class="nopic">图没读出来<\/div>/);
  const extra = Book.html({ text: '【人物】\n宋远桥对应@图片1。\n【事件脚本】\n镜头1：\n动作：@图片5出场。', refs: [REFS[0], { ...REFS[1], ref: '@图片5' }] });
  assert.match(extra, /<span class="ref">@图片5<\/span><b>集市<\/b>/, '事件脚本里才用到的图也摆进素材');
});

test('老格式（本段事件、素材、分镜）也照几区排', () => {
  const old = '说明\r\n\r\n本段事件：夜里来人\r\n\r\n素材\r\n@图片1 是场景。\r\n\r\n基础设定\r\n风格：写实\r\n\r\n本段\r\n人物：两个人\r\n\r\n分镜\r\n镜头 01 | 开门\r\n门开了。\r\n\r\n镜头 02｜回头\r\n屋里人回头。\r\n\r\n保持一致：光线一致';
  const out = Book.html({ text: old, refs: [REFS[1]] });
  assert.deepEqual(all(out, /<h2>([\s\S]*?)<\/h2>/g), ['01素材', '02基础设定', '03本段', '04分镜', '05保持一致', '附提示词原文']);
  assert.match(textOf(out.slice(out.indexOf('<div class="goal">'))), /^本段事件夜里来人/);
  assert.deepEqual(all(out, /<h3 class="shot-h">([\s\S]*?)<\/h3>/g), ['镜头01开门', '镜头02回头']);
  const seen = textOf(bodyOf(out));
  for (const piece of ['说明', '门开了。', '屋里人回头。', '光线一致', '两个人', '写实']) assert.ok(seen.includes(piece), piece);
});

test('认不出的稿照【…】分区、「镜头N」分镜头，字照排', () => {
  const out = Book.html({ text: '随便写的开头\n【甲】\n一句话\n镜头1：开门\n门开了\n【乙】\n二句话' });
  assert.deepEqual(all(out, /<h2>([\s\S]*?)<\/h2>/g), ['01提示词', '02甲', '03乙', '附提示词原文']);
  const seen = textOf(bodyOf(out));
  for (const piece of ['随便写的开头', '一句话', '开门', '门开了', '二句话']) assert.ok(seen.includes(piece), piece);
  assert.equal((out.match(/<section class="shot">/g) || []).length, 1);
});

test('编号牌和标题中间隔一个不断行空格：PDF 左边的目录才不连成「01参考素材」', () => {
  const out = make();
  for (const h of out.match(/<h2>[\s\S]*?<\/h2>/g)) assert.match(h, /<\/span>&nbsp;\S/, h);
});

test('样式：颜色只走皮肤变量；A4；栏名在上、正文在下；标题宋体、正文微软雅黑', () => {
  const CSS = fs.readFileSync(path.join(DIR, '公用', '提示词手册.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(CSS, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(CSS, /\b(?:rgba?|hsla?)\(\s*[\d.]/i);
  assert.doesNotMatch(CSS, /:\s*(?:white|black|red|blue|green|gr[ae]y|orange|yellow|brown)\b/i);
  assert.match(CSS, /@page\s*\{\s*size:\s*A4;/);
  assert.match(CSS, /--pb-head:[^;]*Serif/);
  assert.match(CSS, /--pb-font:\s*'Microsoft YaHei'/);
  const rule = sel => (new RegExp('(?:^|\\})\\s*' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(CSS) || [])[1] || '';
  assert.match(rule('h2'), /var\(--pb-head\)/);
  assert.match(rule('body'), /var\(--pb-font\)/);
  assert.doesNotMatch(rule('.fld'), /display\s*:\s*(flex|grid)/, '栏名和正文别左右排');
  const imp = /@import url\('([^']+)'\)/.exec(CSS)[1];
  assert.ok(fs.existsSync(path.join(DIR, '公用', imp)), '随软件带的宋体：' + imp);
});

test('文档挂的样式和底页都在；写稿页有按钮、挂了脚本；本机服务有 /api/pdf', () => {
  const out = make();
  for (const href of [...out.matchAll(/<link rel="stylesheet" href="\/通用工具\/([^"]+)">/g)].map(m => m[1])) assert.ok(fs.existsSync(path.join(DIR, href)), href);
  assert.ok(fs.existsSync(path.join(DIR, '公用', '提示词手册.html')));
  const page = fs.readFileSync(path.join(DIR, '项目管理_写稿试用.html'), 'utf8');
  assert.match(page, /<script src="公用\/提示词手册\.js"><\/script>/);
  assert.match(page, /<button class="btn sm" id="pdfBtn"[^>]*>导出 PDF<\/button>/);
  assert.match(page, /PromptBook\.wire\(\$\('#pdfBtn'\)/);
  const server = fs.readFileSync(path.join(DIR, '..', '.agents', 'skills', 'annotate-live', 'server.js'), 'utf8');
  assert.match(server, /require\('\.\/pdf\.js'\)\(\{ PORT, log \}\)/);
  assert.match(server, /url\.pathname === '\/api\/pdf'\) return await pdf\.handle\(/);
});

'use strict';
/* 公用/写稿素材.js、写稿素材.css：写稿页「素材」一区排成图卡（2026-12-07 他说「目前素材的阅读体验太差了，要提高」），同一回去掉了顶上「预览全文」。
   守几样：哪一句摆哪几张图（和导出 PDF 同一套，一张只摆一回）；分组名、没挂图的句子不排成卡；
   写稿页挂上了（脚本、样式、钩子），样式排在 写稿好读.css 前面；颜色只走皮肤变量；卡片里的字不改字号；
   「预览全文」拿掉了，顶上「参考」改排在「导出 PDF」前面，初步剧本那一页连「导出 PDF」一起藏。
   同一天他又问「素材的文字阅读体验还可以提高吗」：卡片图下面标称谓，开头「××对应@图片N，只采用」、三张卡以上都有的同一句画淡；字一个不改 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const Book = require('../公用/提示词手册.js');
const MatNames = require('../公用/素材名字.js');

const DIR = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(DIR, f), 'utf8');
const PAGE = read('项目管理_写稿试用.html');
const JS = read('公用/写稿素材.js');
const CSS = read('公用/写稿素材.css').replace(/\/\*[\s\S]*?\*\//g, '');

/* 在 Node 里跑页面那份脚本，只拿 plan、title、faint 出来试 */
function load() {
  const ctx = { window: {}, PromptBook: Book, MatNames };
  vm.runInNewContext(JS, ctx);
  return ctx.window.RefCards;
}
const A = {
  '@图片1': { type: '图片', path: '资产/人物和道具/宋远桥.png' },
  '@图片2': { type: '图片', path: '资产/场景/集市.png' },
  '@图片3': { type: '图片', path: '资产/人物和道具/俞莲舟.png' },
  '@图片4': { type: '图片', path: '资产/关键帧/第2-2段/镜头1_首帧.png' },
  '@音频1': { type: '音频', path: '资产/人物和道具/宋远桥_音色.wav' },
};
const assetOf = r => A[r] || null;
const LINES = [
  '【人物】',
  '先说一句：宋远桥和@图片2里的街一起出场。',
  '宋远桥对应@图片1，只采用方脸、黑长须。',
  '俞莲舟对应@图片3，只采用国字脸。',
  '以上两位人物各只出现一位。',
  '【 场景 】',
  '武当山脚集市参考@图片2、@图片4，只采用黄土长街和七人站位。',
  '@图片9没挂上图，照旧是一行字。',
  '【动作与声音】',
  '@音频1只用于提取宋远桥的音色。',
];

test('哪一句摆哪几张：说它是什么的那一句；一张只摆一回；分组名、没挂图的不成卡', () => {
  const ps = load().plan(LINES, assetOf);
  assert.deepEqual(ps.map(p => p.kind), ['grp', 'txt', 'one', 'one', 'txt', 'grp', 'many', 'txt', 'grp', 'one']);
  assert.deepEqual(ps.map(p => p.refs.map(x => x.r).join('、')), ['', '', '@图片1', '@图片3', '', '', '@图片2、@图片4', '', '', '@音频1']);
  assert.equal(ps[2].refs[0].a, A['@图片1']);
});

test('没提到「说它是什么」的，摆在头一回提到它的那一句', () => {
  const ps = load().plan(['开场宋远桥（@图片1）站在街心。', '后来又提到@图片1。'], assetOf);
  assert.deepEqual(ps.map(p => p.kind), ['one', 'txt']);
});

test('卡片叫什么：先认称谓（素材名字.js），再认「××对应、参考」的××，都没有用文件名', () => {
  const RC = load();
  assert.equal(RC.title('宋远桥对应@图片1，只采用方脸、黑长须。', ['宋远桥']), '宋远桥');
  assert.equal(RC.title('@图片1用于咖啡师的五官、短发。', ['咖啡师_定妆']), '咖啡师');
  assert.equal(RC.title('武当七侠初始站位与马车位置参考@图片14，只采用七人站位。', ['镜头1_首帧']), '武当七侠初始站位与马车位置');   // 素材名字.js 嫌长不认
  assert.equal(RC.title('@音频1只用于提取宋远桥的音色。', ['宋远桥_音色']), '宋远桥 音色');
  assert.equal(RC.title('@图片4作为首帧。', ['镜头1_首帧']), '镜头1 首帧');
  assert.equal(RC.title('@图片5、@图片6是空镜，人物照分镜现画。', ['空镜A', '空镜B']), '空镜A、空镜B');
});

test('先看要点：开头「××对应@图片N，只采用」画淡（后面还有要点才画），三张卡以上都有的同一句画淡', () => {
  const RC = load();
  const lines = ['宋远桥对应@图片1，只采用方脸、黑长须；图里几格是同一个人。', '俞莲舟对应@图片3，只采用国字脸、浓眉；图里几格是同一个人。', '俞岱岩对应@图片5，只采用高颧骨、短须；图里几格是同一个人。', '长剑对应@图片11，只采用雪亮的剑身；只属于武当七侠。'];
  const seen = new Map();
  for (const l of lines) for (const k of RC.keys(l)) seen.set(k, (seen.get(k) || 0) + 1);
  const cut = l => Array.from(RC.faint(l, seen), ([s, e]) => l.slice(s, e));
  assert.deepEqual(cut(lines[0]), ['宋远桥对应@图片1，只采用', '图里几格是同一个人。']);
  assert.deepEqual(cut(lines[3]), ['长剑对应@图片11，只采用']);   // 「只属于武当七侠」只这一张有：照常
  assert.deepEqual(cut('武当山脚集市参考@图片2、@图片4，只采用黄土长街和七人站位。'), ['武当山脚集市参考@图片2、@图片4，只采用']);
  assert.deepEqual(cut('@图片1用于咖啡师的五官、短发和棕色围裙，不采用图片背景。'), ['@图片1用于咖啡师的']);
  assert.deepEqual(cut('@图片8、@图片1共同定义我军士兵：军装一致、人人长相不同。'), ['@图片8、@图片1共同定义我军士兵：']);
  assert.deepEqual(cut('宋远桥对应@图片1，只采用方脸。'), []);   // 后面没几个字：整句照常
  assert.deepEqual(cut('@图片4作为首帧。'), []);
});

test('写稿页挂上了：脚本在导出 PDF 那份后面、样式在好读前面、打开时 init 一次', () => {
  const scripts = [...PAGE.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
  assert.ok(scripts.indexOf('公用/写稿素材.js') > scripts.indexOf('公用/提示词手册.js'), '写稿素材.js 要排在 提示词手册.js 后面（它用 PromptBook.assign）');
  const links = [...PAGE.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m => m[1]);
  assert.equal(links.at(-1), '公用/写稿好读.css');
  assert.ok(links.includes('公用/写稿素材.css'));
  assert.equal((PAGE.match(/RefCards\.init\(/g) || []).length, 1);
  assert.ok(/RefCards\.init\(\{ root: sheet, lineOf, assetOf: assetOfRef, nameOf, pic: [^\n]+, open: viewAsset \}\)/.test(PAGE), '写稿页没交给 RefCards 这几样');
});

test('图不算这一行的字：卡片里的编号、称谓、说明都是样式画的，画淡只上颜色，脚本不往图那块塞字', () => {
  assert.match(CSS, /\.rc-pic::after\s*\{[^}]*content:\s*attr\(data-ref\)/);
  assert.match(CSS, /\.rc-fig\[data-name\][^{]*::after\s*\{[^}]*content:\s*attr\(data-name\)/);
  assert.match(CSS, /::highlight\(rc-dim\)\s*\{\s*color:\s*var\(--ink-3\);\s*\}/);
  assert.match(JS, /CSS\.highlights\.set\('rc-dim'/);
  assert.match(JS, /contenteditable: 'false'/);
  assert.doesNotMatch(JS, /textContent\s*=|innerHTML|insertAdjacentHTML|createTextNode/);
});

test('颜色只走皮肤变量：不写死色号、颜色名', () => {
  assert.doesNotMatch(CSS, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(CSS, /\b(?:rgba?|hsla?)\(\s*[\d.]/i);
  assert.doesNotMatch(CSS, /:\s*(?:white|black|red|blue|green|gr[ae]y|orange|yellow|brown)\b/i);
});

test('卡片里的字和别的几区一样大：卡片、正文那几条不改字号；稿子窄了一张一排', () => {
  const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2] }));
  for (const r of rules) if (/rc-(one|many|txt)/.test(r.sel)) assert.doesNotMatch(r.body, /(^|[;\s])font(-size)?\s*:(?!\s*inherit\b)/, r.sel);   // 卡片里的编号 font: inherit 跟着字走，算一样大
  assert.match(CSS, /section\[data-sec="refs"\]\s*\{\s*container-type:\s*inline-size;/);
  assert.match(CSS, /@container \(max-width: \d+px\)\s*\{\s*section\[data-sec="refs"\] > \.blist\.rc\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);/);
});

test('「预览全文」去掉了：页面上没有这个钮，别的脚本也不再找它', () => {
  assert.ok(!/id="previewBtn"|#previewBtn|>预览全文</.test(PAGE), '写稿页上还有「预览全文」');
  for (const f of fs.readdirSync(path.join(DIR, '公用')).filter(f => /\.js$/.test(f))) assert.doesNotMatch(read('公用/' + f), /previewBtn/, f);
  assert.match(read('公用/写稿参考.js'), /insertBefore\([^\n]*document\.getElementById\('pdfBtn'\)\)/);
  assert.match(read('公用/写稿自由稿.js'), /\.free-draft #pdfBtn/);
  assert.match(read('公用/写稿交互.js'), /btn\('查看我的草稿', previewDraft\)/, '存不上时「查看我的草稿」还用得着 previewDraft');
});

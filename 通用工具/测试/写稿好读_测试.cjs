'use strict';
/* 公用/写稿好读.css：写稿页的阅读排版（2026-12-06 他说「人工审阅体验不好……层次分明，方便阅读」）。
   当天第三版照他说的排：「干净，分区明确……不建议标题和内容左右排列，上下排列吧」。
   只有样式、没有脚本，这里守几样：页面挂上了而且排在最后；颜色只走皮肤变量；不动回归测试管着的字号；
   栏名在上、正文在下；稿子这一栏有最宽；标题和正文两种字体（12-07 他说「标题和正文字体不要一样啊」） */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const DIR = path.join(__dirname, '..');
const PAGE = fs.readFileSync(path.join(DIR, '项目管理_写稿试用.html'), 'utf8');
const CSS = fs.readFileSync(path.join(DIR, '公用', '写稿好读.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sel: m[1].trim(), body: m[2] }));

test('写稿页挂了好读样式，排在别的样式后面', () => {
  const links = [...PAGE.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m => m[1]);
  assert.equal(links.at(-1), '公用/写稿好读.css');
});

test('颜色只走皮肤变量：不写死色号、颜色名', () => {
  assert.doesNotMatch(CSS, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(CSS, /\b(?:rgba?|hsla?)\(\s*[\d.]/i);
  assert.doesNotMatch(CSS, /:\s*(?:white|black|red|blue|green|gr[ae]y|orange|yellow|brown)\b/i);
});

test('公共正文、自由稿的字号不动（写稿编辑器_测试.html 管着 15px、16px）', () => {
  for (const r of rules) {
    if (!/(^|[\s,>])(\.blk|#freeText|\.free-section)(?![\w-])/.test(r.sel) || /\.blk\s*>\s*\.lab/.test(r.sel)) continue;
    assert.doesNotMatch(r.body, /font(-size)?\s*:/, r.sel);
  }
});

test('文字框和底下那层影子的字体、留白一起改，不然标记对不上字', () => {
  for (const r of rules) {
    if (!/\.wr-(ta|bg)/.test(r.sel) || !/(^|[;\s])(font|font-size|font-family|line-height|padding)\s*:/.test(r.body)) continue;
    const parts = r.sel.split(',').map(x => x.trim());
    const ta = parts.filter(x => /\.wr-ta$/.test(x)).map(x => x.replace(/\.wr-ta$/, '')), bg = parts.filter(x => /\.wr-bg$/.test(x)).map(x => x.replace(/\.wr-bg$/, ''));
    assert.deepEqual(ta.sort(), bg.sort(), r.sel);
  }
});

test('文字框的高交给浏览器算，只在认得 field-sizing 的浏览器里', () => {
  assert.match(CSS, /@supports \(field-sizing: content\)\s*\{\s*\.wr-ta\s*\{[^}]*field-sizing: content;[^}]*height: auto !important;/);
});

test('栏名在上、正文在下：镜头里的几栏、AI 写的几区都不左右排', () => {
  assert.match(rules.find(r => r.sel === '.zf').body, /display:\s*block/);
  for (const r of rules) if (/\.zf(?![\w-])/.test(r.sel)) assert.doesNotMatch(r.body, /grid-template-columns|display:\s*(?:inline-)?(?:grid|flex)/, r.sel);
  assert.match(rules.find(r => r.sel === '.blk > .lab').body, /flex:\s*0 0 100%/);
});

test('稿子这一栏有最宽：窗口再宽，一行字也不跟着变长', () => {
  assert.match(CSS, /--rd-sheet:\s*\d+px/);
  assert.match(rules.find(r => /(^|,\s*)#sheet(\s*,|$)/.test(r.sel) && /max-width/.test(r.body)).body, /max-width:\s*var\(--rd-sheet\)/);
});

const v = n => CSS.match(new RegExp('--' + n + ':\\s*([^;]+);'))[1].trim();   // 样式里一个变量写的是什么

test('标题和正文两种字体：标题走 --rd-head、正文走 --rd-font，两样不是同一款', () => {
  assert.notEqual(v('rd-head'), v('rd-font'));
  assert.match(v('rd-head'), /var\(--serif\)/);
  assert.doesNotMatch(v('rd-font'), /--serif|Serif|Song|宋/);
  const body = sel => rules.find(r => r.sel === sel).body;
  for (const sel of ['#sheet .sec-no', '#sheet .sec-name', '.zk, .blk > .lab', '.shot-no', '.p-shot .shot-title']) assert.match(body(sel), /font:[^;]*var\(--rd-head\)/, sel);
  for (const sel of ['.blk', '.zf .wr-bg, .zf .wr-ta']) assert.match(body(sel), /font(-family)?:[^;]*var\(--rd-font\)/, sel);
});

test('随软件带的思源宋体粗体（12-07 他点的「带上宋体」）：引的字体文件都在、不多不少，许可跟着；排在电脑自带的后面；本机服务发得出去', () => {
  const dir = path.join(DIR, '公用', '字体', '思源宋体粗体');
  const face = fs.readFileSync(path.join(dir, '思源宋体粗体.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const urls = [...face.matchAll(/url\(([^)]+)\)/g)].map(m => m[1]);
  assert.ok(urls.length > 90 && urls.length === face.split('@font-face').length - 1, '一条 @font-face 一个文件');
  for (const u of urls) assert.equal(fs.readFileSync(path.join(dir, u)).subarray(0, 4).toString('latin1'), 'wOF2', u);
  assert.deepEqual(fs.readdirSync(dir).filter(f => f.endsWith('.woff2')).sort(), [...new Set(urls)].sort());
  assert.match(fs.readFileSync(path.join(dir, 'OFL.txt'), 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/);
  const fam = [...new Set([...face.matchAll(/font-family:\s*'([^']+)'/g)].map(m => m[1]))];
  assert.deepEqual(fam, ['Noto Serif SC Bundled']);
  assert.deepEqual([...new Set([...face.matchAll(/font-weight:\s*([^;]+);/g)].map(m => m[1]))], ['700'], '只有 700 一档');
  assert.match(CSS, /@import url\('字体\/思源宋体粗体\/思源宋体粗体\.css'\);/);
  const head = v('rd-head');
  assert.ok(head.indexOf("'Noto Serif SC'") === 0 && head.indexOf("'Noto Serif SC Bundled'") > 0, '先用电脑自带的，没有才用带的');
  assert.doesNotMatch(v('rd-font'), /Bundled/, '只有粗的一档，不能给正文');
  assert.match(fs.readFileSync(path.join(DIR, '..', '.agents', 'skills', 'annotate-live', 'server.js'), 'utf8'), /'\.woff2':\s*'font\/woff2'/);
});

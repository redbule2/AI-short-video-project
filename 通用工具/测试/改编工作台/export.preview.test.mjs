// 审稿 Word 的预览：后台给排好的块（server/export/review-docx.mjs 的 reviewPreviewBlocks），页面照块画（js/views/export.js 的 previewNodes）。
// 12-14（开发规范第 5、31 条）：页面不收 HTML，字一律当字放；颜色只用皮肤变量（var(--…)），四套皮肤在这张白纸上对比度都不低于 4.5。
// 画在一个极小的假 DOM 上（只够 h() 用）；对比度照 公用/皮肤.css 和 css/app.css 里写的变量现算。示例内容都是自编的。
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildModel } from '../../改编工作台/server/export/model.mjs';
import { reviewPreviewBlocks } from '../../改编工作台/server/export/review-docx.mjs';
import { previewNodes, PREVIEW_INK } from '../../改编工作台/js/views/export.js';
import { kit } from './tools/公用.mjs';
kit();   // 软件的公用零件（公用/*.js）：页面里 index.html 先引好的那几样，h()、请求、弹窗都靠它们

const TOOLS = path.resolve(import.meta.dirname, '..', '..');
const SPECIAL = `A&B <b>粗</b> "引号" '单引' 😀`;

// ───────── 假 DOM：记下每个节点的 style；谁往里塞 HTML 就当场报错 ─────────
class FakeNode {
  constructor(tag) {
    this.tag = tag; this.children = []; this.attrs = {}; this.dataset = {}; this.className = ''; this.text = ''; this.css = '';
    this.nodeType = tag === '#text' ? 3 : 1;
    const self = this;
    this.style = { set cssText(v) { self.css = String(v); }, get cssText() { return self.css; }, setProperty(k, v) { self.css += (self.css ? ';' : '') + `${k}:${v}`; } };
  }
  appendChild(c) { this.children.push(c); return c; }
  append(...k) { for (const c of k) this.appendChild(typeof c === 'string' ? fakeDoc.createTextNode(c) : c); }   // 公用/界面.js 的 h() 用 append
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener() {}
  set innerHTML(v) { throw new Error('预览不许用 innerHTML：' + String(v).slice(0, 60)); }
  get textContent() { return this.tag === '#text' ? this.text : this.children.map((c) => c.textContent).join(''); }
}
const fakeDoc = {
  createElement: (t) => new FakeNode(t),
  createTextNode: (s) => { const n = new FakeNode('#text'); n.text = String(s); return n; },
};
function* walk(n) { yield n; for (const c of n.children) yield* walk(c); }
// style 里的一条条：[名字, 值]（值里有括号、逗号，没有分号）
const decls = (css) => css.split(';').filter(Boolean).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; });

// ───────── 示例：第 1 集四种场景标签、台词带提示和内心；第 2 集写完后大纲改过、还没有内容；一共 3 集（预览只排 2 集） ─────────
let seq = 0;
const beat = (text, x = {}) => ({ id: 'b' + (++seq), text, sec: null, src: 'c0001', fidelity: 'orig', origin: 'user', locked: false, ...x });
function model() {
  const s1 = { episodeId: 'e001', status: 'edited', basedOnPlanHash: 'h1', title: '退潮前', pickup: '', core: `见夏收到信 ${SPECIAL}`, hook: '信纸背面有字？',
    scenes: [
      { id: 's1', io: '内', place: '修理铺', time: '夜', tag: '现在', beats: [
        beat(`△ 卷帘门被风拍得直响。${SPECIAL}\n林见夏（低声）：谁在外面？\n周屿OS：她还没发现。`),
        beat('字幕：见夏亲启\n音效：门轴吱呀\n旁白：三年前。', { fidelity: 'new', src: null }),
      ] },
      { id: 's2', io: '外', place: '码头', time: '晨', tag: '回忆', beats: [beat('△ 钢缆断了。\n周屿：别找了。')] },
      { id: 's3', io: '外', place: '灯塔', time: '晨', tag: '以后', beats: [beat('△ 灯亮了。')] },
      { id: 's4', io: '内', place: '阁楼', time: '夜', tag: '梦里', beats: [beat('△ 信纸飘起来。')] },
    ], suggestions: [], notes: [] };
  const s2 = { episodeId: 'e002', status: 'edited', basedOnPlanHash: 'old', title: '空的一集', pickup: '见夏盯着那行字。', core: '', hook: '', scenes: [], suggestions: [], notes: [] };
  const s3 = { ...s1, episodeId: 'e003', basedOnPlanHash: 'h3', title: '第三集' };
  const eps = [1, 2, 3].map((no) => ({ id: `e00${no}`, no, planHash: `h${no}`, title: [s1, s2, s3][no - 1].title, chapters: ['c0001'], people: [] }));
  return buildModel({
    project: { title: `雾港来信 ${SPECIAL}`, settings: {} }, plan: { decided: ['前三章并成第 1 集。'] }, bible: { characters: [] },
    chapters: { chapters: [{ id: 'c0001', no: 1 }] }, picked: eps.map((ep, i) => ({ ep, script: [s1, s2, s3][i] })),
    withSec: true, withSrc: true, now: new Date(2026, 11, 14, 10, 0, 0),
  });
}

describe('审稿版预览：页面照块画', () => {
  let had;
  let blocks;
  let nodes;
  let all;
  before(() => {
    had = globalThis.document;
    globalThis.document = fakeDoc;
    blocks = reviewPreviewBlocks(model(), { max: 2 });
    nodes = previewNodes(blocks);
    all = nodes.flatMap((n) => [...walk(n)]);
  });
  after(() => { globalThis.document = had; });

  test('后台排的每一种块页面都画得出，一块一个节点；块的种类齐全', () => {
    assert.equal(nodes.length, blocks.length);
    assert.deepEqual([...new Set(blocks.map((b) => b.t))].sort(), ['beats', 'cover', 'end', 'episode', 'heading', 'info', 'list', 'more', 'none', 'overview', 'stats'].sort());
  });

  test('块里的字都画上了，原样当字放（< & " 不转义、不当标签）', () => {
    const text = nodes.map((n) => n.textContent).join('\n');
    const strings = [];
    (function grab(v, k) {
      if (['t', 'kind', 'tone', 'lead', 'strong'].includes(k)) return;
      if (typeof v === 'string' || typeof v === 'number') strings.push(String(v));
      else if (Array.isArray(v)) v.forEach((x) => grab(x));
      else if (v && typeof v === 'object') for (const [kk, x] of Object.entries(v)) grab(x, kk);
    })(blocks);
    assert.ok(strings.length > 50);
    for (const s of strings) assert.ok(text.includes(s), '没画上：' + s);
    assert.ok(text.includes(`卷帘门被风拍得直响。${SPECIAL}`));
    assert.ok(!all.some((n) => n.tag === 'b'), '<b> 是字，不是标签');
  });

  test('颜色只用皮肤变量：写的颜色、底色都是 var(--…)，而且只是那几样', () => {
    const allowed = new Set([...Object.values(PREVIEW_INK), 'var(--doc-head)', 'var(--doc-danger-soft)', 'var(--doc-paper)']);
    const used = new Set();
    for (const n of all) {
      assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(n.css), '写死的颜色：' + n.css);
      for (const [k, v] of decls(n.css)) if (/^(color|background(-color)?)$/.test(k)) used.add(v);
    }
    for (const v of used) assert.ok(allowed.has(v), '不认得的颜色：' + v);
    for (const v of Object.values(PREVIEW_INK)) assert.match(v, /^var\(--[\w-]+/);
    assert.ok(used.has(PREVIEW_INK.main) && used.has(PREVIEW_INK.sub) && used.has(PREVIEW_INK.sfx) && used.has(PREVIEW_INK.faint));
  });

  test('台词：这一集头一个说话的人名字朱砂色，别人墨色；字幕、音效各是各的颜色', () => {
    const span = (s) => all.find((n) => n.tag === 'span' && n.textContent === s);
    const colorOf = (n) => (decls(n.css).find(([k]) => k === 'color') || [])[1];
    assert.equal(colorOf(span('林见夏')), PREVIEW_INK.main);
    assert.equal(colorOf(span('周屿')), PREVIEW_INK.ink);
    assert.equal(colorOf(span('字幕：见夏亲启')), PREVIEW_INK.sub);
    assert.equal(colorOf(span('音效：门轴吱呀')), PREVIEW_INK.sfx);
    assert.equal(colorOf(span('旁白：三年前。')), PREVIEW_INK.faint);
  });

  test('场景标签的底按出场先后三种颜色（第四种往后和 Word 一样用第三种），字是纸的白', () => {
    const rows = blocks.find((b) => b.t === 'beats').scenes.flatMap((sc) => sc.rows);
    assert.deepEqual(rows.map((r) => r.tone), [0, 0, 1, 2, 2]);
    const tags = all.filter((n) => n.tag === 'td' && /background:/.test(n.css) && /color:var\(--doc-paper\)/.test(n.css));
    assert.equal(tags.length, 5);
    const bgOf = (n) => decls(n.css).find(([k]) => k === 'background')[1];
    assert.deepEqual(tags.map(bgOf), [PREVIEW_INK.faint, PREVIEW_INK.faint, PREVIEW_INK.main, PREVIEW_INK.sfx, PREVIEW_INK.sfx]);
  });

  test('写完后大纲改过的那一集信息表多一行提醒；没有内容的一集说一句', () => {
    const info = nodes.filter((n, i) => blocks[i].t === 'info');
    assert.ok(!info[0].textContent.includes('提醒'));
    assert.ok(info[1].textContent.includes('提醒这一集写完后，分集大纲改过'));
    assert.equal(nodes[blocks.findIndex((b) => b.t === 'none')].textContent, '（这一集还没有内容）');
  });

  test('认不出的块跳过（后台新加了一种、页面还是旧的也不出错）；不是数组就什么都不画', () => {
    assert.equal(previewNodes([null, {}, { t: '新的一种' }, { t: 'end', text: '— 完 —' }, 3]).length, 1);
    assert.deepEqual(previewNodes(undefined), []);
    assert.deepEqual(previewNodes({ t: 'end', text: 'x' }), []);
  });
});

// ───────── 对比度：四套皮肤下，预览纸上的字色在白纸、表头底、场次那一行的浅红底上都不低于 4.5 ─────────
// 照两份 CSS 里写的变量现算（不改皮肤就不用改这里）；这张纸是亮的（.doc 写了 color-scheme: light），light-dark() 取前一个
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const SKIN_CSS = noComments(fs.readFileSync(path.join(TOOLS, '公用', '皮肤.css'), 'utf8'));
const APP_CSS = noComments(fs.readFileSync(path.join(TOOLS, '改编工作台', 'css', 'app.css'), 'utf8'));

// 选择器正好是 sel 的那几块（不套块），里面的 --变量，后写的盖先写的
function varsOf(css, sel) {
  const out = {};
  const re = new RegExp('(?:^|[}\\s])' + sel.replace(/[[\]().*+?^$|\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'g');
  for (const m of css.matchAll(re)) for (const d of m[1].matchAll(/(--[\w-]+)\s*:\s*([^;]*);/g)) out[d[1]] = d[2].trim();
  return out;
}
const docVars = {};
for (const d of APP_CSS.matchAll(/(--doc-[\w-]+)\s*:\s*([^;]*);/g)) if (!(d[1] in docVars)) docVars[d[1]] = d[2].trim();

// 顶层逗号切开
function args(s) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}
// CSS 颜色 → [r, g, b, a]（只认这几份 CSS 里纸上用到的写法）
function color(v, vars, seen = []) {
  v = v.trim();
  let m;
  if ((m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v))) {
    const x = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
    return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16)).concat(1);
  }
  if (v === 'transparent') return [0, 0, 0, 0];
  if ((m = /^var\((--[\w-]+)\s*(?:,([\s\S]*))?\)$/.exec(v))) {
    if (m[1] in vars) {
      if (seen.includes(m[1])) throw new Error('变量绕圈：' + m[1]);
      return color(vars[m[1]], vars, [...seen, m[1]]);
    }
    if (m[2] != null) return color(m[2], vars, seen);
    throw new Error('皮肤里没有这个变量：' + m[1]);
  }
  if ((m = /^light-dark\(([\s\S]*)\)$/.exec(v))) return color(args(m[1])[0], vars, seen);
  if ((m = /^color-mix\(\s*in srgb\s*,([\s\S]*)\)$/.exec(v))) {
    const [a, b] = args(m[1]).map((x) => {
      const p = /^([\s\S]*?)\s+([\d.]+)%$/.exec(x);
      return p ? { c: color(p[1], vars, seen), p: Number(p[2]) / 100 } : { c: color(x, vars, seen), p: null };
    });
    const pa = a.p ?? (b.p != null ? 1 - b.p : 0.5);
    const pb = b.p ?? 1 - pa;
    const alpha = a.c[3] * pa + b.c[3] * pb;   // 带透明度的先乘上透明度再混（CSS 的算法）
    if (!alpha) return [0, 0, 0, 0];
    return [0, 1, 2].map((i) => (a.c[i] * a.c[3] * pa + b.c[i] * b.c[3] * pb) / alpha).concat(alpha);
  }
  throw new Error('认不出的颜色写法：' + v);
}
const over = (c, bg) => [0, 1, 2].map((i) => c[i] * c[3] + bg[i] * (1 - c[3])).concat(1);
const lum = (c) => {
  const [r, g, b] = c.slice(0, 3).map((x) => x / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

describe('预览纸上的字色：四套皮肤对比度都过 4.5', () => {
  const base = varsOf(SKIN_CSS, ':root');
  const common = varsOf(SKIN_CSS, ':root[data-skin]');
  const names = [...SKIN_CSS.matchAll(/:root\[data-skin="([^"]+)"\]\s*\{/g)].map((m) => m[1]);
  const skins = [['宣纸', { ...base, ...docVars }], ...[...new Set(names)].map((n) => [n, { ...base, ...common, ...varsOf(SKIN_CSS, `:root[data-skin="${n}"]`), ...docVars }])];

  test('读得到四套皮肤和纸上的变量；这张纸是亮的', () => {
    assert.ok(skins.length >= 4, skins.map((s) => s[0]).join('、'));
    for (const k of ['--doc-paper', '--doc-ink', '--doc-faint', '--doc-head', '--doc-danger', '--doc-danger-soft']) assert.ok(docVars[k], k);
    assert.match(APP_CSS, /\.doc\s*\{[^}]*color-scheme:\s*light/);
  });

  for (const [name, vars] of skins) {
    test(`${name}：字色在白纸、表头底、场次浅红底上都过 4.5；标签上的白字也过`, () => {
      const paper = color('var(--doc-paper)', vars);
      const bgs = { 白纸: paper, 表头底: over(color('var(--doc-head)', vars), paper), 场次底: over(color('var(--doc-danger-soft)', vars), paper) };
      for (const [k, v] of Object.entries(PREVIEW_INK)) {
        const ink = over(color(v, vars), paper);
        for (const [bn, bg] of Object.entries(bgs)) {
          const c = contrast(ink, bg);
          assert.ok(c >= 4.5, `${name} ${k} 在${bn}上 ${c.toFixed(2)}`);
        }
      }
    });
  }
});

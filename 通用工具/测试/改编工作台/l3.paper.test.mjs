// L3：卡片版稿纸（js/views/script/paper.js）里能脱开页面测的部分：
//   点字进打字框时光标落在哪（look.lineCaret）、色带下面那行小字（look.durationText）、卡片头的时长（look.secText），
//   再加几条读源码的检查：旧零件（工具条、长提示、每条出处行、人名牌）真的拿掉了，插字条跟着打字框走。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as L from '../../改编工作台/js/views/script/look.js';
import { displayLines, beatSecInfo } from '../../改编工作台/js/views/script/model.js';
import { kit } from './tools/公用.mjs';
kit();   // 软件的公用零件（公用/*.js）：页面里 index.html 先引好的那几样，h()、请求、弹窗都靠它们

const APP = path.resolve(import.meta.dirname, '..', '..', '改编工作台');
const paperSrc = fs.readFileSync(path.join(APP, 'js/views/script/paper.js'), 'utf8');

// 稿纸上一行显示的正文 = displayLines 给的 text；点在正文第 k 个字后面，光标应该落在原文里正文开头往后 k 个字
function expectAt(raw, k) {
  const ln = displayLines(raw)[0];
  const start = raw.replace(/\s+$/, '').length - ln.text.length;
  assert.equal(raw.slice(start, start + ln.text.length), ln.text, '正文和原文的结尾要对齐：' + raw);
  assert.equal(L.lineCaret(raw, ln.text.length, k), start + k, raw + ' 第 ' + k + ' 个字');
  return start;
}

describe('点字进打字框：光标落在点的地方', () => {
  test('画面：点第 3 个字后面 → 原文「△ 」之后第 3 个字后面', () => {
    const raw = '△ 门缝底下多了一只信封。';
    expectAt(raw, 3);
    assert.equal(raw.slice(0, L.lineCaret(raw, displayLines(raw)[0].text.length, 3)), '△ 门缝底');
    expectAt('▲门缝底下', 2);
    expectAt('没有三角的画面也算', 4);
  });
  test('台词：名字、演法、OS 都在前面，点在台词中间照样准', () => {
    expectAt('周屿：这么晚了，铺子还开着？', 4);
    expectAt('林见夏（低声）：阿婆……', 2);
    expectAt('见夏OS：谁会在这个钟点往铺子里塞信？', 5);
    expectAt('陈阿婆（画外） ：  这么晚了，还不睡？  ', 4);
    const raw = '见夏OS：谁会塞信';
    assert.equal(raw.slice(0, L.lineCaret(raw, 4, 2)), '见夏OS：谁会');
  });
  test('旁白、字幕、音效、备注', () => {
    expectAt('旁白：那一夜，雾很大。', 3);
    expectAt('字幕：见夏亲启，请在退潮前拆开。', 4);
    expectAt('音效：卷帘门哐哐直响。', 2);
    expectAt('// 这里要停一拍', 2);
    expectAt('／／全角的备注', 1);
  });
  test('点在正文最前、最后', () => {
    const raw = '△ 门缝底下';
    assert.equal(L.lineCaret(raw, 4, 0), 2);
    assert.equal(L.lineCaret(raw, 4, 4), 6);
    assert.equal(L.lineCaret(raw, 4, 99), 6, '超出去的不越过行尾');
    assert.equal(L.lineCaret(raw, 4, -3), 2, '负数当 0');
  });
  test('点在头像、图标、演法上 → 正文开头；点在 OS 小字、行尾 → 这一行末尾', () => {
    assert.equal(L.lineCaret('林见夏（低声）：阿婆……', 4, 0, 'before'), '林见夏（低声）：'.length);
    assert.equal(L.lineCaret('△ 门缝底下', 4, 0, 'before'), 2);
    assert.equal(L.lineCaret('见夏OS：谁会塞信  ', 4, 0, 'after'), '见夏OS：谁会塞信'.length);
    assert.equal(L.lineCaret('周屿：', 0, 0, 'before'), 3, '台词空着：开头就是行尾');
  });
  test('显示的字比原文还长（不该有，防一手）：不出负数', () => {
    assert.equal(L.lineCaret('短', 10, 1), 1);
    assert.equal(L.lineCaret('', 0, 0), 0);
  });
});

describe('时长色带下面那一行', () => {
  test('刻度离右边远：目标写在刻度下面，右边只写总时长', () => {
    const tx = L.durationText({ total: 165, target: 120, beats: 14, near: false, warn: true });
    assert.deepEqual(tx, { count: '14 条', total: '2 分 45 秒', under: '目标 2 分钟', warn: true });
  });
  test('刻度太靠右（没到目标时也是）：目标并进右边', () => {
    const tx = L.durationText({ total: 59, target: 120, beats: 8, near: true, warn: false });
    assert.deepEqual(tx, { count: '8 条', total: '59 秒 / 目标 2 分钟', under: '', warn: false });
  });
  test('没有目标：只写总时长', () => {
    assert.equal(L.durationText({ total: 30, target: 0, beats: 2, near: true }).total, '30 秒');
    assert.equal(L.durationText(null).count, '0 条');
  });
  test('和 durationBar 接起来', () => {
    const bar = L.durationBar({ scenes: [{ id: 's', beats: [{ id: 'a', text: '△ 看。', sec: 100 }, { id: 'b', text: '△ 看。', sec: 65 }] }] }, { episodeSec: 120 });
    const tx = L.durationText(bar);
    assert.equal(tx.count, '2 条');
    assert.equal(tx.under, '目标 2 分钟');
    assert.equal(tx.total, '2 分 45 秒');
    assert.equal(tx.warn, true);
  });
});

describe('卡片头的时长', () => {
  test('不要「约」字；定过的、空的照原样', () => {
    assert.equal(L.secText('约 9 秒'), '9 秒');
    assert.equal(L.secText('12 秒'), '12 秒');
    assert.equal(L.secText('—'), '—');
    assert.equal(L.secText(beatSecInfo({ text: '△ 她抬头看了一眼。' }, {}).label).startsWith('约'), false);
  });
});

describe('稿纸的源码：旧零件拿掉了，插字条跟着打字框走', () => {
  test('不再有工具条、长提示、每条出处行、人名牌、名字前缀', () => {
    for (const old of ["'sc-bar'", "'sc-hint'", "'sc-src'", "'namecard'", "'insbtn'", "'ln__label'", "'ln__who'", 'createKit', '出自第 \' + n + \' 章\')']) {
      assert.ok(!paperSrc.includes(old), 'paper.js 里还有 ' + old);
    }
    assert.ok(!/\.sc-kit \+ \.sc-page|43px/.test(paperSrc), '钉在顶上的人名牌条那套挪 43px 的旧办法要删干净');
  });
  test('插字条：进打字框时放到打字框后面，出来时拿走；点它不算写完', () => {
    assert.match(paperSrc, /ta\.after\(V\.kit\.el\)/);
    assert.match(paperSrc, /V\.kit\.el\.remove\(\)/);
    assert.match(paperSrc, /V\.kit\.el\.contains\(document\.activeElement\)\) return/);
  });
  test('打字时不重建打字框的那几道保险还在', () => {
    for (const k of ['function placeChildren', 'suppressBlur++', 'if (editing && br.body)', 'V.selbar.contains(document.activeElement)']) assert.ok(paperSrc.includes(k), k);
  });
  test('给 F 的那一组一个不少', () => {
    const ret = paperSrc.slice(paperSrc.lastIndexOf('return {'));
    for (const k of ['el: scroll', 'render,', 'renderHeader:', 'renderBanner:', 'renderBeat', 'live', 'updatePending', 'appendStream', 'resetStream', 'enterEdit', 'exitEdit', 'syncEditText', 'caret', 'insertText', 'focusBeat', 'scrollToBeat', 'openSecPop', 'get editing()', 'destroy()']) {
      assert.ok(ret.includes(k), '少了 ' + k);
    }
  });
});

// 一个极小的假 DOM：只够 h()、iconNode、createStreamView 用
class FakeNode {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.dataset = {}; this.style = { setProperty() {} }; this.className = ''; this.text = ''; this.parentNode = null; this.nodeType = tag === '#text' ? 3 : 1; }
  appendChild(c) { if (c.parentNode) c.remove(); c.parentNode = this; this.children.push(c); return c; }
  append(...k) { for (const c of k) this.appendChild(typeof c === 'string' ? fakeDoc.createTextNode(c) : c); }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((x) => x !== this); this.parentNode = null; } }
  replaceChildren(...k) { for (const c of this.children) c.parentNode = null; this.children = []; for (const c of k) this.appendChild(c); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener() {}
  cloneNode() { return new FakeNode(this.tag); }
  set innerHTML(v) { this._html = v; }
  get content() { return { firstElementChild: new FakeNode('svg') }; }
  get firstElementChild() { return this.children[0] || new FakeNode('svg'); }
  get textContent() { return this.tag === '#text' ? this.text : this.children.map((c) => c.textContent).join(''); }
}
const fakeDoc = {
  createElement: (t) => new FakeNode(t),
  createElementNS: (_ns, t) => new FakeNode(t),
  createTextNode: (s) => { const n = new FakeNode('#text'); n.text = String(s); return n; },
};

describe('AI 正在写：流式那块盒子（stream.js 的 createStreamView，假 DOM 上跑）', () => {
  const OLD = '第 1 集｜旧标题\n场1｜内｜旧地点｜日\n【1】\n△ 旧的第一行画面\n';
  const NEW = '第 1 集｜新标题\n场1｜外｜新地点｜夜\n【1】\n△ 新的第一行画面\n周屿：新的台词\n';
  async function view() {
    const had = globalThis.document;
    globalThis.document = fakeDoc;
    const { createStreamView } = await import('../../改编工作台/js/views/script/stream.js');
    const box = new FakeNode('div');
    const v = createStreamView(box, ['周屿']);
    const text = () => box.textContent;
    return { v, box, text, restore: () => { globalThis.document = had; } };
  }
  test('一块块来：接着往后排，正在出的半行先照原样放着', async () => {
    const t = await view();
    try {
      t.v.set('第 1 集｜旧标题\n场1｜内｜旧');
      assert.ok(t.text().includes('旧标题'));
      assert.ok(t.text().endsWith('场1｜内｜旧'));
      t.v.set(OLD);
      assert.ok(t.text().includes('旧地点'));
      assert.ok(!t.text().includes('场1｜内｜旧'), '半行排好以后原样那份要拿掉');
    } finally { t.restore(); }
  });
  test('AI 从头再写：restart 清空，新版第一块一次来 5 整行也不和旧版混', async () => {
    const t = await view();
    try {
      t.v.set(OLD);
      t.v.set('');
      assert.equal(t.text(), '', 'restart 以后旧字要立刻清掉');
      t.v.set(NEW);
      assert.ok(t.text().includes('新标题') && t.text().includes('新地点'));
      assert.ok(!t.text().includes('旧'), '不能留着旧版的字');
    } finally { t.restore(); }
  });
  test('没清空就直接来了新版（开头不一样、行数更多）→ 也从头排', async () => {
    const t = await view();
    try {
      t.v.set(OLD);
      t.v.set(NEW);
      assert.ok(!t.text().includes('旧'));
      assert.ok(t.text().includes('新标题'));
    } finally { t.restore(); }
  });
  test('暂停后攒着的字一次发出来：整段接在后面，前面的不重排', async () => {
    const t = await view();
    try {
      t.v.set(OLD);
      const first = t.box.children[0];
      t.v.set(OLD + '周屿：我回来了\n【2】\n△ 门开了。\n');
      assert.equal(t.box.children[0], first, '已经排好的不重建');
      assert.ok(t.text().includes('门开了'));
    } finally { t.restore(); }
  });
});

// 设计/ 跟着仓库走，打包时也可能装到别人电脑上：样例里只放软件自带的演示小说，不放谁的真稿
describe('设计图纸 03 的样例卡片：人和句子都出自演示小说（雾港来信）', () => {
  test('卡片里的每一句、插字条提示里的名字，演示小说里都有', () => {
    const doc = fs.readFileSync(path.join(APP, '设计', '03_分集剧本_卡片版.md'), 'utf8').replace(/\r\n/g, '\n');
    const novel = fs.readFileSync(path.join(APP, 'samples', '雾港来信.txt'), 'utf8');
    const at = doc.indexOf('## 6. 条 = 一张卡片');
    assert.ok(at >= 0, '找不到第 6 节');
    const open = doc.indexOf('```\n', doc.indexOf('\n', at));
    const card = doc.slice(open + 4, doc.indexOf('```', open + 4));
    const said = [...card.matchAll(/[一-龥][一-龥，。？！、…]{5,}/g)].map((m) => m[0]);
    assert.ok(said.length >= 3, '样例卡片里的句子抠出来太少：' + said.join(' / '));
    for (const s of said) assert.ok(novel.includes(s), '样例卡片里这一句演示小说里没有：' + s);
    const names = [...doc.matchAll(/插一句：([^」]+)」/g)].map((m) => m[1]);
    assert.ok(names.length >= 1, '找不到插字条的提示');
    for (const n of names) assert.ok(novel.includes(n), '插字条提示里的名字演示小说里没有：' + n);
  });

  // 只查放样例的那几处（01/02/03 里别的引号多是界面上的字）；不把谁的真稿写进测试来拦，只认演示稿里有的
  test('第 2 节示意图、第 3 节小黑签、第 5 节场景头里的集名、场名，演示稿（fixtures/真稿/p_jqeujb）里都有，状态也对得上', () => {
    const doc = fs.readFileSync(path.join(APP, '设计', '03_分集剧本_卡片版.md'), 'utf8').replace(/\r\n/g, '\n');
    const demo = path.join(import.meta.dirname, 'fixtures', '真稿', 'p_jqeujb');
    const plan = JSON.parse(fs.readFileSync(path.join(demo, '分集', 'plan.json'), 'utf8'));
    const scripts = fs.readdirSync(path.join(demo, '剧本')).map((f) => JSON.parse(fs.readFileSync(path.join(demo, '剧本', f), 'utf8')));
    const byTitle = new Map(plan.episodes.map((e) => [e.title, e]));
    const places = new Set(scripts.flatMap((s) => (s.scenes || []).map((x) => x.place)));
    const section = (head) => {
      const at = doc.indexOf(head);
      assert.ok(at >= 0, '找不到 ' + head);
      return doc.slice(at, doc.indexOf('\n## ', at + 1));
    };
    // 第 2 节示意图：「第 1 集」下一行是集名和印章，「场 1」后面是场名，集数条画到第几集
    const s2 = section('## 2. 整页的排法');
    const ep = /第 1 集[^\n]*\n│\s+(\S+)\s+\[(\S+)\]/.exec(s2);
    assert.ok(ep && byTitle.get(ep[1])?.no === 1, '第 2 节示意图里的集名演示稿第 1 集不是这个：' + (ep && ep[1]));
    const s1 = scripts.find((s) => s.title === ep[1]);
    assert.equal(ep[2], { draft: '初稿', edited: '在改', final: '定稿' }[s1.status], '印章照演示稿这一集的状态');
    const sc = /场 1\s+(\S+)\s+⌂\s+(\S)[^\n]*?(\d+) 条/.exec(s2);
    assert.ok(sc && places.has(sc[1]), '第 2 节示意图里的场名演示稿里没有：' + (sc && sc[1]));
    assert.equal(sc[1], s1.scenes[0].place);
    assert.equal(sc[2], s1.scenes[0].time === '夜' ? '☾' : '☀', '夜里的场画月亮');
    assert.equal(Number(sc[3]), s1.scenes[0].beats.length, '条数照演示稿');
    const strip = /\[≡\]([^←]*)←/.exec(s2);
    assert.equal(strip[1].trim().split(/\s+/).length, plan.episodes.length, '集数条画到演示稿的最后一集');
    // 第 3 节小黑签：拿一集还没写的当「还没写」的例子
    const tip = /`第 (\d+) 集　([^ ·`]+) · ([^`]+)`/.exec(section('## 3. 集数条'));
    const e = tip && byTitle.get(tip[2]);
    assert.ok(e && e.no === Number(tip[1]), '第 3 节小黑签里的集名、集号演示稿里对不上：' + (tip && tip[2]));
    assert.equal(tip[3], '还没写');
    assert.ok(!scripts.some((s) => s.episodeId === e.id), '演示稿里这一集已经写了，不能当「还没写」的例子');
    // 第 5 节场景头：和第 2 节示意图说的是同一场
    const head = /`\[场 1\] (\S+)\s+⌂\s+(\S)[^`]*?(\d+) 条/.exec(section('## 5. 场'));
    assert.ok(head && head[1] === sc[1] && head[2] === sc[2] && head[3] === sc[3], '第 5 节场景头和第 2 节示意图说的不是同一场');
  });
});

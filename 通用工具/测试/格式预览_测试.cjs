'use strict';
/* 流水线/格式预览.js（2026-12-05 他要的）：提示词页顶上「格式预览」，弹出视频提示词格式图；图和 PDF 跟安装包走，装好存在工作文件夹 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const TOOLS = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(TOOLS, f), 'utf8');

/* 假的 h、dialog、dlgShell（照 公用/界面.js 的样子）：开了哪个框、关的时候给了什么，都记在 log */
function load() {
  const log = [];
  const h = (tag, attrs, ...kids) => {
    const node = { tag, attrs: attrs || {}, children: kids.flat(Infinity).filter(x => x != null) };
    node.cls = new Set(String(node.attrs.class || '').split(' ').filter(Boolean));
    node.classList = { add: (...c) => c.forEach(x => node.cls.add(x)) };
    return node;
  };
  const dlgShell = (title, sub, body, acts) => h('div', { class: 'dlg' }, h('h3', null, title), sub ? h('div', { class: 'dlg-sub' }, sub) : null,
    body ? h('div', { class: 'dlg-body' }, body) : null, h('div', { class: 'acts' }, acts));
  const dialog = build => new Promise(resolve => log.push(['开', build(v => { log.push(['关', v]); resolve(v); })]));
  const ctx = { h, dlgShell, dialog, window: {} };
  vm.createContext(ctx);
  vm.runInContext(read('流水线/格式预览.js'), ctx);
  return { FP: ctx.window.FormatPeek, log };
}
const textOf = n => typeof n === 'string' ? n : Array.isArray(n) ? n.map(textOf).join('') : n ? n.children.map(textOf).join('') : '';
const find = (n, ok) => !n || typeof n !== 'object' ? null : ok(n) ? n : n.children.map(c => find(c, ok)).find(Boolean) || null;

test('「格式预览」：点了弹出格式图（同文件夹的 视频提示词格式.html），写明 PDF 存在哪，「关闭」关上', async () => {
  const { FP, log } = load();
  const b = FP.btn();
  assert.equal(b.tag, 'button');
  assert.equal(textOf(b), '格式预览');
  b.attrs.onclick();
  assert.equal(log.filter(x => x[0] === '开').length, 1, '点了按钮没弹出来');

  const p = FP.open(), shell = log.filter(x => x[0] === '开').pop()[1];
  for (const c of ['dlg', 'wide', 'pin', 'fmt']) assert.ok(shell.cls.has(c), '弹窗少了 ' + c);
  assert.equal(textOf(find(shell, n => n.tag === 'h3')), '视频提示词格式');
  const fr = find(shell, n => n.tag === 'iframe');
  assert.equal(fr.attrs.src, '视频提示词格式.html');
  assert.equal(fr.attrs.class, 'fmt-peek');
  assert.equal(textOf(find(shell, n => n.cls.has('dlg-sub'))), 'PDF 版跟着软件存在工作文件夹的 通用工具\\流水线\\视频提示词格式.pdf，可以打印。');
  find(shell, n => n.tag === 'button' && textOf(n) === '关闭').attrs.onclick();
  assert.equal(await p, true);
});

test('格式图和 PDF 都在 流水线 文件夹：PDF 正好一页；图上的五栏和写稿页的五栏对得上；不引外面的东西', () => {
  const html = read('流水线/视频提示词格式.html'), pdf = fs.readFileSync(path.join(TOOLS, '流水线/视频提示词格式.pdf'));
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page(?![a-z])/g) || []).length, 1, 'PDF 要正好一页');
  for (const k of require('../公用/写稿状态.js').Zoned.FIVE) assert.ok(html.includes('>' + k + '<'), '格式图上没有「' + k + '」这一栏');
  assert.ok(!/<script|<img|https?:\/\/|@import|url\(/i.test(html), '格式图不跑脚本、不引外面的东西');
});

test('格式图与地图一致：有图的人物一句写全，没图的说话人另写五项，台词仍有四项', () => {
  const html = read('流水线/视频提示词格式.html'), map = read('../.agents/skills/annotate-live/sd25-pe地图.md');
  const person = '爸爸对应@图片1，四十来岁，短发蓝衫，嘴硬心软，嗓音低沉微哑。';
  const profile = html.match(/妈妈的音色：([^。]+)。/), line = html.match(/爸爸（[^）]+）：\{[^}]+\}/);
  assert.ok(html.includes('开口才加音色') && html.includes('没图的说话人'));
  assert.ok(!html.includes('爸爸的音色：') && !html.includes('人物图只写'));
  for (const doc of [html, map]) {
    assert.ok(doc.includes(person), '缺少人物素材短句');
    assert.ok(doc.includes('年龄感、声线质感、语速、情绪底色、发声习惯'));
    assert.ok(doc.includes('声音状态、停顿方式、重音位置、句尾处理'));
    assert.ok(doc.includes('人物录音只管音色和口音'));
    assert.ok(profile && doc.includes(profile[0]) && line && doc.includes(line[0]));
  }
  assert.equal(profile[1].split('，').length, 5);
  const T = require('../公用/台词写法.js'), draft = '【事件脚本】\n台词：\n01 ' + line[0];
  const [x] = T.linesOf(draft);
  assert.equal(x.who, '爸爸');
  assert.equal(x.how.split('，').length, 4);
  assert.deepEqual(x.says, ['别怕，有爸在。']);
  assert.equal(T.count(draft), 5);
});

test('环境与节奏：格式图、地图和编辑器提示都提醒写背景，按明快节奏处理动作', () => {
  const sheet = read('流水线/视频提示词格式.html'), map = read('../.agents/skills/annotate-live/sd25-pe地图.md');
  for (const s of [sheet, map, read('公用/写稿分区.js')]) {
    for (const word of ['背景人物', '特写不硬塞', '明快', '边说边做']) assert.ok(s.includes(word), word);
  }
  for (const s of [sheet, map]) {
    for (const word of ['邻桌', '食客', '打烊', '交稿自检']) assert.ok(s.includes(word), word);
  }
});

test('人物反应：逐条必读的地图、格式图和写稿页动作栏都提醒看听者和手上的动作', () => {
  const map = require('../../.agents/skills/annotate-live/pe-map.js');
  const rows = map.pickRows(map.parse(read('../.agents/skills/annotate-live/sd25-pe地图.md')), {});
  const rule = rows.find(r => r.块 === '人物表演与反应自检');
  assert.match(rule.要点, /只看听的人.*悬着.*切镜后.*有意停顿.*不硬加小动作/);
  assert.match(read('流水线/视频提示词格式.html'), /交稿自检.*背景、节奏和人物反应.*只看听的人.*手上的动作/);
  assert.match(read('公用/写稿分区.js'), /'动作':.*只看听的人.*手上的动作/);
});

test('美食镜头：地图、格式图和动作栏提醒检查接触后的变化', () => {
  const map = require('../../.agents/skills/annotate-live/pe-map.js');
  const rows = map.pickRows(map.parse(read('../.agents/skills/annotate-live/sd25-pe地图.md')), {});
  assert.match(rows.find(r => r.块 === '美食镜头自检').要点, /受力.*挂汁.*咬下.*切镜后.*火候.*少油/);
  assert.match(read('流水线/视频提示词格式.html'), /交稿自检.*拍美食，夹、蘸、咬后有何变化/);
  assert.match(read('公用/写稿分区.js'), /'动作':.*拍美食，夹、蘸、咬后有何变化/);
});

test('提示词页：引了 格式预览.js，顶上那一条摆「格式预览」；打安装包时三样都带上', () => {
  const page = read('流水线/提示词.html');
  assert.ok(page.includes('<script src="格式预览.js"></script>'));
  const bar = page.slice(page.indexOf("h('div', { class: 'wf-bar' }"), page.indexOf("writing.length ? h('div', { class: 'wf-jobs' }"));
  assert.ok(bar.includes('FormatPeek.btn()'), '顶上那一条没摆格式预览');
  const css = read('流水线/流水线.css');
  assert.ok(css.includes('.dlg.fmt') && css.includes('.fmt-peek'), '流水线.css 少了格式预览弹窗的样式');

  const { pickFiles, checkRefs } = require('../桌面版/scripts/bundle-list.cjs');
  const want = ['通用工具/流水线/提示词.html', '通用工具/流水线/格式预览.js', '通用工具/流水线/视频提示词格式.html', '通用工具/流水线/视频提示词格式.pdf'];
  assert.deepEqual(pickFiles(want), [...want].sort(), '安装包挑文件时漏了');
  const miss = checkRefs(want, f => read(f.replace(/^通用工具\//, ''))).filter(m => m.to === '通用工具/流水线/格式预览.js');
  assert.deepEqual(miss, [], '提示词页引的 格式预览.js 认不出');
});

'use strict';
// node --test 通用工具/测试/GEO底稿进任务书_测试.cjs
/* GEO 底稿贴进写提示词的任务书（jobs.js 的 geoPart）：给人核对的几节不贴（pe-map.js 的 geoForBook，2026-11-23 他定）。
   「依据」「来源」列的是 Blender 工程、几何数据、旧脚本，写提示词用不上，AI 点进去白费工夫；标了「只给人看」「不喂给模型」的也不贴。 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../../.agents/skills/annotate-live/pe-map.js');

const DRAFT = [
  '# 面摊 GEO 底稿', '开头一句。', '',
  '## 依据', '| E1 | `资产/场景/面摊.blend` |', '### 依据里的小节', 'E2：几何证据.json', '',
  '## 一、方位', '北是马路，照依据 E1 读的。', '```', '## 依据（代码块里的不算小标题）', '```', '',
  '## 来源与版本', 'v3 从白模读的。', '',
  '## 十、俯视草稿（只给人看，不按比例，不喂给模型）', '  [锅]  [桌]', '',
  '## 十一、场景段（进提示词【场景】）', '夜里面摊，一口大锅冒白汽。', '',
  '## 九、容易画错的（核对用，不进场景段）', '锅在桌子左边。',
].join('\n');

test('依据、来源、只给人看的几节连小节一起去掉，别的一行不动', () => {
  const t = M.geoForBook(DRAFT), ls = t.split('\n');
  for (const s of ['## 依据', '面摊.blend', '### 依据里的小节', '几何证据.json', '## 来源与版本', '从白模读的', '俯视草稿', '[锅]']) assert.ok(!ls.some(l => l.includes(s) && !l.includes('代码块')), '还在：' + s);
  const kept = DRAFT.split('\n').filter(l => ls.includes(l));
  for (const s of ['# 面摊 GEO 底稿', '开头一句。', '## 一、方位', '北是马路，照依据 E1 读的。', '## 依据（代码块里的不算小标题）', '## 十一、场景段（进提示词【场景】）',
    '夜里面摊，一口大锅冒白汽。', '## 九、容易画错的（核对用，不进场景段）', '锅在桌子左边。']) assert.ok(kept.includes(s), '少了：' + s);
  assert.ok(t.indexOf('## 一、方位') < t.indexOf('## 十一、场景段') && t.indexOf('## 十一、场景段') < t.indexOf('## 九、容易画错的'), '次序乱了');
});

test('没有要去掉的节，原样返回（换行也不动）；空的也行', () => {
  const plain = '# 破庙 GEO 底稿\r\n## 一、方位\r\n门朝南。';
  assert.equal(M.geoForBook(plain), plain);
  assert.equal(M.geoForBook(''), '');
  assert.equal(M.dropSections('## 甲\n一\n## 乙\n二', h => h.t === '甲'), '## 乙\n二');
});

/* 本机有这几个项目才查（项目文件夹不上传） */
const P = (...a) => path.resolve(__dirname, '../../项目', ...a);
const REAL = [P('李云龙大战奥特曼', '提示词', '第3-4段', 'GEO底稿.md'), P('李云龙大战奥特曼', '提示词', '全局资产', '场景', '战场GEO底稿.md'), P('童晓晓', '提示词', '第1-1段', 'GEO底稿.md')];
test('真底稿：贴进任务书的不再点名工程、几何数据、脚本；场景段、逐镜机位、本段会变的都在', { skip: !REAL.every(f => fs.existsSync(f)) && '本机没有这几份底稿' }, () => {
  const [seg, all, xx] = REAL.map(f => M.geoForBook(fs.readFileSync(f, 'utf8')));
  for (const t of [seg, all]) assert.doesNotMatch(t, /[.](blend|json|py)\b/, '还点名了文件');
  for (const s of ['## 十一、场景段', '## 十二、逐镜机位', '## 八、本段会变的', '## 九、容易画错的']) assert.ok(seg.includes(s), '少了：' + s);
  assert.ok(!seg.includes('俯视草稿') && !xx.includes('俯视草稿') && !all.includes('## 来源与版本'));
  assert.ok(all.includes('## 地标、数量与朝向') && xx.length > 200);
});
/* 场景段按条裁（2026-11-27 他定）：这一条拍不到的地标不进这一条。任务书那句话两条路都要带；任务书叫 AI 读的 scene-geo 第六节里要真有这一小节。
   起因：李云龙 3-4 镜头11（镜头在敌群里、背对我军阵地）把「沙袋墙、重机枪架在墙后」整句抄进了提示词。 */
const JOBS = fs.readFileSync(path.resolve(__dirname, '../../.agents/skills/annotate-live/jobs.js'), 'utf8');
const GEO_SKILL = fs.readFileSync(path.resolve(__dirname, '../../.agents/skills/scene-geo/SKILL.md'), 'utf8');
test('按条裁：任务书里有底稿、看图现建两条路都带这一句', () => {
  const m = /const GEO_TRIM = '([^']+)';/.exec(JOBS);
  assert.ok(m, 'jobs.js 里没找到 GEO_TRIM');
  for (const s of ['按条裁', '拍得到', '不点名', '不入画', '不改字', '背对']) assert.ok(m[1].includes(s), '那句话少了：' + s);
  const part = JOBS.slice(JOBS.indexOf('async function geoPart('), JOBS.indexOf('async function saveGeo('));
  assert.equal(part.split("' + GEO_TRIM + '").length - 1, 2, '有底稿、看图现建两条路都要带');
});
test('没有底稿的两条路（不用 GEO、没图没底稿）也带「只写拍得到的」', () => {
  const m = /const SCENE_SEEN = '([^']+)';/.exec(JOBS);
  assert.ok(m && m[1].includes('拍得到') && m[1].includes('不点名'), 'jobs.js 里没找到 SCENE_SEEN，或话不全');
  const part = JOBS.slice(JOBS.indexOf('async function geoPart('), JOBS.indexOf('async function saveGeo('));
  assert.equal(part.split("' + SCENE_SEEN").length - 1, 2, '两条路都要带');
});
test('按条裁：scene-geo 第六节有这一小节，铁律 5 不再叫整段照贴', () => {
  const six = GEO_SKILL.slice(GEO_SKILL.indexOf('## 六、翻译成场景段'), GEO_SKILL.indexOf('## 七、场景参考图的写法'));
  assert.match(six, /^### 按条裁/m, '第六节没有「按条裁」小节（任务书点名叫 AI 读它）');
  for (const s of ['拍得到的地标关系', '不点名', '不改字']) assert.ok(six.includes(s), '「按条裁」少了：' + s);
  assert.ok(!GEO_SKILL.includes('特写和空镜也照贴'), '铁律 5 还写着整段照贴');
});

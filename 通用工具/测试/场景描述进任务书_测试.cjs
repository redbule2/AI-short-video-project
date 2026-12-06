'use strict';
// node --test 通用工具/测试/场景描述进任务书_测试.cjs
/* 场景描述贴进写提示词的任务书（jobs.js 的 geoPart；2026-12-05 他定：废除 scene-geo，场景照 scene-desc 写）。
   老的 GEO 底稿照认，贴的时候给人核对的几节不贴（pe-map.js 的 geoForBook，2026-11-23 他定）：
   「依据」「来源」列的是 Blender 工程、几何数据、旧脚本，写提示词用不上，AI 点进去白费工夫；标了「只给人看」「不喂给模型」的也不贴。
   任务书真写出来是什么样，在 资产开关_测试.cjs 里跑。 */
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

test('老的 GEO 底稿：依据、来源、只给人看的几节连小节一起去掉，别的一行不动', () => {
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
test('真的老底稿：贴进任务书的不再点名工程、几何数据、脚本；场景段、逐镜机位、本段会变的都在', { skip: !REAL.every(f => fs.existsSync(f)) && '本机没有这几份底稿' }, () => {
  const [seg, all, xx] = REAL.map(f => M.geoForBook(fs.readFileSync(f, 'utf8')));
  for (const t of [seg, all]) assert.doesNotMatch(t, /[.](blend|json|py)\b/, '还点名了文件');
  for (const s of ['## 十一、场景段', '## 十二、逐镜机位', '## 八、本段会变的', '## 九、容易画错的']) assert.ok(seg.includes(s), '少了：' + s);
  assert.ok(!seg.includes('俯视草稿') && !xx.includes('俯视草稿') && !all.includes('## 来源与版本'));
  assert.ok(all.includes('## 地标、数量与朝向') && xx.length > 200);
});

/* 按条裁（2026-11-27 他定）：这一条拍不到的场地不进这一条。任务书那句话几条路都要带；贴给 AI 的 scene-desc 里也要真有这一条。
   起因：李云龙 3-4 镜头11（镜头在敌群里、背对我军阵地）把「沙袋墙、重机枪架在墙后」整句抄进了提示词。 */
const JOBS = fs.readFileSync(path.resolve(__dirname, '../../.agents/skills/annotate-live/jobs.js'), 'utf8');
const SKILL = fs.readFileSync(path.resolve(__dirname, '../../.agents/skills/scene-desc/SKILL.md'), 'utf8');
const PART = JOBS.slice(JOBS.indexOf('async function geoPart('), JOBS.indexOf('async function saveGeo('));
const said = name => { const m = new RegExp('const ' + name + " = '([^']+)'").exec(JOBS); return m ? m[1] : ''; };
const times = (text, piece) => text.split(piece).length - 1;

test('按条裁：有场景描述、看图现写两条路都带这一句', () => {
  const trim = said('SCENE_TRIM'), use = said('SCENE_USE');
  assert.ok(trim, 'jobs.js 里没找到 SCENE_TRIM');
  for (const s of ['拍不到', '不点名', '不入画', '背对']) assert.ok(trim.includes(s), '那句话少了：' + s);
  for (const s of ['【主体与关系】的开头', '方向一句', '锚点一句', '逐个点名', '人和会动的道具另起']) assert.ok(use.includes(s), '怎么用那句少了：' + s);
  assert.match(JOBS, /const SCENE_USE = '[^']+' \+ SCENE_TRIM \+ '[^']*每一镜照机位重算。';/, '怎么用那句没带按条裁，或者没说每一镜重算左右');
  assert.equal(times(PART, '+ SCENE_USE'), 2, '有场景描述、看图现写两条路都要带');
});

test('没有场景描述的两条路（人定了不写、没图没描述）也带「只写拍得到的」', () => {
  const seen = said('SCENE_SEEN');
  assert.ok(seen.includes('拍得到') && seen.includes('不点名'), 'jobs.js 里没找到 SCENE_SEEN，或话不全');
  assert.equal(times(PART, "' + SCENE_SEEN"), 2, '两条路都要带');
});

test('贴给 AI 的是 scene-desc：三步、写出来的样子、怎么用进视频提示词都在；不再读 scene-geo', () => {
  for (const s of ['1. 定方向', '2. 定锚点', '3. 点名', '只写空镜', '## 写出来的样子', '方向：在场景图的画面里', '锚点：', '要用的场地：', '## 用进视频提示词', '这一条拍不到的场地不点名']) assert.ok(SKILL.includes(s), 'scene-desc 少了：' + s);
  assert.ok(JOBS.includes("const sceneSkill = () => skill('scene-desc', '# 场景描述');"), 'jobs.js 里没找到 sceneSkill');
  const pasted = SKILL.slice(SKILL.indexOf('# 场景描述'));   // 贴进任务书的只有正文：开头给应用看的那几行不贴
  assert.ok(/^# 场景描述\r?$/m.test(SKILL) && pasted.startsWith('# 场景描述') && !/^(name|description):/m.test(pasted) && pasted.includes('## 用进视频提示词'), 'scene-desc 的大标题改了，正文掐不出来');
  assert.equal(times(PART, 'await sceneSkill()'), 1, '写视频提示词的任务书没贴 scene-desc');
  assert.ok(times(JOBS, 'await sceneSkill()') >= 4, '写字、按批注改字、照图核场景描述、写视频提示词都要贴 scene-desc');
  assert.ok(!/skill\(\s*'scene-geo'/.test(JOBS) && !JOBS.includes('GEO_PARTS') && !JOBS.includes('GEO_TRIM'), 'jobs.js 还在读废除的 scene-geo');
});

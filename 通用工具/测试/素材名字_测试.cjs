'use strict';
/* 公用/素材名字.js：稿子里的称谓对的是哪几份素材（从素材那几句里认），和称谓在一段字里的位置。
   写稿页拿它给字里的称谓画虚线、光标停上去出小图（2026-11-26） */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../公用/素材名字.js');

const say = list => list.map(x => x.name + '→' + x.refs.join(' '));

test('分四组写的：主图照「对应」认，补充的图（「……的军装参考」「共同定义」）归到同一个称谓上，主图排头一个', () => {
  const got = M.fromLines(['【人物】',
    '我军士兵对应@图片8，只采用图里六个人各不相同的五官、脸型和高矮胖瘦，不采用图里并排站着面朝镜头的站姿和灰色背景。',
    '我军士兵的军装参考@图片1，只采用红星军帽、土橄榄色纯色军装；图里正面、侧面、背面是同一身军装的三个视角。',
    '我军士兵握刀的姿势参考@图片9，只采用图里下面一排的两种姿势；图里是同一个人摆出的几种姿势。',
    '@图片8、@图片1、@图片9共同定义我军士兵这一群人：成片里是一大群士兵，人人长相各不相同。',
    '外星战士对应@图片2，只采用砖红头盔与护甲。', '我军士兵和外星战士的外貌、服装、兵器和站位不互相交换。',
    '【道具】', '大砍刀对应@图片3，只采用银灰色的宽刀身；只在我军士兵手里，每人一把。', '光柱里投兵的样子对应@图片7，只采用光柱里一串挨一串往下落的外星战士。',
    '【场景】', '@图片10作为首帧。', '该首帧定义视频开始时的构图。', '我军机枪阵地对应@图片6，这张图从沙袋墙内侧的高处斜着朝飞碟看，只采用沙袋墙的走向。',
    '【动作与声音】', '@视频1用于第2-4秒的机位和运镜，不采用白模外观、材质和场景。']);
  assert.deepEqual(say(got), ['我军士兵→@图片8 @图片1 @图片9', '外星战士→@图片2', '大砍刀→@图片3', '光柱里投兵的样子→@图片7', '我军机枪阵地→@图片6']);
});

test('不分组写的：「@图片1用于咖啡师的……」认「的」前面的称谓；场景「……参考@图片4」也是主图；补充的写在主图前面也归得上', () => {
  const got = M.fromLines(['【参考素材职责】', '@图片1用于咖啡师的五官、短发和棕色围裙，不采用图片背景。', '@图片2用于咖啡馆的木质吧台、玻璃窗和午后暖光，不采用图中人物。',
    '@音频1用于咖啡师的音色、口音、语速和情绪，台词以事件脚本为准。', '山顶观测站参考@图片4，只采用建筑结构、金属平台和阴天光线。',
    '旧木椅的磨损位置参考@图片6，只采用椅背上的划痕。', '旧木椅对应@图片5，只采用弧形椅背和深色木纹。', '@图片5、@图片6共同定义同一把旧木椅；成片里只有这一把。']);
  assert.deepEqual(say(got), ['咖啡师→@图片1 @音频1', '咖啡馆→@图片2', '山顶观测站→@图片4', '旧木椅→@图片5 @图片6']);
});

test('认不出称谓的不硬认：没填的〔 〕、太长的、空的、不是数组的', () => {
  assert.deepEqual(M.fromLines(['〔场景叫法〕参考@图片3，只采用〔空间布局、材质和光线〕，不采用图中人物。', '@图片1用于〔称谓〕的五官、发型和服装，不采用图片背景。',
    '这一个名字实在是写得太长太长了对应@图片2，只采用外形。', '', '   ']), []);
  assert.deepEqual(M.fromLines(null), []);
});

test('称谓在一段字里的位置：长的先占、不重叠、照先后排；没有名字、没有字都回空', () => {
  const t = '我军士兵持刀站在我军机枪阵地里，我军士兵盯着外星战士；外星战士扑向我军士兵。';
  const got = M.spots(t, ['我军士兵', '外星战士', '我军机枪阵地', '我军士兵持刀', '', '我军士兵']);
  assert.deepEqual(got.map(x => x.name), ['我军士兵持刀', '我军机枪阵地', '我军士兵', '外星战士', '外星战士', '我军士兵']);
  for (const x of got) assert.equal(t.slice(x.s, x.e), x.name);
  assert.deepEqual(M.spots('', ['我军士兵']), []);
  assert.deepEqual(M.spots(t, []), []);
  assert.deepEqual(M.spots(t, null), []);
});

test('写稿页接上了：引了这个文件，AI 写的行里画虚线（素材那几句自己不画）、光标停上去出小图、按住 Ctrl 点开', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '项目管理_写稿试用.html'), 'utf8');
  assert.ok(html.includes('<script src="公用/素材名字.js"></script>'));
  assert.ok(html.includes('::highlight(nm)') && html.includes('MatNames.spots(run.t, names)') && html.includes('section[data-sec="refs"]\')) for (const sp of MatNames.spots'));
  assert.ok(html.includes('function edNameAt(ed, x, y)') && html.includes('ed ? edNameAt(ed, e.clientX, e.clientY)') && html.includes('viewAsset(wm.a, groupOf(wm.a))'));
});

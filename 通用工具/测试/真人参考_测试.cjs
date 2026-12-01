'use strict';
// node 通用工具/测试/真人参考_测试.cjs
// 11-27 他要的：真人库放服务器、页面分权限；生人物资产时能挑真人当脸的参考（流水线/真人参考.js）。
// 这里试：照片放进项目起的名字（合不合命名规矩、同名怎么编号）、交给 AI 的要求、挑真人那一页交回来的东西认不认、
// 哪些能用、人物卡的规矩写着挂了真人照的照真人画、资产页接上了。不碰真项目、不开窗口。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const RealRef = require('../流水线/真人参考.js');
const FaceCard = require('../公用/人物卡.js');
const Core = require('../公用/核心.js');
const Naming = require('../公用/命名规则.js');

/* ---------- 一、起名 ---------- */
assert.equal(RealRef.stemOf('童大圣', '正脸'), '真人照_童大圣_正脸');
assert.equal(RealRef.stemOf('童大圣', '背面'), '真人照_童大圣_其他', '认不出的角度算其他');
assert.equal(RealRef.nameAt('真人照_童大圣_正脸', 'jpg', 1), '真人照_童大圣_正脸.jpg', '头一个不带数');
assert.equal(RealRef.nameAt('真人照_童大圣_正脸', 'jpg', 3), '真人照_童大圣_正脸3.jpg');
for (const raw of ['童 大圣/A:B*?"<>|', '  点点. ', 'a\tb\nc', '', '名'.repeat(60)]) {
  const s = RealRef.safe(raw);
  assert.ok(Core.nameOk(s), '放进文件名不出错：' + JSON.stringify(raw) + ' → ' + s);
  assert.ok(s.length <= 40);
}
assert.equal(RealRef.safe(''), '真人', '空的名字也有个叫法');
assert.equal(RealRef.safe('  点点. '), '点点', '末尾的点和空格去掉（Windows 不认）');
for (const angle of RealRef.ANGLES) {
  for (const i of [1, 2]) {
    const name = RealRef.nameAt(RealRef.stemOf('童大圣', angle), 'jpg', i);
    assert.equal(Naming.check(['项目', '测试', '资产', '人物和道具', name], false, { stems: () => [] }), null, '合命名规矩：' + name);
  }
}
assert.deepEqual(RealRef.DIR, ['资产', '人物和道具'], '照 AGENTS.md：一个人的参考图放 人物和道具');
console.log('真人参考：起名 ✓');

/* ---------- 二、交给 AI 的要求 ---------- */
const req = RealRef.ask('童大圣');
assert.match(req, /真人「童大圣」/);
assert.match(req, /本人同意过/);
assert.match(req, /要像他本人/);
assert.match(req, /「图1」/, '出图提示词里用图N指照片：出图时照片一起交给 Codex');
console.log('真人参考：要求 ✓');

/* ---------- 三、挑真人那一页交回来的 ---------- */
const buf = n => new Uint8Array(n).buffer;
const good = { type: 'real-person-picked', for: '童爸爸', person: { id: 'rp_1', name: '童大圣' }, photos: [{ angle: '正脸', format: 'jpg', bytes: buf(10) }, { angle: '侧脸', format: 'webp', bytes: buf(10) }] };
assert.equal(RealRef.checkPicked(good), '');
assert.match(RealRef.checkPicked(null), /没有人名/);
assert.match(RealRef.checkPicked({ ...good, type: 'x' }), /没有人名/);
assert.match(RealRef.checkPicked({ ...good, person: { name: ' ' } }), /没有人名/);
assert.match(RealRef.checkPicked({ ...good, photos: [] }), /1～3 张/);
assert.match(RealRef.checkPicked({ ...good, photos: Array(4).fill(good.photos[0]) }), /1～3 张/);
assert.match(RealRef.checkPicked({ ...good, photos: [{ angle: '背面', format: 'jpg', bytes: buf(10) }] }), /认不出/);
assert.match(RealRef.checkPicked({ ...good, photos: [{ angle: '正脸', format: 'gif', bytes: buf(10) }] }), /认不出/);
assert.match(RealRef.checkPicked({ ...good, photos: [{ angle: '正脸', format: 'jpg', bytes: buf(0) }] }), /空的或太大/);
assert.match(RealRef.checkPicked({ ...good, photos: [{ angle: '正脸', format: 'jpg', bytes: buf(8 * 1024 * 1024 + 1) }] }), /空的或太大/);
console.log('真人参考：交回来的东西 ✓');

/* ---------- 四、哪些能用：人物，不是关键帧、不是只用文字的 ---------- */
assert.equal(RealRef.usable({ cat: '人物' }), true);
assert.equal(RealRef.usable({ cat: '人物', frame: true }), false);
assert.equal(RealRef.usable({ cat: '人物', txtOnly: true }), false);
assert.equal(RealRef.usable({ cat: '道具' }), false);
assert.equal(RealRef.usable({ cat: '场景' }), false);
assert.equal(RealRef.usable(null), false);
assert.equal(RealRef.button({}, { cat: '道具' }, false), null, '不是人物：不摆钮（也不碰页面）');
console.log('真人参考：哪些能用 ✓');

/* ---------- 五、人物卡的规矩、资产页接上了 ---------- */
assert.match(FaceCard.RULE, /不是任何真人的肖像（参考图里有真人库照片的，名字是「真人照_……」，本人同意过：长相照照片里的真人画/, '没挂真人照的照旧不像任何真人；挂了的照真人画');
const tools = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(tools, '流水线', '资产.html'), 'utf8');
assert.ok(html.indexOf('<script src="真人参考.js"></script>') > html.indexOf('<script src="资产详情.js"></script>'), '资产页装了真人参考.js');
assert.match(fs.readFileSync(path.join(tools, '流水线', '资产详情.js'), 'utf8'), /typeof RealRef === 'object' \? RealRef\.button\(s, w, busy\) : null/, '弹窗字那一块下面那一排摆「用真人脸」');
assert.ok(RealRef.PICK.startsWith('/通用工具/桌面版/页面/考试/index.html#/real-person/pick'), '挑真人开的是桌面版那份页面（只有它能经壳子问服务器）');
console.log('真人参考：接上了 ✓');
console.log('真人参考_测试 全部通过');

'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { check } = require('../公用/台词表达.js');
const Voice = require('../公用/音色.js');
const T = require('../公用/台词写法.js');

const tone = '爸爸的音色：四十岁左右，低沉微哑，语速偏慢，沉稳温和，咬字扎实。';
const how = '声音压低，“别怕”后停半拍，重读“爸”，“在”字轻轻落下';
const dad = '爸爸（' + how + '）：{别怕，有爸在。}';
const mom = '妈妈（画外，放轻声音，一口气说完，咬住“好”，轻收）：{好。}';
const both = tone + '\n' + tone.replace('爸爸', '妈妈');
const draft = (line, voice = tone) => ['【主体与关系】', '门边有一张桌子。', voice,
  '【事件脚本】', line, '声音包括说话声。', '【保持一致】', '保持门的位置。'].join('\n');

test('原话没加花括号和照搬别的句子的停顿、重音都提示', () => {
  assert.match(check(draft('动作：' + dad.replace(/[{}]/g, ''))).join(), /放进 \{\}/);
  assert.match(check(draft(dad.replace('重读“爸”', '重读“我”'))).join(), /“我”/);
  assert.match(check(draft(dad.replace('“别怕”后', '“别跑”后'))).join(), /“别跑”/);
  assert.deepEqual(check(draft(dad.replace('：{', '：\n{'))), []);
});

test('五栏、合并、对话稿共用。括号里的重音和停顿不算进台词字数', () => {
  assert.deepEqual(check(draft('镜头1：\n动作：爸爸点头，' + dad + '爸爸握紧拳头。')), []);
  assert.deepEqual(check(draft('镜头1：爸爸点头，' + dad + mom, both)), []);
  const text = draft('台词：\n01 ' + dad + '\n02 ' + mom, both);
  assert.deepEqual(check(text), []);
  assert.equal(T.count(text), 6);
  assert.deepEqual(check('\uFEFF' + text.replaceAll('\n', '\r\n').replaceAll('爸爸', '〖爸爸〗')), []);
});

test('每句各写四项，检查缺项、占位、空话和颠倒的标签', () => {
  for (const s of ['爸爸：{别怕。}', '爸爸（大声说）：{别怕。}', '（' + how + '）：{别怕。}',
    mom.replace('轻收', '待填'), mom.replace('一口气说完，', ''), dad.replace('声音压低', '声音状态'),
    dad.replace('重读“爸”', ''), dad.replace('重读“爸”', '〔重音位置〕'), dad.replace('重读“爸”', '……'),
    dad.replace('声音压低', '停顿方式：半拍'), dad + '{别怕。}']) {
    assert.match(check(draft('动作：' + s, both)).join('\n'), /声音状态，停顿方式，重音位置，句尾处理/, s);
  }
  assert.equal(check(draft('台词：\n01 ' + dad + '\n02 爸爸：{你别哭。}')).length, 1);
});

test('支持画外、英文标点、引用的半句里有逗号、动作后面折行', () => {
  const wrapped = dad.replace('爸爸', '只听见爸爸').replace('，“别怕”后', '，\n“别怕，有爸在”后').replace('：{', '：\n{');
  assert.deepEqual(check(draft('镜头1：爸爸进了门。' + wrapped, tone.replace('，低', '，\n低'))), []);
  assert.deepEqual(check(draft('动作：' + mom.replaceAll('，', ',').replace('（', '(').replace('）：', '):'), both)), []);
  assert.deepEqual(check(draft('动作：画外爸爸（' + how + '）：{别怕，有爸在。}')), []);
});

test('有图说话人用短句，无图保留五项，换分组、混用、反复开口都不重复写', () => {
  const intro = '爸爸对应@图片1，四十来岁，短发蓝衫，嘴硬心软，嗓音低沉微哑。';
  const opt = { profiles: { 爸爸: ['三十岁上下', '声线低沉微哑', '语速偏慢', '沉稳', '咬字清楚'] } };
  for (const head of ['【参考素材职责】', '【人物】']) {
    const t = head + '\n' + intro + '\n' + draft('镜头1：' + dad + mom + dad, tone.replace('爸爸', '妈妈'));
    assert.deepEqual(check(t, '', opt), []);
    assert.deepEqual(check(t.replace('，嗓音低沉微哑', '，\n嗓音低沉微哑')), []);
    assert.match(check(t.replace('嗓音低沉微哑', '嗓音清脆'), '', opt).join(), /爸爸的声线质感/);
    assert.match(check(t.replace('嗓音低沉微哑', '嗓音清脆'), t, opt).join(), /爸爸的声线质感/);
    assert.match(check(t.replace('门边有一张桌子。', tone)).join(), /只写一次/);
    assert.match(check(t.replace(intro, intro + '\n' + intro)).join(), /只写一次/);
    assert.match(check(t.replace('嗓音低沉微哑', '嗓音低沉微哑，嗓音清亮')).join(), /只写一次/);
    for (const wrong of ['', '嗓音', '嗓音待定', '嗓音〔声线质感〕'])
      assert.match(check(t.replace('嗓音低沉微哑', wrong)).join(), /爸爸的音色写在人物句末/);
    assert.match(check(t.replace('爸爸对应', '童爸爸对应')).join(), /爸爸的音色/);
  }
  const bare = '【人物】\n' + intro + '\n【事件脚本】\n镜头1：' + dad;
  assert.deepEqual(check(bare), []);
  assert.deepEqual(check(bare.replace('镜头1：', '台词：\n01 ')), []);
  assert.match(check(bare.replace('【人物】', '【未采用素材】')).join(), /爸爸的音色/);
});

test('无图人物的五项音色只认【主体与关系】里对应的人。重复开口不用重复写', () => {
  assert.deepEqual(check(draft('镜头1：' + dad + dad)), []);
  assert.match(check(draft('动作：' + dad + mom)).join('\n'), /妈妈的音色/);
  assert.match(check(draft('台词：\n01 童' + dad)).join('\n'), /童爸爸的音色/);
  assert.match(check(draft('动作：' + dad).replace('【主体与关系】', '【参考素材职责】')).join('\n'), /爸爸的音色/);
  for (const s of [tone.replace('低沉微哑，', ''), tone.replace('低沉微哑', '声线质感'),
    tone.replace('沉稳温和', ''), tone.replace('咬字扎实', '〔待定〕')]) {
    assert.match(check(draft('动作：' + dad, s)).join('\n'), /年龄感，声线质感，语速，情绪底色，发声习惯/);
  }
  assert.match(check(draft('动作：' + dad, tone + '\n' + tone)).join('\n'), /只写一次/);
  const row = { 音色描述: Object.fromEntries(Voice.FIELDS.map((k, i) => [k, ['中年', '低沉，微哑', '缓慢', '平和', '咬字清楚'][i]])) };
  assert.deepEqual(check(draft('动作：' + dad, '爸爸的音色：' + Voice.description(row) + '。')), []);
});

test('只查事件脚本人物讲话。旁白、歌、无台词、旧格式豁免，角色在画外讲话仍查', () => {
  for (const s of ['镜头1：只有树影。', '镜头1：旁白：{冬天过去了。}', '动作：旁白（画外）：{一晃就是春天。}',
    '唱词：\n01 爸爸（轻轻地）：{好。}', '动作：爸爸轻声唱道：{好。}']) assert.deepEqual(check(draft(s, '')), []);
  assert.deepEqual(check('【生成目标】\n{一句话}\n' + draft('镜头1：爸爸点头。') + '\n{一句话}'), []);
  assert.deepEqual(check('本段事件：爸爸唱歌\n分镜\n镜头1：爸爸：{好。}'), []);
  assert.match(check(draft('镜头1：旁白：{一晃就是春天。}妈妈（画外）：{好。}', '')).join('\n'), /好。/);
});

test('已有稿只查变动，旧句挪位置和改动作不受影响，同一句又说一次仍要检查', () => {
  const old = draft('动作：爸爸点头，爸爸：{别怕。}', '');
  assert.deepEqual(check(old.replace('点头', '摇头'), old), []);
  assert.match(check(old.replace('别怕。', '快走。'), old).join('\n'), /快走。/);
  assert.equal(check(old.replace('别怕。}', '别怕。}爸爸：{别怕。}'), old).length, 1);
  assert.deepEqual(check(draft('动作：' + dad, ''), old), [], '不强求给旧稿补整段音色');
  const wrong = old.replace('门边', '爸爸的音色：低沉。\n门边');
  assert.match(check(wrong, old).join('\n'), /五项/);
  assert.deepEqual(check(wrong.replace('点头', '摇头'), wrong), []);
});

test('只换一种分镜写法时可跳过音色，仍查台词', () => {
  const opt = { skipVoice: true }, text = '【事件脚本】\n镜头1：' + dad;
  assert.deepEqual(check(text, '', opt), []);
  assert.match(check(text, '').join('\n'), /爸爸的音色/);
  assert.match(check(text.replace(how, '低声'), '', opt).join('\n'), /重音位置/);
});

test('只要求沿用人物已经定下的几项，未填的可按戏补，改动已有项会提示', () => {
  const opt = { profiles: { 爸爸: ['', '低沉微哑', '', '', '咬字扎实'] } };
  assert.deepEqual(check(draft(dad, tone.replace('沉稳温和', '平和')), '', opt), []);
  assert.match(check(draft(dad, tone.replace('低沉微哑', '明亮')), '', opt).join(), /声线质感/);
});

// L1：卡片版剧本页「画成什么样」的纯逻辑（js/views/script/look.js）
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../../改编工作台/js/views/script/look.js';
import { kit } from './tools/公用.mjs';

const beat = (id, sec) => ({ id, text: '△ 她抬头看了一眼。', sec });
const script = (...scenes) => ({ scenes: scenes.map((beats, i) => ({ id: 's' + i, beats })) });

describe('集数条的一格', () => {
  test('还没写、排队、暂停、正在写', () => {
    assert.deepEqual(L.stripCell(null), { cls: '', text: '还没写' });
    assert.equal(L.stripCell(null, { queued: true }).cls, 'is-queued');
    assert.equal(L.stripCell(null, { paused: true }).cls, 'is-paused');
    assert.equal(L.stripCell(null, { busy: true }).cls, 'is-busy');
    assert.equal(L.stripCell({ status: 'draft' }, { busy: true }).cls, 'is-busy');
  });
  test('写了的三种：初稿、改到一半、定稿', () => {
    assert.deepEqual(L.stripCell({ status: 'draft' }), { cls: 'is-w', text: 'AI 初稿' });
    assert.deepEqual(L.stripCell({ status: 'edited' }), { cls: 'is-w is-edited', text: '改到一半' });
    assert.deepEqual(L.stripCell({ status: 'final' }), { cls: 'is-w is-final', text: '定稿' });
    assert.equal(L.stripCell({ status: 'draft' }, { demo: true }).text, 'AI 初稿 · 示意稿');
  });
});

describe('时长色带', () => {
  const st = { episodeSec: 120 };
  test('超过目标：刻度在中间，越线的那一段只红后半截，后面的整段红', () => {
    const d = L.durationBar(script([beat('a', 60), beat('b', 50)], [beat('c', 20), beat('d', 30)]), st);
    assert.equal(d.total, 160);
    assert.equal(d.target, 120);
    assert.equal(d.beats, 4);
    assert.equal(d.tickPct, 75);
    assert.equal(d.fillPct, 100);
    assert.equal(d.over, true);
    assert.equal(d.warn, true);          // 160 > 138
    assert.equal(d.near, true);          // 75% 算靠右
    assert.deepEqual(d.segs.map((s) => s.pct), [37.5, 31.25, 12.5, 18.75]);
    assert.deepEqual(d.segs.map((s) => s.overPct), [0, 0, 50, 100]);
    assert.deepEqual(d.segs.map((s) => [s.no, s.scene, s.alt]), [[1, 0, false], [2, 0, false], [3, 1, true], [4, 1, true]]);
    assert.equal(Math.round(d.segs.reduce((k, s) => k + s.pct, 0)), 100);
  });
  test('没到目标：刻度在最右，后面留空槽', () => {
    const d = L.durationBar(script([beat('a', 30), beat('b', 30)]), st);
    assert.equal(d.total, 60);
    assert.equal(d.tickPct, 100);
    assert.equal(d.fillPct, 50);
    assert.equal(d.over, false);
    assert.equal(d.warn, false);
    assert.equal(d.near, true);
    assert.deepEqual(d.segs.map((s) => s.overPct), [0, 0]);
  });
  test('超一点点不算警告；刻度靠左时在刻度下面写目标', () => {
    const a = L.durationBar(script([beat('a', 125)]), st);
    assert.equal(a.over, true);
    assert.equal(a.warn, false);
    const b = L.durationBar(script([beat('a', 100), beat('b', 100), beat('c', 100)]), st);
    assert.equal(b.tickPct, 40);
    assert.equal(b.near, false);
  });
  test('空的一条不出段，但条数照算；空稿子不出错', () => {
    const d = L.durationBar(script([{ id: 'e', text: '' }, beat('a', 10)]), st);
    assert.equal(d.beats, 2);
    assert.deepEqual(d.segs.map((s) => s.no), [2]);
    const z = L.durationBar({ scenes: [] }, st);
    assert.equal(z.total, 0);
    assert.deepEqual(z.segs, []);
    assert.equal(z.fillPct, 0);
    assert.doesNotThrow(() => L.durationBar(null, null));
  });
  test('没定时长的条按字数估，和别处算的一样', () => {
    const d = L.durationBar(script([{ id: 'a', text: '△ 她抬头看了一眼。' }]), st);
    assert.ok(d.total >= 3);
    assert.equal(d.segs[0].sec, d.total);
  });
});

describe('头像上的字', () => {
  test('默认一个字；第一个字撞了都写两个字', () => {
    const m = L.avatarText(['夏', '阿婆', '阿秋', '周屿']);
    assert.equal(m.get('夏'), '夏');
    assert.equal(m.get('阿婆'), '阿婆');
    assert.equal(m.get('阿秋'), '阿秋');
    assert.equal(m.get('周屿'), '周');
  });
  test('英文名取首字母大写；重复的名字、空名字不算', () => {
    const m = L.avatarText(['david', 'Dora', '', '夏', '夏', null]);
    assert.equal(m.get('david'), 'Da');
    assert.equal(m.get('Dora'), 'Do');
    assert.equal(m.get('夏'), '夏');
    assert.equal(m.size, 3);
    assert.equal(L.avatarText(null).size, 0);
  });
});

describe('场景头的小图标、台词后面的小字', () => {
  test('内外', () => {
    assert.equal(L.sceneIoIcon('内'), 'indoor');
    assert.equal(L.sceneIoIcon('外景'), 'outdoor');
    assert.equal(L.sceneIoIcon('内外'), null);
    assert.equal(L.sceneIoIcon(''), null);
  });
  test('白天黑夜', () => {
    assert.equal(L.sceneTimeIcon('日'), 'sun');
    assert.equal(L.sceneTimeIcon('深夜'), 'moon');
    assert.equal(L.sceneTimeIcon('黄昏'), null);
    assert.equal(L.sceneTimeIcon(undefined), null);
  });
  test('OS / VO', () => {
    assert.equal(L.voiceLabel('OS'), '心里话');
    assert.equal(L.voiceLabel('VO'), '画外音');
    assert.equal(L.voiceLabel('电话里'), '电话里');
    assert.equal(L.voiceLabel(''), '');
  });
});

describe('图标表里有卡片版要用的那几个（12-14 起用软件共用的 UI.ICON，公用/界面.js）', () => {
  test('画面、字幕、音效、备注、内、外、日', () => {
    kit();
    for (const n of ['film', 'caption', 'sound', 'note', 'indoor', 'outdoor', 'sun', 'moon', 'columns']) {
      assert.match(window.UI.ICON[n] || '', /^<(path|circle|rect)/, '少了图标 ' + n);
    }
  });
});

describe('行首的小色块（【里】【外】）', () => {
  test('认出来，正文里不再带它', () => {
    assert.deepEqual(L.lineTag('【里】梦里的三号码头。'), { tag: '里', rest: '梦里的三号码头。' });
    assert.deepEqual(L.lineTag('【外】 周屿拉开卷帘门'), { tag: '外', rest: '周屿拉开卷帘门' });
    assert.deepEqual(L.lineTag('【里】'), { tag: '里', rest: '' });
    assert.deepEqual(L.lineTag('【回忆】雨夜'), { tag: '回忆', rest: '雨夜' });
  });
  test('不是小标签的不动', () => {
    assert.equal(L.lineTag('梦里的三号码头。'), null);
    assert.equal(L.lineTag('屏幕：【里】'), null);          // 不在行首
    assert.equal(L.lineTag('【三个字】不算'), null);        // 超过两个字
    assert.equal(L.lineTag('【3】条号不算'), null);
    assert.equal(L.lineTag('【 】空的不算'), null);
    assert.equal(L.lineTag(''), null);
    assert.equal(L.lineTag(undefined), null);
  });
  test('正文的结尾和原文对齐，点字换算光标不用改', () => {
    const raw = '△ 【里】三号码头';
    const t = L.lineTag('【里】三号码头');
    assert.equal(L.lineCaret(raw, [...t.rest].length, 0), raw.indexOf('三'));
    assert.equal(L.lineCaret(raw, [...t.rest].length, 2), raw.indexOf('三') + 2);
    assert.equal(L.lineCaret('△ 【里】', 0, 0, 'before'), '△ 【里】'.length);
  });
  test('颜色跟着字走', () => {
    assert.equal(L.lineTagClass('里'), 'tag-in');
    assert.equal(L.lineTagClass('外'), 'tag-out');
    assert.equal(L.lineTagClass('回忆'), 'tag-x');
  });
});

describe('AI 正在写的原稿，一行是什么', () => {
  test('空行、集名、接讲钩', () => {
    assert.deepEqual(L.streamLineKind(''), { kind: 'gap' });
    assert.deepEqual(L.streamLineKind('   '), { kind: 'gap' });
    assert.deepEqual(L.streamLineKind('第3集｜阿婆的钥匙'), { kind: 'title', no: 3, text: '阿婆的钥匙' });
    assert.deepEqual(L.streamLineKind('接：阿婆把钥匙塞给见夏。'), { kind: 'jjg', key: '接', text: '阿婆把钥匙塞给见夏。' });
    assert.deepEqual(L.streamLineKind('钩: 写的是她自己的名字。'), { kind: 'jjg', key: '钩', text: '写的是她自己的名字。' });
  });
  test('场', () => {
    assert.deepEqual(L.streamLineKind('场1｜内｜修理铺｜夜｜现在'), { kind: 'scene', no: 1, place: '修理铺', rest: ['内', '夜', '现在'] });
    assert.deepEqual(L.streamLineKind('场 2 | 外 | 灯塔底下 | 夜'), { kind: 'scene', no: 2, place: '灯塔底下', rest: ['外', '夜'] });
    assert.deepEqual(L.streamLineKind('场3｜码头'), { kind: 'scene', no: 3, place: '码头', rest: [] });
    assert.deepEqual(L.streamLineKind('场4｜｜码头｜'), { kind: 'scene', no: 4, place: '码头', rest: [] });
  });
  test('条号', () => {
    assert.deepEqual(L.streamLineKind('【1】〔第6章〕'), { kind: 'beat', no: 1, src: '第6章' });
    assert.deepEqual(L.streamLineKind('【12】〔新编〕'), { kind: 'beat', no: 12, src: '新编' });
    assert.deepEqual(L.streamLineKind('【3】'), { kind: 'beat', no: 3, src: '' });
    assert.deepEqual(L.streamLineKind('[4]（第2章）'), { kind: 'beat', no: 4, src: '第2章' });
  });
  test('别的都是普通的一行（写到一半的也是）', () => {
    for (const s of ['△ 雾很大。', '林见夏：阿婆说的柜子……就在这儿？', '字幕：三年后', '【1', '【里】码头', '场', '第3集', '接着走。'])
      assert.deepEqual(L.streamLineKind(s), { kind: 'line' }, s);
  });
});

describe('流式那块盒子：接着排还是从头排（look.streamKeep）', () => {
  test('新原稿接着排好的那几行往下写 → 接着排', () => {
    assert.equal(L.streamKeep([], ['a']), 0);
    assert.equal(L.streamKeep(['a', 'b'], ['a', 'b']), 2);
    assert.equal(L.streamKeep(['a', 'b'], ['a', 'b', 'c', 'd']), 2);
  });
  test('AI 从头再写：第一块比原来还长、开头不一样 → 从头排', () => {
    assert.equal(L.streamKeep(['第 1 集｜旧', '场1｜内｜旧｜日', '【1】', '△ 旧'], ['第 1 集｜新', '场1｜外｜新｜夜', '【1】', '△ 新', '周屿：新']), 0);
  });
  test('原稿变短了（清空、换集回来）→ 从头排', () => {
    assert.equal(L.streamKeep(['a', 'b'], ['a']), 0);
    assert.equal(L.streamKeep(['a'], []), 0);
    assert.equal(L.streamKeep(null, null), 0);
  });
});

describe('头像：前两个字也一样的名字', () => {
  test('林见夏 / 林见秋 → 林夏 / 林秋（取第一个和同组别人不一样的字）', () => {
    const m = L.avatarText(['林见夏', '林见秋', '周屿']);
    assert.equal(m.get('林见夏'), '林夏');
    assert.equal(m.get('林见秋'), '林秋');
    assert.equal(m.get('周屿'), '周');
    assert.notEqual(m.get('林见夏'), m.get('林见秋'));
  });
  test('三个人同姓：各取各的', () => {
    const m = L.avatarText(['林见夏', '林见秋', '林大']);
    assert.equal(m.get('林见夏'), '林夏');
    assert.equal(m.get('林见秋'), '林秋');
    assert.equal(m.get('林大'), '林大');
  });
});

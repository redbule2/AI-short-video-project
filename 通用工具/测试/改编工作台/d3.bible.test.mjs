// D3：故事档案「停手就存」的纯逻辑 + 人物「说过的话」新旧两种写法都认
import test from 'node:test';
import assert from 'node:assert/strict';
import { liveValue, LIVE_MS } from '../../改编工作台/js/views/bible/common.js';
import { sampleItem } from '../../改编工作台/js/views/bible/people.js';

test('停手 0.8 秒就收', () => { assert.equal(LIVE_MS, 800); });

test('liveValue：和上次收进去的一样就不收', () => {
  assert.equal(liveValue('一句话', '一句话', false), null);
  assert.equal(liveValue('一句话  ', '一句话', false), null);          // 末尾空白不算改
  assert.equal(liveValue('一句话\n', '一句话', true), null);
});

test('liveValue：改了就给出要存的字；单行把换行并成空格', () => {
  assert.equal(liveValue('一句话。又一句', '一句话', false), '一句话。又一句');
  assert.equal(liveValue('上\n下', '', false), '上 下');
  assert.equal(liveValue('上\n下', '', true), '上\n下');
  assert.equal(liveValue('', '原来的字', true), '');                    // 删光也要存
});

test('sampleItem：旧的纯字符串和新的 { line, from } 都认', () => {
  assert.deepEqual(sampleItem('你来晚了'), { line: '你来晚了', from: null, obj: false });
  assert.deepEqual(sampleItem({ line: '潮水要涨了', from: 'c0003' }), { line: '潮水要涨了', from: 'c0003', obj: true });
  assert.equal(sampleItem(''), null);
  assert.equal(sampleItem({}), null);
  assert.equal(sampleItem(null), null);
});

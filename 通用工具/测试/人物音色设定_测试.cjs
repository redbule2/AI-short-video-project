'use strict';
// 只在内存里点人物行的按钮，模拟 AI 的回复，不启动外部应用。
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Voice = require('../公用/音色.js');
const source = fs.readFileSync(path.resolve(__dirname, '../流水线/音色绑定.js'), 'utf8');
const sample = { 年龄感: '青年', 声线质感: '清亮', 语速: '快', 情绪底色: '活泼', 发声习惯: '咬字轻' };

function setup() {
  const row = { 名: '小杨', 描写: '蓝上衣', 音色: '资产/人物和道具/小杨_音色.wav' };
  let job = null, count = 0, request;
  const fields = {}, buttons = {}, noop = () => {};
  const h = (tag, props, ...children) => {
    const el = { ...props, replaceChildren: noop, classList: { add: noop } };
    if (tag === 'button') buttons[children[0]] = el;
    return el;
  };
  const api = vm.runInNewContext(source + '\nVoiceBind', {
    F: { name: '测试', doc: { 人物: [row] } }, Voice, AI: { ok: true }, h,
    entryOf: () => row, lister: () => async () => [], byZh: noop, repaintRefs: noop,
    NO: { set: new Set() }, noKey: noop, sayNo: noop, jsonSame: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    jobOf: () => job, jobLive: j => j?.状态 === '在做', jobLine: noop, touch: () => count++,
    field: (k, input) => fields[k] = input, dlgShell: () => h('div', {}),
    dialog: build => new Promise(resolve => build(resolve)),
    startJob: async body => { request = body; job = { id: '1', 状态: '在做' }; },
  });
  return { row, fields, buttons, request: () => request, count: () => count,
    open: () => api.buttons(row.名, noop)[0].onclick({ stopPropagation: noop }),
    finish() { job = { id: '1', 状态: '做完', 音色描述: sample }; api.jobDone(); } };
}

test('音色建议到达时保留输入，点只填空项和保存，录音与外貌都不变', async () => {
  const t = setup();
  t.open();
  assert.deepEqual(Object.keys(t.fields), Voice.FIELDS);
  t.fields.年龄感.value = '听着四十岁';
  await t.buttons['让 AI 帮写'].onclick();
  assert.equal(t.request().事, '拟音色');
  assert.equal(t.request().参数.音色描述.年龄感, '听着四十岁');
  t.fields.语速.value = '略慢';
  t.finish();
  t.buttons.只填空项.onclick();
  assert.equal(t.count(), 0);
  t.buttons.保存音色.onclick(); await new Promise(setImmediate);
  assert.deepEqual(Voice.profile(t.row), { ...sample, 年龄感: '听着四十岁', 语速: '略慢' });
  assert.equal(t.row.音色, '资产/人物和道具/小杨_音色.wav');
  assert.equal(t.row.描写, '蓝上衣');
  assert.equal(t.count(), 1);
});

test('全部填入再取消不落盘。手填和清空也不依赖 AI', async () => {
  const t = setup();
  t.open(); t.finish(); t.buttons.全部填入.onclick();
  assert.equal(t.fields.声线质感.value, sample.声线质感);
  t.buttons.取消.onclick(); await new Promise(setImmediate);
  assert.equal(t.row.音色描述, undefined);
  t.open(); t.fields.情绪底色.value = '温和';
  t.buttons.保存音色.onclick(); await new Promise(setImmediate);
  assert.equal(Voice.description(t.row), '温和');
  t.open(); t.fields.情绪底色.value = '';
  t.buttons.保存音色.onclick(); await new Promise(setImmediate);
  assert.equal(t.row.音色描述, undefined);
});

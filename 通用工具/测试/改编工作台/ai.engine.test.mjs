// F2：引擎（12-14 起 R1–R3：小说改编不再自己叫 AI，一份一份交给 session 凑成一轮，交给软件的 AI 任务；
//     没接上本机服务时只有测试用的假引擎）。session 用假的，不开本机服务、不叫任何 AI。
process.env.MOCK_DELAY_MS = '0';

import test from 'node:test';
import assert from 'node:assert/strict';
import { runAI, createRunAI, EngineError, MESSAGES, parseJsonLoose } from '../../改编工作台/server/ai/engine.mjs';

const textSpec = (text) => ({ name: 't', version: 't-1', system: '', build: () => 'x', schema: null, mock: () => text });
// 假的 session：answers 一回给一个（函数就照问的那一份现算），记下每回问的
function fakeSession(answers, engine = 'mock') {
  const asks = [];
  return {
    asks,
    channel: engine,
    ask: async (o) => {
      asks.push(o);
      const a = answers[Math.min(asks.length - 1, answers.length - 1)];
      return { text: typeof a === 'function' ? a(o) : a, engine, round: 'r' + asks.length };
    },
  };
}

test('假引擎（没接上本机服务、settings 里 engine: mock）：文本一次交回，不吐字', async () => {
  const text = '一二三四五六七八九十'.repeat(5);
  const r = await runAI({ spec: textSpec(text), input: {}, settings: { engine: 'mock' } });
  assert.equal(r.text, text);
  assert.equal(r.json, null);
  assert.equal(r.engine, 'mock');
  assert.equal(typeof r.ms, 'number');
});

test('假引擎：对象结果 + schema + validate 通过；中止 → aborted', async () => {
  const spec = { name: 'o', schema: { type: 'object' }, build: () => '', mock: (i) => ({ n: i.n * 2 }), validate: (j) => (j.n === 4 ? [] : ['n 不对']) };
  const r = await runAI({ spec, input: { n: 2 }, settings: { engine: 'mock' } });
  assert.deepEqual(r.json, { n: 4 });
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(runAI({ spec: textSpec('字'), input: {}, signal: ac.signal, settings: { engine: 'mock' } }), (e) => e instanceof EngineError && e.code === 'aborted');
});

test('没接上本机服务、也不是假引擎：报「没接上」，不叫任何 AI', async () => {
  for (const settings of [{}, { engine: 'claude' }, undefined]) {
    await assert.rejects(runAI({ spec: textSpec('x'), input: {}, settings }), (e) => e.code === 'noLink' && e.message === MESSAGES.noLink);
  }
});

test('接上了：交给 session 问这一份（带 what），引擎记交给的那个渠道', async () => {
  const s = fakeSession(['好的'], 'codex');
  const r = await runAI({ spec: textSpec('不用它'), input: {}, what: '第3集', session: s, settings: { engine: 'mock' } });
  assert.equal(r.text, '好的');
  assert.equal(r.engine, 'codex');
  assert.equal(s.asks.length, 1);
  assert.equal(s.asks[0].what, '第3集');
  assert.equal(s.asks[0].prompt, 'x', '接上了就照提示词问，settings 里的假引擎不算数');
});

test('schema 校验失败 → 下一轮带着错误原因再问，第二次过了', async () => {
  const s = fakeSession(['{"a":1}', '{"b":2}']);
  const spec = { name: 's', schema: { type: 'object' }, build: () => '原始提示', validate: (j) => (j.b ? [] : ['缺少字段 b']) };
  const r = await runAI({ spec, input: {}, session: s });
  assert.deepEqual(r.json, { b: 2 });
  assert.equal(s.asks.length, 2);
  assert.equal(s.asks[0].prompt, '原始提示');
  assert.ok(s.asks[1].prompt.startsWith('原始提示'));
  assert.ok(s.asks[1].prompt.includes('缺少字段 b'));
});

test('这一份没交回来（空的）：下一轮告诉它一定要交', async () => {
  const s = fakeSession(['', '{"b":1}']);
  const r = await runAI({ spec: { name: 's', schema: { type: 'object' }, build: () => 'p' }, input: {}, session: s });
  assert.deepEqual(r.json, { b: 1 });
  assert.match(s.asks[1].prompt, /上一回没交这一份的回答，这次一定要交/);
});

test('schema 校验一直不过 → 最多再问 2 次后报 failed（带 validation，外层不再问）', async () => {
  const s = fakeSession(['not json']);
  await assert.rejects(runAI({ spec: { name: 's', schema: { type: 'object' }, build: () => 'p' }, input: {}, session: s }),
    (e) => e.code === 'failed' && e.validation === true && e.message === 'AI 这次没答上来，再试一次');
  assert.equal(s.asks.length, 3);
});

test('session 报的错原样往上抛（断开、这一轮没做成、取消）', async () => {
  for (const code of ['link', 'round', 'aborted']) {
    const run = createRunAI();
    const session = { ask: async () => { throw new EngineError(code); } };
    await assert.rejects(run({ spec: textSpec('x'), input: {}, session }), (e) => e.code === code && e.message === MESSAGES[code]);
  }
});

test('给编剧看的话：不带感叹号，不说 token、提示词、模型、Claude', () => {
  for (const [k, m] of Object.entries(MESSAGES)) {
    assert.ok(!/[!！]/.test(m), k);
    assert.ok(!/token|提示词|模型|Claude|claude/i.test(m), k + '：' + m);
  }
  assert.equal(new EngineError('link').message, MESSAGES.link);
  assert.match(MESSAGES.round, /再试一次/);
});

test('parseJsonLoose 能从围栏和前后废话里抠出 JSON', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('好的：[1,2] 完'), [1, 2]);
  assert.equal(parseJsonLoose('没有'), undefined);
});

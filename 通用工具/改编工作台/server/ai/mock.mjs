// 测试用的假引擎（12-14 起界面上没有「演示模式」了）：没接上本机服务、数据文件夹 settings.json 里写了 engine: "mock" 时用（规格 6.1）
// 调 spec.mock(input)，不叫任何 AI；支持 signal 中止。
// 只给测试和联调用的两个环境变量（平时不设）：
//   MOCK_CALL_MS：每次调用先等这么多毫秒（像真的在想），让界面上来得及看到「正在读」「暂停」
//   MOCK_FAIL_MARK：输入里出现这几个字（比如编剧的要求写了「出错」）→ 这次调用以「AI 这次没答上来」失败，用来看出错的样子

import { EngineError, MESSAGES, abortableSleep } from './engine.mjs';

// → { text, json }（json 只在结果是对象时给；文本结果由引擎按需要再解析）
export async function runMock({ spec, input, signal } = {}) {
  if (signal?.aborted) throw new EngineError('aborted');
  if (typeof spec?.mock !== 'function') {
    throw new EngineError('failed', MESSAGES.failed, { detail: `spec ${spec?.name || '?'} 没有 mock` });
  }
  const callMs = Number(process.env.MOCK_CALL_MS);
  if (Number.isFinite(callMs) && callMs > 0) await abortableSleep(callMs, signal);
  const mark = process.env.MOCK_FAIL_MARK;
  if (mark && failMarked(input, mark)) {
    throw new EngineError('failed', MESSAGES.failed, { detail: `mock 按 MOCK_FAIL_MARK 报错（spec ${spec?.name || '?'}）` });
  }
  let out;
  try {
    out = await spec.mock(input);
  } catch (e) {
    throw new EngineError('failed', MESSAGES.failed, { detail: `mock 出错 ${e?.name || ''}` });
  }
  if (signal?.aborted) throw new EngineError('aborted');
  if (typeof out === 'string') return { text: out, json: undefined };
  if (out && typeof out === 'object') return { text: JSON.stringify(out), json: out };
  return { text: out == null ? '' : String(out), json: undefined };
}

// 只看编剧写的那几样（要求、指令），不看小说原文（原文里碰巧有这几个字不算）。
// 试验服务的假通道（ai/hand.mjs）也照它：带这几个字的那一份当场算没答上
export function failMarked(input, mark) {
  const seen = new Set();
  const walk = (v, key, depth) => {
    if (depth > 4 || v == null) return false;
    if (typeof v === 'string') return /instruction|requirements|要求/i.test(key || '') && v.includes(mark);
    if (typeof v !== 'object' || seen.has(v)) return false;
    seen.add(v);
    return Object.entries(v).some(([k, x]) => walk(x, k, depth + 1));
  };
  return walk(input, '', 0);
}

export default runMock;

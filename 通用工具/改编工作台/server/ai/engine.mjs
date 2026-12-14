// AI 引擎：runAI({ spec, input, what, signal, settings, session }) → { text, json, ms, engine }
// 规格 6.1 / 6.2；12-14 起（R1–R3）：小说改编不再自己在后台叫 AI，一律交给软件的 AI 任务——
//   session（ai/hand.mjs，一个改编任务一个）把同时问的几份凑成一轮交出去，这里只问「这一份」：
// - 带 schema：解析 → spec.validate → 不过就把错误原因追加进提示词，下一轮再问，最多再问 2 次
// - 没有 session（没接上本机服务）：只有测试用的假引擎（数据文件夹 settings.json 里 engine: "mock"，界面上没有这一样）；别的一律报「没接上」
// - 中止：不重试，抛 EngineError(aborted)
// what：这一份是哪一样（「第1–3章」「第6集」），对话名和任务书的小标题用。

import { createRequire } from 'node:module';
import { runMock } from './mock.mjs';

const require = createRequire(import.meta.url);
const Round = require('../交给AI.cjs');

// 给编剧看的话（不出现术语，不用感叹号）
export const MESSAGES = {
  noLink: '没接上软件的本机服务，叫不了 AI。从软件里打开「小说改编」再试',
  link: '和软件的本机服务断开了，这一轮没交出去。等软件开好了点「再试一次」，做好的不会重做',
  round: '这一轮 AI 没做成。点「再试一次」接着做，做好的不会重做',
  failed: 'AI 这次没答上来，再试一次',
  aborted: '已经停下了',
};

export class EngineError extends Error {
  // code：noLink（没接上本机服务）| link（本机服务连不上了）| round（交出去的这一轮没做成、被停了）| failed | aborted
  // validation：回答的格式一直不对（引擎里已经带着原因再问过了）
  constructor(code, message, { detail = '', validation = false } = {}) {
    super(message || MESSAGES[code] || MESSAGES.failed);
    this.name = 'EngineError';
    this.code = code;
    this.detail = detail; // 只给日志用，不含小说内容
    if (validation) this.validation = true;
  }
}

export function isEngineError(e) {
  return !!e && (e instanceof EngineError || e.name === 'EngineError');
}

export function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new EngineError('aborted'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(t);
      reject(new EngineError('aborted'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// 从 AI 的文本回答里抠出 JSON（两头共用一份：server/交给AI.cjs）
export const parseJsonLoose = Round.parseJsonLoose;

const MAX_FIX_RETRIES = 2;

// 可注入的引擎（测试用假的 mock）
export function createRunAI({ mock = runMock } = {}) {
  return async function runAI({ spec, input, what = '', signal, settings, session } = {}) {
    if (!spec) throw new EngineError('failed', MESSAGES.failed, { detail: 'no spec' });
    const t0 = Date.now();
    const useMock = !session && settings?.engine === 'mock';
    if (!session && !useMock) throw new EngineError('noLink');
    if (signal?.aborted) throw new EngineError('aborted');

    const hasSchema = !!spec.schema;
    const basePrompt = useMock ? '' : String(await spec.build(input));
    let prompt = basePrompt;

    for (let attempt = 0; ; attempt++) {
      const out = useMock ? await mock({ spec, input, signal }) : await session.ask({ spec, input, prompt, what, signal });
      const engine = useMock ? 'mock' : String(out?.engine || '');

      if (!hasSchema) {
        return { text: out.text ?? '', json: null, ms: Date.now() - t0, engine };
      }

      // 有 schema：解析 → 校验
      let json = out.json;
      if (json === undefined || json === null) json = parseJsonLoose(out.text);
      let errors = [];
      if (json === undefined || json === null || typeof json !== 'object') {
        errors = [String(out.text ?? '').trim() ? '回答不是一个合法的 JSON 对象，请只输出符合要求的 JSON' : '上一回没交这一份的回答，这次一定要交'];
        json = null;
      } else if (typeof spec.validate === 'function') {
        const r = await spec.validate(json, input);
        errors = Array.isArray(r) ? r.filter(Boolean).map(String) : [];
      }
      if (!errors.length) {
        return { text: out.text ?? JSON.stringify(json), json, ms: Date.now() - t0, engine };
      }
      if (useMock || attempt >= MAX_FIX_RETRIES) {
        // 假引擎再问也是同样的结果，没意义；真的已经带着原因再问过 2 次
        // validation：引擎已经带着原因再问过了，外层不要再问（规格 17.9 第 1 条：两层重试不叠乘）
        throw new EngineError('failed', MESSAGES.failed, {
          validation: true,
          detail: `校验没过 ${errors.length} 条（spec ${spec.name || '?'}，第 ${attempt + 1} 次）`,
        });
      }
      if (signal?.aborted) throw new EngineError('aborted');
      // 给 AI 的话（提示词，不是界面文字）：下一轮里这一份带着上一回的问题再问
      prompt =
        basePrompt +
        '\n\n【上一次的回答有下面这些问题，请改正后重新完整输出】\n' +
        errors.slice(0, 20).map((e) => '- ' + e).join('\n');
    }
  };
}

export const runAI = createRunAI();
export default runAI;

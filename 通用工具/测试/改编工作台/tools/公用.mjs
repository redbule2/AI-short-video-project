// 页面测试在 Node 里跑：把软件的公用零件装进来，和页面里一样（index.html 先引 公用/核心.js、底座.js、界面.js、等待.js、交给AI.js，
// 再引 main.js；页面代码只在用到时才找 window.UI / Base / Core / Wait / HandAI）。
//   import { kit } from './tools/公用.mjs'; kit();
// 之后 window 就是 globalThis（页面里也是这样），上面那几样都是真的；fetch、document、localStorage 照用测试自己放到 globalThis 上的那份。
// Node 里没有 Node 这个类（界面.js 的 h() 用 instanceof Node 认节点）：给一个按样子认的，带 nodeType 的就算节点，各测试的假 DOM 都带。
// 等待.js 一装上就往 document 里放它的样式：装的那一下给它一个说「已经有了」的 document，装完放回测试自己的。
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const KIT = fileURLToPath(new URL('../../../公用/', import.meta.url));
const FILES = ['核心', '底座', '界面', '等待', '交给AI'];

export function kit() {
  if (!globalThis.window) globalThis.window = globalThis;
  if (window.Base && window.UI && window.Wait && window.HandAI) return window;
  if (typeof globalThis.Node !== 'function') {
    globalThis.Node = class Node { static [Symbol.hasInstance](x) { return !!x && typeof x === 'object' && typeof x.nodeType === 'number'; } };
  }
  // 页面由本机服务发（http），Base.LINK.up 先看这个
  if (!globalThis.location) globalThis.location = { protocol: 'http:', search: '', hash: '' };
  // 界面.js 一装上就开一个看「露没露出来」的（缩略图用）；Node 里没有，给个什么都不做的
  if (typeof globalThis.IntersectionObserver !== 'function') globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  const hadDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = { getElementById: () => ({}) };
  try {
    for (const f of FILES) {
      vm.runInThisContext(fs.readFileSync(KIT + f + '.js', 'utf8'), { filename: f + '.js' });
      if (f === '核心' && !window.Core) window.Core = globalThis.Core;   // 核心.js 挂在 globalThis 上；测试自己换过 window 的也给一份
    }
  } finally {
    if (hadDoc) Object.defineProperty(globalThis, 'document', hadDoc); else delete globalThis.document;
  }
  return window;
}

// 静态检查（F5 地基验收加的）：
// 1. 工作台 js/ 下每个 .js 的 import / export…from / 字面量 import()：目标文件存在，具名导入在目标里确实导出了。
// 2. 规格第 7 节列的 core 模块接口：名字一个不少。
// 3. 服务端 server/**/*.mjs 的相对 import：目标文件存在，具名导入确实导出了。
// 只读文本、用正则找，不执行前端代码（前端模块会碰 DOM）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');

function walk(dir, ext) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, ext));
    else if (ext.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

// 去掉注释和字符串里的内容太麻烦；只去掉注释，够用
function stripComments(src) {
  // 先去行注释（只认行首或空白后面的 //，免得把 http:// 当注释），再去块注释（行注释里的 api/*.mjs 不会被当成块注释开头）
  return src.replace(/(^|[ \t])\/\/[^\n]*/gm, '$1').replace(/\/\*[\s\S]*?\*\//g, '');
}

// 一个文件导出了哪些名字（含 default）
const exportCache = new Map();
function exportsOf(file) {
  if (exportCache.has(file)) return exportCache.get(file);
  const src = stripComments(fs.readFileSync(file, 'utf8'));
  const names = new Set();
  for (const m of src.matchAll(/^\s*export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  // export const { a, b } = … 很少见，这里不管
  for (const m of src.matchAll(/^\s*export\s+default\b/gm)) names.add('default');
  for (const m of src.matchAll(/^\s*export\s*\{([^}]*)\}(\s*from\s*['"]([^'"]+)['"])?/gm)) {
    for (const part of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      const mm = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part);
      if (mm) names.add(mm[2] || mm[1]);
    }
  }
  for (const m of src.matchAll(/^\s*export\s*\*\s*from\s*['"]([^'"]+)['"]/gm)) {
    const t = path.resolve(path.dirname(file), m[1]);
    if (fs.existsSync(t)) for (const n of exportsOf(t)) if (n !== 'default') names.add(n);
  }
  exportCache.set(file, names);
  return names;
}

// 一个文件里的 import：[{ spec, names: [导入的名字], line }]
function importsOf(file) {
  const src = stripComments(fs.readFileSync(file, 'utf8'));
  const out = [];
  const lineOf = (idx) => src.slice(0, idx).split('\n').length;
  // 子句只许是名字、逗号、*、as 和 {…}：免得 export class … { } 一路吞到后面某个 export { x } from 上去
  const re = /(?:^|[;\n])\s*(import|export)\s+((?:[\w\s,]|\{[^}]*\})+?)\s+from\s+['"]([^'"]+)['"]/g;
  for (const m of src.matchAll(re)) {
    const clause = m[2];
    const names = [];
    if (m[1] === 'export') {
      const b = /\{([^}]*)\}/.exec(clause);
      if (b) for (const part of b[1].split(',').map((s) => s.trim()).filter(Boolean)) names.push(part.split(/\s+as\s+/)[0]);
    } else {
      const def = /^([A-Za-z_$][\w$]*)\s*(,|$)/.exec(clause.trim());
      if (def) names.push('default');
      const b = /\{([^}]*)\}/.exec(clause);
      if (b) for (const part of b[1].split(',').map((s) => s.trim()).filter(Boolean)) names.push(part.split(/\s+as\s+/)[0]);
    }
    out.push({ spec: m[3], names, line: lineOf(m.index) });
  }
  for (const m of src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) out.push({ spec: m[1], names: [], line: lineOf(m.index) });
  for (const m of src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push({ spec: m[1], names: [], line: lineOf(m.index), dynamic: true });
  return out;
}

function checkTree(files) {
  const problems = [];
  for (const f of files) {
    for (const im of importsOf(f)) {
      if (!im.spec.startsWith('.')) continue; // node:xxx 之类
      const target = path.resolve(path.dirname(f), im.spec);
      const rel = path.relative(APP, f).replace(/\\/g, '/');
      if (!fs.existsSync(target)) {
        problems.push(`${rel}:${im.line} 导入的文件不存在：${im.spec}`);
        continue;
      }
      const ex = exportsOf(target);
      for (const n of im.names) if (!ex.has(n)) problems.push(`${rel}:${im.line} 「${n}」在 ${im.spec} 里没有导出`);
    }
  }
  return problems;
}

test('js：每条 import 的文件存在、具名导入都有导出', () => {
  const files = walk(path.join(APP, 'js'), ['.js']);
  assert.ok(files.length > 5);
  assert.deepEqual(checkTree(files), []);
});

test('server：每条相对 import 的文件存在、具名导入都有导出', () => {
  const files = walk(path.join(APP, 'server'), ['.mjs']);
  assert.ok(files.length > 5);
  assert.deepEqual(checkTree(files), []);
});

test('规格第 7 节：core 模块的导出名一个不少', () => {
  const core = (n) => path.join(APP, 'js', 'core', n);
  const want = {
    // 12-14：dom.js 的 h、iconNode、debounce 转的是 公用 的；esc、拼 HTML 的 icon() 不要了；按字比对从 diff.js 挪来（diffOps、diffNodes，比法用 公用/核心.js 的）
    'dom.js': ['h', 'iconNode', '$', 'on', 'autosize', 'insertAtCursor', 'fmtChars', 'fmtSec', 'fmtWhen', 'debounce', 'diffOps', 'diffNodes', 'setBusy'],
    'api.js': ['api'],
    'events.js': ['bus'],
    'store.js': ['store', 'prefs'],
    'ui.js': ['toast', 'confirmDialog', 'modal', 'menu', 'drawer', 'tabs', 'ask'],
    'undo.js': ['createHistory'],
    'checks.js': ['runChecks'],
    'scriptfmt.js': ['parseLines', 'countChars', 'estimateBeatSec', 'beatSec', 'episodeStats', 'speakersOf', 'parseEpisodeText', 'serializeEpisode', 'mergeParsedIntoScript', 'DEFAULT_SETTINGS'],
  };
  const missing = [];
  for (const [file, names] of Object.entries(want)) {
    const ex = exportsOf(core(file));
    for (const n of names) if (!ex.has(n)) missing.push(`${file}: ${n}`);
  }
  assert.deepEqual(missing, []);
  // 对象上的方法名（文本里找 key）
  const src = (n) => fs.readFileSync(core(n), 'utf8');
  const methods = {
    'api.js': ['get', 'post', 'put', 'patch', 'del', 'upload'],
    'events.js': ['on', 'emit', 'connect', 'disconnect'],
    'store.js': ['get', 'set', 'sub', 'load'],
  };
  const lack = [];
  for (const [file, names] of Object.entries(methods)) {
    const s = src(file);
    const block = /export const (?:api|bus|store)\s*=\s*\{([\s\S]*?)\n\};/.exec(s)?.[1] || '';
    for (const n of names) if (!new RegExp(`(^|[\\s,{])${n}\\s*[:,(\\n]|(^|[\\s,{])${n}\\s*$`, 'm').test(block)) lack.push(`${file}: ${n}`);
  }
  assert.deepEqual(lack, []);
});

test('纯函数模块能在 Node 里直接加载，方法名和规格一致', async () => {
  const url = (n) => new URL(`../../改编工作台/js/core/${n}`, import.meta.url).href;
  const undo = await import(url('undo.js'));
  const hist = undo.createHistory({ limit: 3 });
  for (const n of ['push', 'undo', 'redo', 'canUndo', 'canRedo', 'clear']) assert.equal(typeof hist[n], 'function', `undo.${n}`);
  // 12-14：dom.js 模块顶层不碰 window、document，node 里也加载得了（按字比对本身在 core.diff.test.mjs 里测）
  const dom = await import(url('dom.js'));
  for (const n of ['diffOps', 'diffNodes', 'setBusy', 'fmtChars']) assert.equal(typeof dom[n], 'function', 'dom.' + n);
  assert.equal(dom.fmtChars(12345), '1.2 万');
  const fmt = await import(url('scriptfmt.js'));
  assert.equal(typeof fmt.DEFAULT_SETTINGS.speechRate, 'number');
  const checks = await import(url('checks.js'));
  assert.ok(Array.isArray(checks.runChecks({ script: { scenes: [] }, settings: fmt.DEFAULT_SETTINGS })));
});

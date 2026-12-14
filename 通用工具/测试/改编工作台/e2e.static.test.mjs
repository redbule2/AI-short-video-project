// I1 联调：静态核对（不起服务）
// 1. 工作台 js/ 下每条 import 的文件存在、具名导入确实导出了 —— 由 static.imports.test.mjs 做，这里不重复
// 2. 前端拼出来的每个接口路径（'/api/…' 开头的字符串和它后面「+ 变量 + '…'」接上的部分），服务端都有对应的路由（方法不论）
// 3. server/ai/stages 每个文件都导出 register，九种任务类型都注册了
// 4. 除了 lib/store.mjs，没有人对剧本、大纲、档案「先 get 再 save」：save* 只出现在人存的接口里，且带 expectRev
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const walk = (dir, ext) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name), ext) : d.name.endsWith(ext) ? [path.join(dir, d.name)] : []));
const rel = (f) => path.relative(APP, f).split(path.sep).join('/');

// ---------- 从前端源码里抠接口路径 ----------
// 从一个引号开始：读字符串；跳空白；是「+」就再读一段（字符串或一个表达式，表达式记成 :x）；直到不是「+」为止
function readChain(src, i) {
  let out = '';
  for (;;) {
    const q = src[i];
    if (q === "'" || q === '"' || q === '`') {
      let j = i + 1; let s = '';
      while (j < src.length && src[j] !== q) {
        if (src[j] === '\\') { s += src[j + 1]; j += 2; continue; }
        if (q === '`' && src[j] === '$' && src[j + 1] === '{') {
          let d = 1; j += 2;
          while (j < src.length && d) { if (src[j] === '{') d++; else if (src[j] === '}') d--; j++; }
          s += ':x'; continue;
        }
        s += src[j]; j++;
      }
      out += s; i = j + 1;
    } else {
      // 表达式：到顶层的 + , ) ; } 或换行为止
      let d = 0; let j = i;
      while (j < src.length) {
        const c = src[j];
        if ('([{'.includes(c)) d++;
        else if (')]}'.includes(c)) { if (!d) break; d--; } else if (!d && (c === '+' || c === ',' || c === ';' || c === '\n')) break;
        j++;
      }
      out += ':x'; i = j;
    }
    let k = i;
    while (/\s/.test(src[k] || '')) k++;
    if (src[k] !== '+') break;
    k++;
    while (/\s/.test(src[k] || '')) k++;
    i = k;
  }
  return out;
}

function frontendPaths() {
  const found = new Map();
  for (const f of walk(path.join(APP, 'js'), '.js')) {
    const src = fs.readFileSync(f, 'utf8');
    const re = /(['"`])\/(api|files)\//g;
    let m;
    while ((m = re.exec(src))) {
      let p = readChain(src, m.index);
      p = p.split('?')[0].replace(/:x(?=[^/])|(?<=[^/]):x/g, ':x');
      if (!found.has(p)) found.set(p, rel(f));
    }
    // 先存成变量 / 小函数 / getter 再拼的：const base = '/api/…'；const url = (e) => '/api/…'；get url() { return '/api/…' }
    const defs = new Map();
    for (const d of src.matchAll(/(?:(?:const|let|var)\s+(\w+)\s*=\s*(?:\([^)]*\)\s*=>\s*)?|get\s+(\w+)\(\)\s*\{\s*return\s+)(['"`])\/api\//g)) {
      defs.set(d[1] || d[2], readChain(src, d.index + d[0].length - 6));
    }
    for (const [name, basePath] of defs) {
      const use = new RegExp('\\b' + name + '(?:\\([^)]*\\))?\\s*\\+\\s*(?=[\'"`])', 'g');
      let u;
      while ((u = use.exec(src))) {
        const p = (basePath + readChain(src, u.index + u[0].length)).split('?')[0];
        if (!found.has(p)) found.set(p, rel(f));
      }
    }
  }
  return found;
}

// 服务端路由表：扫 server/api/*.mjs 里的 router.get/post/…('路径')（不真注册，免得读盘、建任务队列）
function serverRoutes() {
  const out = [];
  for (const f of walk(path.join(APP, 'server', 'api'), '.mjs')) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/router\.(get|post|put|patch|del|delete|add)\(\s*(?:'[A-Z]+',\s*)?[`'](\/[^`']+)[`']/g)) out.push(m[2].replace(/\$\{[^}]+\}/g, ':v'));
  }
  return out;
}

// 两边都把参数当通配，逐段比较；前端路径以 / 结尾或最后一段是 :x 的，当前缀比
function routeMatches(fp, pattern) {
  const a = fp.replace(/\/$/, '').split('/');
  const b = pattern.split('/');
  const prefix = fp.endsWith('/');
  if (prefix ? a.length > b.length : a.length !== b.length) return false;
  return a.every((seg, i) => seg === b[i] || seg === ':x' || seg.includes(':x') || (b[i] || '').startsWith(':') || b[i] === '*');
}

export const _dbg = { frontendPaths, serverRoutes, routeMatches };
test('前端拼出来的每个接口路径，服务端都有路由', async () => {
  const routes = serverRoutes();
  assert.ok(routes.length >= 30, `路由表抠出来太少（${routes.length}）`);
  const paths = frontendPaths();
  // core/store.js 按 what 拼：base + '/' + what
  const storeSrc = fs.readFileSync(path.join(APP, 'js', 'core', 'store.js'), 'utf8');
  const whats = JSON.parse(/WHATS = (\[[^\]]+\])/.exec(storeSrc)[1].replace(/'/g, '"'));
  for (const w of whats) if (w !== 'project') paths.set(`/api/projects/:x/${w}`, 'js/core/store.js');
  const bad = [];
  for (const [p, file] of paths) {
    if (p === '/api/') continue;     // 只是拼接用的前缀
    if (p === '/api/ping' && file === 'js/core/api.js') continue;   // 本机服务自己的接口（问它是第几版，serviceVersion），不经小说改编的后台
    if (!routes.some((r) => routeMatches(p, r))) bad.push(`${p}（${file}）`);
  }
  assert.ok(paths.size >= 20, `抠出来的路径太少（${paths.size}），抠法可能坏了`);
  assert.deepEqual(bad, [], '这些前端路径服务端没有：\n' + bad.join('\n'));
});

test('server/ai/stages：每个文件导出 register，九种任务都注册了', async () => {
  const dir = path.join(APP, 'server', 'ai', 'stages');
  const types = new Set();
  const fake = { register: (t) => types.add(t) };
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.mjs'))) {
    const mod = await import(pathToFileURL(path.join(dir, f)).href);
    assert.equal(typeof mod.register, 'function', `${f} 没有导出 register`);
    await mod.register(fake);
  }
  for (const t of ['read', 'bible', 'plan', 'planOne', 'links', 'write', 'rewrite', 'revise', 'review']) assert.ok(types.has(t), `没注册：${t}`);
});

test('剧本、大纲、档案只经 store.patch* 或带 expectRev 的人存', () => {
  const bad = [];
  for (const f of [...walk(path.join(APP, 'server'), '.mjs'), path.join(import.meta.dirname, 'tools', 'devsim.mjs')]) {
    if (rel(f) === 'server/lib/store.mjs') continue;
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\.(saveScript|savePlan|saveBible)\(([^;]*)/g)) {
      if (!/expectRev/.test(m[2])) bad.push(`${rel(f)}：${m[1]} 没带 expectRev`);
    }
    // 直接写这三类文件（绕开 store）
    if (/writeJson\([^)]*\b(script|plan|bible)\b/.test(src) && !rel(f).startsWith('server/lib/')) bad.push(`${rel(f)}：直接 writeJson 剧本/大纲/档案`);
  }
  for (const f of walk(path.join(APP, 'server', 'ai'), '.mjs')) {
    const src = fs.readFileSync(f, 'utf8');
    if (/\.(saveScript|savePlan|saveBible)\(/.test(src)) bad.push(`${rel(f)}：AI 那边用了 save*（应该用 patch*）`);
  }
  assert.deepEqual(bad, []);
});

test('浏览器联调工具找浏览器：先看 CHROME，再找 Chrome，再找 Edge（Program Files、Program Files (x86)、LOCALAPPDATA）；都没有回空，开的时候说人话', async () => {
  const { findChrome } = await import('./tools/app-service.mjs');
  const env = { PROGRAMFILES: 'P:/pf', 'PROGRAMFILES(X86)': 'P:/pf86', LOCALAPPDATA: 'P:/local' };
  const has = (...list) => (p) => list.map((x) => path.normalize(x)).includes(path.normalize(p));
  assert.equal(findChrome({ ...env, CHROME: 'D:/my/chrome.exe' }, has()), 'D:/my/chrome.exe', '设了 CHROME 就用它');
  assert.equal(path.normalize(findChrome(env, has('P:/local/Google/Chrome/Application/chrome.exe', 'P:/pf86/Microsoft/Edge/Application/msedge.exe'))), path.normalize('P:/local/Google/Chrome/Application/chrome.exe'), '先找 Chrome');
  assert.equal(path.normalize(findChrome(env, has('P:/pf86/Microsoft/Edge/Application/msedge.exe'))), path.normalize('P:/pf86/Microsoft/Edge/Application/msedge.exe'), '只有 Edge 也行');
  assert.equal(findChrome(env, has()), '', '都没有');
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'app-service.mjs'), 'utf8');
  assert.match(src, /if \(!CHROME\) throw new Error\('这台电脑上没找到 Chrome，也没找到 Edge。/);
  assert.match(src, /proc\.on\('error', \(e\) => \{ failed = e; \}\);/, '开不起来时接住，不让整个工具崩掉');
});

// 路由器和请求响应小工具。
//
// 用法（api/*.mjs 里）：
//   export default function register(router, ctx) {
//     router.get('/api/projects/:pid', async (req, res, { params, query, body, url }) => { ... return 数据; });
//     router.post('/api/x', handler, { raw: true, limit: 80 * 1024 * 1024 });   // raw：不解析 JSON，body 是 Buffer
//   }
// - handler 返回值不是 undefined 且还没回应 → 按 JSON 200 回。自己写 res 也行（SSE）。
// - 出错：throw httpError(状态码, code, 给编剧看的大白话, 额外字段)。store 的 ConflictError 自动变 409。
// - 同样的东西也挂在 req 上：req.params / req.query / req.body / req.url2（URL 对象）。
// - 路径里 :name 匹配一段；结尾 * 匹配剩下的全部（params['*']）。
import { Buffer } from 'node:buffer';

// 写文件出错时给编剧看的话（规格 18.3 第 5 条）：EPERM / EACCES / EBUSY → diskBusy，ENOSPC → diskFull，都回 500。别的错原样返回
export const DISK_MESSAGES = {
  diskBusy: '文件被别的程序占着，或者被设成了只读（杀毒软件、同步盘常这样）。字还在这一页上，先别关，过一会儿会自己再存。',
  diskFull: '磁盘满了，腾出点地方。字还在这一页上，先别关。',
};
export function diskError(e) {
  const c = e && e.code;
  const code = ['EPERM', 'EACCES', 'EBUSY'].includes(c) ? 'diskBusy' : c === 'ENOSPC' ? 'diskFull' : null;
  if (!code) return e;
  const err = new Error(DISK_MESSAGES[code]);
  err.status = 500; err.code = code; err.sysCode = c; err.cause = e;
  return err;
}

export const MB = 1024 * 1024;
export const DEFAULT_LIMIT = 20 * MB;

export class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra || null;
  }
}

export function httpError(status, code, message, extra) {
  return new HttpError(status, code, message, extra);
}

export function sendJson(res, status, data, headers = {}) {
  if (res.headersSent || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(data ?? null), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(body);
}

export function sendError(res, status, code, message, extra) {
  sendJson(res, status, { error: { code, message }, ...(extra || {}) });
}

// 读请求体（超过上限抛 413）
export function readBody(req, limit = DEFAULT_LIMIT) {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len > limit) {
      req.resume();
      return reject(tooLarge(limit));
    }
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (c) => {
      if (failed) return;
      size += c.length;
      if (size > limit) {
        failed = true;
        reject(tooLarge(limit));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!failed) resolve(Buffer.concat(chunks)); });
    req.on('error', (e) => { if (!failed) { failed = true; reject(e); } });
  });
}

function tooLarge(limit) {
  const mb = Math.round(limit / MB);
  return httpError(413, 'tooLarge', `内容太大了（超过 ${mb} MB）。把文件拆成几份再试。`);
}

// ================= 服务的门（规格 17.1） =================
// 浏览器能替任何网站往 127.0.0.1 发请求，所以进路由之前统一查一遍。纯函数：
// checkGate({ method, url, headers }, { port, raw }) → null（放行）| { status, code, message }
//   port：服务实际听的端口；raw：这个地址收的是原始字节（导入原文件），要 application/octet-stream
// 页面开在本机服务上，接口由本机服务转过来（server/接入.cjs）：转的时候 Host 换成 127.0.0.1:<这里的端口>，Origin 不带
export const GATE_MESSAGE = '这个地址只能在软件自己的页面里用。';

function headerOf(headers, name) {
  const v = headers ? headers[name] : undefined;
  return Array.isArray(v) ? v.join(',') : v;
}

// 有没有请求体：Content-Length > 0，或者分块传
export function hasBody(headers) {
  const te = headerOf(headers, 'transfer-encoding');
  if (te && String(te).trim()) return true;
  const len = headerOf(headers, 'content-length');
  return len != null && String(len).trim() !== '' && Number(len) !== 0;
}

export function checkGate(req, { port, raw = false } = {}) {
  const headers = req.headers || {};
  const deny = (status, code) => ({ status, code, message: GATE_MESSAGE });
  const self = `127.0.0.1:${port}`;
  // 1. Host：只认自己（127.0.0.1 + 实际端口）
  const host = String(headerOf(headers, 'host') || '').trim().toLowerCase();
  if (host !== self) return deny(403, 'badHost');
  // 2. Origin：带了就必须是自己这个地址；null 和别的一律拒
  const origin = headerOf(headers, 'origin');
  if (origin != null && String(origin).trim().toLowerCase() !== `http://${self}`) return deny(403, 'badOrigin');
  // 3. Sec-Fetch-Site（/api/ 下）：只收同一个地址发来的（same-origin）和直接打开的（none）
  let pathname = '/';
  try { pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname; } catch { pathname = String(req.url || '/'); }
  const site = headerOf(headers, 'sec-fetch-site');
  if (site != null && pathname.startsWith('/api/')) {
    const s = String(site).trim().toLowerCase();
    if (s !== 'same-origin' && s !== 'none') return deny(403, 'crossSite');
  }
  // 4. 带请求体的非 GET：Content-Type 要对
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && hasBody(headers)) {
    const type = String(headerOf(headers, 'content-type') || '').split(';')[0].trim().toLowerCase();
    const want = raw ? 'application/octet-stream' : 'application/json';
    if (type !== want) return deny(415, 'badContentType');
  }
  return null;
}

function compile(pattern) {
  const keys = [];
  let src = '';
  const parts = pattern.split('/').filter((x, i) => i > 0 || x);
  for (const part of parts) {
    if (part === '*') { keys.push('*'); src += '(?:/(.*))?'; continue; }
    if (part.startsWith(':')) { keys.push(part.slice(1)); src += '/([^/]+)'; continue; }
    src += '/' + part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return { re: new RegExp('^' + (src || '/') + '/?$'), keys };
}

export function createRouter() {
  const routes = [];
  const router = {
    routes,
    add(method, pattern, handler, opts = {}) {
      const { re, keys } = compile(pattern);
      routes.push({ method: method.toUpperCase(), pattern, re, keys, handler, opts });
      return router;
    },
    get: (p, h, o) => router.add('GET', p, h, o),
    post: (p, h, o) => router.add('POST', p, h, o),
    put: (p, h, o) => router.add('PUT', p, h, o),
    patch: (p, h, o) => router.add('PATCH', p, h, o),
    delete: (p, h, o) => router.add('DELETE', p, h, o),
    del: (p, h, o) => router.add('DELETE', p, h, o),
    // 找路由：{ route, params } | { methodMismatch: true } | null
    match(method, pathname) {
      let mismatch = false;
      for (const r of routes) {
        const m = r.re.exec(pathname);
        if (!m) continue;
        if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) { mismatch = true; continue; }
        const params = {};
        r.keys.forEach((k, i) => {
          const v = m[i + 1];
          try { params[k] = v == null ? '' : decodeURIComponent(v); } catch { params[k] = v ?? ''; }
        });
        return { route: r, params };
      }
      return mismatch ? { methodMismatch: true } : null;
    },
    // 处理一个请求；没有匹配的路由返回 false
    async handle(req, res, extra = {}) {
      const url = new URL(req.url, 'http://127.0.0.1');
      const found = router.match(req.method, url.pathname);
      if (!found) return false;
      if (found.methodMismatch) {
        sendError(res, 405, 'badMethod', '这个地址不支持这种操作。');
        return true;
      }
      const { route, params } = found;
      const query = Object.fromEntries(url.searchParams);
      let body;
      try {
        if (!['GET', 'HEAD', 'DELETE'].includes(req.method) || Number(req.headers['content-length'] || 0) > 0) {
          const buf = await readBody(req, route.opts.limit || DEFAULT_LIMIT);
          if (route.opts.raw) body = buf;
          else if (buf.length === 0) body = {};
          else {
            try { body = JSON.parse(buf.toString('utf8').trim()); } catch {
              throw httpError(400, 'badJson', '发过来的内容格式不对。刷新页面再试一次。');
            }
          }
        } else body = route.opts.raw ? Buffer.alloc(0) : {};
        req.params = params; req.query = query; req.body = body; req.url2 = url;
        const out = await route.handler(req, res, { params, query, body, url, ...extra });
        if (out !== undefined && !res.headersSent && !res.writableEnded) sendJson(res, 200, out);
      } catch (e) {
        handleError(res, e);
      }
      return true;
    },
  };
  return router;
}

// 把各种错误翻成 JSON 回应
export function handleError(res, e) {
  if (res.headersSent || res.writableEnded) {
    try { res.end(); } catch { /* 已经关了 */ }
    return;
  }
  if (e && e.name === 'ConflictError') {
    return sendError(res, 409, 'conflict', e.message || '这份内容在别处改过了。', { current: e.current ?? null });
  }
  if (e instanceof HttpError || (e && Number.isInteger(e.status) && e.status >= 400 && e.status < 600 && e.code)) {
    return sendError(res, e.status, e.code, e.message, e.extra);
  }
  // 直接从 fs 冒上来的写盘错误（没经过 store 的原子写）也说人话
  const disk = e && e.syscall ? diskError(e) : e;
  if (disk !== e) {
    console.error('[存不上]', e.code, e.syscall || '');
    return sendError(res, 500, disk.code, disk.message);
  }
  // 日志里只写错误本身，不写正文内容
  console.error('[出错]', e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n') : e);
  sendError(res, 500, 'server', '小说改编这边出了点问题，刚才的操作没做成。再试一次。');
}

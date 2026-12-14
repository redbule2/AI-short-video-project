// api.js · 和小说改编的后台说话（经桌面软件的本机服务转过去，地址见 base.js）。
// 12-14：请求一律经软件共用的 Base.LINK.req（公用/底座.js：本机服务认的 X-Antou 头只在那里带）；这里只管把回话、出错说成人话。
// 出错一律抛 ApiError；5xx 和连不上时自动弹提示条（quiet 时不弹）。

import { toast } from './ui.js';
import { apiUrl } from './base.js';

export class ApiError extends Error {
  constructor({ status = 0, code = 'error', message = '出了点问题，再试一次', data = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

// 连不上本机服务：软件开着时它停了会自己重开
const NET_MSG = '连不上软件的本机服务。它停了会自己重开，等几秒再试；一直不行，就关掉软件重新打开。';

function withQuery(path, q) {
  if (!q || typeof q !== 'object') return path;
  const parts = [];
  for (const [k, v] of Object.entries(q)) {
    if (v == null) continue;
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(typeof v === 'object' ? JSON.stringify(v) : v));
  }
  if (!parts.length) return path;
  return path + (path.includes('?') ? '&' : '?') + parts.join('&');
}

function report(err, quiet) {
  if (quiet) return;
  if (err.status === 0 || err.status >= 500) toast(err.message, { type: 'error' });
}

function parseBody(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

// 本机服务是旧版时怎么办（照流水线「网盘」那一页的说法）：它多半不是这次的软件开的，关掉软件再开还是接着用它
export const OLD_SERVICE_TIP = '重启一下电脑，再打开这一页。';
// 本机服务说「小说改编没装上」（不是 JSON 的 503，回话里带这几个字）：缺了文件或者加载出错，等多久都不会好
const isMissing = (status, data) => status === 503 && typeof data === 'string' && data.includes('没装上');

// 回话里没有后台说的原因时，照状态码说。
// 回话不是 JSON = 本机服务自己先答了，后台还没收到：403 不认这个请求，404 还不认识小说改编（本机服务是旧版），
// 503 正在开或刚重开（带「没装上」的是小说改编没装好）
function plainMessage(status, fromBackend, data) {
  if (isMissing(status, data)) return '软件里的小说改编没装好，本机服务没能加载它。重新装一遍软件再试。';
  if (status === 503) return '本机服务正在开或刚重开，等几秒再试。';
  if (status === 404) return fromBackend ? '没找到要的东西，可能已经被删了。' : '软件的本机服务是旧版，还不认识小说改编。' + OLD_SERVICE_TIP;
  if (status === 403 && !fromBackend) return '本机服务不认这个请求。关掉软件重新打开再试。';
  if (status === 409) return '这份东西在别处改过了。';
  if (status >= 500) return '本机服务出了点问题，再试一次；一直不行，就关掉软件重新打开。';
  return '这次没办成，再试一次。';
}

function toError(status, data) {
  const fromBackend = !!data && typeof data === 'object';
  const e = fromBackend && data.error ? data.error : null;
  const message = (e && e.message) || plainMessage(status, fromBackend, data);
  return new ApiError({ status, code: (e && e.code) || (status === 409 ? 'conflict' : 'http' + status), message, data });
}

// 发出去或读回话时断了：取消的 → aborted；别的都算连不上
function lostError(cause, quiet) {
  if (cause && cause.name === 'AbortError') return new ApiError({ status: 0, code: 'aborted', message: '已取消' });
  const err = new ApiError({ status: 0, code: 'network', message: NET_MSG });
  report(err, quiet);
  return err;
}

// 后台为什么连不上（后台开着、只是这一回出错的回 null）：
//   'wait'      连不上本机服务、本机服务或挂接那一层说正在开（503）：等一等多半就好
//   'elsewhere' 同一个工作文件夹另有一份本机服务开着小说改编（挂接那一层回 503 elsewhere）：那一份关了才好
//   'old'       本机服务是旧版，还不认识小说改编（不是 JSON 的 404）：等多久都不会好，得重开本机服务
//   'missing'   小说改编没装好：本机服务说没装上（不是 JSON 的 503，带「没装上」），或者挂接那一层说后台没装全
//               （503 missing，说了少了哪个文件）：等多久都不会好
//   'moved'     放书的文件夹（项目\.改编）被改了名（挂接那一层回 503 moved，说了是哪个）：改回来才好
export function whyDown(err) {
  if (!err) return null;
  const fromBackend = !!(err.data && typeof err.data === 'object');
  if (err.code === 'network') return 'wait';
  if (err.status === 404 && !fromBackend) return 'old';
  if (err.status !== 503) return null;
  if (isMissing(503, err.data) || err.code === 'missing') return 'missing';
  if (err.code === 'elsewhere' || err.code === 'moved') return err.code;
  return 'wait';
}

// 后台还没开好（上面哪一种都算）
export function notUp(err) {
  return whyDown(err) !== null;
}

// 软件的本机服务是第几版（它自己的 /api/ping，不经小说改编，Base.LINK.up 问）；问不到回 null。本机服务旧了时说给人听
export async function serviceVersion() {
  const j = await window.Base.LINK.up();
  const v = Number(j && j.v);
  return j && Number.isFinite(v) && v > 0 ? v : null;
}

// 经 Base.LINK.req 发出去；回话不是 2xx 就照回话说的原因抛 ApiError
async function send(method, target, body, headers, opts) {
  let res;
  try {
    res = await window.Base.LINK.req(method, target, body, headers, { plain: true, signal: opts.signal });
  } catch (cause) {
    const err = cause && typeof cause.status === 'number' ? toError(cause.status, cause.body) : lostError(cause, opts.quiet);
    if (err.status) report(err, opts.quiet);
    throw err;
  }
  return res;
}

async function readText(res, opts) {
  try { return await res.text(); } catch (cause) { throw lostError(cause, opts.quiet); }
}

async function request(method, path, body, opts = {}) {
  const headers = { Accept: 'application/json' };
  let target = apiUrl(path);
  let payload;
  if (method === 'GET' || method === 'HEAD') target = withQuery(target, body);
  else if (body !== undefined && body !== null) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await send(method, target, payload, headers, opts);
  if (res.status === 204) return null;
  return parseBody(await readText(res, opts));
}

// 上传文件（原始字节当请求体）；onProgress(比例 0–1, 已传, 总数)；opts.signal 可以中途取消。
// 要看上传进度，fetch 给不了，这一样自己发（带上 Base.HDR，本机服务认的头）
function upload(path, file, onProgress, opts = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl(path));
    for (const [k, v] of Object.entries(window.Base.HDR)) xhr.setRequestHeader(k, v);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('Accept', 'application/json');
    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        const total = e.lengthComputable ? e.total : file.size;
        onProgress(total ? Math.min(1, e.loaded / total) : 0, e.loaded, total);
      };
      xhr.upload.onload = () => onProgress(1, file.size, file.size);
    }
    xhr.onload = () => {
      const data = parseBody(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else {
        const err = toError(xhr.status, data);
        report(err, opts.quiet);
        reject(err);
      }
    };
    xhr.onerror = () => reject(lostError(null, opts.quiet));
    xhr.onabort = () => reject(new ApiError({ status: 0, code: 'aborted', message: '已取消' }));
    if (opts.signal) {
      if (opts.signal.aborted) { xhr.onabort(); return; }   // 还没发就取消了：xhr.abort() 这时不报 abort，自己回
      opts.signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(file);
  });
}

export const api = {
  get: (path, query, opts) => request('GET', path, query, opts),
  post: (path, body, opts) => request('POST', path, body ?? {}, opts),
  put: (path, body, opts) => request('PUT', path, body ?? {}, opts),
  patch: (path, body, opts) => request('PATCH', path, body ?? {}, opts),
  del: (path, body, opts) => request('DELETE', path, body, opts),
  upload,
};
export default api;

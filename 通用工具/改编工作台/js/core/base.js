// base.js · 接口在哪。不引别的模块（events.js、api.js 都要用它）。
//
// 这一页只由桌面软件的本机服务发出来（/通用工具/改编工作台/index.html）。
// 存书、叫 AI 的后台也由本机服务开着，挂在它的 /api/adapt 下面，本机服务原样转过去：
//   后台自己的 /api/x 在这边是 /api/adapt/x。
// 本机服务只认带 X-Antou: 1 的 /api/ 请求：这个头只在软件共用的 公用/底座.js 里带（Base.LINK.req、Base.HDR），这里不另写。

const MOUNT = 'adapt';   // 本机服务给小说改编留的那一截

// 接口路径 → 发请求用的地址：/api/x → /api/adapt/x；光写名字 x → /api/adapt/x；
// 已经写全（http 开头）的原样回。问号后面的照带。
export function apiUrl(path) {
  const p = String(path);
  if (/^https?:/.test(p)) return p;
  const rest = p.startsWith('/api/') ? p.slice(5) : p.replace(/^\/+/, '');
  return '/api/' + MOUNT + '/' + rest;
}

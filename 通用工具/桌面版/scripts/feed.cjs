'use strict';
/* 更新源（12-04 他说「不要走服务器，走网盘」）：安装包放阿里云网盘（每秒十几 MB），服务器出口只有约 5 兆。
   装着 0.1.10 及以前的软件只认服务器上的 latest.yml，所以服务器上照样摆一份，只是里面的安装包地址写成网盘的完整地址
   （electron-updater 用 new URL(地址, 更新源) 认地址，写全了就直接去网盘下）；新软件的更新源直接是网盘（electron-builder.yml）。
   pack.mjs publish 和 build/installer/网上核对.cjs 共用这里。 */

/* 网盘：和视频教程同一个桶（公开读、列不出文件），发版用这台电脑 rclone 配好的 aivideo-oss */
const NETDISK = {
  remote: 'aivideo-oss',
  bucket: 'aivideo-tutorial-077438',
  dir: 'desktop-updates/liushuixian/win/',
  feed: 'https://aivideo-tutorial-077438.oss-cn-hangzhou.aliyuncs.com/desktop-updates/liushuixian/win/',
};
/* 服务器上的老更新源（0.1.10 及以前装的软件问这里）和它在服务器上的文件夹 */
const SERVER = {
  feed: 'http://43.143.83.166/desktop-updates/liushuixian/win/',
  dir: '/home/video8deploy/public/desktop-updates/liushuixian/win',
};

/* latest.yml 里顶层的一行 */
const ymlGet = (yml, k) => ((yml.match(new RegExp('^' + k + ':\\s*(.+)$', 'm')) || [])[1] || '').trim().replace(/^['"]|['"]$/g, '');

/* 传上去的 latest.yml：安装包的地址（path 和 files 里的 url）写成网盘上的完整地址，别的一字不动 */
function farFeed(yml, feed = NETDISK.feed) {
  const base = feed.replace(/\/*$/, '/');
  return yml.replace(/^(\s*-?\s*(?:path|url):\s*)['"]?([^'"\r\n]+?)['"]?(\r?)$/gm, (all, head, value, cr) =>
    /^https?:\/\//.test(value) ? all : `${head}${base}${value}${cr}`);
}

/* latest.yml 里安装包的完整地址和文件名（path 可能是文件名，也可能是完整地址） */
function packageOf(yml, feed) {
  const url = new URL(ymlGet(yml, 'path'), feed.replace(/\/*$/, '/')).href;
  return { url, name: decodeURIComponent(url.split('/').pop()) };
}

function newer(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] > right[i];
  }
  return false;
}

/* 两个更新源都要能核对版本。同一版内容完全一样时允许重跑，补上上次没发到的一边。 */
async function checkPublishedFeed(label, feed, expected, { servesWebsite = false } = {}) {
  const response = await fetch(feed + 'latest.yml', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (response.status === 404) return '';
  if (!response.ok) throw new Error(`${label}的更新清单读不到（HTTP ${response.status}）`);
  const live = await response.text();
  if (servesWebsite && /^\s*(?:<!doctype html\b|<html\b)/i.test(live)) return '';   // 老服务器没清单时返回网站首页

  const version = ymlGet(live, 'version');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${label}的更新清单没有有效版本号`);
  if (live === expected) return version;
  const requested = ymlGet(expected, 'version');
  if (!newer(requested, version)) throw new Error(`${label}上已经是 ${version}，要发的 ${requested} 必须比它新，同版本只可补发相同清单`);
  return version;
}

module.exports = { NETDISK, SERVER, ymlGet, farFeed, packageOf, newer, checkPublishedFeed };

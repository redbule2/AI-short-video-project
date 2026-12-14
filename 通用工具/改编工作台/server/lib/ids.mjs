// 编号和时间的小工具（服务端各处共用）
import crypto from 'node:crypto';

const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';

// 随机小写字母数字串
export function randomId(len = 8) {
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += ALNUM[bytes[i] % ALNUM.length];
  return s;
}

// 通用 id：<前缀>_<8位随机>；项目用 p_ + 6 位
export function newId(prefix = 'x') {
  const p = String(prefix).replace(/_$/, '');
  if (p === 'p') return 'p_' + randomId(6);
  return p + '_' + randomId(8);
}

export function projectId() {
  return 'p_' + randomId(6);
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

// 本地时间 YYYY-MM-DD HH:mm:ss
export function now(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// 本地时间 YYYYMMDD-HHmmss（历史快照文件名、回收站替身目录用）
export function stamp(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

// 章 id：c0001
export function chapterId(n) {
  return 'c' + pad(n, 4);
}

// 集 id：e001
export function episodeId(n) {
  return 'e' + pad(n, 3);
}

// sha256 前 16 位
export function hash16(str) {
  return crypto.createHash('sha256').update(String(str ?? '')).digest('hex').slice(0, 16);
}

// 合法的项目/章/集 id（防目录穿越）
export const PID_RE = /^p_[a-z0-9]{6}$/;
export const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

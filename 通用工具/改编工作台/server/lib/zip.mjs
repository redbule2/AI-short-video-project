// zip 读写：解压、打包都交给 公用/核心.js（unzip / zip；12-14 开发规范第 1 条，不再自己另写一份）。这里只管 Buffer 进出：
//   readZip(buf) → Map<文件名, Buffer>，照 zip 里的顺序全解（导出自查用：文件夹条目也在，内容是空的，自查要看有没有）。
//     坏文件照 核心.js 的 code 报：badZip 坏了、badMethod 不认识的压缩方式。读 Word 不走这里（lib/docx-read.mjs 直接用核心.js 的 readDocx，带上限）
//   writeZip(entries) → Buffer；entries 是 [{ name, data }]、Map 或 { 文件名: 内容 }，内容是字符串（UTF-8）或 Buffer
// 两个都是异步的（核心.js 用浏览器和 Node 都有的 CompressionStream 解压、压缩）。
import { Core } from './core.mjs';

const toBuf = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);

export async function readZip(buf) {
  const z = await Core.unzip(buf);
  const map = new Map();
  for (const name of z.names) map.set(name, toBuf(await z.read(name)));
  return map;
}

function normEntries(entries) {
  if (Array.isArray(entries)) return entries.map((e) => ({ name: e.name, data: e.data }));
  if (entries instanceof Map) return [...entries].map(([name, data]) => ({ name, data }));
  return Object.entries(entries || {}).map(([name, data]) => ({ name, data }));
}

export async function writeZip(entries) {
  const files = normEntries(entries).map(({ name, data }) => ({ name, data: Buffer.isBuffer(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : String(data ?? '') }));
  return toBuf(await Core.zip(files));
}

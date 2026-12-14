// docx → 段落：读 Word 交给 公用/核心.js 的 readDocx（12-14 开发规范第 1 条，和流水线读剧本是同一份）：
// 只解 word/document.xml 和 word/styles.xml（图片、媒体不解），解压带上限（规格 17.3 第 1 条）；修订里删掉的、挪走的字不要，
// 文本框里的字不要；坏的字符引用换成 �（17.3 第 3 条）；段落标记对不上 3 个以上算结构坏了（18.1 第 6 条）。
// 这里只把它的错换成导入页的话，再按样式名、大纲级别认出标题（章节标题候选）。
import { Core } from './core.mjs';

export const MAX_ENTRY_BYTES = 256 * 1024 * 1024;
export const TOO_BIG_MESSAGE = '这个 Word 文件太大或者坏了，另存成 txt 再导入。';
export const BROKEN_MESSAGE = '这个 Word 文件的结构是坏的。用 Word / WPS 打开，另存为 .txt 再导入。';
const MESSAGES = {
  tooBig: TOO_BIG_MESSAGE,
  broken: BROKEN_MESSAGE,
  noBody: '这个文件里没找到 Word 正文。确认它是 .docx（不是改了后缀的别的文件）再导入。',
  badMethod: '这个文件用了不认识的压缩方式。用 Word 另存为 .docx 再导入。',
};
const BAD_FILE = '这个文件不是完整的 Word 文件，可能下载没下完或者坏了。用 Word 另存一份再导入。';

// 核心.js 读不了的（code：tooBig / broken / noBody / badMethod / badZip，或者别的意外）→ 400，导入页照这句话说
function readError(e) {
  const err = new Error(MESSAGES[e && e.code] || BAD_FILE);
  err.status = 400;
  err.code = e && e.code === 'tooBig' ? 'tooBig' : 'badFile';
  return err;
}

// 标题级别：段落自己（或样式里）写的大纲级别优先；没有看样式名「标题 N / Heading N」、样式名就是「标题 / Title」算 1 级
function headingLevel(p) {
  if (p.lvl != null && p.lvl < 9) return p.lvl + 1;
  if (!p.styleId) return 0;
  const name = p.style || p.styleId;
  const m = /^(?:heading|标题)\s*(\d)/i.exec(name) || /^(?:heading|标题)\s*(\d)/i.exec(p.styleId);
  if (m) return Number(m[1]);
  return /^(title|标题)$/i.test(name) ? 1 : 0;
}

// 返回 { paragraphs: [{ text, style（样式 ID）, heading }] }，heading = 0 表示普通段落，1..9 表示标题级别
export async function readDocx(buf, { maxBytes = MAX_ENTRY_BYTES } = {}) {
  let paras;
  try {
    paras = await Core.readDocx(buf, { max: maxBytes, strict: true });
  } catch (e) {
    throw readError(e);
  }
  return { paragraphs: paras.map((p) => ({ text: p.text, style: p.styleId, heading: headingLevel(p) })) };
}

// 拼成纯文本：每段一行；同时给出标题候选段落的文字（去掉首尾空白）
export async function docxToText(buf) {
  const { paragraphs } = await readDocx(buf);
  const lines = [];
  const headings = new Set();
  for (const p of paragraphs) {
    for (const part of p.text.split('\n')) {
      if (p.heading && part.trim()) headings.add(part.trim());
      lines.push(part);
    }
  }
  return { text: lines.join('\n'), headings };
}

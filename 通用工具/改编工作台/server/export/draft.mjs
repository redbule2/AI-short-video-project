// 送进流水线（12-14，对接规格第 2 节）：一集排成流水线的「初步剧本」（提示词\第N-1段\初步剧本.txt 的字），
// 再给段号、段名、指纹、要补进流水线人物表的行。纯函数：不读盘、不联网；输入是 export/model.mjs 的 buildModel 排好的 model。
//
// 排出来的样子：
//   【第1场　弦的小屋　夜　内】
//
//   弦抬头看向窗外，雨还在下。
//   弦：“你是谁？”
//
//   龙王（画外）：“我一直在这儿。”
//
//   【第2场　天台　黄昏　外】
//   ……
// 一条（beat）里的各行挨着写，条和条、场和场之间空一行；备注（//）、空的一条不写；不写时长、出处、接 / 讲 / 钩、集名；结尾正好一个换行。
import { createHash } from 'node:crypto';
import { parseLines } from '../../js/core/scriptfmt.js';

const SP = '　';   // 场头里各样之间：全角空格
const NAME_MAX = 30;
const DESC_MAX = 120;

// 一行字：去掉控制字符和 BOM，换行并成空格，去头尾空白
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFEFF]/g;
export const oneLine = (s) => String(s ?? '').replace(CTRL, '').replace(/[\r\n]+/g, ' ').trim();
const clip = (s, n) => Array.from(s).slice(0, n).join('');

// 整句已经用一对引号包着的，先去掉最外面那一对（不包两层）：“…”、"…"、「…」，而且里面没有同一种引号（「“甲”他说“乙”」不算整句包着）
const PAIRS = [['“', '”'], ['"', '"'], ['「', '」']];
export function unquote(s) {
  for (const [a, b] of PAIRS) {
    if (s.length >= 2 && s.startsWith(a) && s.endsWith(b)) {
      const inner = s.slice(a.length, s.length - b.length);
      if (!inner.includes(a) && !inner.includes(b)) return inner.trim();
    }
  }
  return s;
}
const quoted = (s) => `“${unquote(s)}”`;

// 台词的提示：内心（OS）/ 画外（VO）/ 括号里写的，用「，」连（和原来给流水线的 Word 一样的拼法）
function hintOf(ln) {
  const bits = [];
  if (ln.voice === 'OS') bits.push('内心');
  if (ln.voice === 'VO') bits.push('画外');
  if (ln.how) bits.push(oneLine(ln.how).replace(/[（）()：:]/g, ''));
  return bits.filter(Boolean).join('，');
}

// 一条剧本里的一行 → 初步剧本里的一行；不写的（备注、没字的）→ ''
function lineOf(ln) {
  if (ln.type === 'note') return '';
  const t = oneLine(ln.text);
  if (!t) return '';
  if (ln.type === 'action') return t;
  if (ln.type === 'subtitle') return '字幕：' + t;
  if (ln.type === 'sfx') return '音效：' + t;
  if (ln.type === 'vo') {
    const u = unquote(t);
    return u ? '旁白：' + quoted(u) : '';
  }
  if (ln.type === 'dialog') {
    const u = unquote(t);
    if (!u) return '';
    const who = oneLine(ln.who);
    const hint = hintOf(ln);
    return `${who}${hint ? `（${hint}）` : ''}：${quoted(u)}`;
  }
  return t;
}

// 场头：【第i场　地点　时间　内外】，空的不写，三样都空 →【第i场】
export function sceneHead(sc, i) {
  const bits = [sc?.place, sc?.time, sc?.io].map(oneLine).filter(Boolean);
  return `【第${i}场${bits.length ? SP + bits.join(SP) : ''}】`;
}

// 一集 → 初步剧本的字；正文一行都没有 → ''（算「还没写」，不送）
export function draftText(e) {
  const blocks = [];
  let body = 0;
  (e?.scenes || []).forEach((sc, i) => {
    blocks.push(sceneHead(sc, i + 1));
    for (const b of sc?.beats || []) {
      const lines = parseLines(String(b?.text ?? '')).map(lineOf).filter(Boolean);
      if (!lines.length) continue;
      body += lines.length;
      blocks.push(lines.join('\n'));
    }
  });
  return body ? blocks.join('\n\n') + '\n' : '';
}

export const segOf = (no) => `${no}-1`;

// 段名：集名并成一行，｜ | 换成 ·，最多 30 个字；空的用「第N集」
export function draftName(e) {
  const t = clip(oneLine(e?.title).replace(/[｜|]/g, '·'), NAME_MAX).trim();
  return t || `第${e?.no}集`;
}

export function fingerprint(text) {
  return createHash('sha256').update(Buffer.from(String(text), 'utf8')).digest('hex');
}

// 一集 → { 段, 集, 名, 指纹, 文本 }；正文是空的 → null
export function draftSeg(e) {
  const text = draftText(e);
  if (!text) return null;
  return { 段: segOf(e.no), 集: e.no, 名: draftName(e), 指纹: fingerprint(text), 文本: text };
}

// 要补进流水线人物表的行：故事档案里的人物，这回要送的集里有他（e.people 里有他的名字或别名）。
// 描写 = 身份（并成一行，最多 120 个字；空的用外貌），有别名的接「（也叫A、B）」。名字去头尾空白、空的不要、同名只留头一个
export function draftPeople(characters, episodes) {
  const seen = new Set();
  for (const e of episodes || []) for (const n of e?.people || []) { const t = oneLine(n); if (t) seen.add(t); }
  const out = [];
  const names = new Set();
  for (const c of characters || []) {
    const name = oneLine(c?.name);
    if (!name || names.has(name)) continue;
    const aliases = [...new Set((Array.isArray(c.aliases) ? c.aliases : []).map(oneLine).filter((a) => a && a !== name))];
    if (!seen.has(name) && !aliases.some((a) => seen.has(a))) continue;
    names.add(name);
    let desc = clip(oneLine(c.identity), DESC_MAX).trim() || clip(oneLine(c.look), DESC_MAX).trim();
    if (aliases.length) desc += `（也叫${aliases.join('、')}）`;
    out.push({ 名: name, 描写: desc });
  }
  return out;
}

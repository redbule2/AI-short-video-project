// 导入：解码、清洗、识别章节、章节编辑、全文搜索。
// 纯函数部分（decodeBuffer / cleanText / splitChapters / parseSource / finalizeChapters）不碰磁盘；
// 带 store 参数的函数（importToProject / resplit / previewSplit / 各种章节编辑 / searchProject）负责读写。
import path from 'node:path';
import fs from 'node:fs/promises';
import { hash16, chapterId, projectId, now, randomId } from './ids.mjs';
import { docxToText } from './docx-read.mjs';
import { httpError } from './http.mjs';
import { RESPLIT_FRESH, RESPLIT_RETIRED } from './store.mjs';

// ================= 解码 =================

// 常用汉字（打分用：解码对了的中文，常用字比例高）
const COMMON = new Set(Array.from(
  '的一是不了人我在有他这中大来上个国到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可她里后小么心多天而能好都然没日于起还发成事只作当想看文无开手十用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东政海口使教西再平真听世气信北少关并内加化由却代军产入先山五太水万市眼体别处总才场师书比住员九笑性通目华报立马命张活难神数件安表原车白应路期叫死常提感金何更反合放做系计或司利受光王果亲界及今京务制解各任至清物台象记边共风战干接它许八特觉望直服毛林题建南度统色字请交爱让认算论百吃义科怎元社术结六功指思非流每青管夫连远资队跟带花快条院变联言权往展该领传近留红治决周保达办运武半候七必城父强步完革深区即求品士转量空甚众技轻程告江语英基派满式李息写呢识极令黄德收脸钱倒未持取设始版双历越史商千片容研像找友孩站广改议形委早房音火际则首单据导影失拿网香似斯专石若兵弟谁校读志飞观究包组造落视济喜离虽坏兴切夜灯塔港雾婆阿修理铺潮啊吧吗呀哪嗯哦着那么这样没有什么怎么为什么时候知道现在已经还是可以因为所以如果但是虽然而且然后自己我们你们他们她们'
));
const FFFD = String.fromCharCode(0xfffd);
const MOJIBAKE = ['锟斤拷', '烫烫烫', '屯屯屯', 'Ã', 'â€', 'Â', 'ï¼'];

// 给一段解码结果打分：越像正常中文分越高
export function scoreText(sample) {
  let cjk = 0; let common = 0; let fffd = 0; let pua = 0; let extA = 0; let ctrl = 0;
  for (const ch of sample) {
    const c = ch.codePointAt(0);
    if (c >= 0x4e00 && c <= 0x9fff) { cjk++; if (COMMON.has(ch)) common++; }
    else if (c === 0xfffd) fffd++;
    else if (c >= 0xe000 && c <= 0xf8ff) pua++;
    else if (c >= 0x3400 && c <= 0x4dbf) extA++;
    else if (c < 32 && c !== 10 && c !== 13 && c !== 9) ctrl++;
  }
  let moji = 0;
  for (const m of MOJIBAKE) {
    let i = sample.indexOf(m);
    while (i >= 0 && moji < 1000) { moji++; i = sample.indexOf(m, i + m.length); }
  }
  const len = Math.max(1, sample.length);
  return (common * 3 + cjk * 0.3 - fffd * 30 - moji * 40 - pua * 5 - extA * 3 - ctrl * 5) / len;
}

// 前 64KB 里 0x00 的分布：正常的 utf-8 / gbk 文本里没有 0x00；有的话多半是 utf-16。
// 返回按可能性排好的候选（中文多时 0x00 在奇偶位都可能出现，所以两种都给，交给打分定）
function utf16Candidates(buf) {
  const n = Math.min(buf.length, 65536) & ~1;
  if (n < 4) return [];
  let even = 0; let odd = 0;
  for (let i = 0; i < n; i++) {
    if (buf[i] === 0) { if (i & 1) odd++; else even++; }
  }
  if (even + odd < 2) return [];
  return odd >= even ? ['utf-16le', 'utf-16be'] : ['utf-16be', 'utf-16le'];
}

function decodeAs(buf, enc, fatal) {
  if (enc === 'utf-16be') {
    // TextDecoder 支持 utf-16be；为稳妥起见自己换一下字节序
    const b = Buffer.from(buf.subarray(0, buf.length & ~1));
    b.swap16();
    return new TextDecoder('utf-16le', { fatal }).decode(b);
  }
  return new TextDecoder(enc, { fatal }).decode(buf);
}

const ENCODINGS = ['utf-8', 'gb18030', 'big5', 'utf-16le', 'utf-16be'];

// 解码：先看 BOM，再看 0x00 分布判断 utf-16，再依次试 utf-8 → gb18030 → big5，多个都行就打分
export function decodeBuffer(buf, forced) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (forced) {
    const enc = normEncoding(forced);
    if (!enc) throw httpError(400, 'badEncoding', `不认识「${forced}」这种编码。可以选 utf-8、gb18030、big5、utf-16le、utf-16be。`);
    let b = buf;
    if (enc === 'utf-8' && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
    if (enc === 'utf-16le' && b[0] === 0xff && b[1] === 0xfe) b = b.subarray(2);
    if (enc === 'utf-16be' && b[0] === 0xfe && b[1] === 0xff) b = b.subarray(2);
    return { text: decodeAs(b, enc, false), encoding: enc };
  }
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: decodeAs(buf.subarray(3), 'utf-8', false), encoding: 'utf-8' };
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: decodeAs(buf.subarray(2), 'utf-16le', false), encoding: 'utf-16le' };
  if (buf[0] === 0xfe && buf[1] === 0xff) return { text: decodeAs(buf.subarray(2), 'utf-16be', false), encoding: 'utf-16be' };
  const ok = [];
  for (const enc of [...utf16Candidates(buf), 'utf-8', 'gb18030', 'big5']) {
    try {
      const text = decodeAs(buf, enc, true);
      ok.push({ enc, text, score: scoreText(text.slice(0, 120_000)) });
    } catch { /* 这个编码解不开 */ }
  }
  if (!ok.length) {
    // 都报错：选替换字符最少的那个，非严格模式解
    const tries = ['utf-8', 'gb18030', 'big5'].map((enc) => {
      const text = decodeAs(buf, enc, false);
      return { enc, text, score: scoreText(text.slice(0, 120_000)) };
    });
    tries.sort((a, b) => b.score - a.score);
    return { text: tries[0].text, encoding: tries[0].enc, lossy: true };
  }
  // 同分时按 utf-8 → gb18030 → big5 的顺序
  let best = ok[0];
  for (const t of ok.slice(1)) if (t.score > best.score + 1e-9) best = t;
  return { text: best.text, encoding: best.enc };
}

export function normEncoding(e) {
  const s = String(e || '').toLowerCase().replace(/[_\s]/g, '');
  if (['utf8', 'utf-8'].includes(s)) return 'utf-8';
  if (['gbk', 'gb2312', 'gb18030', 'cp936'].includes(s)) return 'gb18030';
  if (['big5', 'big-5', 'cp950'].includes(s)) return 'big5';
  if (['utf16le', 'utf-16le', 'utf16', 'utf-16', 'unicode'].includes(s)) return 'utf-16le';
  if (['utf16be', 'utf-16be'].includes(s)) return 'utf-16be';
  return ENCODINGS.includes(s) ? s : null;
}

// ================= 清洗 =================

const ZERO_WIDTH = new RegExp('[' + [0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x00ad].map((c) => String.fromCharCode(c)).join('') + ']', 'g');
const AD_URL = /(https?:\/\/|www\.|[a-z0-9-]+\.(com|net|cn|org|cc|info|top|me|la|tw)(\/|\b))/i;
const AD_WORDS = /(求月票|求推荐|求推荐票|求收藏|求订阅|求打赏|本章完|未完待续|手机阅读|最新章节|首发地址|天才一秒记住)/;
const SEPARATOR = /^([^\p{L}\p{N}\s])\1{4,}$/u;

export function isAdLine(t) {
  if (!t) return false;
  if (t.length <= 120 && AD_URL.test(t)) return true;
  if (t.length <= 60 && AD_WORDS.test(t)) return true;
  if (SEPARATOR.test(t.replace(/\s+/g, ''))) return true;
  return false;
}

// 换行统一成 \n；去零宽字符；去广告行。返回 { text, removedLines }
export function cleanText(text) {
  const src = String(text).replace(/\r\n?/g, '\n').replace(ZERO_WIDTH, '');
  const lines = src.split('\n');
  const out = [];
  let removed = 0;
  for (const line of lines) {
    const t = line.trim();
    if (t && isAdLine(t)) { removed++; continue; }
    out.push(line.replace(/\s+$/, ''));
  }
  return { text: out.join('\n'), removedLines: removed };
}

// ================= 章节识别 =================

const DECOR = '[【\\[〔※☆=\\-—]*';
const NUM = '[0-9零〇一二两三四五六七八九十百千万]';
export const RULE_RE = {
  vol: new RegExp(`^[\\s　]{0,4}${DECOR}\\s*(第${NUM}{1,9}[卷部篇集]|卷[0-9零〇一二两三四五六七八九十百千]+|上篇|中篇|下篇)[^\\n]{0,60}$`),
  chap: new RegExp(`^[\\s　]{0,4}${DECOR}\\s*(正文\\s*)?第\\s{0,2}${NUM}{1,9}\\s{0,2}[章回节话幕][^\\n]{0,60}$`),
  special: new RegExp(`^[\\s　]{0,4}${DECOR}\\s*(序章|序言|序|楔\\s?子|引子|前言|尾声|终章|后记|番外|外传|完本感言|上架感言|请假条|作者的话|作者有话说)[^\\n]{0,30}$`),
  strict: new RegExp(`^[\\s　]{0,4}${DECOR}\\s*(正文\\s*)?第\\s{0,2}${NUM}{1,9}\\s{0,2}章[^\\n]{0,60}$`),
  english: /^[\s　]{0,4}(?:chapter|CHAPTER|Chapter)\s*\d{1,5}(?:\b[^\n]{0,60})?$/,
  numbered: /^[\s　]{0,4}\d{1,4}(?:\s*[、.．]\s*|\s+)\S[^\n]{0,30}$/,
  numberOnly: /^[\s　]{0,4}\d{1,4}$/,
};
export const RULES = ['auto', 'strict', 'loose', 'numeric', 'custom'];
// 标题行最长 60 字（规格 17.9 第 4 条，和改标题的上限一样）；「数字 + 顿号」开头的那种规则自己限 30，防止把正文认成标题
export const TITLE_MAX = 60;
// 序 / 前言 / 楔子 / 后记 / 尾声 / 番外这类标题最长 30 字（规格 18.1 第 3 条）
export const SPECIAL_MAX = 30;

// 「第X回 / 节 / 话 / 幕 / 章」后面紧贴着字时从严认（规格 18.1 第 2 条）
const TIGHT_MAX = 20;
// 「回」不拦「来去到」：章回体的「第三回来客夜话」要认得（规格 19.1 第 5 条）
const TIGHT_NEXT = { 回: '合忆家头答复想顾应事', 节: '课目奏日省约能制点', 话: '说题语音剧别费筒', 幕: '后布墙僚', 章: '节程法鱼' };
const TIGHT_SEP = /^[\s　】\]〕）)：:、.．·\-—]/; // 空格或这些符号隔开的照旧
const TIGHT_STOP = /[，。！？；…,!?;”’」』"']/; // 句读和各种引号的收尾
const CHAP_HEAD = new RegExp(`第\\s{0,2}${NUM}{1,9}\\s{0,2}([章回节话幕])`);

// 标题字后面的那截（rest）够不够像标题：空的、隔开的照旧；紧贴着的要短、没有句读、不是接续字
// banMin：后面至少跟着几个字才看接续字（序 / 番外这类是 2：「序幕」「序曲」单独一行还是标题，规格 19.1 第 5 条）
function tightOk(rest, nextBan = '', banMin = 1) {
  if (!rest || TIGHT_SEP.test(rest)) return true;
  if (rest.length > TIGHT_MAX || TIGHT_STOP.test(rest)) return false;
  return rest.length < banMin || !nextBan.includes(rest[0]);
}

function chapTightOk(t) {
  const m = CHAP_HEAD.exec(t);
  if (!m) return true;
  return tightOk(t.slice(m.index + m[0].length), TIGHT_NEXT[m[1]]);
}

// 卷名从严（规格 19.1 第 4 条，和 18.1 第 2 条一个办法）：「第X卷 / 部 / 篇 / 集」「卷X」「上篇 / 中篇 / 下篇」后面紧贴着字时，
// 不超过 20 字、没有句读、紧跟的字不是接续字才算卷名（「第一部电影拍完，她就离开了剧组。」是正文）
const VOL_HEAD = new RegExp(`第${NUM}{1,9}([卷部篇集])|(卷)[0-9零〇一二两三四五六七八九十百千]+|[上中下](篇)`);
const VOL_NEXT = { 部: '分门队长手电影件落下戏作片', 集: '合体中市团训结播', 篇: '幅章目文稿', 卷: '子起入走进了' };
function volTightOk(t) {
  const m = VOL_HEAD.exec(t);
  if (!m) return true;
  return tightOk(t.slice(m.index + m[0].length), VOL_NEXT[m[1] || m[2] || m[3]]);
}

// 「作者的话」「上架感言」「请假条」这类不算正文的（规格 19.1 第 3 条）：单独一行才算；
// 后面隔着空格或「：」跟一个短标题（不超过 20 字、没有句读）也算；紧贴着字的、跟着一句话的不算
const OTHER_HEAD = /(完本感言|上架感言|请假条|作者的话|作者有话说)/;
const OTHER_SEP = /^[\s　]*[：:]?[\s　]*/;
const TRAIL_DECOR = /[】\]〕※☆=\-—\s　]+$/;
function otherOk(rest) {
  const r = rest.replace(TRAIL_DECOR, '');
  if (!r) return true;
  if (!/^[\s　：:]/.test(r)) return false;
  const tail = r.replace(OTHER_SEP, '');
  return tail.length <= TIGHT_MAX && !TIGHT_STOP.test(tail);
}
// 序 / 楔子 / 尾声 / 后记 / 番外同理（「尾声渐渐散去，船也靠了岸。」「后记得那年冬天」是正文）
const SPECIAL_HEAD = /(序章|序言|序|楔\s?子|引子|前言|尾声|终章|后记|番外|外传)/;
const SPECIAL_NEXT = { 序: '列号数幕曲', 引子: '弹', 前言: '不', 后记: '得住下起', 外传: '来出', 尾声: '渐里中', 番外: '地人国', 终章: '写' };
function specialOk(t) {
  if (t.length > SPECIAL_MAX) return false;
  let m = OTHER_HEAD.exec(t);
  if (m) return otherOk(t.slice(m.index + m[0].length));
  m = SPECIAL_HEAD.exec(t);
  if (!m) return true;
  return tightOk(t.slice(m.index + m[0].length), SPECIAL_NEXT[m[1]] || '', 2);
}

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNIT = { 十: 10, 百: 100, 千: 1000 };

// 中文数字 → 整数（「一百二十三」「两千零五」「一二三」「123」）
export function cnToInt(s) {
  s = String(s).trim();
  if (/^\d+$/.test(s)) return Number(s);
  if (!/[十百千万]/.test(s)) {
    let n = '';
    for (const ch of s) { if (!(ch in CN_DIGIT)) return null; n += CN_DIGIT[ch]; }
    return n ? Number(n) : null;
  }
  let total = 0; let section = 0; let num = 0;
  for (const ch of s) {
    if (ch in CN_DIGIT) num = CN_DIGIT[ch];
    else if (ch in CN_UNIT) { section += (num || 1) * CN_UNIT[ch]; num = 0; }
    else if (ch === '万') { section = (section + num) * 10000; total += section; section = 0; num = 0; }
    else if (/\d/.test(ch)) num = num * 10 + Number(ch);
    else return null;
  }
  return total + section + num;
}

// 标题里的章号（「第十二章」「Chapter 12」「12、标题」）
export function parseChapterNo(raw) {
  const t = String(raw || '');
  let m = new RegExp(`第\\s{0,2}(${NUM}{1,9})\\s{0,2}[章回节话幕]`).exec(t);
  if (m) return cnToInt(m[1]);
  m = /^\s*(?:chapter\s*)?(\d{1,5})(?:\s*[、.．]|\s|$)/i.exec(t);
  if (m) return Number(m[1]);
  return null;
}

function stripDecor(t) {
  return String(t).trim().replace(/^[【\[〔※☆=\-—\s]+/, '').replace(/[】\]〕※☆=\-—\s]+$/, '').trim();
}

// 卷名整理成「第一卷 · 雾起」
function volName(raw) {
  const t = stripDecor(raw);
  const m = new RegExp(`^(第${NUM}{1,9}[卷部篇集]|卷[0-9零〇一二两三四五六七八九十百千]+|上篇|中篇|下篇)\\s*[：:、.．·\\-—]*\\s*(.*)$`).exec(t);
  if (m && m[2]) return `${m[1]} · ${m[2].trim()}`;
  return t;
}

const SPECIAL_KIND = [
  [/^(序章|序言|序|引子|前言)/, '序'],
  [/^楔\s?子/, '楔子'],
  [/^(番外|外传)/, '番外'],
  [/^后记/, '后记'],
  [/^(尾声|终章)/, '正文'],
  [/^(完本感言|上架感言|请假条|作者的话|作者有话说)/, '其他'],
];

// 一行标题 → { title, kind }
function parseTitleLine(raw, type) {
  const t = stripDecor(raw).replace(/^正文\s*/, '');
  if (type === 'special') {
    for (const [re, kind] of SPECIAL_KIND) if (re.test(t)) return { title: t, kind };
    return { title: t, kind: '其他' };
  }
  const tidy = (s) => stripDecor(s.replace(/^[】\]〕）)\s：:、.．·\-—]+/, ''));
  let m = new RegExp(`^第\\s{0,2}${NUM}{1,9}\\s{0,2}[章回节话幕](.*)$`).exec(t);
  if (m) return { title: tidy(m[1]), kind: '正文' };
  m = /^(?:chapter|CHAPTER|Chapter)\s*\d{1,5}(.*)$/.exec(t);
  if (m) return { title: tidy(m[1]), kind: '正文' };
  m = /^\d{1,4}(?:\s*[、.．]\s*|\s+)(.*)$/.exec(t);
  if (m) return { title: tidy(m[1]), kind: '正文' };
  return { title: t, kind: '正文' };
}

// 「照标题的样子写」（规格 17.3 第 2 条）：编剧照着标题的样子填，会变的地方打一个 *。
// * 代表 1–40 个任意字；别的字一律按字面认（包括 . ( + 这些）；从行首对起，后面还有别的字不管；最多 3 个 *；
// 至少要有一个不是 * 的字。不用正则：按位置一步步推（每行最多 60 字），怎么写都不会卡住服务。
export const CUSTOM_STAR_MAX = 3;
export const CUSTOM_STAR_SPAN = 40;

export function compileCustom(pattern) {
  const src = String(pattern ?? '').trim();
  if (!src) throw httpError(400, 'badPattern', '还没写标题的样子。照着标题写，会变的地方打一个 *，比如 第*章。');
  if (src.length > 60) throw httpError(400, 'badPattern', '写得太长了。照着标题开头那一小段写就行，比如 第*章。');
  const parts = src.split('*');
  const stars = parts.length - 1;
  if (stars > CUSTOM_STAR_MAX) throw httpError(400, 'badPattern', `* 最多打 ${CUSTOM_STAR_MAX} 个。把不变的字照写出来，比如 第*章。`);
  if (!parts.some((p) => p.trim())) throw httpError(400, 'badPattern', '光有 * 认不出标题，前后加上固定的字，比如 第*章');
  // 片段：字面的字和 *（连着的 ** 当成一个 *；开头的空格已经去掉）
  const tokens = [];
  parts.forEach((lit, i) => {
    if (lit) tokens.push({ lit });
    if (i < parts.length - 1 && !(tokens.length && tokens[tokens.length - 1].star)) tokens.push({ star: true });
  });
  return {
    pattern: src,
    test(line) {
      const t = String(line || '');
      let at = new Set([0]); // 现在可能对到第几个字
      for (const tok of tokens) {
        const next = new Set();
        if (tok.star) {
          for (const p of at) {
            for (let k = 1; k <= CUSTOM_STAR_SPAN && p + k <= t.length; k++) next.add(p + k);
          }
        } else {
          for (const p of at) if (t.startsWith(tok.lit, p)) next.add(p + tok.lit.length);
        }
        if (!next.size) return false;
        at = next;
      }
      return true;
    },
  };
}

// 判断一行是不是标题：返回 'vol' | 'chap' | 'special' | null
function makeClassifier(rule, pattern, headings) {
  const r = RULE_RE;
  const custom = rule === 'custom' ? compileCustom(pattern) : null;
  return (t) => {
    if (!t || t.length > TITLE_MAX) return null;
    switch (rule) {
      case 'strict':
        return r.strict.test(t) && chapTightOk(t) ? 'chap' : null;
      case 'numeric':
        return r.numbered.test(t) || r.numberOnly.test(t) ? 'chap' : null;
      case 'custom':
        return custom.test(t) ? 'chap' : null;
      case 'loose':
      case 'auto':
      default: {
        if (r.vol.test(t) && volTightOk(t)) return 'vol';
        if (r.chap.test(t) && chapTightOk(t)) return 'chap';
        if (r.special.test(t) && specialOk(t)) return 'special';
        if (rule === 'loose' && (r.english.test(t) || r.numbered.test(t))) return 'chap';
        if (headings && headings.has(t)) return 'chap';
        return null;
      }
    }
  };
}

const countChars = (s) => {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 32 && c !== 0x3000 && c !== 0xa0) n++;
  }
  return n;
};
export { countChars };

const TOC_RUN = 5;
const TOC_BODY = 50;
// 目录项下面「成句的字」：句末标点或引号（规格 20.1 第 2 条）；只有页码的行（可带省略号、点线）不算
const TOC_SENTENCE = /[。！？!?…“”「」『』]/;
const TOC_PAGE = /^[.．·…\-—_\s　]*(第\s*)?[0-9０-９]{1,4}\s*页?[.．·…\-—_\s　]*$/;
const OTHER_START = /^(完本感言|上架感言|请假条|作者的话|作者有话说)/;
const AUTHOR_GAP = 50;
const AUTHOR_BODY = 300;

// 切章：text 是清洗后的全文。返回 { chapters: [{ vol, title, rawTitle, kind, text }], log: { rule, removedToc, notes }, volumes }
export function splitChapters(text, { rule = 'auto', pattern, headings } = {}) {
  if (!RULES.includes(rule)) throw httpError(400, 'badRule', '不认识这种切法。');
  const classify = makeClassifier(rule, pattern, headings);
  const lines = String(text).split('\n');
  const trimmed = new Array(lines.length);
  const lineChars = new Array(lines.length);
  const titles = []; // { line, type }
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    trimmed[i] = t;
    lineChars[i] = countChars(t);
    if (t) {
      const type = classify(t);
      if (type) titles.push({ line: i, type });
    }
  }
  const notes = [];
  // 每个标题下面正文多少字
  const prefix = new Array(lines.length + 1);
  prefix[0] = 0;
  for (let i = 0; i < lines.length; i++) prefix[i + 1] = prefix[i] + lineChars[i];
  const measure = () => {
    for (let k = 0; k < titles.length; k++) {
      const end = k + 1 < titles.length ? titles[k + 1].line : lines.length;
      titles[k].body = prefix[end] - prefix[titles[k].line + 1];
    }
  };
  measure();
  // 目录页：连续 5 个以上标题，每节正文都不足 50 字；只在书的开头认（规格 18.1 第 1 条、19.1 第 6 条）：
  // 碰到第一个正文够 50 字的「正文类」章就不再找（排在前面的序、前言、楔子不算），正文中段连着的短标题一律不删。
  // 目录项下面不能有成句的字（规格 20.1 第 2 条）：每一项下面要么是空的，要么不到 50 字、没有句末标点也没有引号；
  // 有一项不满足，这一串就在它前面断开。只有页码（「12」「……12」「第 3 页」）的行不算成句的字
  const bodyKind = (x) => x.type === 'chap' || (x.type === 'special' && parseTitleLine(trimmed[x.line], 'special').kind === '正文');
  const tocItem = (i) => {
    const x = titles[i];
    if (x.body >= TOC_BODY) return false;
    if (x.body === 0) return true;
    const end = i + 1 < titles.length ? titles[i + 1].line : lines.length;
    for (let ln = x.line + 1; ln < end; ln++) {
      const s = trimmed[ln];
      if (s && !TOC_PAGE.test(s) && TOC_SENTENCE.test(s)) return false;
    }
    return true;
  };
  // 真章的章首紧跟「作者的话」（规格 20.5 之后补的一条）：一个标题下面不到 50 字就是「作者的话」类标题，
  // 而那一行后面又有 300 字以上——这个标题是真的一章（它的正文在「作者的话」后面），不是目录项，目录那一串在它前面断开。
  // 只有一种情况它仍是目录项：同样的标题在这一串里还没出现过、后面却还会再出现（那它是目录的最后一项，
  // 后面紧跟的是全书的「作者的话」）。两头都对不上时当真章——宁可多留一章，也不让一章正文落进「其他」
  const tocKey = (i) => stripDecor(trimmed[titles[i].line]).replace(/[.．·…—_-]{2,}\s*[0-9０-９]{1,4}\s*页?$/, '').replace(/[\s　]+/g, '');
  const noteHead = (i) => {
    const n = titles[i + 1];
    if (!n || n.type !== 'special' || !OTHER_START.test(stripDecor(trimmed[n.line]))) return false;
    return titles[i].body < AUTHOR_GAP && n.body >= AUTHOR_BODY;
  };
  const chapterHead = (i, runStart) => {
    if (!noteHead(i)) return false;
    const key = tocKey(i);
    for (let x = runStart; x < i; x++) if (tocKey(x) === key) return true;
    for (let x = i + 2; x < titles.length; x++) if (tocKey(x) === key) return false;
    return true;
  };
  let removedToc = false;
  const drop = new Set();
  let k = 0;
  while (k < titles.length) {
    if (titles[k].body >= TOC_BODY) {
      if (bodyKind(titles[k])) break;
      k++;
      continue;
    }
    if (!tocItem(k)) { k++; continue; }
    let j = k;
    while (j < titles.length && tocItem(j) && !chapterHead(j, k)) j++;
    let end = j; // [k, end)
    // 末尾的卷标题是正文的卷头，不算目录
    while (end > k && titles[end - 1].type === 'vol') end--;
    if (end - k >= TOC_RUN) {
      for (let x = k; x < end; x++) drop.add(x);
      removedToc = true;
    }
    k = Math.max(j, k + 1);
  }
  let kept = titles.filter((_, i) => !drop.has(i));

  // 目录页那一段的行要跳过
  const dropLine = new Uint8Array(lines.length);
  let tocLines = 0;
  for (const i of drop) {
    const end = i + 1 < titles.length ? titles[i + 1].line : lines.length;
    for (let ln = titles[i].line; ln < end; ln++) {
      dropLine[ln] = 1;
      if (trimmed[ln]) tocLines++;
    }
  }
  if (removedToc) notes.push(`开头有 ${tocLines} 行目录，已经去掉了`);
  const inDrop = (ln) => dropLine[ln] === 1;

  // 「作者的话」这类紧贴在一章开头（离上一个标题不到 50 字）、后面到下一个标题又有 300 字以上：
  // 是章首的一句闲话，不切，这一行和后面的正文都留给这一章（规格 19.1 第 3 条）。
  // 先认目录再看这一条（规格 20.1 第 1 条）：只看留下来的标题，「上一个标题」是留下来的上一个；
  // 前面已经没有留下来的标题时不降级，照旧成一章「其他」。目录去掉的行不算字
  const kPrefix = new Array(lines.length + 1);
  kPrefix[0] = 0;
  for (let i = 0; i < lines.length; i++) kPrefix[i + 1] = kPrefix[i] + (dropLine[i] ? 0 : lineChars[i]);
  const keptBody = kept.map((t, m) => kPrefix[m + 1 < kept.length ? kept[m + 1].line : lines.length] - kPrefix[t.line + 1]);
  const demote = new Set();
  for (let m = kept.length - 1; m >= 1; m--) {
    const t = kept[m];
    if (t.type !== 'special' || !OTHER_START.test(stripDecor(trimmed[t.line]))) continue;
    const gap = kPrefix[t.line] - kPrefix[kept[m - 1].line + 1];
    if (gap < AUTHOR_GAP && keptBody[m] >= AUTHOR_BODY) demote.add(m);
  }
  if (demote.size) kept = kept.filter((_, m) => !demote.has(m));
  const bodyOf = (from, to) => {
    const out = [];
    for (let i = from; i < to; i++) if (trimmed[i] && !dropLine[i]) out.push(trimmed[i]);
    return out.join('\n');
  };

  const chapters = [];
  let vol = null;
  const volumes = new Set();
  if (!kept.length) {
    return { ...fallbackSplit(trimmed), log: { rule: 'fallback', removedToc: false, notes: ['没认出章节标题，按每 3000 字左右分了段'] } };
  }
  // 第一个标题之前的文字
  const firstLine = kept[0].line;
  let preLines = [];
  for (let i = 0; i < firstLine; i++) if (trimmed[i] && !inDrop(i)) preLines.push(trimmed[i]);
  const pre = preLines.join('\n');
  const preChars = countChars(pre);
  if (preChars >= 200) {
    chapters.push({ vol: null, title: '开头', rawTitle: '（开头）', kind: '其他', text: pre });
  } else if (preChars > 0) {
    notes.push(`开头 ${preChars} 字（书名、作者之类）没算进章节`);
  }
  // 卷标题行：字记在下一章的 volLines 里（卷名就是它，规格 19.1 第 2 条：认成标题的行，字也都在标题里）；
  // 卷名下面直接有字的（不管多少）成一章「其他」，不让这几行消失
  let volLines = [];
  for (let x = 0; x < kept.length; x++) {
    const t = kept[x];
    const end = x + 1 < kept.length ? kept[x + 1].line : lines.length;
    const raw = trimmed[t.line];
    const body = bodyOf(t.line + 1, end);
    if (t.type === 'vol') {
      // 连着的空卷名（「第一部 雾港」下面紧跟「第一卷 灯塔」）用「／」连起来，都落进章节表（规格 20.1 第 3 条）
      const name = volName(raw);
      vol = volLines.length ? `${vol}／${name}` : name;
      volumes.add(name);
      if (countChars(body) > 0) {
        chapters.push(withVolLines({ vol, title: name, rawTitle: raw, kind: '其他', text: body }, volLines));
        volLines = [];
      } else {
        volLines.push(raw);
      }
      continue;
    }
    const { title, kind } = parseTitleLine(raw, t.type);
    chapters.push(withVolLines({ vol, title, rawTitle: raw, kind, text: body }, volLines));
    volLines = [];
  }
  // 书的最后是一行卷名、后面什么都没有：也成一章，字不丢
  if (volLines.length) {
    const raw = volLines.pop();
    chapters.push(withVolLines({ vol, title: volName(raw), rawTitle: raw, kind: '其他', text: '' }, volLines));
  }
  return { chapters, volumes: volumes.size, log: { rule, removedToc, notes } };
}

// 这一章前面紧挨着的卷标题行（只在切章结果里带着，不存进章节表）
function withVolLines(part, volLines) {
  if (volLines.length) part.volLines = volLines.slice();
  return part;
}

// 一个标题都没认出来：每 3000 字左右在段落边界切
export function fallbackSplit(trimmedLines, size = 3000) {
  const chapters = [];
  let buf = []; let n = 0;
  const flush = () => {
    if (!buf.length) return;
    const no = chapters.length + 1;
    chapters.push({ vol: null, title: `第 ${no} 段`, rawTitle: `第 ${no} 段`, kind: '正文', text: buf.join('\n') });
    buf = []; n = 0;
  };
  for (const t of trimmedLines) {
    if (!t) continue;
    buf.push(t); n += countChars(t);
    if (n >= size) flush();
  }
  flush();
  return { chapters, volumes: 0 };
}

// ================= 重算 order / no / flags =================

export const SHORT = 300;
export const LONG = 12000;
const AD_TITLE = /感言|请假|通知|公告|推荐/;
const AD_MAX_CHARS = 1500;

export function isAdLike(ch) {
  return AD_TITLE.test(`${ch.rawTitle || ''}${ch.title || ''}`) && (ch.chars ?? 0) < AD_MAX_CHARS;
}

// 就地重算 order/no/flags（chars、hash 要先算好）
export function finalizeChapters(list) {
  let no = 0;
  const seen = new Map(); // 卷 → Set(章号)
  const prev = new Map(); // 卷 → 上一个章号
  list.forEach((c, i) => {
    c.order = i + 1;
    c.hidden = !!c.hidden;
    c.no = c.hidden ? null : ++no;
    const flags = [];
    if (c.chars < SHORT) flags.push('short');
    if (c.chars > LONG) flags.push('long');
    if (!c.hidden && c.kind === '正文') {
      const n = parseChapterNo(c.rawTitle);
      if (n != null) {
        const v = c.vol || '';
        if (!seen.has(v)) seen.set(v, new Set());
        const s = seen.get(v);
        const p = prev.get(v);
        if (s.has(n)) flags.push('dupNo');
        else if (p != null && n > p + 1) flags.push('gapNo');
        s.add(n);
        prev.set(v, n);
      }
    }
    if (isAdLike(c)) flags.push('adLike');
    c.flags = flags;
  });
  return list;
}

function chapterRecord(id, part) {
  const chars = countChars(part.text);
  const c = {
    id, order: 0, no: null, vol: part.vol ?? null, title: part.title, rawTitle: part.rawTitle,
    kind: part.kind || '正文', chars, hash: hash16(part.text), hidden: false, flags: [],
  };
  if (isAdLike(c)) c.kind = '其他';
  return c;
}

// ================= 整本解析 =================

const TEXT_EXT = new Set(['.txt', '.md', '.text', '.markdown', '']);

function isZip(buf) {
  return buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
}

function isOle(buf) {
  return buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
}

export function checkFileType(fileName, buf) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.doc') throw httpError(400, 'badType', '老的 .doc 格式读不了。用 Word 或 WPS 打开，另存为 .docx 或 .txt 再导入。');
  if (['.pdf', '.epub', '.mobi', '.azw3', '.rtf', '.wps'].includes(ext)) {
    throw httpError(400, 'badType', `${ext.slice(1)} 文件读不了。先把它另存或转换成 txt 或 docx 再导入。`);
  }
  if (!buf || !buf.length) throw httpError(400, 'empty', '这个文件是空的。换一个文件再试。');
  // 文件头 D0 CF 11 E0（OLE）：可能是改了后缀的老 .doc，也可能是设了打开密码的 Word，分不清就两种都说（规格 18.1 第 5 条）
  if (ext === '.docx' && isOle(buf)) throw httpError(400, 'encrypted', '这个文件可能是老的 .doc，或者设了打开密码。用 Word / WPS 打开，另存为 .docx 或 .txt 再导入。');
  if (ext === '.docx' || (isZip(buf) && !TEXT_EXT.has(ext))) return 'docx';
  if (isZip(buf)) return 'docx';
  return 'text';
}

// 解出来的字像不像文字（规格 18.1 第 4 条）：读得出来的字不到 20 个，或者
// 汉字 + 字母 + 数字 + 标点占不到非空白字符的一半，或者替换字符（�）超过 1% → 400，不建书
export const MIN_READABLE = 20;
const READABLE = /[\p{L}\p{N}\p{P}]/u;
export function checkReadable(text) {
  let total = 0; let good = 0; let bad = 0;
  for (const ch of String(text)) {
    const c = ch.codePointAt(0);
    if (c === 32 || c === 10 || c === 13 || c === 9 || c === 0x3000 || ((c < 32 || c > 126) && /\s/u.test(ch))) continue; // 空白不算
    total++;
    if (c === 0xfffd) bad++;
    else if (READABLE.test(ch)) good++;
  }
  if (good < MIN_READABLE) throw httpError(400, 'empty', '这个文件里没有读得出来的文字。');
  if (good * 2 < total || bad * 100 > total) {
    throw httpError(400, 'notText', '这个文件看起来不是文字，或者编码认不出来。用记事本打开，另存为 UTF-8 的 txt 再导入。');
  }
}

// 原始字节 → { encoding, text, removedLines, chapters(含 text), volumes, log }
// 12-14：读 Word 改用 公用/核心.js（解压是异步的），所以这里也是异步的
export async function parseSource(buf, { fileName = '', rule = 'auto', pattern, encoding } = {}) {
  const type = checkFileType(fileName, buf);
  let raw; let enc; let headings = null;
  if (type === 'docx') {
    const d = await docxToText(buf);
    raw = d.text; enc = 'utf-8'; headings = d.headings;
  } else {
    const d = decodeBuffer(buf, encoding);
    raw = d.text; enc = d.encoding;
  }
  const { text, removedLines } = cleanText(raw);
  checkReadable(text);
  const split = splitChapters(text, { rule, pattern, headings });
  return {
    type, encoding: enc, text, removedLines,
    chapters: split.chapters, volumes: split.volumes,
    log: { encoding: enc, rule: split.log.rule, removedToc: split.log.removedToc, removedLines, notes: split.log.notes },
  };
}

function summarize(chapters, log, volumes) {
  return {
    count: chapters.length,
    volumes,
    flagged: chapters.filter((c) => (c.flags || []).length).length,
    encoding: log.encoding,
    rule: log.rule,
  };
}

// 解析结果 → chapters.json 的内容（不含 rev），并给出每章文本
function buildChapters(parsed, startId = 1) {
  let next = startId;
  const texts = new Map();
  const list = parsed.chapters.map((part) => {
    const id = chapterId(next++);
    texts.set(id, part.text);
    return chapterRecord(id, part);
  });
  finalizeChapters(list);
  return { data: { nextId: next, chapters: list, log: parsed.log }, texts };
}

// 各章原文写进 dir（这本书的 原著\text，或者重切时先写的新文件夹），同时写 24 个
async function writeTexts(store, dir, texts) {
  const entries = [...texts];
  const conc = 24;
  let i = 0;
  const worker = async () => {
    while (i < entries.length) {
      const [cid, t] = entries[i++];
      if (!/^c\d+$/.test(cid)) throw new Error('章节编号不对');
      await store.writeText(path.join(dir, `${cid}.txt`), t);
    }
  };
  await Promise.all(Array.from({ length: Math.min(conc, entries.length) }, worker));
}

export const DEFAULT_PROJECT_SETTINGS = {
  speechRate: 4, actionSec: 2, actionChars: 12, subtitleSec: 2, // 规格 14 节校准：画面 12 字 ≈ 2 秒
  beatSec: 10, beatWarnSec: 12, beatMaxSec: 15, episodeSec: 120, requirements: '',
};

function titleFromFile(fileName) {
  const base = path.basename(String(fileName || ''), path.extname(String(fileName || '')));
  return base.replace(/^[《「【\s]+|[》」】\s]+$/g, '').trim() || '没起名的小说';
}

// 导入一本小说成一个新项目。返回 { project, chapters: { count, volumes, flagged, encoding, rule } }
export async function importToProject(store, { buf, fileName = '', title } = {}) {
  const parsed = await parseSource(buf, { fileName });
  let pid;
  for (let i = 0; i < 20; i++) {
    pid = projectId();
    if (!(await store.getProject(pid))) break;
  }
  const p = store.paths(pid);
  const ext = path.extname(String(fileName)).toLowerCase() || (parsed.type === 'docx' ? '.docx' : '.txt');
  try {
    const { data, texts } = buildChapters(parsed);
    const t = now();
    const project = {
      id: pid, title: title || titleFromFile(fileName), createdAt: t, updatedAt: t, rev: 0,
      source: {
        fileName: path.basename(String(fileName || '')), encoding: parsed.encoding,
        chars: data.chapters.reduce((n, c) => n + c.chars, 0),
        chapters: data.chapters.length, volumes: parsed.volumes, rule: parsed.log.rule,
      },
      settings: { ...DEFAULT_PROJECT_SETTINGS },
      settingsVersion: 2, // 已是校准后的默认值，读的时候不用再换（store.migrateProject）
      lastExport: null,
    };
    const saved = await store.saveProject(project);
    await store.writeBuffer(p.original(ext), buf);
    await writeTexts(store, p.textDir, texts);
    const ch = await store.saveChapters(pid, data);
    return { project: (await store.getProject(pid)) || saved, chapters: summarize(ch.chapters, ch.log, parsed.volumes) };
  } catch (e) {
    await store.trash(p.root).catch(() => {});
    throw e;
  }
}

async function readOriginal(store, pid) {
  const dir = store.paths(pid).source;
  let names = [];
  try { names = await fs.readdir(dir); } catch { /* 没有 */ }
  const f = names.find((n) => n.startsWith('原文件'));
  if (!f) throw httpError(409, 'noOriginal', '找不到当初导入的原文件，没法重新切。重新导入一次这本小说。');
  return { buf: await fs.readFile(path.join(dir, f)), ext: path.extname(f) };
}

// 只算不存：换一种切法能切出几章
export async function previewSplit(store, pid, { rule = 'auto', pattern, encoding } = {}) {
  const project = await store.getProject(pid);
  if (!project) throw httpError(404, 'notFound', '找不到这个项目，可能已经删掉了。');
  const { buf, ext } = await readOriginal(store, pid);
  const parsed = await parseSource(buf, { fileName: `x${ext}`, rule, pattern, encoding: encoding || project.source?.encoding });
  const { data } = buildChapters(parsed);
  const names = data.chapters.map((c) => (c.vol ? `${c.vol}｜` : '') + c.rawTitle);
  const sample = names.length <= 10 ? names : [...names.slice(0, 5), '…', ...names.slice(-5)];
  return { ...summarize(data.chapters, parsed.log, parsed.volumes), sample, head: parsed.text.replace(/\n+/g, '\n').slice(0, 300) };
}

// 书里有文件正被别的程序开着，挪不动（重切一个字都没动）
export const RESPLIT_BUSY = '这本书里有文件正被别的程序打开（比如 WPS、杀毒软件），这本书没动。关掉它再试一次。';

// 换一种切法真的重切。已有章节卡且没带 force → 409 hasCards
// 不往旧的 原著\text 里覆盖：新原文先写进一个新文件夹；旧的整个挪开（挪不动就 409，什么都不动）以后再换上，章节表跟着存。
// 章节卡、档案等新原文和新章节表都换上了才送回收站（平时卡已经挪进重切备份，这里看不到卡，档案由接口那边送，规格 19.4 第 3 条）
export async function resplit(store, pid, { rule = 'auto', pattern, encoding, force = false } = {}) {
  const project = await store.getProject(pid);
  if (!project) throw httpError(404, 'notFound', '找不到这个项目，可能已经删掉了。');
  const cards = await store.listCardIds(pid);
  if (cards.length && !force) {
    throw httpError(409, 'hasCards', `已经读过 ${cards.length} 章。重新切的话，读过的章节卡和故事档案会放进回收站，要重新读。确定的话再点一次。`);
  }
  const { buf, ext } = await readOriginal(store, pid);
  const parsed = await parseSource(buf, { fileName: `x${ext}`, rule, pattern, encoding: encoding || undefined });
  const old = await store.getChapters(pid);
  const plan = await store.getPlan(pid);
  const startId = (plan.episodes || []).length ? (old.nextId || 1) : 1;
  const { data, texts } = buildChapters(parsed, startId);
  const p = store.paths(pid);
  const fresh = path.join(p.source, `${RESPLIT_FRESH}${randomId(6)}`);
  const aside = path.join(p.source, `${RESPLIT_RETIRED}${randomId(6)}`);   // 旧原文挪开的地方：送不进回收站的，开服务收拾时再送
  const dropFresh = () => fs.rm(fresh, { recursive: true, force: true }).catch(() => {});   // 自己刚写的新原文（还没换上）
  try { await writeTexts(store, fresh, texts); } catch (e) { await dropFresh(); throw e; }
  let moved = false;
  try {
    if (await exists(p.textDir)) { await store.moveDir(p.textDir, aside); moved = true; }
  } catch (e) {
    await dropFresh();
    throw httpError(409, 'resplitBusy', RESPLIT_BUSY);
  }
  try { await store.moveDir(fresh, p.textDir); } catch (e) {
    if (moved) await store.moveDir(aside, p.textDir).catch(() => {});
    await dropFresh();
    throw e;
  }
  if (moved) await store.trash(aside).catch((e) => console.error('[重切] 旧原文没送进回收站，下次开服务再送：', e && (e.code || e.message)));
  const saved = await store.saveChapters(pid, data);
  const proj = await store.getProject(pid);
  proj.source = {
    ...proj.source, encoding: parsed.encoding, chapters: saved.chapters.length, volumes: parsed.volumes,
    chars: saved.chapters.reduce((n, c) => n + c.chars, 0), rule: parsed.log.rule,
  };
  await store.saveProject(proj);
  if (cards.length) {
    await store.clearCards(pid);
    await store.trash(p.bible).catch(() => {});
  }
  return { ...saved, summary: summarize(saved.chapters, saved.log, parsed.volumes) };
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

// ================= 章节编辑 =================

function findChapter(data, cid) {
  const i = data.chapters.findIndex((c) => c.id === cid);
  if (i < 0) throw httpError(404, 'notFound', '找不到这一章，可能刚被合并或重切过。刷新一下。');
  return i;
}

function recountSource(store, pid, data) {
  return (async () => {
    const proj = await store.getProject(pid);
    if (!proj) return;
    const vis = data.chapters.filter((c) => !c.hidden);
    proj.source = { ...proj.source, chapters: vis.length, chars: vis.reduce((n, c) => n + c.chars, 0) };
    await store.saveProject(proj);
  })();
}

const KINDS = ['正文', '序', '楔子', '番外', '后记', '其他'];

// 改标题 / 隐藏恢复 / 改类型
export async function patchChapter(store, pid, cid, { title, hidden, kind } = {}) {
  const data = await store.getChapters(pid);
  const i = findChapter(data, cid);
  const c = data.chapters[i];
  if (title != null) {
    const t = String(title).trim();
    if (!t) throw httpError(400, 'badTitle', '标题不能是空的。');
    if (t.length > 60) throw httpError(400, 'badTitle', '标题太长了，控制在 60 字以内。');
    c.title = t;
  }
  if (hidden != null) c.hidden = !!hidden;
  if (kind != null) {
    if (!KINDS.includes(kind)) throw httpError(400, 'badKind', '章节类型只能是：正文、序、楔子、番外、后记、其他。');
    c.kind = kind;
  }
  finalizeChapters(data.chapters);
  const saved = await store.saveChapters(pid, data, { expectRev: data.rev });
  if (hidden != null) await recountSource(store, pid, saved);
  return { ...saved, chapter: saved.chapters[i] };
}

// 并到上一章
export async function mergePrev(store, pid, cid) {
  const data = await store.getChapters(pid);
  const i = findChapter(data, cid);
  if (i === 0) throw httpError(400, 'noPrev', '这是第一章，前面没有可以并进去的章。');
  const prev = data.chapters[i - 1];
  const cur = data.chapters[i];
  const [a, b] = await Promise.all([store.getChapterText(pid, prev.id), store.getChapterText(pid, cur.id)]);
  const merged = [a, b].filter(Boolean).join('\n');
  prev.chars = countChars(merged);
  prev.hash = hash16(merged);
  data.chapters.splice(i, 1);
  finalizeChapters(data.chapters);
  const saved = await store.saveChapters(pid, data, { expectRev: data.rev });
  // 章节表存上了，才改正文（规格 17.8 第 3 条：存不上时原文一个字不动）
  await store.setChapterText(pid, prev.id, merged);
  await store.trash(store.paths(pid).text(cur.id)).catch(() => {});
  await recountSource(store, pid, saved);
  return { ...saved, chapter: saved.chapters[i - 1] };
}

// 从 offset 处拆开：前一半留在原章，后一半成新的一章
// restoreId / rawTitle：撤销「并到上一章」时把拆出来的那章换回原来的 id 和原标题行（章节卡、大纲按 id 找章，id 变了就对不上）。
// 只认这本书以前发过、现在又没人用的 id。
export async function splitChapter(store, pid, cid, { offset, title, restoreId, rawTitle, kind } = {}) {
  const data = await store.getChapters(pid);
  const i = findChapter(data, cid);
  const cur = data.chapters[i];
  const text = await store.getChapterText(pid, cid);
  const off = Number(offset);
  if (!Number.isInteger(off) || off <= 0 || off >= text.length) {
    throw httpError(400, 'badOffset', '拆开的位置不对。先在正文里点一下要拆开的地方，再点「从光标处拆开」。');
  }
  const a = text.slice(0, off).replace(/\s+$/, '');
  const b = text.slice(off).replace(/^\s+/, '');
  if (!countChars(a) || !countChars(b)) throw httpError(400, 'badOffset', '拆开后有一半是空的。换个位置再拆。');
  const next = data.nextId || data.chapters.length + 1;
  const back = /^c\d+$/.test(String(restoreId || '')) && Number(String(restoreId).slice(1)) < next && !data.chapters.some((c) => c.id === restoreId);
  const newId = back ? String(restoreId) : chapterId(next);
  if (!back) data.nextId = next + 1;
  const t = String(title || '').trim() || `${cur.title || cur.rawTitle}（下）`;
  const raw = back && String(rawTitle || '').trim() ? String(rawTitle).trim() : t;
  const nc = {
    id: newId, order: 0, no: null, vol: cur.vol, title: t, rawTitle: raw, kind: back && typeof kind === 'string' && kind ? kind : cur.kind,
    chars: countChars(b), hash: hash16(b), hidden: cur.hidden, flags: [],
  };
  // 新的那一章先写进一个还没人用的文件（存不上也无害：这个 id 下次用的时候会被盖掉）
  await store.setChapterText(pid, newId, b);
  cur.chars = countChars(a);
  cur.hash = hash16(a);
  data.chapters.splice(i + 1, 0, nc);
  finalizeChapters(data.chapters);
  const saved = await store.saveChapters(pid, data, { expectRev: data.rev });
  // 章节表存上了，才把原章截成前一半（规格 17.8 第 3 条）
  await store.setChapterText(pid, cid, a);
  return { ...saved, chapter: saved.chapters[i + 1] };
}

// ================= 全文搜索 =================

export async function searchProject(store, pid, q, { limit = 50, context = 20 } = {}) {
  const query = String(q || '');
  if (!query.trim()) return { total: 0, hits: [] };
  const data = await store.getChapters(pid);
  const texts = await Promise.all(data.chapters.map((c) => store.getChapterText(pid, c.id)));
  let total = 0;
  const hits = [];
  const lim = Math.max(1, Math.min(500, Number(limit) || 50));
  for (let k = 0; k < data.chapters.length; k++) {
    const c = data.chapters[k];
    const t = texts[k];
    let i = t.indexOf(query);
    while (i >= 0) {
      total++;
      if (hits.length < lim) {
        hits.push({
          chapterId: c.id, no: c.no, title: c.title, offset: i,
          before: t.slice(Math.max(0, i - context), i), match: query, after: t.slice(i + query.length, i + query.length + context),
        });
      }
      i = t.indexOf(query, i + query.length);
    }
  }
  return { total, hits };
}

// 剧本文本格式（前后端共用，纯函数，不碰 DOM，不用 Node 专有接口）
// 规则见 设计/02_技术规格.md 第 3 节。

export const DEFAULT_SETTINGS = Object.freeze({
  speechRate: 4,
  actionSec: 2,
  actionChars: 12, // 规格 14 节校准：12 字 ≈ 2 秒
  subtitleSec: 2,
  beatSec: 10,
  beatWarnSec: 12,
  beatMaxSec: 15,
  episodeSec: 120,
  requirements: "",
});

// 把调用方给的 settings 和默认值合并：缺项、不是正数的数字项都用默认值
export function withDefaults(settings) {
  const out = { ...DEFAULT_SETTINGS };
  if (settings && typeof settings === "object") {
    for (const k of Object.keys(DEFAULT_SETTINGS)) {
      const v = settings[k];
      if (k === "requirements") {
        if (typeof v === "string") out[k] = v;
        continue;
      }
      const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
      if (typeof n === "number" && Number.isFinite(n) && n > 0) out[k] = n;
    }
  }
  return out;
}

// ---------- 小工具 ----------

const FW_DIGITS = "０１２３４５６７８９";
function toHalfDigits(s) {
  return String(s).replace(/[０-９]/g, (c) => String(FW_DIGITS.indexOf(c)));
}

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNIT = { 十: 10, 百: 100, 千: 1000 };

// 「12」「１２」「十二」「一百零五」→ 数字；认不出返回 null
export function parseNum(s) {
  s = toHalfDigits(String(s ?? "").trim());
  if (!s) return null;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  if (!/^[零〇一二两三四五六七八九十百千]+$/.test(s)) return null;
  let total = 0;
  let cur = 0;
  for (const ch of s) {
    if (ch in CN_DIGIT) cur = CN_DIGIT[ch];
    else {
      const u = CN_UNIT[ch];
      total += (cur || 1) * u;
      cur = 0;
    }
  }
  return total + cur;
}

const NUM_SRC = "[0-9０-９零〇一二两三四五六七八九十百千]+";
// 出处标记里的章号：第3章 / 第3、4章 / 第3-4章 / 第3章、第4章
const SRC_TAG_RE = new RegExp(`^第(${NUM_SRC})章?(?:[、，,－–—~～至到和与-]+第?${NUM_SRC}章?)*$`);

// 单行化（集标题、接讲钩、场景字段里不能有换行）
function oneLine(s) {
  return String(s ?? "").replace(/[\r\n]+/g, " ").trim();
}
function field(s) {
  return oneLine(s).replace(/[｜|]/g, "/");
}

// 去掉首尾空行，统一换行符
function trimBlankLines(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b).join("\n");
}

// 比较两条文字是不是「没变」：统一换行、去掉行尾空白和首尾空行
export function sameTextKey(text) {
  return trimBlankLines(String(text ?? "").replace(/\r\n?/g, "\n").replace(/[ \t　]+$/gm, ""));
}

// ---------- 一行一行 ----------

const RESERVED = { 旁白: "vo", 字幕: "subtitle", 音效: "sfx" };
const BAD_NAME_SUFFIX = ["特写", "镜头", "画面", "字幕", "音效", "场景", "人物", "时间", "提示"];
const PUNCT_OR_SPACE = /[\s\p{P}\p{S}]/u;

// 名字合不合法：1–12 个字，没空格标点，不是纯数字，不以那几个词结尾，不是 字幕/音效/旁白
export function isValidName(name) {
  if (typeof name !== "string" || !name) return false;
  const n = Array.from(name).length;
  if (n < 1 || n > 12) return false;
  if (PUNCT_OR_SPACE.test(name)) return false;
  if (/^[0-9０-９]+$/.test(name)) return false;
  if (name in RESERVED) return false;
  for (const suf of BAD_NAME_SUFFIX) if (name.endsWith(suf)) return false;
  return true;
}

// 拆「名字（提示）OS」这类冒号前的部分；认不出返回 null
function parseHead(head) {
  let rest = head.trim();
  let how;
  let voice;
  const takeVoice = () => {
    const m = rest.match(/^(.*?)\s*(OS|VO|ＯＳ|ＶＯ)$/);
    if (m && m[1]) {
      voice = m[2] === "ＯＳ" ? "OS" : m[2] === "ＶＯ" ? "VO" : m[2];
      rest = m[1];
      return true;
    }
    return false;
  };
  const takeHow = () => {
    const m = rest.match(/^(.*?)\s*[（(]([^（）()]*)[）)]$/);
    if (m && m[1]) {
      const inner = m[2].trim();
      const v = inner.toUpperCase().replace("ＯＳ", "OS").replace("ＶＯ", "VO");
      if ((v === "OS" || v === "VO") && !voice) voice = v;
      else if (how === undefined) how = inner;
      else return false;
      rest = m[1];
      return true;
    }
    return false;
  };
  // 允许「名字OS（提示）」「名字（提示）OS」「名字（OS）」
  takeVoice();
  takeHow();
  if (!voice) takeVoice();
  if (how === undefined) takeHow();
  rest = rest.trim();
  return { name: rest, how, voice };
}

export function parseLine(raw) {
  const line = String(raw ?? "").replace(/\r$/, "");
  const t = line.trim();
  if (!t) return null;
  // 备注
  const note = t.match(/^(?:\/\/|／／)\s*(.*)$/);
  if (note) return { type: "note", text: note[1], raw: line };
  // 画面
  const act = t.match(/^[△▲]\s*(.*)$/);
  if (act) return { type: "action", text: act[1], raw: line };
  const asAction = () => ({ type: "action", text: t, raw: line });
  const ci = t.search(/[：:]/);
  if (ci <= 0) return asAction();
  const colon = t[ci];
  const before = t[ci - 1];
  const after = t[ci + 1] ?? "";
  // 时间「12:30」「3：15」、网址「https://」
  if (/[0-9０-９]/.test(before) && /[0-9０-９]/.test(after)) return asAction();
  if (colon === ":" && after === "/" && t[ci + 2] === "/") return asAction();
  const head = t.slice(0, ci);
  const body = t.slice(ci + 1).trim();
  const ph = parseHead(head);
  if (!ph.name) return asAction();
  if (ph.name in RESERVED) {
    const r = { type: RESERVED[ph.name], text: body, raw: line };
    if (ph.how !== undefined) r.how = ph.how;
    return r;
  }
  if (!isValidName(ph.name)) return asAction();
  const r = { type: "dialog", who: ph.name, text: body, raw: line };
  if (ph.how !== undefined) r.how = ph.how;
  if (ph.voice) r.voice = ph.voice;
  return r;
}

// 一条里的每一行 → [{ type, who?, how?, voice?, text, raw }]（空行跳过）
export function parseLines(text) {
  const out = [];
  for (const raw of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const p = parseLine(raw);
    if (p) out.push(p);
  }
  return out;
}

// 去掉所有空白和中英文标点（含符号）后按码点数
export function countChars(str) {
  let n = 0;
  for (const ch of String(str ?? "")) if (!PUNCT_OR_SPACE.test(ch)) n++;
  return n;
}

// 一行大约几秒（未取整）
export function lineSec(line, settings) {
  const s = withDefaults(settings);
  switch (line.type) {
    case "dialog":
    case "vo":
      return countChars(line.text) / s.speechRate;
    case "action": {
      const c = countChars(line.text);
      return s.actionSec * Math.max(1, Math.ceil(c / s.actionChars));
    }
    case "subtitle":
      return s.subtitleSec;
    default:
      return 0; // 音效、备注
  }
}

// 一条里有没有字（备注不算）。空的一条算 0 秒（规格 16.2 第 8 条）
export function isEmptyBeatText(text) {
  return !parseLines(text).some((l) => l.type !== "note" && String(l.text ?? "").trim() !== "");
}

export function estimateBeatSec(text, settings) {
  const s = withDefaults(settings);
  const lines = parseLines(text);
  if (!lines.some((l) => l.type !== "note" && String(l.text ?? "").trim() !== "")) return 0;
  let total = 0;
  for (const ln of lines) total += lineSec(ln, s);
  return Math.max(3, Math.round(total));
}

export function beatSec(beat, settings) {
  if (isEmptyBeatText(beat?.text ?? "")) return 0;
  const v = beat?.sec;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  return estimateBeatSec(beat?.text ?? "", settings);
}

export function allBeats(script) {
  const out = [];
  for (const sc of script?.scenes ?? []) for (const b of sc?.beats ?? []) out.push(b);
  return out;
}

export function episodeStats(script, settings) {
  const s = withDefaults(settings);
  const scenes = script?.scenes ?? [];
  let beats = 0;
  let sec = 0;
  let chars = 0;
  let dialogChars = 0;
  let newBeats = 0;
  for (const sc of scenes) {
    for (const b of sc?.beats ?? []) {
      beats++;
      sec += beatSec(b, s);
      if (b.fidelity === "new") newBeats++;
      for (const ln of parseLines(b.text)) {
        if (ln.type === "note") continue;
        const c = countChars(ln.text);
        chars += c;
        if (ln.type === "dialog") dialogChars += c;
      }
    }
  }
  return { scenes: scenes.length, beats, sec, chars, dialogChars, newBeats };
}

export function speakersOf(script) {
  const seen = new Set();
  const out = [];
  for (const b of allBeats(script)) {
    for (const ln of parseLines(b.text)) {
      if (ln.type === "dialog" && !seen.has(ln.who)) {
        seen.add(ln.who);
        out.push(ln.who);
      }
    }
  }
  return out;
}

// ---------- 整集纯文本 ----------

const EP_TITLE_RE = new RegExp(`^第\\s*(${NUM_SRC}|[?？])?\\s*集\\s*(?:[｜|：:\\s]\\s*(.*))?$`);
// 编剧写的稿（不给 loose）只认这一种结尾行（和第二轮修补之前一样，规格 19.3 第 1 条）
const EP_END_RE = new RegExp(`^[（(]\\s*第\\s*(?:${NUM_SRC}|[?？])?\\s*集\\s*完\\s*[）)]$`);
// AI 的稿（loose）多认的结尾行（规格 18.5 第 3 条 + 19.3 第 1 条）：（第N集完）（本集完）【第N集完】第N集完（第N集·完）（完）全剧终、
// 「—— 第N集完 ——」「本集完」（两头的横线和空格先去掉）
const EP_END_RES = [
  new RegExp(`^[（(【\\[［]\\s*第\\s*(?:${NUM_SRC}|[?？])?\\s*集\\s*[·・.．]?\\s*完\\s*[）)】\\]］]$`),
  new RegExp(`^第\\s*(?:${NUM_SRC})\\s*集\\s*[·・.．]?\\s*完$`),
  /^[（(【\[［]\s*(?:本集完|完|全剧终)\s*[）)】\]］]$/,
  /^(?:全剧终|本集完)$/,
];
// 结尾行里点明了「第N集」的（只有这几种在 AI 稿里不管在哪一行都算结尾，后面的字切掉）
const EP_END_STRONG_RE = new RegExp(`第\\s*(?:${NUM_SRC}|[?？])?\\s*集`);
const HEAD_RE = /^(接|讲|钩)\s*[：:]\s*(.*)$/;
const BEAT_RE = new RegExp(`^[【\\[［]\\s*(${NUM_SRC})\\s*[】\\]］]\\s*(.*)$`);
// 单独一行的「1.」「1、」（后面只许跟出处标记）；只在 loose、并且全文一个【n】都没有时才算条号
const BEAT_BARE_RE = /^([0-9０-９]{1,3})\s*[.．、]\s*\**\s*((?:[〔\[［][^\n]*)?)$/;
const SCENE_RE = new RegExp(`^场\\s*(${NUM_SRC})?\\s*(?:[｜|](.*))?$`);
// 走样的场景行（只在 loose 时认）：「场N：」「场景N｜」「场景N：」；「第N场」后面一定要带竖线或冒号
const SCENE_LOOSE_RE = new RegExp(`^(?:场景?\\s*(${NUM_SRC})\\s*(?:[｜|：:](.*))?|第\\s*(${NUM_SRC})\\s*场\\s*[｜|：:](.*))$`);
// 规格 20.3 第 4 条：「第N场」后面是空格再跟「内、外、内景、外景」的也算（「第3场 内 茶馆 日」，空格隔开的几项当成竖线）
const SCENE_SPACED_RE = new RegExp(`^第\\s*(${NUM_SRC})\\s*场[ \\t　]+((?:内|外)景?(?:[ \\t　]+.*)?)$`);

// AI 偶尔给结构行加 markdown：前面的 #、外面包着的 **（规格 18.5 第 3 条）
function unwrapMd(t) {
  let s = String(t ?? "").trim().replace(/^#{1,6}\s*/, "");
  const m = s.match(/^(\*\*|__)\s*(.*?)\s*\1$/);
  if (m) s = m[2];
  return s.trim();
}
// 结尾行去掉两头的横线和空格（「—— 第1集完 ——」）；
// 整行被一对 * / _ 包着的（斜体「*（第1集完）*」「_（完）_」「***（第1集完）***」）也去掉这一对（第四轮复核后补：
// 不然斜体的结尾行认不出来，整集被当成没写完重写）
const END_TRIM_RE = /^[-—–－─━=~～·\s]+|[-—–－─━=~～·\s]+$/g;
function endKey(line) {
  let s = unwrapMd(line).replace(END_TRIM_RE, "");
  const m = s.match(/^(\*{1,3}|_{1,3})\s*(.*?)\s*\1$/);
  if (m) s = m[2].replace(END_TRIM_RE, "");
  return s;
}

// 这一行是不是结尾行（AI 稿的认法，loose；编剧的稿在 parseEpisodeText 里只认「（第N集完）」）
export function isEndLine(line) {
  const t = endKey(line);
  return !!t && EP_END_RES.some((re) => re.test(t));
}

// AI 稿里结尾行在第几行（-1 = 没有）。点明了「第N集」的结尾行在哪一行都算；
// 「（完）」「全剧终」「本集完」这类只认全文最后两行不空的行（规格 19.3 第 1 条：不删正文中间的行）
export function findEndLine(lines) {
  const L = Array.from(lines ?? [], (l) => String(l ?? ""));
  const strong = L.findIndex((l) => isEndLine(l) && EP_END_STRONG_RE.test(l));
  // 规格 20.3 第 4 条：数最后两行时，跳过只有 ``` 的行和全是横线的行
  const filler = (l) => /^```[\w-]*$/.test(l.trim()) || /^[-—–－─━\s]+$/.test(l);
  const tail = [];
  for (let i = L.length - 1; i >= 0 && tail.length < 2; i--) if (L[i].trim() && !filler(L[i])) tail.unshift(i);
  const weak = tail.find((i) => isEndLine(L[i]));
  if (strong >= 0 && (weak === undefined || strong < weak)) return strong;
  return weak === undefined ? -1 : weak;
}

// 条号行 → { no, rest, bare }（rest = 条号后面的字；bare = 单独一行的「n.」「n、」）；不是条号行返回 null。
// AI 稿的认法（loose）：开头的列表记号、#、*、空格先去掉；条号和出处标记外面包着的 * 去掉
export function beatHeaderOf(line) {
  const t0 = String(line ?? "").trim().replace(/^[-•]\s+/, "");
  const lead = t0.match(/^[#*\s]+/);
  let t = lead ? t0.slice(lead[0].length) : t0;
  if (lead && lead[0].includes("*")) t = t.replace(/\s*\*+$/, "");
  const m = t.match(BEAT_RE);
  // 规格 20.3 第 4 条：条号后面、出处标记前面的空格和 * 一起去掉（「**【3】** **〔第2章〕**」「**【3】** *〔第2章〕*」）
  if (m) return { no: parseNum(m[1]), rest: m[2].replace(/^[\s　*]+(?=[〔\[［（(]|$)/, "") };
  const b = t.match(BEAT_BARE_RE);
  if (b) return { no: parseNum(b[1]), rest: b[2], bare: true };
  return null;
}

// AI 稿（loose）正文行：去掉行首的列表记号「- 」「* 」「• 」，人名外面包着的 **（「**林见夏**：」「**林见夏：**」）
// 规格 20.3 第 4 条：整行被一对 *…* / **…** 包着的（斜体画面「*雨声渐大*」、「**闪回**」）去掉这一对星号；
//   说话人「**林见夏**（低声）：」「*林见夏*：」「**林见夏**OS：」「**林见夏（低声）**：」都整理成「林见夏（低声）：」这种样子
function looseBodyLine(raw) {
  let s = String(raw ?? "");
  s = s.replace(/^(\s*)(?:[-•]|\*(?!\*))\s+(?=\S)/, "$1");
  // （单独一行的「**〔第1章〕**」是条号后面的残渣，不在这里去星号，照 19.3 第 2 条算 tagFmt）
  s = s.replace(/^(\s*)(\*\*|\*)([^\s*〔\[［](?:[^*\n]*[^\s*])?)\2\s*$/, "$1$3");
  s = s.replace(/^(\s*)\*{1,2}([^*\n：:]{1,12}?)\*{1,2}\s*((?:[（(][^（）()\n]{0,12}[）)])?\s*(?:OS|VO|ＯＳ|ＶＯ)?\s*(?:[（(][^（）()\n]{0,12}[）)])?)\s*([：:])/, "$1$2$3$4");
  s = s.replace(/^(\s*)\*{1,2}([^*\n：:]{1,12}?)\s*([：:])\s*\*{1,2}/, "$1$2$3");
  return s;
}
const TIME_WORDS = new Set([
  "日", "夜", "晨", "昏", "早", "晚", "午", "白天", "夜晚", "夜里", "深夜", "凌晨", "清晨", "早晨", "早上",
  "上午", "中午", "下午", "傍晚", "黄昏", "晚上", "午后", "日落", "日出", "黎明", "半夜", "子夜",
]);

function normIo(s) {
  const v = String(s ?? "").trim().replace(/景$/, "");
  if (v === "内" || v === "外" || v === "内外") return v;
  if (v === "室内") return "内";
  if (v === "室外") return "外";
  if (/^(内[\/／、]外|外[\/／、]内|外内)$/.test(v)) return "内外";
  return null;
}

// 场景行 → { io, place, time, tag }；不是场景行返回 null。
// 不给 loose 时和第二轮修补之前一样；loose（AI 稿）时多认 # / ** 包着的、「场N：」「场景N｜」「第N场｜」（规格 19.3 第 1 条）
export function parseSceneLine(line, { loose = false } = {}) {
  const t = loose ? unwrapMd(line) : String(line ?? "").trim();
  let m = t.match(SCENE_RE);
  if (loose && !(m && (m[1] !== undefined || m[2] !== undefined))) {
    const l = t.match(SCENE_LOOSE_RE);
    m = l ? [l[0], l[1] ?? l[3], l[1] !== undefined ? l[2] : l[4]] : null;
    if (!m) {
      const sp = t.match(SCENE_SPACED_RE);
      if (sp) m = [sp[0], sp[1], sp[2].trim().split(/[ \t　]+/).join("｜")];
    }
  }
  if (m && (m[1] !== undefined || m[2] !== undefined)) {
    const parts = m[2] === undefined ? [] : m[2].split(/[｜|]/).map((x) => x.trim());
    let io = "";
    let i = 0;
    if (parts.length) {
      const v = normIo(parts[0]);
      if (v !== null) { io = v; i = 1; }
      else if (parts[0] === "") i = 1;
      // 第一项不像内外：当作漏写了内外，往后挪
    }
    return {
      io,
      place: parts[i] ?? "",
      time: parts[i + 1] ?? "",
      tag: parts.slice(i + 2).join("｜"),
      no: m[1] !== undefined ? parseNum(m[1]) : null,
    };
  }
  // 通行写法「2-1 夜 内 修理铺」
  const c = toHalfDigits(t).match(/^(\d+)\s*[-－—–]\s*(\d+)\s+(.+)$/);
  if (c) {
    const toks = c[3].split(/\s+/).filter(Boolean);
    let io = "";
    let time = "";
    const rest = [];
    for (const tok of toks) {
      const v = normIo(tok);
      if (v !== null && !io) io = v;
      else if (TIME_WORDS.has(tok) && !time) time = tok;
      else rest.push(tok);
    }
    if ((io || time) && rest.length <= 3 && toks.length <= 5) {
      return { io, place: rest.join(" "), time, tag: "", no: null };
    }
  }
  return null;
}

function resolveSrc(k, noToChapterId) {
  if (noToChapterId == null) return "c" + String(k).padStart(4, "0");
  let v = null;
  if (typeof noToChapterId === "function") v = noToChapterId(k);
  else if (noToChapterId instanceof Map) v = noToChapterId.get(k) ?? noToChapterId.get(String(k));
  else if (typeof noToChapterId === "object") v = noToChapterId[k];
  return v == null || v === "" ? null : v;
}

function chapterNo(id, chapterIdToNo) {
  if (!id) return null;
  if (chapterIdToNo == null) {
    const m = String(id).match(/^c0*(\d+)$/);
    return m ? parseInt(m[1], 10) : null;
  }
  let v = null;
  if (typeof chapterIdToNo === "function") v = chapterIdToNo(id);
  else if (chapterIdToNo instanceof Map) v = chapterIdToNo.get(id);
  else if (typeof chapterIdToNo === "object") v = chapterIdToNo[id];
  return v == null || v === "" ? null : v;
}

// 条头「【n】」后面的标记
function parseBeatTags(rest, lineNo, problems, noToChapterId, loose = false) {
  const info = { sec: null, src: null, fidelity: null, extra: "" };
  let s = rest;
  for (;;) {
    s = s.replace(/^[\s　]+/, "");
    // AI 稿：标记外面包着的 *（「**〔第2章〕**」）去掉，后面不是标记的 * 留着（规格 19.3 第 2 条按残渣算）
    // 规格 20.3 第 4 条：出处标记两头的空格和 * 一起去掉（「** **〔第2章〕」「〔第2章〕* *〔约8秒〕」）
    if (loose) s = s.replace(/^[\s　*]+(?=[〔\[［（(]|$)/, "");
    if (!s) break;
    const m = s.match(/^([〔\[［（(])\s*([^〔〕\[\]［］（）()【】]*?)\s*([〕\]］）)])/);
    if (!m) break;
    const c = m[2].replace(/\s+/g, "");
    const soft = m[1] === "（" || m[1] === "(";
    let k;
    let sec;
    if ((k = c.match(SRC_TAG_RE)) && c.endsWith("章")) {
      // 〔第3章〕〔第3、4章〕〔第3-4章〕〔第3章、第4章〕：取第一章
      const no = parseNum(k[1]);
      info.srcNo = no;
      info.src = resolveSrc(no, noToChapterId);
      if (!info.fidelity) info.fidelity = "orig";
      if (info.src == null) problems.push({ line: lineNo, msg: `找不到第 ${no} 章，这一条先不记出处` });
    } else if (c === "新编" || c === "AI新编") {
      info.fidelity = "new";
    } else if ((sec = c.match(/^约?([0-9０-９]+(?:\.[0-9]+)?)秒$/))) {
      info.sec = Math.round(Number(toHalfDigits(sec[1])));
    } else {
      if (soft) break; // （低声）这类圆括号可能是正文，留着
      // 认不出的〔…〕标记丢掉，不并进正文（只记一条，不算硬伤）
      problems.push({ line: lineNo, msg: `条号后面的「${m[0]}」没认出来，丢掉了`, code: "tag" });
    }
    s = s.slice(m[0].length);
  }
  info.extra = s.trim();
  return info;
}

function looksStructural(t, started) {
  if (/^[【［][^】］]*[】］]/.test(t)) return "这一行像条号，但没认出来，当成画面了";
  if (started && EP_TITLE_RE.test(t) && /^第\s*\S{0,6}\s*集/.test(t)) return "这一行像集标题，放在了正文中间，当成画面了";
  return null;
}

// 不给 loose（编剧的纯文本、别的调用）：和第二轮修补之前一模一样；loose: true 只给服务端校验 AI 的输出（规格 19.3 第 1 条）
export function parseEpisodeText(text, { noToChapterId, loose = false } = {}) {
  const lines = String(text ?? "").replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  const out = { scenes: [], problems: [] };
  const problems = out.problems;
  // 条号行：严格只认【n】[n]［n］；loose 再认 #、*、列表记号包着的，以及单独一行的「n.」「n、」（全文一个【n】都没有时）
  const useBare = loose && !lines.some((l) => { const b = beatHeaderOf(l); return b && !b.bare; });
  const headerOf = (l) => {
    if (!loose) {
      const m = String(l ?? "").trim().match(BEAT_RE);
      return m ? { no: parseNum(m[1]), rest: m[2] } : null;
    }
    const b = beatHeaderOf(l);
    return b && (!b.bare || useBare) ? b : null;
  };
  const hasBeatHeaders = lines.some((l) => headerOf(l) !== null);
  // 结尾行：严格只认「（第N集完）」（哪一行都算）；loose 只认全文最后那一两行
  const endAt = loose ? findEndLine(lines) : -1;
  const isEnd = (t, i) => (loose ? i === endAt : EP_END_RE.test(t));

  let started = false;
  let scene = null;
  let beat = null;
  let implicitScene = null;

  const finishBeat = () => {
    if (beat) {
      beat.text = trimBlankLines(beat.lines.join("\n"));
      delete beat.lines;
      beat = null;
    }
  };
  const ensureScene = (lineNo) => {
    if (!scene) {
      scene = { io: "", place: "", time: "", tag: "", beats: [] };
      implicitScene = { scene, lineNo };
      out.scenes.push(scene);
    }
  };
  const newBeat = (info) => {
    finishBeat();
    beat = { text: "", sec: info?.sec ?? null, src: info?.src ?? null, fidelity: info?.fidelity ?? null, lines: [] };
    if (info && info.srcNo != null) beat.srcNo = info.srcNo;
    scene.beats.push(beat);
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = loose ? looseBodyLine(lines[i]) : lines[i];
    const t = raw.trim();
    const lineNo = i + 1;

    if (!started) {
      if (!t) continue;
      const em = (loose ? unwrapMd(t) : t).match(EP_TITLE_RE);
      if (em && out.title === undefined) {
        out.title = (em[2] ?? "").trim();
        if (em[1] && !/[?？]/.test(em[1])) out.no = parseNum(em[1]);
        continue;
      }
      const hm = t.match(HEAD_RE);
      if (hm) {
        const key = { 接: "pickup", 讲: "core", 钩: "hook" }[hm[1]];
        if (out[key] === undefined) {
          out[key] = hm[2].trim();
          continue;
        }
      }
    }
    if (isEnd(t, i)) continue;

    const sc = parseSceneLine(t, { loose });
    if (sc) {
      finishBeat();
      scene = { io: sc.io, place: sc.place, time: sc.time, tag: sc.tag, beats: [] };
      out.scenes.push(scene);
      started = true;
      continue;
    }

    if (hasBeatHeaders) {
      const bm = headerOf(loose ? lines[i] : t);
      if (bm) {
        ensureScene(lineNo);
        const info = parseBeatTags(bm.rest, lineNo, problems, noToChapterId, loose);
        newBeat(info);
        if (info.extra) beat.lines.push(info.extra);
        started = true;
        continue;
      }
      if (!beat && !t) continue;
      if (t) {
        const why = looksStructural(t, started);
        if (why) problems.push({ line: lineNo, msg: why });
      }
      if (!beat) {
        ensureScene(lineNo);
        newBeat(null);
        problems.push({ line: lineNo, msg: "这几行前面没有条号，单独算成了一条" });
      }
      beat.lines.push(raw);
      started = true;
    } else {
      // 没有条号：空行隔开的每一段算一条
      if (!t) {
        finishBeat();
        continue;
      }
      const why = looksStructural(t, started);
      if (why) problems.push({ line: lineNo, msg: why });
      ensureScene(lineNo);
      if (!beat) newBeat(null);
      beat.lines.push(raw);
      started = true;
    }
  }
  finishBeat();

  if (implicitScene && out.scenes.length > 1) {
    problems.push({ line: implicitScene.lineNo, msg: "第一个场景行前面还有内容，单独放进了一个没写地点的场" });
  }
  return out;
}

export function serializeEpisode(script, opts = {}) {
  const {
    chapterIdToNo,
    withSec = false,
    withSrc = true,
    withHeader = true,
    withNotes = true,
    no,
    settings,
  } = opts || {};
  const s = script || {};
  const lines = [];
  let epNo = no ?? s.no ?? null;
  if (epNo == null && typeof s.episodeId === "string") {
    const m = s.episodeId.match(/(\d+)$/);
    if (m) epNo = parseInt(m[1], 10);
  }
  const epLabel = epNo == null ? "?" : String(epNo);

  if (withHeader) {
    const title = oneLine(s.title);
    lines.push(title ? `第${epLabel}集｜${title}` : `第${epLabel}集`);
    lines.push(`接：${oneLine(s.pickup)}`);
    lines.push(`讲：${oneLine(s.core)}`);
    lines.push(`钩：${oneLine(s.hook)}`);
  }
  let n = 0;
  (s.scenes ?? []).forEach((sc, i) => {
    if (lines.length) lines.push("");
    let head = `场${i + 1}｜${normIo(sc.io) ?? ""}｜${field(sc.place)}｜${field(sc.time)}`;
    const tag = field(sc.tag);
    if (tag) head += `｜${tag}`;
    lines.push(head);
    for (const b of sc.beats ?? []) {
      n++;
      let h = `【${n}】`;
      if (withSrc) {
        const k = chapterNo(b.src, chapterIdToNo);
        if (k != null) h += `〔第${k}章〕`;
        if (b.fidelity === "new") h += "〔新编〕";
      }
      if (withSec !== "none") {
        const manual = typeof b.sec === "number" && Number.isFinite(b.sec);
        if (manual) h += `〔约${Math.round(b.sec)}秒〕`;
        else if (withSec === true) h += `〔约${estimateBeatSec(b.text, settings)}秒〕`;
      }
      lines.push(h);
      let body = trimBlankLines(b.text);
      if (!withNotes) {
        body = body
          .split("\n")
          .filter((l) => !/^\s*(?:\/\/|／／)/.test(l))
          .join("\n");
        body = trimBlankLines(body);
      }
      if (body) lines.push(body);
    }
  });
  if (withHeader) {
    lines.push("");
    lines.push(`（第${epLabel}集完）`);
  }
  return lines.join("\n") + "\n";
}

// ---------- 纯文本切回分条 ----------

function defaultNewId(prefix) {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 8; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return `${prefix}_${s}`;
}

// 最长公共子序列：返回 [[i, j], …]（a[i] 和 b[j] 对上）
export function lcsPairs(a, b, eq = (x, y) => x === y) {
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const L = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i * w + j] = eq(a[i], b[j]) ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    }
  }
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i], b[j])) { pairs.push([i, j]); i++; j++; }
    else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) i++;
    else j++;
  }
  return pairs;
}

export function mergeParsedIntoScript(oldScript, parsed, { newId } = {}) {
  const mkId = typeof newId === "function" ? newId : defaultNewId;
  const old = oldScript || { scenes: [], suggestions: [], notes: [] };
  const oldBeats = allBeats(old);
  const newScenes = parsed?.scenes ?? [];
  const pBeats = [];
  for (const sc of newScenes) for (const b of sc.beats ?? []) pBeats.push(b);

  const oldKeys = oldBeats.map((b) => sameTextKey(b.text));
  const newKeys = pBeats.map((b) => sameTextKey(b.text));
  const pairs = lcsPairs(oldKeys, newKeys);

  // match[j] = { old, same }
  const match = new Array(pBeats.length).fill(null);
  const usedOld = new Array(oldBeats.length).fill(false);
  for (const [i, j] of pairs) { match[j] = { old: oldBeats[i], same: true }; usedOld[i] = true; }
  // 还没对上的新条里，字和某条还没对上的老条一模一样的：就是那一条换了位置（剪下来粘到别处、两条对调）。
  // 先把它们认回来，再做下面的「按位置对」—— 不然挪过的条会被当成「旁边那条改了字」，
  // 编号、锁定、身上的建议和批注就都跟错了条。
  const spare = new Map(); // 字 → 还没对上的老条的下标（照原来的先后）
  oldKeys.forEach((k, i) => {
    if (usedOld[i] || !k) return;
    if (!spare.has(k)) spare.set(k, []);
    spare.get(k).push(i);
  });
  newKeys.forEach((k, j) => {
    if (match[j] || !k) return;
    const list = spare.get(k);
    if (!list || !list.length) return;
    const i = list.shift();
    match[j] = { old: oldBeats[i], same: true };
    usedOld[i] = true;
  });
  // 两个按顺序对上的条之间：剩下的旧条和新条一样多，就按位置一一对上（当作改了字）
  const anchors = [[-1, -1], ...pairs, [oldBeats.length, pBeats.length]];
  for (let k = 0; k + 1 < anchors.length; k++) {
    const [i0, j0] = anchors[k];
    const [i1, j1] = anchors[k + 1];
    const os = [];
    for (let i = i0 + 1; i < i1; i++) if (!usedOld[i]) os.push(i);
    const ns = [];
    for (let j = j0 + 1; j < j1; j++) if (!match[j]) ns.push(j);
    if (os.length && os.length === ns.length) {
      ns.forEach((j, d) => { match[j] = { old: oldBeats[os[d]], same: false }; usedOld[os[d]] = true; });
    }
  }

  let bi = 0;
  const oldScenes = old.scenes ?? [];
  const scenes = newScenes.map((ps, si) => {
    const os = oldScenes[si];
    const sc = { ...(os ? stripBeats(os) : {}) };
    sc.id = os?.id ?? mkId("s");
    sc.io = ps.io ?? "";
    sc.place = ps.place ?? "";
    sc.time = ps.time ?? "";
    sc.tag = ps.tag ?? "";
    sc.beats = (ps.beats ?? []).map((pb) => {
      const mt = match[bi++];
      if (mt) {
        const ob = mt.old;
        const nb = { ...ob };
        if (!mt.same) {
          nb.text = pb.text;
          nb.origin = "user";
        }
        if (pb.src != null) nb.src = pb.src;
        if (pb.fidelity != null) nb.fidelity = pb.fidelity;
        if (pb.sec != null) nb.sec = pb.sec;
        return nb;
      }
      return {
        id: mkId("b"),
        text: pb.text ?? "",
        sec: pb.sec ?? null,
        src: pb.src ?? null,
        fidelity: pb.fidelity ?? null,
        origin: "user",
        locked: false,
      };
    });
    return sc;
  });

  const ids = new Set();
  for (const sc of scenes) for (const b of sc.beats) ids.add(b.id);
  const next = { ...old, scenes };
  for (const k of ["title", "pickup", "core", "hook"]) {
    if (parsed && typeof parsed[k] === "string") next[k] = parsed[k];
  }
  if (Array.isArray(old.suggestions)) next.suggestions = old.suggestions.filter((g) => g && ids.has(g.beatId));
  if (Array.isArray(old.notes)) next.notes = old.notes.filter((n) => n && (n.beatId == null || n.beatId === "" || ids.has(n.beatId)));
  return next;
}

function stripBeats(sc) {
  const { beats, ...rest } = sc;
  return rest;
}

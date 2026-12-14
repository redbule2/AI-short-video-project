// 规则检查（纯函数）。表见 设计/02_技术规格.md 第 4 节。
import { parseLines, countChars, beatSec, episodeStats, withDefaults } from "./scriptfmt.js";

const INNER_WORDS = ["心想", "心里", "心中", "内心", "觉得", "想起", "回忆起", "意识到", "暗想", "感到一阵", "不禁想"];
const HOOK_END = /[？?！!…⋯—]$/;
const TRAILING_CLOSE = /[」』"”'’）)》〉\]】\s　]+$/;
const BEAT_LONG_MAX_ROWS = 6;
// 群戏里常见的「不是具体人物」的说话人，不拿去和档案比（规格 18.5 第 5 条：客人、店员、警察这类泛称也不报）
const GENERIC_SPEAKER = new RegExp(
  "^(?:(?:众人|众|大家|所有人|群众|人群|齐声|合)|(?:路人|群演).?|(?:" +
    "客人|顾客|食客|店员|伙计|老板|老板娘|店主|服务员|司机|男人|女人|老人|小孩|孩子|众人|警察|医生|护士|保安|邻居|村民|工人|" +
    "记者|男子|女子|年轻人|中年人|老太太|老头|小伙子|姑娘|小姑娘|老爷子|黑衣人|" +
    "锁匠|木匠|船夫|渔民|小贩|摊主|门卫|保姆|厨师|收银员|售货员|快递员|外卖员|前台|领班|乘客|乘务员|列车员" +
    ")(?:[甲乙丙丁戊己庚辛一二三四五六七八九A-Za-zＡ-Ｚ]|[0-9０-９]{1,2})?)$"
);
// 泛称表：抄自 server/ai/readlib.mjs 的 GENERIC（服务端的禁用名单用它）。两边要一样，改一边就照抄到另一边。
// 「提到了后面才出场的人」只用这一张（规格 19.3 第 4 条）
const GENERIC = new Set([
  // 代词、泛指
  '他', '她', '它', '我', '你', '您', '他们', '她们', '我们', '你们', '大家', '众人', '那人', '这人', '某人', '有人', '对方', '陌生人', '来人', '旁人', '路人',
  '男人', '女人', '年轻人', '老人', '孩子', '小孩', '男孩', '女孩', '少年', '少女', '姑娘', '小伙子', '小伙', '汉子', '妇人', '老者', '老汉', '老妇', '老头', '老头子', '老太太', '老太婆', '老奶奶', '老爷爷', '客人', '顾客',
  // 亲属称呼
  '妈', '爸', '妈妈', '爸爸', '母亲', '父亲', '娘', '爹', '老娘', '老爹', '哥', '姐', '哥哥', '姐姐', '弟弟', '妹妹', '大哥', '二哥', '三哥', '大姐', '二姐', '小妹', '小弟',
  '爷爷', '奶奶', '外公', '外婆', '姥姥', '姥爷', '叔叔', '阿姨', '舅舅', '舅妈', '姑姑', '姑妈', '姨妈', '婶婶', '大婶', '大叔', '伯伯', '大伯', '老伯', '大爷', '大娘', '婆婆', '公公', '嫂子', '大嫂', '姐夫', '妹夫',
  '儿子', '女儿', '丈夫', '妻子', '老婆', '老公', '媳妇', '相公', '娘子', '夫君', '阿婆', '阿公', '阿伯', '阿叔', '阿姐', '阿哥', '阿妹', '阿嬷',
  // 职业、身份的称呼
  '师父', '师傅', '师兄', '师姐', '师弟', '师妹', '师娘', '老师', '同学', '班长', '校长', '先生', '小姐', '太太', '夫人', '少爷', '老爷', '公子', '少奶奶', '管家', '丫鬟', '小二', '伙计', '掌柜', '老板', '老板娘', '店主', '店员', '服务员', '厨师', '大厨',
  '船长', '大副', '船员', '水手', '渔民', '站长', '队长', '组长', '村长', '镇长', '乡长', '县长', '市长', '局长', '所长', '厂长', '主任', '经理', '老总', '书记', '秘书', '司机', '保安', '门卫', '邮差', '快递员',
  '医生', '大夫', '郎中', '护士', '警察', '警官', '民警', '法官', '律师', '记者', '会计', '老乡',
  '大人', '将军', '皇上', '陛下', '王爷', '公主', '皇后', '太后', '县令', '知府', '捕头', '和尚', '道士', '尼姑', '师太', '方丈', '长老', '掌门',
]);
// 「心里 / 心中」前面是这些字时是画面，不是心理活动（规格 19.3 第 11 条：手心里、湖心中）
const HEART_PLACE = new Set(Array.from("手掌脚圆中核轴江湖河街市城圈靶球眉"));

// 画面里的心理词：返回第一个算数的词，没有返回 null（服务端 writelib 也用它）
export function innerWordOf(text) {
  const t = String(text ?? "");
  for (const w of INNER_WORDS) {
    let i = t.indexOf(w);
    while (i >= 0) {
      if (!((w === "心里" || w === "心中") && i > 0 && HEART_PLACE.has(t[i - 1]))) return { word: w, at: i };
      i = t.indexOf(w, i + 1);
    }
  }
  return null;
}

// 秒 → 「2 分 04 秒」「2 分钟」「45 秒」
export function fmtDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r === 0 ? `${m} 分钟` : `${m} 分 ${String(r).padStart(2, "0")} 秒`;
}

function snippet(str, max = 14) {
  const a = Array.from(String(str ?? "").trim());
  return a.length > max ? a.slice(0, max).join("") + "…" : a.join("");
}

// 找出含心理词的那一小句
function innerClause(text, word, at = -1) {
  const parts = String(text).split(/[，。；！？!?,;：:、\s]+/).filter(Boolean);
  // 落在算数的那一处所在的小句（「手心里…，心里…」取后一句）
  let hit = null;
  if (at >= 0) {
    let pos = 0;
    for (const m of String(text).matchAll(/[^，。；！？!?,;：:、\s]+/g)) { pos = m.index; if (at >= pos && at < pos + m[0].length) { hit = m[0]; break; } }
  }
  hit = hit ?? parts.find((p) => p.includes(word)) ?? word;
  if (Array.from(hit).length <= 18) return hit;
  const i = hit.indexOf(word);
  const start = Math.max(0, i - 6);
  return (start > 0 ? "…" : "") + snippet(hit.slice(start), 16);
}

function flatBeats(script) {
  const out = [];
  let n = 0;
  (script?.scenes ?? []).forEach((sc, si) => {
    for (const b of sc?.beats ?? []) out.push({ beat: b, no: ++n, sceneNo: si + 1 });
  });
  return out;
}

// chapterOrder（可选）：章 id → 第几个（Map 或对象），「后面才出场的人」按它比先后；没给才退回 id 里的数字
export function runChecks({ script, prevScript, episode, prevEpisode, bible, settings, chapterOrder } = {}) {
  const s = withDefaults({ ...(settings || {}) });
  const res = [];
  const beats = flatBeats(script);
  const parsed = new Map(beats.map((x) => [x.beat, parseLines(x.beat.text)]));

  // pickup：接没接上上一集
  const isFirst = episode ? episode.no === 1 : true;
  if (episode && !isFirst) {
    const st = episode.link?.state;
    const note = episode.link?.note || "";
    if (st === "ok") res.push(row("pickup", "ok", "接上了上一集的钩子", note));
    else if (st === "warn") res.push(row("pickup", "warn", "没接住上一集的钩子", note || "在分集大纲里改一下这一集的「接」"));
    else res.push(row("pickup", "warn", "钩子接没接上，还没检查", "到分集大纲里点「检查钩子链」"));
  }

  // hook：结尾有没有留钩子（规格 18.5 第 4 条；只提醒，不触发重写）
  // 最后一行（台词、字幕、音效、画面都一样）以「？！…—」收尾（不算收尾的引号），或者这一条和大纲的「钩」有 3 个以上相同的两字词
  // 规格 19.3 第 5 条：看最后一条不空的条；数相同的两字词之前先把人名去掉（档案里的名字和别名、这一集大纲里的人物、这一集里说话的人）
  const filled = (x) => parsed.get(x.beat).filter((l) => l.type !== "note" && String(l.text ?? "").trim() !== "");
  const last = [...beats].reverse().find((x) => filled(x).length);
  if (last) {
    const lines = filled(last);
    const ln = lines[lines.length - 1];
    if (ln) {
      const body = String(ln.text).replace(TRAILING_CLOSE, "");
      const planHook = String(episode?.hook ?? "");
      const beatText = lines.map((l) => (l.who ? `${l.who}${l.text}` : l.text)).join("\n");
      let sub = null;
      if (HOOK_END.test(body)) sub = ln.type === "dialog" ? `第 ${last.no} 条停在${ln.who}的「${snippet(ln.text)}」` : `第 ${last.no} 条停在「${snippet(ln.text)}」`;
      else if (planHook) {
        const names = personNames(bible, episode, parsed);
        if (sharedBigrams(dropNames(beatText, names), dropNames(planHook, names)) >= 3) sub = `第 ${last.no} 条停在大纲里的钩子上`;
      }
      if (sub) res.push(row("hook", "ok", "结尾留了钩子", sub, last.beat.id));
      else res.push(row("hook", "warn", "结尾像是平平收住了", planHook ? `对一下大纲里的钩：「${snippet(planHook, 20)}」` : "最后停在一句问话、一个没说完的话或一个悬着的画面上", last.beat.id));
    }
  }

  // length：总时长
  const stats = episodeStats(script, s);
  const target = Number(episode?.targetSec) > 0 ? Number(episode.targetSec) : s.episodeSec;
  const sub = `约 ${fmtDuration(stats.sec)}，目标 ${fmtDuration(target)}`;
  if (stats.sec > target * 1.15) res.push(row("length", "warn", "时长超了", sub));
  else if (stats.sec < target * 0.85) res.push(row("length", "warn", "时长短了", sub));
  else res.push(row("length", "ok", "时长合适", sub));

  // beatLong：某条太长
  const longs = [];
  for (const x of beats) {
    const sec = beatSec(x.beat, s);
    if (sec > s.beatMaxSec) longs.push(row("beatLong", "bad", `第 ${x.no} 条太长，一条拍不完`, `约 ${sec} 秒，拆成两条更好拍`, x.beat.id));
    else if (sec > s.beatWarnSec) longs.push(row("beatLong", "warn", `第 ${x.no} 条偏长`, `约 ${sec} 秒，一条最好在 ${s.beatSec} 秒上下`, x.beat.id));
  }
  if (longs.length > BEAT_LONG_MAX_ROWS) {
    // 先列「太长」的，再列「偏长」的，最多 6 行
    const picked = [...longs.filter((r) => r.level === "bad"), ...longs.filter((r) => r.level === "warn")].slice(0, BEAT_LONG_MAX_ROWS);
    const more = longs.length - picked.length;
    const lastRow = picked[picked.length - 1];
    lastRow.sub = `${lastRow.sub}；另外还有 ${more} 条也偏长`;
    res.push(...picked);
  } else res.push(...longs);

  // lineLong：一句台词太长
  for (const x of beats) {
    const ln = parsed.get(x.beat).find((l) => l.type === "dialog" && countChars(l.text) > 40);
    if (ln) res.push(row("lineLong", "warn", `第 ${x.no} 条有一句台词太长`, `「${snippet(ln.text)}」有 ${countChars(ln.text)} 个字，拆成两句或删短一点`, x.beat.id));
  }

  // inner：画面里写了心理活动
  for (const x of beats) {
    let hit = null;
    for (const ln of parsed.get(x.beat)) {
      if (ln.type !== "action") continue;
      const w = innerWordOf(ln.text);
      if (w) { hit = innerClause(ln.text, w.word, w.at); break; }
    }
    if (hit) res.push(row("inner", "warn", `第 ${x.no} 条拍不出来`, `「${hit}」是心理活动，换成动作或台词`, x.beat.id));
  }

  // names：说话人在不在人物档案里
  const chars = Array.isArray(bible?.characters) ? bible.characters : [];
  if (chars.length) {
    const known = new Set();
    for (const c of chars) {
      if (c?.name) known.add(c.name);
      for (const a of c?.aliases ?? []) if (a) known.add(a);
    }
    const missing = new Map();
    for (const x of beats) {
      for (const ln of parsed.get(x.beat)) {
        if (ln.type !== "dialog" || known.has(ln.who) || GENERIC_SPEAKER.test(ln.who)) continue;
        if (!missing.has(ln.who)) missing.set(ln.who, x);
      }
    }
    if (missing.size === 0) res.push(row("names", "ok", "人物名都在档案里"));
    for (const [name, x] of missing) {
      res.push(row("names", "warn", `「${name}」不在人物档案里`, `第 ${x.no} 条里说话的人。改成档案里的名字，或者到故事档案里加上这个人`, x.beat.id));
    }
  }

  // empty：空条、空场
  const scenes = script?.scenes ?? [];
  if (scenes.length === 0) res.push(row("empty", "bad", "这一集还没有内容", "加一场、写一条再看"));
  for (const x of beats) {
    const has = parsed.get(x.beat).some((l) => l.type !== "note" && String(l.text).trim() !== "");
    if (!has) res.push(row("empty", "bad", `第 ${x.no} 条是空的`, "写点内容，或者把这一条删掉", x.beat.id));
  }
  scenes.forEach((sc, i) => {
    if (!(sc?.beats ?? []).length) res.push(row("empty", "bad", `场 ${i + 1} 里一条都没有`, "加一条，或者把这一场删掉"));
  });

  // scene：场景没写地点
  scenes.forEach((sc, i) => {
    if (!String(sc?.place ?? "").trim()) {
      const first = sc?.beats?.[0];
      res.push(row("scene", "warn", `场 ${i + 1} 没写地点`, "在场景头上补一个地点", first?.id));
    }
  });

  // banned：提到了后面才出场的人（规格 18.5 第 1 条；从档案和这一集的大纲自己算，只提醒）
  // 规格 19.3 第 4 条：一个人只出一行「林小雨（也叫小雨）」；泛称不报；先后按章节表的顺序（chapterOrder）
  const later = laterNames(chars, episode, chapterOrder);
  if (later.length) {
    const found = new Map(); // 人 → { first: 第一次提到的那一条, names: 提到过的名字 }
    for (const x of beats) {
      for (const ln of parsed.get(x.beat)) {
        const t = `${ln.who ?? ""}\n${ln.text ?? ""}`;
        for (const p of later) {
          // 长名字先找，找到的地方挖掉再找短的：「欧阳明远」里的「明远」「欧阳」不另算
          let rest = t;
          for (const n of p.names) {
            if (!rest.includes(n)) continue;
            rest = rest.split(n).join("｜");
            if (!found.has(p)) found.set(p, { first: x, names: new Set() });
            found.get(p).names.add(n);
          }
        }
      }
    }
    // 按第一次提到的先后出行
    for (const [p, f] of [...found].sort((a, b) => a[1].first.no - b[1].first.no)) {
      const also = [...f.names].filter((n) => n !== p.name);
      const title = `提到了后面才出场的人：${p.name}${also.length ? `（也叫${also.join("、")}）` : ""}`;
      res.push(row("banned", "warn", title, `第 ${f.first.no} 条。这个人在这一集之后才出场，换成已经出场的人，或者确认没问题再留着`, f.first.beat.id));
    }
  }

  // fresh：新编的条（规格 18.4 第 1 条）
  if (stats.newBeats > 0) {
    const first = beats.find((x) => x.beat.fidelity === "new");
    res.push(row("fresh", "ok", `有 ${stats.newBeats} 条是新编的，原著里没有`, "这些条标着「新编」，看看合不合适", first?.beat.id));
  }

  // stale：大纲在写完之后改过
  const now = episode?.planHash;
  const based = script?.basedOnPlanHash;
  if (now && based && now !== based) {
    res.push(row("stale", "warn", "分集大纲在这之后改过", "这一集是按旧大纲写的，对一下，或者整集再写一版"));
  }

  return res;
}

// 章 id「c0012」→ 12（认不出返回 null）
function chapterNum(id) {
  const m = String(id ?? "").match(/^c0*(\d+)$/);
  return m ? Number(m[1]) : null;
}

// 章 id → 第几个：先查 chapterOrder（Map 或对象），没给或查不到才退回 id 里的数字
function orderOf(id, chapterOrder) {
  if (chapterOrder) {
    const v = chapterOrder instanceof Map ? chapterOrder.get(id) : chapterOrder[id];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (chapterOrder instanceof Map ? chapterOrder.size : Object.keys(chapterOrder).length) return null; // 有章节表、却查不到这一章
  }
  return chapterNum(id);
}

// 这一集最后一章之后才出场的人：[{ name, names }]（names = 能拿来找的名字：两个字以上、不是泛称、不和已经出场的人重名；
// 大纲里列了的人不算）。给了 chapterOrder 就按章节表的顺序比先后
function laterNames(characters, episode, chapterOrder) {
  const nums = (episode?.chapters ?? []).map((id) => orderOf(id, chapterOrder)).filter((n) => n != null);
  if (!nums.length || !characters.length) return [];
  const lastNo = Math.max(...nums);
  const listed = new Set((episode?.people ?? []).map((n) => String(n ?? "").trim()));
  const appeared = new Set();
  const later = [];
  for (const c of characters) {
    const f = orderOf(c?.firstChapter, chapterOrder);
    if (!c?.name || f == null) continue;
    const names = [c.name, ...(c.aliases ?? [])].map((n) => String(n ?? "").trim()).filter(Boolean);
    if (f <= lastNo || names.some((n) => listed.has(n))) names.forEach((n) => appeared.add(n));
    else later.push({ name: String(c.name).trim(), names });
  }
  const out = [];
  for (const p of later) {
    const names = [...new Set(p.names)].filter((n) => Array.from(n).length >= 2 && !appeared.has(n) && !GENERIC.has(n))
      .sort((a, b) => Array.from(b).length - Array.from(a).length);
    if (names.length) out.push({ name: p.name, names });
  }
  return out;
}

// 人名（钩子检查去掉用）：档案里的名字和别名、这一集大纲里的人物、这一集里说话的人；两个字以上，长的在前
function personNames(bible, episode, parsed) {
  const set = new Set();
  for (const c of Array.isArray(bible?.characters) ? bible.characters : []) {
    for (const n of [c?.name, ...(c?.aliases ?? [])]) if (n) set.add(String(n).trim());
  }
  for (const n of episode?.people ?? []) if (n) set.add(String(n).trim());
  for (const lines of parsed?.values?.() ?? []) for (const l of lines) if (l.type === "dialog" && l.who) set.add(l.who);
  return [...set].filter((n) => Array.from(n).length >= 2).sort((a, b) => b.length - a.length);
}
// 规格 20.3 第 7 条：按人名把字切成几段（段和段之间用 NAME_CUT 隔开），各段分别数两字词，人名两边的字不连成新词
const NAME_CUT = "\u0000";
function dropNames(text, names) {
  let s = String(text ?? "");
  for (const n of names) if (s.includes(n)) s = s.split(n).join(NAME_CUT);
  return s;
}

// 去掉标点和空白后，两段话里相同的「连着的两个字」有几种（NAME_CUT 两边分开数）
function bigrams(str) {
  const set = new Set();
  for (const seg of String(str ?? "").split(NAME_CUT)) {
    const a = Array.from(seg.replace(/[\s\p{P}\p{S}]/gu, ""));
    for (let i = 0; i + 1 < a.length; i++) set.add(a[i] + a[i + 1]);
  }
  return set;
}
export function sharedBigrams(a, b) {
  const sa = bigrams(a);
  let n = 0;
  for (const g of bigrams(b)) if (sa.has(g)) n++;
  return n;
}

function row(id, level, title, sub, beatId) {
  const r = { id, level, title };
  if (sub) r.sub = sub;
  if (beatId) r.beatId = beatId;
  return r;
}

// 读书与档案用的纯函数小工具（S1a）
// 不读写文件、不调 AI，只做计算：打包单元、切超长章、核对引文、修卡、人物表、汇总人物、
// 给 AI 的人物材料（带材料编号）、分段、名字像的人、并发小工具。
// 日志里不写小说原文——这个文件本身不打日志。

// ---------- 字符小工具 ----------
export const chars = (s) => Array.from(String(s ?? ''));
export const len = (s) => chars(s).length;
export const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim();
export const uniq = (arr) => [...new Set((arr || []).filter(Boolean))];

// 截到 n 字以内；超了尽量断在标点上（断点不能太靠前）
export function clip(s, n) {
  const a = chars(str(s));
  if (a.length <= n) return a.join('');
  const head = a.slice(0, n).join('');
  let k = -1;
  for (const p of ['。', '；', '，', '、', '！', '？']) k = Math.max(k, head.lastIndexOf(p));
  if (k >= n * 0.6) return head.slice(0, k + (head[k] === '。' ? 1 : 0));
  return head;
}

// 去掉空白和标点（核对引文用）
export const norm = (s) => String(s ?? '').replace(/[\s\p{P}\p{S}]/gu, '');

// ---------- 引文核对（规格 2 节） ----------
// 去掉空白和标点后是原文的子串 → yes；8 字滑窗重合 ≥80% → near；否则 no。空的引文 → ''
export function verifyQuote(quote, text) {
  const q = chars(norm(quote));
  if (!q.length) return '';
  const t = norm(text);
  if (t.includes(q.join(''))) return 'yes';
  if (q.length < 8) return 'no';
  const grams = new Set();
  const ta = chars(t);
  for (let i = 0; i + 8 <= ta.length; i++) grams.add(ta.slice(i, i + 8).join(''));
  let hit = 0;
  let all = 0;
  for (let i = 0; i + 8 <= q.length; i++) {
    all++;
    if (grams.has(q.slice(i, i + 8).join(''))) hit++;
  }
  return all && hit / all >= 0.8 ? 'near' : 'no';
}

// 句子：按句末标点和换行切开（保留原样，便于逐字引用）
export function sentencesOf(text) {
  const out = [];
  for (const para of String(text ?? '').split('\n')) {
    const p = para.replace(/^[\s　]+|[\s　]+$/g, '');
    if (!p) continue;
    for (const s of p.split(/(?<=[。！？!?])(?![”」』])|(?<=[。！？!?][”」』])/)) {
      const t = s.trim();
      if (t) out.push(t);
    }
  }
  return out;
}

// ---------- 打包单元（规格 6.4 ①） ----------
// chapters：按顺序的章（{ id, no, vol, chars }）。目标 3000–8000 字；不跨卷；单章超过 max 自成一个单元；
// 超过 huge 的标 split（要切成几段分别读）。同一卷里按「总字数 ÷ 单元数」均分，免得最后剩一个很小的尾巴。
export function packUnits(chapters, { max = 8000, huge = 20000, maxChapters = 12 } = {}) {
  const units = [];
  const runs = [];
  let run = null;
  for (const c of chapters || []) {
    const n = Number(c.chars) || 0;
    const vol = c.vol ?? '';
    if (n > max) {
      run = null;
      runs.push({ big: true, chapter: c, chars: n, vol });
      continue;
    }
    if (!run || run.vol !== vol) {
      run = { big: false, vol, list: [] };
      runs.push(run);
    }
    run.list.push(c);
  }
  for (const r of runs) {
    if (r.big) {
      units.push({ chapters: [r.chapter], chars: r.chars, vol: r.vol, split: r.chars > huge });
      continue;
    }
    const total = r.list.reduce((s, c) => s + (Number(c.chars) || 0), 0);
    const k = Math.max(1, Math.ceil(total / max), Math.ceil(r.list.length / maxChapters));
    const target = total / k;
    let cur = null;
    for (const c of r.list) {
      const n = Number(c.chars) || 0;
      if (cur && (cur.chars + n > max || cur.chapters.length >= maxChapters || cur.chars >= target)) {
        units.push(cur);
        cur = null;
      }
      if (!cur) cur = { chapters: [], chars: 0, vol: r.vol, split: false };
      cur.chapters.push(c);
      cur.chars += n;
    }
    if (cur) units.push(cur);
  }
  return units;
}

// 超长的一章切成几段（按段落切，每段不超过 piece 字左右）
export function splitText(text, piece = 8000) {
  const t = String(text ?? '');
  const total = len(t);
  const n = Math.max(1, Math.ceil(total / piece));
  if (n === 1) return [t];
  const target = total / n;
  const paras = t.split('\n');
  const out = [];
  let cur = [];
  let curLen = 0;
  const flush = () => {
    if (cur.length) out.push(cur.join('\n'));
    cur = [];
    curLen = 0;
  };
  for (const p of paras) {
    const pl = len(p);
    if (pl > target * 1.5) {
      // 一段就很长：硬切
      flush();
      const a = chars(p);
      for (let i = 0; i < a.length; i += Math.ceil(target)) out.push(a.slice(i, i + Math.ceil(target)).join(''));
      continue;
    }
    if (curLen && curLen + pl > target && out.length < n - 1) flush();
    cur.push(p);
    curLen += pl + 1;
  }
  flush();
  return out.filter((s) => s.trim());
}

// ---------- 人物表（读的时候带给 AI，统一名字） ----------
// 通用称呼（泛称）：不拿来合并，也不当别名；写剧本时不进禁用名单（规格 16.2 第 1 条、17.5 第 3 条）。
// 表只放这一处，整理档案和写剧本共用。只收「谁都可以这么叫」的称呼；「海安号船长」这种带定语的不算。
export const GENERIC = new Set([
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
export const isGeneric = (n) => GENERIC.has(str(n));
// 其中这些（原来的那张表）连「一个人」都算不上：汇总人物时每章各算各的，不拿来并、不拿来比名字。
// 别的泛称（「船长」「阿婆」）正式名字就是它、又没有更好的叫法时照旧留在档案里（规格 17.5 第 3 条「一个都没有的照旧留着」）
export const PER_CHAPTER = new Set(['师父', '师傅', '大哥', '二哥', '老板', '大姐', '大爷', '大娘', '老头', '老太太', '先生', '小姐', '大家', '众人', '老师', '同学', '少爷', '夫人', '妈', '爸', '妈妈', '爸爸', '母亲', '父亲', '哥哥', '姐姐', '弟弟', '妹妹', '爷爷', '奶奶', '叔叔', '阿姨', '那人', '男人', '女人', '年轻人', '老人', '孩子', '客人', '他', '她', '我', '你']);
export const isPerChapter = (n) => PER_CHAPTER.has(str(n));
const PRONOUNS = new Set(['他', '她', '它', '我', '你', '您', '他们', '她们', '我们', '你们', '大家', '众人', '那人', '这人', '某人', '有人', '对方']);

// ---------- 说明性的句子（规格 17.4 第 7 条；19.2 第 2 条第三版；20.2 第 2 条再收一步） ----------
// AI 有时在梗概、分段大纲末尾补一句「材料到此为止」「以上根据提供的内容整理」这类关于这份工作的话。
// 只用在：梗概、分段大纲（含 end）、「我替你定的几件事」、改编说明；人物的各项和时间线不过它。
// 只看末尾：最后一句（或最后一行「说明：…」、末尾一对括号）。一句话是不是「说明」，按顺序判：
//   ① 有「他 / 她 / 它」→ 故事，不切（最先判，「说明：」「注：」开头的、括号里的也一样）；
//   ② 有「章节卡」→ 说明；
//   ③ 以「以上 / 上述 / 综上」开头，并且有「整理、总结、概括、归纳、梗概、大纲、参考、基于、根据」之一，
//      或者整句就是「以上。」「以上就是（全部）内容 / 信息」→ 说明；
//      或者整句是「以上 / 这些 / 这」+「就是 / 便是 / 是」+ …「原著、原文、材料…提供」… +「全部 / 所有（的）内容 / 信息 / 情节」→ 说明（20.2）；
//   ④ 以「根据 / 按照 / 依据 / 基于」开头，紧跟「（你 / 您 / 所）提供 / 给出 / 给定 / 给 + 的」再到「材料、资料…」→ 说明；
//      或者紧跟「以上 / 上述 / 现有 / 已有 / 目前（的）」+ 这几样东西：有逗号时看后面的小句，没有逗号时材料那个词后面剩下的字要过 mainMeta（20.2）；
//   ⑤ 以「材料」「章节卡」开头，或者（前面可以有「由于、因为、鉴于、限于、受限于」）「提供 / 给出 / 所给 / 现有 / 已有 / 目前（的）」+「材料、资料、内容、原文、文本」开头，
//      并且有「到此、至此、就这些、不足、有限、没有提供…无法判断」→ 说明（光秃秃以「资料」「内容」开头的是故事）；
//   ⑥ 最后一行以「说明： / 注： / 备注：」开头：冒号后面没有「他 / 她 / 它」、并且有「材料、资料、章节…概括、信息不足」之一才切，只切这一行；
//   ⑦ 末尾一对括号：里面那句按上面的规矩是说明才切。
// 20.2：③ ④ ⑤ ⑥ 一句话用逗号隔成几个小句时，第一个小句之后的每个小句都要过 mainMeta（「后半句也在说这份工作」）才算说明。
// 切完是空的就保留原文。宁可留一句说明，不切一句故事。
const META_THIRD = /[他她它]/;
const META_LEAD = '^[\s　（(【\[]*';
const META_THINGS = '材料|资料|内容|章节|文本|原文|信息';
const META_SUM_OPEN = new RegExp(META_LEAD + '(?:以上|上述|综上)', 'u');
const META_SUM_WORD = /整理|总结|概括|归纳|梗概|大纲|参考|基于|根据/;
const META_SUM_ONLY = /^(?:以上|以上就是(?:全部的?|所有的?)?(?:内容|信息))$/u;
// ③ 多认一种（20.2）：「这些就是原著前几章的全部内容」
const META_SUM_ALL = /^(?:以上|这些|这)(?:就是|便是|是)[^，,]*?(?:原著|原文|材料|资料|章节|小说|文本|提供)[^，,]*?(?:全部|所有)的?(?:内容|信息|情节)$/u;
// 「根据提供的材料」：提供的 / 给的 后面同一个小句里（不过逗号）到「材料…」
const META_BY_GIVEN = new RegExp(META_LEAD + '(?:根据|按照|依据|基于)(?:你|您|所)?(?:提供|给出|给定|给)的[^，,；;。]*?(?:' + META_THINGS + ')', 'u');
// 「以上 / 上述 / 现有 / 已有 / 目前」后面的「的」可有可无（20.2）
const META_BY_HAVE = new RegExp(META_LEAD + '(?:根据|按照|依据|基于)(?:以上|上述|现有|已有|目前)的?[^，,；;。]*?(?:' + META_THINGS + ')', 'u');
// ⑤ 的开头（20.2）：「的」可有可无，前面可以有「由于、因为、鉴于、限于、受限于」
const META_WHO_OPEN = new RegExp(META_LEAD + '(?:由于|因为|鉴于|受限于|限于)?(?:材料|章节卡|(?:提供|给出|所给|现有|已有|目前)的?(?:材料|资料|内容|原文|文本))', 'u');
// ⑤ 再收一步（宁可留一句说明，不切一句故事）：「无法」后面要跟着「判断、确定、得知…」才算（「现有的材料无法证明阿成清白」是故事）
const META_WHO_STRONG = /到此|至此|就这些|不足|有限|没有提供|没有写|没有提|没有交代|未提|未写|无法(?:判断|确定|得知|知道|推断|确认|看出|还原|了解|交代)/;
const META_NOTE = /^[\s　]*(?:说明|注|备注)[:：]/u;
const META_NOTE_WORD = /材料|资料|章节|提供|以上|上述|整理|参考|原文|原著|梗概|大纲|总结|概括|信息不足|信息有限|信息不全|信息缺失/;
const metaBare = (s) => String(s || '').trim().replace(/^[\s　（(【\[]+/u, '').replace(/[。！？!?…；;\s）)】\]]+$/u, '');

// 「后半句也在说这份工作」（20.2 第 2 条）：满足一条就算
const MAIN_A = /^(?:暂时|目前|现在|尚|还|仍|暂|也|都|均)*(?:无法|不能|难以|无从|未知|不明|不清楚|不得而知|看不出|不详)/u;
const MAIN_B_OPEN = /^(?:仅供|以供|谨供|供)/u;
const MAIN_C = /^(?:整理|总结|概括|归纳|梳理|汇总)/u;
const MAIN_D_OPEN = /^(?:结局|结尾|后续|后文|下文|后面|之后|接下来|其余|剩下)/u;
const MAIN_D_WORD = /无法|不能|难以|未知|不明|不清楚|不得而知|待定|没有写|没有交代|没有提|未提|未写|未交代|尚未|还没|不详|暂缺/;
const MAIN_E_THING = /材料|资料|章节卡|原文|原著|文本/;
const MAIN_E_WORD = /到此|至此|就这些|不足|有限|没有提供|没有写|没有提|没有交代|未提|未写/;
export function mainMeta(clause) {
  const c = metaBare(clause).replace(/^[“”「」『』"']+|[“”「」『』"']+$/gu, '');
  if (!c) return false;
  if (MAIN_A.test(c)) return true; // (a)
  if (MAIN_B_OPEN.test(c) && /参考/.test(c)) return true; // (b)
  if (MAIN_C.test(c)) return true; // (c)
  if (MAIN_D_OPEN.test(c) && MAIN_D_WORD.test(c)) return true; // (d)
  if (MAIN_E_THING.test(c) && MAIN_E_WORD.test(c)) return true; // (e)
  return false;
}
// 用逗号隔开的小句；第一个之后的都过 mainMeta（没有逗号 → true）
const metaClauses = (s) => String(s || '').split(/[，,]/u).filter((x) => metaBare(x));
const laterMain = (s) => metaClauses(s).slice(1).every(mainMeta);
const hasComma = (s) => metaClauses(s).length > 1;

function isMetaSentence(t) {
  const s = String(t || '').trim();
  if (!s) return false;
  if (META_THIRD.test(s)) return false; // ①
  if (/章节卡/.test(s)) return true; // ②
  const bare = metaBare(s);
  if (META_SUM_OPEN.test(s)) return (META_SUM_WORD.test(s) && laterMain(s)) || META_SUM_ONLY.test(bare) || META_SUM_ALL.test(bare); // ③
  if (META_SUM_ALL.test(bare)) return true; // ③ 多认的一种（「这些就是…全部内容」）
  if (META_BY_GIVEN.test(s)) return laterMain(s); // ④ 前半：有逗号时看后面的小句
  if (META_BY_HAVE.test(s)) {
    // ④ 后半：有逗号看后面的小句；没有逗号，材料那个词后面剩下的字要过 mainMeta
    if (hasComma(s)) return laterMain(s);
    return mainMeta(s.slice(s.match(META_BY_HAVE)[0].length));
  }
  if (META_WHO_OPEN.test(s)) return META_WHO_STRONG.test(s) && laterMain(s); // ⑤
  return false;
}
// 「说明：…」「注：…」这一段（冒号后面）是说明 → true（⑥，括号里的「注：」也照这个）
function isMetaNote(t) {
  const s = String(t || '').trim();
  if (!META_NOTE.test(s)) return false;
  const rest = s.replace(META_NOTE, '');
  return !META_THIRD.test(rest) && META_NOTE_WORD.test(rest) && laterMain(rest);
}
export function stripMeta(text) {
  const orig = String(text ?? '');
  let s = orig.replace(/\s+$/u, '');
  for (let guard = 0; guard < 20 && s; guard++) {
    // ⑥ 最后一行以「说明：」「注：」「备注：」开头，冒号后面是说明：这一行整个切掉
    const lines = s.split('\n');
    if (lines.length > 1 && META_NOTE.test(lines[lines.length - 1])) {
      if (!isMetaNote(lines[lines.length - 1])) break;
      s = lines.slice(0, -1).join('\n').replace(/\s+$/u, '');
      continue;
    }
    // ⑦ 末尾一对括号：里面那句是说明才切（（以上根据提供的材料整理。）（注：原文到此结束））
    const paren = s.match(/[（(][^（()）]*[）)]$/u);
    if (paren) {
      const inner = paren[0].slice(1, -1).trim();
      const body = inner.replace(/[。！？!?…；;\s]+$/u, '');
      if (!META_THIRD.test(inner) && (isMetaNote(inner) || (!/[。！？!?；;\n]/u.test(body) && isMetaSentence(inner)))) {
        s = s.slice(0, paren.index).replace(/\s+$/u, '');
        continue;
      }
    }
    // ⑥ 同一行里接在句号后面的「说明：…」到结尾：照最后一行的办法判
    const tail = s.match(/[。！？!?；;]\s*((?:说明|注|备注)[:：][^\n]*)$/u);
    if (tail && isMetaNote(tail[1])) {
      s = s.slice(0, tail.index + 1).replace(/\s+$/u, '');
      continue;
    }
    // 最后一句：从上一个句末标点 / 换行之后到结尾（逗号不算断句）
    const body = s.replace(/[。！？!?…；;\s]+$/u, '');
    let k = -1;
    for (let i = body.length - 1; i >= 0; i--) {
      if ('。！？!?\n；;'.includes(body[i])) {
        k = i;
        break;
      }
    }
    const last = body.slice(k + 1);
    if (!isMetaSentence(last)) break;
    s = body.slice(0, k + 1).replace(/\s+$/u, '');
  }
  // 切完是空的：保留原文（宁可留一句说明，也不把整条弄没）
  return s.trim() ? s : orig.replace(/\s+$/u, '');
}
// 描述性的称呼（不像名字）：带「的」「家」的四字以上，或五个字以上
export const isDescriptive = (n) => {
  const s = str(n);
  return (len(s) >= 4 && /[的家]/.test(s)) || len(s) >= 5;
};

export function createRoster() {
  return new Map(); // 正式名字 → { name, aliases: Set, count }
}

export function rosterAdd(roster, name, aliases = [], count = 1, removed = new Set()) {
  name = str(name);
  if (!name || isGeneric(name) || removed.has(name)) return;
  // 这个名字已经是别人的别名 → 记到那个人头上
  const owner = rosterOwner(roster, name);
  const key = owner || name;
  let e = roster.get(key);
  if (!e) {
    e = { name: key, aliases: new Set(), count: 0 };
    roster.set(key, e);
  }
  e.count += count;
  for (const a of aliases || []) {
    const s = str(a);
    // 泛称也可以记成别名（给 AI 看的人物表里统一叫法要用，规格 16.2 第 1 条），代词和单字不要
    if (s && s !== key && !PRONOUNS.has(s) && len(s) >= 2 && !removed.has(s) && !roster.has(s)) e.aliases.add(s);
  }
}

function rosterOwner(roster, name) {
  if (roster.has(name)) return null;
  const owners = [];
  for (const e of roster.values()) if (e.aliases.has(name)) owners.push(e.name);
  return owners.length === 1 ? owners[0] : null;
}

export function rosterAddCard(roster, card, removed = new Set()) {
  for (const p of card?.people || []) rosterAdd(roster, p.name, p.surface && p.surface !== p.name ? [p.surface] : [], 1, removed);
}

// 别名 → 正式名字（只收没有歧义的）。泛称（「船长」「阿婆」）不让程序自动换：
// 同一个称呼在书里可能指好几个人，交给 AI 看人物表自己判断（规格 17.5 第 3 条）
export function aliasMap(roster) {
  const m = new Map();
  const bad = new Set();
  for (const e of roster.values()) {
    for (const a of e.aliases) {
      if (roster.has(a) || isGeneric(a)) continue;
      if (m.has(a) && m.get(a) !== e.name) bad.add(a);
      else m.set(a, e.name);
    }
  }
  for (const a of bad) m.delete(a);
  return m;
}

// 给 AI 看的精简版（≤limit 字）：出场多的在前
export function rosterText(roster, limit = 1500) {
  const list = [...roster.values()].sort((a, b) => b.count - a.count);
  const lines = [];
  let n = 0;
  for (const e of list) {
    const al = [...e.aliases].slice(0, 6);
    const line = al.length ? `${e.name}（又叫：${al.join('、')}）` : e.name;
    if (n + len(line) + 1 > limit) break;
    lines.push(line);
    n += len(line) + 1;
  }
  return lines.join('\n');
}

// ---------- 修卡（小毛病程序自己修） ----------
export const FIELDS = ['身份', '处境', '关系', '所在地', '生死', '知道了什么', '其他'];
export const LORE_KINDS = ['地点', '组织', '物品', '规则', '称号', '其他'];
const arr = (v) => (Array.isArray(v) ? v : []);
const stripQuote = (s) => str(s).replace(/^[「“"『]+|[」”"』]+$/g, '').trim();

// raw：AI 给的一张卡；text：这一章原文；names：别名 → 正式名字（统一名字用）
export function sanitizeCard(raw, { chapter, text, at = '', version = '', names = new Map(), engine = '' } = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const fixName = (n) => {
    const s = str(n);
    return names.get(s) || s;
  };
  const q = (quote) => {
    const s = clip(stripQuote(quote), 60);
    return { quote: s, verified: verifyQuote(s, text) };
  };
  const card = {
    chapterId: chapter.id,
    hash: chapter.hash || '',
    promptVersion: version,
    ...(engine ? { engine } : {}), // 谁读的：mock（测试用的假引擎）或那一轮交给的渠道（codex、deepseek、自己交给 AI……）（规格 17.9 第 3 条）
    at,
    oneLine: clip(r.oneLine, 40),
    summary: clip(r.summary, 200),
    events: arr(r.events)
      .filter((e) => e && str(e.what))
      .slice(0, 8)
      .map((e) => ({
        what: clip(e.what, 60),
        who: uniq(arr(e.who).map(fixName)).slice(0, 6),
        importance: [1, 2, 3].includes(Number(e.importance)) ? Number(e.importance) : 2,
        ...q(e.quote),
      })),
    people: [],
    places: uniq(arr(r.places).map((p) => clip(p, 20))).slice(0, 12),
    changes: arr(r.changes)
      .filter((c) => c && str(c.who) && str(c.to))
      .slice(0, 8)
      .map((c) => ({ who: fixName(c.who), field: FIELDS.includes(str(c.field)) ? str(c.field) : '其他', to: clip(c.to, 60), ...q(c.quote) })),
    lore: arr(r.lore)
      .filter((l) => l && str(l.name))
      .slice(0, 8)
      .map((l) => ({ name: clip(l.name, 20), kind: LORE_KINDS.includes(str(l.kind)) ? str(l.kind) : '其他', desc: clip(l.desc, 60) })),
    hook: clip(r.hook, 40),
    highlights: arr(r.highlights)
      .filter((h) => h && str(h.what))
      .slice(0, 4)
      .map((h) => ({ what: clip(h.what, 40), ...q(h.quote) })),
    lines: [],
  };
  // 人物：surface 在原文里找不到而正式名字找得到 → surface 换成正式名字；同一个人只留一条
  const seen = new Map();
  for (const p of arr(r.people)) {
    if (!p) continue;
    let name = fixName(p.name || p.surface);
    let surface = str(p.surface) || name;
    if (!name) continue;
    // 正式名字是泛称（「船长」）而原文的叫法带着定语（「海安号船长」）：用带定语的那个当名字（规格 17.5 第 3 条）
    if (isGeneric(name) && surface && !isGeneric(surface)) name = fixName(surface);
    if (!String(text).includes(surface) && String(text).includes(name)) surface = name;
    const role = str(p.role) === '提到' ? '提到' : '出场';
    const ex = seen.get(name);
    if (ex) {
      if (role === '出场') ex.role = '出场';
      continue;
    }
    const item = { surface: clip(surface, 12), name: clip(name, 12), role };
    seen.set(name, item);
    card.people.push(item);
  }
  card.people = card.people.slice(0, 30);
  // 原话：同样核对，对不上原文的丢掉
  for (const l of arr(r.lines)) {
    const line = clip(stripQuote(l?.line), 40).replace(/[，、；：,;:]+$/, '');
    const who = fixName(l?.who);
    if (!line || !who) continue;
    const v = verifyQuote(line, text);
    if (v === 'yes' || v === 'near') card.lines.push({ who, line });
    if (card.lines.length >= 6) break;
  }
  return card;
}

// 一章切成几段分别读之后，把几张卡并成一张（引文已经各自对过整章原文）
export function mergePieceCards(cards) {
  const list = (cards || []).filter(Boolean);
  if (list.length <= 1) return list[0] || null;
  const first = list[0];
  const out = { ...first };
  out.oneLine = first.oneLine;
  out.summary = clip(list.map((c) => c.summary).filter(Boolean).join(''), 200);
  out.events = list.flatMap((c) => c.events);
  if (out.events.length > 8) {
    // 太多：按重要度留 8 条，再按原来的先后排
    const keep = new Set(out.events.map((e, i) => ({ e, i })).sort((a, b) => a.e.importance - b.e.importance || a.i - b.i).slice(0, 8).map((x) => x.i));
    out.events = out.events.filter((e, i) => keep.has(i));
  }
  const ppl = new Map();
  for (const c of list) for (const p of c.people) {
    const ex = ppl.get(p.name);
    if (!ex) ppl.set(p.name, { ...p });
    else if (p.role === '出场') ex.role = '出场';
  }
  out.people = [...ppl.values()];
  out.places = uniq(list.flatMap((c) => c.places)).slice(0, 12);
  out.changes = list.flatMap((c) => c.changes).slice(0, 8);
  const lore = new Map();
  for (const c of list) for (const l of c.lore) if (!lore.has(l.name)) lore.set(l.name, l);
  out.lore = [...lore.values()].slice(0, 8);
  out.hook = list[list.length - 1].hook || '';
  out.highlights = list.flatMap((c) => c.highlights).slice(0, 4);
  out.lines = list.flatMap((c) => c.lines).slice(0, 6);
  return out;
}

// ---------- 汇总人物（规格 6.4 bible） ----------
// 各章 people → 候选人物。正式名字相同的并成一个；一个名字恰好是另一个人（唯一一个）的叫法 → 并过去；
// 通用称呼（师父/大哥/老板……）不拿来合并、不当别名。名字或叫法在 removed 里的一律不要。
// 返回 [{ name, aliases, refs（出场的章，按章顺序）, count }]，按出场章数从多到少排
export function aggregatePeople(cards, { removed = [] } = {}) {
  const rm = new Set((removed || []).map(str));
  const uses = new Map(); // 正式名字 → 当 name 用了几次
  const surfaceTo = new Map(); // 叫法 → Set(正式名字)
  const chapterOf = new Map(); // 名字 key → 出场章 id 数组
  const order = [];
  for (const card of cards || []) {
    for (const p of card.people || []) {
      const surface = str(p?.surface);
      // 正式名字是泛称、叫法不是：拿叫法当名字（旧卡也照这样认，规格 17.5 第 3 条）
      const name = isGeneric(p?.name) && surface && !isGeneric(surface) ? surface : str(p?.name);
      if (!name || rm.has(name) || (surface && rm.has(surface))) continue;
      const key = isPerChapter(name) ? `${name}@${card.chapterId}` : name;
      uses.set(key, (uses.get(key) || 0) + 1);
      if (!chapterOf.has(key)) {
        chapterOf.set(key, []);
        order.push(key);
      }
      const refs = chapterOf.get(key);
      if (refs[refs.length - 1] !== card.chapterId) refs.push(card.chapterId);
      if (surface && surface !== name && !isGeneric(surface) && !isGeneric(name)) {
        if (!surfaceTo.has(surface)) surfaceTo.set(surface, new Set());
        surfaceTo.get(surface).add(name);
      }
    }
  }
  // 并查集
  const parent = new Map(order.map((k) => [k, k]));
  const find = (k) => {
    while (parent.get(k) !== k) {
      parent.set(k, parent.get(parent.get(k)));
      k = parent.get(k);
    }
    return k;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  for (const key of order) {
    if (key.includes('@')) continue;
    const owners = surfaceTo.get(key);
    if (owners && owners.size === 1) {
      const [m] = owners;
      if (m !== key && parent.has(m)) union(m, key);
    }
  }
  const groups = new Map();
  for (const key of order) {
    const r = find(key);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(key);
  }
  const cardOrder = new Map((cards || []).map((c, i) => [c.chapterId, i]));
  const out = [];
  for (const keys of groups.values()) {
    const names = keys.map((k) => k.replace(/@.*$/, ''));
    // 正式名字：像真名的优先（「阿婆家老头子」这种描述性的称呼往后排）；再按当 name 用得多的；一样多取长的
    const score = (k) => (isDescriptive(k.replace(/@.*$/, '')) ? -1e6 : 0) + (uses.get(k) || 0);
    const best = [...keys].sort((a, b) => score(b) - score(a) || len(b) - len(a))[0];
    const name = best.replace(/@.*$/, '');
    const refs = uniq(keys.flatMap((k) => chapterOf.get(k))).sort((a, b) => (cardOrder.get(a) ?? 0) - (cardOrder.get(b) ?? 0));
    const aliasSet = new Set(names.filter((n) => n !== name));
    for (const [s, owners] of surfaceTo) {
      if (owners.size !== 1) continue;
      const [m] = owners;
      if (keys.includes(m) && s !== name && !rm.has(s)) aliasSet.add(s);
    }
    out.push({ name, aliases: [...aliasSet].filter((a) => !isGeneric(a)), refs, count: refs.length, keys: names });
  }
  out.sort((a, b) => b.count - a.count || (cardOrder.get(a.refs[0]) ?? 0) - (cardOrder.get(b.refs[0]) ?? 0));
  return out;
}

// ---------- 给 AI 的人物材料（带材料编号） ----------
// person：aggregatePeople 的一项；cards：章节卡（按章顺序）；next：从几号开始编
// 返回 { items: [{ key: '#12', chapterId, text }], next }。材料按重要度挑，合计不超过 limit 字，再按章的先后排
export function buildMaterials(person, cards, { limit = 2500, next = 1 } = {}) {
  const names = new Set([person.name, ...(person.keys || []), ...(person.aliases || [])]);
  const has = (arrOrName) => (Array.isArray(arrOrName) ? arrOrName.some((n) => names.has(str(n))) : names.has(str(arrOrName)));
  const refs = new Set(person.refs || []);
  const pool = [];
  let ci = 0;
  for (const c of cards || []) {
    ci++;
    if (!refs.has(c.chapterId)) continue;
    let own = 0;
    for (const e of c.events || []) {
      if (!has(e.who)) continue;
      own++;
      const quote = e.quote && (e.verified === 'yes' || e.verified === 'near') ? `（原文：「${e.quote}」）` : '';
      pool.push({ pri: e.importance === 1 ? 0 : e.importance === 2 ? 3 : 4, ci, chapterId: c.chapterId, text: `事件：${e.what}${quote}` });
    }
    for (const ch of c.changes || []) {
      if (!has(ch.who)) continue;
      own++;
      pool.push({ pri: 1, ci, chapterId: c.chapterId, text: `变化（${ch.field}）：${ch.to}` });
    }
    let nl = 0;
    for (const l of c.lines || []) {
      if (!has(l.who) || nl >= 2) continue;
      nl++;
      own++;
      pool.push({ pri: 2, ci, chapterId: c.chapterId, text: `原话：「${l.line}」` });
    }
    // 第一次出场的那一章：带上摘要（身份多半在这里交代）；别的章没有直接写到他的事：带上这一章的一句话
    const first = c.chapterId === person.refs?.[0];
    if ((first || !own) && (c.summary || c.oneLine)) {
      const role = (c.people || []).find((p) => has(p.name))?.role === '提到' ? '被提到' : '出场';
      const body = first ? clip(c.summary || c.oneLine, 160) : c.oneLine || clip(c.summary, 60);
      pool.push({ pri: first ? 1 : 5, ci, chapterId: c.chapterId, text: `${first ? '第一次' : ''}${role}的那一章：${body}` });
    }
  }
  pool.sort((a, b) => a.pri - b.pri || a.ci - b.ci);
  const pick = [];
  let n = 0;
  for (const it of pool) {
    const l = len(it.text) + 6;
    if (n + l > limit) continue;
    pick.push(it);
    n += l;
  }
  pick.sort((a, b) => a.ci - b.ci || a.pri - b.pri);
  const items = pick.map((it) => ({ key: `#${next++}`, chapterId: it.chapterId, text: it.text }));
  return { items, next };
}

// ---------- 分段（分段大纲） ----------
// 有卷就按卷（一卷超过 bigVol 章再按 size 章切）；没卷就每 size 章一段。chapterIds 按章顺序
export function arcSegments(cards, chapterById, { size = 20, bigVol = 40 } = {}) {
  const runs = [];
  let cur = null;
  for (const c of cards || []) {
    const vol = chapterById?.get?.(c.chapterId)?.vol || '';
    if (!cur || cur.vol !== vol) {
      cur = { vol, ids: [] };
      runs.push(cur);
    }
    cur.ids.push(c.chapterId);
  }
  const segs = [];
  for (const r of runs) {
    if (r.vol && r.ids.length <= bigVol) {
      segs.push({ vol: r.vol, chapterIds: r.ids });
      continue;
    }
    // 没有卷：每 size 章一段；有卷但太长：同样切，尽量均分
    const k = Math.max(1, Math.ceil(r.ids.length / size));
    const each = Math.ceil(r.ids.length / k);
    for (let i = 0; i < r.ids.length; i += each) segs.push({ vol: r.vol, chapterIds: r.ids.slice(i, i + each), part: k > 1 ? Math.floor(i / each) + 1 : 0, parts: k });
  }
  return segs;
}

// ---------- 名字像的人 ----------
export const SURNAMES = '林周陈王李张刘赵黄吴徐孙胡朱何郭罗梁宋郑谢韩唐冯董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎潘杜戴钟汪田姜范姚谭廖邹熊陆郝孔崔秦顾侯邵孟钱汤尹黎贺龚江石余方白邱秦夏';
const TITLE_CHARS = '老小阿大子儿哥姐家的头人长伯叔婶姨婆公爷奶';
const TITLE_TAIL = /(阿婆|阿公|伯|叔|婶|姨|哥|姐|嫂|爷|奶|婆|公|老师|师傅|师父|大夫|医生|队长|船长|老板|掌柜|主任|经理|大人|先生|小姐|太太|老爷|少爷)$/;
function surnameOf(name) {
  const n = str(name);
  const m = n.match(/^[老小阿]([^老小阿])/);
  if (m && SURNAMES.includes(m[1])) return { s: m[1], title: n[0] };
  if (SURNAMES.includes(n[0])) {
    const t = n.slice(1).match(TITLE_TAIL);
    return { s: n[0], title: t ? t[1] : '' };
  }
  return null;
}

// people：[{ id?, name, aliases, refs }]（refs = 出场的章）；asked：已经问过的「名字|名字」；最多 limit 对
// 返回 [{ a, b, why }]（a、b 是 people 里的项）
export function mergeCandidates(people, { asked = new Set(), removed = [], limit = 40, order = null } = {}) {
  const rm = new Set((removed || []).map(str));
  const list = (people || []).filter((p) => p && str(p.name) && !rm.has(p.name) && !isPerChapter(p.name));
  const out = [];
  const keyOf = (a, b) => [a, b].sort().join('|');
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      if (asked.has(keyOf(a.name, b.name))) continue;
      const an = [a.name, ...(a.aliases || [])];
      const bn = [b.name, ...(b.aliases || [])];
      let why = '';
      let rank = 9;
      // ① 一个名字是另一个的一部分
      if (an.some((x) => bn.some((y) => x !== y && len(x) >= 2 && len(y) >= 2 && (x.includes(y) || y.includes(x))))) {
        why = '一个名字是另一个名字的一部分';
        rank = 0;
      }
      // ② 同姓加称呼
      if (!why) {
        const sa = surnameOf(a.name);
        const sb = surnameOf(b.name);
        if (sa && sb && sa.s === sb.s && (sa.title || sb.title) && (sa.title === sb.title || (sa.title && sb.title))) {
          why = `都姓${sa.s}，都是带称呼的叫法`;
          rank = 1;
        }
      }
      // ③ 从不同时出场，名字又有同一个字
      if (!why) {
        const ra = new Set(a.refs || []);
        const together = (b.refs || []).some((r) => ra.has(r));
        const core = (n) => chars(n.slice(1)).filter((ch) => !TITLE_CHARS.includes(ch));
        const ca = new Set(core(a.name));
        const share = core(b.name).some((ch) => ca.has(ch)) || (a.name[0] === b.name[0] && SURNAMES.includes(a.name[0]));
        if (!together && share && (a.refs || []).length >= 2 && (b.refs || []).length >= 2) {
          why = '名字里有同一个字，又从来没在同一章出现';
          rank = 2;
        }
      }
      // ④ 一个只是称呼（「阿婆家老头子」），另一个是带姓的名字；称呼只出现在名字露面之前（常见的「后来才说出真名」）
      if (!why && isDescriptive(a.name) !== isDescriptive(b.name)) {
        const [d, n] = isDescriptive(a.name) ? [a, b] : [b, a];
        const nFirst = (n.refs || [])[0];
        const before = order ? (d.refs || []).every((r) => order(r) < order(nFirst)) : !(n.refs || []).some((r) => (d.refs || []).includes(r));
        if (surnameOf(n.name) && nFirst && before) {
          why = '一个只是称呼，带姓的名字是后来才出现的';
          rank = 3;
        }
      }
      if (why) out.push({ a, b, why, rank });
    }
  }
  out.sort((x, y) => x.rank - y.rank);
  return out.slice(0, limit);
}

export const pairKey = (a, b) => [str(a), str(b)].sort().join('|');

// ---------- 估时（规格 17.7 第 1 条） ----------
// 按「要调几次、同时跑几个、每次多久」算；串行的步骤不除以并发。每次多久先用经验数，跑起来以后换成实测平均数。
export const SEC_STEP_CALL = 45; // 整理档案每步约 45 秒

// n 次调用：前 serial 次一个一个跑，其余 conc 个一起跑 → 要几「轮」
export function poolRounds(n, { conc = 4, serial = 0 } = {}) {
  n = Math.max(0, Math.ceil(Number(n) || 0));
  const s = Math.min(n, Math.max(0, serial));
  return s + Math.ceil((n - s) / Math.max(1, conc));
}

// 整理档案要调几次（读之前不知道人数：按章数粗估，每 5 章多一个常出场的人，至少 5 人，最多给 40 人写小传）
export function bibleCallPlan(chapterCount, { people = null } = {}) {
  const n = Math.max(1, Number(chapterCount) || 1);
  const ppl = people == null ? Math.min(40, 5 + Math.ceil(n / 5)) : Math.min(40, people);
  const peopleBatches = Math.max(1, Math.ceil(ppl / 10));
  const segs = Math.max(1, Math.ceil(n / 20));
  const arcCalls = Math.max(1, Math.ceil(segs / 6));
  return { peopleBatches, arcCalls, book: 1, merge: 1 };
}

// 整理档案还要多少秒：四步一步接一步，每步里面的几次可以同时跑
export function bibleSeconds(plan, { conc = 4, per = SEC_STEP_CALL } = {}) {
  const p = plan || {};
  return (poolRounds(p.peopleBatches || 0, { conc }) + poolRounds(p.arcCalls || 0, { conc }) + (p.book || 0) + (p.merge || 0)) * per;
}

// ---------- 章节表的指纹（规格 18.2 第 7 条；19.2 第 1 条改了容差） ----------
// 开工时记下「各章 id → 正文 hash」，写卡、写档案之前和现在的章节表比
// 容差按原有的章算：开工时那张表里的章，现在找不到的 + 正文 hash 变了的，不超过「6 个或 20%（取大的），封顶一半」就接着读
// （这几章的卡不写）；超过才是换了切法。新冒出来的 id 不算（拆出来的那半章）。
export const PRINT_TOLERANCE = 6;
export const PRINT_TOLERANCE_RATE = 0.2;
export function chapterPrint(chapters) {
  return new Map((chapters || []).filter((c) => c && c.id).map((c) => [String(c.id), String(c.hash || '')]));
}
// → { count, ids }：原有的章里对不上的（正文变了、没了）
export function printDiff(a, b) {
  const ids = new Set();
  for (const [id, h] of a || []) if (!b?.has(id) || b.get(id) !== h) ids.add(id);
  return { count: ids.size, ids };
}
// 允许对不上的原有章数（规格 20.2 第 1 条：封顶一半）= min( max(6, ⌈n × 20%⌉), ⌊n ÷ 2⌋ )
// 6 章的书最多容 3 章，2 章的容 1 章，1 章的一章都不容
export function printLimit(n) {
  const k = Math.max(0, Math.floor(Number(n) || 0));
  return Math.min(Math.max(PRINT_TOLERANCE, Math.ceil(PRINT_TOLERANCE_RATE * k - 1e-9)), Math.floor(k / 2));
}
// 差得太多（换了切法）→ true
export function printTooFar(a, b) {
  return printDiff(a, b).count > printLimit(a?.size || 0);
}

// ---------- 估时照字数算（规格 18.2 第 6 条，取代上面「读一批 90 秒」的经验数） ----------
// 设计师真跑量到的：3 章 650 字读 30 秒、10 章 5300 字读 95 秒、两个单元各四千多字读 70 + 120 秒
export const READ_BASE_SEC = 25; // 读书每次调用：25 秒 + 每千字 18 秒，最多 150 秒
export const READ_PER_K_SEC = 18;
export const READ_MAX_SEC = 150;
export const BIBLE_BASE_SEC = 20; // 整理档案：min(原来的算法, 20 + 每章 3 秒)
export const BIBLE_PER_CHAPTER_SEC = 3;

// 读一次（一段原文 chars 字）大约多少秒
export function readCallSec(chars) {
  return Math.min(READ_MAX_SEC, READ_BASE_SEC + (READ_PER_K_SEC * Math.max(0, Number(chars) || 0)) / 1000);
}
// 一个单元要读多久：切段的一段一段读（每段一次调用）
export function unitCallCount(unit) {
  return unit?.split ? Math.max(1, Math.ceil((Number(unit.chars) || 0) / 8000)) : 1;
}
export function unitSec(unit, { perCall = null } = {}) {
  const n = unitCallCount(unit);
  if (perCall != null) return n * perCall;
  return n * readCallSec((Number(unit?.chars) || 0) / n);
}
// 几件事各要 secs[i] 秒：前 serial 件一件一件做，之后 conc 件一起做（谁先空下来谁接下一件）→ 一共多少秒
export function poolSeconds(secs, { conc = 4, serial = 0 } = {}) {
  const list = (secs || []).map((x) => Math.max(0, Number(x) || 0));
  const s = Math.min(list.length, Math.max(0, serial));
  let t = 0;
  for (let i = 0; i < s; i++) t += list[i];
  const free = Array(Math.max(1, conc)).fill(0);
  for (let i = s; i < list.length; i++) {
    let k = 0;
    for (let j = 1; j < free.length; j++) if (free[j] < free[k]) k = j;
    free[k] += list[i];
  }
  return t + Math.max(...free);
}
// 整理档案大约多少秒：min(原来的算法, 20 + 每章 3 秒)
export function bibleEstimateSec(chapterCount, { conc = 4, per = SEC_STEP_CALL, people = null } = {}) {
  const n = Math.max(1, Number(chapterCount) || 1);
  return Math.min(bibleSeconds(bibleCallPlan(n, { people }), { conc, per }), BIBLE_BASE_SEC + BIBLE_PER_CHAPTER_SEC * n);
}

// 读这些章（带 chars）一共要调几次、大约多少秒（/api/estimate 和通读任务的 etaSec 用同一套）
// perRead / perStep 只给演示模式用（每次调用按固定秒数）
export function estimateRead(chapters, { conc = 4, serial = 6, perRead = null, perStep = null } = {}) {
  const units = packUnits(chapters || []);
  const cardCalls = units.reduce((k, u) => k + unitCallCount(u), 0);
  const n = (chapters || []).length;
  const plan = bibleCallPlan(n);
  const bibleCalls = plan.peopleBatches + plan.arcCalls + plan.book + plan.merge;
  const readSec = poolSeconds(units.map((u) => unitSec(u, { perCall: perRead })), { conc, serial });
  const bibleSec = perStep != null ? bibleSeconds(plan, { conc, per: perStep }) : bibleEstimateSec(n, { conc });
  return { units: units.length, cardCalls, bibleCalls, calls: cardCalls + bibleCalls, readSec, bibleSec, sec: Math.round(readSec + bibleSec) };
}

// 秒数 → 给编剧看的话：「大约 5 分钟」「大约 1 小时」「大约 1 个半小时」
export function durationText(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (s < 60) return '不到 1 分钟';
  const min = Math.round(s / 60);
  if (min < 50) return `大约 ${min} 分钟`;
  const half = Math.round(s / 1800); // 以半小时为单位
  const h = Math.floor(half / 2);
  if (half % 2 === 0) return `大约 ${h} 小时`;
  return h ? `大约 ${h} 个半小时` : '大约半小时';
}

// ---------- 并发 ----------
// 先顺序跑前 serial 个，之后 conc 个一起跑。每开始一个之前调 before()（暂停/取消在这里生效）。
// fn 抛错 → 不再开始新的，等手上的跑完再把第一个错误抛出来
export async function runPool(items, { conc = 4, serial = 0, before = async () => {} } = {}, fn) {
  const list = [...(items || [])];
  let i = 0;
  let err = null;
  for (; i < Math.min(serial, list.length); i++) {
    await before(list[i], i);
    await fn(list[i], i);
  }
  const workers = [];
  const n = Math.max(1, Math.min(conc, list.length - i));
  for (let w = 0; w < n; w++) {
    workers.push(
      (async () => {
        while (!err && i < list.length) {
          const k = i++;
          try {
            await before(list[k], k);
            if (err) return;
            await fn(list[k], k);
          } catch (e) {
            if (!err) err = e;
          }
        }
      })(),
    );
  }
  await Promise.all(workers);
  if (err) throw err;
}

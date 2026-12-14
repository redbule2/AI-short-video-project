// 给流水线（纯段落）：规格 9.B。每集一个 docx（只有段落，没有表格）+ 一份合起来的 txt（文字和 docx 完全一样）。
// 12-14（开发规范第 1 条）：照流水线自己的写法写、自己的认法查——一集排成 公用/核心.js 的剧本（段头、正文、备注），
// 哪些名字认得成台词用它的 parseLine，段落和 Word 用它的 scriptToParas、writeDocx，和流水线各页、剧本读写.js 是同一份，不另写一套。
import { Core } from '../lib/core.mjs';
import { cleanText } from './docx-write.mjs';
import { parseLines } from '../../js/core/scriptfmt.js';
import { safeName, rangeTag } from './model.mjs';

// 这些词当名字，流水线读得进去，意思就乱了（「旁白：」是旁白那一行，「正文」「备注」是分节，别的它本来就不认成台词）
const RESERVED = new Set(['字幕', '音效', '旁白', '场景', '人物', '梗概', '正文', '备注']);
const PUNCT_OR_SPACE = /[\s\p{P}\p{S}]/u;

// 流水线认得的角色名：「名字：台词」照流水线自己的认法（核心.js parseLine）读回来还是这个名字——1–12 个字，
// 不以「远景」「特写」「字幕」「备注」这类词结尾（以前这里自己列了 9 个，「李远景」这样的名字写成台词，流水线读回来是一行认不出的字）；
// 另外不带空格标点、不是上面那几个词
export function pipelineNameOk(name) {
  const s = String(name || '');
  if (!s || PUNCT_OR_SPACE.test(s) || RESERVED.has(s)) return false;
  const back = Core.parseLine(s + '：好');
  return !!back && back.who === s;
}

// 一行字：去掉 Word 里放不进去的控制字符（txt 和 docx 才一字不差），换行并成空格
const one = (s) => cleanText(s).replace(/[\r\n]+/g, ' ').trim();
const noBar = (s) => one(s).replace(/[｜|]/g, '·');
// 人物说明里不要出现会把「人物：」那一行拆乱的符号
const cleanDesc = (s) => one(s).replace(/[（）()、；;：:]/g, '，').replace(/\s+/g, '').replace(/，{2,}/g, '，').replace(/^，|，$/g, '');

export function segName(no) {
  return `第${no}-1段`;
}

function hintOf(ln) {
  const bits = [];
  if (ln.voice === 'OS') bits.push('内心');
  if (ln.voice === 'VO') bits.push('画外');
  if (ln.how) bits.push(noBar(ln.how).replace(/[（）()：:]/g, ''));
  return bits.filter(Boolean).join('，');
}

function findChar(characters, name) {
  return characters.find((c) => c.name === name) || characters.find((c) => (c.aliases || []).includes(name)) || null;
}

// 人物身份：截到第一个逗号 / 顿号 / 句号（以及分号、冒号、括号这类会断开一句的地方）为止，最多 12 个字。
// 第一截就超过 12 个字的不硬切（硬切会留半截话），这时不写身份（规格 17.7 第 4 条）。
const ID_MAX = 12;
export function identityShort(s) {
  const first = one(s).split(/[，,、。；;：:（）()！？!?…]/u).map((x) => x.trim()).find(Boolean) || '';
  const t = cleanDesc(first);
  if (!t) return '';
  return Array.from(t).length <= ID_MAX ? t : '';
}

function personText(characters, name) {
  if (name === '旁白') return '旁白';
  const c = findChar(characters, name);
  let d = '';
  if (c && String(c.look || '').trim()) d = cleanDesc(c.look);
  else if (c && String(c.identity || '').trim()) d = identityShort(c.identity);
  return d ? `${name}（${d}）` : name;
}

// 一集 → { seg, doc（核心.js 的剧本）, paras（它排好的段落）, lines: [{ text, style }], warnings }
// lines 是 paras 逐段拼出来的字：合起来的 txt、预览都用它，和 Word 里的一字不差
export function pipelineEpisode(e, m) {
  const warnings = [];
  const body = [];
  const speakers = [];
  const badNames = new Set();
  let usesVo = false;

  e.scenes.forEach((sc, i) => {
    if (i > 0) {
      const bits = [sc.io, sc.place, sc.time].map(noBar).filter(Boolean);
      body.push('△ （转场）' + bits.join(' '));
    }
    for (const b of sc.beats || []) {
      for (const ln of parseLines(b.text)) {
        const t = one(ln.text);
        if (ln.type === 'note') continue;
        if (!t) continue;
        if (ln.type === 'action') body.push('△ ' + t);
        else if (ln.type === 'subtitle') body.push('字幕：' + t);
        else if (ln.type === 'sfx') body.push('音效：' + t);
        else if (ln.type === 'vo') { body.push('旁白：' + t); usesVo = true; }
        else if (ln.type === 'dialog') {
          if (!pipelineNameOk(ln.who)) {
            badNames.add(ln.who);
            body.push(`△ ${noBar(ln.who)}说：${t}`);
            continue;
          }
          if (!speakers.includes(ln.who)) speakers.push(ln.who);
          const hint = hintOf(ln);
          body.push(hint ? `${ln.who}（${hint}）：${t}` : `${ln.who}：${t}`);
        }
      }
    }
  });

  // 人物：说台词的人（按出场顺序）+ 大纲里的人；用到旁白就加上「旁白」
  const people = [...speakers];
  for (const n of e.planPeople || []) {
    if (people.includes(n)) continue;
    if (!pipelineNameOk(n)) { badNames.add(n); continue; }
    people.push(n);
  }
  if (usesVo) people.push('旁白');

  const scenes = [];
  e.scenes.forEach((sc, i) => {
    const s = `${noBar(sc.time)}｜${noBar(sc.io)}｜${noBar(sc.place)}`;
    if (!one(sc.time) || !one(sc.io) || !one(sc.place)) warnings.push(`第 ${e.no} 集场 ${i + 1} 没写全时间、内外、地点，流水线那边可能认不出这一场`);
    if (!scenes.includes(s)) scenes.push(s);
  });
  for (const n of badNames) warnings.push(`第 ${e.no} 集里「${n}」不像人名，流水线认不出，那几行改成了「△ ${n}说：……」`);
  if (!body.length) warnings.push(`第 ${e.no} 集正文是空的`);

  // 排成流水线的剧本：标题「第N-1段｜集名」、段头三行、正文、备注
  const doc = Core.newScriptDoc(`${e.no}-1`, noBar(e.title) || `第${e.no}集`);
  const [head, main, notes] = doc.sections.map((s) => s.blocks);
  head.push(Core.blk(`场景：${scenes.join('；')}`), Core.blk(`人物：${people.map((n) => personText(m.characters, n)).join('、')}`), Core.blk(`梗概：${one(e.core)}`));
  for (const t of body) main.push(Core.blk(t));
  notes.push(Core.blk(`${m.mmdd} 从小说改编导出；接上段：${one(e.pickup) || '无'}；引下段：${one(e.hook) || '无'}`));
  const paras = Core.scriptToParas(doc);
  const lines = paras.map((p) => ({ text: p.r.map((r) => r[0]).join(''), style: p.s }));
  return { seg: segName(e.no), doc, paras, lines, warnings };
}

// 一集的 docx：核心.js 写（流水线自己的样式、页眉、页脚）
async function episodeDocx(built, m) {
  const u8 = await Core.writeDocx(built.paras, { header: `${m.title} · ${built.seg} · 剧本`, title: `${m.title} · ${built.seg}` });
  return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
}

// 全部 → { files: [{ rel, buffer|text }], text, warnings }
// rel 是相对导出目录的路径（正斜杠）；合在一起的 txt 排在第一个（文件不止一个，界面不下载，说清都在导出文件夹里）
export async function buildPipeline(m) {
  const files = [];
  const parts = [];
  const warnings = [];
  for (const e of m.episodes) {
    const built = pipelineEpisode(e, m);
    warnings.push(...built.warnings);
    parts.push(built.lines.map((l) => l.text).join('\n'));
    files.push({ rel: `流水线/${built.seg}/${built.seg}_剧本.docx`, buffer: await episodeDocx(built, m) });
  }
  const text = parts.join('\n\n') + '\n';
  files.unshift({ rel: `${safeName(m.title)}_${rangeTag(m.from, m.to)}_流水线.txt`, text });
  return { files, text, warnings };
}

// 预览：前 max 集的文字
export function pipelinePreviewText(m, { max = 2 } = {}) {
  const parts = m.episodes.slice(0, max).map((e) => pipelineEpisode(e, m).lines.map((l) => l.text).join('\n'));
  return parts.join('\n\n') + '\n';
}

// 够用的 docx 生成小工具（规格第 9 节末尾）。只用 Node 内置 + lib/zip.mjs（打包、解包走 公用/核心.js，12-14 起是异步的）。
//
// 用法：
//   const d = doc({ title, sections: [{ header: [p(...)], footer: [p(...)], children: [p(...), table(...)] }] });
//   const buf = await d.toBuffer();
// 构件都返回 XML 字符串（cell 返回一个小对象，交给 table 排）：
//   run(text, { size: 10.5（磅）, bold, color: 'B8392A', font, italic })
//   p(runs, { style, align, before, after, line（twips，行距「最小值」）, lineRule, keepNext, keepLines, outline,
//             indent: { left, right, hanging, firstLine }, tabs: [{ pos, val }], border: { bottom: { sz, color } },
//             pageBreakBefore, markSize })
//   table({ widths: [twips], indent, margins: { top, bottom, left, right }, rows: [ { cells: [cell], cantSplit } | [cell] ] })
//   cell(children, { shade, vMerge: 'restart'|'continue', gridSpan, borders: { top: { sz, color } … }, margins, align, vAlign })
//   bookmark(name, runs) / linkTo(name, runs) / field('PAGE'|'NUMPAGES', runOpts)
// 尺寸：缩进、段距、行距、列宽都是 twips（1/20 磅）；字号给「磅」，写进 w:sz 时换成半磅（10.5 → 21）。
// 另外导出 checkDocx(buf)（异步）：拆开 zip 自查（良构、登记的部件都在、书签和内部链接对得上），导出接口和测试都用。
import { writeZip, readZip } from '../lib/zip.mjs';

export const FONT = '微软雅黑';
export const PAGE = { w: 11906, h: 16838, top: 1304, bottom: 1134, left: 1134, right: 1134, header: 680, footer: 567 };

const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// ---------- 转义 ----------
// XML 1.0 不许出现的控制字符、落单的代理项一律去掉（剧本里偶尔会粘进来）
const BAD_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export function cleanText(s) {
  return String(s ?? '').replace(BAD_XML_CHARS, '');
}
export function esc(s) {
  return cleanText(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
const attr = esc;

const halfPt = (pt) => Math.round(Number(pt) * 2);
const tw = (n) => Math.round(Number(n) || 0);

// ---------- 文字 ----------
function rPr({ size, bold, color, font, italic } = {}) {
  let x = '';
  const f = font || FONT;
  x += `<w:rFonts w:ascii="${attr(f)}" w:hAnsi="${attr(f)}" w:eastAsia="${attr(f)}" w:cs="${attr(f)}"/>`;
  if (bold) x += '<w:b/><w:bCs/>';
  if (italic) x += '<w:i/><w:iCs/>';
  if (color) x += `<w:color w:val="${attr(color)}"/>`;
  if (size) x += `<w:sz w:val="${halfPt(size)}"/><w:szCs w:val="${halfPt(size)}"/>`;
  return `<w:rPr>${x}</w:rPr>`;
}

// 一段文字；里面的 \n 变成换行、\t 变成制表符
export function run(text, opts = {}) {
  const parts = cleanText(text).split(/(\n|\t)/);
  let body = '';
  for (const s of parts) {
    if (s === '\n') body += '<w:br/>';
    else if (s === '\t') body += '<w:tab/>';
    else if (s) body += `<w:t xml:space="preserve">${esc(s)}</w:t>`;
  }
  return `<w:r>${rPr(opts)}${body}</w:r>`;
}

export function tab(opts = {}) {
  return `<w:r>${rPr(opts)}<w:tab/></w:r>`;
}

function joinRuns(runs) {
  if (runs == null) return '';
  if (Array.isArray(runs)) return runs.map(joinRuns).join('');
  return String(runs);
}

// ---------- 段落 ----------
export function p(runs, opts = {}) {
  let ppr = '';
  if (opts.style) ppr += `<w:pStyle w:val="${attr(opts.style)}"/>`;
  if (opts.keepNext) ppr += '<w:keepNext/>';
  if (opts.keepLines) ppr += '<w:keepLines/>';
  if (opts.pageBreakBefore) ppr += '<w:pageBreakBefore/>';
  if (opts.border) {
    let b = '';
    for (const side of ['top', 'left', 'bottom', 'right']) {
      const s = opts.border[side];
      if (s) b += `<w:${side} w:val="${attr(s.val || 'single')}" w:sz="${tw(s.sz || 4)}" w:space="${tw(s.space ?? 1)}" w:color="${attr(s.color || 'auto')}"/>`;
    }
    if (b) ppr += `<w:pBdr>${b}</w:pBdr>`;
  }
  if (opts.tabs && opts.tabs.length) {
    ppr += '<w:tabs>' + opts.tabs.map((t) => `<w:tab w:val="${attr(t.val || 'left')}" w:pos="${tw(t.pos)}"/>`).join('') + '</w:tabs>';
  }
  if (opts.before != null || opts.after != null || opts.line != null) {
    let s = '';
    if (opts.before != null) s += ` w:before="${tw(opts.before)}"`;
    if (opts.after != null) s += ` w:after="${tw(opts.after)}"`;
    if (opts.line != null) s += ` w:line="${tw(opts.line)}" w:lineRule="${attr(opts.lineRule || 'atLeast')}"`;
    ppr += `<w:spacing${s}/>`;
  }
  if (opts.indent) {
    const i = opts.indent;
    let s = '';
    if (i.left != null) s += ` w:left="${tw(i.left)}"`;
    if (i.right != null) s += ` w:right="${tw(i.right)}"`;
    if (i.hanging != null) s += ` w:hanging="${tw(i.hanging)}"`;
    else if (i.firstLine != null) s += ` w:firstLine="${tw(i.firstLine)}"`;
    ppr += `<w:ind${s}/>`;
  }
  if (opts.align) ppr += `<w:jc w:val="${attr(opts.align === 'justify' ? 'both' : opts.align)}"/>`;
  if (opts.outline != null) ppr += `<w:outlineLvl w:val="${tw(opts.outline)}"/>`;
  if (opts.markSize) ppr += rPr({ size: opts.markSize });
  // pPr 总是写出来（哪怕是空的）：doc() 要往段落的 pPr 里塞分节符
  return `<w:p><w:pPr>${ppr}</w:pPr>${joinRuns(runs)}</w:p>`;
}

// ---------- 书签、内部链接、域 ----------
let bookmarkSeq = 0;
export function bookmark(name, runs) {
  const id = ++bookmarkSeq;
  return `<w:bookmarkStart w:id="${id}" w:name="${attr(name)}"/>${joinRuns(runs)}<w:bookmarkEnd w:id="${id}"/>`;
}

export function linkTo(name, runs) {
  return `<w:hyperlink w:anchor="${attr(name)}" w:history="1">${joinRuns(runs)}</w:hyperlink>`;
}

export function field(code, opts = {}) {
  const pr = rPr(opts);
  return `<w:r>${pr}<w:fldChar w:fldCharType="begin"/></w:r>`
    + `<w:r>${pr}<w:instrText xml:space="preserve"> ${esc(code)} \\* MERGEFORMAT </w:instrText></w:r>`
    + `<w:r>${pr}<w:fldChar w:fldCharType="separate"/></w:r>`
    + `<w:r>${pr}<w:t xml:space="preserve">1</w:t></w:r>`
    + `<w:r>${pr}<w:fldChar w:fldCharType="end"/></w:r>`;
}

// ---------- 表格 ----------
export function cell(children, opts = {}) {
  return { kind: 'cell', children, opts };
}

function borderXml(tag, borders) {
  if (!borders) return '';
  let b = '';
  for (const side of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']) {
    const s = borders[side];
    if (s === undefined) continue;
    if (s === null || s === 'none' || s.val === 'nil') b += `<w:${side} w:val="nil"/>`;
    else b += `<w:${side} w:val="${attr(s.val || 'single')}" w:sz="${tw(s.sz || 4)}" w:space="0" w:color="${attr(s.color || 'auto')}"/>`;
  }
  return b ? `<${tag}>${b}</${tag}>` : '';
}

function marXml(tag, m) {
  if (!m) return '';
  let x = '';
  for (const side of ['top', 'left', 'bottom', 'right']) {
    if (m[side] != null) x += `<w:${side} w:w="${tw(m[side])}" w:type="dxa"/>`;
  }
  return x ? `<${tag}>${x}</${tag}>` : '';
}

const NO_BORDERS = { top: null, left: null, bottom: null, right: null, insideH: null, insideV: null };

export function table({ widths, indent = 0, margins, rows, borders }) {
  const total = widths.reduce((a, b) => a + tw(b), 0);
  let x = '<w:tbl><w:tblPr>';
  x += `<w:tblW w:w="${total}" w:type="dxa"/>`;
  if (indent) x += `<w:tblInd w:w="${tw(indent)}" w:type="dxa"/>`;
  // 不用表格样式的边框：表格级一律不画，线只画在单元格上
  x += borderXml('w:tblBorders', borders || NO_BORDERS);
  x += '<w:tblLayout w:type="fixed"/>';
  x += marXml('w:tblCellMar', margins);
  x += '<w:tblLook w:val="0000" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/>';
  x += '</w:tblPr><w:tblGrid>';
  x += widths.map((w) => `<w:gridCol w:w="${tw(w)}"/>`).join('');
  x += '</w:tblGrid>';
  for (const r of rows) {
    const cells = Array.isArray(r) ? r : r.cells;
    const cantSplit = Array.isArray(r) ? true : r.cantSplit !== false;
    x += '<w:tr>';
    if (cantSplit) x += '<w:trPr><w:cantSplit/></w:trPr>';
    let col = 0;
    for (const c of cells) {
      const o = c.opts || {};
      const span = Math.max(1, o.gridSpan || 1);
      const w = widths.slice(col, col + span).reduce((a, b) => a + tw(b), 0);
      col += span;
      let pr = `<w:tcW w:w="${w}" w:type="dxa"/>`;
      if (span > 1) pr += `<w:gridSpan w:val="${span}"/>`;
      if (o.vMerge === 'restart') pr += '<w:vMerge w:val="restart"/>';
      else if (o.vMerge) pr += '<w:vMerge/>';
      pr += borderXml('w:tcBorders', o.borders);
      if (o.shade) pr += `<w:shd w:val="clear" w:color="auto" w:fill="${attr(o.shade)}"/>`;
      pr += marXml('w:tcMar', o.margins);
      if (o.vAlign) pr += `<w:vAlign w:val="${attr(o.vAlign)}"/>`;
      let inner = joinRuns(c.children);
      // 每个单元格至少要有一段
      if (!/<w:p\b/.test(inner)) inner += p([], { align: o.align });
      x += `<w:tc><w:tcPr>${pr}</w:tcPr>${inner}</w:tc>`;
    }
    x += '</w:tr>';
  }
  x += '</w:tbl>';
  return x;
}

// ---------- 整份文件 ----------
function sectPrXml({ headerRid, footerRid }) {
  let x = '<w:sectPr>';
  if (headerRid) x += `<w:headerReference w:type="default" r:id="${headerRid}"/>`;
  if (footerRid) x += `<w:footerReference w:type="default" r:id="${footerRid}"/>`;
  x += '<w:type w:val="nextPage"/>';
  x += `<w:pgSz w:w="${PAGE.w}" w:h="${PAGE.h}"/>`;
  x += `<w:pgMar w:top="${PAGE.top}" w:right="${PAGE.right}" w:bottom="${PAGE.bottom}" w:left="${PAGE.left}" w:header="${PAGE.header}" w:footer="${PAGE.footer}" w:gutter="0"/>`;
  x += '<w:cols w:space="425"/><w:docGrid w:type="lines" w:linePitch="312"/>';
  x += '</w:sectPr>';
  return x;
}

const STYLE_FONTS = `<w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}" w:cs="${FONT}"/>`;

function paraStyle(id, name, { size, bold, color, before, after, line, outline, keepNext = true, align, uiPriority }) {
  let ppr = '';
  if (keepNext) ppr += '<w:keepNext/><w:keepLines/>';
  ppr += `<w:spacing w:before="${before}" w:after="${after}" w:line="${line}" w:lineRule="atLeast"/>`;
  if (align) ppr += `<w:jc w:val="${align}"/>`;
  if (outline != null) ppr += `<w:outlineLvl w:val="${outline}"/>`;
  let rpr = STYLE_FONTS;
  if (bold) rpr += '<w:b/><w:bCs/>';
  if (color) rpr += `<w:color w:val="${color}"/>`;
  rpr += `<w:sz w:val="${halfPt(size)}"/><w:szCs w:val="${halfPt(size)}"/>`;
  return `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>`
    + `<w:uiPriority w:val="${uiPriority}"/><w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
}

function stylesXml() {
  return XML_HEAD
    + `<w:styles xmlns:w="${NS_W}">`
    + `<w:docDefaults><w:rPrDefault><w:rPr>${STYLE_FONTS}<w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>`
    + '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="300" w:lineRule="atLeast"/></w:pPr></w:pPrDefault></w:docDefaults>'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/>'
    + `<w:pPr><w:spacing w:before="0" w:after="60" w:line="380" w:lineRule="atLeast"/></w:pPr><w:rPr>${STYLE_FONTS}<w:color w:val="374151"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>`
    + paraStyle('Title', 'Title', { size: 18, bold: true, color: '111827', before: 0, after: 240, line: 520, uiPriority: 10 })
    + paraStyle('Heading1', 'heading 1', { size: 14, bold: true, color: '111827', before: 240, after: 120, line: 440, outline: 0, uiPriority: 9 })
    + paraStyle('Heading2', 'heading 2', { size: 12, bold: true, color: '111827', before: 200, after: 100, line: 400, outline: 1, uiPriority: 9 })
    + '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>'
    + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/>'
    + '<w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
    + '</w:styles>';
}

function settingsXml() {
  return XML_HEAD
    + `<w:settings xmlns:w="${NS_W}">`
    + '<w:zoom w:percent="100"/><w:defaultTabStop w:val="420"/><w:characterSpacingControl w:val="compressPunctuation"/>'
    + '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>'
    + '</w:settings>';
}

function fontTableXml() {
  return XML_HEAD
    + `<w:fonts xmlns:w="${NS_W}">`
    + `<w:font w:name="${FONT}"><w:altName w:val="Microsoft YaHei"/><w:panose1 w:val="020B0503020204020204"/><w:charset w:val="86"/><w:family w:val="swiss"/><w:pitch w:val="variable"/></w:font>`
    + '</w:fonts>';
}

function isoNow(d = new Date()) {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function coreXml({ title }) {
  const t = isoNow();
  return XML_HEAD
    + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + `<dc:title>${esc(title || '')}</dc:title><dc:creator>小说改编</dc:creator><cp:lastModifiedBy>小说改编</cp:lastModifiedBy>`
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${t}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${t}</dcterms:modified>`
    + '</cp:coreProperties>';
}

function appXml() {
  return XML_HEAD
    + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    + '<Application>AI短视频流水线</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>1.0000</AppVersion>'
    + '</Properties>';
}

function hdrFtrXml(tag, children) {
  let inner = joinRuns(children);
  if (!/<w:p\b/.test(inner)) inner = p([]);
  return XML_HEAD + `<w:${tag} xmlns:w="${NS_W}" xmlns:r="${NS_R}">${inner}</w:${tag}>`;
}

// 往一段的 pPr 末尾塞分节符；最后一个孩子不是段落（比如表格）就补一个空段
function attachSectPr(children, sect) {
  const list = children.slice();
  const last = list.length ? String(list[list.length - 1]) : '';
  if (/^<w:p>/.test(last) && last.includes('</w:pPr>')) {
    const i = last.indexOf('</w:pPr>');
    list[list.length - 1] = last.slice(0, i) + sect + last.slice(i);
  } else {
    list.push(`<w:p><w:pPr>${sect}</w:pPr></w:p>`);
  }
  return list;
}

// sections: [{ header: [段落], footer: [段落], children: [段落/表格], pageBreakBefore }]
// 每一节都从新页开始（nextPage）；同样内容的页眉页脚只存一份部件。
export function doc({ sections, title = '' } = {}) {
  const parts = new Map();   // 部件名 → xml
  const rels = [];           // { id, type, target }
  const overrides = [];      // { part, type }
  const hfCache = new Map(); // xml → rId
  let rid = 0;
  const addRel = (type, target) => { const id = `rId${++rid}`; rels.push({ id, type, target }); return id; };
  addRel('http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', 'styles.xml');
  addRel('http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings', 'settings.xml');
  addRel('http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable', 'fontTable.xml');
  let hN = 0;
  let fN = 0;
  const hf = (kind, children) => {
    if (!children) return null;
    const tag = kind === 'header' ? 'hdr' : 'ftr';
    const xml = hdrFtrXml(tag, children);
    const key = kind + '|' + xml;
    if (hfCache.has(key)) return hfCache.get(key);
    const n = kind === 'header' ? ++hN : ++fN;
    const name = `${kind}${n}.xml`;
    parts.set(`word/${name}`, xml);
    overrides.push({ part: `/word/${name}`, type: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml` });
    const id = addRel(`http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}`, name);
    hfCache.set(key, id);
    return id;
  };

  const list = sections && sections.length ? sections : [{ children: [] }];
  let body = '';
  list.forEach((s, i) => {
    const sect = sectPrXml({ headerRid: hf('header', s.header), footerRid: hf('footer', s.footer) });
    let children = (s.children || []).map(String);
    if (!children.length) children = [p([])];
    if (i < list.length - 1) {
      body += attachSectPr(children, sect).join('');
    } else {
      body += children.join('') + sect;
    }
  });

  const documentXml = XML_HEAD
    + `<w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}"><w:body>${body}</w:body></w:document>`;

  const ctOverrides = [
    { part: '/word/document.xml', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml' },
    { part: '/word/styles.xml', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml' },
    { part: '/word/settings.xml', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml' },
    { part: '/word/fontTable.xml', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml' },
    ...overrides,
    { part: '/docProps/core.xml', type: 'application/vnd.openxmlformats-package.core-properties+xml' },
    { part: '/docProps/app.xml', type: 'application/vnd.openxmlformats-officedocument.extended-properties+xml' },
  ];
  const contentTypes = XML_HEAD
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + ctOverrides.map((o) => `<Override PartName="${o.part}" ContentType="${o.type}"/>`).join('')
    + '</Types>';
  const rootRels = XML_HEAD
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
    + '</Relationships>';
  const docRels = XML_HEAD
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + rels.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"/>`).join('')
    + '</Relationships>';

  // [Content_Types].xml 放第一个；不放文件夹条目
  const entries = [
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'word/document.xml', data: documentXml },
    { name: 'word/styles.xml', data: stylesXml() },
    { name: 'word/settings.xml', data: settingsXml() },
    { name: 'word/fontTable.xml', data: fontTableXml() },
    ...[...parts].map(([name, data]) => ({ name, data })),
    { name: 'word/_rels/document.xml.rels', data: docRels },
    { name: 'docProps/core.xml', data: coreXml({ title }) },
    { name: 'docProps/app.xml', data: appXml() },
  ];
  return {
    entries,
    documentXml,
    toBuffer() { return writeZip(entries); },
  };
}

// ---------- 自查 ----------
// 够用的良构检查：标签配对、属性带引号、没有裸的 & 和 <。返回问题列表（空 = 没问题）。
export function checkXml(xml, name = '') {
  const errs = [];
  const s = String(xml);
  let i = 0;
  const stack = [];
  if (s.charCodeAt(0) === 0xfeff) errs.push(`${name}：开头有 BOM`);
  const ATTR = /^\s+([A-Za-z_][\w.:-]*)\s*=\s*("[^"<]*"|'[^'<]*')/;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    const text = lt < 0 ? s.slice(i) : s.slice(i, lt);
    const amp = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.exec(text);
    if (amp) { errs.push(`${name}：第 ${i + amp.index} 字附近有裸的 &`); break; }
    if (text.includes('>')) { /* 文字里的 > 合法 */ }
    if (lt < 0) break;
    if (s.startsWith('<?', lt)) {
      const e = s.indexOf('?>', lt);
      if (e < 0) { errs.push(`${name}：处理指令没结束`); break; }
      i = e + 2; continue;
    }
    if (s.startsWith('<!--', lt)) {
      const e = s.indexOf('-->', lt);
      if (e < 0) { errs.push(`${name}：注释没结束`); break; }
      i = e + 3; continue;
    }
    if (s[lt + 1] === '/') {
      const m = /^<\/([A-Za-z_][\w.:-]*)\s*>/.exec(s.slice(lt, lt + 200));
      if (!m) { errs.push(`${name}：第 ${lt} 字的结束标签坏了`); break; }
      const top = stack.pop();
      if (top !== m[1]) { errs.push(`${name}：</${m[1]}> 和 <${top || '无'}> 对不上`); break; }
      i = lt + m[0].length; continue;
    }
    const nm = /^<([A-Za-z_][\w.:-]*)/.exec(s.slice(lt, lt + 200));
    if (!nm) { errs.push(`${name}：第 ${lt} 字有裸的 <`); break; }
    let j = lt + nm[0].length;
    const seen = new Set();
    let ok = false;
    for (;;) {
      const rest = s.slice(j, j + 4000);
      const am = ATTR.exec(rest);
      if (am) {
        if (seen.has(am[1])) { errs.push(`${name}：<${nm[1]}> 里属性 ${am[1]} 重复`); }
        seen.add(am[1]);
        const v = am[2].slice(1, -1);
        if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(v)) errs.push(`${name}：<${nm[1]}> 的属性里有裸的 &`);
        j += am[0].length; continue;
      }
      const end = /^\s*(\/?)>/.exec(rest);
      if (end) {
        if (!end[1]) stack.push(nm[1]);
        j += end[0].length; ok = true;
      }
      break;
    }
    if (!ok) { errs.push(`${name}：<${nm[1]}> 的属性没写对（少了引号？）`); break; }
    if (errs.length > 20) break;
    i = j;
  }
  if (!errs.length && stack.length) errs.push(`${name}：<${stack[stack.length - 1]}> 没有关上`);
  return errs;
}

// 拆开一个 docx 自查：zip 能解；每个 xml 部件良构；[Content_Types] 第一个；没有文件夹条目；
// [Content_Types] 和各 .rels 里登记的部件都在；书签和内部链接一一对得上。返回 { ok, errors, files, bookmarks, anchors }
export async function checkDocx(buf) {
  const errors = [];
  let files;
  try { files = await readZip(buf); } catch (e) { return { ok: false, errors: ['zip 解不开：' + e.message], files: new Map() }; }
  const names = [...files.keys()];
  if (names[0] !== '[Content_Types].xml') errors.push('[Content_Types].xml 不是第一个');
  for (const n of names) {
    if (n.endsWith('/')) errors.push(`有文件夹条目：${n}`);
    if (/\.(xml|rels)$/.test(n)) errors.push(...checkXml(files.get(n).toString('utf8'), n));
  }
  const need = ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/settings.xml', 'word/fontTable.xml', 'word/_rels/document.xml.rels', 'docProps/core.xml', 'docProps/app.xml'];
  for (const n of need) if (!files.has(n)) errors.push(`少了 ${n}`);
  const ct = files.get('[Content_Types].xml')?.toString('utf8') || '';
  for (const m of ct.matchAll(/PartName="\/([^"]+)"/g)) if (!files.has(m[1])) errors.push(`[Content_Types] 登记了 ${m[1]}，但文件里没有`);
  for (const n of names) {
    if (!/\.xml$/.test(n) || n === '[Content_Types].xml') continue;
    if (!ct.includes(`PartName="/${n}"`)) errors.push(`${n} 没在 [Content_Types] 里登记`);
  }
  for (const n of names.filter((x) => x.endsWith('.rels'))) {
    const xml = files.get(n).toString('utf8');
    const base = n === '_rels/.rels' ? '' : n.replace(/_rels\/[^/]+\.rels$/, '');
    for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
      const t = /Target="([^"]+)"/.exec(m[0])?.[1];
      if (!t || /TargetMode="External"/.test(m[0])) continue;
      const target = (base + t).replace(/^\//, '');
      if (!files.has(target)) errors.push(`${n} 指向的 ${target} 不在`);
    }
  }
  const docXml = files.get('word/document.xml')?.toString('utf8') || '';
  const docRels = files.get('word/_rels/document.xml.rels')?.toString('utf8') || '';
  for (const m of docXml.matchAll(/r:id="([^"]+)"/g)) {
    if (!docRels.includes(`Id="${m[1]}"`)) errors.push(`document.xml 用到的 ${m[1]} 没登记`);
  }
  const bookmarks = [...docXml.matchAll(/<w:bookmarkStart\b[^>]*w:name="([^"]+)"/g)].map((m) => m[1]);
  const anchors = [...docXml.matchAll(/<w:hyperlink\b[^>]*w:anchor="([^"]+)"/g)].map((m) => m[1]);
  const bmSet = new Set(bookmarks);
  if (bmSet.size !== bookmarks.length) errors.push('有重名的书签');
  for (const a of anchors) if (!bmSet.has(a)) errors.push(`内部链接 ${a} 找不到书签`);
  const starts = [...docXml.matchAll(/<w:bookmarkStart\b[^>]*w:id="(\d+)"/g)].map((m) => m[1]).sort();
  const ends = [...docXml.matchAll(/<w:bookmarkEnd\b[^>]*w:id="(\d+)"/g)].map((m) => m[1]).sort();
  if (starts.join() !== ends.join()) errors.push('书签的开头和结尾对不上');
  return { ok: errors.length === 0, errors, files, bookmarks, anchors };
}

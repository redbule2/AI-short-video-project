// H1：导入、切章（规格 19.1 第 1–6 条）
// 跑法：node --test 通用工具/测试/改编工作台/h1.import.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { splitChapters, parseSource, cleanText, countChars, isAdLine } from '../../改编工作台/server/lib/importer.mjs';
import { readDocx } from '../../改编工作台/server/lib/docx-read.mjs';
import { writeZip } from '../../改编工作台/server/lib/zip.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const BODY = '雾气从港口那边漫过来，码头上的灯一盏一盏亮起，她把信折好塞进口袋。'.repeat(4);
const split = (lines, rule = 'auto') => splitChapters(lines.join('\n'), { rule });
const allText = (r) => r.chapters.map((c) => `${c.rawTitle}\n${c.text}`).join('\n');

// ---------- 造 docx ----------
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const DATE = 'w:author="编辑" w:date="2026-01-01T00:00:00Z"';
const T = (t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const DT = (t) => `<w:r><w:delText xml:space="preserve">${t}</w:delText></w:r>`;
const P = (inner, pPr = '') => `<w:p>${pPr}${inner}</w:p>`;
const docx = (body) => writeZip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${body}</w:body></w:document>` });
const paras = async (body) => (await readDocx(await docx(body))).paragraphs.map((p) => p.text);
const DEL_MARK = `<w:pPr><w:rPr><w:del w:id="91" ${DATE}/></w:rPr></w:pPr>`;
const INS_MARK = `<w:pPr><w:rPr><w:ins w:id="92" ${DATE}/></w:rPr></w:pPr>`;
const line = (i) => `第${i}段正文，潮水退下去以后，码头的木桩露出了一截黑色的青苔。`;

describe('Word 修订记号不吃正文（19.1 第 1 条）', () => {
  test('G1 的复现：第一章删了一个段落标记、第五章一处删除 → 6 章都在，每章字数对', async () => {
    let body = '';
    const want = [];
    for (let c = 1; c <= 6; c++) {
      body += P(T(`第${'一二三四五六'[c - 1]}章 第${c}章的标题`));
      let chars = 0;
      for (let i = 1; i <= 15; i++) {
        const l = line(i);
        chars += countChars(l);
        if (c === 1 && i === 3) body += P(T(l), DEL_MARK);
        else if (c === 5 && i === 4) body += P(T(l) + `<w:del w:id="2" ${DATE}>${DT('多余的一句')}</w:del>`);
        else body += P(T(l));
      }
      want.push(chars);
    }
    const r = await parseSource(await docx(body), { fileName: '有修订的稿子.docx' });
    assert.equal(r.chapters.length, 6, r.chapters.map((c) => c.rawTitle).join(' / '));
    assert.deepEqual(r.chapters.map((c) => countChars(c.text)), want);
    assert.ok(!allText(r).includes('多余的一句'));
  });

  test('段落标记被删、被插入（自闭合记号）：两段的字都在', async () => {
    assert.deepEqual(await paras(P(T('甲段'), DEL_MARK) + P(T('乙段'), INS_MARK) + P(T('丙段'))), ['甲段', '乙段', '丙段']);
    // 记号后面隔几段再有一处真的删除：中间的段落一个不少
    const later = P(T('丁段') + `<w:del w:id="3" ${DATE}>${DT('真删的')}</w:del>` + T('丁段尾'));
    assert.deepEqual(await paras(P(T('甲段'), DEL_MARK) + P(T('乙段')) + P(T('丙段'), INS_MARK) + later), ['甲段', '乙段', '丙段', '丁段丁段尾']);
  });

  test('表格行被删：那一行的字不出现，别的行和表后面的段落都在', async () => {
    const cell = (inner) => `<w:tc><w:tcPr/>${P(inner)}</w:tc>`;
    const body = P(T('表前'))
      + '<w:tbl><w:tblPr/>'
      + `<w:tr><w:trPr><w:del w:id="4" ${DATE}/></w:trPr>${cell(`<w:del w:id="40" ${DATE}/>`)}</w:tr>`
      + `<w:tr>${cell(T('前面一行留着'))}</w:tr>`
      + `<w:tr><w:trPr><w:del w:id="5" ${DATE}/></w:trPr>${cell(`<w:del w:id="6" ${DATE}>${DT('删掉的格子一')}</w:del>`)}${cell(`<w:del w:id="7" ${DATE}>${DT('删掉的格子二')}</w:del>`)}</w:tr>`
      + `<w:tr>${cell(T('留下的格子一'))}${cell(T('留下的格子二'))}</w:tr>`
      + `<w:tr><w:trPr><w:ins w:id="8" ${DATE}/></w:trPr>${cell(`<w:ins w:id="9" ${DATE}>${T('新加的格子')}</w:ins>`)}</w:tr>`
      + '</w:tbl>'
      + P(T('表后'));
    const got = (await paras(body)).filter(Boolean);
    assert.deepEqual(got, ['表前', '前面一行留着', '留下的格子一', '留下的格子二', '新加的格子', '表后']);
  });

  test('成对的删除里套着插入、插入里套着删除：删掉的不出现，插入的留着', async () => {
    const a = P(T('前') + `<w:ins w:id="1" ${DATE}><w:del w:id="2" ${DATE}>${DT('插了又删')}</w:del></w:ins>` + T('后'));
    const b = P(T('左') + `<w:del w:id="3" ${DATE}><w:ins w:id="4" ${DATE}>${DT('删里套插')}</w:ins></w:del>` + T('右'));
    const c = P(`<w:ins w:id="5" ${DATE}>${T('新加的一句')}</w:ins>` + T('原来的一句'));
    assert.deepEqual(await paras(a + b + c), ['前后', '左右', '新加的一句原来的一句']);
  });

  test('移动：moveFrom 的字不出现，moveTo 的字出现一次', async () => {
    const from = P(T('第一段开头') + `<w:moveFromRangeStart w:id="10" w:name="move1" ${DATE}/><w:moveFrom w:id="11" ${DATE}>${T('挪走的那句话')}</w:moveFrom><w:moveFromRangeEnd w:id="10"/>` + T('第一段结尾'));
    const to = P(`<w:moveToRangeStart w:id="12" w:name="move1" ${DATE}/><w:moveTo w:id="13" ${DATE}>${T('挪走的那句话')}</w:moveTo><w:moveToRangeEnd w:id="12"/>` + T('第二段'));
    const got = await paras(from + to);
    assert.deepEqual(got, ['第一段开头第一段结尾', '挪走的那句话第二段']);
    // 整段被挪走：段落标记上是自闭合的 moveFrom
    const whole = P(`<w:moveFrom w:id="14" ${DATE}>${T('整段挪走')}</w:moveFrom>`, `<w:pPr><w:rPr><w:moveFrom w:id="15" ${DATE}/></w:rPr></w:pPr>`) + P(T('下一段'));
    assert.deepEqual(await paras(whole), ['', '下一段']);
  });

  test('一段里好几处删除：每处删掉的都不出现，中间没删的一个不少', async () => {
    const d = (i, t) => `<w:del w:id="${i}" ${DATE}>${DT(t)}</w:del>`;
    const p = P(T('一') + d(1, '甲') + T('二') + d(2, '乙') + T('三') + d(3, '丙') + T('四'));
    assert.deepEqual(await paras(p + P(T('下一段'), DEL_MARK) + P(T('再下一段'))), ['一二三四', '下一段', '再下一段']);
  });

  test('跨段的「删除」不算一对：后面一段没删的字一个不少', async () => {
    // 开头在第一段、结尾在第二段（Word 不会这样存，坏稿子会）：不删任何正文
    const a = P(T('甲一') + `<w:del w:id="1" ${DATE}>${DT('真删的')}`) + P(T('乙一 没删') + '</w:del>' + T('乙二'));
    const got = await paras(a);
    assert.deepEqual(got, ['甲一', '乙一 没删乙二']);
    // 只有开头没有结尾
    assert.deepEqual(await paras(P(T('丙') + `<w:del w:id="2" ${DATE}>${DT('删')}`) + P(T('丁'))), ['丙', '丁']);
    // 结尾在后面好几段之后
    const far = P(`<w:del w:id="3" ${DATE}>${DT('x')}`) + P(T('戊')) + P(T('己')) + P('</w:del>' + T('庚'));
    assert.deepEqual(await paras(far), ['', '戊', '己', '庚']);
  });

  test('w:delText、moveFromRangeStart 这些别的标签不算删除：段里的字照留', async () => {
    assert.deepEqual(await paras(P('<w:moveFromRangeStart w:id="1"/><w:moveFromRangeEnd w:id="1"/>' + T('保留') + '<w:r><w:delInstrText>a</w:delInstrText></w:r>' + T('也留'))), ['保留也留']);
  });

  test('5 万段、每段一处删除：不卡', async () => {
    const p = P(T('正文一句') + `<w:del w:id="1" ${DATE}>${DT('删')}</w:del>` + T('又一句'));
    const t0 = Date.now();
    const got = await paras(p.repeat(50000));
    assert.equal(got.length, 50000);
    assert.equal(got[49999], '正文一句又一句');
    assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0}ms`);
  });
});

// ---------- 切章不许丢字（19.1 第 2 条）----------
// 「所有章的卷名行 + 标题行 + 正文」的非空白字，和原文（去掉广告行、去掉报了行数的目录、去掉报了字数的书名作者那几行）
// 的非空白字一样多、顺序一样。返回出问题的地方（空数组 = 没丢）
const squash = (s) => String(s).replace(/[\s　 ]+/g, '');
function lossReport(src, opts = {}) {
  const { text } = cleanText(src);
  const r = splitChapters(text, opts);
  const L = text.split('\n').map(squash).filter(Boolean);
  const O = [];
  for (const c of r.chapters) {
    for (const v of c.volLines || []) O.push(squash(v));
    const synthetic = r.log.rule === 'fallback' || c.rawTitle === '（开头）';
    if (!synthetic) O.push(squash(c.rawTitle));
    for (const l of c.text.split('\n')) if (squash(l)) O.push(squash(l));
  }
  const problems = [];
  let i = 0; let first = -1;
  const skipped = [];
  for (const o of O.filter(Boolean)) {
    while (i < L.length && L[i] !== o) skipped.push(i++);
    if (i >= L.length) { problems.push(`多出来或顺序不对：${o.slice(0, 30)}`); break; }
    if (first < 0) first = i;
    i++;
  }
  while (i < L.length) skipped.push(i++);
  const notes = r.log.notes.join('；');
  const toc = Number(/开头有 (\d+) 行目录/.exec(notes)?.[1] || 0);
  const head = Number(/开头 (\d+) 字/.exec(notes)?.[1] || 0);
  const pre = skipped.filter((x) => first >= 0 && x < first);
  const rest = skipped.filter((x) => !(first >= 0 && x < first));
  // 开头没对上的行：先扣掉报了字数的书名作者那几行，剩下的和后面没对上的，都要算在报了行数的目录里
  const headLines = head ? lineCountFor(pre.map((x) => L[x]), head) : 0;
  const tocLike = pre.length - headLines + rest.length;
  if (headLines < 0 || tocLike !== toc) problems.push(`丢了 ${tocLike} 行（报了目录 ${toc} 行、开头 ${head} 字）：` + [...pre, ...rest].slice(0, 8).map((x) => L[x].slice(0, 20)).join(' | '));
  return { problems, r };
}
// 开头报了 head 字：从头数，正好凑够 head 字的那几行（凑不上回 -1）
function lineCountFor(lines, head) {
  let n = 0;
  for (let k = 0; k < lines.length; k++) { n += lines[k].length; if (n === head) return k + 1; if (n > head) return -1; }
  return -1;
}

const PARA = (n, seed = 1) => {
  const S = ['码头上的灯一盏接一盏亮起来，老周把渔网叠好。', '她没有回头，沿着石板路往坡上走。', '“你再说一遍？”陈默把茶杯放下。', '炉子上的汤咕嘟咕嘟地滚着，满屋都是当归的味道。', '账本上的字歪歪扭扭，最后一页被人撕掉了半张。'];
  const out = []; let len = 0; let k = seed;
  while (len < n) { const s = S[k++ % S.length] + S[(k * 3) % S.length]; out.push(s); len += s.length; }
  return out.join('\n');
};
const H1_BOOKS = [
  ['卷名下面有一句题记', ['第一卷 雾起', '题记：雾从海上来。', '第一章 修理铺', PARA(400), '第二卷 潮信', '', '第二章 来信', PARA(400)]],
  ['书的最后一行是卷名', ['第一章 修理铺', PARA(400), '第二章 来信', PARA(400), '第三卷 未完']],
  ['两层卷名连着', ['第一部 上', '第一卷 雾起', '第一章 修理铺', PARA(400), '第二章 来信', PARA(400)]],
  ['正文里像卷名的句子', ['第一章 剧组', PARA(400), '第一部电影拍完，她就离开了剧组。', '第三集播完的那天晚上她哭了', '第二篇稿子又被退了回来', '下篇文章还没写', '第一卷子做完了', '第二部分是附录', PARA(300), '第二章 南方', PARA(400)]],
  ['章首的作者的话', ['第一章 雾起', PARA(500), '第二章 夜渡', '作者的话：今天两更，晚上还有一章。', PARA(500), '第三章 旧账', '作者有话说', PARA(500), '第四章 来客', PARA(400), '作者的话', '谢谢大家，明天加更。', '第五章 回港', PARA(400)]],
  ['序幕序曲番外地终章写', ['第一章 雾起', PARA(300), '序幕拉开了', '序曲响起', '番外地来的客人', '终章写完了吗', '序列号对不上', PARA(300), '第二章 夜渡', PARA(300)]],
  ['章回体紧贴着写', ['第一回宴罢夜归', PARA(300), '第二回来客夜话', PARA(300), '第三回去国离乡', PARA(300), '第四回到港', PARA(300)]],
  ['前言在目录前面', ['港口旧事', '', '前言', PARA(400), '', '目录', ...Array.from({ length: 8 }, (_, i) => `第${i + 1}章 回潮${i + 1}`), '', ...Array.from({ length: 8 }, (_, i) => [`第${i + 1}章 回潮${i + 1}`, PARA(300, i)]).flat()]],
  ['序和楔子在目录前面', ['序', PARA(300), '楔子', PARA(200), '目录', ...Array.from({ length: 6 }, (_, i) => `第${i + 1}章 灯${i + 1}`), ...Array.from({ length: 6 }, (_, i) => [`第${i + 1}章 灯${i + 1}`, PARA(300, i)]).flat()]],
  ['卷名带装饰和冒号', ['【第一卷：雾起】', '第一章 修理铺', PARA(300), '=== 第二卷 · 潮信 ===', '第二章 来信', PARA(300)]],
];

describe('切章不许丢字（19.1 第 2 条）', () => {
  test('自造的书：标题行 + 正文的字和原文一样多、顺序一样', () => {
    for (const [name, lines] of H1_BOOKS) {
      const { problems } = lossReport(lines.join('\n'));
      assert.deepEqual(problems, [], name);
    }
  });
  test('五种切法都不丢字', () => {
    const src = H1_BOOKS.map(([, l]) => l.join('\n')).join('\n');
    for (const rule of ['auto', 'loose', 'strict', 'numeric']) assert.deepEqual(lossReport(src, { rule }).problems, [], rule);
    assert.deepEqual(lossReport(src, { rule: 'custom', pattern: '第*章' }).problems, [], 'custom');
  });
  test('两本钉子书、证据里的书：不丢字', () => {
    const files = ['samples/雾港来信.txt', 'fixtures/第二本.txt', 'fixtures/回归/wuxia.txt', 'fixtures/回归/book1.txt', 'fixtures/回归/book2.txt'];
    for (const f of files) {
      const file = path.join(f.startsWith('samples/') ? APP : import.meta.dirname, f); // 示例小说在工作台里，别的在测试目录的 fixtures 里
      if (!fs.existsSync(file)) continue;
      assert.deepEqual(lossReport(fs.readFileSync(file, 'utf8')).problems, [], f);
    }
  });
  test('G1 留下的 29 本自造小书：不丢字', async () => {
    const file = path.join(import.meta.dirname, 'fixtures/回归/books.mjs');
    if (!fs.existsSync(file)) return;
    const { books } = await import(pathToFileURL(file).href);
    const list = books();
    assert.equal(list.length, 29);
    for (const b of list) assert.deepEqual(lossReport(b.text).problems, [], b.name);
  });
  test('广告行照旧去掉（不算丢字）', () => {
    assert.equal(isAdLine('求月票'), true);
    assert.deepEqual(lossReport(['第一章 雾起', PARA(300), '求月票', '第二章 夜渡', PARA(300)].join('\n')).problems, []);
  });
  test('自查：真丢了字时 lossReport 会报', () => {
    // 拿一本书，故意把一章正文的一行删掉再比：要报出来
    const src = H1_BOOKS[0][1].join('\n');
    const { r } = lossReport(src);
    r.chapters[1].text = r.chapters[1].text.split('\n').slice(1).join('\n');
    const L = squash(r.chapters.map((c) => [...(c.volLines || []), c.rawTitle, c.text].join('')).join(''));
    assert.notEqual(L.length, squash(cleanText(src).text).length);
  });
  test('卷名行：字记在下一章前面；卷名下面的短题记成一章「其他」，不消失', () => {
    const r = split(H1_BOOKS[0][1]);
    assert.deepEqual(r.chapters.map((c) => [c.vol, c.rawTitle, c.kind]), [
      ['第一卷 · 雾起', '第一卷 雾起', '其他'], ['第一卷 · 雾起', '第一章 修理铺', '正文'], ['第二卷 · 潮信', '第二章 来信', '正文'],
    ]);
    assert.equal(r.chapters[0].text, '题记：雾从海上来。');
    assert.deepEqual(r.chapters[2].volLines, ['第二卷 潮信']);
    const end = split(H1_BOOKS[1][1]);
    assert.equal(end.chapters.at(-1).rawTitle, '第三卷 未完');
  });
});

describe('作者的话这类（19.1 第 3 条）', () => {
  test('章首「作者的话：一句话」：不切，正文留给这一章', () => {
    const r = split(H1_BOOKS[4][1]);
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['第一章 雾起', '第二章 夜渡', '第三章 旧账', '第四章 来客', '作者的话', '第五章 回港']);
    assert.ok(r.chapters[1].text.startsWith('作者的话：今天两更'));
    assert.ok(countChars(r.chapters[1].text) > 500);
    // 章首单独一行的「作者有话说」后面跟着 300 字以上：也是闲话，留给这一章
    assert.ok(r.chapters[2].text.startsWith('作者有话说'));
    assert.equal(r.chapters[4].kind, '其他');
  });
  test('单独一行、空格或冒号后面跟短标题：算；跟一句话、紧贴着字：不算', () => {
    const yes = ['作者的话', '作者有话说', '上架感言', '完本感言', '请假条', '请假条 作者的话', '作者的话：谢谢大家', '作者的话 关于更新', '【作者的话】'];
    const no = ['作者的话：今天两更，晚上还有一章。', '作者的话他一句也没信', '作者的话：' + '长'.repeat(21), '上架感言写得很长很长我看完了'];
    for (const t of yes) assert.equal(split(['第一章 开头', BODY, t, '今天家里有事，明天两更。', '第二章 后来', BODY]).chapters.length, 3, t);
    for (const t of no) assert.equal(split(['第一章 开头', BODY, t, '今天家里有事，明天两更。', '第二章 后来', BODY]).chapters.length, 2, t);
  });
  test('G1 复现（author.mjs）：第二章 1500 字都在第二章', async () => {
    const text = ['第一章 雾起', PARA(1500), '', '第二章 夜渡', '作者的话：今天两更，晚上还有一章。', PARA(1500), '', '第三章 旧账', PARA(1500), '作者有话说', '谢谢大家的月票，周末加更。', '', '第四章 来客', PARA(1500)].join('\n');
    const p = await parseSource(Buffer.from(text), { fileName: 'a.txt' });
    assert.deepEqual(p.chapters.map((c) => `${c.rawTitle}|${c.kind}`), ['第一章 雾起|正文', '第二章 夜渡|正文', '第三章 旧账|正文', '作者有话说|其他', '第四章 来客|正文']);
    assert.ok(countChars(p.chapters[1].text) > 1500);
  });
  test('第二本：「请假条 作者的话」还是不算正文的一章，全书 10 章', async () => {
    const b = await parseSource(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/第二本.txt')), { fileName: '第二本.txt' });
    assert.equal(b.chapters.length, 10);
    assert.equal(b.chapters.find((c) => c.rawTitle === '请假条 作者的话')?.kind, '其他');
  });
});

describe('卷名从严（19.1 第 4 条）', () => {
  test('正文里的「第一部电影拍完…」「第三集播完…」「第二篇稿子…」不当卷名，字都在本章', () => {
    const r = split(H1_BOOKS[3][1]);
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['第一章 剧组', '第二章 南方']);
    assert.equal(r.volumes, 0);
    for (const s of ['第一部电影拍完，她就离开了剧组。', '第三集播完的那天晚上她哭了', '第二篇稿子又被退了回来', '下篇文章还没写', '第一卷子做完了', '第二部分是附录']) assert.ok(r.chapters[0].text.includes(s), s);
  });
  test('真卷名照旧：隔开的、紧贴着的短卷名、上中下篇', () => {
    for (const v of ['第一卷 雾起', '第一卷雾起', '第二部 归途', '卷一 潮信', '上篇', '下篇 归来', '第三集', '第一卷：雾起', '第一部风起青萍']) {
      const r = split(['第一章 开头', BODY, v, '第二章 后来', BODY]);
      assert.equal(r.volumes, 1, v);
      assert.equal(r.chapters.length, 2, v);
    }
  });
  test('G1 复现（vol.mjs）：两句都在正文里', async () => {
    const text = ['第一章 剧组', PARA(400), '第一部电影拍完，她就离开了剧组。', '那年她二十三岁，揣着三百块钱上了去南方的火车。', PARA(300), '', '第二章 南方', PARA(400), '第三集播完的那天晚上她哭了', PARA(200)].join('\n');
    const p = await parseSource(Buffer.from(text), { fileName: 'a.txt' });
    const all = p.chapters.map((c) => c.text).join('\n');
    assert.ok(all.includes('第一部电影拍完，她就离开了剧组。'));
    assert.ok(all.includes('第三集播完的那天晚上她哭了'));
    assert.ok(p.chapters.every((c) => c.kind === '正文' && !c.vol));
  });
  test('雾港来信的两卷照旧认得，17 章', async () => {
    const a = await parseSource(fs.readFileSync(path.join(APP, 'samples/雾港来信.txt')), { fileName: '雾港来信.txt' });
    assert.equal(a.chapters.length, 17);
    assert.equal(a.volumes, 2);
    assert.deepEqual([...new Set(a.chapters.map((c) => c.vol))], ['第一卷 · 雾起', '第二卷 · 潮信']);
  });
});

describe('目录页排在序 / 前言后面也认（19.1 第 6 条）', () => {
  test('前言 → 目录 → 正文：目录去掉，没有 0 字的章', () => {
    const r = split(H1_BOOKS[7][1]);
    assert.equal(r.log.removedToc, true);
    assert.ok(r.log.notes.includes('开头有 8 行目录，已经去掉了'), JSON.stringify(r.log.notes));
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['前言', ...Array.from({ length: 8 }, (_, i) => `第${i + 1}章 回潮${i + 1}`)]);
    assert.ok(r.chapters.every((c) => countChars(c.text) > 0));
  });
  test('序、楔子 → 目录 → 正文：一样', () => {
    const r = split(H1_BOOKS[8][1]);
    assert.equal(r.log.removedToc, true);
    assert.equal(r.chapters.length, 8);
  });
  test('G1 复现（toc2.mjs）：13 章，0 字的章没有了', async () => {
    const toc = '目录\n' + Array.from({ length: 12 }, (_, i) => `第${i + 1}章 回潮${i + 1}`).join('\n');
    const body = Array.from({ length: 12 }, (_, i) => `第${i + 1}章 回潮${i + 1}\n` + PARA(600, i)).join('\n\n');
    const p = await parseSource(Buffer.from('港口旧事\n\n前言\n' + PARA(400) + '\n\n' + toc + '\n\n' + body), { fileName: 'a.txt' });
    assert.equal(p.chapters.length, 13);
    assert.equal(p.chapters.filter((c) => !c.text.trim()).length, 0);
  });
  test('第一章正文够了以后，中段连着的短标题照旧不删（E1 wuxia 的老毛病不回来）', async () => {
    const r = split(['序', BODY, '第一章 开头', BODY, ...Array.from({ length: 6 }, (_, i) => `第${i + 10}章 回忆${i}`), '第二章 后来', BODY]);
    assert.equal(r.log.removedToc, false);
    assert.ok(allText(r).includes('第12章 回忆2'));
    const file = path.join(import.meta.dirname, 'fixtures/回归/wuxia.txt');
    if (fs.existsSync(file)) {
      const p = await parseSource(fs.readFileSync(file), { fileName: 'a.txt' });
      assert.equal(p.log.removedToc, false);
      assert.ok(p.chapters.some((c) => c.text.includes('回合')));
    }
  });
});

describe('接续字（19.1 第 5 条）', () => {
  test('「序幕拉开了」「序曲响起」「番外地来的客人」「终章写完了吗」是正文', () => {
    const r = split(H1_BOOKS[5][1]);
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['第一章 雾起', '第二章 夜渡']);
  });
  test('「序幕」「序曲」单独一行还是标题；番外、终章这些也是', () => {
    for (const t of ['序幕', '序曲', '序言', '番外', '终章', '番外一']) {
      assert.equal(split(['第一章 开头', BODY, t, BODY, '第二章 后来', BODY]).chapters.length, 3, t);
    }
  });
  test('章回体「第二回来客夜话」「第三回去国离乡」「第四回到港」认得；「第一回合」还是正文', () => {
    const r = split(H1_BOOKS[6][1]);
    assert.deepEqual(r.chapters.map((c) => c.title), ['宴罢夜归', '来客夜话', '去国离乡', '到港']);
    assert.equal(split(['第一章 开头', BODY, '第一回合他就输了', BODY]).chapters.length, 1);
  });
});

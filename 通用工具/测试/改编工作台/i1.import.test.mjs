// I1：导入、切章（规格 20.1 第 1–3 条）
// 跑法：node --test 通用工具/测试/改编工作台/i1.import.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitChapters, cleanText, countChars } from '../../改编工作台/server/lib/importer.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const LINE = '雾港的灯塔在夜里亮着，阿成提着修理箱走过石板路，海风把他的衣角吹得很高。';
const PARA = (n) => Array.from({ length: n }, (_, i) => LINE.slice(i % 10) + LINE.slice(0, i % 10)).join('\n');
const cn = ['一', '二', '三', '四', '五', '六', '七', '八'];
const split = (lines) => splitChapters(cleanText(lines.join('\n')).text, { rule: 'auto' });
const rows = (r) => r.chapters.map((c) => `${c.rawTitle}〔${c.kind}〕${countChars(c.text)}`);
const titles = (r) => r.chapters.map((c) => c.rawTitle);
const tocNote = (r) => r.log.notes.find((n) => /行目录/.test(n)) || '';

// 按章节表（卷名 + 原标题 + 正文）找不到的行；目录和开头书名作者照规格报了数的不算
const strip = (s) => String(s || '').replace(/[\s　·]/g, '');
function lostLines(src, r) {
  const { text } = cleanText(src);
  const pool = r.chapters.map((c) => strip(c.vol) + '\u0001' + strip(c.rawTitle) + '\u0001' + strip(c.text)).join('\u0001');
  return text.split('\n').map((l) => l.trim()).filter((l) => strip(l) && !pool.includes(strip(l)));
}
function unreported(lines) {
  const src = lines.join('\n');
  const r = split(lines);
  const lost = lostLines(src, r);
  const notes = r.log.notes.join('|');
  const tocN = Number((/开头有 (\d+) 行目录/.exec(notes) || [])[1] || 0);
  let pre = Number((/开头 (\d+) 字（书名/.exec(notes) || [])[1] || 0);
  while (lost.length && pre > 0 && countChars(lost[0]) <= pre) { pre -= countChars(lost[0]); lost.shift(); }
  return lost.length <= tocN ? [] : lost;
}

const TOC5 = ['目录', ...cn.slice(0, 5).map((c, i) => `第${c}章 潮${i + 1}`)];
const BODY5 = cn.slice(0, 5).flatMap((c, i) => [`第${c}章 潮${i + 1}`, PARA(8)]);

describe('先认目录，再看「作者的话」（20.1 第 1 条）', () => {
  test('HV1 发现 2：目录后紧跟 ≥300 字的作者的话 → 目录去掉，作者的话成「其他」，正文 5 章', () => {
    const r = split(['雾港小记', ...TOC5, '作者的话', PARA(10), ...BODY5]);
    assert.deepEqual(r.chapters.map((c) => c.kind), ['其他', '正文', '正文', '正文', '正文', '正文']);
    assert.equal(r.chapters[0].rawTitle, '作者的话');
    assert.ok(countChars(r.chapters[0].text) >= 300);
    assert.equal(tocNote(r), '开头有 5 行目录，已经去掉了');
    assert.ok(r.chapters.slice(1).every((c) => countChars(c.text) > 200), '正文没有 0 字的假章');
  });
  test('目录后的作者的话，后面紧跟一章、章首又有一句作者的话：前者成「其他」，后者照旧并进这一章', () => {
    const r = split(['书名', ...TOC5, '作者的话', PARA(10), '第一章 潮1', '作者的话：今天两更', PARA(10), ...BODY5.slice(2)]);
    assert.deepEqual(titles(r), ['作者的话', '第一章 潮1', '第二章 潮2', '第三章 潮3', '第四章 潮4', '第五章 潮5']);
    assert.match(r.chapters[1].text, /^作者的话：今天两更\n/);
  });
  test('目录前有楔子：作者的话离楔子隔着楔子的正文，不降级', () => {
    const r = split(['楔子', PARA(4), ...TOC5, '作者的话', PARA(10), ...BODY5]);
    assert.deepEqual(titles(r), ['楔子', '作者的话', '第一章 潮1', '第二章 潮2', '第三章 潮3', '第四章 潮4', '第五章 潮5']);
  });
  test('19.1 第 3 条原来的例子照旧：章首 ≥300 字并进这一章；章间短的成「其他」；请假条紧跟章标题不丢字', () => {
    let r = split(['第一章 雾起', PARA(10), '第二章 夜渡', '作者有话说', PARA(10), '第三章 旧账', PARA(10)]);
    assert.deepEqual(titles(r), ['第一章 雾起', '第二章 夜渡', '第三章 旧账']);
    assert.match(r.chapters[1].text, /^作者有话说\n/);
    r = split(['第一章 起', PARA(6), '作者的话', '谢谢大家支持，明天加更。', '第二章 承', PARA(6)]);
    assert.deepEqual(rows(r), ['第一章 起〔正文〕216', '作者的话〔其他〕12', '第二章 承〔正文〕216']);
    r = split(['第一章 起', PARA(6), '第二章 承', '请假条', PARA(8), '第三章 转', PARA(4)]);
    assert.deepEqual(rows(r), ['第一章 起〔正文〕216', '第二章 承〔正文〕0', '请假条〔其他〕288', '第三章 转〔正文〕144']);
    r = split(['第一章 起', '作者的话：今天两更', '短短一句正文。', '第二章 承', PARA(6)]);
    assert.deepEqual(rows(r), ['第一章 起〔正文〕0', '作者的话：今天两更〔其他〕7', '第二章 承〔正文〕216']);
  });
});

describe('目录项下面不能有成句的字（20.1 第 2 条）', () => {
  test('HV1 designNotes：长前言后面五个短章（带句号）不是目录，五章和正文都在、不提示去掉目录', () => {
    const lines = ['前言', PARA(6), '第一章 春', '春水绿。', '第二章 夏', '蝉声长。', '第三章 秋', '落叶黄。', '第四章 冬', '雪满山。', '第五章 又春', '燕归来。', '第六章 尾', PARA(5)];
    const r = split(lines);
    assert.deepEqual(titles(r), ['前言', '第一章 春', '第二章 夏', '第三章 秋', '第四章 冬', '第五章 又春', '第六章 尾']);
    assert.equal(tocNote(r), '');
    assert.deepEqual(unreported(lines), []);
  });
  test('微小说：每章一句（不到 50 字），全书都在', () => {
    const lines = cn.flatMap((c, i) => [`第${c}章 夜${i + 1}`, '灯塔熄了，他才想起钥匙在她那里。']);
    const r = split(lines);
    assert.equal(r.chapters.length, 8);
    assert.equal(tocNote(r), '');
  });
  test('目录项下面是引号里的短句（没有句末标点）也不算目录', () => {
    const lines = [...cn.slice(0, 6).flatMap((c, i) => [`第${c}章 潮${i + 1}`, '“走吧”']), '第一章 潮1', PARA(8)];
    const r = split(lines);
    assert.equal(r.chapters.length, 7);
    assert.equal(tocNote(r), '');
  });
  test('真目录照旧去掉：标题下空着、同一行带页码、下一行只有页码或省略号页码、下一行一个短词', () => {
    const cases = {
      空: TOC5,
      同行页码: ['目录', ...cn.slice(0, 5).map((c, i) => `第${c}章 潮${i + 1} ........ ${i * 7 + 1}`)],
      下行页码: ['目录', ...cn.slice(0, 5).flatMap((c, i) => [`第${c}章 潮${i + 1}`, i % 2 ? `${i * 9 + 1}` : `……${i * 9 + 1}`])],
      下行短字: ['目录', ...cn.slice(0, 5).flatMap((c, i) => [`第${c}章 潮${i + 1}`, '修理铺的早晨'])],
    };
    for (const [name, toc] of Object.entries(cases)) {
      const r = split([...toc, ...BODY5]);
      assert.deepEqual(titles(r), ['第一章 潮1', '第二章 潮2', '第三章 潮3', '第四章 潮4', '第五章 潮5'], name);
      assert.match(tocNote(r), /开头有 \d+ 行目录/, name);
      assert.deepEqual(unreported([...toc, ...BODY5]), [], name);
    }
  });
  test('一串里有一项下面成句，就在它前面断开；断开后不够 5 个就不是目录', () => {
    // 前 4 个空的 + 第 5 个下面有句子：前面只有 4 个，不是目录
    const lines = ['第一章 甲', '第二章 乙', '第三章 丙', '第四章 丁', '第五章 戊', '她回来了。', ...BODY5];
    const r = split(lines);
    assert.equal(tocNote(r), '');
    assert.equal(r.chapters.length, 10);
    // 前面一个带句子的序，后面 5 个空的：序留下，5 个去掉
    const r2 = split(['序', '很短的序。', ...TOC5, ...BODY5]);
    assert.deepEqual(titles(r2), ['序', '第一章 潮1', '第二章 潮2', '第三章 潮3', '第四章 潮4', '第五章 潮5']);
    assert.match(r2.chapters[0].text, /很短的序。/);
    assert.equal(tocNote(r2), '开头有 5 行目录，已经去掉了');
  });
});

describe('连着的空卷名都落进章节表（20.1 第 3 条）', () => {
  test('HV1 发现 5：「第一部 雾港」紧跟「第一卷 灯塔」→ vol 用「／」连起来，部名找得到', () => {
    const lines = ['第一部 雾港', '第一卷 灯塔', '第一章 夜', PARA(6), '第二章 雨', PARA(6), '第二部 归来', '第二卷 船', '第三章 风', PARA(6)];
    const r = split(lines);
    assert.deepEqual(r.chapters.map((c) => c.vol), ['第一部 · 雾港／第一卷 · 灯塔', '第一部 · 雾港／第一卷 · 灯塔', '第二部 · 归来／第二卷 · 船']);
    assert.deepEqual(unreported(lines), []);
    assert.equal(r.volumes, 4);
  });
  test('三层连着、书尾两行空卷名、卷名下面有题记：每一行都在章节表里', () => {
    const lines = ['第一部 雾港', '第一卷 灯塔', '第一篇 夜', '第一章 起', PARA(6), '第二部 归来', '第二卷 船', '海上没有路。', '第二章 承', PARA(6), '第三部 尾', '第三卷 空'];
    const r = split(lines);
    assert.deepEqual(r.chapters.map((c) => `${c.vol}｜${c.rawTitle}〔${c.kind}〕`), [
      '第一部 · 雾港／第一卷 · 灯塔／第一篇 · 夜｜第一章 起〔正文〕',
      '第二部 · 归来／第二卷 · 船｜第二卷 船〔其他〕',
      '第二部 · 归来／第二卷 · 船｜第二章 承〔正文〕',
      '第三部 · 尾／第三卷 · 空｜第三卷 空〔其他〕',
    ]);
    assert.deepEqual(unreported(lines), []);
  });
  test('只有一层卷名的书照旧（vol 不带「／」）', () => {
    const r = split(['第一卷 灯塔', '第一章 夜', PARA(6), '第二卷 船', '第二章 雨', PARA(6)]);
    assert.deepEqual(r.chapters.map((c) => c.vol), ['第一卷 · 灯塔', '第二卷 · 船']);
  });
});

describe('不丢字：自带示例、验收用的第二本', () => {
  for (const f of ['samples/雾港来信.txt', 'fixtures/第二本.txt']) {
    test(f, () => {
      // 示例小说在工作台里，第二本在测试目录的 fixtures 里
      const lines = fs.readFileSync(path.join(f.startsWith('samples/') ? APP : import.meta.dirname, f), 'utf8').split(/\r?\n/);
      assert.deepEqual(unreported(lines), []);
    });
  }
});

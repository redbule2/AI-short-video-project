// D1a：导入经得起坏文件（规格 17.3）、拆并章先存章节表再动正文（17.8 第 3 条）、长章名（17.9 第 4 条）
// 跑法：node --test 通用工具/测试/改编工作台/d1a.import.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  compileCustom, splitChapters, parseSource, importToProject, mergePrev, splitChapter, TITLE_MAX,
} from '../../改编工作台/server/lib/importer.mjs';
import { readZip, writeZip } from '../../改编工作台/server/lib/zip.mjs';
import { readDocx, MAX_ENTRY_BYTES, TOO_BIG_MESSAGE } from '../../改编工作台/server/lib/docx-read.mjs';
import { createStore } from '../../改编工作台/server/lib/store.mjs';

const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const BODY = '雨一直没停，街口那盏灯忽明忽暗，她站在檐下数着过去的车。'.repeat(6);

describe('照标题的样子写（compileCustom）', () => {
  const m = (p, line) => compileCustom(p).test(line);
  test('* 是 1–40 个任意字，从行首对起，后面还有字不管', () => {
    assert.equal(m('第*章', '第一章 雨夜'), true);
    assert.equal(m('第*章', '第一百二十三章'), true);
    assert.equal(m('第*章', '第章'), false, '* 至少一个字');
    assert.equal(m('第*章', '  第一章'.trim()), true);
    assert.equal(m('第*章', '这是第一章'), false, '要从行首对起');
    assert.equal(m('第*章', '第' + '一'.repeat(40) + '章'), true);
    assert.equal(m('第*章', '第' + '一'.repeat(41) + '章'), false, '* 最多 40 个字');
    assert.equal(m('第*回', '第三回 夜奔'), true);
    assert.equal(m('卷*', '卷三 雾起'), true);
    assert.equal(m('卷*', '卷'), false);
    assert.equal(m('Chapter *', 'Chapter 12 Fog'), true);
    assert.equal(m('Chapter *', 'Chapter'), false);
    assert.equal(m('  第*章  ', '第二章'), true, '前后空格不算');
    assert.equal(m('*、', '十二、出海'), true);
    assert.equal(m('第*卷*章', '第一卷第三章'), true);
    assert.equal(m('第*卷*章*节', '第一卷第三章第二节 夜'), true);
    assert.equal(m('第**章', '第二章'), true, '连着的 ** 当一个');
  });
  test('别的字一律按字面认（. ( + ^ $ [ 这些）', () => {
    assert.equal(m('第.*章', '第.3章'), true);
    assert.equal(m('第.*章', '第三章'), false, '. 不是「任意字」');
    assert.equal(m('(*)', '(一) 开头'), true);
    assert.equal(m('(*)', '一 开头'), false);
    assert.equal(m('^第*章', '第一章'), false, '^ 是个字');
    assert.equal(m('^第*章', '^第一章'), true);
    assert.equal(m('[*]', '[12] 标题'), true);
    assert.equal(m('第(.+)+章', '第(.+)+章 真有这样的标题'), true);
    assert.equal(m('第(.+)+章', '第二天一早，他出门去了'), false);
    assert.equal(m('a+b', 'aab'), false);
    assert.equal(m('a+b', 'a+b'), true);
    assert.equal(m('第\\d章', '第\\d章'), true);
  });
  test('最多 3 个 *；全是 * 不行；空的不行', () => {
    assert.doesNotThrow(() => compileCustom('第*卷*章*节'));
    assert.throws(() => compileCustom('第*卷*章*节*'), (e) => e.status === 400 && e.code === 'badPattern' && /最多/.test(e.message));
    for (const p of ['*', '**', '***', ' * * ', '*   *']) {
      assert.throws(() => compileCustom(p), (e) => e.status === 400 && e.message === '光有 * 认不出标题，前后加上固定的字，比如 第*章', p);
    }
    for (const p of ['', '   ', null, undefined]) assert.throws(() => compileCustom(p), (e) => e.status === 400, String(p));
    assert.throws(() => compileCustom('第' + '一'.repeat(70)), (e) => e.status === 400);
  });
  test('以前会把服务卡死的输入，现在立刻回话', async () => {
    const buf = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', '回归', 'redos-小说.txt'));
    const rule = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', '回归', 'redos-规则.json'), 'utf8'));
    let t0 = Date.now();
    await parseSource(buf, { fileName: 'x.txt', rule: rule.rule, pattern: rule.pattern });
    assert.ok(Date.now() - t0 < 200, `用了 ${Date.now() - t0} ms`);
    // 更狠的：几千行都差一点对上，3 个 *
    const lines = [];
    for (let i = 0; i < 5000; i++) lines.push('第' + '第'.repeat(50) + '卷');
    lines.push('第一卷第二章第三节', BODY);
    t0 = Date.now();
    const r = splitChapters(lines.join('\n'), { rule: 'custom', pattern: '第*第*第*章' });
    assert.ok(Date.now() - t0 < 3000, `用了 ${Date.now() - t0} ms`);
    assert.ok(r.chapters.length >= 1);
  });
  test('用带 * 的规则真切一本', () => {
    const t = ['书名', '第一回 开张', BODY, '第二回 来客', BODY, '第三回 雨夜', BODY].join('\n');
    const r = splitChapters(t, { rule: 'custom', pattern: '第*回' });
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['第一回 开张', '第二回 来客', '第三回 雨夜']);
    assert.equal(r.chapters[1].title, '来客');
  });
});

describe('docx 解压上限、只解要用的条目', () => {
  const docXml = '<w:document><w:body><w:p><w:r><w:t>第一章 开头</w:t></w:r></w:p><w:p><w:r><w:t>' + '正文。'.repeat(120) + '</w:t></w:r></w:p></w:body></w:document>';
  // 手拼一个 zip：中央目录里记的解开后大小可以撒谎
  function zipWith(entries) {
    const L = []; const C = []; let off = 0;
    for (const e of entries) {
      const comp = e.comp || zlib.deflateRawSync(e.raw);
      const usize = e.usize ?? e.raw.length;
      const nb = Buffer.from(e.name);
      const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(usize >>> 0, 22); lh.writeUInt16LE(nb.length, 26);
      const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(usize >>> 0, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
      L.push(lh, nb, comp); C.push(ch, nb); off += 30 + nb.length + comp.length;
    }
    const cd = Buffer.concat(C); const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
    return Buffer.concat([...L, cd, end]);
  }
  // mb 兆的 0 压成的原始 deflate（一兆一兆地压，测试本身不占几百兆内存）
  const zeros = (mb) => {
    const one = Buffer.alloc(1024 * 1024);
    const parts = [];
    for (let i = 0; i < mb; i++) parts.push(zlib.deflateRawSync(one, { level: 9, finishFlush: zlib.constants.Z_SYNC_FLUSH }));
    return Buffer.concat([...parts, zlib.deflateRawSync(Buffer.alloc(0))]);
  };

  test('上限是 256 MB', () => {
    assert.equal(MAX_ENTRY_BYTES, 256 * 1024 * 1024);
    assert.equal(TOO_BIG_MESSAGE, '这个 Word 文件太大或者坏了，另存成 txt 再导入。');
  });

  test('图片、媒体条目不解（大炸弹放在 media 里也照常导入，内存不涨）', async () => {
    const bomb = zipWith([
      { name: 'word/document.xml', raw: Buffer.from(docXml) },
      { name: 'word/media/big.bin', comp: zeros(300), usize: 300 * 1024 * 1024 },
    ]);
    assert.ok(bomb.length < 2 * 1024 * 1024);
    const rss0 = process.memoryUsage().rss;
    const t0 = Date.now();
    const r = await parseSource(bomb, { fileName: 'bomb.docx' });
    assert.equal(r.type, 'docx');
    assert.ok(Date.now() - t0 < 2000);
    assert.ok(process.memoryUsage().rss - rss0 < 150 * 1024 * 1024, '没把 300 MB 解开');
  });

  test('目录里记的大小超过上限：不解，直接 400', async () => {
    const big = zipWith([{ name: 'word/document.xml', comp: zlib.deflateRawSync(Buffer.from(docXml)), usize: MAX_ENTRY_BYTES + 1 }]);
    await assert.rejects(parseSource(big, { fileName: 'a.docx' }), (e) => e.status === 400 && e.code === 'tooBig' && e.message === TOO_BIG_MESSAGE);
    const z64 = zipWith([{ name: 'word/document.xml', comp: zlib.deflateRawSync(Buffer.from(docXml)), usize: 0xffffffff }]);
    await assert.rejects(parseSource(z64, { fileName: 'a.docx' }), (e) => e.status === 400 && e.code === 'tooBig');
  });

  test('目录里把大小写小了（撒谎）：真解时数着字节，超了就停（12-14 起解压在 公用/核心.js）', async () => {
    const liar = zipWith([{ name: 'word/document.xml', comp: zeros(3), usize: 100 }]);
    await assert.rejects(readDocx(liar, { maxBytes: 1024 * 1024 }), (e) => e.status === 400 && e.code === 'tooBig' && e.message === TOO_BIG_MESSAGE);
    assert.deepEqual((await readDocx(liar)).paragraphs, [], '默认上限（MAX_ENTRY_BYTES）内的照常解：3 MB 的 0 里没有段落');
    // readZip（导出自查用）照 zip 里的顺序全解
    const z = await writeZip({ 'word/document.xml': docXml, 'word/media/a.png': Buffer.alloc(10), 'x.txt': 'x' });
    assert.deepEqual([...(await readZip(z)).keys()], ['word/document.xml', 'word/media/a.png', 'x.txt']);
  });

  test('坏的压缩数据：400，不是 500', async () => {
    const bad = zipWith([{ name: 'word/document.xml', comp: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), usize: 50 }]);
    await assert.rejects(parseSource(bad, { fileName: 'a.docx' }), (e) => e.status === 400);
  });

  test('坏的字符编码换成 �，照常导入', async () => {
    const R = String.fromCharCode(0xfffd);
    // 一段里的字（字符引用由 公用/核心.js 解）
    const para = async (x) => (await readDocx(await writeZip({ 'word/document.xml': `<w:document><w:body><w:p><w:r><w:t>${x}</w:t></w:r></w:p></w:body></w:document>` }))).paragraphs[0].text;
    assert.equal(await para('a&#99999999;b'), `a${R}b`);
    assert.equal(await para('&#x110000;&#xD800;&#0;&#x41;&#65;&#x4E2D;&amp;'), `${R}${R}${R}AA中&`);
    assert.equal(await para('&#99999999999999999999999;'), R);
    assert.equal(await para('&#x1F600;'), '😀');
    const doc = '<w:document><w:body><w:p><w:r><w:t>第一章 开头&#99999999;好</w:t></w:r></w:p><w:p><w:r><w:t>' + '正文。'.repeat(120) + '&#xFFFFFFFFF;</w:t></w:r></w:p></w:body></w:document>';
    const r = await parseSource(await writeZip({ 'word/document.xml': doc }), { fileName: '坏字.docx' });
    assert.equal(r.chapters[0].rawTitle, `第一章 开头${R}好`);
    assert.ok(r.chapters[0].text.endsWith(R));
    assert.equal((await readDocx(await writeZip({ 'word/document.xml': doc }))).paragraphs.length, 2);
  });

  test('OLE 文件（老 .doc 或设了打开密码的 Word）：两种都说（规格 18.1 第 5 条）', async () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(1024)]);
    await assert.rejects(parseSource(ole, { fileName: '加密的稿子.docx' }), (e) => e.status === 400 && e.code === 'encrypted' && e.message === '这个文件可能是老的 .doc，或者设了打开密码。用 Word / WPS 打开，另存为 .docx 或 .txt 再导入。');
    await assert.rejects(parseSource(ole, { fileName: 'A.DOCX' }), (e) => e.code === 'encrypted');
    // .doc 还是原来的提示
    await assert.rejects(parseSource(ole, { fileName: '老的.doc' }), (e) => e.code === 'badType');
    // 不是 OLE 的坏 docx 还是「不完整」
    await assert.rejects(parseSource(Buffer.from('not a zip at all, just text'), { fileName: 'x.docx' }), (e) => e.status === 400 && e.code === 'badFile');
  });
});

describe('长章名（规格 17.9 第 4 条）', () => {
  function book(title5) {
    const L = ['灯下', ''];
    for (let i = 1; i <= 8; i++) {
      L.push(`第${i}章 ${i === 5 ? title5 : '灯下第' + i + '夜'}`, '');
      for (let k = 0; k < 6; k++) L.push(BODY);
      L.push('');
    }
    return L.join('\n');
  }
  test('第 5 章标题 34 字、39 字、60 字：照样认出 8 章，不报章号跳了', async () => {
    for (const n of [34, 39]) {
      const title = '那天夜里她终于把藏在灯塔地基下面三年的那只铁皮盒子挖了出来并且打开了它看见里面'.slice(0, n - 4);
      const r = await parseSource(Buffer.from(book(title)), { fileName: '长标题.txt' });
      const line = `第5章 ${title}`;
      assert.equal(line.length, n);
      assert.equal(r.chapters.length, 8, `${n} 字的标题行`);
      assert.equal(r.chapters[4].rawTitle, line);
    }
    const t60 = '很'.repeat(TITLE_MAX - 4);
    assert.equal(`第5章 ${t60}`.length, 60);
    assert.equal((await parseSource(Buffer.from(book(t60)), { fileName: 'a.txt' })).chapters.length, 8);
    // 61 字的就不算标题了
    assert.equal((await parseSource(Buffer.from(book('很'.repeat(57))), { fileName: 'a.txt' })).chapters.length, 7);
  });
  test('「数字 + 顿号」那种规则保持 30 字', () => {
    const long = '12、' + '他'.repeat(40);
    const t = ['1、开头', BODY, long, BODY, '2、后来', BODY].join('\n');
    const r = splitChapters(t, { rule: 'numeric' });
    assert.equal(r.chapters.length, 2);
    assert.ok(r.chapters[0].text.includes(long));
  });
});

describe('拆章、并章撞上 409：原文一个字不动（规格 17.8 第 3 条）', () => {
  let tmp; let store; let pid;
  before(async () => {
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'd1a-imp-'));
    store = createStore({ dataDir: path.join(tmp, 'data'), trashDir: path.join(tmp, 'trash') });
    const t = ['第一章 甲', BODY, BODY, '第二章 乙', BODY, BODY, '第三章 丙', BODY, BODY, '第四章 丁', BODY, BODY].join('\n');
    const r = await importToProject(store, { buf: Buffer.from(t), fileName: '拆并.txt' });
    pid = r.project.id;
  });
  after(async () => {
    await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // 读章节表之后、存之前，别处改了一次章节（rev 往前走一步）
  function racing() {
    return {
      ...store,
      async getChapters(p) {
        const d = await store.getChapters(p);
        const other = await store.getChapters(p);
        other.chapters[other.chapters.length - 1].title = '别处改的标题' + Date.now();
        await store.saveChapters(p, other, { expectRev: other.rev });
        return d;
      },
    };
  }
  async function snapshot() {
    const ch = await store.getChapters(pid);
    const texts = {};
    for (const c of ch.chapters) texts[c.id] = await store.getChapterText(pid, c.id);
    return { list: ch.chapters.map((c) => ({ id: c.id, chars: c.chars, hash: c.hash })), texts, all: Object.values(texts).join('\n') };
  }

  test('拆章撞 409：原章正文、字数、hash 都不变，后半章没丢', async () => {
    const s0 = await snapshot();
    const cid = s0.list[2].id;
    const off = Math.floor(s0.texts[cid].length / 2);
    await assert.rejects(splitChapter(racing(), pid, cid, { offset: off }), (e) => e.name === 'ConflictError' || e.status === 409);
    const s1 = await snapshot();
    assert.deepEqual(s1.list, s0.list);
    assert.deepEqual(s1.texts, s0.texts);
    assert.equal(s1.all, s0.all);
  });

  test('并章撞 409：上一章没被接上，同一段原文不出现两次', async () => {
    const s0 = await snapshot();
    const cid = s0.list[2].id;
    await assert.rejects(mergePrev(racing(), pid, cid), (e) => e.name === 'ConflictError' || e.status === 409);
    const s1 = await snapshot();
    assert.deepEqual(s1.list, s0.list);
    assert.deepEqual(s1.texts, s0.texts);
  });

  test('没撞上时照常拆、并，全书原文不多不少', async () => {
    const s0 = await snapshot();
    const cid = s0.list[1].id;
    const sp = await splitChapter(store, pid, cid, { offset: 30 });
    const s1 = await snapshot();
    assert.equal(s1.list.length, s0.list.length + 1);
    assert.equal(s1.all.replace(/\s/g, ''), s0.all.replace(/\s/g, ''));
    await mergePrev(store, pid, sp.chapter.id);
    const s2 = await snapshot();
    assert.equal(s2.list.length, s0.list.length);
    assert.equal(s2.all.replace(/\s/g, ''), s0.all.replace(/\s/g, ''));
  });
});

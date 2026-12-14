// 导入：编码、清洗、各种切法、目录页、flags、拆/并/隐藏后的重算、没标题时的兜底
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decodeBuffer, cleanText, splitChapters, parseSource, cnToInt, parseChapterNo,
  importToProject, patchChapter, mergePrev, splitChapter, resplit, previewSplit, searchProject,
} from '../../改编工作台/server/lib/importer.mjs';
import { createStore } from '../../改编工作台/server/lib/store.mjs';
import { writeZip } from '../../改编工作台/server/lib/zip.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const TMP = path.join(TMP_ROOT, `F1-importer-${process.pid}`);

// 用 TextDecoder 反查出一张 GBK 编码表（测试里没有 iconv）
let gbkMap = null;
function encodeGbk(str) {
  if (!gbkMap) {
    gbkMap = new Map();
    const dec = new TextDecoder('gbk');
    for (let a = 0x81; a <= 0xfe; a++) {
      for (let b = 0x40; b <= 0xfe; b++) {
        if (b === 0x7f) continue;
        const ch = dec.decode(Uint8Array.of(a, b));
        if (ch.length === 1 && ch !== '�' && !gbkMap.has(ch)) gbkMap.set(ch, [a, b]);
      }
    }
  }
  const out = [];
  for (const ch of str) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else {
      const bytes = gbkMap.get(ch);
      if (!bytes) throw new Error('GBK 编不了：' + ch);
      out.push(...bytes);
    }
  }
  return Buffer.from(out);
}

const para = (s, n) => Array.from({ length: n }, () => s).join('');
const BODY = para('见夏把信纸翻到背面，凑到台灯底下看了很久，纸上慢慢显出第二行字。', 8); // 约 260 字
const LONGBODY = para('雾港的夜里起了大风，卷帘门被拍得哐哐直响，修理铺里只亮着一盏台灯。', 12);

function novel(n = 6) {
  const lines = ['第一卷 雾起'];
  for (let i = 1; i <= n; i++) lines.push(`第${['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'][i - 1]}章 标题${i}`, `　　${LONGBODY}`);
  return lines.join('\n');
}

describe('解码', () => {
  const text = novel(3);
  test('utf-8', () => {
    const r = decodeBuffer(Buffer.from(text, 'utf8'));
    assert.equal(r.encoding, 'utf-8');
    assert.equal(r.text, text);
  });
  test('utf-8 带 BOM', () => {
    const r = decodeBuffer(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]));
    assert.equal(r.encoding, 'utf-8');
    assert.equal(r.text, text);
  });
  test('gbk → gb18030', () => {
    const r = decodeBuffer(encodeGbk(text));
    assert.equal(r.encoding, 'gb18030');
    assert.equal(r.text, text);
  });
  test('utf-16le 没有 BOM（看 0x00 分布）', () => {
    const r = decodeBuffer(Buffer.from(text, 'utf16le'));
    assert.equal(r.encoding, 'utf-16le');
    assert.equal(r.text, text);
  });
  test('utf-16be 带 BOM', () => {
    const le = Buffer.from(text, 'utf16le');
    const be = Buffer.from(le); be.swap16();
    const r = decodeBuffer(Buffer.concat([Buffer.from([0xfe, 0xff]), be]));
    assert.equal(r.encoding, 'utf-16be');
    assert.equal(r.text, text);
  });
  test('指定编码', () => {
    const r = decodeBuffer(encodeGbk(text), 'gbk');
    assert.equal(r.encoding, 'gb18030');
    assert.equal(r.text, text);
  });
});

describe('清洗', () => {
  test('换行、零宽字符、广告行', () => {
    const zw = String.fromCharCode(0x200b);
    const src = `第一章 开始\r\n正文${zw}一行\r\n求月票！\r\nwww.example.com 最新章节\r\n=========\r\n（本章完）\r\n正文二行\r最后`;
    const r = cleanText(src);
    assert.equal(r.removedLines, 4);
    assert.equal(r.text, '第一章 开始\n正文一行\n正文二行\n最后');
  });
});

describe('中文数字', () => {
  test('cnToInt', () => {
    assert.equal(cnToInt('十'), 10);
    assert.equal(cnToInt('十二'), 12);
    assert.equal(cnToInt('一百零五'), 105);
    assert.equal(cnToInt('两千三百四十五'), 2345);
    assert.equal(cnToInt('一二三'), 123);
    assert.equal(cnToInt('12'), 12);
    assert.equal(cnToInt('一万零一'), 10001);
  });
  test('parseChapterNo', () => {
    assert.equal(parseChapterNo('第十二章 雾'), 12);
    assert.equal(parseChapterNo('Chapter 7'), 7);
    assert.equal(parseChapterNo('3、标题'), 3);
    assert.equal(parseChapterNo('序章'), null);
  });
});

describe('切章规则', () => {
  test('auto：卷、章、特殊章，行长超过 60 不算标题（规格 17.9 第 4 条）', () => {
    const t = [
      '楔子', BODY,
      '第一卷 雾起',
      '第一章 夜班修理铺', BODY,
      '【第2章】没有邮戳的信', BODY,
      '第三章 ' + '很'.repeat(60), BODY,
      '番外 阿婆', BODY,
    ].join('\n');
    const r = splitChapters(t, { rule: 'auto' });
    const names = r.chapters.map((c) => c.rawTitle);
    assert.deepEqual(names, ['楔子', '第一章 夜班修理铺', '【第2章】没有邮戳的信', '番外 阿婆']);
    assert.equal(r.chapters[2].title, '没有邮戳的信');
    assert.equal(r.chapters[0].kind, '楔子');
    assert.equal(r.chapters[1].vol, '第一卷 · 雾起');
    assert.equal(r.chapters[1].title, '夜班修理铺');
    assert.equal(r.chapters[3].kind, '番外');
    assert.equal(r.volumes, 1);
    // 那个太长的「标题」并进了第 2 章正文
    assert.ok(r.chapters[2].text.includes('第三章'));
  });
  test('strict：只认第X章', () => {
    const t = ['序章', BODY, '第一章 甲', BODY, '第1节 乙', BODY, '第二章 丙', BODY].join('\n');
    const r = splitChapters(t, { rule: 'strict' });
    // 「序章」不认了，它那段文字成了「开头」
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['（开头）', '第一章 甲', '第二章 丙']);
    assert.ok(r.chapters[1].text.includes('第1节 乙'));
  });
  test('loose：加上 Chapter N 和 数字标题', () => {
    const t = ['Chapter 1 Fog', BODY, '2、信', BODY, '第三章 灯塔', BODY].join('\n');
    const r = splitChapters(t, { rule: 'loose' });
    assert.deepEqual(r.chapters.map((c) => c.title), ['Fog', '信', '灯塔']);
  });
  test('numeric：只认数字标题', () => {
    const t = ['1', BODY, '2. 第二', BODY, '第三章 不认', BODY].join('\n');
    const r = splitChapters(t, { rule: 'numeric' });
    assert.equal(r.chapters.length, 2);
    assert.ok(r.chapters[1].text.includes('第三章 不认'));
  });
  test('custom：照标题的样子写（带 *）；光有 * 返回 400（规格 17.3 第 2 条）', () => {
    const t = ['@@ 甲', BODY, '@@ 乙', BODY].join('\n');
    const r = splitChapters(t, { rule: 'custom', pattern: '@@*' });
    assert.equal(r.chapters.length, 2);
    // 以前的正则写法现在按字面认：^ 不再是「行首」，一个也认不出，按字数兜底
    assert.equal(splitChapters(t, { rule: 'custom', pattern: '^@@' }).log.rule, 'fallback');
    assert.throws(() => splitChapters(t, { rule: 'custom', pattern: '**' }), (e) => e.status === 400 && /光有 \*/.test(e.message));
    assert.throws(() => splitChapters(t, { rule: 'custom', pattern: '' }), (e) => e.status === 400);
  });
  test('目录页整段丢掉', () => {
    const toc = ['目录', ...Array.from({ length: 8 }, (_, i) => `第${i + 1}章 标题${i + 1}`)];
    const body = Array.from({ length: 8 }, (_, i) => [`第${i + 1}章 标题${i + 1}`, BODY]).flat();
    const r = splitChapters([...toc, ...body].join('\n'), { rule: 'auto' });
    assert.equal(r.log.removedToc, true);
    assert.equal(r.chapters.length, 8);
    assert.ok(r.chapters.every((c) => c.text.length > 100));
  });
  test('没标题：按 3000 字左右在段落边界切', () => {
    const paras = Array.from({ length: 40 }, () => BODY); // 约 10400 字
    const r = splitChapters(paras.join('\n'), { rule: 'auto' });
    assert.equal(r.log.rule, 'fallback');
    assert.ok(r.chapters.length >= 3 && r.chapters.length <= 4, `切成了 ${r.chapters.length} 段`);
    assert.equal(r.chapters[0].title, '第 1 段');
    assert.ok(r.chapters.every((c) => !c.text.startsWith('\n')));
  });
});

describe('docx', () => {
  test('读段落，标题样式当章节候选', async () => {
    const p = (text, style) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
    const doc = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="x"><w:body>${p('序幕', 'Heading1')}${p(BODY)}${p('雾里的灯', 'Heading1')}${p(BODY + ' &amp; 完')}</w:body></w:document>`;
    const buf = await writeZip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'word/document.xml', data: doc }]);
    const r = await parseSource(buf, { fileName: '测试.docx' });
    assert.deepEqual(r.chapters.map((c) => c.title), ['序幕', '雾里的灯']);
    assert.ok(r.chapters[1].text.endsWith('& 完'));
  });
});

describe('章节编辑和搜索（用 store）', () => {
  let store;
  let pid;
  before(async () => {
    await fsp.mkdir(TMP, { recursive: true });
    store = createStore({ dataDir: path.join(TMP, 'data'), trashDir: path.join(TMP, 'trash') });
  });
  after(async () => { await fsp.rm(TMP, { recursive: true, force: true }); });

  test('导入示例小说', async () => {
    const buf = fs.readFileSync(path.join(APP, 'samples', '雾港来信.txt'));
    const out = await importToProject(store, { buf, fileName: '雾港来信.txt' });
    pid = out.project.id;
    assert.equal(out.project.title, '雾港来信');
    assert.equal(out.chapters.count, 17);
    assert.equal(out.chapters.volumes, 2);
    assert.equal(out.chapters.encoding, 'utf-8');
    const ch = await store.getChapters(pid);
    assert.equal(ch.log.removedToc, true);
    const ad = ch.chapters.find((c) => c.title === '上架感言');
    assert.ok(ad.flags.includes('adLike'));
    assert.ok(ad.flags.includes('short'));
    assert.equal(ad.kind, '其他');
    assert.equal(ch.chapters[0].id, 'c0001');
    assert.equal(ch.chapters[0].vol, '第一卷 · 雾起');
    assert.equal(ch.chapters.at(-1).vol, '第二卷 · 潮信');
    const t = await store.getChapterText(pid, 'c0001');
    assert.ok(t.startsWith('雾港这座小城'));
    assert.equal(ch.chapters[0].chars, t.replace(/\s/g, '').length);
  });

  test('隐藏 → no 重算；恢复', async () => {
    let r = await patchChapter(store, pid, 'c0007', { hidden: true });
    assert.equal(r.chapters[6].no, null);
    assert.equal(r.chapters[7].no, 7);
    r = await patchChapter(store, pid, 'c0007', { hidden: false, title: '作者的话' });
    assert.equal(r.chapters[7].no, 8);
    assert.equal(r.chapters[6].title, '作者的话');
  });

  test('拆开 → 新章插在后面，chars/hash 重算', async () => {
    const before = await store.getChapters(pid);
    const text = await store.getChapterText(pid, 'c0002');
    const off = text.indexOf('她拉开卷帘门');
    const r = await splitChapter(store, pid, 'c0002', { offset: off, title: '门外' });
    assert.equal(r.chapters.length, before.chapters.length + 1);
    const nc = r.chapters[2];
    assert.equal(nc.title, '门外');
    assert.equal(nc.no, 3);
    assert.equal(nc.id, `c${String(before.nextId).padStart(4, '0')}`);
    const a = await store.getChapterText(pid, 'c0002');
    const b = await store.getChapterText(pid, nc.id);
    assert.ok(b.startsWith('她拉开卷帘门'));
    assert.equal(r.chapters[1].chars + nc.chars, before.chapters[1].chars);
    assert.notEqual(r.chapters[1].hash, before.chapters[1].hash);
    assert.equal(a + '\n' + b, text);
    // 后面的章 order 往后挪
    assert.deepEqual(r.chapters.map((c) => c.order), r.chapters.map((_, i) => i + 1));
    // 拆出来的章标题没有章号，不影响断号检查
    assert.ok(!r.chapters[3].flags.includes('gapNo'));
  });

  test('并到上一章 → 合回原样', async () => {
    const ch = await store.getChapters(pid);
    const r = await mergePrev(store, pid, ch.chapters[2].id);
    assert.equal(r.chapters.length, ch.chapters.length - 1);
    assert.equal(r.chapters[1].chars, ch.chapters[1].chars + ch.chapters[2].chars);
    const t = await store.getChapterText(pid, 'c0002');
    assert.ok(t.includes('她拉开卷帘门'));
    await assert.rejects(mergePrev(store, pid, 'c0001'), (e) => e.status === 400);
  });

  test('撤销「并到上一章」：拆回来的章用回原来的 id、原标题行，两章的 hash 都和并之前一样（I1）', async () => {
    const ch = await store.getChapters(pid);
    const [prev, cur] = [ch.chapters[3], ch.chapters[4]];
    const tail = await store.getChapterText(pid, cur.id);
    await mergePrev(store, pid, cur.id);
    const merged = await store.getChapterText(pid, prev.id);
    const r = await splitChapter(store, pid, prev.id, { offset: merged.length - tail.length, title: cur.title, restoreId: cur.id, rawTitle: cur.rawTitle, kind: cur.kind });
    assert.equal(r.chapter.id, cur.id);
    assert.equal(r.chapter.rawTitle, cur.rawTitle);
    const after = await store.getChapters(pid);
    assert.equal(after.chapters[4].hash, cur.hash, '拆回来的章内容没变，章节卡还能用');
    assert.equal(after.chapters[3].hash, prev.hash);
    assert.equal(after.nextId, ch.nextId, '没多发新 id');
    // 正在用的 id、没发过的 id 都不认，照常发新的
    const half = async () => Math.floor((await store.getChapterText(pid, prev.id)).length / 2);
    const r2 = await splitChapter(store, pid, prev.id, { offset: await half(), restoreId: ch.chapters[0].id });
    assert.notEqual(r2.chapter.id, ch.chapters[0].id);
    const r3 = await splitChapter(store, pid, prev.id, { offset: await half(), restoreId: 'c9999' });
    assert.notEqual(r3.chapter.id, 'c9999');
  });

  test('章号重复、断号', async () => {
    const t = ['第一章 甲', BODY, '第二章 乙', BODY, '第二章 乙', BODY, '第五章 丁', BODY].join('\n');
    const out = await importToProject(store, { buf: Buffer.from(t), fileName: '重复.txt' });
    const ch = await store.getChapters(out.project.id);
    assert.deepEqual(ch.chapters.map((c) => c.flags.filter((f) => f === 'dupNo' || f === 'gapNo')), [[], [], ['dupNo'], ['gapNo']]);
    assert.ok(ch.chapters.every((c) => c.flags.includes('short')));
  });

  test('搜索：前后各 20 字', async () => {
    const r = await searchProject(store, pid, '潮位表');
    assert.ok(r.total >= 4);
    const h = r.hits[0];
    assert.equal(h.match, '潮位表');
    assert.ok(h.before.length <= 20 && h.after.length <= 20);
    const t = await store.getChapterText(pid, h.chapterId);
    assert.equal(t.slice(h.offset, h.offset + 3), '潮位表');
  });

  test('preview-split 只算不存；resplit 有卡时要 force', async () => {
    const before = await store.getChapters(pid);
    const pv = await previewSplit(store, pid, { rule: 'strict' });
    assert.equal(pv.count, 16);
    assert.equal(pv.sample.length, 11);
    assert.ok(pv.head.length <= 300);
    assert.equal((await store.getChapters(pid)).rev, before.rev);
    await store.saveCard(pid, { chapterId: 'c0001', hash: 'x' });
    await assert.rejects(resplit(store, pid, { rule: 'strict' }), (e) => e.status === 409 && e.code === 'hasCards');
    const r = await resplit(store, pid, { rule: 'strict', force: true });
    assert.equal(r.chapters.length, 16);
    assert.equal(r.chapters[0].id, 'c0001');
    assert.deepEqual(await store.listCardIds(pid), []);
    await assert.rejects(previewSplit(store, pid, { rule: 'custom', pattern: '*' }), (e) => e.status === 400);
    await assert.rejects(previewSplit(store, pid, { rule: 'custom', pattern: '第*卷*章*节*' }), (e) => e.status === 400);
  });
});

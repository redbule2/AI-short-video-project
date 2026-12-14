// F1：导入、切章（规格 18.1 第 1–6 条）
// 跑法：node --test 通用工具/测试/改编工作台/f1.import.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { splitChapters, parseSource, finalizeChapters, countChars, checkReadable } from '../../改编工作台/server/lib/importer.mjs';
import { readDocx, BROKEN_MESSAGE } from '../../改编工作台/server/lib/docx-read.mjs';
import { writeZip } from '../../改编工作台/server/lib/zip.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const BODY = '雾气从港口那边漫过来，码头上的灯一盏一盏亮起，她把信折好塞进口袋。'.repeat(4);
const split = (lines, rule = 'auto') => splitChapters(lines.join('\n'), { rule });
const allText = (r) => r.chapters.map((c) => `${c.rawTitle}\n${c.text}`).join('\n');
// 切完再按导入时的办法算 chars / flags
const finalize = (r) => finalizeChapters(r.chapters.map((c, i) => ({ ...c, id: `c${i}`, chars: countChars(c.text), hidden: false })));

describe('目录页只在书的开头认（18.1 第 1 条）', () => {
  const ROUNDS = ['第一回合，他出拳试探。', '第二回合，对手侧身一让。', '第三回合，两人都没占到便宜。', '第四回合，他的袖子被扯破了。', '第五回合，台下有人吹口哨。', '第六回合下来，台下一片叫好声。'];
  test('正文中段连着六行「第X回合…」：一个字都不删，不报目录', () => {
    const r = split(['第一章 比武', BODY, '擂台上两个人对视了很久。', ...ROUNDS, BODY, '第二章 回城', BODY]);
    assert.equal(r.log.removedToc, false);
    assert.deepEqual(r.log.notes.filter((n) => /目录/.test(n)), []);
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['第一章 比武', '第二章 回城']);
    for (const line of ROUNDS) assert.ok(r.chapters[0].text.includes(line), line);
  });
  test('正文中段一张「第X节 语文」课表：不删；有空格隔开的照旧当标题，0 字的章标「要看一眼」', () => {
    const r = split(['第一章 来信', BODY, '第二章 课表', '那年他读初二。', '第一节 语文', '第二节 数学', '第三节 英语', '第四节 物理', '第五节 体育', '第六节 自习', '他盯着那张表看了很久。' + BODY, '第三章 灯塔', BODY]);
    assert.equal(r.log.removedToc, false);
    const all = allText(r);
    for (const s of ['那年他读初二', '第三节 英语', '他盯着那张表']) assert.ok(all.includes(s), s);
    const list = finalize(r);
    const zero = list.filter((c) => c.chars === 0);
    assert.ok(zero.length >= 4);
    assert.ok(zero.every((c) => c.flags.includes('short')), '0 字的章带 flag（界面上就是「要看一眼」）');
  });
  test('书开头的目录照样去掉，提示写清几行', () => {
    const toc = ['目录', ...Array.from({ length: 6 }, (_, i) => `第${i + 1}章 标题${i + 1}`)];
    const body = Array.from({ length: 6 }, (_, i) => [`第${i + 1}章 标题${i + 1}`, BODY]).flat();
    const r = split([...toc, ...body]);
    assert.equal(r.log.removedToc, true);
    assert.equal(r.chapters.length, 6);
    assert.ok(r.log.notes.includes('开头有 6 行目录，已经去掉了'), JSON.stringify(r.log.notes));
  });
  test('第一章正文够了以后再出现「像目录」的一段：不删', () => {
    const fake = Array.from({ length: 6 }, (_, i) => `第${i + 10}章 回忆${i}`);
    const r = split(['第一章 开头', BODY, ...fake, '第二章 后来', BODY]);
    assert.equal(r.log.removedToc, false);
    assert.ok(allText(r).includes('第12章 回忆2'));
  });
  test('证据里的两本书（E1 wuxia.txt、VA book2.txt）：回合那段都还在', async () => {
    for (const f of ['fixtures/回归/wuxia.txt', 'fixtures/回归/book2.txt']) {
      const file = path.join(import.meta.dirname, f);
      if (!fs.existsSync(file)) continue;
      const p = await parseSource(fs.readFileSync(file), { fileName: 'a.txt' });
      assert.equal(p.log.removedToc, false, f);
      assert.ok(p.chapters.some((c) => c.text.includes('回合')), f);
    }
  });
});

describe('紧贴着字的「第X回 / 节 / 话 / 幕 / 章」从严认（18.1 第 2 条）', () => {
  test('章回体带空格、不带空格都认得出', () => {
    const a = split(['第一回 风雪山神庙', BODY, '第二回 夜奔', BODY]);
    assert.deepEqual(a.chapters.map((c) => c.title), ['风雪山神庙', '夜奔']);
    const b = split(['第一回风雪山神庙', BODY, '第二回林教头夜奔', BODY, '第三回：雪夜', BODY]);
    assert.deepEqual(b.chapters.map((c) => c.rawTitle), ['第一回风雪山神庙', '第二回林教头夜奔', '第三回：雪夜']);
    assert.equal(b.chapters[0].title, '风雪山神庙');
  });
  test('现代文里的句子不切成章', () => {
    const lines = ['第一回合，他出拳。', '第三节课刚下。', '第一章写得不好，他撕了重写。', '第一回见到她的时候，她站在灯塔下面。', '第二话说完他就走了', '第一幕后的灯还亮着', '第三章节已经背熟了', '第五节目是她的独唱'];
    const r = split(['第一章 开头', BODY, ...lines, BODY, '第二章 后来', BODY]);
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['第一章 开头', '第二章 后来']);
    for (const l of lines) assert.ok(r.chapters[0].text.includes(l), l);
  });
  test('紧贴着但超过 20 字、或带句读的不算；隔开的照旧到 60 字', () => {
    const long = '第一回' + '风'.repeat(21);
    const r = split(['第一章 开头', BODY, long, BODY, '第二回「好」', BODY, '第三回 ' + '雪'.repeat(50), BODY]);
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['第一章 开头', '第三回 ' + '雪'.repeat(50)]);
    assert.ok(r.chapters[0].text.includes(long));
  });
  test('strict 规则也一样', () => {
    const r = split(['第一章 开头', BODY, '第一章写得不好，他撕了重写。', BODY, '第二章风起', BODY], 'strict');
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['第一章 开头', '第二章风起']);
  });
  test('VA book1.txt：不再切出 0 字的假章', async () => {
    const file = path.join(import.meta.dirname, 'fixtures/回归/book1.txt');
    if (!fs.existsSync(file)) return;
    const p = await parseSource(fs.readFileSync(file), { fileName: 'a.txt' });
    assert.ok(p.chapters.every((c) => !/回合/.test(c.rawTitle)));
    assert.ok(p.chapters.every((c) => countChars(c.text) > 0));
  });
  test('回归：雾港来信 17 章、第二本 10 章（「请假条 作者的话」还是不算正文）', async () => {
    const a = await parseSource(fs.readFileSync(path.join(APP, 'samples/雾港来信.txt')), { fileName: '雾港来信.txt' });
    assert.equal(a.chapters.length, 17);
    const b = await parseSource(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/第二本.txt')), { fileName: '第二本.txt' });
    assert.equal(b.chapters.length, 10);
    const leave = b.chapters.find((c) => c.rawTitle === '请假条 作者的话');
    assert.ok(leave);
    assert.equal(leave.kind, '其他');
  });
});

describe('序 / 后记 30 字；作者的话这类不算正文（18.1 第 3 条）', () => {
  test('特殊标题 30 字以内才认', () => {
    const ok = '番外 ' + '灯'.repeat(27);
    const bad = '番外 ' + '灯'.repeat(28);
    assert.equal(ok.length, 30);
    const r = split(['第一章 开头', BODY, ok, BODY, bad, BODY]);
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['第一章 开头', ok]);
  });
  test('作者的话 / 作者有话说 / 上架感言 / 请假条：认成「其他」', () => {
    for (const t of ['作者的话', '作者有话说', '上架感言', '请假条', '作者的话：谢谢大家', '请假条 作者的话']) {
      const r = split(['第一章 开头', BODY, t, '今天家里有事，明天两更。', '第二章 后来', BODY]);
      assert.equal(r.chapters.length, 3, t);
      assert.equal(r.chapters[1].kind, '其他', t);
    }
  });
  test('正文句子开头碰巧是「作者的话」：不切', () => {
    const r = split(['第一章 开头', BODY, '作者的话他一句也没信。', BODY]);
    assert.equal(r.chapters.length, 1);
  });
});

describe('不是文字的文件不建书（18.1 第 4 条）', () => {
  const NOT_TEXT = '这个文件看起来不是文字，或者编码认不出来。用记事本打开，另存为 UTF-8 的 txt 再导入。';
  test('随机字节、只有空白的、字太少的：400', async () => {
    for (let i = 0; i < 3; i++) {
      await assert.rejects(parseSource(crypto.randomBytes(50000), { fileName: 'bin.txt' }), (e) => e.status === 400 && e.message === NOT_TEXT);
    }
    await assert.rejects(parseSource(Buffer.from(' \t　　\n  \n'), { fileName: 'blank.txt' }), (e) => e.status === 400 && e.message === '这个文件里没有读得出来的文字。');
    await assert.rejects(parseSource(Buffer.from('一二三四五'), { fileName: 'a.txt' }), (e) => e.status === 400 && e.message === '这个文件里没有读得出来的文字。');
    assert.throws(() => checkReadable('好'.repeat(1000) + '�'.repeat(11)), (e) => e.message === NOT_TEXT, '替换字符超过 1%');
    checkReadable('好'.repeat(1000) + '�'.repeat(10));
    assert.throws(() => checkReadable('好'.repeat(30) + '\u0001'.repeat(31)), (e) => e.message === NOT_TEXT, '能读的不到一半');
  });
  test('GBK / GB18030 / UTF-16 / Big5 的正常小说不误拦', async () => {
    const srcFile = path.join(APP, 'samples/雾港来信.txt');
    const src = fs.readFileSync(srcFile, 'utf8');
    // GBK / GB18030 / Big5：Node 没有编码器，用 PowerShell 的 GetEncoding 另存到临时目录
    if (process.platform === 'win32') {
      const tmp = fs.mkdtempSync(path.join(TMP_ROOT, 'f1-enc-'));
      try {
        const ps = ['936', '54936', '950'].map((cp) => `[IO.File]::WriteAllText('${path.join(tmp, cp + '.txt')}',$t,[Text.Encoding]::GetEncoding(${cp}))`).join(';');
        spawnSync('powershell.exe', ['-NoProfile', '-Command', `$t=[IO.File]::ReadAllText('${srcFile}',[Text.Encoding]::UTF8);${ps}`], { windowsHide: true, timeout: 60000 });
        for (const [cp, enc] of [['936', 'gb18030'], ['54936', 'gb18030'], ['950', 'big5']]) {
          const file = path.join(tmp, cp + '.txt');
          assert.ok(fs.existsSync(file), `PowerShell 没存出 ${cp}`);
          const r = await parseSource(fs.readFileSync(file), { fileName: 'a.txt' });
          assert.equal(r.encoding, enc, cp);
          assert.equal(r.chapters.length, 17, cp);
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(src, 'utf16le')]);
    assert.equal((await parseSource(le, { fileName: 'a.txt' })).chapters.length, 17);
    const noBom = Buffer.from(src, 'utf16le');
    assert.equal((await parseSource(noBom, { fileName: 'a.txt' })).chapters.length, 17);
    const be = Buffer.from(src, 'utf16le'); be.swap16();
    assert.equal((await parseSource(Buffer.concat([Buffer.from([0xfe, 0xff]), be]), { fileName: 'a.txt' })).chapters.length, 17);
    // 英文小说也照常
    assert.equal((await parseSource(Buffer.from('Chapter 1\nIt was a foggy night at the harbour, and the lamps went on one by one.'), { fileName: 'en.txt' })).chapters.length, 1);
  });
});

describe('OLE 文件的提示（18.1 第 5 条）', () => {
  test('D0 CF 11 E0 的 .docx：老 .doc 和设了密码两种都说', async () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(512)]);
    await assert.rejects(parseSource(ole, { fileName: '稿子.docx' }), (e) => e.status === 400 && e.message === '这个文件可能是老的 .doc，或者设了打开密码。用 Word / WPS 打开，另存为 .docx 或 .txt 再导入。');
  });
});

describe('docx 结构坏了直接 400（18.1 第 6 条）', () => {
  const docOf = (paras) => `<w:document><w:body>${paras}</w:body></w:document>`;
  test('很多没闭合的 <w:p>：马上回 400', async () => {
    for (const n of [2000, 16000, 200000]) {
      const buf = await writeZip({ 'word/document.xml': docOf('<w:p><w:r><w:t>雾港</w:t></w:r>'.repeat(n)) });
      const t0 = Date.now();
      await assert.rejects(readDocx(buf), (e) => e.status === 400 && e.code === 'badFile' && e.message === BROKEN_MESSAGE);
      assert.ok(Date.now() - t0 < 500, `${n} 个用了 ${Date.now() - t0} ms`);
    }
    // 没闭合的 <w:del 也一样
    const del = await writeZip({ 'word/document.xml': docOf('<w:del w:id="1"><w:r><w:t>x</w:t></w:r>'.repeat(50000) + '<w:p><w:r><w:t>好</w:t></w:r></w:p>') });
    await assert.rejects(readDocx(del), (e) => e.status === 400 && e.message === BROKEN_MESSAGE);
  });
  test('差 2 个以内照常解析；自己闭合的 <w:p/> 和 <w:pPr> 这类别的标签不算没闭合', async () => {
    const own = await readDocx(await writeZip({ 'word/document.xml': docOf('<w:p/><w:p w:rsidR="1"/><w:p><w:pPr><w:pStyle w:val="a"/></w:pPr><w:r><w:t>丙</w:t></w:r></w:p><w:proofErr/>') }));
    assert.deepEqual(own.paragraphs.map((p) => p.text), ['丙']);
    const r = await readDocx(await writeZip({ 'word/document.xml': docOf('<w:p><w:r><w:t>甲</w:t></w:r></w:p><w:p><w:r><w:t>乙</w:t></w:r>') }));
    assert.equal(r.paragraphs.length, 1);
    const two = await readDocx(await writeZip({ 'word/document.xml': docOf('<w:p><w:r><w:t>甲</w:t></w:r></w:p>' + '<w:p><w:r><w:t>乙</w:t></w:r>'.repeat(2)) }));
    assert.deepEqual(two.paragraphs.map((p) => p.text), ['甲']);
  });
  test('正常的 docx（带修订删掉的字、自己闭合的段落）照常导入', async () => {
    const paras = ['<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>第一章 夜班</w:t></w:r></w:p>', '<w:p/>',
      `<w:p><w:r><w:t>${BODY}</w:t></w:r><w:del w:id="1" w:author="a"><w:r><w:delText>删掉的</w:delText></w:r></w:del></w:p>`,
      '<w:p><w:r><w:t>第二章 来信</w:t></w:r></w:p>', `<w:p><w:r><w:t>${BODY}</w:t></w:r></w:p>`].join('');
    const styles = '<w:styles><w:style w:styleId="1"><w:name w:val="heading 1"/></w:style></w:styles>';
    const r = await parseSource(await writeZip({ 'word/document.xml': docOf(paras), 'word/styles.xml': styles }), { fileName: 'a.docx' });
    assert.equal(r.type, 'docx');
    assert.deepEqual(r.chapters.map((c) => c.rawTitle), ['第一章 夜班', '第二章 来信']);
    assert.ok(!r.text.includes('删掉的'));
  });
});

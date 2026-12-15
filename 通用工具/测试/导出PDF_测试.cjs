'use strict';
/* .agents/skills/annotate-live/pdf.js：本机服务 POST /api/pdf，开看不见的 Edge／Chrome 把写稿页排好的手册打成 PDF（2026-12-07 加）。
   守几样：文件名能存、同名的换成新的、被占着就另起 _2；找浏览器的先后；交来的不对就退回；
   这台电脑上有 Edge 或 Chrome 时真打一份（自己起一个只放底页和样式的小服务），看出来的是不是 PDF */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const ROOT = path.join(__dirname, '..', '..');
const makePdf = require(path.join(ROOT, '.agents', 'skills', 'annotate-live', 'pdf.js'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), '导出PDF测试-'));

test('文件名：去掉存不进的字、不重复 .pdf、空的有个名', () => {
  assert.equal(makePdf.fileName('药膳鸡_第2-2段_6-8'), '药膳鸡_第2-2段_6-8.pdf');
  assert.equal(makePdf.fileName('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j.pdf');
  assert.equal(makePdf.fileName('结尾有点. . '), '结尾有点.pdf');
  assert.equal(makePdf.fileName('已经带了.PDF'), '已经带了.pdf');
  assert.equal(makePdf.fileName(''), '视频提示词.pdf');
  assert.equal(makePdf.fileName('长'.repeat(300)).length, 124);
});

test('找浏览器：先认 ANTOU_BROWSER，再 Edge、Chrome，不重复', () => {
  const list = makePdf.browsers({ ANTOU_BROWSER: 'D:\\x\\b.exe', ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\L' });
  assert.equal(list[0], 'D:\\x\\b.exe');
  const edge = list.findIndex(p => /msedge\.exe$/.test(p)), chrome = list.findIndex(p => /chrome\.exe$/.test(p));
  assert.ok(edge > 0 && chrome > edge);
  assert.equal(new Set(list).size, list.length);
  assert.ok(makePdf.browsers({ ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF' }).every((p, i, a) => a.indexOf(p) === i));
});

test('存：同名的换成新的；那一份被看 PDF 的程序占着，就另起 _2', async () => {
  const dir = tmp(), was = process.env.ANTOU_PDF_DIR;
  process.env.ANTOU_PDF_DIR = dir;
  const fsp = fs.promises, write = fsp.writeFile;
  try {
    const a = await makePdf.save(Buffer.from('%PDF-1'), '甲');
    assert.equal(a, path.join(dir, '甲.pdf'));
    assert.equal(await makePdf.save(Buffer.from('%PDF-2'), '甲'), a);
    assert.equal(fs.readFileSync(a, 'utf8'), '%PDF-2');
    fsp.writeFile = async (file, buf) => { if (file === a) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return write(file, buf); };
    assert.equal(await makePdf.save(Buffer.from('%PDF-3'), '甲'), path.join(dir, '甲_2.pdf'));
    fsp.writeFile = async () => { throw Object.assign(new Error('满了'), { code: 'ENOSPC' }); };
    await assert.rejects(makePdf.save(Buffer.from('x'), '乙'), /满了/);
  } finally {
    fsp.writeFile = write;
    if (was === undefined) delete process.env.ANTOU_PDF_DIR; else process.env.ANTOU_PDF_DIR = was;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('「下载」文件夹读得出来', async () => {
  const dir = await makePdf.downloadsDir();
  assert.ok(path.isAbsolute(dir), dir);
});

test('浏览器的临时资料夹：十分钟以前剩下的扫掉，刚开的、别人的不动', async () => {
  const root = tmp(), old = Date.now() / 1000 - 3600;
  for (const n of [makePdf.PREFIX + 'old', makePdf.PREFIX + 'new', 'other-old']) { fs.mkdirSync(path.join(root, n, 'Crashpad'), { recursive: true }); fs.writeFileSync(path.join(root, n, 'Crashpad', 'a.pma'), 'x'); }
  fs.utimesSync(path.join(root, makePdf.PREFIX + 'old'), old, old);
  fs.utimesSync(path.join(root, 'other-old'), old, old);
  await makePdf.sweep(root, 10 * 60 * 1000);
  assert.deepEqual(fs.readdirSync(root).sort(), [makePdf.PREFIX + 'new', 'other-old']);
  fs.rmSync(root, { recursive: true, force: true });
});

/* 假的请求：handle 只用 req.method、readBody、json */
function call(pdf, { method = 'POST', body = '' } = {}) {
  let limit = 0;
  const readBody = async (req, max) => { limit = max; return Buffer.from(body); };
  return pdf.handle({ method }, {}, new URL('http://x/api/pdf'), { json: (res, v) => v, readBody }).then(v => ({ v, limit }), e => ({ e, limit }));
}

test('交来的不对就退回：只认 POST、要 JSON、要整份文档；没浏览器说清楚', async () => {
  const pdf = makePdf({ PORT: 1, list: () => [] });
  assert.equal((await call(pdf, { method: 'GET' })).e.status, 405);
  const bad = await call(pdf, { body: '不是 JSON' });
  assert.equal(bad.e.status, 400);
  assert.ok(bad.limit >= 50 * 1024 * 1024, '整份文档带着图，别卡太小');
  assert.equal((await call(pdf, { body: JSON.stringify({ html: '<p>半截</p>' }) })).e.status, 400);
  const none = await call(pdf, { body: JSON.stringify({ html: '<!doctype html><p>x</p>' }) });
  assert.equal(none.e.status, 500);
  assert.match(none.e.message, /没找到 Edge 或 Chrome/);
});

const found = makePdf.browsers().filter(p => fs.existsSync(p));
test('真打一份：底页同一个地址，样式取得到，出来的是 PDF', { skip: found.length ? false : '这台电脑上没有 Edge、Chrome' }, async () => {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, rel);
    if (!rel.startsWith('/通用工具/公用/') || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': /\.css$/.test(file) ? 'text/css; charset=utf-8' : /\.html$/.test(file) ? 'text/html; charset=utf-8' : 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const logs = [], mine = () => fs.readdirSync(os.tmpdir()).filter(n => n.startsWith(makePdf.PREFIX));
  try {
    const before = new Set(mine());
    const pdf = makePdf({ PORT: server.address().port, log: m => logs.push(m) });
    const Book = require('../公用/提示词手册.js');
    const doc = Book.html({ text: '【生成目标】\n测试导出。\n【事件脚本】\n镜头1：\n动作：门开了。', project: '测试', seg: '第1段', label: '镜头1', date: '2026-12-07' });
    const buf = await pdf.print(doc, 60000);
    assert.equal(buf.subarray(0, 5).toString(), '%PDF-', logs.join('\n'));
    assert.ok(buf.length > 2000);
    /* 打成的那个浏览器的资料夹马上删了；开不起来的（Claude 里开的 Edge）记崩溃的小程序还占着十几秒，服务开着过 15 秒补删，这里不等 */
    const left = mine().filter(n => !before.has(n)), failed = logs.filter(l => /没打成/.test(l)).length;
    assert.ok(left.length <= failed, '浏览器的临时资料夹打完就删了：' + left.join('、'));
  } finally {
    server.close();
  }
});

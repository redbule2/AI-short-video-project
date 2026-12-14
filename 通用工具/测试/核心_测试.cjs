'use strict';
/* 核心.js 里各页共用的几样：认「标签：内容」、读 DOCX、读文字。写稿页、写稿状态.js 都改用这一份（2026-11-15） */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Core = require('../公用/核心.js');
const PromptDraft = require('../公用/写稿状态.js');

test('空白模板和手挂图的人物句相同，单列的五项音色只留给没挂图的说话人', () => {
  const blank = Core.serializePrompt(Core.promptTemplate());
  assert.ok(blank.includes(Core.pePersonLine('〔称谓〕', '@图片N')));
  assert.match(blank, /〔称谓〕对应@图片N，〔年龄〕，〔一两处外貌〕，〔性格特点〕，〔开口才写嗓音〕。/);
  assert.match(blank, /只有没挂人物图的说话人另起一行写「称谓的音色：年龄感，声线质感，语速，情绪底色，发声习惯」/);
  const line = (script, rest) => Core.pePersonLine('爸爸', '@图片1', { script, timbre: '低沉微哑', ...rest });
  const speech = '动作：爸爸回头。爸爸（压低声音，一口气，重读“我”，轻收）：{我来！}';
  assert.equal(line(speech), '爸爸对应@图片1，〔年龄〕，〔一两处外貌〕，〔性格特点〕，嗓音低沉微哑。');
  assert.match(line('01 爸爸：{我来！}', { timbre: '' }), /，嗓音〔声线质感〕。$/);
  for (const script of ['爸爸回头。', '童爸爸：{我来！}', '唱词：\n01 爸爸：{我来！}']) assert.doesNotMatch(line(script), /嗓音/);
  assert.doesNotMatch(line(speech, { seg: ['爸爸的音色：四十岁，低沉，语速慢，沉稳，咬字重。'] }), /嗓音/);
  assert.equal(Core.pePersonLine('路人', '@图片2', { crowd: true }), '路人对应@图片2，〔共同衣着〕，长相各异。');
  assert.deepEqual(Core.pePersonLine('爸爸', '@图片2', { refs: [line(speech)] }), ['爸爸的〔补充细节〕参考@图片2。', '@图片1、@图片2共同定义爸爸，成片里只有一人。']);
});

test('说法里点重音用的引号和括号不报错，原话单用引号仍报错', () => {
  const issues = line => Core.lintPrompt(Core.parsePrompt('【生成目标】\n甲接话。\n【事件脚本】\n镜头1：' + line)).map(x => x.msg);
  assert.ok(!issues('甲（声音放轻，一口气说完，重读“我”，尾音上扬）：{我来？}').some(m => /圆括号|不用引号/.test(m)));
  assert.ok(issues('甲问“我来？”').some(m => /不用引号/.test(m)));
  assert.ok(issues('甲（往前走）').some(m => /圆括号/.test(m)));
});

test('splitLabel：标签 1–10 个字，只认汉字、字母、/、｜、·', () => {
  const cases = [
    ['风格 ： 写实', { label: '风格', value: ' 写实' }],
    ['风格:写实', { label: '风格', value: '写实' }],
    ['人物/道具｜说明·一：x', { label: '人物/道具｜说明·一', value: 'x' }],
    ['一二三四五六七八九十：x', { label: '一二三四五六七八九十', value: 'x' }],
    ['一二三四五六七八九十一：x', null],   // 11 个字
    ['镜头1：门开了', null],   // 带数字的不算标签
    ['\uF900：兼容汉字', { label: '\uF900', value: '兼容汉字' }],
    ['\uAC00：한국어', null],   // 韩文不算（写稿状态.js 原来那份会认）
    ['\uD842\uDFB7：生僻字', null],   // 基本平面以外的不算
    ['没有冒号', null],
  ];
  for (const [line, want] of cases) assert.deepEqual(Core.splitLabel(line), want, line);
});

test('写稿状态.js 认标签和 核心.js 一样：基础设定一行写回「标签：内容」', () => {
  const text = '【生成目标】\n夜里来人\n\n【基础设定】\n影像风格 : 写实\n\uAC00\uAC01 ： 값\n\n【事件脚本】\n镜头1：门开了。\n';
  const d = PromptDraft.parse(text);
  assert.equal(d.fmt, 'pe');
  const want = ['影像风格 : 写实', '\uAC00\uAC01 ： 값'].map(t => { const f = Core.splitLabel(t); return f ? f.label + '：' + f.value.trim() : t; });
  assert.deepEqual(d.basic, want);
  assert.deepEqual(d.basic, ['影像风格：写实', '\uAC00\uAC01 ： 값']);
  assert.equal(PromptDraft.serialize(d), text);   // 没改就原样写回
});

const docx = body => Core.zip([{ name: 'word/document.xml', data: '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + '</w:body></w:document>' }]);
/* 写稿页拿 DOCX 的字对照着看：段里的换行、制表符去掉，空段不要 */
const paras = async buf => (await Core.readDocx(buf)).map(p => p.text.replace(/[\t\n]/g, '')).filter(s => s.trim());

test('readDocx：制表符、换行、字符引用、空段', async () => {
  const buf = await docx('<w:p><w:r><w:t>甲</w:t><w:tab/><w:t>乙</w:t><w:br/><w:t>丙</w:t></w:r></w:p>'
    + '<w:p></w:p>'
    + '<w:p><w:r><w:t>&#x4E00;&amp;&#20108;</w:t></w:r></w:p>');
  const all = await Core.readDocx(buf);
  assert.deepEqual(all.map(p => p.text), ['甲\t乙\n丙', '', '一&二']);
  assert.deepEqual(await paras(buf), ['甲乙丙', '一&二']);
});

test('readDocx：段里套文本框，外面那段的字不丢', async () => {
  const buf = await docx('<w:p><w:r><w:t>前</w:t></w:r><w:r><w:pict><w:txbxContent><w:p><w:r><w:t>框里</w:t></w:r></w:p></w:txbxContent></w:pict></w:r><w:r><w:t>后</w:t></w:r></w:p>');
  assert.ok((await paras(buf)).some(t => t.includes('前') && t.includes('后')));
});

/* 12-14：小说改编导入 Word 也用这一份读（以前它自己另写了一份解压和读 DOCX），下面几样是为它加的 */
const T = t => '<w:r><w:t xml:space="preserve">' + t + '</w:t></w:r>';
const P = (inner, pPr = '') => '<w:p>' + pPr + inner + '</w:p>';
const texts = async (buf, opt) => (await Core.readDocx(buf, opt)).map(p => p.text);

test('readDocx 修订：删掉的、挪走的字不要，插进来的、挪过来的要；删除没在本段收尾（坏稿子）那一截照留', async () => {
  const del = t => '<w:del w:id="1" w:author="编辑"><w:r><w:t>' + t + '</w:t></w:r></w:del>';
  const delText = t => '<w:del w:id="2"><w:r><w:delText>' + t + '</w:delText></w:r></w:del>';
  const body = P(T('一') + del('删了的') + T('二') + delText('也删了') + '<w:ins w:id="3">' + T('三') + '</w:ins>')
    + P(T('前') + '<w:moveFromRangeStart w:id="4" w:name="m"/><w:moveFrom w:id="5">' + T('挪走的') + '</w:moveFrom><w:moveFromRangeEnd w:id="4"/>' + T('后'))
    + P('<w:moveTo w:id="6">' + T('挪走的') + '</w:moveTo>', '<w:pPr><w:rPr><w:del w:id="7"/></w:rPr></w:pPr>')
    + P(T('甲') + '<w:del w:id="8"><w:r><w:t>没收尾</w:t></w:r>') + P(T('乙') + '</w:del>' + T('丙'));
  assert.deepEqual(await texts(await docx(body)), ['一二三', '前后', '挪走的', '甲没收尾', '乙丙']);
});

test('readDocx：坏的字符引用换成替换符 U+FFFD，照常读；大纲级别（段落自己的优先，没有看样式）给 lvl，没写的没有这一项', async () => {
  const bad = await docx(P(T('a&#99999999;b&#xD800;&#0;&#x41;&#x1F600;')));
  assert.deepEqual(await texts(bad), ['a\uFFFDb\uFFFD\uFFFDA\u{1F600}']);
  const styles = '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="H2"><w:name w:val="标题 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style></w:styles>';
  const doc = '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    + P(T('样式里的'), '<w:pPr><w:pStyle w:val="H2"/></w:pPr>') + P(T('自己的'), '<w:pPr><w:pStyle w:val="H2"/><w:outlineLvl w:val="0"/></w:pPr>') + P(T('正文')) + '</w:body></w:document>';
  const got = await Core.readDocx(await Core.zip([{ name: 'word/document.xml', data: doc }, { name: 'word/styles.xml', data: styles }]));
  assert.deepEqual(got, [{ text: '样式里的', styleId: 'H2', style: '标题 2', lvl: 1 }, { text: '自己的', styleId: 'H2', style: '标题 2', lvl: 0 }, { text: '正文', styleId: '', style: '' }]);
});

test('readDocx(buf, { max })：解开以后超过上限、目录里写小了、记成 zip64，都报 tooBig；不给 max 照旧读', async () => {
  const buf = await docx(P(T('字'.repeat(4000))));
  const dir = u8 => { const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); return dv.getUint32(u8.length - 22 + 16, true); };   // 中央目录从哪儿开始（只有一个文件）
  const patch = (u8, usize) => { const c = u8.slice(); new DataView(c.buffer).setUint32(dir(c) + 24, usize, true); return c; };
  const tooBig = e => e.code === 'tooBig';
  await assert.rejects(Core.readDocx(buf, { max: 1000 }), tooBig);
  await assert.rejects(Core.readDocx(patch(buf, 10), { max: 1000 }), tooBig, '目录里写小了，真解的时候照样拦住');
  await assert.rejects(Core.readDocx(patch(buf, 0xFFFFFFFF), { max: 1e9 }), tooBig, 'zip64');
  assert.equal((await texts(patch(buf, 10)))[0].length, 4000, '不给 max：照旧读');
  assert.equal((await texts(buf, { max: 1e6 }))[0].length, 4000);
});

test('读 DOCX 出的错带 code：坏文件 badZip、不认识的压缩 badMethod、没正文 noBody；strict 时段落对不上 broken，不给照旧读', async () => {
  await assert.rejects(Core.readDocx(new TextEncoder().encode('不是 zip，就是一段字，长度够二十二个字节了')), e => e.code === 'badZip');
  const buf = await docx(P(T('字'.repeat(400))));
  const bent = buf.slice(); bent[30 + 'word/document.xml'.length + 3] ^= 0xFF;   // 压缩的数据坏了
  await assert.rejects(Core.readDocx(bent), e => e.code === 'badZip');
  const odd = buf.slice(); const dv = new DataView(odd.buffer);
  dv.setUint16(8, 12, true); dv.setUint16(dv.getUint32(odd.length - 22 + 16, true) + 10, 12, true);   // 压缩方式改成 12（bzip2）
  await assert.rejects(Core.readDocx(odd), e => e.code === 'badMethod');
  await assert.rejects(Core.readDocx(await Core.zip([{ name: 'x.txt', data: '字' }])), e => e.code === 'noBody');
  const broken = await docx(P(T('好')) + '<w:p><w:r><w:t>没收尾</w:t></w:r>'.repeat(3));
  await assert.rejects(Core.readDocx(broken, { strict: true }), e => e.code === 'broken');
  assert.deepEqual(await texts(broken), ['好'], '不 strict：照旧读得出收了尾的段');
  await assert.rejects(Core.readDocx(await docx(P(T('好')) + '<w:del w:id="1"><w:r><w:t>x</w:t></w:r>'.repeat(5)), { strict: true }), e => e.code === 'broken');
});

test('decodeText：UTF-8 原样、开头的 BOM 另看 hasBom、不是 UTF-8 的照 GB18030', () => {
  const u8 = s => new TextEncoder().encode(s);
  assert.equal(Core.decodeText(u8('提示词')).text, '提示词');
  const withBom = new Uint8Array([0xEF, 0xBB, 0xBF, ...u8('甲')]);
  assert.equal(Core.hasBom(withBom), true);
  assert.equal(Core.decodeText(withBom).text, '甲');
  const gb = new Uint8Array([0xCC, 0xE1, 0xCA, 0xBE]);   // 「提示」的 GB18030
  assert.deepEqual(Core.decodeText(gb), { text: '提示', encoding: 'gb18030' });
});

test('文件名：Windows 能不能用、场景文字起名', () => {
  assert.ok(Core.nameOk('面摊') && Core.nameOk('第1-1段_第2条.mp4'));
  for (const bad of ['', '..', 'a/b', 'a:b', '尾巴有点.', '尾巴有空格 ', 'a\u0001b']) assert.equal(Core.nameOk(bad), false, bad);
  assert.equal(Core.sceneStem('面摊：傍晚，路灯刚亮'), '面摊');
  assert.equal(Core.sceneStem('一个出租屋内，一张床'), '一个出租屋内');
  assert.equal(Core.sceneStem('没有标点的一长串场景文字写到这里'), '没有标点的一长串场景文字');
  assert.equal(Core.sceneStem(null), '');
});

test('视频提示词的名字（老稿）：第几条、改几、样片名里写的', () => {
  const t = n => [Core.RE_VP.test(n), Core.vpNo(n), Core.vpVer(n), Core.vpLabel(n), Core.vpTok(n)];
  assert.deepEqual(t('视频提示词.txt'), [true, 1, 0, '第1条', '提示词01']);
  assert.deepEqual(t('视频提示词_02_改3.txt'), [true, 2, 3, '第2条 改3', '提示词02改3']);
  assert.deepEqual(t('镜头1-3_视频提示词.TXT'), [true, 0, 0, '镜头1-3', '镜头1-3']);   // 老稿；后缀大写也认
  assert.deepEqual(t('甲_乙_视频提示词_改1.txt'), [true, 0, 1, '甲 乙 改1', '甲_乙改1']);
  assert.equal(Core.RE_VP.test('出片任务.txt'), false);
  assert.equal(Core.vpBase('视频提示词_02_改3.txt'), '视频提示词_02.txt');
});

test('视频提示词照镜头号起名（11-16）：1-5.txt、3.txt、1-3、5.txt', () => {
  const t = n => [Core.RE_VP.test(n), Core.vpNo(n), Core.vpVer(n), Core.vpLabel(n), Core.vpTok(n)];
  assert.deepEqual(t('1-5.txt'), [true, 0, 0, '镜头1-5', '1-5']);
  assert.deepEqual(t('4-9_改2.txt'), [true, 0, 2, '镜头4-9 改2', '4-9改2']);
  assert.deepEqual(t('3.txt'), [true, 0, 0, '镜头3', '3']);
  assert.deepEqual(t('1-3、5.txt'), [true, 0, 0, '镜头1-3、5', '1-3、5']);
  for (const bad of ['1-5_写稿.json', '1-5_批注.md', '1-5_出片任务.txt', '1-5_补1_写稿.json', '1-5_改1_改2.txt', '1-5_补1_补2.txt', 'a1-5.txt', '1-.txt', '1-5_02.txt']) assert.equal(Core.RE_VP.test(bad), false, bad);
  assert.equal(Core.vpBase('4-9_改2.txt'), '4-9.txt');
  assert.deepEqual(t('3-3b.txt'), [true, 0, 0, '镜头3-3b', '3-3b']);   // 中间加的镜头号 3b（拍哪几镜照镜头表算，见 关键帧绑定_测试.cjs）
  const pairs = [['1-5.txt', '1-5_出片任务.txt'], ['1-5_改1.txt', '1-5_出片任务_改1.txt'], ['1-3、5_改2_补1.txt', '1-3、5_出片任务_改2_补1.txt'], ['4-6_补1_改1.txt', '4-6_出片任务_补1_改1.txt']];
  for (const [vp, tf] of pairs) { assert.equal(Core.vpTask(vp), tf, vp); assert.equal(Core.taskVp(tf), vp, tf); assert.ok(Core.RE_TASK.test(tf), tf); }
});

test('以前的补片稿（11-18 他定：都是正片提示词）：名字照旧，各算单独的一条，改了另存 _补1_改1', () => {
  const t = n => [Core.RE_VP.test(n), Core.vpBase(n), Core.vpVer(n), Core.vpCode(n), Core.vpLabel(n), Core.vpTok(n)];
  assert.deepEqual(t('4-6_补1.txt'), [true, '4-6_补1.txt', 0, '4-6', '镜头4-6 补1', '4-6补1']);
  assert.deepEqual(t('4-6_补1_改1.txt'), [true, '4-6_补1.txt', 1, '4-6', '镜头4-6 补1 改1', '4-6补1改1']);
  assert.deepEqual(t('1-5_改2_补1.txt'), [true, '1-5_改2_补1.txt', 0, '1-5', '镜头1-5 改2 补1', '1-5改2补1']);
  assert.deepEqual(t('视频提示词_改2_补1.txt'), [true, '视频提示词_改2_补1.txt', 0, '', '第1条 改2 补1', '提示词01改2补1']);
  assert.deepEqual(t('视频提示词_02_补2.txt'), [true, '视频提示词_02_补2.txt', 0, '', '第2条 补2', '提示词02补2']);
  assert.equal(Core.vpLabel('镜头1-5_视频提示词_补1.txt'), '镜头1-5 补1');
  assert.equal(Core.vpLabel('视频提示词_改2.txt'), '第1条 改2');   // 不带补几的照旧
  assert.equal(Core.vpTok('镜头1-5_视频提示词_改1.txt'), '镜头1-5改1');
  assert.equal(Core.vpBase('4-6_改1.txt'), '4-6.txt');   // 4-6 和 4-6_补1 是两条，各改各的
});

test('出片任务书和提示词一一对应，老名字带补几的也是', () => {
  const pairs = [['视频提示词.txt', '出片任务.txt'], ['视频提示词_02.txt', '出片任务_02.txt'], ['视频提示词_改2.txt', '出片任务_改2.txt'],
    ['视频提示词_02_改1_补3.txt', '出片任务_02_改1_补3.txt'], ['视频提示词_改2_补1.txt', '出片任务_改2_补1.txt'], ['视频提示词_改2_补1_改1.txt', '出片任务_改2_补1_改1.txt'],
    ['镜头1-5_视频提示词_改1.txt', '镜头1-5_出片任务_改1.txt'], ['4-6_补1.txt', '4-6_出片任务_补1.txt']];
  for (const [vp, tf] of pairs) { assert.equal(Core.vpTask(vp), tf, vp); assert.equal(Core.taskVp(tf), vp, tf); assert.ok(Core.RE_TASK.test(tf), tf); }
  assert.equal(Core.RE_TASK.test('出片任务_改2_补1_旧.txt'), false);
});

test('样片和提示词同名（11-18 他定：好找）：1_改3.txt 出的叫 1_改3.mp4，同一版再出一条 _2、_3', () => {
  assert.equal(Core.clipName('1_改3.txt', []), '1_改3.mp4');
  assert.equal(Core.clipName('1_改3.txt', ['1_改3.mp4', '1_改3_批注.md', '1_改3_批注截图', '第3-4段_第20条_1改3_720p.mp4']), '1_改3_2.mp4');
  assert.equal(Core.clipName('1_改3.txt', ['1_改3.mp4', '1_改3_3.mp4']), '1_改3_4.mp4');   // 移进历史记录的也让开
  assert.equal(Core.clipName('1.txt', ['1_改3.mp4', '1-5.mp4', '1_补1.mp4']), '1.mp4');   // 别的版、别的条不算（1_补1.mp4 是 1_补1.txt 出的）
  assert.equal(Core.clipName('视频提示词_02.txt', ['视频提示词.mp4']), '视频提示词_02.mp4');
  assert.equal(Core.clipName('4-6_补1.txt', ['4-6.mp4', '4-6_补1.mp4']), '4-6_补1_2.mp4');
  assert.equal(Core.clipTake('1_改3.mp4', '1_改3.txt'), 1);
  assert.equal(Core.clipTake('1_改3_2.mp4', '1_改3.txt'), 2);
  assert.equal(Core.clipTake('1_改3_2.mp4', '1.txt'), 0);
  assert.equal(Core.clipTake('1_改3_补1.mp4', '1_改3.txt'), 0);
  assert.equal(Core.clipTake('1_改3.md', '1_改3.txt'), 0);
  assert.equal(Core.clipTake('1-5.mp4', '1.txt'), 0);
  assert.equal(Core.clipTake('4-6_补1.mp4', '4-6_补1.txt'), 1);
  assert.equal(Core.clipTake('4-6_补1_2.mp4', '4-6_补1.txt'), 2);
  assert.equal(Core.clipTake('4-6_补1.mp4', '4-6.txt'), 0);   // 不算 4-6 那一条的
  assert.equal(Core.clipTake('第3-4段_第20条_1改3_720p.mp4', '1_改3.txt'), 0);   // 老名字照记号认（公用/样片归属.js）
  assert.equal(Core.clipOld('第3-4段_第20条_1改3_720p.mp4'), true);
  assert.equal(Core.clipOld('1_改3.mp4'), false);
  for (const gone of ['RE_VP_PATCH', 'vpPatchOf', 'patchOut', 'clipOfVer']) assert.equal(Core[gone], undefined, gone);   // 补片那一套已经拿掉
});

test('接力稿（11-19：一个镜头拆成前后两条出片）：名字最后是前半条、后半条，改几在它前面；任务书、样片照它起名', () => {
  const t = n => [Core.RE_VP.test(n), Core.vpBase(n), Core.vpVer(n), Core.vpCode(n), Core.vpLabel(n), Core.vpTok(n)];
  assert.deepEqual(t('1_改6_前半条.txt'), [true, '1_前半条.txt', 6, '1', '镜头1 改6 前半条', '1改6前半条']);
  assert.deepEqual(t('1_改8_后半条.txt'), [true, '1_后半条.txt', 8, '1', '镜头1 改8 后半条', '1改8后半条']);
  assert.deepEqual(t('1_前半条.txt'), [true, '1_前半条.txt', 0, '1', '镜头1 前半条', '1前半条']);   // 没改过的
  assert.deepEqual(t('1-3、5_改2_后半条.txt'), [true, '1-3、5_后半条.txt', 2, '1-3、5', '镜头1-3、5 改2 后半条', '1-3、5改2后半条']);
  assert.deepEqual(t('4-6_补1_改1_前半条.txt'), [true, '4-6_补1_前半条.txt', 1, '4-6', '镜头4-6 补1 改1 前半条', '4-6补1改1前半条']);
  for (const bad of ['1_前半条_改1.txt', '1_改6_前半条_后半条.txt', '1_改6_接力.txt', '1_半条.txt', '1_前后半条.txt', '1_改6_前半条_写稿.json', '1_改6_前半条_批注.md', '1_出片任务_改8_后半条.txt']) assert.equal(Core.RE_VP.test(bad), false, bad);
  const pairs = [['1_改8_后半条.txt', '1_出片任务_改8_后半条.txt'], ['1_前半条.txt', '1_出片任务_前半条.txt'], ['1-3、5_改2_后半条.txt', '1-3、5_出片任务_改2_后半条.txt'], ['4-6_补1_改1_前半条.txt', '4-6_出片任务_补1_改1_前半条.txt']];
  for (const [vp, tf] of pairs) { assert.equal(Core.vpTask(vp), tf, vp); assert.equal(Core.taskVp(tf), vp, tf); assert.ok(Core.RE_TASK.test(tf), tf); }
  assert.equal(Core.RE_TASK.test('1_出片任务_改6_接力.txt'), false);   // 以前两条合一份的任务书不认
  assert.equal(Core.clipName('1_改8_后半条.txt', ['1_改7_前半条.mp4', '1_改8_前后接起来.mp4', '1_改8.mp4']), '1_改8_后半条.mp4');
  assert.equal(Core.clipName('1_改8_后半条.txt', ['1_改8_后半条.mp4']), '1_改8_后半条_2.mp4');
  assert.equal(Core.clipTake('1_改8_后半条.mp4', '1_改8.txt'), 0);   // 不算整条稿的
  assert.equal(Core.clipTake('1_改8_后半条_2.mp4', '1_改8_后半条.txt'), 2);
});

test('一条只留最新那一版（vpFams，11-19）：前半条、后半条各取最新；接力稿比整条稿新，整条稿不再摆', () => {
  const dir = ['1.txt', '1_写稿.json', '1_出片任务_改5.txt', '1_出片任务_改8_后半条.txt', '1_改1.txt', '1_改5.txt', '1_改6_前半条.txt', '1_改6_后半条.txt', '1_改7_前半条.txt', '1_改7_后半条.txt', '1_改8_后半条.txt', '2-4.txt', '7、9.txt'];
  const latest = names => Core.vpFams(names).map(f => f.vers[f.vers.length - 1]).sort();
  assert.deepEqual(latest(dir), ['1_改7_前半条.txt', '1_改8_后半条.txt', '2-4.txt', '7、9.txt']);   // 1_改5 不再当最新
  assert.deepEqual(Core.vpFams(dir).find(f => f.key === '1_后半条.txt').vers, ['1_改6_后半条.txt', '1_改7_后半条.txt', '1_改8_后半条.txt']);   // 几版从旧到新
  assert.deepEqual(latest(new Set([...dir, '1_改9.txt'])), ['1_改9.txt', '2-4.txt', '7、9.txt']);   // 又回到整条稿、比接力稿新：接力稿不摆
  assert.deepEqual(latest(['1.txt', '1_前半条.txt', '1_后半条.txt']), ['1.txt', '1_前半条.txt', '1_后半条.txt']);   // 一样新：都摆
  assert.deepEqual(latest(['1-5_改3.txt', '1_改2_前半条.txt', '4-6.txt', '4-6_补1.txt', '4-6_改1.txt']), ['1-5_改3.txt', '1_改2_前半条.txt', '4-6_改1.txt', '4-6_补1.txt']);   // 别的镜头号、补几的照旧各算各的
  assert.deepEqual(Core.vpFams([]), []);
});

test('几条提示词摆的先后（vpSort）：照原稿名排，4-6 在 4-6_补1 前面；接力稿前半条在后半条前面', () => {
  assert.deepEqual(['1_后半条.txt', '7、9.txt', '1_前半条.txt', '4-6_补1.txt', '1.txt', '2-4.txt', '4-6.txt'].sort(Core.vpSort), ['1.txt', '1_前半条.txt', '1_后半条.txt', '2-4.txt', '4-6.txt', '4-6_补1.txt', '7、9.txt']);
  assert.deepEqual(['1_改6_后半条.txt', '1_改6_前半条.txt'].sort(Core.vpSort), ['1_改6_前半条.txt', '1_改6_后半条.txt']);
});

test('剧本可以没有段头（11-16 晚：直接从正文写）：没写场景、人物不算毛病；写回去再读出来，正文、备注照旧', async () => {
  const doc = Core.newScriptDoc('1-1', '吃白食');
  doc.sections[1].blocks = [{ id: 'b0', text: '△ 老李端上一碗面。' }, { id: 'b1', text: '老李（小声）：吃吧。' }];
  doc.sections[2].blocks = [{ id: 'n0', text: '11-16 自己写' }];
  assert.deepEqual(Core.lintScript(doc).filter(x => x.level === 'warn').map(x => x.msg), []);
  const back = Core.parseScripts(Core.scriptToParas(doc).map(p => ({ text: p.r.map(r => r[0]).join(''), style: p.s })), '1-1').segs[0];
  assert.equal(back.name, '吃白食');
  assert.deepEqual(back.sections[0].blocks.map(b => b.text), []);
  assert.deepEqual(back.sections[1].blocks.map(b => b.text), ['△ 老李端上一碗面。', '老李（小声）：吃吧。']);
  assert.deepEqual(back.sections[2].blocks.map(b => b.text), ['11-16 自己写']);
  const head = Core.newScriptDoc('1-1', '');
  head.sections[0].blocks = [{ id: 'h0', text: '场景：夜' }];
  head.sections[1].blocks = [{ id: 'b0', text: '△ 门开了。' }];
  assert.deepEqual(Core.lintScript(head).map(x => x.msg), ['场景按「时间｜内/外｜地点」三项写']);   // 写了场景还照旧查
});

test('镜头里的他、她要报，台词旁白 {} 里的不报（11-17：旁白「{他发现天地间…}」被误报）', () => {
  const text = ['【事件脚本】', '镜头1：洪七公推出一掌；旁白：{他发现天地间，藏有至宝，}', '镜头2：童大圣捧着食方，他低头看。'].join('\r\n');
  const doc = Core.parsePrompt(text);
  assert.equal(doc.fmt, 'pe');
  const hits = Core.lintPrompt(doc, '1-7.txt').filter(x => x.msg.includes('称谓指人'));
  assert.equal(hits.length, 1);
  assert.ok(hits[0].loc && JSON.stringify(hits[0].loc).length);
});

/* 写稿页里加减镜头（2026-11-20）：提示词连前几版一起改了名，旧名字认回现在的名字 */
test('改名记录：记一回、接着改、改回去；旧名又有了新的一条就不往下认', () => {
  let m = Core.vpRenamed(undefined, [['2-3.txt', '2-4.txt'], ['2-3_改1.txt', '2-4_改1.txt']]);
  assert.deepEqual(m, { '2-3.txt': '2-4.txt', '2-3_改1.txt': '2-4_改1.txt' });
  assert.equal(Core.vpNow(m, '2-3_改1.txt'), '2-4_改1.txt');
  assert.equal(Core.vpNow(m, '1.txt'), '1.txt');   // 没改过名的照原样
  assert.deepEqual(Core.vpWas(m, '2-4.txt'), ['2-3.txt']);
  m = Core.vpRenamed(m, [['2-4.txt', '2-5.txt'], ['2-4_改1.txt', '2-5_改1.txt']]);   // 接着改：以前改成 2-4 的跟着到 2-5
  assert.equal(Core.vpNow(m, '2-3_改1.txt'), '2-5_改1.txt');
  assert.deepEqual(Core.vpWas(m, '2-5.txt').sort(), ['2-3.txt', '2-4.txt']);
  m = Core.vpRenamed(m, [['2-5.txt', '2-3.txt'], ['2-5_改1.txt', '2-3_改1.txt']]);   // 改回去：2-3 又是现在的名字，不再是旧名
  assert.equal(Object.prototype.hasOwnProperty.call(m, '2-3.txt'), false);
  assert.equal(Core.vpNow(m, '2-4_改1.txt'), '2-3_改1.txt');
  assert.equal(Core.vpNow(m, '2-3.txt'), '2-3.txt');
  const cur = n => n === '2-4.txt';   // 2-4.txt 又被新写的一条用上了
  assert.equal(Core.vpNow(m, '2-4.txt', cur), '2-4.txt');
  assert.deepEqual(Core.vpWas(m, '2-3.txt', cur), ['2-5.txt']);
  assert.deepEqual(Core.vpRenamed('乱写的', []), {});
  assert.equal(Core.vpNow(null, 'a.txt'), 'a.txt');
});

test('这一条的第几版叫什么（vpVerName，11-22 出过片的另存下一版用）：改几在前半条、后半条前面，补几的接在后面', () => {
  const cases = [['11.txt', 1, '11_改1.txt'], ['11-13_改2.txt', 3, '11-13_改3.txt'], ['1_改6_前半条.txt', 9, '1_改9_前半条.txt'], ['1_前半条.txt', 2, '1_改2_前半条.txt'],
    ['4-6_补1.txt', 1, '4-6_补1_改1.txt'], ['4-6_补1_改2.txt', 3, '4-6_补1_改3.txt'], ['视频提示词_02.txt', 1, '视频提示词_02_改1.txt'], ['11_改4.txt', 0, '11.txt']];
  for (const [n, k, want] of cases) {
    const got = Core.vpVerName(n, k);
    assert.equal(got, want, n + ' ' + k);
    assert.ok(Core.RE_VP.test(got), got);
    assert.equal(Core.vpVer(got), k, got);
    assert.equal(Core.vpBase(got), Core.vpBase(n), got);   // 还是同一条
  }
  assert.equal(Core.vpVerName('9.txt', 1), '9_改1.txt');   // 名字里有 .txt 以外的点也不乱换
});

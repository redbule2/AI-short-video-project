// 导出的三种样式：直接调生成函数，生成后读回来核对（这台电脑没有 Word，只做结构核对）。
// 示例内容都是自编的。12-14 起打包、读 Word 都走 公用/核心.js（异步），审稿版的预览是排好的块（不是 HTML）。
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { buildModel } from '../../改编工作台/server/export/model.mjs';
import { buildReviewDocx, reviewPreviewBlocks } from '../../改编工作台/server/export/review-docx.mjs';
import { buildPipeline, pipelineEpisode, pipelineNameOk } from '../../改编工作台/server/export/pipeline.mjs';
import { buildPlaintext } from '../../改编工作台/server/export/plaintext.mjs';
import { checkDocx, checkXml, doc, p, run, esc } from '../../改编工作台/server/export/docx-write.mjs';
import { readDocx } from '../../改编工作台/server/lib/docx-read.mjs';
import { parseLines, parseEpisodeText } from '../../改编工作台/js/core/scriptfmt.js';

const SPECIAL = `A&B <标签> "引号" '单引' 😀 ＡＢＣ abc １２３ 123`;

function beat(text, extra = {}) {
  return { id: 'b_' + Math.random().toString(36).slice(2, 10), text, sec: null, src: 'c0001', fidelity: 'orig', origin: 'user', locked: false, ...extra };
}

function makeScripts() {
  const s1 = {
    episodeId: 'e001', status: 'final', title: `退潮前${SPECIAL}`, pickup: '', core: `见夏收到信 ${SPECIAL}`, hook: '信纸背面显出一行字？',
    scenes: [
      { id: 's1', io: '内', place: '修理铺', time: '夜', tag: '现在', beats: [
        beat(`△ 卷帘门被风拍得直响。${SPECIAL}\n林见夏（低声）：谁在外面？\n// 这里回头再想，不能导出\n周屿OS：她还没发现。\n陈阿婆VO：丫头，早点睡。`),
        beat('字幕：见夏亲启\n音效：门轴吱呀\n旁白：三年前，也是这样一个夜里。', { src: 'c0002' }),
      ] },
      { id: 's2', io: '外', place: '码头', time: '晨', tag: '回忆', beats: [] }, // 空的场
      { id: 's3', io: '外', place: '灯塔', time: '晨', tag: '', beats: [
        beat('△ 周屿背对着她。\n周屿：别找了。', { fidelity: 'new', src: null }),
        beat('梗概：这一行名字是保留字，流水线认不出'),
      ] },
    ],
    suggestions: [], notes: [],
  };
  // 超长一集：60 条
  const long = [];
  for (let i = 0; i < 60; i++) long.push(beat(i % 2 ? `△ 第 ${i + 1} 条画面，见夏往前走了一步。` : `林见夏：第 ${i + 1} 句台词。`));
  const s2 = { episodeId: 'e002', status: 'edited', title: '你认识的人', pickup: '见夏盯着那行字。', core: '她守了一夜。', hook: '周屿先开了口。',
    scenes: [{ id: 's4', io: '内', place: '修理铺', time: '夜', tag: '', beats: long }], suggestions: [], notes: [] };
  // 没有台词的一集
  const s3 = { episodeId: 'e003', status: 'draft', title: '阿婆的钥匙', pickup: '阿婆把钥匙塞给见夏。', core: '打开铁柜。', hook: '收信人是她自己。',
    scenes: [{ id: 's5', io: '内', place: '灯塔', time: '夜', tag: '', beats: [beat('△ 铁柜里是一摞信。'), beat('// 只有备注的一条')] }], suggestions: [], notes: [] };
  return [s1, s2, s3];
}

function makeModel({ withSec = true, withSrc = true } = {}) {
  const scripts = makeScripts();
  const picked = scripts.map((s, i) => ({ ep: { id: s.episodeId, no: i + 1, title: s.title, people: ['林见夏', '周屿', '码头特写'], chapters: ['c0001', 'c0002'] }, script: s }));
  return buildModel({
    project: { title: '雾港来信', settings: {} },
    plan: { decided: ['前三章并成第 1 集。', `特殊字符 ${SPECIAL}`] },
    bible: { characters: [
      { name: '林见夏', aliases: ['见夏'], identity: '雾港夜班修理铺的修理工，嘴硬手稳', look: '' },
      { name: '周屿', aliases: [], identity: '灯塔看守人', look: '高个子、总穿旧雨衣（深蓝）' },
    ] },
    chapters: { chapters: [{ id: 'c0001', no: 1 }, { id: 'c0002', no: 2 }] },
    picked, withSec, withSrc,
    now: new Date(2026, 11, 11, 10, 0, 0),
  });
}

// 读回来的所有段落文字
async function texts(buf) {
  return (await readDocx(buf)).paragraphs.map((x) => x.text);
}

// 预览块里所有的字（块里只有字和记号，不带颜色）
function blockStrings(blocks) {
  const out = [];
  (function walk(v) {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  })(blocks);
  return out;
}

describe('docx-write 小工具', () => {
  test('转义：& < > " \' 和控制字符', () => {
    assert.equal(esc(`a&b<c>"d"'e'\u0001`), 'a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;');
  });
  test('良构检查能抓出问题', () => {
    assert.deepEqual(checkXml('<a x="1"><b/>t &amp; u</a>'), []);
    assert.ok(checkXml('<a><b></a>').length);
    assert.ok(checkXml('<a>x & y</a>').length);
    assert.ok(checkXml('<a x=1></a>').length);
    assert.ok(checkXml('<a>1 < 2</a>').length);
    assert.ok(checkXml('<a>').length);
  });
  test('空文档也是完整的 docx', async () => {
    const d = doc({ sections: [{ children: [p(run('你好'))] }] });
    const c = await checkDocx(await d.toBuffer());
    assert.equal(c.ok, true, c.errors.join('\n'));
    const names = [...c.files.keys()];
    assert.equal(names[0], '[Content_Types].xml');
    assert.ok(!names.some((n) => n.endsWith('/')));
    assert.match(c.files.get('word/document.xml').toString('utf8'), /<w:t xml:space="preserve">你好<\/w:t>/);
    const styles = c.files.get('word/styles.xml').toString('utf8');
    for (const id of ['Normal', 'Title', 'Heading1', 'Heading2']) assert.match(styles, new RegExp(`w:styleId="${id}"`));
    assert.match(styles, /w:ascii="微软雅黑" w:hAnsi="微软雅黑" w:eastAsia="微软雅黑" w:cs="微软雅黑"/);
    // 每个段落样式都带 keepNext 和段前段后（Normal 除外的三个）
    for (const id of ['Title', 'Heading1', 'Heading2']) {
      const block = new RegExp(`<w:style [^>]*w:styleId="${id}"[\\s\\S]*?</w:style>`).exec(styles)[0];
      assert.match(block, /<w:keepNext\/>/);
      assert.match(block, /w:before="\d+" w:after="\d+"/);
      assert.match(block, /<w:sz w:val="\d+"\/>/);
    }
  });
  test('自查认得出文件夹条目（打包、解包走 公用/核心.js 以后照样看得见）', async () => {
    const { writeZip } = await import('../../改编工作台/server/lib/zip.mjs');
    const d = doc({ sections: [{ children: [p(run('你好'))] }] });
    const c0 = await checkDocx(await d.toBuffer());
    const withDir = await writeZip([...c0.files].map(([name, data]) => ({ name, data })).concat([{ name: 'word/media/', data: '' }]));
    const c = await checkDocx(withDir);
    assert.equal(c.ok, false);
    assert.ok(c.errors.includes('有文件夹条目：word/media/'), c.errors.join('\n'));
    const broken = await checkDocx(Buffer.from('不是压缩包'));
    assert.equal(broken.ok, false);
    assert.match(broken.errors[0], /^zip 解不开：/);
  });
});

describe('审稿 Word', () => {
  const m = makeModel();
  let r; let c; let xml;
  before(async () => {
    r = await buildReviewDocx(m);
    c = await checkDocx(r.buffer);
    xml = c.files.get('word/document.xml').toString('utf8');
  });

  test('结构自查通过，文件名对', () => {
    assert.equal(c.ok, true, c.errors.join('\n'));
    assert.equal(r.name, '雾港来信_第1-3集_审稿.docx');
  });
  test('书签 ep1..ep3 和总览里的内部链接一一对上', () => {
    assert.deepEqual(c.bookmarks.sort(), ['ep1', 'ep2', 'ep3']);
    assert.deepEqual(c.anchors.sort(), ['ep1', 'ep2', 'ep3']);
  });
  test('每集一个分节（从新页开始），页眉文字对', () => {
    const sects = xml.match(/<w:sectPr>/g) || [];
    assert.equal(sects.length, 4); // 封面总览一节 + 3 集
    assert.equal((xml.match(/<w:type w:val="nextPage"\/>/g) || []).length, 4);
    const headers = [...c.files.keys()].filter((n) => /^word\/header\d+\.xml$/.test(n)).map((n) => readDocxLike(c.files.get(n).toString('utf8')));
    assert.ok(headers.includes('雾港来信 · 剧本（待审）'));
    assert.ok(headers.some((h) => h.startsWith('雾港来信 · 剧本（待审）\t第 2 集　你认识的人')));
    const footer = c.files.get('word/footer1.xml').toString('utf8');
    assert.match(footer, /PAGE/);
    assert.match(footer, /NUMPAGES/);
  });
  test('页面、字号、表格写法照规格', () => {
    assert.match(xml, /<w:pgSz w:w="11906" w:h="16838"\/>/);
    assert.match(xml, /<w:pgMar w:top="1304" w:right="1134" w:bottom="1134" w:left="1134" w:header="680" w:footer="567"/);
    assert.match(xml, /<w:sz w:val="21"\/>/);          // 10.5pt
    assert.match(xml, /<w:sz w:val="44"\/>/);          // 22pt
    assert.match(xml, /<w:tblLayout w:type="fixed"\/>/);
    assert.match(xml, /<w:gridCol w:w="1361"\/><w:gridCol w:w="567"\/><w:gridCol w:w="7710"\/>/);
    assert.match(xml, /<w:gridCol w:w="850"\/><w:gridCol w:w="454"\/><w:gridCol w:w="8334"\/>/);
    assert.match(xml, /<w:cantSplit\/>/);
    assert.match(xml, /w:fill="F7E9E6"/);
    assert.ok(xml.includes('<w:color w:val="B8392A"/>'));
    assert.ok(!/5B21B6|6D28D9/.test(xml));
    assert.match(xml, /w:lineRule="atLeast"/);
  });
  test('读回正文：文字和剧本一致，备注行没外泄，OS/VO 写成内心/画外', async () => {
    const all = await texts(r.buffer);
    const joined = all.join('\n');
    assert.ok(all.includes(`卷帘门被风拍得直响。${SPECIAL}`));
    assert.ok(all.includes('林见夏（低声）：谁在外面？'));
    assert.ok(all.includes('周屿（内心）：她还没发现。'));
    assert.ok(all.includes('陈阿婆（画外）：丫头，早点睡。'));
    assert.ok(all.includes('字幕：见夏亲启'));
    assert.ok(all.includes('音效：门轴吱呀'));
    assert.ok(all.includes('旁白：三年前，也是这样一个夜里。'));
    assert.ok(all.includes('出自第 1 章'));
    assert.ok(all.includes('新编'));            // 规格 18.4 第 1 条：不再写「AI 新编」
    assert.ok(!joined.includes('AI 新编'));
    assert.ok(all.includes('约6秒') || all.some((t) => /^约\d+秒$/.test(t)));
    assert.ok(!joined.includes('这里回头再想'));
    assert.ok(!joined.includes('只有备注的一条'));
    assert.ok(all.includes('场 2　外·码头·晨'));       // 空的场也有分组条
    assert.ok(all.includes('— 第 2 集完 —'));
    // 60 条都在：条号 1..60
    for (let i = 1; i <= 60; i++) assert.ok(all.includes(String(i)), '缺条号 ' + i);
    assert.ok(all.includes('第 60 句台词。') === false); // 台词前有名字
    assert.ok(all.includes('林见夏：第 59 句台词。'));
  });
  test('不带时长、不带出处时就没有这两样', async () => {
    const r2 = await buildReviewDocx(makeModel({ withSec: false, withSrc: false }));
    const all = await texts(r2.buffer);
    assert.ok(!all.some((t) => /^约\d+秒$/.test(t)));
    assert.ok(!all.includes('新编'));
    assert.ok(!all.some((t) => t.startsWith('出自第')));
  });
  test('文件属性：作者、最后修改者是「小说改编」，程序名是软件自己的名字「AI短视频流水线」（不再写旧名字「改编工作台」）', () => {
    const core = c.files.get('docProps/core.xml').toString('utf8');
    const app = c.files.get('docProps/app.xml').toString('utf8');
    assert.match(core, /<dc:creator>小说改编<\/dc:creator><cp:lastModifiedBy>小说改编<\/cp:lastModifiedBy>/);
    assert.match(app, /<Application>AI短视频流水线<\/Application>/);
    for (const x of [core, app, xml]) assert.ok(!x.includes('改编工作台'));
  });
  test('白纸上的字都看得清：Word 里用到的字色，对比度都不低于 4.5（原来的浅灰 9CA3AF 只有 2.5）；预览的块里不带颜色（页面照皮肤配）', () => {
    const lum = (hex) => {
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (hex) => 1.05 / (lum(hex) + 0.05);
    const used = new Set([...xml.matchAll(/<w:color w:val="([0-9A-F]{6})"\/>/gi)].map((x) => x[1].toUpperCase()));
    for (const n of [...c.files.keys()].filter((k) => /^word\/(header|footer)\d+\.xml$/.test(k))) {
      for (const x of c.files.get(n).toString('utf8').matchAll(/<w:color w:val="([0-9A-F]{6})"\/>/gi)) used.add(x[1].toUpperCase());
    }
    used.delete('FFFFFF'); // 白字压在色块上（场景标签），不在白纸上
    assert.ok(used.size >= 3, '找到了几种字色：' + [...used].join(','));
    assert.ok(!used.has('9CA3AF'), '浅灰 9CA3AF 不再用');
    for (const hex of used) assert.ok(contrast(hex) >= 4.5, `字色 ${hex} 在白纸上的对比度只有 ${contrast(hex).toFixed(2)}`);
    const json = JSON.stringify(reviewPreviewBlocks(m, { max: 2 }));
    assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(|color|background|<\/?[a-z]/i.test(json), '块里只有字：' + json.slice(0, 200));
  });
  test('预览的块只排前 2 集，字原样（不转义，页面当字放），最后说只排了几集', () => {
    const blocks = reviewPreviewBlocks(m, { max: 2 });
    const all = blockStrings(blocks);
    assert.deepEqual(blocks.filter((b) => b.t === 'episode').map((b) => b.no), ['第 1 集', '第 2 集']);
    assert.ok(!all.some((s) => s.includes('铁柜里是一摞信')));
    assert.ok(all.some((s) => s.includes('A&B <标签>')));
    assert.ok(!all.some((s) => s.includes('&amp;') || s.includes('&lt;')));
    assert.equal(blocks.at(-1).t, 'more');
    assert.equal(blocks.at(-1).text, '预览只排了前 2 集，导出的文件里是全部 3 集。');
  });
  test('预览的块和 Word 说的一样：封面、四个数、总览三集、信息表、场次、条号、钩子记号、台词拆开名字和提示', () => {
    const blocks = reviewPreviewBlocks(m, { max: 2 });
    assert.deepEqual(blocks.slice(0, 2).map((b) => b.t), ['cover', 'stats']);
    assert.deepEqual(blocks[0], { t: 'cover', kicker: '剧本 · 待审稿', title: '《雾港来信》', range: '第 1–3 集剧本', sub: blocks[0].sub });
    assert.match(blocks[0].sub, /改编自原著第 1–2 章$/);
    assert.deepEqual(blocks[1].items.map((x) => x.label), ['集', '条', '分钟', '每集秒数']);
    assert.deepEqual(blocks.find((b) => b.t === 'list').items, ['前三章并成第 1 集。', `特殊字符 ${SPECIAL}`]);
    const ov = blocks.find((b) => b.t === 'overview');
    assert.equal(ov.rows.length, 3, '总览是全部 3 集');
    assert.equal(ov.rows[0].pickup, '（第一集，开门见山）');
    const info = blocks.find((b) => b.t === 'info');
    assert.deepEqual(info.rows.map((x) => x.k), ['讲什么', '接钩子', '留钩子', '多长', '出场']);
    assert.equal(info.rows[2].tone, 'hook');
    const beats = blocks.find((b) => b.t === 'beats');
    assert.deepEqual(beats.scenes.map((s) => s.title), ['场 1　内·修理铺·夜', '场 2　外·码头·晨', '场 3　外·灯塔·晨']);
    const rows = beats.scenes.flatMap((s) => s.rows);
    assert.deepEqual(rows.map((x) => x.n), [1, 2, 3, 4]);
    assert.deepEqual(rows[0].marks, [{ text: '接钩子' }]);
    assert.deepEqual(rows[3].marks, [{ text: '留钩子', strong: true }]);
    assert.deepEqual(rows.map((x) => [x.tag, x.tone]), [['现在', 0], ['现在', 0], ['外', 2], ['外', 2]], '场景标签照出场先后配第几种颜色（码头那一场是空的，也占一种）');
    assert.match(rows[0].sec, /^约\d+秒$/);
    assert.equal(rows[0].src, '出自第 1 章');
    assert.equal(rows[2].src, '新编');
    assert.deepEqual(rows[0].lines.slice(0, 3), [
      { kind: 'action', text: `卷帘门被风拍得直响。${SPECIAL}` },
      { kind: 'line', who: '林见夏', hint: '（低声）', say: '：谁在外面？', lead: true },
      { kind: 'line', who: '周屿', hint: '（内心）', say: '：她还没发现。', lead: false },
    ]);
    assert.deepEqual(rows[1].lines.map((l) => l.kind), ['sub', 'sfx', 'vo']);
    assert.ok(!blockStrings(rows).some((s) => s.includes('这里回头再想')), '备注行不进预览');
    assert.deepEqual(blocks.filter((b) => b.t === 'end').map((b) => b.text), ['— 第 1 集完 —', '— 第 2 集完 —']);
  });
});

// 页眉里的文字（w:t 和 w:tab）
function readDocxLike(xml) {
  let s = '';
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>/g)) s += m[1] != null ? m[1].replace(/&amp;/g, '&') : '\t';
  return s;
}

const LINE_OK = /^(△ |字幕：|音效：|旁白：)|^[^\s：（）]{1,12}(（[^（）]*）)?：/;

describe('给流水线', () => {
  const m = makeModel();
  let out;
  before(async () => { out = await buildPipeline(m); });

  test('每集一个 docx + 一份合起来的 txt（排第一个）', () => {
    assert.deepEqual(out.files.map((f) => f.rel), [
      '雾港来信_第1-3集_流水线.txt',
      '流水线/第1-1段/第1-1段_剧本.docx',
      '流水线/第2-1段/第2-1段_剧本.docx',
      '流水线/第3-1段/第3-1段_剧本.docx',
    ]);
  });

  test('docx 只有纯段落；读回来逐行过「只能是那几种开头」；台词的名字都在「人物：」里', async () => {
    const txtParts = [];
    for (const f of out.files.filter((x) => x.buffer)) {
      const c = await checkDocx(f.buffer);
      assert.equal(c.ok, true, c.errors.join('\n'));
      const docXml = c.files.get('word/document.xml').toString('utf8');
      assert.ok(!docXml.includes('<w:tbl>'), '不许有表格');
      const header = [...c.files.keys()].find((n) => /header\d+\.xml$/.test(n));
      assert.match(readDocxLike(c.files.get(header).toString('utf8')), /^雾港来信 · 第\d-1段 · 剧本$/);
      const paras = (await readDocx(f.buffer)).paragraphs;
      assert.equal(paras[0].style, 'Title');
      assert.match(paras[0].text, /^第\d-1段｜/);
      assert.ok(!paras[0].text.slice(paras[0].text.indexOf('｜') + 1).includes('｜'), '集名里的｜要换成·');
      assert.match(paras[1].text, /^场景：/);
      assert.match(paras[2].text, /^人物：/);
      assert.match(paras[3].text, /^梗概：/);
      assert.equal(paras[4].text, '正文');
      assert.equal(paras[4].style, 'Heading1');
      const bi = paras.findIndex((x) => x.text === '备注');
      assert.ok(bi > 4);
      assert.equal(paras[bi].style, 'Heading1');
      assert.equal(paras.length, bi + 2);
      assert.match(paras[bi + 1].text, /^12-11 从小说改编导出；接上段：.+；引下段：.+$/);
      const people = paras[2].text.slice(3).split('、').map((s) => s.replace(/（[^（）]*）$/, ''));
      for (const x of paras.slice(5, bi)) {
        assert.match(x.text, LINE_OK, '这一行开头不对：' + x.text);
        assert.ok(!/【\d+】|〔|\/\//.test(x.text), '不许有条号、出处、备注：' + x.text);
        const ln = parseLines(x.text)[0];
        if (ln.type === 'dialog') assert.ok(people.includes(ln.who), `「${ln.who}」不在人物里`);
        if (ln.type === 'vo') assert.ok(people.includes('旁白'));
      }
      txtParts.push(paras.map((x) => x.text).join('\n'));
    }
    // txt 和 docx 的文字完全一样
    assert.equal(out.text, txtParts.join('\n\n') + '\n');
    assert.ok(!out.text.includes('\r'));
  });

  test('第 1 集的细节：场景、人物说明、旁白、转场、OS/VO、保留字改写', () => {
    const e1 = pipelineEpisode(m.episodes[0], m);
    const t = e1.lines.map((l) => l.text);
    assert.equal(t[1], '场景：夜｜内｜修理铺；晨｜外｜码头；晨｜外｜灯塔');
    assert.match(t[2], /^人物：林见夏（雾港夜班修理铺的修理工）、周屿（高个子，总穿旧雨衣，深蓝）、陈阿婆.*、旁白$/);
    assert.ok(!t[2].includes('码头特写'), '过不了规则的名字不进人物');
    assert.ok(t.includes('周屿（内心）：她还没发现。'));
    assert.ok(t.includes('陈阿婆（画外）：丫头，早点睡。'));
    assert.ok(t.includes('△ （转场）外 码头 晨'));
    assert.ok(t.includes('△ （转场）外 灯塔 晨'));
    assert.ok(t.includes('△ 梗概说：这一行名字是保留字，流水线认不出'));
    assert.ok(e1.warnings.some((w) => w.includes('「梗概」')));
    assert.ok(e1.warnings.some((w) => w.includes('「码头特写」')));
    assert.ok(!t.join('\n').includes('这里回头再想'));
    assert.ok(t.includes(`△ 卷帘门被风拍得直响。${SPECIAL}`));
    assert.equal(t[t.length - 1], '12-11 从小说改编导出；接上段：无；引下段：信纸背面显出一行字？');
  });

  test('名字规则', () => {
    assert.ok(pipelineNameOk('林见夏'));
    assert.ok(!pipelineNameOk(''));
    assert.ok(!pipelineNameOk('一二三四五六七八九十一二三'));
    assert.ok(!pipelineNameOk('林 见夏'));
    assert.ok(!pipelineNameOk('林·见夏'));
    assert.ok(!pipelineNameOk('码头特写'));
    assert.ok(!pipelineNameOk('旁白'));
  });
});

describe('纯文本', () => {
  test('每集之间空两行；带时长、带出处；备注行不导出；能再导回来', () => {
    const m = makeModel({ withSec: true, withSrc: true });
    const t = buildPlaintext(m);
    assert.ok(t.includes('（第1集完）\n\n\n第2集｜你认识的人'));
    assert.ok(!t.includes('这里回头再想'));
    assert.ok(!t.includes('只有备注的一条'));
    assert.match(t, /【1】〔第1章〕〔约\d+秒〕/);
    assert.match(t, /〔新编〕/);
    assert.ok(t.includes(SPECIAL));
    const back = parseEpisodeText(t.split('\n\n\n')[1]);
    assert.equal(back.scenes[0].beats.length, 60);
  });
  test('不带时长、不带出处', () => {
    const m = makeModel({ withSec: false, withSrc: false });
    const t = buildPlaintext(m);
    assert.ok(!/〔约\d+秒〕/.test(t));
    assert.ok(!/〔第\d+章〕|〔新编〕/.test(t));
  });
});

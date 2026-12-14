// F5：导出这一轮的修订（规格 18.4 第 1–4 条 + 18.3 第 4 条「导出不带旧稿」）。直接调生成函数，读回来核对。
// 示例内容都是自编的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickEpisodes, buildModel, isStale, pickupText } from '../../改编工作台/server/export/model.mjs';
import { buildReviewDocx, reviewPreviewBlocks } from '../../改编工作台/server/export/review-docx.mjs';
import { buildPipeline } from '../../改编工作台/server/export/pipeline.mjs';
import { buildPlaintext } from '../../改编工作台/server/export/plaintext.mjs';
import { docxToText } from '../../改编工作台/server/lib/docx-read.mjs';

let seq = 0;
const beat = (text, x = {}) => ({ id: 'b' + (++seq), text, sec: null, src: 'c0001', fidelity: 'orig', origin: 'user', ...x });

function scripts() {
  const s1 = { episodeId: 'e001', status: 'draft', basedOnPlanHash: 'h1', title: '退潮前', pickup: '', core: '见夏收到信', hook: '信纸背面有字？',
    scenes: [{ id: 's1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [
      beat('△ 卷帘门被风拍得直响。'),
      beat('   \n  '),                                   // 空的一条
      beat('// 只有备注'),                              // 只有备注：导出时也是空的
      beat('见夏：谁？', { fidelity: 'new', src: null, origin: 'ai' }),
      beat('△ 灯灭了。', { sec: 0 }),                     // 手填 0 秒
    ] }] };
  const s2 = { episodeId: 'e002', status: 'final', basedOnPlanHash: 'old', title: '你认识的人', pickup: '见夏盯着那行字。', core: '她守了一夜。', hook: '周屿开口了。',
    scenes: [{ id: 's2', io: '内', place: '灯塔', time: '夜', tag: '', beats: [beat(''), beat('周屿：别找了。')] }] };
  return [s1, s2];
}
const EPS = [
  { id: 'e001', no: 1, planHash: 'h1', title: '退潮前', chapters: ['c0001'], people: [] },
  { id: 'e002', no: 2, planHash: 'h2', title: '你认识的人', chapters: ['c0001'], people: [] },
];
function model(o = {}) {
  const sc = scripts();
  const picked = EPS.map((ep, i) => ({ ep, script: sc[i] }));
  return buildModel({ project: { title: '雾港来信', settings: {} }, plan: {}, bible: {}, chapters: { chapters: [{ id: 'c0001', no: 1 }] }, picked, withSec: true, withSrc: true, now: new Date(2026, 11, 12), ...o });
}
const docxTexts = async (buf) => (await docxToText(buf)).text;
// 审稿版的预览：排好的块里所有的字连成一串（数某句话出现几次用）
const previewText = (m) => JSON.stringify(reviewPreviewBlocks(m, { max: 2 }));

test('18.4-3 空的一条三种样式都不导出、不占号；纯文本没有〔约0秒〕', async () => {
  const m = model();
  assert.deepEqual(m.episodes.map((e) => e.beats), [3, 1]);
  const txt = buildPlaintext(m);
  assert.ok(!txt.includes('约0秒'), txt);
  assert.match(txt, /【3】/);
  assert.doesNotMatch(txt, /【4】/);
  // 第 2 集只剩一条，号是 1
  const ep2 = txt.slice(txt.indexOf('你认识的人'));
  assert.match(ep2, /【1】/);
  assert.doesNotMatch(ep2, /【2】/);
  assert.ok(!previewText(m).includes('约0秒'));
  const d = await buildReviewDocx(m);
  assert.ok(!d.documentXml.includes('约0秒'));
  const p = await buildPipeline(m);
  for (const f of p.files) {
    const t = f.text != null ? f.text : await docxTexts(f.buffer);
    assert.ok(!/约0秒/.test(t), f.rel);
  }
});

test('18.4-1 审稿 Word 和预览里写「新编」，不写「AI 新编」；纯文本仍是〔新编〕', async () => {
  const m = model();
  const d = await buildReviewDocx(m);
  assert.ok(d.documentXml.includes('新编'));
  assert.ok(!d.documentXml.includes('AI 新编'));
  const html = previewText(m);
  assert.ok(html.includes('新编') && !html.includes('AI 新编'));
  assert.ok(buildPlaintext(m).includes('〔新编〕'));
});

test('18.4-2 写完后大纲改过的集：判断和剧本页同一个；审稿 Word 信息表多「提醒」一行', async () => {
  assert.equal(isStale({ planHash: 'a' }, { basedOnPlanHash: 'b' }), true);
  assert.equal(isStale({ planHash: 'a' }, { basedOnPlanHash: 'a' }), false);
  assert.equal(isStale({ planHash: 'a' }, {}), false);
  assert.equal(isStale({}, { basedOnPlanHash: 'b' }), false);
  const m = model();
  assert.deepEqual(m.episodes.map((e) => e.stale), [false, true]);
  const d = await buildReviewDocx(m);
  const n = d.documentXml.split('这一集写完后，分集大纲改过').length - 1;
  assert.equal(n, 1);
  assert.ok(d.documentXml.includes('>提醒<'));
  const blocks = reviewPreviewBlocks(m, { max: 2 });
  assert.equal(JSON.stringify(blocks).split('这一集写完后，分集大纲改过').length - 1, 1);
  const infos = blocks.filter((b) => b.t === 'info');
  assert.deepEqual(infos.map((b) => b.rows.some((r) => r.tone === 'warn')), [false, true], '只有第 2 集多一行提醒');
  assert.deepEqual(infos[1].rows.at(-1), { k: '提醒', v: '这一集写完后，分集大纲改过', tone: 'warn' });
});

test('18.4-4 总览里第一集的「接」写「（第一集，开门见山）」，和信息表一致', async () => {
  assert.equal(pickupText({ no: 1, pickup: '' }), '（第一集，开门见山）');
  assert.equal(pickupText({ no: 3, pickup: '' }), '（开门见山）');
  assert.equal(pickupText({ no: 1, pickup: '接住' }), '接住');
  const m = model();
  const d = await buildReviewDocx(m);
  assert.equal(d.documentXml.split('（第一集，开门见山）').length - 1, 2, '总览一次 + 信息表一次');
  assert.ok(!/>（开门见山）</.test(d.documentXml));
  assert.equal(previewText(m).split('（第一集，开门见山）').length - 1, 2);
});

test('18.3-4 旧稿（不在现在大纲里的剧本）三种导出都不带', async () => {
  const sc = scripts();
  const orphan = { episodeId: 'e009', status: 'draft', title: '旧稿标题不该出现', pickup: '', core: '旧稿', hook: '',
    scenes: [{ id: 's9', io: '内', place: '旧地方', time: '夜', beats: [beat('△ 旧稿里的一条，不该导出。')] }] };
  const all = new Map([...sc, orphan].map((s) => [s.episodeId, s]));
  const fakeStore = {
    getProject: async () => ({ id: 'p1', title: '雾港来信', settings: {} }),
    getPlan: async () => ({ episodes: EPS }),
    getBible: async () => ({}),
    getChapters: async () => ({ chapters: [{ id: 'c0001', no: 1 }] }),
    getScript: async (pid, id) => all.get(id) || null,
  };
  const sel = await pickEpisodes(fakeStore, 'p1', { from: 1, to: 99 });
  assert.deepEqual(sel.picked.map((x) => x.ep.id), ['e001', 'e002']);
  const m = buildModel({ ...sel, withSec: true, withSrc: true });
  assert.ok(!buildPlaintext(m).includes('旧稿'));
  assert.ok(!(await buildReviewDocx(m)).documentXml.includes('旧稿'));
  for (const f of (await buildPipeline(m)).files) {
    const t = f.text != null ? f.text : await docxTexts(f.buffer);
    assert.ok(!t.includes('旧稿'), f.rel);
  }
});

test('读回流水线 Word 的字确实读得到（上面「不带旧稿」不是空检查）', async () => {
  const m = model();
  const f = (await buildPipeline(m)).files.find((x) => x.buffer);
  assert.ok((await docxTexts(f.buffer)).includes('卷帘门被风拍得直响'));
});

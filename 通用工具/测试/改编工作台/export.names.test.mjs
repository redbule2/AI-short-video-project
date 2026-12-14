// 给流水线的 Word：说话的人名字以「远景」「特写」「备注」这类词结尾的（李远景），流水线自己（公用/核心.js 的 parseLine）不认成台词，
// 以前照「名字：台词」写进去，流水线读回来是一行认不出的字。12-14 起导出照 核心.js 的认法判断名字，这样的写成「△ 李远景说：……」并提醒。
// 这里照流水线读剧本的路子（核心.js 的 readDocx → parseScripts → lintScript）把导出的 Word 读回来核对。示例内容都是自编的。
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { buildModel } from '../../改编工作台/server/export/model.mjs';
import { buildPipeline, pipelineEpisode, pipelineNameOk } from '../../改编工作台/server/export/pipeline.mjs';
import { Core } from '../../改编工作台/server/lib/core.mjs';
import { parseLines } from '../../改编工作台/js/core/scriptfmt.js';

// 名字后面是流水线不认的词（核心.js 的 NOT_SPEAKER）
const BAD = ['李远景', '张近景', '王空镜', '何转场', '赵时长', '孙画面', '周镜头', '冯特写', '陈闪回', '郑记录', '钱备注', '吴提示'];

let seq = 0;
const beat = (text) => ({ id: 'b' + (++seq), text, sec: null, src: null, fidelity: 'orig', origin: 'user', locked: false });

function model() {
  const lines = [
    '△ 码头上起雾了。',
    '林见夏（低声）：谁在外面？',
    ...BAD.map((n, i) => (i % 3 === 1 ? `${n}（小声）：第 ${i + 1} 句。` : i % 3 === 2 ? `${n}OS：第 ${i + 1} 句。` : `${n}：第 ${i + 1} 句。`)),
    '旁白：那一年冬天来得早。',
    '字幕：雾港',
    '音效：汽笛',
  ];
  const script = { episodeId: 'e001', status: 'edited', title: '退潮前', pickup: '', core: '见夏收到一封信', hook: '信是谁写的？',
    scenes: [
      { id: 's1', io: '内', place: '修理铺', time: '夜', tag: '', beats: lines.map(beat) },
      { id: 's2', io: '外', place: '码头', time: '晨', tag: '', beats: [beat('李远景：船回来了。')] },
    ], suggestions: [], notes: [] };
  return buildModel({
    project: { title: '雾港来信', settings: {} }, plan: {},
    bible: { characters: [{ name: '林见夏', aliases: [], identity: '修理铺的夜班修理工', look: '' }] },
    chapters: { chapters: [] },
    picked: [{ ep: { id: 'e001', no: 1, title: '退潮前', people: ['林见夏', '冯特写'], chapters: [] }, script }],
    withSec: false, withSrc: false, now: new Date(2026, 11, 14, 10, 0, 0),
  });
}

// 编剧页（scriptfmt）当成台词的那几个：导出时要改写的就是它们（「吴提示」这种编剧页本来就当画面）
const SAID = BAD.filter((n) => parseLines(`${n}：好`)[0].type === 'dialog');

describe('流水线的名字照 核心.js 的认法', () => {
  test('名字以流水线不认的词结尾：都不算能写成台词的名字；只是中间带着这些字的照常', () => {
    for (const n of BAD) {
      assert.equal(Core.parseLine(`${n}：好`), null, `${n}：流水线本来就不认成台词`);
      assert.equal(pipelineNameOk(n), false, n);
    }
    for (const n of ['林见夏', '远景明', '特写哥哥', '注意', '阿婆']) assert.equal(pipelineNameOk(n), true, n);
    assert.ok(SAID.length >= 8, '大部分在编剧页里是台词：' + SAID.join('、'));
  });

  test('这些人的台词写成「△ 某某说：……」，每个名字提醒一次；人物表里没有他们', () => {
    const m = model();
    const built = pipelineEpisode(m.episodes[0], m);
    const texts = built.lines.map((l) => l.text);
    for (const n of SAID) {
      assert.ok(texts.some((t) => t.startsWith(`△ ${n}说：`)), `${n} 写成了画面`);
      assert.ok(!texts.some((t) => t.startsWith(`${n}：`) || t.startsWith(`${n}（`)), `${n} 没写成台词`);
      assert.equal(built.warnings.filter((w) => w.includes(`「${n}」不像人名`)).length, 1, `${n} 提醒一次`);
    }
    assert.ok(texts.includes('△ 李远景说：船回来了。'), '第二场的也改');
    assert.equal(built.warnings.filter((w) => w.includes('「冯特写」不像人名')).length, 1, '大纲里的名字也查');
    const cast = texts.find((t) => t.startsWith('人物：'));
    assert.equal(cast, '人物：林见夏（修理铺的夜班修理工）、旁白');
    assert.ok(texts.includes('林见夏（低声）：谁在外面？'));
  });

  describe('导出的 Word 照流水线的读法读回来', () => {
    let doc;
    let txt;
    let paras;
    before(async () => {
      const out = await buildPipeline(model());
      txt = out.files[0].text;
      paras = await Core.readDocx(out.files[1].buffer);
      const got = Core.parseScripts(paras, '1-1');
      assert.equal(got.segs.length, 1);
      doc = got.segs[0];
    });

    test('一段：段号、段名、段头三行、备注都认得', () => {
      assert.equal(doc.seg, '1-1');
      assert.equal(doc.name, '退潮前');
      const head = doc.sections[0].blocks.map((b) => Core.labelOf(b.text));
      assert.deepEqual(head, ['场景', '人物', '梗概']);
      assert.equal(doc.sections[2].blocks.length, 1);
    });

    test('正文每一行都是 △ 画面、台词、字幕、音效中的一种；台词的人都在人物表里（流水线自己的检查一条不报）', () => {
      const body = doc.sections[1].blocks.map((b) => b.text);
      assert.ok(body.length >= BAD.length + 6);
      for (const t of body) assert.notEqual(Core.scriptRole(t, 'body'), 'plain', t);
      const who = new Set(body.filter((t) => Core.scriptRole(t, 'body') === 'line').map((t) => Core.parseLine(t).who));
      assert.deepEqual([...who].sort(), ['旁白', '林见夏'].sort());
      const issues = Core.lintScript(doc).map((x) => JSON.stringify(x));
      assert.ok(!issues.some((x) => /不是 △ 动作|不在人物表里/.test(x)), issues.join('\n'));
    });

    test('读回来的字和合在一起的文本一字不差', () => {
      assert.equal(paras.map((p) => p.text).join('\n') + '\n', txt);
    });
  });
});

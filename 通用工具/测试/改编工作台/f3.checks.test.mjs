// F3：「检查」——钩子不放过平收（规格 18.5 第 4 条）、不冤枉群演（18.5 第 5 条）、「新编」（18.4 第 1 条）、
// 提到了后面才出场的人（18.5 第 1 条，约定表里 id: "banned" 那一项）。另用系统临时目录 gzt-tests/验收-data 里的真稿做回归（只读，没有就跳过）。
// 跑法：node --test 通用工具/测试/改编工作台/f3.checks.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runChecks } from '../../改编工作台/js/core/checks.js';
import { serializeEpisode } from '../../改编工作台/js/core/scriptfmt.js';
import { checkEpisodeText } from '../../改编工作台/server/ai/writelib.mjs';

const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
let k = 0;
const beat = (text, o = {}) => ({ id: `b${++k}`, text, ...o });
const script = (lastText) => ({ scenes: [{ id: 's1', io: '内', place: '修理铺', time: '夜', beats: [beat('△ 林见夏蹲在门口修收音机。'), beat(lastText)] }] });
const hookOf = (lastText, hook) => runChecks({ script: script(lastText), episode: { no: 1, hook } }).find((r) => r.id === 'hook');

describe('钩子（E6 designNotes 第 1 条里的例子）', () => {
  test('「算了，睡觉。明天再说。」→ 提醒', () => {
    const r = hookOf('林见夏：算了，睡觉。明天再说。', '有人敲卷帘门');
    assert.equal(r.level, 'warn'); assert.equal(r.title, '结尾像是平平收住了');
  });
  test('「字幕：第一集完，下集更精彩」→ 提醒', () => {
    assert.equal(hookOf('字幕：第一集完，下集更精彩', '有人敲卷帘门').level, 'warn');
  });
  test('「音效：咚、咚、咚——有人在敲卷帘门。」（大纲的钩是「有人敲卷帘门」）→ 留了钩子', () => {
    const r = hookOf('音效：咚、咚、咚——有人在敲卷帘门。', '有人敲卷帘门');
    assert.equal(r.level, 'ok'); assert.equal(r.title, '结尾留了钩子');
  });
  test('问句结尾 → 留了钩子（台词、旁白、画面都一样；收尾的引号不算）', () => {
    for (const t of ['林见夏：谁在外面？', '旁白：她会回来吗？', '△ 他问：「是你吗？」', '林见夏OS：今晚……', '△ 门缝底下伸进来一只手——']) {
      assert.equal(hookOf(t, '').level, 'ok', t);
    }
  });
  test('问完马上有人答、平平的画面 → 提醒', () => {
    assert.equal(hookOf('林见夏：谁？\n陈阿婆：我呀。', '有人敲卷帘门').level, 'warn');
    assert.equal(hookOf('△ 两人一起吃了早饭。', '有人敲卷帘门').level, 'warn');
  });
});

describe('群演和新编', () => {
  const BIBLE = { characters: [{ name: '林见夏', aliases: ['见夏'], firstChapter: 'c0001' }] };
  test('客人、店员、老板、服务员、司机、路人、男人、女人、老人、小孩、众人、大家、群演、警察、医生、护士 当说话人不报', () => {
    const who = ['客人', '店员', '老板', '服务员', '司机', '路人', '男人', '女人', '老人', '小孩', '众人', '大家', '群演', '警察', '医生', '护士', '客人甲', '路人乙', '警察2', '锁匠'];
    const s = { scenes: [{ id: 's', place: '街', beats: who.map((w) => beat(`${w}：快走！`)) }] };
    const names = runChecks({ script: s, bible: BIBLE }).filter((r) => r.id === 'names');
    assert.deepEqual(names.map((r) => [r.level, r.title]), [['ok', '人物名都在档案里']]);
  });
  test('有名有姓的生人照报', () => {
    const s = { scenes: [{ id: 's', place: '街', beats: [beat('赵大勇：站住！')] }] };
    assert.equal(runChecks({ script: s, bible: BIBLE }).find((r) => r.id === 'names').title, '「赵大勇」不在人物档案里');
  });
  test('「新编」不写成「AI 新编」', () => {
    const s = { scenes: [{ id: 's', place: '街', beats: [beat('△ 甲', { fidelity: 'new' })] }] };
    const r = runChecks({ script: s }).find((x) => x.id === 'fresh');
    assert.equal(r.title, '有 1 条是新编的，原著里没有');
    assert.doesNotMatch(JSON.stringify(r), /AI/);
  });
});

describe('提到了后面才出场的人（id: banned）', () => {
  const BIBLE = { characters: [
    { name: '林见夏', aliases: ['见夏'], firstChapter: 'c0001' },
    { name: '周屿', aliases: [], firstChapter: 'c0004' },
    { name: '王小雨', aliases: ['小雨', '客人'], firstChapter: 'c0009' },
    { name: '陈阿婆', aliases: ['阿婆'], firstChapter: 'c0001' },
    { name: '阿婆的孙女', aliases: ['阿婆'], firstChapter: 'c0010' },
  ] };
  const ep = { no: 1, chapters: ['c0001', 'c0002'], people: ['林见夏'] };
  const s = { scenes: [{ id: 's', place: '街', beats: [beat('△ 窗外下着小雨。'), beat('林见夏：阿婆，周屿呢？'), beat('林见夏：客人走了吗？')] }] };
  test('出一项 warn，带 beatId；泛称别名、和已出场的人同名的别名不算', () => {
    const rs = runChecks({ script: s, episode: ep, bible: BIBLE }).filter((r) => r.id === 'banned');
    assert.deepEqual(rs.map((r) => [r.level, r.title, r.beatId]), [
      // 规格 19.3 第 4 条：一个人一行，写正式名字（也叫…）
      ['warn', '提到了后面才出场的人：王小雨（也叫小雨）', s.scenes[0].beats[0].id],
      ['warn', '提到了后面才出场的人：周屿', s.scenes[0].beats[1].id],
    ]);
    assert.match(rs[0].sub, /第 1 条/);
  });
  test('大纲里列了的人、已经出场的人、没有章信息时都不报', () => {
    assert.equal(runChecks({ script: s, episode: { ...ep, people: ['林见夏', '周屿', '王小雨'] }, bible: BIBLE }).filter((r) => r.id === 'banned').length, 0);
    assert.equal(runChecks({ script: s, episode: { ...ep, chapters: ['c0009'] }, bible: BIBLE }).filter((r) => r.id === 'banned').length, 0);
    assert.equal(runChecks({ script: s, episode: { no: 1 }, bible: BIBLE }).filter((r) => r.id === 'banned').length, 0);
  });
});

// 真稿回归：真 AI 写的稿子「检查」全过、格式全对（只读，不改任何文件）
describe('真稿回归（gzt-tests/验收-data，只读）', () => {
  const D = path.join(TMP_ROOT, '验收-data/p_4k58f5');
  const has = fs.existsSync(path.join(D, '剧本'));
  test('每一集：结尾留了钩子、人名全在档案、没提后面的人、来回转不变、写作校验没有硬伤', { skip: !has && '没有验收数据' }, () => {
    const J = (p) => JSON.parse(fs.readFileSync(path.join(D, p), 'utf8'));
    const bible = J('档案/bible.json'); const plan = J('分集/plan.json'); const project = J('project.json');
    let n = 0;
    for (const f of fs.readdirSync(path.join(D, '剧本')).filter((x) => /^e\d+\.json$/.test(x))) {
      const s = J(`剧本/${f}`);
      const ep = plan.episodes.find((e) => `${e.id}.json` === f);
      if (!ep) continue;
      n++;
      const r = runChecks({ script: s, episode: ep, bible, settings: project.settings });
      assert.equal(r.find((x) => x.id === 'hook').level, 'ok', `${f} 钩子`);
      assert.ok(!r.some((x) => (x.id === 'names' || x.id === 'banned') && x.level !== 'ok'), `${f} 人名`);
      const txt = serializeEpisode(s, { no: ep.no });
      const c = checkEpisodeText(txt, { settings: project.settings, targetSec: ep.targetSec, no: ep.no, hook: ep.hook });
      assert.deepEqual(c.problems.filter((p) => p.retry).map((p) => p.code), [], `${f} 硬伤`);
      assert.deepEqual(c.parsed.scenes.map((sc) => sc.beats.length), s.scenes.map((sc) => sc.beats.length), `${f} 条数`);
      assert.deepEqual(c.beats.map((b) => b.text), s.scenes.flatMap((sc) => sc.beats.map((b) => b.text.trim())), `${f} 内容`);
    }
    assert.ok(n >= 2);
  });
});

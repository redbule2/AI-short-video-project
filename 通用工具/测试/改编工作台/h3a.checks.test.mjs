// H3a：禁用名单的硬伤、「检查」里后面才出场的人、钩子先去人名、「手心里」（规格 19.3 第 4、5、6、11 条）——纯函数。
// 跑法：node --test 通用工具/测试/改编工作台/h3a.checks.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runChecks, innerWordOf } from '../../改编工作台/js/core/checks.js';
import { serializeEpisode } from '../../改编工作台/js/core/scriptfmt.js';
import { checkEpisodeText, bannedHits, isTitleName } from '../../改编工作台/server/ai/writelib.mjs';

let seq = 0;
const beat = (text) => ({ id: `b${++seq}`, text, sec: null });
const script = (...texts) => ({ scenes: [{ id: 's', io: '内', place: '修理铺', time: '夜', beats: texts.map(beat) }] });
const rows = (res, id) => res.filter((r) => r.id === id);

function ep({ last } = {}) {
  const L = ['第1集｜来信', '接：', '讲：', '钩：', ''];
  for (let s = 1; s <= 2; s++) {
    L.push(`场${s}｜内｜修理铺${s}｜夜`);
    for (let k = 1; k <= 6; k++) {
      const n = (s - 1) * 6 + k;
      L.push(`【${n}】〔第1章〕`);
      if (n === 12 && last) L.push(...last);
      else L.push(`△ 林见夏推开第${n}道门，伸手摸到墙上的开关，灯没亮，她又按了两下。`, `林见夏：有人吗？这里是第${n}间。`);
    }
  }
  L.push('（第1集完）');
  return L.join('\n') + '\n';
}
const OPT = { no: 1, targetSec: 120, hook: '门外有人' };
const hardBanned = (r) => r.problems.some((p) => p.code === 'banned' && p.retry);

describe('禁用名单的硬伤（规格 19.3 第 6 条，opts.bannedTold）', () => {
  const later = ['叶知秋', '知秋', '黑衣人', '大小姐', '沈青禾'];
  const formal = ['叶知秋', '黑衣人', '大小姐', '沈青禾'];
  test('「一叶知秋」撞上后面才出场的「叶知秋」：不在 bannedTold 里只提醒，在里面才算硬伤', () => {
    const last = ['△ 一叶知秋，梧桐落了一地。', '林见夏：门外有人？'];
    const notTold = checkEpisodeText(ep({ last }), { ...OPT, banned: later, bannedFormal: formal, bannedTold: ['沈青禾'] });
    assert.equal(hardBanned(notTold), false);
    assert.match(notTold.problems.find((p) => p.code === 'banned').msg, /叶知秋/);
    const told = checkEpisodeText(ep({ last }), { ...OPT, banned: later, bannedFormal: formal, bannedTold: ['叶知秋'] });
    assert.equal(hardBanned(told), true);
    // 没给 bannedTold：按全部都列过
    assert.equal(hardBanned(checkEpisodeText(ep({ last }), { ...OPT, banned: later, bannedFormal: formal })), true);
  });
  test('「黑衣人」「大小姐」这类称呼式的正式名字出现在正文：只提醒；当说话人：硬伤', () => {
    for (const line of ['△ 几个黑衣人冲进修理铺。', '林见夏：大小姐，你回来了？']) {
      const r = checkEpisodeText(ep({ last: [line] }), { ...OPT, banned: later, bannedFormal: formal, bannedTold: later });
      assert.equal(hardBanned(r), false, line);
      assert.ok(r.problems.some((p) => p.code === 'banned' && !p.retry), line);
    }
    for (const line of ['黑衣人：把信交出来。', '大小姐：你是谁？']) {
      const r = checkEpisodeText(ep({ last: [line] }), { ...OPT, banned: later, bannedFormal: formal, bannedTold: later });
      assert.equal(hardBanned(r), true, line);
    }
  });
  test('列给 AI 的 3 字正式名字出现在正文、不是称呼式：硬伤', () => {
    const r = checkEpisodeText(ep({ last: ['△ 墙上贴着沈青禾的照片。', '林见夏：门外有人？'] }), { ...OPT, banned: later, bannedFormal: formal, bannedTold: later });
    assert.equal(hardBanned(r), true);
  });
  test('isTitleName / bannedHits', () => {
    for (const n of ['黑衣人', '大小姐', '钱老板', '郑站长', '蒙面者', '船长']) assert.equal(isTitleName(n), true, n);
    for (const n of ['叶知秋', '沈青禾', '林见夏', '欧阳明远']) assert.equal(isTitleName(n), false, n);
    const h = bannedHits([{ text: '△ 一叶知秋。\n叶知秋：嗯。' }], later, { formal, told: [] });
    assert.deepEqual(h.map((x) => x.hard), [[], ['叶知秋']], '说话人不看 told');
  });
});

describe('「检查」：提到了后面才出场的人（规格 19.3 第 4 条）', () => {
  const BIBLE = { characters: [
    { name: '林见夏', aliases: ['见夏'], firstChapter: 'c0001' },
    { name: '林小雨', aliases: ['小雨'], firstChapter: 'c0004' },
    { name: '欧阳明远', aliases: ['明远', '欧阳'], firstChapter: 'c0005' },
    { name: '雷震', aliases: ['大哥'], firstChapter: 'c0006' },
    { name: '海安号船长', aliases: ['船长'], firstChapter: 'c0007' },
  ] };
  const EP = { no: 1, chapters: ['c0001', 'c0002', 'c0003'], people: ['林见夏'] };
  test('一个人只出一行：「林小雨（也叫小雨）」；长名字里带出来的短别名不另算', () => {
    const s = script('林见夏：林小雨？', '△ 小雨推门进来。', '△ 欧阳明远推门。\n林见夏：明远？');
    const r = rows(runChecks({ script: s, episode: EP, bible: BIBLE }), 'banned');
    assert.deepEqual(r.map((x) => x.title), ['提到了后面才出场的人：林小雨（也叫小雨）', '提到了后面才出场的人：欧阳明远（也叫明远）']);
    assert.equal(r[0].beatId, s.scenes[0].beats[0].id);
    assert.match(r[0].sub, /^第 1 条/);
  });
  test('只提到别名：照样写正式名字，也叫后面写别名', () => {
    const r = rows(runChecks({ script: script('△ 窗外，小雨在敲门。'), episode: EP, bible: BIBLE }), 'banned');
    assert.deepEqual(r.map((x) => x.title), ['提到了后面才出场的人：林小雨（也叫小雨）']);
  });
  test('别名是泛称（大哥、船长）不报，和服务端同一张泛称表', () => {
    assert.equal(rows(runChecks({ script: script('林见夏：大哥，船长说今晚不出海。'), episode: EP, bible: BIBLE }), 'banned').length, 0);
  });
  test('先后按 chapterOrder（章节表的顺序）算；没给才退回 id 里的数字', () => {
    // 拆过章：c0018 排在第 4 个（第 3 章后面），周屿第一次出场在 c0018
    const bible = { characters: [{ name: '林见夏', aliases: [], firstChapter: 'c0001' }, { name: '周屿', aliases: ['周家那孩子'], firstChapter: 'c0018' }] };
    const order = new Map(['c0001', 'c0002', 'c0003', 'c0018', 'c0004', 'c0005', 'c0006'].map((id, i) => [id, i]));
    const s = script('林见夏：周屿，周家那孩子呢？');
    const ep3 = { no: 3, chapters: ['c0005', 'c0006'], people: ['林见夏'] };
    assert.equal(rows(runChecks({ script: s, episode: ep3, bible, chapterOrder: order }), 'banned').length, 0);
    assert.equal(rows(runChecks({ script: s, episode: ep3, bible, chapterOrder: Object.fromEntries(order) }), 'banned').length, 0, '对象也行');
    assert.equal(rows(runChecks({ script: s, episode: ep3, bible }), 'banned').length, 1, '没给 chapterOrder：按 id 数字（旧办法）');
    // 第 1 集（c0001–c0003）：周屿确实还没出场
    assert.deepEqual(rows(runChecks({ script: s, episode: { no: 1, chapters: ['c0001', 'c0003'], people: [] }, bible, chapterOrder: order }), 'banned').map((x) => x.title),
      ['提到了后面才出场的人：周屿（也叫周家那孩子）']);
  });
});

describe('钩子：先去人名，看最后一条不空的条（规格 19.3 第 5 条）', () => {
  const BIBLE = { characters: [{ name: '林见夏', aliases: ['见夏'], firstChapter: 'c0001' }, { name: '陈阿婆', aliases: ['阿婆'], firstChapter: 'c0001' }] };
  const EP = { no: 1, chapters: ['c0001'], people: ['林见夏'], hook: '林见夏攥着缠红绳的铜钥匙，冲进雾里奔向灯塔。' };
  const hookOf = (s, extra = {}) => runChecks({ script: s, episode: { ...EP, ...extra }, bible: BIBLE }).find((r) => r.id === 'hook');
  test('「林见夏回到铺子里，把铜钥匙放进抽屉，关灯睡觉。」判平收', () => {
    const h = hookOf(script('△ 甲。', '△ 林见夏回到铺子里，把铜钥匙放进抽屉，关灯睡觉。'));
    assert.equal(h.level, 'warn'); assert.equal(h.title, '结尾像是平平收住了');
    assert.equal(hookOf(script('△ 第二天，林见夏把钥匙还给了阿婆，一切恢复了平静。')).level, 'warn');
  });
  test('真停在大纲的钩上：照样留了钩子', () => {
    assert.equal(hookOf(script('△ 林见夏攥紧缠红绳的铜钥匙，冲进雾里，奔向灯塔。')).level, 'ok');
  });
  test('没有档案时，这一集里说话的人也当人名去掉', () => {
    const h = runChecks({ script: script('林见夏：走了。', '△ 林见夏回到铺子里，把铜钥匙放进抽屉，关灯睡觉。'), episode: { no: 1, hook: EP.hook } }).find((r) => r.id === 'hook');
    assert.equal(h.level, 'warn');
  });
  test('最后一条是空的、只有备注：看前一条不空的', () => {
    const s = script('△ 甲。', '林见夏：门外是谁？', '', '// 待补');
    const h = hookOf(s);
    assert.equal(h.level, 'ok'); assert.equal(h.beatId, s.scenes[0].beats[1].id);
  });
  test('服务端校验同一条规则：平收记 hook 提醒', () => {
    const r = checkEpisodeText(ep({ last: ['△ 林见夏回到铺子里，把铜钥匙放进抽屉，关灯睡觉。'] }), { ...OPT, hook: EP.hook });
    assert.ok(r.problems.some((p) => p.code === 'hook' && !p.retry));
    const ok = checkEpisodeText(ep({ last: ['△ 林见夏攥紧缠红绳的铜钥匙，冲进雾里，奔向灯塔。'] }), { ...OPT, hook: EP.hook });
    assert.ok(!ok.problems.some((p) => p.code === 'hook'));
  });
});

describe('「拍不出来」不冤枉「手心里」（规格 19.3 第 11 条）', () => {
  test('手心里、湖心中不算；心里、心中照报', () => {
    for (const t of ['周屿低头看着手心里那圈褪成粉色的红绳', '船停在湖心中', '靶心里插着一支箭', '掌心里攥着钥匙']) assert.equal(innerWordOf(t), null, t);
    for (const t of ['她心里一沉', '林见夏心中发慌', '手心里攥着信，她心里明白了']) assert.ok(innerWordOf(t), t);
    const r = runChecks({ script: script('△ 周屿低头看着手心里那圈褪成粉色的红绳。', '△ 手心里攥着信，她心里明白了。') });
    const inner = rows(r, 'inner');
    assert.equal(inner.length, 1);
    assert.match(inner[0].sub, /她心里明白了/);
  });
  test('服务端校验的「心理活动」同一个认法', () => {
    const r = checkEpisodeText(ep({ last: ['△ 周屿低头看着手心里那圈褪成粉色的红绳。', '林见夏：门外有人？'] }), OPT);
    assert.ok(!r.problems.some((p) => p.code === 'inner'));
  });
});

// 真稿回归（只读 fixtures/真稿）：「检查」钩子全判留了钩子、AI 那条路一条硬伤都没有
describe('真稿回归（fixtures/真稿）', () => {
  const REAL = path.join(import.meta.dirname, 'fixtures/真稿');
  const has = fs.existsSync(REAL);
  test('每一集：钩子 ok、走 checkEpisodeText 没有要重写的', { skip: !has && '没有验收2数据' }, () => {
    let n = 0;
    for (const pid of fs.readdirSync(REAL).filter((d) => d.startsWith('p_'))) {
      const dir = path.join(REAL, pid);
      if (!fs.existsSync(path.join(dir, '剧本'))) continue;
      const J = (p) => JSON.parse(fs.readFileSync(path.join(dir, p), 'utf8'));
      const bible = J('档案/bible.json'); const plan = J('分集/plan.json'); const proj = J('project.json');
      const chs = J('原著/chapters.json').chapters.filter((c) => !c.hidden);
      const order = new Map(chs.map((c, i) => [c.id, i]));
      for (const f of fs.readdirSync(path.join(dir, '剧本')).filter((x) => x.endsWith('.json'))) {
        const s = J(`剧本/${f}`);
        const e = plan.episodes.find((x) => x.id === s.episodeId);
        const res = runChecks({ script: s, episode: e, bible, settings: proj.settings, chapterOrder: order });
        assert.equal(res.find((r) => r.id === 'hook')?.level, 'ok', `${pid}/${f}`);
        assert.equal(rows(res, 'banned').length, 0, `${pid}/${f}`);
        const idToNo = new Map(chs.map((c) => [c.id, c.no]));
        const text = serializeEpisode(s, { no: e.no, chapterIdToNo: idToNo });
        const r = checkEpisodeText(text, { settings: proj.settings, no: e.no, hook: e.hook, bible, people: e.people, noToChapterId: (k) => chs.find((c) => c.no === Number(k))?.id ?? null });
        assert.deepEqual(r.problems.filter((p) => p.retry), [], `${pid}/${f}`);
        assert.ok(!r.problems.some((p) => p.code === 'hook'), `${pid}/${f}`);
        n++;
      }
    }
    assert.ok(n >= 12, `只找到 ${n} 集`);
  });
});

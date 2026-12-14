// F3：格式稍微走样也认得（规格 18.5 第 3 条）、禁用名单不按子串冤枉人（18.5 第 1 条）——纯函数。
// 跑法：node --test 通用工具/测试/改编工作台/f3.format.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseEpisodeText, serializeEpisode, parseSceneLine, isEndLine, beatHeaderOf } from '../../改编工作台/js/core/scriptfmt.js';
import { checkEpisodeText, stripMarkers, stripWrapperInfo, bannedHits, hasEndLine } from '../../改编工作台/server/ai/writelib.mjs';

// 3 场 12 条的标准整集稿（每条约 10 秒）
function ep({ scene = (s, p) => `场${s}｜外｜${p}｜夜`, beat = (n) => `【${n}】〔第1章〕`, end = '（第1集完）', last } = {}) {
  const L = ['第1集｜码头', '接：开场', '讲：周屿守夜', '钩：门外有人敲门', ''];
  let n = 1;
  for (let s = 1; s <= 3; s++) {
    L.push(scene(s, ['码头', '修理铺', '渔船'][s - 1]));
    for (let k = 0; k < 4; k++, n++) {
      L.push(beat(n));
      if (n === 12 && last) L.push(...last);
      else L.push('△ 周屿蹲在码头上补渔网，手指冻得发红，远处汽笛一声接一声地响。', '周屿：今天谁来过？你看见没有？');
    }
  }
  if (end) L.push('', end);
  return L.join('\n') + '\n';
}
const OPTS = { settings: {}, targetSec: 120, no: 1, hook: '门外有人敲门', banned: [] };
const retry = (r) => r.problems.filter((p) => p.retry).map((p) => p.code);
const shape = (p) => p.scenes.map((sc) => `${sc.io}|${sc.place}|${sc.time}:${sc.beats.length}`).join(' ; ');
const STD = '外|码头|夜:4 ; 外|修理铺|夜:4 ; 外|渔船|夜:4';

describe('场景行四种走样 + 第N场', () => {
  const cases = {
    '场N：': (s, p) => `场${s}：外｜${p}｜夜`,
    '场景N｜': (s, p) => `场景${s}｜外｜${p}｜夜`,
    '**场N｜…**': (s, p) => `**场${s}｜外｜${p}｜夜**`,
    '### 场N｜': (s, p) => `### 场${s}｜外｜${p}｜夜`,
    '第N场｜': (s, p) => `第${s}场｜外｜${p}｜夜`,
    '半角竖线': (s, p) => `场${s}|外|${p}|夜`,
  };
  for (const [k, scene] of Object.entries(cases)) {
    test(k, () => {
      const r = checkEpisodeText(ep({ scene }), OPTS);
      assert.equal(shape(r.parsed), STD);
      assert.deepEqual(retry(r), []);
      assert.ok(!r.beats.some((b) => /场/.test(b.text.split('\n')[0])), '场景行不进正文');
    });
  }
  test('不像场景行的话不误认', () => {
    for (const t of ['场面一度失控。', '第3场比赛开始了', '场务：快点', '场景很乱']) assert.equal(parseSceneLine(t), null, t);
  });
});

describe('结尾行', () => {
  for (const end of ['（第1集完）', '（本集完）', '【第1集完】', '第1集完', '（第1集·完）', '（完）', '全剧终', '（第一集 完）']) {
    test(end, () => {
      assert.ok(isEndLine(end));
      const r = checkEpisodeText(ep({ end }), OPTS);
      assert.deepEqual(retry(r), [], '认得出结尾，不算没写完');
      assert.ok(!r.beats.at(-1).text.includes('完'), '结尾行不进正文');
    });
  }
  test('没有结尾行才算没写完；普通句子不算结尾', () => {
    assert.deepEqual(retry(checkEpisodeText(ep({ end: '' }), OPTS)), ['truncated']);
    for (const t of ['完了', '她说完了。', '林见夏：完。', '第1集']) assert.equal(isEndLine(t), false, t);
    assert.equal(hasEndLine('a\n（本集完）\n'), true);
  });
});

describe('条号两种写法', () => {
  test('### 【n】', () => {
    const r = checkEpisodeText(ep({ beat: (n) => `### 【${n}】〔第1章〕` }), OPTS);
    assert.equal(r.beats.length, 12); assert.deepEqual(retry(r), []);
    assert.ok(r.beats.every((b) => b.srcNo === 1));
  });
  test('单独一行的 n. / n、', () => {
    for (const fmt of [(n) => `${n}.`, (n) => `${n}、`, (n) => `**【${n}】**`]) {
      const r = checkEpisodeText(ep({ beat: fmt }), OPTS);
      assert.equal(r.beats.length, 12, fmt(1)); assert.deepEqual(retry(r), []);
    }
    assert.equal(beatHeaderOf('1、先去码头'), null, '后面跟着正文的不算条号');
  });
  test('认不出条号：原因直接说格式，不报条数', () => {
    const r = checkEpisodeText(ep({ beat: (n) => `（${n}）` }), OPTS);
    const few = r.problems.find((p) => p.code === 'few');
    assert.ok(few && few.retry);
    assert.match(few.msg, /每条单独一行、以【n】开头，前面不要加 # 或 1\./);
    assert.doesNotMatch(few.msg, /只有 \d+ 条/);
  });
});

describe('只有一种情况算硬伤：像场景行却没解析出带地点的场', () => {
  test('「场：码头，夜」认不出 → sceneFmt 重写，原因说对', () => {
    const r = checkEpisodeText(ep({ scene: (s, p) => `场：${p}，夜` }), OPTS);
    const p = r.problems.find((x) => x.code === 'sceneFmt');
    assert.ok(p && p.retry);
    assert.match(p.msg, /场1｜内｜地点｜时间/);
  });
  test('本来就只有一场、写了地点的正常稿不误伤', () => {
    const t = ep().replace(/\n场2｜外｜修理铺｜夜/, '').replace(/\n场3｜外｜渔船｜夜/, '');
    const r = checkEpisodeText(t, OPTS);
    assert.equal(r.parsed.scenes.length, 1);
    assert.deepEqual(retry(r), []);
  });
  test('没写场景行（只有条）：只记 place，不重写', () => {
    const t = ep().replace(/^场\d｜.*\n/gm, '');
    const r = checkEpisodeText(t, OPTS);
    assert.deepEqual(retry(r), []);
    assert.ok(r.problems.some((p) => p.code === 'place' && !p.retry));
  });
});

describe('开头的客套话', () => {
  test('「第1集剧本如下：」切掉', () => {
    const r = stripWrapperInfo('第1集剧本如下：\n\n' + ep());
    assert.ok(r.text.startsWith('第1集｜码头'));
    const c = checkEpisodeText('第1集剧本如下：\n\n' + ep(), OPTS);
    assert.equal(c.parsed.title, '码头'); assert.equal(c.beats.length, 12);
  });
});

describe('编剧的规矩稿子：解析结果不变，来回转一趟条数和内容不变', () => {
  test('serialize → parse → serialize → parse', () => {
    const p1 = parseEpisodeText(ep());
    const t2 = serializeEpisode({ title: '码头', pickup: '开场', core: '周屿守夜', hook: '门外有人敲门', scenes: p1.scenes.map((sc) => ({ ...sc, beats: sc.beats.map((b) => ({ ...b, src: 'c0001' })) })) }, { no: 1 });
    const p2 = parseEpisodeText(t2);
    assert.equal(shape(p2), STD);
    assert.deepEqual(p2.scenes.flatMap((s) => s.beats.map((b) => b.text)), p1.scenes.flatMap((s) => s.beats.map((b) => b.text)));
    const p3 = parseEpisodeText(serializeEpisode({ scenes: p2.scenes }, { no: 1 }));
    assert.deepEqual(p3.scenes.flatMap((s) => s.beats.map((b) => b.text)), p2.scenes.flatMap((s) => s.beats.map((b) => b.text)));
  });
  test('没有条号的纯文本：空行分条，照旧', () => {
    const p = parseEpisodeText('场1｜内｜铺子｜夜\n△ 甲。\n周屿：走。\n\n△ 乙。\n');
    assert.equal(p.scenes[0].beats.length, 2);
  });
});

describe('建议里的新写法也认走样的格式（stripMarkers）', () => {
  for (const [k, t] of Object.entries({
    heading: '### 【3】〔第2章〕\n△ 她推开门。\n林见夏：有人吗？',
    bold: '**场2：内｜修理铺｜夜**\n【3】\n△ 她推开门。\n林见夏：有人吗？',
    jing: '场景2｜内｜修理铺｜夜\n3.\n△ 她推开门。\n林见夏：有人吗？',
    end: '△ 她推开门。\n林见夏：有人吗？\n（本集完）',
  })) {
    test(k, () => assert.equal(stripMarkers(t), '△ 她推开门。\n林见夏：有人吗？'));
  }
});

describe('禁用名单（规格 18.5 第 1 条）', () => {
  const late = ['王小雨', '小雨', '大海'];
  const FORMAL = ['王小雨', '大海'];
  const o = (extra) => ({ ...OPTS, banned: late, bannedFormal: FORMAL, ...extra });
  test('别名「小雨」撞上「下着小雨」、「大海」撞上「望着大海」：只提醒，不重写', () => {
    const r = checkEpisodeText(ep({ last: ['△ 窗外下着小雨，周屿望着大海发呆，手里攥着一张旧船票。', '周屿：谁在敲门？'] }), o());
    assert.deepEqual(retry(r), []);
    const p = r.problems.find((x) => x.code === 'banned');
    assert.equal(p.retry, false);
    assert.equal(p.msg, '提到了后面才出场的人：小雨（第 12 条）、大海（第 12 条）');
  });
  test('当了说话人：重写，原因点名', () => {
    const r = checkEpisodeText(ep({ last: ['△ 门外站着一个女孩。', '小雨：你是周屿？'] }), o());
    const p = r.problems.find((x) => x.code === 'banned' && x.retry);
    assert.ok(p); assert.match(p.msg, /小雨/); assert.match(p.msg, /第 12 条/);
  });
  test('3 个字以上的正式名字出现在正文：重写；同一行带出来的短别名不再重复记', () => {
    const r = checkEpisodeText(ep({ last: ['△ 门外站着王小雨，浑身湿透。', '周屿：谁？'] }), o());
    assert.deepEqual(retry(r), ['banned']);
    assert.ok(!r.problems.some((x) => x.code === 'banned' && !x.retry));
  });
  test('bannedHits：hard 只含说话人和 3 字正式名', () => {
    const h = bannedHits([{ text: '△ 下着小雨。\n王小雨：嗯。' }], late, { formal: FORMAL });
    assert.deepEqual(h.map((x) => x.hard), [[], ['王小雨']]);
  });
});

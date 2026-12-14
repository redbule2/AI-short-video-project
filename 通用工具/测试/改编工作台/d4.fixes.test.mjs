// D4 这一批修补的纯逻辑：流水线人物身份截法（17.7 第 4 条）、章节尺标签不叠（16.2 第 5 条）、
// 换回冲突时没选的那一版（17.8 第 8 条）、整批再出后对不上的旧剧本怎么说（17.8 第 2 条）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { identityShort, pipelineEpisode } from '../../改编工作台/server/export/pipeline.mjs';
import * as M from '../../改编工作台/js/views/plan/model.js';

test('流水线：人物身份截到第一个逗号 / 顿号 / 句号，最多 12 个字，不留半截话', () => {
  assert.equal(identityShort('灯塔看守，接老看守的班，三年前沉船唯一的目击者'), '灯塔看守');
  assert.equal(identityShort('前任灯塔看守、修理铺东家的老伴'), '前任灯塔看守');
  assert.equal(identityShort('码头工人。后来去了外地'), '码头工人');
  assert.equal(identityShort('老街修理铺的夜班修理工，干了六年'), '老街修理铺的夜班修理工');   // 11 个字，照留
  assert.equal(identityShort('一个在港口开了三十多年杂货铺的老人家'), '', '第一截超过 12 个字：不硬切，不写身份');
  assert.equal(identityShort('邮差（退休）'), '邮差');
  assert.equal(identityShort(''), '');
  assert.equal(identityShort(null), '');
  // 截出来的不带会把「人物：」那一行拆乱的符号
  for (const s of ['甲：乙', '船上的厨子;会修表', '他的师父(瞎了一只眼)']) assert.doesNotMatch(identityShort(s), /[（）()、；;：:，,]/);
});

test('流水线：「人物：」那一行用截好的身份，外貌照旧优先', () => {
  const e = {
    no: 3, title: '退潮', core: '讲', pickup: '', hook: '',
    planPeople: ['周屿', '老秦', '阿坤'],
    scenes: [{ time: '夜', io: '外', place: '码头', beats: [{ text: '周屿：走吧。' }] }],
  };
  const m = {
    mmdd: '12-12', title: '示例',
    characters: [
      { name: '周屿', identity: '灯塔看守，接老看守的班，三年前沉船唯一的目击者', look: '' },
      { name: '老秦', identity: '一个在港口开了三十多年杂货铺的老人家', look: '' },
      { name: '阿坤', identity: '船工，话少', look: '黑瘦，左手缺一根指头' },
    ],
  };
  const { lines } = pipelineEpisode(e, m);
  const people = lines.find((l) => l.text.startsWith('人物：')).text;
  assert.equal(people, '人物：周屿（灯塔看守）、老秦、阿坤（黑瘦，左手缺一根指头）');
});

test('章节尺：高的段都写字；矮的段很密时每隔几段写一个；相邻两个标签上沿相距不小于 16 px', () => {
  const check = (heights) => {
    const plan = M.rulerLabelPlan(heights, { gap: 1 });
    assert.equal(plan.length, heights.length);
    let y = 0; let last = -Infinity;
    heights.forEach((hpx, i) => {
      if (plan[i]) { assert.ok(y - last >= 16, `第 ${i} 段的标签和上一个只隔 ${y - last} px`); last = y; }
      y += hpx + 1;
    });
    return plan;
  };
  // 300 章分 150 集：每段 14 px（最矮），不能一个字都没有，也不能每段都写
  const dense = check(Array(150).fill(14));
  const n = dense.filter(Boolean).length;
  assert.ok(n >= 40 && n <= 80, '很密时每隔一两段写一个，实际写了 ' + n + ' 个');
  // 都够高：每段都写
  assert.ok(check(Array(10).fill(36)).every(Boolean));
  // 高矮混着：高的一定写（矮的不能挤掉后面高的）
  const mix = [14, 14, 40, 14, 14, 14, 18, 14, 22, 14, 14, 14, 14, 30];
  const pm = check(mix);
  mix.forEach((hpx, i) => { if (hpx >= 18) assert.ok(pm[i], `第 ${i} 段 ${hpx} px 应该写字`); });
  // 矮的段紧挨在高段前面：不写（写了就和高段的标签叠上）
  assert.equal(check([40, 14, 18])[1], false);
  assert.deepEqual(check([]), []);
});

test('换回冲突时没选的那一版：换集、换「我替你定的几件事」，rev 不动，nextId 不往回退', () => {
  const cur = { rev: 9, nextId: 12, params: { count: 5 }, decided: ['新'], skipped: [], episodes: [{ id: 'e010' }, { id: 'e011' }] };
  const mine = { rev: 7, nextId: 8, params: { count: 3 }, decided: ['旧一', '旧二'], skipped: ['c0004'], episodes: [{ id: 'e001', title: 'A' }, { id: 'e002' }, { id: 'e003' }] };
  const r = M.adoptPlan(cur, mine);
  assert.equal(r.rev, undefined, '不带 rev：保存用手里这份的 rev');
  assert.equal(r.nextId, 12);
  assert.deepEqual(r.episodes.map((e) => e.id), ['e001', 'e002', 'e003']);
  assert.deepEqual(r.decided, ['旧一', '旧二']);
  assert.deepEqual(r.skipped, ['c0004']);
  assert.deepEqual(r.params, { count: 3 });
  r.episodes[0].title = '改了';
  assert.equal(mine.episodes[0].title, 'A', '是拷贝，不和留着的那份共用对象');
  // 留着的那份缺字段：用手里的
  const r2 = M.adoptPlan(cur, { episodes: [] });
  assert.deepEqual(r2.decided, ['新']);
  assert.deepEqual(r2.params, { count: 5 });
});

test('整批再出后对不上的旧剧本：说出是哪几集', () => {
  assert.equal(M.unmatchedText([]), '');
  assert.equal(M.unmatchedText(null), '');
  assert.equal(M.unmatchedText([{ id: 'e002', no: 2, title: '雨夜' }, { id: 'e005', no: 5 }]), '第 2 集「雨夜」、第 5 集');
  assert.equal(M.unmatchedText(['e002', 'e003']), '2 集');
  assert.equal(M.unmatchedText([{ no: 1 }, 'e009']), '第 1 集，另有 1 集');
  const many = Array.from({ length: 8 }, (_, i) => ({ no: i + 1 }));
  assert.match(M.unmatchedText(many), /^第 1 集、.*第 6 集 等 8 集$/);
});

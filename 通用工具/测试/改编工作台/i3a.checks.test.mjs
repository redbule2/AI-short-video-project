// I3a：钩子检查按人名切段数两字词（规格 20.3 第 7 条）——纯函数。
// 跑法：node --test 通用工具/测试/改编工作台/i3a.checks.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runChecks } from '../../改编工作台/js/core/checks.js';

const REAL = path.join(import.meta.dirname, 'fixtures/真稿');
let seq = 0;
const script = (...texts) => ({ scenes: [{ id: 's', io: '内', place: '修理铺', time: '夜', beats: texts.map((text) => ({ id: `b${++seq}`, text, sec: null })) }] });
const hookOf = (args) => runChecks(args).find((r) => r.id === 'hook');
const bible = { characters: [{ name: '林见夏', aliases: ['见夏'] }] };

describe('20.3 第 7 条：人名两边的字不连成新词', () => {
  test('人名切开后各段分别数：靠人名两边拼出来的两字词不算', () => {
    // 去掉「林见夏」后旧办法连成「雨下风吹灯亮」，和大纲的钩有 5 个相同的两字词；按段数只有「下风」「吹灯」2 个
    const s = script('△ 她推开门。', '△ 雨林见夏下风林见夏吹灯林见夏亮。');
    const r = hookOf({ script: s, episode: { no: 1, hook: '雨下风吹灯亮了' }, bible });
    assert.equal(r.level, 'warn');
  });
  test('同一段里真有 3 个以上相同的两字词：照样算停在钩子上', () => {
    const s = script('△ 她推开门。', '△ 林见夏冲进雾里，奔向灯塔。');
    const r = hookOf({ script: s, episode: { no: 1, hook: '林见夏攥着钥匙，冲进雾里奔向灯塔。' }, bible });
    assert.equal(r.level, 'ok');
    assert.match(r.sub, /大纲里的钩子/);
  });
  test('说话人的名字也切开（台词「林见夏：」前后不连）', () => {
    // 旧办法：说话人去掉后「雨下风吹」连起来，和钩「雨下风吹了」有 3 个相同的两字词；按段数每段只有一个字
    const s = script('△ 她推开门。', '林见夏：雨\n阿成：下\n林见夏：风\n阿成：吹。');
    const r = hookOf({ script: s, episode: { no: 1, hook: '雨下风吹了' }, bible });
    assert.equal(r.level, 'warn');
  });
});

describe('真 AI 写的 16 集：检查仍然全判「留了钩子」', () => {
  test('16 集 hook 全是 ok', () => {
    if (!fs.existsSync(REAL)) return;
    let n = 0;
    for (const pid of fs.readdirSync(REAL).filter((d) => d.startsWith('p_'))) {
      const dir = path.join(REAL, pid, '剧本');
      if (!fs.existsSync(dir)) continue;
      const plan = JSON.parse(fs.readFileSync(path.join(REAL, pid, '分集/plan.json'), 'utf8'));
      const bibleFile = path.join(REAL, pid, '档案/bible.json');
      const bb = fs.existsSync(bibleFile) ? JSON.parse(fs.readFileSync(bibleFile, 'utf8')) : null;
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
        const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const ep = plan.episodes.find((e) => e.id === s.episodeId);
        const r = hookOf({ script: s, episode: { ...ep, no: Number(f.match(/\d+/)[0]) }, bible: bb });
        assert.equal(r.level, 'ok', `${pid}/${f}`);
        n++;
      }
    }
    assert.equal(n, 16);
  });
});

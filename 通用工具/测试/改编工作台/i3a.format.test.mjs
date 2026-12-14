// I3a：放宽模式把星号去干净、台词格式硬伤用 isValidName（规格 20.3 第 4、5 条）——纯函数。
// 跑法：node --test 通用工具/测试/改编工作台/i3a.format.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEpisodeText, parseSceneLine, findEndLine, parseLines, serializeEpisode } from '../../改编工作台/js/core/scriptfmt.js';
import { checkEpisodeText, stripWrapperInfo } from '../../改编工作台/server/ai/writelib.mjs';

const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const OLD2 = path.join(TMP_ROOT, '备份-修补前2/public/js/core/scriptfmt.js');
const REAL = path.join(import.meta.dirname, 'fixtures/真稿');
const retry = (r) => r.problems.filter((p) => p.retry).map((p) => p.code);
const dialogs = (r) => r.beats.flatMap((b) => parseLines(b.text)).filter((l) => l.type === 'dialog');

function ep({ head = (n) => `【${n}】〔第1章〕`, end = '（第1集完）', line = (n) => `林见夏：有人吗？这里是第${n}间。`, act = (n) => `△ 林见夏推开第${n}道门，伸手摸到墙上的开关，灯没亮，她又按了两下。`, scene = (s) => `场${s}｜内｜修理铺${s}｜夜` } = {}) {
  const L = ['第1集｜来信', '接：', '讲：她捡到一封信', '钩：门外有人', ''];
  for (let s = 1; s <= 2; s++) {
    L.push(scene(s));
    for (let k = 1; k <= 6; k++) {
      const n = (s - 1) * 6 + k;
      L.push(...[].concat(head(n)), ...[].concat(act(n)), ...[].concat(line(n)));
    }
  }
  if (end) L.push(...[].concat(end));
  return L.join('\n') + '\n';
}
const OPT = { no: 1, targetSec: 120, hook: '门外有人', noToChapterId: (k) => 'c' + String(k).padStart(4, '0') };

describe('20.3 第 4 条：条号、出处两头的空格和星号', () => {
  test('「**【n】** **〔第1章〕**」「**【n】** *〔第1章〕*」：出处都在、没有垃圾行、不重写', () => {
    for (const head of [(n) => `**【${n}】** **〔第1章〕**`, (n) => `**【${n}】** *〔第1章〕*`, (n) => `【${n}】 * 〔第1章〕 *`, (n) => `*【${n}】〔第1章〕*`]) {
      const r = checkEpisodeText(ep({ head }), OPT);
      assert.equal(r.beats.length, 12, head(1));
      assert.equal(r.beats.filter((b) => b.src === 'c0001').length, 12, head(1));
      assert.ok(r.beats.every((b) => !/\*|〔/.test(b.text)), head(1));
      assert.deepEqual(retry(r), [], head(1));
    }
  });
  test('条号下一行单独的「**〔第1章〕**」照旧算残渣（tagFmt）', () => {
    const r = checkEpisodeText(ep({ head: (n) => [`【${n}】`, '**〔第1章〕**'] }), OPT);
    assert.ok(r.problems.some((p) => p.code === 'tagFmt' && p.retry));
  });
});

describe('20.3 第 4 条：说话人外面的星号', () => {
  const forms = {
    '**林见夏**（低声）：': '林见夏（低声）：',
    '**林见夏** （低声）：': '林见夏（低声）：',
    '*林见夏*：': '林见夏：',
    '**林见夏**OS：': '林见夏OS：',
    '**林见夏（低声）**：': '林见夏（低声）：',
    '- **林见夏**（低声）：': '林见夏（低声）：',
    '**林见夏**OS（低声）：': '林见夏OS（低声）：',
  };
  for (const [f, want] of Object.entries(forms)) {
    test(`「${f}」认成台词，整理成「${want}」`, () => {
      const r = checkEpisodeText(ep({ line: (n) => `${f}有人吗？这里是第${n}间。` }), OPT);
      assert.equal(dialogs(r).length, 12, f);
      assert.ok(r.beats.every((b) => b.text.split('\n')[1].startsWith(want)), f);
      assert.equal(dialogs(r)[0].who, '林见夏');
      assert.deepEqual(retry(r), [], f);
    });
  }
  test('整句台词加粗「**林见夏：有人吗？**」也认成台词', () => {
    const r = checkEpisodeText(ep({ line: (n) => `**林见夏：有人吗？第${n}间。**` }), OPT);
    assert.equal(dialogs(r).length, 12);
    assert.deepEqual(retry(r), []);
  });
});

describe('20.3 第 4 条：整行被一对星号包着', () => {
  test('「*雨声渐大*」「**闪回**」去掉星号留字，不算硬伤', () => {
    const r = checkEpisodeText(ep({ act: (n) => ['*雨声渐大*', '**闪回**', `△ 林见夏推开第${n}道门，伸手摸到墙上的开关，灯没亮，她又按了两下。`] }), OPT);
    assert.ok(r.beats.every((b) => b.text.startsWith('雨声渐大\n闪回\n△')), r.beats[0].text);
    assert.deepEqual(retry(r), []);
  });
  test('分隔线「* * *」、句中的 *重要* 不动', () => {
    const r = checkEpisodeText(ep({ act: (n) => (n === 2 ? ['△ 纸上写着 *重要* 两个字，她念了一遍，又念了一遍，把纸折好。', '* * *'] : `△ 林见夏推开第${n}道门，伸手摸到墙上的开关，灯没亮，她又按了两下。`) }), OPT);
    assert.match(r.beats[1].text, /\*重要\*/);
  });
});

describe('20.3 第 4 条：「第N场 内 …」', () => {
  test('loose 认成场景行，严格不认', () => {
    const sc = parseSceneLine('第3场 内 茶馆 日', { loose: true });
    assert.deepEqual([sc.io, sc.place, sc.time, sc.no], ['内', '茶馆', '日', 3]);
    assert.equal(parseSceneLine('第3场 内 茶馆 日'), null);
    assert.equal(parseSceneLine('第2场 外景 码头 夜 雨', { loose: true }).tag, '雨');
    assert.equal(parseSceneLine('第3场 外面下雨了', { loose: true }), null);
    assert.equal(parseSceneLine('第三场', { loose: true }), null);
  });
  test('整集写成「第N场 内 地点 时间」：每场地点都在，不报没写地点', () => {
    const r = checkEpisodeText(ep({ scene: (s) => `第${s}场 内 茶馆${s} 日` }), OPT);
    assert.deepEqual(r.parsed.scenes.map((s) => s.place), ['茶馆1', '茶馆2']);
    assert.ok(!r.problems.some((p) => p.code === 'place' || p.code === 'sceneFmt'));
  });
});

describe('20.3 第 4 条：找结尾行跳过 ``` 和横线', () => {
  test('「（完）」+ 一行 ``` + 一句客套话：认得出结尾，不重写，客套话切掉', () => {
    for (const end of [['（完）', '```', '以上就是这一集的剧本。'], ['（完）', '---', '以上就是这一集的剧本。'], ['（完）', '———', '', '如需修改请告诉我。']]) {
      const t = ep({ end });
      const r = checkEpisodeText(t, OPT);
      assert.ok(!r.problems.some((p) => p.code === 'truncated'), end.join('/'));
      assert.ok(r.problems.some((p) => p.code === 'trailer' && !p.retry), end.join('/'));
      assert.ok(!stripWrapperInfo(t).text.includes('以上'));
    }
    assert.equal(findEndLine(['△ 甲', '（完）', '```', '好的']), 1);
    assert.equal(findEndLine(['△ 甲', '（完）', '△ 乙', '```', '好的']), -1, '跳过之后还是只看最后两行');
  });
});

describe('20.3 第 5 条：台词格式硬伤的名字过 isValidName', () => {
  test('无台词、只有「特写：」「镜头：」「时间：」的集不重写', () => {
    for (const line of [() => '特写：信封上的邮戳。', (n) => (n % 2 ? '镜头：' : '时间：') + '凌晨两点。']) {
      const r = checkEpisodeText(ep({ line }), OPT);
      assert.ok(!r.problems.some((p) => p.code === 'dialogFmt'), line(1));
    }
  });
  test('认不出的真人名写法（「> 林见夏：」）照旧算硬伤', () => {
    const r = checkEpisodeText(ep({ line: (n) => `> 林见夏：有人吗？第${n}间。` }), OPT);
    assert.ok(r.problems.some((p) => p.code === 'dialogFmt' && p.retry));
  });
});

describe('编剧那条路（不给 loose）和 备份-修补前2 一模一样', () => {
  test('本轮新认的写法，严格解析结果不变', async () => {
    if (!fs.existsSync(OLD2)) return;
    const OLD = await import(pathToFileURL(OLD2).href);
    const all = [
      ep({ head: (n) => `**【${n}】** **〔第1章〕**` }),
      ep({ line: (n) => `**林见夏**（低声）：第${n}间。` }),
      ep({ line: () => '*林见夏*：谁？' }),
      ep({ act: () => ['*雨声渐大*', '**闪回**'] }),
      ep({ scene: (s) => `第${s}场 内 茶馆 日` }),
      ep({ end: ['（完）', '```', '以上就是这一集的剧本。'] }),
      ep({ line: () => '特写：信封。' }),
    ];
    for (const t of all) {
      assert.deepEqual(parseEpisodeText(t), OLD.parseEpisodeText(t));
      assert.deepEqual(parseEpisodeText(t, { noToChapterId: OPT.noToChapterId }), OLD.parseEpisodeText(t, { noToChapterId: OPT.noToChapterId }));
      for (const l of t.split('\n')) assert.deepEqual(parseSceneLine(l), OLD.parseSceneLine(l));
    }
  });
});

describe('真 AI 写的 16 集（fixtures/真稿）', () => {
  const real = [];
  if (fs.existsSync(REAL)) {
    for (const pid of fs.readdirSync(REAL).filter((d) => d.startsWith('p_'))) {
      const dir = path.join(REAL, pid, '剧本');
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
        const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        real.push({ key: `${pid}/${f}`, no: Number(f.match(/\d+/)[0]), s });
      }
    }
  }
  test('原样 + 几种星号写法 + 无台词变形：0 集重写', () => {
    if (!real.length) return;
    assert.equal(real.length, 16);
    const isDlg = (l) => { const p = parseLines(l)[0]; return p && p.type === 'dialog' && !/^(接|讲|钩)$/.test(p.who); };
    const T = {
      原样: (t) => t,
      条号出处分开加粗: (t) => t.replace(/^【(\d+)】(〔[^〕]*〕)/gm, '**【$1】** **$2**'),
      人名加粗带提示: (t) => t.split('\n').map((l) => (isDlg(l) ? l.replace(/^([^：（]+)(（[^）]*）)?：/, '**$1**$2：') : l)).join('\n'),
      画面斜体: (t) => t.split('\n').map((l) => (/^△/.test(l) ? `*${l.slice(1).trim()}*` : l)).join('\n'),
      第N场空格: (t) => t.replace(/^场(\d+)｜([内外]*)｜([^｜\n]*)｜([^｜\n]*)/gm, (m, n, io, pl, tm) => `第${n}场 ${io || '内'} ${pl} ${tm}`),
      无台词只有特写: (t) => t.split('\n').map((l) => (isDlg(l) ? '特写：' + l.replace(/^[^：]+：/, '') : l)).join('\n'),
      结尾代码块客套: (t) => t.replace(/（第\d+集完）\s*$/, '（完）\n```\n以上就是这一集的剧本。\n'),
    };
    for (const r of real) {
      const base = serializeEpisode(r.s, { no: r.no, withSrc: true });
      for (const [k, fn] of Object.entries(T)) {
        const out = checkEpisodeText(fn(base), { no: r.no, settings: {} });
        assert.deepEqual(retry(out), [], `${r.key} ${k}`);
      }
    }
  });
});

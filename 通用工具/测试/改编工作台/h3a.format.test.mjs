// H3a：格式放宽只放在 AI 那条路上（规格 19.3 第 1、2 条）——纯函数。
// 跑法：node --test 通用工具/测试/改编工作台/h3a.format.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEpisodeText, serializeEpisode, mergeParsedIntoScript, parseSceneLine, findEndLine } from '../../改编工作台/js/core/scriptfmt.js';
import { checkEpisodeText, stripWrapperInfo } from '../../改编工作台/server/ai/writelib.mjs';

const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });
const OLD2 = path.join(TMP_ROOT, '备份-修补前2/public/js/core/scriptfmt.js');
const sig = (p) => JSON.stringify(p.scenes.map((s) => [s.io, s.place, s.time, s.tag, s.beats.map((b) => [b.text, b.src, b.fidelity, b.sec])]));
const texts = (p) => p.scenes.flatMap((s) => s.beats.map((b) => b.text));
const retry = (r) => r.problems.filter((p) => p.retry).map((p) => p.code);

// 编剧在纯文本里会写的东西（不给 loose 时一处都不许变）
const WRITER = {
  清单单独成行: '第1集｜来信\n接：\n讲：\n钩：\n\n场1｜内｜教室｜日\n【1】〔第1章〕\n△ 黑板上写着三条规矩：\n1.\n不许回头\n2.\n不许出声\n3.\n不许开灯\n【2】〔第1章〕\n林见夏：这是谁写的？！',
  空行分条加一行编号: '场1｜内｜修理铺｜夜\n△ 黑板上只写了一个数字：\n3.\n林见夏：三点？\n\n△ 她拆信。\n林见夏：退潮前。\n\n△ 钟响。\n（第1集完）',
  正文里的完: '场1｜内｜修理铺｜夜\n【1】\n△ 信纸最后一行写着：\n（完）\n林见夏：完了？\n【2】\n△ 她翻过信纸。\n（第1集完）',
  最后一行的完: '场1｜内｜铺子｜夜\n【1】\n△ 她把信读完。\n【2】\n△ 信的末尾写着\n（完）',
  全剧终: '场1｜内｜影院｜夜\n【1】\n△ 银幕上打出\n全剧终\n林见夏：结束了？\n【2】\n△ 灯亮。\n全剧终',
  第三场: '场1｜内｜体育馆｜夜\n△ 记分牌亮着。\n第三场\n林见夏：还剩一场。\n\n△ 哨响。',
  带星号: '场1｜内｜铺子｜夜\n【1】\n△ 纸上写着 *重要* 两个字。\n林见夏：**别**碰它。\n【2】\n* 她把纸折起来。',
  人名加粗: '场1｜内｜铺子｜夜\n【1】\n**林见夏**：谁？\n【2】\n- 阿成：我。',
  第2场竖线: '场1｜内｜屋｜夜\n【1】\n△ 甲。\n第2场｜外｜街｜日\n【2】\n△ 乙。',
  场景2: '场1｜内｜屋｜夜\n【1】\n△ 甲。\n场景2｜外｜街｜日\n【2】\n△ 乙。',
  井号场: '场1｜内｜屋｜夜\n【1】\n△ 甲。\n### 场2｜外｜街｜日\n【2】\n△ 乙。',
  加粗条号: '场1｜内｜屋｜夜\n**【1】**〔第2章〕\n△ 甲。\n**【2】**〔第2章〕\n△ 乙。',
  本集完: '场1｜内｜屋｜夜\n【1】\n△ 甲。\n【2】\n△ 乙。\n（本集完）',
  单独一行1顿号: '场1｜内｜屋｜夜\n1、〔第1章〕\n△ 甲。\n2、〔第1章〕\n△ 乙。',
};

describe('不给 loose：编剧的纯文本和第二轮修补之前一模一样', () => {
  test('只改一个标点：一条还是一条，「1.」「2.」「3.」都在（G3 plain_merge）', () => {
    let n = 0; const newId = (p) => `${p}_${++n}`;
    const doc = { episodeId: 'e001', title: '来信', pickup: '', core: '', hook: '', scenes: [{ id: 's1', io: '内', place: '教室', time: '日', tag: '', beats: [
      { id: 'b1', text: '△ 黑板上写着三条规矩：\n1.\n不许回头\n2.\n不许出声\n3.\n不许开灯', sec: null, src: 'c0001', fidelity: 'orig', origin: 'ai', locked: false },
      { id: 'b2', text: '林见夏：这是谁写的？', sec: null, src: 'c0001', fidelity: 'orig', origin: 'ai', locked: false },
    ] }], suggestions: [], notes: [] };
    const edited = serializeEpisode(doc, { no: 1 }).replace('这是谁写的？', '这是谁写的？！');
    const p = parseEpisodeText(edited);
    assert.deepEqual(p.problems, []);
    const next = mergeParsedIntoScript(doc, p, { newId });
    assert.equal(next.scenes[0].beats.length, 2);
    assert.equal(next.scenes[0].beats[0].text, doc.scenes[0].beats[0].text);
  });
  test('单独一行的「（完）」「全剧终」「第三场」「3.」留在正文里，空行分条不失效', () => {
    assert.match(texts(parseEpisodeText(WRITER.正文里的完))[0], /（完）/);
    assert.match(texts(parseEpisodeText(WRITER.最后一行的完)).at(-1), /（完）$/);
    assert.match(texts(parseEpisodeText(WRITER.全剧终)).at(-1), /全剧终$/);
    const s = parseEpisodeText(WRITER.第三场);
    assert.equal(s.scenes.length, 1); assert.match(texts(s)[0], /第三场/);
    const k = parseEpisodeText(WRITER.空行分条加一行编号);
    assert.equal(texts(k).length, 3); assert.match(texts(k)[0], /^△ 黑板上只写了一个数字：\n3\.\n/);
  });
  test('严格模式不认走样的场景行和条号（和以前一样）', () => {
    assert.equal(parseSceneLine('第2场｜外｜街｜日'), null);
    assert.equal(parseSceneLine('场景2｜外｜街｜日'), null);
    assert.equal(parseSceneLine('### 场2｜外｜街｜日'), null);
    assert.ok(parseSceneLine('场景2｜外｜街｜日', { loose: true }));
    assert.equal(parseEpisodeText(WRITER.第2场竖线).scenes.length, 1);
    assert.equal(parseEpisodeText(WRITER.单独一行1顿号).scenes[0].beats.length, 1); // 没有条号、没有空行：整段一条
    assert.match(texts(parseEpisodeText(WRITER.单独一行1顿号))[0], /^1、〔第1章〕/);
  });
  test('解析 → 序列化 → 再解析不变', () => {
    for (const [k, t] of Object.entries(WRITER)) {
      const p = parseEpisodeText(t);
      const back = parseEpisodeText(serializeEpisode({ ...p }, { no: 1 }));
      assert.equal(sig(back), sig(p), k);
    }
  });
  test('逐份深比较：和 备份-修补前2 的解析结果一模一样', { skip: !fs.existsSync(OLD2) && '没有备份-修补前2' }, async () => {
    const OLD = await import(pathToFileURL(OLD2).href);
    const noTo = (k) => (Number(k) <= 30 ? 'c' + String(k).padStart(4, '0') : null);
    let all = Object.entries(WRITER);
    const corpus = path.join(TMP_ROOT, 'H3a-证据/corpus.json');
    if (fs.existsSync(corpus)) all = all.concat(Object.entries(JSON.parse(fs.readFileSync(corpus, 'utf8')).strict));
    for (const [k, t] of all) {
      assert.deepEqual(parseEpisodeText(t), OLD.parseEpisodeText(t), k);
      assert.deepEqual(parseEpisodeText(t, { noToChapterId: noTo }), OLD.parseEpisodeText(t, { noToChapterId: noTo }), k);
    }
  });
});

// AI 那条路（loose）
function ep({ head = (n) => `【${n}】〔第1章〕`, end = '（第1集完）', line = (n) => `林见夏：有人吗？这里是第${n}间。` } = {}) {
  const L = ['第1集｜来信', '接：', '讲：她捡到一封信', '钩：门外有人', ''];
  for (let s = 1; s <= 2; s++) {
    L.push(`场${s}｜内｜修理铺${s}｜夜`);
    for (let k = 1; k <= 6; k++) {
      const n = (s - 1) * 6 + k;
      L.push(...[].concat(head(n)), `△ 林见夏推开第${n}道门，伸手摸到墙上的开关，灯没亮，她又按了两下。`, line(n));
    }
  }
  if (end) L.push(end);
  return L.join('\n') + '\n';
}
const OPT = { no: 1, targetSec: 120, hook: '门外有人', noToChapterId: (k) => 'c' + String(k).padStart(4, '0') };

describe('loose：AI 稿的走样写法', () => {
  test('「**【n】**〔第1章〕」「【n】**〔第1章〕**」：* 去干净，12 条出处一条不丢', () => {
    for (const head of [(n) => `**【${n}】**〔第1章〕`, (n) => `【${n}】**〔第1章〕**`, (n) => `- 【${n}】〔第1章〕`, (n) => `**${n}.**〔第1章〕`]) {
      const r = checkEpisodeText(ep({ head }), OPT);
      assert.equal(r.beats.length, 12, head(1));
      assert.equal(r.beats.filter((b) => b.src === 'c0001').length, 12, head(1));
      assert.ok(r.beats.every((b) => !/\*|〔/.test(b.text)), head(1));
      assert.deepEqual(retry(r), [], head(1));
    }
  });
  test('去不干净的残渣（条号下一行「**〔第1章〕**」、正文以 * 开头）算硬伤，原因说格式', () => {
    for (const head of [(n) => [`【${n}】`, '**〔第1章〕**'], (n) => [`【${n}】`, '*〔第1章〕']]) {
      const r = checkEpisodeText(ep({ head }), OPT);
      const p = r.problems.find((x) => x.code === 'tagFmt');
      assert.ok(p && p.retry, JSON.stringify(head(1)));
      assert.equal(p.msg, '条号后面直接写〔第N章〕，不要加 * 号。');
    }
  });
  test('人名加粗「**林见夏**：」、列表「- 林见夏：」解析成台词', () => {
    for (const line of [(n) => `**林见夏**：有人吗？第${n}间。`, (n) => `- 林见夏：有人吗？第${n}间。`, (n) => `**林见夏：**有人吗？第${n}间。`, (n) => `• 林见夏：有人吗？第${n}间。`]) {
      const r = checkEpisodeText(ep({ line }), OPT);
      assert.ok(r.beats.every((b) => /^林见夏：有人吗/m.test(b.text)), line(1));
      assert.deepEqual(retry(r), [], line(1));
    }
  });
  test('一句台词都没解析出来、却有 3 行以上「名字：」：硬伤，原因说台词格式', () => {
    const r = checkEpisodeText(ep({ line: (n) => `> 林见夏：有人吗？第${n}间。` }), OPT);
    const p = r.problems.find((x) => x.code === 'dialogFmt');
    assert.ok(p && p.retry);
    assert.equal(p.msg, '台词行写成「人名：台词」，人名不要加粗、前面不要加符号。');
    // 本来就没有台词的稿（只有画面和字幕）不冤枉
    const q = checkEpisodeText(ep({ line: () => '字幕：三年后' }), OPT);
    assert.ok(!q.problems.some((x) => x.code === 'dialogFmt'));
  });
  test('结尾行：「—— 第1集完 ——」「本集完」认得，不算没写完', () => {
    for (const end of ['—— 第1集完 ——', '本集完', '（本集完）', '全剧终', '（完）', '**（第1集完）**']) {
      const r = checkEpisodeText(ep({ end }), OPT);
      assert.deepEqual(retry(r), [], end);
      assert.ok(!r.beats.at(-1).text.includes('完') && !r.beats.at(-1).text.includes('终'), end);
    }
  });
  test('结尾行只认最后那一两行：正文中间单独一行「（完）」「全剧终」不删、不切', () => {
    const t = ep({ line: (n) => (n === 3 ? '△ 信纸最后一行写着：\n（完）' : n === 5 ? '△ 银幕上打出\n全剧终' : `林见夏：有人吗？这里是第${n}间。`) });
    const w = stripWrapperInfo(t);
    assert.equal(w.cut, false);
    const r = checkEpisodeText(t, OPT);
    assert.match(r.beats[2].text, /\n（完）$/);
    assert.match(r.beats[4].text, /\n全剧终$/);
    assert.equal(findEndLine(['△ 甲', '（完）', '△ 乙', '△ 丙']), -1);
    assert.equal(findEndLine(['△ 甲', '（完）', '']), 1);
    assert.equal(findEndLine(['△ 甲', '（第1集完）', '△ 乙', '△ 丙']), 1, '点明第N集的哪一行都算（后面的字切掉）');
  });
  test('单独一行的「n.」只在全文一个【n】都没有时才当条号', () => {
    const t = ep({ line: (n) => (n === 2 ? '△ 清单：\n1.\n2.' : `林见夏：有人吗？这里是第${n}间。`) });
    const r = checkEpisodeText(t, OPT);
    assert.equal(r.beats.length, 12);
    assert.match(r.beats[1].text, /清单：\n1\.\n2\.$/);
    assert.equal(checkEpisodeText(ep({ head: (n) => `${n}.` }), OPT).beats.length, 12);
  });
  test('「第N场」后面带竖线或冒号才算场景行', () => {
    assert.equal(parseSceneLine('第三场', { loose: true }), null);
    assert.equal(parseSceneLine('第3场比赛开始了', { loose: true }), null);
    assert.deepEqual(parseSceneLine('第3场｜外｜街｜日', { loose: true }).place, '街');
    assert.deepEqual(parseSceneLine('第3场：外｜街｜日', { loose: true }).place, '街');
    const r = checkEpisodeText(ep({ line: (n) => (n === 4 ? '△ 记分牌亮着。\n第三场' : `林见夏：有人吗？这里是第${n}间。`) }), OPT);
    assert.equal(r.parsed.scenes.length, 2);
    assert.match(r.beats[3].text, /第三场/);
  });
});

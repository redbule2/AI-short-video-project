// J1：第四轮复核之后补的四条（规格 20.6）。
//   1. 目录后面的真第一章，标题下紧跟「作者的话」：第一章不许被当成目录去掉、正文不许落进「其他」
//   2. 结尾行写成斜体「*（第N集完）*」：认得出来，不重写，不进正文
//   3. 「放回去」那次保存没存上、隔几秒重试：换下来的那份只留一份
//   4. AI 写完以后，人先只存了批注：「AI 写完后第一次改之前」那一版留到真改正文那一次
// 跑法：node --test 通用工具/测试/改编工作台/j1.lastfixes.test.mjs
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitChapters, cleanText, countChars } from '../../改编工作台/server/lib/importer.mjs';
import { parseEpisodeText, findEndLine, isEndLine } from '../../改编工作台/js/core/scriptfmt.js';
import { checkEpisodeText } from '../../改编工作台/server/ai/writelib.mjs';
import { createApp } from '../../改编工作台/server/index.mjs';

process.env.WB_NO_EXPLORER = '1';
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '改编工作台');
const TMP_ROOT = path.join(os.tmpdir(), 'gzt-tests'); // 临时文件放系统临时目录，不进软件目录
fs.mkdirSync(TMP_ROOT, { recursive: true });

// ---------- 1. 切章 ----------
const LINE = '雾港的灯塔在夜里亮着，阿成提着修理箱走过石板路，海风把他的衣角吹得很高。';
const P = (n) => Array.from({ length: Math.ceil(n / LINE.length) }, (_, i) => LINE.slice(i % 10) + LINE.slice(0, i % 10)).join('\n');
const cn = ['零', '一', '二', '三', '四', '五', '六', '七', '八'];
const name = (i) => `第${cn[i]}章 潮${i}`;
const toc = (n, f = name) => Array.from({ length: n }, (_, i) => f(i + 1));
const ch = (from, to, f = name) => Array.from({ length: to - from + 1 }, (_, i) => [f(from + i), P(500)]).flat();
const split = (lines) => splitChapters(cleanText(lines.join('\n')).text, { rule: 'auto' });
const rows = (r) => r.chapters.map((c) => `${c.rawTitle}〔${c.kind}〕${countChars(c.text)}`);
const bigOther = (r) => r.chapters.filter((c) => c.kind === '其他' && countChars(c.text) >= 300).map((c) => c.rawTitle);
const tocNote = (r) => r.log.notes.find((n) => /行目录/.test(n)) || '';

describe('目录后面的真第一章紧跟「作者的话」', () => {
  const books = {
    '作者的话带冒号': ['雾港', '目录', ...toc(5), name(1), '作者的话：今天两更', P(500), ...ch(2, 5)],
    '作者有话说单独一行': ['目录', ...toc(6), name(1), '作者有话说', P(400), ...ch(2, 6)],
    '上架感言': ['目录', ...toc(5), name(1), '上架感言', P(600), ...ch(2, 5)],
    '先有一行短字': ['目录', ...toc(5), name(1), '求收藏', '作者的话', P(500), ...ch(2, 5)],
    '目录后先有短楔子': ['目录', ...toc(5), '楔子', '雾来了', name(1), '作者的话：开新书', P(500), ...ch(2, 5)],
    '目录带页码': ['目录', ...toc(5, (i) => `${name(i)} ………… ${i * 3}`), name(1), '作者的话', P(500), ...ch(2, 5)],
    '目录只有章号、正文带章名': ['目录', ...toc(5, (i) => `第${cn[i]}章`), name(1), '作者的话', P(500), ...ch(2, 5)],
  };
  for (const [label, lines] of Object.entries(books)) {
    test(`${label}：第一章还是正文，字都在它里面`, () => {
      const r = split(lines);
      const first = r.chapters.find((c) => c.kind === '正文');
      assert.ok(first, rows(r).join(' | '));
      assert.match(first.rawTitle, /^第一章/, rows(r).join(' | '));
      assert.ok(countChars(first.text) >= 400, rows(r).join(' | '));
      assert.deepEqual(bigOther(r), [], rows(r).join(' | '));
      const n = label === '作者有话说单独一行' ? 6 : 5; // 真正的章数
      assert.equal(r.chapters.filter((c) => c.kind === '正文' && /^第.章/.test(c.rawTitle)).length, n, rows(r).join(' | '));
      assert.equal(r.chapters.filter((c) => countChars(c.text) === 0).length, 0, rows(r).join(' | '));
    });
  }

  test('目录的最后一项后面紧跟全书的「作者的话」：目录照旧去掉，作者的话是一章「其他」', () => {
    const r = split(['目录', ...toc(5), '作者的话', P(360), ...ch(1, 5)]);
    assert.match(tocNote(r), /开头有 5 行目录/, r.log.notes.join('|'));
    assert.deepEqual(r.chapters.map((c) => c.kind), ['其他', '正文', '正文', '正文', '正文', '正文'], rows(r).join(' | '));
    assert.match(r.chapters[0].rawTitle, /^作者的话/);
    assert.equal(r.chapters.filter((c) => countChars(c.text) === 0).length, 0);
  });

  test('没有目录：章首的作者的话照旧并进这一章（也不会卡死）', () => {
    const r = split([name(1), '作者的话：今天两更', P(500), ...ch(2, 4)]);
    assert.deepEqual(r.chapters.map((c) => c.kind), ['正文', '正文', '正文', '正文'], rows(r).join(' | '));
    assert.ok(r.chapters[0].text.includes('今天两更'));
    const one = split([name(1), '作者的话', P(500)]);
    assert.equal(one.chapters.length, 1, rows(one).join(' | '));
    assert.equal(one.chapters[0].kind, '正文');
  });
});

// ---------- 2. 斜体的结尾行 ----------
function ep(end) {
  const L = ['第1集｜来信', '接：', '讲：她捡到一封信', '钩：门外有人', ''];
  for (let s = 1; s <= 2; s++) {
    L.push(`场${s}｜内｜修理铺${s}｜夜`);
    for (let k = 1; k <= 6; k++) {
      const n = (s - 1) * 6 + k;
      L.push(`【${n}】〔第1章〕`, `△ 林见夏推开第${n}道门，伸手摸到墙上的开关，灯没亮，她又按了两下。`, `林见夏：有人吗？这里是第${n}间。`);
    }
  }
  L.push('△ 门外的脚步声停在了门口，没有人敲门。', '林见夏：谁在外面？');
  L.push(end);
  return L.join('\n') + '\n';
}
const OPT = { no: 1, targetSec: 120, hook: '门外有人', noToChapterId: (k) => 'c' + String(k).padStart(4, '0') };

describe('结尾行写成斜体', () => {
  const ENDS = ['*（第1集完）*', '*（完）*', '***（第1集完）***', '_（第1集完）_', '*第1集完*', '—— *（第1集完）* ——', '*（本集完）*', '**（第1集完）**', '（第1集完）'];
  for (const end of ENDS) {
    test(`「${end}」：认成结尾行，不重写，不进正文`, () => {
      assert.equal(isEndLine(end), true);
      const text = ep(end);
      assert.equal(findEndLine(text.split('\n')), text.split('\n').indexOf(end));
      const r = checkEpisodeText(text, OPT);
      assert.deepEqual(r.problems.filter((p) => p.retry).map((p) => p.code), [], JSON.stringify(r.problems));
      const last = r.beats[r.beats.length - 1].text;
      assert.equal(/集完|（完）|本集完/.test(last), false, last);
      // 和规矩的结尾行出来的东西一模一样
      const good = checkEpisodeText(ep('（第1集完）'), OPT);
      assert.deepEqual(r.beats.map((b) => b.text), good.beats.map((b) => b.text));
    });
  }
  test('不是结尾的斜体行照旧是正文', () => {
    for (const s of ['*雨声渐大*', '*（闪回）*', '_她没有回头_', '*完了，他想。*']) assert.equal(isEndLine(s), false, s);
  });
  test('编剧那条路（不给 loose）不变：斜体的不算结尾行', () => {
    const strict = parseEpisodeText(ep('*（第1集完）*'));
    const loose = parseEpisodeText(ep('*（第1集完）*'), { loose: true });
    const lastOf = (p) => { const sc = p.scenes[p.scenes.length - 1]; return sc.beats[sc.beats.length - 1].text; };
    assert.ok(lastOf(strict).includes('*（第1集完）*'));
    assert.equal(lastOf(loose).includes('集完'), false);
  });
});

// ---------- 3、4. 服务端 ----------
describe('「放回去之前」只留一份、AI 那版留到真改的那一次', () => {
  let app, base, tmp, DATA, TRASH, pid;
  const j = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, d: await r.json() };
  };
  const beat0 = (s) => s.scenes[0].beats[0].text;
  const script = (eid, text, rev, extra = {}) => ({
    episodeId: eid, ...(rev != null ? { rev } : {}), status: 'edited', title: '退潮前', pickup: '', core: '讲的事', hook: '钩子？',
    scenes: [{ id: 's1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [{ id: 'b1', text, sec: null, src: null, fidelity: 'orig', origin: 'user', locked: false }] }],
    ...extra,
  });
  async function history(eid) {
    const list = (await j('GET', `/api/projects/${pid}/scripts/${eid}/history`)).d;
    const out = [];
    for (const h of list) out.push({ ...h, text: beat0((await j('GET', `/api/projects/${pid}/scripts/${eid}/history/${h.id}`)).d.script) });
    return out;
  }
  const aiRewrite = (eid, text) => app.ctx.store.patchScript(pid, eid, (d) => {
    d.scenes[0].beats[0].text = text;
    d.aiRef = { engine: 'mock', at: 'x', jobId: 'j_test' };
    return d;
  }, { by: 'ai', snapshotLabel: 'AI 重写之前' });
  const trashNamed = (part) => (fs.existsSync(TRASH) ? fs.readdirSync(TRASH, { recursive: true }).map(String).filter((n) => n.includes(part)) : []);
  const findFile = (dir, base) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { const hit = findFile(p, base); if (hit) return hit; } else if (e.name === base) return p;
    }
    return null;
  };

  before(async () => {
    tmp = await fsp.mkdtemp(path.join(TMP_ROOT, 'J1-test-'));
    DATA = path.join(tmp, 'data'); TRASH = path.join(tmp, 'trash');
    // 开之前就定成演示模式：不去找、不去叫本机的 Claude
    await fsp.mkdir(DATA, { recursive: true });
    await fsp.writeFile(path.join(DATA, 'settings.json'), JSON.stringify({ engine: 'mock' }));
    app = await createApp({ appDir: APP, dataDir: DATA, trashDir: TRASH, quiet: true, deleteDelayMs: 0 });
    base = `http://127.0.0.1:${await app.listen(0)}`;
    pid = (await j('POST', '/api/projects/sample')).d.project.id;
  });
  after(async () => {
    await new Promise((r) => app.server.close(r));
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  test('剧本：放回去那次保存连着三次没存上，「放回去之前」只有一版；存上以后字和 AI 那版都在', async () => {
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e201`, script('e201', '旧稿', 0))).status, 200);
    let cur = (await j('GET', `/api/projects/${pid}/scripts/e201`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e201`, script('e201', '人改过', cur.rev))).status, 200);
    await aiRewrite('e201', 'AI 重写的那版');
    cur = (await j('GET', `/api/projects/${pid}/scripts/e201`)).d;
    const file = findFile(path.join(DATA, pid), 'e201.json');
    assert.ok(file);
    fs.chmodSync(file, 0o444);
    try {
      for (let i = 0; i < 3; i++) {
        const r = await j('PUT', `/api/projects/${pid}/scripts/e201?keepBefore=1`, script('e201', '没存上的那段字', cur.rev));
        assert.notEqual(r.status, 200, '只读时应该存不上');
      }
    } finally {
      fs.chmodSync(file, 0o666);
    }
    const ok = await j('PUT', `/api/projects/${pid}/scripts/e201?keepBefore=1`, script('e201', '没存上的那段字', cur.rev));
    assert.equal(ok.status, 200, JSON.stringify(ok.d));
    assert.equal(beat0(ok.d), '没存上的那段字');
    const kb = (await history('e201')).filter((x) => x.label === '放回去之前');
    assert.equal(kb.length, 1, '重试不多留');
    assert.equal(kb[0].text, 'AI 重写的那版');
    // 之后盘上换了别的内容，再放回去一次：照常再留一版
    await aiRewrite('e201', 'AI 又写了一版');
    cur = (await j('GET', `/api/projects/${pid}/scripts/e201`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e201?keepBefore=1`, script('e201', '第二次放回去', cur.rev))).status, 200);
    const kb2 = (await history('e201')).filter((x) => x.label === '放回去之前');
    assert.deepEqual(kb2.map((x) => x.text).sort(), ['AI 又写了一版', 'AI 重写的那版'].sort());
  });

  test('分集：放回去那次保存连着三次没存上，回收站里只有一份 plan.放回去之前.json', async () => {
    const p0 = (await j('GET', `/api/projects/${pid}/plan`)).d;
    const one = (title) => ({ id: 'e001', no: 1, title, chapters: [], pickup: '', core: '讲的事', hook: '钩子？', hookType: '悬念', people: [], places: [], notes: [], targetSec: 120, locked: false, link: { state: 'ok', note: '' }, planHash: '' });
    const { prev: _p, ...b0 } = p0;
    let r = await j('PUT', `/api/projects/${pid}/plan`, { ...b0, episodes: [one('AI 重出的标题')] });
    assert.equal(r.status, 200);
    const { prev: _q, ...b1 } = r.d;
    const file = findFile(path.join(DATA, pid), 'plan.json');
    assert.ok(file);
    const n0 = trashNamed('plan.放回去之前').length;
    fs.chmodSync(file, 0o444);
    try {
      for (let i = 0; i < 3; i++) {
        const bad = await j('PUT', `/api/projects/${pid}/plan?keepBefore=1`, { ...b1, episodes: [one('留着的旧标题')] });
        assert.notEqual(bad.status, 200, '只读时应该存不上');
      }
    } finally {
      fs.chmodSync(file, 0o666);
    }
    r = await j('PUT', `/api/projects/${pid}/plan?keepBefore=1`, { ...b1, episodes: [one('留着的旧标题')] });
    assert.equal(r.status, 200, JSON.stringify(r.d));
    assert.equal(r.d.episodes[0].title, '留着的旧标题');
    assert.equal(trashNamed('plan.放回去之前').length - n0, 1, '重试不多留');
  });

  test('AI 重写后，人先只存了批注，再改正文：历史里有「AI 写完后第一次改之前」，内容是 AI 那版', async () => {
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e202`, script('e202', '第一稿', 0))).status, 200);
    let cur = (await j('GET', `/api/projects/${pid}/scripts/e202`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e202`, script('e202', '人改了一回', cur.rev))).status, 200);
    await aiRewrite('e202', 'AI 新写的');
    cur = (await j('GET', `/api/projects/${pid}/scripts/e202`)).d;
    // 只加一条批注，正文不动
    const noted = { ...cur, notes: [{ id: 'n1', beatId: 'b1', level: '提醒', kind: '节奏', quote: '', fix: '' }] };
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e202`, noted)).status, 200);
    assert.equal((await history('e202')).filter((x) => x.label === 'AI 写完后第一次改之前').length, 0, '正文没变，这一次不存');
    cur = (await j('GET', `/api/projects/${pid}/scripts/e202`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e202`, script('e202', '人真的改了正文', cur.rev))).status, 200);
    const hit = (await history('e202')).filter((x) => x.label === 'AI 写完后第一次改之前');
    assert.equal(hit.length, 1);
    assert.equal(hit[0].text, 'AI 新写的');
    // 再改一次不再存
    cur = (await j('GET', `/api/projects/${pid}/scripts/e202`)).d;
    const n = (await history('e202')).length;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e202`, script('e202', '又改', cur.rev))).status, 200);
    assert.equal((await history('e202')).length, n);
  });

  test('撞了版本的那次保存不算「第一次改」：之后存上的那一次照样先存一版', async () => {
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e203`, script('e203', '第一稿', 0))).status, 200);
    let cur = (await j('GET', `/api/projects/${pid}/scripts/e203`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e203`, script('e203', '人改了一回', cur.rev))).status, 200);
    await aiRewrite('e203', 'AI 新写的');
    cur = (await j('GET', `/api/projects/${pid}/scripts/e203`)).d;
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e203`, script('e203', '旧页面里改的', cur.rev - 1))).status, 409);
    assert.equal((await j('PUT', `/api/projects/${pid}/scripts/e203`, script('e203', '看过新版以后改的', cur.rev))).status, 200);
    const hit = (await history('e203')).filter((x) => x.label === 'AI 写完后第一次改之前');
    assert.deepEqual(hit.map((x) => x.text), ['AI 新写的']);
  });
});

'use strict';
/* 即梦视频模型清单（2026-12-11 他要：「批准出片」的模型下拉要全，以后自己能更新）。
   公用/即梦模型.js：叫法、排序、认模型、规格、收不收（出片弹窗、出片任务书、流水线出片同一套）；
   annotate-live/jm-models.js：照即梦现在的重拉、换上（弹窗「更新」）；流水线/出片模型.js：弹窗里那一格。
   照 12-11 即梦命令行真回的 17 个（即梦视频模型_样本.json，冻住的）；假的即梦命令行、假的页面，不连即梦。 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const M = require('../公用/即梦模型.js');
const makeJmModels = require('../../.agents/skills/annotate-live/jm-models.js');
const SAMPLE = JSON.parse(fs.readFileSync(path.join(__dirname, '即梦视频模型_样本.json'), 'utf8'));
const ITEMS = SAMPLE.items;
const by = id => ITEMS.find(m => m.model === id);
const T0 = { total: 0 };

test('叫法：去掉「即梦 」，样片模式写成「样片」；以前写死的五个一字不差（老的出片计划还认得上）', () => {
  const names = Object.fromEntries(ITEMS.map(m => [m.model, M.nameOf(m)]));
  assert.deepEqual([names.seedance_2_5_draft, names['seedance_2.5_draft'], names['seedance_2.5'], names['seedance_2.0_mini'], names['seedance_2.0_vip'], names.dreamina_happywan],
    [undefined, 'Seedance 2.5 样片', 'Seedance 2.5', 'Seedance 2.0 mini', 'Seedance 2.0 VIP', 'HappyWan']);
  assert.deepEqual([names.dreamina_happywan_prime, names.dreamina_yling_video_4, names.seedance_pro_fast, names['wan_3.0_prime']], ['HappyWan Prime', '影灵4.0', 'Seedance 1.0 Fast', 'Wan 3.0 Prime']);
});

test('下拉的先后：Seedance 一组（新的在前，样片打头），别家一组照名字；叫法撞了的带上型号', () => {
  const L = M.list(ITEMS);
  assert.equal(L.length, 17);
  assert.deepEqual(L.map(x => x.名), ['Seedance 2.5 样片', 'Seedance 2.5', 'Seedance 2.5 Flash', 'Seedance 2.0 VIP', 'Seedance 2.0 mini', 'Seedance 2.0 Fast VIP', 'Seedance 1.0 Fast',
    'HappyHorse 1.0', 'HappyHorse 1.1', 'HappyWan', 'HappyWan Prime', 'Vidu Q2', 'Vidu Q3', 'Vidu Q4', 'Wan 3.0', 'Wan 3.0 Prime', '影灵4.0']);
  assert.deepEqual([...new Set(L.map(x => x.组))], ['Seedance', '别家']);
  const twin = M.list([by('dreamina_happywan'), { ...by('dreamina_happywan_prime'), displayName: 'HappyWan' }]);
  assert.deepEqual(twin.map(x => x.名).sort(), ['HappyWan（dreamina_happywan_prime）', 'HappyWan（dreamina_happywan）'].sort());
  assert.equal(M.find([by('dreamina_happywan'), { ...by('dreamina_happywan_prime'), displayName: 'HappyWan' }], 'HappyWan（dreamina_happywan_prime）').model, 'dreamina_happywan_prime');
});

test('认模型：页面上的叫法、即梦的型号、别名都认；没有的回 null', () => {
  for (const [k, id] of [['Seedance 2.5 样片', 'seedance_2.5_draft'], ['seedance 2.5 样片', 'seedance_2.5_draft'], ['seedance2.5draft', 'seedance_2.5_draft'], ['HappyWan Prime', 'dreamina_happywan_prime'],
    ['dreamina_vidu_q4', 'dreamina_vidu_q4'], ['seedance_1.0_fast', 'seedance_pro_fast'], ['影灵4.0', 'dreamina_yling_video_4']]) assert.equal((M.find(ITEMS, k) || {}).model, id, k);
  assert.equal(M.find(ITEMS, '没有的模型'), null);
  assert.equal(M.find(ITEMS, ''), null);
  assert.equal(M.find(null, 'HappyWan'), null);
});

test('规格：清晰度小写（原样另记）、能出几秒、比例、提示词多长、能挂几样素材；没有这种出法回 null', () => {
  const s = M.spec(by('dreamina_happywan'), 't2v');
  assert.deepEqual([s.清晰度, s.原样, s.秒数, s.字数], [['480p', '720p', '1080p'], ['480P', '720P', '1080P'], { min: 4, max: 45, values: null }, 20000]);
  assert.ok(s.比例.includes('16:9') && s.比例.includes('9:16'));
  const m = M.spec(by('dreamina_happywan'), 'm2v');
  assert.deepEqual(m.素材, { max: 70, 各样: { image: 50, video: 10, audio: 10 }, need: ['image', 'video'] });
  assert.deepEqual(M.spec(by('seedance_2.5_draft'), 'm2v').清晰度, ['480p']);
  assert.deepEqual(M.spec(by('dreamina_vidu_q4'), 'm2v').清晰度, ['720p', '1080p', '2k', '4k']);
  assert.deepEqual(M.spec(by('seedance_pro_fast'), 't2v').秒数, { min: 5, max: 10, values: null });
  assert.equal(M.spec(by('seedance_pro_fast'), 'm2v'), null);   // 1.0 Fast 只能纯文字（和首尾帧）
  assert.equal(M.spec(by('dreamina_vidu_q4'), 't2v'), null);   // Vidu Q4 只能挂素材
  const odd = { model: 'x', modes: [{ name: 't2v', flags: [{ flag: '--duration', values: [5, 10] }] }] };   // 只能挑那几个秒数的
  assert.deepEqual(M.spec(odd, 't2v').秒数, { min: 5, max: 10, values: [5, 10] });
  assert.equal(M.gap(odd, { n: T0, 秒数: 7 }), 'x 只能出 5、10 秒');
  assert.equal(M.gap(odd, { n: T0, 秒数: 10 }), '');
});

test('挂了几样素材：同一个编号只算一回，认不出的不算', () => {
  assert.deepEqual(M.countOf(['@图片1', '@图片2', '@图片1', '@视频1', '@音频2', '图片3', '@表情1']), { total: 4, image: 2, video: 1, audio: 1 });
  assert.deepEqual(M.countOf(null), { total: 0 });
});

test('收不收：一样一样说清为什么（开头是模型名），收的回空；没给的那几样不核', () => {
  const img2 = M.countOf(['@图片1', '@图片2']), vid = M.countOf(['@图片1', '@视频1']), aud = M.countOf(['@音频1']);
  const cases = [
    [null, { 名: '下架了', n: T0 }, '即梦现在没有「下架了」这个模型'],
    [by('dreamina_vidu_q4'), { n: T0 }, 'Vidu Q4 不能纯文字出片'],
    [by('seedance_pro_fast'), { n: img2 }, 'Seedance 1.0 Fast 不能挂素材出片'],
    [by('seedance_2.5_draft'), { n: T0, 清晰度: '720p' }, 'Seedance 2.5 样片 只出 480p'],
    [by('dreamina_vidu_q2'), { n: T0, 秒数: 11 }, 'Vidu Q2 只能出 4～10 秒'],
    [by('dreamina_vidu_q2'), { n: vid }, 'Vidu Q2 不收视频'],
    [by('dreamina_vidu_q4'), { n: M.countOf(['@图片1', '@视频1']) }, 'Vidu Q4 不收视频'],
    [by('happyhorse_1.0'), { n: T0, 字数: 3000 }, 'HappyHorse 1.0 最多收 2500 字的提示词（这一份 3000 字）'],
    [by('dreamina_happywan'), { n: aud }, 'HappyWan 挂素材时至少要挂图或视频'],
    [by('dreamina_vidu_q2'), { n: M.countOf(['@图片1', '@图片2', '@图片3', '@图片4', '@图片5', '@图片6', '@图片7', '@图片8']) }, 'Vidu Q2 最多挂 7 个图'],
    [{ ...by('dreamina_happywan'), modes: by('dreamina_happywan').modes.map(md => md.name === 't2v' ? { ...md, flags: md.flags.map(f => f.flag === '--ratio' ? { ...f, values: ['16:9'] } : f) } : md) }, { n: T0, 比例: '9:16' }, 'HappyWan 出不了竖屏 9:16'],
    [by('dreamina_happywan_prime'), { n: T0, 清晰度: '1080P', 秒数: 45, 比例: '9:16', 字数: 1000 }, ''],
    [by('seedance_2.5'), { n: M.countOf(['@图片1', '@视频1', '@音频1']), 清晰度: '4k', 秒数: 30 }, ''],
    [by('dreamina_vidu_q2'), { 名: 'Vidu Q2', n: T0 }, ''],
  ];
  for (const [m, o, want] of cases) assert.equal(M.gap(m, o), want, want || JSON.stringify(o));
});

test('清晰度照即梦的写法发；节点名里写哪个模型：样片写「样片」，老的三个 Seedance 照以前不写，别的写模型名', () => {
  assert.deepEqual([M.resName(by('dreamina_happywan'), 'm2v', '480p'), M.resName(by('seedance_2.5'), 't2v', '4K'), M.resName(by('seedance_2.5'), 't2v', '8k'), M.resName(null, 't2v', '720p')], ['480P', '4k', '8k', '720p']);
  assert.deepEqual(['Seedance 2.5 样片', 'Seedance 2.5', 'Seedance 2.0 mini', 'Seedance 2.0 VIP', 'HappyWan', 'HappyWan Prime', 'Seedance 2.5 Flash', '影灵4.0'].map(M.tagOf),
    ['样片', '', '', '', 'HappyWan', 'HappyWanPrime', 'Seedance2.5Flash', '影灵4.0']);
});

test('清单文件读出来：认命令行原样的回话、带 BOM 的；坏的、一个模型也没有的回 null', () => {
  const BOM = String.fromCharCode(0xFEFF);
  assert.equal(M.parse(BOM + JSON.stringify(SAMPLE)).items.length, 17);
  assert.equal(M.parse(JSON.stringify(SAMPLE)).更新于, SAMPLE.更新于);
  assert.equal(M.parse(JSON.stringify({ schemaVersion: '2', ok: true, data: { items: ITEMS } })).items.length, 17);
  assert.equal(M.parse(JSON.stringify({ items: [{ type: 'image', model: 'pic', modes: [] }] })), null);   // 只留视频模型
  assert.equal(M.parse('{坏的'), null);
  assert.equal(M.parse(JSON.stringify({ items: [] })), null);
});

/* 本机服务那头：照即梦现在的重拉、换上 */
function service(o = {}) {
  const files = new Map(), calls = [], FILE = 'X:/通用工具/公用/即梦视频模型.json';
  if (o.old) files.set(FILE, JSON.stringify(o.old));
  const jm = async (args, timeout) => {
    calls.push(args);
    const p = args[0] === '--profile' ? args[1] : '';
    if (o.hold) await o.hold;
    const r = o.reply ? o.reply(p) : { items: ITEMS };
    return r.items ? { ok: true, code: 0, data: { schemaVersion: '2', ok: true, data: { items: r.items } } } : { ok: false, code: 11, data: { ok: false, error: { code: 3, message: r.err } } };
  };
  const fsp = { readFile: async f => { if (!files.has(f)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return files.get(f); } };
  const writeFile = async (f, t) => { files.set(f, t); };
  const now = () => new Date(2026, 11, 11, 8, 5);
  return { s: makeJmModels({ jm, file: FILE, fsp, writeFile, Models: M, now }), files, calls, FILE };
}

test('拉新的：照即梦现在的换上（原样存 items，记什么时候拉的），说清新加了哪几个、没了哪几个', async () => {
  const old = { 更新于: '2026-12-01 10:00', items: ITEMS.filter(m => m.model !== 'dreamina_happywan_prime').concat([{ ...by('dreamina_happywan'), model: 'old_gone', displayName: '下架的' }]) };
  const t = service({ old });
  const r = await t.s.update('benpao');
  assert.deepEqual([r.ok, r.更新于, r.共, r.加, r.去], [true, '2026-12-11 08:05', 17, ['HappyWan Prime'], ['下架的']]);
  assert.deepEqual(t.calls, [['--profile', 'benpao', 'model', 'ls', '--type', 'video', '--format', 'json']]);
  const saved = JSON.parse(t.files.get(t.FILE));
  assert.deepEqual([saved.更新于, saved.items.length, typeof saved.说明], ['2026-12-11 08:05', 17, 'string']);
  assert.deepEqual(saved.items, ITEMS);   // 一个字不改
  assert.equal((await t.s.read()).items.length, 17);
  const first = await service().s.update('');   // 头一回（没有旧清单）：不说新加了哪些
  assert.deepEqual([first.ok, first.加, first.去], [true, [], []]);
});

test('这个项目的号没登着：再用默认号拉；都拉不到照实说，清单照旧', async () => {
  const t = service({ old: SAMPLE, reply: p => p ? { err: 'Authentication is required.' } : { items: ITEMS.slice(0, 3) } });
  const r = await t.s.update('hwtrialnone');
  assert.deepEqual(t.calls.map(a => a[0] === '--profile' ? a[1] : '默认'), ['hwtrialnone', '默认']);
  assert.deepEqual([r.ok, r.共], [true, 3]);
  const bad = service({ old: SAMPLE, reply: () => ({ err: 'Authentication is required.' }) });
  const r2 = await bad.s.update('');
  assert.equal(bad.calls.length, 1);   // 本来就是默认号：不拉第二回
  assert.equal(r2.ok, false);
  assert.match(r2.error, /即梦没给模型清单（Authentication is required\.），清单照旧/);
  assert.deepEqual(JSON.parse(bad.files.get(bad.FILE)), SAMPLE);
});

test('连点两下只拉一回；清单读不了回 null', async () => {
  let go;
  const t = service({ hold: new Promise(r => { go = r; }) });
  const a = t.s.update(''), b = t.s.update('');
  go();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(t.calls.length, 1);
  assert.equal(ra, rb);
  const none = service();
  assert.equal(await none.s.read(), null);
  none.files.set(none.FILE, '{坏的');
  assert.equal(await none.s.read(), null);
});

/* 弹窗里那一格（流水线/出片模型.js）：假的页面元素、假的本机服务 */
function pickPage(o = {}) {
  const h = (tag, attrs, ...kids) => {
    const a = attrs || {};
    return { tag, attrs: a, value: a.value || '', disabled: !!a.disabled, title: a.title || '', textContent: '', ls: {}, children: kids.flat(Infinity).filter(x => x != null && x !== false),
      replaceChildren(...k) { this.children = k.flat(Infinity); }, addEventListener(t, fn) { (this.ls[t] = this.ls[t] || []).push(fn); } };
  };
  const reqs = [], toasts = [];
  let file = o.file === undefined ? JSON.stringify(SAMPLE) : o.file;
  const LINK = { async req(method, url) {
    reqs.push([method, url]);
    if (method === 'GET') { if (file == null) throw new Error('没有这个文件'); return { text: async () => file }; }
    const r = o.update ? o.update(url) : { ok: true, 更新于: '2026-12-11 09:00', 共: 17, 加: [], 去: [], items: ITEMS };
    return { json: async () => r };
  } };
  const ctx = vm.createContext({ h, LINK, toast: (m, k) => toasts.push([m, k || '']), JmModels: M });
  const JmPick = vm.runInContext(fs.readFileSync(path.join(__dirname, '../流水线/出片模型.js'), 'utf8') + '\nJmPick;', ctx);
  return { JmPick, reqs, toasts, setFile: t => { file = t; } };
}
const opts = sel => sel.children.flatMap(g => g.tag === 'optgroup' ? g.children.map(x => ({ g: g.attrs.label, v: x.attrs.value, t: x.children.join(''), off: !!x.attrs.disabled })) : [{ g: '', v: g.attrs.value, t: g.children.join(''), off: !!g.attrs.disabled }]);

test('弹窗的模型一格：即梦的 17 个都列上、分两组；这一条出不了的灰着、括号里写为什么；默认挑头一个出得了的', async () => {
  const { JmPick } = pickPage();
  const txt = await JmPick.field({ n: T0, 字数: 800, 比例: () => '16:9' });
  const list = opts(txt.sel);
  assert.equal(list.length, 17);
  assert.deepEqual([...new Set(list.map(x => x.g))], ['Seedance', '别家的模型']);
  assert.equal(txt.sel.value, 'Seedance 2.5 样片');
  assert.deepEqual(list.filter(x => x.off).map(x => x.t), ['Vidu Q4（不能纯文字出片）']);
  const now = txt.now();
  assert.deepEqual([now.名, now.why, now.s.清晰度, now.s.秒数.max], ['Seedance 2.5 样片', '', ['480p'], 30]);
  txt.sel.value = 'HappyWan Prime';
  assert.deepEqual([txt.now().s.秒数.max, txt.now().s.清晰度.join()], [45, '480p,720p,1080p']);
  const vid = await JmPick.field({ n: M.countOf(['@图片1', '@视频1']), 字数: 3000, 比例: () => '9:16' });   // 挂了白模（视频）、提示词 3000 字
  const off = opts(vid.sel).filter(x => x.off).map(x => x.t);
  assert.ok(off.includes('Seedance 1.0 Fast（不能挂素材出片）'));
  assert.ok(off.includes('Vidu Q2（不收视频）'));
  assert.ok(off.includes('HappyHorse 1.0（最多收 2500 字的提示词，这一份 3000 字）'));
  assert.ok(!off.some(x => /^Seedance 2\.5|^HappyWan/.test(x)));
});

test('点「更新」：叫本机服务照即梦现在的重拉（带这个项目的号），新加的马上能挑，说清加了哪几个；没拉成照旧、照实说', async () => {
  const more = ITEMS.concat([{ ...by('dreamina_happywan'), model: 'dreamina_happywan_max', displayName: 'HappyWan Max' }]);
  const pg = pickPage({ update: url => /profile=benpao/.test(url) ? { ok: true, 更新于: '2026-12-11 09:00', 共: 18, 加: ['HappyWan Max'], 去: [], items: more } : { ok: false, error: '没登录' } });
  let picked = 0;
  const f = await pg.JmPick.field({ n: T0, 字数: 10, 比例: () => '16:9', profile: () => 'benpao', onPick: () => { picked++; } });
  const btn = f.el.children[0].children.find(x => x.tag === 'button');
  assert.equal(btn.children.join(''), '更新');
  await btn.ls.click[0]();
  assert.deepEqual(pg.reqs.filter(r => r[0] === 'POST'), [['POST', '/api/jimeng?models&profile=benpao']]);
  assert.ok(opts(f.sel).some(x => x.v === 'HappyWan Max' && !x.off));
  assert.match(pg.toasts.at(-1)[0], /模型清单更新好了：即梦现在有 18 个视频模型，新加了 HappyWan Max/);
  assert.equal(picked, 1);
  assert.equal(btn.textContent, '更新');
  const bad = pickPage({ update: () => ({ ok: false, error: '即梦没给模型清单（Authentication is required.），清单照旧' }) });
  const g = await bad.JmPick.field({ n: T0, 字数: 10, 比例: () => '16:9', profile: () => '' });
  await g.el.children[0].children.find(x => x.tag === 'button').ls.click[0]();
  assert.deepEqual(bad.toasts.at(-1), ['模型清单没更新成：即梦没给模型清单（Authentication is required.），清单照旧', 'err']);
  assert.equal(opts(g.sel).length, 17);
});

test('清单文件读不了：先用默认号拉一遍；也拉不到，下拉写「没有模型清单」，挑的那个说清为什么出不了', async () => {
  const pg = pickPage({ file: null });
  const f = await pg.JmPick.field({ n: T0, 字数: 10, 比例: () => '16:9' });
  assert.deepEqual(pg.reqs.map(r => r[0]), ['GET', 'POST']);
  assert.equal(pg.reqs[1][1], '/api/jimeng?models&profile=');
  assert.equal(opts(f.sel).length, 17);
  const none = pickPage({ file: null, update: () => ({ ok: false, error: '本机服务没开' }) });
  const g = await none.JmPick.field({ n: T0, 字数: 10, 比例: () => '16:9' });
  assert.deepEqual(opts(g.sel).map(x => x.t), ['没有模型清单：点「更新」']);
  assert.match(g.now().why, /没有即梦的模型清单：点模型旁边的「更新」拉一遍/);
  const bad = pickPage({ file: '{坏的', update: () => ({ ok: false, error: 'x' }) });
  assert.match((await bad.JmPick.field({ n: T0, 字数: 10, 比例: () => '16:9' })).now().why, /没有即梦的模型清单/);
});

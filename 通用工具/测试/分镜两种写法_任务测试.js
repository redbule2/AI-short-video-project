'use strict';
// node 通用工具/测试/分镜两种写法_任务测试.js
// 分镜的两种写法（2026-11-20 他定：合并、分区两种都写；11-21 起分区为主、合并备选；shot-styles.js）。拆镜头在「交给 AI 写完」里（pe-finish.js）。所有读写都在内存文件系统里，不碰真项目。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const Secs = require('../公用/秒数.js');
const PromptDraft = require('../公用/写稿状态.js'), Z = PromptDraft.Zoned;
const backend = path.resolve(__dirname, '../../.agents/skills/annotate-live/jobs.js');
const source = fs.readFileSync(backend, 'utf8');
const root = path.resolve(__dirname, '__内存测试根__');
const at = (...p) => path.join(root, '项目', '测试', ...p);
const promptPath = at('提示词', '第1段', '1-2.txt'), sidePath = promptPath.replace(/\.txt$/, '_写稿.json'), mapPath = at('资产', '参考素材映射.json');
const KEY = '提示词/第1段/1-2.txt';
const job = () => ({ 项目: '测试', 段: '1', 名: '1-2.txt' });
const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
const shaOf = t => crypto.createHash('sha256').update(Buffer.from(t.replace(/^﻿/, '').replace(/\r\n?/g, '\n'), 'utf8')).digest('hex');

function setup(raw, side, opts = {}) {   // opts.spawn：要读剧本 Word 的（交给 AI 写完的任务书）给一个假的子进程
  const files = new Map(), mt = new Map();
  let clock = 1;
  const put = (p, data) => { files.set(p, Buffer.from(data)); mt.set(p, clock++); };
  if (raw != null) put(promptPath, raw);
  if (side) put(sidePath, typeof side === 'string' ? side : JSON.stringify(side));
  const mockFs = {
    existsSync: p => files.has(p),
    promises: {
      async readFile(p, encoding) {
        if (String(p).endsWith('SKILL.md')) return '测试技能';
        if (!files.has(p)) throw enoent();
        return encoding ? files.get(p).toString(encoding) : Buffer.from(files.get(p));
      },
      async stat(p) { if (!files.has(p)) throw enoent(); return { mtimeMs: mt.get(p) || 0 }; },
      async mkdir() {},
      async readdir(p, o) {   // 照内存里的文件列出这一层
        const dir = path.resolve(p), got = new Map();
        for (const f of files.keys()) { const r = path.relative(dir, f); if (!r || r.startsWith('..') || path.isAbsolute(r)) continue; const parts = r.split(path.sep); got.set(parts[0], parts.length > 1); }
        if (!got.size) throw enoent();
        return o && o.withFileTypes ? [...got].map(([name, d]) => ({ name, isDirectory: () => d, isFile: () => !d })) : [...got.keys()];
      },
      async writeFile(p, data, opts) { if (opts && opts.flag === 'wx' && files.has(p)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' }); put(p, data); },
      async rename(from, to) { if (!files.has(from)) throw enoent(); put(to, files.get(from)); files.delete(from); },
      async unlink(p) { if (!files.delete(p)) throw enoent(); },   // 没出片那一版用过的批注删掉（12-08）
      async copyFile(from, to) { if (!files.has(from)) throw enoent(); put(to, files.get(from)); },
    },
  };
  const box = { module: { exports: {} }, __dirname: path.dirname(backend), Buffer, process, setTimeout, clearTimeout,
    require: name => name === 'fs' ? mockFs : name === 'child_process' ? { spawn: opts.spawn || (() => { throw Error('测试不能调用外部 AI'); }) } : require(name.startsWith('.') ? path.resolve(path.dirname(backend), name) : name) };
  vm.runInNewContext(source, box, { filename: backend });
  const api = box.module.exports({ ROOT: root, TOOLS: path.resolve(__dirname, '..'), log() {}, withFileLocks: async (paths, fn) => fn() });
  return { K: api.KINDS, files, put, raw: () => files.get(promptPath).toString(), side: () => JSON.parse(files.get(sidePath).toString()),
    map: () => JSON.parse(files.get(mapPath).toString()).prompts[KEY], hist: end => [...files.keys()].filter(p => p.includes('历史记录') && p.endsWith(end)) };
}

/* 人随手写的一段（还没分镜）。新稿是自由模式写的：正文里只有空着的生成目标和这一段，写稿资料记着「自由」（11-21 起生成目标也归 AI） */
const PARA = '甲走到桌边拿起书，转身递给乙，乙接过来翻开。';
const SKEL = '【生成目标】\r\n\r\n【事件脚本】\r\n', manImg = '资产/人物和道具/甲.png';
const freeRaw = PromptDraft.withShotText(PromptDraft.parse(SKEL), PARA);
const freeSide = () => ({ 写法: '自由', 写法范围: '分镜', 分镜稿: SKEL, 自由稿: PARA, 镜头信息: [], 手写: true, 挂图: { '@图片1': manImg } });
/* 以前铺过底的：分镜模式，别的几块写好了，镜头外面还有一段没分镜的字 */
const handRaw = ['【生成目标】', '甲给乙递书。', '', '【参考素材职责】', '甲对应@图片1，二十出头，蓝衫，做事细心。', '', '【基础设定】', '影像风格：写实。', '摄影：跟拍。', '光色基调：暖黄台灯。', '',
  '【主体与关系】', '乙的音色：三十出头，低沉，语速偏慢，沉着，咬字短促。', '', '【事件脚本】', PARA, '声音包括翻书声。', '', '【保持一致】', '保持书只有一本。', ''].join('\r\n');
const handSide = () => ({ 写法: '分镜', 写法范围: '分镜', 分镜稿: handRaw, 自由稿: '', 镜头信息: [], 手写: true, 挂图: { '@图片1': manImg } });
const M1 = ['中景，甲走到桌边拿起书，转身。'], M2 = ['近景，甲把书递给乙，乙接过来翻开，乙（声音很轻，一口气说完，重读第一个“谢”，尾音落下）：{谢谢。}'];
const Z1 = ['机位/景别/角度：中景，平视。', '本镜调用：甲；书。', '画面构图：甲在画面左边，桌子在右边。', '环境音：屋里安静。', '进入状态：甲站在门口。',
  '小节一', '动作/表情：甲走到桌边拿起书，转身。', '音效：<脚步声>。', '镜头：跟着甲。', '台词：无', '退出状态：甲拿着书转过身。', '切点：甲转身时切。'];
const Z2 = ['机位/景别/角度：近景，过肩。', '本镜调用：甲；乙；书。', '小节一', '动作/表情：甲把书递给乙，乙接过来翻开。', '音效：<翻书声>。', '镜头：固定。', '台词：乙（声音很轻，一口气说完，重读第一个“谢”，尾音落下）：{谢谢。}',
  '退出状态：乙低头看书。', '切点：书翻开时切。'];
const tidyReply = (z = [Z1, Z2]) => ['好的。', '【标题】', '镜头1：甲拿书', '镜头2：乙接书', '【合并】', '镜头1：' + M1[0], '镜头2：' + M2[0],
  '【分区】', ...z.flatMap((ls, i) => ['镜头' + (i + 1) + '：', ...ls, '']), '【秒数】', '镜头1：3', '镜头2：4'].join('\n');   // 只回分镜那几块和秒数
const REST = ['【生成目标】', '甲给乙递书。', '【素材】', '【参考素材职责】', '甲对应@图片1，二十出头，蓝衫，做事细心。', '【基础设定】', '影像风格：写实。', '摄影：跟拍。', '光色基调：暖黄台灯。',
  '【主体与关系】', '甲站在桌边，乙站在对面。', '乙的音色：三十出头，低沉，语速偏慢，沉着，咬字短促。', '【保持一致】', '保持书只有一本。', '【声音】', '声音包括翻书声。', '【素材登记】', JSON.stringify([{ ref: '@图片1', name: '甲', path: manImg }])].join('\n');
const fullReply = z => tidyReply(z).replace('【秒数】', REST + '\n【秒数】');   // 一次写完：分镜和别的几块都回
const regOf = () => JSON.stringify({ schema_version: 1, prompts: { [KEY]: { prompt_sha256: 'x', references: [{ ref: '@图片1', name: '甲', path: manImg }] } } });
const { EventEmitter } = require('node:events');
const fakeNode = out => () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = { on() {}, end() {} }; setImmediate(() => { c.stdout.emit('data', Buffer.from(out)); c.emit('close', 0); }); return c; };   // 读剧本 Word 的那个子进程
const flowPath = at('定稿的剧本', '流水线.json'), scriptAt = at('定稿的剧本', '第1段', '第1段_剧本.docx');
function setupFree(raw = freeRaw, side = freeSide()) {   // 交给 AI 写完要剧本定稿：流水线、剧本、这一场能挂的图都放上
  const s = setup(raw, side, { spawn: fakeNode('第1段｜递书\n正文\n△ 甲把书递给乙。') });
  s.put(flowPath, JSON.stringify({ 人物: [{ 名: '甲', 资产: manImg }], 场: [{ 段: '1', 人物: ['甲'], 剧本定稿: '2026-11-19 00:00:00' }] }));
  s.put(scriptAt, 'docx'); s.put(at(...manImg.split('/')), 'png');
  return s;
}

(async () => {
  let tested = 0;
  const check = async (name, fn) => { await fn(); tested++; console.log('✓ ' + name); };

  await check('交给 AI 写完（拆镜头）：任务书带人写的那段、两种写法的样子、写戏规矩，要写生成目标、要【秒数】', async () => {
    const s = setupFree(), j = job();
    await s.K.写完提示词.prep(j);
    const book = await s.K.写完提示词.book(j);
    assert.ok(book.includes('## 人写的事件脚本（要拆成分镜的就是它）\n' + PARA + '\n'));
    assert.ok(book.includes('【合并】\n镜头1：……') && book.includes('【分区】\n镜头1：\n机位/景别/角度：……\n构图：……\n灯光：……\n动作：……\n音效：……\n') && book.includes('【标题】'));
    assert.ok(book.includes('在动作里说话人开口那一刻') && !book.includes('小节一\n动作/表情：……'), '分区照五栏写（12-05）');
    const threeColumnRule = book.split('分区：「镜头N：」')[1].split('合并：')[0];
    assert.match(threeColumnRule, /下面五栏，一栏一行：机位\/景别\/角度、构图、灯光、动作、音效。/);
    assert.match(threeColumnRule, /机位\/景别\/角度写从哪儿拍、朝哪拍、多大景别，以及如何运镜，30 字以内；/);
    assert.match(threeColumnRule, /五栏都要言简意赅，语句通顺，通俗易懂，但情绪描述不能少：情绪、氛围词照写，该写愤怒就写愤怒，该写紧张就写紧张。机位、构图有字数上限（标点也算），交稿时会数。/);
    assert.ok(threeColumnRule.includes('接住上一镜留下的动作、视线、道具或未变状态。构图一栏 200 字以内。'));
    assert.match(threeColumnRule, /一定要把情绪和氛围感讲到位：先写出情绪、氛围词，再写触发它的事、人看得见的表现，周围没有变化就不硬编.*只写镜头内看得见、听得见的（情绪、氛围词照写），画外的不写/);
    assert.ok(threeColumnRule.includes('以及关键道具在哪！按画面实际写') && !threeColumnRule.includes('不动不写'));
    assert.match(threeColumnRule, /构图：开头一两句定好前后构图（前景、主体、后景）或左右构图（左右或左中右），写清镜头指向谁、人一开始面朝哪边、看哪.*前景不能挡动作.*接住上一镜留下的动作、视线、道具或未变状态/);
    assert.match(threeColumnRule, /灯光：按需填写，协助表达氛围感（照动作栏写的情绪和氛围配合着打），这一镜的光影要专门交代时才写，写清楚本镜头的光影明暗关系.*照【基础设定】的影像风格和光色基调.*不把光色基调那句再抄一遍；用不着就不写这一栏。/);
    assert.match(threeColumnRule, /动作：说清楚这场戏的前因后果，写清楚演员怎么演、表情怎么表演，带到周围时写清背景里谁在做什么或环境怎样变化；什么时候开始运镜也写在这里：机位栏写的运镜，在动作里写明从哪一刻开始.*一定要把情绪和氛围感讲到位.*灯光栏也照它配合着打光.*画外的不写.*看、转、走的方向要和构图定的朝向对得上.*只写核心变化/);
    assert.match(threeColumnRule, /台词与口型：有台词时，在动作里说话人开口那一刻写明是谁说、用什么语气说，用 \{原话\} 放入原词.*自然闭口/);
    assert.ok(book.includes('【生成目标】\n……') && book.includes('【秒数】') && book.includes('不写 @图片N') && book.includes('## 写戏规矩'));
    assert.ok(!book.includes('【判断】'), '头一回写不先判断');
    assert.match(book, /主角人数不等于全场人数.*限定全场人数、打烊、包场/);
    assert.match(book, /邻桌坐两位食客.*不抢戏.*特写不硬塞人.*不另加戏或空镜/);
    assert.match(book, /节奏默认明快.*边说边做.*结果看清就切.*必要停顿.*指定节奏/);
    assert.match(book, /交稿自检.*环境声.*前后镜.*凭空消失.*空等.*先改好再交稿/);
    assert.match(book, /人物表演与反应自检.*只查入镜人物）\n.*遮住说话的人.*只看听的人.*别总等整句说完才反应/);
    assert.match(book, /真人.*悬着不动.*情绪转变.*切镜后.*视线、手势和道具位置/);
    assert.match(book, /保留有意的沉默、震惊和犹豫.*不规定几秒动一次.*不硬加小动作/);
    assert.ok(book.includes('背景、节奏和人物反应要一致'));
    assert.match(book, /美食镜头自检.*只查画面里拍到的动作.*\n.*受力.*蘸进去多深.*挂了什么.*咬下.*切镜后/);
    assert.match(book, /火候.*沸腾.*翻动.*少油看调料用量.*不硬加/);
    assert.equal(book.split('环境音自检').length - 1, 1);
    const audio = book.split('环境音自检')[1].split('交稿自检')[0];
    assert.match(audio, /①.*场所.*时段.*人数/);
    assert.match(audio, /②.*开场.*环境声.*有意.*留白/);
    assert.match(audio, /③.*动作.*同步.*不硬加/);
    assert.match(audio, /④.*同一场景.*切镜.*接上.*换场/);
    assert.match(audio, /⑤.*远近.*强弱.*对白/);
    assert.match(audio, /持续.*只写.*声音包括.*动作声.*音效.*合并/);
    assert.ok(book.includes('没有专图的无名背景人物') && !book.includes('听的人给一拍反应'));
    assert.equal(j.拆, true); assert.equal(j.已写, false); assert.match(j.底, /^[0-9a-f]{8}$/);
  });

  await check('交给 AI 写完（拆镜头）：分区放进提示词、合并记进写稿资料备选，别的几块一起写上；写稿资料换成分镜模式、人写的那段留在自由稿；不留历史记录（12-08）、记秒数、换校验值', async () => {
    const s = setupFree(), j = job();
    await s.K.写完提示词.book(j);
    const r = await s.K.写完提示词.apply(j, fullReply()), out = s.raw(), doc = PromptDraft.parse(out);
    assert.ok(out.startsWith('【生成目标】\r\n甲给乙递书。\r\n\r\n【参考素材职责】\r\n甲对应@图片1，二十出头，蓝衫，做事细心。\r\n\r\n【基础设定】\r\n影像风格：写实。\r\n'));
    assert.ok(out.includes('【事件脚本】\r\n镜头1：\r\n机位/景别/角度：中景，平视。\r\n') && out.includes('切点：书翻开时切。\r\n声音包括翻书声。\r\n') && out.endsWith('【保持一致】\r\n保持书只有一本。'));
    assert.ok(!out.includes(PARA), '人写的那一段换成了分镜');
    assert.deepEqual(doc.shots.map(x => x.lines), [Z1, Z2]);
    const side = s.side();
    assert.deepEqual([side.写法, side.写法范围, side.自由稿, side.镜头写法, side.手写], ['分镜', '分镜', PARA, '分区', true]);
    assert.equal(side.分镜稿, out); assert.deepEqual(side.挂图, freeSide().挂图);
    assert.deepEqual(side.镜头信息.map(m => [m.no, m.标题, m.另一种, m.另一种据]), [['1', '甲拿书', M1, Z.key(Z1)], ['2', '乙接书', M2, Z.key(Z2)]]);
    const m = s.map();
    assert.equal(m.prompt_sha256, shaOf(out)); assert.deepEqual(m.references.map(x => x.ref + ' ' + x.path), ['@图片1 ' + manImg]);
    assert.deepEqual(m.秒数.镜头, { 1: 3, 2: 4 }); assert.equal(Secs.state(m.秒数, out).st, 'fresh');
    assert.equal(s.hist('.txt').length, 0); assert.equal(s.hist('.json').length, 0);   // 没出片：原来那一版直接盖，不留历史记录（12-08 他定）
    assert.match(r.结果, /^写好了：拆成 2 镜（提示词里放的是分区，合并的另存一份备选），写了生成目标、素材、基础设定、主体与关系、保持一致、「声音包括」那一行，你写的那一段留在自由模式里，登记了 1 个素材.*共 7 秒/);
  });

  await check('交给 AI 写完（拆镜头）：这一条拨成了合并的，提示词里放合并，分区记进写稿资料', async () => {
    const s = setupFree(freeRaw, { ...freeSide(), 镜头写法: '合并' }), j = job();
    await s.K.写完提示词.book(j);
    const r = await s.K.写完提示词.apply(j, fullReply());
    assert.ok(s.raw().includes('【事件脚本】\r\n镜头1：' + M1[0] + '\r\n镜头2：' + M2[0] + '\r\n声音包括翻书声。'));
    assert.deepEqual(s.side().镜头信息.map(m => [m.另一种, m.另一种据]), [[Z1, Z.key(M1)], [Z2, Z.key(M2)]]);
    assert.equal(s.side().镜头写法, '合并'); assert.match(r.结果, /提示词里放的是合并，分区的另存一份备选/);
  });

  await check('交给 AI 写完（拆镜头）：新稿一律先放分区（11-21），别的条拨成合并的不跟着；老稿一镜一段、没记写法的，也放分区', async () => {
    const s = setupFree(), j = job();
    s.put(at('提示词', '第2段', '3-4_写稿.json'), JSON.stringify({ 镜头写法: '合并' }));   // 比这一条的写稿资料晚存
    await s.K.写完提示词.book(j);
    await s.K.写完提示词.apply(j, fullReply());
    assert.equal(s.side().镜头写法, '分区'); assert.ok(s.raw().includes('【事件脚本】\r\n镜头1：\r\n机位/景别/角度：中景，平视。'));
    const old = handRaw.replace(PARA, PARA + '\r\n镜头1：甲拿书。');
    const t = setupFree(old, { ...handSide(), 分镜稿: old }), k = job();
    await t.K.写完提示词.book(k); assert.equal(k.拆, true);
    await t.K.写完提示词.apply(k, '【判断】\n对得上\n别的几块都对得上\n' + tidyReply());
    assert.ok(t.raw().includes('【事件脚本】\r\n镜头1：\r\n机位/景别/角度：中景，平视。\r\n'));
    assert.equal(t.side().镜头写法, '分区'); assert.deepEqual(t.side().镜头信息.map(m => m.另一种), [M1, M2]);
  });

  await check('交给 AI 写完（拆镜头）：写过的几块先判断，「对得上」一字不动、「声音包括」照留，分镜照样换上新拆的', async () => {
    const s = setupFree(handRaw, handSide()), j = job();
    s.put(mapPath, regOf());
    const book = await s.K.写完提示词.book(j);
    assert.equal(j.已写, true); assert.deepEqual(j.空, []);
    assert.ok(book.includes('【判断】') && book.includes('分镜是新拆的，不管怎么判断都要写。'));
    const r = await s.K.写完提示词.apply(j, '【判断】\n对得上\n剧本没动\n' + tidyReply()), out = s.raw();
    assert.ok(out.startsWith('【生成目标】\r\n甲给乙递书。\r\n\r\n【参考素材职责】\r\n甲对应@图片1，二十出头，蓝衫，做事细心。\r\n\r\n【基础设定】\r\n影像风格：写实。\r\n'));
    assert.ok(/切点：书翻开时切。(\r\n)+声音包括翻书声。\r\n/.test(out) && out.trimEnd().endsWith('【保持一致】\r\n保持书只有一本。') && !out.includes(PARA));
    assert.deepEqual(PromptDraft.parse(out).shots.map(x => x.lines), [Z1, Z2]);
    assert.equal(s.side().自由稿, PARA, '分镜模式写的那一段也留进自由稿');
    assert.equal(s.map().prompt_sha256, shaOf(out));
    assert.match(r.结果, /^写好了：拆成 2 镜（提示词里放的是分区，合并的另存一份备选），你写的那一段留在自由模式里/);
  });

  await check('交给 AI 写完（拆镜头）：等 AI 时人又改了事件脚本、两份镜头对不上、分区没照分区写，都不写', async () => {
    const s = setupFree(), j = job();
    await s.K.写完提示词.book(j);
    const changed = freeRaw.replace(PARA, PARA + '乙笑了。');
    s.put(promptPath, changed);
    await assert.rejects(s.K.写完提示词.apply(j, fullReply()), /又改过/);
    assert.equal(s.raw(), changed);
    const t = setupFree(), k = job();
    await t.K.写完提示词.book(k);
    await assert.rejects(t.K.写完提示词.apply(k, fullReply([Z1])), /对不上/);
    await assert.rejects(t.K.写完提示词.apply(k, fullReply([Z1, ['近景，乙接过。']])), /镜头2没照分区写/);
    assert.equal(t.raw(), freeRaw); assert.equal(t.hist('.txt').length, 0);
    await assert.rejects(setupFree(freeRaw.replace(PARA, ''), freeSide()).K.写完提示词.prep(job()), /还空着/);
  });

  /* 写完的一条：分区在提示词里，合并在写稿资料里 */
  const tidied = async () => { const s = setupFree(), j = job(); await s.K.写完提示词.book(j); await s.K.写完提示词.apply(j, fullReply()); return s; };

  await check('另写一种：两种都照现在这版写的不用重写；改了一镜只重写那一镜，「据」记交出去那一版', async () => {
    const s = await tidied();
    await assert.rejects(s.K.另写一种.prep(job()), /不用重写/);
    const now = s.raw().replace('切点：书翻开时切。', '切点：乙一抬头就切。');
    s.put(promptPath, now);
    const j = job();
    await s.K.另写一种.prep(j);
    const book = await s.K.另写一种.book(j);
    assert.equal(j.从, '分区'); assert.deepEqual(Object.keys(j.据), ['2']);
    assert.ok(book.includes('保留原镜的背景人物') && book.includes('节奏不变') && !book.includes('节奏默认明快'));
    assert.match(book, /听到哪儿有反应.*手上的动作怎么接.*照原镜/);
    assert.ok(book.includes('美食镜头保留原有的火候和食物接触前后的变化'));
    assert.match(book, /动作声.*时机.*远近强弱.*环境声.*不在每镜重复/);
    assert.ok(book.includes('镜头 2 另用合并写法写一份') && book.includes('切点：乙一抬头就切。') && book.includes('## 以前写的合并') && book.includes('镜头2：' + M2[0]));
    assert.ok(book.includes('【合并】\n镜头1：……'));
    const before = s.files.get(sidePath).toString();
    const r = await s.K.另写一种.apply(j, '【合并】\n镜头2：近景，甲把书递给乙，乙一抬头。\n镜头1：不该写这一镜。');
    const meta = s.side().镜头信息;
    assert.deepEqual(meta[1].另一种, ['近景，甲把书递给乙，乙一抬头。']);
    assert.equal(meta[1].另一种据, Z.key(PromptDraft.parse(now).shots[1].lines));
    assert.deepEqual(meta[0].另一种, M1, '没让写的那一镜不动');
    assert.equal(s.raw(), now, '提示词不动');
    assert.notEqual(s.files.get(sidePath).toString(), before); assert.equal(s.hist('.json').length, 0, '写稿资料直接盖，不留历史记录（12-08）'); assert.match(r.结果, /照分区重写好了合并那种（镜头2）/);
    await assert.rejects(s.K.另写一种.prep(job()), /不用重写/);
  });

  await check('另写一种：AI 写成了别的写法、等的时候换了写法，都不写', async () => {
    const s = await tidied();
    s.put(promptPath, s.raw().replace('切点：书翻开时切。', '切点：别处切。'));
    const j = job();
    await s.K.另写一种.book(j);
    await assert.rejects(s.K.另写一种.apply(j, '【合并】\n镜头2：\n' + Z2.join('\n')), /没照合并写法/);
    s.put(sidePath, JSON.stringify({ ...s.side(), 镜头写法: '合并' }));
    await assert.rejects(s.K.另写一种.apply(j, '【合并】\n镜头2：近景。'), /换了写法/);
  });

  await check('另写一种：等的时候镜头挪了，照镜头认（不照号）；没记写法的不添「镜头写法」', async () => {
    const s = await tidied();
    s.put(promptPath, s.raw().replace('切点：书翻开时切。', '切点：乙一抬头就切。'));
    const j = job();
    await s.K.另写一种.book(j);
    assert.deepEqual(Object.keys(j.号), ['2']); assert.match(j.号['2'], /^shot-/);
    const doc = PromptDraft.parse(s.raw()), side = s.side();   // 写稿页把镜头2挪到最前面、存了
    [doc.shots[0], doc.shots[1]] = [doc.shots[1], doc.shots[0]]; doc.shots.forEach((x, i) => { x.no = String(i + 1); });
    s.put(promptPath, PromptDraft.serialize(doc));
    s.put(sidePath, JSON.stringify({ ...side, 镜头信息: [{ ...side.镜头信息[1], no: '1' }, { ...side.镜头信息[0], no: '2' }] }));
    const r = await s.K.另写一种.apply(j, '【合并】\n镜头2：近景，乙一抬头。');
    const meta = s.side().镜头信息;
    assert.deepEqual(meta[0].另一种, ['近景，乙一抬头。']); assert.equal(meta[0].id, j.号['2']);
    assert.deepEqual(meta[1].另一种, M1);
    assert.match(r.结果, /（镜头1）/);
    const t = setup(handRaw.replace(PARA, '镜头1：甲拿书。\r\n镜头2：乙接书。'), { 写法: '分镜', 镜头信息: [] }), k = job();
    const formatBook = await t.K.另写一种.book(k);
    assert.ok(formatBook.includes('保留原镜的背景人物') && formatBook.includes('节奏不变'));
    assert.ok(formatBook.includes('构图：开头一两句') && formatBook.includes('灯光：按需填写') && formatBook.includes('写清楚演员怎么演') && formatBook.includes('用什么语气说') && formatBook.includes('情绪和氛围感讲到位') && formatBook.includes('不加不减事情'));
    await t.K.另写一种.apply(k, '【分区】\n镜头1：\n' + Z1.join('\n') + '\n\n镜头2：\n' + Z2.join('\n'));
    assert.equal(t.side().镜头写法, undefined); assert.deepEqual(t.side().镜头信息.map(m => m.另一种), [Z1, Z2]);
  });

  const aiPrompt = ['【生成目标】', '甲给乙递书。'.repeat(20), '【主体与关系】', '乙的音色：三十出头，低沉，语速偏慢，沉着，咬字短促。', '', '【事件脚本】', '镜头1：甲递书。', '镜头2：乙接过，乙（声音很轻，一口气说完，重读第一个“谢”，尾音落下）：{谢谢}。', '声音包括翻书声。', '', '【保持一致】', '保持书只有一本。'].join('\n');
  const zonedOfAi = ['【分区】', '镜头1：', '机位/景别/角度：中景。', '小节一', '动作/表情：甲递书。', '台词：无', '', '镜头2：', '机位/景别/角度：近景。', '小节一', '动作/表情：乙接过。', '台词：乙（声音很轻，一口气说完，重读第一个“谢”，尾音落下）：{谢谢}', '【标题】', '镜头1：递书', '镜头2：接书'].join('\n');
  await check('写提示词（AI 先写）：两种一起写，默认分区放进提示词，合并和标题记进写稿资料；校验值、秒数照放进去的那份', async () => {
    const s = setup(null, null);
    const r = await s.K.写提示词.apply({ ...job(), assets: [] }, '【提示词】\n' + aiPrompt + '\n【素材登记】\n[]\n【秒数】\n镜头1：2\n镜头2：3\n' + zonedOfAi);
    const out = s.raw();
    assert.ok(out.includes('【事件脚本】\n镜头1：\n机位/景别/角度：中景。\n小节一\n') && out.includes('台词：乙（声音很轻，一口气说完，重读第一个“谢”，尾音落下）：{谢谢}\n\n声音包括翻书声。'));
    assert.ok(!/【分区】|【标题】|镜头1：2/.test(out));
    const side = s.side();
    assert.equal(side.镜头写法, '分区'); assert.equal(side.分镜稿, out); assert.equal(side.手写, undefined, '流水线照旧当 AI 写的初稿');
    assert.deepEqual(side.镜头信息.map(m => [m.标题, m.另一种]), [['递书', ['甲递书。']], ['接书', ['乙接过，乙（声音很轻，一口气说完，重读第一个“谢”，尾音落下）：{谢谢}。']]]);
    const m = s.map();
    assert.equal(m.prompt_sha256, shaOf(out)); assert.equal(Secs.state(m.秒数, out).st, 'fresh');
    assert.match(r.结果, /两种都写了，提示词里放的是分区这种/);
    assert.ok(source.includes('Styles.writeRule') && source.includes('Styles.writeEg()'));
  });

  await check('写提示词（11-30 三栏）：AI 回三栏的分区照样放进提示词，读得出三栏、记下分区', async () => {
    const s = setup(null, null);
    const three = ['【分区】', '镜头1：', '机位/景别/角度：中景。', '画面：甲走过去，把书递给乙。', '音效：<脚步声>。', '', '镜头2：', '机位/景别/角度：近景。', '画面：乙接过，乙（声音很轻，一口气说完，重读第一个“谢”，尾音落下）：{谢谢}。'].join('\n');
    await s.K.写提示词.apply({ ...job(), assets: [] }, '【提示词】\n' + aiPrompt + '\n【素材登记】\n[]\n【秒数】\n镜头1：2\n镜头2：3\n' + three);
    const out = s.raw(), doc = PromptDraft.parse(out);
    assert.ok(out.includes('【事件脚本】\n镜头1：\n机位/景别/角度：中景。\n画面：甲走过去，把书递给乙。\n音效：<脚步声>。\n\n镜头2：\n'));
    assert.deepEqual(doc.shots.map(x => !!(Z.of(x.lines) || {}).flat), [true, true]);
    assert.equal(s.side().镜头写法, '分区');
  });

  await check('写提示词：分区那份对不上就只放合并的，不建写稿资料；没写分区的照旧', async () => {
    const s = setup(null, null);
    const r = await s.K.写提示词.apply({ ...job(), assets: [] }, '【提示词】\n' + aiPrompt + '\n【素材登记】\n[]\n【分区】\n镜头1：\n机位/景别/角度：中景。\n小节一\n动作/表情：甲递书。');
    assert.ok(s.raw().includes('镜头1：甲递书。\n镜头2：乙接过'));
    assert.ok(!s.files.has(sidePath)); assert.match(r.结果, /对不上，只放了合并的/);
    const t = setup(null, null);
    const q = await t.K.写提示词.apply({ ...job(), assets: [] }, '【提示词】\n' + aiPrompt + '\n【素材登记】\n[]');
    assert.ok(t.raw().startsWith('【生成目标】') && !t.files.has(sidePath)); assert.doesNotMatch(q.结果, /分区/);
  });

  await check('按批注改提示词：存着另一种的，任务书摆出来；回的【另一种】掐出来（带 {} 也不碍素材登记），改到的那镜跟着换、「据」照改好的', async () => {
    const s = await tidied(), j = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] };
    s.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n\n## 原文\n切点：甲转身时切。\n批注：转身一半就切\n');
    const book = await s.K.按批注改提示词.book(j);
    assert.equal(j.另一种, '合并');
    assert.ok(book.includes('## 另一种写法（存在写稿资料里，出片用的是上面原文里的分区写法）') && book.includes('镜头1：' + M1[0]) && book.includes('【另一种】'));
    const op = JSON.stringify([{ 原文: '切点：甲转身时切。', 第几处: 1, 改成: '切点：甲转身一半就切。' }]);
    const r = await s.K.按批注改提示词.apply(j, op + '\n【素材登记】\n[]\n【另一种】\n镜头1：中景，甲走到桌边拿起书，转身一半。\n镜头2：近景，乙（声音很轻，一口气说完，重读第一个“谢”，尾音落下）：{谢谢。}\n镜头9：没有这一镜。\n【秒数】\n镜头1：3\n镜头2：4');
    const out = s.raw(), meta = s.side().镜头信息;
    assert.ok(out.includes('切点：甲转身一半就切。') && !out.includes('【另一种】') && !out.includes('镜头9'));
    assert.deepEqual(meta[0].另一种, ['中景，甲走到桌边拿起书，转身一半。']);
    assert.equal(meta[0].另一种据, Z.key(PromptDraft.parse(out).shots[0].lines));
    assert.deepEqual(meta[1].另一种, ['近景，乙（声音很轻，一口气说完，重读第一个“谢”，尾音落下）：{谢谢。}']);
    assert.equal(Secs.state(s.map().秒数, out).st, 'fresh');
    assert.match(r.结果, /改了 1 处.*另一种（合并）也跟着改了镜头1、2/);
  });

  await check('按批注改提示词：没回【另一种】的，改到的那镜在写稿页显示「旧了」（据对不上），别的照旧', async () => {
    const s = await tidied(), j = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] };
    s.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n');
    await s.K.按批注改提示词.book(j);
    const r = await s.K.按批注改提示词.apply(j, JSON.stringify([{ 原文: '切点：甲转身时切。', 第几处: 1, 改成: '切点：别处切。' }]));
    const meta = s.side().镜头信息, now = PromptDraft.parse(s.raw()).shots;
    assert.notEqual(meta[0].另一种据, Z.key(now[0].lines)); assert.equal(meta[1].另一种据, Z.key(now[1].lines));
    assert.doesNotMatch(r.结果, /另一种/);
    const t = setup(handRaw, handSide()), k = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] };
    t.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n');
    assert.doesNotMatch(await t.K.按批注改提示词.book(k), /另一种写法/);   // 没存另一种的照旧
    assert.equal(k.另一种, undefined);
  });

  await check('按批注改提示词（11-30）：写稿资料里的分镜稿跟着换成改好的字；没出片的不留历史记录（12-08）；自由模式的不动', async () => {
    const s = await tidied(), j = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] }, before = s.raw();
    const copies = () => s.hist('.txt').filter(p => path.basename(p).startsWith('1-2__'));
    s.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n');
    await s.K.按批注改提示词.book(j);
    await s.K.按批注改提示词.apply(j, JSON.stringify([{ 原文: '切点：甲转身时切。', 第几处: 1, 改成: '切点：别处切。' }]));
    assert.notEqual(s.raw(), before); assert.equal(s.side().分镜稿, s.raw());
    assert.equal(copies().length, 0);   // 没出片：改之前那一版不留（12-08 他定）
    const k = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] };
    s.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n');
    await s.K.按批注改提示词.book(k);
    await s.K.按批注改提示词.apply(k, JSON.stringify([{ 原文: '切点：别处切。', 第几处: 1, 改成: '切点：别处切。' }]));
    assert.equal(copies().length, 0);   // 一字不差：也不留
    const t = setup(handRaw, { ...handSide(), 写法: '自由', 分镜稿: '分镜那边的老稿' }), m = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] };
    t.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n');
    await t.K.按批注改提示词.book(m);
    await t.K.按批注改提示词.apply(m, JSON.stringify([{ 原文: '甲给乙递书。', 第几处: 1, 改成: '甲把书递给乙。' }]));
    assert.ok(t.raw().includes('甲把书递给乙。')); assert.equal(t.side().分镜稿, '分镜那边的老稿');   // 自由模式：分镜稿不是正文，不替它换
    const u = await tidied(), w = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] }, now = u.raw();
    u.put(at('历史记录', '提示词', '第1段', '1-2__20991231-235959.txt'), now);   // 请 AI 批时刚留过这一版
    u.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n');
    await u.K.按批注改提示词.book(w);
    await u.K.按批注改提示词.apply(w, JSON.stringify([{ 原文: '切点：甲转身时切。', 第几处: 1, 改成: '切点：别处切。' }]));
    assert.ok(u.raw().includes('切点：别处切。'));
    assert.equal(u.hist('.txt').filter(p => path.basename(p).startsWith('1-2__') && u.files.get(p).toString() === now).length, 1);   // 不留历史记录：只有事先放的那一份
  });

  /* 12-05 晚他定：机位 30 字、构图 200 字以内（Zoned.LIMIT），AI 交稿时数，超了打回去；五栏言简意赅，但情绪、氛围词照写 */
  const LIM = Z.LIMIT, cam = n => '机位/景别/角度：' + '中'.repeat(n - 1) + '。', pic = n => '构图：' + '甲'.repeat(n - 1) + '。';
  const F1 = [cam(30), pic(200), '动作：甲很紧张，走到桌边拿起书，转身。', '音效：<脚步声>。'];
  const F2 = ['机位/景别/角度：近景，过肩。', '构图：甲在左，乙在右，书在两人中间。', '动作：乙愤怒地一把抓过书，乙（声音很轻，一口气说完，重读第一个“谢”，尾音落下）：{谢谢。}'];
  await check('字数（12-05）：机位 30 字、构图 200 字以内，压线的收；交给 AI 写完、写提示词、另写一种超了都打回去，不写进去；空白和〖〗不算', async () => {
    assert.deepEqual(LIM, { '机位/景别/角度': 30, '构图': 200 });
    const s = setupFree(), j = job();
    await s.K.写完提示词.book(j);
    await s.K.写完提示词.apply(j, fullReply([F1, F2]));
    assert.deepEqual(PromptDraft.parse(s.raw()).shots.map(x => x.lines), [F1, F2]);
    const t = setupFree(), k = job();
    await t.K.写完提示词.book(k);
    await assert.rejects(t.K.写完提示词.apply(k, fullReply([[cam(31), ...F1.slice(1)], [F2[0], pic(201), F2[2]]])), /AI 没按要的格式回：镜头1的机位\/景别\/角度 31 字（限 30 字）；镜头2的构图 201 字（限 200 字）。删短再交/);
    assert.equal(t.raw(), freeRaw); assert.equal(t.hist('.txt').length, 0);
    const u = setup(null, null), zoned = z => ['【分区】', '镜头1：', ...z, '', '镜头2：', ...F2, '【标题】', '镜头1：递书', '镜头2：接书'].join('\n');
    const write = z => u.K.写提示词.apply({ ...job(), assets: [] }, '【提示词】\n' + aiPrompt + '\n【素材登记】\n[]\n【秒数】\n镜头1：2\n镜头2：3\n' + zoned(z));
    await assert.rejects(write([F1[0], pic(201), F1[2]]), /镜头1的构图 201 字（限 200 字）/);
    assert.equal(u.files.has(promptPath), false);
    await write(['机位/景别/角度：〖' + '中'.repeat(29) + '〗 。', pic(200), F1[2]]);
    assert.ok(u.raw().includes('机位/景别/角度：〖' + '中'.repeat(29) + '〗 。'));
    const v = setup(handRaw.replace(PARA, '镜头1：甲拿书。\r\n镜头2：乙接书。'), { 写法: '分镜', 镜头信息: [] }), w = job();
    await v.K.另写一种.book(w);
    await assert.rejects(v.K.另写一种.apply(w, '【分区】\n镜头1：\n' + [cam(31), ...F1.slice(1)].join('\n') + '\n\n镜头2：\n' + F2.join('\n')), /镜头1的机位\/景别\/角度 31 字（限 30 字）/);
    assert.deepEqual(v.side().镜头信息, []);
    await v.K.另写一种.apply(w, '【分区】\n镜头1：\n' + F1.join('\n') + '\n\n镜头2：\n' + F2.join('\n'));
    assert.deepEqual(v.side().镜头信息.map(m => m.另一种), [F1, F2]);
  });

  await check('按批注改（12-05）：原文是五栏的，任务书摆出五栏写法和字数；这一回新写的机位、构图超了打回去，原来就超的不逼着改；三栏的不摆', async () => {
    const s = setupFree(), j0 = job();
    await s.K.写完提示词.book(j0);
    await s.K.写完提示词.apply(j0, fullReply([F1, F2]));
    const long = pic(260);
    s.put(promptPath, s.raw().replace(F1[1], long));   // 以前写的，构图早就超了
    const j = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] };
    s.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n\n## 原文\n' + F1[2] + '\n批注：再紧张一点\n');
    const book = await s.K.按批注改提示词.book(j);
    assert.ok(book.includes('## 分区写法（原文的分镜就是这种：改到的镜头照它写，没改到的一字不动）'));
    assert.ok(book.includes('构图一栏 200 字以内') && book.includes('该写愤怒就写愤怒，该写紧张就写紧张'));
    await s.K.按批注改提示词.apply(j, JSON.stringify([{ 原文: F1[2], 第几处: 1, 改成: '动作：甲紧张得手发抖，走到桌边拿起书，转身。' }]));
    assert.ok(s.raw().includes('动作：甲紧张得手发抖') && s.raw().includes(long), '原来就超的构图照留');
    const before = s.raw();
    await assert.rejects(s.K.按批注改提示词.apply(j, JSON.stringify([{ 原文: F2[0], 第几处: 1, 改成: cam(35) }])), /镜头2的机位\/景别\/角度 35 字（限 30 字）/);
    assert.equal(s.raw(), before);
    const t = setupFree(), k0 = job();
    await t.K.写完提示词.book(k0);
    await t.K.写完提示词.apply(k0, fullReply([['机位/景别/角度：中景。', '画面：甲拿书。'], ['机位/景别/角度：近景。', '画面：乙接书。']]));
    t.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n');
    assert.ok(!(await t.K.按批注改提示词.book({ ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] })).includes('## 分区写法（原文'));
  });

  await check('五栏字数和写法（12-05）：格式图、写稿页灰字、sd25-pe 地图里的数照 Zoned.LIMIT，都写着言简意赅、情绪词照写', async () => {
    const c = LIM['机位/景别/角度'] + ' 字以内', g = LIM['构图'] + ' 字以内';
    const sheet = fs.readFileSync(path.resolve(__dirname, '../流水线/视频提示词格式.html'), 'utf8');
    assert.ok(sheet.includes('如何运镜。' + c + '。') && sheet.includes('以及关键道具在哪！' + g + '。'));
    assert.ok(sheet.includes('五栏都要言简意赅，语句通顺，通俗易懂，但情绪描述不能少：该写愤怒就写愤怒，该写紧张就写紧张。'));
    const ph = fs.readFileSync(path.resolve(__dirname, '../公用/写稿分区.js'), 'utf8');
    assert.ok(ph.includes('如何运镜（' + c + '）') && ph.includes('以及关键道具在哪！（' + g + '）') && ph.includes('言简意赅，语句通顺，通俗易懂，但情绪和氛围感一定要讲到位，情绪、氛围词不能少（该写愤怒就写愤怒）'));
    const map = fs.readFileSync(path.resolve(__dirname, '../../.agents/skills/annotate-live/sd25-pe地图.md'), 'utf8');
    assert.ok(map.includes('五栏，都要言简意赅，语句通顺，通俗易懂，5岁小孩也能看懂，但情绪描述不能少') && map.includes('如何运镜，' + c + '；') && map.includes('接住上镜状态），' + g + '；') && map.includes('情绪氛围词照写（该写愤怒就写愤怒'));
  });

  console.log(tested + ' 项回归检查通过；真实项目数据未读写。');
})().catch(e => { console.error(e); process.exitCode = 1; });

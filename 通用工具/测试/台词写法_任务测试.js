'use strict';
// node 通用工具/测试/台词写法_任务测试.js
// 台词写法（2026-11-30 他定，公用/台词写法.js；本机服务 annotate-live/taici.js）：写提示词、交给 AI 写完、按批注改、批注提示词、整条秒数。所有读写都在内存里（照 分镜两种写法_任务测试.js 的架子）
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
const { EventEmitter } = require('node:events');
const fakeNode = out => () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = { on() {}, end() {} }; setImmediate(() => { c.stdout.emit('data', Buffer.from(out)); c.emit('close', 0); }); return c; };   // 读剧本 Word 的那个子进程
const flowPath = at('定稿的剧本', '流水线.json'), scriptAt = at('定稿的剧本', '第1段', '第1段_剧本.docx');

/* ---------- 台词写法（11-30）的几条稿 ---------- */
const T = require('../公用/台词写法.js');
const rules = k => T.RULES[k].map((r, i) => (i + 1) + '. ' + r);
const manImg = '资产/人物和道具/甲.png';
const LINES = ['01 甲（急）：{凭什么，凭什么骑手八小时双休，我的外卖就要冷掉！}', '画面：甲挑起的面掉回盒里，他才开口。', '02 乙（平平地）：{那你说怎么办？}'];
const SCRIPT_T = ['节奏：', '甲快乙慢，两句一句顶一句。', '镜头原则：', ...rules('对话'), '轴线：机位始终在两人连线靠墙的那一边。', '台词：', ...LINES];
const VOICES = ['甲的音色：二十岁上下，清亮，语速偏快，热心，咬字脆。', '乙的音色：三十岁左右，略带鼻音，语速平缓，冷静，常用气声。'];
const written = SCRIPT_T.map(l => l.replace('（急）', '（声音发紧，“凭什么”后略停，重读“冷掉”，句尾上冲）').replace('（平平地）', '（声音放平，一口气说完，重读“怎么办”，尾音轻抬）'));
const LOOK = '声音包括甲、乙两人的对白，无背景音乐，画面不显示字幕。';
const handT = ['【生成目标】', '', '【事件脚本】', ...SCRIPT_T].join('\r\n');   // 人照骨架写好了的（生成目标这些还空着）
const sideT = (k = '对话', raw = handT) => ({ 写法: '台词', 台词: k, 写法范围: '分镜', 分镜稿: raw, 自由稿: '', 镜头信息: [], 手写: true, 挂图: { '@图片1': manImg } });
const FULL = ['【生成目标】', '甲替骑手抱不平，乙不接话。', '', '【参考素材职责】', '@图片1用于甲的五官和服装，不采用图片背景。', '', '【基础设定】', '影像风格：写实。', '摄影：跟着对白走。', '光色基调：午后侧光。', '',
  '【主体与关系】', '甲、乙隔着方桌对坐。', '', '【事件脚本】', ...SCRIPT_T, LOOK, '', '【保持一致】', '保持两人的座位。'].join('\r\n');
const REST_T = ['【生成目标】', '甲替骑手抱不平，乙不接话。', '【素材】', '【参考素材职责】', '甲对应@图片1，二十出头，短发，急性子，嗓音清亮。', '【基础设定】', '影像风格：写实。', '摄影：跟着对白走。', '光色基调：午后侧光。',
  '【主体与关系】', '甲、乙隔着方桌对坐。', VOICES[1], '【保持一致】', '保持两人的座位。', '【声音】', LOOK, '【素材登记】', JSON.stringify([{ ref: '@图片1', name: '甲', path: manImg }])].join('\n');
const flowT = { 人物: [{ 名: '甲', 资产: manImg }], 场: [{ 段: '1', 人物: ['甲'], 剧本定稿: '2026-11-19 00:00:00', 段落: [{ 号: '1', 写什么: '甲替骑手抱不平' }, { 号: '2', 写什么: '乙反问' }] }] };
function setupT(raw, side) {   // 剧本定稿了、流水线和这一场能挂的图都放上
  const s = setup(raw, side, { spawn: fakeNode('第1段｜抬杠\n正文\n甲：凭什么，凭什么骑手八小时双休，我的外卖就要冷掉！\n乙：那你说怎么办？') });
  s.put(flowPath, JSON.stringify(flowT)); s.put(scriptAt, 'docx'); s.put(at(...manImg.split('/')), 'png');
  return s;
}
const regT = refs => JSON.stringify({ schema_version: 1, prompts: { [KEY]: { prompt_sha256: 'x', references: refs || [] } } });
const wav = (secs, rate = 44100, ch = 2, bits = 16) => {   // 一段静音 wav
  const byteRate = rate * ch * bits / 8, data = Math.round(secs * byteRate), b = Buffer.alloc(44);
  b.write('RIFF', 0, 'ascii'); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii'); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(ch, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(byteRate, 28); b.writeUInt16LE(ch * bits / 8, 32); b.writeUInt16LE(bits, 34);
  b.write('data', 36, 'ascii'); b.writeUInt32LE(data, 40);
  return Buffer.concat([b, Buffer.alloc(data)]);
};

(async () => {
  let tested = 0;
  const check = async (name, fn) => { await fn(); tested++; console.log('✓ ' + name); };

  await check('拟音色只交建议，五项齐全才返回，没点采用不改人物或录音', async () => {
    const s = setupT(null, null), j = { 项目: '测试', 名: '甲', 参数: { 音色描述: { 语速: '慢' } } };
    const before = s.files.get(flowPath).toString();
    const book = await s.K.拟音色.book(j);
    assert.ok(book.includes('"语速":"慢"') && book.includes('发声习惯'));
    await assert.rejects(s.K.拟音色.book({ 项目: '测试', 名: '不存在' }), /找不到这个人物/);
    await assert.rejects(s.K.拟音色.apply(j, '{"年龄感":"青年"}'), /声线质感/);
    const data = { 年龄感: '青年', 声线质感: '明亮', 语速: '慢', 情绪底色: '沉稳', 发声习惯: '咬字重' };
    await s.K.拟音色.apply(j, JSON.stringify({ ...data, 音色: '不改变录音' }));
    assert.deepEqual(j.音色描述, data);
    assert.equal(s.files.get(flowPath).toString(), before);
  });

  await check('无图的说话人照人物表写五项，写错已有设定退回；写完、改稿都带上', async () => {
    const s = setupT(null, null), j = { ...job(), 台词: '对话' };
    const flow = { ...flowT, 人物: [{ ...flowT.人物[0], 音色描述: { 年龄感: '二十岁上下', 声线质感: '清亮', 语速: '语速偏快', 情绪底色: '热心', 发声习惯: '咬字脆' } }] };
    s.put(flowPath, JSON.stringify(flow));
    await s.K.写提示词.prep(j);
    const book = await s.K.写提示词.book(j);
    assert.ok(book.includes(VOICES[0]) && book.includes(T.SPOKEN) && !book.includes('02 谁：{原话}'));
    const reply = ['【提示词】', '【生成目标】', '甲替骑手抱不平。', '【主体与关系】', ...VOICES, '【事件脚本】', ...written, LOOK, '【素材登记】', '[]'].join('\n');
    await assert.rejects(s.K.写提示词.apply(j, reply.replace('清亮', '低沉')), /声线质感要照全片设定/);
    assert.ok(!s.files.has(promptPath));
    await s.K.写提示词.apply(j, reply);
    assert.ok(s.raw().includes(VOICES[0]));
    const t = setupT(handT, sideT());
    t.put(flowPath, JSON.stringify(flow));
    assert.ok((await t.K.写完提示词.book(job())).includes(VOICES[0]));
    const rel = ['提示词', '第1段', '1-2_批注.md'];
    t.put(at(...rel), '# 批注\n只改一句');
    assert.ok((await t.K.按批注改提示词.book({ ...job(), rel })).includes(VOICES[0]));
  });

  await check('写稿和批改都读人物设定。有图的只摘嗓音，不把音色年龄当人物年龄，重复或改错声线退回', async () => {
    const s = setupT(null, null), j = { ...job(), 台词: '对话' };
    const flow = { ...flowT, 人物: [{ ...flowT.人物[0], 描写: '二十五岁，急性子。', 音色描述: { 年龄感: '少年', 声线质感: '声线清亮' } }] };
    s.put(flowPath, JSON.stringify(flow));
    await s.K.写提示词.prep(j);
    const book = await s.K.写提示词.book(j);
    assert.ok(book.includes('爸爸对应@图片1，四十来岁，短发蓝衫，嘴硬心软，嗓音低沉微哑。') && book.includes('甲：二十五岁，急性子。'));
    assert.ok(!book.includes('只采用五官、发型和服装') && !book.includes('挂了录音也写五项'));
    const intro = '甲对应@图片1，二十五岁，短发，急性子，嗓音清亮。';
    const reply = ['【提示词】', '【生成目标】', '甲替骑手抱不平。', '【参考素材职责】', intro, '【主体与关系】', VOICES[1], '【事件脚本】', ...written, LOOK, '【素材登记】', JSON.stringify([{ ref: '@图片1', name: '甲', path: manImg }])].join('\n');
    await assert.rejects(s.K.写提示词.apply(j, reply.replace('清亮', '低沉')), /声线质感/);
    await assert.rejects(s.K.写提示词.apply(j, reply.replace(VOICES[1], VOICES.join('\n'))), /只写一次/);
    await s.K.写提示词.apply(j, reply);
    assert.ok(s.raw().includes(intro) && !s.raw().includes('甲的音色'));
    const rel = ['提示词', '第1段', '1-2_批注.md'];
    s.put(at(...rel), '# 批注\n只改一句');
    for (const name of ['批注提示词', '按批注改提示词']) {
      const task = await s.K[name].book({ ...job(), rel });
      assert.ok(task.includes('甲：二十五岁，急性子。') && task.includes('嗓音低沉微哑'));
    }
  });

  await check('重新写完时音色并入人物句，主体与关系回无，只去掉合并过的音色行，保留站位和画外说话人', async () => {
    const raw = FULL.replace('甲、乙隔着方桌对坐。', '甲、乙隔着方桌对坐。\r\n' + VOICES.join('\r\n'));
    const s = setupT(raw, sideT('对话', raw)), j = job();
    await s.K.写完提示词.book(j);
    await assert.rejects(s.K.写完提示词.apply(j, '【判断】\n对得上\n已核对'), /人物素材直接写人/);
    const reply = '【判断】\n要改\n只改人物句\n' + REST_T.replace('甲、乙隔着方桌对坐。\n' + VOICES[1], '无');
    await s.K.写完提示词.apply(j, reply);
    const out = s.raw();
    assert.ok(out.includes('嗓音清亮。') && !out.includes('甲的音色') && out.includes(VOICES[1]) && out.includes('甲、乙隔着方桌对坐。'));
  });

  await check('写提示词（AI 先写·台词）：只认对话、唱歌；台词写法只挂一张首帧', async () => {
    const s = setupT(null, null);
    await assert.rejects(s.K.写提示词.prep({ ...job(), 台词: '说唱' }), /对话、唱歌/);
    s.put(at('资产', '关键帧', '第1段', 'a.png'), 'png'); s.put(at('资产', '关键帧', '第1段', 'b.png'), 'png');
    await assert.rejects(s.K.写提示词.prep({ ...job(), 台词: '对话', 关键帧: ['资产/关键帧/第1段/a.png', '资产/关键帧/第1段/b.png'] }), /只挂首帧/);
    await s.K.写提示词.prep({ ...job(), 台词: '对话', 关键帧: ['资产/关键帧/第1段/a.png'] });
  });

  await check('写提示词（AI 先写·台词）：任务书接上台词写法那一节，不要分区、合并、标题、每镜秒数；不带台词的照旧', async () => {
    const s = setupT(null, null), j = { ...job(), 台词: '对话' };
    await s.K.写提示词.prep(j);
    const book = await s.K.写提示词.book(j);
    assert.ok(book.includes('## 台词写法（这一条是对话') && book.includes('【事件脚本】照最后「台词写法」写，不一镜一行'));
    assert.ok(!book.includes('【分区】') && !book.includes('【标题】') && !book.includes('一镜一行，一镜只讲一两件事') && !book.includes(Secs.ASK));
    assert.ok(rules('对话').every(r => book.includes(r)) && book.includes('5. 回复两块'));
    const k = job();
    await s.K.写提示词.prep(k);
    const old = await s.K.写提示词.book(k);
    assert.ok(old.includes('【分区】') && old.includes(Secs.ASK) && !old.includes('## 台词写法'));
    for (const t of [book, old]) {
      assert.match(t, /场景参考图没人不代表成片要空场/);
      assert.match(t, /交稿自检.*环境声.*空等.*先改好再交稿/);
      assert.ok(t.includes('边说边做') && !t.includes('最后一句说完停一拍'));
    }
    assert.match(book, /2. 节奏：默认明快/);
    assert.ok(old.includes('同时发生的部分只算一次'));
  });

  await check('写提示词（AI 先写·台词）：回来的稿没照台词写法写的打回去；写进去的记台词写法、不分合并分区；整条秒数照字数算', async () => {
    const s = setupT(null, null), j = { ...job(), 台词: '对话', assets: [] };
    const prompt = ['【生成目标】', '甲替骑手抱不平，乙不接话，两个人一句顶一句。'.repeat(3), '【主体与关系】', ...VOICES, '', '【事件脚本】', ...written, LOOK, '', '【保持一致】', '保持两人的座位。'].join('\n');
    await assert.rejects(s.K.写提示词.apply(j, '【提示词】\n' + prompt.replace('节奏：\n', '') + '\n【素材登记】\n[]'), /AI 没照台词写法写/);
    await assert.rejects(s.K.写提示词.apply(j, '【提示词】\n' + prompt.replace(written.join('\n'), SCRIPT_T.join('\n')) + '\n【素材登记】\n[]'), /四项/);
    await assert.rejects(s.K.写提示词.apply(j, '【提示词】\n' + prompt.replace(VOICES[1], '') + '\n【素材登记】\n[]'), /乙的音色/);
    assert.ok(!s.files.has(promptPath), '打回去的不写');
    const r = await s.K.写提示词.apply(j, '【提示词】\n' + prompt + '\n【素材登记】\n[]'), out = s.raw();
    assert.ok(out.includes(written.join('\n')) && out.endsWith('保持两人的座位。\n'));
    const side = s.side();
    assert.deepEqual([side.写法, side.台词, side.镜头写法, side.镜头信息.length, side.分镜稿], ['台词', '对话', undefined, 0, out]);
    const m = s.map();
    assert.deepEqual(m.秒数.镜头, { 整条: Math.ceil(T.count(out) / 7) }); assert.equal(Secs.state(m.秒数, out).st, 'fresh');
    assert.match(r.结果, /整条 \d+ 秒（照台词字数算的）/); assert.match(r.结果, /照台词写法（对话）写的$/);
  });

  await check('交给 AI 写完（台词·人写好了）：事件脚本一字不动，只写别的几块；不要【秒数】、不拆镜头；写稿资料照记台词写法', async () => {
    const s = setupT(handT, sideT()), j = job();
    await s.K.写完提示词.prep(j);
    const book = await s.K.写完提示词.book(j);
    assert.equal(j.拆, false); assert.equal(j.台词, '对话');
    assert.ok(book.includes('事件脚本已经照台词写法写好了，一个字不改') && book.includes('## 台词写法（这一条是对话'));
    assert.ok(!book.includes('【分区】') && !book.includes(Secs.ASK) && !book.includes('## 写戏规矩'));
    await assert.rejects(s.K.写完提示词.apply(j, REST_T.replace(VOICES[1], '')), /乙的音色/);
    assert.equal(s.raw(), handT);
    const r = await s.K.写完提示词.apply(j, REST_T), out = s.raw();
    assert.ok(out.includes(SCRIPT_T.join('\r\n') + '\r\n' + LOOK + '\r\n'), '人写的事件脚本原样，后面接上声音那一行');
    assert.deepEqual(T.check(out), []);
    assert.deepEqual([s.side().写法, s.side().台词, s.side().分镜稿], ['台词', '对话', out]);
    assert.deepEqual(s.map().秒数.镜头, { 整条: Math.ceil(T.count(out) / 7) });
    assert.match(r.结果, /^写好了：写了生成目标/); assert.match(r.结果, /整条 \d+ 秒/);
  });

  await check('交给 AI 写完（台词·还留着〔〕）：AI 照台词写法写好事件脚本；人写的台词句数、说话的人不许变；人写的那段留在自由稿', async () => {
    const raw = ['【生成目标】', '', '【事件脚本】', ...T.skeleton('对话').slice(0, -1), ...LINES].join('\r\n');
    const s = setupT(raw, sideT('对话', raw)), j = job();
    const book = await s.K.写完提示词.book(j);
    assert.equal(j.拆, true);
    assert.ok(book.includes('人写了的台词一字不改') && book.includes('## 人写的事件脚本（照台词写法写好的就是它）') && book.includes('## 写戏规矩'));
    assert.ok(book.includes('【事件脚本】\n节奏：\n……') && !book.includes('【分区】'));
    const ev = ['【事件脚本】', ...written].join('\n');
    await assert.rejects(s.K.写完提示词.apply(j, ev.replace('02 乙（', '02 丙（') + '\n' + REST_T), /AI 改了你写的台词/);
    assert.equal(s.raw(), raw, '打回去的不写');
    const r = await s.K.写完提示词.apply(j, ev + '\n' + REST_T), out = s.raw();
    assert.ok(out.includes('轴线：机位始终在两人连线靠墙的那一边。') && !out.includes('〔'));
    assert.deepEqual(T.check(out), []); assert.equal(PromptDraft.parse(out).shots.length, 0);
    const side = s.side();
    assert.deepEqual([side.写法, side.台词, side.镜头写法], ['台词', '对话', undefined]);
    assert.ok(side.自由稿.includes('01 甲（急）') && side.自由稿.includes('〔'), '人写的那段留在自由稿');
    assert.match(r.结果, /^写好了：照台词写法写好了事件脚本（对话）/);
  });

  await check('照初步剧本交给 AI 写完（台词·唱歌）：事件脚本还是初步剧本的一大段，照写稿资料认唱歌，让 AI 照唱词写好', async () => {
    const raw = '【生成目标】\r\n\r\n【事件脚本】\r\n甲坐在桌边，跟着录音唱完一整段，乙笑着听。';
    const s = setupT(raw, sideT('唱歌', raw)), j = job();
    const book = await s.K.写完提示词.book(j);
    assert.deepEqual([j.拆, j.台词], [true, '唱歌']);
    assert.ok(book.includes('## 台词写法（这一条是唱歌') && book.includes('唱词：\n01 谁（怎么唱）：{原话}') && rules('唱歌').every(x => book.includes(x)));
  });

  await check('按批注改（台词）：任务书接上台词写法、不要【秒数】；改坏格式的打回去（原来就有的毛病不算）；改好的整条秒数照算', async () => {
    const s = setupT(FULL, sideT('对话', FULL)), j = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] };
    s.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n'); s.put(mapPath, regT());
    const book = await s.K.按批注改提示词.book(j);
    assert.ok(book.includes('## 台词写法（这一条是对话') && !book.includes(Secs.ASK.replace('回复最后', 'JSON 后面')));
    await assert.rejects(s.K.按批注改提示词.apply(j, JSON.stringify([{ 原文: '台词：', 第几处: 1, 改成: '' }])), /AI 没照台词写法写/);
    assert.equal(s.raw(), FULL);
    const r = await s.K.按批注改提示词.apply(j, JSON.stringify([{ 原文: '02 乙（平平地）：{那你说怎么办？}', 第几处: 1, 改成: '02 乙（声音放平，“说”后短停，重读“到底”，尾音扬起）：{那你说，到底怎么办？}' }]));
    assert.ok(s.raw().includes('{那你说，到底怎么办？}'));
    assert.deepEqual(s.map().秒数.镜头, { 整条: Math.ceil(T.count(s.raw()) / 7) }); assert.match(r.结果, /整条 \d+ 秒/);
    const bad = FULL.replace('轴线：机位始终在两人连线靠墙的那一边。\r\n', ''), t = setupT(bad, sideT('对话', bad)), k = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] };
    t.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n'); t.put(mapPath, regT());
    await t.K.按批注改提示词.apply(k, JSON.stringify([{ 原文: '02 乙（平平地）：{那你说怎么办？}', 第几处: 1, 改成: '02 乙（声音放平，一气呵成，重读“你”，尾音扬起）：{那你说呢？}' }]));
    assert.ok(t.raw().includes('{那你说呢？}'), '老毛病（缺轴线）不拦这一回的改动');
  });

  await check('批注提示词（台词）：任务书末尾接上台词写法那一节；分镜的稿照旧不接', async () => {
    const s = setupT(FULL, sideT('对话', FULL)), j = job();
    s.put(mapPath, regT());
    const book = await s.K.批注提示词.book(j);
    assert.ok(book.includes('## 台词写法（这一条是对话') && book.includes('位置写「事件脚本」'));
    const t = setupT(FULL.replace('台词：\r\n', '台词：\r\n镜头1：甲开口。\r\n'), null);
    t.put(mapPath, regT());
    assert.ok(!(await t.K.批注提示词.book(job())).includes('## 台词写法'));
  });

  await check('秒数（台词·唱歌）：照这一条登记、稿里用到的 @音频 wav 长度算整条；没有录音的说清要自己填', async () => {
    const SING = FULL.replace('台词：', '唱词：').replace(rules('对话').join('\r\n'), rules('唱歌').join('\r\n'))
      .replace('【参考素材职责】\r\n', '【参考素材职责】\r\n@音频1用于甲的歌声，只采用这段录音的唱词、旋律、速度、换气和声线。\r\n');
    const s = setupT(SING, sideT('唱歌', SING)), j = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] };
    s.put(at('资产', '关键帧', '第1段', '歌.wav'), wav(19.45));
    s.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n');
    s.put(mapPath, regT([{ ref: '@音频1', name: '歌声', path: '资产/关键帧/第1段/歌.wav' }]));
    const r = await s.K.按批注改提示词.apply(j, JSON.stringify([{ 原文: '保持两人的座位。', 第几处: 1, 改成: '保持两人的座位和长相。' }]));
    assert.deepEqual(s.map().秒数.镜头, { 整条: 20 }); assert.match(r.结果, /整条 20 秒（照唱段录音的长度算的）/);
    const t = setupT(SING, sideT('唱歌', SING)), k = { ...job(), rel: ['提示词', '第1段', '1-2_批注.md'] };
    t.put(at('提示词', '第1段', '1-2_批注.md'), '# 批注\n'); t.put(mapPath, regT());
    const r2 = await t.K.按批注改提示词.apply(k, JSON.stringify([{ 原文: '保持两人的座位。', 第几处: 1, 改成: '保持两人的座位和长相。' }]));
    assert.equal(t.map().秒数, undefined); assert.match(r2.结果, /唱段录音读不出长度/);
  });

  console.log(tested + ' 项回归检查通过；真实项目数据未读写。');
})().catch(e => { console.error(e); process.exitCode = 1; });

// 往一个开着的小说改编后台里灌一套演示数据（示例小说 + 章节卡 + 故事档案 + 分集大纲 + 两集剧本 + 历史 + 建议 + 批注），
// 给界面开发和验收用。内容都是自编的示例。
// 用法（两种，二选一；--data 都必须写）：
//   经桌面软件的本机服务（浏览器联调用这个，tools/app-service.mjs 的 seed()）：
//     node 通用工具/测试/改编工作台/tools/seed-demo.mjs --service=http://127.0.0.1:8880 --data=<总文件夹>\项目\.改编
//     接口走 /api/adapt/…，带 X-Antou: 1
//   直接对着后台（测试里在本进程开的那种）：
//     node 通用工具/测试/改编工作台/tools/seed-demo.mjs --base=http://127.0.0.1:<端口> --data=<后台的数据文件夹>
//   --data 要和后台用的数据文件夹是同一个（章节卡没有写入接口，这里直接写文件）。
// 不碰「用哪个 AI」（12-14 起设置里没有引擎了）：本机服务开着假通道 mock（app-service.mjs），后台叫 AI 都交给它。
// 输出：{ pid, episodes: [...] }
import fs from 'node:fs';
import path from 'node:path';

const opts = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=')]; }));
if (!(opts.service || opts.base) || !opts.data) {
  console.error('要写 --service=<本机服务的地址>（或 --base=<后台的地址>）和 --data=<后台的数据文件夹>');
  process.exit(2);
}
// 后台自己的 /api/x：经本机服务是 <service>/api/adapt/x（带 X-Antou），直接对着后台是 <base>/api/x
const API = opts.service ? opts.service.replace(/\/+$/, '') + '/api/adapt' : opts.base.replace(/\/+$/, '') + '/api';
const HEAD = opts.service ? { 'X-Antou': '1' } : {};
const DATA = path.resolve(opts.data);
const j = async (method, url, body) => {
  const r = await fetch(API + url.slice('/api'.length), { method, headers: { ...HEAD, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; }
  if (!r.ok) throw new Error(method + ' ' + url + ' → ' + r.status + ' ' + t.slice(0, 300));
  return d;
};
const now = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };

const imp = await j('POST', '/api/projects/sample');
const pid = imp.project.id;
const { chapters } = await j('GET', `/api/projects/${pid}/chapters`);
const real = chapters.filter((c) => !c.hidden && c.kind === '正文');
const N = Math.min(real.length, 12);           // 只「读」前 12 章，留几章没读，好演示「接着读完」

// 章节卡：直接写文件（内容从原文里取真句子当引文，保证「对得上原文」）
const cardsDir = path.join(DATA, pid, '档案', 'cards');
fs.mkdirSync(cardsDir, { recursive: true });
const firstSentence = (t, n = 0) => (t.split(/[。！？\n]/).map((s) => s.trim()).filter((s) => s.length >= 8)[n] || '').slice(0, 36);
for (const [i, c] of real.slice(0, N).entries()) {
  const { text } = await j('GET', `/api/projects/${pid}/chapters/${c.id}`);
  const q0 = firstSentence(text, 0), q1 = firstSentence(text, 2), q2 = firstSentence(text, 5);
  const card = {
    chapterId: c.id, hash: c.hash, promptVersion: 'card-1', at: now(),
    oneLine: `（示例）${c.title}：见夏又收到一条来自三年后的消息。`,
    summary: `（示例）这一章里，林见夏在${i % 2 ? '灯塔' : '修理铺'}遇到了新的状况，她必须在退潮前做出决定。`,
    events: [
      { what: '见夏发现新的线索', who: ['林见夏'], importance: 2, quote: q0, verified: q0 ? 'yes' : 'no' },
      { what: '有人不想让她继续查下去', who: ['周屿'], importance: 1, quote: q1 || '这一句是编的对不上原文', verified: q1 ? 'yes' : 'no' },
    ],
    people: [{ surface: '见夏', name: '林见夏', role: '出场' }, ...(i % 2 ? [{ surface: '守塔的', name: '周屿', role: '出场' }] : [{ surface: '阿婆', name: '陈阿婆', role: '出场' }])],
    places: [i % 2 ? '灯塔' : '修理铺'],
    changes: i === 4 ? [{ who: '林见夏', field: '知道了什么', to: '信是从三年后寄来的', quote: q2, verified: q2 ? 'yes' : 'no' }] : [],
    lore: i === 1 ? [{ name: '潮位表', kind: '物品', desc: '修理铺墙上的表，信里的时间都按它算。' }] : [],
    hook: i % 3 === 0 ? '信的背面还有一行字' : '',
    highlights: i % 4 === 1 ? [{ what: '信纸背面的字一点点显出来', quote: q0, verified: q0 ? 'yes' : 'no' }] : [],
    lines: [{ who: '林见夏', line: '谁在外面？' }],
  };
  fs.writeFileSync(path.join(cardsDir, c.id + '.json'), JSON.stringify(card, null, 2));
}

// 故事档案
const b0 = await j('GET', `/api/projects/${pid}/bible`);
const bible = {
  ...b0, read: { count: N, lastChapterId: real[N - 1].id },
  logline: '一个修理工不断收到三年后寄来的信，每封信都在预告一场她来得及阻止的事故。',
  synopsis: '（示例）雾港夜班修理铺的林见夏收到一封没有邮戳的信，照信上说的去了码头，真的拦下一场事故。信一封接一封，她发现写信的人就在身边。',
  edited: { logline: false, synopsis: true },
  arcs: [
    { id: 'a_demo1', title: '第一段 · 雾起', from: real[0].id, to: real[Math.min(7, N - 1)].id, summary: '见夏收到头三封信，从不信到被迫相信。', conflict: '信该不该信。', edited: false },
    { id: 'a_demo2', title: '第二段 · 退潮', from: real[Math.min(8, N - 1)].id, to: real[N - 1].id, summary: '她开始主动去改信里写好的结局。', conflict: '救一个人，会不会害了另一个。', edited: false },
  ],
  characters: [
    { id: 'ch_demo1', name: '林见夏', aliases: ['小夏', '见夏'], tier: '主角', identity: '雾港夜班修理铺的修理工', want: '弄清写信的人是谁，救下信里说会出事的人。', traits: '嘴硬手稳，不信邪，见不得人吃亏。', voice: '说话短，爱反问。', look: '', firstChapter: real[0].id, chapterCount: N,
      timeline: [{ from: real[0].id, what: '不信这封信，只想把夜班上完。' }, { from: real[Math.min(4, N - 1)].id, what: '信应验了一次，开始照信去做。' }], relations: [{ with: '周屿', what: '互相试探 → 搭档', from: real[2].id }], samples: ['谁在外面？'], refs: [real[0].id, real[1].id, real[4].id], edited: true, locked: false, mergedFrom: [] },
    { id: 'ch_demo2', name: '周屿', aliases: ['守塔的'], tier: '主角', identity: '灯塔看守人，三年前那场海难的唯一目击者', want: '守住灯塔里的一个秘密。', traits: '克制，习惯一个人扛。', voice: '能用一个字就不用两个字。', look: '', firstChapter: real[2].id, chapterCount: 6,
      timeline: [{ from: real[2].id, what: '躲着见夏。' }], relations: [], samples: [], refs: [real[2].id], edited: false, locked: false, mergedFrom: [] },
    { id: 'ch_demo3', name: '陈阿婆', aliases: ['阿婆'], tier: '重要配角', identity: '修理铺的房东', want: '等一个不会回来的人。', traits: '絮叨、护短。', voice: '管见夏叫「丫头」。', look: '', firstChapter: real[1].id, chapterCount: 5, timeline: [], relations: [], samples: [], refs: [real[1].id], edited: false, locked: false, mergedFrom: [] },
    { id: 'ch_demo4', name: '陈婆', aliases: [], tier: '配角', identity: '码头卖鱼的', want: '', traits: '', voice: '', look: '', firstChapter: real[3].id, chapterCount: 3, timeline: [], relations: [], samples: [], refs: [real[3].id], edited: false, locked: false, mergedFrom: [] },
  ],
  mergeAsks: [{ id: 'm_demo1', a: 'ch_demo3', b: 'ch_demo4', reason: '都姓陈，都被叫「阿婆」，从没同时出场', state: 'ask' }],
  lore: [{ id: 'l_demo1', name: '潮位表', kind: '物品', desc: '修理铺墙上的表，信里的时间都按它算。', firstChapter: real[1].id, edited: false }],
};
await j('PUT', `/api/projects/${pid}/bible`, bible);

// 分集大纲（4 集，第 3 集的钩子没接上，第 4 集没检查）
const ch = (a, b) => real.slice(a, b).map((c) => c.id);
const p0 = await j('GET', `/api/projects/${pid}/plan`);
const eps = [
  { title: '退潮前拆开', chapters: ch(0, 3), pickup: '', core: '见夏深夜收到一封没有邮戳的信，照信上说的去了码头，真的拦下了一场事故。', hook: '信纸背面慢慢显出第二行字：下一个出事的，是你认识的人。', hookType: '悬念', people: ['林见夏', '周屿'], places: ['修理铺', '码头'], notes: ['删了第 3 章里修收音机的一段'], link: { state: 'ok', note: '' } },
  { title: '你认识的人', chapters: ch(3, 5), pickup: '见夏盯着那行字，把认识的人数了一遍。', core: '她以为是阿婆，守了一夜；天亮才发现信指的是灯塔上的周屿。', hook: '周屿先开了口：「那封信，是我三年后写的。」', hookType: '反转', people: ['林见夏', '陈阿婆', '周屿'], places: ['修理铺', '灯塔'], notes: [], link: { state: 'ok', note: '' } },
  { title: '阿婆的钥匙', chapters: ch(5, 8), pickup: '阿婆把钥匙塞给见夏。', core: '见夏用钥匙打开了灯塔底下的铁柜，里面是一摞还没寄出的信。', hook: '最上面那封的收信人，写的是她自己的名字，日期是明天。', hookType: '真相', people: ['林见夏', '陈阿婆'], places: ['灯塔'], notes: [], link: { state: 'warn', note: '上一集停在周屿那句话上，这一集开头没有回应。' } },
  { title: '潮位表', chapters: ch(8, 11), pickup: '见夏把那封信揣进怀里。', core: '她对着潮位表算出了明天出事的时间。', hook: '表上的那一格，被人提前划掉了。', hookType: '悬念', people: ['林见夏'], places: ['修理铺'], notes: [], link: { state: 'unknown', note: '' } },
];
const plan = await j('PUT', `/api/projects/${pid}/plan`, {
  ...p0, params: { from: real[0].id, to: real[N - 1].id, episodeSec: 120, count: 'auto', requirements: '' },
  decided: ['前三章并成第 1 集，开头直接从门缝下的信开始。', '「上架感言」那一章没用。', '周屿提前到第 1 集结尾露面。'],
  episodes: eps.map((e, i) => ({ id: 'e00' + (i + 1), no: i + 1, targetSec: 120, locked: i === 0, planHash: '', ...e })),
  skipped: chapters.filter((c) => c.kind !== '正文').map((c) => c.id),
});
const E = plan.episodes;

// 两集剧本
const mk = (i, text, extra = {}) => ({ id: 'b_demo' + i, text, sec: null, src: null, fidelity: 'orig', origin: 'ai', locked: false, ...extra });
const s1 = {
  episodeId: E[0].id, rev: 0, status: 'final', title: E[0].title, pickup: E[0].pickup, core: E[0].core, hook: E[0].hook,
  scenes: [
    { id: 's_demo1', io: '内', place: '修理铺', time: '夜', tag: '', beats: [
      mk(101, '△ 凌晨的修理铺，卷帘门被风拍得直响。见夏放下烙铁，看见门缝下的信封。', { src: real[0].id, origin: 'user' }),
      mk(102, '△ 信封是湿的，没有邮戳。\n字幕：见夏亲启，请在退潮前拆开。', { src: real[1].id, origin: 'user' }),
      mk(103, '△ 见夏抬头看墙上的潮位表。\n林见夏：还有四十分钟。', { src: real[1].id, origin: 'user' }),
    ] },
    { id: 's_demo2', io: '外', place: '码头', time: '夜', tag: '', beats: [
      mk(104, '△ 见夏踩着积水跑上栈桥，吊机的钢缆正在一点点崩开。\n音效：钢缆吱呀作响', { src: real[2].id, origin: 'user' }),
      mk(105, '林见夏（大喊）：底下的人，让开！\n△ 钢缆断了，货箱砸在空地上。', { src: real[2].id, origin: 'user' }),
      mk(106, '△ 回到铺子，见夏把信纸翻过来。纸背慢慢显出一行字。\n字幕：下一个出事的，是你认识的人。', { fidelity: 'new', origin: 'user' }),
    ] },
  ],
  suggestions: [], notes: [], aiRef: { chapters: E[0].chapters, chars: 2100, people: 2, prevTail: false, at: now() }, basedOnPlanHash: E[0].planHash,
};
const s2 = {
  episodeId: E[1].id, rev: 0, status: 'draft', title: E[1].title, pickup: E[1].pickup, core: E[1].core, hook: E[1].hook,
  scenes: [
    { id: 's_demo3', io: '内', place: '修理铺', time: '夜', tag: '现在', beats: [
      mk(201, '△ 见夏把信纸翻到背面，凑到台灯底下。纸上慢慢显出第二行字。\n字幕：下一个出事的，是你认识的人。', { src: real[3].id, origin: 'user' }),
      mk(202, '△ 见夏抓起笔，在手背上一个一个写名字。写到第三个，笔尖停住。\n林见夏（低声）：阿婆……', { src: real[3].id, origin: 'user' }),
      mk(203, '△ 里屋传来咳嗽声。见夏猛地回头，撞翻了零件盒。\n陈阿婆（画外）：这么晚了，还不睡？\n林见夏：阿婆，你今晚哪儿都别去。', { src: real[3].id }),
      mk(204, '△ 见夏搬了把椅子堵在门口坐下。她心里一沉，觉得今晚不会太平。\n陈阿婆：丫头，你这是唱的哪一出？', { src: real[3].id }),
      mk(205, '△ 天亮。阿婆好好地坐在门槛上择菜。见夏靠着门框，腿都站麻了。', { src: real[4].id, locked: true }),
      mk(206, '林见夏：不是阿婆……那是谁？\n△ 她猛地抬头，看向雾里的灯塔。', { fidelity: 'new' }),
    ] },
    { id: 's_demo4', io: '外', place: '灯塔', time: '晨', tag: '现在', beats: [
      mk(207, '△ 见夏一口气跑上灯塔，推开铁门。周屿背对着她，手里捏着一张一模一样的信纸。', { fidelity: 'new' }),
      mk(208, '△ 周屿没有回头。\n周屿：别找了。那封信，是我三年后写的，写给现在的你，也写给现在的我自己，你听明白了吗。', { src: real[4].id }),
    ] },
  ],
  suggestions: [
    { id: 'g_demo1', kind: 'edit', beatId: 'b_demo203', label: '更口语', instruction: '更口语', oldText: '△ 里屋传来咳嗽声。见夏猛地回头，撞翻了零件盒。\n陈阿婆（画外）：这么晚了，还不睡？\n林见夏：阿婆，你今晚哪儿都别去。', newText: '△ 里屋传来咳嗽声。见夏猛地回头，撞翻了零件盒。\n陈阿婆（画外）：这么晚了，还不睡？\n林见夏：阿婆，你今晚就在屋里待着，哪儿也别去，听见没。', why: '阿婆耳背，见夏跟她说话会重复、会加一句「听见没」。', state: 'open', at: now() },
    { id: 'g_demo2', kind: 'remove', beatId: 'b_demo204', label: '节奏再快一点', instruction: '节奏再快一点', oldText: '', newText: '', why: '这一条和上一条说的是一回事，删掉更紧。', state: 'open', at: now() },
  ],
  notes: [
    { id: 'n_demo1', beatId: 'b_demo204', level: '要改', kind: '拍不了', quote: '她心里一沉，觉得今晚不会太平', note: '这是心理活动，镜头拍不出来。', why: '观众看不见「心里一沉」。', fix: '△ 见夏搬了把椅子堵在门口坐下，手一直按在门闩上。\n陈阿婆：丫头，你这是唱的哪一出？', state: 'open' },
    { id: 'n_demo2', beatId: 'b_demo208', level: '提醒', kind: '台词', quote: '写给现在的你，也写给现在的我自己', note: '这句太长，一口气说不完。', why: '一句台词超过 40 个字。', fix: null, state: 'open' },
  ],
  aiRef: { chapters: E[1].chapters, chars: 1800, people: 3, prevTail: true, at: now() }, basedOnPlanHash: E[1].planHash,
};
for (const s of [s1, s2]) {
  const draft = { ...s, status: s.status === 'final' ? 'edited' : s.status };
  const saved = await j('PUT', `/api/projects/${pid}/scripts/${s.episodeId}`, draft);
  await j('POST', `/api/projects/${pid}/scripts/${s.episodeId}/history`, { label: s === s1 ? '给导演看的那版' : 'AI 初稿' });
  if (s.status === 'final') await j('PUT', `/api/projects/${pid}/scripts/${s.episodeId}`, { ...saved, status: 'final' });
}
console.log(JSON.stringify({ pid, episodes: E.map((e) => e.id), read: N, chapters: chapters.length }, null, 2));

'use strict';
/* 分区写法的镜头（2026-11-20）：写稿状态.js 的 Zoned —— 认得出、读成栏、写回来一字不差、贴进来能拆；pe 稿里改了分区的一镜，「镜头N：」照旧独占一行。
   11-30 起新写的是三栏（机位/景别/角度、画面、音效），12-05 起是五栏（机位/景别/角度、构图、灯光、动作、音效）；三栏、老分区照旧认：几样都测 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parse, serialize, Zoned } = require('../公用/写稿状态.js');

const SHOT = [
  '机位/景别/角度：第一视角，从沙袋墙后一名半跪的我军士兵的眼睛看出去。',
  '本镜调用：这名我军士兵只露出握刀的双手；钢刀；外星人战士。',
  '画面构图：画面下沿是握刀的双手和墙头的沙袋。',
  '环境音：风声，墙外成片的脚步声越来越急。',
  '进入状态：机枪都停了火。',
  '小节一',
  '动作/表情：冲在最前头的一个外星人战士扬起手臂朝身后一挥。',
  '音效：成片的<吼声>。',
  '镜头：跟着这名士兵的视线。',
  '台词：领头的外星人战士用日语高喊{弾切れだ！突撃！}',
  '小节二',
  '动作/表情：当先一排外星人战士蹬地跃起。',
  '音效：身后传来<旋翼轰鸣>。',
  '镜头：视线往上抬。',
  '台词：无',
  '退出状态：半空的外星人战士都被打飞。',
  '切点：旋翼声最响时切。',
];

test('认得出分区写法：有小节、或者第一行是开头那几栏', () => {
  assert.equal(Zoned.isZoned(SHOT), true);
  assert.equal(Zoned.isZoned(['小节一', '动作/表情：跑']), true);
  assert.equal(Zoned.isZoned(['第一视角，外星人战士扑上墙头。']), false);
  assert.equal(Zoned.isZoned(['动作/表情：跑']), false);
  assert.equal(Zoned.isZoned([]), false);
});

test('读成栏、写回来一字不差', () => {
  const z = Zoned.of(SHOT);
  assert.ok(z);
  assert.equal(z.head['机位/景别/角度'], '第一视角，从沙袋墙后一名半跪的我军士兵的眼睛看出去。');
  assert.equal(z.subs.length, 2);
  assert.equal(z.subs[0].name, '小节一');
  assert.equal(z.subs[1].f['台词'], '无');
  assert.equal(z.tail['切点'], '旋翼声最响时切。');
  assert.deepEqual(Zoned.lines(z), SHOT);
});

test('一栏写了几行：接在这一栏里，写回来照旧几行', () => {
  const ls = [...SHOT.slice(0, 2), '（墙头还插着一面旗）', ...SHOT.slice(2)];
  const z = Zoned.of(ls);
  assert.equal(z.head['本镜调用'], '这名我军士兵只露出握刀的双手；钢刀；外星人战士。\n（墙头还插着一面旗）');
  assert.deepEqual(Zoned.lines(z), ls);
});

test('不是标准样子的给 null（页面照旧一个框写，不替人改字）', () => {
  assert.equal(Zoned.of([SHOT[1], SHOT[0], ...SHOT.slice(2)]), null, '栏的先后换了');
  assert.equal(Zoned.of(['说明一句', ...SHOT]), null, '第一栏前面还有字');
  assert.equal(Zoned.of([...SHOT.slice(0, 5), SHOT[0], ...SHOT.slice(5)]), null, '同一栏写了两回');
  assert.equal(Zoned.of([...SHOT, '小节三']), null, '切点后面又来小节');
  assert.equal(Zoned.of([SHOT[0].replace('：', ':'), ...SHOT.slice(1)]), null, '半角冒号写回来不一样');
  assert.equal(Zoned.of(['第一视角，外星人战士扑上墙头。']), null);
});

test('写回：空栏不写，没起名的小节照先后叫', () => {
  const z = Zoned.of(SHOT);
  z.head['环境音'] = '';
  z.subs.push({ name: '', f: { '动作/表情': '直升机掠过墙头', '音效': '', '镜头': '', '台词': '' } });
  const out = Zoned.lines(z);
  assert.ok(!out.some(l => l.startsWith('环境音')));
  assert.deepEqual(out.slice(-4), ['小节三', '动作/表情：直升机掠过墙头', '退出状态：半空的外星人战士都被打飞。', '切点：旋翼声最响时切。']);
  assert.equal(Zoned.subName(0), '小节一');
  assert.equal(Zoned.subName(11), '小节12');
});

test('贴进来的整段：开头的「镜头N：」不要，认得出两栏以上才拆', () => {
  const z = Zoned.of(['镜头2：', ...SHOT], true);
  assert.ok(z);
  assert.equal(z.subs.length, 2);
  assert.equal(Zoned.of(['一句话的镜头'], true), null);
  assert.equal(Zoned.of(['机位/景别/角度：全景'], true), null, '只认得一栏：照常贴');
  assert.equal(Zoned.of(['前面一句没有栏名', ...SHOT], true), null, '第一栏前面有字：照常贴');
});

test('这一镜在文件里是哪几行', () => {
  assert.deepEqual(Zoned.shotLines('2', SHOT).slice(0, 2), ['镜头2：', SHOT[0]]);
  assert.deepEqual(Zoned.shotLines('3', ['全景，机群飞过墙头。', '尘土横飞。']), ['镜头3：全景，机群飞过墙头。', '尘土横飞。']);
  assert.deepEqual(Zoned.shotLines('4', []), ['镜头4：']);
});

test('指纹：同一镜一样，前后空格和空行不算', () => {
  assert.equal(Zoned.key(SHOT), Zoned.key(['', ...SHOT.map(l => ' ' + l + ' '), '']));
  assert.notEqual(Zoned.key(SHOT), Zoned.key([...SHOT.slice(0, -1), '切点：别处切。']));
  assert.match(Zoned.key(SHOT), /^[0-9a-f]{8}$/);
});

const EOL = '\r\n';
const doc = shots => ['【生成目标】', '扑墙', '', '【事件脚本】', ...shots, '声音包括风声，无背景音乐。', '', '【保持一致】', '同一道沙袋墙。', ''].join(EOL);
const ZONED_DOC = doc(['镜头1：', ...SHOT, '', '镜头2：', ...SHOT.slice(0, 5), '']);

test('pe 稿里的分区镜头：没改原样写回', () => {
  const d = parse(ZONED_DOC);
  assert.equal(d.fmt, 'pe');
  assert.equal(d.shots.length, 2);
  assert.deepEqual(d.shots[0].lines, SHOT);
  assert.equal(serialize(d), ZONED_DOC);
});

test('改了一镜：「镜头N：」照旧独占一行，后面的空行、别的镜头不动', () => {
  const d = parse(ZONED_DOC);
  d.shots[0].lines = [...SHOT.slice(0, -1), '切点：别处切。'];
  const out = serialize(d);
  assert.ok(out.includes(EOL + '镜头1：' + EOL + SHOT[0] + EOL), '第一栏没挤上镜头那一行');
  assert.ok(out.includes('切点：别处切。' + EOL + EOL + '镜头2：' + EOL));
  assert.equal(out.replace('切点：别处切。', SHOT[SHOT.length - 1]), ZONED_DOC);
});

test('一镜一行换成分区：镜头那一行单独一行，镜头之间空一行', () => {
  const merged = doc(['镜头1：全景，敌人扑上墙头。', '镜头2：直升机掠过。']);
  const d = parse(merged);
  d.shots[0].lines = [...SHOT];
  d.shots[1].lines = [...SHOT.slice(0, 5)];
  const out = serialize(d);
  assert.ok(out.includes('【事件脚本】' + EOL + '镜头1：' + EOL + SHOT[0]));
  assert.ok(out.includes(SHOT[SHOT.length - 1] + EOL + EOL + '镜头2：' + EOL));
  const back = parse(out);
  assert.deepEqual(back.shots.map(s => s.lines), [SHOT, SHOT.slice(0, 5)]);
  assert.deepEqual(back.basic, ['声音包括风声，无背景音乐。']);
});

test('分区换回一镜一行：正文接在镜头那一行后面', () => {
  const d = parse(ZONED_DOC);
  d.shots[0].lines = ['全景，敌人扑上墙头。'];
  d.shots[1].lines = ['直升机掠过。'];
  const back = parse(serialize(d));
  assert.deepEqual(back.shots.map(s => s.lines), [['全景，敌人扑上墙头。'], ['直升机掠过。']]);
  assert.ok(serialize(d).includes('镜头1：全景，敌人扑上墙头。'));
});

test('新加的分区镜头：镜头那一行单独一行，后面空一行', () => {
  const d = parse(doc(['镜头1：全景。']));
  d.shots.push({ no: '2', title: '', lines: [...SHOT.slice(0, 5)] });
  const out = serialize(d);
  assert.ok(out.includes('镜头1：全景。' + EOL + '镜头2：' + EOL + SHOT[0]));
  assert.deepEqual(parse(out).shots[1].lines, SHOT.slice(0, 5));
});

/* 白模那种稿（2026-11-27）：每一镜开头写几秒到几秒、参考哪张，接在「镜头N：」后面，下面再一栏一行 */
const TAGGED = ['0-2秒，首帧参考@图片2。', ...SHOT];
const TAG_DOC = doc(['镜头1：0-2秒，首帧参考@图片2。', ...SHOT, '', '镜头2：2-5秒。', ...SHOT.slice(0, 5), '']);

test('白模那种稿：头一行是秒数，照样认得出、读成栏（秒数单独一格）、写回来一字不差', () => {
  assert.equal(Zoned.isZoned(TAGGED), true);
  assert.equal(Zoned.isZoned(['0-2秒。', ...SHOT.slice(0, 5)]), true, '没有小节也认');
  const z = Zoned.of(TAGGED);
  assert.ok(z);
  assert.equal(z.lead, '0-2秒，首帧参考@图片2。');
  assert.equal(z.head['机位/景别/角度'], '第一视角，从沙袋墙后一名半跪的我军士兵的眼睛看出去。');
  assert.equal(z.subs.length, 2);
  assert.deepEqual(Zoned.lines(z), TAGGED);
  assert.equal(Zoned.of(SHOT).lead, '', '没写秒数的是空的');
  assert.deepEqual(Zoned.lines({ ...z, lead: '0-2秒，\n首帧参考@图片2。' }).slice(0, 2), TAGGED.slice(0, 2), '秒数只占一行');
});

test('白模那种稿：只认整行是秒数的；秒数后面还有字、只有秒数，照旧', () => {
  assert.equal(Zoned.isLead('2-5秒，开场参考@图片3。'), true);
  assert.equal(Zoned.isLead(' 0-2秒。 '), true);
  assert.equal(Zoned.isLead('0-2秒，近景，直升机悬停。'), false);
  assert.equal(Zoned.isLead('两秒'), false);
  assert.equal(Zoned.of(['0-2秒，近景，直升机悬停。', ...SHOT]), null, '秒数后面还有别的字：一个框');
  assert.equal(Zoned.of(['0-2秒。']), null, '只有秒数：不算分区');
  assert.equal(Zoned.isZoned(['0-2秒，近景，直升机悬停。']), false);
});

test('贴进来的「镜头1：0-2秒。」整镜：秒数留下，别的分到各栏', () => {
  const z = Zoned.of(['镜头1：0-2秒。', ...SHOT], true);
  assert.ok(z);
  assert.equal(z.lead, '0-2秒。');
  assert.equal(z.subs.length, 2);
  assert.equal(Zoned.of(['镜头1：', ...SHOT], true).lead, '');
});

test('这一镜在文件里是哪几行：开头写了秒数的，秒数接在「镜头N：」后面', () => {
  assert.deepEqual(Zoned.shotLines('1', TAGGED).slice(0, 2), ['镜头1：0-2秒，首帧参考@图片2。', SHOT[0]]);
  assert.deepEqual(Zoned.shotLines('2', SHOT).slice(0, 2), ['镜头2：', SHOT[0]]);
});

test('pe 稿里开头写了秒数的分区镜头：没改原样写回；改了一栏，秒数还在「镜头N：」那一行', () => {
  const d = parse(TAG_DOC);
  assert.deepEqual(d.shots[0].lines, TAGGED);
  assert.equal(serialize(d), TAG_DOC);
  d.shots[0].lines = [...TAGGED.slice(0, -1), '切点：别处切。'];
  const out = serialize(d);
  assert.ok(out.includes(EOL + '镜头1：0-2秒，首帧参考@图片2。' + EOL + SHOT[0] + EOL), '秒数被挤到了下一行');
  assert.equal(out.replace('切点：别处切。', SHOT[SHOT.length - 1]), TAG_DOC);
});

test('秒数改了、新加一镜、原来没写秒数的加上：秒数都接在「镜头N：」后面', () => {
  const d = parse(TAG_DOC);
  d.shots[1].lines = ['2-6秒。', ...SHOT.slice(0, 5)];
  d.shots.push({ no: '3', title: '', lines: ['6-8秒。', ...SHOT.slice(0, 5)] });
  const out = serialize(d);
  assert.ok(out.includes(EOL + '镜头2：2-6秒。' + EOL + SHOT[0]));
  assert.ok(out.includes(EOL + '镜头3：6-8秒。' + EOL + SHOT[0]));
  assert.deepEqual(parse(out).shots.map(s => Zoned.of(s.lines).lead), ['0-2秒，首帧参考@图片2。', '2-6秒。', '6-8秒。']);
  const z = parse(ZONED_DOC);
  z.shots[0].lines = ['0-2秒。', ...SHOT];
  assert.ok(serialize(z).includes(EOL + '镜头1：0-2秒。' + EOL + SHOT[0] + EOL));
});

/* 三栏（2026-11-30 他定）：机位/景别/角度、画面、音效；台词写进画面 */
const THREE = ['机位/景别/角度：机器跟@图片2 一个方向，侧脸中近景；听到吼声那一下短促往前推。',
  '画面：鲁黑虎双手攥着红旗看出了神。林昭在画外暴怒地吼：{鲁黑虎——！}鲁黑虎整个人一僵。',
  '音效：<怒吼在山谷里来回撞的回声>。'];

test('三栏：认得出、读成三栏、写回来一字不差', () => {
  assert.equal(Zoned.isZoned(THREE), true);
  const z = Zoned.of(THREE);
  assert.ok(z && z.flat);
  assert.deepEqual(z.cols, ['机位/景别/角度', '画面', '音效'], '写了画面的摆三栏');
  assert.equal(z.head['画面'], THREE[1].slice(3));
  assert.deepEqual(z.subs, []);
  assert.deepEqual(Zoned.lines(z), THREE);
});

test('三栏：机位、音效可以不写；一镜几刀，画面一刀一行', () => {
  const ls = ['画面：仰拍蓝天，绿袍老者翻着跟头扑下来，喝一声{呀}。', '硬切车旁全景：童翠山蹬地跃起。'];
  assert.equal(Zoned.isZoned(ls), true);
  const z = Zoned.of(ls);
  assert.ok(z && z.flat);
  assert.equal(z.head['画面'], '仰拍蓝天，绿袍老者翻着跟头扑下来，喝一声{呀}。\n硬切车旁全景：童翠山蹬地跃起。');
  assert.deepEqual(Zoned.lines(z), ls);
  assert.deepEqual(Zoned.lines({ ...z, head: { ...z.head, '音效': '' } }), ls, '空栏不写');
  assert.equal(Zoned.isZoned(['画面里，鲁黑虎一僵。']), false, '一镜一段的不算');
});

test('三栏：不是标准样子的给 null；有老分区的栏照老分区认', () => {
  assert.equal(Zoned.of([THREE[1], THREE[0], THREE[2]]), null, '栏的先后换了');
  assert.equal(Zoned.of([...THREE, '画面：又写一段']), null, '同一栏写了两回');
  assert.equal(Zoned.of(['说明一句', ...THREE]), null, '第一栏前面还有字');
  assert.equal(Zoned.of([THREE[0], '本镜调用：鲁黑虎。', THREE[1]]), null, '老栏里夹着画面：不是标准样子');
  assert.equal(Zoned.of(SHOT).flat, undefined, '老分区照旧');
  assert.equal(Zoned.of(SHOT.slice(0, 5)).flat, undefined, '只有开头几栏的老分区照旧');
});

test('三栏：贴进来的整段照样拆，秒数照旧单独一格', () => {
  const z = Zoned.of(['镜头1：0-2秒。', ...THREE], true);
  assert.ok(z && z.flat);
  assert.equal(z.lead, '0-2秒。');
  assert.deepEqual(Zoned.lines(z), ['0-2秒。', ...THREE]);
  assert.equal(Zoned.of(['画面：只一栏'], true), null, '只认得一栏：照常贴');
});

test('pe 稿里的三栏镜头：没改原样写回；改了一栏、新加一镜，「镜头N：」都独占一行', () => {
  const D3 = doc(['镜头1：', ...THREE, '', '镜头2：', THREE[1], '']);
  const d = parse(D3);
  assert.deepEqual(d.shots[0].lines, THREE);
  assert.equal(serialize(d), D3);
  d.shots[1].lines = [THREE[0], '画面：鲁黑虎一巴掌拍在脑门上，骂：{娘的！}'];
  d.shots.push({ no: '3', title: '', lines: [...THREE] });
  const out = serialize(d);
  assert.ok(out.includes(EOL + '镜头2：' + EOL + THREE[0] + EOL + '画面：鲁黑虎一巴掌拍在脑门上，骂：{娘的！}' + EOL));
  assert.ok(out.includes(EOL + '镜头3：' + EOL + THREE[0] + EOL));
  assert.deepEqual(parse(out).shots.map(s => !!(Zoned.of(s.lines) || {}).flat), [true, true, true]);
});

/* 五栏（2026-12-05 他定）：机位/景别/角度、构图、灯光、动作、音效；台词写进动作；灯光按需写（当晚从每镜都写改过来） */
const FIVE = ['机位/景别/角度：机器跟@图片2 一个方向，侧脸中近景；听到吼声那一下短促往前推。',
  '构图：前景是红旗一角，鲁黑虎在画面右三分之一，脸朝左看着红旗。',
  '灯光：太阳从画面左后方斜照，勾亮鲁黑虎的肩背和半边脸，脸的另一半落在阴影里。',
  '动作：鲁黑虎双手攥着红旗看出了神。林昭在画外暴怒地吼：{鲁黑虎——！}鲁黑虎整个人一僵。',
  '音效：<怒吼在山谷里来回撞的回声>。'];

test('五栏：认得出、读成五栏、写回来一字不差', () => {
  assert.deepEqual(Zoned.FIVE, ['机位/景别/角度', '构图', '灯光', '动作', '音效']);
  assert.equal(Zoned.isZoned(FIVE), true);
  const z = Zoned.of(FIVE);
  assert.ok(z && z.flat);
  assert.deepEqual(z.cols, Zoned.FIVE);
  assert.equal(z.head['灯光'], FIVE[2].slice(3));
  assert.deepEqual(z.subs, []);
  assert.deepEqual(Zoned.lines(z), FIVE);
});

test('五栏：机位、灯光、音效可以不写，头一栏是构图、灯光、动作都认；只写了机位、音效的摆五栏', () => {
  for (const ls of [FIVE.slice(1, 4), FIVE.slice(2, 4), [FIVE[3], '硬切车旁全景：童翠山蹬地跃起。'], [FIVE[0], FIVE[1], FIVE[3], FIVE[4]]]) {
    assert.equal(Zoned.isZoned(ls), true, ls[0]);
    const z = Zoned.of(ls);
    assert.ok(z && z.flat && z.cols.join() === Zoned.FIVE.join(), ls[0]);
    assert.deepEqual(Zoned.lines(z), ls);
  }
  assert.deepEqual(Zoned.of([FIVE[0], FIVE[4]]).cols, Zoned.FIVE, '新稿没写画面就是五栏');
  assert.equal(Zoned.isZoned(['动作里，鲁黑虎一僵。']), false, '一镜一段的不算');
  assert.equal(Zoned.isZoned(['音效：<回声>。']), false, '只有音效一栏的不算');
});

test('五栏：不是标准样子的给 null；三栏、五栏的栏都写了的一样不丢', () => {
  assert.equal(Zoned.of([FIVE[0], FIVE[3], FIVE[1]]), null, '栏的先后换了');
  assert.equal(Zoned.of([...FIVE.slice(0, 4), '灯光：又写一段']), null, '同一栏写了两回');
  assert.equal(Zoned.of([FIVE[0], '本镜调用：鲁黑虎。', FIVE[1]]), null, '老栏里夹着构图：不是标准样子');
  const mix = [FIVE[0], FIVE[1], THREE[1], FIVE[4]];
  const z = Zoned.of(mix);
  assert.ok(z && z.flat);
  assert.deepEqual(z.cols, ['机位/景别/角度', '构图', '画面', '音效'], '写了的栏都摆上');
  assert.deepEqual(Zoned.lines(z), mix);
});

test('五栏：贴进来的整段照样拆，秒数照旧单独一格', () => {
  const z = Zoned.of(['镜头1：0-2秒。', ...FIVE], true);
  assert.ok(z && z.flat);
  assert.equal(z.lead, '0-2秒。');
  assert.deepEqual(Zoned.lines(z), ['0-2秒。', ...FIVE]);
  assert.equal(Zoned.of(['动作：只一栏'], true), null, '只认得一栏：照常贴');
});

test('pe 稿里的五栏镜头：没改原样写回；改了一栏、新加一镜，「镜头N：」都独占一行', () => {
  const D5 = doc(['镜头1：', ...FIVE, '', '镜头2：', ...THREE, '']);
  const d = parse(D5);
  assert.deepEqual(d.shots[0].lines, FIVE);
  assert.equal(serialize(d), D5);
  d.shots[0].lines = [FIVE[0], '灯光：逆光，鲁黑虎只剩一圈亮边。', FIVE[3]];
  d.shots.push({ no: '3', title: '', lines: [...FIVE] });
  const out = serialize(d);
  assert.ok(out.includes(EOL + '镜头1：' + EOL + FIVE[0] + EOL + '灯光：逆光，鲁黑虎只剩一圈亮边。' + EOL));
  assert.ok(out.includes(EOL + '镜头3：' + EOL + FIVE[0] + EOL));
  assert.deepEqual(parse(out).shots.map(s => (Zoned.of(s.lines) || {}).cols.length), [5, 3, 5]);
});

test('白模那种稿改了一栏再存：白模的秒数校对照旧过', () => {
  const B = require('../公用/白模关键帧写法.js');
  const d = parse(TAG_DOC);
  d.shots[0].lines = [...TAGGED.slice(0, -1), '切点：别处切。'];
  assert.deepEqual(B.check(B.shots(serialize(d)), 0), []);
});

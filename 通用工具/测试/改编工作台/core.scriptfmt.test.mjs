// scriptfmt.js 的测试（示例内容都是自编的）
import test from "node:test";
import assert from "node:assert/strict";
import {
  parseLines, parseLine, countChars, estimateBeatSec, beatSec, episodeStats, speakersOf,
  parseEpisodeText, serializeEpisode, mergeParsedIntoScript, DEFAULT_SETTINGS, isValidName, parseSceneLine, parseNum,
} from "../../改编工作台/js/core/scriptfmt.js";

const one = (s) => parseLine(s);

// ---------- 行类型 ----------

test("画面行：△ 开头，后面可有可无空格", () => {
  assert.deepEqual(pick(one("△ 灯泡闪了两下。")), { type: "action", text: "灯泡闪了两下。" });
  assert.deepEqual(pick(one("△灯泡闪了两下。")), { type: "action", text: "灯泡闪了两下。" });
  assert.equal(one("   △   抬头。  ").text, "抬头。");
  assert.equal(one("△").text, "");
});

test("台词：中英文冒号、中英文括号、OS/VO", () => {
  let r = one("沈砚：你来晚了。");
  assert.equal(r.type, "dialog"); assert.equal(r.who, "沈砚"); assert.equal(r.text, "你来晚了。");
  r = one("沈砚: 你来晚了。");
  assert.equal(r.who, "沈砚"); assert.equal(r.text, "你来晚了。");
  r = one("沈砚（压低声音）：别出声。");
  assert.equal(r.how, "压低声音"); assert.equal(r.text, "别出声。");
  r = one("沈砚(冷笑): 随你。");
  assert.equal(r.how, "冷笑"); assert.equal(r.who, "沈砚");
  r = one("沈砚OS：他一定在撒谎。");
  assert.equal(r.voice, "OS"); assert.equal(r.who, "沈砚"); assert.equal(r.how, undefined);
  r = one("广播VO：列车即将进站。");
  assert.equal(r.voice, "VO"); assert.equal(r.who, "广播");
  r = one("沈砚（OS）：不能回头。");
  assert.equal(r.voice, "OS"); assert.equal(r.how, undefined);
  r = one("沈砚OS（发抖）：不能回头。");
  assert.equal(r.voice, "OS"); assert.equal(r.how, "发抖");
  r = one("沈砚（发抖）OS：不能回头。");
  assert.equal(r.voice, "OS"); assert.equal(r.how, "发抖");
  r = one("沈砚 （低声）：嗯。");
  assert.equal(r.who, "沈砚"); assert.equal(r.how, "低声");
  r = one("沈砚：");
  assert.equal(r.type, "dialog"); assert.equal(r.text, "");
  r = one("Mia：Hello.");
  assert.equal(r.who, "Mia");
  r = one("路人2：让一让。");
  assert.equal(r.who, "路人2");
});

test("旁白、字幕、音效、备注", () => {
  assert.deepEqual(pick(one("旁白：那年冬天很长。")), { type: "vo", text: "那年冬天很长。" });
  assert.deepEqual(pick(one("字幕：三天后")), { type: "subtitle", text: "三天后" });
  assert.deepEqual(pick(one("音效: 雷声")), { type: "sfx", text: "雷声" });
  assert.deepEqual(pick(one("// 这里回头再改")), { type: "note", text: "这里回头再改" });
  assert.deepEqual(pick(one("//")), { type: "note", text: "" });
  const r = one("旁白（老年沈砚）：后来我才知道。");
  assert.equal(r.type, "vo"); assert.equal(r.how, "老年沈砚");
});

test("冒号前不像名字 → 整行画面", () => {
  const cases = [
    "△ 门上贴着：今日休息",          // △ 开头
    "12:30 钟楼敲响",                // 时间
    "下午3：15，雨停了",             // 时间（全角冒号）
    "https://example.test/a",        // 网址
    "他转过身，说：走吧。",          // 冒号前有标点
    "一个穿灰大衣的男人慢慢走过来说：嗯", // 太长
    "两个 人：走",                   // 有空格
    "特写：杯沿上的口红印",          // 以「特写」结尾
    "远景镜头：海面",                // 以「镜头」结尾
    "转场画面：雪",                  // 以「画面」结尾
    "人物：沈砚",
    "时间：凌晨",
    "提示：注意",
    "123：数字",                     // 纯数字
    "：开头就是冒号",
    "她把纸条翻过来",                 // 没冒号
    "《晚报》：头版",                // 书名号
  ];
  for (const c of cases) assert.equal(one(c).type, "action", c);
  assert.equal(one("12:30 钟楼敲响").text, "12:30 钟楼敲响");
});

test("名字合法性", () => {
  assert.ok(isValidName("沈砚"));
  assert.ok(isValidName("一二三四五六七八九十一二"));            // 12 个字
  assert.ok(!isValidName("一二三四五六七八九十一二三"));        // 13 个字
  assert.ok(!isValidName(""));
  assert.ok(!isValidName("字幕"));
  assert.ok(!isValidName("音效"));
  assert.ok(!isValidName("旁白"));
  assert.ok(!isValidName("场景"));
  assert.ok(!isValidName("A B"));
  assert.ok(!isValidName("沈·砚"));
  assert.ok(isValidName("𠀾𠀾")); // 扩展区汉字按一个字算
});

test("parseLines 跳过空行、认 \\r\\n", () => {
  const ls = parseLines("△ 甲\r\n\r\n乙丙：你好\r\n   \n字幕：完");
  assert.deepEqual(ls.map((l) => l.type), ["action", "dialog", "subtitle"]);
  assert.deepEqual(parseLines(""), []);
  assert.deepEqual(parseLines(null), []);
});

// ---------- 字数和时长 ----------

test("countChars：去空白和中英文标点，按码点数", () => {
  assert.equal(countChars("你好，世界！"), 4);
  assert.equal(countChars("Hi, there."), 7);
  assert.equal(countChars("  a\tb\nc　d "), 4);
  assert.equal(countChars("「……」——《》"), 0);
  assert.equal(countChars("𠀾𠀾"), 2);
  assert.equal(countChars(""), 0);
  assert.equal(countChars(undefined), 0);
});

test("estimateBeatSec 按规则算", () => {
  const s = DEFAULT_SETTINGS;
  // 台词 12 字 ÷4 = 3；画面 10 字 → 2；字幕 2；音效 0；备注 0 → 7
  const t = "△ 一二三四五六七八九十\n沈砚：一二三四五六七八九十一二\n字幕：三天后\n音效：雷\n// 备注不算";
  assert.equal(estimateBeatSec(t, s), 7);
  // 画面 25 字 → ceil(25/12)=3 → 6 秒（规格 14 节校准后 actionChars 12）；最少 3 秒
  assert.equal(estimateBeatSec("△ " + "字".repeat(25), s), 6);
  assert.equal(estimateBeatSec("△ 短", s), 3);
  assert.equal(estimateBeatSec("", s), 0);
  assert.equal(estimateBeatSec("// 只有备注", s), 0);
  // 四舍五入：台词 54 字 → 13.5 → 14
  assert.equal(estimateBeatSec("沈砚：" + "字".repeat(54), s), 14);
  // 旁白同台词
  assert.equal(estimateBeatSec("旁白：" + "字".repeat(40), s), 10);
});

test("settings 缺项用默认值补", () => {
  assert.equal(estimateBeatSec("沈砚：" + "字".repeat(40)), 10);
  assert.equal(estimateBeatSec("沈砚：" + "字".repeat(40), { speechRate: 5 }), 8);
  assert.equal(estimateBeatSec("沈砚：" + "字".repeat(40), { speechRate: 0 }), 10);
  assert.equal(estimateBeatSec("沈砚：" + "字".repeat(40), { speechRate: null, actionSec: "x" }), 10);
  assert.equal(estimateBeatSec("字幕：一\n字幕：二", { subtitleSec: 3 }), 6);
});

test("beatSec：人定的优先", () => {
  assert.equal(beatSec({ text: "△ 短", sec: 9 }), 9);
  assert.equal(beatSec({ text: "△ 短", sec: null }), 3);
  assert.equal(beatSec({ text: "△ 短" }), 3);
  assert.equal(beatSec({ text: "△ 短", sec: 0 }), 0);
});

test("episodeStats 和 speakersOf", () => {
  const sc = {
    scenes: [
      { beats: [
        { text: "△ 一二三\n沈砚：你好\n// 备注", fidelity: "orig" },
        { text: "阿禾：嗯\n沈砚：走", fidelity: "new", sec: 8 },
      ] },
      { beats: [{ text: "阿禾（笑）：好\n老周OS：可疑", fidelity: "new" }] },
      { beats: [] },
    ],
  };
  const st = episodeStats(sc);
  assert.equal(st.scenes, 3);
  assert.equal(st.beats, 3);
  assert.equal(st.newBeats, 2);
  assert.equal(st.sec, 3 + 8 + 3);
  assert.equal(st.chars, 3 + 2 + 1 + 1 + 1 + 2);
  assert.equal(st.dialogChars, 2 + 1 + 1 + 1 + 2);
  assert.deepEqual(speakersOf(sc), ["沈砚", "阿禾", "老周"]);
  assert.deepEqual(speakersOf({}), []);
  assert.deepEqual(episodeStats(null), { scenes: 0, beats: 0, sec: 0, chars: 0, dialogChars: 0, newBeats: 0 });
});

// ---------- 整集文本：解析 ----------

const SAMPLE = `第3集｜潮水退去之前
接：阿禾在码头捡到一只湿透的信封。
讲：她拆开信，发现落款是十年后的自己。
钩：信封里还夹着一张她没见过的照片。

场1｜内｜旧仓库｜夜｜现在
【1】〔第7章〕
△ 阿禾把信封摊在木箱上，用手电照着。
字幕：十年后寄出
【2】〔新编〕〔约12秒〕
阿禾（自言自语）：这不可能……

场2|外|码头|晨
【5】〔约9秒〕〔第8章〕
音效：汽笛
老周：你一夜没睡？
（第3集完）
`;

test("parseEpisodeText：标准写法", () => {
  const p = parseEpisodeText(SAMPLE);
  assert.equal(p.title, "潮水退去之前");
  assert.equal(p.no, 3);
  assert.equal(p.pickup, "阿禾在码头捡到一只湿透的信封。");
  assert.equal(p.core, "她拆开信，发现落款是十年后的自己。");
  assert.equal(p.hook, "信封里还夹着一张她没见过的照片。");
  assert.equal(p.scenes.length, 2);
  assert.deepEqual(sceneHead(p.scenes[0]), { io: "内", place: "旧仓库", time: "夜", tag: "现在" });
  assert.deepEqual(sceneHead(p.scenes[1]), { io: "外", place: "码头", time: "晨", tag: "" });
  const [b1, b2] = p.scenes[0].beats;
  assert.equal(b1.src, "c0007"); assert.equal(b1.fidelity, "orig"); assert.equal(b1.sec, null);
  assert.equal(b1.text, "△ 阿禾把信封摊在木箱上，用手电照着。\n字幕：十年后寄出");
  assert.equal(b2.fidelity, "new"); assert.equal(b2.sec, 12); assert.equal(b2.src, null);
  assert.equal(b2.text, "阿禾（自言自语）：这不可能……");
  const b3 = p.scenes[1].beats[0];
  assert.equal(b3.sec, 9); assert.equal(b3.src, "c0008");
  assert.equal(b3.text, "音效：汽笛\n老周：你一夜没睡？");
  assert.deepEqual(p.problems, []);
});

test("条头标记：顺序不限、可缺、全半角括号和空格都行", () => {
  const p = parseEpisodeText([
    "场1｜内｜屋｜夜",
    "【1】 〔约 8 秒〕 〔第 3 章〕",
    "△ 甲",
    "[2][新编][约10秒]",
    "△ 乙",
    "［３］［第１２章］",
    "△ 丙",
    "【 4 】（新编）（约6秒）",
    "△ 丁",
    "【五】〔第十二章〕",
    "△ 戊",
  ].join("\n"));
  const bs = p.scenes[0].beats;
  assert.equal(bs.length, 5);
  assert.deepEqual(bs.map((b) => [b.sec, b.src, b.fidelity]), [
    [8, "c0003", "orig"], [10, null, "new"], [null, "c0012", "orig"], [6, null, "new"], [null, "c0012", "orig"],
  ]);
  assert.deepEqual(p.problems, []);
});

test("条号不连续照样按出现顺序；条头后面直接跟内容", () => {
  const p = parseEpisodeText("【9】△ 甲\n【2】\n△ 乙\n【40】〔新编〕 阿禾：丙");
  const bs = p.scenes[0].beats;
  assert.deepEqual(bs.map((b) => b.text), ["△ 甲", "△ 乙", "阿禾：丙"]);
  assert.equal(bs[2].fidelity, "new");
});

test("noToChapterId：函数、对象、Map；找不到记问题", () => {
  const f = parseEpisodeText("【1】〔第2章〕\n△ 甲", { noToChapterId: (k) => (k === 2 ? "c0009" : null) });
  assert.equal(f.scenes[0].beats[0].src, "c0009");
  const o = parseEpisodeText("【1】〔第2章〕\n△ 甲", { noToChapterId: { 2: "c0010" } });
  assert.equal(o.scenes[0].beats[0].src, "c0010");
  const m = parseEpisodeText("【1】〔第2章〕\n△ 甲", { noToChapterId: new Map([[2, "c0011"]]) });
  assert.equal(m.scenes[0].beats[0].src, "c0011");
  const miss = parseEpisodeText("【1】〔第99章〕\n△ 甲", { noToChapterId: {} });
  assert.equal(miss.scenes[0].beats[0].src, null);
  assert.equal(miss.problems.length, 1);
  assert.equal(miss.problems[0].line, 1);
});

test("看不懂的标记丢掉（17.4 第 4 条）、结构性行当画面：都记问题", () => {
  const p = parseEpisodeText("场1｜内｜屋｜夜\n【1】〔回忆〕\n△ 甲\n【插入】\n第5集｜乱入\n【2】\n△ 乙");
  const bs = p.scenes[0].beats;
  assert.equal(bs.length, 2);
  assert.equal(bs[0].text, "△ 甲\n【插入】\n第5集｜乱入");
  assert.equal(p.problems.length, 3);
  assert.deepEqual(p.problems.map((x) => x.line), [2, 4, 5]);
  assert.ok(p.problems.every((x) => typeof x.msg === "string" && x.msg));
});

test("条号前面的内容：单独成一条并记问题", () => {
  const p = parseEpisodeText("场1｜内｜屋｜夜\n△ 开场先黑\n【1】\n△ 甲");
  assert.deepEqual(p.scenes[0].beats.map((b) => b.text), ["△ 开场先黑", "△ 甲"]);
  assert.equal(p.problems.length, 1);
});

test("第一个场景行前面有内容：放进一个空场并记问题", () => {
  const p = parseEpisodeText("【1】\n△ 甲\n场1｜外｜街｜日\n【2】\n△ 乙");
  assert.equal(p.scenes.length, 2);
  assert.equal(p.scenes[0].place, "");
  assert.equal(p.scenes[1].place, "街");
  assert.equal(p.problems.length, 1);
});

test("没有场景行、没有条号：一个空场，空行隔开的段落各算一条", () => {
  const p = parseEpisodeText("△ 甲\n阿禾：一\n\n\n△ 乙\n\n// 只有备注\n");
  assert.equal(p.scenes.length, 1);
  assert.deepEqual(sceneHead(p.scenes[0]), { io: "", place: "", time: "", tag: "" });
  assert.deepEqual(p.scenes[0].beats.map((b) => b.text), ["△ 甲\n阿禾：一", "△ 乙", "// 只有备注"]);
  assert.ok(p.scenes[0].beats.every((b) => b.sec === null && b.src === null && b.fidelity === null));
});

test("有场景行、没有条号：按段落分条，跟着各自的场", () => {
  const p = parseEpisodeText("场1｜内｜屋｜夜\n△ 甲\n\n△ 乙\n场2｜外｜街｜日\n△ 丙");
  assert.deepEqual(p.scenes.map((s) => s.beats.map((b) => b.text)), [["△ 甲", "△ 乙"], ["△ 丙"]]);
});

test("空文本、只有空白、只有集头", () => {
  assert.deepEqual(parseEpisodeText(""), { scenes: [], problems: [] });
  assert.deepEqual(parseEpisodeText("  \n\n "), { scenes: [], problems: [] });
  const h = parseEpisodeText("第1集\n接：\n讲：一件事\n钩：");
  assert.equal(h.title, ""); assert.equal(h.pickup, ""); assert.equal(h.core, "一件事"); assert.equal(h.hook, "");
  assert.deepEqual(h.scenes, []);
});

test("场景行：各种写法", () => {
  assert.deepEqual(head(parseSceneLine("场1｜内｜修理铺｜夜｜现在")), { io: "内", place: "修理铺", time: "夜", tag: "现在" });
  assert.deepEqual(head(parseSceneLine("场2 | 外景 | 灯塔 | 晨")), { io: "外", place: "灯塔", time: "晨", tag: "" });
  assert.deepEqual(head(parseSceneLine("场3｜｜船舱｜")), { io: "", place: "船舱", time: "", tag: "" });
  assert.deepEqual(head(parseSceneLine("场4｜内/外｜车里｜雨夜｜回忆｜三年前")), { io: "内外", place: "车里", time: "雨夜", tag: "回忆｜三年前" });
  assert.deepEqual(head(parseSceneLine("场5｜天台｜夜")), { io: "", place: "天台", time: "夜", tag: "" });
  assert.deepEqual(head(parseSceneLine("场6")), { io: "", place: "", time: "", tag: "" });
  assert.deepEqual(head(parseSceneLine("2-1 夜 内 修理铺")), { io: "内", place: "修理铺", time: "夜", tag: "" });
  assert.deepEqual(head(parseSceneLine("3－2 外 旧码头 清晨")), { io: "外", place: "旧码头", time: "清晨", tag: "" });
  assert.equal(parseSceneLine("场面一度失控"), null);
  assert.equal(parseSceneLine("3-5 个人围上来，谁也不说话"), null);
  assert.equal(parseSceneLine("△ 场1｜内"), null);
});

test("通行场景写法能在整集里用", () => {
  const p = parseEpisodeText("1-1 夜 内 修理铺\n【1】\n△ 甲\n1-2 日 外 街口\n【2】\n△ 乙");
  assert.deepEqual(p.scenes.map(sceneHead), [
    { io: "内", place: "修理铺", time: "夜", tag: "" },
    { io: "外", place: "街口", time: "日", tag: "" },
  ]);
});

test("parseNum", () => {
  assert.equal(parseNum("12"), 12);
  assert.equal(parseNum("１２"), 12);
  assert.equal(parseNum("十二"), 12);
  assert.equal(parseNum("二十"), 20);
  assert.equal(parseNum("一百零五"), 105);
  assert.equal(parseNum("x"), null);
});

// ---------- 序列化 ----------

test("serializeEpisode：默认写法", () => {
  const s = {
    episodeId: "e004", title: "灯塔", pickup: "接", core: "讲", hook: "钩",
    scenes: [{ io: "外", place: "灯塔", time: "晨", tag: "", beats: [
      { text: "△ 甲", src: "c0003", fidelity: "orig", sec: null },
      { text: "△ 乙\n// 备注", src: null, fidelity: "new", sec: 11 },
    ] }],
  };
  assert.equal(serializeEpisode(s), "第4集｜灯塔\n接：接\n讲：讲\n钩：钩\n\n场1｜外｜灯塔｜晨\n【1】〔第3章〕\n△ 甲\n【2】〔新编〕〔约11秒〕\n△ 乙\n// 备注\n\n（第4集完）\n");
  const noHead = serializeEpisode(s, { withHeader: false, withSrc: false, withSec: "none", withNotes: false });
  assert.equal(noHead, "场1｜外｜灯塔｜晨\n【1】\n△ 甲\n【2】\n△ 乙\n");
  const all = serializeEpisode(s, { withHeader: false, withSec: true, chapterIdToNo: { c0003: 2 } });
  assert.match(all, /【1】〔第2章〕〔约3秒〕/);
  assert.match(all, /【2】〔新编〕〔约11秒〕/);
  assert.match(serializeEpisode(s, { no: 7 }), /^第7集｜灯塔/);
  assert.match(serializeEpisode({ scenes: [] }), /^第\?集\n/);
});

// ---------- 往返（性质测试） ----------

function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}
const NAMES = ["沈砚", "阿禾", "老周", "Mia", "小满", "路人2", "一二三四五六七八九十一二"];
const WORDS = ["雨还没停", "他把钥匙放下", "谁在外面", "灯灭了……", "你说什么？", "走！", "（停顿）好吧", "12:30 再见", "https://x.test", "门开了：没人"];
function genLine(r) {
  const w = WORDS[Math.floor(r() * WORDS.length)];
  const n = NAMES[Math.floor(r() * NAMES.length)];
  switch (Math.floor(r() * 9)) {
    case 0: return `△ ${w}`;
    case 1: return `${n}：${w}`;
    case 2: return `${n}（低声）：${w}`;
    case 3: return `${n}OS：${w}`;
    case 4: return `旁白：${w}`;
    case 5: return `字幕：${w}`;
    case 6: return `音效：${w}`;
    case 7: return `// ${w}`;
    default: return w;
  }
}
function genScript(seed) {
  const r = rng(seed * 7919 + 13);
  const ios = ["内", "外", "内外", ""];
  const places = ["修理铺", "灯塔", "", "旧码头 东侧", "车里"];
  const times = ["夜", "晨", "", "黄昏"];
  const tags = ["", "", "现在", "回忆", "三年前"];
  const sceneCount = Math.floor(r() * 4); // 0–3 场
  const scenes = [];
  for (let i = 0; i < sceneCount; i++) {
    const beats = [];
    const bc = Math.floor(r() * 5); // 0–4 条（包括空场）
    for (let j = 0; j < bc; j++) {
      const lc = Math.floor(r() * 4); // 0–3 行（包括空条）
      const lines = [];
      for (let k = 0; k < lc; k++) lines.push(genLine(r));
      if (lc >= 2 && r() < 0.2) lines.splice(1, 0, ""); // 条中间的空行
      const kind = Math.floor(r() * 4);
      beats.push({
        text: lines.join("\n"),
        sec: r() < 0.3 ? 5 + Math.floor(r() * 10) : null,
        src: kind === 0 || kind === 3 ? `c${String(1 + Math.floor(r() * 40)).padStart(4, "0")}` : null,
        fidelity: kind === 0 ? "orig" : kind === 1 ? "new" : kind === 3 ? "new" : null,
      });
    }
    scenes.push({ io: ios[Math.floor(r() * 4)], place: places[Math.floor(r() * 5)], time: times[Math.floor(r() * 4)], tag: tags[Math.floor(r() * 5)], beats });
  }
  const s = { episodeId: `e${String(seed).padStart(3, "0")}`, scenes };
  if (r() < 0.8) Object.assign(s, { title: r() < 0.2 ? "" : `第${seed}个故事`, pickup: "接上回", core: r() < 0.3 ? "" : "讲一件事", hook: "门外有人？" });
  return s;
}
function shape(s) {
  return {
    title: s.title ?? "", pickup: s.pickup ?? "", core: s.core ?? "", hook: s.hook ?? "",
    scenes: (s.scenes ?? []).map((sc) => ({
      ...sceneHead(sc),
      beats: (sc.beats ?? []).map((b) => ({ text: b.text, sec: b.sec ?? null, src: b.src ?? null, fidelity: b.fidelity ?? null })),
    })),
  };
}

test("往返不丢：30 份不同形状的剧本", () => {
  // 章号和章 id 不是一一照搬（模拟隐藏了章）
  const idToNo = (id) => parseInt(id.slice(1), 10) + 100;
  const noToId = (no) => `c${String(no - 100).padStart(4, "0")}`;
  for (let seed = 1; seed <= 30; seed++) {
    const s = genScript(seed);
    for (const opts of [{}, { chapterIdToNo: idToNo }]) {
      const text = serializeEpisode(s, opts);
      const back = parseEpisodeText(text, opts.chapterIdToNo ? { noToChapterId: noToId } : {});
      assert.deepEqual(shape(back), shape(s.title === undefined ? { ...s, title: "", pickup: "", core: "", hook: "" } : s), `seed ${seed}\n${text}`);
      assert.deepEqual(back.problems, [], `seed ${seed}`);
      // 再来一圈还一样
      assert.equal(serializeEpisode({ ...back, episodeId: s.episodeId }, opts), text);
    }
  }
});

// ---------- 合并 ----------

function ids(prefix = "x") {
  let n = 0;
  return (p) => `${p}_${prefix}${++n}`;
}

const OLD = {
  episodeId: "e001", rev: 3, status: "edited", title: "旧标题", pickup: "旧接", core: "旧讲", hook: "旧钩",
  scenes: [
    { id: "s_a", io: "内", place: "屋", time: "夜", tag: "", beats: [
      { id: "b_1", text: "△ 甲", sec: null, src: "c0001", fidelity: "orig", origin: "ai", locked: false },
      { id: "b_2", text: "△ 乙", sec: 9, src: "c0001", fidelity: "orig", origin: "ai", locked: true },
      { id: "b_3", text: "△ 丙", sec: null, src: null, fidelity: "new", origin: "ai", locked: false },
    ] },
    { id: "s_b", io: "外", place: "街", time: "日", tag: "", beats: [
      { id: "b_4", text: "阿禾：丁", sec: null, src: "c0002", fidelity: "orig", origin: "user", locked: false },
    ] },
  ],
  suggestions: [
    { id: "g_1", kind: "edit", beatId: "b_3", state: "open" },
    { id: "g_2", kind: "edit", beatId: "b_4", state: "open" },
  ],
  notes: [
    { id: "n_1", beatId: "b_1", state: "open" },
    { id: "n_2", beatId: "b_3", state: "open" },
    { id: "n_3", beatId: null, state: "open" },
  ],
};

test("合并：原样切回去什么都不变", () => {
  const parsed = parseEpisodeText(serializeEpisode(OLD));
  const m = mergeParsedIntoScript(OLD, parsed, { newId: ids() });
  assert.deepEqual(m, OLD);
});

test("合并：没变的条保留 id/src/fidelity/origin/locked/sec，新条给新 id", () => {
  const text = [
    "第1集｜新标题", "接：旧接", "讲：旧讲", "钩：新钩",
    "场1｜内｜屋｜夜",
    "【1】", "△ 新开头",
    "【2】", "△ 甲",
    "【3】", "△ 乙",
    "场2｜外｜街｜日",
    "【4】", "阿禾：丁",
    "场3｜内｜车里｜夜",
    "【5】", "△ 全新",
  ].join("\n");
  const m = mergeParsedIntoScript(OLD, parseEpisodeText(text, { noToChapterId: {} }), { newId: ids() });
  assert.equal(m.title, "新标题");
  assert.equal(m.hook, "新钩");
  assert.equal(m.rev, 3);
  assert.equal(m.status, "edited");
  const bs = m.scenes.flatMap((s) => s.beats);
  assert.deepEqual(bs.map((b) => b.id), ["b_x1", "b_1", "b_2", "b_4", "b_x3"]);
  assert.deepEqual(bs[0], { id: "b_x1", text: "△ 新开头", sec: null, src: null, fidelity: null, origin: "user", locked: false });
  assert.deepEqual(bs[1], OLD.scenes[0].beats[0]);
  assert.deepEqual(bs[2], OLD.scenes[0].beats[1]); // 锁定、人定时长都在
  assert.deepEqual(m.scenes.map((s) => s.id), ["s_a", "s_b", "s_x2"]);
  // 丙被删 → 指向它的建议和批注丢掉
  assert.deepEqual(m.suggestions.map((g) => g.id), ["g_2"]);
  assert.deepEqual(m.notes.map((n) => n.id), ["n_1", "n_3"]);
  // 旧剧本没被改
  assert.equal(OLD.scenes[0].beats.length, 3);
});

test("合并：改了字的条（两边条数对得上）沿用 id 和锁定，origin 记 user", () => {
  const s = serializeEpisode(OLD).replace("△ 乙", "△ 乙改过了");
  const m = mergeParsedIntoScript(OLD, parseEpisodeText(s), { newId: ids() });
  const b = m.scenes[0].beats[1];
  assert.equal(b.id, "b_2");
  assert.equal(b.text, "△ 乙改过了");
  assert.equal(b.locked, true);
  assert.equal(b.sec, 9);
  assert.equal(b.origin, "user");
  assert.equal(m.scenes[0].beats[0].origin, "ai");
});

test("合并：调换顺序时用最长公共子序列对上", () => {
  const old = { scenes: [{ id: "s1", io: "", place: "", time: "", tag: "", beats: ["A", "B", "C", "D"].map((t, i) => ({ id: `b${i}`, text: t, sec: null, src: null, fidelity: null, origin: "ai", locked: i === 3 })) }] };
  const parsed = parseEpisodeText("【1】\nD\n【2】\nA\n【3】\nB\n【4】\nC");
  const m = mergeParsedIntoScript(old, parsed, { newId: ids() });
  // D 按顺序对不上，但字一模一样 → 还是原来那一条（挪了位置），编号和锁都跟着
  assert.deepEqual(m.scenes[0].beats.map((b) => [b.id, b.text]), [["b3", "D"], ["b0", "A"], ["b1", "B"], ["b2", "C"]]);
  assert.equal(m.scenes[0].beats[0].locked, true);
  assert.equal(m.scenes[0].beats[0].origin, "ai");
});

test("合并：挪了位置的条先按字认回来，剩下的才按位置对（不会把挪过来的条当成旁边那条改了字）", () => {
  const mk = (list) => ({ scenes: [{ id: "s1", io: "", place: "", time: "", tag: "", beats: list.map((t, i) => ({ id: `b${i}`, text: t, sec: null, src: null, fidelity: null, origin: "ai", locked: false })) }] });
  const run = (old, texts) => mergeParsedIntoScript(old, parseEpisodeText(texts.map((t, i) => `【${i + 1}】\n${t}`).join("\n")), { newId: ids() }).scenes[0].beats.map((b) => [b.id, b.text, b.origin]);
  // 不挨着的两条对调：各是各的，谁也没被改
  assert.deepEqual(run(mk(["A", "B", "C", "D", "E"]), ["A", "E", "C", "D", "B"]),
    [["b0", "A", "ai"], ["b4", "E", "ai"], ["b2", "C", "ai"], ["b3", "D", "ai"], ["b1", "B", "ai"]]);
  // 一条挪到最前、一条挪到最后
  assert.deepEqual(run(mk(["A", "B", "C", "D", "E"]), ["E", "A", "B", "D", "C"]).map((x) => x[0]), ["b4", "b0", "b1", "b3", "b2"]);
  // 挪了一条，另一条真改了字：挪的认回来，改的那条按位置对上、记成人改的
  assert.deepEqual(run(mk(["A", "B", "C", "D"]), ["D", "A", "B改", "C"]),
    [["b3", "D", "ai"], ["b0", "A", "ai"], ["b1", "B改", "user"], ["b2", "C", "ai"]]);
  // 一样的字有好几条：多出来的那条才是新的
  assert.deepEqual(run(mk(["X", "Y", "X"]), ["Y", "X", "X", "X"]).map((x) => x[0]).sort(), ["b0", "b1", "b2", "b_x1"]);
});

test("合并：重复的条文字", () => {
  const old = { scenes: [{ id: "s1", beats: [{ id: "b1", text: "△ 同" }, { id: "b2", text: "△ 同" }] }] };
  const m = mergeParsedIntoScript(old, parseEpisodeText("【1】\n△ 同\n【2】\n△ 新\n【3】\n△ 同"), { newId: ids() });
  assert.deepEqual(m.scenes[0].beats.map((b) => b.id), ["b1", "b_x1", "b2"]);
});

test("合并：文本里明写的时长和出处覆盖旧值", () => {
  const s = serializeEpisode(OLD).replace("【2】〔第1章〕〔约9秒〕", "【2】〔第3章〕〔约14秒〕");
  const m = mergeParsedIntoScript(OLD, parseEpisodeText(s), { newId: ids() });
  const b = m.scenes[0].beats[1];
  assert.equal(b.id, "b_2"); assert.equal(b.sec, 14); assert.equal(b.src, "c0003");
});

test("合并：全删光、旧剧本为空", () => {
  const m = mergeParsedIntoScript(OLD, parseEpisodeText(""), { newId: ids() });
  assert.deepEqual(m.scenes, []);
  assert.deepEqual(m.suggestions, []);
  assert.deepEqual(m.notes.map((n) => n.id), ["n_3"]);
  assert.equal(m.title, "旧标题"); // 文本里没有集头 → 保留原来的
  const fresh = mergeParsedIntoScript(null, parseEpisodeText("△ 甲"), { newId: ids() });
  assert.equal(fresh.scenes.length, 1);
  assert.equal(fresh.scenes[0].beats[0].origin, "user");
  const dflt = mergeParsedIntoScript(null, parseEpisodeText("△ 甲"));
  assert.match(dflt.scenes[0].beats[0].id, /^b_[a-z0-9]{8}$/);
  assert.match(dflt.scenes[0].id, /^s_[a-z0-9]{8}$/);
});

test("合并：超长台词、只有备注的条也能对上", () => {
  const long = "阿禾：" + "很长的话".repeat(200);
  const old = { scenes: [{ id: "s1", io: "", place: "", time: "", tag: "", beats: [
    { id: "b1", text: long, origin: "ai" }, { id: "b2", text: "// 只有备注", origin: "ai" },
  ] }] };
  const m = mergeParsedIntoScript(old, parseEpisodeText(serializeEpisode(old)), { newId: ids() });
  assert.deepEqual(m.scenes[0].beats.map((b) => b.id), ["b1", "b2"]);
  assert.equal(estimateBeatSec(long), 200);
});

// ---------- 帮手 ----------
function pick(r) {
  const { raw, ...rest } = r;
  return rest;
}
function sceneHead(s) {
  return { io: s.io ?? "", place: s.place ?? "", time: s.time ?? "", tag: s.tag ?? "" };
}
function head(s) {
  return s && sceneHead(s);
}

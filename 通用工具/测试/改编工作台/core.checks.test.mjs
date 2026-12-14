// checks.js 的测试：表里每一项的正反例（示例内容自编）
import test from "node:test";
import assert from "node:assert/strict";
import { runChecks, fmtDuration } from "../../改编工作台/js/core/checks.js";

// 有几条要人看的（warn / bad）：软件里没这个函数（检查栏自己数），测试就地数
const countIssues = (results) => (results ?? []).filter((r) => r && (r.level === "warn" || r.level === "bad")).length;

let seq = 0;
function beat(text, extra = {}) {
  return { id: `b_${++seq}`, text, sec: null, src: "c0001", fidelity: "orig", origin: "ai", locked: false, ...extra };
}
function script(scenes, extra = {}) {
  return { episodeId: "e002", scenes, ...extra };
}
function scene(beats, extra = {}) {
  return { id: `s_${++seq}`, io: "内", place: "修理铺", time: "夜", tag: "", beats, ...extra };
}
const BIBLE = { characters: [{ name: "林见夏", aliases: ["小夏"] }, { name: "周屿", aliases: [] }] };
// 一份大体正常的稿子：12 条 × 10 秒 = 120 秒
function goodScript() {
  const beats = [];
  for (let i = 0; i < 11; i++) beats.push(beat("林见夏：" + "字".repeat(40)));
  beats.push(beat("周屿：那封信是你写的？", { sec: 10 }));
  return script([scene(beats)]);
}
const EP2 = { id: "e002", no: 2, targetSec: 120, link: { state: "ok", note: "" }, planHash: "h1" };
const of = (res, id) => res.filter((r) => r.id === id);

test("正常稿子：只有「查过了」的 ok", () => {
  const res = runChecks({ script: goodScript(), episode: EP2, bible: BIBLE, settings: {} });
  assert.equal(countIssues(res), 0, JSON.stringify(res.filter((r) => r.level !== "ok")));
  for (const id of ["pickup", "hook", "length", "names"]) assert.equal(of(res, id)[0]?.level, "ok", id);
  assert.equal(of(res, "pickup")[0].title, "接上了上一集的钩子");
  assert.equal(of(res, "hook")[0].title, "结尾留了钩子");
  assert.equal(of(res, "names")[0].title, "人物名都在档案里");
  for (const r of res) assert.ok(!/[!！]/.test(r.title + (r.sub ?? "")), "不用感叹号");
});

test("pickup：第 1 集不查；warn、unknown、没有 link", () => {
  const s = goodScript();
  assert.equal(of(runChecks({ script: s, episode: { ...EP2, no: 1, link: { state: "warn" } } }), "pickup").length, 0);
  let r = of(runChecks({ script: s, episode: { ...EP2, link: { state: "warn", note: "上集停在电话，这集从早饭开始" } } }), "pickup")[0];
  assert.equal(r.level, "warn"); assert.equal(r.title, "没接住上一集的钩子"); assert.equal(r.sub, "上集停在电话，这集从早饭开始");
  r = of(runChecks({ script: s, episode: { ...EP2, link: { state: "unknown" } } }), "pickup")[0];
  assert.equal(r.level, "warn"); assert.equal(r.title, "钩子接没接上，还没检查");
  r = of(runChecks({ script: s, episode: { ...EP2, link: undefined } }), "pickup")[0];
  assert.equal(r.level, "warn");
  assert.equal(of(runChecks({ script: s }), "pickup").length, 0); // 没有大纲信息就不查
});

test("hook：最后一行以问号、感叹号、省略号、破折号收尾 → ok；平叙（台词、字幕也一样）→ warn（规格 18.5 第 4 条）", () => {
  const ends = ["△ 门外有人？", "△ 灯灭了!", "△ 她停住了……", "△ 话还没说完——", "周屿：你知道？", "字幕：三年后——", "△ 他问：「是你吗？」", "音效：咚、咚——"];
  for (const e of ends) {
    const s = script([scene([beat("△ 开头"), beat(e + "\n// 备注不算最后一行")])]);
    const r = of(runChecks({ script: s }), "hook")[0];
    assert.equal(r.level, "ok", e);
    assert.equal(r.beatId, s.scenes[0].beats[1].id);
  }
  const s = script([scene([beat("△ 开头"), beat("△ 两人一起吃了早饭。")])]);
  const r = of(runChecks({ script: s }), "hook")[0];
  assert.equal(r.level, "warn"); assert.equal(r.title, "结尾像是平平收住了"); assert.equal(r.beatId, s.scenes[0].beats[1].id);
  // 最后一场是空的 → 看前面最后一条
  const s2 = script([scene([beat("周屿：走！")]), scene([])]);
  assert.equal(of(runChecks({ script: s2 }), "hook")[0].level, "ok");
});

test("length：±15% 以内 ok，超了、短了 warn，sub 写法", () => {
  assert.equal(fmtDuration(124), "2 分 04 秒");
  assert.equal(fmtDuration(120), "2 分钟");
  assert.equal(fmtDuration(45), "45 秒");
  const mk = (n) => script([scene(Array.from({ length: n }, () => beat("周屿：好？", { sec: 10 })))]);
  let r = of(runChecks({ script: mk(12), episode: EP2 }), "length")[0];
  assert.equal(r.level, "ok");
  r = of(runChecks({ script: mk(14), episode: EP2 }), "length")[0]; // 140 > 138
  assert.equal(r.level, "warn"); assert.equal(r.title, "时长超了"); assert.equal(r.sub, "约 2 分 20 秒，目标 2 分钟");
  r = of(runChecks({ script: mk(10), episode: EP2 }), "length")[0]; // 100 < 102
  assert.equal(r.level, "warn"); assert.equal(r.title, "时长短了");
  // 没有大纲：用 settings.episodeSec
  r = of(runChecks({ script: mk(9), settings: { episodeSec: 90 } }), "length")[0];
  assert.equal(r.level, "ok"); assert.equal(r.sub, "约 1 分 30 秒，目标 1 分 30 秒");
});

test("beatLong：偏长 warn、太长 bad、最多 6 行", () => {
  const s = script([scene([beat("△ 甲", { sec: 12 }), beat("△ 乙", { sec: 13 }), beat("△ 丙", { sec: 16 })])]);
  const rs = of(runChecks({ script: s }), "beatLong");
  assert.deepEqual(rs.map((r) => [r.level, r.title]), [["warn", "第 2 条偏长"], ["bad", "第 3 条太长，一条拍不完"]]);
  assert.equal(rs[1].beatId, s.scenes[0].beats[2].id);
  const many = script([scene(Array.from({ length: 9 }, (_, i) => beat("△ x", { sec: i % 2 ? 20 : 13 })))]);
  const rm = of(runChecks({ script: many }), "beatLong");
  assert.equal(rm.length, 6);
  assert.equal(rm.filter((r) => r.level === "bad").length, 4); // 太长的先列
  assert.match(rm[5].sub, /还有 3 条/);
  // 自定的 beatWarnSec
  assert.equal(of(runChecks({ script: s, settings: { beatWarnSec: 20, beatMaxSec: 30 } }), "beatLong").length, 0);
});

test("lineLong：一句台词超过 40 字", () => {
  const s = script([scene([beat("林见夏：" + "字".repeat(40)), beat("林见夏：" + "字".repeat(41)), beat("旁白：" + "字".repeat(60))])]);
  const rs = of(runChecks({ script: s }), "lineLong");
  assert.equal(rs.length, 1);
  assert.equal(rs[0].title, "第 2 条有一句台词太长");
  assert.match(rs[0].sub, /41 个字/);
});

test("inner：画面里写心理活动；台词里说「觉得」不算", () => {
  const s = script([scene([
    beat("△ 见夏站在门口，心里一沉。"),
    beat("林见夏：我觉得不对。"),
    beat("△ 他意识到信是假的"),
    beat("△ 她低头看表。"),
  ])]);
  const rs = of(runChecks({ script: s }), "inner");
  assert.deepEqual(rs.map((r) => r.title), ["第 1 条拍不出来", "第 3 条拍不出来"]);
  assert.equal(rs[0].sub, "「心里一沉」是心理活动，换成动作或台词");
  assert.equal(rs[1].sub, "「他意识到信是假的」是心理活动，换成动作或台词");
  for (const w of ["心想", "心中", "内心", "觉得", "想起", "回忆起", "暗想", "感到一阵", "不禁想"]) {
    assert.equal(of(runChecks({ script: script([scene([beat(`△ 她${w}什么`)])]) }), "inner").length, 1, w);
  }
});

test("names：不在档案里的说话人；别名算在；档案为空不查", () => {
  const s = script([scene([beat("小夏：嗯？\n周屿：走。\n老板娘：关门了。"), beat("老板娘：真关了。\n阿九（OS）：快跑\n众人：啊？\n林大壮：站住")])]);
  const rs = of(runChecks({ script: s, bible: BIBLE }), "names");
  // 老板娘、众人这类泛称当说话人不报（规格 18.5 第 5 条）
  assert.deepEqual(rs.map((r) => [r.level, r.title]), [["warn", "「阿九」不在人物档案里"], ["warn", "「林大壮」不在人物档案里"]]);
  assert.equal(rs[0].beatId, s.scenes[0].beats[1].id);
  assert.equal(of(runChecks({ script: s, bible: { characters: [] } }), "names").length, 0);
  assert.equal(of(runChecks({ script: s }), "names").length, 0);
});

test("empty：空条、只有备注的条、空场、整集空", () => {
  const s = script([scene([beat(""), beat("// 只有备注"), beat("△ 有字")]), scene([])]);
  const rs = of(runChecks({ script: s }), "empty");
  assert.deepEqual(rs.map((r) => [r.level, r.title]), [["bad", "第 1 条是空的"], ["bad", "第 2 条是空的"], ["bad", "场 2 里一条都没有"]]);
  const none = of(runChecks({ script: script([]) }), "empty");
  assert.equal(none.length, 1); assert.equal(none[0].level, "bad");
  assert.equal(of(runChecks({ script: goodScript() }), "empty").length, 0);
});

test("scene：没写地点", () => {
  const s = script([scene([beat("△ 甲")], { place: "  " }), scene([beat("△ 乙")])]);
  const rs = of(runChecks({ script: s }), "scene");
  assert.equal(rs.length, 1);
  assert.equal(rs[0].title, "场 1 没写地点");
  assert.equal(rs[0].level, "warn");
});

test("fresh：新编的条数（规格 18.4 第 1 条：不写「AI 新编」）", () => {
  const s = script([scene([beat("△ 甲", { fidelity: "new" }), beat("△ 乙"), beat("△ 丙", { fidelity: "new" })])]);
  const r = of(runChecks({ script: s }), "fresh")[0];
  assert.equal(r.level, "ok");
  assert.equal(r.title, "有 2 条是新编的，原著里没有");
  assert.equal(r.sub, "这些条标着「新编」，看看合不合适");
  assert.equal(of(runChecks({ script: goodScript() }), "fresh").length, 0);
});

test("stale：大纲 hash 变了", () => {
  const s = { ...goodScript(), basedOnPlanHash: "h0" };
  const r = of(runChecks({ script: s, episode: EP2 }), "stale")[0];
  assert.equal(r.level, "warn"); assert.equal(r.title, "分集大纲在这之后改过");
  assert.equal(of(runChecks({ script: { ...s, basedOnPlanHash: "h1" }, episode: EP2 }), "stale").length, 0);
  assert.equal(of(runChecks({ script: { ...s, basedOnPlanHash: "" }, episode: EP2 }), "stale").length, 0);
});

test("容错", () => {
  const res = runChecks({});
  assert.ok(Array.isArray(res));
  assert.ok(res.some((r) => r.id === "empty" && r.level === "bad"));
  for (const r of res) assert.ok(["ok", "warn", "bad"].includes(r.level));
});

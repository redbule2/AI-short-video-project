// D1b 修补：core 里的几条（规格 16.2 第 8 条、17.4 第 3、4 条）
import test from "node:test";
import assert from "node:assert/strict";
import { parseEpisodeText, estimateBeatSec, beatSec, episodeStats, isEmptyBeatText } from "../../改编工作台/js/core/scriptfmt.js";
import { runChecks, sharedBigrams } from "../../改编工作台/js/core/checks.js";

let seq = 0;
const beat = (text, extra = {}) => ({ id: `b_${++seq}`, text, sec: null, src: null, fidelity: "orig", ...extra });
const script = (beats) => ({ scenes: [{ id: "s1", io: "外", place: "码头", time: "夜", tag: "", beats }] });
const hookOf = (res) => res.find((r) => r.id === "hook");

// ───── 17.4 第 4 条：出处标记 ─────
test("出处标记：多章写法都认，取第一章", () => {
  const noTo = new Map([[3, "c0003"], [4, "c0004"]]);
  for (const tag of ["〔第3章〕", "〔第三章〕", "〔第3、4章〕", "〔第3-4章〕", "〔第3—4章〕", "〔第3章、第4章〕", "〔第3,4章〕", "（第3章）"]) {
    const p = parseEpisodeText(`场1｜外｜码头｜夜\n【1】${tag}\n△ 有人冲上跳板。`, { noToChapterId: noTo });
    const b = p.scenes[0].beats[0];
    assert.equal(b.src, "c0003", tag);
    assert.equal(b.fidelity, "orig", tag);
    assert.equal(b.text, "△ 有人冲上跳板。", tag);
    assert.deepEqual(p.problems, [], tag);
  }
  const p = parseEpisodeText(`场1｜外｜码头｜夜\n【1】〔新编〕〔第4、3章〕〔约8秒〕\n△ 有人冲上跳板。`, { noToChapterId: noTo });
  const b = p.scenes[0].beats[0];
  assert.equal(b.src, "c0004"); assert.equal(b.fidelity, "new"); assert.equal(b.sec, 8);
});

test("出处标记：认不出的〔…〕丢掉，不并进正文，只记一条问题", () => {
  const noTo = new Map([[3, "c0003"]]);
  const p = parseEpisodeText(`场1｜外｜码头｜夜\n【1】〔第3章改编〕〔约6秒〕\n△ 有人冲上跳板。\n【2】〔乱写的〕 △ 同一行的字`, { noToChapterId: noTo });
  const [b1, b2] = p.scenes[0].beats;
  assert.equal(b1.text, "△ 有人冲上跳板。");
  assert.equal(b1.src, null);
  assert.equal(b1.sec, 6, "丢掉一个标记后，后面的标记照认");
  assert.equal(b2.text, "△ 同一行的字");
  assert.equal(p.problems.length, 2);
  assert.ok(p.problems.every((x) => /没认出来，丢掉了/.test(x.msg)), JSON.stringify(p.problems));
  // 圆括号的不是出处，照旧留在正文里
  const q = parseEpisodeText(`场1｜外｜码头｜夜\n【1】（低声） 走吧`);
  assert.equal(q.scenes[0].beats[0].text, "（低声） 走吧");
});

// ───── 16.2 第 8 条：空的一条 0 秒 ─────
test("空的一条算 0 秒，总时长不算它", () => {
  assert.equal(estimateBeatSec(""), 0);
  assert.equal(estimateBeatSec("   \n\n"), 0);
  assert.equal(estimateBeatSec("// 只有备注"), 0);
  assert.equal(estimateBeatSec("△"), 0);
  assert.equal(estimateBeatSec("△ 短"), 3, "有字的照旧最少 3 秒");
  assert.equal(estimateBeatSec("音效：门响"), 3);
  assert.equal(isEmptyBeatText("// x"), true);
  assert.equal(isEmptyBeatText("△ x"), false);
  assert.equal(beatSec({ text: "", sec: 5 }), 0, "空条人定了时长也算 0");
  assert.equal(beatSec({ text: "△ 有字", sec: 5 }), 5);
  const st = episodeStats(script([beat("林见夏：" + "字".repeat(40)), beat(""), beat("// 备注")]));
  assert.equal(st.sec, 10);
  assert.equal(st.beats, 3);
});

test("空的一条：检查里提醒「第 N 条是空的」", () => {
  const res = runChecks({ script: script([beat("△ 有字"), beat("")]) });
  assert.ok(res.some((r) => r.id === "empty" && r.title === "第 2 条是空的"));
});

// ───── 17.4 第 3 条：结尾的钩子（18.5 第 4 条改过：只认 ？！…— 收尾或者和大纲的钩对得上，台词、字幕不再自动算）─────
test("钩子：最后一行以 ？！…— 收尾 → 通过；台词、字幕平着收不算", () => {
  for (const t of ["周屿：走。", "字幕：三天后"]) {
    assert.equal(hookOf(runChecks({ script: script([beat("△ 开头"), beat(t)]) })).level, "warn", t);
  }
  for (const t of ["周屿：走？", "字幕：三天后……", "△ 门开了？", "△ 门开了……", "△ 门开了——", "△ 门开了！", "旁白：谁在那儿?"]) {
    assert.equal(hookOf(runChecks({ script: script([beat("△ 开头"), beat(t)]) })).level, "ok", t);
  }
});

test("钩子：画面行和大纲的钩对得上（≥3 个相同的连着两个字）→ 通过", () => {
  const ep = { no: 2, hook: "她在船舱里发现了一封没有署名的信。" };
  const s = script([beat("△ 开头"), beat("△ 船舱角落里，一封没有署名的信静静躺着。")]);
  const r = hookOf(runChecks({ script: s, episode: ep }));
  assert.equal(r.level, "ok");
  assert.equal(r.sub, "第 2 条停在大纲里的钩子上");
  // 对不上
  const r2 = hookOf(runChecks({ script: script([beat("△ 天亮了，大家各自回家。")]), episode: ep }));
  assert.equal(r2.level, "warn");
  assert.equal(r2.title, "结尾像是平平收住了");
});

test("钩子：没传 episode 时，画面行按「其余」处理", () => {
  const r = hookOf(runChecks({ script: script([beat("△ 船舱角落里，一封没有署名的信静静躺着。")]) }));
  assert.equal(r.level, "warn");
});

test("sharedBigrams：去掉标点和空白再比", () => {
  assert.equal(sharedBigrams("没有 署名，的信", "没有署名的信"), 5);
  assert.equal(sharedBigrams("", "abc"), 0);
  assert.equal(sharedBigrams("一二三", "三二一"), 0);
});

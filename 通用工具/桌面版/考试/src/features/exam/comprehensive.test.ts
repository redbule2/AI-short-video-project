// 这里新写的（2026-12-03）：实战综合题的纯逻辑。拼整段提示词那组例子和后台 ExamComprehensiveTests 一样，拼出来要一字不差。
// 12-04 加：整段写、考生自己的素材、打 @ 选素材。
import { describe, expect, it, vi } from "vitest";
import performanceBudgets from "../../../quality/performance-budgets.json";
import type { ComprehensivePrompt, ExamMediaChunk } from "@/api/exam";
import { answerCopyText, formatAnswerText } from "@/api/exam";
import {
  ChunkBytes,
  checkMediaFile,
  composePromptText,
  filledShotCount,
  filterMentions,
  insertMention,
  isComprehensiveAnswered,
  isWholeLabel,
  labelsInText,
  looksLikeBlocks,
  mapPromptText,
  materialEntries,
  materialLabels,
  mentionAt,
  missingParts,
  missingSections,
  parseLabel,
  parsePromptText,
  promptMode,
  renumberAfterRemoval,
  sectionFilled,
  splitByLabels,
  switchPromptMode,
  unknownLabels,
  unusedLabels,
  uploadInChunks
} from "./comprehensive";

const fixture = {
  goal: "  鲁黑虎在瞭望楼上看西夏骑兵看出了神，被林昭一声吼喊醒，赶紧握紧红旗准备挥旗。 ",
  refs: "@图片1用于鲁黑虎的五官和服装，不采用图上的文字和背景。\r\n@视频1用于骑兵冲锋的节奏。",
  basics: "影像风格：真人实拍的古装战争电影。",
  subjects: "   ",
  shots: [
    {
      camera: "侧脸中近景，平视",
      picture: "鲁黑虎攥着红旗往谷里看。\n\n  突然画外传来怒吼：{鲁黑虎——！}",
      sound: "<远处的马蹄声>"
    },
    { camera: "", picture: " " },
    { camera: "正面近景", picture: "他一巴掌拍在脑门上：{差点误了大事！}", sound: "" }
  ],
  soundNote: "声音包括风声和马蹄声，无背景音乐；画面不显示字幕。",
  keep: "保持鲁黑虎的长相和服装。"
} satisfies ComprehensivePrompt;

const fixtureText =
  "【生成目标】\n鲁黑虎在瞭望楼上看西夏骑兵看出了神，被林昭一声吼喊醒，赶紧握紧红旗准备挥旗。\n\n" +
  "【参考素材职责】\n@图片1用于鲁黑虎的五官和服装，不采用图上的文字和背景。\n@视频1用于骑兵冲锋的节奏。\n\n" +
  "【基础设定】\n影像风格：真人实拍的古装战争电影。\n\n" +
  "【事件脚本】\n镜头1：\n机位/景别/角度：侧脸中近景，平视\n画面：鲁黑虎攥着红旗往谷里看。\n突然画外传来怒吼：{鲁黑虎——！}\n音效：<远处的马蹄声>\n" +
  "镜头2：\n机位/景别/角度：正面近景\n画面：他一巴掌拍在脑门上：{差点误了大事！}\n" +
  "声音包括风声和马蹄声，无背景音乐；画面不显示字幕。\n\n" +
  "【保持一致】\n保持鲁黑虎的长相和服装。";

describe("实战综合题 · 拼整段提示词", () => {
  it("和后台拼出来一字不差：空块空栏不写、三栏全空的镜头不算、镜头号接着数", () => {
    expect(composePromptText(fixture)).toBe(fixtureText);
    expect(composePromptText(null)).toBe("");
    expect(composePromptText({ shots: [{}, { sound: " " }] })).toBe("");
  });

  it("目录打勾、缺哪几块、写了几镜", () => {
    expect(sectionFilled(fixture, "goal")).toBe(true);
    expect(sectionFilled(fixture, "subjects")).toBe(false);
    expect(sectionFilled(fixture, "script")).toBe(true);
    expect(sectionFilled({ soundNote: "无背景音乐" }, "script")).toBe(true);
    expect(missingSections(fixture)).toEqual(["主体与关系"]);
    expect(missingSections({})).toEqual([
      "生成目标",
      "参考素材职责",
      "基础设定",
      "主体与关系",
      "事件脚本",
      "保持一致"
    ]);
    expect(filledShotCount(fixture)).toBe(2);
  });

  it("算没算答：哪一块有字、或传了成片，就算", () => {
    expect(isComprehensiveAnswered(null)).toBe(false);
    expect(isComprehensiveAnswered({ prompt: { goal: " ", shots: [{ camera: "" }] } })).toBe(false);
    expect(isComprehensiveAnswered({ prompt: { keep: "保持服装" } })).toBe(true);
    expect(isComprehensiveAnswered({ files: [{ url: "/u/a.mp4", kind: "video" }] })).toBe(true);
  });

  it("作答摘要和复制用的整段", () => {
    expect(formatAnswerText("comprehensive", { prompt: fixture, files: [{ url: "/u/a.mp4" }] })).toBe(
      `提示词 ${fixtureText.length} 字 · 2 镜 · 已传成片视频`
    );
    expect(formatAnswerText("comprehensive", {})).toBe("未作答");
    expect(answerCopyText("comprehensive", { prompt: fixture, text: "旧的" })).toBe(fixtureText);
  });
});

describe("实战综合题 · 粘贴整段自动分块", () => {
  it("拼出来的整段粘回去，分块一样", () => {
    const parsed = parsePromptText(fixtureText);
    expect(composePromptText(parsed)).toBe(fixtureText);
    expect(parsed.shots).toHaveLength(2);
    expect(parsed.soundNote).toBe("声音包括风声和马蹄声，无背景音乐；画面不显示字幕。");
    expect(parsed.subjects).toBeUndefined();
  });

  it("项目里真稿子的样子：标题后面直接写字、不认的标题并进上一块、老分区的栏归到三栏", () => {
    const parsed = parsePromptText(
      [
        "【生成目标】在山口，鲁黑虎发信号慢了一拍。",
        "",
        "【风格】",
        "粗粝写实。",
        "【事件脚本】",
        "镜头1：0-2秒，首帧参考@图片2。",
        "画面：鲁黑虎攥着红旗。",
        "台词：{鲁黑虎——！}",
        "镜头2：",
        "机位/景别/角度：正面近景",
        "画面：他拍了一下脑门，",
        "接着握紧旗杆。",
        "音效：<巴掌声>",
        "声音包括风声，无背景音乐；画面不显示字幕。",
        "【保持一致】",
        "保持长相。"
      ].join("\n")
    );
    expect(parsed.goal).toBe("在山口，鲁黑虎发信号慢了一拍。\n\n【风格】\n粗粝写实。");
    expect(parsed.shots).toEqual([
      { camera: "0-2秒，首帧参考@图片2。", picture: "鲁黑虎攥着红旗。\n台词：{鲁黑虎——！}" },
      { camera: "正面近景", picture: "他拍了一下脑门，\n接着握紧旗杆。", sound: "<巴掌声>" }
    ]);
    expect(parsed.soundNote).toBe("声音包括风声，无背景音乐；画面不显示字幕。");
    expect(parsed.keep).toBe("保持长相。");
  });

  it("没有标题：有镜头号的当事件脚本，不然整段当生成目标", () => {
    expect(parsePromptText("镜头1：\n画面：他跑。\n镜头2：\n画面：他停。").shots).toEqual([
      { picture: "他跑。" },
      { picture: "他停。" }
    ]);
    expect(parsePromptText("一个人在雪地里奔跑。")).toEqual({ goal: "一个人在雪地里奔跑。" });
  });
});

describe("实战综合题 · 素材和上传", () => {
  it("素材按种类各自编号", () => {
    expect(
      materialLabels([
        { url: "a", kind: "video" },
        { url: "b" },
        { url: "c", kind: "image" },
        { url: "d", kind: "audio" },
        { url: "e", kind: "video" }
      ])
    ).toEqual(["@视频1", "@图片1", "@图片2", "@音频1", "@视频2"]);
  });

  it("选好文件先在本机核种类和大小", () => {
    expect(checkMediaFile({ name: "成片.MP4", size: 5 }, ["video"])).toBeNull();
    expect(checkMediaFile({ name: "图.png", size: 5 }, ["video"])).toContain("只收视频");
    expect(checkMediaFile({ name: "成片.mp4", size: 100 * 1024 * 1024 + 1 }, ["video"])).toContain("100MB");
    expect(checkMediaFile({ name: "配乐.mp3", size: 1 }, ["image", "video", "audio"])).toBeNull();
  });

  it("一块 2MB 顺序传；断网的块自己重试，业务上被拒的直接报", async () => {
    const size = 2 * ChunkBytes + 10;
    const file = new File([new Uint8Array(size)], "成片.mp4", { type: "video/mp4" });
    const seen: ExamMediaChunk[] = [];
    let failOnce = true;
    const send = vi.fn(async (chunk: ExamMediaChunk, part: File) => {
      seen.push(chunk);
      if (chunk.index === 1 && failOnce) {
        failOnce = false;
        throw new Error("连不上服务器，看看网络");
      }
      expect(part.size).toBe(chunk.index < 2 ? ChunkBytes : 10);
      return {
        done: chunk.index === chunk.count - 1,
        received: chunk.index + 1,
        url: chunk.index === chunk.count - 1 ? "/uploads/exam/s/answer-x.mp4" : null,
        name: "成片.mp4",
        kind: "video" as const,
        size
      };
    });
    const progress: number[] = [];
    const result = await uploadInChunks(
      file,
      send,
      () => false,
      sent => progress.push(sent),
      undefined,
      async () => undefined
    );
    expect(result.url).toBe("/uploads/exam/s/answer-x.mp4");
    expect(seen.map(chunk => chunk.index)).toEqual([0, 1, 1, 2]);
    expect(new Set(seen.map(chunk => chunk.upload)).size).toBe(1);
    expect(seen[0].upload).toMatch(/^[0-9a-f]{32}$/);
    expect(seen.every(chunk => chunk.count === 3 && chunk.size === size)).toBe(true);
    expect(progress).toEqual([0, ChunkBytes, 2 * ChunkBytes, size]);

    const rejected = new Error("考试已结束");
    await expect(
      uploadInChunks(
        file,
        async () => {
          throw rejected;
        },
        error => error === rejected,
        undefined,
        undefined,
        async () => undefined
      )
    ).rejects.toBe(rejected);
    await expect(
      uploadInChunks(file, send, () => false, undefined, () => true, async () => undefined)
    ).rejects.toThrow("已取消");
  });
});

describe("实战综合题 · 上传预算(quality/performance-budgets.json)", () => {
  const budgets = performanceBudgets.budgets as Record<string, number>;

  it("一块一个请求、一块 2MB、断网重试两回、一次只传一块", async () => {
    expect(ChunkBytes).toBe(budgets["frontend.exam.mediaUpload.chunkBytesMax"]);
    const size = 3 * ChunkBytes;
    const file = new File([new Uint8Array(size)], "成片.mp4", { type: "video/mp4" });
    let inFlight = 0;
    let peak = 0;
    let calls = 0;
    let failures = 0;
    const send = async (chunk: ExamMediaChunk) => {
      calls += 1;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      if (chunk.index === 2 && failures < budgets["frontend.exam.mediaUpload.retriesPerChunkMax"]) {
        failures += 1;
        throw new Error("连不上服务器，看看网络");
      }
      const done = chunk.index === chunk.count - 1;
      return { done, received: chunk.index + 1, url: done ? "/u/x.mp4" : null, name: null, kind: null, size };
    };
    await uploadInChunks(file, send, () => false, undefined, undefined, async () => undefined);
    const chunks = Math.ceil(size / ChunkBytes);
    expect(calls).toBe(
      chunks * budgets["frontend.exam.mediaUpload.requestsPerChunk"] +
        budgets["frontend.exam.mediaUpload.retriesPerChunkMax"]
    );
    expect(peak).toBe(budgets["frontend.exam.mediaUpload.peakConcurrencyMax"]);

    // 第三回还断:不再重试,报错
    let attempts = 0;
    await expect(
      uploadInChunks(
        file,
        async () => {
          attempts += 1;
          throw new Error("连不上服务器，看看网络");
        },
        () => false,
        undefined,
        undefined,
        async () => undefined
      )
    ).rejects.toThrow("连不上");
    expect(attempts).toBe(1 + budgets["frontend.exam.mediaUpload.retriesPerChunkMax"]);
  });
});

// ---------- 12-04：整段写（什么格式都收）、考生自己的素材、打 @ 选素材 ----------

// 和后台 ExamComprehensiveTests.FreeAnswer 同一个例子：原文原样留（只去头尾空白、换行统一），分块的字不算
const freePrompt = {
  mode: "free",
  free: "  镜头1 0-3秒：鲁黑虎@图片1攥着红旗。\r\n\r\n  镜头2：林昭吼一声：{鲁黑虎！} ",
  goal: "整段写时分块的字不算"
} satisfies ComprehensivePrompt;
const freeText = "镜头1 0-3秒：鲁黑虎@图片1攥着红旗。\n\n  镜头2：林昭吼一声：{鲁黑虎！}";

describe("实战综合题 · 整段写（什么格式都收）", () => {
  it("整段写原文原样留，分块的字不算", () => {
    expect(promptMode(freePrompt)).toBe("free");
    expect(promptMode(fixture)).toBe("blocks");
    expect(promptMode({ mode: "blocks" })).toBe("blocks");
    expect(composePromptText(freePrompt)).toBe(freeText);
    expect(filledShotCount(freePrompt)).toBe(0);
    expect(sectionFilled(freePrompt, "goal")).toBe(false);
    expect(isComprehensiveAnswered({ prompt: freePrompt })).toBe(true);
    expect(isComprehensiveAnswered({ prompt: { mode: "free", free: "  " } })).toBe(false);
    expect(missingParts(freePrompt)).toEqual([]);
    expect(missingParts({ mode: "free" })).toEqual(["提示词"]);
    expect(missingParts(fixture)).toEqual(["主体与关系"]);
    expect(answerCopyText("comprehensive", { prompt: freePrompt })).toBe(freeText);
    expect(formatAnswerText("comprehensive", { prompt: freePrompt })).toBe(`提示词 ${freeText.length} 字`);
  });

  it("换写法：分块 → 整段一字不丢；整段 → 分块照标题拆", () => {
    expect(switchPromptMode(fixture, "free")).toEqual({ mode: "free", free: fixtureText });
    expect(switchPromptMode({}, "free")).toEqual({ mode: "free" });
    const back = switchPromptMode({ mode: "free", free: fixtureText }, "blocks");
    expect(back.mode).toBe("blocks");
    expect(composePromptText(back)).toBe(fixtureText);
    expect(switchPromptMode({ mode: "free" }, "blocks")).toEqual({ mode: "blocks" });
    // 同一种写法不动字
    expect(switchPromptMode(freePrompt, "free")).toEqual(freePrompt);
  });

  it("认不认得出分块的格式", () => {
    expect(looksLikeBlocks(fixtureText)).toBe(true);
    expect(looksLikeBlocks("镜头1：\n画面：他跑。")).toBe(true);
    expect(looksLikeBlocks("一个人在雪地里奔跑，镜头慢慢推近。")).toBe(false);
    expect(looksLikeBlocks("【风格】\n粗粝写实。")).toBe(false);
  });
});

describe("实战综合题 · 考生素材和 @ 素材", () => {
  const question = [
    { url: "q-v1", kind: "video" as const },
    { url: "q-i1" },
    { url: "q-i2", kind: "image" as const, name: "鲁黑虎.png" },
    { url: "q-a1", kind: "audio" as const }
  ];
  const mine = [
    { url: "m-i1", kind: "image" as const, name: "关键帧.png" },
    { url: "m-a1", kind: "audio" as const, name: "配音.mp3" }
  ];
  const entries = materialEntries(question, mine);

  it("考生自己的素材编号接在题目素材后面", () => {
    expect(entries.map(entry => `${entry.label}${entry.mine ? "*" : ""}`)).toEqual([
      "@视频1",
      "@图片1",
      "@图片2",
      "@音频1",
      "@图片3*",
      "@音频2*"
    ]);
    expect(materialLabels(question)).toEqual(["@视频1", "@图片1", "@图片2", "@音频1"]);
    expect(parseLabel("@图片3")).toEqual({ kind: "image", number: 3 });
    expect(parseLabel("图片3")).toBeNull();
  });

  it("光标前面在打 @ 才弹，接着打的字拿来筛", () => {
    expect(mentionAt("写@图", 3)).toEqual({ start: 1, query: "图" });
    expect(mentionAt("写＠", 2)).toEqual({ start: 1, query: "" });
    expect(mentionAt("写@图片2用于脸", 4)).toEqual({ start: 1, query: "图片" });
    expect(mentionAt("写 @图片 1", 7)).toBeNull();
    expect(mentionAt("a@b@c", 5)).toEqual({ start: 3, query: "c" });
    expect(mentionAt("没有", 2)).toBeNull();
    expect(mentionAt("@一二三四五六七八九", 10)).toBeNull();
  });

  it("筛素材：编号开头对得上的在前，也认文件名和全角数字", () => {
    expect(filterMentions(entries, "")).toHaveLength(6);
    expect(filterMentions(entries, "图").map(entry => entry.label)).toEqual(["@图片1", "@图片2", "@图片3"]);
    expect(filterMentions(entries, "图片２").map(entry => entry.label)).toEqual(["@图片2"]);
    expect(filterMentions(entries, "2").map(entry => entry.label)).toEqual(["@图片2", "@音频2"]);
    expect(filterMentions(entries, "配音").map(entry => entry.label)).toEqual(["@音频2"]);
    expect(filterMentions(entries, "没有的")).toEqual([]);
    expect(isWholeLabel(entries, "图片3")).toBe(true);
    expect(isWholeLabel(entries, "图片")).toBe(false);
  });

  it("插入编号换掉「@打了的字」，光标落在编号后面", () => {
    expect(insertMention("用@图片于脸", 1, 4, "@图片2")).toEqual({ text: "用@图片2于脸", caret: 5 });
    expect(insertMention("用", 1, 1, "@视频1")).toEqual({ text: "用@视频1", caret: 5 });
  });

  it("字里提到的编号：写错的、没提到的", () => {
    const text = "@图片1、＠图片 2和@图片１０，@视频1，@图片1";
    expect(labelsInText(text)).toEqual(["@图片1", "@图片2", "@图片10", "@视频1"]);
    expect(unknownLabels(text, entries)).toEqual(["@图片10"]);
    expect(unusedLabels(text, entries)).toEqual(["@音频1", "@图片3", "@音频2"]);
    expect(splitByLabels("用@图片3和@图片9。", entries)).toEqual([
      { text: "用" },
      { text: "@图片3", label: "@图片3", entry: entries[4] },
      { text: "和" },
      { text: "@图片9", label: "@图片9", entry: undefined },
      { text: "。" }
    ]);
  });

  it("删一份自己的素材：后面的往前挪一号，写着它的标出来，别的种类不动", () => {
    expect(renumberAfterRemoval("@图片3用于脸，@图片4用于衣服，@图片5，@视频4，@图片1", "image", 4)).toBe(
      "@图片3用于脸，〔已删的图片4〕用于衣服，@图片4，@视频4，@图片1"
    );
    const blocks = mapPromptText(
      { refs: "@图片4用于衣服", shots: [{ picture: "穿上@图片5" }], keep: "" },
      text => renumberAfterRemoval(text, "image", 4)
    );
    expect(blocks).toEqual({ refs: "〔已删的图片4〕用于衣服", shots: [{ picture: "穿上@图片4" }], keep: "" });
    expect(
      mapPromptText({ mode: "free", free: "@图片5", goal: "@图片5" }, text => renumberAfterRemoval(text, "image", 4))
    ).toEqual({ mode: "free", free: "@图片4", goal: "@图片5" });
  });

  it("作答摘要带上自己的素材", () => {
    expect(
      formatAnswerText("comprehensive", { prompt: freePrompt, materials: mine, files: [{ url: "/u/a.mp4" }] })
    ).toBe(`提示词 ${freeText.length} 字 · 挂了 2 份自己的素材 · 已传成片视频`);
    expect(isComprehensiveAnswered({ materials: mine })).toBe(true);
  });
});

// 这里新写的（2026-12-03）：实战综合题的纯逻辑。拼整段提示词那组例子和后台 ExamComprehensiveTests 一样，拼出来要一字不差。
import { describe, expect, it, vi } from "vitest";
import performanceBudgets from "../../../quality/performance-budgets.json";
import type { ComprehensivePrompt, ExamMediaChunk } from "@/api/exam";
import { answerCopyText, formatAnswerText } from "@/api/exam";
import {
  ChunkBytes,
  checkMediaFile,
  composePromptText,
  filledShotCount,
  isComprehensiveAnswered,
  materialLabels,
  missingSections,
  parsePromptText,
  sectionFilled,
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

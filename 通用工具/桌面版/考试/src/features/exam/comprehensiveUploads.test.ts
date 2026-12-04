// 这里新写的（2026-12-04）：实战综合题答题页的上传队列——成片和自己的素材排一个队一个一个传、
// 数量上限、换素材编号不变、取消、删素材时提示词里的编号跟着改。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import type { ExamAnswerValue, ExamMediaChunk, ExamMediaUploadResult } from "@/api/exam";
import { MaxAnswerMaterials } from "./comprehensive";
import { namePastedFile, useComprehensiveUploads, type ComprehensiveUploadDeps } from "./useComprehensiveUploads";

const confirm = vi.fn(async () => "confirm");
const message = vi.fn();
vi.mock("element-plus", () => ({ ElMessageBox: { confirm: (...args: unknown[]) => confirm(...(args as [])) } }));
vi.mock("@/utils/message", () => ({ message: (...args: unknown[]) => message(...args) }));

const QuestionId = "q1";

function file(name: string, size = 10, type = "") {
  return new File([new Uint8Array(size)], name, { type });
}

/** 一套假的答题现场：作答写进 answers，上传走假的 send（记下同时在传几个）。 */
function setup(initial: ExamAnswerValue = {}, net: Pick<ComprehensiveUploadDeps, "ticket" | "post"> = {}) {
  const answers = ref<Record<string, ExamAnswerValue>>({ [QuestionId]: initial });
  const uploadingCount = ref(0);
  const paused = ref(false);
  let stopped = false;
  let inFlight = 0;
  let peak = 0;
  let serial = 0;
  const sent: string[] = [];
  const gates: Array<() => void> = [];
  let hold = false;
  const send = vi.fn(async (_sheet: string, chunk: ExamMediaChunk): Promise<ExamMediaUploadResult> => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    sent.push(chunk.name);
    if (hold) await new Promise<void>(resolve => gates.push(resolve));
    else await Promise.resolve();
    inFlight -= 1;
    serial += 1;
    const extension = chunk.name.split(".").pop();
    return {
      done: true,
      received: 1,
      url: `/uploads/exam/s1/answer-${String(serial).padStart(32, "0")}.${extension}`,
      name: chunk.name,
      kind: null,
      size: chunk.size
    };
  });
  const uploads = useComprehensiveUploads({
    sheetId: ref("s1"),
    questionId: () => QuestionId,
    questionMaterials: () => [{ url: "q-i1", kind: "image" }, { url: "q-i2", kind: "image" }],
    answers,
    paused,
    uploadingCount,
    stopped: () => stopped,
    setAnswer: (id, value) => {
      answers.value = { ...answers.value, [id]: value ?? {} };
    },
    onClosed: async () => undefined,
    onPaperClosed: async () => undefined,
    send,
    // 默认当后台没配网盘：照旧分块传（直传网盘那条路见 mediaUpload.test.ts）
    ticket: net.ticket ?? (async () => ({ direct: false })),
    post: net.post
  });
  return {
    uploads,
    answers,
    uploadingCount,
    paused,
    send,
    sent,
    peak: () => peak,
    stop: () => (stopped = true),
    hold: () => (hold = true),
    release: () => gates.splice(0).forEach(resolve => resolve())
  };
}

async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(() => {
  confirm.mockClear();
  message.mockClear();
});

describe("实战综合题 · 上传队列", () => {
  it("成片和自己的素材排一个队，一个一个传（同时只传一个），传完写进作答", async () => {
    const t = setup({ prompt: { mode: "free", free: "写了字" } });
    t.uploads.pickVideo(file("成片.mp4"));
    t.uploads.pickMaterials([file("关键帧.png"), file("动图.gif"), file("配音.mp3")]);
    expect(t.uploadingCount.value).toBe(3);
    expect(message).toHaveBeenCalledWith(expect.stringContaining("动图.gif"), expect.anything());
    await settle();
    expect(t.peak()).toBe(1);
    expect(t.sent).toEqual(["成片.mp4", "关键帧.png", "配音.mp3"]);
    expect(t.uploadingCount.value).toBe(0);
    const answer = t.answers.value[QuestionId];
    expect(answer.prompt).toEqual({ mode: "free", free: "写了字" });
    expect(answer.files).toEqual([{ url: expect.stringMatching(/\.mp4$/), name: "成片.mp4", kind: "video" }]);
    expect(answer.materials?.map(item => [item.name, item.kind])).toEqual([
      ["关键帧.png", "image"],
      ["配音.mp3", "audio"]
    ]);
    // 题目有两张图，自己的第一张是 @图片3
    expect(message).toHaveBeenCalledWith(expect.stringContaining("@图片3"), expect.anything());
  });

  it("后台给了网盘通行证：直传网盘，作答里记网盘的地址，不走服务器", async () => {
    const posted: string[] = [];
    const t = setup({}, {
      ticket: async (sheetId, name, size) => ({
        direct: true,
        host: "https://bucket.oss-cn-hangzhou.aliyuncs.com",
        fields: { key: `exam/${sheetId}/answer-1.mp4` },
        url: `https://bucket.oss-cn-hangzhou.aliyuncs.com/exam/${sheetId}/answer-1.mp4`,
        name,
        kind: "video",
        size
      }),
      post: async (ticket, picked) => {
        posted.push(`${ticket.fields.key} ${picked.name}`);
      }
    });
    t.uploads.pickVideo(file("成片.mp4"));
    await settle();
    expect(posted).toEqual(["exam/s1/answer-1.mp4 成片.mp4"]);
    expect(t.sent).toEqual([]);
    expect(t.answers.value[QuestionId].files).toEqual([
      { url: "https://bucket.oss-cn-hangzhou.aliyuncs.com/exam/s1/answer-1.mp4", name: "成片.mp4", kind: "video" }
    ]);
  });

  it("自己的素材连排队的最多 12 份", async () => {
    const have = Array.from({ length: MaxAnswerMaterials - 1 }, (_, i) => ({
      url: `/uploads/exam/s1/answer-${String(i).padStart(32, "a")}.png`,
      kind: "image" as const
    }));
    const t = setup({ materials: have });
    t.uploads.pickMaterials([file("一.png"), file("二.png")]);
    expect(t.uploadingCount.value).toBe(1);
    expect(message).toHaveBeenCalledWith(expect.stringContaining(`最多 ${MaxAnswerMaterials} 份`), expect.anything());
    await settle();
    expect(t.answers.value[QuestionId].materials).toHaveLength(MaxAnswerMaterials);
  });

  it("换素材：同种类才换，换完还在原来的位置（编号不变）", async () => {
    const first = "/uploads/exam/s1/answer-11111111111111111111111111111111.png";
    const second = "/uploads/exam/s1/answer-22222222222222222222222222222222.png";
    const t = setup({ materials: [{ url: first, kind: "image" }, { url: second, kind: "image" }] });
    t.uploads.replaceMaterial(first, file("配音.mp3"));
    expect(t.uploadingCount.value).toBe(0);
    t.uploads.replaceMaterial(first, file("新关键帧.jpg"));
    await settle();
    const materials = t.answers.value[QuestionId].materials!;
    expect(materials).toHaveLength(2);
    expect(materials[0].name).toBe("新关键帧.jpg");
    expect(materials[1].url).toBe(second);
  });

  it("取消：排队的直接拿掉，正在传的传完这一块就停；交卷后剩下的不传", async () => {
    const t = setup();
    t.hold();
    t.uploads.pickMaterials([file("一.png"), file("二.png"), file("三.png")]);
    await settle();
    const [running, waiting] = t.uploads.tasks.value;
    expect(running.waiting).toBe(false);
    expect(waiting.waiting).toBe(true);
    t.uploads.cancel(waiting.id);
    expect(t.uploads.tasks.value).toHaveLength(2);
    expect(t.uploadingCount.value).toBe(2);
    t.stop();
    t.release();
    await settle();
    expect(t.sent).toEqual(["一.png"]);
    expect(t.uploads.tasks.value).toHaveLength(0);
    expect(t.uploadingCount.value).toBe(0);
  });

  it("删自己的素材：先问一句，后面的编号往前挪，提示词跟着改", async () => {
    const a = "/uploads/exam/s1/answer-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png";
    const b = "/uploads/exam/s1/answer-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png";
    const t = setup({
      prompt: { refs: "@图片3用于脸，@图片4用于衣服。", shots: [{ picture: "@图片1里的人" }] },
      materials: [
        { url: a, kind: "image", name: "脸.png" },
        { url: b, kind: "image", name: "衣服.png" }
      ]
    });
    await t.uploads.removeMaterial(a);
    expect(confirm).toHaveBeenCalledTimes(1);
    const answer = t.answers.value[QuestionId];
    expect(answer.materials).toEqual([{ url: b, kind: "image", name: "衣服.png" }]);
    expect(answer.prompt?.refs).toBe("〔已删的图片3〕用于脸，@图片3用于衣服。");
    expect(answer.prompt?.shots).toEqual([{ picture: "@图片1里的人" }]);
    expect(answer.text).toContain("@图片3用于衣服");

    confirm.mockRejectedValueOnce("cancel");
    await t.uploads.removeMaterial(b);
    expect(t.answers.value[QuestionId].materials).toHaveLength(1);
  });

  it("暂停时不收新文件；粘贴的图片没像样的名字就补一个", () => {
    const t = setup();
    t.paused.value = true;
    t.uploads.pickMaterials([file("一.png")]);
    t.uploads.pickVideo(file("成片.mp4"));
    expect(t.uploadingCount.value).toBe(0);
    expect(namePastedFile(file("image", 5, "image/png"), new Date(2026, 11, 4, 9, 5, 7)).name).toBe(
      "粘贴的图片-090507.png"
    );
    expect(namePastedFile(file("image.png", 5, "image/png"), new Date(2026, 11, 4, 21, 0, 9)).name).toBe(
      "粘贴的图片-210009.png"
    );
    expect(namePastedFile(file("截图.jpg", 5, "image/jpeg")).name).toBe("截图.jpg");
  });
});

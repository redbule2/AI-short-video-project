import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExamQuestionType } from "@/api/exam";
import { message } from "@/utils/message";
import { hasAnswerKey } from "./comprehensive";
import type { EditableQuestion } from "./useExamPaperEdit";

/**
 * 实战综合卷全由人工阅卷(2026-12-03 用户定):出卷不要参考答案和解析——
 * 缺项清单不报、保存不拦,载荷里答案是空对象、解析是空串(旧卷里留着的也不再带上);
 * 普通题型照旧要。后台 ExamScoring.ValidateQuestionInput 同一个规矩。
 * 同一天他又定:新建实战综合卷不用选题型——建卷时告诉后台是这一种,那道题后台就摆好;
 * 普通卷加题也不列实战综合题。
 */

type LifecycleCallback = () => void | Promise<void>;

const lifecycle = vi.hoisted(() => ({ mounted: [] as LifecycleCallback[] }));
const routeState = vi.hoisted(() => ({ query: {} as Record<string, string> }));
const httpBodies = vi.hoisted(
  () => [] as Array<{ method: string; url: string; data: unknown }>
);

/** 后台建实战综合卷时摆好的那道题(ExamComprehensive.BlankQuestion):题干空、100 分。 */
const blankComprehensive = {
  questionId: "q-blank",
  type: "comprehensive",
  stem: "",
  stemImages: [],
  options: null,
  answer: {},
  analysis: "",
  score: 100,
  orderNo: 1,
  group: null
};

/** 旧卷:12-03 上午出的,当时还得填参考答案和解析 */
const oldComprehensive = {
  questionId: "q-comp",
  type: "comprehensive",
  stem: "剧情:鲁黑虎在瞭望楼上看骑兵看出了神……",
  stemImages: [
    { url: "/uploads/exam/paper/p-old/stem-a.mp4", name: "剧情.mp4", kind: "video" }
  ],
  options: null,
  answer: { reference: "旧的参考提示词" },
  analysis: "旧的解析",
  score: 100,
  orderNo: 1,
  group: null
};

const papers: Record<string, unknown[]> = {
  "p-new": [blankComprehensive],
  "p-old": [oldComprehensive],
  "p-empty": []
};

const httpRequest = vi.hoisted(() =>
  vi.fn(async (method: string, url: string, config?: { data?: unknown }) => {
    if (method !== "get") {
      httpBodies.push({ method, url, data: config?.data });
    }
    if (method === "post" && url === "/api/exam/papers") {
      return { success: true, message: "", data: { paperId: "p-new" } };
    }
    if (method === "get" && url.startsWith("/api/exam/papers/")) {
      const paperId = url.slice("/api/exam/papers/".length);
      return {
        success: true,
        message: "",
        data: {
          paperId,
          title: "实战综合 · 瞭望楼挥旗",
          description: null,
          status: "草稿",
          durationMinutes: 60,
          totalScore: 0,
          passScore: null,
          answerRevealPolicy: "onSubmit",
          answerPublishedAt: null,
          questions: papers[paperId]
        }
      };
    }
    return { success: true, message: "", data: null };
  })
);

vi.mock("vue", async importOriginal => {
  const actual = await importOriginal<typeof import("vue")>();
  return {
    ...actual,
    onMounted: (callback: LifecycleCallback) => {
      lifecycle.mounted.push(callback);
    },
    onActivated: vi.fn()
  };
});

vi.mock("vue-router", () => ({
  useRoute: () => ({ path: "/exam/paper-edit", query: routeState.query }),
  useRouter: () => ({ push: vi.fn(async () => undefined) })
}));

vi.mock("@/utils/http", () => ({ http: { request: httpRequest } }));
vi.mock("@/utils/message", () => ({ message: vi.fn() }));
vi.mock("element-plus", () => ({
  ElMessageBox: {
    confirm: vi.fn(async () => "confirm"),
    prompt: vi.fn(async () => ({ value: " 实战综合 · 小偷抢包 " }))
  }
}));

async function flushMounted() {
  for (const callback of lifecycle.mounted) {
    await callback();
  }
  await Promise.resolve();
}

function savedQuestions() {
  const put = httpBodies.find(
    item => item.method === "put" && item.url.endsWith("/questions")
  );
  expect(put).toBeDefined();
  return (put!.data as { questions: Array<{ answer: unknown; analysis: string }> })
    .questions;
}

function question(type: ExamQuestionType, patch: Partial<EditableQuestion> = {}) {
  return {
    localId: 1,
    type,
    stem: "剧情和要求",
    stemImages: [],
    options: [],
    singleAnswer: "",
    judgeAnswer: null,
    multipleAnswers: [],
    blankAnswers: [""],
    essayReference: "",
    analysis: "",
    score: 100,
    group: null,
    ...patch
  } satisfies EditableQuestion;
}

async function openPaper(paperId: string, query: Record<string, string> = {}) {
  routeState.query = { paperId, ...query };
  const { useExamPaperEdit } = await import("./useExamPaperEdit");
  const edit = useExamPaperEdit();
  await flushMounted();
  return edit;
}

beforeEach(() => {
  httpRequest.mockClear();
  vi.mocked(message).mockClear();
  httpBodies.length = 0;
  lifecycle.mounted.length = 0;
  routeState.query = {};
});

describe("实战综合卷不要参考答案和解析", () => {
  it("只有实战综合题不带参考答案和解析", () => {
    const types: ExamQuestionType[] = [
      "single",
      "multiple",
      "judge",
      "fillBlank",
      "essay",
      "practical",
      "comprehensive"
    ];
    expect(types.filter(type => !hasAnswerKey(type))).toEqual(["comprehensive"]);
  });

  it("缺项清单:实战综合题只看题干和分值,简答、实操照旧要参考答案(评分标准)和解析", async () => {
    const { questionIssues } = await import("./useExamPaperEdit");
    expect(questionIssues(question("comprehensive"))).toEqual([]);
    expect(
      questionIssues(question("comprehensive", { stem: " ", score: 0 }))
    ).toEqual(["题干", "分值"]);
    expect(questionIssues(question("essay"))).toEqual(["参考答案", "解析"]);
    expect(questionIssues(question("practical"))).toEqual(["评分标准", "解析"]);
  });

  it("新建实战综合卷:那道题后台已摆好,写好剧情不填答案、解析就存得上", async () => {
    const edit = await openPaper("p-new");

    expect(edit.isComprehensivePaper.value).toBe(true);
    expect(edit.questions.value.map(item => [item.type, item.stem, item.score])).toEqual([
      ["comprehensive", "", 100]
    ]);
    expect(edit.dirty.value).toBe(false);
    edit.questions.value[0].stem = "剧情:……;评分要点:……";
    expect(await edit.save()).toBe(true);

    const [saved] = savedQuestions();
    expect(saved.answer).toEqual({});
    expect(saved.analysis).toBe("");
  });

  it("旧卷里留着的参考答案和解析不再摆出来,再存一回就不带上", async () => {
    const edit = await openPaper("p-old");

    expect(edit.questions.value[0].essayReference).toBe("");
    expect(await edit.save()).toBe(true);

    const [saved] = savedQuestions();
    expect(saved.answer).toEqual({});
    expect(saved.analysis).toBe("");
  });
});

describe("新建实战综合卷不用选题型", () => {
  it("建卷时告诉后台是实战综合卷,普通卷照旧只带卷名", async () => {
    const { useExamPapers } = await import("./useExamPapers");
    const list = useExamPapers();

    expect(await list.createPaper("comprehensive")).toBe("p-new");
    expect(await list.createPaper()).toBe("p-new");
    expect(
      httpBodies.filter(item => item.url === "/api/exam/papers").map(item => item.data)
    ).toEqual([
      { title: "实战综合 · 小偷抢包", kind: "comprehensive" },
      { title: "实战综合 · 小偷抢包" }
    ]);
  });

  it("加题:普通卷加不出实战综合题,实战综合卷也加不了别的题", async () => {
    const empty = await openPaper("p-empty");
    expect(empty.addQuestion("comprehensive")).toBeNull();
    expect(vi.mocked(message).mock.calls.at(-1)?.[0]).toContain("新建实战综合卷");
    expect(empty.addQuestion("single")?.type).toBe("single");

    lifecycle.mounted.length = 0;
    const comprehensive = await openPaper("p-new");
    expect(comprehensive.addQuestion("single")).toBeNull();
    expect(comprehensive.questions.value).toHaveLength(1);
  });

  it("新建实战综合卷时旧服务返回空卷，仍然能写并保存唯一的实战综合题", async () => {
    const edit = await openPaper("p-empty", { kind: "comprehensive" });

    expect(edit.isComprehensivePaper.value).toBe(true);
    expect(edit.questions.value).toHaveLength(1);
    expect(edit.questions.value[0]).toMatchObject({
      type: "comprehensive",
      stem: "",
      score: 100
    });
    expect(edit.dirty.value).toBe(false);
    expect(edit.addQuestion("practical")).toBeNull();

    edit.questions.value[0].stem = "按剧情写提示词并提交成片";
    expect(await edit.save()).toBe(true);
    expect(savedQuestions()).toEqual([
      expect.objectContaining({ type: "comprehensive", score: 100 })
    ]);
  });
});

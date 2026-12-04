import { afterEach, describe, expect, it, vi } from "vitest";
import {
  filterVideoGradingEntries,
  loadVideoGrading,
  nextVideoToGrade,
  rememberVideoGradingScore,
  rememberedVideoGrading,
  type VideoGradingEntry
} from "./examVideoGrading";

const exam = "/api/exam";
const assignedTasks = `${exam}/manual-grading/my-tasks`;
const answer = (id: string) => `${exam}/sheets/${id}`;
const workspace = (id: string) => `${exam}/manual-grading/sheets/${id}`;

function mockApi(replies: Record<string, unknown>) {
  const api = vi.fn(async (method: string, path: string, opts?: { query?: { pageIndex?: number } }) => {
    const pageIndex = opts?.query?.pageIndex;
    const key = pageIndex ? `${path}?page=${pageIndex}` : path;
    if (method !== "get" || !Object.hasOwn(replies, key)) throw new Error(`没有准备 ${method} ${key}`);
    const data = replies[key];
    if (data instanceof Error) throw data;
    return { ok: true, status: 200, data: { success: true, data } };
  });
  vi.stubGlobal("window", { desk: { api } });
  return api;
}

function summary(paperId: string, questionCount = 1, status = "已发布") {
  return { paperId, questionCount, status, title: "同名卷", createdAt: "2026-12-03" };
}

function sheetSummary(sheetId: string, overrides = {}) {
  return { sheetId, status: "已交卷", manualGradingStatus: "pending", ...overrides };
}

function sheet(paperId: string, sheetId: string, files = [], overrides = {}) {
  return {
    paperId,
    sheetId,
    paperTitle: "场景实战",
    studentUsername: sheetId,
    studentDisplayName: "陈晓",
    status: "已交卷",
    requiresManualGrading: true,
    manualTotalScore: null,
    paperTotalScore: 100,
    items: [{ type: "comprehensive", studentAnswer: { files } }],
    ...overrides
  };
}

const video = { url: "/uploads/exam/one/answer-sample.mp4", kind: "video" };

afterEach(() => vi.unstubAllGlobals());

describe("实战综合视频阅卷", () => {
  it("主账号翻完试卷，按题型取已交答卷，保留原有评分权限", async () => {
    const api = mockApi({
      [`${exam}/result-papers?page=1`]: {
        items: [summary("new"), summary("essay"), summary("ordinary", 3), summary("draft", 1, "草稿")],
        total: 5,
        pageSize: 4
      },
      [`${exam}/result-papers?page=2`]: { items: [summary("old", 1, "已归档")], total: 5, pageSize: 4 },
      [`${exam}/papers/new`]: { questions: [{ type: "comprehensive" }] },
      [`${exam}/papers/old`]: { questions: [{ type: "comprehensive" }] },
      [`${exam}/papers/essay`]: { questions: [{ type: "essay" }] },
      [`${exam}/papers/new/results`]: {
        paperId: "new",
        sheets: [
          sheetSummary("one", { assignedGraderUsername: "someone" }),
          sheetSummary("missing"),
          sheetSummary("reopened"),
          sheetSummary("taking", { status: "答题中" })
        ]
      },
      [`${exam}/papers/old/results`]: {
        paperId: "old",
        truncated: true,
        sheets: [sheetSummary("two", { status: "已判分", manualGradingStatus: "completed" })]
      },
      [answer("one")]: sheet("new", "one", [video]),
      [answer("missing")]: sheet("new", "missing", [{ url: "/a.jpg" }]),
      [answer("reopened")]: sheet("new", "reopened", [video], { status: "答题中" }),
      [answer("two")]: sheet("old", "two", [{ url: "/uploads/exam/two/answer-sample.webm" }], {
        status: "已判分",
        manualTotalScore: 0,
        totalScore: 92
      })
    });

    const result = await loadVideoGrading(true, new AbortController().signal);

    expect(result.papers.map(paper => paper.paperId)).toEqual(["new", "old"]);
    expect(result.papers[0].label).not.toBe(result.papers[1].label);
    expect(result.entries.map(entry => [entry.sheetId, entry.video?.url ?? null, entry.canGrade])).toEqual([
      ["one", video.url, false],
      ["missing", null, true],
      ["two", "/uploads/exam/two/answer-sample.webm", true]
    ]);
    expect(result.entries.map(entry => entry.manualTotalScore)).toEqual([null, null, 0]);
    expect(result.entries[2].paperTotalScore).toBe(100);
    expect(result.failures).toBe(0);
    expect(result.truncated).toBe(true);
    expect(api.mock.calls.map(call => call[1])).not.toContain(answer("taking"));
  });

  it("受派考官只查自己的任务和获准的答卷，个别答卷撤回仍可继续看其他成片", async () => {
    const api = mockApi({
      [assignedTasks]: {
        hasMore: false,
        items: [
          { paperId: "p", sheetId: "one", manualGradingStatus: "pending" },
          { paperId: "p", sheetId: "withdrawn", manualGradingStatus: "pending" },
          { paperId: "q", sheetId: "other", manualGradingStatus: "completed" },
          { paperId: "essay", sheetId: "wrong-type", manualGradingStatus: "pending" }
        ]
      },
      [workspace("one")]: sheet("p", "one", [video]),
      [workspace("withdrawn")]: new Error("阅卷安排已变更"),
      [workspace("other")]: sheet("q", "other", [], { manualTotalScore: 72, paperTotalScore: 80 }),
      [workspace("wrong-type")]: sheet("essay", "wrong-type", [], { items: [{ type: "essay" }] })
    });

    const result = await loadVideoGrading(false, new AbortController().signal);

    expect(api.mock.calls.map(call => call[1])).toEqual([
      assignedTasks, workspace("one"), workspace("withdrawn"), workspace("other"), workspace("wrong-type")
    ]);
    expect(result.papers.map(paper => paper.paperId)).toEqual(["p", "q"]);
    expect(result.entries.map(entry => [entry.sheetId, entry.status, entry.video, entry.canGrade])).toEqual([
      ["one", "pending", video, true],
      ["other", "completed", null, true]
    ]);
    expect(result.entries[1]).toMatchObject({ manualTotalScore: 72, paperTotalScore: 80 });
    expect(result.failures).toBe(1);
    expect(result.truncated).toBe(false);
  });

  it("在当前筛选或并排顺序里找下一条，跳过没有视频、已评分和不能评分的答卷", () => {
    const current: VideoGradingEntry = {
      sheetId: "current",
      paperId: "p",
      paperTitle: "场景实战",
      studentName: "陈晓",
      studentUsername: "class-01",
      video,
      status: "pending",
      canGrade: true,
      manualTotalScore: null,
      paperTotalScore: 100
    };
    const entries: VideoGradingEntry[] = [
      { ...current, sheetId: "earlier" },
      current,
      { ...current, sheetId: "missing", video: null },
      { ...current, sheetId: "assigned", canGrade: false },
      { ...current, sheetId: "completed", status: "completed", manualTotalScore: 76 },
      { ...current, sheetId: "other-paper", paperId: "q" },
      { ...current, sheetId: "other-student", studentUsername: "other" },
      { ...current, sheetId: "next", studentUsername: "class-02" }
    ];
    const filtered = filterVideoGradingEntries(entries, { paperId: "p", search: " CLASS " });
    expect(nextVideoToGrade(filtered, "current")?.sheetId).toBe("next");
    expect(nextVideoToGrade(filtered, "next")).toBeUndefined();
    expect(nextVideoToGrade(filtered, "missing")).toBeUndefined();

    const compared = filterVideoGradingEntries(entries, { compare: ["next", "earlier"] });
    expect(nextVideoToGrade(compared, "next")?.sheetId).toBe("earlier");
    expect(nextVideoToGrade(compared, "earlier")).toBeUndefined();
    expect(nextVideoToGrade(compared, "current")).toBeUndefined();
  });

  it("同时最多读 6 份、读完一份马上补下一份，结果照原来的先后；读到的按人记住，点回来先摆它", async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `s${i}`);
    let inFlight = 0;
    let peak = 0;
    const api = vi.fn(async (_method: string, path: string) => {
      if (path === assignedTasks) {
        return { ok: true, status: 200, data: { success: true, data: { hasMore: false, items: ids.map(id => ({ paperId: "p", sheetId: id, manualGradingStatus: "pending" })) } } };
      }
      const id = path.split("/").pop()!;
      inFlight++;
      peak = Math.max(peak, inFlight);
      // 越靠前的读得越慢：结果还得照原来的先后
      await new Promise(resolve => setTimeout(resolve, (10 - Number(id.slice(1))) * 2));
      inFlight--;
      return { ok: true, status: 200, data: { success: true, data: sheet("p", id, [video]) } };
    });
    vi.stubGlobal("window", { desk: { api } });

    expect(rememberedVideoGrading("grader|assignee")).toBeNull();
    const result = await loadVideoGrading(false, new AbortController().signal, "grader|assignee");

    expect(peak).toBe(6);
    expect(result.entries.map(entry => entry.sheetId)).toEqual(ids);
    expect(rememberedVideoGrading("grader|assignee")).toBe(result);
    expect(rememberedVideoGrading("someone-else|assignee")).toBeNull();

    rememberVideoGradingScore("grader|assignee", ids[0], 0);
    expect(rememberedVideoGrading("grader|assignee")?.entries[0]).toMatchObject({
      status: "completed",
      manualTotalScore: 0
    });
    expect(rememberedVideoGrading("someone-else|assignee")).toBeNull();
  });

  it("离开页面后停止后续的答卷请求", async () => {
    const api = mockApi({ [assignedTasks]: { items: [{ paperId: "p", sheetId: "one" }], hasMore: false } });
    const controller = new AbortController();
    const result = loadVideoGrading(false, controller.signal);
    controller.abort();
    await expect(result).rejects.toHaveProperty("name", "AbortError");
    expect(api.mock.calls.map(call => call[1])).toEqual([assignedTasks]);
  });
});

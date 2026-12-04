import { shallowReactive } from "vue";
import {
  getExamPaperDetail,
  getExamResultPapers,
  getExamResults,
  getExamSheetDetail,
  getManualGradingWorkspace,
  getMyManualGradingTasks,
  type ExamAnswerFile,
  type ExamPaperSummaryDto,
  type ExamQuestionType,
  type ExamSheetSummaryDto,
  type ManualGradingWorkspaceDto
} from "@/api/exam";
import { mediaKindOf } from "./comprehensive";
import { paperOptionLabel } from "./paperLabel";

type GradingStatus = ExamSheetSummaryDto["manualGradingStatus"];
type SheetWithAnswer = Pick<
  ManualGradingWorkspaceDto,
  "sheetId" | "paperId" | "paperTitle" | "studentUsername" | "studentDisplayName" |
  "manualTotalScore" | "paperTotalScore" | "items"
>;

interface VideoGradingPaper {
  paperId: string;
  label: string;
}

export interface VideoGradingEntry {
  sheetId: string;
  paperId: string;
  paperTitle: string;
  studentName: string;
  studentUsername: string;
  video: ExamAnswerFile | null;
  status: GradingStatus;
  canGrade: boolean;
  manualTotalScore: number | null;
  paperTotalScore: number;
}

interface VideoGradingData {
  papers: VideoGradingPaper[];
  entries: VideoGradingEntry[];
  failures: number;
  truncated: boolean;
}

function isComprehensivePaper(questions: readonly { type: ExamQuestionType }[]) {
  return questions.length === 1 && questions[0].type === "comprehensive";
}

function isSubmitted(status: string) {
  return status === "已交卷" || status === "已判分";
}

function toEntry(sheet: SheetWithAnswer, status: GradingStatus, canGrade: boolean) {
  if (!isComprehensivePaper(sheet.items)) return null;
  const video = sheet.items[0].studentAnswer?.files?.find(file =>
    file.url && (file.kind === "video" || (!file.kind && mediaKindOf(file.url) === "video"))
  );
  return {
    sheetId: sheet.sheetId,
    paperId: sheet.paperId,
    paperTitle: sheet.paperTitle,
    studentName: sheet.studentDisplayName || sheet.studentUsername,
    studentUsername: sheet.studentUsername,
    video: video ?? null,
    status,
    canGrade,
    manualTotalScore: status === "completed" ? sheet.manualTotalScore ?? null : null,
    paperTotalScore: sheet.paperTotalScore
  } satisfies VideoGradingEntry;
}

export function filterVideoGradingEntries(
  entries: readonly VideoGradingEntry[],
  { paperId, search, compare }: { paperId?: string; search?: string; compare?: readonly string[] }
) {
  if (compare?.length === 2) {
    return compare.flatMap(id => entries.filter(entry => entry.sheetId === id && entry.video));
  }
  const term = search?.trim().toLowerCase();
  return entries.filter(entry =>
    (!paperId || entry.paperId === paperId) &&
    (!term || [entry.studentName, entry.studentUsername].some(name => name.toLowerCase().includes(term)))
  );
}

export function nextVideoToGrade(entries: readonly VideoGradingEntry[], sheetId: string) {
  const currentIndex = entries.findIndex(entry => entry.sheetId === sheetId && entry.video);
  if (currentIndex < 0) return;
  return entries.find((entry, index) =>
    index > currentIndex && entry.video && entry.status === "pending" && entry.canGrade
  );
}

/**
 * 答案链接随答卷返回。同时最多读 6 份，读完一份马上补下一份（12-04 改：原来 4 份一组、整组等齐才读下一组）；
 * 单份失败不挡住其余答卷，结果照原来的先后。
 */
async function readInBatches<T, R>(
  items: readonly T[],
  signal: AbortSignal,
  read: (item: T) => Promise<R | null>
) {
  const replies: Array<R | null> = items.map(() => null);
  let failures = 0;
  let next = 0;
  async function worker() {
    while (next < items.length) {
      signal.throwIfAborted();
      const index = next++;
      try {
        replies[index] = await read(items[index]);
      } catch {
        failures++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker));
  signal.throwIfAborted();
  return { values: replies.filter((reply): reply is R => reply !== null), failures };
}

async function listPublishedPapers(signal: AbortSignal) {
  const papers = new Map<string, ExamPaperSummaryDto>();
  const pageSize = 50;
  for (let pageIndex = 1; ; pageIndex++) {
    signal.throwIfAborted();
    const result = await getExamResultPapers(pageIndex, pageSize);
    for (const paper of result.items) {
      if (paper.status !== "草稿") papers.set(paper.paperId, paper);
    }
    if (!result.items.length || pageIndex * (result.pageSize || pageSize) >= result.total) break;
  }
  return [...papers.values()];
}

async function loadOwnerVideos(signal: AbortSignal): Promise<VideoGradingData> {
  const summaries = await listPublishedPapers(signal);
  const papers = await readInBatches(
    summaries.filter(paper => paper.questionCount === 1),
    signal,
    async paper => {
      const detail = await getExamPaperDetail(paper.paperId);
      return detail && isComprehensivePaper(detail.questions)
        ? { paperId: paper.paperId, label: paperOptionLabel(paper) }
        : null;
    }
  );
  const results = await readInBatches(papers.values, signal, paper => getExamResults(paper.paperId));
  const sheetSummaries = results.values.flatMap(result =>
    result.sheets.filter(sheet => isSubmitted(sheet.status)).map(sheet => ({ paperId: result.paperId, sheet }))
  );
  // 负责人能查阅已交答卷。待评且已指派考官时，沿用成绩总览的评分入口权限。
  const entries = await readInBatches(sheetSummaries, signal, async ({ paperId, sheet }) => {
    const detail = await getExamSheetDetail(sheet.sheetId);
    if (!detail || detail.paperId !== paperId || !isSubmitted(detail.status)) return null;
    const status = sheet.manualGradingStatus;
    const canGrade = status === "completed" || (status === "pending" && !sheet.assignedGraderUsername);
    return toEntry(detail, status, canGrade);
  });
  return {
    papers: papers.values,
    entries: entries.values,
    failures: papers.failures + results.failures + entries.failures,
    truncated: results.values.some(result => result.truncated)
  };
}

async function loadAssigneeVideos(signal: AbortSignal): Promise<VideoGradingData> {
  // 子账号只查自己的阅卷任务，答卷仍由人工阅卷接口校验指派权限。
  const tasks = await getMyManualGradingTasks();
  const entries = await readInBatches(tasks.items, signal, async task => {
    const workspace = await getManualGradingWorkspace(task.sheetId);
    if (!workspace || workspace.paperId !== task.paperId) return null;
    return toEntry(workspace, task.manualGradingStatus, workspace.requiresManualGrading);
  });
  const papers = new Map<string, VideoGradingPaper>();
  for (const entry of entries.values) {
    papers.set(entry.paperId, { paperId: entry.paperId, label: entry.paperTitle });
  }
  return {
    papers: [...papers.values()],
    entries: entries.values,
    failures: entries.failures,
    truncated: tasks.hasMore
  };
}

/** 上回读到的列表（按谁、什么身份分开记）：评完分点回来先摆它，后台再读一遍换上新的（12-04）。 */
const remembered = shallowReactive(new Map<string, VideoGradingData>());

export function videoGradingViewerKey(username: string, canManage: boolean) {
  return `${username}|${canManage ? "owner" : "assignee"}`;
}

export function rememberedVideoGrading(who: string) {
  return remembered.get(who) ?? null;
}

export function rememberVideoGradingScore(who: string, sheetId: string, score: number) {
  const data = remembered.get(who);
  if (!data) return;
  const index = data.entries.findIndex(entry => entry.sheetId === sheetId);
  if (index < 0) return;
  const entries = [...data.entries];
  entries[index] = { ...entries[index], status: "completed", manualTotalScore: score, canGrade: true };
  remembered.set(who, { ...data, entries });
}

export async function loadVideoGrading(canManage: boolean, signal: AbortSignal, who = "") {
  signal.throwIfAborted();
  const data = await (canManage ? loadOwnerVideos(signal) : loadAssigneeVideos(signal));
  signal.throwIfAborted();
  if (who) remembered.set(who, data);
  return data;
}

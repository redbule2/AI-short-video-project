import { computed, getCurrentInstance, onActivated, onMounted, ref } from "vue";
import { ElMessageBox } from "element-plus";
import {
  type ExamPaperSummaryDto,
  archiveExamPaper,
  assignExamSheets,
  copyArchivedExamPaper,
  createExamPaper,
  deleteExamPaper,
  getExamErrorMessage,
  getExamPapers,
  importExamPaper,
  publishExamAnswers,
  revertExamPaper
} from "@/api/exam";
import {
  type TeamAccount,
  getCollaborationWorkspace
} from "@/api/collaboration";
import { message } from "@/utils/message";
import { importSummary, readPaperFile } from "./paperImport";

const PageSize = 20;
const RequestPageSize = 50; // 试卷列表接口每次最多给 50 张。

function lessonNumber(title: string) {
  const match = /第\s*(\d+)\s*[课节讲]|课时\s*(\d+)/.exec(title.normalize("NFKC"));
  const number = Number(match?.[1] ?? match?.[2]);
  return Number.isSafeInteger(number) && number > 0
    ? number
    : Number.MAX_SAFE_INTEGER;
}

/**
 * 试卷管理数据源(owner)。
 * 列表每 50 张读一批，读齐后按课时排序，再按每页 20 张展示；翻页直接用已读列表。
 * 请求预算:一批能装下时进入页面 1 次列表(frontend.exam.papersPage.enter=1);
 * 指派弹窗打开时 1 次协作账号查询(frontend.exam.assignDialog.open=1);
 * 归档卷复制点击只发 1 次 POST(frontend.exam.archivedCopy.click=1);
 * 导入试卷每份文件 1 次 POST(frontend.exam.paperImport.postPerFile=1),
 * 全部发完刷新一次列表(一批能装下时 frontend.exam.paperImport.followupList=1)。
 */
export function useExamPapers() {
  const orderedPapers = ref<ExamPaperSummaryDto[]>([]);
  const pageIndex = ref(1);
  const loading = ref(false);
  const loadError = ref(false);
  let latestLoad = 0;
  /** 行级动作忙碌:paperId → true(防连点)。 */
  const busy = ref<Record<string, boolean>>({});
  /** 正在导入试卷文件(防连点;导入钮上显示「正在导入…」)。 */
  const importing = ref(false);

  const total = computed(() => orderedPapers.value.length);
  const totalPages = computed(() =>
    Math.max(1, Math.ceil(total.value / PageSize))
  );
  const papers = computed(() => {
    const start = (pageIndex.value - 1) * PageSize;
    return orderedPapers.value.slice(start, start + PageSize);
  });
  const isEmpty = computed(() => !loading.value && papers.value.length === 0);

  // 指派弹窗
  const assignVisible = ref(false);
  const assignPaper = ref<ExamPaperSummaryDto | null>(null);
  const assignSubs = ref<TeamAccount[]>([]);
  const assignSelected = ref<string[]>([]);
  const assignDeadline = ref<string | null>(null);
  const assignLoading = ref(false);
  const assignSubmitting = ref(false);

  async function load(page = pageIndex.value) {
    const loadId = ++latestLoad;
    loading.value = true;
    try {
      const first = await getExamPapers(1, RequestPageSize);
      const papersById = new Map((first.items ?? []).map(paper => [paper.paperId, paper]));
      const requestSize = first.pageSize || RequestPageSize;
      const requestPages = Math.ceil(first.total / requestSize);
      for (let index = 2; index <= requestPages; index++) {
        if (loadId !== latestLoad) return;
        const result = await getExamPapers(index, requestSize);
        for (const paper of result.items ?? []) papersById.set(paper.paperId, paper);
      }
      if (loadId !== latestLoad) return;
      // 同课时、未标课时的卷保留服务器给出的先后顺序。
      orderedPapers.value = [...papersById.values()].sort(
        (a, b) => lessonNumber(a.title) - lessonNumber(b.title)
      );
      pageIndex.value = Math.min(page, totalPages.value);
      loadError.value = false;
    } catch (error) {
      if (loadId !== latestLoad) return;
      loadError.value = true;
      message(getExamErrorMessage(error), { type: "error" });
    } finally {
      if (loadId === latestLoad) loading.value = false;
    }
  }

  function goToPage(page: number) {
    if (loading.value) return;
    pageIndex.value = Math.min(Math.max(1, page), totalPages.value);
  }

  async function runRowAction(
    paperId: string,
    action: () => Promise<void>,
    successText: string
  ) {
    if (busy.value[paperId]) return;
    busy.value = { ...busy.value, [paperId]: true };
    try {
      await action();
      message(successText, { type: "success" });
      await load();
    } catch (error) {
      message(getExamErrorMessage(error), { type: "error" });
    } finally {
      busy.value = { ...busy.value, [paperId]: false };
    }
  }

  /** kind=comprehensive:实战综合卷(一张卷只放一道实战综合题,后台建卷时就摆好,不用选题型)。 */
  async function createPaper(kind: "normal" | "comprehensive" = "normal") {
    const comprehensive = kind === "comprehensive";
    try {
      const { value } = await ElMessageBox.prompt(
        comprehensive
          ? "实战综合卷只放一道题:给一段剧情和素材(视频、图片、音频),考生照三栏提示词格式分块写提示词,再传照它出的成片视频。先起一个卷名;创建后先设考试时长与规则,再写剧情、传素材。"
          : "先起一个卷名；创建后会直接进入「卷面信息」，先设置考试时长与规则。",
        comprehensive ? "新建实战综合卷" : "新建试卷",
        {
          confirmButtonText: "创建并出题",
          cancelButtonText: "取消",
          inputPlaceholder: comprehensive
            ? "例如:实战综合 · 瞭望楼挥旗(15 秒)"
            : "例如:第 3 期剪辑基础考核",
          inputValidator: input => (input?.trim() ? true : "试卷标题不能为空")
        }
      );
      const result = await createExamPaper(
        comprehensive
          ? { title: value.trim(), kind: "comprehensive" }
          : { title: value.trim() }
      );
      message("试卷已创建", { type: "success" });
      return result.paperId;
    } catch (error) {
      if (error !== "cancel" && error !== "close") {
        message(getExamErrorMessage(error), { type: "error" });
      }
      return null;
    }
  }

  /**
   * 导入试卷文件(AI 出好的整卷,一份文件一张卷):逐份发,一份不成不耽误别的;
   * 发完只刷新一次列表,成了几张、哪几份没成一并说给人听。
   * 导进来的都是草稿——发布还得人复核后自己点。逐份串行,不并发。
   */
  async function importPapers(files: File[]) {
    if (importing.value || files.length === 0) return;
    importing.value = true;
    const done: string[] = [];
    const failed: string[] = [];
    try {
      for (const file of files) {
        const parsed = readPaperFile(await file.text());
        if (!parsed.ok) {
          failed.push(`${file.name}:${parsed.reason}`);
          continue;
        }
        try {
          await importExamPaper(parsed.paper);
          done.push(parsed.paper.title);
        } catch (error) {
          failed.push(`${file.name}:${getExamErrorMessage(error)}`);
        }
      }
      if (done.length > 0) await load(1);
      const lines = importSummary(done, failed);
      if (failed.length === 0) {
        message(lines[0], { type: "success" });
      } else {
        await ElMessageBox.alert(lines.join("\n"), "导入试卷", {
          confirmButtonText: "知道了",
          customClass: "exam-import-result"
        }).catch(() => undefined);
      }
    } finally {
      importing.value = false;
    }
  }

  async function copyArchived(paper: ExamPaperSummaryDto) {
    if (busy.value[paper.paperId]) return null;
    busy.value = { ...busy.value, [paper.paperId]: true };
    try {
      const result = await copyArchivedExamPaper(paper.paperId);
      message("已复制为独立草稿,可以继续改题", { type: "success" });
      return result.paperId;
    } catch (error) {
      message(getExamErrorMessage(error), { type: "error" });
      return null;
    } finally {
      busy.value = { ...busy.value, [paper.paperId]: false };
    }
  }

  function revert(paper: ExamPaperSummaryDto) {
    void ElMessageBox.confirm(
      "撤回后回到草稿可继续改题;该卷未开考的指派会一并撤销。",
      `撤回「${paper.title}」?`,
      { confirmButtonText: "撤回", cancelButtonText: "取消", type: "warning" }
    )
      .then(() =>
        runRowAction(
          paper.paperId,
          () => revertExamPaper(paper.paperId),
          "已撤回为草稿"
        )
      )
      .catch(() => undefined);
  }

  function archive(paper: ExamPaperSummaryDto) {
    void ElMessageBox.confirm(
      "归档就是停考:正在答的卷按最后保存的作答马上收上来,考生那边这张卷就不见了;成绩你在成绩总览里照样能查,以后也能彻底删除。",
      `归档「${paper.title}」?`,
      { confirmButtonText: "归档", cancelButtonText: "取消", type: "warning" }
    )
      .then(() =>
        runRowAction(
          paper.paperId,
          () => archiveExamPaper(paper.paperId),
          "已归档"
        )
      )
      .catch(() => undefined);
  }

  /**
   * 草稿、已归档的卷能删(已发布的先归档)。归档卷叫「彻底删除」:有答卷也照删,
   * 答卷和成绩跟着一起删(2026-12-02 用户定)。
   */
  function removePaper(paper: ExamPaperSummaryDto) {
    const label = paper.status === "已归档" ? "彻底删除" : "删除";
    const sheets = paper.assignedCount;
    void ElMessageBox.confirm(
      sheets > 0
        ? `这张卷的 ${sheets} 份答卷和成绩会一起删掉,成绩总览、培训排名里也不再有;删除后不可恢复。`
        : "删除后不可恢复。",
      `${label}「${paper.title}」?`,
      { confirmButtonText: label, cancelButtonText: "取消", type: "warning" }
    )
      .then(() =>
        runRowAction(
          paper.paperId,
          () => deleteExamPaper(paper.paperId),
          "已删除"
        )
      )
      .catch(() => undefined);
  }

  function publishAnswers(paper: ExamPaperSummaryDto) {
    void ElMessageBox.confirm(
      "公布后所有已交卷的考生都能在复盘里看到答案与解析。",
      `公布「${paper.title}」的答案?`,
      {
        confirmButtonText: "公布答案",
        cancelButtonText: "取消",
        type: "warning"
      }
    )
      .then(() =>
        runRowAction(
          paper.paperId,
          () => publishExamAnswers(paper.paperId),
          "答案已公布"
        )
      )
      .catch(() => undefined);
  }

  async function openAssign(paper: ExamPaperSummaryDto) {
    assignPaper.value = paper;
    assignSelected.value = [];
    assignDeadline.value = null;
    assignVisible.value = true;
    assignLoading.value = true;
    try {
      const workspace = await getCollaborationWorkspace();
      // 候选=启用子账号 + 主账号本人(2026-07-24:主账号也可参与考试,自考走补指派)
      assignSubs.value = (workspace?.accounts ?? []).filter(
        account =>
          account.status === "active" &&
          (account.role === "sub" || account.role === "owner")
      );
    } catch (error) {
      message(getExamErrorMessage(error), { type: "error" });
      assignSubs.value = [];
    } finally {
      assignLoading.value = false;
    }
  }

  async function confirmAssign() {
    const paper = assignPaper.value;
    if (!paper || assignSelected.value.length === 0 || assignSubmitting.value) {
      return;
    }
    assignSubmitting.value = true;
    try {
      const result = await assignExamSheets(
        paper.paperId,
        assignSelected.value,
        assignDeadline.value
      );
      const createdCount = result.created.length;
      const skippedCount = result.skipped.length;
      message(
        skippedCount > 0
          ? `已指派 ${createdCount} 人,${skippedCount} 人此前已指派(保持不变)`
          : `已指派 ${createdCount} 人`,
        { type: "success" }
      );
      assignVisible.value = false;
      await load();
    } catch (error) {
      message(getExamErrorMessage(error), { type: "error" });
    } finally {
      assignSubmitting.value = false;
    }
  }

  onMounted(() => load(1));
  // 返回缓存中的列表时读回改过的卷名。首进已由 onMounted 开始读取。
  if (getCurrentInstance()) {
    onActivated(() => {
      if (!loading.value) void load();
    });
  }

  return {
    papers,
    pageIndex,
    total,
    totalPages,
    loading,
    loadError,
    isEmpty,
    busy,
    load,
    goToPage,
    createPaper,
    importing,
    importPapers,
    copyArchived,
    revert,
    archive,
    removePaper,
    publishAnswers,
    // 指派
    assignVisible,
    assignPaper,
    assignSubs,
    assignSelected,
    assignDeadline,
    assignLoading,
    assignSubmitting,
    openAssign,
    confirmAssign
  };
}

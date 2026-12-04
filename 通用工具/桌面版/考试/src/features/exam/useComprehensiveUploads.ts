// 这里新写的（2026-12-04）：实战综合题答题页的上传——成片视频和考生自己挂的素材排一个队、一个一个传
// （峰值并发 1，预算 frontend.exam.mediaUpload.peakConcurrencyMax）。每个文件分块传（comprehensive.ts 的 uploadInChunks），
// 传完写进作答、自动保存；能排队、能取消、能换、能删（删素材时提示词里的编号跟着改）。
// 原来只能传一条成片（12-03），他说「图片无法上传」，12-04 加上考生自己的素材（图、视频、音频）。
// 12-04 他说「不要走服务器，走网盘」：先要通行证、直传阿里云网盘（mediaUpload.ts），后台没配网盘才分块传服务器。
import { computed, h, ref, type Ref } from "vue";
import { ElMessageBox } from "element-plus";
import {
  ExamApiError,
  ExamErrorKinds,
  getExamErrorKind,
  getExamErrorMessage,
  requestExamAnswerMediaTicket,
  uploadExamAnswerMediaChunk,
  type ExamAnswerFile,
  type ExamAnswerValue,
  type ExamMediaChunk,
  type ExamMediaTicket,
  type ExamMediaUploadResult,
  type MediaKind
} from "@/api/exam";
import {
  MaxAnswerMaterials,
  checkMediaFile,
  composePromptText,
  kindWord,
  labelsInText,
  mapPromptText,
  materialEntries,
  mediaKindOf,
  parseLabel,
  renumberAfterRemoval
} from "./comprehensive";
import { seedCachedVideo } from "./examVideoCache";
import { uploadMedia, type DirectPoster } from "./mediaUpload";
import { message } from "@/utils/message";

/** 排着队或正在传的一个文件。 */
export interface UploadTask {
  id: number;
  /** video=成片；material=自己的素材。 */
  target: "video" | "material";
  /** 换素材：换掉的那一份的 url（编号不变）。 */
  replace?: string;
  name: string;
  kind: MediaKind;
  sent: number;
  total: number;
  /** 还在排队，等前面的传完。 */
  waiting: boolean;
}

export interface ComprehensiveUploadDeps {
  sheetId: Ref<string>;
  /** 这张卷那道实战综合题的 id（不是实战综合卷给 null）。 */
  questionId: () => string | null;
  /** 题目给的素材（算考生素材的编号要接在它后面）。 */
  questionMaterials: () => ExamAnswerFile[];
  answers: Ref<Record<string, ExamAnswerValue>>;
  paused: Ref<boolean>;
  /** 在传和排队的都算进去：交卷、暂停都等它。 */
  uploadingCount: Ref<number>;
  /** 已经交卷（到点自动交、被别处交了）：剩下的不传了。 */
  stopped: () => boolean;
  setAnswer: (questionId: string, value: ExamAnswerValue | null) => void;
  onClosed: (text: string) => Promise<void>;
  onPaperClosed: (error: unknown) => Promise<void>;
  /** 测试换掉真上传用。 */
  send?: (sheetId: string, chunk: ExamMediaChunk, part: File) => Promise<ExamMediaUploadResult>;
  /** 测试换掉真通行证、真直传用。 */
  ticket?: (sheetId: string, name: string, size: number) => Promise<ExamMediaTicket>;
  post?: DirectPoster;
}

const AllKinds: MediaKind[] = ["image", "video", "audio"];
const PastedExtension: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp"
};

/** 剪贴板里的图（截图、网页上复制的图）浏览器一律叫它 image.png，粘几张都同名，分不清。 */
const ClipboardName = /^image\.(png|jpe?g|webp)$/i;

/** 截图、复制的图片粘进来常常没有像样的名字（或没有扩展名、都叫 image.png）：照它的类型补一个带时间的。 */
export function namePastedFile(file: File, now = new Date()): File {
  if (mediaKindOf(file.name) && !ClipboardName.test(file.name)) return file;
  const extension = PastedExtension[file.type];
  if (!extension) return file;
  const stamp = `${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
  return new File([file], `粘贴的图片-${stamp}.${extension}`, { type: file.type });
}

export function useComprehensiveUploads(deps: ComprehensiveUploadDeps) {
  const send = deps.send ?? uploadExamAnswerMediaChunk;
  const askTicket = deps.ticket ?? requestExamAnswerMediaTicket;
  const tasks = ref<UploadTask[]>([]);
  const files = new Map<number, File>();
  const cancelled = new Set<number>();
  let nextId = 1;
  let running = false;

  const videoTask = computed(() => tasks.value.find(task => task.target === "video") ?? null);
  const materialTasks = computed(() => tasks.value.filter(task => task.target === "material"));

  function answer(): ExamAnswerValue | undefined {
    const id = deps.questionId();
    return id ? deps.answers.value[id] : undefined;
  }

  function patchTask(id: number, patch: Partial<UploadTask>) {
    tasks.value = tasks.value.map(task => (task.id === id ? { ...task, ...patch } : task));
  }

  function dropTask(id: number) {
    if (!tasks.value.some(task => task.id === id)) return;
    files.delete(id);
    cancelled.delete(id);
    tasks.value = tasks.value.filter(task => task.id !== id);
    deps.uploadingCount.value -= 1;
  }

  function enqueue(target: UploadTask["target"], file: File, kind: MediaKind, replace?: string) {
    const task: UploadTask = {
      id: nextId++,
      target,
      replace,
      name: file.name,
      kind,
      sent: 0,
      total: file.size,
      waiting: true
    };
    files.set(task.id, file);
    tasks.value = [...tasks.value, task];
    deps.uploadingCount.value += 1;
    void pump();
  }

  function canPick() {
    return !deps.paused.value && !deps.stopped() && Boolean(deps.questionId());
  }

  /** 传成片：本机先核种类和大小，再排进队。成片还在传就先别换。 */
  function pickVideo(file: File) {
    if (!canPick()) return;
    if (videoTask.value) {
      message("成片还在传，传完再换（或先取消）。", { type: "warning" });
      return;
    }
    const problem = checkMediaFile(file, ["video"]);
    if (problem) {
      message(problem, { type: "warning" });
      return;
    }
    enqueue("video", file, "video");
  }

  /** 挂自己的素材（一次可以好几份）：本机核种类和大小，连排队的不超过 12 份；不行的说清哪一份、为什么。 */
  function pickMaterials(list: File[]) {
    if (!canPick()) return;
    const have =
      (answer()?.materials?.length ?? 0) + materialTasks.value.filter(task => !task.replace).length;
    let room = MaxAnswerMaterials - have;
    const skipped: string[] = [];
    for (const raw of list) {
      const file = namePastedFile(raw);
      const problem = checkMediaFile(file, AllKinds);
      if (problem) {
        skipped.push(`${file.name}：${problem}`);
        continue;
      }
      if (room <= 0) {
        skipped.push(`${file.name}：自己的素材最多 ${MaxAnswerMaterials} 份`);
        continue;
      }
      room -= 1;
      enqueue("material", file, mediaKindOf(file.name)!);
    }
    if (skipped.length) message(`有 ${skipped.length} 份没传：${skipped.join("；")}`, { type: "warning", duration: 8000 });
  }

  /** 换一份素材：同种类才能换（编号不变，提示词里写的照样对得上）。 */
  function replaceMaterial(url: string, raw: File) {
    if (!canPick()) return;
    const old = answer()?.materials?.find(item => item.url === url);
    if (!old) return;
    const kind = old.kind ?? "image";
    const file = namePastedFile(raw);
    const problem = checkMediaFile(file, [kind]);
    if (problem) {
      message(`换${kindWord(kind)}要换成${kindWord(kind)}（编号才不变）。${problem}`, { type: "warning", duration: 6000 });
      return;
    }
    if (materialTasks.value.some(task => task.replace === url)) return;
    enqueue("material", file, kind, url);
  }

  /** 取消：还在排队的直接拿掉；正在传的传完这一块就停。 */
  function cancel(id: number) {
    const task = tasks.value.find(item => item.id === id);
    if (!task) return;
    cancelled.add(id);
    if (task.waiting) dropTask(id);
  }

  function cancelAll() {
    for (const task of tasks.value) cancel(task.id);
  }

  async function pump() {
    if (running) return;
    running = true;
    try {
      for (;;) {
        if (deps.stopped()) {
          cancelAll();
          return;
        }
        const task = tasks.value.find(item => item.waiting);
        if (!task) return;
        patchTask(task.id, { waiting: false });
        await run(task);
      }
    } finally {
      running = false;
    }
  }

  async function run(task: UploadTask) {
    const file = files.get(task.id);
    const questionId = deps.questionId();
    try {
      if (!file || !questionId) return;
      const result = await uploadMedia(
        file,
        (name, size) => askTicket(deps.sheetId.value, name, size),
        (chunk, part) => send(deps.sheetId.value, chunk, part),
        error => error instanceof ExamApiError,
        (sent, total) => patchTask(task.id, { sent, total }),
        () => cancelled.has(task.id) || deps.stopped(),
        deps.post
      );
      const uploaded: ExamAnswerFile = {
        url: result.url!,
        name: result.name || task.name,
        kind: result.kind ?? task.kind
      };
      // 传上去的视频手上就有一份：存进本机，回看不用再下一遍（examVideoCache.ts）
      if (uploaded.kind === "video") void seedCachedVideo(uploaded.url, file);
      const existing = deps.answers.value[questionId] ?? {};
      if (task.target === "video") {
        deps.setAnswer(questionId, { ...existing, files: [{ ...uploaded, kind: "video" }] });
        message("成片视频传好了", { type: "success" });
        return;
      }
      const list = [...(existing.materials ?? [])];
      const at = task.replace ? list.findIndex(item => item.url === task.replace) : -1;
      if (at >= 0) list[at] = uploaded;
      else list.push(uploaded);
      deps.setAnswer(questionId, { ...existing, materials: list });
      const label =
        materialEntries(deps.questionMaterials(), list).find(entry => entry.mine && entry.url === uploaded.url)
          ?.label ?? "";
      message(at >= 0 ? `${label} 换好了，编号不变` : `传好了：${label}，写提示词时打 @ 就能选`, {
        type: "success"
      });
    } catch (error) {
      if (cancelled.has(task.id) || deps.stopped()) {
        if (!deps.stopped()) message(`已取消上传 ${task.name}`, { type: "info" });
        return;
      }
      const kind = getExamErrorKind(error);
      if (kind === ExamErrorKinds.SheetNotActive) {
        cancelAll();
        await deps.onClosed("考试已结束，文件没传上。");
      } else if (kind === ExamErrorKinds.PaperClosed) {
        cancelAll();
        await deps.onPaperClosed(error);
      } else {
        message(`${task.name} 没传上：${getExamErrorMessage(error)}`, { type: "error", duration: 8000 });
      }
    } finally {
      dropTask(task.id);
    }
  }

  function removeVideo() {
    const id = deps.questionId();
    const existing = answer();
    if (!id || !existing || deps.paused.value) return;
    const rest: ExamAnswerValue = { ...existing };
    delete rest.files;
    deps.setAnswer(id, rest);
  }

  /**
   * 删一份自己的素材：先问一句（说清后面的编号会往前挪、提示词跟着改）；
   * 删了同种类后面的往前挪一号，提示词里的编号一起改，写着这一份的标成〔已删的图片N〕。
   */
  async function removeMaterial(url: string) {
    const id = deps.questionId();
    if (!id || deps.paused.value) return;
    const before = materialEntries(deps.questionMaterials(), answer()?.materials);
    const entry = before.find(item => item.mine && item.url === url);
    const parsed = entry ? parseLabel(entry.label) : null;
    if (!entry || !parsed) return;
    const word = kindWord(entry.kind);
    const later = before.filter(
      item => item.mine && item.kind === entry.kind && (parseLabel(item.label)?.number ?? 0) > parsed.number
    );
    const mentioned = labelsInText(composePromptText(answer()?.prompt)).includes(entry.label);
    const lines = [`删掉 ${entry.label}${entry.name ? `（${entry.name}）` : ""}？`];
    if (later.length) {
      lines.push(`后面的${word}往前挪一号（${later[0].label} 变成 ${entry.label}……），提示词里的编号自动跟着改。`);
    }
    if (mentioned) lines.push(`提示词里写着 ${entry.label} 的地方会标成〔已删的${word}${parsed.number}〕，记得改写。`);
    if (!later.length && !mentioned) lines.push(`想换成别的${word}，点「换」，编号不变。`);
    try {
      await ElMessageBox.confirm(h("p", { style: "margin:0;white-space:pre-line" }, lines.join("\n")), "删掉这份素材", {
        confirmButtonText: "删掉",
        cancelButtonText: "不删",
        type: "warning"
      });
    } catch {
      return;
    }
    const latest = deps.answers.value[id] ?? {};
    const materials = (latest.materials ?? []).filter(item => item.url !== url);
    const next: ExamAnswerValue = { ...latest, materials };
    if (!materials.length) delete next.materials;
    if (latest.prompt) {
      next.prompt = mapPromptText(latest.prompt, text => renumberAfterRemoval(text, entry.kind, parsed.number));
      next.text = composePromptText(next.prompt);
    }
    deps.setAnswer(id, next);
  }

  return {
    tasks,
    videoTask,
    materialTasks,
    pickVideo,
    pickMaterials,
    replaceMaterial,
    removeMaterial,
    removeVideo,
    cancel
  };
}

export type ComprehensiveUploads = ReturnType<typeof useComprehensiveUploads>;

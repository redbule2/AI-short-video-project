// 这里新写的（2026-12-03，旧网站没有）：实战综合题——给一段剧情和素材，考生按三栏提示词格式分块写提示词、再传照它出的成片视频。
// 纯逻辑（不碰页面、不发请求，能单测）：分块的定义、拼整段提示词、粘贴整段自动分块、算没算答、素材编号、分块上传。
// 拼整段提示词和后台 ExamComprehensive.ComposeText 一个规矩（两边测试用同一组例子，拼出来一字不差）。
import type {
  ComprehensivePrompt,
  ComprehensiveShot,
  ExamAnswerFile,
  ExamAnswerValue,
  ExamMediaChunk,
  ExamMediaUploadResult,
  MediaKind
} from "@/api/exam";

/** 一块（生成目标等）、一栏（机位、画面、音效）、几镜的上限：和后台 ExamComprehensive 一样。 */
export const MaxSectionLength = 4000;
export const MaxShotFieldLength = 2000;
export const MaxShots = 30;
/** 题目素材每题最多几份（后台 ExamComprehensive.MaxMaterials）。 */
export const MaxMaterials = 9;

export type SectionKey = "goal" | "refs" | "unused" | "basics" | "subjects" | "keep";
export type ShotKey = keyof ComprehensiveShot;

export interface SectionDef {
  key: SectionKey;
  title: string;
  /** 空着时框里的灰字：该写什么。 */
  hint: string;
  rows: number;
  /** 选填：不写不算缺（未采用素材只在给了素材却没用上时才写）。 */
  optional?: boolean;
}

/** 事件脚本前面的几块，照提示词里的先后（sd25-pe 的结构，加本项目的【基础设定】）。 */
export const HeadSections: SectionDef[] = [
  {
    key: "goal",
    title: "生成目标",
    hint: "一两句把因果说清：谁、在哪、干了什么，最后怎样。",
    rows: 3
  },
  {
    key: "refs",
    title: "参考素材职责",
    hint: "每份素材管什么、不采用什么，一份一句。如：@图片1用于主角的五官和服装，不采用图上的文字和背景。",
    rows: 3
  },
  {
    key: "unused",
    title: "未采用素材",
    hint: "给了却没用上的素材逐个写上。如：@图片3未参与本任务，不用于人物、场景、道具、动作、镜头或声音。",
    rows: 2,
    optional: true
  },
  {
    key: "basics",
    title: "基础设定",
    hint: "影像风格、摄影、光色基调。如：影像风格：真人实拍的古装战争电影……",
    rows: 3
  },
  {
    key: "subjects",
    title: "主体与关系",
    hint: "方向和锚点，谁在哪、长什么样、和谁什么关系；只写画面里看得到的。",
    rows: 4
  }
];

/** 事件脚本后面的几块。 */
export const TailSections: SectionDef[] = [
  {
    key: "keep",
    title: "保持一致",
    hint: "从头到尾不能变的：人物长相服装、数量、方向、位置……",
    rows: 2
  }
];

export const ScriptTitle = "事件脚本";

/** 一镜三栏，栏名和写稿页三栏一样（2026-11-30 定的：台词写进画面，音效单独一栏）。 */
export const ShotFields: { key: ShotKey; label: string; hint: string; rows: number }[] = [
  {
    key: "camera",
    label: "机位/景别/角度",
    hint: "从哪儿拍、朝哪拍、多大景别；镜头动就接着写怎么动",
    rows: 1
  },
  {
    key: "picture",
    label: "画面",
    hint: "开头什么样，接着发生什么，最后停在什么样；台词写在说话那一刻：谁、怎么说：{原话}",
    rows: 3
  },
  {
    key: "sound",
    label: "音效",
    hint: "要听清的声音，写在 < > 里；没有就空着",
    rows: 1
  }
];

export const SoundNoteHint =
  "声音总述（选填）：声音包括……，无背景音乐；画面不显示字幕。";

const TextKeys: (SectionKey | "soundNote")[] = [
  ...HeadSections.map(item => item.key),
  ...TailSections.map(item => item.key),
  "soundNote"
];

// ---------- 读、拼 ----------

/** 换行统一成 \n、去头尾空白（中间的换行和空行照留）。 */
export function cleanText(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
    : "";
}

/** 一栏写了几行：每行去头尾空白、空行不要（和写稿页三栏写回提示词一样）。 */
function lines(value: string): string[] {
  const list = value
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);
  return list.length ? list : [""];
}

interface PromptParts {
  sections: Partial<Record<SectionKey | "soundNote", string>>;
  shots: ComprehensiveShot[];
}

/** 读出有字的各块和有字的镜头（三栏全空的镜头不算）。 */
function readPrompt(prompt: ComprehensivePrompt | null | undefined): PromptParts {
  const sections: PromptParts["sections"] = {};
  const shots: ComprehensiveShot[] = [];
  if (!prompt || typeof prompt !== "object") return { sections, shots };
  for (const key of TextKeys) {
    const text = cleanText(prompt[key]);
    if (text) sections[key] = text;
  }
  for (const raw of Array.isArray(prompt.shots) ? prompt.shots : []) {
    if (!raw || typeof raw !== "object") continue;
    const shot: ComprehensiveShot = {};
    for (const field of ShotFields) {
      const text = cleanText(raw[field.key]);
      if (text) shot[field.key] = text;
    }
    if (Object.keys(shot).length) shots.push(shot);
  }
  return { sections, shots };
}

/**
 * 把分块拼成整段提示词（拿去即梦出片、复制、AI 阅卷都用这一份）：
 * 【标题】下一行起是这一块的字，块和块之间空一行；事件脚本里「镜头N：」独占一行，
 * 下面一栏一行「栏名：字」（一栏写了几行，后面几行照原样接着），最后接声音总述。空块、空栏不写。
 */
export function composePromptText(prompt: ComprehensivePrompt | null | undefined): string {
  const { sections, shots } = readPrompt(prompt);
  const blocks: string[] = [];
  for (const section of HeadSections) {
    const text = sections[section.key];
    if (text) blocks.push(`【${section.title}】\n${text}`);
  }
  const script: string[] = [];
  shots.forEach((shot, index) => {
    script.push(`镜头${index + 1}：`);
    for (const field of ShotFields) {
      const value = shot[field.key];
      if (!value) continue;
      const [first, ...rest] = lines(value);
      script.push(`${field.label}：${first}`, ...rest);
    }
  });
  if (sections.soundNote) script.push(...lines(sections.soundNote));
  if (script.length) blocks.push(`【${ScriptTitle}】\n${script.join("\n")}`);
  for (const section of TailSections) {
    const text = sections[section.key];
    if (text) blocks.push(`【${section.title}】\n${text}`);
  }
  return blocks.join("\n\n");
}

/** 算不算答了：任何一块、任何一栏有字，或者传了成片（和后台 ExamComprehensive.IsAnswered 一样）。 */
export function isComprehensiveAnswered(value: ExamAnswerValue | null | undefined): boolean {
  if (!value) return false;
  if ((value.files?.length ?? 0) > 0) return true;
  const { sections, shots } = readPrompt(value.prompt);
  return Object.keys(sections).length > 0 || shots.length > 0;
}

/** 这一块写了没有（目录上打勾用）。script = 事件脚本（有一镜写了字、或写了声音总述）。 */
export function sectionFilled(
  prompt: ComprehensivePrompt | null | undefined,
  key: SectionKey | "script"
): boolean {
  const { sections, shots } = readPrompt(prompt);
  if (key === "script") return shots.length > 0 || Boolean(sections.soundNote);
  return Boolean(sections[key]);
}

/** 还没写的块（选填的不算）：交卷前提醒用。 */
export function missingSections(prompt: ComprehensivePrompt | null | undefined): string[] {
  const missing: string[] = [];
  for (const section of HeadSections) {
    if (!section.optional && !sectionFilled(prompt, section.key)) missing.push(section.title);
  }
  if (!sectionFilled(prompt, "script")) missing.push(ScriptTitle);
  for (const section of TailSections) {
    if (!section.optional && !sectionFilled(prompt, section.key)) missing.push(section.title);
  }
  return missing;
}

/** 写了几镜（三栏有一栏有字就算）。 */
export function filledShotCount(prompt: ComprehensivePrompt | null | undefined): number {
  return readPrompt(prompt).shots.length;
}

// ---------- 粘贴整段，自动分块 ----------

const SectionByTitle: Record<string, SectionKey | "script"> = {
  生成目标: "goal",
  参考素材职责: "refs",
  素材职责: "refs",
  未采用素材: "unused",
  基础设定: "basics",
  主体与关系: "subjects",
  事件脚本: "script",
  分镜: "script",
  保持一致: "keep"
};
const HeadingLine = /^\s*【([^】]{1,20})】\s*(.*)$/;
const ShotLine = /^\s*镜头\s*[0-9０-９]+\s*[：:｜|]?\s*(.*)$/;
const FieldLine = /^\s*([^：:\s]{1,10})\s*[：:]\s*(.*)$/;
/** 栏名 → 三栏里的哪一栏（老分区的栏名也认，归到最近的一栏，字一个不丢）。 */
const FieldByLabel: Record<string, ShotKey> = {
  "机位/景别/角度": "camera",
  机位: "camera",
  景别: "camera",
  镜头: "camera",
  画面: "picture",
  画面构图: "picture",
  本镜调用: "picture",
  进入状态: "picture",
  "动作/表情": "picture",
  台词: "picture",
  退出状态: "picture",
  切点: "picture",
  音效: "sound",
  环境音: "sound"
};
const SoundNoteLine = /^\s*(声音包括|整体声音|全片声音|无背景音乐|画面不显示字幕)/;

function append(base: string | undefined, line: string) {
  return base ? `${base}\n${line}` : line;
}

/** 事件脚本那一块的字 → 一镜一镜三栏 + 声音总述。 */
function parseScript(body: string[]): { shots: ComprehensiveShot[]; soundNote: string } {
  const shots: ComprehensiveShot[] = [];
  let soundNote = "";
  let field: ShotKey | "soundNote" | null = null;
  const current = () => {
    if (!shots.length) shots.push({});
    return shots[shots.length - 1];
  };
  for (const raw of body) {
    const line = raw.trim();
    if (!line) continue;
    const shot = ShotLine.exec(line);
    if (shot) {
      shots.push({});
      field = null;
      const rest = shot[1].trim();
      if (!rest) continue;
      const labelled = FieldLine.exec(rest);
      const key = labelled ? FieldByLabel[labelled[1]] : undefined;
      if (labelled && key) {
        field = key;
        current()[key] = append(current()[key], labelled[2].trim());
      } else {
        // 「镜头1：0-2秒，首帧参考@图片2。」这种接在镜头号后面的话，算机位那一栏
        field = "camera";
        current().camera = append(current().camera, rest);
      }
      continue;
    }
    if (SoundNoteLine.test(line)) {
      field = "soundNote";
      soundNote = append(soundNote, line);
      continue;
    }
    const labelled = FieldLine.exec(line);
    const key = labelled ? FieldByLabel[labelled[1]] : undefined;
    if (labelled && key) {
      field = key;
      const value = labelled[2].trim();
      // 老分区里「台词：{…}」并进画面时把栏名留下，读的人知道是台词
      const kept = ["台词", "动作/表情", "环境音"].includes(labelled[1])
        ? `${labelled[1]}：${value}`
        : value;
      if (kept) current()[key] = append(current()[key], kept);
      continue;
    }
    if (field === "soundNote") {
      soundNote = append(soundNote, line);
    } else {
      const target: ShotKey = field ?? "picture";
      field = target;
      current()[target] = append(current()[target], line);
    }
  }
  return { shots: shots.filter(shot => Object.keys(shot).length), soundNote };
}

/**
 * 粘贴整段提示词，自动分到各块（考生在别处写好的、从即梦里拷回来的）。
 * 认【生成目标】这种标题；不认的标题连同它下面的字并进上一块（一个字不丢）；
 * 一个标题都没有：有「镜头N：」的当事件脚本，不然整段当生成目标。
 */
export function parsePromptText(text: string): ComprehensivePrompt {
  const all = String(text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const bodies: Partial<Record<SectionKey | "script", string[]>> = {};
  let at: SectionKey | "script" | null = null;
  const before: string[] = [];
  for (const line of all) {
    const heading = HeadingLine.exec(line);
    const key = heading ? SectionByTitle[heading[1].trim()] : undefined;
    if (heading && key) {
      at = key;
      bodies[key] = bodies[key] ?? [];
      if (heading[2].trim()) bodies[key]!.push(heading[2]);
      continue;
    }
    if (at) bodies[at]!.push(line);
    else before.push(line);
  }
  if (before.some(line => line.trim())) {
    const target =
      !at && before.some(line => ShotLine.test(line)) ? "script" : "goal";
    bodies[target] = [...before, ...(bodies[target] ?? [])];
  }
  const prompt: ComprehensivePrompt = {};
  for (const key of [...HeadSections, ...TailSections].map(item => item.key)) {
    const value = cleanText((bodies[key] ?? []).join("\n"));
    if (value) prompt[key] = value;
  }
  if (bodies.script) {
    const { shots, soundNote } = parseScript(bodies.script);
    if (shots.length) prompt.shots = shots.map(shot => ({ ...shot }));
    if (cleanText(soundNote)) prompt.soundNote = cleanText(soundNote);
  }
  return prompt;
}

/** 字数（整段拼出来有多长；即梦的提示词框有字数上限，写的时候心里有数）。 */
export function promptLength(prompt: ComprehensivePrompt | null | undefined): number {
  return composePromptText(prompt).length;
}

// ---------- 素材 ----------

const KindWord: Record<MediaKind, string> = { image: "图片", video: "视频", audio: "音频" };

/** 素材编号：按种类各自从 1 数（@图片1、@视频1、@音频1），考生写「参考素材职责」照这个叫。 */
export function materialLabels(items: ExamAnswerFile[] | null | undefined): string[] {
  const counter: Record<MediaKind, number> = { image: 0, video: 0, audio: 0 };
  return (items ?? []).map(item => {
    const kind = item.kind ?? "image";
    counter[kind] += 1;
    return `@${KindWord[kind]}${counter[kind]}`;
  });
}

export function kindWord(kind: MediaKind | null | undefined) {
  return KindWord[kind ?? "image"];
}

// ---------- 分块上传 ----------

/** 一块多大（后台 ExamMediaFiles.ChunkBytes；预算 backend.exam.mediaUpload.chunkBytesMax）。 */
export const ChunkBytes = 2 * 1024 * 1024;
/** 各种文件的大小上限（后台 ExamMediaFiles）。 */
export const MediaBytesMax: Record<MediaKind, number> = {
  image: 10 * 1024 * 1024,
  video: 100 * 1024 * 1024,
  audio: 30 * 1024 * 1024
};
const KindByExtension: Record<string, MediaKind> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  mp4: "video",
  mov: "video",
  webm: "video",
  mp3: "audio",
  wav: "audio",
  m4a: "audio"
};
export const MaterialAccept =
  ".png,.jpg,.jpeg,.webp,.mp4,.mov,.webm,.mp3,.wav,.m4a,image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm,audio/mpeg,audio/wav,audio/x-m4a,audio/mp4";
export const VideoAccept = ".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm";

/** 看扩展名是哪种（不收的给 null；后台还会核文件头）。 */
export function mediaKindOf(name: string): MediaKind | null {
  const match = /\.([a-z0-9]+)$/i.exec(String(name ?? ""));
  return match ? (KindByExtension[match[1].toLowerCase()] ?? null) : null;
}

/** 选好文件先在本机核一遍种类和大小，不让人白传；没问题给 null，有问题给一句话。 */
export function checkMediaFile(file: { name: string; size: number }, kinds: MediaKind[]): string | null {
  const kind = mediaKindOf(file.name);
  if (!kind || !kinds.includes(kind)) {
    const words = kinds.map(item =>
      item === "image" ? "图片 png/jpg/webp" : item === "video" ? "视频 mp4/mov/webm" : "音频 mp3/wav/m4a"
    );
    return `只收${words.join("、")}。`;
  }
  if (file.size <= 0) return "文件是空的。";
  if (file.size > MediaBytesMax[kind]) {
    return `${KindWord[kind]}大小须在 ${MediaBytesMax[kind] / 1024 / 1024}MB 以内。`;
  }
  return null;
}

export function formatBytes(bytes: number | null | undefined): string {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)}MB`;
  if (value >= 1024) return `${Math.round(value / 1024)}KB`;
  return `${value}B`;
}

function newUploadId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export type ChunkSender = (chunk: ExamMediaChunk, part: File) => Promise<ExamMediaUploadResult>;

/** 业务上被拒（种类不对、卷已撤回、考试结束……）的错误：重试也没用，直接报。 */
export type IsFinalError = (error: unknown) => boolean;

const RetryDelaysMs = [1500, 4000];

/**
 * 分块上传一个文件：一块 2MB 一个请求、顺序传（峰值并发 1），每块断网自动重试两回；
 * 业务上被拒（isFinal）直接抛。onProgress(已传字节, 总字节)。cancelled() 为真就在块之间停下（抛「已取消」）。
 * 请求数 = ceil(文件字节 / 2MB)（预算 frontend.exam.mediaUpload.requestsPerChunk）。
 */
export async function uploadInChunks(
  file: File,
  send: ChunkSender,
  isFinal: IsFinalError,
  onProgress?: (sent: number, total: number) => void,
  cancelled?: () => boolean,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))
): Promise<ExamMediaUploadResult> {
  const count = Math.max(1, Math.ceil(file.size / ChunkBytes));
  const upload = newUploadId();
  let last: ExamMediaUploadResult | null = null;
  onProgress?.(0, file.size);
  for (let index = 0; index < count; index++) {
    if (cancelled?.()) throw new Error("已取消上传");
    const start = index * ChunkBytes;
    const part = new File([file.slice(start, Math.min(file.size, start + ChunkBytes))], file.name, {
      type: file.type
    });
    const chunk: ExamMediaChunk = { upload, index, count, size: file.size, name: file.name };
    for (let attempt = 0; ; attempt++) {
      try {
        last = await send(chunk, part);
        break;
      } catch (error) {
        if (isFinal(error) || attempt >= RetryDelaysMs.length || cancelled?.()) throw error;
        await wait(RetryDelaysMs[attempt]);
      }
    }
    onProgress?.(Math.min(file.size, start + part.size), file.size);
  }
  if (!last?.done || !last.url) throw new Error("文件没传完，请重新上传。");
  return last;
}

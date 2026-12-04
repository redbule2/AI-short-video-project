<script setup lang="ts">
// 这里新写的（2026-12-03）：实战综合题的答题卷面——写提示词。两种写法（12-04 他定：考生的格式不一定照我们的，什么格式都要收）：
// 分块写：照三栏提示词格式一块一个框——生成目标、参考素材职责、未采用素材（选填）、基础设定、主体与关系、
//         事件脚本（一镜三栏 + 声音总述）、保持一致；框里灰字写着这一块该写什么；事件脚本一镜一张卡，能加、删、挪、复制。
// 整段写：一个大框，什么格式都行，原文原样保存。两种写法随时换（换的时候字带过去）。
// 顶上一排（往下翻也贴在顶上）：换写法、复制整段、素材编号（点了插到光标处）。任何一个框里打 @ 都能弹素材选（和即梦一样）；
// 复制的图片在框里 Ctrl+V、或把文件拖进框，就挂进「我的素材」。
import { computed, nextTick, ref } from "vue";
import { ElMessageBox } from "element-plus";
import type { ComprehensivePrompt, ComprehensiveShot, ExamAnswerFile } from "@/api/exam";
import ExamCopyAnswerButton from "@/features/exam/components/ExamCopyAnswerButton.vue";
import ComprehensiveMentionMenu from "@/features/exam/components/ComprehensiveMentionMenu.vue";
import {
  HeadSections,
  MaxFreeLength,
  MaxSectionLength,
  MaxShotFieldLength,
  MaxShots,
  ScriptTitle,
  ShotFields,
  SoundNoteHint,
  TailSections,
  cleanText,
  composePromptText,
  looksLikeBlocks,
  materialEntries,
  parsePromptText,
  promptMode,
  switchPromptMode,
  unknownLabels,
  unusedLabels,
  type PromptMode,
  type SectionDef,
  type ShotKey
} from "@/features/exam/comprehensive";
import { useMentionPicker, type MentionTarget } from "@/features/exam/useMentionPicker";
import "./comprehensive.css";

defineOptions({ name: "ComprehensivePromptEditor" });

const props = defineProps<{
  modelValue: ComprehensivePrompt | null | undefined;
  disabled?: boolean;
  /** 题目素材。 */
  materials?: ExamAnswerFile[] | null;
  /** 考生自己挂的素材（编号接在题目素材后面）。 */
  mine?: ExamAnswerFile[] | null;
}>();
const emit = defineEmits<{
  "update:modelValue": [value: ComprehensivePrompt];
  /** 框里粘贴了图片、拖进了文件：挂进「我的素材」。 */
  files: [files: File[]];
}>();

const model = computed<ComprehensivePrompt>(() => props.modelValue ?? {});
const mode = computed<PromptMode>(() => promptMode(model.value));
/** 事件脚本至少摆一镜（空的也摆，写了字才算数）。 */
const shots = computed<ComprehensiveShot[]>(() =>
  model.value.shots?.length ? model.value.shots : [{}]
);
const fullText = computed(() => composePromptText(model.value));
const entries = computed(() => materialEntries(props.materials, props.mine));
const unknown = computed(() => unknownLabels(fullText.value, entries.value));
const unused = computed(() => (fullText.value ? unusedLabels(fullText.value, entries.value) : []));
/** 没提到的素材：题目给的用不上要写一句不采用；自己挂的用不上删掉就行。 */
const unusedTip = computed(() => {
  const mine = new Set(entries.value.filter(entry => entry.mine).map(entry => entry.label));
  const given = unused.value.filter(label => !mine.has(label));
  const own = unused.value.filter(label => mine.has(label));
  const parts = [
    ...(given.length ? [`题目素材 ${given.join("、")}（用不上的写一句不采用）`] : []),
    ...(own.length ? [`自己挂的 ${own.join("、")}（用不上的删掉就行）`] : [])
  ];
  return parts.length ? `还没提到：${parts.join("；")}。` : "";
});

const Numbers = ["一", "二", "三", "四", "五", "六", "七", "八", "九"];
/** 块号：事件脚本排在前面几块后面、保持一致前面。 */
const scriptNo = Numbers[HeadSections.length];
const tailNo = (index: number) => Numbers[HeadSections.length + 1 + index];

const FreeHint =
  "把你在即梦里用的整段提示词原样粘进来，或者直接在这里写——什么格式都行：分镜头写、一段话写、带不带标题都可以。\n" +
  "打 @ 选素材；复制的图片在这里按 Ctrl+V，会挂进下面的「我的素材」。";

function patch(next: ComprehensivePrompt) {
  emit("update:modelValue", next);
}

function sectionValue(key: SectionDef["key"] | "soundNote") {
  return model.value[key] ?? "";
}

function setSection(key: SectionDef["key"] | "soundNote", value: string) {
  patch({ ...model.value, [key]: value });
}

function setFree(value: string) {
  patch({ ...model.value, mode: "free", free: value });
}

function setShot(index: number, key: ShotKey, value: string) {
  const next = shots.value.map(shot => ({ ...shot }));
  next[index] = { ...next[index], [key]: value };
  patch({ ...model.value, shots: next });
}

const root = ref<HTMLElement | null>(null);

function focusShot(index: number) {
  void nextTick(() => {
    root.value
      ?.querySelector<HTMLTextAreaElement>(`[data-shot="${index}"] textarea`)
      ?.focus();
  });
}

function addShot(after?: number) {
  if (shots.value.length >= MaxShots) return;
  const next = shots.value.map(shot => ({ ...shot }));
  const at = after === undefined ? next.length : after + 1;
  next.splice(at, 0, {});
  patch({ ...model.value, shots: next });
  focusShot(at);
}

function duplicateShot(index: number) {
  if (shots.value.length >= MaxShots) return;
  const next = shots.value.map(shot => ({ ...shot }));
  next.splice(index + 1, 0, { ...next[index] });
  patch({ ...model.value, shots: next });
  focusShot(index + 1);
}

function moveShot(index: number, step: -1 | 1) {
  const target = index + step;
  if (target < 0 || target >= shots.value.length) return;
  const next = shots.value.map(shot => ({ ...shot }));
  [next[index], next[target]] = [next[target], next[index]];
  patch({ ...model.value, shots: next });
  focusShot(target);
}

function shotHasWords(shot: ComprehensiveShot) {
  return ShotFields.some(field => cleanText(shot[field.key]));
}

async function removeShot(index: number) {
  if (shotHasWords(shots.value[index])) {
    try {
      await ElMessageBox.confirm(`删掉镜头${index + 1}？这一镜写的字一起删掉。`, "删除这一镜", {
        confirmButtonText: "删除",
        cancelButtonText: "取消",
        type: "warning"
      });
    } catch {
      return;
    }
  }
  const next = shots.value.filter((_, i) => i !== index).map(shot => ({ ...shot }));
  patch({ ...model.value, shots: next });
}

// ---------- 两种写法 ----------

function focusFirstBox() {
  void nextTick(() =>
    root.value?.querySelector<HTMLTextAreaElement>(".cz-block textarea")?.focus({ preventScroll: true })
  );
}

/** 换写法：分块 → 整段一字不丢；整段 → 分块先说清会怎么拆。 */
async function changeMode(to: PromptMode) {
  if (props.disabled || to === mode.value) return;
  const free = cleanText(model.value.free);
  if (to === "blocks" && free) {
    const tip = looksLikeBlocks(free)
      ? "照【标题】和「镜头N：」把整段拆进各块；认不出的字并进相邻那块，一个字不丢。拆完再换回整段写，会多出【标题】和栏名。"
      : "这段里没有【生成目标】这类标题，也没有「镜头N：」，拆进分块只会整段放进「生成目标」。还换吗？";
    try {
      await ElMessageBox.confirm(tip, "换成分块写", {
        confirmButtonText: "换",
        cancelButtonText: "不换",
        type: "warning"
      });
    } catch {
      return;
    }
  }
  patch(switchPromptMode(model.value, to));
  focusFirstBox();
}

// ---------- 粘贴整段（分块写用） ----------

async function pasteWhole() {
  let text = "";
  try {
    const result = await ElMessageBox.prompt(
      "在别处写好的整段提示词粘进来（带【生成目标】【事件脚本】这些标题最好），按标题和「镜头N：」自动分到各块。",
      "粘贴整段，自动分块",
      {
        inputType: "textarea",
        inputPlaceholder: "【生成目标】\n……\n\n【事件脚本】\n镜头1：\n机位/景别/角度：……\n画面：……\n音效：……",
        confirmButtonText: "分好",
        cancelButtonText: "取消",
        customClass: "cz-paste-box",
        inputValidator: value => (value?.trim() ? true : "先把整段粘进来")
      }
    );
    text = result.value;
  } catch {
    return;
  }
  if (!looksLikeBlocks(text)) {
    // 不是我们的格式：别硬拆，问一句要不要原样放进整段写
    try {
      await ElMessageBox.confirm(
        "这段里没认出【生成目标】这类标题，也没有「镜头N：」。原样放进「整段写」（什么格式都行），还是硬拆进分块（整段会进「生成目标」）？",
        "不是分块的格式",
        {
          confirmButtonText: "原样放进整段写",
          cancelButtonText: "硬拆进分块",
          distinguishCancelAndClose: true,
          type: "info"
        }
      );
      await replaceAll({ mode: "free", free: text });
      return;
    } catch (action) {
      if (action !== "cancel") return;
    }
  }
  await replaceAll({ ...parsePromptText(text), mode: "blocks" });
}

/** 换掉已经写的（先问一句；成片视频、素材不动）。 */
async function replaceAll(next: ComprehensivePrompt) {
  if (fullText.value) {
    try {
      await ElMessageBox.confirm("会换掉你已经写的提示词（成片视频、素材不动）。确定？", "换掉已经写的", {
        confirmButtonText: "换掉",
        cancelButtonText: "不换",
        type: "warning"
      });
    } catch {
      return;
    }
  }
  patch(next);
}

// ---------- 素材编号插到光标处、打 @ 弹素材 ----------

let lastField: MentionTarget | null = null;
const mention = useMentionPicker({ root, entries, disabled: () => Boolean(props.disabled) });

function target(event: Event, apply: (value: string) => void): MentionTarget {
  return { el: event.target as HTMLTextAreaElement, apply };
}

function remember(event: FocusEvent, apply: (value: string) => void) {
  lastField = target(event, apply);
}

/** 框里打字：写回作答，再看是不是在打 @。 */
function onInput(event: Event, apply: (value: string) => void) {
  apply((event.target as HTMLTextAreaElement).value);
  mention.refresh(target(event, apply));
}

function onCaret(event: Event, apply: (value: string) => void) {
  if (event instanceof KeyboardEvent && !event.key.startsWith("Arrow") && !["Home", "End"].includes(event.key)) return;
  mention.refresh(target(event, apply));
}

/** 粘贴：剪贴板里只有图片（截图、复制的图）就挂进「我的素材」；有字照常粘字。 */
function onPaste(event: ClipboardEvent) {
  const data = event.clipboardData;
  if (!data || props.disabled) return;
  const images = Array.from(data.files ?? []).filter(file => file.type.startsWith("image/"));
  if (!images.length || data.getData("text/plain")) return;
  event.preventDefault();
  emit("files", images);
}

function onDragOver(event: DragEvent) {
  if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
}

/** 把文件拖进框里：挂进「我的素材」（不然浏览器会把文件打开）。 */
function onDrop(event: DragEvent) {
  const list = Array.from(event.dataTransfer?.files ?? []);
  if (!list.length) return;
  event.preventDefault();
  if (!props.disabled) emit("files", list);
}

/** 点素材编号：插到光标处（还没点过哪个框：分块写插到参考素材职责末尾，整段写插到末尾）。 */
function insertLabel(label: string) {
  if (props.disabled) return;
  if (!lastField || !lastField.el.isConnected) {
    if (mode.value === "free") {
      const current = model.value.free ?? "";
      setFree(current ? `${current}${label}` : label);
    } else {
      const current = sectionValue("refs");
      setSection("refs", current ? `${current}${label}` : label);
    }
    return;
  }
  const { el, apply } = lastField;
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  const value = el.value.slice(0, start) + label + el.value.slice(end);
  apply(value);
  void nextTick(() => {
    el.focus();
    el.setSelectionRange(start + label.length, start + label.length);
  });
}

defineExpose({ insertLabel });

function countText(value: string | undefined, max: number) {
  const length = (value ?? "").length;
  return length ? `${length} / ${max}` : "";
}
</script>

<template>
  <div ref="root" class="cz-editor">
    <div class="cz-mode" role="tablist" aria-label="提示词怎么写">
      <button
        type="button"
        role="tab"
        :aria-selected="mode === 'blocks'"
        :class="{ 'is-on': mode === 'blocks' }"
        :disabled="disabled"
        @click="changeMode('blocks')"
      >
        分块写<small>照课上的格式，一块一个框</small>
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="mode === 'free'"
        :class="{ 'is-on': mode === 'free' }"
        :disabled="disabled"
        @click="changeMode('free')"
      >
        整段写<small>什么格式都行，原样保存</small>
      </button>
    </div>
    <p v-if="mode === 'blocks'" class="cz-paste-row">
      <span>在别处写好了？</span>
      <button
        type="button"
        class="exam-btn is-ghost is-small"
        :disabled="disabled"
        title="在别处写好的整段提示词粘进来，自动分到各块"
        @click="pasteWhole"
      >
        粘贴整段，自动分块
      </button>
    </p>

    <!-- 往下翻也贴在顶上的一条（矮，别挡字）：插入素材编号、复制整段；编号对不上的红字也摆这里，写到哪都看得见 -->
    <div class="cz-toolbar">
      <div v-if="entries.length" class="cz-insert">
        <span title="点编号插到光标处；在框里打 @ 也能选">插入素材（或打 @）：</span>
        <button
          v-for="entry in entries"
          :key="entry.label"
          type="button"
          class="cz-tag"
          :class="{ 'is-mine': entry.mine }"
          :disabled="disabled"
          :title="`把 ${entry.label}${entry.name ? `（${entry.name}）` : ''} 插到光标处`"
          @mousedown.prevent
          @click="insertLabel(entry.label)"
        >
          {{ entry.label }}
        </button>
      </div>
      <div class="cz-tools">
        <ExamCopyAnswerButton
          :text="fullText"
          subject="整段提示词"
          label="复制整段提示词"
        />
        <span class="cz-tools-count exam-mono">整段 {{ fullText.length }} 字</span>
      </div>
      <p v-if="unknown.length" class="cz-check is-warn" role="status">
        提示词里的 {{ unknown.join("、") }} 找不到对应的素材，看看编号写对没有。
      </p>
    </div>

    <section v-if="mode === 'free'" id="cz-sec-free" class="cz-block">
      <header class="cz-block-head">
        <span class="cz-block-no">一、</span>
        <h3 class="cz-block-title">提示词</h3>
        <span class="cz-block-optional">整段写 · 什么格式都行，原样保存</span>
        <span
          class="cz-block-count"
          :class="{ 'is-full': (model.free ?? '').length >= MaxFreeLength }"
          >{{ countText(model.free, MaxFreeLength) }}</span
        >
      </header>
      <textarea
        class="cz-text cz-free"
        :style="{ '--rows': 14 }"
        aria-label="提示词（整段写）"
        :placeholder="FreeHint"
        :maxlength="MaxFreeLength"
        :disabled="disabled"
        :value="model.free ?? ''"
        @focus="remember($event, setFree)"
        @input="onInput($event, setFree)"
        @click="onCaret($event, setFree)"
        @keyup="onCaret($event, setFree)"
        @keydown="mention.onKeydown"
        @blur="mention.close()"
        @compositionstart="mention.onComposition($event, target($event, setFree))"
        @compositionend="mention.onComposition($event, target($event, setFree))"
        @paste="onPaste"
        @dragover="onDragOver"
        @drop="onDrop"
      />
    </section>

    <template v-else>
      <section
        v-for="(section, index) in HeadSections"
        :id="`cz-sec-${section.key}`"
        :key="section.key"
        class="cz-block"
      >
        <header class="cz-block-head">
          <span class="cz-block-no">{{ Numbers[index] }}、</span>
          <h3 class="cz-block-title">{{ section.title }}</h3>
          <span v-if="section.optional" class="cz-block-optional">选填</span>
          <span
            class="cz-block-count"
            :class="{ 'is-full': sectionValue(section.key).length >= MaxSectionLength }"
            >{{ countText(sectionValue(section.key), MaxSectionLength) }}</span
          >
        </header>
        <textarea
          class="cz-text"
          :style="{ '--rows': section.rows }"
          :aria-label="section.title"
          :placeholder="section.hint"
          :maxlength="MaxSectionLength"
          :disabled="disabled"
          :value="sectionValue(section.key)"
          @focus="remember($event, value => setSection(section.key, value))"
          @input="onInput($event, value => setSection(section.key, value))"
          @click="onCaret($event, value => setSection(section.key, value))"
          @keyup="onCaret($event, value => setSection(section.key, value))"
          @keydown="mention.onKeydown"
          @blur="mention.close()"
          @compositionstart="mention.onComposition($event, target($event, value => setSection(section.key, value)))"
          @compositionend="mention.onComposition($event, target($event, value => setSection(section.key, value)))"
          @paste="onPaste"
          @dragover="onDragOver"
          @drop="onDrop"
        />
      </section>

      <section id="cz-sec-script" class="cz-block">
        <header class="cz-block-head">
          <span class="cz-block-no">{{ scriptNo }}、</span>
          <h3 class="cz-block-title">{{ ScriptTitle }}</h3>
          <span class="cz-block-optional">一镜三栏：机位/景别/角度、画面（台词写进画面）、音效</span>
          <span class="cz-block-count">共 {{ shots.length }} 镜</span>
        </header>
        <div class="cz-shots">
          <div
            v-for="(shot, index) in shots"
            :key="index"
            class="cz-shot"
            :data-shot="index"
          >
            <div class="cz-shot-head">
              <span class="cz-shot-no">镜头{{ index + 1 }}</span>
              <span class="cz-shot-tools">
                <button
                  type="button"
                  class="cz-icon-btn"
                  :disabled="disabled || index === 0"
                  title="往前挪一镜"
                  @click="moveShot(index, -1)"
                >
                  ↑ 上移
                </button>
                <button
                  type="button"
                  class="cz-icon-btn"
                  :disabled="disabled || index === shots.length - 1"
                  title="往后挪一镜"
                  @click="moveShot(index, 1)"
                >
                  ↓ 下移
                </button>
                <button
                  type="button"
                  class="cz-icon-btn"
                  :disabled="disabled || shots.length >= MaxShots"
                  title="照这一镜复制一镜，放在它后面"
                  @click="duplicateShot(index)"
                >
                  复制
                </button>
                <button
                  type="button"
                  class="cz-icon-btn"
                  :disabled="disabled || shots.length >= MaxShots"
                  title="在这一镜后面插一镜"
                  @click="addShot(index)"
                >
                  ＋ 插一镜
                </button>
                <button
                  type="button"
                  class="cz-icon-btn is-danger"
                  :disabled="disabled || (shots.length === 1 && !shotHasWords(shot))"
                  title="删掉这一镜"
                  @click="removeShot(index)"
                >
                  删除
                </button>
              </span>
            </div>
            <label v-for="field in ShotFields" :key="field.key" class="cz-field">
              <span class="cz-field-label">{{ field.label }}</span>
              <textarea
                class="cz-text"
                :style="{ '--rows': field.rows }"
                :aria-label="`镜头${index + 1} ${field.label}`"
                :placeholder="field.hint"
                :maxlength="MaxShotFieldLength"
                :disabled="disabled"
                :value="shot[field.key] ?? ''"
                @focus="remember($event, value => setShot(index, field.key, value))"
                @input="onInput($event, value => setShot(index, field.key, value))"
                @click="onCaret($event, value => setShot(index, field.key, value))"
                @keyup="onCaret($event, value => setShot(index, field.key, value))"
                @keydown="mention.onKeydown"
                @blur="mention.close()"
                @compositionstart="mention.onComposition($event, target($event, value => setShot(index, field.key, value)))"
                @compositionend="mention.onComposition($event, target($event, value => setShot(index, field.key, value)))"
                @paste="onPaste"
                @dragover="onDragOver"
                @drop="onDrop"
              />
            </label>
          </div>
        </div>
        <button
          type="button"
          class="exam-btn is-ghost is-small cz-add-shot"
          :disabled="disabled || shots.length >= MaxShots"
          @click="addShot()"
        >
          ＋ 加一镜
        </button>
        <textarea
          class="cz-text cz-sound-note"
          :style="{ '--rows': 1 }"
          aria-label="声音总述"
          :placeholder="SoundNoteHint"
          :maxlength="MaxSectionLength"
          :disabled="disabled"
          :value="sectionValue('soundNote')"
          @focus="remember($event, value => setSection('soundNote', value))"
          @input="onInput($event, value => setSection('soundNote', value))"
          @click="onCaret($event, value => setSection('soundNote', value))"
          @keyup="onCaret($event, value => setSection('soundNote', value))"
          @keydown="mention.onKeydown"
          @blur="mention.close()"
          @compositionstart="mention.onComposition($event, target($event, value => setSection('soundNote', value)))"
          @compositionend="mention.onComposition($event, target($event, value => setSection('soundNote', value)))"
          @paste="onPaste"
          @dragover="onDragOver"
          @drop="onDrop"
        />
      </section>

      <section
        v-for="(section, index) in TailSections"
        :id="`cz-sec-${section.key}`"
        :key="section.key"
        class="cz-block"
      >
        <header class="cz-block-head">
          <span class="cz-block-no">{{ tailNo(index) }}、</span>
          <h3 class="cz-block-title">{{ section.title }}</h3>
          <span
            class="cz-block-count"
            :class="{ 'is-full': sectionValue(section.key).length >= MaxSectionLength }"
            >{{ countText(sectionValue(section.key), MaxSectionLength) }}</span
          >
        </header>
        <textarea
          class="cz-text"
          :style="{ '--rows': section.rows }"
          :aria-label="section.title"
          :placeholder="section.hint"
          :maxlength="MaxSectionLength"
          :disabled="disabled"
          :value="sectionValue(section.key)"
          @focus="remember($event, value => setSection(section.key, value))"
          @input="onInput($event, value => setSection(section.key, value))"
          @click="onCaret($event, value => setSection(section.key, value))"
          @keyup="onCaret($event, value => setSection(section.key, value))"
          @keydown="mention.onKeydown"
          @blur="mention.close()"
          @compositionstart="mention.onComposition($event, target($event, value => setSection(section.key, value)))"
          @compositionend="mention.onComposition($event, target($event, value => setSection(section.key, value)))"
          @paste="onPaste"
          @dragover="onDragOver"
          @drop="onDrop"
        />
      </section>
    </template>

    <p v-if="unusedTip" class="cz-check">{{ unusedTip }}</p>

    <ComprehensiveMentionMenu
      v-if="mention.state.open"
      :items="mention.items.value"
      :active="mention.state.index"
      :left="mention.state.left"
      :top="mention.state.top"
      @pick="mention.pick"
      @hover="index => (mention.state.index = index)"
    />
  </div>
</template>

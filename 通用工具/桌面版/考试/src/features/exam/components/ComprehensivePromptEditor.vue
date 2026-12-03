<script setup lang="ts">
// 这里新写的（2026-12-03）：实战综合题的答题卷面——照三栏提示词格式一块一块写：
// 生成目标、参考素材职责、未采用素材（选填）、基础设定、主体与关系、事件脚本（一镜三栏 + 声音总述）、保持一致。
// 一块一个框，框里灰字写着这一块该写什么；事件脚本一镜一张卡，能加、删、挪、复制一镜；
// 顶上一排：在别处写好的整段粘进来自动分块、复制整段拿去即梦出片、把素材编号插到光标处。
import { computed, nextTick, ref } from "vue";
import { ElMessageBox } from "element-plus";
import type { ComprehensivePrompt, ComprehensiveShot, ExamAnswerFile } from "@/api/exam";
import ExamCopyAnswerButton from "@/features/exam/components/ExamCopyAnswerButton.vue";
import {
  HeadSections,
  MaxSectionLength,
  MaxShotFieldLength,
  MaxShots,
  ScriptTitle,
  ShotFields,
  SoundNoteHint,
  TailSections,
  cleanText,
  composePromptText,
  materialLabels,
  parsePromptText,
  type SectionDef,
  type ShotKey
} from "@/features/exam/comprehensive";
import "./comprehensive.css";

defineOptions({ name: "ComprehensivePromptEditor" });

const props = defineProps<{
  modelValue: ComprehensivePrompt | null | undefined;
  disabled?: boolean;
  /** 题目素材：顶上摆一排编号，点了插到光标处。 */
  materials?: ExamAnswerFile[] | null;
}>();
const emit = defineEmits<{ "update:modelValue": [value: ComprehensivePrompt] }>();

const model = computed<ComprehensivePrompt>(() => props.modelValue ?? {});
/** 事件脚本至少摆一镜（空的也摆，写了字才算数）。 */
const shots = computed<ComprehensiveShot[]>(() =>
  model.value.shots?.length ? model.value.shots : [{}]
);
const fullText = computed(() => composePromptText(model.value));
const labels = computed(() => materialLabels(props.materials));

const Numbers = ["一", "二", "三", "四", "五", "六", "七", "八", "九"];
/** 块号：事件脚本排在前面几块后面、保持一致前面。 */
const scriptNo = Numbers[HeadSections.length];
const tailNo = (index: number) => Numbers[HeadSections.length + 1 + index];

function patch(next: ComprehensivePrompt) {
  emit("update:modelValue", next);
}

function sectionValue(key: SectionDef["key"] | "soundNote") {
  return model.value[key] ?? "";
}

function setSection(key: SectionDef["key"] | "soundNote", value: string) {
  patch({ ...model.value, [key]: value });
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

// ---------- 粘贴整段 ----------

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
  if (fullText.value) {
    try {
      await ElMessageBox.confirm("会换掉你已经写在各块里的字（成片视频不动）。确定？", "换掉已经写的", {
        confirmButtonText: "换掉",
        cancelButtonText: "不换",
        type: "warning"
      });
    } catch {
      return;
    }
  }
  patch(parsePromptText(text));
}

// ---------- 素材编号插到光标处 ----------

let lastField: { el: HTMLTextAreaElement; apply: (value: string) => void } | null = null;

function remember(event: FocusEvent, apply: (value: string) => void) {
  lastField = { el: event.target as HTMLTextAreaElement, apply };
}

function insertLabel(label: string) {
  if (props.disabled) return;
  if (!lastField || !lastField.el.isConnected) {
    // 还没点过哪个框：默认插到参考素材职责的末尾
    const current = sectionValue("refs");
    setSection("refs", current ? `${current}${label}` : label);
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

function countText(value: string | undefined, max: number) {
  const length = (value ?? "").length;
  return length ? `${length} / ${max}` : "";
}
</script>

<template>
  <div ref="root" class="cz-editor">
    <div class="cz-tools">
      <button
        type="button"
        class="exam-btn is-ghost is-small"
        :disabled="disabled"
        title="在别处写好的整段提示词粘进来，自动分到各块"
        @click="pasteWhole"
      >
        粘贴整段，自动分块
      </button>
      <ExamCopyAnswerButton
        :text="fullText"
        subject="整段提示词"
        label="复制整段提示词"
      />
      <span class="cz-tools-count exam-mono">整段 {{ fullText.length }} 字</span>
    </div>
    <div v-if="labels.length" class="cz-insert">
      <span>插入素材编号：</span>
      <button
        v-for="label in labels"
        :key="label"
        type="button"
        class="cz-tag"
        :disabled="disabled"
        :title="`把 ${label} 插到光标处`"
        @mousedown.prevent
        @click="insertLabel(label)"
      >
        {{ label }}
      </button>
    </div>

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
        @input="setSection(section.key, ($event.target as HTMLTextAreaElement).value)"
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
              @input="setShot(index, field.key, ($event.target as HTMLTextAreaElement).value)"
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
        @input="setSection('soundNote', ($event.target as HTMLTextAreaElement).value)"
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
        @input="setSection(section.key, ($event.target as HTMLTextAreaElement).value)"
      />
    </section>
  </div>
</template>

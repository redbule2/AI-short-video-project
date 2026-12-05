<script setup lang="ts">
// 这里新写的（2026-12-03）：实战综合题的作答，只读——成片视频、考生自己挂的素材、提示词、复制整段。
// 提示词两种写法（12-04）：整段写照原文摆（考生什么格式就什么格式）；分块写一块一段、事件脚本摆成一镜一行的表。
// 字里的素材编号（@图片3）标出来，鼠标放上去看是哪份；对不上素材的标红。
// 复盘页（考生看自己的、负责人看考生的）、人工阅卷页都用这一份。
import { computed } from "vue";
import type { ExamAnswerFile, ExamAnswerValue } from "@/api/exam";
import ExamCachedVideo from "@/features/exam/components/ExamCachedVideo.vue";
import ExamCopyAnswerButton from "@/features/exam/components/ExamCopyAnswerButton.vue";
import {
  HeadSections,
  ScriptTitle,
  ShotFields,
  TailSections,
  cleanText,
  composePromptText,
  materialEntries,
  promptMode,
  splitByLabels,
  openableUrl
} from "@/features/exam/comprehensive";
import "./comprehensive.css";

defineOptions({ name: "ComprehensiveAnswerView" });

const props = withDefaults(
  defineProps<{
    answer: ExamAnswerValue | null | undefined;
    /** 复制按钮的读屏名里说的是谁的：考生作答 / 我的作答。 */
    subject?: string;
    /** 题目素材（考生素材的编号接在它后面，字里的编号也照它认）。 */
    materials?: ExamAnswerFile[] | null;
  }>(),
  { subject: "考生作答", materials: null }
);

const prompt = computed(() => props.answer?.prompt ?? {});
const free = computed(() => promptMode(prompt.value) === "free");
const video = computed(() => props.answer?.files?.[0] ?? null);
const fullText = computed(() => composePromptText(prompt.value));
const entries = computed(() => materialEntries(props.materials, props.answer?.materials));
const mine = computed(() => entries.value.filter(entry => entry.mine));
const head = computed(() =>
  HeadSections.map(section => ({ ...section, text: cleanText(prompt.value[section.key]) })).filter(
    section => section.text
  )
);
const tail = computed(() =>
  TailSections.map(section => ({ ...section, text: cleanText(prompt.value[section.key]) })).filter(
    section => section.text
  )
);
const shots = computed(() =>
  (prompt.value.shots ?? []).filter(shot => ShotFields.some(field => cleanText(shot[field.key])))
);
const soundNote = computed(() => cleanText(prompt.value.soundNote));
const empty = computed(() => !video.value && !fullText.value && !mine.value.length);

function pieces(text: string) {
  return splitByLabels(text, entries.value);
}

function labelTitle(piece: ReturnType<typeof pieces>[number]) {
  if (!piece.entry) return "没有这份素材";
  return `${piece.entry.mine ? "考生自己的素材" : "题目素材"}${piece.entry.name ? `：${piece.entry.name}` : ""}`;
}
</script>

<template>
  <div class="cz-answer">
    <p v-if="empty" class="cz-answer-empty">未作答</p>

    <div v-if="video" class="cz-answer-video">
      <ExamCachedVideo :url="video.url" :label="`成片视频 · ${video.name || '未命名'}`" />
      <div class="cz-video-meta">
        <span>成片视频 · {{ video.name || "未命名" }}</span>
        <a class="cz-link" :href="openableUrl(video.url)" target="_blank" rel="noopener">在浏览器打开</a>
      </div>
    </div>
    <p v-else-if="!empty" class="cz-answer-empty">没传成片视频</p>

    <section v-if="mine.length" class="cz-answer-section">
      <h4>考生自己挂的素材</h4>
      <div class="cz-answer-mine">
        <figure v-for="item in mine" :key="item.url" class="cz-answer-mine-item">
          <a
            v-if="item.kind === 'image'"
            :href="openableUrl(item.url)"
            target="_blank"
            rel="noopener"
            :title="item.name || item.label"
          >
            <img :src="item.url" :alt="item.name || item.label" loading="lazy" />
          </a>
          <video
            v-else-if="item.kind === 'video'"
            :src="item.url"
            controls
            preload="metadata"
            playsinline
          />
          <audio v-else :src="item.url" controls preload="metadata" />
          <figcaption>
            <span class="cz-at exam-mono">{{ item.label }}</span>
            <span class="cz-material-name">{{ item.name || "未命名" }}</span>
          </figcaption>
        </figure>
      </div>
    </section>

    <template v-if="fullText">
      <div class="cz-tools">
        <ExamCopyAnswerButton :text="fullText" :subject="subject" label="复制整段提示词" />
        <span class="cz-tools-count exam-mono"
          >{{ free ? "整段写" : "分块写" }} · 整段 {{ fullText.length }} 字</span
        >
      </div>

      <section v-if="free" class="cz-answer-section">
        <h4>提示词（整段写，考生原文）</h4>
        <p class="cz-answer-text">
          <template v-for="(piece, index) in pieces(fullText)" :key="index">
            <mark
              v-if="piece.label"
              class="cz-at"
              :class="{ 'is-unknown': !piece.entry }"
              :title="labelTitle(piece)"
              >{{ piece.text }}</mark
            ><template v-else>{{ piece.text }}</template>
          </template>
        </p>
      </section>

      <template v-else>
        <section v-for="section in head" :key="section.key" class="cz-answer-section">
          <h4>{{ section.title }}</h4>
          <p class="cz-answer-text">
            <template v-for="(piece, index) in pieces(section.text)" :key="index">
              <mark
                v-if="piece.label"
                class="cz-at"
                :class="{ 'is-unknown': !piece.entry }"
                :title="labelTitle(piece)"
                >{{ piece.text }}</mark
              ><template v-else>{{ piece.text }}</template>
            </template>
          </p>
        </section>

        <section v-if="shots.length || soundNote" class="cz-answer-section">
          <h4>{{ ScriptTitle }}</h4>
          <table v-if="shots.length" class="cz-answer-shots">
            <thead>
              <tr>
                <th scope="col">镜头</th>
                <th v-for="field in ShotFields" :key="field.key" scope="col">{{ field.label }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(shot, index) in shots" :key="index">
                <td>镜头{{ index + 1 }}</td>
                <td v-for="field in ShotFields" :key="field.key">
                  {{ cleanText(shot[field.key]) || "—" }}
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="soundNote" class="cz-answer-text">{{ soundNote }}</p>
        </section>

        <section v-for="section in tail" :key="section.key" class="cz-answer-section">
          <h4>{{ section.title }}</h4>
          <p class="cz-answer-text">{{ section.text }}</p>
        </section>
      </template>
    </template>
  </div>
</template>

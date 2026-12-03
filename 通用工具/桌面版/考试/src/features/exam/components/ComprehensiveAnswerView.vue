<script setup lang="ts">
// 这里新写的（2026-12-03）：实战综合题的作答，只读——成片视频、分块的提示词（事件脚本摆成一镜一行的表）、复制整段。
// 复盘页（考生看自己的、负责人看考生的）、人工阅卷页都用这一份。
import { computed } from "vue";
import type { ExamAnswerValue } from "@/api/exam";
import ExamCopyAnswerButton from "@/features/exam/components/ExamCopyAnswerButton.vue";
import {
  HeadSections,
  ScriptTitle,
  ShotFields,
  TailSections,
  cleanText,
  composePromptText
} from "@/features/exam/comprehensive";
import "./comprehensive.css";

defineOptions({ name: "ComprehensiveAnswerView" });

const props = withDefaults(
  defineProps<{
    answer: ExamAnswerValue | null | undefined;
    /** 复制按钮的读屏名里说的是谁的：考生作答 / 我的作答。 */
    subject?: string;
  }>(),
  { subject: "考生作答" }
);

const prompt = computed(() => props.answer?.prompt ?? {});
const video = computed(() => props.answer?.files?.[0] ?? null);
const fullText = computed(() => composePromptText(prompt.value));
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
const empty = computed(() => !video.value && !fullText.value);
</script>

<template>
  <div class="cz-answer">
    <p v-if="empty" class="cz-answer-empty">未作答</p>

    <div v-if="video" class="cz-answer-video">
      <video :src="video.url" controls preload="metadata" playsinline />
      <div class="cz-video-meta">
        <span>成片视频 · {{ video.name || "未命名" }}</span>
        <a class="cz-link" :href="video.url" target="_blank" rel="noopener">在浏览器打开</a>
      </div>
    </div>
    <p v-else-if="!empty" class="cz-answer-empty">没传成片视频</p>

    <template v-if="fullText">
      <div class="cz-tools">
        <ExamCopyAnswerButton :text="fullText" :subject="subject" label="复制整段提示词" />
        <span class="cz-tools-count exam-mono">整段 {{ fullText.length }} 字</span>
      </div>

      <section v-for="section in head" :key="section.key" class="cz-answer-section">
        <h4>{{ section.title }}</h4>
        <p class="cz-answer-text">{{ section.text }}</p>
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
              <td v-for="field in ShotFields" :key="field.key">{{ cleanText(shot[field.key]) || "—" }}</td>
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
  </div>
</template>

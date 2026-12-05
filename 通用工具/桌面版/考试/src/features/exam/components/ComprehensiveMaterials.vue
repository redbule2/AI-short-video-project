<script setup lang="ts">
// 这里新写的（2026-12-03）：实战综合题的「题目」——剧情和要求、素材（视频、图片、音频）。
// 答题页左边、阅卷和复盘页都用这一份。素材按种类各自编号（@视频1、@图片1……），写提示词时照着叫。
// 点编号：答题页插到右边提示词的光标处（insertable），阅卷、复盘页复制。
import { computed } from "vue";
import { copyTextToClipboard } from "@pureadmin/utils";
import type { ExamAnswerFile } from "@/api/exam";
import { materialLabels, openableUrl } from "@/features/exam/comprehensive";
import { message } from "@/utils/message";
import "./comprehensive.css";

defineOptions({ name: "ComprehensiveMaterials" });

const props = withDefaults(
  defineProps<{
    stem: string;
    materials: ExamAnswerFile[] | null | undefined;
    /** 标题那一行的字（答题页「题目」，阅卷页可以不要）。 */
    title?: string;
    /** 素材那一行后面的小字：答题页教考生怎么用，阅卷、复盘页换成给看卷的人的话。 */
    hint?: string;
    /** 答题页：点编号插到提示词的光标处（不复制）。 */
    insertable?: boolean;
  }>(),
  {
    title: "题目",
    hint: "写「参考素材职责」时照编号叫，点编号复制；「在浏览器打开」可另存下来拿去出片",
    insertable: false
  }
);
const emit = defineEmits<{ insert: [label: string] }>();

const items = computed(() => {
  const list = props.materials ?? [];
  const labels = materialLabels(list);
  return list.map((item, index) => ({ ...item, kind: item.kind ?? "image", label: labels[index] }));
});
const media = computed(() => items.value.filter(item => item.kind !== "image"));
const images = computed(() => items.value.filter(item => item.kind === "image"));

function copyLabel(label: string) {
  if (props.insertable) {
    emit("insert", label);
    return;
  }
  if (copyTextToClipboard(label)) {
    message(`已复制 ${label}`, { type: "success", duration: 1200 });
  }
}
</script>

<template>
  <section class="cz-task" aria-label="题目和素材">
    <div class="cz-task-head">
      <h2 v-if="title" class="cz-task-title">{{ title }}</h2>
    </div>
    <p class="cz-task-stem">{{ stem }}</p>

    <div v-if="items.length" class="cz-materials">
      <div class="cz-materials-head">
        <strong>素材</strong>
        <span>{{ hint }}</span>
      </div>

      <figure
        v-for="item in media"
        :key="item.url"
        class="cz-material"
        :class="`is-${item.kind}`"
      >
        <div class="cz-material-bar">
          <button
            type="button"
            class="cz-tag"
            :title="insertable ? `把 ${item.label} 插到提示词的光标处` : `复制 ${item.label}`"
            @mousedown.prevent
            @click="copyLabel(item.label)"
          >
            {{ item.label }}
          </button>
          <span class="cz-material-name">{{ item.name || item.label }}</span>
          <a class="cz-link" :href="openableUrl(item.url)" target="_blank" rel="noopener"
            >在浏览器打开</a
          >
        </div>
        <video
          v-if="item.kind === 'video'"
          :src="item.url"
          controls
          preload="metadata"
          playsinline
        />
        <audio v-else :src="item.url" controls preload="metadata" />
      </figure>

      <div v-if="images.length" class="cz-material-images">
        <figure v-for="item in images" :key="item.url" class="cz-material">
          <div class="cz-material-bar">
            <button
              type="button"
              class="cz-tag"
              :title="insertable ? `把 ${item.label} 插到提示词的光标处` : `复制 ${item.label}`"
              @mousedown.prevent
              @click="copyLabel(item.label)"
            >
              {{ item.label }}
            </button>
            <a class="cz-link" :href="openableUrl(item.url)" target="_blank" rel="noopener"
              >看大图</a
            >
          </div>
          <a :href="openableUrl(item.url)" target="_blank" rel="noopener" :title="item.name || item.label">
            <img :src="item.url" :alt="item.name || item.label" loading="lazy" />
          </a>
        </figure>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
// 这里新写的（2026-12-03）：实战综合题答题页的「成片视频」——拖进来或点着选，传的时候有进度、能取消，
// 传完当场能放、能换一条、能移除。真正的上传在 useComprehensiveUploads（和自己的素材排一个队分块传、传完写进作答并自动保存）。
import { computed, ref } from "vue";
import type { ExamAnswerFile } from "@/api/exam";
import { MediaBytesMax, VideoAccept, formatBytes } from "@/features/exam/comprehensive";
import ExamCachedVideo from "@/features/exam/components/ExamCachedVideo.vue";
import "./comprehensive.css";

defineOptions({ name: "ComprehensiveVideoBox" });

const props = defineProps<{
  file: ExamAnswerFile | null;
  /** 正在传：文件名、已传、总共（字节）；waiting=还在排队（前面的素材在传）。 */
  uploading: { name: string; sent: number; total: number; waiting?: boolean } | null;
  disabled?: boolean;
}>();
const emit = defineEmits<{ pick: [file: File]; remove: []; cancel: [] }>();

const input = ref<HTMLInputElement | null>(null);
const over = ref(false);
const percent = computed(() =>
  props.uploading && props.uploading.total > 0
    ? Math.min(100, Math.round((props.uploading.sent / props.uploading.total) * 100))
    : 0
);
const limitText = `mp4 / mov / webm · ${MediaBytesMax.video / 1024 / 1024}MB 以内`;

function choose() {
  if (!props.disabled && !props.uploading) input.value?.click();
}

function onPicked(event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = "";
  if (file) emit("pick", file);
}

function onDrop(event: DragEvent) {
  over.value = false;
  if (props.disabled || props.uploading) return;
  const file = event.dataTransfer?.files?.[0];
  if (file) emit("pick", file);
}
</script>

<template>
  <div class="cz-video-box">
    <input
      ref="input"
      class="cz-file-input"
      type="file"
      :accept="VideoAccept"
      @change="onPicked"
    />

    <div v-if="uploading" class="cz-progress" role="status" aria-live="polite">
      <div class="cz-progress-line">
        <span class="cz-progress-name"
          >{{ uploading.waiting ? "排队中" : "正在上传" }} {{ uploading.name }}</span
        >
        <span class="exam-mono">{{ uploading.waiting ? "等前面的传完" : `${percent}%` }}</span>
        <button type="button" class="cz-icon-btn is-danger" @click="emit('cancel')">
          取消
        </button>
      </div>
      <div class="cz-bar" aria-hidden="true"><i :style="{ width: `${percent}%` }" /></div>
      <div class="cz-drop-hint">
        已传 {{ formatBytes(uploading.sent) }} / {{ formatBytes(uploading.total) }}
        · 网慢也别关页面；网络抖一下会自动重试
      </div>
    </div>

    <template v-else-if="file">
      <ExamCachedVideo :url="file.url" :label="file.name || '成片视频'" />
      <div class="cz-video-meta">
        <span class="cz-ok">✓ 已上传</span>
        <span>{{ file.name || "成片视频" }}</span>
        <button
          type="button"
          class="exam-btn is-ghost is-small"
          :disabled="disabled"
          @click="choose"
        >
          换一条
        </button>
        <button
          type="button"
          class="cz-icon-btn is-danger"
          :disabled="disabled"
          @click="emit('remove')"
        >
          移除
        </button>
      </div>
    </template>

    <div
      v-else
      class="cz-drop"
      :class="{ 'is-over': over, 'is-disabled': disabled }"
      role="button"
      tabindex="0"
      aria-label="上传成片视频"
      @click="choose"
      @keydown.enter.prevent="choose"
      @keydown.space.prevent="choose"
      @dragover.prevent="over = !disabled"
      @dragleave="over = false"
      @drop.prevent="onDrop"
    >
      <span class="cz-drop-icon">▶</span>
      <span>把照你这段提示词出的成片视频拖到这里，或点这里选文件</span>
      <span class="cz-drop-hint">{{ limitText }} · 传完自动保存，能换</span>
    </div>
  </div>
</template>

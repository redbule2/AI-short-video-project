<script setup lang="ts">
// 这里新写的（2026-12-04）：实战综合题答题页的「我的素材」——考生自己挂的参考素材（自己出的关键帧、人物图、配音……），
// 编号接在题目素材后面（题目有 2 张图，自己的第一张就是 @图片3），写提示词时照这个叫、打 @ 也能选。
// 拖进来、点着选（一次能选好几个）、复制的图片在页面空白处按 Ctrl+V 都行；排队一个一个传，能取消；
// 传好的能换（同种类，编号不变）、能删（后面的编号往前挪，提示词跟着改）。真正的上传在 useComprehensiveUploads。
import { onBeforeUnmount, onMounted, ref } from "vue";
import type { UploadTask } from "@/features/exam/useComprehensiveUploads";
import {
  MaterialAccept,
  MaxAnswerMaterials,
  MediaBytesMax,
  type MaterialEntry,
  openableUrl
} from "@/features/exam/comprehensive";
import "./comprehensive.css";

defineOptions({ name: "ComprehensiveMyMaterials" });

const props = defineProps<{
  /** 自己挂的素材（带编号）。 */
  items: MaterialEntry[];
  /** 排队和正在传的素材。 */
  tasks: UploadTask[];
  disabled?: boolean;
}>();
const emit = defineEmits<{
  pick: [files: File[]];
  replace: [url: string, file: File];
  remove: [url: string];
  cancel: [id: number];
  insert: [label: string];
}>();

const input = ref<HTMLInputElement | null>(null);
const swapInput = ref<HTMLInputElement | null>(null);
const swapAccept = ref(MaterialAccept);
let swapping: MaterialEntry | null = null;
const over = ref(false);

const MB = 1024 * 1024;
const limitText =
  `图片 ${MediaBytesMax.image / MB}MB、视频 ${MediaBytesMax.video / MB}MB、音频 ${MediaBytesMax.audio / MB}MB 以内` +
  ` · 最多 ${MaxAnswerMaterials} 份 · 编号接在题目素材后面`;
const AcceptByKind: Record<string, string> = {
  image: ".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp",
  video: ".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm",
  audio: ".mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/x-m4a,audio/mp4"
};

function percent(task: UploadTask) {
  return task.total > 0 ? Math.min(100, Math.round((task.sent / task.total) * 100)) : 0;
}

function swapTask(url: string) {
  return props.tasks.find(task => task.replace === url) ?? null;
}

function choose() {
  if (!props.disabled) input.value?.click();
}

function onPicked(event: Event) {
  const target = event.target as HTMLInputElement;
  const list = Array.from(target.files ?? []);
  target.value = "";
  if (list.length) emit("pick", list);
}

function swap(item: MaterialEntry) {
  if (props.disabled) return;
  swapping = item;
  swapAccept.value = AcceptByKind[item.kind] ?? MaterialAccept;
  // accept 改了要等它落到 input 上再点开
  requestAnimationFrame(() => swapInput.value?.click());
}

function onSwapPicked(event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = "";
  if (file && swapping) emit("replace", swapping.url, file);
  swapping = null;
}

function onDrop(event: DragEvent) {
  over.value = false;
  if (props.disabled) return;
  const list = Array.from(event.dataTransfer?.files ?? []);
  if (list.length) emit("pick", list);
}

/** 复制的图片在页面空白处按 Ctrl+V：挂进来（框里粘贴由写提示词那边管）。 */
function onDocumentPaste(event: ClipboardEvent) {
  if (props.disabled) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest?.("textarea, input, [contenteditable='true'], .el-message-box")) return;
  const images = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith("image/"));
  if (!images.length) return;
  event.preventDefault();
  emit("pick", images);
}

onMounted(() => document.addEventListener("paste", onDocumentPaste));
onBeforeUnmount(() => document.removeEventListener("paste", onDocumentPaste));
</script>

<template>
  <div class="cz-mine">
    <input
      ref="input"
      class="cz-file-input"
      type="file"
      multiple
      :accept="MaterialAccept"
      @change="onPicked"
    />
    <input
      ref="swapInput"
      class="cz-file-input"
      type="file"
      :accept="swapAccept"
      @change="onSwapPicked"
    />

    <div v-if="items.length || tasks.length" class="cz-mine-grid">
      <figure v-for="item in items" :key="item.url" class="cz-mine-item" :class="`is-${item.kind}`">
        <div class="cz-mine-media">
          <a
            v-if="item.kind === 'image'"
            :href="openableUrl(item.url)"
            target="_blank"
            rel="noopener"
            title="看大图"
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
          <div v-if="swapTask(item.url)" class="cz-mine-cover" role="status">
            换成 {{ swapTask(item.url)!.name }}：{{
              swapTask(item.url)!.waiting ? "排队中" : `${percent(swapTask(item.url)!)}%`
            }}
            <button
              type="button"
              class="cz-icon-btn is-danger"
              @click="emit('cancel', swapTask(item.url)!.id)"
            >
              取消
            </button>
          </div>
        </div>
        <figcaption class="cz-mine-bar">
          <button
            type="button"
            class="cz-tag is-mine"
            :disabled="disabled"
            title="插到提示词的光标处"
            @mousedown.prevent
            @click="emit('insert', item.label)"
          >
            {{ item.label }}
          </button>
          <span class="cz-material-name" :title="item.name">{{ item.name || "未命名" }}</span>
          <button
            type="button"
            class="cz-icon-btn"
            :disabled="disabled || Boolean(swapTask(item.url))"
            title="换一个同种类的文件，编号不变"
            @click="swap(item)"
          >
            换
          </button>
          <button
            type="button"
            class="cz-icon-btn is-danger"
            :disabled="disabled || Boolean(swapTask(item.url))"
            title="删掉这一份"
            @click="emit('remove', item.url)"
          >
            删
          </button>
        </figcaption>
      </figure>

      <figure
        v-for="task in tasks.filter(item => !item.replace)"
        :key="task.id"
        class="cz-mine-item is-uploading"
        role="status"
      >
        <div class="cz-mine-media cz-mine-wait">
          <span class="exam-mono">{{ task.waiting ? "排队中" : `${percent(task)}%` }}</span>
          <div class="cz-bar" aria-hidden="true"><i :style="{ width: `${percent(task)}%` }" /></div>
        </div>
        <figcaption class="cz-mine-bar">
          <span class="cz-material-name" :title="task.name">{{ task.name }}</span>
          <button type="button" class="cz-icon-btn is-danger" @click="emit('cancel', task.id)">
            取消
          </button>
        </figcaption>
      </figure>
    </div>

    <div
      class="cz-drop is-compact"
      :class="{ 'is-over': over, 'is-disabled': disabled }"
      role="button"
      tabindex="0"
      aria-label="挂自己的素材"
      @click="choose"
      @keydown.enter.prevent="choose"
      @keydown.space.prevent="choose"
      @dragover.prevent="over = !disabled"
      @dragleave="over = false"
      @drop.prevent="onDrop"
    >
      <span class="cz-drop-icon">＋</span>
      <span>把自己出的图片、视频、音频拖到这里，或点这里选（一次能选好几个）；复制的图片在页面空白处按 Ctrl+V</span>
      <span class="cz-drop-hint">{{ limitText }}</span>
    </div>
  </div>
</template>

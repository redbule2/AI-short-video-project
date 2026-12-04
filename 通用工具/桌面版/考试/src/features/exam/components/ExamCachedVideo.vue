<script setup lang="ts">
// 这里新写的（2026-12-04）：成片先整条下到本机再放（为什么见 examVideoCache.ts），下的时候摆进度；
// 下过的再看秒开。读不了本机（旧版软件）就照旧直接放服务器上的。人工阅卷、复盘里的成片都用它。
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  cachedVideoUrl,
  describeProgress,
  forgetCachedVideo,
  videoCacheState,
  videoCacheUsable,
  wantVideo
} from "@/features/exam/examVideoCache";

defineOptions({ name: "ExamCachedVideo" });

const props = defineProps<{ url: string; label?: string }>();

const source = ref("");
let alive = true;
let ticket = 0;

const state = computed(() => videoCacheState(props.url));
const percent = computed(() => {
  const now = state.value;
  return now?.status === "loading" && now.total ? Math.min(100, Math.round((now.loaded / now.total) * 100)) : 0;
});

async function prepare(url: string) {
  const mine = ++ticket;
  source.value = "";
  if (!url) return;
  if (!videoCacheUsable.value) {
    source.value = url;
    return;
  }
  const ready = await wantVideo(url);
  const local = ready ? await cachedVideoUrl(url) : null;
  if (!alive || mine !== ticket) return;
  source.value = local || url;
}

/** 本机那份放不出来：删掉，改放服务器上的。 */
function onError() {
  if (!source.value || source.value === props.url) return;
  void forgetCachedVideo(props.url);
  source.value = props.url;
}

watch(() => props.url, url => void prepare(url), { immediate: true });
onBeforeUnmount(() => {
  alive = false;
});
</script>

<template>
  <video
    v-if="source"
    :key="source"
    :src="source"
    :aria-label="label"
    controls
    preload="metadata"
    playsinline
    @error="onError"
  />
  <div v-else class="cz-video-wait" role="status">
    <span>{{ describeProgress(state) || "正在把成片下到本机…" }}</span>
    <span class="cz-video-bar" aria-hidden="true"><i :style="{ width: `${percent}%` }" /></span>
    <small>服务器网速慢，整条下好再放就不卡；下过的再看秒开。</small>
  </div>
</template>

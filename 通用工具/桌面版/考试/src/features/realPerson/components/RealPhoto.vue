<script setup lang="ts">
// 壳子自己的（不是照搬的）：真人库里的一张照片（2026-11-27）。
// 地方先占好（图来了不跳），滚到快看得见了才经壳子去拿（拿过的不再拿）；拿不到点一下再拿。
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { photoUrl } from "../realPersonImage";

const props = withDefaults(defineProps<{ id: string; thumb?: boolean; alt?: string }>(), {
  thumb: true,
  alt: ""
});

const box = ref<HTMLElement | null>(null);
const src = ref("");
const failed = ref(false);
let seen = false;
let watcher: IntersectionObserver | null = null;

function fetchNow() {
  const want = props.id;
  failed.value = false;
  photoUrl(want, props.thumb).then(
    url => {
      if (props.id === want) src.value = url;
    },
    () => {
      if (props.id === want) failed.value = true;
    }
  );
}

function retry(event: Event) {
  if (!failed.value) return;
  event.stopPropagation();
  fetchNow();
}

watch(
  () => [props.id, props.thumb],
  () => {
    src.value = "";
    if (seen) fetchNow();
  }
);

onMounted(() => {
  if (!box.value || typeof IntersectionObserver === "undefined") {
    seen = true;
    fetchNow();
    return;
  }
  watcher = new IntersectionObserver(
    entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      watcher?.disconnect();
      watcher = null;
      seen = true;
      fetchNow();
    },
    { rootMargin: "240px" }
  );
  watcher.observe(box.value);
});
onBeforeUnmount(() => watcher?.disconnect());
</script>

<template>
  <span ref="box" class="rp-photo" :class="{ wait: !src && !failed, failed }" @click="retry">
    <img v-if="src" :src="src" :alt="alt" draggable="false" />
    <small v-else-if="failed" title="点一下再拿一回">没拿到</small>
  </span>
</template>

<style scoped>
.rp-photo {
  display: block;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: color-mix(in srgb, var(--ink) 6%, var(--sheet));
}

.rp-photo img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.rp-photo.wait {
  background: linear-gradient(
    100deg,
    color-mix(in srgb, var(--ink) 5%, var(--sheet)) 30%,
    color-mix(in srgb, var(--ink) 10%, var(--sheet)) 50%,
    color-mix(in srgb, var(--ink) 5%, var(--sheet)) 70%
  );
  background-size: 300% 100%;
  animation: rp-wait 1.4s ease-in-out infinite;
}

.rp-photo.failed {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: var(--graphite);
  cursor: pointer;
}

@keyframes rp-wait {
  from {
    background-position: 100% 0;
  }
  to {
    background-position: 0 0;
  }
}
</style>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import VideoPlay from "~icons/ep/video-play";
import { getExamErrorMessage } from "@/api/exam";
import {
  cachedVideoUrl,
  describeProgress,
  forgetCachedVideo,
  prefetchVideos,
  stopPrefetch,
  videoCacheState,
  videoCacheUsable,
  wantVideo
} from "@/features/exam/examVideoCache";
import {
  filterVideoGradingEntries,
  loadVideoGrading,
  rememberedVideoGrading,
  videoGradingViewerKey,
  type VideoGradingEntry
} from "@/features/exam/examVideoGrading";
import { useUserStoreHook } from "@/store/modules/user";
import "../exam-shared.css";
import "./index.css";

defineOptions({ name: "ExamVideoGrading" });

const route = useRoute();
const user = useUserStoreHook();
const canManage = computed(() => user.roles.includes("owner") || user.roles.includes("admin"));
const lifetime = new AbortController();
// 12-04：评完分点回来先摆上回读到的，后台再读一遍换上（原来每回都从头读、要等）。
const who = videoGradingViewerKey(user.username, canManage.value);
const data = computed(() => rememberedVideoGrading(who));
const refreshFailed = ref(false);
const loading = ref(false);
const error = ref("");
const paperId = ref(typeof route.query.paperId === "string" ? route.query.paperId : "");
const search = ref(typeof route.query.search === "string" ? route.query.search : "");
const savedPair = Array.isArray(route.query.compare)
  ? route.query.compare.filter((id): id is string => typeof id === "string").slice(0, 2)
  : [];
const selected = ref([...new Set(savedPair)]);
const comparing = ref(selected.value.length === 2);
const opened = reactive(new Set<string>());
const failed = reactive(new Set<string>());
const players = new Map<string, HTMLVideoElement>();
// 12-04：成片先整条下到本机再放（examVideoCache.ts）。sources：正在放的地址；waiting：点了播放、在等下完的。
const sources = reactive(new Map<string, string>());
const waiting = reactive(new Set<string>());
let lastAsked = "";

const paperLabels = computed(() => new Map(data.value?.papers.map(paper => [paper.paperId, paper.label])));
const entries = computed(() => data.value?.entries ?? []);
const filtered = computed(() =>
  filterVideoGradingEntries(entries.value, { paperId: paperId.value, search: search.value })
);
const videos = computed(() => filtered.value.filter(entry => entry.video));
const missing = computed(() => filtered.value.filter(entry => !entry.video));
const compared = computed(() => filterVideoGradingEntries(entries.value, { compare: selected.value }));
const displayedVideos = computed(() => comparing.value ? compared.value : videos.value);

async function load() {
  if (loading.value) return;
  loading.value = true;
  error.value = "";
  refreshFailed.value = false;
  try {
    const next = await loadVideoGrading(canManage.value, lifetime.signal, who);
    if (lifetime.signal.aborted) return;
    if (paperId.value && !paperLabels.value.has(paperId.value)) paperId.value = "";
    const currentVideos = new Set(next.entries.filter(entry => entry.video).map(entry => entry.sheetId));
    selected.value = selected.value.filter(id => currentVideos.has(id));
    if (selected.value.length !== 2) comparing.value = false;
  } catch (cause) {
    if (lifetime.signal.aborted) return;
    // 手上有上回的就照摆，提一句没刷新成
    if (data.value) refreshFailed.value = true;
    else error.value = getExamErrorMessage(cause);
  } finally {
    loading.value = false;
  }
}

function rememberPlayer(id: string, element: unknown) {
  if (element instanceof HTMLVideoElement) players.set(id, element);
  else players.delete(id);
}

async function play(entry: VideoGradingEntry) {
  const id = entry.sheetId;
  const url = entry.video?.url;
  if (!url) return;
  failed.delete(id);
  lastAsked = id;
  if (!sources.has(id)) {
    if (videoCacheUsable.value) {
      waiting.add(id);
      const ready = await wantVideo(url);
      waiting.delete(id);
      if (lifetime.signal.aborted) return;
      sources.set(id, (ready && (await cachedVideoUrl(url))) || url);
    } else {
      sources.set(id, url);
    }
  }
  // 等下完的工夫又点了别的：这条下好了先不自动放，再点秒开
  if (lastAsked !== id) return;
  opened.add(id);
  await nextTick();
  const player = players.get(id);
  if (!player) return;
  player.focus({ preventScroll: true });
  // 播放器有原生控制条，浏览器未接住这次播放时仍可直接点播放。
  void player.play().catch(() => undefined);
}

function pauseOtherVideos(id: string) {
  for (const [otherId, player] of players) {
    if (otherId !== id) player.pause();
  }
}

function markPlaybackError(entry: VideoGradingEntry) {
  const id = entry.sheetId;
  const source = sources.get(id);
  opened.delete(id);
  sources.delete(id);
  // 本机那份放不出来：删掉，再点从服务器重下
  if (entry.video && source && source !== entry.video.url) void forgetCachedVideo(entry.video.url);
  failed.add(id);
}

function cacheOf(entry: VideoGradingEntry) {
  return entry.video ? videoCacheState(entry.video.url) : undefined;
}

function playLabel(entry: VideoGradingEntry) {
  if (failed.has(entry.sheetId)) return "视频播不了，点击重试";
  if (waiting.has(entry.sheetId)) return "正在下到本机，下好自动播放";
  return "播放成片";
}

function cacheLine(entry: VideoGradingEntry) {
  if (!videoCacheUsable.value || failed.has(entry.sheetId)) return "";
  const state = cacheOf(entry);
  if (!state) return "";
  if (state.status === "loading" && !waiting.has(entry.sheetId)) return `后台${describeProgress(state)}`;
  return describeProgress(state);
}

function percentOf(entry: VideoGradingEntry) {
  const state = cacheOf(entry);
  if (!state || state.status !== "loading" || !state.total) return 0;
  return Math.min(100, Math.round((state.loaded / state.total) * 100));
}

function toggleSelected(id: string) {
  if (selected.value.includes(id)) {
    selected.value = selected.value.filter(sheetId => sheetId !== id);
    comparing.value = false;
  } else if (selected.value.length < 2) {
    selected.value = [...selected.value, id];
  }
}

function gradeRoute(entry: VideoGradingEntry) {
  return {
    name: "ExamManualGrading",
    query: {
      sheetId: entry.sheetId,
      paperId: entry.paperId,
      source: "video-grading",
      videoPaperId: paperId.value || undefined,
      videoSearch: search.value.trim() || undefined,
      videoCompare: comparing.value ? selected.value : undefined
    }
  };
}

const statusLabels = { completed: "已评分", pending: "待评分", notRequired: "无需评分" };

// 视频列表一出来就在后台先下几条（待评分的在前，照页面上的先后）；筛选、并排换了跟着换顺序
watch(
  () =>
    [
      ...displayedVideos.value.filter(entry => entry.status === "pending"),
      ...displayedVideos.value.filter(entry => entry.status !== "pending")
    ]
      .map(entry => entry.video?.url ?? "")
      .join(" "),
  urls => prefetchVideos(urls ? urls.split(" ") : []),
  { immediate: true }
);

onMounted(load);
onBeforeUnmount(() => {
  lifetime.abort();
  stopPrefetch();
  for (const player of players.values()) player.pause();
});
</script>

<template>
  <main class="exam-page video-grading-page">
    <section class="exam-sheet vg-sheet">
      <header class="vg-header">
        <h1 class="exam-title">实战综合 · 视频阅卷</h1>
        <button class="exam-btn is-ghost is-small" type="button" :disabled="loading" @click="load">
          {{ loading ? "读取中…" : "刷新" }}
        </button>
      </header>

      <div v-if="data" class="vg-toolbar">
        <div class="vg-filters">
          <label class="vg-field">
            <span>试卷</span>
            <select v-model="paperId" :disabled="comparing">
              <option value="">全部试卷</option>
              <option v-for="paper in data.papers" :key="paper.paperId" :value="paper.paperId">
                {{ paper.label }}
              </option>
            </select>
          </label>
          <label class="vg-field">
            <span>考生</span>
            <input v-model="search" :disabled="comparing" type="search" placeholder="姓名或账号" />
          </label>
        </div>
        <div class="vg-summary">
          <span aria-live="polite">
            {{ comparing ? "已选 2 条成片" : `${videos.length} 条成片` }}
            <template v-if="!comparing && missing.length"> · {{ missing.length }} 份未传</template>
          </span>
          <button
            v-if="selected.length"
            class="exam-btn is-outline-primary is-small"
            type="button"
            :disabled="selected.length !== 2"
            @click="comparing = !comparing"
          >
            {{ comparing ? "返回视频列表" : `并排对照（${selected.length}/2）` }}
          </button>
        </div>
      </div>

      <div v-if="error" class="exam-empty" role="alert">
        <div class="lead">视频列表没读到</div>
        <div class="hint">{{ error }}</div>
        <button class="exam-btn is-outline-primary is-small" type="button" @click="load">重新加载</button>
      </div>
      <div v-else-if="!data" class="exam-empty" role="status">
        <div class="lead">正在读取实战综合答卷…</div>
      </div>

      <template v-else>
        <p v-if="refreshFailed" class="vg-notice" role="status">这回没刷新成，摆的是上回读到的，可点刷新重试。</p>
        <p v-if="data.failures" class="vg-notice" role="status">有部分试卷或答卷没读到，可点刷新重试。</p>
        <p v-if="data.truncated" class="vg-notice" role="status">答卷数量超过服务器的列表上限，本页显示已送回的答卷。</p>

        <div v-if="displayedVideos.length" class="vg-grid" :class="{ 'is-comparing': comparing }">
          <article v-for="entry in displayedVideos" :key="entry.sheetId" class="vg-card">
            <header class="vg-card-head">
              <div>
                <h2 :title="entry.studentUsername">{{ entry.studentName }}</h2>
                <p>{{ paperLabels.get(entry.paperId) || entry.paperTitle }}</p>
              </div>
              <div class="vg-result">
                <strong v-if="entry.manualTotalScore !== null" class="vg-score exam-mono">
                  {{ entry.manualTotalScore }}<small> / {{ entry.paperTotalScore }}</small>
                </strong>
                <span class="vg-grading-status">{{ statusLabels[entry.status] }}</span>
              </div>
            </header>

            <div class="vg-player">
              <video
                v-if="opened.has(entry.sheetId) && sources.has(entry.sheetId)"
                :key="sources.get(entry.sheetId)"
                :ref="element => rememberPlayer(entry.sheetId, element)"
                :src="sources.get(entry.sheetId)"
                :aria-label="`${entry.studentName}的成片`"
                controls
                preload="auto"
                playsinline
                @play="pauseOtherVideos(entry.sheetId)"
                @error="markPlaybackError(entry)"
              />
              <button
                v-else
                class="vg-play"
                type="button"
                :aria-label="`${failed.has(entry.sheetId) ? '重播' : '播放'}${entry.studentName}的成片`"
                @click="play(entry)"
              >
                <VideoPlay aria-hidden="true" />
                {{ playLabel(entry) }}
                <small v-if="cacheLine(entry)" class="vg-cache" :class="{ 'is-ready': cacheOf(entry)?.status === 'ready' }">
                  {{ cacheLine(entry) }}
                </small>
              </button>
              <span v-if="percentOf(entry) && !opened.has(entry.sheetId)" class="vg-bar" aria-hidden="true">
                <i :style="{ width: `${percentOf(entry)}%` }" />
              </span>
            </div>

            <footer class="vg-card-actions">
              <button
                class="exam-btn is-ghost is-small"
                type="button"
                :aria-pressed="selected.includes(entry.sheetId)"
                :disabled="selected.length === 2 && !selected.includes(entry.sheetId)"
                @click="toggleSelected(entry.sheetId)"
              >
                {{ selected.includes(entry.sheetId) ? "取消对照" : "加入对照" }}
              </button>
              <router-link v-if="entry.canGrade" class="exam-btn is-outline-primary is-small" :to="gradeRoute(entry)">
                {{ entry.status === "completed" ? "复核评分" : "去评分" }}
              </router-link>
              <span v-else-if="entry.status === 'pending'" class="vg-grading-status">已指派考官</span>
            </footer>
          </article>
        </div>

        <div v-else class="exam-empty">
          <div class="lead">{{ search.trim() ? "没找到匹配的成片" : "暂时没有成片" }}</div>
          <div v-if="!canManage && !entries.length && !data.failures" class="hint">
            分给你的实战综合答卷会出现在这里。
          </div>
        </div>

        <details v-if="!comparing && missing.length" class="vg-missing" :open="!videos.length">
          <summary>未传成片的答卷（{{ missing.length }}）</summary>
          <ul>
            <li v-for="entry in missing" :key="entry.sheetId">
              <div>
                <strong>{{ entry.studentName }}</strong> · {{ paperLabels.get(entry.paperId) || entry.paperTitle }}
                <template v-if="entry.manualTotalScore !== null">
                  · 得分 {{ entry.manualTotalScore }} / {{ entry.paperTotalScore }}
                </template>
              </div>
              <router-link v-if="entry.canGrade" class="exam-link" :to="gradeRoute(entry)">
                {{ entry.status === "completed" ? "复核评分" : "去评分" }}
              </router-link>
            </li>
          </ul>
        </details>
      </template>
    </section>
  </main>
</template>

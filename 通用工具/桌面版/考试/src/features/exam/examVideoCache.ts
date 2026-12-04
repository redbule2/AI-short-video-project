// 这里新写的（2026-12-04）：考试成片先整条下到本机，再从本机放。
// 为什么：服务器出口只有约 5 兆（实测每秒 0.6 MB），考生交的成片有 2K、15 兆的，边下边放一秒卡一下；
// 整条下好存进本机（浏览器的 Cache Storage，按地址存，关了软件还在），再看秒开、能随便拖。
// 视频阅卷页一打开就在后台一条一条下（每回最多 3 条：服务器那 5 兆大家共用，别一口气占满）；
// 点了哪条先下哪条（后台那条停下，下回接着下）。考生自己传的成片传完直接存一份，回看不用再下。
// 读跨端口的文件要服务器点头，壳子替它补上（main.js，0.1.10 起）；旧版软件读不了，照旧边下边放。
import { reactive, ref } from "vue";

export type VideoCacheStatus = "queued" | "loading" | "ready" | "failed";

export interface VideoCacheState {
  status: VideoCacheStatus;
  /** 下了多少字节、一共多少（不知道就是 0）。 */
  loaded: number;
  total: number;
  /** 最近几秒的速度，字节/秒。 */
  speed: number;
}

const CacheName = "exam-videos-v1";
const IndexKey = "exam-videos-v1:index";
/** 本机最多存这么多，超了先删最久没看的。 */
const MaxCacheBytes = 3 * 1024 ** 3;
let maxCacheBytes = MaxCacheBytes;
/** 下了一半停下的，留在内存里等接着下；合计超了先丢最早的。 */
const MaxPartialBytes = 400 * 1024 ** 2;

const states = reactive(new Map<string, VideoCacheState>());
/** 能不能存到本机：没有 Cache Storage、或者头一回就读不了（旧版软件没补跨端口许可）就不能。 */
export const videoCacheUsable = ref(
  typeof caches !== "undefined" && typeof fetch === "function" && typeof ReadableStream !== "undefined"
);
let everWorked = false;

interface PartialDownload {
  chunks: Uint8Array[];
  received: number;
  total: number;
  type: string;
}
const partials = new Map<string, PartialDownload>();
const objectUrls = new Map<string, string>();
const waiters = new Map<string, Array<(ready: boolean) => void>>();

let background: string[] = [];
let wanted: string[] = [];
/** 这一轮后台还能下几条（查到本机已有的不算），和已经算过的（停下再接着下的不重算）。 */
let backgroundBudget = 0;
const counted = new Set<string>();
let running: { url: string; controller: AbortController } | null = null;

/** 这条成片现在什么样（页面拿它画进度）。没登记过回 undefined。 */
export function videoCacheState(url: string) {
  return states.get(url);
}

function setState(url: string, next: Partial<VideoCacheState> & { status: VideoCacheStatus }) {
  const now = states.get(url);
  states.set(url, { loaded: 0, total: 0, speed: 0, ...now, ...next });
}

async function openCache() {
  return caches.open(CacheName);
}

interface IndexEntry {
  size: number;
  at: number;
}

function readIndex(): Record<string, IndexEntry> {
  try {
    const value = JSON.parse(localStorage.getItem(IndexKey) || "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function writeIndex(index: Record<string, IndexEntry>) {
  try {
    localStorage.setItem(IndexKey, JSON.stringify(index));
  } catch {
    /* 记不下就算了：只影响以后删旧的先后 */
  }
}

/** 记下存了这一条，超了上限从最久没看的删起（正在用的这条不删）。 */
async function remember(url: string, size: number) {
  const index = readIndex();
  index[url] = { size, at: Date.now() };
  let total = Object.values(index).reduce((sum, entry) => sum + (entry.size || 0), 0);
  const oldest = Object.entries(index)
    .filter(([key]) => key !== url)
    .sort((a, b) => a[1].at - b[1].at);
  const cache = total > maxCacheBytes ? await openCache() : null;
  for (const [key, entry] of oldest) {
    if (total <= maxCacheBytes || !cache) break;
    await cache.delete(key);
    total -= entry.size || 0;
    delete index[key];
    forgetObjectUrl(key);
    states.delete(key);
  }
  writeIndex(index);
}

function touch(url: string) {
  const index = readIndex();
  if (!index[url]) return;
  index[url].at = Date.now();
  writeIndex(index);
}

function forgetObjectUrl(url: string) {
  const objectUrl = objectUrls.get(url);
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrls.delete(url);
}

function settle(url: string, ready: boolean) {
  const list = waiters.get(url) ?? [];
  waiters.delete(url);
  for (const done of list) done(ready);
}

/** 本机有没有这一条（有就标成下好了）。 */
async function lookUp(url: string) {
  if (!videoCacheUsable.value) return false;
  if (states.get(url)?.status === "ready") return true;
  try {
    const hit = await (await openCache()).match(url);
    if (!hit) return false;
    const size = Number(hit.headers.get("Content-Length")) || 0;
    if (states.get(url)?.status !== "ready") setState(url, { status: "ready", loaded: size, total: size, speed: 0 });
    return true;
  } catch {
    return false;
  }
}

/** 下好的这条给一个能放的地址（本机的）；没有就回 null。 */
export async function cachedVideoUrl(url: string) {
  const have = objectUrls.get(url);
  if (have) return have;
  if (!videoCacheUsable.value) return null;
  try {
    const hit = await (await openCache()).match(url);
    if (!hit) {
      if (states.get(url)?.status === "ready") states.delete(url);
      return null;
    }
    const blob = await hit.blob();
    const again = objectUrls.get(url);
    if (again) return again;
    const objectUrl = URL.createObjectURL(blob);
    objectUrls.set(url, objectUrl);
    touch(url);
    return objectUrl;
  } catch {
    return null;
  }
}

/** 本机那份放不出来（坏了）：删掉，下回重下。 */
export async function forgetCachedVideo(url: string) {
  forgetObjectUrl(url);
  states.delete(url);
  partials.delete(url);
  try {
    await (await openCache()).delete(url);
  } catch {
    /* 删不掉也不要紧，下回照样重下 */
  }
  const index = readIndex();
  delete index[url];
  writeIndex(index);
}

function trimPartials() {
  let total = [...partials.values()].reduce((sum, part) => sum + part.received, 0);
  for (const [url, part] of partials) {
    if (total <= MaxPartialBytes) break;
    if (running?.url === url) continue;
    partials.delete(url);
    total -= part.received;
  }
}

function totalFrom(response: Response, received: number) {
  const range = /\/(\d+)\s*$/.exec(response.headers.get("Content-Range") || "");
  if (range) return Number(range[1]);
  const length = Number(response.headers.get("Content-Length")) || 0;
  return length ? length + received : 0;
}

async function request(url: string, from: number, signal: AbortSignal) {
  return fetch(url, {
    cache: "no-store",
    signal,
    headers: from ? { Range: `bytes=${from}-` } : undefined
  });
}

/** 整条下下来存进本机。停下（abort）时下了的留着，下回从断的地方接。 */
async function download(url: string, signal: AbortSignal) {
  let part = partials.get(url) ?? { chunks: [], received: 0, total: 0, type: "" };
  partials.set(url, part);
  let response: Response;
  try {
    response = await request(url, part.received, signal);
  } catch (cause) {
    if (signal.aborted || !part.received) throw cause;
    // 接着下（带 Range）没成：从头再来一回
    part = { chunks: [], received: 0, total: 0, type: "" };
    partials.set(url, part);
    response = await request(url, 0, signal);
  }
  if (!response.ok) throw new Error(`下载成片没成（${response.status}）`);
  if (part.received && response.status !== 206) {
    part.chunks = [];
    part.received = 0;
  }
  part.total = totalFrom(response, part.received) || part.total;
  part.type = response.headers.get("Content-Type") || part.type || "video/mp4";
  if (!response.body) throw new Error("下载成片没成（没有内容）");
  const reader = response.body.getReader();
  const samples: Array<[number, number]> = [[performance.now(), part.received]];
  let shownAt = 0;
  setState(url, { status: "loading", loaded: part.received, total: part.total, speed: 0 });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    part.chunks.push(value);
    part.received += value.byteLength;
    const now = performance.now();
    samples.push([now, part.received]);
    while (samples.length > 2 && now - samples[0][0] > 3000) samples.shift();
    if (now - shownAt > 200) {
      shownAt = now;
      const [t0, b0] = samples[0];
      const speed = now > t0 ? ((part.received - b0) * 1000) / (now - t0) : 0;
      setState(url, { status: "loading", loaded: part.received, total: part.total, speed });
    }
  }
  if (part.total && part.received !== part.total) throw new Error("下载成片没下全");
  const blob = new Blob(part.chunks as BlobPart[], { type: part.type });
  await (await openCache()).put(
    url,
    new Response(blob, { headers: { "Content-Type": part.type, "Content-Length": String(blob.size) } })
  );
  partials.delete(url);
  everWorked = true;
  setState(url, { status: "ready", loaded: blob.size, total: blob.size, speed: 0 });
  await remember(url, blob.size);
}

function nextJob() {
  const open = (url: string) => {
    const status = states.get(url)?.status;
    return status !== "ready" && status !== "failed";
  };
  while (wanted.length) {
    const url = wanted.shift()!;
    if (open(url)) return { url, inBackground: false };
  }
  while (background.length) {
    const url = background[0];
    if (!open(url)) {
      background.shift();
      continue;
    }
    if (backgroundBudget <= 0 && !counted.has(url)) return null;
    background.shift();
    return { url, inBackground: true };
  }
  return null;
}

async function pump() {
  if (running || !videoCacheUsable.value) return;
  const job = nextJob();
  if (!job) return;
  const { url } = job;
  const controller = new AbortController();
  running = { url, controller };
  try {
    if (await lookUp(url)) {
      settle(url, true);
      return;
    }
    if (job.inBackground && !counted.has(url)) {
      counted.add(url);
      backgroundBudget--;
    }
    await download(url, controller.signal);
    settle(url, true);
  } catch (cause) {
    if (controller.signal.aborted) {
      // 让给点了的那条；下了的留着，状态回排队
      const part = partials.get(url);
      setState(url, { status: "queued", loaded: part?.received ?? 0, total: part?.total ?? 0, speed: 0 });
      trimPartials();
    } else {
      partials.delete(url);
      setState(url, { status: "failed", speed: 0 });
      // 头一回就读不了：多半是旧版软件没补跨端口许可，这回不再试，照旧边下边放
      if (!everWorked && cause instanceof TypeError) videoCacheUsable.value = false;
      settle(url, false);
    }
  } finally {
    running = null;
    if (videoCacheUsable.value) void pump();
    else {
      for (const url of [...waiters.keys()]) settle(url, false);
    }
  }
}

/**
 * 要看这一条：排到最前面，后台在下别的就先停下让它。下好回 true，下不了回 false（照旧边下边放）。
 */
export function wantVideo(url: string): Promise<boolean> {
  if (!videoCacheUsable.value) return Promise.resolve(false);
  const status = states.get(url)?.status;
  if (status === "ready") return Promise.resolve(true);
  if (status === "failed") states.delete(url);
  const promise = new Promise<boolean>(resolve => {
    waiters.set(url, [...(waiters.get(url) ?? []), resolve]);
  });
  if (running?.url !== url) {
    wanted = [url, ...wanted.filter(item => item !== url)];
    if (!states.has(url)) setState(url, { status: "queued" });
    if (running && !wanted.includes(running.url)) {
      background = [running.url, ...background.filter(item => item !== running!.url)];
      running.controller.abort();
    }
  }
  void pump();
  return promise;
}

/**
 * 视频阅卷页：这些成片照顺序在后台一条一条下（先查本机有没有，有的不算），这一轮最多下 limit 条。
 * 再调用就换成新的顺序、重新算条数。
 */
export function prefetchVideos(urls: readonly string[], limit = 3) {
  if (!videoCacheUsable.value) return;
  const unique = [...new Set(urls.filter(Boolean))];
  background = unique;
  backgroundBudget = limit;
  counted.clear();
  for (const url of unique) {
    if (!states.has(url)) {
      setState(url, { status: "queued" });
      void lookUp(url);
    }
  }
  void pump();
}

/** 离开视频阅卷页：后台的不下了（下了一半的留着）；点了要看的照样下完。 */
export function stopPrefetch() {
  background = [];
  if (running && !wanted.includes(running.url) && !waiters.has(running.url)) running.controller.abort();
}

/** 考生刚传上去的成片：手上那份直接存进本机，回看不用再从服务器下。 */
export async function seedCachedVideo(url: string, blob: Blob) {
  if (!videoCacheUsable.value || !url || states.get(url)?.status === "ready") return;
  try {
    const type = blob.type || "video/mp4";
    await (await openCache()).put(
      url,
      new Response(blob, { headers: { "Content-Type": type, "Content-Length": String(blob.size) } })
    );
    setState(url, { status: "ready", loaded: blob.size, total: blob.size, speed: 0 });
    settle(url, true);
    await remember(url, blob.size);
  } catch {
    /* 存不下就算了：回看时照样从服务器下 */
  }
}

/** 进度写成一句话：「8.2 / 24.7 MB · 约 20 秒」。 */
export function describeProgress(state: VideoCacheState | undefined) {
  if (!state) return "";
  const mb = (bytes: number) => (bytes / 1024 ** 2).toFixed(1);
  if (state.status === "ready") return `已下到本机（${mb(state.total || state.loaded)} MB），秒开`;
  if (state.status === "failed") return "没下下来，点播放直接放";
  if (state.status === "queued") return state.loaded ? `排队接着下（已下 ${mb(state.loaded)} MB）` : "排队下载";
  const left = state.total && state.speed > 0 ? Math.max(1, Math.round((state.total - state.loaded) / state.speed)) : 0;
  const amount = state.total ? `${mb(state.loaded)} / ${mb(state.total)} MB` : `${mb(state.loaded)} MB`;
  return left ? `下载中 ${amount} · 约 ${left} 秒` : `下载中 ${amount}`;
}

/** 测试用：清空内存里的状态（不动本机已存的），可以把本机上限调小。 */
export function resetVideoCacheForTest(maxBytes = MaxCacheBytes) {
  maxCacheBytes = maxBytes;
  running?.controller.abort();
  running = null;
  background = [];
  wanted = [];
  backgroundBudget = 0;
  counted.clear();
  states.clear();
  partials.clear();
  waiters.clear();
  for (const url of [...objectUrls.keys()]) forgetObjectUrl(url);
  everWorked = false;
  videoCacheUsable.value =
    typeof caches !== "undefined" && typeof fetch === "function" && typeof ReadableStream !== "undefined";
}

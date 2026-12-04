// 这里新写的（2026-12-04）：成片先整条下到本机再放——后台一条一条下、点了的先下（后台那条停下、下回接着下）、
// 下过的不再下、旧版软件读不了就照旧直接放、本机超了上限先删最久没看的。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cachedVideoUrl,
  describeProgress,
  prefetchVideos,
  resetVideoCacheForTest,
  seedCachedVideo,
  stopPrefetch,
  videoCacheState,
  videoCacheUsable,
  wantVideo
} from "./examVideoCache";

function bytes(size: number, seed: number) {
  return Uint8Array.from({ length: size }, (_, i) => (i * 7 + seed) % 251);
}

/** 假的服务器：每回送 4 个字节；pauseAt 让某一条下到第几个字节停住，等 release（好在下到一半时插队）。 */
function fakeServer(files: Record<string, Uint8Array>) {
  const calls: Array<{ url: string; range: string }> = [];
  const pauses = new Map<string, number>();
  let gates: Array<() => void> = [];
  const fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const range = (init.headers as Record<string, string> | undefined)?.Range ?? "";
    calls.push({ url, range });
    const data = files[url];
    if (!data) return new Response(null, { status: 404 });
    const start = range ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0;
    const body = data.subarray(start);
    let offset = 0;
    const signal = init.signal;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        signal?.addEventListener("abort", () => controller.error(new DOMException("停了", "AbortError")));
      },
      async pull(controller) {
        while (pauses.has(url) && start + offset >= pauses.get(url)!) {
          await new Promise<void>(resolve => gates.push(resolve));
        }
        await Promise.resolve();
        if (signal?.aborted) return;
        if (offset >= body.length) {
          controller.close();
          return;
        }
        controller.enqueue(body.slice(offset, offset + 4));
        offset += 4;
      }
    });
    const headers: Record<string, string> = { "Content-Type": "video/mp4", "Content-Length": String(body.length) };
    if (range) headers["Content-Range"] = `bytes ${start}-${data.length - 1}/${data.length}`;
    return new Response(stream, { status: range ? 206 : 200, headers });
  });
  return {
    fetch,
    calls,
    pauseAt: (url: string, at: number) => void pauses.set(url, at),
    waiting: () => gates.length,
    release: () => {
      pauses.clear();
      const open = gates;
      gates = [];
      open.forEach(resolve => resolve());
    }
  };
}

function fakeCaches() {
  const store = new Map<string, Response>();
  const cache = {
    put: vi.fn(async (url: string, response: Response) => void store.set(String(url), response)),
    match: vi.fn(async (url: string) => store.get(String(url))?.clone()),
    delete: vi.fn(async (url: string) => store.delete(String(url)))
  };
  return { store, cache, caches: { open: vi.fn(async () => cache) } };
}

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key)
  };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  throw new Error("等不到");
}

async function storedBytes(store: Map<string, Response>, url: string) {
  return new Uint8Array(await store.get(url)!.clone().arrayBuffer());
}

const A = "/uploads/exam/s1/answer-a.mp4";
const B = "/uploads/exam/s2/answer-b.mp4";
const C = "/uploads/exam/s3/answer-c.mp4";
let local: ReturnType<typeof fakeCaches>;

beforeEach(() => {
  local = fakeCaches();
  vi.stubGlobal("caches", local.caches);
  vi.stubGlobal("localStorage", fakeStorage());
  resetVideoCacheForTest();
});

afterEach(() => {
  resetVideoCacheForTest();
  vi.unstubAllGlobals();
});

describe("考试成片下到本机", () => {
  it("后台照顺序一条一条下，下好存进本机，能拿本机地址放", async () => {
    const files = { [A]: bytes(40, 1), [B]: bytes(24, 2) };
    const server = fakeServer(files);
    vi.stubGlobal("fetch", server.fetch);
    prefetchVideos([A, B]);
    expect(videoCacheState(B)?.status).toBe("queued");
    await until(() => videoCacheState(B)?.status === "ready");
    expect(server.calls.map(call => call.url)).toEqual([A, B]);
    expect(await storedBytes(local.store, A)).toEqual(files[A]);
    expect(await storedBytes(local.store, B)).toEqual(files[B]);
    expect(videoCacheState(A)).toMatchObject({ status: "ready", total: 40 });
    expect(await cachedVideoUrl(A)).toMatch(/^blob:/);
    expect(describeProgress(videoCacheState(A))).toContain("秒开");
  });

  it("点了的先下：后台那条停下让它，之后从断的地方接着下（带 Range），内容一字不差", async () => {
    const files = { [A]: bytes(400, 3), [B]: bytes(32, 4) };
    const server = fakeServer(files);
    vi.stubGlobal("fetch", server.fetch);
    server.pauseAt(A, 40);
    prefetchVideos([A]);
    await until(() => server.waiting() > 0);
    expect(await wantVideo(B)).toBe(true);
    expect(videoCacheState(B)?.status).toBe("ready");
    expect(videoCacheState(A)).toMatchObject({ status: "queued", loaded: 40 });
    server.release();
    await until(() => videoCacheState(A)?.status === "ready");
    expect(server.calls.map(call => [call.url, call.range])).toEqual([
      [A, ""],
      [B, ""],
      [A, "bytes=40-"]
    ]);
    expect(await storedBytes(local.store, A)).toEqual(files[A]);
  });

  it("本机已有的不再下", async () => {
    local.store.set(A, new Response(new Blob([bytes(12, 5)]), { headers: { "Content-Length": "12" } }));
    const server = fakeServer({});
    vi.stubGlobal("fetch", server.fetch);
    prefetchVideos([A]);
    await until(() => videoCacheState(A)?.status === "ready");
    expect(await wantVideo(A)).toBe(true);
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it("旧版软件读不了（跨端口没许可）：不再试，照旧直接放", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    expect(await wantVideo(A)).toBe(false);
    expect(videoCacheUsable.value).toBe(false);
    prefetchVideos([B]);
    expect(videoCacheState(B)).toBeUndefined();
    expect(await wantVideo(B)).toBe(false);
  });

  it("服务器上没有这条：这条算没下成，别的照下；再点再试", async () => {
    const server = fakeServer({ [B]: bytes(8, 6) });
    vi.stubGlobal("fetch", server.fetch);
    expect(await wantVideo(A)).toBe(false);
    expect(videoCacheState(A)?.status).toBe("failed");
    expect(videoCacheUsable.value).toBe(true);
    expect(await wantVideo(B)).toBe(true);
    expect(await wantVideo(A)).toBe(false);
    expect(server.calls.filter(call => call.url === A)).toHaveLength(2);
  });

  it("离开视频阅卷页：后台的停下，点了要看的照样下完", async () => {
    const server = fakeServer({ [A]: bytes(400, 7), [B]: bytes(400, 8), [C]: bytes(8, 9) });
    vi.stubGlobal("fetch", server.fetch);
    server.pauseAt(A, 40);
    prefetchVideos([A, B]);
    await until(() => server.waiting() > 0);
    stopPrefetch();
    await until(() => videoCacheState(A)?.status === "queued");
    expect(await wantVideo(C)).toBe(true);
    server.release();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(server.calls.map(call => call.url)).toEqual([A, C]);
    expect(videoCacheState(B)?.status).toBe("queued");
  });

  it("本机超了上限：先删最久没看的，刚下好的留着", async () => {
    resetVideoCacheForTest(50);
    const server = fakeServer({ [A]: bytes(30, 1), [B]: bytes(30, 2) });
    vi.stubGlobal("fetch", server.fetch);
    expect(await wantVideo(A)).toBe(true);
    expect(await wantVideo(B)).toBe(true);
    expect(local.store.has(A)).toBe(false);
    expect(local.store.has(B)).toBe(true);
    expect(videoCacheState(A)).toBeUndefined();
  });

  it("后台每一轮最多下 3 条（服务器出口大家共用），本机已有的不算", async () => {
    const D = "/uploads/exam/s4/answer-d.mp4";
    const E = "/uploads/exam/s5/answer-e.mp4";
    local.store.set(A, new Response(new Blob([bytes(8, 1)]), { headers: { "Content-Length": "8" } }));
    const server = fakeServer({ [B]: bytes(8, 2), [C]: bytes(8, 3), [D]: bytes(8, 4), [E]: bytes(8, 5) });
    vi.stubGlobal("fetch", server.fetch);
    prefetchVideos([A, B, C, D, E]);
    await until(() => videoCacheState(D)?.status === "ready");
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(server.calls.map(call => call.url)).toEqual([B, C, D]);
    expect(videoCacheState(E)?.status).toBe("queued");
    expect(await wantVideo(E)).toBe(true);
  });

  it("考生传完的成片手上那份直接存进本机，回看不用再下", async () => {
    const server = fakeServer({});
    vi.stubGlobal("fetch", server.fetch);
    await seedCachedVideo(A, new Blob([bytes(16, 6)], { type: "video/mp4" }));
    expect(videoCacheState(A)).toMatchObject({ status: "ready", total: 16 });
    expect(await wantVideo(A)).toBe(true);
    expect(await cachedVideoUrl(A)).toMatch(/^blob:/);
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it("进度写成一句话", () => {
    expect(describeProgress({ status: "loading", loaded: 8.2 * 1024 ** 2, total: 24.7 * 1024 ** 2, speed: 0.6 * 1024 ** 2 })).toBe(
      "下载中 8.2 / 24.7 MB · 约 28 秒"
    );
    expect(describeProgress({ status: "queued", loaded: 0, total: 0, speed: 0 })).toBe("排队下载");
    expect(describeProgress(undefined)).toBe("");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import budgetsFile from "../../../quality/performance-budgets.json";
import type { ExamMediaChunk, ExamMediaTicket, ExamMediaUploadResult } from "@/api/exam";
import { ChunkBytes, openableUrl } from "./comprehensive";
import { postToNetdisk, uploadMedia, type DirectPoster } from "./mediaUpload";

/**
 * 素材、成片直传网盘（12-04）。覆盖键：
 *   frontend.exam.mediaUpload.direct.requestsPerFile / frontend.exam.mediaUpload.direct.retriesMax
 */
const budgets = budgetsFile.budgets as Record<string, number>;
const noWait = async () => undefined;
const isFinal = (error: unknown) => error instanceof Error && error.message.startsWith("业务");

function video(size = 3000) {
  return new File([new Uint8Array(size)], "成片.mp4", { type: "video/mp4" });
}

type DirectTicket = Extract<ExamMediaTicket, { direct: true }>;

const direct = (key = "exam/s1/answer-0001.mp4"): DirectTicket => ({
  direct: true,
  host: "https://bucket.oss-cn-hangzhou.aliyuncs.com",
  fields: { key, policy: "p", OSSAccessKeyId: "id", Signature: "sig", success_action_status: "200", "x-oss-forbid-overwrite": "true" },
  url: `https://bucket.oss-cn-hangzhou.aliyuncs.com/${key}`,
  name: "成片.mp4",
  kind: "video",
  size: 3000
});

function chunkSender() {
  return vi.fn(
    async (chunk: ExamMediaChunk): Promise<ExamMediaUploadResult> => ({
      done: chunk.index === chunk.count - 1,
      received: chunk.index + 1,
      url: chunk.index === chunk.count - 1 ? "/uploads/exam/s1/answer-x.mp4" : null,
      name: chunk.name,
      kind: "video",
      size: chunk.size
    })
  );
}

describe("uploadMedia", () => {
  it("后台给了网盘通行证：直传网盘，一个文件只发两回请求，地址用网盘的", async () => {
    let requests = 0;
    const ask = vi.fn(async () => (requests++, direct()));
    const post = vi.fn<DirectPoster>(async (_ticket, file, onProgress) => {
      requests++;
      onProgress?.(file.size / 2, file.size);
    });
    const progress: number[] = [];
    const send = chunkSender();
    const result = await uploadMedia(video(), ask, send, isFinal, sent => progress.push(sent), undefined, post, noWait);
    expect(result).toMatchObject({ done: true, url: direct().url, name: "成片.mp4", kind: "video", size: 3000 });
    expect(requests).toBe(budgets["frontend.exam.mediaUpload.direct.requestsPerFile"]);
    expect(ask).toHaveBeenCalledWith("成片.mp4", 3000);
    expect(post.mock.calls[0][0]).toEqual(direct());
    expect(send).not.toHaveBeenCalled();
    expect(progress).toEqual([0, 1500, 3000]);
  });

  it("后台没配网盘：照旧分块传服务器", async () => {
    const send = chunkSender();
    const post = vi.fn<DirectPoster>();
    const file = video(ChunkBytes * 2 + 5);
    const result = await uploadMedia(file, async () => ({ direct: false }), send, isFinal, undefined, undefined, post, noWait);
    expect(result.url).toBe("/uploads/exam/s1/answer-x.mp4");
    expect(send).toHaveBeenCalledTimes(3);
    expect(post).not.toHaveBeenCalled();
  });

  it("后台还没升级（没有要通行证的口，回 404）：照旧分块传服务器", async () => {
    const send = chunkSender();
    const ask = vi.fn(async () => {
      throw Object.assign(new Error("Request failed with status code 404"), { response: { status: 404, data: null } });
    });
    const post = vi.fn<DirectPoster>();
    const result = await uploadMedia(video(), ask, send, isFinal, undefined, undefined, post, noWait);
    expect(result.url).toBe("/uploads/exam/s1/answer-x.mp4");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
  });

  it("直传断了：换一张新通行证再传，最多再试两回", async () => {
    const ask = vi.fn(async () => direct());
    let failures = 0;
    const post = vi.fn<DirectPoster>(async () => {
      if (failures < budgets["frontend.exam.mediaUpload.direct.retriesMax"]) {
        failures++;
        throw new Error("连不上网盘，请检查网络后重新上传。");
      }
    });
    const result = await uploadMedia(video(), ask, chunkSender(), isFinal, undefined, undefined, post, noWait);
    expect(result.url).toBe(direct().url);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenCalledTimes(3);
  });

  it("一直传不上：试满三回就报错，不再试", async () => {
    const post = vi.fn<DirectPoster>(async () => {
      throw new Error("传到网盘没成功（403），请重新上传。");
    });
    await expect(
      uploadMedia(video(), async () => direct(), chunkSender(), isFinal, undefined, undefined, post, noWait)
    ).rejects.toThrow("403");
    expect(post).toHaveBeenCalledTimes(1 + budgets["frontend.exam.mediaUpload.direct.retriesMax"]);
  });

  it("要通行证被拒（卷已撤回之类）：直接报，不传", async () => {
    const post = vi.fn<DirectPoster>();
    const ask = vi.fn(async () => {
      throw new Error("业务：试卷已撤回");
    });
    await expect(uploadMedia(video(), ask, chunkSender(), isFinal, undefined, undefined, post, noWait)).rejects.toThrow(
      "试卷已撤回"
    );
    expect(ask).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
  });

  it("要通行证时断网：隔一会儿再要", async () => {
    let calls = 0;
    const ask = vi.fn(async () => {
      if (calls++ === 0) throw new Error("网络断了");
      return direct();
    });
    const post = vi.fn<DirectPoster>(async () => undefined);
    const result = await uploadMedia(video(), ask, chunkSender(), isFinal, undefined, undefined, post, noWait);
    expect(result.url).toBe(direct().url);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("取消了：不再要通行证，也不重传", async () => {
    const ask = vi.fn(async () => direct());
    await expect(
      uploadMedia(video(), ask, chunkSender(), isFinal, undefined, () => true, vi.fn<DirectPoster>(), noWait)
    ).rejects.toThrow("已取消上传");
    expect(ask).not.toHaveBeenCalled();

    let cancelled = false;
    const post = vi.fn<DirectPoster>(async () => {
      cancelled = true;
      throw new Error("已取消上传");
    });
    await expect(
      uploadMedia(video(), ask, chunkSender(), isFinal, undefined, () => cancelled, post, noWait)
    ).rejects.toThrow("已取消上传");
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("等通行证时取消：凭证回来也不发文件", async () => {
    let cancelled = false;
    const ask = async () => {
      cancelled = true;
      return direct();
    };
    const send = chunkSender();
    const post = vi.fn<DirectPoster>();
    await expect(
      uploadMedia(video(), ask, send, isFinal, undefined, () => cancelled, post, noWait)
    ).rejects.toThrow("已取消上传");
    expect(post).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("取消后才收到网盘成功回应：不把文件记到作答", async () => {
    let cancelled = false;
    const post = vi.fn<DirectPoster>(async () => {
      cancelled = true;
    });
    const progress = vi.fn();
    await expect(
      uploadMedia(video(), async () => direct(), chunkSender(), isFinal, progress, () => cancelled, post, noWait)
    ).rejects.toThrow("已取消上传");
    expect(post).toHaveBeenCalledTimes(1);
    expect(progress).toHaveBeenCalledExactlyOnceWith(0, 3000);
  });

  it("分块传服务器那条路断了：不在外面整份重来（块自己的重试算数）", async () => {
    const send = vi.fn(async (): Promise<ExamMediaUploadResult> => {
      throw new Error("服务器断了");
    });
    await expect(
      uploadMedia(video(), async () => ({ direct: false }), send, isFinal, undefined, undefined, undefined, noWait)
    ).rejects.toThrow("服务器断了");
    expect(send).toHaveBeenCalledTimes(1 + budgets["frontend.exam.mediaUpload.retriesPerChunkMax"]);
  });
});

/** 假的 XMLHttpRequest：记下发去哪、表单里有什么；status 决定结果。 */
class FakeXhr {
  static last: FakeXhr | null = null;
  static status = 200;
  method = "";
  url = "";
  status = 0;
  body: FormData | null = null;
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = {
    onprogress: null
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  onloadend: (() => void) | null = null;
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  send(body: FormData) {
    FakeXhr.last = this;
    this.body = body;
    this.upload.onprogress?.({ lengthComputable: true, loaded: 1650, total: 3300 });
    queueMicrotask(() => {
      this.status = FakeXhr.status;
      if (this.status === 0) this.onerror?.();
      else this.onload?.();
      this.onloadend?.();
    });
  }
  abort() {
    this.onabort?.();
    this.onloadend?.();
  }
}

describe("postToNetdisk", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeXhr.status = 200;
  });

  it("通行证上的字段在前、文件放最后，表单传到网盘；进度按文件字节算", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const progress: Array<[number, number]> = [];
    await postToNetdisk(direct(), video(), (sent, total) =>
      progress.push([sent, total])
    );
    const xhr = FakeXhr.last!;
    expect([xhr.method, xhr.url]).toEqual(["POST", "https://bucket.oss-cn-hangzhou.aliyuncs.com"]);
    const names = [...xhr.body!.keys()];
    expect(names).toEqual(["key", "policy", "OSSAccessKeyId", "Signature", "success_action_status", "x-oss-forbid-overwrite", "file"]);
    expect(xhr.body!.get("key")).toBe("exam/s1/answer-0001.mp4");
    expect(xhr.body!.get("x-oss-forbid-overwrite")).toBe("true");
    expect((xhr.body!.get("file") as File).size).toBe(3000);
    expect(progress).toEqual([[1500, 3000]]);
  });

  it("网盘回 403、连不上：各报一句人话", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const ticket = direct();
    FakeXhr.status = 403;
    await expect(postToNetdisk(ticket, video())).rejects.toThrow("传到网盘没成功（403）");
    FakeXhr.status = 0;
    await expect(postToNetdisk(ticket, video())).rejects.toThrow("连不上网盘");
  });
});

describe("openableUrl", () => {
  it("网盘上的素材在软件自己的窗口里放（网盘默认地址在浏览器里会被强制下载），服务器上的照旧", () => {
    const far = "https://bucket.oss-cn-hangzhou.aliyuncs.com/exam/s1/answer-1.png";
    expect(openableUrl(far)).toBe(`view.html?u=${encodeURIComponent(far)}`);
    expect(openableUrl("/uploads/exam/s1/answer-1.png")).toBe("/uploads/exam/s1/answer-1.png");
    expect(openableUrl("https://bucket.oss-cn-hangzhou.aliyuncs.com/desktop-updates/x.exe")).toBe(
      "https://bucket.oss-cn-hangzhou.aliyuncs.com/desktop-updates/x.exe"
    );
    expect(openableUrl(null)).toBe("");
  });
});

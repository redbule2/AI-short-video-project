/**
 * 实战综合题的素材、成片怎么传（12-04）：先问后台要一张「通行证」，后台配了阿里云网盘就从这台电脑直接传上网盘，
 * 不经过服务器（服务器出口只有约 5 兆，网盘每秒十几 MB）；后台没配网盘（direct=false）就照旧一块 2MB 传服务器。
 * 直传没成（断网、通行证过期）隔一会儿换一张新通行证再传，最多再试两回；业务上被拒（卷已撤回、交卷了……）直接报。
 * 请求预算：直传一个文件 = 1 次要通行证 + 1 次传网盘（frontend.exam.mediaUpload.direct.*），峰值并发 1。
 */
import type { ExamMediaTicket, ExamMediaUploadResult } from "@/api/exam";
import { uploadInChunks, type ChunkSender, type IsFinalError } from "./comprehensive";

type DirectTicket = Extract<ExamMediaTicket, { direct: true }>;
export type TicketRequester = (name: string, size: number) => Promise<ExamMediaTicket>;
export type DirectPoster = (
  ticket: DirectTicket,
  file: File,
  onProgress?: (sent: number, total: number) => void,
  cancelled?: () => boolean
) => Promise<void>;

const RetryDelaysMs = [1500, 4000];
const CancelledText = "已取消上传";

/** 后台还没有「要通行证」这个口（还没升级的后台回 404/405）：当它没配网盘，照旧分块传。 */
function noTicketRoute(error: unknown) {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return status === 404 || status === 405;
}

/** 表单直传阿里云（PostObject）：通行证上的字段在前、文件放最后；带进度；cancelled() 为真就停。 */
export function postToNetdisk(
  ticket: DirectTicket,
  file: File,
  onProgress?: (sent: number, total: number) => void,
  cancelled?: () => boolean
): Promise<void> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const [name, value] of Object.entries(ticket.fields)) form.append(name, value);
    form.append("file", file, file.name);
    const xhr = new XMLHttpRequest();
    let timer: ReturnType<typeof setInterval> | undefined;
    xhr.open("POST", ticket.host);
    xhr.upload.onprogress = event => {
      // 进度里算上了表单头尾那几百字节：按比例折成文件的字节
      if (event.lengthComputable && event.total > 0)
        onProgress?.(Math.min(file.size, Math.round((event.loaded / event.total) * file.size)), file.size);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`传到网盘没成功（${xhr.status}），请重新上传。`));
    xhr.onerror = () => reject(new Error("连不上网盘，请检查网络后重新上传。"));
    xhr.onabort = () => reject(new Error(CancelledText));
    xhr.onloadend = () => clearInterval(timer);
    xhr.send(form);
    if (cancelled) timer = setInterval(() => cancelled() && xhr.abort(), 300);
  });
}

/**
 * 传一个文件，回的和分块上传一样（done、url、name、kind、size）。
 * askTicket 要通行证；sendChunk 是没配网盘时的分块上传；post 测试换掉真直传用。
 */
export async function uploadMedia(
  file: File,
  askTicket: TicketRequester,
  sendChunk: ChunkSender,
  isFinal: IsFinalError,
  onProgress?: (sent: number, total: number) => void,
  cancelled?: () => boolean,
  post: DirectPoster = postToNetdisk,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))
): Promise<ExamMediaUploadResult> {
  onProgress?.(0, file.size);
  const giveUp = (error: unknown, attempt: number) =>
    isFinal(error) ||
    !!cancelled?.() ||
    attempt >= RetryDelaysMs.length ||
    (error instanceof Error && error.message === CancelledText);
  for (let attempt = 0; ; attempt++) {
    if (cancelled?.()) throw new Error(CancelledText);
    let ticket: ExamMediaTicket;
    try {
      ticket = await askTicket(file.name, file.size);
    } catch (error) {
      if (noTicketRoute(error)) return uploadInChunks(file, sendChunk, isFinal, onProgress, cancelled, wait);
      if (giveUp(error, attempt)) throw error;
      await wait(RetryDelaysMs[attempt]);
      continue;
    }
    if (cancelled?.()) throw new Error(CancelledText);
    // 没配网盘：分块传服务器，断了的块它自己重试，这里不再整份重来
    if (!ticket.direct) return uploadInChunks(file, sendChunk, isFinal, onProgress, cancelled, wait);
    try {
      await post(ticket, file, onProgress, cancelled);
      if (cancelled?.()) throw new Error(CancelledText);
      onProgress?.(file.size, file.size);
      return { done: true, received: 1, url: ticket.url, name: ticket.name, kind: ticket.kind, size: ticket.size };
    } catch (error) {
      if (giveUp(error, attempt)) throw error;
      await wait(RetryDelaysMs[attempt]);
    }
  }
}

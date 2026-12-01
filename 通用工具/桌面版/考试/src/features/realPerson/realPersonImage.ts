// 壳子自己的（不是照搬的）：「真人库」的照片（2026-11-27）。
// 传之前：认类型；大于 3MB 或长边超过 2048 的缩成 jpg（小的原样传，脸的细节不丢）；另做一张长边 360 的缩略图。
// 看的时候：经壳子拿回图本身，做成本页的地址记下，同一张不拿第二回（最多记 200 张，最久没看的先丢）。
import { getRealPersonImage, type RealPersonImageData } from "@/api/realPerson";
import { fitSide } from "@/features/chat/chatModel";
import {
  PHOTO_MAX_BYTES,
  PHOTO_MAX_SIDE,
  PHOTO_TYPES,
  SIZE_MESSAGE,
  THUMB_MAX_BYTES,
  THUMB_SIDE,
  TYPE_MESSAGE,
  photoNeedsShrink
} from "./realPersonModel";

export interface PreparedPhoto {
  file: File;
  /** 缩略图；做不出来就没有（服务器那边会拿原图顶上） */
  thumb: File | null;
  width: number;
  height: number;
}

const rename = (name: string, ext: string) => `${(name || "照片").replace(/\.[^.]*$/, "")}.${ext}`;

async function draw(bitmap: ImageBitmap, size: { width: number; height: number }, type: string, quality: number) {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, size.width, size.height);
  const blob = await new Promise<Blob | null>(done => canvas.toBlob(done, type, quality));
  if (!blob) throw new Error("这张照片转不过来，换一张试试。");
  return blob;
}

export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  if (!PHOTO_TYPES.includes(file.type)) throw new Error(TYPE_MESSAGE);
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("这张照片打不开，换一张试试。");
  });
  try {
    const { width, height } = bitmap;
    let out = file;
    let size = { width, height };
    if (photoNeedsShrink(file.size, width, height)) {
      size = fitSide(width, height, PHOTO_MAX_SIDE);
      out = new File([await draw(bitmap, size, "image/jpeg", 0.92)], rename(file.name, "jpg"), {
        type: "image/jpeg"
      });
    }
    if (out.size > PHOTO_MAX_BYTES) throw new Error(SIZE_MESSAGE);
    const small = await draw(bitmap, fitSide(width, height, THUMB_SIDE), "image/webp", 0.82).catch(() => null);
    const thumb =
      small && small.size <= THUMB_MAX_BYTES
        ? new File([small], rename(file.name, "webp"), { type: "image/webp" })
        : null;
    return { file: out, thumb, width: size.width, height: size.height };
  } finally {
    bitmap.close();
  }
}

const MAX_KEPT = 200;
const kept = new Map<string, Promise<string>>();
const keyOf = (photoId: string, thumb: boolean) => `${thumb ? "t" : "f"}:${photoId}`;

/** 一张照片在本页的地址：拿过的直接给；没拿过的经壳子拿一回 */
export function photoUrl(
  photoId: string,
  thumb: boolean,
  fetch: (id: string, thumb: boolean) => Promise<RealPersonImageData> = getRealPersonImage
) {
  const key = keyOf(photoId, thumb);
  const old = kept.get(key);
  if (old) {
    kept.delete(key); // 挪到最后：最近看过
    kept.set(key, old);
    return old;
  }
  const url = fetch(photoId, thumb).then(data =>
    URL.createObjectURL(new Blob([data.bytes as BlobPart], { type: data.type || "image/jpeg" }))
  );
  url.catch(() => kept.delete(key)); // 没拿到：下回再拿
  kept.set(key, url);
  while (kept.size > MAX_KEPT) {
    const [first, drop] = kept.entries().next().value!;
    kept.delete(first);
    drop.then(URL.revokeObjectURL, () => {});
  }
  return url;
}

/** 照片删了：本页记着的地址也丢掉 */
export function forgetPhoto(photoId: string) {
  for (const thumb of [true, false]) {
    const key = keyOf(photoId, thumb);
    kept.get(key)?.then(URL.revokeObjectURL, () => {});
    kept.delete(key);
  }
}

// 壳子自己的（不是照搬的）：「真人库」里那些不碰网络、不碰页面的算法（2026-11-27）。
// 上限和后台 RealPersonRules 对得上：一张照片 8MB、缩略图 512KB、一个人 12 张；传之前长边缩到 2048，缩略图长边 360。
import type {
  RealPerson,
  RealPersonAngle,
  RealPersonLevel,
  RealPersonPhoto
} from "@/api/realPerson";

export const LEVELS: RealPersonLevel[] = ["管理员", "能上传", "只能用", "看不到"];
export const ANGLES: RealPersonAngle[] = ["正脸", "侧脸", "全身", "其他"];

export const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"];
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const PHOTO_MAX_SIDE = 2048;
/** 3MB 以内、长边也不超的原样传（不重压，脸的细节不丢） */
export const PHOTO_KEEP_BYTES = 3 * 1024 * 1024;
export const PHOTOS_PER_PERSON = 12;
export const THUMB_SIDE = 360;
export const THUMB_MAX_BYTES = 512 * 1024;
/** 挑真人当参考时最多带几张（出图一次最多垫 5 张，给别的参考图留位置） */
export const PICK_MAX = 3;

export const TYPE_MESSAGE = "只能放 png、jpg、webp 照片。";
export const SIZE_MESSAGE = "一张照片要在 8MB 以内。";

/** 每一档能做什么：页面上提一句 */
export const LEVEL_HINT: Record<RealPersonLevel, string> = {
  管理员: "能加人、传照片、删人，还能给别人分权限",
  能上传: "能加人、改资料、传照片；只能删自己传的照片",
  只能用: "能看、能挑来当参考，不能改",
  看不到: "真人库里的人和照片都看不到"
};

export const canUpload = (level: RealPersonLevel) => level === "管理员" || level === "能上传";
export const canManage = (level: RealPersonLevel) => level === "管理员";

/** 传之前要不要缩：大于 3MB 或长边超过 2048 的缩 */
export function photoNeedsShrink(bytes: number, width: number, height: number) {
  return bytes > PHOTO_KEEP_BYTES || Math.max(width, height) > PHOTO_MAX_SIDE;
}

const angleRank = (angle: string) => {
  const i = ANGLES.indexOf(angle as RealPersonAngle);
  return i < 0 ? ANGLES.length : i;
};

/** 照片按 正脸、侧脸、全身、其他 排，同一种照传的先后 */
export function sortedPhotos(photos: RealPersonPhoto[]) {
  return photos
    .map((photo, index) => ({ photo, index }))
    .sort((a, b) => angleRank(a.photo.angle) - angleRank(b.photo.angle) || a.index - b.index)
    .map(item => item.photo);
}

/** 卡片上摆哪一张：头一张正脸，没有正脸就排在最前的那张 */
export function coverOf(person: RealPerson): RealPersonPhoto | null {
  return sortedPhotos(person.photos)[0] ?? null;
}

/** 下一张默认是什么角度：缺正脸先补正脸，再侧脸、全身，都有了算其他 */
export function nextAngle(photos: RealPersonPhoto[]): RealPersonAngle {
  for (const angle of ["正脸", "侧脸", "全身"] as RealPersonAngle[]) {
    if (!photos.some(photo => photo.angle === angle)) return angle;
  }
  return "其他";
}

/** 挑真人当参考时默认勾哪几张：正脸、侧脸、全身各一张，不够再按顺序补，最多 max 张 */
export function defaultPick(photos: RealPersonPhoto[], max = PICK_MAX) {
  const sorted = sortedPhotos(photos);
  const picked: string[] = [];
  for (const angle of ["正脸", "侧脸", "全身"]) {
    const first = sorted.find(photo => photo.angle === angle);
    if (first && picked.length < max) picked.push(first.id);
  }
  for (const photo of sorted) {
    if (picked.length >= max) break;
    if (!picked.includes(photo.id)) picked.push(photo.id);
  }
  return picked;
}

/** 搜人：名字、说明里有这几个字（不分大小写，空格隔开的几段都要有） */
export function matchesPerson(person: RealPerson, query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = `${person.name} ${person.note ?? ""}`.toLowerCase();
  return words.every(word => text.includes(word));
}

/** 一个人的照片数那一行：「3 张：正脸 1、侧脸 1、全身 1」 */
export function photoSummary(photos: RealPersonPhoto[]) {
  if (!photos.length) return "还没有照片";
  const parts = ANGLES.map(angle => [angle, photos.filter(photo => photo.angle === angle).length] as const)
    .filter(([, n]) => n > 0)
    .map(([angle, n]) => `${angle} ${n}`);
  return `${photos.length} 张：${parts.join("、")}`;
}

/** 文件大小说人话 */
export function sizeText(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

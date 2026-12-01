// 壳子自己的（不是照搬的）：「真人库」的接口——团队里真人的脸部参考照片、谁能做什么（2026-11-27）。
// 后台在 new-video8-8 的 RealPersonController（/api/collaboration/real-person）；团队、权限都由后台按登录的人认，这里不传团队。
// 照片存在服务器的库里，只能经壳子登录后取（不是公开网址）。
import { http } from "@/utils/http";
import { unwrap, type ApiResponse } from "./reply";

/** 四档权限：管理员（加人、删人、改权限）、能上传（加人、传照片）、只能用（看、挑来当参考）、看不到 */
export type RealPersonLevel = "管理员" | "能上传" | "只能用" | "看不到";
export type RealPersonAngle = "正脸" | "侧脸" | "全身" | "其他";

export interface RealPersonPhoto {
  id: string;
  personId: string;
  angle: RealPersonAngle;
  /** png / jpg / webp */
  format: string;
  width: number | null;
  height: number | null;
  bytes: number;
  uploadedBy: string;
  createdAt: string;
  /** 我能不能改角度、删这张（管理员都能；能上传的只能动自己传的） */
  canEdit: boolean;
}

export interface RealPerson {
  id: string;
  name: string;
  note: string | null;
  /** 本人怎么同意的 */
  consentNote: string | null;
  createdBy: string;
  createdAt: string;
  updatedBy: string | null;
  updatedAt: string | null;
  photos: RealPersonPhoto[];
}

export interface RealPersonLibrary {
  currentUsername: string;
  level: RealPersonLevel;
  canUpload: boolean;
  canManage: boolean;
  /** 看不到的人这里是空的 */
  people: RealPerson[];
}

export interface SaveRealPerson {
  name: string;
  note: string;
  /** 本人同意用他的脸：不勾后台不让存 */
  consent: boolean;
  consentNote: string;
}

export interface RealPersonGrantMember {
  username: string;
  displayName: string;
  /** 团队负责人：永远是管理员，改不了 */
  isOwner: boolean;
  disabled: boolean;
  level: RealPersonLevel;
  /** 单独设过；false 是按默认那一档 */
  custom: boolean;
}

export interface RealPersonGrants {
  levels: RealPersonLevel[];
  defaultLevel: RealPersonLevel;
  members: RealPersonGrantMember[];
}

/** 一张照片本身（壳子拿回来的类型和字节） */
export interface RealPersonImageData {
  type: string;
  bytes: Uint8Array;
}

const BASE = "/api/collaboration/real-person";
const person = (id: string) => `${BASE}/people/${encodeURIComponent(id)}`;
const photo = (id: string) => `${BASE}/photos/${encodeURIComponent(id)}`;

export async function getRealPersonLibrary() {
  return unwrap(await http.request<ApiResponse<RealPersonLibrary>>("get", `${BASE}/library`));
}

export async function createRealPerson(data: SaveRealPerson) {
  return unwrap(await http.request<ApiResponse<RealPerson>>("post", `${BASE}/people`, { data }));
}

export async function updateRealPerson(id: string, data: SaveRealPerson) {
  return unwrap(await http.request<ApiResponse<RealPerson>>("put", person(id), { data }));
}

export async function deleteRealPerson(id: string) {
  return unwrap(await http.request<ApiResponse<boolean>>("delete", person(id)));
}

/** 传一张照片：角度、宽高放在网址参数里；缩略图另外传（uploadRealPersonThumb） */
export async function uploadRealPersonPhoto(
  personId: string,
  file: File,
  angle: RealPersonAngle,
  width: number,
  height: number
) {
  const data = new FormData();
  data.append("file", file);
  return unwrap(
    await http.request<ApiResponse<RealPersonPhoto>>("post", `${person(personId)}/photos`, {
      params: { angle, width, height },
      data
    })
  );
}

export async function uploadRealPersonThumb(photoId: string, file: File) {
  const data = new FormData();
  data.append("file", file);
  return unwrap(await http.request<ApiResponse<boolean>>("post", `${photo(photoId)}/thumb`, { data }));
}

export async function updateRealPersonPhoto(photoId: string, angle: RealPersonAngle) {
  return unwrap(
    await http.request<ApiResponse<RealPersonPhoto>>("put", photo(photoId), { data: { angle } })
  );
}

export async function deleteRealPersonPhoto(photoId: string) {
  return unwrap(await http.request<ApiResponse<boolean>>("delete", photo(photoId)));
}

/** 一张照片本身：thumb 为真取缩略图（没有缩略图时服务器回原图） */
export async function getRealPersonImage(photoId: string, thumb: boolean) {
  return http.request<RealPersonImageData>("get", `${photo(photoId)}/${thumb ? "thumb" : "image"}`, {
    binary: true
  });
}

export async function getRealPersonGrants() {
  return unwrap(await http.request<ApiResponse<RealPersonGrants>>("get", `${BASE}/grants`));
}

export async function saveRealPersonGrant(username: string, level: RealPersonLevel) {
  return unwrap(
    await http.request<ApiResponse<RealPersonGrantMember>>(
      "put",
      `${BASE}/grants/${encodeURIComponent(username)}`,
      { data: { level } }
    )
  );
}

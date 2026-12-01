// 壳子自己的（不是照搬的）：「真人库」里那些算法的测试（2026-11-27）。
import { describe, expect, it } from "vitest";
import type { RealPerson, RealPersonAngle, RealPersonPhoto } from "@/api/realPerson";
import {
  PICK_MAX,
  canManage,
  canUpload,
  coverOf,
  defaultPick,
  matchesPerson,
  nextAngle,
  photoNeedsShrink,
  photoSummary,
  sizeText,
  sortedPhotos
} from "./realPersonModel";

const photo = (id: string, angle: RealPersonAngle): RealPersonPhoto => ({
  id,
  personId: "p1",
  angle,
  format: "jpg",
  width: 1200,
  height: 1600,
  bytes: 300 * 1024,
  uploadedBy: "zhang",
  createdAt: "2026-11-27T10:00:00",
  canEdit: true
});

const person = (photos: RealPersonPhoto[], name = "童大圣", note: string | null = "店长"): RealPerson => ({
  id: "p1",
  name,
  note,
  consentNote: null,
  createdBy: "flytop",
  createdAt: "2026-11-27T10:00:00",
  updatedBy: null,
  updatedAt: null,
  photos
});

describe("真人库：权限", () => {
  it("四档各能做什么", () => {
    expect([canUpload("管理员"), canManage("管理员")]).toEqual([true, true]);
    expect([canUpload("能上传"), canManage("能上传")]).toEqual([true, false]);
    expect([canUpload("只能用"), canManage("只能用")]).toEqual([false, false]);
    expect([canUpload("看不到"), canManage("看不到")]).toEqual([false, false]);
  });
});

describe("真人库：照片", () => {
  it("按正脸、侧脸、全身、其他排，同一种照先后", () => {
    const list = [photo("a", "其他"), photo("b", "侧脸"), photo("c", "正脸"), photo("d", "正脸"), photo("e", "全身")];
    expect(sortedPhotos(list).map(p => p.id)).toEqual(["c", "d", "b", "e", "a"]);
  });

  it("卡片摆头一张正脸，没有正脸摆排在最前的", () => {
    expect(coverOf(person([photo("a", "全身"), photo("b", "正脸")]))?.id).toBe("b");
    expect(coverOf(person([photo("a", "其他"), photo("b", "侧脸")]))?.id).toBe("b");
    expect(coverOf(person([]))).toBeNull();
  });

  it("下一张默认角度：缺什么补什么", () => {
    expect(nextAngle([])).toBe("正脸");
    expect(nextAngle([photo("a", "正脸")])).toBe("侧脸");
    expect(nextAngle([photo("a", "正脸"), photo("b", "侧脸")])).toBe("全身");
    expect(nextAngle([photo("a", "正脸"), photo("b", "侧脸"), photo("c", "全身")])).toBe("其他");
  });

  it("挑当参考的默认勾：正脸、侧脸、全身各一张，最多 3 张", () => {
    const list = [photo("a", "正脸"), photo("b", "正脸"), photo("c", "侧脸"), photo("d", "全身"), photo("e", "其他")];
    expect(defaultPick(list)).toEqual(["a", "c", "d"]);
    expect(defaultPick([photo("a", "正脸"), photo("b", "正脸"), photo("e", "其他")])).toEqual(["a", "b", "e"]);
    expect(defaultPick([photo("e", "其他")])).toEqual(["e"]);
    expect(defaultPick(list, 2)).toEqual(["a", "c"]);
    expect(PICK_MAX).toBe(3);
  });

  it("大于 3MB 或长边超过 2048 的才缩", () => {
    expect(photoNeedsShrink(2 * 1024 * 1024, 2048, 1500)).toBe(false);
    expect(photoNeedsShrink(4 * 1024 * 1024, 1200, 1600)).toBe(true);
    expect(photoNeedsShrink(500 * 1024, 4000, 3000)).toBe(true);
  });

  it("照片数那一行、大小说人话", () => {
    expect(photoSummary([])).toBe("还没有照片");
    expect(photoSummary([photo("a", "正脸"), photo("b", "正脸"), photo("c", "全身")])).toBe("3 张：正脸 2、全身 1");
    expect(sizeText(300 * 1024)).toBe("300KB");
    expect(sizeText(2.5 * 1024 * 1024)).toBe("2.5MB");
  });
});

describe("真人库：搜人", () => {
  it("名字、说明里有就算，几段都要有", () => {
    const p = person([], "童大圣", "店长 常演老板");
    expect(matchesPerson(p, "")).toBe(true);
    expect(matchesPerson(p, "大圣")).toBe(true);
    expect(matchesPerson(p, "店长 老板")).toBe(true);
    expect(matchesPerson(p, "店长 厨师")).toBe(false);
    expect(matchesPerson(person([], "Tom", null), "tom")).toBe(true);
  });
});

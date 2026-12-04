import { describe, expect, it } from "vitest";
import { paperDay, paperOptionLabel } from "./paperLabel";

/** 同名卷标日子（2026-12-03）：今年只写月日、往年带年、取不到不硬写。 */
describe("paperLabel", () => {
  const now = new Date(2026, 11, 3, 12, 0, 0);

  it("今年的卷只写月日，往年的带上年", () => {
    expect(paperDay("2026-11-27T05:45:03", now)).toBe("11-27");
    expect(paperDay("2025-12-30T23:59:59", now)).toBe("2025-12-30");
  });

  it("照服务器给的年月日写，不按本机时区挪一天", () => {
    expect(paperDay("2026-12-03T00:10:27", now)).toBe("12-03");
    expect(paperDay("2026-12-03T23:50:00Z", now)).toBe("12-03");
  });

  it("没有日子就不写", () => {
    expect(paperDay(null, now)).toBe("");
    expect(paperDay("", now)).toBe("");
    expect(paperDay("昨天", now)).toBe("");
  });

  it("下拉框里两张同名卷分得开", () => {
    const old = { title: "第 3 课 主体与关系", status: "已归档", createdAt: "2026-11-27T05:45:03" };
    const fresh = { title: "第 3 课 主体与关系", status: "已发布", createdAt: "2026-12-03T05:10:27" };
    expect(paperOptionLabel(old, now)).toBe("第 3 课 主体与关系(已归档 · 11-27)");
    expect(paperOptionLabel(fresh, now)).toBe("第 3 课 主体与关系(已发布 · 12-03)");
    expect(paperOptionLabel({ title: "卷", status: "已发布" }, now)).toBe("卷(已发布)");
  });
});

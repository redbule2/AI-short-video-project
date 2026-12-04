import { beforeEach, describe, expect, it, vi } from "vitest";

/** 同一条提示连弹(连点保存、按住 Ctrl+S)只留一条、标上次数(2026-12-03 他定:别一下子弹四遍)。 */

const elMessage = vi.hoisted(() =>
  vi.fn((_options: { grouping?: boolean }) => ({ close: vi.fn() }))
);
vi.mock("element-plus", () => ({ ElMessage: elMessage }));

beforeEach(() => elMessage.mockClear());

// 测试跑在 node 里没有 document:带参数的都给个 appendTo
describe("message 提示", () => {
  it("同一条提示默认合并成一条", async () => {
    const { message } = await import("./message");
    message("第 1 题必须填写题干。", { type: "error", appendTo: "body" });
    message("已保存");
    expect(elMessage.mock.calls.map(([options]) => options.grouping)).toEqual([
      true,
      true
    ]);
  });

  it("个别地方要一条条弹,还能关掉合并", async () => {
    const { message } = await import("./message");
    message("x", { type: "info", appendTo: "body", grouping: false });
    expect(elMessage.mock.calls[0][0]).toMatchObject({ grouping: false });
  });
});

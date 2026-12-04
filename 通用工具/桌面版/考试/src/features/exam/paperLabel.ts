/**
 * 卷名后面标的日子（2026-12-03 用户要求：两张同名卷在成绩总览里分不出来）。
 * 标建卷那天：今年的写「11-27」，往年的写「2025-11-27」。
 * 直接取服务器给的字符串里的年月日，不按本机时区换算（换算了会差一天）。
 */
export function paperDay(
  createdAt: string | null | undefined,
  now = new Date()
): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(createdAt ?? "");
  if (!match) return "";
  const [, year, month, day] = match;
  return Number(year) === now.getFullYear()
    ? `${month}-${day}`
    : `${year}-${month}-${day}`;
}

/** 下拉框里的一张卷：「卷名(状态 · 11-27)」。 */
export function paperOptionLabel(
  paper: { title: string; status: string; createdAt?: string | null },
  now = new Date()
): string {
  const tail = [paper.status, paperDay(paper.createdAt, now)]
    .filter(Boolean)
    .join(" · ");
  return `${paper.title}(${tail})`;
}

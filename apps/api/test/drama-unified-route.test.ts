/**
 * GET /api/drama/unified 读侧回退守卫（F8/N4）。
 *
 * 数据卷文件损坏或 items 为空时必须回退仓库基线；任务永不写空
 * 文件，空 items 只可能是损坏/截断，不能当好文件遮蔽基线。
 */
import { describe, expect, it } from "vitest";
import { parseUnifiedFileContent } from "../src/routes/drama-unified.ts";

describe("parseUnifiedFileContent", () => {
  it("非空 items 视为可用", () => {
    const parsed = parseUnifiedFileContent(
      JSON.stringify({ snapshotDate: "2026-12-11", total: 1, items: [{ title: "剧" }] }),
    );
    expect(parsed?.snapshotDate).toBe("2026-12-11");
  });

  it("items 为空视为坏文件（继续回退下一候选）", () => {
    expect(parseUnifiedFileContent(JSON.stringify({ snapshotDate: "2026-12-11", items: [] }))).toBeNull();
  });

  it("items 非数组或 JSON 损坏视为坏文件", () => {
    expect(parseUnifiedFileContent(JSON.stringify({ items: "x" }))).toBeNull();
    expect(parseUnifiedFileContent("{not json")).toBeNull();
  });
});

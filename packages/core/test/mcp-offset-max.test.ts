import { describe, it, expect } from "vitest";
import {
  ListPluginsInput,
  ListFavoritesInput,
  SearchFavoritesInput,
  ListSearchHistoryInput,
} from "../src/mcp-schemas.ts";

// MCP 分页 offset 必须有上界：无上界时 1e9 / 9e15 这类 offset 可直达
// 下游 PG OFFSET，放大扫描成本（zod safe-int 只挡 >2^53 的值）。
// 上界与站内路由口径一致（crawl-operations / jobs 的 max(100_000)）。
describe("MCP offset 上界", () => {
  const cases = [
    ["ListPluginsInput", ListPluginsInput, {}],
    ["ListFavoritesInput", ListFavoritesInput, {}],
    ["SearchFavoritesInput", SearchFavoritesInput, { query: "x" }],
    ["ListSearchHistoryInput", ListSearchHistoryInput, {}],
  ] as const;

  for (const [name, schema, base] of cases) {
    it(`${name}: offset 100_000 通过、100_001 与 1e9 拒绝、缺省 0`, () => {
      expect(schema.parse({ ...base, offset: 100_000 }).offset).toBe(100_000);
      expect(schema.safeParse({ ...base, offset: 100_001 }).success).toBe(false);
      expect(schema.safeParse({ ...base, offset: 1_000_000_000 }).success).toBe(false);
      expect(schema.parse({ ...base }).offset).toBe(0);
    });
  }
});

/**
 * docs/wiki 与代码口径一致性守卫：MCP 工具数。
 *
 * 旧错回放：docs/wiki/07-mcp.md 曾写「45 个工具 / 只读 32」，wiki/README.md 写
 * 「44 个工具」，而事实源 packages/core/src/mcp-schemas.ts 的 MCP_TOOL_DEFS 是
 * 42（29 read / 12 write / 1 admin），metrics.json.mcpTools 同口径。
 * 文档数字必须从 metrics.json 派生，不钉死快照，也不允许旧说法残留。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
function repoRoot(): string {
  let dir = resolve(HERE, "..", "..", "..");
  for (let i = 0; i < 4; i += 1) {
    if (existsSync(join(dir, "wiki.md")) && existsSync(join(dir, "docs", "wiki"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("无法定位仓库根目录");
}
const ROOT = repoRoot();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const METRICS = JSON.parse(read("docs/metrics.json")) as { mcpTools: { total: number; read: number; write: number; admin: number } };

describe("docs/wiki MCP 工具数与 metrics.json 事实源一致", () => {
  const M07 = () => read("docs/wiki/07-mcp.md");
  const MREADME = () => read("docs/wiki/README.md");
  const T = METRICS.mcpTools.total;
  const R = METRICS.mcpTools.read;

  it("07-mcp.md 工具总数从 metrics 派生，无 45/44 旧说法", () => {
    expect(M07()).toContain(`**${T} 个工具定义**`);
    expect(M07()).not.toContain("45 个工具");
    expect(MREADME()).toContain(`${T} 个工具`);
    expect(MREADME()).not.toContain("44 个工具");
  });

  it("07-mcp.md 只读数从 metrics 派生，无 32 个只读旧说法", () => {
    expect(M07()).not.toContain("只读 32");
    expect(M07()).not.toContain("32 个只读");
    expect(M07()).toContain(`只读 ${R}`);
  });
});

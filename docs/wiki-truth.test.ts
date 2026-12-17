// docs/wiki 真值守卫：docs/wiki 里的路由/工具数字必须与事实源一致。
// 事实源：docs/metrics.json（生成物：restRoutes / mcpTools）+ packages/core/src/mcp-schemas.ts
// （MCP_TOOL_DEFS 源码注册点）。REST 数无法静态枚举，以生成物 metrics.json 为准；
// MCP 数从源码注册点现算，再与 metrics.json 交叉核对。
// 运行：node run-guard.mjs docs/wiki-truth.test.ts（"vitest" 经 shim 重定向，无需 node_modules）。
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const repoRoot = process.env.WIKI_GUARD_REPO_ROOT
  ? fileURLToPath(process.env.WIKI_GUARD_REPO_ROOT)
  : fileURLToPath(new URL("..", new URL(import.meta.url)));

const WIKI_DIR = join(repoRoot, "docs", "wiki");
const metrics = JSON.parse(readFileSync(join(repoRoot, "docs", "metrics.json"), "utf8"));
const REST = String(metrics.restRoutes);
const MCP = metrics.mcpTools; // { total, read, write, admin }

// ---- 事实源：MCP_TOOL_DEFS 源码注册点（先断言锚点存在，防 -1 静默空串）----
const schemas = readFileSync(join(repoRoot, "packages/core/src/mcp-schemas.ts"), "utf8");
const defStart = schemas.indexOf("MCP_TOOL_DEFS");
const defOpen = schemas.indexOf("[", defStart);
const defClose = schemas.indexOf("\n];", defOpen);
if (defStart < 0 || defOpen < 0 || defClose < 0) {
  throw new Error("mcp-schemas.ts 里找不到 MCP_TOOL_DEFS 数组锚点");
}
const defBlock = schemas.slice(defOpen, defClose);
const mcpTotalSrc = (defBlock.match(/\bname: "/g) || []).length;
const mcpReadSrc = (defBlock.match(/scope: "read"/g) || []).length;
const mcpWriteSrc = (defBlock.match(/scope: "write"/g) || []).length;
const mcpAdminSrc = (defBlock.match(/scope: "admin"/g) || []).length;

// ---- docs/wiki 全文 ----
const wikiFiles = readdirSync(WIKI_DIR).filter((f) => f.endsWith(".md"));
const wikiText = new Map(
  wikiFiles.map((f) => [f, readFileSync(join(WIKI_DIR, f), "utf8")]),
);
function wikiOf(file) {
  const t = wikiText.get(file);
  if (t === undefined) throw new Error(`docs/wiki/${file} 读取失败`);
  return t;
}

describe("docs/wiki 真值守卫", () => {
  it("MCP 源码注册点数与 metrics.json 交叉一致", () => {
    expect(mcpTotalSrc).toEqual(MCP.total);
    expect(mcpReadSrc).toEqual(MCP.read);
    expect(mcpWriteSrc).toEqual(MCP.write);
    expect(mcpAdminSrc).toEqual(MCP.admin);
    expect(mcpTotalSrc).toEqual(mcpReadSrc + mcpWriteSrc + mcpAdminSrc);
  });

  it("01-architecture.md REST 口径 = metrics.restRoutes", () => {
    expect(wikiOf("01-architecture.md")).toContain(`REST 路由×${REST}`);
  });

  it("02-api.md REST 口径 = metrics.restRoutes（4 处）", () => {
    const t = wikiOf("02-api.md");
    expect(t).toContain(`**${REST} 条 REST 路由**`);
    expect(t).toContain(`Fastify + ${REST} 条路由`);
    expect(t).toContain(`## 3. REST 路由清单（注册实测 ${REST} 条）`);
    expect(t).toContain(`共 **${REST} 条**`);
  });

  it("07-mcp.md MCP 口径 = 源码注册点（总量 + 读写 admin 拆分）", () => {
    const t = wikiOf("07-mcp.md");
    expect(t).toContain(`**${MCP.total} 个工具定义**`);
    expect(t).toContain(
      `全部 ${MCP.total} 个工具：只读 ${MCP.read} / 写 ${MCP.write} / admin ${MCP.admin}`,
    );
  });

  it("10-bento REST 与 MCP 口径 = 事实源", () => {
    const t = wikiOf("10-bento-diy-and-advanced-algorithms.md");
    expect(t).toContain(`${REST} 条 REST 路由`);
    expect(t).toContain(`中枢共挂载 ${REST} 条路由`);
    expect(t).toContain(`${MCP.total} 个 MCP 标准工具`);
    expect(t).toContain(
      `**${MCP.total} 个标准工具**（${MCP.read} read / ${MCP.write} write / ${MCP.admin} admin）`,
    );
  });

  it("README.md REST 与 MCP 口径 = 事实源", () => {
    const t = wikiOf("README.md");
    expect(t).toContain(`${REST} 条 REST 路由`);
    expect(t).toContain(`${MCP.total} 个工具（${MCP.read} 只读 / ${MCP.write} 写 / ${MCP.admin} admin）`);
  });

  it("PG 跨方言套件口径 = 入口脚本登记文件 × 各文件用例数", () => {
    // 事实源：scripts/run-pg-suite.mjs 登记的套件文件 + 各文件 it/test 用例数现算
    const entry = readFileSync(join(repoRoot, "scripts", "run-pg-suite.mjs"), "utf8");
    const spawnAnchor = entry.indexOf("node_modules/vitest/vitest.mjs");
    if (spawnAnchor < 0) throw new Error("run-pg-suite.mjs 找不到 vitest spawn 锚点");
    const suiteFiles = Array.from(
      entry.slice(spawnAnchor).matchAll(/packages\/store\/test\/[\w.-]+\.e2e\.test\.ts/g),
    ).map((m) => m[0]);
    expect(suiteFiles.length, "入口脚本未登记任何 PG 套件文件").toBeGreaterThan(0);
    const pgTotal = suiteFiles.reduce((sum, f) => {
      const src = readFileSync(join(repoRoot, ...f.split("/")), "utf8");
      return sum + (src.match(/\bit\(|\btest\(/g) || []).length;
    }, 0);
    expect(wikiOf("01-architecture.md")).toContain(
      `PostgreSQL 跨方言套件 ${pgTotal} 项（${suiteFiles.length} 个文件`,
    );
    expect(wikiOf("09-run-and-test.md")).toContain(`PG 跨方言套件 ${pgTotal} 项`);
    expect(wikiOf("11-operations.md")).toContain(`PG 跨方言套件 ${pgTotal} 项`);
  });

  it("docs/wiki 不含旧口径 stale 串（415/307/45/44 时代）", () => {
    const stale = [
      "415 条 REST 路由",
      "Fastify + 415 条路由",
      "307 条 REST 路由",
      "共挂载 307 条路由",
      "REST 路由×307",
      "45 个工具定义",
      "全部 45 个工具",
      "32 个只读工具",
      "44 个工具",
    ];
    for (const [file, text] of wikiText) {
      for (const s of stale) {
        expect(text.includes(s), `docs/wiki/${file} 含 stale 串「${s}」`).toBe(false);
      }
    }
  });
});

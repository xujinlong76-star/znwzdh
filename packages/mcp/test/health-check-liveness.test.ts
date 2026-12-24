/**
 * MCP health_check 存活误判守卫（线79 F3/I4 活缺陷）。
 *
 * 缺陷：MCP health_check 两处 updateSiteHealth 都不传 markBroken，
 * 而仓储默认「失败且未传 → broken」——单次超时/5xx/404 经 MCP 路径
 * 即标已失效，绕过存活硬门槛（broken 只认死亡证据链连续 ≥2，
 * 疑似证据永不自动升格）。
 *
 * 本守卫走真实 MCP 处理器：站点域名不可达（.example 保留域，
 * 探活必然失败），单次 health_check 后 status 必须保持 active，
 * 只累疑似计数（consecutive_failures=1），不得标 broken。
 * 升格 broken 只允许巡检死亡证据链显式 markBroken:true。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, loadConfig, type AppContext } from "@navhub/api";
import { createHandlers } from "../src/handlers.ts";
import type { McpScope, ToolContext } from "../src/tools.ts";

let dir: string;
let ctx: AppContext;
let handlers: ReturnType<typeof createHandlers>;

const FULL: ToolContext = {
  actor: "mcp:liveness-guard",
  scopes: ["read", "write"],
  has: (s: McpScope) => s === "read" || s === "write",
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-mcp-liveness-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "liveness.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
    fetch: { timeoutMs: 1200, maxBytes: 131072, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  handlers = createHandlers(ctx);
  await ctx.repo.createCategory({ id: "lc0", title: "存活根" });
  await ctx.repo.createCategory({ id: "lc1", title: "存活类目", parentId: "lc0" });
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("MCP health_check 单次失败不标 broken", () => {
  it("不可达站点单次探活失败后 status 保持 active，只累疑似计数", async () => {
    const url = "https://mcp-liveness-guard.example/unreachable";
    await handlers.create_site({ url, title: "不可达站", categoryId: "lc1", enrich: false }, FULL);
    const before = await ctx.repo.findSiteByUrl(url);
    expect(before).not.toBeNull();
    expect(before!.status).toBe("active");

    const res = await handlers.health_check({ limit: 10 }, FULL);
    const body = JSON.parse(res.content.map((c) => c.text).join(""));
    // 本次探活确实失败（不是假绿：失败结果必须在报告里）
    expect(body.checked).toBeGreaterThan(0);
    expect(body.results.some((r: { url: string; ok: boolean }) => r.url === url && r.ok === false)).toBe(true);

    const after = await ctx.repo.findSiteByUrl(url);
    // 硬门槛：单次失败（超时/DNS/5xx/404 任一）永不自动升 broken
    expect(after!.status).toBe("active");
    expect(await ctx.repo.getConsecutiveFailures(after!.id)).toBe(1);
  });
});

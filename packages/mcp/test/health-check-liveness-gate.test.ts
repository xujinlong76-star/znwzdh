/**
 * 170 阻断项守卫：MCP health_check 写路径必须与进程内巡检同过
 * 「连续失败 ≥2 + 硬条件」双门（149 铁律①② / 159 口径）。
 *
 * 修复前两处 updateSiteHealth 均不传 markBroken，store 语义为
 * ok=false 且 markBroken≠false 即置 broken——单次 403/超时即标死。
 * 本 fixture 走真实 handler + 真实 SQLite，只 mock 抓取层（不触网）：
 * 一轮后任何站不得 broken；两轮后只有硬证据站（404 / SOFT_404
 * 置信恰 0.9 / DNS dead 档）broken，403 清零、超时与低置信停放
 * 只计数不标死。broken 站恢复健康后应回 active（与巡检任务同口径）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HEALTHY_BODY =
  "<html><head><title>正常站点</title></head><body>" +
  "<p>这里是正常站点内容，介绍产品功能、使用方法与常见问题，文字足够丰富真实。</p>".repeat(20) +
  "</body></html>";
// 两个 404 关键词命中 → auditPageHealth 产出 SOFT_404，置信恰为 0.9（边界值，见 core 守卫钉住）。
const SOFT_404_BODY =
  "<html><head><title>404 not found</title></head><body><p>页面未找到，您访问的内容不存在。</p></body></html>";
// 低信息熵、无停放关键词 → SUSPICIOUS_PARKED 置信 0.7，永不达硬条件。
const PARKED_LOW_BODY = "<html><body>" + "ab ".repeat(80) + "</body></html>";

const hoisted = vi.hoisted(() => ({ recovered: false }));

vi.mock("@navhub/ai", async (importOriginal) => {
  const mod = (await importOriginal()) as Record<string, unknown>;
  const reply = (url: string, status: number, body: string) => ({
    finalUrl: url,
    status,
    contentType: "text/html",
    body,
    truncated: false,
    bytes: body.length,
    redirects: [] as string[],
  });
  return {
    ...mod,
    guardedFetch: async (url: string) => {
      if (url.includes("bot403.example")) return reply(url, 403, "<html><body>Forbidden</body></html>");
      if (url.includes("timeout.example")) throw new Error("请求超时 timeout");
      if (url.includes("dns.example")) throw new Error("getaddrinfo ENOTFOUND dns.example");
      if (url.includes("gone404.example")) {
        return hoisted.recovered ? reply(url, 200, HEALTHY_BODY) : reply(url, 404, "<html><body>gone</body></html>");
      }
      if (url.includes("soft404.example")) return reply(url, 200, SOFT_404_BODY);
      if (url.includes("parked-low.example")) return reply(url, 200, PARKED_LOW_BODY);
      return reply(url, 200, HEALTHY_BODY);
    },
  };
});

const { createContext, loadConfig } = await import("@navhub/api");
const { createHandlers } = await import("../src/handlers.ts");
import type { AppContext } from "@navhub/api";
import type { McpScope, ToolContext } from "../src/tools.ts";

let dir: string;
let ctx: AppContext;
let handlers: ReturnType<typeof createHandlers>;

const FULL: ToolContext = {
  actor: "mcp:liveness-gate",
  scopes: ["read", "write"],
  has: (s: McpScope) => s === "read" || s === "write",
};

const HOSTS = [
  "bot403.example",
  "timeout.example",
  "dns.example",
  "gone404.example",
  "soft404.example",
  "parked-low.example",
] as const;
const ids = new Map<string, string>();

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
  await ctx.repo.createCategory({ id: "c0", title: "存活门根" });
  const cat = await ctx.repo.createCategory({ id: "c1", title: "存活门类目", parentId: "c0" });
  for (const host of HOSTS) {
    const site = await ctx.repo.createSite({ url: `https://${host}/`, title: host, categoryId: cat.id } as never);
    ids.set(host, site.id);
  }
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
  // isolate:false 卫生：本文件跨模块 mock 了 @navhub/ai，必须清掉模块缓存。
  vi.resetModules();
});

async function stateOf(host: string): Promise<{ status: string; failures: number }> {
  const site = await ctx.repo.getSite(ids.get(host)!);
  return { status: site!.status, failures: await ctx.repo.getConsecutiveFailures(ids.get(host)!) };
}

describe("MCP health_check 存活判定门（170）", () => {
  it("单次 403/超时/404/软404/DNS 均不标 broken（149 铁律②）", async () => {
    await handlers.health_check({ limit: 200 }, FULL);
    for (const host of HOSTS) {
      expect((await stateOf(host)).status, host).toBe("active");
    }
    // bot-blocked 计数清零；其余失败只计数 +1。
    expect((await stateOf("bot403.example")).failures).toBe(0);
    for (const host of HOSTS.filter((h) => h !== "bot403.example")) {
      expect((await stateOf(host)).failures, host).toBe(1);
    }
  });

  it("连续两次：只有硬证据（404/SOFT_404 0.9/DNS dead）broken，403/超时/低置信停放永不标死", async () => {
    await handlers.health_check({ limit: 200 }, FULL);
    for (const host of ["gone404.example", "soft404.example", "dns.example"]) {
      expect((await stateOf(host)).status, host).toBe("broken");
    }
    expect(await stateOf("bot403.example")).toEqual({ status: "active", failures: 0 });
    expect(await stateOf("timeout.example")).toEqual({ status: "active", failures: 2 });
    expect(await stateOf("parked-low.example")).toEqual({ status: "active", failures: 2 });
  });

  it("broken 站巡检恢复健康后回 active（与 health-check.task 同口径）", async () => {
    hoisted.recovered = true;
    await handlers.health_check({ limit: 200 }, FULL);
    expect(await stateOf("gone404.example")).toEqual({ status: "active", failures: 0 });
  });
});

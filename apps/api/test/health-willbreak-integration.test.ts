/**
 * 170 ISSUES-3 守卫：willBreak 集成 fixture（真实 handleHealthCheck +
 * 真实 SQLite，只 mock 抓取层不触网）。
 *
 * 159 的守卫只测纯函数；本文件钉端到端 status/计数：
 * 超时连两次不 broken、404 连两次 broken、audit SOFT_404 置信恰
 * 0.9 连两次 broken、corporate 终点连两次不 broken、403 连两次
 * 不 broken 且计数清零。单次任何失败都不标 broken（149 铁律②）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HEALTHY_BODY =
  "<html><head><title>正常站点</title></head><body>" +
  "<p>这里是正常站点内容，介绍产品功能、使用方法与常见问题，文字足够丰富真实。</p>".repeat(20) +
  "</body></html>";
const SOFT_404_BODY =
  "<html><head><title>404 not found</title></head><body><p>页面未找到，您访问的内容不存在。</p></body></html>";

vi.mock("@navhub/ai", async (importOriginal) => {
  const mod = (await importOriginal()) as Record<string, unknown>;
  const reply = (url: string, status: number, body: string, finalUrl = url) => ({
    finalUrl,
    status,
    contentType: "text/html",
    body,
    truncated: false,
    bytes: body.length,
    redirects: finalUrl === url ? [] : [finalUrl],
  });
  return {
    ...mod,
    guardedFetch: async (url: string) => {
      if (url.includes("timeout.example")) throw new Error("请求超时 timeout");
      if (url.includes("gone404.example")) return reply(url, 404, "<html><body>gone</body></html>");
      if (url.includes("soft404.example")) return reply(url, 200, SOFT_404_BODY);
      if (url.includes("corp.example")) return reply(url, 200, HEALTHY_BODY, "https://corporate.corp.example/home");
      if (url.includes("bot403.example")) return reply(url, 403, "<html><body>Forbidden</body></html>");
      return reply(url, 200, HEALTHY_BODY);
    },
  };
});

const { createContext } = await import("../src/context.ts");
const { loadConfig } = await import("../src/config.ts");
const { handleHealthCheck } = await import("../src/jobs/tasks/health-check.task.ts");
import type { AppContext } from "../src/context.ts";
import type { JobRunHandle } from "../src/jobs.ts";

let dir: string;
let ctx: AppContext;
const ids = new Map<string, string>();
const HOSTS = ["timeout.example", "gone404.example", "soft404.example", "corp.example", "bot403.example"] as const;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-willbreak-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: true, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  const cat = await ctx.repo.createCategory({ id: "cat-willbreak", title: "willBreak集成", sort: 1, source: "api" } as never);
  for (const host of HOSTS) {
    const site = await ctx.repo.createSite({ url: `https://${host}/`, title: host, categoryId: cat.id } as never);
    ids.set(host, site.id);
  }
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
  vi.resetModules();
});

function fakeRun(): JobRunHandle {
  return {
    jobId: "test-willbreak",
    runToken: "test-willbreak-token",
    kind: "health_check",
    signal: new AbortController().signal,
    deadlineAt: 0,
    shouldStop: () => false,
  };
}

async function runOnce(host: string): Promise<{ status: string; failures: number }> {
  await handleHealthCheck(ctx, { siteId: ids.get(host)! }, fakeRun(), async () => {
    throw new Error("单站点巡检不应走队列选择器");
  });
  const site = await ctx.repo.getSite(ids.get(host)!);
  return { status: site!.status, failures: await ctx.repo.getConsecutiveFailures(ids.get(host)!) };
}

describe("willBreak 集成：连续≥2 + 硬条件双门（170）", () => {
  it("第一轮：任何单次失败都不标 broken", async () => {
    for (const host of HOSTS) {
      expect((await runOnce(host)).status, host).toBe("active");
    }
  });

  it("第二轮：404 与 SOFT_404(0.9) broken；超时/corporate 只计数、403 清零", async () => {
    expect(await runOnce("gone404.example")).toEqual({ status: "broken", failures: 2 });
    expect(await runOnce("soft404.example")).toEqual({ status: "broken", failures: 2 });
    expect(await runOnce("timeout.example")).toEqual({ status: "active", failures: 2 });
    expect(await runOnce("corp.example")).toEqual({ status: "active", failures: 2 });
    expect(await runOnce("bot403.example")).toEqual({ status: "active", failures: 0 });
  });
});

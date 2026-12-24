/**
 * 错误包络全覆盖守卫（DS1204-B4）。
 *
 * 背景：M13（error-envelope.ts）统一了错误包络，但迁移只覆盖全局处理器与
 * 一批路由；深度扫描 B 线对 569 条路由匿名冒烟后发现大量错误响应仍是旧
 * 形状（裸 `{ error: 人话 }`、`{ error, code, requestId }` 缺 ok/message、
 * `{ success: false, message }` 等），客户端无法用同一规则分支判断。
 * 本守卫把「每条路由的错误响应都符合统一包络」变成可执行检查：
 * 匿名注入全部路由，凡 status>=400 且 JSON 体的响应，必须同时具备
 * ok=false / code / message / requestId / retryable / error 六字段
 * （error 允许沿用过渡口径的人话，见 routes/shared.ts 注释；
 * error→机器码的彻底收敛需同步前端 data.error 消费点，另行一轮）。
 *
 * 豁免（显式登记，新增豁免必须写明理由）：
 *   - HEAD/OPTIONS：HEAD 响应按 HTTP 规范无体；
 *   - /api/auth/*：better-auth 原生 handler 自有响应形状，不归本仓包络管；
 *   - 非 JSON 响应（如 SVG/HTML 资产）：不进包络断言，但清单必须只含
 *     已登记的资产路由（/api/plugins/:slug/badge.svg 的错误体是 SVG 占位图，
 *     按资产语义返回），新出现的非 JSON 错误体要先在这里登记理由。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const ADMIN = "envelope-guard-admin";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-envelope-guard-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "guard.db"),
    adminToken: ADMIN,
    authRequired: true,
    identitySecret: null,
    rateLimitMax: 100000,
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
    llm: { baseUrl: "http://127.0.0.1:9", apiKey: null, model: "envelope-guard-none", timeoutMs: 500 },
    fetch: { timeoutMs: 500, maxBytes: 262144, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubEnvelopeGuard/0.1" },
    corsOrigins: ["*"],
  } as never);
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
  // 最小夹具：让参数化路由能走到 handler 的错误分支而不是先死在夹具缺失上
  await ctx.repo.createCategory({ id: "root-ai", title: "AI 专区" });
  await ctx.repo.createCategory({ id: "cat-ai", title: "AI 工具", parentId: "root-ai" });
  await ctx.repo.createSite({ url: "https://cursor.com", title: "Cursor", categoryId: "cat-ai", tags: ["ai"] });
}, 60000);

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

function concretePath(url: string): string {
  if (url === "/api/auth/*") return "/api/auth/get-session";
  return url.replace(/:([A-Za-z0-9_]+)/g, (_m, name: string) => {
    if (name === "slug") return "probe-slug";
    if (name === "number") return "1";
    if (name === "domain") return "github.com";
    if (name === "key") return "probe-author";
    if (name === "kind") return "search";
    if (name === "alias") return "ai";
    if (name === "version") return "1.0.0";
    if (name === "code") return "probe-code";
    return "probe-1";
  });
}

async function injectWithTimeout(opts: { method: string; url: string; payload?: unknown; headers?: Record<string, string> }, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      app.inject(opts as never),
      new Promise<{ statusCode: number; headers: Record<string, unknown>; body: string; timeout: true }>((resolve) => {
        timer = setTimeout(() => resolve({ statusCode: 0, headers: {}, body: "", timeout: true }), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe("错误包络全覆盖", () => {
  it("每条路由的 JSON 错误响应都具备统一包络六字段", async () => {
    const violations: string[] = [];
    const nonJson: string[] = [];
    const timeouts: string[] = [];
    let checked = 0;

    const expanded: { method: string; url: string }[] = [];
    for (const r of app.routeInventory) {
      for (const method of r.method.split(",").map((x) => x.trim().toUpperCase())) {
        if (method === "HEAD" || method === "OPTIONS") continue;
        expanded.push({ method, url: r.url });
      }
    }

    for (const route of expanded) {
      const isStream = /\/(stream|events)$/.test(route.url) || route.url === "/api/ask" || route.url === "/api/copilot/chat" || route.url === "/api/ai/chat";
      const opts: { method: string; url: string; payload?: unknown; headers?: Record<string, string> } = {
        method: route.method,
        url: concretePath(route.url),
      };
      if (!["GET"].includes(route.method)) {
        opts.payload = route.url === "/api/auth/*" ? { email: "probe@example.com", password: "probe-password" } : {};
        opts.headers = { "content-type": "application/json" };
      }
      const res = await injectWithTimeout(opts, isStream ? 2500 : 10000);
      const label = `${route.method} ${route.url}`;
      if ((res as { timeout?: boolean }).timeout) {
        timeouts.push(label);
        continue;
      }
      if (res.statusCode < 400) continue;
      if (route.url.startsWith("/api/auth/")) continue; // better-auth 自有形状，见文件头豁免
      const ctype = String(res.headers["content-type"] ?? "");
      if (!ctype.includes("json")) {
        // 已登记资产豁免：badge.svg 错误体是 SVG 占位图（资产语义）
        // 已登记页面豁免：newsletter 确认/退订是邮件链接落地页，错误体是给人看的 HTML 页
        const htmlLanding = route.url === "/api/newsletter/confirm" || route.url === "/api/newsletter/unsubscribe";
        if (route.url !== "/api/plugins/:slug/badge.svg" && !htmlLanding) nonJson.push(`${label} -> ${res.statusCode} ${ctype}`);
        continue;
      }
      let body: unknown;
      try {
        body = JSON.parse(res.body);
      } catch {
        violations.push(`${label} -> ${res.statusCode} JSON 解析失败`);
        continue;
      }
      checked++;
      const b = body as Record<string, unknown>;
      const missing: string[] = [];
      if (b.ok !== false) missing.push("ok=false");
      if (typeof b.code !== "string" || !b.code) missing.push("code");
      if (typeof b.message !== "string" || !b.message) missing.push("message");
      if (typeof b.requestId !== "string" || !b.requestId) missing.push("requestId");
      if (typeof b.retryable !== "boolean") missing.push("retryable");
      if (typeof b.error !== "string" || !b.error) missing.push("error");
      if (missing.length) violations.push(`${label} -> ${res.statusCode} 缺 ${missing.join(",")} :: ${res.body.slice(0, 120)}`);
    }

    const problems = [
      ...timeouts.map((t) => `超时 ${t}`),
      ...nonJson.map((t) => `非JSON ${t}`),
      ...violations,
    ];
    expect(checked).toBeGreaterThan(300);
    expect(
      problems,
      `错误包络问题 ${problems.length} 项（修生产者走 sendError/助手或归一化，不要放宽本守卫）`,
    ).toEqual([]);
  }, 180000);
});

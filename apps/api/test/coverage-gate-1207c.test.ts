/**
 * 覆盖率门禁补课（轮次 68）：#490 CI run 47920522978 覆盖率门禁剩余 10 项，
 * 其中 health 函数 / enrich 行缺口由并行 coverage-gate-1207.test.ts 覆盖，
 * 本文件补其余缺口（navsphere / server / ssrf / repository / health 非 Error 分支）。
 *
 * 口径：每处新增断言只测真实行为（HTTP 注入或公开函数），不 mock 路由本身；
 * 需要桩的只桩外部依赖（repo 方法、原生 http 请求），与既有测试同款做法。
 * 不依赖外部网络与真实 LLM 调用；不绑 UDP 53 特权端口（DNS 缺口改走超时/错误回调）。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { createExternalDnsResolver, safeFetch, safeFetchStream } from "../../../packages/ai/src/ssrf.ts";

function liteConfig(dir: string, db: string, extra: Parameters<typeof loadConfig>[0] = {}) {
  return loadConfig({
    mode: "lite",
    sqlitePath: join(dir, db),
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    llm: { apiKey: null, baseUrl: "http://127.0.0.1:9/v1" },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
    ...extra,
  });
}

async function boot(dir: string, db: string, extra: Parameters<typeof loadConfig>[0] = {}) {
  const ctx = await createContext(liteConfig(dir, db, extra));
  const app = await buildServer(ctx);
  await app.ready();
  return { ctx, app };
}

/** 与 ssrf-connection-pinning.test.ts 同款的本地回环 HTTP 服务夹具。 */
async function withLocalServer(handler: http.RequestListener, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

/* ------------------------------------------------------------------ *
 * server.ts：开放模式警告（287-289 行）——NODE_ENV 非 test 时才触发。
 * 注意：只在本次启动窗口内改 NODE_ENV，启动后立即恢复；不碰其它测试。
 * ------------------------------------------------------------------ */
describe("coverage-gate server.ts open-mode warn", () => {
  it("开放模式 + 非 test 环境启动时打警告（287 分支与 288-289 行）", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-cov-warn-"));
    const prevNodeEnv = process.env.NODE_ENV;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      process.env.NODE_ENV = "development";
      const ctx = await createContext(liteConfig(dir, "warn.db"));
      const app = await buildServer(ctx);
      await app.ready();
      expect(warnSpy.mock.calls.some((c) => String(c[0]).includes("开放模式"))).toBe(true);
      await app.close();
      await ctx.close();
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      warnSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("开放模式 + 配身份密钥时警告文案不含未配密钥提示（292 行另一侧）", async () => {
    // OPEN_MODE_WARNED 是 server.ts 的模块级标志：同一 worker 内第二次启动不再警告，
    // 这里用 vi.resetModules 拿一份全新的 server 模块，保证警告再次触发。
    const dir = mkdtempSync(join(tmpdir(), "navhub-cov-warn2-"));
    const prevNodeEnv = process.env.NODE_ENV;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      process.env.NODE_ENV = "development";
      vi.resetModules();
      const { buildServer: buildServerFresh } = await import("../src/server.ts");
      const { createContext: createContextFresh } = await import("../src/context.ts");
      const { loadConfig: loadConfigFresh } = await import("../src/config.ts");
      const freshCtx = await createContextFresh(
        loadConfigFresh({
          mode: "lite",
          sqlitePath: join(dir, "warn2.db"),
          embedding: { enabled: false, cacheDir: join(dir, "models") },
          llm: { apiKey: null, baseUrl: "http://127.0.0.1:9/v1" },
          fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
          corsOrigins: ["*"],
          identitySecret: "cov-identity-secret-32-chars-long!!",
        }),
      );
      const freshApp = await buildServerFresh(freshCtx);
      await freshApp.ready();
      const warnText = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(warnText).toContain("开放模式");
      expect(warnText).not.toContain("当前未配身份签名密钥");
      await freshApp.close();
      await freshCtx.close();
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      warnSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------------------ *
 * navsphere.ts：lines 73/87、branches 68/103 未达标（缺 +3 行 / +3 分支）
 * 缺：GET 无 path 400（80）、PUT 非法体 400（118）、版本冲突 409（188）、
 * 304 预拦截（68/72-73）、version 无 path 400（231）、DELETE 非法体 400（258）、
 * 资产上传非法体 400（284-285）。
 * server.ts：lines 300/316、functions 31/36、branches 231/274 未达标
 * （缺 +2 行 / +1 函数 / +6 分支）：空 JSON 体（348-349）、非法 JSON（354-356）、
 * HSTS（426）、非法 Origin 兜底（773）、public 路由无效 token（912）、
 * touchApiToken 拒收回调（954）、x-request-id 透传到 404 包络（1137）。
 * health.ts：branches 12/28 未达标（缺 +1 分支）：/ready raw 抛非 Error（91）。
 * repository.ts：branches 106/115 未达标（缺 +1 分支）：reviewNewsItem 默认
 * now 参数（915）、runCount 读路径（2850）。
 * ------------------------------------------------------------------ */
describe("coverage-gate navsphere/server/health/repository", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-1207c-"));
    ({ ctx, app } = await boot(dir, "cov1207c.db"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("GET /api/storage：无 path 参数时 400（navsphere 80 行）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/storage" });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain("缺少 path 参数");
  });

  it("GET /api/storage/version：无 path 400，有 path 200（navsphere 230-232 行）", async () => {
    const missing = await app.inject({ method: "GET", url: "/api/storage/version" });
    expect(missing.statusCode).toBe(400);
    const ok = await app.inject({ method: "GET", url: "/api/storage/version?path=navigation.json" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().path).toBe("navigation.json");
    expect(ok.json().version === null || typeof ok.json().version === "number").toBe(true);
  });

  it("PUT /api/storage：非法请求体 400（navsphere 118 行）", async () => {
    const res = await app.inject({ method: "PUT", url: "/api/storage", payload: {} });
    expect(res.statusCode).toBe(400);
  });

  it("DELETE /api/storage：非法请求体 400（navsphere 258 行）", async () => {
    const res = await app.inject({ method: "DELETE", url: "/api/storage", payload: {} });
    expect(res.statusCode).toBe(400);
  });

  it("POST /api/site/asset：非法请求体 400（navsphere 284-285 行）", async () => {
    const res = await app.inject({ method: "POST", url: "/api/site/asset", payload: { kind: 1 } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("参数无效");
  });

  it("PUT /api/storage：不存在的行带 ifVersion 时 409 version_conflict（navsphere 188 行）", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/api/storage",
      payload: { path: "docs/cov-1207c.json", content: "{}", ifVersion: 1 },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("version_conflict");
    expect(typeof res.json().currentVersion === "number" || res.json().currentVersion === null).toBe(true);
  });

  it("GET /api/storage：304 预拦截——版本为空时不短路、版本一致时 304（navsphere 68/72-73 行）", async () => {
    const NAV_PATH = "src/navsphere/content/navigation.json";
    // 版本为空时预拦截直接放行（68 行 return），主处理器正常 200。
    vi.spyOn(ctx.repo, "readNavDataVersion").mockResolvedValue(null);
    const passthrough = await app.inject({
      method: "GET",
      url: `/api/storage?path=${encodeURIComponent(NAV_PATH)}`,
      headers: { "if-none-match": 'W/"v999"' },
    });
    expect(passthrough.statusCode).toBe(200);
    vi.restoreAllMocks();

    // 写一条站点推进版本号；预拦截按版本号拼 ETag，用版本拼出的弱 ETag 直接命中 304 分支。
    // 注意：GET 返回的 etag 头可能来自缓存插件（内容哈希），与版本 ETag 未必相同，
    // 所以这里不用响应头回带，改用 readNavDataVersion 读到的版本号现拼。
    await ctx.repo.createCategory({ id: "cat-cov-1207c", title: "覆盖率补课类目" });
    await ctx.repo.createSite({
      url: "https://cov-1207c.example.com",
      title: "覆盖率补课站点",
      description: "覆盖率补课",
      categoryId: "cat-cov-1207c",
      tags: ["开发"],
    });
    // 注意：/api/storage/version 读的是单文档 KV 版本（未 PUT 过的导航文档为 null），
    // 预拦截用的是 data_version 全局导航版本，两者不同；这里直接读后者。
    const version = await ctx.repo.readNavDataVersion();
    expect(typeof version).toBe("number");
    const cached = await app.inject({
      method: "GET",
      url: `/api/storage?path=${encodeURIComponent(NAV_PATH)}`,
      headers: { "if-none-match": `W/"v${version as number}"` },
    });
    expect(cached.statusCode).toBe(304);
    expect(cached.headers.etag).toBe(`W/"v${version as number}"`);
  });

  it("POST 空 JSON 体时解析器降级为 {}（server 348-349 行）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tokens",
      payload: "",
      headers: { "content-type": "application/json" },
    });
    // 空体被解析为 {} 后走到 tokens 校验：缺 name/scopes 应为 400，而非解析层 400/500。
    expect(res.statusCode).toBe(400);
  });

  it("POST 非法 JSON 体时解析器返回 400（server 354-356 行）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tokens",
      payload: "{bad json",
      headers: { "content-type": "application/json" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("POST 带非法 Origin 时不触发 Origin 拦截（server 773 行兜底）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tokens",
      payload: { name: "cov-origin-1207c", scopes: "read" },
      headers: { origin: "http://[invalid" },
    });
    // 开放模式 + 白名单含 *：非法 Origin 解析失败后按回环外白名单放行，走到正常创建。
    expect(res.statusCode).toBe(201);
  });

  it("开放模式带有效 Bearer token 时挂载令牌身份（server 811 行）", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/tokens",
      payload: { name: "cov-open-token-1207c", scopes: "read" },
    });
    expect(created.statusCode).toBe(201);
    const token = created.json().token as string;
    expect(typeof token).toBe("string");
    const res = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: "Bearer " + token },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
  });

  it("GET 未知路由带 x-request-id 时 404 包络回显 requestId（server 1137 行）", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/definitely-not-a-route-1207c",
      headers: { "x-request-id": "cov-req-1207c" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().requestId).toBe("cov-req-1207c");
  });

  it("GET /api/ready：raw 抛非 Error 时 503 且错误为“数据库连接失败”（health 91 行）", async () => {
    vi.spyOn(ctx.repo, "raw").mockImplementation(() => Promise.reject("plain-string-failure"));
    const res = await app.inject({ method: "GET", url: "/api/ready" });
    expect(res.statusCode).toBe(503);
    expect(res.json().db.error).toBe("数据库连接失败");
  });

  it("GET /api/ready：健康库返回 200 且 db.ok 为 true（health 91 行另一侧）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/ready" });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(res.json().db.ok).toBe(true);
  });

  it("GET /api/health + /api/ready：embedding 桩存在时能力分支走真值侧（health 60/65/99/100 行）", async () => {
    // 只桩 ctx 上的两个可选能力字段，不动路由与数据库；测的是 handler 里的 Boolean 链本身。
    // 注意：60/65 行在 /api/health，99/100 行在 /api/ready，两边都要调一次。
    const ctxRecord = ctx as unknown as Record<string, unknown>;
    const prevEmbedding = ctxRecord.embedding;
    const prevVectors = ctxRecord.vectors;
    ctxRecord.embedding = { ready: () => true, stats: () => ({ cacheSize: 1 }) };
    ctxRecord.vectors = {};
    try {
      const health = await app.inject({ method: "GET", url: "/api/health" });
      expect(health.statusCode).toBe(200);
      expect(health.json().capabilities.semantic).toBe(true);
      expect(health.json().embedding).toEqual({ cache: { cacheSize: 1 } });
      const ready = await app.inject({ method: "GET", url: "/api/ready" });
      expect(ready.statusCode).toBe(200);
      expect(ready.json().semantic).toBe(true);
      expect(ready.json().embeddingReady).toBe(true);
    } finally {
      ctxRecord.embedding = prevEmbedding;
      ctxRecord.vectors = prevVectors;
    }
  });

  it("reviewNewsItem：不存在的条目不抛错、changed=false（repository 915 行默认参数）", async () => {
    const result = await ctx.repo.reviewNewsItem("cov-missing-1207c", "approved");
    expect(result).toEqual({ changed: false, item: null });
  });

  it("runCount：只读语句走读路径（repository 2850 行）", async () => {
    // runCount 返回受影响行数：SELECT 本身不改行，故为 0；重点是它走了读路径而非写队列。
    const n = await ctx.repo.runCount("SELECT COUNT(*) AS c FROM sites", []);
    expect(typeof n).toBe("number");
    expect(n).toBe(0);
  });
});

/* ------------------------------------------------------------------ *
 * server.ts HSTS（426 行）：publicUrl 为 https 时下发 Strict-Transport-Security。
 * ------------------------------------------------------------------ */
describe("coverage-gate server.ts hsts", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-hsts-"));
    ({ ctx, app } = await boot(dir, "hsts.db", { publicUrl: "https://cov-1207c.example.com" }));
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("GET /api/health：https publicUrl 时响应带 HSTS 头", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(String(res.headers["strict-transport-security"] ?? "")).toContain("max-age=31536000");
  });
});

/* ------------------------------------------------------------------ *
 * server.ts 鉴权钩子（912/954 行）：public 路由无效 token 放行、有效 token 的
 * touchApiToken 拒收回调不阻断主流程。
 * ------------------------------------------------------------------ */
describe("coverage-gate server.ts auth-hook", () => {
  const BOOTSTRAP = "cov-bootstrap-please-rotate";
  let dir: string;
  let authCtx: AppContext;
  let authApp: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-auth-"));
    ({ ctx: authCtx, app: authApp } = await boot(dir, "auth.db", {
      authRequired: true,
      bootstrapToken: BOOTSTRAP,
      adminToken: "cov-admin-please-rotate",
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await authApp.close();
    await authCtx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function mintToken(name: string, scopes: string): Promise<string> {
    const res = await authApp.inject({
      method: "POST",
      url: "/api/tokens",
      payload: { name, scopes },
      headers: { authorization: "Bearer " + BOOTSTRAP },
    });
    expect(res.statusCode).toBe(201);
    return res.json().token as string;
  }

  it("GET /api/health：鉴权模式下 public 路由带无效 token 仍 200（server 912 行）", async () => {
    const res = await authApp.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: "Bearer invalid-token-1207c" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
  });

  it("GET /api/health：touchApiToken 拒收时主流程仍 200（server 954 行回调）", async () => {
    const token = await mintToken("cov-touch-1207c", "read");
    vi.spyOn(authCtx.repo, "touchApiToken").mockRejectedValue(new Error("touch down"));
    const res = await authApp.inject({
      method: "GET",
      url: "/api/health",
      headers: { authorization: "Bearer " + token },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 * ssrf.ts：functions 94/103 未达标（缺 +2 函数）
 * 缺：DNS 查询超时/错误回调（264/265 行）、请求硬超时回调（1562 行）、
 * 内容解码失败回调（1682 行）。均不依赖外网与特权端口。
 * ------------------------------------------------------------------ */
describe("coverage-gate ssrf.ts", () => {
  it("createExternalDnsResolver：无应答的 DNS 服务器超时后报 DNS 解析失败（264/265 行）", async () => {
    const resolver = createExternalDnsResolver(["127.0.0.1"], 100);
    await expect(resolver.lookup("example.com")).rejects.toThrow(/DNS 解析失败/);
  }, 10_000);

  it("safeFetchStream：挂起的服务端 + 短超时报请求超时（1562 行，rawStreamRequest 定时器）", async () => {
    await withLocalServer((_req, _res) => {
      // 故意不响应：让 rawStreamRequest 的硬超时先触发。
    }, async (baseUrl) => {
      const port = Number(new URL(baseUrl).port);
      await expect(
        safeFetchStream(baseUrl + "/hang", {
          allowPrivateNetworks: true,
          allowedPorts: [port],
          timeoutMs: 300,
          maxBytes: 1024,
        }),
      ).rejects.toMatchObject({ name: "SsrfBlockedError", reason: "timeout" });
    });
  }, 10_000);

  it("safeFetch：声明 gzip 但体不是 gzip 时报解码失败（1682 行）", async () => {
    await withLocalServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip" });
      res.end(Buffer.from("this is not gzip data"));
    }, async (baseUrl) => {
      const port = Number(new URL(baseUrl).port);
      await expect(
        safeFetch(baseUrl + "/", {
          allowPrivateNetworks: true,
          allowedPorts: [port],
          timeoutMs: 2000,
          maxBytes: 1024,
          headers: { "Accept-Encoding": "gzip" },
        }),
      ).rejects.toThrow(/解码失败/);
    });
  }, 10_000);
});

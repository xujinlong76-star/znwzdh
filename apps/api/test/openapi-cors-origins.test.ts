import { afterEach, describe, expect, it } from "vitest";
import { buildOpenApiDoc, type RouteEntry } from "../src/openapi.ts";
import { loadConfig } from "../src/config.ts";
import { trustedAuthOrigins } from "../src/auth-better.ts";

/**
 * P2（2026-12-20）：OpenAPI 漏 429 声明 + CORS origin 两套解析口径。
 *
 * (a) 全局 @fastify/rate-limit（server.ts 注册，allowList 仅内部流量）与
 *     路由级 rateLimit 都会回 429 统一包络（error-envelope.ts sendRateLimited /
 *     server.ts errorResponseBuilder），但 buildOpenApiDoc 此前只声明
 *     400/401/403/404/409/500 —— 照文档生成的客户端把限流当未知分支。
 * (b) 同一份 NAVHUB_CORS_ORIGINS 此前三处三种解析：config.ts 原样保留
 *     （尾斜杠/路径条目永不匹配 Origin 头）、server.ts 写校验精确字符串比对、
 *     auth-better.ts trustedAuthOrigins 用 new URL().origin 归一化。同一条
 *     `https://nav.example.com/` 配置在登录受信源生效、在 CORS/CSRF 不生效。
 *     MCP 的 NAVHUB_MCP_ALLOWED_ORIGINS 又是第四份原样解析（见 apps/mcp/test）。
 *     统一为 cors-origins.ts 一处解析；默认值与放行范围不变：
 *     API 未配仍是本地前端两源，`*` 仍只在显式配置时出现。
 */

const ROUTES: RouteEntry[] = [
  { method: "GET", url: "/api/health", scope: "public", scopeExplicit: true },
  { method: "GET", url: "/api/search", scope: "public", scopeExplicit: true },
  { method: "POST", url: "/api/sites", scope: "write", scopeExplicit: true },
  { method: "DELETE", url: "/api/sites/:id", scope: "write", scopeExplicit: true },
  { method: "GET,POST", url: "/api/auth/*", scope: "public", scopeExplicit: true },
];

describe("OpenAPI 429 声明（全局限流覆盖全部路由）", () => {
  const doc = buildOpenApiDoc(ROUTES) as {
    paths: Record<string, Record<string, any>>;
  };

  it("每个 operation 都声明 429 → ErrorResponse + Retry-After 头", () => {
    let operations = 0;
    for (const [template, methods] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        operations += 1;
        const r429 = op.responses?.["429"];
        expect(r429, `${method.toUpperCase()} ${template} 缺少 429 声明`).toBeTruthy();
        expect(
          r429.content?.["application/json"]?.schema?.$ref,
          `${method.toUpperCase()} ${template} 429 应指向统一错误包络`,
        ).toBe("#/components/schemas/ErrorResponse");
        expect(
          r429.headers?.["Retry-After"]?.schema?.type,
          `${method.toUpperCase()} ${template} 429 应声明 Retry-After 头`,
        ).toBe("integer");
      }
    }
    expect(operations).toBe(6);
  });
});

describe("CORS origin 一处解析（config / auth 受信源同口径）", () => {
  const KEYS = ["NODE_ENV", "NAVHUB_CORS_ORIGINS"] as const;
  const original = new Map(KEYS.map((k) => [k, process.env[k]]));

  afterEach(() => {
    for (const k of KEYS) {
      const v = original.get(k);
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const loadWithCors = (cors: string | undefined) => {
    process.env.NODE_ENV = "test";
    if (cors === undefined) delete process.env.NAVHUB_CORS_ORIGINS;
    else process.env.NAVHUB_CORS_ORIGINS = cors;
    return loadConfig({ mode: "lite", sqlitePath: ":memory:" });
  };

  it("未配 → 默认仅本地前端两源（放行范围不变）", () => {
    expect(loadWithCors(undefined).corsOrigins).toEqual([
      "http://localhost:3000",
      "http://127.0.0.1:3000",
    ]);
    // 空串与未配同义（env() 回退默认值，历史口径保留）
    expect(loadWithCors("").corsOrigins).toEqual([
      "http://localhost:3000",
      "http://127.0.0.1:3000",
    ]);
  });

  it("尾斜杠/路径/默认端口/大小写归一化为序列化 origin，与 auth 受信源一致", () => {
    const config = loadWithCors(
      "https://Nav.Example.com/, https://admin.example.com:443/path, http://localhost:3000",
    );
    expect(config.corsOrigins).toEqual([
      "https://nav.example.com",
      "https://admin.example.com",
      "http://localhost:3000",
    ]);
    const trusted = trustedAuthOrigins({
      publicUrl: "https://nav.example.com/",
      corsOrigins: config.corsOrigins,
    });
    for (const origin of config.corsOrigins) {
      expect(trusted).toContain(origin);
    }
  });

  it("非法条目丢弃（fail-closed）、重复去重、显式 * 原样保留", () => {
    expect(
      loadWithCors("not-a-url, https://a.example.com, https://a.example.com/, ,").corsOrigins,
    ).toEqual(["https://a.example.com"]);
    expect(loadWithCors("*").corsOrigins).toEqual(["*"]);
    // 全非法 → 空列表（不回退默认、不放宽）
    expect(loadWithCors(",,").corsOrigins).toEqual([]);
  });

  it("overrides 注入的 corsOrigins 同样归一化（不绕过一处解析）", () => {
    process.env.NODE_ENV = "test";
    delete process.env.NAVHUB_CORS_ORIGINS;
    const config = loadConfig({
      mode: "lite",
      sqlitePath: ":memory:",
      corsOrigins: ["https://nav.example.com/", "*"],
    });
    expect(config.corsOrigins).toEqual(["https://nav.example.com", "*"]);
  });
});

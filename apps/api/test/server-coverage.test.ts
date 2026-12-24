/**
 * server.ts 启动期守卫覆盖率补测：assertProductionCors / assertExplicitScopes。
 *
 * 背景：覆盖率门禁 run 47734226929 报 server.ts branches 84.31% < 86.33%、
 * functions 86.11% < 86.20%、lines 94.94% < 95.56%。buildServer 每次启动
 * 都会调用这两个守卫，但只走“放行”分支——抛错分支与跳过分支（HEAD /
 * 已显式声明 / 白名单）从未被执行。本文件直接单测这两个纯函数，不启动服务。
 */
import { describe, expect, it } from "vitest";
import { assertExplicitScopes, assertProductionCors } from "../src/server.ts";
import type { RouteEntry } from "../src/openapi.ts";

function entry(partial: Partial<RouteEntry> & { method: string; url: string }): RouteEntry {
  return { scope: "public", scopeExplicit: false, ...partial };
}

describe("assertProductionCors（R31：生产 CORS 禁 *）", () => {
  it("生产 + * → 抛错，文案点名 NAVHUB_CORS_ORIGINS", () => {
    expect(() => assertProductionCors(["*"], "production")).toThrow(/NAVHUB_CORS_ORIGINS/);
    expect(() => assertProductionCors(["https://a.example.com", "*"], "production")).toThrow();
  });

  it("生产 + 显式站点源 → 放行", () => {
    expect(() => assertProductionCors(["https://nav.example.com"], "production")).not.toThrow();
    expect(() => assertProductionCors([], "production")).not.toThrow();
  });

  it("非生产 + * → 放行（开发/测试不拦）", () => {
    expect(() => assertProductionCors(["*"], "development")).not.toThrow();
    expect(() => assertProductionCors(["*"], "test")).not.toThrow();
    expect(() => assertProductionCors(["*"], "")).not.toThrow();
  });
});

describe("assertExplicitScopes（R25：未声明 scope 的路由拒绝启动）", () => {
  it("空表与全合规表 → 放行", () => {
    expect(() => assertExplicitScopes([])).not.toThrow();
    expect(() =>
      assertExplicitScopes([
        entry({ method: "GET", url: "/api/search", scopeExplicit: true }),
        entry({ method: "HEAD", url: "/api/anything" }),
      ]),
    ).not.toThrow();
  });

  it("HEAD 孪生路由跳过（继承 GET 的声明，不单独要求）", () => {
    expect(() =>
      assertExplicitScopes([entry({ method: "HEAD", url: "/api/no-scope-at-all" })]),
    ).not.toThrow();
  });

  it("显式声明 scope 的路由跳过", () => {
    expect(() =>
      assertExplicitScopes([entry({ method: "POST", url: "/api/x", scopeExplicit: true })]),
    ).not.toThrow();
  });

  it("白名单内的未声明路由跳过（GET /api/health 等 57 条）", () => {
    expect(() =>
      assertExplicitScopes([
        entry({ method: "GET", url: "/api/health" }),
        entry({ method: "GET", url: "/api/search" }),
        entry({ method: "POST", url: "/api/events" }),
      ]),
    ).not.toThrow();
  });

  it("未声明且不在白名单 → 抛错并点名方法与路径", () => {
    expect(() =>
      assertExplicitScopes([entry({ method: "GET", url: "/api/nope" })]),
    ).toThrow(/GET \/api\/nope 未显式声明 scope/);
    expect(() =>
      assertExplicitScopes([
        entry({ method: "GET", url: "/api/health" }),
        entry({ method: "DELETE", url: "/api/secret-thing" }),
      ]),
    ).toThrow(/DELETE \/api\/secret-thing/);
  });

  it("方法+路径必须精确匹配白名单（前缀不算数）", () => {
    expect(() =>
      assertExplicitScopes([entry({ method: "GET", url: "/api/health/extra" })]),
    ).toThrow(/未显式声明 scope/);
    expect(() =>
      assertExplicitScopes([entry({ method: "POST", url: "/api/health" })]),
    ).toThrow(/未显式声明 scope/);
  });
});

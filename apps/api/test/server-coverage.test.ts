/**
 * server.ts 启动期守卫覆盖率补测：assertProductionCors / assertExplicitScopes。
 *
 * 背景：覆盖率门禁 run 47734226929 报 server.ts branches 84.31% < 86.33%、
 * functions 86.11% < 86.20%、lines 94.94% < 95.56%。buildServer 每次启动
 * 都会调用这两个守卫，但只走“放行”分支——抛错分支与跳过分支（HEAD /
 * 已显式声明 / 白名单）从未被执行。本文件直接单测这两个纯函数，不启动服务。
 */
import { describe, expect, it } from "vitest";
import { assertAllowlistFresh, assertExplicitScopes, assertProductionCors } from "../src/server.ts";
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

  it("白名单内的未声明路由跳过（GET /api/health 等 54 条）", () => {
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

describe("assertAllowlistFresh（R25 双向：白名单残留拒绝启动）", () => {
  // 合成完整表 + 注入的合成白名单：真实白名单的完整表对账在
  // hub-route-coverage.test.ts 用真实 routeInventory 做，两处独立判据。
  const allowlist = new Set(["GET /api/health", "POST /api/events"]);

  it("白名单每条都仍对应未声明路由 → 放行", () => {
    expect(() =>
      assertAllowlistFresh(
        [
          entry({ method: "GET", url: "/api/health" }),
          entry({ method: "POST", url: "/api/events" }),
          entry({ method: "GET", url: "/api/search", scopeExplicit: true }),
        ],
        allowlist,
      ),
    ).not.toThrow();
  });

  it("条目已显式声明 scope（补声明忘删条目）→ 抛错点名", () => {
    expect(() =>
      assertAllowlistFresh(
        [
          entry({ method: "GET", url: "/api/health", scopeExplicit: true }),
          entry({ method: "POST", url: "/api/events" }),
        ],
        allowlist,
      ),
    ).toThrow(/GET \/api\/health（已显式声明 scope）/);
  });

  it("条目对应路由已删除 → 抛错点名", () => {
    expect(() =>
      assertAllowlistFresh([entry({ method: "GET", url: "/api/health" })], allowlist),
    ).toThrow(/POST \/api\/events（路由不存在）/);
  });

  it("多条残留一次全部点名（不只报第一条）", () => {
    let message = "";
    try {
      assertAllowlistFresh(
        [
          entry({ method: "GET", url: "/api/vault/sync", scopeExplicit: true }),
          entry({ method: "PUT", url: "/api/vault/sync", scopeExplicit: true }),
          entry({ method: "DELETE", url: "/api/vault/sync", scopeExplicit: true }),
        ],
        new Set(["GET /api/vault/sync", "PUT /api/vault/sync", "DELETE /api/vault/sync"]),
      );
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain("3 条过期残留");
    expect(message).toContain("GET /api/vault/sync");
    expect(message).toContain("PUT /api/vault/sync");
    expect(message).toContain("DELETE /api/vault/sync");
  });

  it("HEAD 孪生不误报、也不单独满足白名单条目", () => {
    expect(() =>
      assertAllowlistFresh(
        [
          entry({ method: "GET", url: "/api/health" }),
          entry({ method: "HEAD", url: "/api/health" }),
          entry({ method: "POST", url: "/api/events" }),
        ],
        allowlist,
      ),
    ).not.toThrow();
    // 只有 HEAD 孪生、GET 本体已删 → 仍是残留
    expect(() =>
      assertAllowlistFresh(
        [
          entry({ method: "HEAD", url: "/api/health" }),
          entry({ method: "POST", url: "/api/events" }),
        ],
        allowlist,
      ),
    ).toThrow(/GET \/api\/health（路由不存在）/);
  });

  it("多方法逗号拼接展开逐方法对账", () => {
    expect(() =>
      assertAllowlistFresh(
        [entry({ method: "GET,HEAD", url: "/api/health" }), entry({ method: "POST", url: "/api/events" })],
        allowlist,
      ),
    ).not.toThrow();
    expect(() =>
      assertAllowlistFresh(
        [entry({ method: "PUT,DELETE", url: "/api/thing" })],
        new Set(["PUT /api/thing", "DELETE /api/thing"]),
      ),
    ).not.toThrow();
  });
});

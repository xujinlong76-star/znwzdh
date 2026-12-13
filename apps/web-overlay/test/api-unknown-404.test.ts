import { describe, expect, it } from "vitest";

/**
 * 未知 /api/* 必须回 JSON 404（2026-12-12 深测登记项）。
 *
 * 此前 web 层没有 /api 兜底路由，未知 /api/* 落进全站 not-found 页，
 * 回 34KB HTML——API 客户端拿到 HTML 无法按错误包络分支，还白下发整页。
 * 兜底 catch-all（src/app/api/[[...path]]/route.ts）只接「没有更具体
 * 路由命中」的 /api/*（Next 路由优先级：静态 > 动态 > catch-all，
 * 既有 /api/health、/api/hub/* 等不受影响），回与中枢统一错误包络
 * 同形的 JSON：{ ok:false, error:"NOT_FOUND", code:"NOT_FOUND", message }。
 */
describe("未知 /api/*：JSON 404 标准错误包络", () => {
  async function loadRoute() {
    return import("../src/app/api/[[...path]]/route");
  }

  it("GET 未知路径回 404 JSON 包络，不是 HTML", async () => {
    const route = await loadRoute();
    const res = await route.GET(new Request("http://localhost/api/no-such-thing-xyz"));
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, error: "NOT_FOUND", code: "NOT_FOUND" });
    expect(typeof body.message).toBe("string");
    expect(body.message).toContain("/api/no-such-thing-xyz");
  });

  it("写方法未知路径同样回 JSON 404（POST/PUT/PATCH/DELETE）", async () => {
    const route = await loadRoute();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      const res = await route[method](
        new Request("http://localhost/api/unknown/deep/path", { method }),
      );
      expect(res.status, method).toBe(404);
      expect(res.headers.get("content-type"), method).toContain("application/json");
      const body = await res.json();
      expect(body, method).toMatchObject({ ok: false, error: "NOT_FOUND", code: "NOT_FOUND" });
    }
  });

  it("/api 本身（无子路径）也回 JSON 404", async () => {
    const route = await loadRoute();
    const res = await route.GET(new Request("http://localhost/api"));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, error: "NOT_FOUND", code: "NOT_FOUND" });
  });

  it("响应体是小包络（远小于旧 34KB HTML 404）", async () => {
    const route = await loadRoute();
    const res = await route.GET(new Request("http://localhost/api/nope"));
    const text = await res.text();
    expect(text.length).toBeLessThan(1024);
    expect(text).not.toContain("<html");
  });
});

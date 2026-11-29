/**
 * 全局错误处理器与 404 的统一响应契约（2026-11-10）。
 *
 * ## 为什么单独测这一层
 *
 * `server.ts` 里有三个「全站生效、但各自只被间接覆盖」的契约：
 *
 *   1. **未知路由统一 JSON 404**（setNotFoundHandler）——客户端靠它区分
 *      「路由不存在」与「业务 404」；
 *   2. **500 绝不泄漏内部错误消息**（setErrorHandler 把 message 换成「内部错误」）；
 *   3. **retryable 语义**——只有 5xx 与 429 才为 true，客户端据此决定要不要重试。
 *
 * 这三条一旦回归，**整个 API 的错误响应都会走样**，但各自的业务测试都测不到
 * （它们断言的是业务码，不是这层兜底）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { errorCodeForStatus, isRetryableStatus } from "../src/error-envelope.ts";
import { badRequest, conflict, forbidden, notFound, unauthorized } from "../src/routes/shared.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-err-contract-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "err.db"),
      embedding: { model: "x", endpoint: "x", dtype: "q8", cacheDir: join(dir, "m"), dim: 512, enabled: false },
      corsOrigins: ["*"],
    }),
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("未知路由：统一 JSON 404", () => {
  it("返回 error/message/requestId 三段，且 requestId 非空", async () => {
    const r = await app.inject({ method: "GET", url: "/api/definitely-not-a-route-xyz" });
    expect(r.statusCode).toBe(404);
    const body = r.json();
    expect(body.error).toBe("NOT_FOUND");
    expect(typeof body.message).toBe("string");
    expect(body.message).toContain("路由不存在");
    // requestId 是可追溯性的前提：排障时靠它把日志与响应串起来
    expect(typeof body.requestId).toBe("string");
    expect(body.requestId.length).toBeGreaterThan(0);
  });

  it("未知 POST 也是 404 而不是落进某个通配路由", async () => {
    const r = await app.inject({ method: "POST", url: "/api/no-such-post-endpoint-xyz", payload: {} });
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe("NOT_FOUND");
  });

  it("message 里带上方法与路径，便于客户端定位", async () => {
    const r = await app.inject({ method: "DELETE", url: "/api/nope-abc" });
    expect(r.statusCode).toBe(404);
    expect(r.json().message).toContain("DELETE");
    expect(r.json().message).toContain("/api/nope-abc");
  });
});

describe("业务错误：不泄漏内部细节", () => {
  it("取不存在站点的详情返回结构化错误，且不带堆栈", async () => {
    const r = await app.inject({ method: "GET", url: "/api/sites/not-a-real-site-id-xyz" });
    // 业务 404 或 200 空体都接受（取决于路由实现），但绝不该是 500
    expect(r.statusCode).toBeLessThan(500);
    expect(r.body).not.toContain("at Object.");
    expect(r.body).not.toContain("node_modules");
  });
});

describe("shared.ts 助手：统一包络形状（B1 单元）", () => {
  // sendError 只用 reply.code() 与 reply.request.id：最小 mock 足够覆盖。
  function mockReply(requestId = "req-test-1") {
    let status = 200;
    const reply = {
      get statusCode() {
        return status;
      },
      code(s: number) {
        status = s;
        return reply;
      },
      request: { id: requestId },
    };
    return reply as unknown as import("fastify").FastifyReply;
  }

  it("notFound：404 + NOT_FOUND + 默认文案 + requestId", () => {
    const reply = mockReply();
    const body = notFound(reply);
    expect(reply.statusCode).toBe(404);
    expect(body).toMatchObject({ ok: false, error: "NOT_FOUND", code: "NOT_FOUND" });
    expect(body.message).toBe("资源不存在");
    expect(body.requestId).toBe("req-test-1");
  });

  it("badRequest：400 + BAD_REQUEST + details 原样透传", () => {
    const reply = mockReply();
    const issues = [{ path: ["name"], message: "Required" }];
    const body = badRequest(reply, "参数无效", issues);
    expect(reply.statusCode).toBe(400);
    expect(body).toMatchObject({ ok: false, error: "BAD_REQUEST", code: "BAD_REQUEST", message: "参数无效" });
    expect(body.details).toEqual(issues);
  });

  it("conflict：409 + CONFLICT + 附加字段留在包络顶层", () => {
    const reply = mockReply();
    const body = conflict(reply, "资源冲突", { existingCount: 5, incomingCount: 3 });
    expect(reply.statusCode).toBe(409);
    expect(body).toMatchObject({ ok: false, error: "CONFLICT", code: "CONFLICT", message: "资源冲突" });
    expect(body.existingCount).toBe(5);
    expect(body.incomingCount).toBe(3);
  });

  it("forbidden / unauthorized：403 FORBIDDEN 与 401 UNAUTHORIZED", () => {
    const r1 = mockReply();
    expect(forbidden(r1)).toMatchObject({ ok: false, error: "FORBIDDEN", code: "FORBIDDEN" });
    expect(r1.statusCode).toBe(403);
    const r2 = mockReply();
    expect(unauthorized(r2)).toMatchObject({ ok: false, error: "UNAUTHORIZED", code: "UNAUTHORIZED" });
    expect(r2.statusCode).toBe(401);
  });
});

describe("代表性路由：统一包络（B1 真实请求）", () => {
  it("400：非法搜索参数 → BAD_REQUEST + ok:false + requestId，且不重试", async () => {
    const r = await app.inject({ method: "GET", url: "/api/search?limit=9999" });
    expect(r.statusCode).toBe(400);
    const body = r.json();
    expect(body).toMatchObject({ ok: false, error: "BAD_REQUEST", code: "BAD_REQUEST" });
    expect(body.message).toBe("参数无效");
    expect(typeof body.requestId).toBe("string");
    expect(body.requestId.length).toBeGreaterThan(0);
    expect(body.retryable).toBeUndefined();
  });

  it("401：未登录问收藏 → UNAUTHORIZED + 人话 message", async () => {
    const r = await app.inject({ method: "GET", url: "/api/ask/status" });
    expect(r.statusCode).toBe(401);
    const body = r.json();
    expect(body).toMatchObject({ ok: false, error: "UNAUTHORIZED", code: "UNAUTHORIZED" });
    expect(body.message).toContain("登录");
    expect(typeof body.requestId).toBe("string");
  });

  it("404：不存在的站点 → NOT_FOUND + ok:false + requestId", async () => {
    const r = await app.inject({ method: "GET", url: "/api/sites/nav-000000000000" });
    expect(r.statusCode).toBe(404);
    const body = r.json();
    expect(body).toMatchObject({ ok: false, error: "NOT_FOUND", code: "NOT_FOUND" });
    expect(body.message).toContain("不存在");
    expect(typeof body.requestId).toBe("string");
  });

  it("409：金库版本冲突 → VAULT_CLEARED + current/hint 留在顶层", async () => {
    const r = await app.inject({
      method: "PUT",
      url: "/api/vault/sync",
      headers: { "x-navhub-anon-id": "anon-err-contract-0001" },
      payload: { payload: "cipher-local", version: 3 },
    });
    expect(r.statusCode).toBe(409);
    const body = r.json();
    expect(body).toMatchObject({ ok: false, error: "VAULT_CLEARED", code: "VAULT_CLEARED" });
    expect(body.message).toContain("已被清除");
    expect(body.current).toBeNull();
    expect(typeof body.hint).toBe("string");
    expect(typeof body.requestId).toBe("string");
  });
});

describe("retryable 与默认码语义（B1）", () => {
  it("只有 5xx 与 429 值得重试", () => {
    for (const s of [500, 502, 503]) expect(isRetryableStatus(s)).toBe(true);
    expect(isRetryableStatus(429)).toBe(true);
    for (const s of [400, 401, 403, 404, 409, 413, 422]) expect(isRetryableStatus(s)).toBe(false);
  });

  it("默认码：502/503/413 有专属码，未知状态回 INTERNAL_ERROR", () => {
    expect(errorCodeForStatus(502)).toBe("BAD_GATEWAY");
    expect(errorCodeForStatus(503)).toBe("SERVICE_UNAVAILABLE");
    expect(errorCodeForStatus(413)).toBe("PAYLOAD_TOO_LARGE");
    expect(errorCodeForStatus(499)).toBe("INTERNAL_ERROR");
    expect(errorCodeForStatus(400)).toBe("BAD_REQUEST");
  });
});

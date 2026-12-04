/**
 * 错误包络一致性守卫（2026-12-03 深度研究 P1-1 落地）。
 *
 * ## 为什么单独守这一层
 *
 * 收敛前全站错误响应有四种形状并存（实测盘点，基线 ad9623556）：
 *   1. 标准包络 sendError / 全局处理器：{ok:false, error:CODE, code, message, requestId}
 *   2. routes/shared.ts 五助手（277 处调用）：{error:人话, code, requestId}——无 ok、无 message
 *   3. server.ts 鉴权 hook（6 处）：裸 {error:人话}——无 ok/code/message/requestId
 *   4. 路由 inline 变体（329 处 {error} + 76 处 {ok:false,error} + plugin-audit 的
 *      {ok:false, error:"bad_request", message}）：字段各缺各的
 * 客户端只能按字符串匹配人话分支，一改文案就全断；requestId 缺席的响应在日志里对不上号。
 *
 * ## 统一契约（加法兼容）
 *
 * 每个 status>=400 的 JSON 错误体必须含：
 *   - ok: false
 *   - code: 稳定机器码（分支判断只读它）
 *   - message: 人话（展示只读它）
 *   - requestId: 与 x-request-id 响应头、日志同源
 *   - retryable: 是否值得重试（5xx/429 为 true）
 *   - error: 历史兼容字段（存量客户端直接读它展示）——值不改：
 *     包络家族里它是 CODE、旧家族里它是人话；新客户端读 code/message。
 *
 * ## 证伪记录（R7）
 *
 * 本守卫先于修复落地：2026-12-03 在旧代码上运行，助手/hook/inline 三家族
 * 用例全部因缺 ok/message/requestId/retryable 变红（全局 404 因缺 retryable 红），
 * 收敛后转绿。任何新路由若绕过归一化（preSerialization 钩子 + 助手原生形状），
 * 在这里立刻红。
 *
 * 不在本守卫范围：/api/auth/* 的 better-auth 原生错误（第三方 handler 以
 * reply.hijack() 直写原始响应，其客户端 SDK 按 better-auth 自身形状解析，
 * 改形会断登录链路）；200 状态的领域结果体（如 health 的 {ok:false, reason}）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const dir = mkdtempSync(join(tmpdir(), "navhub-err-envelope-"));
const base = {
  mode: "lite" as const,
  embedding: { model: "m", endpoint: "x", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
  corsOrigins: ["*"],
};

let openCtx: AppContext;
let openApp: Awaited<ReturnType<typeof buildServer>>;
let authCtx: AppContext;
let authApp: Awaited<ReturnType<typeof buildServer>>;

const BOOTSTRAP = "boot-secret-please-rotate";

beforeAll(async () => {
  openCtx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "open.db") }));
  openApp = await buildServer(openCtx);
  await openApp.ready();

  authCtx = await createContext(
    loadConfig({
      ...base,
      sqlitePath: join(dir, "auth.db"),
      authRequired: true,
      bootstrapToken: BOOTSTRAP,
    } as never),
  );
  authApp = await buildServer(authCtx);
  await authApp.ready();
});

afterAll(async () => {
  await openApp.close();
  await openCtx.close();
  await authApp.close();
  await authCtx.close();
  rmSync(dir, { recursive: true, force: true });
});

/** 统一错误契约断言：每个错误出口都必须满足。 */
function expectUnifiedError(
  res: { statusCode: number; json: () => any; headers: Record<string, unknown> },
  label: string,
) {
  expect(res.statusCode, label + " 应为错误状态").toBeGreaterThanOrEqual(400);
  const body = res.json();
  expect(body, label + " body 应为对象").toBeTypeOf("object");
  expect(body.ok, label + " ok 必须为 false").toBe(false);
  expect(typeof body.code, label + " code 必须为字符串").toBe("string");
  expect(body.code.length, label + " code 非空").toBeGreaterThan(0);
  expect(typeof body.message, label + " message 必须为字符串").toBe("string");
  expect(body.message.length, label + " message 非空").toBeGreaterThan(0);
  expect(typeof body.requestId, label + " requestId 必须为字符串").toBe("string");
  expect(body.requestId.length, label + " requestId 非空").toBeGreaterThan(0);
  // error 是历史兼容字段：必须仍是字符串（存量客户端直接读它），值不强制等于 code/message
  expect(typeof body.error, label + " error 兼容字段必须为字符串").toBe("string");
  expect(typeof body.retryable, label + " retryable 必须为布尔").toBe("boolean");
  const headerId = res.headers["x-request-id"];
  if (typeof headerId === "string" && headerId) {
    expect(body.requestId, label + " requestId 应与响应头一致").toBe(headerId);
  }
  return body;
}

describe("全局兜底家族", () => {
  it("未知路由 404（setNotFoundHandler）", async () => {
    const res = await openApp.inject({ method: "GET", url: "/api/definitely-not-a-route-xyz" });
    const body = expectUnifiedError(res, "全局404");
    expect(body.code).toBe("NOT_FOUND");
    expect(body.retryable).toBe(false);
  });

  it("畸形 JSON 400（setErrorHandler 框架错误）", async () => {
    const res = await openApp.inject({
      method: "POST",
      url: "/api/categories",
      headers: { "content-type": "application/json" },
      payload: "{not-json",
    });
    expectUnifiedError(res, "框架400");
  });
});

describe("shared.ts 助手家族", () => {
  it("notFound 助手：类目不存在 404", async () => {
    const res = await openApp.inject({ method: "GET", url: "/api/categories/not-a-real-id-xyz" });
    const body = expectUnifiedError(res, "notFound助手");
    expect(body.code).toBe("NOT_FOUND");
    // 兼容字段 error 保持人话（存量客户端直接展示它），message 与之同值
    expect(body.error).toContain("类目不存在");
    expect(body.message).toContain("类目不存在");
  });

  it("badRequest 助手：参数无效 400 带结构化明细", async () => {
    const res = await openApp.inject({ method: "POST", url: "/api/categories", payload: {} });
    const body = expectUnifiedError(res, "badRequest助手");
    expect(body.code).toBe("BAD_REQUEST");
    // 明细双写：旧 detail 与包络 details 并存（加法兼容，读者任选其一）
    expect(body.detail).toBeDefined();
    expect(body.details).toBeDefined();
  });
});

describe("路由 inline 家族", () => {
  it("inline {error}：注册邮箱格式错误 400", async () => {
    const res = await openApp.inject({
      method: "POST",
      url: "/api/account/register",
      payload: { username: "guarduser", email: "not-an-email", password: "<redacted>" },
    });
    const body = expectUnifiedError(res, "inline-error");
    expect(body.error).toContain("邮箱格式");
    expect(body.message).toContain("邮箱格式");
  });

  it("inline {ok:false,error}：搜索历史缺身份 400", async () => {
    const res = await openApp.inject({ method: "POST", url: "/api/search-history", payload: {} });
    const body = expectUnifiedError(res, "inline-okfalse");
    expect(body.code).toBe("BAD_REQUEST");
  });

  it("plugin-audit 变体 {ok:false,error:bad_request,message}：缺 slugs 400", async () => {
    const res = await openApp.inject({ method: "GET", url: "/api/plugins/health" });
    const body = expectUnifiedError(res, "plugin-audit变体");
    expect(body.message).toContain("slugs");
  });
});

describe("sendError 包络家族", () => {
  it("对比未登录 401", async () => {
    const res = await openApp.inject({ method: "GET", url: "/api/compare" });
    const body = expectUnifiedError(res, "sendError");
    expect(body.code).toBe("UNAUTHORIZED");
  });
});

describe("鉴权 hook 家族（authRequired 开启）", () => {
  it("缺 Bearer token 401", async () => {
    const res = await authApp.inject({ method: "POST", url: "/api/tokens", payload: { name: "x", scopes: "read" } });
    const body = expectUnifiedError(res, "hook缺token");
    expect(body.code).toBe("UNAUTHORIZED");
  });

  it("无效 token 401", async () => {
    const res = await authApp.inject({
      method: "POST",
      url: "/api/tokens",
      payload: { name: "x", scopes: "read" },
      headers: { authorization: "Bearer garbage-token-xyz" },
    });
    expectUnifiedError(res, "hook无效token");
  });

  it("scope 不足 403", async () => {
    const mint = await authApp.inject({
      method: "POST",
      url: "/api/tokens",
      payload: { name: "guard-read", scopes: "read" },
      headers: { authorization: "Bearer " + BOOTSTRAP },
    });
    expect(mint.statusCode).toBe(201);
    const readToken = mint.json().token as string;
    const res = await authApp.inject({
      method: "POST",
      url: "/api/tokens",
      payload: { name: "y", scopes: "read" },
      headers: { authorization: "Bearer " + readToken },
    });
    const body = expectUnifiedError(res, "hook-scope不足");
    expect(body.code).toBe("FORBIDDEN");
  });
});

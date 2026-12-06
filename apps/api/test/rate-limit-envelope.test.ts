/**
 * B9：429 统一错误包络 + 真实配额暴露（批 F）。
 *
 * 缺口复现（基底 02a6e737，见 internal-rate-limit.test.ts 只锁了响应头）：
 *   - 全局限流器超限时，@fastify/rate-limit 的默认 errorResponseBuilder 抛
 *     `Error("Rate limit exceeded, retry in …")`，经 server.ts 全局兜底后
 *     虽然已是 RATE_LIMITED 包络形状，但 message 是英文插件文案、包络里
 *     没有 quota 字段——剩余额度/重置时间只在响应头里，body 读不到；
 *   - 手写 429（登录锁定、工具注册表满、P2P 节点满、出站预算、LLM 额度）
 *     各用各的旧形状（`{ error: 人话 }`），没有 ok/code/message/requestId/
 *     retryable，与 error-envelope.ts 的统一包络不一致。
 *
 * 本文件锁住：限流 429 的包络形状 + Retry-After/quota 与响应头一致 +
 * 窗口过后恢复 + 登录锁定 429 的包络与真实剩余锁定时长。
 * LLM 额度与出站预算的包络断言分别在 llm-quota.test.ts 与
 * plugin-audit-api.test.ts 里（与各自的额度夹具同处）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { resetLoginFailureStateForTests } from "../src/auth-better.ts";
import type { MailMessage, MailResult, MailTransport } from "@navhub/ai";

const base = (dir: string) => ({
  mode: "lite" as const,
  embedding: {
    model: "x",
    endpoint: "https://hf-mirror.com",
    dtype: "q8" as const,
    cacheDir: join(dir, "models"),
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "m", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
});

describe("全局限流 429：统一包络 + 真实配额", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  // 可控时钟：LocalStore 用 Date.now() 算窗口，拨快 61 秒即窗口过期。
  let now = Date.now();
  let dateSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-b9-limiter-"));
    const config = loadConfig({
      ...base(dir),
      sqlitePath: join(dir, "api.db"),
      // 桶缩到 3 次/分钟：默认 test 额度 10000 在单测里跑不满。
      rateLimitMax: 3,
      internalToken: null,
    });
    ctx = await createContext(config);
    app = await buildServer(ctx);
    await app.ready();
    now = Date.now();
    dateSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
  });

  afterAll(async () => {
    dateSpy.mockRestore();
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("第 4 次请求 429：包络 + 人话 + requestId + retryable + quota 与响应头一致", async () => {
    for (let i = 0; i < 3; i++) {
      expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    }
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(429);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe("RATE_LIMITED");
    expect(body.code).toBe("RATE_LIMITED");
    expect(typeof body.message).toBe("string");
    // 人话（errorResponseBuilder 的中文文案），不是插件的英文原文
    expect(body.message).toContain("请求过于频繁");
    expect(body.message).not.toContain("Rate limit exceeded");
    expect(typeof body.requestId).toBe("string");
    expect(body.requestId.length).toBeGreaterThan(0);
    expect(body.retryable).toBe(true);
    // 配额来自真实限流器状态：桶是 3，超限时剩余 0
    expect(body.quota).toMatchObject({ limit: 3, remaining: 0 });
    expect(body.quota.retryAfterSeconds).toBeGreaterThan(0);
    expect(body.quota.resetAfterSeconds).toBeGreaterThan(0);
    // 响应头与包络同值：客户端任一处读到的等待时间一致
    expect(res.headers["x-ratelimit-limit"]).toBe("3");
    expect(res.headers["x-ratelimit-remaining"]).toBe("0");
    expect(Number(res.headers["x-ratelimit-reset"])).toBeGreaterThan(0);
    expect(Number(res.headers["retry-after"])).toBe(body.quota.retryAfterSeconds);
    expect(res.headers["x-request-id"]).toBe(body.requestId);
  });

  it("窗口过后恢复：拨快时钟 61 秒，同一 IP 重新放行", async () => {
    expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(429);
    now += 61_000;
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
  });
});

describe("登录锁定 429：统一包络 + 真实剩余锁定时长", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-b9-lockout-"));
    ctx = await createContext(loadConfig({ ...base(dir), sqlitePath: join(dir, "api.db") }));
    // 注册会发验证邮件：测试里捕获，不发真实邮件（同 account-api.test.ts）。
    const fakeMail: MailTransport = {
      isConfigured: () => true,
      describe: () => "test://capture",
      sendMail: async (message: MailMessage): Promise<MailResult> => ({ ok: true, messageId: "test-b9" }),
    };
    (ctx as { mail: MailTransport }).mail = fakeMail;
    app = await buildServer(ctx);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (url: string, payload: unknown) =>
    app.inject({ method: "POST", url, payload: payload as never });

  it("连续失败 5 次后锁定：429 走包络，Retry-After 与 quota 是真实剩余锁定时长", async () => {
    // 登录已迁 better-auth（/api/account/login 已下线）：播种走站内注册同款
    // 双写路径并标记邮箱已验证，锁定计数在 verify 回调（R43）。
    resetLoginFailureStateForTests();
    const created = await ctx.repo.createUserWithPassword({
      username: "b9locky",
      email: "b9locky@example.com",
      password: "S3cret-Passw0rd!",
    });
    expect(created.ok).toBe(true);
    expect(await ctx.repo.setUserEmailVerified((created as { user: { id: string } }).user.id)).toBe(true);
    for (let i = 0; i < 5; i++) {
      expect((await post("/api/auth/sign-in/email", { email: "b9locky@example.com", password: "wrong" })).statusCode).toBe(401);
    }
    const locked = await post("/api/auth/sign-in/email", {
      email: "b9locky@example.com",
      password: "S3cret-Passw0rd!",
    });
    expect(locked.statusCode).toBe(429);
    const body = locked.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe("RATE_LIMITED");
    expect(body.code).toBe("RATE_LIMITED");
    expect(body.message).toContain("15 分钟");
    expect(typeof body.requestId).toBe("string");
    expect(body.requestId.length).toBeGreaterThan(0);
    expect(body.retryable).toBe(true);
    // 5 次/15 分钟的档位：锁定时剩余 0，重置时间是真实剩余秒数（<=900 且 >0）
    expect(body.quota).toMatchObject({ limit: 5, remaining: 0 });
    expect(body.quota.resetAfterSeconds).toBeGreaterThan(0);
    expect(body.quota.resetAfterSeconds).toBeLessThanOrEqual(900);
    expect(Number(locked.headers["retry-after"])).toBe(body.quota.retryAfterSeconds);
    expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);
    expect(Number(locked.headers["retry-after"])).toBeLessThanOrEqual(900);
  });
});

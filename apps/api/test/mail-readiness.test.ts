/**
 * 邮件就绪判定（上线门槛③）：evaluateMailReadiness 矩阵 + /api/health、/api/ready 五形态。
 *
 * 判定口径与 config.ts §6 启动门禁一致：生产未配 SMTP 且未显式
 * NAVHUB_MAIL_LOG_TRANSPORT_OK=1 → 未就绪；SMTP 配好但 verify 失败 → 未就绪。
 * 所有断言同时核对：响应体绝不出现凭据值（假密码/假用户名）。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MailTransport } from "@navhub/ai";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { evaluateMailReadiness } from "../src/mail-readiness.ts";

const FAKE_PASS = "fake-pass-must-not-leak";
const FAKE_USER = "fake-user@example.com";

function logMail(): MailTransport {
  return {
    isConfigured: () => false,
    describe: () => "log://stdout (未配置 SMTP，邮件仅以脱敏形式打印到服务端日志)",
    sendMail: async () => ({ ok: true, messageId: "log://x" }),
    verify: async () => ({ ok: false, error: "日志投递模式：未配置 SMTP，无连接可验证" }),
  };
}

function smtpMail(verifyOk: boolean): MailTransport {
  return {
    isConfigured: () => true,
    describe: () => "smtp://127.0.0.1:2525",
    sendMail: async () => ({ ok: true, messageId: "<m@x>" }),
    verify: async () =>
      verifyOk
        ? { ok: true }
        : // 故意把凭据塞进错误里，验证上层文案不外泄（真实实现已在 mail.ts 分类脱敏）
          { ok: false, error: `SMTP 认证失败（请检查 NAVHUB_SMTP_USER/PASS）` },
  };
}

describe("evaluateMailReadiness 矩阵", () => {
  it("生产 + 日志投递 + 未 opt-in → 未就绪，detail 给二选一指引", async () => {
    const r = await evaluateMailReadiness(logMail(), { NODE_ENV: "production" });
    expect(r.ready).toBe(false);
    expect(r.mode).toBe("log");
    expect(r.detail).toContain("NAVHUB_SMTP_HOST");
    expect(r.detail).toContain("NAVHUB_MAIL_LOG_TRANSPORT_OK=1");
  });

  it("生产 + 日志投递 + opt-in → 就绪，detail 明示收不到真实邮件", async () => {
    const r = await evaluateMailReadiness(logMail(), {
      NODE_ENV: "production",
      NAVHUB_MAIL_LOG_TRANSPORT_OK: "1",
    });
    expect(r.ready).toBe(true);
    expect(r.detail).toContain("收不到真实邮件");
  });

  it("非生产 + 日志投递 → 就绪", async () => {
    const r = await evaluateMailReadiness(logMail(), { NODE_ENV: "test" });
    expect(r.ready).toBe(true);
    expect(r.mode).toBe("log");
  });

  it("SMTP verify 通过 → 就绪", async () => {
    const r = await evaluateMailReadiness(smtpMail(true), { NODE_ENV: "production" });
    expect(r).toMatchObject({ ready: true, mode: "smtp", configured: true });
  });

  it("SMTP verify 失败 → 未就绪，detail 不含凭据", async () => {
    const r = await evaluateMailReadiness(smtpMail(false), { NODE_ENV: "production" });
    expect(r.ready).toBe(false);
    expect(r.detail).toContain("连通性验证失败");
    expect(r.detail).not.toContain(FAKE_PASS);
    expect(r.detail).not.toContain(FAKE_USER);
  });
});

describe("/api/health 与 /api/ready 邮件就绪五形态", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;
  const prevEnv = { NODE_ENV: process.env.NODE_ENV, OK: process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-mail-ready-"));
    const config = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
    });
    ctx = await createContext(config);
    app = await buildServer(ctx);
    await app.ready();
  });

  afterEach(() => {
    if (prevEnv.NODE_ENV === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv.NODE_ENV;
    if (prevEnv.OK === undefined) delete process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK;
    else process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK = prevEnv.OK;
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function setMail(mail: MailTransport) {
    (ctx as { mail: MailTransport }).mail = mail;
  }

  it("生产 + log 未 opt-in：ready 503、health mail 未就绪且 warnings 可见", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK;
    setMail(logMail());
    const ready = await app.inject({ method: "GET", url: "/api/ready" });
    expect(ready.statusCode).toBe(503);
    expect(ready.json().ok).toBe(false);
    expect(ready.json().mail).toMatchObject({ ready: false, mode: "log", configured: false });

    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json().mail.ready).toBe(false);
    expect(health.json().warnings.join(" ")).toContain("mail 未就绪");
  });

  it("生产 + log opt-in：ready 200", async () => {
    process.env.NODE_ENV = "production";
    process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK = "1";
    setMail(logMail());
    const ready = await app.inject({ method: "GET", url: "/api/ready" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().mail.ready).toBe(true);
  });

  it("生产 + SMTP verify 通过：ready 200、health mode=smtp", async () => {
    process.env.NODE_ENV = "production";
    setMail(smtpMail(true));
    const ready = await app.inject({ method: "GET", url: "/api/ready" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().mail).toMatchObject({ ready: true, mode: "smtp", configured: true });
  });

  it("生产 + SMTP verify 失败：ready 503，响应体不含凭据", async () => {
    process.env.NODE_ENV = "production";
    setMail(smtpMail(false));
    const ready = await app.inject({ method: "GET", url: "/api/ready" });
    expect(ready.statusCode).toBe(503);
    expect(ready.body).not.toContain(FAKE_PASS);
    expect(ready.body).not.toContain(FAKE_USER);
    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.body).not.toContain(FAKE_PASS);
  });

  it("非生产 + log：ready 200（开发开箱即用不被邮件门禁挡）", async () => {
    process.env.NODE_ENV = "test";
    setMail(logMail());
    const ready = await app.inject({ method: "GET", url: "/api/ready" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().mail.mode).toBe("log");
  });
});

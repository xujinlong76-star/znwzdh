/**
 * 快讯订阅路由集成测试：GET 中间页不改状态（防邮件扫描器预取）、
 * POST 确认/退订表单（urlencoded）真改状态、状态自查凭令牌。
 * 邮件走日志投递（测试配置），不外发真实邮件。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { requestSubscribe, type NewsletterRecord } from "../src/newsletter.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-newsletter-"));
  ctx = await createContext(loadConfig({
    mode: "lite", sqlitePath: join(dir, "newsletter.db"), corsOrigins: ["*"],
  }));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const store = () => ({
  get: (key: string) => ctx.repo.getSystemState<NewsletterRecord>(key),
  set: (key: string, value: NewsletterRecord) => ctx.repo.setSystemState(key, value),
});

describe("newsletter routes", () => {
  it("订阅入口统一 202，蜜罐静默丢弃", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/newsletter/subscribe",
      payload: { email: "route@example.com" },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ ok: true });

    const honeypot = await app.inject({
      method: "POST", url: "/api/newsletter/subscribe",
      payload: { email: "bot@example.com", website: "https://spam.example" },
    });
    expect(honeypot.statusCode).toBe(202);
  });

  it("GET 确认页只渲染按钮不改状态，POST 表单才确认", async () => {
    const sub = await requestSubscribe(store(), "flow@example.com");
    const q = `email=${encodeURIComponent("flow@example.com")}&token=${sub.confirmToken}`;

    const page = await app.inject({ method: "GET", url: `/api/newsletter/confirm?${q}` });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("确认订阅");
    // 预取不确认：状态仍 pending
    const still = await app.inject({
      method: "POST", url: "/api/newsletter/status",
      payload: { email: "flow@example.com", token: sub.confirmToken },
    });
    expect(still.json().status).toBe("pending");

    const confirmed = await app.inject({
      method: "POST", url: "/api/newsletter/confirm",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: q,
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.body).toContain("订阅成功");

    // 确认令牌一次性：再 POST 失败
    const again = await app.inject({
      method: "POST", url: "/api/newsletter/confirm",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: q,
    });
    expect(again.statusCode).toBe(400);
  });

  it("欢迎信投递失败时成功页直给退订链接，且真能退订（防 confirmed 锁死）", async () => {
    const sub = await requestSubscribe(store(), "welcome-fail@example.com");
    const originalMail = ctx.mail;
    ctx.mail = {
      isConfigured: () => true,
      describe: () => "stub-failing",
      sendMail: async () => ({ ok: false, error: "SMTP 投递失败" }),
    };
    try {
      const q = `email=${encodeURIComponent("welcome-fail@example.com")}&token=${encodeURIComponent(sub.confirmToken ?? "")}`;
      const confirmed = await app.inject({
        method: "POST", url: "/api/newsletter/confirm",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: q,
      });
      expect(confirmed.statusCode).toBe(200);
      expect(confirmed.body).toContain("欢迎邮件发送失败");
      const match = confirmed.body.match(/\/api\/newsletter\/unsubscribe\?email=[^"&]+(?:&amp;|&)token=([A-Za-z0-9_-]+)/);
      expect(match).not.toBeNull();
      const unsub = await app.inject({
        method: "POST", url: "/api/newsletter/unsubscribe",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: `email=${encodeURIComponent("welcome-fail@example.com")}&token=${encodeURIComponent(match?.[1] ?? "")}`,
      });
      expect(unsub.statusCode).toBe(200);
      expect(unsub.body).toContain("已退订");
    } finally {
      ctx.mail = originalMail;
    }
  });

  it("状态自查错令牌 404，不泄漏订阅存在性", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/newsletter/status",
      payload: { email: "flow@example.com", token: "wrong-token-000000" },
    });
    expect(res.statusCode).toBe(404);
  });
});

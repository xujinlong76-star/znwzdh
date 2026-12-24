/**
 * 账号-G2/G3/G4/G7（PR1 api 先行）守卫：管理员判定输入 emailVerified 字段、
 * OAuth 镜像 email_verified 同步、验证邮件发送结果诚实回传、health 存储边界。
 *
 * 先红口径（main@898b606c）：readSessionGovernance 无 emailVerified（undefined）、
 * upsertOauthUser 插入恒写 email_verified=1、sendVerificationMail 返回 void 且
 * 失败审计 target 为邮箱明文、/api/health 无 authStores。本文件在 main 上应红，
 * PR1 落地后绿。判定源是 better-auth user.email_verified 真列，镜像表只同步、
 * 绝不作判定源；未验证会话不因本字段被拒（fail-closed 只落在管理员层，PR2）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { readSessionGovernance } from "../src/auth-better.ts";
import { sendVerificationMail } from "../src/routes/account.ts";
import { LogMailTransport, type MailTransport } from "@navhub/ai";

const dir = mkdtempSync(join(tmpdir(), "navhub-email-verified-"));
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "account.db"),
      embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
      fetch: { timeoutMs: 1000, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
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

const govBase = (emailVerified: unknown) => ({
  user: { id: "u1", email: "a@example.com", name: "A", passwordVersion: 0, emailVerified },
  session: { sid: "s1", issuedAt: Date.now() - 1_000, createdAt: Date.now() - 1_000 },
});

describe("账号-G2 readSessionGovernance emailVerified（仅 ===true 为 true）", () => {
  it("G2-a 未验证/缺失/非布尔 → false，且会话不被拒（不返回 null）", () => {
    for (const value of [false, undefined, null, "true", 1]) {
      const gov = readSessionGovernance(govBase(value) as never, "u1");
      expect(gov, `emailVerified=${String(value)} 会话应照常返回`).not.toBeNull();
      expect(gov!.emailVerified).toBe(false);
    }
  });

  it("G2-b 已验证 → true（对照）", () => {
    const gov = readSessionGovernance(govBase(true) as never, "u1");
    expect(gov).not.toBeNull();
    expect(gov!.emailVerified).toBe(true);
  });
});

describe("账号-G2 upsertOauthUser 镜像 email_verified 同步", () => {
  const mirrorValue = async (id: string) => {
    const rows = await ctx.repo.raw("SELECT email_verified FROM users WHERE id = ?", [id]);
    return rows[0]?.email_verified;
  };

  it("G2-d 显式 false 插入镜像 email_verified=0；0→1 升级；true 行不被 false 降级", async () => {
    const inserted = await ctx.repo.upsertOauthUser({
      id: "github:186001", username: "mirror186", email: "mirror186@example.com", source: "github", emailVerified: false,
    } as never);
    expect(inserted.emailVerified).toBe(false);
    expect(Number(await mirrorValue("github:186001"))).toBe(0);

    const upgraded = await ctx.repo.upsertOauthUser({
      id: "github:186001", username: "mirror186", email: "mirror186@example.com", source: "github", emailVerified: true,
    } as never);
    expect(upgraded.emailVerified).toBe(true);
    expect(Number(await mirrorValue("github:186001"))).toBe(1);

    const notDowngraded = await ctx.repo.upsertOauthUser({
      id: "github:186001", username: "mirror186", email: "mirror186@example.com", source: "github", emailVerified: false,
    } as never);
    expect(notDowngraded.emailVerified).toBe(true);
    expect(Number(await mirrorValue("github:186001"))).toBe(1);
  });

  it("G2-d 缺省不传保持旧行为 1（兼容 routes/identity.ts 同步调用方）", async () => {
    const inserted = await ctx.repo.upsertOauthUser({
      id: "github:186002", username: "mirror186b", email: "mirror186b@example.com", source: "github",
    });
    expect(inserted.emailVerified).toBe(true);
    expect(Number(await mirrorValue("github:186002"))).toBe(1);
  });
});

describe("账号-G3 sendVerificationMail 诚实回传（先查 isConfigured）", () => {
  it("G3-a 真 LogMailTransport（未配 SMTP、sendMail 恒 ok）→ false，不谎报已发送", async () => {
    const sent = await sendVerificationMail(ctx, new LogMailTransport(), "log186@example.com", "log186", "https://example.com/verify");
    expect(sent).toBe(false);
  });

  it("G3-b 已配置但发送失败 → false 且失败审计 target 不含邮箱明文；成功 → true", async () => {
    const failing: MailTransport = {
      isConfigured: () => true,
      describe: () => "test://failing",
      sendMail: async () => ({ ok: false, error: "smtp down" }),
    };
    expect(await sendVerificationMail(ctx, failing, "fail186@example.com", "fail186", "https://example.com/verify")).toBe(false);
    const rows = await ctx.repo.raw(
      "SELECT target FROM audit_logs WHERE action = 'account.verify_mail_failed' ORDER BY id DESC LIMIT 1",
      [],
    );
    expect(rows.length).toBe(1);
    expect(rows[0].target ?? "").not.toContain("fail186@example.com");

    const ok: MailTransport = {
      isConfigured: () => true,
      describe: () => "test://ok",
      sendMail: async () => ({ ok: true, messageId: "test-186" }),
    };
    expect(await sendVerificationMail(ctx, ok, "ok186@example.com", "ok186", "https://example.com/verify")).toBe(true);
  });
});

describe("账号-G7-health 存储边界可见", () => {
  it("G7-a /api/health 含 authStores=process-local（只暴露边界字符串）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().authStores).toBe("process-local");
  });
});

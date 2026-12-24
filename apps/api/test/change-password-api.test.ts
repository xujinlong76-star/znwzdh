/**
 * 登录态改密 API 守卫（fullscan-1211 C2-F9）：改密走 POST /api/me/password
 * （验当前密码 + 版本递增 + 投影同步），better-auth 原生 change-password
 * 端点停用（只改 account.password 会被投影同步回退旧密码）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let userId = "";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-change-password-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "cp.db"),
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  const r = await ctx.repo.createUserWithPassword("cp-user", "cp-user@example.com", "Old-Passw0rd!x");
  if (!r.ok) throw new Error("seed user failed");
  userId = r.user.id;
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/me/password（C2-F9）", () => {
  const headers = () => ({ "x-navhub-user-id": userId });

  it("当前密码错误回 400 且密码不变", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/me/password",
      headers: headers(),
      payload: { currentPassword: "Wrong-Passw0rd!", newPassword: "New-Passw0rd!y" },
    });
    expect(res.statusCode).toBe(400);
    expect(await ctx.repo.verifyUserPassword("cp-user@example.com", "Old-Passw0rd!x")).not.toBeNull();
  });

  it("改密成功后旧密码失效、新密码可登录", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/me/password",
      headers: headers(),
      payload: { currentPassword: "Old-Passw0rd!x", newPassword: "New-Passw0rd!y" },
    });
    expect(res.statusCode).toBe(200);
    expect(await ctx.repo.verifyUserPassword("cp-user@example.com", "Old-Passw0rd!x")).toBeNull();
    expect(await ctx.repo.verifyUserPassword("cp-user@example.com", "New-Passw0rd!y")).not.toBeNull();
  });

  it("better-auth 原生 change-password 端点已停用（404）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/change-password",
      payload: { currentPassword: "New-Passw0rd!y", newPassword: "Third-Passw0rd!z" },
    });
    expect(res.statusCode).toBe(404);
    // 密码未被原生端点改动
    expect(await ctx.repo.verifyUserPassword("cp-user@example.com", "New-Passw0rd!y")).not.toBeNull();
  });
});

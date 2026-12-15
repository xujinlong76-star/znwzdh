/**
 * 登录态改密守卫（fullscan-1211 C2-F9）：better-auth 原生 change-password
 * 只改 account.password、不写 users.password_hash、不 bump password_version，
 * 后续 syncBetterAuthUser 会把旧哈希写回 → 新密码静默回退。改密必须走
 * 本仓 changeUserPassword：验当前密码 → users 更新 + 版本递增 + 投影同步
 * 同事务。守卫钉住：错当前密码拒绝、弱新密码拒绝、成功后旧密码失效
 * 新密码可登录且 password_version 递增。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

describe("changeUserPassword（C2-F9）", () => {
  let db: Db;
  let repo: Repository;
  let userId = "";

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    const r = await repo.createUserWithPassword("carol-f9", "carol-f9@example.com", "Old-Passw0rd!x");
    if (!r.ok) throw new Error("seed user failed");
    userId = r.user.id;
  });

  afterAll(async () => {
    await db.close();
  });

  it("当前密码错误被拒绝且密码不变", async () => {
    const r = await repo.changeUserPassword(userId, "Wrong-Passw0rd!", "New-Passw0rd!y");
    expect(r).toEqual({ ok: false, reason: "wrong_current" });
    const login = await repo.verifyUserPassword("carol-f9@example.com", "Old-Passw0rd!x");
    expect(login?.id).toBe(userId);
  });

  it("弱新密码被拒绝", async () => {
    const r = await repo.changeUserPassword(userId, "Old-Passw0rd!x", "short");
    expect(r.ok).toBe(false);
  });

  it("成功后旧密码失效、新密码可登录、版本递增", async () => {
    const before = (await repo.raw("SELECT password_version FROM users WHERE id = ?", [userId]))[0];
    const r = await repo.changeUserPassword(userId, "Old-Passw0rd!x", "New-Passw0rd!y");
    expect(r).toEqual({ ok: true });
    const after = (await repo.raw("SELECT password_version FROM users WHERE id = ?", [userId]))[0];
    expect(Number(after.password_version)).toBe(Number(before.password_version) + 1);
    expect(await repo.verifyUserPassword("carol-f9@example.com", "Old-Passw0rd!x")).toBeNull();
    const login = await repo.verifyUserPassword("carol-f9@example.com", "New-Passw0rd!y");
    expect(login?.id).toBe(userId);
  });
});

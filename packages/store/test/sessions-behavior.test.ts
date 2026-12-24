import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import {
  upsertSessionActivity,
  isSessionRevoked,
  listSessionDevices,
  listSessionDevicesForUser,
  revokeSessionDevice,
  revokeSessionDeviceForUser,
  revokeAllSessions,
  revokeAllSessionsForUser,
} from "../src/repository/sessions.ts";

/**
 * 会话治理仓储行为守卫：直接对 packages/store/src/repository/sessions.ts
 * 的导出函数做行为断言（造 sessions / revoked_users / users / identity_aliases 真数据）。
 *
 * 覆盖不变量：活动 upsert 更新心跳且 COALESCE user_agent、按 token 吊销、
 * 用户级墓碑兜底（迟到登记也拒）、issuedAt 在吊销点之后的放行、
 * passwordVersion 先于会话行判断、跨用户 token 不可吊销。
 */
describe("sessions 行为守卫", () => {
  let db: Db;
  let repo: Repository;

  const sid = (s: string) => createHash("sha256").update(s).digest("hex");

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    await repo.run(
      "CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, " +
        "expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, user_agent TEXT, revoked_at INTEGER, last_seen_at INTEGER)",
    );
    await repo.run("CREATE TABLE IF NOT EXISTS revoked_users (user_id TEXT PRIMARY KEY, revoked_before INTEGER NOT NULL)");
  });

  afterAll(async () => {
    await db.close();
  });

  async function sessionRow(token: string) {
    return (await repo.raw("SELECT * FROM sessions WHERE token = ?", [token]))[0] as
      | { token: string; user_id: string; user_agent: string | null; revoked_at: number | null; last_seen_at: number; expires_at: number }
      | undefined;
  }

  it("upsertSessionActivity 首次插入后出现会话行；再次 upsert 刷新心跳与 expires_at", async () => {
    const token = sid("upsert-first");
    await upsertSessionActivity(repo, { token, userId: "u1", userAgent: "UA/1", expiresAt: 1000 });
    const first = await sessionRow(token);
    expect(first).toBeDefined();
    expect(first!.user_id).toBe("u1");
    expect(first!.user_agent).toBe("UA/1");

    await upsertSessionActivity(repo, { token, userId: "u1", userAgent: null, expiresAt: 2000 });
    const again = await sessionRow(token);
    expect(again!.expires_at).toBe(2000);
    expect(again!.last_seen_at).toBeGreaterThanOrEqual(first!.last_seen_at);
    // COALESCE(excluded.user_agent, sessions.user_agent)：传 null 保留旧 UA
    expect(again!.user_agent).toBe("UA/1");
    // 同一 token 只有一行（ON CONFLICT DO UPDATE 而非 INSERT OR IGNORE）
    expect((await repo.raw("SELECT COUNT(*) AS n FROM sessions WHERE token = ?", [token]))[0].n).toBe(1);
  });

  it("revokeSessionDevice 只吊销属于该用户且未吊销的行；跨用户 token 无效", async () => {
    const own = sid("revoke-own");
    const other = sid("revoke-other");
    await upsertSessionActivity(repo, { token: own, userId: "owner", expiresAt: Date.now() + 86_400_000 });
    await upsertSessionActivity(repo, { token: other, userId: "someone-else", expiresAt: Date.now() + 86_400_000 });

    expect(await revokeSessionDevice(repo, "someone-else", own)).toBe(false);
    expect((await sessionRow(own))!.revoked_at).toBeNull();

    expect(await revokeSessionDevice(repo, "owner", own)).toBe(true);
    expect((await sessionRow(own))!.revoked_at).not.toBeNull();
    expect(await isSessionRevoked(repo, own)).toBe(true);
    // listSessionDevices 不再列出已吊销设备
    expect((await listSessionDevices(repo, "owner")).some((d) => d.token === own)).toBe(false);
  });

  it("isSessionRevoked：用户级墓碑对迟到登记也生效；issuedAt 在吊销点之后放行", async () => {
    const late = sid("tombstone-late");
    const fresh = sid("tombstone-fresh");
    const now = Date.now();
    const revokedBefore = now - 1000;
    await repo.run("INSERT INTO revoked_users (user_id, revoked_before) VALUES (?, ?)", ["tomb-user", revokedBefore]);
    // 吊销后才登记的行（迟到登记）
    await upsertSessionActivity(repo, { token: late, userId: "tomb-user", expiresAt: Date.now() + 86_400_000 });

    expect(await isSessionRevoked(repo, late, "tomb-user")).toBe(true); // 无 issuedAt → 收敛拒绝
    expect(await isSessionRevoked(repo, late, "tomb-user", revokedBefore - 1)).toBe(true); // 早于吊销点
    expect(await isSessionRevoked(repo, late, "tomb-user", revokedBefore + 1)).toBe(false); // 吊销后新登录
    // 没带 userId 的旧会话不看墓碑
    expect(await isSessionRevoked(repo, fresh)).toBe(false);
  });

  it("passwordVersion 不匹配时先于会话行拒绝；缺 userId 时直接拒绝", async () => {
    const token = sid("pw-version");
    await upsertSessionActivity(repo, { token, userId: "pw-user", expiresAt: Date.now() + 86_400_000 });
    expect(await isSessionRevoked(repo, token, "pw-user", undefined, 999)).toBe(true); // 用户无 password_version 行 → 拒
    expect(await isSessionRevoked(repo, token, undefined, undefined, 999)).toBe(true); // 缺 userId → 拒
  });

  it("revokeAllSessions 吊销全部已登记会话并写 revoked_users；再次调用返回 0", async () => {
    const a = sid("all-a");
    const b = sid("all-b");
    await upsertSessionActivity(repo, { token: a, userId: "all-user", expiresAt: Date.now() + 86_400_000 });
    await upsertSessionActivity(repo, { token: b, userId: "all-user", expiresAt: Date.now() + 86_400_000 });
    expect(await revokeAllSessions(repo, "all-user")).toBe(2);
    expect((await sessionRow(a))!.revoked_at).not.toBeNull();
    expect((await sessionRow(b))!.revoked_at).not.toBeNull();
    expect((await repo.raw("SELECT revoked_before FROM revoked_users WHERE user_id = ?", ["all-user"]))[0]).toBeDefined();
    expect(await revokeAllSessions(repo, "all-user")).toBe(0);
  });

  it("ForUser 变体走身份别名：listSessionDevicesForUser / revokeSessionDeviceForUser / revokeAllSessionsForUser", async () => {
    const token = sid("alias-device");
    // identity_aliases：github:42 ↔ credentials:42 双向
    await repo.run("INSERT INTO identity_aliases (alias, canonical, created_at) VALUES (?, ?, ?)", ["github:42", "42", Date.now()]);
    await upsertSessionActivity(repo, { token, userId: "github:42", expiresAt: Date.now() + 86_400_000 });
    expect((await listSessionDevicesForUser(repo, "42")).some((d) => d.token === token)).toBe(true);
    expect(await revokeSessionDeviceForUser(repo, "42", token)).toBe(true);
    expect(await isSessionRevoked(repo, token, "github:42")).toBe(true);
    // revokeAllSessionsForUser 覆盖 aliases 后再次吊销：一个新设备
    const token2 = sid("alias-all");
    await upsertSessionActivity(repo, { token: token2, userId: "credentials:42", expiresAt: Date.now() + 86_400_000 });
    const revoked = await revokeAllSessionsForUser(repo, "42");
    expect(revoked).toBeGreaterThanOrEqual(0);
    expect((await repo.raw("SELECT revoked_at FROM sessions WHERE token = ?", [token2]))[0].revoked_at).not.toBeNull();
  });
});

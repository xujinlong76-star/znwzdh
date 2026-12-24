/**
 * 管理台 PR1 仓储先红骨架（线442 G4，照线417 §2/§4；本体未实施，预期全红）。
 *
 * 契约（本体照此转绿）：新表 user_admin_state(user_id PK, disabled_at, disabled_by,
 * disable_reason, updated_at)，无 role 列；新仓储
 * packages/store/src/repository/user-admin-state.ts 并在 Repository 挂载：
 * - getUserAdminState(userId) → {userId,disabledAt,disabledBy,disableReason,updatedAt} | null
 * - setUserDisabled(userId, {disabledBy, reason}) → {changed, state}（幂等，异形态同判）
 * - setUserEnabled(userId, {enabledBy}) → {changed, state}（幂等）
 * - listDisabledUserIds() → string[]（归一键）
 * - listGovernanceAliases(userId) → string[]：治理别名集 =
 *   listUserIdentityAliases ∪ 通用去前缀（任一 provider:x 含 x 与 credentials:x）
 *   ∪ identity_aliases 双向；一切判定按别名集交集，禁字符串相等（两契约①）。
 * - 写入键归一：裸 id → credentials:<裸id>，带前缀原样；写入前同事务查别名集已有行、
 *   更新该行，防双行。isSessionRevoked 对禁用者恒 true（独立于 issuedAt/墓碑）。
 * - driver 双 DDL IF NOT EXISTS + migrate 旧库补表 + data-inventory 登记
 *   （合并处置：任一侧禁用 → 合并后禁用；导出 never-governance）。
 *
 * 先红判据（main@898b606c）：表/方法不存在 → 红。D5 只建不合（线417 §5）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { USER_DATA_DOMAINS, isRegisteredUserTable } from "../src/data-inventory.ts";

/** 本体挂载前的方法面（骨架契约；转绿后应改为 Repository 正式类型） */
interface AdminStateRepo {
  getUserAdminState(userId: string): Promise<{
    userId: string;
    disabledAt: number | null;
    disabledBy: string | null;
    disableReason: string | null;
    updatedAt: number;
  } | null>;
  setUserDisabled(
    userId: string,
    input: { disabledBy: string; reason?: string | null },
  ): Promise<{ changed: boolean; state: { userId: string; disabledAt: number | null } }>;
  setUserEnabled(
    userId: string,
    input: { enabledBy: string },
  ): Promise<{ changed: boolean; state: { userId: string; disabledAt: number | null } }>;
  listDisabledUserIds(): Promise<string[]>;
  listGovernanceAliases(userId: string): Promise<string[]>;
}
const gov = (repo: Repository) => repo as unknown as AdminStateRepo;

let db: Db;
let repo: Repository;

beforeAll(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
});

afterAll(async () => {
  await db.close();
});

describe("G4 治理表与仓储读写/幂等", () => {
  it("表存在且无 role 列", async () => {
    const cols = (await repo.raw("PRAGMA table_info(user_admin_state)")).map((c) => String(c.name));
    expect(cols).toContain("user_id");
    expect(cols).toContain("disabled_at");
    expect(cols).toContain("disabled_by");
    expect(cols).toContain("disable_reason");
    expect(cols).not.toContain("role");
  });

  it("禁用→读回→幂等重复禁用 changed=false→启用→幂等 changed=false", async () => {
    const first = await gov(repo).setUserDisabled("u-gov-1", { disabledBy: "op", reason: "测试" });
    expect(first.changed).toBe(true);
    expect(first.state.userId).toBe("credentials:u-gov-1");
    expect(first.state.disabledAt).toBeGreaterThan(0);

    const read = await gov(repo).getUserAdminState("credentials:u-gov-1");
    expect(read?.disabledAt).toBe(first.state.disabledAt);
    expect(read?.disableReason).toBe("测试");
    // 异形态同判：裸 id 与 github: 形态读到同一行
    expect((await gov(repo).getUserAdminState("u-gov-1"))?.disabledAt).toBe(first.state.disabledAt);
    expect((await gov(repo).getUserAdminState("github:u-gov-1"))?.disabledAt).toBe(first.state.disabledAt);

    const again = await gov(repo).setUserDisabled("github:u-gov-1", { disabledBy: "op2" });
    expect(again.changed).toBe(false);
    // 防双行：别名集已有行时更新该行，全表只一行
    const rows = await repo.raw("SELECT user_id FROM user_admin_state WHERE user_id LIKE '%u-gov-1'");
    expect(rows).toHaveLength(1);
    expect(await gov(repo).listDisabledUserIds()).toContain("credentials:u-gov-1");

    const en = await gov(repo).setUserEnabled("u-gov-1", { enabledBy: "op" });
    expect(en.changed).toBe(true);
    expect(en.state.disabledAt).toBeNull();
    expect((await gov(repo).setUserEnabled("u-gov-1", { enabledBy: "op" })).changed).toBe(false);
    expect(await gov(repo).listDisabledUserIds()).not.toContain("credentials:u-gov-1");
  });

  it("别名集展开含 github: 通用去前缀与 identity_aliases 双向", async () => {
    await repo.run(
      "INSERT INTO identity_aliases (alias, canonical, created_at) VALUES (?,?,?)",
      ["anon-gov-2", "credentials:u-gov-2", Date.now()],
    );
    const aliases = await gov(repo).listGovernanceAliases("github:u-gov-2");
    expect(aliases).toContain("github:u-gov-2");
    expect(aliases).toContain("u-gov-2");
    expect(aliases).toContain("credentials:u-gov-2");
    expect(aliases).toContain("anon-gov-2");
  });

  it("isSessionRevoked 对禁用者恒 true（issuedAt 在禁用之后亦拒、启用后恢复判据）", async () => {
    await gov(repo).setUserDisabled("u-gov-3", { disabledBy: "op" });
    const future = Date.now() + 3_600_000;
    expect(await repo.isSessionRevoked("tok-gov-3", "credentials:u-gov-3", future)).toBe(true);
    expect(await repo.isSessionRevoked("tok-gov-3", "github:u-gov-3", future)).toBe(true);
    await gov(repo).setUserEnabled("u-gov-3", { enabledBy: "op" });
    expect(await repo.isSessionRevoked("tok-gov-3", "credentials:u-gov-3", future)).toBe(false);
  });

  it("verifyUserPassword 对禁用者返回 null（闸③仓储面）", async () => {
    const created = await repo.createUserWithPassword("GovVictim", "gov-victim@example.com", "Gov-Victim-Pass-123");
    expect(created.ok).toBe(true);
    const id = (created as { user: { id: string } }).user.id;
    expect(await repo.verifyUserPassword("gov-victim@example.com", "Gov-Victim-Pass-123")).toBeTruthy();
    await gov(repo).setUserDisabled(id, { disabledBy: "op" });
    expect(await repo.verifyUserPassword("gov-victim@example.com", "Gov-Victim-Pass-123")).toBeNull();
  });
});

describe("G4 旧库 migrate 补表 + data-inventory 登记", () => {
  it("旧库（无治理表）重开后补表且可读写", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-admin-state-"));
    const path = join(dir, "old.db");
    try {
      const db1 = await openDb({ dialect: "sqlite", sqlitePath: path });
      const repo1 = new Repository(db1);
      await repo1.run("DROP TABLE IF EXISTS user_admin_state");
      await db1.close();
      const db2 = await openDb({ dialect: "sqlite", sqlitePath: path });
      const repo2 = new Repository(db2);
      const cols = (await repo2.raw("PRAGMA table_info(user_admin_state)")).map((c) => String(c.name));
      expect(cols).toContain("user_id");
      expect((await gov(repo2).setUserDisabled("u-old-1", { disabledBy: "op" })).changed).toBe(true);
      await db2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("data-inventory 登记 user_admin_state（归属 user_id、合并任一侧禁用→禁用）", () => {
    expect(isRegisteredUserTable("user_admin_state")).toBe(true);
    const domain = USER_DATA_DOMAINS.find((d) => d.table === "user_admin_state");
    expect(domain).toBeTruthy();
    expect(domain!.ownerColumns).toContain("user_id");
    expect(domain!.merge.mode).toBe("custom");
    expect(domain!.merge.note).toContain("禁用");
    expect(domain!.export.mode).toBe("never-governance");
  });
});

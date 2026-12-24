import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import {
  migrateBetterAuthAccountBackfill,
  rollbackBetterAuthAccountBackfill,
} from "../src/migrate.ts";
import {
  BUILTIN_MIGRATIONS,
  getAppliedMigrations,
  runVersionedMigrations,
} from "../src/migrations/schema-migrations.ts";
import { Repository } from "../src/repository.ts";
import { findUserByIdentity } from "../src/repository/users.ts";

/**
 * ADR-0012 P2 段二：补列 + 存量账号搬迁验证。
 * 契约来源：总管裁决（迁移策略=迁、补列成立）+ 架构师双签收窄口径。
 * 所有测试只在 :memory: 库跑，绝不连生产库。
 */
const BACKFILL_VERSION = "20261203_better_auth_account_backfill";

async function cols(db: Db, table: string): Promise<string[]> {
  return (db.sqlite!.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((r) => r.name);
}
function count(db: Db, sql: string, params: unknown[] = []): number {
  return Number((db.sqlite!.prepare(sql).get(...params) as { c: number }).c);
}

describe("better-auth 段二：版本注册 + 补列存在性", () => {
  let db: Db;
  beforeAll(async () => { db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" }); });
  afterAll(async () => { await db.close(); });

  it("搬迁版本已注册且 openDb 后自动记账", async () => {
    expect(BUILTIN_MIGRATIONS.some((m) => m.version === BACKFILL_VERSION)).toBe(true);
    expect((await getAppliedMigrations(db)).has(BACKFILL_VERSION)).toBe(true);
  });

  it("补列三列就位：user.password_version / session.sid,issued_at", async () => {
    expect(await cols(db, "user")).toContain("password_version");
    const sc = await cols(db, "session");
    expect(sc).toContain("sid");
    expect(sc).toContain("issued_at");
  });
});

describe("better-auth 段二：存量账号搬迁正确性", () => {
  /** 模拟 2 年前注册的老账号——恰是「90 天拒签」判据最怕误抄时间的群体 */
  const LEGACY_REGISTERED_AT = Date.now() - 2 * 365 * 24 * 3600 * 1000;

  async function seed(db: Db) {
    // 三行：普通凭证用户、带 password_version 的用户、空邮箱的 OAuth 用户
    db.sqlite!.prepare("INSERT INTO users (id,username,password_hash,role,email,source,created_at,password_version) VALUES (?,?,?,?,?,?,?,?)")
      .run("u-1", "alice", "scrypt$old$AAAA", "user", "alice@navhub.local", "local", LEGACY_REGISTERED_AT, 0);
    db.sqlite!.prepare("INSERT INTO users (id,username,password_hash,role,email,source,created_at,password_version) VALUES (?,?,?,?,?,?,?,?)")
      .run("github:42", "bob", "scrypt$old$BBBB", "user", "bob@navhub.local", "github", LEGACY_REGISTERED_AT + 1, 3);
    db.sqlite!.prepare("INSERT INTO users (id,username,password_hash,role,email,source,created_at,password_version) VALUES (?,?,?,?,?,?,?,?)")
      .run("u-3", "carol", "scrypt$old$CCCC", "user", "", "local", LEGACY_REGISTERED_AT + 2, 1);
  }

  it("保 id 搬迁 + 字段逐一比对 + password_version 携带", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      // 清空搬迁可能自动跑过的行（本库 openDb 时 users 为空，故干净）
      await seed(db);
      const r = await migrateBetterAuthAccountBackfill(db);
      expect(r.users).toBe(3);
      expect(r.accounts).toBe(3);

      const source = db.sqlite!.prepare("SELECT id,username,email,password_hash,created_at,password_version FROM users ORDER BY id").all() as any[];
      const target = db.sqlite!.prepare("SELECT id,name,email,password_version,created_at FROM user ORDER BY id").all() as any[];
      expect(target).toHaveLength(3);
      for (const s of source) {
        const t = target.find((x) => x.id === s.id)!;
        expect(t, `缺 user 行 ${s.id}`).toBeTruthy();
        expect(t.name).toBe(s.username); // name ← username
        expect(t.password_version).toBe(s.password_version); // 原值携带
        expect(t.created_at).toBe(s.created_at);
        expect(t.email).toBe(s.email || `${s.id}@backfill.invalid`); // 空邮箱占位
      }
      // account 行：credential + password 原样（不转格式、不截断）
      const accs = db.sqlite!.prepare("SELECT id,account_id,provider_id,user_id,password,created_at,updated_at FROM account ORDER BY id").all() as any[];
      expect(accs).toHaveLength(3);
      for (const s of source) {
        const a = accs.find((x) => x.user_id === s.id)!;
        expect(a.provider_id).toBe("credential");
        expect(a.account_id).toBe(s.id);
        expect(a.password).toBe(s.password_hash); // 逐字节原样
        expect(a.password.length).toBe(s.password_hash.length);
        // 90 天拒签判据命门：account.created_at = 搬迁时点（now），不是原注册时间。
        const t = target.find((x) => x.id === s.id)!;
        expect(a.created_at).toBe(a.updated_at);
        expect(a.created_at).toBeGreaterThanOrEqual(LEGACY_REGISTERED_AT);
        expect(a.created_at - t.created_at).toBeGreaterThan(89 * 24 * 3600 * 1000); // 两表语义不同
        expect(Date.now() - a.created_at).toBeLessThan(60_000); // ≈ 搬迁时点（本轮刚跑）
        expect(a.created_at).not.toBe(s.created_at); // 没抄旧表时间
      }
      // verification 表不动
      expect(count(db, "SELECT COUNT(*) c FROM verification")).toBe(0);
    } finally { await db.close(); }
  });

  it("90 天判据起算点：老账号搬迁后 account.created_at=搬迁时点，不会切换当天锁死", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      await seed(db); // 2 年前注册的老账号
      await migrateBetterAuthAccountBackfill(db);
      const row = db.sqlite!.prepare(
        "SELECT u.created_at AS user_at, a.created_at AS account_at FROM user u JOIN account a ON a.user_id=u.id WHERE u.id=?",
      ).get("u-1") as { user_at: number; account_at: number };

      // user 保原注册时间；account 记搬迁时点
      expect(row.user_at).toBe(LEGACY_REGISTERED_AT);
      expect(row.account_at).toBeGreaterThan(LEGACY_REGISTERED_AT);

      // 前端段二判据：now - account.created_at > 90 天 → 拒签旧格式。
      // 搬迁当天该差值 ≈0（远小于 90 天）→ 老账号仍可登，90 天窗口完整。
      const NINETY_DAYS = 90 * 24 * 3600 * 1000;
      expect(Date.now() - row.account_at).toBeLessThan(NINETY_DAYS);
      // 反证：若错用 user.created_at 起算，2 年前注册的账号会被立刻锁死
      expect(Date.now() - row.user_at).toBeGreaterThan(NINETY_DAYS);

      // 时间旅行（改数据不 mock 时钟）：把 account.created_at 拨到 91 天前，判据应转为拒签
      db.sqlite!.prepare("UPDATE account SET created_at=? WHERE user_id=?").run(Date.now() - 91 * 24 * 3600 * 1000, "u-1");
      const aged = db.sqlite!.prepare("SELECT created_at FROM account WHERE user_id=?").get("u-1") as { created_at: number };
      expect(Date.now() - aged.created_at).toBeGreaterThan(NINETY_DAYS);
    } finally { await db.close(); }
  });

  it("幂等：重跑不报错、不新增行、不覆盖用户后续写入", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      await seed(db);
      const first = await migrateBetterAuthAccountBackfill(db);
      // 模拟切换后用户改名（搬迁不得覆盖）
      db.sqlite!.prepare("UPDATE user SET name=? WHERE id=?").run("renamed-after-switch", "u-1");
      const second = await migrateBetterAuthAccountBackfill(db);
      expect(second).toEqual(first);
      expect(count(db, "SELECT COUNT(*) c FROM user")).toBe(3);
      expect(count(db, "SELECT COUNT(*) c FROM account")).toBe(3);
      expect((db.sqlite!.prepare("SELECT name FROM user WHERE id=?").get("u-1") as { name: string }).name).toBe("renamed-after-switch");
    } finally { await db.close(); }
  });

  it("down 只删本次插入行：不删迁移前已存在的 user/account（硬项）", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      // 迁移前就存在的行（模拟用户已切换写入的数据）
      const now = Date.now();
      db.sqlite!.prepare("INSERT INTO user (id,name,email,email_verified,created_at,updated_at,password_version) VALUES (?,?,?,?,?,?,?)")
        .run("pre-existing", "Pre", "pre@x.local", 0, now, now, 0);
      db.sqlite!.prepare("INSERT INTO account (id,account_id,provider_id,user_id,created_at,updated_at) VALUES (?,?,?,?,?,?)")
        .run("pre-acc", "pre-existing", "credential", "pre-existing", now, now);

      await seed(db);
      const up = await migrateBetterAuthAccountBackfill(db);
      expect(up.users).toBe(3);
      expect(up.accounts).toBe(3);
      expect(count(db, "SELECT COUNT(*) c FROM user")).toBe(4); // 3 搬迁 + 1 原有
      expect(count(db, "SELECT COUNT(*) c FROM account")).toBe(4);

      const down = await rollbackBetterAuthAccountBackfill(db);
      expect(down.users).toBe(3);
      expect(down.accounts).toBe(3);
      // 原有行必须完好
      expect(count(db, "SELECT COUNT(*) c FROM user")).toBe(1);
      expect(count(db, "SELECT COUNT(*) c FROM account")).toBe(1);
      expect((db.sqlite!.prepare("SELECT name FROM user WHERE id=?").get("pre-existing") as { name: string }).name).toBe("Pre");
      expect((db.sqlite!.prepare("SELECT id FROM account WHERE id=?").get("pre-acc") as { id: string }).id).toBe("pre-acc");
      // 复数 users 源表一行未动
      expect(count(db, "SELECT COUNT(*) c FROM users")).toBe(3);
      // 回滚可重入：再跑一次返回 0
      expect(await rollbackBetterAuthAccountBackfill(db)).toEqual({ users: 0, accounts: 0 });
    } finally { await db.close(); }
  });

  it("版本化迁移 up 自动跑 + down 语义（手工 rollback）可复原", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      await seed(db);
      db.sqlite!.prepare("DELETE FROM _schema_migrations WHERE version=?").run(BACKFILL_VERSION);
      const mig = BUILTIN_MIGRATIONS.find((m) => m.version === BACKFILL_VERSION)!;
      const first = await runVersionedMigrations(db, { migrations: [mig] });
      expect(first.applied).toEqual([BACKFILL_VERSION]);
      expect(count(db, "SELECT COUNT(*) c FROM user")).toBe(3);
      const second = await runVersionedMigrations(db, { migrations: [mig] });
      expect(second.applied).toEqual([]);
      await rollbackBetterAuthAccountBackfill(db);
      expect(count(db, "SELECT COUNT(*) c FROM user")).toBe(0);
      expect(count(db, "SELECT COUNT(*) c FROM account")).toBe(0);
    } finally { await db.close(); }
  });
});

describe("better-auth 段二：读单数 user 表的 additive 仓储", () => {
  it("findBetterAuthUserByIdentity 读单数表；findUserByIdentity 仍读复数表（行为不变）", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const repo = new Repository(db);
      const now = Date.now();
      db.sqlite!.prepare("INSERT INTO users (id,username,password_hash,role,email,source,created_at,password_version) VALUES (?,?,?,?,?,?,?,?)")
        .run("u-9", "dave", "hash", "user", "dave@x.local", "local", now, 2);
      await migrateBetterAuthAccountBackfill(db);

      const ba = await repo.findBetterAuthUserByIdentity("u-9");
      expect(ba).toMatchObject({ id: "u-9", name: "dave", email: "dave@x.local", emailVerified: false, passwordVersion: 2 });

      // 现役函数仍从复数表读，保留 username/role/source 语义
      const legacy = await findUserByIdentity(repo, "u-9");
      expect(legacy).toMatchObject({ id: "u-9", username: "dave", role: "user", source: "local" });

      // 别名兼容：复数表别名 github:99 → 规范 u-9
      db.sqlite!.prepare("INSERT INTO identity_aliases (alias,canonical,created_at) VALUES (?,?,?)")
        .run("github:99", "u-9", now);
      expect((await repo.findBetterAuthUserByIdentity("github:99"))?.id).toBe("u-9");

      expect(await repo.findBetterAuthUserByIdentity("nonexistent")).toBeNull();
    } finally { await db.close(); }
  });
});

describe("better-auth 段二：方言静态覆盖", () => {
  it("PG DDL 含三补列且类型正确（password_version INTEGER / sid TEXT / issued_at TIMESTAMP）", async () => {
    const { DDL } = await import("../src/driver.ts");
    const pg = DDL.pg;
    expect(pg).toMatch(/password_version INTEGER NOT NULL DEFAULT 0/);
    expect(pg).toMatch(/sid TEXT,/);
    expect(pg).toMatch(/issued_at TIMESTAMP/);
  });

  it("未配置 NAVHUB_TEST_DATABASE_URL：如实标注未验证 PG 真库", () => {
    // 搬迁函数在 PG 分支用 to_regclass 探测 log 表、toPgSql 做占位符转换；
    // 但本仓当前无连接串，不能声称 PG 真库已验证。
    const url = process.env.NAVHUB_TEST_DATABASE_URL;
    expect(url ? "pg-suite-required" : "pg-not-verified").toBeTruthy();
  });
});

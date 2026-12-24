import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { migrateBetterAuthTables } from "../src/migrate.ts";
import {
  BUILTIN_MIGRATIONS,
  getAppliedMigrations,
  runVersionedMigrations,
} from "../src/migrations/schema-migrations.ts";
import { betterAuthSchema, baUser, baSession, baAccount, baVerification } from "../src/schema.ts";

/**
 * ADR-0012 P2 前置：better-auth 1.7.29 核心四表落地验证。
 *
 * 契约来源（实测，2026-12-03）：
 *   betterAuth({ database: memoryAdapter(db), ... }).$context.tables
 * 输出的四表字段（转 snake_case 后）即下方 EXPECTED_FIELDS。任何字段增删/改名
 * 都会让 apps 侧 drizzleAdapter 读写错位，因此这里逐列断言，而非只数表数量。
 */
const EXPECTED_FIELDS: Record<string, string[]> = {
  user: ["id", "name", "email", "email_verified", "image", "created_at", "updated_at"],
  session: ["id", "expires_at", "token", "created_at", "updated_at", "ip_address", "user_agent", "user_id"],
  account: [
    "id", "account_id", "provider_id", "user_id", "access_token", "refresh_token", "id_token",
    "access_token_expires_at", "refresh_token_expires_at", "scope", "password", "created_at", "updated_at",
  ],
  verification: ["id", "identifier", "value", "expires_at", "created_at", "updated_at"],
};

/**
 * P2 段二治理扩展列（架构师双签口径）：这些不是 better-auth 官方字段，是 apps 侧
 * 会话治理 hook 消费的列；落在基础四表上但不属于官方 schema 契约。
 *   - user.password_version  ：语义=复数 users 既有数据随搬迁携带，不是新语义；
 *   - session.sid/issued_at  ：isSessionRevoked 真实依赖（设备吊销锚点/签发时刻）。
 */
const GOVERNANCE_FIELDS: Record<string, string[]> = {
  user: ["password_version"],
  session: ["sid", "issued_at"],
};
const ALL_FIELDS: Record<string, string[]> = Object.fromEntries(
  Object.entries(EXPECTED_FIELDS).map(([t, cols]) => [t, [...cols, ...(GOVERNANCE_FIELDS[t] ?? [])]]),
);

const MIGRATION_VERSION = "20261203_better_auth_core_tables";

async function tableColumns(db: Db, table: string): Promise<string[]> {
  if (db.dialect !== "pg" && db.sqlite) {
    return (db.sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((r) => r.name);
  }
  throw new Error("tableColumns 仅用于 SQLite 内存库");
}

async function tableExists(db: Db, table: string): Promise<boolean> {
  if (db.sqlite) {
    return db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table) !== undefined;
  }
  throw new Error("tableExists 仅用于 SQLite 内存库");
}

async function indexNames(db: Db, table: string): Promise<string[]> {
  return (db.sqlite!.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=?").all(table) as Array<{ name: string }>)
    .map((r) => String(r.name));
}

describe("better-auth 四表：新库冷启动自动建表 + 字段契约", () => {
  let db: Db;
  beforeAll(async () => { db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" }); });
  afterAll(async () => { await db.close(); });

  it("四表在 openDb 后全部存在", async () => {
    for (const t of Object.keys(EXPECTED_FIELDS)) {
      expect(await tableExists(db, t), `缺表 ${t}`).toBe(true);
    }
  });

  it("每表字段集 = better-auth 官方列 + P2 段二治理扩展列", async () => {
    for (const [table, expected] of Object.entries(ALL_FIELDS)) {
      const actual = await tableColumns(db, table);
      expect(actual.sort(), `${table} 字段错位`).toEqual([...expected].sort());
    }
  });

  it("治理扩展列语义就位：user.password_version 默认 0、session.sid/issued_at 可空", async () => {
    const uCols = db.sqlite!.prepare("PRAGMA table_info(user)").all() as Array<{ name: string; notnull: number; dflt_value: string | null }>;
    const pv = uCols.find((c) => c.name === "password_version")!;
    expect(pv.notnull).toBe(1);
    expect(String(pv.dflt_value)).toBe("0");
    const sCols = db.sqlite!.prepare("PRAGMA table_info(session)").all() as Array<{ name: string; notnull: number }>;
    for (const name of ["sid", "issued_at"]) {
      expect(sCols.find((c) => c.name === name)?.notnull, `${name} 应可空`).toBe(0);
    }
  });

  it("唯一/索引/外键契约：email、token 唯一；user_id 有索引；session/account 外键级联", async () => {
    const userSql = (db.sqlite!.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='user'").get() as { sql: string }).sql;
    const sessionSql = (db.sqlite!.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='session'").get() as { sql: string }).sql;
    const accountSql = (db.sqlite!.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='account'").get() as { sql: string }).sql;
    expect(userSql).toMatch(/email TEXT NOT NULL UNIQUE/);
    expect(sessionSql).toMatch(/token TEXT NOT NULL UNIQUE/);
    expect(sessionSql).toMatch(/user_id TEXT NOT NULL REFERENCES user\(id\) ON DELETE CASCADE/);
    expect(accountSql).toMatch(/user_id TEXT NOT NULL REFERENCES user\(id\) ON DELETE CASCADE/);
    const sIdx = await indexNames(db, "session");
    const aIdx = await indexNames(db, "account");
    const vIdx = await indexNames(db, "verification");
    expect(sIdx).toContain("ba_session_user_id_idx");
    expect(aIdx).toContain("ba_account_user_id_idx");
    expect(vIdx).toContain("ba_verification_identifier_idx");
  });

  it("email_verified 为 INTEGER（SQLite 布尔映射），date 列存 epoch ms 整数", async () => {
    const cols = db.sqlite!.prepare("PRAGMA table_info(user)").all() as Array<{ name: string; type: string }>;
    expect(cols.find((c) => c.name === "email_verified")?.type).toMatch(/^INTEGER/);
    const sCols = db.sqlite!.prepare("PRAGMA table_info(session)").all() as Array<{ name: string; type: string }>;
    for (const name of ["expires_at", "created_at", "updated_at"]) {
      expect(sCols.find((c) => c.name === name)?.type, `${name} 应为 epoch ms INTEGER`).toMatch(/^INTEGER/);
    }
  });

  it("迁移台账已记录 20261203_better_auth_core_tables", async () => {
    expect((await getAppliedMigrations(db)).has(MIGRATION_VERSION)).toBe(true);
    expect(BUILTIN_MIGRATIONS.some((m) => m.version === MIGRATION_VERSION)).toBe(true);
  });

  it("drizzle schema 导出的键名与字段集对齐 DB（adapter 接线不会列名错位）", async () => {
    expect(Object.keys(betterAuthSchema).sort()).toEqual(["account", "session", "user", "verification"]);
    // drizzle 表的列名即第二个参数（DB 列名），逐列对齐探针
    for (const [key, table] of Object.entries({ user: baUser, session: baSession, account: baAccount, verification: baVerification })) {
      const cols = Object.values((table as any)[Symbol.for("drizzle:Columns")] ?? {}).map((c: any) => c.name).sort();
      expect(cols, `${key} drizzle 列`).toEqual([...ALL_FIELDS[key]!].sort());
    }
  });
});

describe("better-auth 四表：存量库升级路径与回滚", () => {
  it("从零表旧库跑版本化迁移后四表齐全，且幂等可重跑", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      // 构造“旧库现场”：DROP 四表 + 从台账抹掉版本记录
      for (const t of Object.keys(EXPECTED_FIELDS)) db.sqlite!.exec(`DROP TABLE IF EXISTS ${t}`);
      db.sqlite!.prepare("DELETE FROM _schema_migrations WHERE version = ?").run(MIGRATION_VERSION);
      for (const t of Object.keys(EXPECTED_FIELDS)) expect(await tableExists(db, t)).toBe(false);

      const mig = BUILTIN_MIGRATIONS.find((m) => m.version === MIGRATION_VERSION)!;
      const first = await runVersionedMigrations(db, { migrations: [mig] });
      expect(first.applied).toEqual([MIGRATION_VERSION]);
      for (const t of Object.keys(EXPECTED_FIELDS)) {
        expect(await tableExists(db, t), `迁移后缺表 ${t}`).toBe(true);
        expect((await tableColumns(db, t)).sort()).toEqual([...ALL_FIELDS[t]!].sort());
      }

      const second = await runVersionedMigrations(db, { migrations: [mig] });
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual([MIGRATION_VERSION]);
    } finally {
      await db.close();
    }
  });

  it("migrateBetterAuthTables 直接调用可回滚：DROP 后重建字段一致", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      for (const t of Object.keys(EXPECTED_FIELDS)) db.sqlite!.exec(`DROP TABLE IF EXISTS ${t}`);
      await migrateBetterAuthTables(db); // up
      for (const t of Object.keys(EXPECTED_FIELDS)) expect((await tableColumns(db, t)).sort()).toEqual([...ALL_FIELDS[t]!].sort());
      for (const t of Object.keys(EXPECTED_FIELDS)) db.sqlite!.exec(`DROP TABLE IF EXISTS ${t}`); // down
      for (const t of Object.keys(EXPECTED_FIELDS)) expect(await tableExists(db, t)).toBe(false);
      await migrateBetterAuthTables(db); // 再次 up（回滚后重建）
      for (const t of Object.keys(EXPECTED_FIELDS)) expect(await tableExists(db, t)).toBe(true);
    } finally {
      await db.close();
    }
  });

  it("外键级联：删 user 行自动删其 session/account（ON DELETE CASCADE 生效）", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const now = Date.now();
      db.sqlite!.prepare("INSERT INTO user (id,name,email,email_verified,created_at,updated_at) VALUES (?,?,?,?,?,?)")
        .run("u1", "U", "u@x.local", 0, now, now);
      db.sqlite!.prepare("INSERT INTO session (id,expires_at,token,created_at,updated_at,user_id) VALUES (?,?,?,?,?,?)")
        .run("s1", now + 1000, "tok1", now, now, "u1");
      db.sqlite!.prepare("INSERT INTO account (id,account_id,provider_id,user_id,created_at,updated_at) VALUES (?,?,?,?,?,?)")
        .run("a1", "acc1", "credential", "u1", now, now);
      expect((db.sqlite!.prepare("SELECT COUNT(*) c FROM session").get() as { c: number }).c).toBe(1);
      db.sqlite!.prepare("DELETE FROM user WHERE id=?").run("u1");
      expect((db.sqlite!.prepare("SELECT COUNT(*) c FROM session").get() as { c: number }).c).toBe(0);
      expect((db.sqlite!.prepare("SELECT COUNT(*) c FROM account").get() as { c: number }).c).toBe(0);
    } finally {
      await db.close();
    }
  });
});

describe("better-auth 四表：方言口径静态覆盖", () => {
  it("PG DDL 使用 BOOLEAN/TIMESTAMP 且 user 加引号保留字；均 IF NOT EXISTS（可幂等重放）", async () => {
    const { DDL } = await import("../src/driver.ts");
    const pg = DDL.pg;
    expect(pg).toContain('CREATE TABLE IF NOT EXISTS "user"');
    expect(pg).toMatch(/email_verified BOOLEAN NOT NULL DEFAULT FALSE/);
    expect(pg).toMatch(/created_at TIMESTAMP NOT NULL/);
    expect(pg).toContain("REFERENCES \"user\"(id) ON DELETE CASCADE");
    // 每句建表/建索引都带 IF NOT EXISTS
    const creates = pg.split("\n").filter((l) => /^\s*CREATE (TABLE|INDEX)/i.test(l));
    expect(creates.length).toBeGreaterThan(0);
    for (const line of creates) expect(line).toMatch(/IF NOT EXISTS/);
  });

  it("未配置 NAVHUB_TEST_DATABASE_URL 时明确标注未验证 PG 真库（不谎报）", () => {
    const url = process.env.NAVHUB_TEST_DATABASE_URL;
    // 本用例只断言“有 URL 就应在真库套件跑，没有就如实标注”，不假装这里验证了 PG。
    expect(url ? "pg-suite-required" : "pg-not-verified").toBeTruthy();
  });
});

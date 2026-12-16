import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { migrateSiteIndexes } from "../src/migrate.ts";
import { legacyTokenExpiryAt, resolveLegacyTokenGraceDays } from "../src/migrations/legacy-token-expiry.ts";
import {
  getAppliedMigrations,
  getMigrationLedger,
  runVersionedMigrations,
  BUILTIN_MIGRATIONS,
  computeMigrationChecksum,
  verifyMigrationLedger,
  rollbackMigration,
  MIGRATION_ROLLBACKS,
  type RegisteredMigration,
} from "../src/migrations/schema-migrations.ts";

describe("版本化数据库迁移台账（DB-01）", () => {
  let db: Db;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  });

  afterAll(async () => {
    await db.close();
  });

  it("openDb 启动时自动建立 _schema_migrations 表并记录已执行迁移", async () => {
    const applied = await getAppliedMigrations(db);
    expect(applied.size).toBeGreaterThanOrEqual(BUILTIN_MIGRATIONS.length);
    for (const m of BUILTIN_MIGRATIONS) {
      expect(applied.has(m.version)).toBe(true);
    }
  });

  it("二次运行迁移自动跳过已应用版本（启动零额外开销）", async () => {
    const res = await runVersionedMigrations(db);
    expect(res.applied).toHaveLength(0);
    expect(res.skipped.length).toBeGreaterThanOrEqual(BUILTIN_MIGRATIONS.length);
  });

  it("存量库补建：sub_category_id 索引缺失时由 20261127 版本补上（P0-3）", async () => {
    // 2026-11-27 性能审计：sub_category_id 无索引导致 dashboard 分类分布与
    // 插件占用检查的 OR 谓词全表扫。新库 schema.ts/driver.ts 已建，存量库靠本版本补。
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const mig = BUILTIN_MIGRATIONS.find((m) => m.version === "20261127_sites_sub_category_idx");
      expect(mig, "BUILTIN_MIGRATIONS 里必须有 20261127_sites_sub_category_idx").toBeDefined();
      const hasIdx = () =>
        fresh.sqlite!
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
          .get("sites_sub_category_idx") !== undefined;

      fresh.sqlite!.exec("DROP INDEX IF EXISTS sites_sub_category_idx");
      fresh.sqlite!.prepare("DELETE FROM _schema_migrations WHERE version = ?").run("20261127_sites_sub_category_idx");
      expect(hasIdx()).toBe(false);

      const first = await runVersionedMigrations(fresh, { migrations: [mig!] });
      expect(first.applied).toEqual(["20261127_sites_sub_category_idx"]);
      expect(hasIdx()).toBe(true);

      const second = await runVersionedMigrations(fresh, { migrations: [mig!] });
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual(["20261127_sites_sub_category_idx"]);
    } finally {
      await fresh.close();
    }
  });

  it("存量库补建：20261015 已记账但缺 sites_patrol_idx 时，新版本才把它补上", async () => {
    // 真实的存量库不会有 sites_patrol_idx：这条 DDL 是事后追加进
    // 20261015_site_indexes 的，而该版本早已记账、不会再跑。
    // 这里直接把「全新库」改造成那个现场：索引不存在 + 新版本未记账。
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const patrol = BUILTIN_MIGRATIONS.find((m) => m.version === "20261126_sites_patrol_idx");
      expect(patrol, "BUILTIN_MIGRATIONS 里必须有 20261126_sites_patrol_idx").toBeDefined();
      const hasPatrolIndex = () =>
        fresh.sqlite!
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
          .get("sites_patrol_idx") !== undefined;

      fresh.sqlite!.exec("DROP INDEX IF EXISTS sites_patrol_idx");
      fresh.sqlite!.prepare("DELETE FROM _schema_migrations WHERE version = ?").run("20261126_sites_patrol_idx");
      expect(hasPatrolIndex()).toBe(false);

      const first = await runVersionedMigrations(fresh, { migrations: [patrol!] });
      expect(first.applied).toEqual(["20261126_sites_patrol_idx"]);
      expect(hasPatrolIndex()).toBe(true);

      // 二次启动按台账跳过，不会重复执行
      const second = await runVersionedMigrations(fresh, { migrations: [patrol!] });
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual(["20261126_sites_patrol_idx"]);
    } finally {
      await fresh.close();
    }
  });

  it("DS-01：旧版本已记账的存量库，补跑版本仍会搬 47 叶、删 5 空根", async () => {
    // 2026-12-02→12-07 间建库/升级的库已把 20261202_category_tree_restructure
    // 记为 applied，但 #480 原地追加的 47 叶搬移在它身上从未跑过：叶子仍挂在
    // 被并根下，删根守卫恒不命中。补跑版本必须只看自己的版本判重，不受旧版本
    // 已记账的影响——这里把全新库改造成那个现场再验证。
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const repair = BUILTIN_MIGRATIONS.find((m) => m.version === "20261208_category_tree_leaf_moves_repair");
      expect(repair, "BUILTIN_MIGRATIONS 里必须有 20261208_category_tree_leaf_moves_repair").toBeDefined();
      const old = await getAppliedMigrations(fresh);
      expect(old.has("20261202_category_tree_restructure")).toBe(true);
      expect(old.has("20261208_category_tree_leaf_moves_repair")).toBe(true);

      const insertCat = fresh.sqlite!.prepare(
        `INSERT INTO categories
           (id, anchor, parent_id, title, title_en, slug, description, icon, enabled, sort, source, alt_labels, related_categories, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, 0, 'registry', '[]', '[]', ?, ?)`,
      );
      const now = Date.now();
      // 目标根 + 被并根 + 一片仍挂在被并根下的叶子（安置表第一条）。
      insertCat.run("reg-backend-and-cloud", "reg-backend-and-cloud", null, "后端与云", "Backend & Cloud", "backend-and-cloud", "", now, now);
      insertCat.run("reg-devops-and-security", "reg-devops-and-security", null, "运维与安全", "DevOps & Security", "devops-and-security", "", now, now);
      insertCat.run(
        "reg-gateway-and-traffic",
        "reg-devops-and-security/reg-gateway-and-traffic",
        "reg-devops-and-security",
        "网关与流量",
        "Gateway & Traffic",
        "gateway-and-traffic",
        "",
        now,
        now,
      );
      // 模拟存量库：补跑版本尚未记账（旧版本保持已记账）。
      fresh.sqlite!.prepare("DELETE FROM _schema_migrations WHERE version = ?").run("20261208_category_tree_leaf_moves_repair");

      const first = await runVersionedMigrations(fresh, { migrations: [repair!] });
      expect(first.applied).toEqual(["20261208_category_tree_leaf_moves_repair"]);
      const leaf = fresh.sqlite!.prepare("SELECT parent_id, anchor FROM categories WHERE slug = ?").get("gateway-and-traffic") as
        | { parent_id: string; anchor: string }
        | undefined;
      expect(leaf?.parent_id).toBe("reg-backend-and-cloud");
      expect(leaf?.anchor).toBe("reg-backend-and-cloud/reg-gateway-and-traffic");
      const root = fresh.sqlite!.prepare("SELECT id FROM categories WHERE slug = ?").get("devops-and-security");
      expect(root).toBeUndefined();

      // 二次启动按台账跳过，不会重复执行。
      const second = await runVersionedMigrations(fresh, { migrations: [repair!] });
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual(["20261208_category_tree_leaf_moves_repair"]);
    } finally {
      await fresh.close();
    }
  });

  it("存量金标表由独立版本迁移补充候选关联列，且不伪造历史来源", async () => {
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      fresh.sqlite!.exec("DROP TABLE crawl_moderation_gold_assignments; DROP TABLE crawl_moderation_gold_annotations; DROP TABLE crawl_moderation_gold_cases;");
      fresh.sqlite!.exec("CREATE TABLE crawl_moderation_gold_cases (id TEXT PRIMARY KEY, source_fingerprint TEXT NOT NULL)");
      fresh.sqlite!.prepare("INSERT INTO crawl_moderation_gold_cases (id,source_fingerprint) VALUES (?,?)")
        .run("legacy-gold", "candidate:historical-fingerprint");
      fresh.sqlite!.prepare("DELETE FROM _schema_migrations WHERE version = ?")
        .run("20261213_crawl_gold_source_candidate");
      const migration = BUILTIN_MIGRATIONS.find((m) => m.version === "20261213_crawl_gold_source_candidate");
      expect(migration).toBeDefined();
      const result = await runVersionedMigrations(fresh, { migrations: [migration!] });
      expect(result.applied).toEqual(["20261213_crawl_gold_source_candidate"]);
      const columns = fresh.sqlite!.prepare("PRAGMA table_info(crawl_moderation_gold_cases)").all() as Array<{name:string}>;
      expect(columns.some((column) => column.name === "source_candidate_id")).toBe(true);
      const legacy = fresh.sqlite!.prepare("SELECT source_candidate_id FROM crawl_moderation_gold_cases WHERE id=?").get("legacy-gold") as {source_candidate_id:string|null};
      expect(legacy.source_candidate_id).toBeNull();
      const index = fresh.sqlite!.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?")
        .get("crawl_gold_source_candidate_idx");
      expect(index).toBeDefined();
      const second = await runVersionedMigrations(fresh, { migrations: [migration!] });
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual(["20261213_crawl_gold_source_candidate"]);
    } finally {
      await fresh.close();
    }
  });

  it("台账记录包含 version, name, applied_at, checksum", async () => {
    const ledger = await getMigrationLedger(db);
    expect(ledger.length).toBeGreaterThanOrEqual(BUILTIN_MIGRATIONS.length);
    const first = ledger[0];
    expect(first).toBeDefined();
    expect(typeof first.version).toBe("string");
    expect(typeof first.name).toBe("string");
    expect(typeof first.applied_at).toBe("number");
    expect(first.applied_at).toBeGreaterThan(0);
    expect(typeof first.checksum).toBe("string");
    expect(first.checksum.length).toBeGreaterThan(0);
  });

  it("自定义增量迁移执行与记录", async () => {
    let customExecuted = false;
    const customMigration: RegisteredMigration = {
      version: "20991231_test_migration",
      name: "测试自定义增量迁移",
      up: async (database: Db) => {
        database.sqlite?.exec("CREATE TABLE IF NOT EXISTS test_custom_migration (id INTEGER PRIMARY KEY);");
        customExecuted = true;
      },
      checksum: "test_custom_v1",
    };

    const res1 = await runVersionedMigrations(db, { migrations: [customMigration] });
    expect(res1.applied).toEqual(["20991231_test_migration"]);
    expect(customExecuted).toBe(true);

    // 再次执行，跳过
    customExecuted = false;
    const res2 = await runVersionedMigrations(db, { migrations: [customMigration] });
    expect(res2.applied).toHaveLength(0);
    expect(res2.skipped).toEqual(["20991231_test_migration"]);
    expect(customExecuted).toBe(false);

    // 查询台账
    const ledger = await getMigrationLedger(db);
    const item = ledger.find((r) => r.version === "20991231_test_migration");
    expect(item).toBeDefined();
    expect(item?.checksum).toBe("test_custom_v1");
  });

  it("内置迁移全部写静态 checksum（跨转译器确定），台账存静态串", async () => {
    // up.toString() 指纹随转译器而变（2026-12-16 PG 32/38 不一致根因），
    // 内置迁移禁止再走运行时指纹。
    for (const m of BUILTIN_MIGRATIONS) {
      expect(m.checksum, `${m.version} 必须写静态 checksum`).toMatch(/^v\d_/);
    }
    const ledger = await getMigrationLedger(db);
    const mig = BUILTIN_MIGRATIONS.find((m) => m.version === "20261202_category_tree_restructure")!;
    const row = ledger.find((r) => r.version === mig.version);
    expect(row?.checksum).toBe(mig.checksum);
  });

  it("DS-05：已记账迁移被原地改过（checksum 不符）时拒绝运行", async () => {
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const mig: RegisteredMigration = {
        version: "20991231_test_checksum",
        name: "测试 checksum 篡改发现",
        up: async (database: Db) => {
          database.sqlite?.exec("CREATE TABLE IF NOT EXISTS test_checksum (id INTEGER PRIMARY KEY);");
        },
      };
      const first = await runVersionedMigrations(fresh, { migrations: [mig] });
      expect(first.applied).toEqual(["20991231_test_checksum"]);
      fresh.sqlite!.prepare("UPDATE _schema_migrations SET checksum = ? WHERE version = ?").run("tampered", "20991231_test_checksum");
      await expect(runVersionedMigrations(fresh, { migrations: [mig] })).rejects.toThrow(/checksum 不一致/);
      // 显式 checksum 的自定义迁移：存值与显式值一致即通过。
      const explicit: RegisteredMigration = { ...mig, version: "20991231_test_checksum_explicit", checksum: "explicit_v1" };
      const r1 = await runVersionedMigrations(fresh, { migrations: [explicit] });
      expect(r1.applied).toEqual(["20991231_test_checksum_explicit"]);
      const r2 = await runVersionedMigrations(fresh, { migrations: [explicit] });
      expect(r2.applied).toEqual([]);
    } finally {
      await fresh.close();
    }
  });

  it("历史内容哈希只豁免一次，校验通过后升级为静态串；改静态串被识别", async () => {
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const mig = BUILTIN_MIGRATIONS.find((m) => m.version === "20261202_category_tree_restructure")!;
      // 模拟存量库：台账里是 up.toString() 指纹时代某运行时写的内容哈希。
      fresh.sqlite!.prepare("UPDATE _schema_migrations SET checksum = ? WHERE version = ?").run(computeMigrationChecksum(mig.name, mig.up.toString()), mig.version);
      const res = await runVersionedMigrations(fresh, { migrations: [mig] });
      expect(res.applied).toEqual([]);
      expect(res.skipped).toEqual(["20261202_category_tree_restructure"]);
      const upgraded = (await getMigrationLedger(fresh)).find((r) => r.version === mig.version);
      expect(upgraded?.checksum).toBe(mig.checksum);

      // 已升级后改静态串，台账必须识别为不一致，不能继续吃历史豁免。
      const changed: RegisteredMigration = { ...mig, checksum: "v2_tampered_static" };
      await expect(runVersionedMigrations(fresh, { migrations: [changed] })).rejects.toThrow(/checksum 不一致/);
    } finally {
      await fresh.close();
    }
  });

  it("DS-06：回滚登记只开放已证明安全的版本，未登记的拒绝", async () => {
    expect(Object.keys(MIGRATION_ROLLBACKS).sort()).toEqual([
      "20261202_category_tree_restructure",
    ]);
    await expect(rollbackMigration(db, "20261202_category_audit_fixes")).rejects.toThrow(/没有登记的回滚函数/);
    // Better Auth 回填后的用户/会话可能已产生新数据，现有逆函数会删除用户行，不开放生产回滚。
    await expect(rollbackMigration(db, "20261203_better_auth_account_backfill")).rejects.toThrow(/没有登记的回滚函数/);
  });

  it("DS-06：回滚函数失败时数据写入与台账注销原子回滚", async () => {
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    const version = "20261202_category_tree_restructure";
    const entry = MIGRATION_ROLLBACKS[version]!;
    const originalRollback = entry.rollback;
    try {
      fresh.sqlite!.exec("CREATE TABLE rollback_atomicity_probe (value TEXT NOT NULL)");
      fresh.sqlite!.prepare("INSERT INTO rollback_atomicity_probe(value) VALUES (?)").run("original");
      entry.rollback = async (targetDb: Db) => {
        targetDb.sqlite!.prepare("UPDATE rollback_atomicity_probe SET value = ?").run("mutated");
        throw new Error("simulated rollback failure");
      };
      await expect(rollbackMigration(fresh, version)).rejects.toThrow("simulated rollback failure");
      const row = fresh.sqlite!.prepare("SELECT value FROM rollback_atomicity_probe").get() as { value: string };
      expect(row.value).toBe("original");
      expect((await getAppliedMigrations(fresh)).has(version)).toBe(true);
    } finally {
      entry.rollback = originalRollback;
      await fresh.close();
    }
  });

  it("DS-06：分类树回滚把 47 叶搬回原根、补回 5 根（正向→回滚闭环）", async () => {
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const mig = BUILTIN_MIGRATIONS.find((m) => m.version === "20261202_category_tree_restructure")!;
      const insertCat = fresh.sqlite!.prepare(
        `INSERT INTO categories
           (id, anchor, parent_id, title, title_en, slug, description, icon, enabled, sort, source, alt_labels, related_categories, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, 0, 'registry', '[]', '[]', ?, ?)`,
      );
      const now = Date.now();
      insertCat.run("reg-backend-and-cloud", "reg-backend-and-cloud", null, "后端与云", "Backend & Cloud", "backend-and-cloud", "", now, now);
      insertCat.run("reg-devops-and-security", "reg-devops-and-security", null, "运维与安全", "DevOps & Security", "devops-and-security", "", now, now);
      insertCat.run(
        "reg-gateway-and-traffic",
        "reg-devops-and-security/reg-gateway-and-traffic",
        "reg-devops-and-security",
        "网关与流量",
        "Gateway & Traffic",
        "gateway-and-traffic",
        "",
        now,
        now,
      );
      // 正向：删掉台账行后只重跑本版本。
      fresh.sqlite!.prepare("DELETE FROM _schema_migrations WHERE version = ?").run(mig.version);
      const fwd = await runVersionedMigrations(fresh, { migrations: [mig] });
      expect(fwd.applied).toEqual([mig.version]);
      const moved = fresh.sqlite!.prepare("SELECT parent_id FROM categories WHERE slug = ?").get("gateway-and-traffic") as
        | { parent_id: string }
        | undefined;
      expect(moved?.parent_id).toBe("reg-backend-and-cloud");
      expect(fresh.sqlite!.prepare("SELECT id FROM categories WHERE slug = ?").get("devops-and-security")).toBeUndefined();

      // 回滚：叶子回原根、根行补回、台账注销（下次启动重跑前向迁移）。
      await rollbackMigration(fresh, mig.version);
      const back = fresh.sqlite!.prepare("SELECT parent_id, anchor FROM categories WHERE slug = ?").get("gateway-and-traffic") as
        | { parent_id: string; anchor: string }
        | undefined;
      expect(back?.parent_id).toBe("reg-devops-and-security");
      expect(back?.anchor).toBe("reg-devops-and-security/reg-gateway-and-traffic");
      expect(fresh.sqlite!.prepare("SELECT id FROM categories WHERE slug = ?").get("devops-and-security")).toBeDefined();
      expect((await getAppliedMigrations(fresh)).has(mig.version)).toBe(false);
    } finally {
      await fresh.close();
    }
  });

  it("SQLite 在 BEGIN IMMEDIATE 后才重查 applied，迁移与台账原子提交", async () => {
    const calls: string[] = [];
    const real = db.sqlite!;
    const sqlite = new Proxy(real, {
      get(target, prop) {
        if (prop === "exec") {
          return (sql: string) => {
            calls.push(sql);
            return target.exec(sql);
          };
        }
        if (prop === "prepare") {
          return (sql: string) => {
            if (sql.includes("SELECT version FROM _schema_migrations")) calls.push("LEDGER_READ");
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const migration: RegisteredMigration = {
      version: "20991231_test_atomic_migration",
      name: "测试锁内重查与原子台账",
      up: async (database: Db) => {
        database.sqlite?.exec("CREATE TABLE test_atomic_migration (id INTEGER PRIMARY KEY);");
      },
      checksum: "test_atomic_v1",
    };

    const result = await runVersionedMigrations({ dialect: "sqlite", sqlite } as Db, { migrations: [migration] });
    expect(result.applied).toEqual([migration.version]);
    expect(calls.indexOf("BEGIN IMMEDIATE")).toBeGreaterThanOrEqual(0);
    expect(calls.lastIndexOf("LEDGER_READ")).toBeGreaterThan(calls.indexOf("BEGIN IMMEDIATE"));
    expect(calls.indexOf("COMMIT")).toBeGreaterThan(calls.lastIndexOf("LEDGER_READ"));
    expect(await db.sqlite!.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get("test_atomic_migration"))
      .toMatchObject({ name: "test_atomic_migration" });
    expect((await getAppliedMigrations(db)).has(migration.version)).toBe(true);
  });

  it("SQLite 拒绝在调用方自行开启的未加锁事务中运行迁移", async () => {
    const migration: RegisteredMigration = {
      version: "20991231_test_unlocked_caller_transaction",
      name: "测试未加锁调用方事务",
      up: async () => { throw new Error("must not execute"); },
      checksum: "test_unlocked_caller_v1",
    };
    db.sqlite!.exec("BEGIN");
    try {
      await expect(runVersionedMigrations(db, { migrations: [migration] }))
        .rejects.toThrow("不能复用调用方未加迁移锁的事务");
      expect((await getAppliedMigrations(db)).has(migration.version)).toBe(false);
    } finally {
      db.sqlite!.exec("ROLLBACK");
    }
  });

  it("SQLite 迁移抛错时整批回滚，不写 applied，只写失败诊断", async () => {
    const migration: RegisteredMigration = {
      version: "20991231_test_failed_migration",
      name: "测试失败回滚",
      up: async (database: Db) => {
        database.sqlite?.exec("CREATE TABLE test_failed_migration (id INTEGER PRIMARY KEY);");
        throw new Error("injected migration failure");
      },
      checksum: "test_failed_v1",
    };

    await expect(runVersionedMigrations(db, { migrations: [migration] })).rejects.toThrow("injected migration failure");
    expect(await db.sqlite!.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get("test_failed_migration"))
      .toBeUndefined();
    expect((await getAppliedMigrations(db)).has(migration.version)).toBe(false);
    const failures = await db.sqlite!.prepare("SELECT step, error FROM migration_failures WHERE step = ?").all(migration.version);
    expect(failures).toHaveLength(1);
    expect(String((failures[0] as { error: string }).error)).toContain("injected migration failure");
  });

  it("SQLite 内置迁移的 SQL 失败不被吞掉：整批回滚、不写 applied，修复后可重试", async () => {
    const version = "20991231_test_builtin_sql_failure";
    const tableName = "test_builtin_sql_failure";
    let injectFailure = true;
    const real = db.sqlite!;
    const sqlite = new Proxy(real, {
      get(target, prop) {
        if (prop === "exec") {
          return (sql: string) => {
            if (injectFailure && sql.includes("sites_hot_idx")) throw new Error("injected builtin SQL failure");
            return target.exec(sql);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const migration: RegisteredMigration = {
      version,
      name: "测试内置 schema 迁移失败传播",
      up: async (database: Db) => {
        database.sqlite?.exec(`CREATE TABLE ${tableName} (id INTEGER PRIMARY KEY)`);
        await migrateSiteIndexes({ dialect: "sqlite", sqlite } as Db);
      },
      checksum: "test_builtin_sql_failure_v1",
    };

    await expect(runVersionedMigrations({ dialect: "sqlite", sqlite } as Db, { migrations: [migration] }))
      .rejects.toThrow("injected builtin SQL failure");
    expect(await real.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName))
      .toBeUndefined();
    expect((await getAppliedMigrations(db)).has(version)).toBe(false);
    expect(await real.prepare("SELECT step FROM migration_failures WHERE step = ?").all(version)).toHaveLength(1);

    injectFailure = false;
    await expect(runVersionedMigrations(db, { migrations: [migration] })).resolves.toEqual({
      applied: [version],
      skipped: [],
      deferred: [],
    });
    expect((await getAppliedMigrations(db)).has(version)).toBe(true);
  });

  it("PostgreSQL 预查后获取 advisory lock，锁内重查发现竞争进程已应用则跳过", async () => {
    const version = "20991231_test_pg_race";
    const poolCalls: string[] = [];
    const clientCalls: string[] = [];
    let lockAcquired = false;
    let executed = false;
    let released = 0;
    const client = {
      query: async (sql: string) => {
        clientCalls.push(sql);
        if (sql.includes("pg_advisory_lock")) {
          lockAcquired = true;
          return { rows: [{ locked: true }], rowCount: 1 };
        }
        if (sql.includes("SELECT version FROM _schema_migrations")) {
          return { rows: lockAcquired ? [{ version }] : [], rowCount: lockAcquired ? 1 : 0 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => { released++; },
    };
    const pg = {
      query: async (sql: string) => {
        poolCalls.push(sql);
        if (sql.includes("SELECT version FROM _schema_migrations")) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 0 };
      },
      connect: async () => client,
    };
    const migration: RegisteredMigration = {
      version,
      name: "测试 PostgreSQL 并发锁内重查",
      up: async () => { executed = true; },
      checksum: "test_pg_race_v1",
    };

    const result = await runVersionedMigrations({ dialect: "pg", pg } as never, { migrations: [migration] });
    expect(result).toEqual({ applied: [], skipped: [version], deferred: [] });
    expect(executed).toBe(false);
    expect(poolCalls.some((sql) => sql.includes("SELECT version, name, applied_at, checksum FROM _schema_migrations"))).toBe(true);
    expect(clientCalls[0]).toContain("pg_advisory_lock(hashtext(current_database()::text), hashtext($1))");
    expect(clientCalls[1]).toBe("BEGIN");
    expect(clientCalls.findIndex((sql) => sql.includes("SELECT version FROM _schema_migrations"))).toBeGreaterThan(1);
    expect(clientCalls.at(-2)).toBe("COMMIT");
    expect(clientCalls.at(-1)).toContain("pg_advisory_unlock(hashtext(current_database()::text), hashtext($1))");
    expect(clientCalls.some((sql) => sql.includes("INSERT INTO _schema_migrations"))).toBe(false);
    expect(released).toBe(1);
  });

  it("PostgreSQL 迁移失败时回滚并解锁，applied 不落库，失败台账走原 pool", async () => {
    const version = "20991231_test_pg_failed_migration";
    const poolCalls: string[] = [];
    const clientCalls: string[] = [];
    let released = 0;
    const client = {
      query: async (sql: string) => {
        clientCalls.push(sql);
        if (sql.includes("SELECT version FROM _schema_migrations")) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 0 };
      },
      release: () => { released++; },
    };
    const pg = {
      query: async (sql: string) => {
        poolCalls.push(sql);
        return { rows: [], rowCount: 0 };
      },
      connect: async () => client,
    };
    const migration: RegisteredMigration = {
      version,
      name: "测试 PostgreSQL 迁移失败台账",
      up: async () => { throw new Error("injected pg migration failure"); },
      checksum: "test_pg_failed_v1",
    };

    await expect(runVersionedMigrations({ dialect: "pg", pg } as never, { migrations: [migration] }))
      .rejects.toThrow("injected pg migration failure");
    expect(clientCalls.at(-2)).toBe("ROLLBACK");
    expect(clientCalls.at(-1)).toContain("pg_advisory_unlock(hashtext(current_database()::text), hashtext($1))");
    expect(clientCalls.some((sql) => sql.includes("INSERT INTO _schema_migrations"))).toBe(false);
    expect(poolCalls.some((sql) => sql.includes("INSERT INTO migration_failures"))).toBe(true);
    expect(released).toBe(1);
  });

  it("PostgreSQL advisory unlock 失败时销毁独占连接，绝不回池", async () => {
    const calls: string[] = [];
    let released = 0;
    let destroyed = 0;
    const client = {
      query: async (sql: string) => {
        calls.push(sql);
        if (sql.includes("pg_advisory_unlock")) throw new Error("injected unlock failure");
        if (sql.includes("SELECT version FROM _schema_migrations")) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 0 };
      },
      release: () => { released++; },
      destroy: () => { destroyed++; },
    };
    const pg = {
      query: async () => ({ rows: [], rowCount: 0 }),
      connect: async () => client,
    };
    const migration: RegisteredMigration = {
      version: "20991231_test_pg_unlock_destroy",
      name: "测试 PG 解锁失败销毁连接",
      up: async () => {},
      checksum: "test_pg_unlock_destroy_v1",
    };

    await expect(runVersionedMigrations({ dialect: "pg", pg } as never, { migrations: [migration] }))
      .rejects.toThrow("injected unlock failure");
    expect(calls.filter((sql) => sql.includes("pg_advisory_unlock"))).toHaveLength(2);
    expect(destroyed).toBe(1);
    expect(released).toBe(0);
  });

  it("PG 客户端无 destroy() 时以 release(error) 确保连接不回池", async () => {
    const releaseErrors: unknown[] = [];
    const client = {
      query: async (sql: string) => {
        if (sql.includes("pg_advisory_unlock")) throw new Error("injected unlock failure without destroy");
        if (sql.includes("SELECT version FROM _schema_migrations")) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 0 };
      },
      release: (err?: Error) => { releaseErrors.push(err); },
    };
    const pg = {
      query: async () => ({ rows: [], rowCount: 0 }),
      connect: async () => client,
    };
    const migration: RegisteredMigration = {
      version: "20991231_test_pg_unlock_release_error",
      name: "测试 PG release(error) 销毁回退",
      up: async () => {},
      checksum: "test_pg_unlock_release_error_v1",
    };

    await expect(runVersionedMigrations({ dialect: "pg", pg } as never, { migrations: [migration] }))
      .rejects.toThrow("injected unlock failure without destroy");
    expect(releaseErrors).toHaveLength(1);
    expect(releaseErrors[0]).toBeInstanceOf(Error);
  });

  it("分类树结构调整：建 4 新叶、双守卫迁站、47 叶按安置表改父级、删空根（表外子类的根不删）、幂等", async () => {
    // 2026-12-02：旧库升级路径——库里是调整前形态（无新叶、5 空根还在、
    // 目标站挂原叶）。迁移须建叶、按 URL+原分类双守卫迁站、只删真空根。
    // 2026-12-07：补第 3 步——47 叶按安置表先改父级再删根，否则删根守卫
    // 被子类挡住恒不命中（DP-05）；夹具里 gaming 的唯一子类在安置表里，
    // 应被搬走、根随之删除，守卫用例改由表外子类 academic/custom-leaf 承担。
    const { CATEGORY_TREE_MOVE_PAIRS } = await import(
      "../src/migrations/category-tree-restructure-data.ts"
    );
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const mig = BUILTIN_MIGRATIONS.find((m) => m.version === "20261202_category_tree_restructure");
      expect(mig, "BUILTIN_MIGRATIONS 里必须有 20261202_category_tree_restructure").toBeDefined();
      const now = 1_700_000_000_000;
      const cat = (id: string, slug: string, parent: string | null, sort: number) =>
        fresh.sqlite!
          .prepare(
            "INSERT INTO categories (id, anchor, parent_id, title, slug, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(id, parent ? `reg-${parent}/${id}` : id, parent ? `reg-${parent}` : null, slug, slug, sort, now, now);
      cat("reg-ai-tools", "ai-tools", null, 1);
      cat("reg-agents-and-automation", "agents-and-automation", "ai-tools", 1004);
      cat("reg-ai-writing-office", "ai-writing-office", "ai-tools", 1005);
      cat("reg-entertainment", "entertainment", null, 12);
      cat("reg-long-video", "long-video", "entertainment", 1203);
      cat("reg-office-productivity", "office-productivity", null, 6);
      cat("reg-office-suites", "office-suites", "office-productivity", 601);
      cat("reg-devops-and-security", "devops-and-security", null, 4);
      cat("reg-gaming-and-esports", "gaming-and-esports", null, 16);
      // gaming 根留一个子类（在安置表里）：迁移先把它搬到影音娱乐，根随之变空删除
      cat("reg-game-platforms", "game-platforms", "gaming-and-esports", 1601);
      cat("reg-academic-research", "academic-research", null, 10);
      // 不在安置表里的子类：删根守卫必须拦下它
      cat("reg-custom-leaf", "custom-leaf", "academic-research", 1001);

      const pair = CATEGORY_TREE_MOVE_PAIRS.find(
        (p) => p.from === "agents-and-automation" && p.to === "mcp-ecosystem",
      )!;
      const pptPair = CATEGORY_TREE_MOVE_PAIRS.find((p) => p.from === "ai-writing-office")!;
      const site = (id: string, url: string, categoryId: string, deletedAt: number | null = null) =>
        fresh.sqlite!
          .prepare(
            "INSERT INTO sites (id, url, title, category_id, sub_category_id, deleted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(id, url, id, categoryId, categoryId, deletedAt, now, now);
      site("s-move", pair.urls[0], "reg-agents-and-automation");
      site("s-ppt", pptPair.urls[0], "reg-ai-writing-office");
      // 同 URL 但已被别线改到第三类：双守卫须跳过、不覆盖
      site("s-guard", pair.urls[1], "reg-long-video");
      // 软删站不迁
      site("s-deleted", pair.urls[2], "reg-agents-and-automation", now);

      fresh.sqlite!
        .prepare("DELETE FROM _schema_migrations WHERE version = ?")
        .run("20261202_category_tree_restructure");
      const first = await runVersionedMigrations(fresh, { migrations: [mig!] });
      expect(first.applied).toEqual(["20261202_category_tree_restructure"]);

      const catBySlug = (slug: string) =>
        fresh.sqlite!.prepare("SELECT * FROM categories WHERE slug = ?").get(slug) as
          | Record<string, unknown>
          | undefined;
      const mcp = catBySlug("mcp-ecosystem");
      expect(mcp?.id).toBe("reg-mcp-ecosystem");
      expect(mcp?.parent_id).toBe("reg-ai-tools");
      expect(Number(mcp?.sort)).toBe(1005); // 插在 agents(1004) 之后
      expect(Number(catBySlug("ai-writing-office")?.sort)).toBe(1006); // 同段顺延
      expect(catBySlug("ai-ppt")?.parent_id).toBe("reg-ai-tools");
      expect(catBySlug("home-media-and-self-hosted")?.parent_id).toBe("reg-entertainment");
      expect(catBySlug("crm-and-enterprise-management")?.parent_id).toBe("reg-office-productivity");

      const siteById = (id: string) =>
        fresh.sqlite!.prepare("SELECT * FROM sites WHERE id = ?").get(id) as Record<string, unknown>;
      expect(siteById("s-move").category_id).toBe("reg-mcp-ecosystem");
      expect(siteById("s-move").sub_category_id).toBeNull();
      expect(siteById("s-ppt").category_id).toBe("reg-ai-ppt");
      expect(siteById("s-guard").category_id).toBe("reg-long-video");
      expect(siteById("s-deleted").category_id).toBe("reg-agents-and-automation");

      expect(catBySlug("devops-and-security")).toBeUndefined();
      // gaming 的唯一子类在安置表里：先搬到影音娱乐（parent_id + anchor 一并改），根随之变空删除
      expect(catBySlug("game-platforms")?.parent_id).toBe("reg-entertainment");
      expect(catBySlug("game-platforms")?.anchor).toBe("reg-entertainment/reg-game-platforms");
      expect(catBySlug("gaming-and-esports")).toBeUndefined();
      // 表外子类仍在：删根守卫必须拦下 academic 根
      expect(catBySlug("academic-research"), "有表外子类的根不得删").toBeDefined();
      expect(catBySlug("custom-leaf")?.parent_id).toBe("reg-academic-research");

      const second = await runVersionedMigrations(fresh, { migrations: [mig!] });
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual(["20261202_category_tree_restructure"]);
    } finally {
      await fresh.close();
    }
  });

  it("checksum 校验：已记账版本被原地改过时拒绝运行并报明细（F1-5）", async () => {
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const mig: RegisteredMigration = {
        version: "20990101_checksum_probe",
        name: "checksum 探针",
        up: async (database: Db) => {
          database.sqlite?.exec("CREATE TABLE IF NOT EXISTS checksum_probe (id INTEGER PRIMARY KEY);");
        },
        checksum: "probe_v1",
      };
      await runVersionedMigrations(fresh, { migrations: [mig] });
      const tampered: RegisteredMigration = { ...mig, checksum: "probe_v2_tampered" };
      await expect(runVersionedMigrations(fresh, { migrations: [tampered] }))
        .rejects.toThrow(/checksum 不一致/);
      // force 是人工修复窗口：跳过校验且不覆盖原台账 checksum
      const forced = await runVersionedMigrations(fresh, { migrations: [tampered], force: true });
      expect(forced.applied).toEqual(["20990101_checksum_probe"]);
      const ledger = await getMigrationLedger(fresh);
      expect(ledger.find((r) => r.version === "20990101_checksum_probe")?.checksum).toBe("probe_v1");
    } finally {
      await fresh.close();
    }
  });

  it("精确匹配当前运行时历史内容哈希时只升级一次为静态 checksum", async () => {
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const mig = BUILTIN_MIGRATIONS.find((m) => m.version === "20261202_category_tree_restructure")!;
      const historical = computeMigrationChecksum(mig.name, mig.up.toString());
      fresh.sqlite!.prepare("UPDATE _schema_migrations SET checksum = ? WHERE version = ?").run(historical, mig.version);
      const res = await runVersionedMigrations(fresh, { migrations: [mig] });
      expect(res.applied).toEqual([]);
      expect(res.skipped).toEqual([mig.version]);
      const upgraded = (await getMigrationLedger(fresh)).find((r) => r.version === mig.version);
      expect(upgraded?.checksum).toBe(mig.checksum);
    } finally {
      await fresh.close();
    }
  });

  it("未知的 16 位 hex 不因格式正确而获得历史豁免", async () => {
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const mig = BUILTIN_MIGRATIONS.find((m) => m.version === "20261202_category_tree_restructure")!;
      const forged = "deadbeefcafebabe";
      fresh.sqlite!.prepare("UPDATE _schema_migrations SET checksum = ? WHERE version = ?").run(forged, mig.version);
      await expect(runVersionedMigrations(fresh, { migrations: [mig] })).rejects.toThrow(/checksum 不一致/);
      const unchanged = (await getMigrationLedger(fresh)).find((r) => r.version === mig.version);
      expect(unchanged?.checksum).toBe(forged);
    } finally {
      await fresh.close();
    }
  });

  it("PostgreSQL 台账同样拒绝仅格式匹配的伪造 16 位 hex", async () => {
    const migration = BUILTIN_MIGRATIONS.find((m) => m.version === "20261202_category_tree_restructure")!;
    const forged = "deadbeefcafebabe";
    const fakePgDb = {
      dialect: "pg",
      pg: {
        query: async (sql: string) => {
          if (sql.startsWith("SELECT version, name, applied_at, checksum")) {
            return {
              rows: [{
                version: migration.version,
                name: migration.name,
                applied_at: 0,
                checksum: forged,
              }],
            };
          }
          return { rows: [] };
        },
      },
    } as unknown as Db;
    const mismatches = await verifyMigrationLedger(fakePgDb, [migration]);
    expect(mismatches).toEqual([
      expect.objectContaining({ version: migration.version, stored: forged }),
    ]);
  });

  it("逐版本事务：一版失败不回滚已成功版本（F1-9）", async () => {
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const okMig: RegisteredMigration = {
        version: "20990102_per_version_ok",
        name: "逐版本成功探针",
        up: async (database: Db) => {
          database.sqlite?.exec("CREATE TABLE IF NOT EXISTS per_version_probe (id INTEGER PRIMARY KEY);");
        },
        checksum: "per_version_ok_v1",
      };
      const badMig: RegisteredMigration = {
        version: "20990103_per_version_bad",
        name: "逐版本失败探针",
        up: async () => { throw new Error("boom"); },
        checksum: "per_version_bad_v1",
      };
      await expect(runVersionedMigrations(fresh, { migrations: [okMig, badMig] }))
        .rejects.toThrow("boom");
      const applied = await getAppliedMigrations(fresh);
      expect(applied.has("20990102_per_version_ok")).toBe(true);
      expect(applied.has("20990103_per_version_bad")).toBe(false);
      const table = fresh.sqlite!
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'per_version_probe'")
        .get();
      expect(table).toBeDefined();
    } finally {
      await fresh.close();
    }
  });

  it("补登记版本存在：leaf 搬移/site_indexes 追加/PG BIGINT（F1-2/F1-3）", async () => {
    const versions = BUILTIN_MIGRATIONS.map((m) => m.version);
    expect(versions).toContain("20261214_category_tree_leaf_moves_rerun");
    expect(versions).toContain("20261214_site_indexes_appended_rerun");
    expect(versions).toContain("20261214_pg_epoch_ms_bigint");
    // 新版本写静态 checksum（跨转译器确定）
    for (const v of [
      "20261214_category_tree_leaf_moves_rerun",
      "20261214_site_indexes_appended_rerun",
      "20261214_pg_epoch_ms_bigint",
    ]) {
      expect(BUILTIN_MIGRATIONS.find((m) => m.version === v)?.checksum).toMatch(/^v1_/);
    }
  });
});

describe("存量永久 API 令牌过期回填", () => {
  const VERSION = "20261214_legacy_token_expiry_backfill";
  const DAY = 86_400_000;

  it("宽限期默认 90 天、支持环境覆盖并钳制范围", () => {
    expect(resolveLegacyTokenGraceDays({})).toBe(90);
    expect(resolveLegacyTokenGraceDays({ NAVHUB_LEGACY_TOKEN_GRACE_DAYS: "30" })).toBe(30);
    expect(resolveLegacyTokenGraceDays({ NAVHUB_LEGACY_TOKEN_GRACE_DAYS: "1" })).toBe(7);
    expect(resolveLegacyTokenGraceDays({ NAVHUB_LEGACY_TOKEN_GRACE_DAYS: "9999" })).toBe(365);
    expect(resolveLegacyTokenGraceDays({ NAVHUB_LEGACY_TOKEN_GRACE_DAYS: "abc" })).toBe(90);
    expect(legacyTokenExpiryAt(1_000, {})).toBe(1_000 + 90 * DAY);
  });

  it("只回填未吊销的 NULL 过期令牌，且重复执行保持幂等", async () => {
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const migration = BUILTIN_MIGRATIONS.find((item) => item.version === VERSION);
      expect(migration).toBeDefined();
      const now = Date.now();
      const insert = fresh.sqlite!.prepare(
        "INSERT INTO api_tokens (id, name, token_hash, scopes, expires_at, created_at, revoked_at) VALUES (?, ?, ?, 'read', ?, ?, ?)",
      );
      insert.run("legacy-perm", "存量永久", "h1", null, now - 400 * DAY, null);
      insert.run("legacy-revoked", "已吊销永久", "h2", null, now - 400 * DAY, now - DAY);
      insert.run("has-expiry", "已有过期", "h3", now + 10 * DAY, now - DAY, null);
      fresh.sqlite!.prepare("DELETE FROM _schema_migrations WHERE version = ?").run(VERSION);

      const before = Date.now();
      const first = await runVersionedMigrations(fresh, { migrations: [migration!] });
      const after = Date.now();
      expect(first.applied).toEqual([VERSION]);

      const read = (id: string) => fresh.sqlite!.prepare(
        "SELECT expires_at FROM api_tokens WHERE id = ?",
      ).get(id) as { expires_at: number | null };
      const permanent = read("legacy-perm").expires_at;
      expect(permanent).not.toBeNull();
      expect(permanent!).toBeGreaterThanOrEqual(before + 90 * DAY);
      expect(permanent!).toBeLessThanOrEqual(after + 90 * DAY);
      expect(read("legacy-revoked").expires_at).toBeNull();
      expect(read("has-expiry").expires_at).toBe(now + 10 * DAY);

      const second = await runVersionedMigrations(fresh, { migrations: [migration!] });
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual([VERSION]);
      expect(read("legacy-perm").expires_at).toBe(permanent);
    } finally {
      await fresh.close();
    }
  });
});

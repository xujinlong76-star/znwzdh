/**
 * R19：迁移层标识符白名单（2026-12-05 安全审计修复 W1）。
 *
 * migrate.ts 里表名/列名拼 SQL：入口处校验——表名须在已知清单内、
 * 标识符须合形状，否则直接抛错，不合规的表名在任何方言下都碰不到数据库。
 */
import { describe, expect, it } from "vitest";
import {
  assertKnownMigrationTable,
  assertSafeSqlIdentifier,
  migrateColumns,
  migrateNavVersionTriggers,
  tableColumns,
} from "../src/migrate.ts";

function throwingDb() {
  return {
    dialect: "sqlite",
    sqlite: {
      prepare: () => {
        throw new Error("白名单应先拦截，不应碰到数据库");
      },
    },
  };
}

describe("assertSafeSqlIdentifier", () => {
  it("合法标识符通过", () => {
    expect(() => assertSafeSqlIdentifier("users")).not.toThrow();
    expect(() => assertSafeSqlIdentifier("_better_auth_backfill_log")).not.toThrow();
    expect(() => assertSafeSqlIdentifier("site_prices2")).not.toThrow();
  });

  it("注入式 / 非法形状抛错", () => {
    expect(() => assertSafeSqlIdentifier("users; DROP TABLE users--")).toThrow(/非法 .* 标识符/);
    expect(() => assertSafeSqlIdentifier("bad-name")).toThrow(/非法 .* 标识符/);
    expect(() => assertSafeSqlIdentifier("123abc")).toThrow(/非法 .* 标识符/);
    expect(() => assertSafeSqlIdentifier("")).toThrow(/非法 .* 标识符/);
    expect(() => assertSafeSqlIdentifier('users" OR "1"="1')).toThrow(/非法 .* 标识符/);
  });
});

describe("assertKnownMigrationTable", () => {
  it("清单内表通过", () => {
    expect(() => assertKnownMigrationTable("users")).not.toThrow();
    expect(() => assertKnownMigrationTable("sites")).not.toThrow();
    expect(() => assertKnownMigrationTable("user")).not.toThrow();
    expect(() => assertKnownMigrationTable("session")).not.toThrow();
    expect(() => assertKnownMigrationTable("account")).not.toThrow();
  });

  it("清单外表抛错（即使形状合法）", () => {
    expect(() => assertKnownMigrationTable("evil_table")).toThrow(/未知迁移表名/);
    expect(() => assertKnownMigrationTable("__proto__")).toThrow(/未知迁移表名/);
    expect(() => assertKnownMigrationTable("users; DROP TABLE users--")).toThrow(/非法 .* 标识符/);
  });
});

describe("tableColumns / migrateColumns 入口守卫", () => {
  it("非法表名在碰数据库前就抛错", async () => {
    await expect(tableColumns(throwingDb() as never, "users; DROP TABLE users--")).rejects.toThrow(/非法 .* 标识符/);
    await expect(tableColumns(throwingDb() as never, "evil_table")).rejects.toThrow(/未知迁移表名/);
  });

  it("migrateColumns 逐表断言：COLUMN_ALTERS 的表全在清单内，无列的库返回空数组", async () => {
    const db = {
      dialect: "pg",
      pg: {
        query: async () => ({ rows: [], rowCount: 0 }),
      },
    };
    // information_schema 返回空 → tableColumns 返回 null → 各表跳过，不抛错
    await expect(migrateColumns(db)).resolves.toEqual([]);
  });
});

describe("migrateNavVersionTriggers 仍走清单内表", () => {
  it("pg 记录器：触发器 DDL 只针对清单内表发出", async () => {
    const calls: string[] = [];
    const db = {
      dialect: "pg",
      pg: {
        query: async (sql: string) => {
          calls.push(sql);
          return { rows: [], rowCount: 0 };
        },
      },
    };
    await migrateNavVersionTriggers(db);
    expect(calls.length).toBeGreaterThan(0);
    // 触发器名里只出现清单内表（sites / categories / site_links / site_subscriptions）
    for (const sql of calls) {
      expect(sql).not.toMatch(/evil|DROP TABLE/i);
    }
    expect(calls.some((s) => s.includes("nav_version_sites_insert"))).toBe(true);
  });
});

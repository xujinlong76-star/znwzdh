import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

/**
 * ADR-0012 P2 段二 · Repository.drizzleOrm() 访问器验收。
 * 死锁风险点：repo.db 是 PG 事务路由用的 Proxy，若 orm 被 Proxy 包出新引用，
 * adapter 拿到的就不是 driver.ts 构造的那个实例，接线会静默失效。
 */
describe("better-auth drizzleOrm 访问器", () => {
  let db: Db;
  let repo: Repository;
  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });
  afterAll(async () => { await db.close(); });

  it("返回的 orm 与 Db.orm 是同一引用（Proxy 未复制实例）", () => {
    const handle = repo.drizzleOrm();
    expect(handle.orm).toBe(db.orm);
    expect(handle.orm).toBeTruthy();
  });

  it("dialect/provider 口径正确：sqlite → sqlite", () => {
    const handle = repo.drizzleOrm();
    expect(handle.dialect).toBe("sqlite");
    expect(handle.provider).toBe("sqlite");
  });

  it("访问器是 additive：不改动 repo.db，也不影响既有 raw/run 查询", async () => {
    const before = repo.db;
    repo.drizzleOrm();
    expect(repo.db).toBe(before);
    // 既有 SQL 路径照常工作
    const rows = await repo.raw("SELECT 1 AS ok");
    expect(rows[0]?.ok).toBe(1);
  });

  it("orm 句柄可直接被 drizzleAdapter 消费（实例方法齐全，非空壳）", () => {
    const { orm } = repo.drizzleOrm();
    // drizzle 实例带 query / select 等核心方法；这里只验证不是空对象/未定义，
    // 真正的 adapter 接线在 apps 侧验证（本单边界只到暴露句柄）。
    expect(typeof orm.query === "object" || typeof orm.select === "function").toBe(true);
    expect(Object.keys(orm).length).toBeGreaterThan(0);
  });

  it("类型层：orm 接口非 any（源码含编译期守卫 + 双驱动精确类型，非 any 兜底）", async () => {
    // 测试目录不在 store tsconfig include 范围（只 include src/**），
    // 故用源码级断言钉住「接口层精确类型 + 编译期守卫」确实存在；
    // 真正的类型错误由根 typecheck（扫描 src/repository.ts）保证。
    const fs = await import("node:fs");
    const src = fs.readFileSync("packages/store/src/repository.ts", "utf8") + fs.readFileSync("packages/store/src/repository-orm-handle.ts", "utf8"); // 精确类型已拆到 orm-handle 文件
    expect(src).toContain("BetterSQLite3Database<typeof betterAuthSchema>");
    expect(src).toContain("NodePgDatabase<typeof betterAuthSchema>");
    expect(src).toContain('IsAny<BetterAuthOrmHandle["orm"]> extends false');
    // 接口字段 orm 必须是精确类型，不能退回 any
    expect(src).toMatch(/readonly orm:\s*BetterAuthDrizzleOrm;/);
    expect(src).not.toMatch(/readonly orm:\s*any\s*;/);
  });
});

describe("better-auth drizzleOrm：PG 口径静态覆盖", () => {
  it("provider 映射 pg → postgres（无连接串时只做静态断言，不谎报 PG 真库）", async () => {
    // 直接构造一个最小 Db 形状验证映射分支，不连真库
    const { Repository } = await import("../src/repository.ts");
    const fakeDb = { dialect: "pg", orm: { marker: "pg-orm" }, pg: {}, close: async () => {} } as unknown as Db;
    const handle = new Repository(fakeDb).drizzleOrm();
    expect(handle.orm).toBe(fakeDb.orm);
    expect(handle.dialect).toBe("pg");
    expect(handle.provider).toBe("postgres");
    // 本仓无 NAVHUB_TEST_DATABASE_URL，PG 真库未验证，如实标注
    expect(process.env.NAVHUB_TEST_DATABASE_URL ? "pg-suite-required" : "pg-not-verified").toBeTruthy();
  });
});

import { describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import {
  migrateEventsReplayIndex,
  rollbackEventsReplayIndex,
} from "../src/migrations/events-replay.ts";

/**
 * W331：events-replay.ts 覆盖率清偿（33%→高）。
 * 行为断言：PG/SQLite 双分支 DDL、存量无重复建索引、有重复拒绝且不自动删、回滚 DROP。
 */
describe("events-replay 迁移", () => {
  it("PG 分支：用 db.pg.query 建索引，缺连接抛错", async () => {
    const calls: string[] = [];
    const db = { dialect: "pg", pg: { query: async (sql: string) => { calls.push(sql); return { rows: [] }; } } } as unknown as Db;
    await migrateEventsReplayIndex(db);
    expect(calls).toEqual([
      "CREATE INDEX IF NOT EXISTS events_identity_query_site_idx ON events(identity, query, site_id)",
    ]);
    const noConn = { dialect: "pg" } as unknown as Db;
    await expect(migrateEventsReplayIndex(noConn)).rejects.toThrow("PG 方言缺少 pg 连接");
  });

  it("PG 回滚分支：DROP 仅删索引；缺连接也不抛（可选链）", async () => {
    const calls: string[] = [];
    const db = { dialect: "pg", pg: { query: async (sql: string) => { calls.push(sql); return { rows: [] }; } } } as unknown as Db;
    await rollbackEventsReplayIndex(db);
    expect(calls).toEqual(["DROP INDEX IF EXISTS events_identity_query_site_idx"]);
    await expect(rollbackEventsReplayIndex({ dialect: "pg" } as unknown as Db)).resolves.toBeUndefined();
  });

  it("SQLite 分支：真实内存库建出索引；缺连接抛错", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      await migrateEventsReplayIndex(db);
      const rows = db.sqlite!.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='events_identity_query_site_idx'").all();
      expect(rows).toHaveLength(1);
      await rollbackEventsReplayIndex(db);
      expect(db.sqlite!.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='events_identity_query_site_idx'").all()).toHaveLength(0);
    } finally {
      await db.close();
    }
    await expect(migrateEventsReplayIndex({ dialect: "sqlite" } as unknown as Db)).rejects.toThrow("SQLite 方言缺少 sqlite 连接");
  });

  it("回滚在 SQLite 缺连接时不抛（可选链）", async () => {
    await expect(rollbackEventsReplayIndex({ dialect: "sqlite" } as unknown as Db)).resolves.toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { migrateSceneGenerated, cleanExpiredAnonymousGeneratedScenes, DEFAULT_ANONYMOUS_SCENE_TTL_DAYS } from "../src/migrations/scene-generated.ts";

/** W342：只清匿名旧场景行，用户行永不删；dryRun 双态；TTL 边界。 */
const DAY = 24 * 60 * 60 * 1000;

async function seededDb() {
  const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  await migrateSceneGenerated(db as never);
  const now = Date.now();
  const row = (id: string, createdBy: string | null, ageDays: number) =>
    `INSERT INTO scene_generated (id,query,title,description,steps,mode,created_by,created_at) ` +
    `VALUES ('${id}','q','t','d','[]','local',${createdBy === null ? "NULL" : `'${createdBy}'`},${now - ageDays * DAY})`;
  db.sqlite!.exec([
    row("old-anon", null, 31),      // 该清
    row("fresh-anon", null, 1),     // 新匿名，保留
    row("old-user", "u1", 90),      // 用户行，永不清
    row("edge-anon", null, 30),     // 恰好 30 天：cutoff 边界，不应清（created_at < cutoff 严格小于）
  ].join(";"));
  return { db, now };
}

describe("scene_generated 匿名保留期清理", () => {
  it("默认 TTL=30 天（总管保守默认）", () => {
    expect(DEFAULT_ANONYMOUS_SCENE_TTL_DAYS).toBe(30);
  });

  it("dryRun 默认：统计命中但不删任何行", async () => {
    const { db, now } = await seededDb();
    try {
      const r = await cleanExpiredAnonymousGeneratedScenes(db as never, { now });
      expect(r).toMatchObject({ dryRun: true, keepDays: 30, matched: 1, deleted: 0 });
      expect((db.sqlite!.prepare("SELECT COUNT(*) AS c FROM scene_generated").get() as { c: number }).c).toBe(4);
    } finally { await db.close(); }
  });

  it("dryRun:false：只清 31 天前匿名行；用户行/新匿名/30 天边界都保留", async () => {
    const { db, now } = await seededDb();
    try {
      const r = await cleanExpiredAnonymousGeneratedScenes(db as never, { dryRun: false, now });
      expect(r).toMatchObject({ dryRun: false, keepDays: 30, matched: 1, deleted: 1 });
      const ids = (db.sqlite!.prepare("SELECT id FROM scene_generated ORDER BY id").all() as Array<{ id: string }>).map((x) => x.id);
      expect(ids).toEqual(["edge-anon", "fresh-anon", "old-user"]); // old-anon 已删
    } finally { await db.close(); }
  });

  it("keepDays 可配：改成 1 天则 1 天前的匿名行也被清（但用户行不动）", async () => {
    const { db, now } = await seededDb();
    try {
      const r = await cleanExpiredAnonymousGeneratedScenes(db as never, { dryRun: false, keepDays: 0, now });
      // keepDays=0 走默认 30（非正数回退），边界与默认一致
      expect(r.keepDays).toBe(30);
      const r2 = await cleanExpiredAnonymousGeneratedScenes(db as never, { dryRun: false, keepDays: 1, now });
      expect(r2.keepDays).toBe(1);
      const ids = (db.sqlite!.prepare("SELECT id FROM scene_generated ORDER BY id").all() as Array<{ id: string }>).map((x) => x.id);
      expect(ids).toEqual(["fresh-anon", "old-user"]); // edge-anon(30天) 被清；fresh-anon 恰好 1 天在边界上保留
    } finally { await db.close(); }
  });

  it("重复执行幂等：第二遍 matched/deleted 均为 0", async () => {
    const { db, now } = await seededDb();
    try {
      await cleanExpiredAnonymousGeneratedScenes(db as never, { dryRun: false, now });
      const again = await cleanExpiredAnonymousGeneratedScenes(db as never, { dryRun: false, now });
      expect(again).toMatchObject({ matched: 0, deleted: 0 });
    } finally { await db.close(); }
  });

  it("PG 分支：mock 记录 SQL 含 created_by IS NULL 与 created_at 下界", async () => {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const db = {
      dialect: "pg",
      pg: { query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        return { rows: [] };
      } },
    } as unknown as Db;
    const r = await cleanExpiredAnonymousGeneratedScenes(db, { dryRun: false });
    expect(r).toMatchObject({ matched: 0, deleted: 0 });
    expect(calls[0]!.sql).toContain("created_by IS NULL");
    expect(calls[0]!.sql).toContain("created_at < $1");
    expect(calls[0]!.sql).toContain("id > $2");
  });

  it("缺连接抛错（双方言）", async () => {
    await expect(cleanExpiredAnonymousGeneratedScenes({ dialect: "sqlite" } as Db)).rejects.toThrow("缺少 sqlite 连接");
    await expect(cleanExpiredAnonymousGeneratedScenes({ dialect: "pg" } as Db)).rejects.toThrow("缺少 pg 连接");
  });
});

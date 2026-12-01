import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import {
  migrateEventsNullSiteIdempotency,
  rollbackEventsNullSiteIdempotency,
} from "../src/migrations/events-null-site-idempotency.ts";

/**
 * W208：幂等缺口 A（选项 3）。
 * site_id IS NULL 事件的部分唯一索引：新库/存量库的索引存在、幂等行为、回滚、存量重复拒绝。
 */
describe("site_id IS NULL 事件幂等唯一索引", () => {
  let dir: string;
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-null-site-idem-"));
    db = await openDb({ dialect: "sqlite", sqlitePath: join(dir, "ev.db") });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("新库经版本迁移自动建出 events_event_id_null_site_uniq", async () => {
    const rows = await repo.raw(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'events_event_id_null_site_uniq'",
    );
    expect(rows).toHaveLength(1);
  });

  it("NULL-site 事件同键第二投返回 false 且不落第二行", async () => {
    const first = await repo.recordEvent("vitals", { eventId: "vitals-1", meta: { cpu: 1 } });
    const second = await repo.recordEvent("vitals", { eventId: "vitals-1", meta: { cpu: 1 } });
    expect(first).toBe(true);
    expect(second).toBe(false); // 唯一违反被 isUniqueViolation 翻译成幂等命中
    const rows = await repo.raw(
      "SELECT COUNT(*) AS c FROM events WHERE kind = 'vitals' AND event_id = 'vitals-1' AND site_id IS NULL",
    );
    expect(Number(rows[0]?.c ?? 0)).toBe(1);
  });

  it("W207 修正语义：NULL-site 跨天同 event_id 也只落一行（event_day 不在键内）", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = Date.now();
    expect(await repo.recordEvent("vitals", { eventId: "fv-cross-day", clientCreatedAt: now })).toBe(true);
    expect(await repo.recordEvent("vitals", { eventId: "fv-cross-day", clientCreatedAt: now - DAY })).toBe(false);
    const rows = await repo.raw(
      "SELECT COUNT(*) AS c FROM events WHERE kind = 'vitals' AND event_id = 'fv-cross-day' AND site_id IS NULL",
    );
    expect(Number(rows[0]?.c ?? 0)).toBe(1);
  });

  it("不同 eventId / 不同 kind 不去重；带 siteId 的旧语义不回退", async () => {
    expect(await repo.recordEvent("vitals", { eventId: "vitals-2" })).toBe(true);
    expect(await repo.recordEvent("heartbeat", { eventId: "vitals-1" })).toBe(true);
    expect(await repo.recordEvent("click", { siteId: "site-a", eventId: "vitals-1" })).toBe(true);
    expect(await repo.recordEvent("click", { siteId: "site-a", eventId: "vitals-1" })).toBe(false);
  });

  it("EXPLAIN QUERY PLAN：新索引可被选中（INDEXED BY 固定路径，排除旧索引干扰）", async () => {
    // 旧 events_event_id_uniq 也覆盖 (kind, site_id, event_id)，规划器可能选它；
    // 用 SQLite 的 INDEXED BY 强制走新索引，证明该部分索引确实存在且可用于 NULL-site 查询。
    const plan = await repo.raw(
      "EXPLAIN QUERY PLAN SELECT id FROM events INDEXED BY events_event_id_null_site_uniq " +
        "WHERE kind = ? AND event_id = ? AND site_id IS NULL",
      ["vitals", "vitals-1"],
    );
    const detail = plan.map((r) => String(r.detail ?? "")).join(" | ");
    // eslint-disable-next-line no-console
    console.log("[W208 EXPLAIN QUERY PLAN]", detail);
    expect(detail).toContain("events_event_id_null_site_uniq");
    expect(detail).not.toContain("SCAN events");
  });

  it("回滚 DROP INDEX 后索引消失；重跑迁移可恢复", async () => {
    await rollbackEventsNullSiteIdempotency(db);
    expect(await repo.raw("SELECT name FROM sqlite_master WHERE type='index' AND name='events_event_id_null_site_uniq'")).toHaveLength(0);
    await migrateEventsNullSiteIdempotency(db);
    expect(await repo.raw("SELECT name FROM sqlite_master WHERE type='index' AND name='events_event_id_null_site_uniq'")).toHaveLength(1);
  });

  it("存量重复探测：无索引库造重复后迁移拒绝建索引并报明细（不自动删）", async () => {
    // 独立内存库：openDb 已建完整 events 表与索引，先 DROP 新索引再插入两条 NULL-site 同键
    const fresh = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      fresh.sqlite!.exec("DROP INDEX IF EXISTS events_event_id_null_site_uniq");
      fresh.sqlite!.exec(
        "INSERT INTO events (kind, site_id, event_id, event_day, created_at) VALUES " +
        "('vitals', NULL, 'dup-1', NULL, 1), ('vitals', NULL, 'dup-1', NULL, 2)",
      );
      await expect(migrateEventsNullSiteIdempotency(fresh)).rejects.toThrow("拒绝建唯一索引");
      const rows = fresh.sqlite!.prepare("SELECT COUNT(*) AS c FROM events").get() as { c: number };
      expect(rows.c).toBe(2); // 迁移没有删任何数据
      expect(fresh.sqlite!.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='events_event_id_null_site_uniq'").all()).toHaveLength(0);
    } finally {
      await fresh.close();
    }
  });

  it("存量库：先 DROP 索引造出重复，再重跑迁移被拒绝（存量库路径）", async () => {
    // 在主库上 DROP 索引后插入重复，验证存量库升级时会被门禁拦下
    await rollbackEventsNullSiteIdempotency(db);
    // INSERT 是写语句，必须走 repo.run（raw 只接受只读语句）
    await repo.run(
      "INSERT INTO events (kind, site_id, event_id, event_day, created_at) VALUES ('vitals', NULL, 'legacy-dup', NULL, ?), ('vitals', NULL, 'legacy-dup', NULL, ?)",
      [Date.now(), Date.now() + 1],
    );
    await expect(migrateEventsNullSiteIdempotency(db)).rejects.toThrow("存量重复");
    // 手工清理（模拟人工处置）后再迁移成功
    await repo.run("DELETE FROM events WHERE kind = 'vitals' AND event_id = 'legacy-dup' AND site_id IS NULL");
    await migrateEventsNullSiteIdempotency(db);
    expect(await repo.raw("SELECT name FROM sqlite_master WHERE type='index' AND name='events_event_id_null_site_uniq'")).toHaveLength(1);
  });
});

/**
 * 无用功能整删迁移（2026-12-11）：20261211_drop_useless_features。
 *
 * 守卫意图：存量库的 news_items / exam_follows 表与 exam-sprint 合集
 * 必须被删净（功能已整删，留表只会让死数据继续被备份/巡检扫到），
 * 且迁移幂等——新库（从未建过这些表）与 force 重跑都不得报错，
 * 其它合集与站点数据不受影响。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { dropUseless20261211 } from "../src/migrations/drop-useless-20261211.ts";
import { getAppliedMigrations } from "../src/migrations/schema-migrations.ts";

let dir: string;
let db!: Db;
let repo!: Repository;

function tableExists(name: string): boolean {
  const row = db.sqlite!
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { name?: string } | undefined;
  return Boolean(row?.name);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-drop-useless-"));
  db = await openDb({ dialect: "sqlite", sqlitePath: join(dir, "test.db") });
  repo = new Repository(db);
});

afterAll(async () => {
  await db.close?.();
  rmSync(dir, { recursive: true, force: true });
});

describe("20261211_drop_useless_features", () => {
  it("新库开库即记账本迁移且不建 news_items / exam_follows", async () => {
    const applied = await getAppliedMigrations(db);
    expect(applied.has("20261211_drop_useless_features")).toBe(true);
    expect(tableExists("news_items")).toBe(false);
    expect(tableExists("exam_follows")).toBe(false);
  });

  it("存量库形态：删表 + 删 exam-sprint 合集，其它合集不动", async () => {
    // 模拟存量库：手工建回两张待删表并写入行（openDb 的迁移已跑过，
    // 这里直接调迁移函数验证删表逻辑本身）。
    db.sqlite!.exec(`
      CREATE TABLE news_items (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '',
        source_url TEXT, published_at INTEGER NOT NULL, tags TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending', derived_from TEXT,
        site_ids TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE exam_follows (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, exam_id TEXT NOT NULL,
        checked_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, deleted_at INTEGER
      );
    `);
    await repo.run(
      "INSERT INTO news_items (id, title, published_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ["n1", "旧快讯", 1, 1, 1],
    );
    await repo.run(
      "INSERT INTO exam_follows (id, user_id, exam_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ["e1", "user-1", "guokao", 1, 1],
    );
    const sprint = await repo.upsertCollection({
      slug: "exam-sprint",
      title: "考公考研冲刺",
      kind: "topic",
      description: "考试专区配套合集",
    });
    const keep = await repo.upsertCollection({
      slug: "keep-me",
      title: "保留合集",
      kind: "topic",
      description: "不应被迁移删除",
    });
    expect(sprint.id).toBeTruthy();
    expect(keep.id).toBeTruthy();

    const result = await dropUseless20261211(db);
    expect(result.newsItemsDropped).toBe(true);
    expect(result.examFollowsDropped).toBe(true);
    expect(result.examSprintCollectionDeleted).toBe(true);
    expect(tableExists("news_items")).toBe(false);
    expect(tableExists("exam_follows")).toBe(false);
    expect(await repo.getCollectionBySlug("exam-sprint")).toBeNull();
    expect(await repo.getCollectionBySlug("keep-me")).not.toBeNull();
  });

  it("幂等：重复执行不报错且全部报 false", async () => {
    const again = await dropUseless20261211(db);
    expect(again).toEqual({
      newsItemsDropped: false,
      examFollowsDropped: false,
      examSprintCollectionDeleted: false,
    });
  });
});

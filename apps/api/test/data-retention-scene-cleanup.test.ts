/**
 * data_retention 接线：匿名生成清单（scene_generated）的过期清理必须随任务真正生效。
 * 三态守卫（W343 裁定 A · apply 驱动）：
 *   - apply=true  → cleanExpiredAnonymousGeneratedScenes(dryRun:false)，过期匿名行被删；
 *   - apply=false → dryRun:true，只统计不删（cleanup 模式任务的既有契约）；
 *   - preview 路径（previewDataRetention）→ 不触发实删。
 * 用真实 sqlite + 真实迁移 + 真实 repo 断言行级结果，避免被 mock 自证误导。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, Repository, type Db } from "@navhub/store";
import { migrateSceneGenerated } from "../../../packages/store/src/migrations/scene-generated.ts";
import { runRetentionMainPhase, previewDataRetention } from "../src/jobs/tasks/data-retention.task.ts";
import type { AppContext } from "../src/context.ts";

const EXPIRED = 1_700_000_000_000; // 2023-11，远早于 30 天 TTL
const FRESH = Date.now();

let dir: string;
let db: Db;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-retention-scene-"));
  db = await openDb({ dialect: "sqlite", sqlitePath: join(dir, "api.db") });
  await migrateSceneGenerated(db as never);
  ctx = { db, repo: new Repository(db) } as AppContext;
});

afterAll(async () => {
  if (db) await db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function seed(label: string, createdBy: string | null, createdAt: number): Promise<string> {
  const id = `gen-${label}`;
  db.sqlite!.prepare(
    "INSERT INTO scene_generated (id, query, title, description, steps, mode, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)",
  ).run(id, "q", "t", "d", "[]", "local", createdBy, createdAt);
  return id;
}

const count = (id: string) =>
  (db.sqlite!.prepare("SELECT COUNT(*) AS n FROM scene_generated WHERE id = ?").get(id) as { n: number }).n;

describe("data_retention · 匿名生成清单清理接线（W343-S1）", () => {
  it("apply:true → 过期匿名行被实删，用户行与新鲜匿名行保留", async () => {
    const oldAnon = await seed("apply-old-anon", null, EXPIRED);
    const oldUser = await seed("apply-old-user", "github:u", EXPIRED);
    const freshAnon = await seed("apply-fresh-anon", null, FRESH);

    const summary = (await runRetentionMainPhase(ctx, { mode: "cleanup", apply: true }, true)) as Record<string, unknown>;
    expect(summary.sceneGenerated).toMatchObject({ dryRun: false, deleted: 1 });

    expect(count(oldAnon)).toBe(0);
    expect(count(oldUser)).toBe(1);
    expect(count(freshAnon)).toBe(1);
  });

  it("apply:false → 只统计不删（dry-run 契约）", async () => {
    const oldAnon = await seed("dry-old-anon", null, EXPIRED);

    const summary = (await runRetentionMainPhase(ctx, { mode: "cleanup", apply: false }, false)) as Record<string, unknown>;
    expect(summary.sceneGenerated).toMatchObject({ dryRun: true });
    expect((summary.sceneGenerated as { matched: number }).matched).toBeGreaterThanOrEqual(1);

    expect(count(oldAnon)).toBe(1);
  });

  it("preview 路径 → 不触发实删", async () => {
    const oldAnon = await seed("preview-old-anon", null, EXPIRED);

    const summary = (await previewDataRetention(ctx, { mode: "cleanup" })) as Record<string, unknown>;
    expect(summary.sceneGenerated).toMatchObject({ dryRun: true });

    expect(count(oldAnon)).toBe(1);
  });
});

describe("data_retention · 派生快讯清理接线（W355/W354）", () => {
  const newsCount = (id: string) =>
    (ctx.db.sqlite!.prepare("SELECT COUNT(*) AS n FROM news_items WHERE id = ?").get(id) as { n: number }).n;

  async function seedNews(id: string, derivedFrom: string | null, publishedAt: number) {
    await ctx.repo.run(
      `INSERT INTO news_items (id, title, summary, source_url, published_at, tags, status, derived_from, site_ids, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [id, "t", "", null, publishedAt, "[]", "approved", derivedFrom, "[]", publishedAt, publishedAt],
    );
  }

  it("apply:true → 90 天前派生快讯被删，人工快讯与新鲜派生行保留", async () => {
    await seedNews("news-old-derived", "new-site", EXPIRED);
    await seedNews("news-old-manual", null, EXPIRED);
    await seedNews("news-fresh-derived", "new-site", FRESH);

    const summary = (await runRetentionMainPhase(ctx, { mode: "cleanup", apply: true }, true)) as Record<string, unknown>;
    expect(summary.derivedNews).toMatchObject({ dryRun: false });

    expect(newsCount("news-old-derived")).toBe(0);
    expect(newsCount("news-old-manual"), "人工快讯永不删除").toBe(1);
    expect(newsCount("news-fresh-derived")).toBe(1);
  });

  it("preview（apply:false）→ 派生快讯只统计不删", async () => {
    await seedNews("news-preview-derived", "new-site", EXPIRED);
    const summary = (await previewDataRetention(ctx, { mode: "cleanup" })) as Record<string, unknown>;
    expect(summary.derivedNews).toMatchObject({ dryRun: true });
    expect(newsCount("news-preview-derived")).toBe(1);
  });
});

/**
 * sites.updated_at 写纪律守卫（sitemap lastmod 真实化 PR-B，2026-12-24）。
 *
 * lastmod 取 updated_at（缺失/0 回退 createdAt），故 updated_at 必须是
 * 「对外内容最后变更时刻」：
 *  - 内容写（编辑描述、分类归属迁移、悬停/SEO 回填）必须 bump；
 *  - 纯状态/计数写（健康巡检、访问计数、热度分）绝不 bump——
 *    否则 lastmod 被巡检/点击慢性刷新成假新鲜（真实旧错：bumpVisit
 *    曾带 updated_at，每次点击都推进 lastmod，且短路 refetch 新鲜度判定）；
 *  - 种子行 updated_at=0 在内容未变时保持 0（sitemap 回退 createdAt，
 *    不造假时间），首次内容写后推进为真实时刻。
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { CATEGORY_REGISTRY_ROOTS, registryId } from "@navhub/core";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { migrateHoverSeoFields } from "../src/migrations/hover-seo-fields.ts";

let db: Db;
let repo: Repository;

beforeEach(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
});

/** 插入种子形态行：created_at 真实、updated_at=0（live 1,129 条同形态）。 */
async function insertSeedSite(url: string, title: string): Promise<string> {
  const id = randomUUID();
  const cat = await repo.createCategory({ title: `类-${title}` });
  await repo.run(
    "INSERT INTO sites (id, url, title, description, category_id, status, enabled, sort, weight, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,0)",
    [id, url, title, "种子描述", cat.id, "active", 1, 0, 0, 1_700_000_000_000],
  );
  return id;
}

async function updatedAt(id: string): Promise<number> {
  const rows = await repo.raw("SELECT updated_at FROM sites WHERE id = ?", [id]);
  return Number(rows[0]?.updated_at ?? -1);
}

describe("sites.updated_at 写纪律（sitemap lastmod）", () => {
  it("访问计数不 bump：点击不推进 lastmod", async () => {
    const id = await insertSeedSite("https://visit.example.com", "访问站");
    await repo.bumpVisit(id);
    await repo.bumpVisit(id);
    expect(await updatedAt(id)).toBe(0);
    const site = await repo.getSite(id);
    expect(site?.visitCount).toBe(2);
    expect(site?.lastVisitedAt).toBeGreaterThan(0);
  });

  it("健康巡检不 bump：状态抖动不推进 lastmod", async () => {
    const id = await insertSeedSite("https://health.example.com", "巡检站");
    await repo.updateSiteHealth(id, {
      ok: false, httpStatus: 503, latencyMs: 120, redirectTo: null, error: "boom",
    });
    expect(await updatedAt(id)).toBe(0);
    await repo.updateSiteHealth(id, {
      ok: true, httpStatus: 200, latencyMs: 80, redirectTo: null, error: null,
    });
    expect(await updatedAt(id)).toBe(0);
  });

  it("热度分不 bump", async () => {
    const id = await insertSeedSite("https://trend.example.com", "热度站");
    await repo.setTrendScores([{ id, trendScore: 9.5 }]);
    expect(await updatedAt(id)).toBe(0);
  });

  it("内容编辑 bump：种子行首次改描述后 updated_at 推进为真实时刻", async () => {
    const id = await insertSeedSite("https://edit.example.com", "编辑站");
    const before = Date.now();
    await repo.updateSite(id, { description: "新描述" });
    expect(await updatedAt(id)).toBeGreaterThanOrEqual(before);
  });

  it("分类归属迁移 bump：align 迁站与 restore 迁回都推进 updated_at", async () => {
    await repo.seedCategoryRegistry();
    const root = CATEGORY_REGISTRY_ROOTS.find((r) => r.leaves.length >= 2)!;
    const leafA = root.leaves[0]!;
    const leafB = root.leaves[1]!;
    const site = await repo.createSite({
      url: "https://align-bump.example.com", title: "迁类站", categoryId: registryId(leafB.slug),
    });
    await repo.run("UPDATE sites SET updated_at = 0 WHERE id = ?", [site.id]);
    const before = Date.now();
    const result = await repo.alignSiteCategories([{
      id: site.id, url: "https://align-bump.example.com",
      rootSlug: root.slug, rootTitle: root.title,
      leafSlug: leafA.slug, leafTitle: leafA.title,
    }]);
    expect(result.moved).toBe(1);
    expect(await updatedAt(site.id)).toBeGreaterThanOrEqual(before);

    await repo.run("UPDATE sites SET updated_at = 0 WHERE id = ?", [site.id]);
    const beforeRestore = Date.now();
    await repo.restoreSiteCategories(result.rollback);
    expect(await updatedAt(site.id)).toBeGreaterThanOrEqual(beforeRestore);
  });

  it("悬停/SEO 回填 bump：内容补齐推进 updated_at，未匹配站不动", async () => {
    const baidu = await insertSeedSite("https://www.baidu.com", "百度搜索");
    const other = await insertSeedSite("https://example.invalid", "未匹配站");
    const before = Date.now();
    const written = await migrateHoverSeoFields(db);
    expect(written).toBe(1);
    expect(await updatedAt(baidu)).toBeGreaterThanOrEqual(before);
    expect(await updatedAt(other)).toBe(0);
  });
});

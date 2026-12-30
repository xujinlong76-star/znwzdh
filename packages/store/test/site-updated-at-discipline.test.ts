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
import { CATEGORY_REGISTRY_ROOTS, registryId, validateAndCleanPluginManifest } from "@navhub/core";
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

  // ---- 2026-12-29 扩围（sitemap-updatedat-write-discipline-2）----
  // 真实旧错：关系/分面/标签关联/标签改名/备份恢复等独立内容写不 bump，
  // 详情页与标签页变了 lastmod 不动；反向 reindex/纯排序/举报计数 bump 造假新鲜。

  it("关系独立写 bump：平替区变更推进源站 lastmod", async () => {
    const id = await insertSeedSite("https://rel.example.com", "关系站");
    const before = Date.now();
    await repo.setSiteRelations(id, [{
      targetTitle: "平替", targetUrl: "https://alt.example.com",
      relationType: "alternative", isFreeOrOpenSource: true,
    }]);
    expect(await updatedAt(id)).toBeGreaterThanOrEqual(before);
  });

  it("标签关联独立写 bump", async () => {
    const id = await insertSeedSite("https://tags.example.com", "标签站");
    const before = Date.now();
    await repo.setSiteTags(id, ["新标签"]);
    expect(await updatedAt(id)).toBeGreaterThanOrEqual(before);
  });

  it("分面写 bump；fill-if-absent 已有值不写不 bump（回填 heal 不造假新鲜）", async () => {
    const id = await insertSeedSite("https://facet.example.com", "分面站");
    const before = Date.now();
    await repo.setSiteFacets(id, { pricing: ["free"] });
    expect(await updatedAt(id)).toBeGreaterThanOrEqual(before);

    await repo.run("UPDATE sites SET updated_at = 0 WHERE id = ?", [id]);
    await repo.fillSiteFacetIfAbsent(id, "pricing", "paid"); // 已有值：不插入
    expect(await updatedAt(id)).toBe(0);
    expect(await repo.fillSiteFacetsIfAbsent(id, "pricing", ["paid"])).toBe(0);
    expect(await updatedAt(id)).toBe(0);

    const beforeFill = Date.now();
    await repo.fillSiteFacetIfAbsent(id, "platform", "web"); // 真插入
    expect(await updatedAt(id)).toBeGreaterThanOrEqual(beforeFill);

    await repo.run("UPDATE sites SET updated_at = 0 WHERE id = ?", [id]);
    const beforeReplace = Date.now();
    await repo.replaceSiteFacetValues(id, "scene", ["work"]);
    expect(await updatedAt(id)).toBeGreaterThanOrEqual(beforeReplace);
  });

  it("标签改名/改描述 bump 全部成员站点（标签页 lastmod 借成员 max）", async () => {
    const id = await insertSeedSite("https://tagrename.example.com", "改名站");
    await repo.setSiteTags(id, ["旧标签名"]);
    const tagRows = await repo.raw("SELECT id FROM tags WHERE name = ?", ["旧标签名"]);
    const tagId = String(tagRows[0]!.id);
    await repo.run("UPDATE sites SET updated_at = 0 WHERE id = ?", [id]);
    const before = Date.now();
    await repo.renameTag(tagId, "新标签名");
    expect(await updatedAt(id)).toBeGreaterThanOrEqual(before);

    await repo.run("UPDATE sites SET updated_at = 0 WHERE id = ?", [id]);
    const beforeUpdate = Date.now();
    await repo.updateTag(tagId, { description: "新描述" });
    expect(await updatedAt(id)).toBeGreaterThanOrEqual(beforeUpdate);
  });

  it("备份恢复补写 bump：恢复时刻即内容真实变更时刻", async () => {
    const id = await insertSeedSite("https://restore.example.com", "恢复站");
    const before = Date.now();
    await repo.applyRestoredSiteFields([{ id, titleEn: "Restored", descriptionEn: "desc" }]);
    expect(await updatedAt(id)).toBeGreaterThanOrEqual(before);
  });

  it("纯索引重算不 bump：reindex 不刷 lastmod（批量同毫秒假新鲜旧错）", async () => {
    const id = await insertSeedSite("https://reindex.example.com", "索引站");
    await repo.reindexSiteSearch([{ id, title: "索引站", description: "种子描述", url: "https://reindex.example.com" }]);
    expect(await updatedAt(id)).toBe(0);
  });

  it("纯排序不 bump：reorder 与 category-sort 同口径", async () => {
    const id = await insertSeedSite("https://reorder.example.com", "排序站");
    await repo.reorderSites([{ id, sort: 42 }]);
    expect(await updatedAt(id)).toBe(0);
    expect((await repo.getSite(id))?.sort).toBe(42);
  });

  it("插件举报计数不 bump：与 install/star 计数同口径", async () => {
    const res = validateAndCleanPluginManifest({
      manifestVersion: 1, kind: "theme", name: "举报计数主题",
      description: "举报不推进 lastmod", version: "1.0.0",
      payload: { accent: "violet", tokens: { "--primary": "262 83% 58%" } },
    });
    if (!res.ok) throw new Error(res.errors.join(" | "));
    const plugin = await repo.createPlugin({ manifest: res.manifest, status: "published" });
    await repo.run("UPDATE plugins SET updated_at = 123 WHERE id = ?", [plugin.id]);
    const out = await repo.reportPlugin(plugin.slug, { reason: "测试举报", identity: "reporter-1" });
    expect(out.reportCount).toBe(1);
    const rows = await repo.raw("SELECT updated_at FROM plugins WHERE id = ?", [plugin.id]);
    expect(Number(rows[0]?.updated_at)).toBe(123);
  });
});

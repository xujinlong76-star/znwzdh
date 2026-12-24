/**
 * 类目对齐回填（2026-12-02 全集打分线）。
 *
 * 背景：种子 1,635 站与实况库对账时 419 站按规范化 URL 命中存量站，
 * 上一轮同步只给它们打了知名度分、未迁类目；其中 153 站实况类目与
 * 种子策展类目不一致（如研招网落在考研与留学、中国教育考试网落在
 * 考证与资格，致考试备考叶只剩 6 站）。种子分类是 William 已确认的
 * 策展口径，本模块按版本化数据文件（apps/api/src/category-align-data.json，
 * scripts/build-category-align-data.mjs 从 navigation.json 生成）把
 * 种子站迁回策展类目。
 *
 * 契约（与 popularity 回填同口径）：
 *   - 匹配：site id 优先，规范化 URL（canonicalizeUrl）次之；
 *   - 只写 sites.category_id 一列，不动 title/url/sort/popularity 等字段；
 *   - 目标类目按 registryId(slug) → slug 解析；缺失时经权威树补齐
 *     （ensureRegistryCategory，含父级），非注册表 slug 则按条目标题
 *     手工创建；新建类目 id 记入回滚快照；
 *   - 目标解析为一级根的条目（根直挂种子站）不迁站、计入
 *     skippedRootTargets（站点归属边界：站须挂叶，见
 *     checkSiteCategoryAttachment）；已在目标类目的站计 alreadyAligned；
 *   - 幂等：已对齐的行不写，moved 只数真迁移，重放 moved=0；
 *   - 写前捕获被迁站旧 category_id 与新建类目 id 作为回滚快照，
 *     restoreSiteCategories 迁回原类目并删除已空的新建类目；
 *   - 走仓储写方法（repo.run + 事务），sites 的 UPDATE 触发器递增
 *     data_version，快照缓存随之失效——不裸 SQL、不手工改版本号。
 */
import type { Repository } from "../repository.ts";
import { canonicalizeUrl, registryId } from "@navhub/core";
import { NON_REGISTRY_TAIL_BASE } from "./category-sort.ts";

export interface CategoryAlignEntry {
  id: string;
  url: string;
  rootSlug: string;
  rootTitle: string;
  leafSlug: string;
  leafTitle: string;
}

export interface CategoryAlignRollbackRow {
  id: string;
  categoryId: string | null;
}

export interface CategoryAlignSnapshot {
  rows: CategoryAlignRollbackRow[];
  createdCategoryIds: string[];
}

export interface CategoryAlignResult {
  matchedById: number;
  matchedByUrl: number;
  /** 真正迁了类目的站数 */
  moved: number;
  /** 已在目标类目、未写的站数 */
  alreadyAligned: number;
  /** 本次新建的类目 id（权威树补齐或手工创建） */
  createdCategoryIds: string[];
  /** 数据文件里没匹配上任何库内站的条目 id */
  unmatchedEntryIds: string[];
  /** 目标为一级根而跳过的条目 id（站点归属边界） */
  skippedRootTargets: string[];
  /** 写前快照（被迁站旧 category_id + 新建类目 id）；restoreSiteCategories 的输入 */
  rollback: CategoryAlignSnapshot;
}

interface SiteRow {
  id: string;
  url: string;
  categoryId: string | null;
}

interface CategoryRow {
  id: string;
  slug: string;
  parentId: string | null;
}

// 全量取类目 id / slug / 父级（对齐解析用）
async function loadCategories(repo: Repository): Promise<CategoryRow[]> {
  const rows = (await repo.raw("SELECT id, slug, parent_id FROM categories")) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    slug: r.slug == null ? "" : String(r.slug),
    parentId: r.parent_id == null ? null : String(r.parent_id),
  }));
}

// 按 slug 解析目标类目：先按 registryId 匹配 id，再按 slug 忽略大小写匹配
function resolveCategory(cats: CategoryRow[], slug: string): CategoryRow | undefined {
  const byRegId = cats.find((c) => c.id === registryId(slug));
  if (byRegId) return byRegId;
  return cats.find((c) => c.slug.toLowerCase() === slug.toLowerCase());
}

/** 把种子站迁回策展类目：id 优先、规范化 URL 次之匹配；只写 category_id；目标为根时跳过；已对齐不写；返回回滚快照。 */
export async function alignSiteCategories(
  repo: Repository,
  entries: CategoryAlignEntry[],
): Promise<CategoryAlignResult> {
  const siteRows = (await repo.raw(
    "SELECT id, url, category_id FROM sites WHERE deleted_at IS NULL",
  )) as Array<Record<string, unknown>>;
  const byId = new Map<string, SiteRow>();
  const byCanonicalUrl = new Map<string, SiteRow>();
  for (const r of siteRows) {
    const cur: SiteRow = {
      id: String(r.id),
      url: String(r.url),
      categoryId: r.category_id == null ? null : String(r.category_id),
    };
    byId.set(cur.id, cur);
    const key = canonicalizeUrl(cur.url);
    if (key && !byCanonicalUrl.has(key)) byCanonicalUrl.set(key, cur);
  }

  let cats = await loadCategories(repo);
  const knownCatIds = new Set(cats.map((c) => c.id));
  const createdCategoryIds: string[] = [];
// 刷新类目缓存并记下本次新建的类目 id（供回滚快照）
  const noteCreated = async () => {
    cats = await loadCategories(repo);
    for (const c of cats) {
      if (!knownCatIds.has(c.id)) {
        knownCatIds.add(c.id);
        createdCategoryIds.push(c.id);
      }
    }
  };

  const result: CategoryAlignResult = {
    matchedById: 0,
    matchedByUrl: 0,
    moved: 0,
    alreadyAligned: 0,
    createdCategoryIds,
    unmatchedEntryIds: [],
    skippedRootTargets: [],
    rollback: { rows: [], createdCategoryIds },
  };
  const updates: Array<{ site: SiteRow; targetId: string }> = [];
  const claimed = new Set<string>();

  for (const entry of entries) {
    let site = byId.get(entry.id);
    let via: "id" | "url" = "id";
    if (!site || claimed.has(site.id)) {
      const key = canonicalizeUrl(entry.url ?? "");
      const byUrl = key ? byCanonicalUrl.get(key) : undefined;
      if (byUrl && !claimed.has(byUrl.id)) {
        site = byUrl;
        via = "url";
      } else {
        site = undefined;
      }
    }
    if (!site) {
      result.unmatchedEntryIds.push(entry.id);
      continue;
    }
    claimed.add(site.id);
    if (via === "id") result.matchedById++;
    else result.matchedByUrl++;

    let target = resolveCategory(cats, entry.leafSlug);
    if (!target) {
      // 权威树补齐（含父级）；非注册表 slug 补齐返回 null，走手工创建
      const ensured = await repo.ensureRegistryCategory(entry.leafSlug);
      await noteCreated();
      target = ensured ? resolveCategory(cats, entry.leafSlug) : undefined;
      if (!target) {
        let root = resolveCategory(cats, entry.rootSlug);
        if (!root) {
          const createdRoot = await repo.createCategory({
            id: registryId(entry.rootSlug),
            title: entry.rootTitle || entry.rootSlug,
            slug: entry.rootSlug,
            parentId: null,
            sort: NON_REGISTRY_TAIL_BASE + createdCategoryIds.length + 1,
          });
          await noteCreated();
          root = { id: createdRoot.id, slug: entry.rootSlug, parentId: null };
        }
        const createdLeaf = await repo.createCategory({
          id: registryId(entry.leafSlug),
          title: entry.leafTitle || entry.leafSlug,
          slug: entry.leafSlug,
          parentId: root.id,
          sort: NON_REGISTRY_TAIL_BASE + createdCategoryIds.length + 1,
        });
        await noteCreated();
        target = { id: createdLeaf.id, slug: entry.leafSlug, parentId: root.id };
      }
    }

    if (site.categoryId === target.id) {
      result.alreadyAligned++;
      continue;
    }
    // 站点归属边界：目标为一级根时不迁站（根直挂种子站当前为 0，此为守卫）
    if (target.parentId == null) {
      result.skippedRootTargets.push(entry.id);
      continue;
    }
    updates.push({ site, targetId: target.id });
  }

  if (updates.length === 0) return result;
  result.rollback.rows = updates.map(({ site }) => ({ id: site.id, categoryId: site.categoryId }));
  // 分类归属是对对外内容（详情面包屑/分类页成员），同事务 bump updated_at
  // 推进 sitemap lastmod（写纪律见 site-updated-at-discipline.test.ts）。
  const now = Date.now();
  await repo.withTransaction(async () => {
    for (const { site, targetId } of updates) {
      await repo.run("UPDATE sites SET category_id = ?, updated_at = ? WHERE id = ?", [targetId, now, site.id]);
    }
  });
  result.moved = updates.length;
  return result;
}

/** 按回滚快照迁回原类目，并删除已空的新建类目（逆序：叶先于根）。 */
export async function restoreSiteCategories(repo: Repository, snapshot: CategoryAlignSnapshot): Promise<number> {
  if (snapshot.rows.length > 0) {
    const now = Date.now();
    await repo.withTransaction(async () => {
      for (const row of snapshot.rows) {
        await repo.run("UPDATE sites SET category_id = ?, updated_at = ? WHERE id = ?", [row.categoryId, now, row.id]);
      }
    });
  }
  for (const catId of [...snapshot.createdCategoryIds].reverse()) {
    const sites = (await repo.raw("SELECT COUNT(*) AS c FROM sites WHERE category_id = ?", [catId])) as Array<Record<string, unknown>>;
    const children = (await repo.raw("SELECT COUNT(*) AS c FROM categories WHERE parent_id = ?", [catId])) as Array<Record<string, unknown>>;
    if (Number(sites[0]?.c ?? 0) === 0 && Number(children[0]?.c ?? 0) === 0) {
      await repo.run("DELETE FROM categories WHERE id = ?", [catId]);
    }
  }
  return snapshot.rows.length;
}

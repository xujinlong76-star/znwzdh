/**
 * 权威树播种（方案 §5.2）。
 *
 * registry 是封闭集合，库里的 categories 行只是它的一份可重建投影。所以
 * 「库里缺某个 registry 条目」必须能自愈，而不是把站点扔进未分类——
 * 「表面安装成功、实际归类丢失」正是 962 条回收站站点的起点。
 *
 * 播种行一律 `source = 'registry'`：启动清扫（`plugin:%` 口径）与插件卸载
 * （`plugin:<slug>` 精确）都吃不到它们，这就是安装不再造 `plugin:*` 类目行之后
 * 反噬路径自动消失的原因，不需要额外的显式跳过守卫。
 */
import type { Repository } from "../repository.ts";
import { REGISTRY_BY_SLUG, UNCATEGORIZED_SLUG, registryId, type Category, type RegistryCategory } from "@navhub/core";

export interface RegistrySeedCounters {
  created: number;
  patched: number;
}

/**
 * 父级分叉（2026-12-29 可观测守卫）：注册表有父级、库内父级 slug 也在
 * 注册表里但与注册表父级不一致。人工父级归人管、播种不自动搬，
 * 但必须报出来——此前分叉不进任何日志/返回值，生产 12 新闻叶挂
 * content-creation 致 sitemap news 子片只剩 general-search，
 * 只能靠人工 curl 发现、三轮重复排查（docs/SITE-CATEGORY-TREE §5）。
 */
export interface CategoryParentFork {
  slug: string;
  registryParent: string;
  dbParent: string;
}

/** 只补空、不覆盖：人工改过的标题归人管，registry 只填它负责且库里为空的那些字段 */
type RegistryPatch = Partial<Pick<Category, "titleEn" | "icon" | "description" | "altLabels" | "sort" | "slug">>;

/**
 * 两边都必须是「registry 有值、库里没有」才补：
 * 只判空会让每次启动都把 215 个叶子重写一遍（updated_at 全表漂，幂等口径也废了）。
 */
function missingPatch(existing: Category, entry: RegistryCategory): RegistryPatch {
  const patch: RegistryPatch = {};
  if (!existing.titleEn && entry.titleEn) patch.titleEn = entry.titleEn;
  if (!existing.icon && entry.icon) patch.icon = entry.icon;
  if (!existing.description && entry.description) patch.description = entry.description;
  if ((existing.altLabels?.length ?? 0) === 0 && entry.altLabels.length > 0) patch.altLabels = entry.altLabels;
  // 叶子 sort 从 1 起、根从 1–14，0 就是「没排过」
  if (!existing.sort && entry.sort) patch.sort = entry.sort;
  return patch;
}

/** 确保注册表里某 slug 的类目存在：缺失则递归建父级再建自身，已存在只补缺失字段；返回类目或 null（注册表外）。 */
async function ensureOne(
  repo: Repository,
  slug: string,
  counters: RegistrySeedCounters,
): Promise<Category | null> {
  const entry = REGISTRY_BY_SLUG.get((slug ?? "").trim().toLowerCase());
  if (!entry) return null;

  let parentId: string | null = null;
  if (entry.parentSlug) {
    const parent = await ensureOne(repo, entry.parentSlug, counters);
    if (!parent) return null;
    parentId = parent.id;
  }

  const existing = await repo.getCategoryBySlug(entry.slug);
  if (existing) {
    const patch = missingPatch(existing, entry);
    if (Object.keys(patch).length === 0) return existing;
    await repo.updateCategory(existing.id, patch);
    counters.patched++;
    return await repo.getCategory(existing.id);
  }

  // 同父同名行已存在（重名是 slug 之前的历史形态）：复用它，绝不新建第二个同名行
  const clashRows = parentId
    ? await repo.raw("SELECT id FROM categories WHERE parent_id = ? AND title = ? LIMIT 1", [parentId, entry.title])
    : await repo.raw("SELECT id FROM categories WHERE parent_id IS NULL AND title = ? LIMIT 1", [entry.title]);
  const reused = clashRows[0] ? await repo.getCategory(String(clashRows[0].id)) : null;
  if (reused) {
    const patch = missingPatch(reused, entry);
    // slug 是 URL 资产，必须与 registry 一致；被别人占了就维持原状（P3 迁移负责收敛）
    if (!reused.slug) {
      const taken = await repo.raw("SELECT id FROM categories WHERE slug = ? LIMIT 1", [entry.slug]);
      if (!taken[0]) patch.slug = entry.slug;
    }
    if (Object.keys(patch).length === 0) return reused;
    await repo.updateCategory(reused.id, patch);
    counters.patched++;
    return await repo.getCategory(reused.id);
  }

  try {
    const created = await repo.createCategory({
      id: registryId(entry.slug),
      slug: entry.slug,
      title: entry.title,
      titleEn: entry.titleEn,
      icon: entry.icon,
      description: entry.description,
      parentId,
      sort: entry.sort,
      source: "registry",
      altLabels: entry.altLabels,
    });
    counters.created++;
    return created;
  } catch (err) {
    // 不静默：播种失败会让这批站点落未分类，必须留下一行能看见的日志
    console.error(`[registry] 播种类目「${entry.title}」(${entry.slug}) 失败：`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** 解析并补齐单个 registry 条目（含其父级）；slug 不在权威树里返回 null */
export async function ensureRegistryCategory(repo: Repository, slug: string): Promise<Category | null> {
  return ensureOne(repo, slug, { created: 0, patched: 0 });
}

/**
 * 收敛已删根（2026-12-07，19→14 合并的未竟部分，DP-05）。
 *
 * 播种以前只加不删：库里已有的旧根行与旧父级永远留在库里，迁移的删根守卫
 * 又被 47 叶挡住、恒不命中——两条路都到不了 14 根。本函数只收敛
 * 「注册表已经不要」的东西，且全部幂等、可重复跑：
 * 1. 叶子：行在注册表里、但父级行已不在注册表里（即被并根的叶子）→ 按
 *    注册表父级搬（repo.moveCategory，anchor 前缀一并重写）；
 *    父级仍在注册表里的行一律不动（人工父级调整归人管，见
 *    docs/SITE-CATEGORY-TREE-2026-12-02.md §5 登记的实况差异）。
 * 2. 根：source='registry'、无父级、slug 不在注册表里 → 0 子类、0 站点
 *    引用、0 related/remap 引用时才删（与迁移 deleteEmptyRoot 同守卫）。
 * 未分类兜底（source='system'）与人工来源行一律不动。
 */
async function deleteStaleRoot(repo: Repository, id: string): Promise<boolean> {
  // category_remaps 引用：表不存在的老库直接跳过这项守卫
  try {
    const remaps = await repo.raw(
      "SELECT 1 FROM category_remaps WHERE old_id = ? OR new_leaf_id = ? LIMIT 1",
      [id, id],
    );
    if (remaps[0]) return false;
  } catch {
    // 表不存在：无此引用，继续
  }
  await repo.run(
    `DELETE FROM categories WHERE id = ?
       AND parent_id IS NULL
       AND source = 'registry'
       AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.parent_id = categories.id)
       AND NOT EXISTS (SELECT 1 FROM sites s WHERE s.category_id = categories.id OR s.sub_category_id = categories.id)
       AND NOT EXISTS (SELECT 1 FROM categories c2 WHERE c2.related_categories LIKE ?)`,
    [id, `%"${id}"%`],
  );
  return (await repo.getCategory(id)) === null;
}

async function convergeRemovedRoots(
  repo: Repository,
): Promise<{ moved: number; removedRoots: string[]; failed: string[]; parentForks: CategoryParentFork[] }> {
  const all = await repo.listCategories();
  const byId = new Map(all.map((c) => [c.id, c]));
  let moved = 0;
  const removedRoots: string[] = [];
  const failed: string[] = [];
  const parentForks: CategoryParentFork[] = [];
  for (const row of all) {
    if (row.source !== "registry") continue;
    const slug = (row.slug ?? "").trim().toLowerCase();
    if (!slug) continue;
    const entry = REGISTRY_BY_SLUG.get(slug);
    if (entry?.parentSlug) {
      const parent = row.parentId ? byId.get(row.parentId) : undefined;
      const parentSlug = parent ? (parent.slug ?? "").trim().toLowerCase() : "";
      // 父级在注册表内但不是注册表父级：人工分叉，只报告不自动搬
      if (parentSlug && REGISTRY_BY_SLUG.has(parentSlug) && parentSlug !== entry.parentSlug) {
        parentForks.push({ slug, registryParent: entry.parentSlug, dbParent: parentSlug });
      }
      if (parentSlug && !REGISTRY_BY_SLUG.has(parentSlug) && row.parentId !== registryId(entry.parentSlug)) {
        try {
          await repo.moveCategory(row.id, registryId(entry.parentSlug));
          moved++;
        } catch (err) {
          console.error(`[registry] 收敛搬叶「${row.title}」(${slug}) 失败：`, err instanceof Error ? err.message : err);
          failed.push(slug);
        }
      }
      continue;
    }
    if (!entry && !row.parentId && slug !== UNCATEGORIZED_SLUG) {
      try {
        if (await deleteStaleRoot(repo, row.id)) removedRoots.push(slug);
      } catch (err) {
        console.error(`[registry] 收敛删根「${row.title}」(${slug}) 失败：`, err instanceof Error ? err.message : err);
        failed.push(slug);
      }
    }
  }
  return { moved, removedRoots, failed, parentForks };
}

/** 全量播种（幂等，可重复跑）；REGISTRY_BY_SLUG 的插入顺序就是「先根后叶」，父级天然先建 */
export async function seedCategoryRegistry(
  repo: Repository,
): Promise<{ total: number; created: number; patched: number; failed: string[]; moved: number; removedRoots: string[]; parentForks: CategoryParentFork[] }> {
  const counters: RegistrySeedCounters = { created: 0, patched: 0 };
  const failed: string[] = [];
  let total = 0;
  for (const slug of REGISTRY_BY_SLUG.keys()) {
    total++;
    if (!(await ensureOne(repo, slug, counters))) failed.push(slug);
  }
  const convergence = await convergeRemovedRoots(repo);
  return {
    total,
    created: counters.created,
    patched: counters.patched,
    failed: [...failed, ...convergence.failed],
    moved: convergence.moved,
    removedRoots: convergence.removedRoots,
    parentForks: convergence.parentForks,
  };
}

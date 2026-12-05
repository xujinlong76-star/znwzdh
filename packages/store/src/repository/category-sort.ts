/**
 * 分类排序回填（分类与知名度数据线，2026-12-02）。
 *
 * 背景：categories.sort 历史上混着三套量纲——注册表播种写叶子 1..n/根 1..19、
 * 基线导入写全局递增计数、手工调整写任意值；快照投影按 sort ASC 排，
 * 量纲不一致时根与叶、叶与叶之间的相对顺序全靠巧合。
 *
 * 本模块把注册表类目（id=reg-<slug> 或 slug 命中注册表）的 sort 统一成
 * 单量纲：根 = 注册表根 sort × 1000，叶 = 根量纲 + 叶声明序（1 起）。
 * 注册表是顺序的事实源（根 sort 即 L1 展示序、叶声明序即 L2 聚合序），
 * 本回填只是把这份顺序物化进库，供快照投影与管理台消费。
 *
 * 契约（与 popularity 回填同口径）：
 *   - 只写 categories.sort 一列；注册表类目写单量纲目标；
 *   - 非注册表类目（用户/插件/历史遗留，如未分类 sort=999、已合并删除的
 *     ui-assets sort=2）推到尾量纲（2026-12-02 全集线）：小值 sort 在单量纲
 *     下会排到注册表根（1000 起）之前，相对序全靠巧合；尾量纲从 1,000,001
 *     起按现相对序（sort、id）顺序赋值，彼此相对序不变。目标匹配落空的
 *     同 slug 重复行同样按非注册表处理；
 *   - 幂等：值已一致的行不写，changed 只数真变化，重放 changed=0；
 *   - 写前捕获将被改动行的旧 sort 作为回滚快照，restoreCategorySortOrder 可恢复；
 *   - 走仓储写方法（repo.run + 事务），categories 的写路径递增 data_version，
 *     快照缓存随之失效——不裸 SQL、不手工改版本号。
 */
import type { Repository } from "../repository.ts";
import { CATEGORY_REGISTRY_ROOTS, registryId } from "@navhub/core";

export interface CategorySortTarget {
  slug: string;
  sort: number;
}

export interface CategorySortRollbackRow {
  id: string;
  sort: number;
}

export interface CategorySortApplyResult {
  /** 真正写了的行数（值已一致的行不计；含尾量纲行） */
  changed: number;
  /** 其中被推到尾量纲的非注册表类目行数 */
  tailAdjusted: number;
  /** 目标里没匹配上任何库内类目的 slug */
  unmatchedSlugs: string[];
  /** 写前旧值快照（仅含将被改动的行）；restoreCategorySortOrder 的输入 */
  rollback: CategorySortRollbackRow[];
}

/** 非注册表类目尾量纲基数：注册表量纲上限为根 sort×1000+叶序（≤约 19025），
 *  尾量纲取 1,000,001 起，与注册表量纲留足间隔。 */
export const NON_REGISTRY_TAIL_BASE = 1_000_000;

/** 单量纲目标：根 = 根 sort × 1000；叶 = 根量纲 + 叶声明序（1 起）。 */
export function registryCategorySortTargets(): CategorySortTarget[] {
  const targets: CategorySortTarget[] = [];
  for (const root of CATEGORY_REGISTRY_ROOTS) {
    const rootSort = root.sort * 1000;
    targets.push({ slug: root.slug, sort: rootSort });
    root.leaves.forEach((leaf, i) => {
      targets.push({ slug: leaf.slug, sort: rootSort + i + 1 });
    });
  }
  return targets;
}

/** 按注册表目标写回类目 sort：按 id / slug 匹配、已声明不重写，缺失 slug 记入 unmatched，非注册表类目推尾并保持相对序；返回改动数与回滚快照。 */
export async function applyCategorySortOrder(
  repo: Repository,
  targets: CategorySortTarget[] = registryCategorySortTargets(),
): Promise<CategorySortApplyResult> {
  const rows = (await repo.raw("SELECT id, slug, sort FROM categories")) as Array<Record<string, unknown>>;
  const byId = new Map<string, { id: string; sort: number }>();
  const bySlug = new Map<string, { id: string; sort: number }>();
  for (const r of rows) {
    const cur = { id: String(r.id), sort: Number(r.sort ?? 0) };
    byId.set(cur.id, cur);
    if (r.slug != null && String(r.slug) !== "") bySlug.set(String(r.slug).toLowerCase(), cur);
  }

  const result: CategorySortApplyResult = { changed: 0, tailAdjusted: 0, unmatchedSlugs: [], rollback: [] };
  const updates: Array<{ id: string; sort: number }> = [];
  const claimed = new Set<string>();
  for (const target of targets) {
    const cur = byId.get(registryId(target.slug)) ?? bySlug.get(target.slug.toLowerCase());
    if (!cur || claimed.has(cur.id)) {
      result.unmatchedSlugs.push(target.slug);
      continue;
    }
    claimed.add(cur.id);
    if (cur.sort !== target.sort) {
      updates.push({ id: cur.id, sort: target.sort });
      result.rollback.push({ id: cur.id, sort: cur.sort });
    }
  }

  // 非注册表类目推到尾量纲：按现相对序（sort、id）顺序赋值，相对序不变。
  const nonRegistry = [...byId.values()]
    .filter((cur) => !claimed.has(cur.id))
    .sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  nonRegistry.forEach((cur, i) => {
    const tailSort = NON_REGISTRY_TAIL_BASE + i + 1;
    if (cur.sort !== tailSort) {
      updates.push({ id: cur.id, sort: tailSort });
      result.rollback.push({ id: cur.id, sort: cur.sort });
      result.tailAdjusted++;
    }
  });

  if (updates.length === 0) return result;
  await repo.withTransaction(async () => {
    for (const u of updates) {
      await repo.run("UPDATE categories SET sort = ? WHERE id = ?", [u.sort, u.id]);
    }
  });
  result.changed = updates.length;
  return result;
}

/** 按回滚快照恢复 categories.sort（幂等：写回同值无副作用）。 */
export async function restoreCategorySortOrder(
  repo: Repository,
  rollback: CategorySortRollbackRow[],
): Promise<number> {
  if (rollback.length === 0) return 0;
  await repo.withTransaction(async () => {
    for (const row of rollback) {
      await repo.run("UPDATE categories SET sort = ? WHERE id = ?", [row.sort, row.id]);
    }
  });
  return rollback.length;
}

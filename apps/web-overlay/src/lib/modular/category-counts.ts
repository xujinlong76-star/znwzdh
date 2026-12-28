/**
 * 首屏「这个分类有多少站点」的展示口径（纯函数，可单测）。
 *
 * 规则（2026-12-29 计数单一源，取代 A-10 双口径与 2026-12-18 的树口径）：
 * 展示计数只认中枢 active 计数 Map（`/api/categories/counts`，与分类页/
 * /sites/sitemap 门槛同源；一级根为后代聚合值、子分类为原始值，组装见
 * app/page.tsx 的 loadDirectoryLinks）。侧栏/快捷条/传统浏览区块头/目录带
 * 全部经 resolveCategoryDisplayCount 读这份 Map。
 *
 * 为什么不能数导航树：树条目根本没有 status 字段（types/navigation.ts 无
 * 此字段，data-loader 白名单重建时丢弃），isCountableSiteItem 的「status
 * 缺失视为在架」兜底对全树恒真，broken/pending 只要 enabled 就被树计数。
 * 2026-12-18 的修复只改算式、没把 status 送进树，公网至今同屏两套数字
 * （AI 工具侧栏/快捷条 1294 vs 目录带 1274）。树计数（countCategorySites）
 * 因此只保留两个职责：中枢取数失败（Map 为空）或分类不在中枢（如 DIY
 * 自建分类）时的回退；以及占位高度/展开等功能性估算。
 *
 * 次级不一致（另单治本）：卡片本身仍按树渲染，标 1274 的分类展开可能数出
 * 更多卡片；下架 broken 站是产品裁定，不在计数修复里顺手改可见性。
 */
import { countCountableItems } from '../site-counts'
export interface CountableCategory {
  items?: unknown[] | null;
  subCategories?: Array<{ items?: unknown[] | null; totalCount?: number }> | null;
  /**
   * 显式站点总数（首页 flight 分片的索引占位用，见 lib/modular/category-index.ts）。
   * 仅当分类没有任何已加载的条目时才采用：已加载的分类以 items 实测为准，
   * 避免总数与实际条目脱节。数据管线不写该字段，真实分类上它恒为 undefined。
   */
  totalCount?: number;
  /** 预览裁剪标记（trimInitialCategory）：仅此时 totalCount 可覆盖实到条目计数。 */
  previewTrimmed?: boolean;
}

/**
 * 导航树条目数（回退/功能性估算用，不是展示口径，见文件头）：
 * 一个分类的可见站点数 = 直接挂在分类下的条目 + 各子分类的条目。
 *
 * 索引占位（首页 flight 分片，见 lib/modular/category-index.ts）：
 * 没有任何已加载条目时以 totalCount 为准——占位的直接条目数
 * （总数 - 各子分类数）无法从 items 读出，必须用总数本身。
 * 已加载的分类恒以 items 实测为准（数据管线不写 totalCount）。
 */
export function countCategorySites(category: CountableCategory | undefined): number {
  if (!category) return 0;
  const direct = countCountableItems(category.items);
  let nested = 0;
  for (const sub of category.subCategories ?? []) {
    nested += countCountableItems(sub.items);
  }
  // 没有任何已加载条目：索引占位，直接返回显式总数。已加载但全为
  // broken/pending 时 countable=0 是真实计数，不得回退 totalCount。
  const loaded =
    (category.items?.length ?? 0) +
    (category.subCategories ?? []).reduce((acc, sub) => acc + (sub.items?.length ?? 0), 0);
  if (loaded === 0 && typeof category.totalCount === 'number') {
    return category.totalCount;
  }
  // 预览裁剪 partial 态（trimInitialCategory）：实到条目少于真实总数，
  // 展示计数认 totalCount，不因裁剪缩水。全量取回后 totalCount 不再
  // 随数据下发，回到 items 实测口径。
  if (category.previewTrimmed && typeof category.totalCount === 'number' && category.totalCount > direct + nested) {
    return category.totalCount;
  }
  // 混合态（不应出现，仅防御）：子分类只有 totalCount 时按它补齐。
  let total = direct + nested;
  for (const sub of category.subCategories ?? []) {
    if (!Array.isArray(sub.items) && typeof sub.totalCount === 'number') {
      total += sub.totalCount;
    }
  }
  return total;
}

/**
 * 截断态分区高度估算（P1-7）：懒挂载占位块应与真实截断渲染等高，否则滚动/锚点跳动。
 *
 * 旧公式按 min(count, 6) 封顶（最多 2 行、288px），与真实截断高度（每组 4 张卡、
 * 多子组可达数千 px）脱节。本函数按真实截断态算：每组只取 min(组内条目, limit) 张卡，
 * 3 列排布，行高 120px，另计分区头 48px 与每组头 36px；上限 3200px、下限 140px。
 * limit <= 0 表示不限制（全量渲染），此时仍按全量计但受上限钳制。
 */
export function estimateTruncatedSectionHeight(
  category: CountableCategory | undefined,
  limit: number,
): number {
  if (!category) return 140;
  const cap = Number.isFinite(limit) && limit > 0 ? limit : Number.POSITIVE_INFINITY;
  const groups: number[] = [];
  const direct = category.items?.length ?? 0;
  if (direct > 0) {
    groups.push(direct);
  } else if (typeof category.totalCount === 'number' && category.totalCount > 0) {
    // 索引占位：直接条目数 = 总数 - 各子分类数（总数含直接条目）。
    const subTotal = (category.subCategories ?? []).reduce(
      (acc, sub) => acc + (typeof sub.totalCount === 'number' ? sub.totalCount : (sub.items?.length ?? 0)),
      0,
    );
    const directCount = category.totalCount - subTotal;
    if (directCount > 0) groups.push(directCount);
  }
  for (const sub of category.subCategories ?? []) {
    const n = sub.items?.length ?? (typeof sub.totalCount === 'number' ? sub.totalCount : 0);
    if (n > 0) groups.push(n);
  }
  if (groups.length === 0) return 140;
  let truncatedCards = 0;
  for (const n of groups) truncatedCards += Math.min(n, cap);
  const rows = Math.max(1, Math.ceil(truncatedCards / 3));
  const height = 48 + rows * 120 + groups.length * 36;
  return Math.min(3200, Math.max(140, height));
}

/**
 * 中枢 active 展示计数：分类 id → 站点数（一级根为后代聚合、子分类为原始值）。
 * 服务端组装后随 flight 下发（app/page.tsx），中枢取数失败时为空对象。
 */
export type HubCategoryCounts = Readonly<Record<string, number>>

/**
 * 单一展示口径取数：中枢 Map 里有该分类就用中枢数（0 也是真实计数，
 * 不回退——旧 buildPillCounts 的「0 回退树数」正是双口径残留）；
 * Map 为空（中枢失败）或分类不在中枢（DIY 自建等）才回退树计数。
 */
export function resolveCategoryDisplayCount(
  categoryId: string,
  hubCounts: HubCategoryCounts | null | undefined,
  treeCount: number,
): number {
  if (hubCounts && Object.prototype.hasOwnProperty.call(hubCounts, categoryId)) {
    const value = hubCounts[categoryId]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return treeCount
}

/**
 * 一批分类的展示计数（目录带胶囊/快捷条等按 id 查表处共用）：
 * 每项都走 resolveCategoryDisplayCount，中枢优先、树数仅回退。
 */
export function buildCategoryDisplayCounts(
  categories: ReadonlyArray<{ id: string }>,
  hubCounts: HubCategoryCounts | null | undefined,
  treeSiteCounts: ReadonlyMap<string, number>,
): Map<string, number> {
  const map = new Map<string, number>()
  for (const category of categories) {
    map.set(
      category.id,
      resolveCategoryDisplayCount(category.id, hubCounts, treeSiteCounts.get(category.id) ?? 0),
    )
  }
  return map
}

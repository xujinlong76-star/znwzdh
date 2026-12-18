/**
 * 首屏「这个分类有多少站点」的唯一算式（纯函数，可单测）。
 *
 * 为什么要有这个文件：同一个分类在首屏出现过两套数字——吸顶快捷直达轨与分类区块头
 * 把导航树里看得见的条目相加（口径 = 树：启用且 status ∈ {active, broken}），
 * 而站内目录带的数字取自中枢 `/api/categories/counts`（口径 = active 且子树聚合，
 * 不含坏链）。两个平面各自都对，但并排显示就是「AI 工具 215」与「AI 工具 332」
 * 同时出现在一屏，用户只能理解成数字不可信。
 *
 * 规则（2026-12-18 计数单一源，取代 A-10 双口径）：全站展示计数只认
 * active 在架口径（lib/site-counts.isCountableSiteItem）。区块头/快捷轨/
 * 目录带/图谱//sites 同一算式，broken/pending 不计入任何展示总数；
 * 中枢 active 计数（buildPillCounts）与树计数同口径、只作同值互证与
 * 收录页 404 门槛。公网实测差额（AI 1294 vs 1277、图谱 6832 vs
 * /sites 6779）正是 broken+pending 混入树口径所致。
 */
import { countCountableItems } from '../site-counts'
export interface CountableCategory {
  items?: unknown[] | null;
  subCategories?: Array<{ items?: unknown[] | null; totalCount?: number }> | null;
  /**
   * 显式站点总数（首页 flight 分片的索引占位与首屏局部预览用，见 lib/modular/category-index.ts）。
   * 仅当分类为索引占位（无条目）或显式标记 `partial: true`（首屏按组截断）时采用；
   * 已加载的全量分类（`partial` 缺省/false）恒以 items 实测为准，避免总数与实际条目脱节。
   */
  totalCount?: number;
  /** 首屏二级分片按组截断标记：true 时以 totalCount / subCategories[].totalCount 为真实站点数。 */
  partial?: boolean;
}

/**
 * 一个分类的可见站点数 = 直接挂在分类下的条目 + 各子分类的条目。
 *
 * 索引占位或首屏按组截断预览（`partial: true`）：以 `totalCount` 为准，
 * 保证局部预览阶段与占位阶段的数字与全量分类一致；
 * 已加载的全量分类恒以 items 实测为准（数据管线不写 partial）。
 */
export function countCategorySites(category: CountableCategory | undefined): number {
  if (!category) return 0;
  if (category.partial === true && typeof category.totalCount === 'number') {
    return category.totalCount;
  }
  const direct = category.items?.length ?? 0;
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
  const isPartial = category.partial === true;
  const direct = category.items?.length ?? 0;
  if (isPartial && typeof category.totalCount === 'number' && category.totalCount > 0) {
    const subTotal = (category.subCategories ?? []).reduce(
      (acc, sub) => acc + (typeof sub.totalCount === 'number' ? sub.totalCount : (sub.items?.length ?? 0)),
      0,
    );
    const directCount = Math.max(direct, category.totalCount - subTotal);
    if (directCount > 0) groups.push(directCount);
  } else if (direct > 0) {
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
    const n = isPartial
      ? Math.max(sub.items?.length ?? 0, typeof sub.totalCount === 'number' ? sub.totalCount : 0)
      : (sub.items?.length ?? (typeof sub.totalCount === 'number' ? sub.totalCount : 0));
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
 * 目录带胶囊计数（A-10）：中枢 active 口径优先（与分类页同源），
 * 中枢计数缺失（0）时回退本页树口径。纯函数，可单测。
 */
export function buildPillCounts(
  links: ReadonlyArray<{ id: string; count: number }>,
  treeSiteCounts: ReadonlyMap<string, number>,
): Map<string, number> {
  const map = new Map<string, number>()
  for (const link of links) {
    map.set(link.id, link.count > 0 ? link.count : (treeSiteCounts.get(link.id) ?? 0))
  }
  return map
}

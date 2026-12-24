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
   * 显式站点总数（首页 flight 分片的索引占位用，见 lib/modular/category-index.ts）。
   * 仅当分类没有任何已加载的条目时才采用：已加载的分类以 items 实测为准，
   * 避免总数与实际条目脱节。数据管线不写该字段，真实分类上它恒为 undefined。
   */
  totalCount?: number;
  /** 预览裁剪标记（trimInitialCategory）：仅此时 totalCount 可覆盖实到条目计数。 */
  previewTrimmed?: boolean;
}

/**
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
 * 子分类展示计数单源（与 countCategorySites / 分类页 active 口径一致）。
 * - 父分类处于预览裁剪 partial 态（previewTrimmed=true）时，sub.items 已被裁至上限，
 *   必须以服务端写入的 sub.totalCount 为准，禁止把裁剪数组长度冒充真实站点数；
 * - 完整态优先数 active 在架条目（broken/pending/disabled 不计入）；
 * - 索引占位（sub.items === undefined）退回 sub.totalCount。
 */
export function countSubCategorySites(
  sub: { items?: unknown[] | null; totalCount?: number } | undefined,
  parentPreviewTrimmed = false,
): number {
  if (!sub) return 0;
  if (parentPreviewTrimmed && typeof sub.totalCount === 'number') {
    return sub.totalCount;
  }
  if (Array.isArray(sub.items)) {
    return countCountableItems(sub.items);
  }
  return typeof sub.totalCount === 'number' ? sub.totalCount : 0;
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

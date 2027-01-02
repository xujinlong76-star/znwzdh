// 精选专题互动的纯逻辑：收藏整部合集、订阅更新、逛站进度。
// 仅操作本地存储键名与纯数据，不直接读写浏览器存储，便于单测。

export const FAVORITE_COLLECTIONS_KEY = "navhub_favorite_collections";
export const SUBSCRIBED_COLLECTIONS_KEY = "navhub_subscribed_collections";

// 精选合集已逛记录的存储键：按合集 slug 区分
export function visitedCollectionKey(slug: string): string {
  return `navhub_collection_visited:${slug}`;
}

// 存档条数上限：防超长数组拖慢渲染期 includes/Set 构建
const MAX_SLUG_LIST_ENTRIES = 10_000;
// 单条 slug/站点 id 长度上限：超长必为脏数据，不进状态
const MAX_SLUG_LENGTH = 512;

// 解析本机存的 slug 列表：空值、解析失败或非数组返回空数组；
// 元素只认非空字符串并去重（保序），脏元素（数字/空串/超长）逐条跳过，
// 不让旧版本或被篡改的存档虚高收藏/订阅/已逛/打卡计数。
export function parseSlugList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of value.slice(0, MAX_SLUG_LIST_ENTRIES)) {
      if (typeof item !== "string" || item.trim().length === 0 || item.length > MAX_SLUG_LENGTH) continue;
      if (seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
    return out;
  } catch {
    return [];
  }
}

// 切换 slug 在列表中的有无：已在则移除，否则追加
export function toggleSlug(list: string[], slug: string): string[] {
  return list.includes(slug) ? list.filter((item) => item !== slug) : [...list, slug];
}

// 把站点 id 记为已逛：已在列表中时原样返回，否则追加
export function markVisited(visited: string[], siteId: string): string[] {
  return visited.includes(siteId) ? visited : [...visited, siteId];
}

interface VisitProgress {
  visited: number;
  total: number;
  percent: number;
  done: boolean;
}

/**
 * 计算合集逛览进度：已逛数夹取到 [0, total]，百分比四舍五入，总数大于 0 且全部逛完才算 done。
 * @param visitedCount 已逛站点数
 * @param total 站点总数
 * @returns 逛览进度
 */
export function visitedProgress(visitedCount: number, total: number): VisitProgress {
  const totalSafe = Math.max(0, total);
  const visitedSafe = Math.min(Math.max(0, visitedCount), totalSafe);
  const percent = totalSafe === 0 ? 0 : Math.round((visitedSafe / totalSafe) * 100);
  return { visited: visitedSafe, total: totalSafe, percent, done: totalSafe > 0 && visitedSafe === totalSafe };
}

// 逛览进度文案：已逛 X/Y 站
export function visitProgressLabel(progress: VisitProgress): string {
  return `已逛 ${progress.visited}/${progress.total} 站`;
}

/**
 * 合集逛览进度（D2#8 口径）：分母恒为全合集条数（筛选不改变），分子只数
 * 已逛记录与现成员的交集——筛到 1 站不再显示 1/1·100%，已移出合集的
 * 旧记录也不虚高。无合集（成员为空）时进度为 0/0。
 * @param visitedSiteIds 本机已逛站点 id 记录
 * @param memberSiteIds 合集现成员站点 id（全量，未筛选）
 * @returns 逛览进度
 */
export function collectionVisitProgress(
  visitedSiteIds: readonly string[],
  memberSiteIds: readonly string[],
): VisitProgress {
  const members = new Set(memberSiteIds);
  return visitedProgress(
    visitedSiteIds.filter((id) => members.has(id)).length,
    memberSiteIds.length,
  );
}

/**
 * 追剧 ID 迁移（2026-11-30 短剧重构 P1-7 / C 线）：旧 key → dr_ 哈希 id。
 *
 * dr_ 哈希是唯一追剧主键（scripts/adaptDramas.ts 的 makeStableId，
 * canonicalKey = 归一化基础剧名#S季）。迁移只做“整标题匹配”，不自造
 * 第二套季解析逻辑：
 *  - 季信息由标题本身携带：旧条目标题含“第二季 / 3 / 第七季”等后缀时，
 *    与统一 JSON 里同一完整标题的条目整标题匹配，自然落到对应季的 dr_ id；
 *  - 匹配分两档：先归一化标题相等（normalizeDramaTitle），再去掉全部
 *    标点空白后相等（兜住“少夫人来自东北 3”/“少夫人来自东北3”、
 *    《》包裹等写法差异）；两档都不中 = 不迁移、不猜、不编 id；
 *  - 统一 JSON 里标题唯一（161/161），整标题匹配无歧义；两个旧条目
 *    撞同一个 dr_ id 时只迁先建的那条，另一条留旧 key（已有预约→平台
 *    升级逻辑兜底，不静默丢数据）。
 *
 * 迁移范围：平台键（`${platformSiteId}::${归一化剧名}`）与预约键
 * （`reserved::${归一化剧名}`）都可迁。预约态迁到 dr_ 后仍按“无平台”
 * 认作预约态（lib/watchlist 的 isReservedEntry：dr_ 键 + platformSiteId
 * 为空），简报 premieringToday 与预约分区不受影响（服务端 brief.ts 同步
 * 改了同一判定）；WATCHLIST_STORAGE_KEY 不改，不复活旧 key。
 */
import type { UnifiedDrama } from "./drama-unified";
import { isDramaIdKey } from "./drama-unified";
import { normalizeDramaTitle, type WatchEntry } from "./watchlist";

/** 去掉全部标点、空白与书名号，只留字母数字与汉字：写法差异的兜底比对。 */
export function stripTitlePunctuation(title: string): string {
  return normalizeDramaTitle(title).replace(/[^\p{L}\p{N}]+/gu, "");
}

export interface DramaMigrationResult {
  /** 旧 key → 新 dr_ id（可直接交给 useWatchlist.migrateKeys 落盘）。 */
  mapping: Map<string, string>;
  /** 已按 dr_ id 匹配到的旧条目数。 */
  migratedCount: number;
  /** 未匹配到统一 JSON 条目的旧条目（留旧 key，原因逐条可查）。 */
  unmigrated: { key: string; title: string; reason: string }[];
}

/**
 * 纯函数：算出旧条目到 dr_ id 的映射，不读写存储、不改条目其它字段
 * （episode / cadence / priority / premiereDate / 时间戳原样保留，
 * 调用方只换 key）。
 */
export function buildDramaMigration(
  entries: readonly WatchEntry[],
  items: readonly UnifiedDrama[],
): DramaMigrationResult {
  const byNormalized = new Map<string, UnifiedDrama>();
  const byStripped = new Map<string, UnifiedDrama>();
  for (const item of items) {
    const norm = normalizeDramaTitle(item.title);
    if (!byNormalized.has(norm)) byNormalized.set(norm, item);
    const stripped = stripTitlePunctuation(item.title);
    if (stripped && !byStripped.has(stripped)) byStripped.set(stripped, item);
  }

  const mapping = new Map<string, string>();
  const claimed = new Set<string>();
  const unmigrated: DramaMigrationResult["unmigrated"] = [];

  for (const entry of entries) {
    if (isDramaIdKey(entry.key)) continue; // 已是 dr_ id：幂等，不重复迁
    const norm = normalizeDramaTitle(entry.title);
    const stripped = stripTitlePunctuation(entry.title);
    const hit = byNormalized.get(norm) ?? (stripped ? byStripped.get(stripped) : undefined);
    if (!hit) {
      unmigrated.push({
        key: entry.key,
        title: entry.title,
        reason: "统一 JSON 里没有同名剧（快照未收录），留旧 key",
      });
      continue;
    }
    if (claimed.has(hit.id)) {
      unmigrated.push({
        key: entry.key,
        title: entry.title,
        reason: `目标 ${hit.id} 已被另一条旧记录认领，留旧 key（不丢数据）`,
      });
      continue;
    }
    claimed.add(hit.id);
    mapping.set(entry.key, hit.id);
  }

  return { mapping, migratedCount: mapping.size, unmigrated };
}

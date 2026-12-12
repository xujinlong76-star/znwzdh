/**
 * 快讯栏目视图模型（SPEC-NEWS-PILOT-2026-12-04 §2/§3）。
 *
 * 这一层只做「API 原始形状 → 卡片可直接渲染的形状」，是纯函数、不取数、
 * 不读全局，所以能在没有任何内容的情况下被单测钉住（骨架期唯一可测的契约面）。
 *
 * 为什么不在组件里现算：来源标签与关联站点链接都是**数据诚实**相关
 * （AC-C5「不存在时不渲染链接」），散在 JSX 里就变成三处各判一次，
 * 测试也只能整段 HTML 断言。收敛成纯函数后，每条判据都能独立断言。
 */

import { sanitizeUserCopy } from '@/lib/homepage-slim'

/** 与 packages/store/src/repository/news.ts 的 NewsItem 同形（只取前端需要的字段）。 */
export interface NewsItemDto {
  id: string
  title: string
  summary?: string | null
  sourceUrl?: string | null
  publishedAt: number
  tags?: readonly string[] | null
  status?: string | null
  derivedFrom?: string | null
  siteIds?: readonly string[] | null
}

export interface NewsCardModel {
  id: string
  title: string
  summary: string
  /** 来源显示名：sourceUrl 的 host（去 www.）；无有效链接时为 null，由卡片回落到「本站快讯」 */
  sourceLabel: string | null
  publishedAt: number
  tags: string[]
  /** 关联站点内链；siteIds 为空时为 null（AC-C5：不硬凑链接） */
  siteHref: string | null
}

/** 站内站点详情路径前缀（与 app/site/[id] 路由一致）。 */
const SITE_PATH_PREFIX = '/site/'

/**
 * 来源显示名。只接受 http/https 的**可解析** URL——脏数据不渲染成半截字符串，
 * 也不把 javascript: 之类的东西带进可见文案（这里不产生 href，但仍然按同一口径收口）。
 */
export function newsSourceLabel(sourceUrl: string | null | undefined): string | null {
  if (!sourceUrl) return null
  let parsed: URL
  try {
    parsed = new URL(sourceUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (!host) return null
  return host.startsWith('www.') ? host.slice(4) : host
}

/** 关联站点内链：取第一个非空 id；空清单返回 null（AC-C5）。 */
export function newsSiteHref(siteIds: readonly string[] | null | undefined): string | null {
  if (!siteIds || siteIds.length === 0) return null
  const first = siteIds.find((id) => typeof id === 'string' && id.trim().length > 0)
  if (!first) return null
  return SITE_PATH_PREFIX + encodeURIComponent(first.trim())
}

export function toNewsCardModel(item: NewsItemDto): NewsCardModel {
  return {
    id: item.id,
    // 方案 C 文案清理：数据层混入的内部 SQL 术语（deleted_at IS NULL 等）不进用户文案
    title: sanitizeUserCopy(item.title),
    summary: sanitizeUserCopy(item.summary ?? ''),
    sourceLabel: newsSourceLabel(item.sourceUrl),
    publishedAt: item.publishedAt,
    tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string' && t.length > 0) : [],
    siteHref: newsSiteHref(item.siteIds),
  }
}

export function toNewsCardModels(items: readonly NewsItemDto[]): NewsCardModel[] {
  return items.map(toNewsCardModel)
}

/**
 * 快讯新鲜窗口：超过该年龄的条目进入「过期」分区，不再当作新鲜内容展示。
 * 口径与 /brief 热榜的 STALE_ESCALATION_MS（2h 升级）区分：快讯是日更栏目，
 * 窗口取 48h——一天没新快讯属正常波动，两天没新才算停滞。
 */
export const NEWS_FRESHNESS_WINDOW_MS = 48 * 60 * 60 * 1000

export function isNewsFresh(publishedAt: number, now: number = Date.now()): boolean {
  if (!Number.isFinite(publishedAt) || publishedAt <= 0) return false
  return now - publishedAt <= NEWS_FRESHNESS_WINDOW_MS
}

export interface SplitNews {
  fresh: NewsCardModel[]
  stale: NewsCardModel[]
}

/** 按新鲜窗口分区：输入已按 published_at DESC 排好序，分区后各自分区内保序。 */
export function splitNewsByFreshness(
  items: readonly NewsCardModel[],
  now: number = Date.now(),
): SplitNews {
  const fresh: NewsCardModel[] = []
  const stale: NewsCardModel[] = []
  for (const item of items) (isNewsFresh(item.publishedAt, now) ? fresh : stale).push(item)
  return { fresh, stale }
}

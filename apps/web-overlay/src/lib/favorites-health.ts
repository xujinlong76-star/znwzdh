/**
 * 收藏体检（纯函数，2026-12-30 同行研究落地）。
 *
 * 背景：巡检能力一直在后台（decision-batch 健康信号），收藏页却没有
 * 「我的收藏哪些失效/重复/没核查」的汇总——书签工具把坏链检查卖成
 * 付费墙且只标坏不给路，这里免费汇总且失效项给平替入口（/similar）。
 *
 * 口径（诚实分级，提示不是判决）：
 * - 失效：目录站巡检持续不可达（ok=false 且 trend=down，与
 *   signalHealthDisplay「持续不可达」同口径）。单次异常/时好时坏
 *   只算「巡检异常」，不冒充失效——误标停服的信任损失高于漏标。
 * - 未核查：自定义/导入网址（custom_site_* / bm-*）不做服务端探测
 *   （隐私 + SSRF），目录站无信号/未巡检同样标未核查，不编结论。
 * - 重复：规范化 URL 指纹（fingerprintUrl：协议无关、去 www/默认
 *   端口/尾斜杠/追踪参数）本机判定，保留建议指向最早收藏的一条。
 * - 久未访问不在此重复：同屏已有横幅 + /favorites/stale 承接。
 *
 * 本模块只产出报告数据，绝不删除/替换任何收藏；处置由用户自己在
 * 收藏列表里做。
 */
import { fingerprintUrl } from './import-workbench'

/** 体检输入的最小收藏形态（LocalFavorite 满足该结构）。 */
export interface FavoriteHealthItem {
  siteId: string
  title: string
  href: string
  createdAt?: number
}

/** decision-batch 健康信号的最小形态（SiteCardSignal['health'] 满足）。 */
export interface FavoriteHealthSignal {
  ok: boolean | null
  lastCheckedAt: number | null
  trend: 'stable' | 'flaky' | 'down' | null
  checks: number
}

export interface BrokenFavorite extends FavoriteHealthItem {
  lastCheckedAt: number | null
  /** 已有平替页入口；域名解析不出时为 null，不拼假链接。 */
  similarPath: string | null
}

export interface SuspectFavorite extends FavoriteHealthItem {
  lastCheckedAt: number | null
  label: '最近一次巡检异常' | '时好时坏'
}

export interface UncheckedFavorite extends FavoriteHealthItem {
  /** custom = 自定义/导入网址（不探测）；no-data = 目录站暂无巡检数据。 */
  reason: 'custom' | 'no-data'
}

export interface DuplicateFavoriteGroup {
  fingerprint: string
  /** 保留建议：最早收藏的一条。 */
  keepSiteId: string
  items: FavoriteHealthItem[]
}

export interface FavoritesHealthReport {
  total: number
  /** 有巡检结论的条数（失效 + 巡检异常 + 可达）。 */
  checkedCount: number
  broken: BrokenFavorite[]
  suspect: SuspectFavorite[]
  unchecked: UncheckedFavorite[]
  duplicates: DuplicateFavoriteGroup[]
  /** 重复组里除保留建议外的多余条数。 */
  duplicateExtraCount: number
}

/**
 * 是否目录站收藏：自定义（custom_site_*）与浏览器导入（bm-*）不是
 * 目录条目，体检不把它们的网址/id 发给服务端探测。
 */
export function isCatalogFavoriteId(siteId: string): boolean {
  return (
    typeof siteId === 'string' &&
    siteId.length > 0 &&
    !siteId.startsWith('custom_site_') &&
    !siteId.startsWith('bm-')
  )
}

/**
 * 失效平替入口：复用已有 /similar/<domain>（域名规范化：小写、去 www）。
 * 非 http(s) 或解析失败返回 null，调用方不渲染假链接。
 */
export function similarPathForHref(href: string): string | null {
  try {
    const url = new URL(href)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    if (!host) return null
    return `/similar/${encodeURIComponent(host)}`
  } catch {
    return null
  }
}

/**
 * 生成收藏体检报告：失效/巡检异常/未核查分级 + 重复组。
 * signals 以 siteId 为键；缺失即未核查。纯函数，不改入参、不写存储。
 */
export function buildFavoritesHealthReport(
  favorites: readonly FavoriteHealthItem[],
  signals: ReadonlyMap<string, FavoriteHealthSignal>,
): FavoritesHealthReport {
  const broken: BrokenFavorite[] = []
  const suspect: SuspectFavorite[] = []
  const unchecked: UncheckedFavorite[] = []
  let checkedCount = 0

  for (const favorite of favorites) {
    if (!isCatalogFavoriteId(favorite.siteId)) {
      unchecked.push({ ...favorite, reason: 'custom' })
      continue
    }
    const signal = signals.get(favorite.siteId)
    if (!signal || signal.ok === null || !signal.lastCheckedAt) {
      unchecked.push({ ...favorite, reason: 'no-data' })
      continue
    }
    checkedCount += 1
    if (signal.ok === false && signal.trend === 'down') {
      broken.push({
        ...favorite,
        lastCheckedAt: signal.lastCheckedAt,
        similarPath: similarPathForHref(favorite.href),
      })
    } else if (signal.ok === false) {
      suspect.push({
        ...favorite,
        lastCheckedAt: signal.lastCheckedAt,
        label: signal.trend === 'flaky' ? '时好时坏' : '最近一次巡检异常',
      })
    }
  }

  const byFingerprint = new Map<string, FavoriteHealthItem[]>()
  for (const favorite of favorites) {
    const fingerprint = fingerprintUrl(favorite.href ?? '')
    if (!fingerprint) continue
    const group = byFingerprint.get(fingerprint)
    if (group) group.push(favorite)
    else byFingerprint.set(fingerprint, [favorite])
  }
  const duplicates: DuplicateFavoriteGroup[] = []
  let duplicateExtraCount = 0
  for (const [fingerprint, items] of byFingerprint) {
    if (items.length < 2) continue
    const sorted = [...items].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    duplicates.push({ fingerprint, keepSiteId: sorted[0]!.siteId, items: sorted })
    duplicateExtraCount += sorted.length - 1
  }

  return {
    total: favorites.length,
    checkedCount,
    broken,
    suspect,
    unchecked,
    duplicates,
    duplicateExtraCount,
  }
}

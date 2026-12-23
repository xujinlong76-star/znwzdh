import type { HubPluginItem } from '@/lib/navhub-api/types'

/** Data the market cards and ranking rows render. Installation requires a fresh detail response. */
export type MarketplaceCard = Pick<HubPluginItem,
  'id' | 'slug' | 'kind' | 'name' | 'description' | 'author' | 'ownerKey' | 'authorVerified' |
  'version' | 'tags' | 'summary' | 'source' | 'status' | 'installCount' | 'starCount' |
  'reportCount' | 'featured' | 'ratingAvg' | 'reviewCount' | 'updatedAt' | 'publishedAt' |
  'installed' | 'installedVersion' | 'starred' | 'aiAudit'>

export function projectMarketplaceCard(item: MarketplaceCard): MarketplaceCard {
  // Keep this allowlist at the rendering boundary even if an older API ignores view=card.
  return {
    id: item.id,
    slug: item.slug,
    kind: item.kind,
    name: item.name,
    description: item.description,
    author: item.author,
    ownerKey: item.ownerKey,
    authorVerified: item.authorVerified,
    version: item.version,
    tags: item.tags,
    summary: item.summary,
    source: item.source,
    status: item.status,
    installCount: item.installCount,
    starCount: item.starCount,
    reportCount: item.reportCount,
    featured: item.featured,
    ratingAvg: item.ratingAvg,
    reviewCount: item.reviewCount,
    updatedAt: item.updatedAt,
    publishedAt: item.publishedAt,
    installed: item.installed,
    installedVersion: item.installedVersion,
    starred: item.starred,
    aiAudit: item.aiAudit && {
      score: item.aiAudit.score,
      level: item.aiAudit.level,
      auditedAt: item.aiAudit.auditedAt,
    },
  }
}

/** Ranking rows render one line (name + metric); the full card fields never reach them. */
export type MarketplaceRankRow = Pick<HubPluginItem,
  'id' | 'slug' | 'name' | 'installCount' | 'ratingAvg' | 'reviewCount' | 'publishedAt'>

export function projectMarketplaceRankRow(item: MarketplaceRankRow): MarketplaceRankRow {
  return {
    id: item.id,
    slug: item.slug,
    name: item.name,
    installCount: item.installCount,
    ratingAvg: item.ratingAvg,
    reviewCount: item.reviewCount,
    publishedAt: item.publishedAt,
  }
}

/** The list cannot supply install/preview payloads; only a matching, complete detail can. */
export function marketplaceInstallDetail(
  card: Pick<MarketplaceCard, 'slug' | 'kind'>,
  detail: { plugin: HubPluginItem; summary?: HubPluginItem['summary'] } | null,
): HubPluginItem | null {
  const plugin = detail?.plugin
  const payload = plugin?.manifest?.payload
  if (!plugin || plugin.slug !== card.slug || plugin.kind !== card.kind ||
      !payload || typeof payload !== 'object' || Array.isArray(payload)) return null

  if (plugin.kind === 'bundle' && (!Array.isArray(plugin.bundleItems) || typeof plugin.bundleReady !== 'boolean')) {
    return null
  }
  return { ...plugin, summary: detail?.summary ?? plugin.summary }
}

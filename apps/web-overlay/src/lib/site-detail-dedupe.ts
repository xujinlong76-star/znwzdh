/**
 * 站点详情页三区推荐（对标平替 / 同分类相关 / KNN 向量相似）跨板块去重。
 *
 * 权威度顺序：平替 > 同分类相关（全重叠时保底防空 SSR 内链）> KNN 向量增量。
 */

interface IdItem {
  id: string
}

export function dedupeSiteDetailSections<
  TRelated extends IdItem,
  TSimilar extends IdItem,
>({
  siteId,
  altTargetIds,
  altFallbackIds,
  rawRelated,
  similar,
  relatedLimit = 6,
}: {
  siteId: string
  altTargetIds: readonly (string | null | undefined)[]
  altFallbackIds: readonly string[]
  rawRelated: readonly TRelated[]
  similar: readonly TSimilar[]
  relatedLimit?: number
}): {
  shownAltIds: Set<string>
  relatedCandidates: TRelated[]
  dedupedSimilar: TSimilar[]
} {
  const shownAltIds = new Set<string>([
    ...altTargetIds.filter((v): v is string => Boolean(v)),
    ...altFallbackIds,
  ])
  const dedupedRelated = rawRelated.filter((c) => !shownAltIds.has(c.id))
  const relatedCandidates = (dedupedRelated.length > 0 ? dedupedRelated : rawRelated).slice(0, relatedLimit)
  const shownRelatedIds = new Set(relatedCandidates.map((c) => c.id))
  const dedupedSimilar = similar.filter(
    (s) => s.id !== siteId && !shownAltIds.has(s.id) && !shownRelatedIds.has(s.id),
  )
  return { shownAltIds, relatedCandidates, dedupedSimilar }
}

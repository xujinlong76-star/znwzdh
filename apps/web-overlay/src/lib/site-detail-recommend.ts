/**
 * 详情页推荐区的纯函数（走查 A5）。
 *
 * 三个问题各有一个落点：
 *  1. KNN 与服务端「相似标签」推荐重合 5/6——两路信号同源（标签是最强的语义
 *     信号，嵌入向量里同样占大头），Top 6 必然撞车。解法不是改任一路的排序，
 *     而是 KNN 渲染时去掉已在服务端区出现过的站点，并多取几条补位，让两区
 *     各有价值（服务端区补内链图，KNN 做发现）。
 *  2. KNN 无分数/理由——分数用服务端回的余弦相似度（VectorMatch 的 canonical
 *     字段，-1..1），理由用两站真实的共享标签；都没有时才写「内容语义相近」。
 *  3. 视频区对非技术站是空的——标题查不到时按标签逆序回退（主题标签常在末位），
 *     仍无匹配才画诚实空态，不再拿「6,000+ 部」当遮羞布。
 */

export interface KnnHitLike {
  site: { id: string }
}

/**
 * KNN 去重：去掉已在服务端相关区出现过的站点，按原顺序补位，截断到 limit。
 * relatedIds 为空时原样截断；knn 为空时返回空数组（调用方据此隐藏整个 KNN 区）。
 */
export function dedupeKnnAgainstRelated<T extends KnnHitLike>(
  knn: readonly T[],
  relatedIds: ReadonlySet<string>,
  limit = 6,
): T[] {
  if (limit <= 0) return []
  const out: T[] = []
  for (const hit of knn) {
    if (out.length >= limit) break
    if (relatedIds.has(hit.site.id)) continue
    out.push(hit)
  }
  return out
}

/**
 * 共享标签：两站标签的交集，按当前站点的标签顺序，去重，最多返回全部（调用方
 * 展示时截断）。任一侧不是数组时返回空数组——理由缺失不该让整卡报错。
 */
export function sharedTags(siteTags: unknown, itemTags: unknown): string[] {
  if (!Array.isArray(siteTags) || !Array.isArray(itemTags)) return []
  const itemSet = new Set(itemTags.filter((t): t is string => typeof t === 'string' && t.length > 0))
  const out: string[] = []
  for (const t of siteTags) {
    if (typeof t !== 'string' || t.length === 0) continue
    if (itemSet.has(t) && !out.includes(t)) out.push(t)
  }
  return out
}

/**
 * 相似度百分比：余弦相似度 -1..1 → 0..100 的整数。
 * 非正值（不相似甚至相斥）与非有限值返回 null——分数只在「确实相近」时展示，
 * 不拿 0% 或负数糊弄用户。
 */
export function similarityPercent(similarity: number): number | null {
  if (typeof similarity !== 'number' || !Number.isFinite(similarity) || similarity <= 0) return null
  return Math.min(100, Math.round(similarity * 100))
}

/**
 * 视频回退查询词：标题优先，其次按标签逆序（主题标签常在末位，如
 * 「免费 / 海外 / 短剧」里的「短剧」），最多 4 个词（标题 + 3 个标签），
 * 去空、去重。调用方按序逐个查询，首个有结果的词即为匹配词。
 */
export function videoFallbackQueries(title: string, tags: unknown): string[] {
  const out: string[] = []
  const push = (q: unknown) => {
    if (typeof q !== 'string') return
    const t = q.trim()
    if (t.length > 0 && !out.includes(t)) out.push(t)
  }
  push(title)
  if (Array.isArray(tags)) {
    for (let i = tags.length - 1; i >= 0 && out.length < 4; i--) push(tags[i])
  }
  return out
}

/**
 * 同分类计数：推荐列表里与当前站点同一分类的有几条（Wave C-4）。
 *
 * 详情页「收录档案」数的是同分类条目（categoryCount − 1），而服务端相关区
 * 在 scope='similar' 时给的是共享标签的站点——两处「同类/相似」不是同一
 * 个集合，数字也对不上。调用方把这个数贴在相关区标题旁（「其中 X 个同分
 * 类」），读者才能把两处数字对上；categoryId 为空/缺失时返回 0，不猜。
 */
export function countSameCategorySites(
  sites: readonly { categoryId?: string | null }[],
  categoryId: string | null | undefined,
): number {
  const id = (categoryId ?? '').trim()
  if (!id) return 0
  let n = 0
  for (const s of sites) {
    if (s?.categoryId === id) n++
  }
  return n
}

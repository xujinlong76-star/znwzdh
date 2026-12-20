/**
 * sitemap 取数失败判定（纯函数，可单测）。
 *
 * hubGet 失败返回 null、合法空数据返回 []（或空对象），两者可区分。
 * 旧判据只在四路内容数据**全部**失败时才抛错：任一路单独失败时该族
 * URL 整族从 sitemap 静默消失，降级版还会被 'use cache' 缓存 300s，
 * 爬虫抓到截断版会以为那族页面不存在。现判据：任一数据源失败即
 * 视为整份 sitemap 不可信，抛错让 SWR 保留上次的好版本。
 */

export type SitemapSourceName =
  | 'sites'
  | 'tags'
  | 'categories'
  | 'collections'
  | 'scenes'
  | 'plugins'

/** 返回失败（null/undefined）的数据源名；空数组/空对象是合法空数据，不算失败。 */
export function failedSitemapSources(
  sources: Record<SitemapSourceName, unknown>,
): SitemapSourceName[] {
  return (Object.keys(sources) as SitemapSourceName[]).filter(
    (name) => sources[name] === null || sources[name] === undefined,
  )
}

export interface SiteBatchOutcome<T> {
  /** 本批次应拼入的站点行（失败或已结束时为空） */
  rows: T[]
  /** 是否已到最后一页（短页或空页） */
  done: boolean
  /** 短页之前出现失败页（null）：整路取数失败，不能当正常结束 */
  failed: boolean
}

/**
 * 站点并发分页批次归并：按页序扫描，短页/空页即结束并丢弃其后结果；
 * 在结束页之前遇到 null（取数失败）判整路失败——旧实现把 null 与空页
 * 同等对待，分页中途失败会静默只出已取到的前几页。
 */
export function siteBatchOutcome<T>(
  batch: ReadonlyArray<readonly T[] | null>,
  pageSize: number,
): SiteBatchOutcome<T> {
  const rows: T[] = []
  for (const page of batch) {
    // null/非数组/超页大小都是响应形状无效（main 已合入的站点清单守卫口径），判整路失败
    if (!Array.isArray(page) || page.length > pageSize) return { rows: [], done: false, failed: true }
    if (page.length === 0) return { rows, done: true, failed: false }
    rows.push(...page)
    if (page.length < pageSize) return { rows, done: true, failed: false }
  }
  return { rows, done: false, failed: false }
}

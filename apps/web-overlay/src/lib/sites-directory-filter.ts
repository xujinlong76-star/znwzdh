import type { HubSite } from '@/lib/navhub-api'

/**
 * `/sites` 目录页客户端筛选 / 排序 / 分页的纯函数层（走查 A6 + 升级清单第 2 条）。
 *
 * 为什么抽出来而不是写在组件里：仓库 vitest 是 node 环境、无 jsdom，组件挂载
 * 测不了；筛选口径（子串命中字段、最新排序的并列处理、分页夹取）必须有真单测
 * 钉住，所以逻辑全在这里、组件只负责取数与渲染。
 *
 * 口径约定（与升级清单第 2 条的修法一致）：
 * - 关键词是子串匹配（标题 / 链接 / 描述 / 标签任一命中），与旧的本页筛选同一
 *   谓词；全量与本页共用它，不许两套谓词各说各话。
 * - 分类是精确匹配 categoryId；排序只有三档——收录顺序（createdAt 升序 + id 决胜，
 *   真正的收录时间顺序，不依赖中枢返回顺序）、最新收录（createdAt 倒序）、
 *   名称 A–Z（zh-CN localeCompare）。
 * - 「最新」不用 visitCount / trendScore：中枢这两列当前全是 0（2026-11-14
 *   实测），按它排等于随机排，不诚实；热度排序等真实访问量积累后再加。
 * - createdAt 是批量导入时间戳，大量站点共享同一毫秒：并列一律按 id 升序决胜
 *   （全序，与输入顺序无关）；缺失按 0（最旧，与 `newest` 档同一约定）。
 * - 默认档为什么不直接用中枢返回顺序（Wave C 第 15 项）：中枢 ORDER BY 是
 *   `sort ASC, weight DESC, trend_score DESC, id ASC`，其中 sort 是 0–72 的手工
 *   分桶（单桶约 210 站）、weight 与 trend_score 在当前库里全是 0——桶内实际是
 *   UUID 升序，在人眼里就是随机；且 trend_score 由 recompute_rank 每小时重写，
 *   一旦有了真实点击/收藏信号，默认顺序每小时洗一次牌。默认档改按 createdAt
 *   排序后，顺序只取决于站点自身数据，与取数顺序、热度任务都无关。
 * - 分页每页 60，与服务端 SITES_PAGE_SIZE 同值（只此一处定义，服务端 import 它）。
 */

/** 目录页每页条数：与服务端 `SITES_PAGE_SIZE` 同值，只此一处定义。 */
export const DIRECTORY_CATALOG_PAGE_SIZE = 60

/** 排序三档：收录顺序（默认）/ 最新收录 / 名称 A–Z */
export type SitesDirectorySort = 'default' | 'newest' | 'name'

export const SITES_DIRECTORY_SORT_LABELS: Record<SitesDirectorySort, string> = {
  default: '收录顺序',
  newest: '最新收录',
  name: '名称 A–Z',
}

/**
 * 全量目录精简行：BFF `/api/sites/catalog` 只回这些字段。
 * 渲染与筛选都不需要 visitCount / trendScore / health / facets，
 * 不回传就是不让客户端拿着 0 值假装能排热度。
 */
export interface DirectoryCatalogSite {
  id: string
  title: string
  url: string
  description?: string | null
  iconKey?: string | null
  categoryId: string
  tags: string[]
  createdAt?: number | null
}

export interface DirectoryCategoryOption {
  id: string
  title: string
  count: number
}

/** BFF 精简行只留渲染与筛选要用的字段：其余字段（访问量、热度分等）不下发。 */
export function stripDirectoryCatalogSite(site: HubSite): DirectoryCatalogSite {
  return {
    id: site.id,
    title: site.title,
    url: site.url,
    description: site.description ?? null,
    iconKey: site.iconKey ?? null,
    categoryId: site.categoryId,
    tags: Array.isArray(site.tags) ? [...site.tags] : [],
    createdAt: typeof site.createdAt === 'number' ? site.createdAt : null,
  }
}

/** 关键词子串命中（标题 / 链接 / 描述 / 标签）；空查询恒真。 */
export function matchesDirectoryQuery(
  site: Pick<DirectoryCatalogSite, 'title' | 'url' | 'description' | 'tags'>,
  rawQuery: string,
): boolean {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true
  return (
    site.title?.toLowerCase().includes(q) ||
    site.url?.toLowerCase().includes(q) ||
    site.description?.toLowerCase().includes(q) ||
    site.tags?.some((t) => t.toLowerCase().includes(q)) ||
    false
  )
}

/**
 * 全量筛选：关键词与分类是交集（同时满足），不是并集。
 * categoryId 为 null 时不过滤分类。
 */
export function filterDirectoryCatalog(
  sites: DirectoryCatalogSite[],
  query: string,
  categoryId: string | null,
): DirectoryCatalogSite[] {
  const q = query.trim()
  const category = categoryId?.trim() || null
  if (!q && !category) return [...sites]
  return sites.filter(
    (site) => matchesDirectoryQuery(site, q) && (!category || site.categoryId === category),
  )
}

/**
 * 默认档的比较器（真收录顺序）：createdAt 升序，缺失按 0（最旧，与 `newest`
 * 档同一约定）；并列按 id 升序决胜。只读 `id` / `createdAt`，服务端 HubSite
 * 数组也能直接用——SSR 与 BFF 由此与客户端默认档保持同一顺序。
 */
export function compareDirectoryDefaultOrder(
  a: Pick<DirectoryCatalogSite, 'id' | 'createdAt'>,
  b: Pick<DirectoryCatalogSite, 'id' | 'createdAt'>,
): number {
  return (a.createdAt ?? 0) - (b.createdAt ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/**
 * 三档排序，全部稳定（并列保持输入顺序）：
 * - default：真收录顺序（createdAt 升序 + id 决胜），与输入顺序无关；
 * - newest：createdAt 倒序，缺失按 0（最旧），并列保持原顺序；
 * - name：标题 zh-CN 升序，并列保持原顺序。
 */
export function sortDirectoryCatalog(
  sites: DirectoryCatalogSite[],
  sort: SitesDirectorySort,
): DirectoryCatalogSite[] {
  if (sort === 'default') return [...sites].sort(compareDirectoryDefaultOrder)
  const decorated = sites.map((site, index) => ({ site, index }))
  if (sort === 'newest') {
    decorated.sort(
      (a, b) =>
        (b.site.createdAt ?? 0) - (a.site.createdAt ?? 0) || a.index - b.index,
    )
  } else {
    decorated.sort(
      (a, b) =>
        a.site.title.localeCompare(b.site.title, 'zh-CN') || a.index - b.index,
    )
  }
  return decorated.map((d) => d.site)
}

/** 客户端分页：页码夹进 [1, totalPages]；空集 totalPages 为 1（不渲染“第 0 页”）。 */
export function paginateDirectoryCatalog<T>(
  sites: T[],
  page: number,
  pageSize: number = DIRECTORY_CATALOG_PAGE_SIZE,
): { items: T[]; totalPages: number; current: number } {
  const totalPages = Math.max(1, Math.ceil(sites.length / pageSize))
  const current = Math.min(Math.max(1, page), totalPages)
  const start = (current - 1) * pageSize
  return { items: sites.slice(start, start + pageSize), totalPages, current }
}

/**
 * 分类下拉选项：只列目录里真实有站的分类（count>0），按站数倒序、标题升序。
 * 标题由调用方传入（服务端已用 categoryDisplayName 消歧）；目录里有、标题表里
 * 没有的分类不编标题、直接跳过——它的站点仍在“全部分类”里可见。
 */
export function buildDirectoryCategoryOptions(
  sites: Pick<DirectoryCatalogSite, 'categoryId'>[],
  categories: Array<{ id: string; title: string }>,
): DirectoryCategoryOption[] {
  const counts = new Map<string, number>()
  for (const site of sites) {
    if (!site.categoryId) continue
    counts.set(site.categoryId, (counts.get(site.categoryId) ?? 0) + 1)
  }
  const titles = new Map(categories.map((c) => [c.id, c.title]))
  return [...counts.entries()]
    .filter(([id, count]) => count > 0 && titles.has(id))
    .map(([id, count]) => ({ id, title: titles.get(id) as string, count }))
    .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title, 'zh-CN'))
}

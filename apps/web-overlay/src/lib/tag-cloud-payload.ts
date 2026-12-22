/**
 * 标签云首屏载荷瘦身（2026-12-14 性能线实测）。
 *
 * 线上 /api/hub/tags 全量 2,646 条、488,925 B：每条带 id(UUID)/group/color/
 * description/aliases，而标签云只读 name/slug/count。/tags 页把全量原样经
 * RSC flight 下发（main 口径），其中 1,909 条 count=1 的长尾默认档根本不
 * 渲染——首屏为不可见数据付全价，且部署新 main 后 /tags 会从线上 698KB
 * 继续膨胀。
 *
 * 本模块在服务端把载荷收敛为：核心档（count>=2，可点内链，SSR 必须直出）
 * 的瘦身行 + 全量聚合统计（总数/长尾数/热门数/覆盖归类数，页头数字用）。
 * 长尾行不进首屏，用户切到「全部/长尾」档时客户端再按需取全量瘦身视图
 * （/api/tags?view=cloud）。旧中枢忽略 view 参数回全字段时，本函数同样
 * 瘦身，部署错位不回退到大载荷。
 */

import { canonicalizeTagName, normalizeTagKey } from './seo/tag-taxonomy'

export interface TagCloudRow {
  /** 渲染 key：slug 全站唯一，不再下发 36 位 UUID */
  id: string
  name: string
  slug: string
  count: number
}

export interface TagCloudSummary {
  total: number
  multiTags: number
  singleTags: number
  heavyTags: number
  coveredSites: number
}

export interface TagCloudPayload {
  tags: TagCloudRow[]
  summary: TagCloudSummary
}

/** 与 tag-cloud.tsx 的 TAG_LINK_MIN 同口径：>=2 站才渲染可点内链 */
export const TAG_CLOUD_LINK_MIN = 2

function slimRow(entry: unknown): TagCloudRow | null {
  if (!entry || typeof entry !== 'object') return null
  const tag = entry as { name?: unknown; slug?: unknown; count?: unknown }
  if (typeof tag.name !== 'string' || !tag.name.trim()) return null
  if (typeof tag.slug !== 'string' || !tag.slug.trim()) return null
  if (typeof tag.count !== 'number' || !Number.isFinite(tag.count)) return null
  return {
    id: tag.slug,
    name: tag.name,
    slug: tag.slug,
    count: Math.max(0, Math.floor(tag.count)),
  }
}

/**
 * 标签归一去重（2026-12-18 人工测试 P2）：同义词/大小写/连字符变体
 * （AI视频/视频生成、react/React、ai-编程/AI编程）此前在标签云里
 * 各占一行。按规范词典（seo/tag-taxonomy 单一事实源）归一合并：
 * 展示规范名、计数相加（归类次数口径）；slug 必须保留 DB 真实 slug
 * （合并组取计数最高行）：按规范名重算会给拉丁/中文相邻名插入连字符
 * （E2E标签云标签→e2e-标签云标签），与 DB slug 不等、详情页精确
 * 匹配查不到站点而 404（2026-12-21 E2E tags-sites 确定性同红实证）。
 * 按计数降序、规范名升序。
 */
export function dedupeTagCloudRows(rows: readonly TagCloudRow[]): TagCloudRow[] {
  const merged = new Map<string, TagCloudRow>()
  const bestCount = new Map<string, number>()
  for (const row of rows) {
    const name = canonicalizeTagName(row.name) || row.name.trim()
    const key = normalizeTagKey(name)
    if (!key) continue
    const existing = merged.get(key)
    if (existing) {
      existing.count += row.count
      // slug 保留 DB 真实值：合并组取计数最高行的 slug，绝不按规范名重算。
      if (row.count > (bestCount.get(key) ?? 0)) {
        bestCount.set(key, row.count)
        existing.slug = row.slug
        existing.id = row.slug
      }
      // 词典未收的品牌大小写（react/React）：优先带大写的展示名，
      // 避免先到的小写变体把规范名定死（只改展示名，不动 slug）。
      if (/^[a-z0-9 ]+$/.test(existing.name) && /[A-Z]/.test(name)) {
        existing.name = name
      }
    } else {
      bestCount.set(key, row.count)
      merged.set(key, { id: row.slug, name, slug: row.slug, count: row.count })
    }
  }
  return [...merged.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'),
  )
}

/**
 * 全量标签行 -> 首屏载荷。非数组（中枢故障/形状错位）返回 null，
 * 调用方走既有降级（客户端重试），不把坏形状塞进 SSR。
 */
export function buildTagCloudPayload(value: unknown): TagCloudPayload | null {
  if (!Array.isArray(value)) return null
  const rows = dedupeTagCloudRows(
    value.flatMap((entry) => {
      const row = slimRow(entry)
      return row ? [row] : []
    }),
  )
  const summary: TagCloudSummary = {
    total: rows.length,
    multiTags: rows.filter((t) => t.count >= TAG_CLOUD_LINK_MIN).length,
    singleTags: rows.filter((t) => t.count < TAG_CLOUD_LINK_MIN).length,
    heavyTags: rows.filter((t) => t.count >= 10).length,
    coveredSites: rows.reduce((sum, t) => sum + t.count, 0),
  }
  return { tags: rows.filter((t) => t.count >= TAG_CLOUD_LINK_MIN), summary }
}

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
 * 全量标签行 -> 首屏载荷。非数组（中枢故障/形状错位）返回 null，
 * 调用方走既有降级（客户端重试），不把坏形状塞进 SSR。
 */
export function buildTagCloudPayload(value: unknown): TagCloudPayload | null {
  if (!Array.isArray(value)) return null
  const rows = value.flatMap((entry) => {
    const row = slimRow(entry)
    return row ? [row] : []
  })
  const summary: TagCloudSummary = {
    total: rows.length,
    multiTags: rows.filter((t) => t.count >= TAG_CLOUD_LINK_MIN).length,
    singleTags: rows.filter((t) => t.count < TAG_CLOUD_LINK_MIN).length,
    heavyTags: rows.filter((t) => t.count >= 10).length,
    coveredSites: rows.reduce((sum, t) => sum + t.count, 0),
  }
  return { tags: rows.filter((t) => t.count >= TAG_CLOUD_LINK_MIN), summary }
}

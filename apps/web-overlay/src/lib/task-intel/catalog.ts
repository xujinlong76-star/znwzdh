/**
 * A1 任务智能 2.0 · 真实证据快照目录（统一汇总入口）。
 *
 * 已按行数棘轮（≤1000 行）无损拆分为 catalog-types.ts 与 catalog-part-{a,b,c}.ts；
 * 全部导出类型与 TASK_INTEL_CATALOG 顺序/内容与拆分前逐字节等价。
 * 新增 getTaskCatalogSiteByHref 供首页任务胶囊与统一搜索共享单点查表。
 */
import type { TaskCatalogSite } from './catalog-types'
import { TASK_INTEL_CATALOG_PART_A } from './catalog-part-a'
import { TASK_INTEL_CATALOG_PART_B } from './catalog-part-b'
import { TASK_INTEL_CATALOG_PART_C } from './catalog-part-c'

export type {
  EvidenceAlive,
  EvidenceChinese,
  EvidenceNoLogin,
  EvidencePricing,
  TaskCatalogEvidence,
  TaskCatalogSite,
} from './catalog-types'

export const TASK_INTEL_CATALOG: readonly TaskCatalogSite[] = [
  ...TASK_INTEL_CATALOG_PART_A,
  ...TASK_INTEL_CATALOG_PART_B,
  ...TASK_INTEL_CATALOG_PART_C,
]

/** 按规范详情路径（/site/{slug}）索引，供首页任务胶囊等入口与统一搜索共享元数据。 */
export const TASK_INTEL_CATALOG_BY_HREF: ReadonlyMap<string, TaskCatalogSite> = new Map(
  TASK_INTEL_CATALOG.map((site) => [site.href, site]),
)

export function getTaskCatalogSiteByHref(href: string): TaskCatalogSite | undefined {
  return TASK_INTEL_CATALOG_BY_HREF.get(href)
}

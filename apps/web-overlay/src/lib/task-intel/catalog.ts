/**
 * A1 任务智能 2.0 · 真实证据快照目录（生成自 navigation.json + pricing-overrides.json）。
 *
 * 铁律：
 *   - 全部 id 均来自 apps/web-overlay/src/navsphere/content/navigation.json；
 *   - 计费口径取自 packages/core/src/pricing-overrides.json，无条目诚实标 unknown；
 *   - 免注册/免登录仅在站点描述明示时标 no_login，其余一律 unknown（「未核验」）；
 *   - 全部 /brand-icons/* 经磁盘实存与非空校验；零广告、零虚假评分；
 *   - 自包含于 overlay（不运行时 import @navhub/core，满足 Docker web 镜像约束）。
 */
import type { TaskDomain, TaskPlatform, TaskRegionSlot } from './slots'

export type EvidencePricing = 'free' | 'open_source' | 'freemium' | 'paid' | 'unknown'
export type EvidenceNoLogin = 'no_login' | 'login_required' | 'unknown'
export type EvidenceChinese = 'zh' | 'en' | 'unknown'
export type EvidenceAlive = 'active' | 'unverified'

export interface TaskCatalogEvidence {
  pricing: EvidencePricing
  pricingNote: string
  noLogin: EvidenceNoLogin
  noLoginNote: string
  chinese: EvidenceChinese
  region: TaskRegionSlot | 'unknown'
  alive: EvidenceAlive
  verifiedAt: string | null
}

export interface TaskCatalogSite {
  id: string
  title: string
  domain: TaskDomain
  secondaryDomains?: TaskDomain[]
  href: string
  host: string
  icon?: string
  summary: string
  keywords: string[]
  platforms: TaskPlatform[]
  evidence: TaskCatalogEvidence
}
import { TASK_INTEL_CATALOG_PART_1 } from "./catalog-part-1"
import { TASK_INTEL_CATALOG_PART_2 } from "./catalog-part-2"
import { TASK_INTEL_CATALOG_PART_3 } from "./catalog-part-3"

export const TASK_INTEL_CATALOG: readonly TaskCatalogSite[] = [
  ...TASK_INTEL_CATALOG_PART_1,
  ...TASK_INTEL_CATALOG_PART_2,
  ...TASK_INTEL_CATALOG_PART_3,
] as const

import { hubGet } from './hub'
import type { SiteDecisionResponse } from '@/lib/rest-contracts.generated'
import type { SiteDecision } from '@/lib/site-decision'

/**
 * 详情页决策数据服务端取数（GET /api/sites/:id/decision）。
 * 失败返回 null：详情页照常渲染，决策格子明说「暂时取不到」，
 * 不把中枢抖动误报成「无数据」，也不阻塞首屏。
 */
export async function loadSiteDecision(id: string): Promise<SiteDecision | null> {
  const body = await hubGet<SiteDecisionResponse>(
    `/api/sites/${encodeURIComponent(id)}/decision`,
    60,
  )
  if (!body || typeof body !== 'object' || !('health' in body)) return null
  return body as SiteDecision
}

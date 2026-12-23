import { hubGet } from './hub'
import type { SiteDecisionResponse } from '@/lib/rest-contracts.generated'
import type { SiteDecision } from '@/lib/site-decision'

/**
 * 详情页决策数据服务端取数（GET /api/sites/:id/decision）。
 * 失败返回 null：详情页照常渲染，决策格子明说「暂时取不到」，
 * 不把中枢抖动误报成「无数据」，也不阻塞首屏。
 */
export async function loadSiteDecision(id: string): Promise<SiteDecision | null> {
  // 超时封顶 3s（2026-12-24 TTFB 治理）：决策格子是次要区块，
  // 冷生成时不许按默认 10s 有界等待拖住首字节；超时回 null 走
  // 既有「暂时取不到」降级，中枢正常往返约 1s 不受影响。
  const body = await hubGet<SiteDecisionResponse>(
    `/api/sites/${encodeURIComponent(id)}/decision`,
    300,
    3000,
  )
  if (!body || typeof body !== 'object' || !('health' in body)) return null
  return body as SiteDecision
}

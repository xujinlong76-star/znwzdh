import { hubGet } from './hub'
import type { HubSiteRelation, HubSiteRelationsPayload } from '@/lib/navhub-api/types'

/**
 * 详情页关系网络服务端取数（GET /api/sites/:id/relations）。
 *
 * 此前 relations 只在客户端 useEffect 里拉，平替区与决策卡的「同类替代」
 * 不进 SSR HTML：用户能看见，搜索引擎与 AI 答案引擎看不见——「X 平替」
 * 这一高意图查询在站内没有可索引的承接面。服务端预载后首屏直出，
 * 与 initialSite / initialDecision 同口径。
 *
 * 返回 null = 取数失败（中枢抖动），客户端回退到原 useEffect 拉取；
 * 返回 [] = 确认无关系，不再重复请求。两者不可混同。
 */
export async function loadSiteRelations(id: string): Promise<HubSiteRelation[] | null> {
  // 超时封顶 3s（2026-12-24 TTFB 治理）：关系区是次要区块，
  // 冷生成时不许按默认 10s 有界等待拖住首字节；超时回 null 走
  // 既有客户端 useEffect 回退，中枢正常往返约 1s 不受影响。
  const body = await hubGet<HubSiteRelationsPayload>(
    `/api/sites/${encodeURIComponent(id)}/relations`,
    300,
    3000,
  )
  if (!body || typeof body !== 'object' || !Array.isArray(body.all)) return null
  return body.all
}

'use client'

/**
 * 首访埋点接线岛（SPEC-FIRST-VISIT-WIRING-2026-12-09 · AC-V2/V3/V8）。
 *
 * 三个落地页（/、/search、/site/[id]）都是服务端组件，埋点只能在客户端发，
 * 故抽成这个小岛：挂载后发一次基线（empty），
 * 若本页已满足「首次成功导航」（有结果搜索 / 打开站点详情）再发一次 success。
 *
 * 幂等：同会话同 outcome 只发一次（模块级 Set），路由来回切不重复上报；
 * 服务端还有 events_event_id_null_site_uniq 兜底，两层去重（AC-V6）。
 *
 * 静默：任何失败都不冒泡、不改页面行为（AC-V8）。
 */
import { useEffect } from 'react'
import {
  getVisitSessionId,
  firstVisitBaseEventId,
  firstVisitSuccessEventId,
} from '@/lib/visit-session'
import { trackFirstVisitEvent } from '@/lib/navhub-api'

/** 已发过的 outcome 集合：模块级，同一标签页生命周期内只发一次 */
const sentOutcomes = new Set<string>()

interface FirstVisitTelemetryProps {
  /** 本页是否构成「首访成功导航」：有结果搜索或打开了站点详情 */
  success?: boolean
  /** 搜索成功时附带查询词（仅 /search 传） */
  query?: string
}

/**
 * 发首访埋点：挂载后先发基线，命中 success 再发成功事件。
 * @param props success=本页是否达成成功导航；query=搜索词
 * @returns null（纯副作用岛，不渲染任何可见内容）
 */
export function FirstVisitTelemetry({ success = false, query }: FirstVisitTelemetryProps) {
  useEffect(() => {
    const sessionId = getVisitSessionId()
    if (!sessionId) return
    if (!sentOutcomes.has('empty')) {
      sentOutcomes.add('empty')
      trackFirstVisitEvent(sessionId, 'empty', firstVisitBaseEventId(sessionId))
    }
    if (success && !sentOutcomes.has('success')) {
      sentOutcomes.add('success')
      trackFirstVisitEvent(sessionId, 'success', firstVisitSuccessEventId(sessionId), query ? { query } : undefined)
    }
  }, [success, query])
  return null
}

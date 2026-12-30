/**
 * feed 降级结构化日志（2026-12-26 F1）。
 *
 * 病灶：/feed.xml 与 /videos/feed.xml 降级（回 last-good 或 503）时空 catch
 * 无日志，线上分不清超时/限流/5xx/空集，也看不出正在回多旧的快照。
 * 降级路径每请求一行单行 JSON（console.error + `[feed]` 前缀便于 grep，
 * 沿 sitemap 前缀式先例，不引入结构化日志库）；成功路径不打，避免聚合器
 * 轮询刷屏。字段固定、只带分类信息：绝不带 token/headers/env 值/URL 全串。
 */

export type FeedDegradedLog = {
  route: '/feed.xml' | '/videos/feed.xml'
  /** HubFailureReason 全集 + feed 层原因（empty_result、origin 类、build_error 等） */
  reason: string
  status?: number
  served: 'last_good' | '503'
  snapshot_age_ms?: number
  origin?: string
  /** 只带 err.name / cause code 类分类信息，不带 message（可能内嵌 env 值） */
  detail?: string
}

export function logFeedDegraded(entry: FeedDegradedLog): void {
  console.error(`[feed] ${JSON.stringify({ event: 'feed_degraded', ...entry })}`)
}

/**
 * origin 靠请求头兜底（NAVHUB_SITE_URL 未配置）时的 warn。
 * 口径统一到 configured-only 有硬门（须先确认生产 env 已配），未确认前
 * 保留请求头兜底、只留这一行让运维能发现 env 未配。
 */
/**
 * feed 响应 Cache-Control 按 origin 来源分档。
 *
 * origin 来自 NAVHUB_SITE_URL 配置时可共享长缓存（成功 3600s、last-good
 * 300s，与既有口径一致）；origin 靠请求头 Host 兜底时 Host 可由客户端
 * 伪造，若仍给 public s-maxage，投毒域名会被 CDN/共享缓存放大给所有
 * 订阅者一小时。硬门（确认生产 env 已配后切 configured-only）未过前
 * 保留兜底可用性，但兜底响应一律 private, no-store，不进共享缓存。
 */
export function feedCacheControl(originFromHeader: boolean, stale = false): string {
  if (originFromHeader) return 'private, no-store'
  return stale
    ? 'public, s-maxage=300, stale-while-revalidate=86400'
    : 'public, s-maxage=3600, stale-while-revalidate=86400'
}

export function logFeedOriginFromHeader(route: FeedDegradedLog['route']): void {
  console.warn(
    `[feed] ${JSON.stringify({ event: 'feed_origin_from_header', route, reason: 'origin_from_header' })}`,
  )
}

/** 从 build 层抛出的带 reason 的 Error 里提取分类（无则 build_error）。 */
export function feedErrorReason(err: unknown): { reason: string; status?: number; detail?: string } {
  if (err instanceof Error) {
    const tagged = err as Error & { reason?: unknown; status?: unknown; detail?: unknown }
    if (typeof tagged.reason === 'string') {
      return {
        reason: tagged.reason,
        ...(typeof tagged.status === 'number' ? { status: tagged.status } : {}),
        ...(typeof tagged.detail === 'string' ? { detail: tagged.detail } : {}),
      }
    }
    return { reason: 'build_error', detail: err.name }
  }
  return { reason: 'build_error', detail: typeof err }
}

/** 构造带 reason 分类的 Error，供 'use cache' 构建层把失败原因带到 GET 层日志。 */
export function feedBuildError(
  message: string,
  reason: string,
  extra?: { status?: number; detail?: string },
): Error {
  return Object.assign(new Error(message), { reason, ...extra })
}

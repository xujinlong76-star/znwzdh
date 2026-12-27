/**
 * feed.xml 进程内 last-good 兜底（2026-12-25，#844）。
 *
 * 病灶：顶层 /feed.xml 取数失败恒回 503 且无负缓存——中枢故障期间
 * 聚合器每次轮询都打穿中枢，订阅端长时间拿不到任何一版 feed
 * （线上实测 2026-12-25 06:49 CST：feed.xml 503，与 health degraded
 * 同期）。主 sitemap 已有 last-good 旧清单兜底（sitemap-deadline.ts），
 * feed 与之对齐：成功生成即存快照，失败先回旧版 200，无快照才 503。
 *
 * 边界：进程内快照，容器重启即失（与 sitemap 同为第一步兜底）；
 * 空 XML 不入存，异常空结果绝不覆盖已有好快照；按 origin 分开，
 * 防多域名串 feed。
 */

export type FeedLastGoodSnapshot = {
  xml: string
  storedAt: number
}

export function createFeedLastGoodStore() {
  const snapshots = new Map<string, FeedLastGoodSnapshot>()
  return {
    get(origin: string): FeedLastGoodSnapshot | null {
      return snapshots.get(origin) ?? null
    },
    set(origin: string, xml: string, now: number = Date.now()): void {
      if (!xml.trim()) return
      snapshots.set(origin, { xml, storedAt: now })
    },
  }
}

/** 顶层 /feed.xml 的进程内单例。 */
export const feedLastGood = createFeedLastGoodStore()

/**
 * /videos/feed.xml 的独立实例（2026-12-26 F1）：与顶层分开存，
 * 同 origin 下两份 feed 内容不同，共用一个 Map 会互相串版。
 */
export const videoFeedLastGood = createFeedLastGoodStore()

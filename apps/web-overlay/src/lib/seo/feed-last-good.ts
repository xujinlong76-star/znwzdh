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
 * 防多域名串 feed；条数封顶 LRU 淘汰，请求头 origin 灌注不撑爆内存。
 */

export type FeedLastGoodSnapshot = {
  xml: string
  storedAt: number
}

/**
 * 快照条数上限（2027-01-02 维护轮，#844）：键为 origin，而顶层 feed
 * 在 NAVHUB_SITE_URL 未配时 origin 来自请求头——伪造 Host 每次成功
 * 生成即存一份完整 feed XML，无上限的 Map 可被无限灌注撑爆进程
 * 内存（#1888 堵的是共享缓存放大面，此为进程内面）。合法 origin
 * 只有配置域名与 www/apex 等个位数，8 条足够；超限按 LRU 淘汰最久
 * 未刷新的，合法 origin 每轮成功生成都会刷新保活。
 */
export const FEED_LAST_GOOD_MAX_ORIGINS = 8

export function createFeedLastGoodStore(maxOrigins: number = FEED_LAST_GOOD_MAX_ORIGINS) {
  const cap =
    Number.isFinite(maxOrigins) && maxOrigins >= 1
      ? Math.floor(maxOrigins)
      : FEED_LAST_GOOD_MAX_ORIGINS
  const snapshots = new Map<string, FeedLastGoodSnapshot>()
  return {
    get(origin: string): FeedLastGoodSnapshot | null {
      return snapshots.get(origin) ?? null
    },
    set(origin: string, xml: string, now: number = Date.now()): void {
      if (!xml.trim()) return
      // 先删后插刷新 LRU 顺序：Map 迭代序即插入序，队首为最久未刷新
      snapshots.delete(origin)
      snapshots.set(origin, { xml, storedAt: now })
      while (snapshots.size > cap) {
        const oldest = snapshots.keys().next().value
        if (oldest === undefined) break
        snapshots.delete(oldest)
      }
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

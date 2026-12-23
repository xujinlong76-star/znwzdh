import type { NavigationItem, NavigationSubItem } from '@/types/navigation'

/**
 * 视频卡片投影（/api/videos?view=card 与 /videos 服务端首屏共用，#844）。
 *
 * 三层消费面白名单，按「谁读什么」从调用点反推：
 *   CARD_ITEM_TOP  video-card.tsx 读的条目顶层字段（含 mediaProxyIconUrl，
 *                  B 站封面必走预签代理，调用方须先签名再投影）
 *   CARD_VC_KEYS   video-card / video-content / video-search-index /
 *                  video-recommendation 读的 videoConfig 子字段
 *                  （含 subCategoryId：推荐同子分类判定真读，按需链路此前漏带）
 *   CAT_TOP/SUB_TOP 分类与子分类壳（子分类 icon/enabled 为 video-content 真读），
 *                  items 由投影重建
 * 已知丢弃：bvid/aid/cid/videoId/authorUrl（播放走详情页）、harvestedAt/
 * lastVerifiedAt/healthStatus/indexable/trendKeyword/failStreak（服务端治理
 * 字段；ItemList JSON-LD 的 indexable/healthStatus 过滤必须在投影前算）、
 * chapters/transcript/danmaku/mirrors、stats 的 likes/coins/favorites/danmaku。
 * publishedAt 原样透传（string / undefined 混存），不 Date.parse、不给默认值：
 * 删它会破坏「最新发布/收录」排序（见 video-card-on-demand.test.ts 头注）。
 *
 * 背景（2026-12-24 实测）：/videos 首屏此前只 slice(0,10)/子方向、未走本
 * 投影，788 条完整视频对象进 flight，页面 1,703,960B、flight 约 1.10MB 字符，
 * 为枢纽页第二大载荷；按需链路 view=card 早已投影，两条链路口径分叉。
 */
const CARD_ITEM_TOP = ['id', 'title', 'href', 'description', 'icon', 'tags', 'enabled', 'mediaProxyIconUrl'] as const
const CARD_VC_KEYS = ['type', 'sourceType', 'durationSec', 'author', 'stats', 'subCategoryId', 'subCategoryTitle', 'tags', 'difficulty', 'publishedAt', 'qualityScore', 'freshnessScore', 'pinned'] as const
const CARD_CAT_TOP = ['id', 'title', 'description', 'icon', 'enabled', 'totalCount'] as const
const CARD_SUB_TOP = ['id', 'title', 'description', 'icon', 'enabled', 'totalCount'] as const

// 只保留卡片渲染需要的视频条目字段
export function projectCardItem(it: NavigationSubItem): NavigationSubItem {
  const out: Record<string, unknown> = {}
  for (const k of CARD_ITEM_TOP) if (it[k] !== undefined) out[k] = it[k]
  if (it.videoConfig) {
    const vc: Record<string, unknown> = {}
    for (const k of CARD_VC_KEYS) {
      if (k === 'stats') {
        const views = it.videoConfig.stats?.views
        if (views !== undefined) vc.stats = { views }
      } else if (it.videoConfig[k] !== undefined) {
        vc[k] = it.videoConfig[k]
      }
    }
    if (Object.keys(vc).length) out.videoConfig = vc
  }
  return out as unknown as NavigationSubItem
}

// 只保留卡片渲染需要的分类字段
export function projectCardCategory(cat: NavigationItem): NavigationItem {
  const out: Record<string, unknown> = {}
  for (const k of CARD_CAT_TOP) if (cat[k] !== undefined) out[k] = cat[k]
  out.items = (cat.items || []).map(projectCardItem)
  out.subCategories = (cat.subCategories || []).map((sub) => {
    const s: Record<string, unknown> = {}
    for (const k of CARD_SUB_TOP) if (sub[k] !== undefined) s[k] = sub[k]
    s.items = (sub.items || []).map(projectCardItem)
    return s
  })
  return out as unknown as NavigationItem
}

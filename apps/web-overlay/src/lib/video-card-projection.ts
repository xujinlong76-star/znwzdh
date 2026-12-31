import type { NavigationItem, NavigationSubItem } from '@/types/navigation'

/**
 * /videos 卡片投影（view=card 与首屏 SSR 共用，2026-12-27 A 方案抽出）。
 *
 * 此前白名单+投影只活在 app/api/videos/route.ts 内，首屏 page.tsx 用不上，
 * 只能全字段下发：公网实测 /videos 1,706,087B，其中单份 RSC flight
 * ~640KB / ~394 条全字段条目（chapters/transcript/danmaku/mirrors 等）。
 * 抽到 lib 后 route 与 page 共用同一实现，禁止复制第二份白名单（必漂移）。
 *
 * 三层消费面白名单，按「谁读什么」从调用点反推：
 *   ITEM_TOP   video-card.tsx 读的条目顶层字段（含 mediaProxyIconUrl，B 站封面必走预签代理）
 *   CARD_VC    video-card.tsx / video-content.tsx 读的 videoConfig 子字段
 *   CAT_TOP / SUB_TOP  分类与子分类壳，items 由投影重建
 * 已知丢弃：videoConfig 的脏键 p（不在 VideoConfig 类型里）、stats 的
 * likes/coins/favorites/danmaku（另 4 处采集/评分消费方不在 /videos 渲染路径，走完整响应）；
 * 首屏侧另丢 slug/hoverDescription/hubId/healthStatus/indexable 等——
 * video-card/video-content 均不读（2026-12-27 已核）；ItemList JSON-LD
 * 靠 indexable/healthStatus 过滤，page.tsx 必须在投影前构建 visibleVideos。
 * SUB_TOP 无 enabled：禁用子分类已由 data-loader filterNavigationData
 * 在服务端剔除，客户端 visibleNavigationData 也识别 totalCount 非零的折叠壳。
 * publishedAt 原样透传（string / undefined 混存），不 Date.parse、不给默认值。
 *
 * 调用顺序纪律：先签名（signCategory / withSignedVideoIcons）生成
 * mediaProxyIconUrl，再投影——反序会先剥掉 icon，令签名早退，静默破图。
 */
const CARD_ITEM_TOP = ['id', 'title', 'href', 'icon', 'enabled', 'mediaProxyIconUrl'] as const
const CARD_VC_KEYS = ['type', 'sourceType', 'durationSec', 'author', 'stats', 'subCategoryTitle', 'difficulty', 'publishedAt', 'qualityScore', 'freshnessScore', 'pinned'] as const
const CARD_CAT_TOP = ['id', 'title', 'description', 'icon', 'enabled', 'totalCount'] as const
const CARD_SUB_TOP = ['id', 'title', 'description', 'totalCount'] as const

export const INITIAL_VISIBLE_CATEGORIES = 2
type CardView = 'initial' | 'catalog'

// view=card 同时供应搜索索引：只有首屏可以截短简介。按码点切，避免拆开 emoji。
export function projectCardItem(it: NavigationSubItem, view: CardView = 'initial'): NavigationSubItem {
  const out: Record<string, unknown> = {}
  for (const k of CARD_ITEM_TOP) if (it[k] !== undefined) out[k] = it[k]
  if (it.description !== undefined) {
    out.description = view === 'initial' && typeof it.description === 'string' && it.description.length > 180
      ? Array.from(it.description).slice(0, 180).join('')
      : it.description
  }
  // 卡片优先用视频标签，推荐系统还读站点标签。相同列表始终只留顶层一份；
  // 仅完整目录在两套标签含义不同时保留各自的字段。
  const videoTags = it.videoConfig?.tags
  const tags = videoTags?.length ? videoTags : it.tags
  if (tags?.length) out.tags = tags
  if (it.videoConfig) {
    const vc: Record<string, unknown> = {}
    if (view === 'catalog' && videoTags?.length && it.tags?.length &&
        (it.tags.length !== videoTags.length || it.tags.some((tag, i) => tag !== videoTags[i]))) {
      out.tags = it.tags
      vc.tags = videoTags
    }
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
export function projectCardCategory(cat: NavigationItem, view: CardView = 'catalog'): NavigationItem {
  const out: Record<string, unknown> = {}
  for (const k of CARD_CAT_TOP) if (cat[k] !== undefined) out[k] = cat[k]
  const project = (it: NavigationSubItem) => projectCardItem(it, view)
  out.items = (cat.items || []).map(project)
  out.subCategories = (cat.subCategories || []).map((sub) => {
    const s: Record<string, unknown> = {}
    for (const k of CARD_SUB_TOP) if (sub[k] !== undefined) s[k] = sub[k]
    s.items = (sub.items || []).map(project)
    return s
  })
  return out as unknown as NavigationItem
}

export function projectInitialCardCategory(cat: NavigationItem): NavigationItem {
  return projectCardCategory(cat, 'initial')
}

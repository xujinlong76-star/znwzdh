/**
 * 首页次世代 DIY 可视化排版与分类编排纯算法 (Web 客户端运行时)
 */
import { VALID_CARD_DISPLAY_MODES, type CardDisplayMode } from './card-display-modes'
import { migrateLayoutToV2, type WorkspaceLayoutV2 } from './workspace-layout-v2'
import { hrefShapeOk, SAFE_HREF_RE, SAFE_WALLPAPER_RE } from '../safe-url'

export interface CategoryLayoutOptions {
  categoryOrder?: string[]
  pinnedCategoryIds?: string[]
  hiddenCategoryIds?: string[]
}

/**
 * 1. 分类拓扑重排与置顶优先过滤
 */
export function sortCategoriesWithOverrides<T extends { id: string }>(
  categories: T[],
  options: CategoryLayoutOptions = {}
): T[] {
  const { categoryOrder = [], pinnedCategoryIds = [], hiddenCategoryIds = [] } = options

  const visible = categories.filter((c) => !hiddenCategoryIds.includes(c.id))

  return [...visible].sort((a, b) => {
    const aPinned = pinnedCategoryIds.includes(a.id)
    const bPinned = pinnedCategoryIds.includes(b.id)

    if (aPinned && !bPinned) return -1
    if (!aPinned && bPinned) return 1

    if (categoryOrder.length > 0) {
      const aIdx = categoryOrder.indexOf(a.id)
      const bIdx = categoryOrder.indexOf(b.id)
      if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx
      if (aIdx !== -1) return -1
      if (bIdx !== -1) return 1
    }

    return 0
  })
}

/**
 * 2. 调整分类次序（上移/下移）
 */
export function shiftCategoryOrder(
  currentOrder: string[],
  categoryId: string,
  direction: 'up' | 'down',
  allIds: string[] = []
): string[] {
  const order = currentOrder.length > 0 ? [...currentOrder] : [...allIds]
  for (const id of allIds) {
    if (!order.includes(id)) {
      order.push(id)
    }
  }

  const index = order.indexOf(categoryId)
  if (index === -1) return order

  const targetIndex = direction === 'up' ? index - 1 : index + 1
  if (targetIndex < 0 || targetIndex >= order.length) return order

  const [removed] = order.splice(index, 1)
  if (removed !== undefined) {
    order.splice(targetIndex, 0, removed)
  }

  return order
}

/**
 * 2.1 拖拽定向重排分类次序：支持将 sourceId 拖动至 targetId 的 before 或 after 位置
 */
export function reorderCategoryToTarget(
  currentOrder: string[],
  sourceId: string,
  targetId: string,
  position: 'before' | 'after' = 'before',
  allIds: string[] = []
): string[] {
  if (sourceId === targetId) return currentOrder

  const order = currentOrder.length > 0 ? [...currentOrder] : [...allIds]
  for (const id of allIds) {
    if (!order.includes(id)) {
      order.push(id)
    }
  }

  const sourceIndex = order.indexOf(sourceId)
  if (sourceIndex === -1) return order

  const [removed] = order.splice(sourceIndex, 1)
  if (removed === undefined) return order

  const targetIndex = order.indexOf(targetId)
  if (targetIndex === -1) {
    order.push(removed)
    return order
  }

  const insertIndex = position === 'after' ? targetIndex + 1 : targetIndex
  order.splice(insertIndex, 0, removed)

  return order
}

/**
 * 3. 分类内站点排序算法：置顶站点优先排列在最前，其余保持原序
 */
export function sortCategoryItemsWithPinned<T extends { id: string }>(
  items: T[],
  pinnedItemIds: string[] = []
): T[] {
  if (!pinnedItemIds || pinnedItemIds.length === 0) return items

  return [...items].sort((a, b) => {
    const aPinned = pinnedItemIds.includes(a.id)
    const bPinned = pinnedItemIds.includes(b.id)

    if (aPinned && !bPinned) return -1
    if (!aPinned && bPinned) return 1
    if (aPinned && bPinned) {
      return pinnedItemIds.indexOf(a.id) - pinnedItemIds.indexOf(b.id)
    }
    return 0
  })
}

/**
 * 3b. Phase 1 自由拖拽排序覆写（LayoutOverrides 视图解耦）：
 * 优先按 `customOrder`（siteOrderByCategory[containerId]）的精确序号排布，
 * 未记录的新增站点按既有 `sortCategoryItemsWithPinned` 稳定追加在后，绝不修改原始 Catalog。
 */
export function sortCategoryItemsWithOrder<T extends { id: string }>(
  items: T[],
  customOrder?: string[],
  pinnedItemIds: string[] = [],
): T[] {
  if (!customOrder || customOrder.length === 0) {
    return sortCategoryItemsWithPinned(items, pinnedItemIds)
  }
  const rankMap = new Map<string, number>()
  for (let i = 0; i < customOrder.length; i += 1) {
    const id = customOrder[i]
    if (id && !rankMap.has(id)) rankMap.set(id, i)
  }
  const ordered: T[] = []
  const remainder: T[] = []
  for (const item of items) {
    if (rankMap.has(item.id)) ordered.push(item)
    else remainder.push(item)
  }
  ordered.sort((a, b) => (rankMap.get(a.id) ?? 0) - (rankMap.get(b.id) ?? 0))
  const sortedRemainder = sortCategoryItemsWithPinned(remainder, pinnedItemIds)
  return [...ordered, ...sortedRemainder]
}

/**
 * 4. 切换指定分类内某站点的置顶状态
 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export function togglePinnedSiteInCategory(
  currentPinnedMap: Record<string, string[]>,
  categoryId: string,
  siteId: string
): Record<string, string[]> {
  const currentList = Array.isArray(currentPinnedMap[categoryId]) ? currentPinnedMap[categoryId] : []
  const isPinned = currentList.includes(siteId)
  const nextList = isPinned
    ? currentList.filter((id) => id !== siteId)
    : [...currentList, siteId]

  return {
    ...currentPinnedMap,
    [categoryId]: nextList,
  }
}

/**
 * 5. 时间半衰期自适应热度衰减推荐排序算法
 */
export interface AdaptiveRankingOptions {
  pinnedItemIds?: string[]
  now: number
  halfLifeDays?: number
  visitStats?: Record<string, { count: number; lastVisitedAt?: number }>
}

export function computeAdaptiveSiteRanking<
  T extends {
    id: string
    weight?: number
    liveMetrics?: { githubStars?: number }
    trendScore?: number
  }
>(items: T[], options: AdaptiveRankingOptions): T[] {
  const {
    pinnedItemIds = [],
    // now 必填（Cache Components：预渲染期不允许 Date.now() 默认值）；
    // 调用方挂载后传真实时刻，预渲染/首帧传 0（此时 visitStats 为空，
    // now 不参与任何条目的衰减计算）。
    now,
    halfLifeDays = 7,
    visitStats = {},
  } = options

  const halfLifeMs = halfLifeDays * 24 * 60 * 60 * 1000
  const lambda = Math.LN2 / halfLifeMs

  const computeItemScore = (item: T): number => {
    let score = 0
    const isPinned = pinnedItemIds.includes(item.id)
    if (isPinned) {
      score += 10000 - pinnedItemIds.indexOf(item.id) * 10
    }

    if (typeof item.weight === 'number' && item.weight > 0) {
      score += item.weight * 2
    }

    const stat = Object.hasOwn(visitStats, item.id) ? visitStats[item.id] : undefined
    if (stat) {
      const dt = Math.max(0, now - (stat.lastVisitedAt || now))
      const recencyFactor = Math.exp(-lambda * dt)
      score += stat.count * 10 * recencyFactor
    }

    if (item.liveMetrics?.githubStars) {
      score += Math.min(15, (item.liveMetrics.githubStars / 1000) * 0.5)
    }

    if (item.trendScore) {
      score += item.trendScore * 5
    }

    return score
  }

  return [...items].sort((a, b) => {
    const scoreA = computeItemScore(a)
    const scoreB = computeItemScore(b)
    if (scoreA !== scoreB) {
      return scoreB - scoreA
    }
    return 0
  })
}

/**
 * 6. 人机工程学与香农信息熵排版健康度评估算法
 */
export interface LayoutHealthReport {
  score: number
  level: 'excellent' | 'good' | 'fair' | 'poor'
  shannonEntropy: number
  normalizedEntropy: number
  totalCategories: number
  visibleCategories: number
  hiddenCategories: number
  pinnedCategories: number
  totalSites: number
  emptyCategoriesCount: number
  overloadedCategoriesCount: number
  suggestions: string[]
}

export function evaluateLayoutErgonomics<
  TCat extends { id: string; title: string; items?: any[]; subCategories?: any[] }
>(categories: TCat[], options: CategoryLayoutOptions = {}): LayoutHealthReport {
  const { pinnedCategoryIds = [], hiddenCategoryIds = [] } = options

  const visibleCats = categories.filter((c) => !hiddenCategoryIds.includes(c.id))
  const totalCategories = categories.length
  const visibleCategories = visibleCats.length
  const hiddenCategories = hiddenCategoryIds.length
  const pinnedCategories = pinnedCategoryIds.length

  const suggestions: string[] = []
  let totalSites = 0
  const categoryCounts: { id: string; title: string; count: number }[] = []

  for (const cat of visibleCats) {
    const directCount = Array.isArray(cat.items) ? cat.items.length : 0
    const subCount = Array.isArray(cat.subCategories)
      ? cat.subCategories.reduce((acc, sub) => acc + (Array.isArray(sub.items) ? sub.items.length : 0), 0)
      : 0
    const count = directCount + subCount
    totalSites += count
    categoryCounts.push({ id: cat.id, title: cat.title, count })
  }

  let emptyCategoriesCount = 0
  let overloadedCategoriesCount = 0

  for (const c of categoryCounts) {
    if (c.count === 0) {
      emptyCategoriesCount++
      suggestions.push(`分类「${c.title}」暂无站点收录，建议在排版工坊中隐藏以保持页面整洁`)
    } else if (c.count > 30) {
      overloadedCategoriesCount++
      suggestions.push(`分类「${c.title}」收录 ${c.count} 个站点，建议拆分子分类或开启紧凑条形模式`)
    }
  }

  let shannonEntropy = 0
  // 无样本/单分类时熵口径无从谈起，初值 0 不报「完美均匀」
  let normalizedEntropy = 0

  if (totalSites > 0 && visibleCategories > 1) {
    for (const c of categoryCounts) {
      if (c.count > 0) {
        const p = c.count / totalSites
        shannonEntropy -= p * Math.log2(p)
      }
    }
    const maxEntropy = Math.log2(visibleCategories)
    // 单分类（visibleCategories=1）时 maxEntropy=0，熵口径无从谈起，归 0 不报「完美均匀」
    normalizedEntropy = maxEntropy > 0 ? Number((shannonEntropy / maxEntropy).toFixed(3)) : 0
  }

  let score = 100
  score -= emptyCategoriesCount * 8
  score -= overloadedCategoriesCount * 5

  if (normalizedEntropy < 0.5 && visibleCategories > 2 && totalSites > 0) {
    score -= Math.round((0.5 - normalizedEntropy) * 30)
    suggestions.push('各分类站点数量分布显著倾斜，建议合理归类')
  }

  if (visibleCategories === 0) {
    score = 0
    suggestions.push('当前所有分类均已被隐藏，首页处于空白状态')
  } else if (visibleCategories > 25) {
    score -= (visibleCategories - 25) * 2
    suggestions.push('可见分类过多（>25 个），建议隐藏不常用分类以降低认知负荷')
  }

  if (pinnedCategories >= 1 && pinnedCategories <= 5) {
    score = Math.min(100, score + 4)
  }

  score = Math.max(0, Math.min(100, score))

  let level: 'excellent' | 'good' | 'fair' | 'poor' = 'poor'
  if (score >= 85) level = 'excellent'
  else if (score >= 70) level = 'good'
  else if (score >= 50) level = 'fair'

  if (suggestions.length === 0) {
    suggestions.push('当前排版信息架构极佳，分类分布均衡，视觉负荷健康。')
  }

  return {
    score,
    level,
    shannonEntropy: Number(shannonEntropy.toFixed(3)),
    normalizedEntropy,
    totalCategories,
    visibleCategories,
    hiddenCategories,
    pinnedCategories,
    totalSites,
    emptyCategoriesCount,
    overloadedCategoriesCount,
    suggestions,
  }
}

/**
 * 7. 3-Way 差异比对与无损合并引擎
 */
export interface DIYConfigPayload {
  viewMode?: 'hybrid' | 'classic' | 'workbench'
  cardDisplayMode?: CardDisplayMode
  canvasBackground?: 'mesh' | 'dots' | 'grid' | 'aurora' | 'clean'
  accentColor?: string
  heroDeckCollapsed?: boolean
  heroDeckWidgets?: string[]
  categoryOrder?: string[]
  pinnedCategoryIds?: string[]
  hiddenCategoryIds?: string[]
  pinnedSiteIdsByCategory?: Record<string, string[]>
  customCategories?: Array<{ id: string; title: string; icon?: string; items?: any[] }>
}

/**
 * 合并本机与云端 DIY 配置：置顶/隐藏分类取并集，分类顺序本机优先，自定义分类本机覆盖云端，置顶站点按分类取并集。
 * @param local 本机配置
 * @param remote 云端配置
 * @returns 合并后的配置
 */
export function mergeDIYLayoutConfigs(
  local: DIYConfigPayload,
  remote: DIYConfigPayload
) {
  const localPinned = new Set(local.pinnedCategoryIds || [])
  const remotePinned = new Set(remote.pinnedCategoryIds || [])
  const mergedPinnedSet = new Set([...localPinned, ...remotePinned])

  const localHidden = new Set(local.hiddenCategoryIds || [])
  const remoteHidden = new Set(remote.hiddenCategoryIds || [])
  const mergedHiddenSet = new Set([...localHidden, ...remoteHidden])

  const orderList: string[] = []
  const orderSet = new Set<string>()

  for (const id of local.categoryOrder || []) {
    if (!orderSet.has(id)) {
      orderSet.add(id)
      orderList.push(id)
    }
  }
  for (const id of remote.categoryOrder || []) {
    if (!orderSet.has(id)) {
      orderSet.add(id)
      orderList.push(id)
    }
  }

  const customMap = new Map<string, any>()
  for (const cat of remote.customCategories || []) {
    if (cat && cat.id) customMap.set(cat.id, { ...cat })
  }
  for (const cat of local.customCategories || []) {
    if (cat && cat.id) customMap.set(cat.id, { ...cat })
  }

  const mergedPinnedSitesMap: Record<string, string[]> = {
    ...(remote.pinnedSiteIdsByCategory || {}),
  }
  for (const [catId, siteIds] of Object.entries(local.pinnedSiteIdsByCategory || {})) {
    const existing = new Set(Array.isArray(mergedPinnedSitesMap[catId]) ? mergedPinnedSitesMap[catId] : [])
    for (const sid of siteIds) {
      existing.add(sid)
    }
    setOwnRecordValue(mergedPinnedSitesMap, catId, Array.from(existing))
  }

  return {
    merged: {
      viewMode: local.viewMode || remote.viewMode || 'hybrid',
      cardDisplayMode: local.cardDisplayMode || remote.cardDisplayMode || 'standard',
      canvasBackground: local.canvasBackground || remote.canvasBackground || 'mesh',
      accentColor: local.accentColor || remote.accentColor || 'default',
      heroDeckCollapsed: local.heroDeckCollapsed ?? remote.heroDeckCollapsed ?? false,
      heroDeckWidgets: Array.isArray(local.heroDeckWidgets) && local.heroDeckWidgets.length > 0
        ? local.heroDeckWidgets
        : remote.heroDeckWidgets,
      categoryOrder: orderList,
      pinnedCategoryIds: Array.from(mergedPinnedSet),
      hiddenCategoryIds: Array.from(mergedHiddenSet),
      pinnedSiteIdsByCategory: mergedPinnedSitesMap,
      customCategories: Array.from(customMap.values()),
    },
  }
}

/**
 * 8. 关键词重合度分类推荐（**本地启发式，不是 AI**）
 *
 * 这里唯一的判据是「分类名/分词是否出现在标题+描述+URL 里」，没有模型、没有语料。
 * 因此 confidence 的口径是**重合度得分**，上限 0.85：曾经用 `Math.min(0.99, …)`
 * 配合界面上的「AI 推荐分类（99% 匹配）」，把一个字符串包含判断包装成模型置信度，
 * 用户会以为后端真的做了语义理解，从而不再核对就采纳错误的归类。
 */
export interface CategorySuggestion {
  categoryId: string
  categoryTitle: string
  /** 关键词重合度得分（0.3~0.85），不是概率 */
  confidence: number
  matchReason: string
  /** 判定来源：目前是纯关键词启发式，未来接真模型时这里会是 'llm' */
  method: 'keyword'
}

/** 启发式得分的天花板：字符串包含判断永远不该自称 100% */
const KEYWORD_SCORE_CEILING = 0.85

export function suggestCategoryForSite<TCat extends { id: string; title: string }>(
  site: { title: string; href?: string; description?: string },
  categories: TCat[]
): CategorySuggestion | null {
  if (!categories || categories.length === 0 || !site.title) return null

  const targetText = `${site.title} ${site.description || ''} ${site.href || ''}`.toLowerCase()

  let bestCat: TCat | null = null
  let maxScore = 0
  let reason = ''

  for (const cat of categories) {
    let score = 0
    // 空/空白分类名必须跳过：includes('') 恒真、空白名因拼接串含空格也恒真，
    // 否则脏分类会以满分 0.85 成为「最推荐分类」。非字符串标题同理跳过防崩。
    if (typeof cat.title !== 'string') continue
    const catTitle = cat.title.trim().toLowerCase()
    if (!catTitle) continue

    if (targetText.includes(catTitle)) {
      score += 0.85
      reason = `站点信息直接包含分类名「${cat.title}」`
    } else {
      const catKeywords = catTitle
        .split(/[\s/、,，与和及&·+—_-]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)

      let hits = 0
      const matchedWords: string[] = []
      for (const kw of catKeywords) {
        if (targetText.includes(kw)) {
          hits++
          matchedWords.push(kw)
        }
      }
      if (hits > 0 && catKeywords.length > 0) {
        score += 0.35 + (hits / catKeywords.length) * 0.4
        reason = `命中分类关键词「${matchedWords.join(' / ')}」`
      }
    }

    if (score > maxScore) {
      maxScore = score
      bestCat = cat
    }
  }

  if (bestCat && maxScore >= 0.3) {
    return {
      categoryId: bestCat.id,
      categoryTitle: bestCat.title,
      confidence: Number(Math.min(KEYWORD_SCORE_CEILING, maxScore).toFixed(2)),
      matchReason: reason,
      method: 'keyword',
    }
  }

  return null
}

/**
 * 9. 开箱即用的预设情境模版定义
 */
export interface DIYPreset {
  id: string
  name: string
  description: string
  icon: string
  config: {
    viewMode: 'hybrid' | 'classic' | 'workbench'
    cardDisplayMode: CardDisplayMode
    canvasBackground: 'mesh' | 'dots' | 'grid' | 'aurora' | 'clean'
    density: 'dense' | 'comfortable' | 'spacious'
    heroDeckCollapsed: boolean
    speedDialEnabled?: boolean
    heroDeckWidgets: string[]
  }
}

export const BUILTIN_DIY_PRESETS: DIYPreset[] = [
  {
    id: 'geek-terminal',
    name: '⚡ 极客高密终端 (Geek High-Density)',
    description: '极速胶囊块卡片、工程细网格背景、首屏常驻星标速览坞，专为键盘效率与高密极客打造',
    icon: 'Terminal',
    config: {
      viewMode: 'hybrid',
      cardDisplayMode: 'minimal',
      canvasBackground: 'grid',
      density: 'dense',
      heroDeckCollapsed: false,
      speedDialEnabled: true,
      heroDeckWidgets: ['quick-search', 'quick-tools', 'favorites-dock'],
    },
  },
  {
    id: 'balanced-hub',
    name: '🧭 均衡标准工作台 (Balanced Hub)',
    description: '经典微网格底纹、标准图文平衡卡片、多功能首屏组件与全景分类，日常浏览首选',
    icon: 'Compass',
    config: {
      viewMode: 'hybrid',
      cardDisplayMode: 'standard',
      canvasBackground: 'mesh',
      density: 'comfortable',
      heroDeckCollapsed: false,
      speedDialEnabled: true,
      heroDeckWidgets: ['quick-search', 'clock-pomodoro', 'favorites-dock', 'quick-tools'],
    },
  },
  {
    id: 'visual-gallery',
    name: '🎨 沉浸视觉画廊 (Visual Gallery)',
    description: '柔和极光流光氛围、深度丰富大图文卡片、微动效与品牌指标光晕，视觉体验拉满',
    icon: 'Sparkles',
    config: {
      viewMode: 'hybrid',
      cardDisplayMode: 'rich',
      canvasBackground: 'aurora',
      density: 'comfortable',
      heroDeckCollapsed: false,
      speedDialEnabled: false,
      heroDeckWidgets: ['quick-search', 'favorites-dock'],
    },
  },
  {
    id: 'zen-focus',
    name: '🧘 极简专注流 (Zen Focus)',
    description: '纯净极简背景、宽松呼吸间距、折叠首屏展板、回归最纯粹的书签流与无扰专注',
    icon: 'LayoutGrid',
    config: {
      viewMode: 'classic',
      cardDisplayMode: 'standard',
      canvasBackground: 'clean',
      density: 'spacious',
      heroDeckCollapsed: true,
      speedDialEnabled: false,
      heroDeckWidgets: ['quick-search'],
    },
  },
]

interface SmartAutoTuneResult {
  speedDialPinnedIds: string[]
  speedDialEnabled: boolean
  categoryOrder: string[]
  collapsedCategoryIds: string[]
  enableAdaptiveRanking: boolean
  appliedCounts: {
    speedDialCount: number
    reorderedCount: number
    collapsedCount: number
  }
}

/**
 * 9.1 智能自适应调优算法 (Smart Auto-Tune Engine)
 * 根据本地访问频次与星标收藏，提取 Top 8~12 站点至速览星标坞，前置高频分类，折叠长尾分类
 */
export function computeSmartAutoTune<
  TSite extends { id: string; title: string; weight?: number; featured?: boolean },
  TCat extends { id: string; title: string; items?: any[]; subCategories?: any[] }
>(
  sites: TSite[],
  categories: TCat[],
  visitStats: Record<string, { count: number; lastVisitedAt?: number }> = {},
  favoriteSiteIds: string[] = []
): SmartAutoTuneResult {
  const scoredSites = sites.map((site) => {
    let score = 0
    if (favoriteSiteIds.includes(site.id)) score += 50
    const stat = Object.hasOwn(visitStats, site.id) ? visitStats[site.id] : undefined
    if (stat) score += stat.count * 10
    if (site.featured) score += 20
    if (site.weight) score += site.weight
    return { id: site.id, score }
  })

  scoredSites.sort((a, b) => b.score - a.score)
  const topSites = scoredSites.slice(0, 10).map((s) => s.id)

  const catScores: Record<string, number> = {}
  for (const cat of categories) {
    let score = 0
    // 预设推荐计分：收藏过的站点 +10 分，有访问统计的按访问次数 ×5 加分
    const checkItem = (item: any) => {
      if (!item) return
      if (favoriteSiteIds.includes(item.id)) score += 10
      const stat = Object.hasOwn(visitStats, item.id) ? visitStats[item.id] : undefined
      if (stat) score += stat.count * 5
    }
    if (Array.isArray(cat.items)) cat.items.forEach(checkItem)
    if (Array.isArray(cat.subCategories)) {
      cat.subCategories.forEach((sub: any) => {
        if (Array.isArray(sub.items)) sub.items.forEach(checkItem)
      })
    }
    setOwnRecordValue(catScores, cat.id, score)
  }

  const sortedCatIds = [...categories]
    .sort((a, b) => ((Object.hasOwn(catScores, b.id) ? catScores[b.id] : undefined) || 0) - ((Object.hasOwn(catScores, a.id) ? catScores[a.id] : undefined) || 0))
    .map((c) => c.id)

  const collapsedIds: string[] = []
  for (let i = 8; i < sortedCatIds.length; i++) {
    const id = sortedCatIds[i]!
    if (((Object.hasOwn(catScores, id) ? catScores[id] : undefined) || 0) === 0) {
      collapsedIds.push(id)
    }
  }

  return {
    speedDialPinnedIds: topSites,
    speedDialEnabled: true,
    categoryOrder: sortedCatIds,
    collapsedCategoryIds: collapsedIds,
    enableAdaptiveRanking: true,
    appliedCounts: {
      speedDialCount: topSites.length,
      reorderedCount: sortedCatIds.length,
      collapsedCount: collapsedIds.length,
    },
  }
}

/**
 * 10. 校验并清洗外部导入的 DIY JSON 配置
 *
 * 安全说明：该配置可来自 URL hash / 导入文件 / localStorage，属不可信输入。
 * customWallpaperUrl 会直接进入 style={{ backgroundImage: `url(...)` }}，
 * customCategories[].items[].href 会进入 <Link href>，必须白名单校验否则即 XSS/CSS 注入。
 */
const SAFE_ID_RE = /^[A-Za-z0-9_\-:.]{1,128}$/

/** 卡片不透明度可读性下限 0.88（实测：0.85 时黑壁纸描述文字外推 ≈4.4:1 跌破 AA，0.88 实测 4.60:1） */
export const CARD_OPACITY_MIN = 0.88

/**
 * 卡片不透明度夹取：非数字回退 0.9，夹到 [0.88, 1]。
 * 唯一实现：清洗器、旧配置/旧分享链接读入、迁移都走这里；
 * use-home-diy 的读写端另有两处同口径内联（那个文件不在本次任务范围内，见报告）。
 */
export function clampCardOpacity(v: unknown, fallback = 0.9): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? Math.min(1, Math.max(CARD_OPACITY_MIN, n)) : fallback
}

// 清洗壁纸 URL：非字符串或超 2048 字符返回空串，不合安全白名单返回空串
function cleanWallpaperUrl(v: unknown): string {
  if (typeof v !== 'string') return ''
  const s = v.trim().slice(0, 2048)
  if (!s) return ''
  return hrefShapeOk(s, SAFE_WALLPAPER_RE) ? s : ''
}

/** 壁纸 URL 是否可安全用于 style backgroundImage（供渲染层复用） */
export function isSafeWallpaperUrl(v: unknown): boolean {
  if (typeof v !== 'string' || !v.trim()) return false
  return hrefShapeOk(v.trim().slice(0, 2048), SAFE_WALLPAPER_RE)
}

/** 站点 href 是否可安全渲染（供表单/拖拽入口复用） */
export function isSafeSiteHref(v: unknown): boolean {
  if (typeof v !== 'string' || !v.trim()) return false
  return hrefShapeOk(v.trim().slice(0, 2048), SAFE_HREF_RE)
}

// 清洗站点链接：非字符串或超 2048 字符返回空串，不合安全白名单返回空串
function cleanSiteHref(v: unknown): string {
  if (typeof v !== 'string') return ''
  const s = v.trim().slice(0, 2048)
  if (!s) return ''
  return hrefShapeOk(s, SAFE_HREF_RE) ? s : ''
}

/** 这些键即使能通过 SAFE_ID_RE，也绝不能当作普通 id 写进结果对象（否则改到原型链上） */
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

// id 键是否安全：不在危险键黑名单且合白名单正则
function isSafeIdKey(k: string): boolean {
  return !UNSAFE_OBJECT_KEYS.has(k) && SAFE_ID_RE.test(k)
}

/**
 * 数字直达自定义快拨位的合法键：'1'..'9' 与 '0'。
 * 与 lib/number-dial.ts 的 QUICK_DIAL_DIGITS 同口径——这里不 import 它，
 * diy-presets 是底层纯算法模块，不反向依赖引用了 navhub-api 的 number-dial；
 * 两边漂移由 quick-dial-slots.test.ts 的「十位全保留」断言拦住。
 */
const QUICK_DIAL_DIGIT_SET: ReadonlySet<string> = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'])

/**
 * 清洗台账：白名单与上限本来就会吃掉内容，重点是「吃掉多少、为什么」必须能被调用方说出来。
 * 以前的实现只返回 {valid, config}，导入方于是只能写「已全量还原」——这是假话。
 */
interface DropLedger {
  dropped: number
  notes: string[]
  claim(count: number, note: string): void
  note(text: string): void
}

// 新建丢弃台账：claim 记丢弃数与原因，note 只记提示
function createDropLedger(): DropLedger {
  return {
    dropped: 0,
    notes: [],
    // 台账记一笔丢弃：数量大于 0 才累计丢弃数并追加原因
    claim(count: number, note: string) {
      if (!(count > 0)) return
      this.dropped += count
      this.notes.push(note)
    },
    // 台账记一条提示（不计丢弃数）
    note(text: string) {
      this.notes.push(text)
    },
  }
}

/**
 * 清洗 id 列表：只留安全 id，非法 id 与超上限部分记入台账，默认上限 500。
 * @param v 待清洗的值
 * @param ledger 丢弃台账
 * @param label 台账里的字段名
 * @param max 上限，默认 500
 * @returns 清洗后的 id 列表
 */
function cleanIdList(v: unknown, ledger: DropLedger, label: string, max = 500): string[] {
  if (!Array.isArray(v)) return []
  const kept = v.filter((x): x is string => typeof x === 'string' && isSafeIdKey(x))
  const invalid = v.length - kept.length
  ledger.claim(invalid, `${label}：${invalid} 个 id 不在白名单，已丢弃`)
  const out = kept.slice(0, max)
  const overflow = kept.length - out.length
  ledger.claim(overflow, `${label}：超出 ${max} 个上限，截断 ${overflow} 个`)
  return out
}

/**
 * 清洗站点分类重映射表：只留键值都安全的字符串对，非法与超上限部分记入台账，默认上限 500。
 * @param v 待清洗的值
 * @param ledger 丢弃台账
 * @param max 上限，默认 500
 * @returns 清洗后的重映射表
 */
function cleanOverrides(v: unknown, ledger: DropLedger, max = 500): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const entries = Object.entries(v as Record<string, unknown>)
  const out: Record<string, string> = {}
  for (const [k, val] of entries) {
    if (Object.keys(out).length >= max) break
    if (typeof val !== 'string') continue
    if (!isSafeIdKey(k) || !isSafeIdKey(val)) continue
    setOwnRecordValue(out, k, val)
  }
  const accepted = entries.filter(
    ([k, val]) => typeof val === 'string' && isSafeIdKey(k) && isSafeIdKey(val as string),
  ).length
  ledger.claim(entries.length - accepted, `站点分类重映射：${entries.length - accepted} 条键值不在白名单，已丢弃`)
  const overflow = Math.max(0, accepted - max)
  ledger.claim(overflow, `站点分类重映射：超出 ${max} 条上限，截断 ${overflow} 条`)
  return out
}

/**
 * 校验并清洗外部导入的 DIY 配置。
 *
 * 返回带台账：dropped = 被丢弃/截断的用户内容条数，notes = 逐条人话原因。
 * 导入方必须在界面里把这两项说出来，不许再宣称「全量还原」。
 */
export interface DIYSanitizeResult {
  valid: boolean
  config?: any
  error?: string
  dropped: number
  notes: string[]
}

/**
 * 校验并清洗一份 DIY 配置：缺 viewMode/version 直接拒收；枚举值不在白名单时回退并记提示；各字段按白名单与上限清洗，丢弃全部记台账。
 * @param raw 待校验的原始配置
 * @returns 清洗结果（是否有效、错误、丢弃数与提示）
 */
export function validateAndCleanDIYConfig(raw: any): DIYSanitizeResult {
  const ledger = createDropLedger()
  if (!raw || typeof raw !== 'object') {
    return { valid: false, error: '导入的配置文件不是合法的 JSON 对象', dropped: 0, notes: ledger.notes }
  }

  if (typeof raw.viewMode !== 'string' && typeof raw.version !== 'number') {
    return { valid: false, error: '缺失必要的 DIY 配置元数据 (viewMode/version)', dropped: 0, notes: ledger.notes }
  }

  const validViewModes = ['hybrid', 'classic', 'workbench']
  const validCardModes: readonly string[] = VALID_CARD_DISPLAY_MODES
  const validCanvasBgs = ['mesh', 'dots', 'grid', 'aurora', 'clean']

  // 枚举回退不是「丢条目」，但用户选的模式被换掉了，同样得说
  if (typeof raw.viewMode === 'string' && !validViewModes.includes(raw.viewMode)) {
    ledger.note(`视图模式「${String(raw.viewMode).slice(0, 32)}」不在支持列表，已回退 hybrid`)
  }
  if (raw.cardDisplayMode != null && !validCardModes.includes(raw.cardDisplayMode)) {
    ledger.note(`卡片样式「${String(raw.cardDisplayMode).slice(0, 32)}」不在支持列表，已回退 standard`)
  }
  if (raw.canvasBackground != null && !validCanvasBgs.includes(raw.canvasBackground)) {
    ledger.note(`画布背景「${String(raw.canvasBackground).slice(0, 32)}」不在支持列表，已回退 mesh`)
  }

  const categoryDensityOverrides = (() => {
    if (typeof raw.categoryDensityOverrides !== 'object' || raw.categoryDensityOverrides === null || Array.isArray(raw.categoryDensityOverrides)) return {}
    const entries = Object.entries(raw.categoryDensityOverrides as Record<string, unknown>)
    const out: Record<string, any> = {}
    for (const [k, v] of entries) {
      if (!isSafeIdKey(k) || typeof v !== 'string') continue
      const normalizedV = v === 'mini-chip' ? 'minimal' : v
      if (validCardModes.includes(normalizedV)) {
        setOwnRecordValue(out, k, normalizedV)
      }
    }
    return out
  })()

  const heroDeckWidgets = (() => {
    if (!Array.isArray(raw.heroDeckWidgets)) return ['quick-search', 'clock-pomodoro', 'favorites-dock', 'quick-tools']
    const kept = (raw.heroDeckWidgets as unknown[]).filter((w): w is string => typeof w === 'string' && isSafeIdKey(w))
    const invalid = raw.heroDeckWidgets.length - kept.length
    ledger.claim(invalid, `首屏小组件：${invalid} 个 id 不在白名单，已丢弃`)
    const out = kept.slice(0, 32)
    const overflow = kept.length - out.length
    ledger.claim(overflow, `首屏小组件：超出 32 个上限，截断 ${overflow} 个`)
    return out
  })()

  const pinnedSiteIdsByCategory = (() => {
    if (typeof raw.pinnedSiteIdsByCategory !== 'object' || raw.pinnedSiteIdsByCategory === null || Array.isArray(raw.pinnedSiteIdsByCategory)) return {}
    const entries = Object.entries(raw.pinnedSiteIdsByCategory as Record<string, unknown>)
    const out: Record<string, string[]> = {}
    let droppedIds = 0
    let skippedKeys = 0
    for (const [k, v] of entries) {
      if (!isSafeIdKey(k) || !Array.isArray(v)) {
        skippedKeys += 1
        continue
      }
      const kept = (v as unknown[]).filter((x): x is string => typeof x === 'string' && isSafeIdKey(x))
      droppedIds += v.length - kept.length
      const capped = kept.slice(0, 500)
      droppedIds += kept.length - capped.length
      setOwnRecordValue(out, k, capped)
    }
    ledger.claim(skippedKeys, `分类置顶：${skippedKeys} 个分类键非法，已丢弃`)
    ledger.claim(droppedIds, `分类置顶：${droppedIds} 个站点 id 非法或超出 500 上限，已丢弃`)
    return out
  })()

  const wallpaperRaw = (raw as any).customWallpaperUrl ?? (raw as any).wp
  const customWallpaperUrl = cleanWallpaperUrl(wallpaperRaw)
  if (!customWallpaperUrl && typeof wallpaperRaw === 'string' && wallpaperRaw.trim()) {
    ledger.claim(1, '自定义壁纸：地址不在 http/https/相对路径/data:image 白名单，已忽略')
  }

  // 数字直达自定义快拨位：键只能是 '1'..'9'/'0'（与 lib/number-dial.ts 的
  // QUICK_DIAL_DIGITS 同口径），值只能是合法站点 id；非法键/非字符串值丢弃，
  // 同一站点占多个位是允许的（不校验、不警告），失效 id 保留（解析时按空位处理）。
  const quickDialSlots = (() => {
    if (typeof raw.quickDialSlots !== 'object' || raw.quickDialSlots === null || Array.isArray(raw.quickDialSlots)) return {}
    const out: Record<string, string> = {}
    let dropped = 0
    for (const [k, v] of Object.entries(raw.quickDialSlots as Record<string, unknown>)) {
      if (!QUICK_DIAL_DIGIT_SET.has(k) || typeof v !== 'string' || !isSafeIdKey(v)) {
        dropped += 1
        continue
      }
      setOwnRecordValue(out, k, v)
    }
    ledger.claim(dropped, `数字快拨：${dropped} 个绑定非法，已丢弃`)
    return out
  })()

  const customCategories = Array.isArray(raw.customCategories)
    ? (() => {
        const list = raw.customCategories as any[]
        const kept = list.slice(0, 100)
        ledger.claim(list.length - kept.length, `自定义分类：超出 100 个上限，截断 ${list.length - kept.length} 个`)
        const usedIds = new Set<string>()
        return kept.map((c: any) => {
          const rawItems = Array.isArray(c?.items) ? (c.items as any[]) : []
          let unsafeItems = 0
          const mapped = rawItems
            .map((i: any) => {
              const href = cleanSiteHref(i?.href)
              // 非法 href 直接丢弃该站点（不收录 javascript:/data:text/html 等）
              if (!href) {
                unsafeItems += 1
                return null
              }
              return {
                id: i && isSafeIdKey(String(i.id || '')) ? String(i.id) : `item_${Date.now()}`,
                title: String(i.title || '').slice(0, 128),
                href,
                icon: i.icon ? String(i.icon).slice(0, 512) : undefined,
                description: i.description ? String(i.description).slice(0, 512) : undefined,
              }
            })
            .filter(Boolean)
          ledger.claim(unsafeItems, `自定义分类站点：${unsafeItems} 条链接协议不安全，已丢弃`)
          const capped = mapped.slice(0, 500)
          ledger.claim(mapped.length - capped.length, `自定义分类站点：单个分类超出 500 条上限，截断 ${mapped.length - capped.length} 条`)
          const rawId = c && isSafeIdKey(String(c.id || '')) ? String(c.id) : ''
          const fallbackId = `custom_${Date.now()}_${usedIds.size}`
          const id = rawId && !usedIds.has(rawId) ? rawId : fallbackId
          usedIds.add(id)
          return {
            id,
            title: String(c?.title || '自定义分类').slice(0, 64),
            icon: String(c?.icon || 'FolderHeart').slice(0, 64),
            items: capped,
            createdAt: Number(c?.createdAt) || Date.now(),
          }
        })
      })()
    : []

  const siteOrderByCategory = (() => {
    const rawOrder = (raw as { siteOrderByCategory?: unknown }).siteOrderByCategory
    if (typeof rawOrder !== 'object' || rawOrder === null || Array.isArray(rawOrder)) return {}
    const out: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(rawOrder as Record<string, unknown>)) {
      if (!isSafeIdKey(k) || !Array.isArray(v)) continue
      const seen = new Set<string>()
      const kept: string[] = []
      for (const entry of v) {
        if (typeof entry === 'string' && isSafeIdKey(entry) && !seen.has(entry)) {
          seen.add(entry)
          kept.push(entry)
          if (kept.length >= 500) break
        }
      }
      if (kept.length > 0) setOwnRecordValue(out, k, kept)
    }
    return out
  })()

  const blockOverrides = (() => {
    const rawBlocks = (raw as { blockOverrides?: unknown }).blockOverrides
    if (typeof rawBlocks !== 'object' || rawBlocks === null || Array.isArray(rawBlocks)) return {}
    const out: Record<string, { colSpan?: number; rowSpan?: number; order?: number }> = {}
    for (const [k, v] of Object.entries(rawBlocks as Record<string, unknown>)) {
      if (!isSafeIdKey(k) || typeof v !== 'object' || v === null || Array.isArray(v)) continue
      const rec = v as { colSpan?: unknown; rowSpan?: unknown; order?: unknown }
      const item: { colSpan?: number; rowSpan?: number; order?: number } = {}
      if (typeof rec.colSpan === 'number' && Number.isFinite(rec.colSpan)) {
        item.colSpan = Math.min(12, Math.max(1, Math.round(rec.colSpan)))
      }
      if (typeof rec.rowSpan === 'number' && Number.isFinite(rec.rowSpan)) {
        item.rowSpan = Math.min(12, Math.max(1, Math.round(rec.rowSpan)))
      }
      if (typeof rec.order === 'number' && Number.isFinite(rec.order)) {
        item.order = Math.max(0, Math.round(rec.order))
      }
      if (Object.keys(item).length > 0) setOwnRecordValue(out, k, item)
    }
    return out
  })()

  const workspaceLayoutV2: WorkspaceLayoutV2 | undefined = (() => {
    const rawV2 = (raw as { workspaceLayoutV2?: unknown }).workspaceLayoutV2
    if (!rawV2 || typeof rawV2 !== 'object' || Array.isArray(rawV2)) return undefined
    return migrateLayoutToV2({ workspaceLayoutV2: rawV2, siteOrderByCategory, pinnedSiteIdsByCategory })
  })()

  const cleaned = {
    version: 3,
    viewMode: validViewModes.includes(raw.viewMode) ? raw.viewMode : 'hybrid',
    cardDisplayMode: validCardModes.includes(raw.cardDisplayMode) ? raw.cardDisplayMode : 'standard',
    canvasBackground: validCanvasBgs.includes(raw.canvasBackground) ? raw.canvasBackground : 'mesh',
    accentColor: typeof raw.accentColor === 'string' ? raw.accentColor : 'default',
    heroDeckCollapsed: Boolean(raw.heroDeckCollapsed),
    heroDeckWidgets,
    enableAdaptiveRanking: Boolean(raw.enableAdaptiveRanking),
    // P0-B：排序方式与布尔镜像同源；非法值不丢弃、按旧布尔值派生（升级兼容），
    // 否则导入/快照恢复会把用户选的「我的常用」静默洗掉。
    rankingMode: (['adaptive', 'default', 'frequent'] as readonly string[]).includes(
      raw.rankingMode,
    )
      ? raw.rankingMode
      : raw.enableAdaptiveRanking
        ? 'adaptive'
        : 'default',
    categoryOrder: cleanIdList(raw.categoryOrder, ledger, '分类顺序'),
    pinnedCategoryIds: cleanIdList(raw.pinnedCategoryIds, ledger, '置顶分类'),
    hiddenCategoryIds: cleanIdList(raw.hiddenCategoryIds, ledger, '隐藏分类'),
    collapsedCategoryIds: cleanIdList(raw.collapsedCategoryIds, ledger, '折叠分类'),
    pinnedSiteIdsByCategory,
    siteOrderByCategory,
    blockOverrides,
    ...(workspaceLayoutV2 ? { workspaceLayoutV2 } : {}),
    categoryDensityOverrides,
    speedDialEnabled: Boolean(raw.speedDialEnabled),
    speedDialPinnedIds: cleanIdList(raw.speedDialPinnedIds, ledger, '速览星标'),
    quickDialSlots,
    // 跨分类重映射：键值均为内部 id，白名单外直接丢弃（防原型污染与非法注入）
    siteCategoryOverrides: cleanOverrides((raw as any).siteCategoryOverrides, ledger),
    // 自定义壁纸：仅 http/https、/ 开头相对路径、data:image/(png|jpeg|webp);base64,，否则置空不渲染
    customWallpaperUrl,
    glassmorphismBlur: typeof raw.glassmorphismBlur === 'number' || typeof (raw as any).gb === 'number'
      ? Math.min(30, Math.max(0, Number(typeof raw.glassmorphismBlur === 'number' ? raw.glassmorphismBlur : (raw as any).gb)))
      : 12,
    cardOpacity: typeof raw.cardOpacity === 'number' || typeof (raw as any).co_op === 'number'
      // P1 可读性下限 0.88：旧预设/旧分享链接（含 co_op=0.2）读入即抬到 0.88，与 use-home-diy 读写端同口径
      ? clampCardOpacity(typeof raw.cardOpacity === 'number' ? raw.cardOpacity : (raw as any).co_op)
      : 0.9,
    customCategories,
    updatedAt: Date.now(),
  }

  return { valid: true, config: cleaned, dropped: ledger.dropped, notes: ledger.notes }
}

// =========================================================================
// 11. 撤销/重做时间旅行栈算法 (Time-Travel Undo/Redo Engine)
// =========================================================================

export interface LayoutHistoryState<T> {
  past: T[]
  present: T
  future: T[]
}

export function createLayoutHistory<T>(initial: T): LayoutHistoryState<T> {
  return {
    past: [],
    present: initial,
    future: [],
  }
}

export function pushLayoutHistory<T>(
  history: LayoutHistoryState<T>,
  nextState: T,
  maxDepth = 50
): LayoutHistoryState<T> {
  if (JSON.stringify(history.present) === JSON.stringify(nextState)) {
    return history
  }

  const newPast = [...history.past, history.present]
  if (newPast.length > maxDepth) {
    newPast.shift()
  }

  return {
    past: newPast,
    present: nextState,
    future: [],
  }
}

export function undoLayoutHistory<T>(history: LayoutHistoryState<T>): LayoutHistoryState<T> {
  if (history.past.length === 0) return history

  const previous = history.past[history.past.length - 1]!
  const newPast = history.past.slice(0, -1)

  return {
    past: newPast,
    present: previous,
    future: [history.present, ...history.future],
  }
}

export function redoLayoutHistory<T>(history: LayoutHistoryState<T>): LayoutHistoryState<T> {
  if (history.future.length === 0) return history

  const next = history.future[0]!
  const newFuture = history.future.slice(1)

  return {
    past: [...history.past, history.present],
    present: next,
    future: newFuture,
  }
}

// =========================================================================
// 12. 分类手风琴折叠状态与手风琴算法 (Accordion Collapse Algorithms)
// =========================================================================

export function toggleCollapsedCategory(collapsedIds: string[], id: string): string[] {
  if (collapsedIds.includes(id)) {
    return collapsedIds.filter((item) => item !== id)
  }
  return [...collapsedIds, id]
}

// 全部收起分类：去重后返回全部类目 id（作为折叠列表）
export function collapseAllCategories(allCategoryIds: string[]): string[] {
  return Array.from(new Set(allCategoryIds))
}

// 全部展开分类：返回空数组（折叠列表为空即全部展开）
export function expandAllCategories(): string[] {
  return []
}

// =========================================================================
// 13. 快捷指令解析 (Shortcut Command Parser)
// =========================================================================

/**
 * 「快捷指令」的关键词匹配器（从 home-diy-toolbar 的 handleRunAiPrompt 抽出，
 * 让匹配口径可单测、工具栏只剩接线）。
 *
 * 诚实边界：这就是关键词匹配，不是 AI。能识别的只有下面这几组词，
 * 工具栏的占位符与提示文案必须只列这些词，不许再承诺自然语言：
 *   - 密度：3列/宽松 → 宽松；4列/标准 → 标准；5列/6列/高密/紧凑 → 紧凑
 *   - 卡片形态：胶囊/mini → 极速胶囊；紧凑 → 紧凑条形；标准 → 标准图文；
 *     丰富/深度 → 深度大卡
 *   - 画布背景：极简/clean → 纯净极简；网格/grid → 工程网格；极光/aurora → 极光流光
 *   - 类目聚焦：前端/技术/开发 → 技术类目；ai/创作 → AI 类目；两者可并存
 *     （「只看AI与前端」同时命中两组，隐藏「哪个模式都不匹配」的类目）。
 * 一个意图都没识别出来时 feedback 为空，调用方必须如实说没听懂，
 * 不许弹假成功。
 */
interface DiyShortcutMatch {
  density?: 'dense' | 'comfortable' | 'spacious'
  cardDisplayMode?: CardDisplayMode
  canvasBackground?: 'mesh' | 'dots' | 'grid' | 'aurora' | 'clean'
  /** 命中类目聚焦意图时，要隐藏的类目 id（没命中时为 undefined） */
  hiddenCategoryIds?: string[]
  /** 命中了哪些意图（按 UI 文案原样返回，供 toast 拼接） */
  feedback: string[]
}

/**
 * 解析 DIY 快捷口令：按关键词识别密度（3 列宽松/4 列标准/5–6 列高密）、卡片样式（胶囊/磁贴/晶格等）与画布背景，并回填中文反馈。
 * @param input 用户输入的口令
 * @param opts 全部类目 id 与类目标题表
 * @returns 匹配到的样式与反馈文案
 */
export function parseDiyShortcut(
  input: string,
  opts: { allCategoryIds: string[]; categoryTitleMap: Record<string, string> },
): DiyShortcutMatch {
  const q = input.toLowerCase()
  const feedback: string[] = []
  const match: DiyShortcutMatch = { feedback }

  if (q.includes('3列') || q.includes('宽松')) {
    match.density = 'spacious'
    feedback.push('宽松')
  } else if (q.includes('4列') || q.includes('标准')) {
    match.density = 'comfortable'
    feedback.push('标准')
  } else if (q.includes('5列') || q.includes('6列') || q.includes('高密') || q.includes('紧凑')) {
    match.density = 'dense'
    feedback.push('紧凑高密')
  }

  if (q.includes('胶囊') || q.includes('mini')) {
    match.cardDisplayMode = 'minimal'
    feedback.push('极速胶囊')
  } else if (q.includes('磁贴') || q.includes('bento')) {
    match.cardDisplayMode = 'bento'
    feedback.push('灵动磁贴')
  } else if (q.includes('晶格') || q.includes('磨砂') || q.includes('glass')) {
    match.cardDisplayMode = 'glass-dock'
    feedback.push('磨砂晶格')
  } else if (q.includes('杂志') || q.includes('社论') || q.includes('editorial') || q.includes('magazine')) {
    match.cardDisplayMode = 'magazine'
    feedback.push('杂志社论')
  } else if (q.includes('终端') || q.includes('命令行') || q.includes('terminal') || q.includes('cli')) {
    match.cardDisplayMode = 'terminal'
    feedback.push('终端索引')
  } else if (q.includes('图标') || q.includes('启动台') || q.includes('桌面')) {
    match.cardDisplayMode = 'icon-wall'
    feedback.push('图标启动台')
  } else if (q.includes('清单') || q.includes('列表') || q.includes('list')) {
    match.cardDisplayMode = 'list'
    feedback.push('极客清单')
  } else if (q.includes('目录') || q.includes('书签') || q.includes('文本')) {
    match.cardDisplayMode = 'directory'
    feedback.push('书签目录')
  } else if (q.includes('紧凑')) {
    match.cardDisplayMode = 'compact'
    feedback.push('紧凑条形')
  } else if (q.includes('标准')) {
    match.cardDisplayMode = 'standard'
    feedback.push('标准图文')
  } else if (q.includes('丰富') || q.includes('深度') || q.includes('画廊')) {
    match.cardDisplayMode = 'rich'
    feedback.push('深度大卡')
  }

  if (q.includes('极简') || q.includes('clean')) {
    match.canvasBackground = 'clean'
    feedback.push('纯净极简')
  } else if (q.includes('网格') || q.includes('grid')) {
    match.canvasBackground = 'grid'
    feedback.push('工程网格')
  } else if (q.includes('极光') || q.includes('aurora')) {
    match.canvasBackground = 'aurora'
    feedback.push('极光流光')
  }

  // 类目聚焦：技术与 AI 两个意图可同时成立（旧实现是 else-if，
  // 「只看AI与前端」永远只命中先写的分支）。合并口径：命中的意图
  // 模式取并集，隐藏「哪个模式都不匹配」的类目。
  const focusPatterns: RegExp[] = []
  if (q.includes('前端') || q.includes('技术') || q.includes('开发')) {
    focusPatterns.push(/前端|后端|运维|安全|开发|云|架构|Dev|AI/i)
  }
  if (q.includes('ai') || q.includes('创作')) {
    focusPatterns.push(/AI|智能|设计|创意|模型|Prompt/i)
  }
  if (focusPatterns.length > 0) {
    match.hiddenCategoryIds = opts.allCategoryIds.filter(
      (id) => !focusPatterns.some((p) => p.test((Object.hasOwn(opts.categoryTitleMap, id) ? opts.categoryTitleMap[id] : undefined) || id)),
    )
    feedback.push(
      focusPatterns.length > 1
        ? '聚焦技术+AI类目'
        : focusPatterns[0]!.source.includes('前端')
          ? '聚焦技术类目'
          : '聚焦AI类目',
    )
  }

  return match
}

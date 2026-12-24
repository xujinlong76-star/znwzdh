'use client'

/**
 * 首页 DIY hook：只保留 React 状态编排。共享状态/本地存储在同目录
 * home-diy-storage.ts，导入导出/云金库在 home-diy-io.ts（2026-10-19 P1-1 拆分）。
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import {
  BUILTIN_DIY_PRESETS,
  clampCardOpacity,
  collapseAllCategories as collapseAllCategoriesPure,
  computeSmartAutoTune,
  expandAllCategories as expandAllCategoriesPure,
  isSafeWallpaperUrl,
  reorderCategoryToTarget,
  toggleCollapsedCategory as toggleCollapsedCategoryPure,
  togglePinnedSiteInCategory,
  type DIYPreset,
} from '@/lib/modular/diy-presets'
import { FAVORITES_STORAGE_KEY, parseFavorites } from '@/lib/favorites-storage'
import {
  readSlotClocks,
  type LayoutSlotClocks,
} from '@/lib/modular/layout-sync'
import type { ShareLinkOutcome } from '@/lib/diy-share-link'
import { createCustomSiteId } from '@/lib/modular/custom-site-input'
import type { CanonicalCardDisplayMode } from './card-display-modes'
import {
  applyOutlineDragCommitToLayout,
  applyRglCommitToLayout,
  batchSyncAutoHeightsInLayout,
  extractSiteFromFolderInLayout,
  mergeSiteIntoTargetInLayout,
  mergeSiteOrderWithStored,
  migrateLayoutToV2,
  moveBatchSitesInLayout,
  packBlocksSideBySide,
  packSitesToFolderInLayout,
  renameFolderInLayout,
  reorderBlockItemNodesInLayout,
  restoreBlockInLayout,
  restoreFolderFromTrashInLayout,
  setSiteSpanInLayout,
  syncLayoutWithCategoryOrder,
  trashBlockInLayout,
  trashFolderInLayout,
  updateBlockInLayout,
  WORKSPACE_GRID_COLS,
  type ActiveDragLayer,
  type AvailableWorkspaceBlock,
  type BlockUpdatePatch,
  type LayoutCompactType,
  type RglCommittedItem,
  type SelectedDiyItem,
  type SiteCardSpan,
  type WorkspaceBreakpointKey,
  type WorkspaceLayoutV2,
} from './workspace-layout-v2'
import {
  DEFAULT_CONFIG,
  applyRemoteHomeDiyConfig,
  claimHomeDiyHistoryStep,
  clearHomeDiySelectedItems,
  commitHomeDiyConfig,
  confirmHomeDiyShare,
  dismissHomeDiyShare,
  dismissHomeDiyStorageWarning,
  flushHomeDiyDiskWrites,
  getEffectiveSlotClocks,
  getHomeDiySelectionSnapshot,
  getHomeDiySnapshot,
  getServerHomeDiySnapshot,
  hydrateHomeDiy,
  redoHomeDiy,
  resolveDiyDataAccent,
  resolveRankingMode,
  setHomeDiyActiveDragLayer,
  setHomeDiyEditingLayout,
  setHomeDiyOutlineMode,
  setHomeDiySelectedBlockId,
  setHomeDiySelectedItems,
  stageHomeDiyPendingShare,
  STORAGE_CLOCKS_KEY,
  subscribeHomeDiy,
  subscribeHomeDiySelection,
  toggleHomeDiySelectedItem,
  undoHomeDiy,
  type AccentColor,
  type CanvasBackground,
  type CardDisplayMode,
  type CategoryRankingMode,
  type CustomCategory,
  type CustomCategoryItem,
  type HomeDIYConfig,
  type HomeDiyWriteResult,
  type HomeViewMode,
} from './home-diy-storage'
/**
 * home-diy-io（导入/导出/加密/云金库，约 16–21KB）只在用户触发备份/导入/
 * 导出/同步时按需加载：首屏不渲染这些能力，静态 import 会把整块塞进 `/`
 * 初始 chunk。调用点一律 `await import()`，动态 import 失败时由调用方
 * toast 告知（不吞错、不假成功），见 bundle-next-cut-plan-2026-11-15-0622.md Step 1。
 */
const loadHomeDiyIo = () => import('./home-diy-io')
import { notifyLayoutSyncMerge } from './layout-sync-events'
import { getActiveTheme } from '@/lib/plugins/theme-runtime'
import type { QuickDialDigit } from '@/lib/number-dial'
import {
  publishSharedLayoutSync,
  subscribeSharedLayoutSyncChannel,
} from './use-home-diy-grid'
import {
  VISIT_COUNTS_KEY,
  VISIT_COUNTS_UPDATED_EVENT,
  readVisitStats,
  type VisitStatsMap,
} from '../offline-recent'
import { onStorageChange, readRaw } from '@/lib/browser-storage'


// 保持既有导入路径可用：所有从 '@/lib/modular/use-home-diy' 导入
// DEFAULT_CONFIG / STORAGE_KEY / 存储函数 / 类型的调用方无需改动。
export * from './home-diy-storage'

interface FavoriteIdsReadResult {
  ids: string[]
  /** 存储里有原始数据但读不出来（坏 JSON / 结构不是数组） */
  corrupt: boolean
}

/** 收藏条目 → 站点 id：字符串本身，或 `{ siteId | id }` 对象（与旧解析形状一致）。 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

function favoriteItemToId(item: unknown): string | null {
  if (typeof item === 'string') return item.length > 0 ? item : null
  if (item && typeof item === 'object') {
    const record = item as { siteId?: unknown; id?: unknown }
    const id = record.siteId ?? record.id
    return typeof id === 'string' && id.length > 0 ? id : null
  }
  return null
}

/**
 * 读调优用的星标收藏 id 列表。
 *
 * 真键是 `navhub.favorites.v1`（`lib/favorites-storage.ts`，注释明示不可改键名）；
 * 此前这里读的是另一个全仓无写入的死键，收藏信号恒为空，
 * 调优 toast 却称「按星标调优」——假承诺（2026-11-15 第 72 轮摸底实锤）。
 *
 * 解析走 `parseFavorites` 的 corrupt 语义：坏数据时 `corrupt: true` 且不返回
 * 任何 id，调用方必须把它当异常处理，绝不能把「读不出来」伪装成「没有收藏」
 * 再拿空列表去调优覆盖布局（与 `hooks/useFavorites.ts` 同一条损坏纪律）。
 */
export function readFavoriteIdsForAutoTune(): FavoriteIdsReadResult {
  if (typeof window === 'undefined') return { ids: [], corrupt: false }
  const raw = readRaw(FAVORITES_STORAGE_KEY)
  const { items, corrupt } = parseFavorites<unknown>(raw)
  if (corrupt) return { ids: [], corrupt: true }
  const ids: string[] = []
  for (const item of items) {
    const id = favoriteItemToId(item)
    if (id !== null) ids.push(id)
  }
  return { ids, corrupt: false }
}

// 20a 批量收录 / 批量移除的收据（11b）：只活内存，随撤销闭包走，不序列化。
// 放 hook 外、函数旁导出——export 只能出现在模块顶层。
/** 批量收录：逆操作 = 按 id 从目标分类删掉这些条目 */
export interface BatchAddReceipt {
  categoryId: string
  categoryTitle: string
  /** 本次新建的 id（函数内 createCustomSiteId() 的返回值）；写盘失败时为空 */
  added: Array<{ id: string; href: string; title: string }>
  addedCount: number
  duplicateCount: number
  /** 目标分类已不存在时未执行的条数；与存储失败分开记账 */
  missingCount: number
  failedCount: number
}

/** 批量移除：逆操作 = 按原位插回（带原 index，与 insertRestoredFavorites 同款语义） */
export interface BatchRemoveReceipt {
  removed: Array<{
    categoryId: string
    item: CustomCategoryItem // 被删条目的完整快照
    index: number // 在原分类 items 里的下标（过滤前）
  }>
  removedCount: number
  /**
   * 写盘失败时命中的条数（与 add 侧的 failedCount 对称；11b 补）。
   * 写盘失败时 removed / removedCount 清零、改计 failedCount：调用方按失败
   * toast、不推撤销（§2.3“写盘失败不推”）。注意这只覆盖同步可知的失败
   * （拿不到 localStorage 时 result.ok 立即为 false）；防抖落盘在 300ms 后
   * 才真正 setItem，配额满之类以 storageWarning 为准，与 add 侧同口径。
   */
  failedCount: number
}
// ---------------------------------------------------------------------------
// 细粒度 DIY 选择器与全局共享外部存储（消除数百张卡片/区块重复订阅与重复监听）
// ---------------------------------------------------------------------------

/** 细粒度订阅当前活跃拖拽层级（供 DiyDraggableCard 使用，0 副作用、0 listener） */
export function useDiyActiveDragLayer(): ActiveDragLayer {
  return useSyncExternalStore(
    subscribeHomeDiy,
    () => getHomeDiySnapshot().activeDragLayer,
    () => 'none' as ActiveDragLayer,
  )
}

const SERVER_SELECTION_SNAPSHOT: {
  selectedItems: SelectedDiyItem[]
  lastSelectedItem: SelectedDiyItem | null
} = {
  selectedItems: [],
  lastSelectedItem: null,
}

let cachedSelectedSnapshotRef: readonly SelectedDiyItem[] | null = null
let cachedSelectedIdSet: Set<string> = new Set()

// 取选中 DIY 条目的 id 集合：快照引用不变时返回缓存的 Set
function getSelectedDiyIdSet(): Set<string> {
  const cur = getHomeDiySelectionSnapshot().selectedItems
  if (cur !== cachedSelectedSnapshotRef) {
    cachedSelectedSnapshotRef = cur
    cachedSelectedIdSet = new Set(cur.map((it) => it.itemId))
  }
  return cachedSelectedIdSet
}

/** 细粒度订阅 DIY 多选列表（仅 DiyBatchActionBar 等需要列表的浮层订阅，不触发主画布/分类重渲染） */
export function useDiySelectedItems(): SelectedDiyItem[] {
  return useSyncExternalStore(
    subscribeHomeDiySelection,
    () => getHomeDiySelectionSnapshot().selectedItems,
    () => SERVER_SELECTION_SNAPSHOT.selectedItems,
  )
}

/** 细粒度订阅单卡是否处于 DIY 多选态（Ctrl+Click / 框选时仅重渲染变更的卡片，零全局风暴） */
export function useIsDiyItemSelected(itemId: string | undefined): boolean {
  return useSyncExternalStore(
    subscribeHomeDiySelection,
    () => Boolean(itemId && getSelectedDiyIdSet().has(itemId)),
    () => false,
  )
}

// 共享 visitStats 外部存储：全页不论挂了多少个 useHomeDIY，只读一次 localStorage、只挂 1 组事件监听
const SERVER_VISIT_STATS: VisitStatsMap = {}
let sharedVisitStats: VisitStatsMap = SERVER_VISIT_STATS
let visitStatsBound = false
const visitStatsListeners = new Set<() => void>()

// 绑定一次访问统计监听：读盘后监听更新事件与 storage 事件，重复调用无操作
function bindVisitStatsOnce(): void {
  if (visitStatsBound || typeof window === 'undefined') return
  visitStatsBound = true
  sharedVisitStats = readVisitStats()
  // 重读访问统计并通知全部监听方
  const refresh = () => {
    sharedVisitStats = readVisitStats()
    for (const l of visitStatsListeners) l()
  }
  // storage 事件回调：访问统计键变化时重读
  const onStorage = (e: StorageEvent) => {
    if (e.key === VISIT_COUNTS_KEY) refresh()
  }
  window.addEventListener(VISIT_COUNTS_UPDATED_EVENT, refresh)
  onStorageChange(onStorage)
}

/**
 * 订阅共享访问统计：返回取消订阅函数。
 * @param listener 变化回调
 * @returns 取消订阅函数
 */
function subscribeSharedVisitStats(listener: () => void): () => void {
  bindVisitStatsOnce()
  visitStatsListeners.add(listener)
  return () => {
    visitStatsListeners.delete(listener)
  }
}

let accentListenerBound = false
let lastAppliedAccentKey: string | null = null

// 同步强调色到文档根元素：只绑定一次主题变化监听，值不变不重复写
function syncAccentOnce(accentColor: AccentColor): void {
  if (typeof document === 'undefined') return
  // 主题变化时把当前强调色写到文档根元素（值不变不重复写）
  const applyAccent = () => {
    const accent = resolveDiyDataAccent(getHomeDiySnapshot().config.accentColor, getActiveTheme()?.accent)
    const key = accent ?? ''
    if (lastAppliedAccentKey === key) return
    lastAppliedAccentKey = key
    if (accent) document.documentElement.setAttribute('data-accent', accent)
    else document.documentElement.removeAttribute('data-accent')
  }
  const nextAccent = resolveDiyDataAccent(accentColor, getActiveTheme()?.accent)
  const nextKey = nextAccent ?? ''
  if (lastAppliedAccentKey !== nextKey) {
    lastAppliedAccentKey = nextKey
    if (nextAccent) document.documentElement.setAttribute('data-accent', nextAccent)
    else document.documentElement.removeAttribute('data-accent')
  }
  if (!accentListenerBound && typeof window !== 'undefined') {
    accentListenerBound = true
    window.addEventListener('navhub_theme_changed', applyAccent)
  }
}

/**
 * 首页 DIY 主 Hook：订阅共享 DIY 状态，挂载时读本地存储并迁移，同步强调色，落盘成功后跨标签广播；提供配置提交、撤销重做与选中等全部操作。
 * @param initialCardDisplayMode 初始卡片展示模式
 * @returns DIY 配置、历史、编辑态与全部操作方法
 */
export function useHomeDIY(initialCardDisplayMode?: CanonicalCardDisplayMode) {
  const {
    config,
    history,
    isEditingLayout,
    activeDragLayer,
    outlineMode,
    selectedBlockId,
    selectedItems,
    lastSelectedItem,
    storageWarning,
    pendingShare,
  } = useSyncExternalStore(
    subscribeHomeDiy,
    getHomeDiySnapshot,
    // SSR/hydration 首帧必须钉死默认值；客户端快照可能已被 hydrateHomeDiy()
    // 从 localStorage 落位（HMR/软导航下甚至早于 hydration render）。
    getServerHomeDiySnapshot,
  )
  const [mounted, setMounted] = useState(false)

  // 1. 客户端挂载时读本地存储（v3 / v2 / v1 迁移 + #diy 分享链接）并填充共享状态。
  //    只让第一个挂载的组件去读：共享状态只有一份，后挂载的组件
  //    （例如切到 hybrid 才动态加载的 HomeHeroDeck）再读一遍会把撤销栈冲掉。
  useEffect(() => {
    hydrateHomeDiy(initialCardDisplayMode)
    setMounted(true)
  }, [initialCardDisplayMode])

  // 1.1 个人访问频次（P0 D）：全页共享单例外部存储，零重复读盘与重复 window 监听
  const visitStats = useSyncExternalStore(
    subscribeSharedVisitStats,
    () => (mounted ? sharedVisitStats : SERVER_VISIT_STATS),
    () => SERVER_VISIT_STATS,
  )

  // 2. 动态同步强调色到文档根元素属性（全页去重，仅绑定一次 navhub_theme_changed）
  useEffect(() => {
    syncAccentOnce(config.accentColor)
  }, [config.accentColor])

  // 3. 持久化 + 跨标签广播（撤销历史已挪进共享状态，见本文件顶部说明）
  const publishToOtherTabs = useCallback((result: HomeDiyWriteResult) => {
    // 落盘成功才广播：本地都没存住，广播出去只会让别的标签页拿到一份
    // 本标签页刷新后就消失的布局。通道走 use-home-diy-grid.ts 的模块级
    // 单例（与网格 hook 共用一条 BroadcastChannel，见该文件顶部注释）。
    if (!result.ok) return
    publishSharedLayoutSync({ config: result.config, clocks: result.clocks })
  }, [])

  /**
   * 落盘并把结果回传给调用方。
   *
   * 原实现直接丢弃 HomeDiyWriteResult：隐私模式/配额满时写入失败，调用方
   * 仍然弹「已成功收录」，刷新后站点消失——这是最伤信任的一类假成功。
   */
  const persistConfig = useCallback((updater: (prev: HomeDIYConfig) => HomeDIYConfig) => {
    const result = commitHomeDiyConfig(updater)
    publishToOtherTabs(result)
    return result
  }, [publishToOtherTabs])

  // 3.1 接收远端标签页的改动：按插槽 LWW 合并，绝不整表覆盖
  const applyRemoteConfig = useCallback((payload: { config: HomeDIYConfig; clocks: LayoutSlotClocks }) => {
    // 合并、落盘、更新共享状态都在 lib 里做：不压撤销历史（远端改动不是本标签页的
    // 操作，进栈会让 Ctrl+Z 行为不可预测），也不再广播（否则两边互相推回声）
    const before = getHomeDiySnapshot().config
    // 合并前的本地时钟必须用有效时钟（磁盘 + 内存里尚未落盘的）：防抖期内
    // 刚提交的本地改动还在 300ms 定时器里，磁盘时钟还是旧的；只读磁盘会把
    // 这次本地改动当成「从来没改过」，远端赢下来时 discardedLocal 就漏报了。
    const beforeClocks = getEffectiveSlotClocks()
    const result = applyRemoteHomeDiyConfig(payload)
    if (result && result.ok) {
      // 只在合并确实落盘后才通知：result.ok 为 false 时合并只在内存里生效，
      // 刷新即丢，此时弹「已同步对方标签页的改动」是假成功；落盘失败本身已由
      // storageWarning 横幅（home-diy-trigger 渲染）如实告知用户。
      notifyLayoutSyncMerge({ before, after: result.config, remote: payload.config, beforeClocks })
    }
  }, [])

  // 3.2 建立 / 拆除跨标签页通道：走模块级单例（use-home-diy-grid.ts），
  // 全标签页不论挂了多少个 useHomeDIY / useHomeDiyGrid 实例都只建一条
  // BroadcastChannel；最后一个实例卸载时才关闭。
  useEffect(() => {
    if (!mounted) return
    return subscribeSharedLayoutSyncChannel(applyRemoteConfig)
  }, [mounted, applyRemoteConfig])

  // 3.3 落盘是防抖的：关标签页前把挂起的写立即刷掉，否则最后 300ms 内的
  // 改动会丢（内存里有、磁盘上没有）。只听 beforeunload 不够：
  //   - 移动端关标签 / 切后台时 beforeunload 不可靠甚至不触发；
  //   - 崩溃时 beforeunload 根本不会跑。
  // 因此同时听 visibilitychange（切后台瞬间刷盘：此时页面仍活着，
  // 写盘成功率远高于卸载那一刻）与 pagehide（卸载兜底，移动端也触发）。
  useEffect(() => {
    if (!mounted) return
    // 立即刷盘：把待写入的 DIY 变更写进本地存储
    const flush = () => flushHomeDiyDiskWrites()
    // 页面切到后台时立即刷盘，避免未保存的变更丢失
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) flush()
    }
    window.addEventListener('beforeunload', flush)
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('beforeunload', flush)
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [mounted])

  // 4. 视图模态切换
  const setViewMode = useCallback((mode: HomeViewMode) => {
    persistConfig((prev) => ({ ...prev, viewMode: mode, updatedAt: Date.now() }))
  }, [persistConfig])

  // 5. 卡片视觉形态切换
  const setCardDisplayMode = useCallback((mode: CardDisplayMode) => {
    persistConfig((prev) => ({ ...prev, cardDisplayMode: mode, updatedAt: Date.now() }))
  }, [persistConfig])

  // 6. 画布背景切换
  const setCanvasBackground = useCallback((bg: CanvasBackground) => {
    persistConfig((prev) => ({ ...prev, canvasBackground: bg, updatedAt: Date.now() }))
  }, [persistConfig])

  // 7. 强调色切换
  const setAccentColor = useCallback((color: AccentColor) => {
    persistConfig((prev) => ({ ...prev, accentColor: color, updatedAt: Date.now() }))
  }, [persistConfig])

  // 8. 折叠/展开首屏组件展板
  const toggleHeroDeckCollapsed = useCallback(() => {
    persistConfig((prev) => ({ ...prev, heroDeckCollapsed: !prev.heroDeckCollapsed, updatedAt: Date.now() }))
  }, [persistConfig])

  // 9. 更新首屏挂载的组件列表
  const setHeroDeckWidgets = useCallback((widgets: string[]) => {
    persistConfig((prev) => ({ ...prev, heroDeckWidgets: widgets, updatedAt: Date.now() }))
  }, [persistConfig])

  // 10. 分类置顶/取消置顶
  const togglePinCategory = useCallback((categoryId: string) => {
    persistConfig((prev) => {
      const isPinned = prev.pinnedCategoryIds.includes(categoryId)
      const nextPinned = isPinned
        ? prev.pinnedCategoryIds.filter((id) => id !== categoryId)
        : [...prev.pinnedCategoryIds, categoryId]
      return { ...prev, pinnedCategoryIds: nextPinned, updatedAt: Date.now() }
    })
  }, [persistConfig])

  // 11. 分类隐藏/恢复
  const toggleHideCategory = useCallback((categoryId: string) => {
    persistConfig((prev) => {
      const isHidden = prev.hiddenCategoryIds.includes(categoryId)
      const nextHidden = isHidden
        ? prev.hiddenCategoryIds.filter((id) => id !== categoryId)
        : [...prev.hiddenCategoryIds, categoryId]
      return { ...prev, hiddenCategoryIds: nextHidden, updatedAt: Date.now() }
    })
  }, [persistConfig])

  // 12. 恢复单个分类
  const unhideCategory = useCallback((categoryId: string) => {
    persistConfig((prev) => ({
      ...prev,
      hiddenCategoryIds: prev.hiddenCategoryIds.filter((id) => id !== categoryId),
      updatedAt: Date.now(),
    }))
  }, [persistConfig])

  // 13. 恢复全部隐藏的分类
  const unhideAllCategories = useCallback(() => {
    persistConfig((prev) => ({ ...prev, hiddenCategoryIds: [], updatedAt: Date.now() }))
  }, [persistConfig])

  // 13.1 批量设置隐藏分类列表（供大纲预设筛选使用）
  const setHiddenCategories = useCallback((categoryIds: string[]) => {
    persistConfig((prev) => ({ ...prev, hiddenCategoryIds: categoryIds, updatedAt: Date.now() }))
  }, [persistConfig])

  // 14. 分类上下移动
  const moveCategory = useCallback((categoryId: string, direction: 'up' | 'down', currentAllIds: string[]) => {
    persistConfig((prev) => {
      const order = prev.categoryOrder.length > 0 ? [...prev.categoryOrder] : [...currentAllIds]
      for (const id of currentAllIds) {
        if (!order.includes(id)) order.push(id)
      }

      const index = order.indexOf(categoryId)
      if (index === -1) return prev

      const targetIndex = direction === 'up' ? index - 1 : index + 1
      if (targetIndex < 0 || targetIndex >= order.length) return prev

      const [removed] = order.splice(index, 1)
      if (removed !== undefined) {
        order.splice(targetIndex, 0, removed)
      }

      return { ...prev, categoryOrder: order, updatedAt: Date.now() }
    })
  }, [persistConfig])

  // 14.1 拖拽定向重排分类次序
  const reorderCategory = useCallback((
    sourceId: string,
    targetId: string,
    position: 'before' | 'after' = 'before',
    currentAllIds: string[] = []
  ) => {
    persistConfig((prev) => {
      const nextOrder = reorderCategoryToTarget(
        prev.categoryOrder,
        sourceId,
        targetId,
        position,
        currentAllIds
      )
      return { ...prev, categoryOrder: nextOrder, updatedAt: Date.now() }
    })
  }, [persistConfig])

  // 15. 分类内站点置顶切换
  const togglePinSiteInCategory = useCallback((categoryId: string, siteId: string) => {
    persistConfig((prev) => {
      const updatedMap = togglePinnedSiteInCategory(prev.pinnedSiteIdsByCategory, categoryId, siteId)
      return { ...prev, pinnedSiteIdsByCategory: updatedMap, updatedAt: Date.now() }
    })
  }, [persistConfig])

  // 15.1 单分类卡片形态单独覆盖
  const setCategoryDensityOverride = useCallback((categoryId: string, mode?: CardDisplayMode) => {
    persistConfig((prev) => {
      const current = { ...(prev.categoryDensityOverrides || {}) }
      if (!mode) {
        delete current[categoryId]
      } else {
        setOwnRecordValue(current, categoryId, mode)
      }
      return { ...prev, categoryDensityOverrides: current, updatedAt: Date.now() }
    })
  }, [persistConfig])

  // 15.2 首屏速览星标坞开关与增删
  const toggleSpeedDial = useCallback(() => {
    persistConfig((prev) => ({
      ...prev,
      speedDialEnabled: !prev.speedDialEnabled,
      updatedAt: Date.now(),
    }))
  }, [persistConfig])

  const pinToSpeedDial = useCallback((siteId: string) => {
    persistConfig((prev) => {
      const current = prev.speedDialPinnedIds || []
      if (current.includes(siteId)) return prev
      return { ...prev, speedDialPinnedIds: [...current, siteId], updatedAt: Date.now() }
    })
  }, [persistConfig])

  const unpinFromSpeedDial = useCallback((siteId: string) => {
    persistConfig((prev) => ({
      ...prev,
      speedDialPinnedIds: (prev.speedDialPinnedIds || []).filter((id) => id !== siteId),
      updatedAt: Date.now(),
    }))
  }, [persistConfig])

  // 15.3 数字直达自定义快拨位（Ctrl+Shift+数字）：null = 清除该位。
  // 与 pinToSpeedDial 同款 persistConfig 模式：updatedAt + 同一份跨标签广播。
  // 允许同一站点占多个位（不校验）；失效 id 保留原值，解析时按空位处理。
  const setQuickDialSlot = useCallback((digit: QuickDialDigit, siteId: string | null) => {
    persistConfig((prev) => {
      const current = { ...(prev.quickDialSlots || {}) }
      if (siteId === null) {
        delete current[digit]
      } else {
        current[digit] = siteId
      }
      return { ...prev, quickDialSlots: current, updatedAt: Date.now() }
    })
  }, [persistConfig])

  // 15.4 智能自适应一键调优
  const applySmartAutoTune = useCallback((sites: any[], categories: any[]) => {
    let visitStats: Record<string, { count: number }> = {}
    try {
      if (typeof window !== 'undefined') {
        const rawVisits = readRaw('navhub_visit_counts_v1')
        if (rawVisits) visitStats = JSON.parse(rawVisits)
      }
    } catch {
      // 理由：解析本地访问计数失败时静默降级为空，不阻断主流程
    }

    // 星标收藏：读真键 navhub.favorites.v1（此前读的是全仓无写入的死键，
    // 收藏信号恒为空）。坏数据时 parseFavorites 报 corrupt：拒绝用「无收藏」
    // 的结果覆盖布局，返回 null 让调用方如实告知用户（见 favorites-storage.ts
    // 的损坏纪律）；localStorage 抛错（隐私模式等）同样按读不出来处理。
    let favoriteIds: string[] = []
    try {
      if (typeof window !== 'undefined') {
        const read = readFavoriteIdsForAutoTune()
        if (read.corrupt) return null
        favoriteIds = read.ids
      }
    } catch {
      // 理由：本地存储不可用时按「收藏读不出来」处理，不拿空收藏去调优
      return null
    }

    const result = computeSmartAutoTune(sites, categories, visitStats, favoriteIds)
    // P0-B：调优开自适应排序时不抢用户显式选的「我的常用」模式；
    // 其余情况模式与布尔镜像同步写，避免两者 desync。
    persistConfig((prev) => {
      const nextMode: CategoryRankingMode =
        resolveRankingMode(prev) === 'frequent'
          ? 'frequent'
          : result.enableAdaptiveRanking
            ? 'adaptive'
            : 'default'
      const baseV2 = prev.workspaceLayoutV2
      const syncedV2 = baseV2
        ? syncLayoutWithCategoryOrder(baseV2, result.categoryOrder, result.collapsedCategoryIds)
        : undefined
      return {
        ...prev,
        speedDialPinnedIds: result.speedDialPinnedIds,
        speedDialEnabled: result.speedDialEnabled,
        categoryOrder: result.categoryOrder,
        collapsedCategoryIds: result.collapsedCategoryIds,
        enableAdaptiveRanking: nextMode === 'adaptive',
        rankingMode: nextMode,
        ...(syncedV2 ? { workspaceLayoutV2: syncedV2 } : {}),
        updatedAt: Date.now(),
      }
    })
    return result
  }, [persistConfig])

  // 16. 重置分类排序与显隐（同步重置 V2 12列画布为默认全宽通栏，保证左右侧边栏与画布同源恢复）
  const resetCategoryLayout = useCallback(() => {
    persistConfig((prev) => ({
      ...prev,
      categoryOrder: [],
      pinnedCategoryIds: [],
      hiddenCategoryIds: [],
      pinnedSiteIdsByCategory: {},
      workspaceLayoutV2: undefined,
      updatedAt: Date.now(),
    }))
  }, [persistConfig])

  // 16.1 智能自适应热度半衰期推荐排序开关（P0-B：改为排序方式切换；
  // 旧开关语义保留：开 = 切到「自适应热度」，关 = 切回「站内综合」。
  // 若当前是「我的常用」，开关视为“开自适应”，不静默吞掉用户选择、
  // 也不把「我的常用」写回默认——模式切换只走 setRankingMode / 胶囊下拉。）
  const toggleAdaptiveRanking = useCallback(() => {
    persistConfig((prev) => {
      const nextMode: CategoryRankingMode =
        resolveRankingMode(prev) === 'adaptive' ? 'default' : 'adaptive'
      return {
        ...prev,
        enableAdaptiveRanking: nextMode === 'adaptive',
        rankingMode: nextMode,
        updatedAt: Date.now(),
      }
    })
  }, [persistConfig])

  // 16.2 分类内排序方式（P0-B）：自适应热度 / 站内综合 / 我的常用。
  // rankingMode 与 enableAdaptiveRanking 布尔镜像同步写，旧读端（只读布尔值）
  // 不会看到两者打架；旧配置缺 rankingMode 时由布尔值派生（resolveRankingMode）。
  const setRankingMode = useCallback(
    (mode: CategoryRankingMode) => {
      persistConfig((prev) => ({
        ...prev,
        enableAdaptiveRanking: mode === 'adaptive',
        rankingMode: mode,
        updatedAt: Date.now(),
      }))
    },
    [persistConfig],
  )

  // 17. 添加自定义专属分类
  const addCustomCategory = useCallback((title: string, icon?: string) => {
    if (!title.trim()) return
    const newCat: CustomCategory = {
      id: `custom_cat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title: title.trim(),
      icon: icon || 'FolderHeart',
      items: [],
      createdAt: Date.now(),
    }
    persistConfig((prev) => ({
      ...prev,
      customCategories: [newCat, ...prev.customCategories],
      updatedAt: Date.now(),
    }))
    return newCat.id
  }, [persistConfig])

  // 18. 删除自定义分类
  const deleteCustomCategory = useCallback((categoryId: string) => {
    persistConfig((prev) => ({
      ...prev,
      customCategories: prev.customCategories.filter((c) => c.id !== categoryId),
      pinnedCategoryIds: prev.pinnedCategoryIds.filter((id) => id !== categoryId),
      hiddenCategoryIds: prev.hiddenCategoryIds.filter((id) => id !== categoryId),
      categoryOrder: prev.categoryOrder.filter((id) => id !== categoryId),
      updatedAt: Date.now(),
    }))
  }, [persistConfig])

  // 19. 添加站点到自建专属分类
  /**
   * 把站点收录进自建分类。
   *
   * 返回值是调用方弹提示的唯一依据：
   *  - `added`：真的写进了分类；
   *  - `duplicate`：分类里已有同 id / 同 href 的条目（不是失败，但不该说「已添加」）；
   *  - `missing`：目标分类已不存在，没有产生改动，也不是存储故障；
   *  - `failed`：写盘失败（隐私模式 / 配额满），改动只在内存里，刷新即消失。
   */
  const addSiteToCustomCategory = useCallback(
    (categoryId: string, site: CustomCategoryItem): 'added' | 'duplicate' | 'missing' | 'failed' => {
      const outcome = { value: 'added' as 'added' | 'duplicate' | 'missing' }
      const result = persistConfig((prev) => {
        const target = prev.customCategories.find((cat) => cat.id === categoryId)
        if (!target) {
          outcome.value = 'missing'
          return prev
        }
        if (target.items.some((i) => i.id === site.id || i.href === site.href)) {
          outcome.value = 'duplicate'
          return prev
        }
        return {
          ...prev,
          customCategories: prev.customCategories.map((cat) =>
            cat.id === categoryId ? { ...cat, items: [site, ...cat.items] } : cat,
          ),
          updatedAt: Date.now(),
        }
      })
      if (!result.ok) return 'failed'
      return outcome.value
    },
    [persistConfig],
  )

  // 20. 从自建分类移除站点
  const removeSiteFromCustomCategory = useCallback((categoryId: string, siteId: string) => {
    persistConfig((prev) => {
      const nextCats = prev.customCategories.map((cat) => {
        if (cat.id !== categoryId) return cat
        return {
          ...cat,
          items: cat.items.filter((i) => i.id !== siteId),
        }
      })
      return { ...prev, customCategories: nextCats, updatedAt: Date.now() }
    })
  }, [persistConfig])

  // 20a. 批量收录 / 批量移除（11b）：一次 persistConfig 完成整批，只压一条
  // DIY 历史。收据只活内存，随撤销闭包走，不序列化；调用方（navigation-content）
  // 按 addedCount / duplicateCount / failedCount 与 removedCount 决定 toast
  // 与是否推全局撤销条目（0 生效不推，见设计 §2.3）。
  // 收据类型在模块顶层导出（export 只能出现在顶层），见 useHomeDIY 上方。
  /**
   * 把一批站点收录进自建分类（一次提交）。
   *
   *  - 逐站判定 duplicate：沿用单站版谓词 `i.id === site.id || i.href === site.href`
   *    （id 在函数内现生成，不可能撞上已有条目，实际起作用的是 href 比对；
   *    同批内后出现的同 href 站也会被已收录的前一个挡住）；
   *  - 新站逐个插到分类最前面，与原来逐站调单站版循环的最终顺序一致；
   *  - 全 duplicate / 空输入 / 目标分类不存在时 updater 返回 prev 同一引用：
   *    不写盘、不压历史（也不无条件拼 updatedAt，否则全 duplicate 也会压
   *    一条空历史——这是本次顺手修掉的旧坑，见设计 §2.3）；
   *  - 写盘失败（result.ok 为 false，本地存储不可用）时已收录的站只在内存里：
   *    added / addedCount 清零，改计 failedCount，调用方按失败 toast、不推撤销。
   */
  const addSitesToCustomCategory = useCallback(
    (
      categoryId: string,
      sites: Array<{ title: string; href: string; description?: string }>,
    ): BatchAddReceipt => {
      const added: BatchAddReceipt['added'] = []
      let duplicateCount = 0
      let missingCount = 0
      let categoryTitle = ''
      const result = persistConfig((prev) => {
        const target = prev.customCategories.find((cat) => cat.id === categoryId)
        if (!target) {
          missingCount = sites.length
          return prev
        }
        categoryTitle = target.title
        const nextItems = [...target.items]
        for (const site of sites) {
          const id = createCustomSiteId()
          if (nextItems.some((i) => i.id === id || i.href === site.href)) {
            duplicateCount += 1
            continue
          }
          nextItems.unshift({
            id,
            title: site.title,
            href: site.href,
            description: site.description,
          })
          added.push({ id, href: site.href, title: site.title })
        }
        if (added.length === 0) return prev
        return {
          ...prev,
          customCategories: prev.customCategories.map((cat) =>
            cat.id === categoryId ? { ...cat, items: nextItems } : cat,
          ),
          updatedAt: Date.now(),
        }
      })
      if (!result.ok) {
        return {
          categoryId,
          categoryTitle,
          added: [],
          addedCount: 0,
          duplicateCount,
          missingCount,
          failedCount: added.length,
        }
      }
      return {
        categoryId,
        categoryTitle,
        added,
        addedCount: added.length,
        duplicateCount,
        missingCount,
        failedCount: 0,
      }
    },
    [persistConfig],
  )

  /**
   * 把一批站点从全部自建分类里移除（一次提交，扫全部分类）。
   * 命中时记录 { categoryId, item, index }，index 是过滤前下标；无命中返回 prev
   * 同一引用（不写盘、不压历史）。写盘失败时 removed / removedCount 清零、
   * 改计 failedCount（与 add 侧对称），调用方按失败 toast、不推撤销。
   */
  const removeSitesFromCustomCategories = useCallback(
    (siteIds: string[]): BatchRemoveReceipt => {
      const removed: BatchRemoveReceipt['removed'] = []
      const idSet = new Set(siteIds)
      const result = persistConfig((prev) => {
        let hit = false
        const nextCats = prev.customCategories.map((cat) => {
          const kept: CustomCategoryItem[] = []
          cat.items.forEach((item, index) => {
            if (idSet.has(item.id)) {
              removed.push({ categoryId: cat.id, item, index })
              hit = true
            } else {
              kept.push(item)
            }
          })
          // 本分类无命中：保持原引用；有命中才换 items
          return kept.length === cat.items.length ? cat : { ...cat, items: kept }
        })
        if (!hit) return prev
        return { ...prev, customCategories: nextCats, updatedAt: Date.now() }
      })
      if (!result.ok) {
        return { removed: [], removedCount: 0, failedCount: removed.length }
      }
      return { removed, removedCount: removed.length, failedCount: 0 }
    },
    [persistConfig],
  )

  // 21. 一键应用预设情境模版
  const applyDIYPreset = useCallback((presetId: string, setDensityCallback?: (density: string) => void) => {
    const target = BUILTIN_DIY_PRESETS.find((p: DIYPreset) => p.id === presetId)
    if (!target) return false

    persistConfig((prev) => ({
      ...prev,
      viewMode: target.config.viewMode,
      cardDisplayMode: target.config.cardDisplayMode,
      canvasBackground: target.config.canvasBackground,
      heroDeckCollapsed: target.config.heroDeckCollapsed,
      heroDeckWidgets: target.config.heroDeckWidgets,
      // 预设自带的速览星标坞开关：speed-dial-dock 直接读 config.speedDialEnabled，
      // 以前这里不写它，四个预设文案里承诺的速览坞一个都没生效。没写该字段的
      // 旧预设保持本地值，不拿默认值压掉。
      speedDialEnabled: target.config.speedDialEnabled ?? prev.speedDialEnabled,
      updatedAt: Date.now(),
    }))

    if (setDensityCallback) {
      setDensityCallback(target.config.density)
    }
    return true
  }, [persistConfig])

  // 22-27. 导入/导出与云端金库：纯逻辑在同目录 home-diy-io.ts，这里只做状态接线。
  // home-diy-io 是按需加载的（见文件顶部的 loadHomeDiyIo）：9 个函数全部是
  // async，调用方已在 await；exportDIYConfig 是唯一由同步改异步的（原实现
  // 返回 string，现返回 Promise<string>，调用方见 home-diy-backup-dialog）。
  const exportDIYConfig = useCallback(async () => {
    const io = await loadHomeDiyIo()
    return io.exportDIYConfig(config)
  }, [config])

  const importDIYConfig = useCallback(async (jsonString: string) => {
    const io = await loadHomeDiyIo()
    return io.importDIYConfig(jsonString, persistConfig)
  }, [persistConfig])

  /**
   * 导入第一步（挂起待确认）：先验证 + 生成 diff 预览，把结果挂到
   * pendingShare（source: 'import'），由分享确认对话框确认/忽略；
   * 不直接写盘。备份对话框有这个 prop 时走这条路，没传时回落直接导入。
   * 异步：验证要动态加载 zod 模块（约 103 KB，不进首屏）。
   */
  const stageImportForConfirm = useCallback(
    async (jsonString: string): Promise<{ ok: boolean; message: string }> => {
      const io = await loadHomeDiyIo()
      const prepared = await io.prepareHomeDiyImport(jsonString, config)
      if (!prepared.ok) {
        return { ok: false, message: prepared.message }
      }
      // pending 是导入形（carriedFields 为 keyof 全集），确认对话框与
      // merge 只认分享字段集：asShareFields 只是过类型（见 home-diy-io.ts）。
      stageHomeDiyPendingShare({
        imported: prepared.pending.imported,
        diff: prepared.pending.diff,
        warning: prepared.pending.warning,
        carriedFields: [...io.asShareFields(prepared.pending.carriedFields)],
        source: 'import',
      })
      return { ok: true, message: '' }
    },
    [config],
  )

  // 24. 重置全量配置
  const resetDIYConfig = useCallback(() => {
    persistConfig(() => ({ ...DEFAULT_CONFIG, updatedAt: Date.now() }))
  }, [persistConfig])

  const exportEncryptedDIYConfig = useCallback(async (passphrase: string) => {
    const io = await loadHomeDiyIo()
    return io.exportEncryptedDIYConfig(config, passphrase)
  }, [config])

  const importEncryptedDIYConfig = useCallback(
    async (encryptedJsonStr: string, passphrase: string) => {
      const io = await loadHomeDiyIo()
      return io.importEncryptedDIYConfig(encryptedJsonStr, passphrase, persistConfig)
    },
    [persistConfig],
  )

  const syncToCloudVault = useCallback(async (passphrase: string, expectedVersion: number) => {
    const io = await loadHomeDiyIo()
    return io.syncToCloudVault(config, passphrase, expectedVersion)
  }, [config])

  const syncFromCloudVault = useCallback(async (passphrase: string) => {
    const io = await loadHomeDiyIo()
    return io.syncFromCloudVault(passphrase, persistConfig)
  }, [persistConfig])

  const checkCloudVaultStatus = useCallback(async () => {
    const io = await loadHomeDiyIo()
    return io.checkCloudVaultStatus()
  }, [])
  const clearCloudVault = useCallback(async () => {
    const io = await loadHomeDiyIo()
    return io.clearCloudVault()
  }, [])

  const setIsEditingLayout = useCallback((next: boolean) => {
    setHomeDiyEditingLayout(next)
  }, [])

  // #diy= 分享第二阶段：挂起的分享由确认对话框消费。
  // 确认 = 先自动备份当前本地配置、再按字段级合并应用（只写链接实际携带的
  // 字段，没携带的字段保持本地值；可 Ctrl+Z 撤销），并广播给其它标签页；
  // 忽略 = 只清 pendingShare，本地排版一概不动。两者都经共享状态，任何挂载的
  // useHomeDIY() 实例看到的都是同一份 pendingShare。
  const confirmPendingShare = useCallback((): { applied: boolean; backupKey: string | null } => {
    const result = confirmHomeDiyShare()
    if (result.applied) {
      // Ryan 版 home-diy-storage 的 confirm 只返回 { applied, backupKey }，
      // 不返回 writeResult：跨标签广播改从共享快照取新配置，落盘成败以
      // storageWarning 为准。但 confirm 内的写盘只是排队了 300ms 防抖定时器，
      // 不先刷掉就读到的是上一次写入的旧 warning，ok 会撒谎（上次成功、
      // 这次配额满也会报 ok）。先把挂起的写立即刷掉，再读 warning，
      // 读到的才是这次确认真正的落盘结果。
      flushHomeDiyDiskWrites()
      const snapshot = getHomeDiySnapshot()
      publishToOtherTabs({
        config: snapshot.config,
        clocks: readSlotClocks(STORAGE_CLOCKS_KEY),
        ok: snapshot.storageWarning === null,
      })
    }
    return result
  }, [publishToOtherTabs])

  const dismissPendingShare = useCallback((): boolean => dismissHomeDiyShare(), [])

  /** 编排模式开关：工具栏与导航区读同一份状态，拖拽手柄才会真的出现 */
  const toggleEditingLayout = useCallback(() => {
    setHomeDiyEditingLayout(!getHomeDiySnapshot().isEditingLayout)
  }, [])

  // 28. 撤销 (Undo) / 重做 (Redo)：栈在共享状态里，谁按 Ctrl+Z 撤的都是同一条历史
  const canUndo = history.past.length > 0
  const canRedo = history.future.length > 0

  const undo = useCallback(() => {
    // 同一按键只撤销一步（W2-9）：先认领，认领失败说明别的监听（画布）
    // 已处理了这次按键，直接返回，不再撤第二步。
    if (!claimHomeDiyHistoryStep()) return
    const result = undoHomeDiy()
    if (result) publishToOtherTabs(result)
  }, [publishToOtherTabs])

  const redo = useCallback(() => {
    if (!claimHomeDiyHistoryStep()) return
    const result = redoHomeDiy()
    if (result) publishToOtherTabs(result)
  }, [publishToOtherTabs])

  // 30. 全局快捷键监听：已收敛到 hooks/use-global-undo（Providers 里只挂
  // 一次）。这里不再挂 window keydown——三处监听（排版/画布/回收站）
  // 各自判定"输入框"的口径不一致，一次按键会撤两步。undo/redo 回调留给
  // 工具栏按钮用，分发时全局 hook 直接调 undoHomeDiy/redoHomeDiy。

  // 31. 分类手风琴折叠展开操作
  const toggleCollapseCategory = useCallback((categoryId: string) => {
    persistConfig((prev) => {
      const next = toggleCollapsedCategoryPure(prev.collapsedCategoryIds || [], categoryId)
      return { ...prev, collapsedCategoryIds: next, updatedAt: Date.now() }
    })
  }, [persistConfig])

  const collapseAllCategories = useCallback((allCategoryIds: string[]) => {
    persistConfig((prev) => ({
      ...prev,
      collapsedCategoryIds: collapseAllCategoriesPure(allCategoryIds),
      updatedAt: Date.now(),
    }))
  }, [persistConfig])

  const expandAllCategories = useCallback(() => {
    persistConfig((prev) => ({
      ...prev,
      collapsedCategoryIds: expandAllCategoriesPure(),
      updatedAt: Date.now(),
    }))
  }, [persistConfig])

  const expandCategory = useCallback((categoryId: string) => {
    persistConfig((prev) => {
      if (!prev.collapsedCategoryIds || !prev.collapsedCategoryIds.includes(categoryId)) return prev
      return {
        ...prev,
        collapsedCategoryIds: prev.collapsedCategoryIds.filter((id) => id !== categoryId),
        updatedAt: Date.now(),
      }
    })
  }, [persistConfig])

  const setCollapsedCategoryIds = useCallback((ids: string[]) => {
    persistConfig((prev) => ({
      ...prev,
      collapsedCategoryIds: ids,
      updatedAt: Date.now(),
    }))
  }, [persistConfig])


  // 跨分类重归类卡片 (Cross-Category Reclassification)
  const reclassifySite = useCallback((siteId: string, targetCategoryId: string) => {
    persistConfig((prev) => ({
      ...prev,
      siteCategoryOverrides: { ...prev.siteCategoryOverrides, [siteId]: targetCategoryId },
      updatedAt: Date.now(),
    }))
  }, [persistConfig])

  // Phase 1：分类/子分类内自由拖拽排序（单步原子提交，支持 Ctrl+Z 撤销 / Ctrl+Shift+Z 重做与跨标签同步）
  const reorderSiteInCategory = useCallback((containerId: string, orderedSiteIds: string[]) => {
    if (!containerId || orderedSiteIds.length === 0) return
    persistConfig((prev) => {
      const prevOrderMap = prev.siteOrderByCategory || {}
      const current = Array.isArray(prevOrderMap[containerId]) ? prevOrderMap[containerId] : []
      if (current.length === orderedSiteIds.length && current.every((id, i) => id === orderedSiteIds[i])) {
        return prev
      }
      // 若属于自定义分类，同步更新 customCategories 内部 items 顺序以保持一致性
      const customIdx = prev.customCategories.findIndex((c) => c.id === containerId)
      const nextCustomCategories =
        customIdx >= 0
          ? prev.customCategories.map((c, idx) => {
              if (idx !== customIdx) return c
              const itemById = new Map(c.items.map((item) => [item.id, item]))
              const reordered: CustomCategoryItem[] = []
              for (const id of orderedSiteIds) {
                const hit = itemById.get(id)
                if (hit) {
                  reordered.push(hit)
                  itemById.delete(id)
                }
              }
              for (const rest of itemById.values()) reordered.push(rest)
              return { ...c, items: reordered }
            })
          : prev.customCategories

      return {
        ...prev,
        siteOrderByCategory: {
          ...prevOrderMap,
          [containerId]: [...orderedSiteIds],
        },
        customCategories: nextCustomCategories,
        updatedAt: Date.now(),
      }
    })
  }, [persistConfig])

  // Phase 1：跨分类精准落位移动（原子提交：更新归类映射 + 源/目标容器排序列表，一步撤销/重做）
  const moveSiteToCategoryAtIndex = useCallback(
    (params: {
      siteId: string
      sourceContainerId: string
      targetCategoryId: string
      targetContainerId?: string
      targetIndex: number
      sourceDisplayedIds?: string[]
      targetDisplayedIds?: string[]
    }) => {
      const {
        siteId,
        sourceContainerId,
        targetCategoryId,
        targetContainerId = targetCategoryId,
        targetIndex,
        sourceDisplayedIds,
        targetDisplayedIds,
      } = params
      if (!siteId || !targetCategoryId) return
      persistConfig((prev) => {
        const prevOrderMap = prev.siteOrderByCategory || {}
        const nextOrderMap: Record<string, string[]> = { ...prevOrderMap }

        // 渲染窗口只是视图切片：持久化顺序必须以全量为准。传入的 displayedIds
        // 可能只是折叠窗口（1.2/3.3 实测：7 站子组只剩窗口 4 项），直接写回会
        // 把窗口外的站点永久挤出顺序表；先与已存全量顺序合并后再写回。
        const storedOrder = (cid: string) => (Array.isArray(prevOrderMap[cid]) ? prevOrderMap[cid] : [])
        const fullSourceOrder = mergeSiteOrderWithStored(
          storedOrder(sourceContainerId),
          sourceDisplayedIds ?? storedOrder(sourceContainerId),
        )
        const fullTargetOrder = mergeSiteOrderWithStored(
          storedOrder(targetContainerId),
          targetDisplayedIds ?? storedOrder(targetContainerId),
        )

        // 从源容器排序列表中移除被拖走的卡片
        if (sourceContainerId && fullSourceOrder.length > 0) {
          setOwnRecordValue(nextOrderMap, sourceContainerId, fullSourceOrder.filter((id) => id !== siteId))
        }

        // 在目标容器的精确索引位置插入该卡片：targetIndex 指向传入列表里的落点卡，
        // 先找到这张卡，再换算它在合并后全量列表里的位置，避免窗口下标错位插入。
        const baseTargetOrder = fullTargetOrder.filter((id) => id !== siteId)
        const targetCardId = (targetDisplayedIds ?? [])[targetIndex]
        const fullTargetIdx = targetCardId ? baseTargetOrder.indexOf(targetCardId) : -1
        const clampedIndex =
          fullTargetIdx >= 0
            ? fullTargetIdx
            : Math.max(0, Math.min(targetIndex, baseTargetOrder.length))
        const nextTargetOrder = [...baseTargetOrder]
        nextTargetOrder.splice(clampedIndex, 0, siteId)
        setOwnRecordValue(nextOrderMap, targetContainerId, nextTargetOrder)

        return {
          ...prev,
          siteCategoryOverrides: {
            ...prev.siteCategoryOverrides,
            [siteId]: targetCategoryId,
          },
          siteOrderByCategory: nextOrderMap,
          ...(prev.workspaceLayoutV2
            ? {
                workspaceLayoutV2:
                  moveBatchSitesInLayout(prev.workspaceLayoutV2, {
                    siteIds: [siteId],
                    sourceContainerMap: new Map([
                      [
                        siteId,
                        {
                          containerId: sourceContainerId,
                          displayedIds: fullSourceOrder.length > 0 ? fullSourceOrder : [siteId],
                        },
                      ],
                    ]),
                    targetContainerId,
                    targetIndex: clampedIndex,
                    targetDisplayedIds: baseTargetOrder,
                  }) ?? prev.workspaceLayoutV2,
              }
            : {}),
          updatedAt: Date.now(),
        }
      })
    },
    [persistConfig],
  )

  // Phase 2：12 列 Bento 自由画布原子操作（写入同一份撤销栈 + BroadcastChannel 多标签页协同）
  const setActiveDragLayer = useCallback((layer: ActiveDragLayer) => {
    setHomeDiyActiveDragLayer(layer)
  }, [])

  const setOutlineMode = useCallback((enabled: boolean) => {
    setHomeDiyOutlineMode(enabled)
  }, [])

  const toggleOutlineMode = useCallback(() => {
    const cur = getHomeDiySnapshot().outlineMode
    setHomeDiyOutlineMode(!cur)
  }, [])

  const setSelectedBlockId = useCallback((blockId: string | null) => {
    setHomeDiySelectedBlockId(blockId)
  }, [])

  const commitWorkspaceBreakpointLayout = useCallback(
    (
      bp: WorkspaceBreakpointKey,
      committed: readonly RglCommittedItem[],
      available: readonly AvailableWorkspaceBlock[],
      options: { markFixedScrollForId?: string } = {},
    ): boolean => {
      let didChange = false
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2: WorkspaceLayoutV2 =
            prev.workspaceLayoutV2 ??
            migrateLayoutToV2(prev, {
              catalogCategoryIds: available.map((a) => a.id),
            })
          const nextV2 = applyRglCommitToLayout(baseV2, bp, committed, available, options)
          if (!nextV2) return prev
          didChange = true
          // 同步将 lg 断点下的分类顺序折回 categoryOrder，保持侧边栏/大纲/旧预设同源
          const nextCategoryOrder =
            bp === 'lg'
              ? nextV2.breakpoints.lg
                  .filter((b) => b.type === 'category' || b.type === 'custom_group')
                  .map((b) => b.id)
              : prev.categoryOrder
          return {
            ...prev,
            categoryOrder: nextCategoryOrder,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok) publishToOtherTabs(result)
      return didChange
    },
    [publishToOtherTabs],
  )

  const updateWorkspaceBlock = useCallback(
    (
      bp: WorkspaceBreakpointKey,
      blockId: string,
      patch: BlockUpdatePatch,
      available: readonly AvailableWorkspaceBlock[],
    ): boolean => {
      let didChange = false
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2: WorkspaceLayoutV2 =
            prev.workspaceLayoutV2 ??
            migrateLayoutToV2(prev, {
              catalogCategoryIds: available.map((a) => a.id),
            })
          const nextV2 = updateBlockInLayout(baseV2, bp, blockId, patch, available)
          if (!nextV2) return prev
          didChange = true
          return {
            ...prev,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok) publishToOtherTabs(result)
      return didChange
    },
    [publishToOtherTabs],
  )

  /** 大纲全景态拖拽提交：按新视觉行序重建真实展开高度坐标，同步侧边栏分类顺序，零变动不污染撤销栈 */
  const commitOutlineBreakpointLayout = useCallback(
    (
      bp: WorkspaceBreakpointKey,
      committedOutline: readonly RglCommittedItem[],
      available: readonly AvailableWorkspaceBlock[],
    ): boolean => {
      let didChange = false
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2: WorkspaceLayoutV2 =
            prev.workspaceLayoutV2 ??
            migrateLayoutToV2(prev, {
              catalogCategoryIds: available.map((a) => a.id),
            })
          const nextV2 = applyOutlineDragCommitToLayout(baseV2, bp, committedOutline, available)
          if (!nextV2) return prev
          didChange = true
          const nextCategoryOrder =
            bp === 'lg'
              ? nextV2.breakpoints.lg
                  .filter((b) => b.type === 'category' || b.type === 'custom_group')
                  .map((b) => b.id)
              : prev.categoryOrder
          return {
            ...prev,
            categoryOrder: nextCategoryOrder,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok && didChange) publishToOtherTabs(result)
      return didChange
    },
    [publishToOtherTabs],
  )

  /** 内容自适应高度同步（heightMode: 'auto'）：不压入撤销栈，不污染用户历史记录 */
  const syncBlockAutoHeight = useCallback(
    (
      bp: WorkspaceBreakpointKey,
      blockId: string,
      nextH: number,
      available: readonly AvailableWorkspaceBlock[],
    ) => {
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2: WorkspaceLayoutV2 =
            prev.workspaceLayoutV2 ??
            migrateLayoutToV2(prev, {
              catalogCategoryIds: available.map((a) => a.id),
            })
          const existing = baseV2.breakpoints[bp].find((b) => b.id === blockId)
          if (existing && (existing.heightMode === 'fixed-scroll' || existing.h === nextH)) {
            return prev
          }
          const nextV2 = updateBlockInLayout(baseV2, bp, blockId, { h: nextH }, available)
          if (!nextV2) return prev
          return {
            ...prev,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { pushHistory: false },
      )
      if (result.ok) publishToOtherTabs(result)
    },
    [publishToOtherTabs],
  )

  /** 批量内容自适应高度同步：单次原子更新，彻底消除 12+ 区块级联落盘与整页重渲染风暴 */
  const syncBlockAutoHeightsBatch = useCallback(
    (
      bp: WorkspaceBreakpointKey,
      updates: ReadonlyArray<{ blockId: string; nextH: number }>,
      available: readonly AvailableWorkspaceBlock[],
    ) => {
      if (updates.length === 0) return
      let didChange = false
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2: WorkspaceLayoutV2 =
            prev.workspaceLayoutV2 ??
            migrateLayoutToV2(prev, {
              catalogCategoryIds: available.map((a) => a.id),
            })
          const nextV2 = batchSyncAutoHeightsInLayout(baseV2, bp, updates, available)
          if (!nextV2) return prev
          didChange = true
          return {
            ...prev,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { pushHistory: false },
      )
      if (result.ok && didChange) publishToOtherTabs(result)
    },
    [publishToOtherTabs],
  )

  const setWorkspaceCompactType = useCallback(
    (compactType: LayoutCompactType, available: readonly AvailableWorkspaceBlock[] = []) => {
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2: WorkspaceLayoutV2 =
            prev.workspaceLayoutV2 ??
            migrateLayoutToV2(prev, {
              catalogCategoryIds: available.map((a) => a.id),
            })
          if (baseV2.gridConfig.compactType === compactType) return prev
          const nextBreakpoints =
            compactType === 'vertical'
              ? {
                  lg: packBlocksSideBySide(baseV2.breakpoints.lg, WORKSPACE_GRID_COLS.lg),
                  md: packBlocksSideBySide(baseV2.breakpoints.md, WORKSPACE_GRID_COLS.md),
                  sm: baseV2.breakpoints.sm,
                }
              : baseV2.breakpoints
          return {
            ...prev,
            workspaceLayoutV2: {
              ...baseV2,
              breakpoints: nextBreakpoints,
              gridConfig: {
                ...baseV2.gridConfig,
                compactType,
              },
            },
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok) publishToOtherTabs(result)
    },
    [publishToOtherTabs],
  )

  const trashWorkspaceBlock = useCallback(
    (blockId: string, title: string, available: readonly AvailableWorkspaceBlock[]) => {
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2: WorkspaceLayoutV2 =
            prev.workspaceLayoutV2 ??
            migrateLayoutToV2(prev, {
              catalogCategoryIds: available.map((a) => a.id),
            })
          const nextV2 = trashBlockInLayout(baseV2, blockId, title, available)
          const nextHidden = prev.hiddenCategoryIds.includes(blockId)
            ? prev.hiddenCategoryIds
            : [...prev.hiddenCategoryIds, blockId]
          return {
            ...prev,
            hiddenCategoryIds: nextHidden,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok) publishToOtherTabs(result)
      setHomeDiySelectedBlockId(null)
    },
    [publishToOtherTabs],
  )

  const restoreWorkspaceBlock = useCallback(
    (blockId: string) => {
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2 = prev.workspaceLayoutV2
          const nextV2 = baseV2 ? restoreBlockInLayout(baseV2, blockId) : undefined
          return {
            ...prev,
            hiddenCategoryIds: prev.hiddenCategoryIds.filter((id) => id !== blockId),
            ...(nextV2 ? { workspaceLayoutV2: nextV2 } : {}),
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok) publishToOtherTabs(result)
    },
    [publishToOtherTabs],
  )

  /* ------------------------------------------------------------------ *
   * Phase 3：异形卡变形、微型文件夹、多选批处理与声明式插件包（全部单步原子撤销）
   * ------------------------------------------------------------------ */

  const setSelectedItems = useCallback((items: SelectedDiyItem[], last?: SelectedDiyItem | null) => {
    setHomeDiySelectedItems(items, last)
  }, [])

  const toggleSelectedItem = useCallback((item: SelectedDiyItem) => {
    toggleHomeDiySelectedItem(item)
  }, [])

  const selectRangeInContainer = useCallback((blockId: string, targetItemId: string, orderedIds: readonly string[]) => {
    // 根因：getHomeDiySnapshot() 读的是 cachedSnapshot，只在 commitSharedState
    // （配置提交）时重建；toggle/setSelectedItems 只改 sharedState + 通知
    // selectionListeners，不重建它。所以 Mod+Click 刚选中的锚点在这里读到
    // 的还是进入 DIY 模式时的旧值（null），Shift+Click 恒走 toggle 单选
    // 分支，范围选择永远只剩 2 项（3.3 在 chrome/mobile 上稳定复现）。
    // 改读 getHomeDiySelectionSnapshot()：它随每次 toggle/set 同步更新，
    // 锚点与已选项都是实时的。不断言、不改行为，只修数据源。
    const snap = getHomeDiySelectionSnapshot()
    const anchor = snap.lastSelectedItem
    if (!anchor || anchor.blockId !== blockId) {
      toggleHomeDiySelectedItem({ blockId, itemId: targetItemId })
      return
    }
    const startIdx = orderedIds.indexOf(anchor.itemId)
    const endIdx = orderedIds.indexOf(targetItemId)
    if (startIdx === -1 || endIdx === -1) {
      toggleHomeDiySelectedItem({ blockId, itemId: targetItemId })
      return
    }
    const lo = Math.min(startIdx, endIdx)
    const hi = Math.max(startIdx, endIdx)
    const rangeItems: SelectedDiyItem[] = orderedIds.slice(lo, hi + 1).map((itemId) => ({ blockId, itemId }))
    setHomeDiySelectedItems([...snap.selectedItems, ...rangeItems], { blockId, itemId: targetItemId })
  }, [])

  const clearSelectedItems = useCallback(() => {
    clearHomeDiySelectedItems()
  }, [])

  const setSiteCardSpan = useCallback(
    (containerId: string, siteId: string, span: SiteCardSpan, displayedSiteIds: readonly string[]): boolean => {
      let changed = false
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2 = prev.workspaceLayoutV2 ?? migrateLayoutToV2(prev)
          const nextV2 = setSiteSpanInLayout(baseV2, containerId, siteId, span, displayedSiteIds)
          if (!nextV2) return prev
          changed = true
          return {
            ...prev,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok && changed) publishToOtherTabs(result)
      return changed
    },
    [publishToOtherTabs],
  )

  const reorderBlockItemNodes = useCallback(
    (containerId: string, orderedNodeIds: readonly string[], displayedSiteIds: readonly string[]): boolean => {
      let changed = false
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2 = prev.workspaceLayoutV2 ?? migrateLayoutToV2(prev)
          const nextV2 = reorderBlockItemNodesInLayout(baseV2, containerId, orderedNodeIds, displayedSiteIds)
          if (!nextV2) return prev
          changed = true
          const nextSiteOrder = Object.hasOwn(nextV2.blockOverrides, containerId) ? nextV2.blockOverrides[containerId]?.siteOrder : undefined
          return {
            ...prev,
            siteOrderByCategory: nextSiteOrder
              ? { ...(prev.siteOrderByCategory || {}), [containerId]: nextSiteOrder }
              : prev.siteOrderByCategory,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok && changed) publishToOtherTabs(result)
      return changed
    },
    [publishToOtherTabs],
  )

  const mergeSiteIntoTarget = useCallback(
    (params: {
      sourceSiteId: string
      sourceContainerId: string
      targetCategoryId?: string
      targetContainerId: string
      targetNodeId: string
      sourceDisplayedIds: readonly string[]
      targetDisplayedIds: readonly string[]
      defaultFolderTitle?: string
    }): { folderId: string; created: boolean } | null => {
      let outcome: { folderId: string; created: boolean } | null = null
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2 = prev.workspaceLayoutV2 ?? migrateLayoutToV2(prev)
          const merged = mergeSiteIntoTargetInLayout(baseV2, params)
          if (!merged) return prev
          outcome = { folderId: merged.folderId, created: merged.created }
          const nextOrderMap = { ...(prev.siteOrderByCategory || {}) }
          const nextTargetSiteOrder = merged.layout.blockOverrides[params.targetContainerId]?.siteOrder
          if (nextTargetSiteOrder) setOwnRecordValue(nextOrderMap, params.targetContainerId, nextTargetSiteOrder)
          const nextSourceSiteOrder = merged.layout.blockOverrides[params.sourceContainerId]?.siteOrder
          if (nextSourceSiteOrder) setOwnRecordValue(nextOrderMap, params.sourceContainerId, nextSourceSiteOrder)

          const nextOverrides =
            params.targetCategoryId && params.sourceContainerId !== params.targetContainerId
              ? { ...prev.siteCategoryOverrides, [params.sourceSiteId]: params.targetCategoryId }
              : prev.siteCategoryOverrides

          return {
            ...prev,
            siteCategoryOverrides: nextOverrides,
            siteOrderByCategory: nextOrderMap,
            workspaceLayoutV2: merged.layout,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok && outcome) publishToOtherTabs(result)
      return outcome
    },
    [publishToOtherTabs],
  )

  const packSitesToFolder = useCallback(
    (params: {
      targetCategoryId: string
      targetContainerId: string
      siteIds: readonly string[]
      sourceContainerMap: ReadonlyMap<string, { containerId: string; displayedIds: readonly string[] }>
      targetDisplayedIds: readonly string[]
      title?: string
    }): string | null => {
      let createdFolderId: string | null = null
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2 = prev.workspaceLayoutV2 ?? migrateLayoutToV2(prev)
          const packed = packSitesToFolderInLayout(baseV2, params)
          if (!packed) return prev
          createdFolderId = packed.folderId
          const nextCategoryOverrides = { ...prev.siteCategoryOverrides }
          for (const sid of params.siteIds) {
            const info = params.sourceContainerMap.get(sid)
            if (info && info.containerId !== params.targetContainerId) {
              setOwnRecordValue(nextCategoryOverrides, sid, params.targetCategoryId)
            }
          }
          const nextOrderMap = { ...(prev.siteOrderByCategory || {}) }
          for (const [cid, ov] of Object.entries(packed.layout.blockOverrides)) {
            if (ov.siteOrder) setOwnRecordValue(nextOrderMap, cid, ov.siteOrder)
          }
          return {
            ...prev,
            siteCategoryOverrides: nextCategoryOverrides,
            siteOrderByCategory: nextOrderMap,
            workspaceLayoutV2: packed.layout,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok && createdFolderId) {
        clearHomeDiySelectedItems()
        publishToOtherTabs(result)
      }
      return createdFolderId
    },
    [publishToOtherTabs],
  )

  const renameFolder = useCallback(
    (containerId: string, folderId: string, nextTitle: string): boolean => {
      let changed = false
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2 = prev.workspaceLayoutV2
          if (!baseV2) return prev
          const nextV2 = renameFolderInLayout(baseV2, containerId, folderId, nextTitle)
          if (!nextV2) return prev
          changed = true
          return {
            ...prev,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok && changed) publishToOtherTabs(result)
      return changed
    },
    [publishToOtherTabs],
  )

  const extractSiteFromFolder = useCallback(
    (containerId: string, folderId: string, siteId: string): { dissolved: boolean } | null => {
      let out: { dissolved: boolean } | null = null
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2 = prev.workspaceLayoutV2
          if (!baseV2) return prev
          const extracted = extractSiteFromFolderInLayout(baseV2, containerId, folderId, siteId)
          if (!extracted) return prev
          out = { dissolved: extracted.dissolved }
          const nextSiteOrder = Object.hasOwn(extracted.layout.blockOverrides, containerId) ? extracted.layout.blockOverrides[containerId]?.siteOrder : undefined
          return {
            ...prev,
            siteOrderByCategory: nextSiteOrder
              ? { ...(prev.siteOrderByCategory || {}), [containerId]: nextSiteOrder }
              : prev.siteOrderByCategory,
            workspaceLayoutV2: extracted.layout,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok && out) publishToOtherTabs(result)
      return out
    },
    [publishToOtherTabs],
  )

  const trashFolder = useCallback(
    (containerId: string, folderId: string): boolean => {
      let changed = false
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2 = prev.workspaceLayoutV2
          if (!baseV2) return prev
          const nextV2 = trashFolderInLayout(baseV2, containerId, folderId)
          if (!nextV2) return prev
          changed = true
          return {
            ...prev,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok && changed) publishToOtherTabs(result)
      return changed
    },
    [publishToOtherTabs],
  )

  const restoreFolderFromTrash = useCallback(
    (folderId: string): boolean => {
      let changed = false
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2 = prev.workspaceLayoutV2
          if (!baseV2) return prev
          const nextV2 = restoreFolderFromTrashInLayout(baseV2, folderId)
          if (!nextV2) return prev
          changed = true
          return {
            ...prev,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok && changed) publishToOtherTabs(result)
      return changed
    },
    [publishToOtherTabs],
  )

  const moveBatchSitesToCategory = useCallback(
    (params: {
      siteIds: readonly string[]
      sourceContainerMap: ReadonlyMap<string, { containerId: string; displayedIds: readonly string[] }>
      targetCategoryId: string
      targetContainerId?: string
      targetIndex: number
      targetDisplayedIds: readonly string[]
    }): boolean => {
      const targetContainerId = params.targetContainerId ?? params.targetCategoryId
      let changed = false
      const result = commitHomeDiyConfig(
        (prev) => {
          const baseV2 = prev.workspaceLayoutV2 ?? migrateLayoutToV2(prev)
          const nextV2 = moveBatchSitesInLayout(baseV2, {
            siteIds: params.siteIds,
            sourceContainerMap: params.sourceContainerMap,
            targetContainerId,
            targetIndex: params.targetIndex,
            targetDisplayedIds: params.targetDisplayedIds,
          })
          if (!nextV2) return prev
          changed = true
          const nextCategoryOverrides = { ...prev.siteCategoryOverrides }
          for (const sid of params.siteIds) {
            setOwnRecordValue(nextCategoryOverrides, sid, params.targetCategoryId)
          }
          const nextOrderMap = { ...(prev.siteOrderByCategory || {}) }
          for (const [cid, ov] of Object.entries(nextV2.blockOverrides)) {
            if (ov.siteOrder) setOwnRecordValue(nextOrderMap, cid, ov.siteOrder)
          }
          return {
            ...prev,
            siteCategoryOverrides: nextCategoryOverrides,
            siteOrderByCategory: nextOrderMap,
            workspaceLayoutV2: nextV2,
            updatedAt: Date.now(),
          }
        },
        { forceNewHistoryEntry: true },
      )
      if (result.ok && changed) {
        clearHomeDiySelectedItems()
        publishToOtherTabs(result)
      }
      return changed
    },
    [publishToOtherTabs],
  )

  const resetSiteCategoryOverrides = useCallback(() => {
    persistConfig((prev) => ({
      ...prev,
      siteCategoryOverrides: {},
      updatedAt: Date.now(),
    }))
  }, [persistConfig])

  // 自定义壁纸与毛玻璃美学调节
  // 安全：入口即校验，非法直接置空（由 diy-presets 的白名单口径决定，避免脏数据入库）
  const setCustomWallpaper = useCallback((url: string) => {
    persistConfig((prev) => {
      const raw = (url || '').trim().slice(0, 2048)
      // 与 diy-presets 的清洗器 / 渲染层同口径：只认共享的 isSafeWallpaperUrl，
      // 不在这里再抄一份正则（两处正则一旦分叉，入口放行、渲染拦截或反过来）。
      const next = isSafeWallpaperUrl(raw) ? raw : ''
      return { ...prev, customWallpaperUrl: next, updatedAt: Date.now() };
    });
  }, [persistConfig]);

  const setAestheticSliders = useCallback((blur: number, opacity: number) => {
    persistConfig((prev) => ({
      ...prev,
      glassmorphismBlur: Math.min(30, Math.max(0, blur)),
      // P1 可读性下限：卡片不透明度 ≥0.88，写入端就地兜住（0.85 时黑壁纸描述文字外推 ≈4.4:1 跌破 AA；
      // 0.88 为实测达标值 4.60:1。旧配置 0.2 读到同样抬升，见读取端）
      cardOpacity: clampCardOpacity(opacity),
      updatedAt: Date.now(),
    }))
  }, [persistConfig])

  // URL Hash 免登预设分享。编码逻辑在 lib/diy-share-link.ts：失败会带上原因，
  // 不再像以前那样返回空串让调用方静默吞掉。
  // 发 v1 信封（{ diy: 1, config } + Zod 校验）：旧 #diy= 链接仍可读，
  // 新链接带显式版本号与丢弃清单。
  // 编码模块按需动态加载（与 exportDIYConfig 的 home-diy-io 同款）：分享是
  // 低频点击动作，不该让每位访客首屏预付编码 + Zod 校验的体积。chunk
  // 加载失败同样折算成 ok:false 带原因，调用方的 toast 口径不变。
  const exportPresetToUrlHash = useCallback(async (): Promise<ShareLinkOutcome> => {
    if (typeof window === 'undefined') {
      return { ok: false, reason: '当前页面还没有准备好，稍后再试' }
    }
    try {
      const { encodeVersionedShareLink } = await import('@/lib/diy-share-link')
      return encodeVersionedShareLink(config, {
        origin: window.location.origin,
        pathname: window.location.pathname,
      })
    } catch {
      return { ok: false, reason: '分享组件加载失败，请检查网络后重试' }
    }
  }, [config]);

  // 注：以前这里还有一个 importPresetFromUrlHash，从没被调用过
  // （唯一来源是 home-diy-toolbar 的解构，那边只用 exportPresetToUrlHash），
  // 而且匹配条件比真正生效的 applyHomeDiyShareHash() 更宽（includes vs startsWith），
  // 已删除：免登导入只保留上面那一条实现。

  return {
    config,
    reclassifySite,
    reorderSiteInCategory,
    moveSiteToCategoryAtIndex,
    resetSiteCategoryOverrides,
    setCustomWallpaper,
    setAestheticSliders,
    exportPresetToUrlHash,
    siteCategoryOverrides: config.siteCategoryOverrides || {},
    siteOrderByCategory: config.siteOrderByCategory || {},
    blockOverrides: config.blockOverrides || {},
    workspaceLayoutV2: config.workspaceLayoutV2,
    activeDragLayer,
    setActiveDragLayer,
    outlineMode,
    setOutlineMode,
    toggleOutlineMode,
    selectedBlockId,
    setSelectedBlockId,
    selectedItems,
    lastSelectedItem,
    setSelectedItems,
    toggleSelectedItem,
    selectRangeInContainer,
    clearSelectedItems,
    setSiteCardSpan,
    reorderBlockItemNodes,
    mergeSiteIntoTarget,
    packSitesToFolder,
    renameFolder,
    extractSiteFromFolder,
    trashFolder,
    restoreFolderFromTrash,
    moveBatchSitesToCategory,
    commitWorkspaceBreakpointLayout,
    commitOutlineBreakpointLayout,
    updateWorkspaceBlock,
    syncBlockAutoHeight,
    syncBlockAutoHeightsBatch,
    setWorkspaceCompactType,
    trashWorkspaceBlock,
    restoreWorkspaceBlock,
    customWallpaperUrl: config.customWallpaperUrl || '',
    glassmorphismBlur: config.glassmorphismBlur ?? 12,
    // P1 可读性下限：读取端同样 clamp 0.88——旧配置/旧分享链接可能存着 0.2 或 0.85，读到即抬到 0.88
    //（与写入端 setAestheticSliders 同口径，分享方/接收方观感一致无分叉）
    cardOpacity: clampCardOpacity(config.cardOpacity),

    mounted,
    viewMode: config.viewMode,
    cardDisplayMode: config.cardDisplayMode,
    canvasBackground: config.canvasBackground,
    accentColor: config.accentColor,
    isHeroDeckCollapsed: config.heroDeckCollapsed,
    heroDeckWidgets: config.heroDeckWidgets,
    categoryOrder: config.categoryOrder,
    pinnedCategoryIds: config.pinnedCategoryIds,
    hiddenCategoryIds: config.hiddenCategoryIds,
    collapsedCategoryIds: config.collapsedCategoryIds || [],
    pinnedSiteIdsByCategory: config.pinnedSiteIdsByCategory,
    categoryDensityOverrides: config.categoryDensityOverrides || {},
    speedDialEnabled: Boolean(config.speedDialEnabled),
    speedDialPinnedIds: config.speedDialPinnedIds || [],
    quickDialSlots: config.quickDialSlots || {},
    setQuickDialSlot,
    customCategories: config.customCategories,
    isEditingLayout,
    setIsEditingLayout,
    toggleEditingLayout,
    /** 非 null = 上次落盘失败（改动已生效但刷新会丢）：界面必须显示出来 */
    storageWarning,
    /** 非 null = 有一条 #diy= 分享链接挂起待确认：本地排版尚未改动 */
    pendingShare,
    dismissStorageWarning: dismissHomeDiyStorageWarning,
    confirmPendingShare,
    dismissPendingShare,
    confirmHomeDiyShare,
    dismissHomeDiyShare,
    canUndo,
    canRedo,
    undo,
    redo,
    toggleCollapseCategory,
    collapseAllCategories,
    expandAllCategories,
    expandCategory,
    setCollapsedCategoryIds,
    setViewMode,
    setCardDisplayMode,
    setCategoryDensityOverride,
    toggleSpeedDial,
    pinToSpeedDial,
    unpinFromSpeedDial,
    applySmartAutoTune,
    setCanvasBackground,
    setAccentColor,
    toggleHeroDeckCollapsed,
    setHeroDeckWidgets,
    togglePinCategory,
    toggleHideCategory,
    unhideCategory,
    unhideAllCategories,
    setHiddenCategories,
    moveCategory,
    reorderCategory,
    togglePinSiteInCategory,
    resetCategoryLayout,
    addCustomCategory,
    deleteCustomCategory,
    addSiteToCustomCategory,
    removeSiteFromCustomCategory,
    addSitesToCustomCategory,
    removeSitesFromCustomCategories,
    isAdaptiveRankingEnabled: resolveRankingMode(config) === 'adaptive',
    /** 个人访问频次（P0 D）：调用点传给 computeAdaptiveSiteRanking 的 visitStats */
    visitStats,
    toggleAdaptiveRanking,
    rankingMode: resolveRankingMode(config),
    setRankingMode,
    applyDIYPreset,
    exportDIYConfig,
    importDIYConfig,
    stageImportForConfirm,
    exportEncryptedDIYConfig,
    importEncryptedDIYConfig,
    syncToCloudVault,
    syncFromCloudVault,
    checkCloudVaultStatus,
    clearCloudVault,
    resetDIYConfig,
  }
}

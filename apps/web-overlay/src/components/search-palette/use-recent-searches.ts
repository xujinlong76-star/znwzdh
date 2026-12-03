'use client'

/**
 * SearchPalette 最近搜索与最近访问（2026-12-03 巨型组件拆分批一抽取）：
 * 服务端历史（单条删除/两步清空）、本地最近访问快照与 MRU 归一分。
 * 行为与原 SearchPalette 内联实现逐字一致，仅状态归属搬家。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  clearCloudSearchHistory,
  deleteSearchHistoryItem,
  fetchSearchHistoryPage,
} from '@/lib/navhub-api'
import {
  OFFLINE_RECENT_LIMIT,
  buildMruNormBySiteId,
  readOfflineVisits,
  splitRecentVisitsForBoost,
  type RecentVisit,
} from '@/lib/offline-recent'
import {
  clearSearchHistorySnapshot,
  removeRecentSearchItem,
  toRecentSearchItems,
  type RecentSearchItem,
} from '@/lib/recent-search'
import type { useToast } from '@/components/ui/use-toast'

export interface RecentSearchesOptions {
  identity: string
  isFocused: boolean
  query: string
  toast: ReturnType<typeof useToast>['toast']
}

export function useRecentSearches({ identity, isFocused, query, toast }: RecentSearchesOptions) {
  const [recent, setRecent] = useState<RecentSearchItem[]>([])
  const [recentVisits, setRecentVisits] = useState<RecentVisit[]>([])
  /** MRU 加分用的全量快照（上限 50 条）：与空面板直达区的 8 条分轨，
      8 条之外的收藏也能拿到 MRU 加分（W6b 补丁 2）。 */
  const [mruVisits, setMruVisits] = useState<RecentVisit[]>([])
  /** 中枢不可用（历史拉取降级）：与「真的没有历史」区分，避免把故障渲染成「暂无数据」 */
  const [recentDegraded, setRecentDegraded] = useState(false)
  /** 清空最近搜索的两步确认是否已 armed（同 /me/history「清空全部」→「确认清空全部」） */
  const [confirmClearRecent, setConfirmClearRecent] = useState(false)

  /* P3-13：最近搜索单条删除 + 一键清空（U-37②）。
     删除按服务端 id，不按查询词过滤；失败时列表不动 + toast
     （沿用 /me/history removeItem 的口径）。清空是显式两步确认，
     成功后删本机快照键，否则下次降级加载会把已清空的历史「复活」（R4）。 */
  const refreshRecent = useCallback(async () => {
    if (!identity) return
    // 中枢不可用时 fetchSearchHistoryPage 返回兜底空页，与「真的没有历史」无法区分；
    // 用局部标记把「已降级」带出 then（onDegraded 在 resolve 之前同步触发）。
    let failed = false
    const page = await fetchSearchHistoryPage(identity, { limit: 8 }, () => {
      failed = true
    })
    setRecentDegraded(failed)
    setRecent(toRecentSearchItems(page.items))
  }, [identity])

  const handleDeleteRecent = useCallback(
    async (item: RecentSearchItem) => {
      if (!identity) return
      const ok = await deleteSearchHistoryItem(identity, item.id)
      if (!ok) {
        toast({ title: '删除失败', description: '云端暂不可用，请稍后重试', variant: 'destructive' })
        return
      }
      setRecent((prev) => removeRecentSearchItem(prev, item.id))
    },
    [identity, toast],
  )

  const handleClearRecent = useCallback(async () => {
    if (!identity || recent.length === 0) return
    if (!confirmClearRecent) {
      setConfirmClearRecent(true)
      return
    }
    setConfirmClearRecent(false)
    const ok = await clearCloudSearchHistory(identity)
    if (!ok) {
      toast({ title: '清空失败', description: '云端暂不可用，请稍后重试', variant: 'destructive' })
      return
    }
    setRecent([])
    clearSearchHistorySnapshot()
    toast({ title: '搜索历史已清空' })
  }, [identity, recent.length, confirmClearRecent, toast])

  /* 最近搜索与最近访问站点：聚焦且空查询时加载 */
  useEffect(() => {
    if (isFocused && !query.trim()) {
      readOfflineVisits(8).then((visits) => {
        setRecentVisits(visits)
      }).catch(() => {
        // 容错降级：本地最近访问读取失败保持空数组
      })
      // MRU 加分读全量（OFFLINE_RECENT_LIMIT = 50）：与 8 条直达区分轨，
      // 预填查询打开时快照也可能为空——读全量后 mruNorm 不再依赖直达区。
      readOfflineVisits(OFFLINE_RECENT_LIMIT).then((visits) => {
        setMruVisits(visits)
      }).catch(() => {
        // 容错降级：MRU 加分读取失败保持空映射（mruNorm 全为 0）
      })

      setConfirmClearRecent(false)
      void refreshRecent()
    }
  }, [isFocused, query, refreshRecent])

  /**
   * 收藏行的 MRU 归一分（04 §3.3/§6）：`mruNorm = mruScore / 100`，无记录为 0，
   * 随 `matchPaletteFavorites` 传给 §6 总分的 0.15 权重项。数据源是全量
   * 50 条快照 `mruVisits`（与空面板 8 条直达区分轨），8 条之外的收藏
   * 也能拿到 MRU 加分；建库起点取本次快照最早一条（与 `topFrequentVisits`
   * 同口径）；同一调用内只取一次 now。
   */
  const mruNormBySiteId = useMemo(
    () => buildMruNormBySiteId(mruVisits),
    [mruVisits],
  )

  /**
   * 空查询「最近访问」分区顺序（04 §3.3，C2 前半）：count≥3 的 boosted
   * 段按 mruScore 置顶在前，count<3 的 rest 段按时间倒序排在后段；两段
   * 并起来就是原快照，不删除、不隐藏任何记录。
   */
  const orderedRecentVisits = useMemo(() => {
    const { boosted, rest } = splitRecentVisitsForBoost(recentVisits)
    return [...boosted, ...rest]
  }, [recentVisits])
  return {
    recent,
    recentVisits,
    recentDegraded,
    confirmClearRecent,
    handleDeleteRecent,
    handleClearRecent,
    mruNormBySiteId,
    orderedRecentVisits,
  }
}

'use client'

import { useEffect, useState } from 'react'
import {
  buildLiveIndex,
  flattenNavigationItems,
  type LiveSiteEntry,
} from '@/lib/favorites-live-resolve'

/**
 * 收藏 live 索引：挂载后懒取公开只读的 `/api/home/navigation`（与追剧清单、
 * 生态图谱同款口子，s-maxage 300，无需鉴权），展平成 siteId → live 条目。
 *
 * 语义：
 * - 返回 `null` = 索引还没到、或拉取失败/离线：调用方按快照渲染，与现在一致。
 * - 模块级缓存一次请求：收藏页与快捷入口（我的常用）同页共用，不重复拉 213KB。
 * - 只读：本 hook 不写 localStorage、不写云端，回填只发生在渲染层。
 */
let cachedIndexPromise: Promise<Map<string, LiveSiteEntry> | null> | null = null

// 拉取首页导航并建成 live 索引（模块级缓存一份 Promise，失败返回 null 回落快照）
function loadLiveIndex(): Promise<Map<string, LiveSiteEntry> | null> {
  if (!cachedIndexPromise) {
    cachedIndexPromise = fetch('/api/home/navigation')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!data) return null
        const entries = flattenNavigationItems(data)
        return entries.length > 0 ? buildLiveIndex(entries) : null
      })
      .catch(() => {
        // 导航 live 索引是尽力而为的增强：取不到时回落快照，调用方已处理 null，不应抛错打断渲染。
        return null
      })
  }
  return cachedIndexPromise
}

/**
 * 读 live 导航索引：首页导航的最新快照，供按 siteId 快速查站点条目。
 * 取不到时返回 null，调用方回落本地快照。
 * @returns siteId 到 live 站点条目的映射，未就绪为 null
 */
export function useLiveNavigationIndex(): Map<string, LiveSiteEntry> | null {
  const [index, setIndex] = useState<Map<string, LiveSiteEntry> | null>(null)

  useEffect(() => {
    let cancelled = false
    loadLiveIndex().then((next) => {
      if (!cancelled) setIndex(next)
    })
    return () => {
      cancelled = true
    }
  }, [])

  return index
}

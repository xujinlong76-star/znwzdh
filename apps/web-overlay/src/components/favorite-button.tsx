'use client'

import { memo, useEffect, useRef, useState, type ComponentType } from 'react'
import { Star } from 'lucide-react'
import {
  FAVORITES_STORAGE_KEY,
  FAVORITES_STORAGE_UNAVAILABLE_MESSAGE,
  describeCorruptFavorites,
  parseFavorites,
} from '@/lib/favorites-storage'
import { loadFavoritesEngine } from '@/lib/favorites-engine-loader'
import { toast } from '@/components/ui/use-toast'
import type { FavoriteButtonProps } from '@/components/favorite-button-live'

export type { FavoriteButtonProps }

/**
 * 占位星标（2026-12-03 收藏引擎按需加载拆分，设计 C）。
 *
 * 本文件绝不能静态 import 收藏引擎（`@/hooks/useFavorites`）或 live 星标：
 * 它在每张卡片首屏渲染，静态链会把整条引擎（useFavorites 2,373 行 + 闭包）
 * 钉回 /vm/[mode] 同步包。引擎只在两种时刻加载，且都走单一入口
 * `lib/favorites-engine-loader.ts`：
 *   1. 用户首次点击星标：加载引擎并回放 toggle；
 *   2. 引擎经其它路径就绪（搜索面板 / 详情页 / 撤销 / pin）：占位听到
 *      `navhub_favorites_engine_ready` 广播（或挂载时读到 window 标志），
 *      动态 import live 星标升级为 `useIsFavorite` 订阅。
 *
 * 首屏行为与拆分前一致：SSR 空星 → 水合后轻读 localStorage 纠正；
 * 轻读与引擎的 loadLocal 同口径（`parseFavorites` + 损坏/不可用阻塞态），
 * 损坏数据绝不伪装成「无收藏」去覆盖。
 *
 * 已知边界（id 迁移站，如 remove.bg → Pixlr）：占位只做 siteId 精确匹配，
 * 不引 `favorites-live-resolve`（它会连带 import-workbench 一起进同步包，
 * 约 18 KB，得不偿失）；迁移站的星标在引擎加载前可能显示为空星，点击时
 * 引擎按归一 id 正确处理（取消旧收藏，不会重复收），加载后 live 星标态正确。
 */

/** 占位轻读：只读 navhub.favorites.v1，不加载引擎；与 useFavorites.loadLocal 同口径。 */
export function readFavoriteLight(siteId: string): { faved: boolean; blocked: string | null } {
  if (typeof window === 'undefined') return { faved: false, blocked: null }
  let raw: string | null
  try {
    raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY)
  } catch {
    return { faved: false, blocked: FAVORITES_STORAGE_UNAVAILABLE_MESSAGE }
  }
  const { items, corrupt } = parseFavorites<{ siteId: string }>(raw)
  if (corrupt) return { faved: false, blocked: describeCorruptFavorites() }
  return { faved: items.some((item) => item.siteId === siteId), blocked: null }
}

function isFavoritesEngineReady(): boolean {
  if (typeof window === 'undefined') return false
  return (
    (window as unknown as { __navhubFavoritesEngineReady?: boolean }).__navhubFavoritesEngineReady ===
    true
  )
}

export const FavoriteButton = memo(function FavoriteButton({
  site,
  className,
  tabIndex,
  cardAction,
}: FavoriteButtonProps) {
  // SSR 快照恒 false（与 useIsFavorite 的 getServerSnapshot 一致）：初始态必须
  // 与服务端 HTML 一致，轻读纠正只在挂载 effect 里做，避免水合 mismatch。
  const [faved, setFaved] = useState(false)
  const [Live, setLive] = useState<ComponentType<FavoriteButtonProps> | null>(null)
  const liveRef = useRef(false)
  const pendingRef = useRef(false)
  // 占位与 live 共用同一个 button ref：升级替换 DOM 节点时，若键盘焦点正在
  // 这枚星标上，升级后把焦点还给新按钮（否则焦点掉回 body，键盘用户得重找位置）。
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const hadFocusRef = useRef(false)

  useEffect(() => {
    setFaved(readFavoriteLight(site.siteId).faved)

    const upgradeToLive = () => {
      if (liveRef.current) return
      liveRef.current = true
      // 升级前记下焦点：setLive 提交后旧按钮卸载，新按钮挂载。
      hadFocusRef.current =
        typeof document !== 'undefined' && document.activeElement === buttonRef.current
      void import('@/components/favorite-button-live').then((m) => {
        setLive(() => m.FavoriteButtonLive)
      })
    }
    // 引擎已就绪（其它路径先行加载）：挂载即升级，不必等下一次广播。
    if (isFavoritesEngineReady()) {
      upgradeToLive()
    }

    const refresh = () => setFaved(readFavoriteLight(site.siteId).faved)
    const onEngineReady = () => upgradeToLive()
    window.addEventListener('storage', refresh)
    window.addEventListener('navhub_workbench_updated', refresh)
    window.addEventListener('navhub_favorites_engine_ready', onEngineReady)
    return () => {
      window.removeEventListener('storage', refresh)
      window.removeEventListener('navhub_workbench_updated', refresh)
      window.removeEventListener('navhub_favorites_engine_ready', onEngineReady)
    }
  }, [site.siteId])

  // live 挂载后：升级前焦点在这枚星标上的，把焦点还给新按钮。
  useEffect(() => {
    if (Live && hadFocusRef.current) {
      hadFocusRef.current = false
      buttonRef.current?.focus()
    }
  }, [Live])

  if (Live) {
    return (
      <Live site={site} className={className} tabIndex={tabIndex} cardAction={cardAction} buttonRef={buttonRef} />
    )
  }

  return (
    <button
      ref={buttonRef}
      tabIndex={tabIndex}
      data-card-action={cardAction ? '' : undefined}
      title={faved ? `取消收藏${site.title ? '：' + site.title : ''}` : `收藏${site.title ? '：' + site.title : ''}`}
      aria-label={faved ? `取消收藏${site.title ? '：' + site.title : ''}` : `收藏${site.title ? '：' + site.title : ''}`}
      className={
        (cardAction
          ? "relative inline-flex items-center justify-center h-6.5 w-6.5 rounded-full transition-colors hover:bg-accent after:absolute after:-inset-[9px] after:content-[''] "
          : 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg p-1.5 transition-colors hover:bg-muted ') +
        (className ?? '')
      }
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        // 引擎加载中重复点击不重复 toggle（toggle 本身幂等，这里是防重复加载与重复 toast）。
        if (pendingRef.current) return
        const storageBlocked = readFavoriteLight(site.siteId).blocked
        if (storageBlocked) {
          toast({ title: '这一下没能保存', description: storageBlocked, variant: 'destructive' })
          return
        }
        const wasFaved = faved
        pendingRef.current = true
        // 先乐观翻转：今天 toggle 的本地写也是同步生效、星标立即翻转；
        // 引擎 chunk 到达前不让用户干等一拍（慢网约 300–600ms），结果回来再对账。
        setFaved(!wasFaved)
        void loadFavoritesEngine()
          .then((engine) => engine.toggleFavoriteSite(site))
          .then((nowFaved) => {
            setFaved(nowFaved)
            // 其它占位星标与引擎订阅者同步刷新（跨 tab 靠 storage 事件；同页靠本广播）。
            window.dispatchEvent(new Event('navhub_workbench_updated'))
            if (nowFaved === wasFaved) return
            toast({
              title: nowFaved
                ? `已收藏${site.title ? '：' + site.title : ''}`
                : `已取消收藏${site.title ? '：' + site.title : ''}`,
            })
          })
          .catch(() => {
            // 加载失败：翻回原态，不谎报成功。
            setFaved(wasFaved)
            toast({
              title: '收藏没能保存',
              description: '收藏引擎加载失败，请检查网络后重试。',
              variant: 'destructive',
            })
          })
          .finally(() => {
            pendingRef.current = false
          })
      }}
    >
      <Star className={(cardAction ? 'w-3.5 h-3.5 ' : 'h-4 w-4 ') + (faved ? 'fill-primary text-primary' : 'text-muted-foreground')} />
    </button>
  )
})

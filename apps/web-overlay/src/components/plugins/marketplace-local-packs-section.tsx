'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  LOCAL_LAYOUT_PACKS_UPDATED_EVENT,
  applyDeclarativeLayoutPackToStore,
  deleteLocalLayoutPack,
  loadLocalLayoutPacks,
  type DeclarativeLayoutPackV2,
} from '@/lib/modular/declarative-layout-pack'
import { getHomeDiySnapshot } from '@/lib/modular/home-diy-storage'
import { onStorageChange } from '@/lib/browser-storage'

/**
 * 插件市场「我的创作 · 本地布局插件包」懒加载分区：
 * 从 plugin-market-board.tsx 抽离以把 declarative-layout-pack / DIY 重包移出 /marketplace 首屏。
 */
export function MarketplaceLocalPacksSection() {
  const router = useRouter()
  const [localLayoutPacks, setLocalLayoutPacks] = useState<DeclarativeLayoutPackV2[]>([])

  useEffect(() => {
    // 重读本地布局包并刷新列表
    const syncLocal = () => setLocalLayoutPacks(loadLocalLayoutPacks())
    syncLocal()
    window.addEventListener(LOCAL_LAYOUT_PACKS_UPDATED_EVENT, syncLocal)
    const offStorageChange = onStorageChange(syncLocal)
    return () => {
      window.removeEventListener(LOCAL_LAYOUT_PACKS_UPDATED_EVENT, syncLocal)
      offStorageChange()
    }
  }, [])

  if (localLayoutPacks.length === 0) return null

  // 把本地布局包应用到首页 DIY 布局，完成后回到首页
  const applyPack = (pack: DeclarativeLayoutPackV2, mode: 'overwrite' | 'append') => {
    const categoryOrder = getHomeDiySnapshot().config.categoryOrder
    const available = categoryOrder.map((id) => ({ id, type: 'category' as const, refId: id }))
    applyDeclarativeLayoutPackToStore(pack, mode, available)
    router.push('/')
  }

  return (
    <section data-testid="marketplace-local-packs" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold flex items-center gap-1.5">
          <Sparkles className="w-4 h-4 text-primary" />
          我的创作 · 本地布局插件包 ({localLayoutPacks.length})
        </h2>
        <span className="text-[11px] text-muted-foreground">来自 DIY 排版工坊 · 一键覆盖或追加合并</span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {localLayoutPacks.map((pack) => (
          <div
            key={pack.meta.id}
            data-testid="plugin-market-item"
            data-pack-id={pack.meta.id}
            className="flex flex-col justify-between gap-3 rounded-xl border border-primary/35 bg-primary/[0.04] p-4 shadow-xs"
          >
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-bold text-foreground">{pack.meta.name}</span>
                <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary">
                  我的创作 / 本地包
                </span>
              </div>
              <p className="line-clamp-2 text-xs text-muted-foreground">
                {pack.meta.description || '声明式 12 列 Bento 布局插件包'}
              </p>
              <div className="flex flex-wrap gap-2 font-mono text-[11px] text-muted-foreground">
                <span>{pack.meta.stats.blockCount} 区块</span>
                <span>· {pack.meta.stats.folderCount} 文件夹</span>
                <span>· {pack.meta.stats.bentoCardCount} 异形卡</span>
              </div>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                className="h-8 flex-1 text-xs"
                onClick={() => applyPack(pack, 'overwrite')}
              >
                覆盖启用
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 flex-1 text-xs"
                onClick={() => applyPack(pack, 'append')}
              >
                追加合并
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 px-2 text-xs text-destructive-text hover:bg-destructive/15"
                onClick={() => setLocalLayoutPacks(deleteLocalLayoutPack(pack.meta.id))}
              >
                删除
              </Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

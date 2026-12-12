'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { FolderPlus, Layers, Sparkles, Trash2 } from 'lucide-react'
import {
  LOCAL_LAYOUT_PACKS_UPDATED_EVENT,
  applyDeclarativeLayoutPackToStore,
  deleteLocalLayoutPack,
  loadLocalLayoutPacks,
  type DeclarativeLayoutPackV2,
} from '@/lib/modular/declarative-layout-pack'
import { useHomeDIY } from '@/lib/modular/use-home-diy'
import { useToast } from '@/components/ui/use-toast'
import { onStorageChange } from '@/lib/browser-storage'

/**
 * 首页「插件精选 · 我的本地布局插件包」轻量直达带：
 * 仅在用户于 DIY 工坊保存了本地布局插件包时呈现（未保存时渲染 null，零首屏噪音）。
 */
interface HomeLocalPacksStripProps {
  /** 全部分类 ID（用于 categoryOrder 尚未定制时的布局包应用回退） */
  allCategoryIds?: readonly string[]
}

/**
 * 本地布局包条带：展示「我的创作」本地布局包，可一键覆盖或追加应用；无包时不渲染。
 * @param allCategoryIds 全部类目 id（用于应用布局包时的可用分类）
 * @returns 本地布局包条带；无包时返回 null
 */
export function HomeLocalPacksStrip({ allCategoryIds }: HomeLocalPacksStripProps = {}) {
  const [packs, setPacks] = useState<DeclarativeLayoutPackV2[]>([])
  const { categoryOrder } = useHomeDIY()
  const { toast } = useToast()

  useEffect(() => {
    // 同步本地布局包列表（布局包更新事件与跨标签页 storage 事件都触发）
    const sync = () => setPacks(loadLocalLayoutPacks())
    sync()
    window.addEventListener(LOCAL_LAYOUT_PACKS_UPDATED_EVENT, sync)
    const offStorageChange = onStorageChange(sync)
    return () => {
      window.removeEventListener(LOCAL_LAYOUT_PACKS_UPDATED_EVENT, sync)
      offStorageChange()
    }
  }, [])

  if (packs.length === 0) return null

  // 应用某本地布局包：覆盖或追加合并，成功后提示可 Ctrl+Z 撤销
  const applyPack = (pack: DeclarativeLayoutPackV2, mode: 'overwrite' | 'append') => {
    const ids = categoryOrder.length > 0 ? categoryOrder : (allCategoryIds ?? [])
    const available = ids.map((id) => ({ id, type: 'category' as const, refId: id }))
    const res = applyDeclarativeLayoutPackToStore(pack, mode, available)
    if (res.ok) {
      toast({
        title: mode === 'overwrite' ? `✅ 已覆盖应用「${pack.meta.name}」` : `✅ 已追加合并「${pack.meta.name}」`,
        description: '按 Ctrl+Z 可立即撤销回退。',
      })
    }
  }

  return (
    <section
      aria-label="插件精选：我的本地布局预设"
      data-testid="home-local-packs-strip"
      className="mb-3 rounded-xl border border-primary/25 bg-primary/[0.04] px-3 py-2.5"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          <span>插件精选 · 我的创作 / 本地包 ({packs.length})</span>
        </div>
        <Link href="/marketplace" className="text-[11px] font-medium text-primary hover:underline">
          前往插件市场 →
        </Link>
      </div>
      <div className="flex flex-wrap gap-2">
        {packs.map((pack) => (
          <div
            key={pack.meta.id}
            data-testid="plugin-market-item"
            data-pack-id={pack.meta.id}
            className="inline-flex items-center gap-2 rounded-lg border border-border/70 bg-background/90 px-2.5 py-1.5 text-xs shadow-2xs"
          >
            <span className="font-semibold text-foreground">{pack.meta.name}</span>
            <span className="rounded-full bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-primary">
              我的创作
            </span>
            <button
              type="button"
              onClick={() => applyPack(pack, 'overwrite')}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10 cursor-pointer"
              title="覆盖启用此布局包"
            >
              <Layers className="h-3 w-3" />
              <span>启用</span>
            </button>
            <button
              type="button"
              onClick={() => applyPack(pack, 'append')}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
              title="追加合并到画布底部"
            >
              <FolderPlus className="h-3 w-3" />
              <span>合并</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPacks(deleteLocalLayoutPack(pack.meta.id))
                toast({ title: `已删除本地插件包「${pack.meta.name}」` })
              }}
              aria-label={`删除本地插件包：${pack.meta.name}`}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-destructive/15 hover:text-destructive-text cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        ))}
      </div>
    </section>
  )
}

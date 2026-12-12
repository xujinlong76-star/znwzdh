'use client'

/**
 * 「插件市场精选」按需小窗口（A4 + Phase 3 模块 D 生态打通）：
 * - 展示官方精选插件与用户本地打包保存的声明式布局插件包（「我的创作 / 本地包」）；
 * - 支持对本地布局包一键「覆盖应用」「追加合并」或删除。
 */
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ExternalLink, Layers, FolderPlus, Puzzle, Store, Trash2, Sparkles } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/registry/new-york/ui/dialog'
import {
  MARKETPLACE_CATEGORIES_PATH,
  MARKETPLACE_KIND_LABELS,
} from '@/lib/plugins/marketplace-categories'
import {
  LOCAL_LAYOUT_PACKS_UPDATED_EVENT,
  applyDeclarativeLayoutPackToStore,
  deleteLocalLayoutPack,
  loadLocalLayoutPacks,
  type DeclarativeLayoutPackV2,
} from '@/lib/modular/declarative-layout-pack'
import { useHomeDIY } from '@/lib/modular/use-home-diy'
import { useToast } from '@/components/ui/use-toast'
import type { HubPluginItem } from '@/lib/navhub-api/plugins'
import { onStorageChange } from '@/lib/browser-storage'

interface PluginSpotlightDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  items: HubPluginItem[] | null
}

/**
 * 插件市场精选弹窗：精选插件与本机布局包，支持覆盖 / 追加应用布局包。
 * @param open 是否打开
 * @param onOpenChange 开关变化回调
 * @param items 精选插件
 * @returns 插件市场精选弹窗
 */
export function PluginSpotlightDialog({
  open,
  onOpenChange,
  items,
}: PluginSpotlightDialogProps) {
  const list = items?.slice(0, 8) ?? []
  const { toast } = useToast()
  const { categoryOrder } = useHomeDIY()
  const [localPacks, setLocalPacks] = useState<DeclarativeLayoutPackV2[]>([])

  useEffect(() => {
    // 本机布局包变化时重新读取（打开时读一次，监听更新与 storage 事件）
    const refresh = () => setLocalPacks(loadLocalLayoutPacks())
    refresh()
    window.addEventListener(LOCAL_LAYOUT_PACKS_UPDATED_EVENT, refresh)
    const offStorageChange = onStorageChange(refresh)
    return () => {
      window.removeEventListener(LOCAL_LAYOUT_PACKS_UPDATED_EVENT, refresh)
      offStorageChange()
    }
  }, [open])

  // 应用本机布局包：覆盖或追加合并，成功后提示可 Ctrl+Z 撤销并关闭弹窗
  const handleApplyLocal = (pack: DeclarativeLayoutPackV2, mode: 'overwrite' | 'append') => {
    const availableBlocks = categoryOrder.map((id) => ({ id, type: 'category' as const, refId: id }))
    const res = applyDeclarativeLayoutPackToStore(pack, mode, availableBlocks)
    if (res.ok) {
      toast({
        title: mode === 'overwrite' ? `✅ 已覆盖应用「${pack.meta.name}」` : `✅ 已追加合并「${pack.meta.name}」`,
        description: '按 Ctrl+Z 可立即撤销回退至应用前状态。',
      })
      onOpenChange(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="plugin-spotlight-dialog"
        className="max-w-[600px] w-[calc(100vw-1.5rem)] max-h-[82vh] flex flex-col gap-3 p-4 sm:p-5 overflow-hidden"
      >
        <DialogHeader className="shrink-0 pr-6 text-left">
          <div className="flex items-center gap-2">
            <DialogTitle className="flex items-center gap-2 text-base font-bold">
              <Puzzle className="h-4 w-4 text-primary" />
              <span>插件市场精选</span>
            </DialogTitle>
            <div className="ml-auto flex items-center gap-2">
              <Link
                href={MARKETPLACE_CATEGORIES_PATH}
                className="inline-flex min-h-9 items-center rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                全部分类
              </Link>
              <Link
                href="/marketplace"
                className="inline-flex min-h-9 items-center gap-1 rounded-md bg-primary/10 px-2.5 text-xs font-medium text-primary hover:bg-primary/15"
              >
                <Store className="h-3.5 w-3.5" />
                <span>进入市场</span>
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          </div>
          <DialogDescription className="text-xs text-muted-foreground">
            一键安装主题皮肤、效率微件、声明式布局插件包与数据扩展，按需弹出不占首页篇幅。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1 space-y-4">
          {/* Phase 3：本地创作的声明式布局插件包 */}
          {localPacks.length > 0 && (
            <div data-testid="spotlight-local-packs" className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                  <Sparkles className="h-3.5 w-3.5 text-primary" />
                  <span>我的创作 / 本地布局插件包 ({localPacks.length})</span>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {localPacks.map((pack) => (
                  <div
                    key={pack.meta.id}
                    data-testid="plugin-market-item"
                    data-pack-id={pack.meta.id}
                    className="flex flex-col justify-between gap-2 rounded-xl border border-primary/35 bg-primary/[0.04] p-3"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold text-foreground">{pack.meta.name}</span>
                        <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary">
                          我的创作 / 本地包
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                        {pack.meta.description || '本地保存的 Bento 自由排版预设'}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[10px] text-muted-foreground">
                        <span>{pack.meta.stats.blockCount} 区块</span>
                        <span>· {pack.meta.stats.folderCount} 文件夹</span>
                        <span>· {pack.meta.stats.bentoCardCount} 异形卡</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        data-testid="local-pack-apply-overwrite"
                        onClick={() => handleApplyLocal(pack, 'overwrite')}
                        className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-lg bg-primary px-2 text-[11px] font-semibold text-primary-foreground hover:opacity-90 cursor-pointer"
                      >
                        <Layers className="h-3 w-3" />
                        <span>覆盖启用</span>
                      </button>
                      <button
                        type="button"
                        data-testid="local-pack-apply-append"
                        onClick={() => handleApplyLocal(pack, 'append')}
                        className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-lg border border-primary/40 bg-background px-2 text-[11px] font-medium text-primary hover:bg-primary/10 cursor-pointer"
                      >
                        <FolderPlus className="h-3 w-3" />
                        <span>追加合并</span>
                      </button>
                      <button
                        type="button"
                        data-testid="local-pack-delete"
                        onClick={() => {
                          setLocalPacks(deleteLocalLayoutPack(pack.meta.id))
                          toast({ title: `已删除本地插件包「${pack.meta.name}」` })
                        }}
                        aria-label={`删除本地插件包：${pack.meta.name}`}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border/70 text-muted-foreground hover:border-destructive/40 hover:bg-destructive/15 hover:text-destructive-text cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {list.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {list.map((plugin) => (
                <Link
                  key={plugin.slug}
                  href={`/marketplace/${encodeURIComponent(plugin.slug)}`}
                  onClick={() => onOpenChange(false)}
                  className="group flex flex-col justify-between rounded-xl border border-border/70 bg-card/70 p-3 transition-colors hover:border-primary/40 hover:bg-accent/50"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-foreground group-hover:text-primary">
                        {plugin.icon ? `${plugin.icon} ` : ''}
                        {plugin.name}
                      </span>
                      <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {(Object.hasOwn(MARKETPLACE_KIND_LABELS, plugin.kind) ? MARKETPLACE_KIND_LABELS[plugin.kind] : undefined) ?? plugin.kind}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                      {plugin.description || '点击查看插件详情与一键安装'}
                    </p>
                  </div>
                </Link>
              ))}
            </div>
          ) : localPacks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              当前暂无预装精选快照，请前往{' '}
              <Link href="/marketplace" className="font-medium text-primary underline underline-offset-4">
                插件市场
              </Link>{' '}
              浏览最新上架。
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}

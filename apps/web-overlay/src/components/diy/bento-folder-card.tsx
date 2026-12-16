'use client'

import { useEffect, useRef, useState } from 'react'
import { getIdentity } from '@/lib/identity'
import { reportClick } from '@/lib/navhub-api/search'
import { recordOfflineVisit } from '@/lib/offline-recent'
import { createPortal } from 'react-dom'
import { ExternalLink, EyeOff, Folder, LogOut, Pencil, Check, X } from 'lucide-react'
import type { NavigationSubItem } from '@/types/navigation'
import type { FolderItemNode } from '@/lib/modular/workspace-layout-v2'
import { SiteFavicon } from '@/components/site-favicon'
import { safeHref } from '@/lib/safe-url'
import { cn } from '@/lib/utils'

interface BentoFolderCardProps {
  folder: FolderItemNode
  containerId: string
  sites: NavigationSubItem[]
  isEditingLayout: boolean
  isMergeTarget?: boolean
  onRename: (folderId: string, nextTitle: string) => void
  onExtractSite: (folderId: string, siteId: string) => void
  onTrashFolder: (folderId: string) => void
  linkTarget?: '_blank' | '_self'
  externalRel?: string
}

/**
 * Phase 3：微型文件夹卡片（2×2 四宫格拼图图标 + 轻量展开浮层）。
 * - 浏览态与 DIY 编辑态点击文件夹主体均弹出轻浮层面板（Esc 或点击外部关闭）；
 * - 顶部直出可编辑重命名输入框（`folder-title-input`，回车或失焦写入单步撤销栈）；
 * - DIY 编辑态支持逐个「移出到外层」（`folder-item-eject`，剩余 <= 1 张卡时自动解散还原为普通卡片）。
 */
export function BentoFolderCard({
  folder,
  containerId,
  sites,
  isEditingLayout,
  isMergeTarget = false,
  onRename,
  onExtractSite,
  onTrashFolder,
  linkTarget = '_blank',
  externalRel = 'noopener noreferrer nofollow',
}: BentoFolderCardProps) {
  const [open, setOpen] = useState(false)
  const [titleDraft, setTitleDraft] = useState(folder.title)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setTitleDraft(folder.title)
  }, [folder.title])

  useEffect(() => {
    if (!open) return
    // 文件夹浮层内按 Esc 关闭
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open])

  // 提交文件夹重命名：改动过才回调，空或未改时恢复原标题
  const commitRename = () => {
    const clean = titleDraft.trim()
    if (clean && clean !== folder.title) {
      onRename(folder.id, clean)
    } else {
      setTitleDraft(folder.title)
    }
  }

  const previewSites = sites.slice(0, 4)

  return (
    <>
      <article
        data-testid="site-folder"
        data-folder-id={folder.id}
        data-dnd-folder={folder.id}
        data-diy-container={containerId}
        data-merge-intent={isMergeTarget ? 'true' : undefined}
        className={cn(
          'group/card relative flex h-full min-h-[84px] flex-col justify-between rounded-xl border bg-card/85 p-3 shadow-xs transition-all duration-150 cursor-pointer',
          isEditingLayout
            ? 'border-dashed border-primary/45 hover:border-primary/80'
            : 'border-border/70 hover:border-primary/40 hover:shadow-md',
          isMergeTarget && 'scale-[1.03] border-solid border-primary bg-primary/10 ring-2 ring-primary shadow-lg',
          folder.span === '2x1' && '@[420px]:col-span-2',
        )}
      >
        {/* 悬停合并意图提示标签 */}
        {isMergeTarget && (
          <div
            data-testid="merge-intent-badge"
            className="pointer-events-none absolute -top-3 left-1/2 z-40 -translate-x-1/2 whitespace-nowrap rounded-full bg-primary px-2.5 py-0.5 text-[10px] font-semibold text-primary-foreground shadow-md animate-in zoom-in-95 duration-150"
          >
            松手移入文件夹
          </div>
        )}

        {/* 编辑态右上角悬停迷你胶囊（重命名 / 隐藏文件夹至回收站） */}
        {isEditingLayout && (
          <div
            data-diy-card-capsule="true"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="pointer-events-none absolute -top-2.5 right-1.5 z-30 flex items-center gap-0.5 rounded-full border border-border/80 bg-popover/95 px-1 py-0.5 shadow-md backdrop-blur-md opacity-0 transition-opacity duration-150 group-hover/card:pointer-events-auto group-hover/card:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
          >
            <button
              type="button"
              data-testid="folder-action-rename"
              onClick={() => {
                setOpen(true)
                window.setTimeout(() => inputRef.current?.focus(), 30)
              }}
              title="重命名文件夹"
              aria-label={`重命名文件夹：${folder.title}`}
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <Pencil className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="folder-action-hide"
              onClick={() => onTrashFolder(folder.id)}
              title="隐藏文件夹至回收站（还原时保留内部全部站点）"
              aria-label={`隐藏文件夹：${folder.title}`}
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-destructive-text hover:bg-destructive/15 cursor-pointer"
            >
              <EyeOff className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* 主体点击打开轻量浮层 */}
        <button
          type="button"
          data-testid="folder-open-trigger"
          onClick={(e) => {
            e.stopPropagation()
            setOpen(true)
          }}
          className="flex min-h-14 w-full flex-1 items-center gap-3 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 rounded-lg"
        >
          {/* 2×2 微型四宫格拼图图标 */}
          <div
            data-testid="folder-mosaic"
            className="grid h-11 w-11 shrink-0 grid-cols-2 grid-rows-2 gap-0.5 rounded-xl border border-border/70 bg-muted/60 p-1 shadow-inner"
          >
            {previewSites.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-center overflow-hidden rounded-[4px] bg-background/90"
              >
                <SiteFavicon
                  title={s.title}
                  icon={s.icon}
                  url={s.href}
                  className="h-4 w-4 rounded-[3px]"
                />
              </div>
            ))}
            {Array.from({ length: Math.max(0, 4 - previewSites.length) }).map((_, idx) => (
              <span
                key={`empty-${idx}`}
                className="rounded-[4px] bg-muted/50"
                aria-hidden="true"
              />
            ))}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <Folder className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="truncate text-sm font-semibold text-foreground">{folder.title}</span>
            </div>
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {sites.length} 个站点 · {previewSites.map((s) => s.title).join(' / ')}
            </p>
          </div>
        </button>
      </article>

      {/* 文件夹展开轻量浮层面板（Portal 挂载至 document.body，避开 RGL transform 截断 fixed 定位） */}
      {open && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`文件夹：${folder.title}`}
          data-testid="folder-popover"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              commitRename()
              setOpen(false)
            }
          }}
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-border/80 bg-popover/98 p-4 shadow-2xl backdrop-blur-xl animate-in zoom-in-95 duration-150"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-3">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Folder className="h-4 w-4 shrink-0 text-primary" />
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    commitRename()
                    inputRef.current?.blur()
                  }}
                  className="flex flex-1 items-center gap-1.5"
                >
                  <input
                    ref={inputRef}
                    type="text"
                    data-testid="folder-title-input"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={commitRename}
                    maxLength={64}
                    aria-label="文件夹名称"
                    className="h-8 flex-1 rounded-lg border border-transparent bg-transparent px-1.5 text-sm font-bold text-foreground outline-none transition-colors hover:border-border/70 focus:border-primary/60 focus:bg-background focus:ring-2 focus:ring-primary/25"
                  />
                  {titleDraft.trim() !== folder.title && (
                    <button
                      type="submit"
                      data-testid="folder-title-save"
                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground cursor-pointer"
                      aria-label="保存文件夹名称"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                  )}
                </form>
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                  {sites.length}
                </span>
              </div>

              <button
                type="button"
                data-testid="folder-close-btn"
                onClick={() => {
                  commitRename()
                  setOpen(false)
                }}
                aria-label="关闭文件夹"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 grid max-h-[55vh] grid-cols-2 gap-2 overflow-y-auto pr-0.5">
              {sites.map((site) => (
                <div
                  key={site.id}
                  data-testid="site-card"
                  data-site-id={site.id}
                  className="group/item flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-card/80 px-2.5 py-2 transition-colors hover:border-primary/40 hover:bg-accent/50"
                >
                  <a
                    href={safeHref(site.href)}
                    target={linkTarget}
                    rel={externalRel}
                    onClick={(e) => {
                      if (isEditingLayout) {
                        e.preventDefault()
                        return
                      }
                      recordOfflineVisit({ id: site.id, title: site.title, href: site.href, icon: site.icon ?? undefined })
                      reportClick(site.id, getIdentity())
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2"
                  >
                    <SiteFavicon
                      title={site.title}
                      icon={site.icon}
                      url={site.href}
                      className="h-6 w-6 shrink-0 rounded-md"
                    />
                    <span className="truncate text-xs font-medium text-foreground">{site.title}</span>
                    {!isEditingLayout && (
                      <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground opacity-0 group-hover/item:opacity-100" />
                    )}
                  </a>
                  {isEditingLayout && (
                    <button
                      type="button"
                      data-testid="folder-item-eject"
                      data-extract-site-id={site.id}
                      onClick={() => {
                        onExtractSite(folder.id, site.id)
                        if (sites.length <= 2) {
                          setOpen(false)
                        }
                      }}
                      title="移出到外层（剩余 1 项时自动解散文件夹）"
                      aria-label={`将「${site.title}」移出到外层`}
                      className="inline-flex min-h-11 min-w-11 shrink-0 items-center gap-1 rounded-md border border-border/70 bg-background px-1.5 text-[10px] font-medium text-muted-foreground hover:border-primary/50 hover:text-primary cursor-pointer"
                    >
                      <LogOut className="h-3 w-3" />
                      <span>移出</span>
                    </button>
                  )}
                </div>
              ))}
            </div>

            {isEditingLayout && (
              <div className="mt-3 flex items-center justify-between border-t border-border/50 pt-2.5 text-[11px] text-muted-foreground">
                <span>移出站点至剩余 ≤1 项时自动解散文件夹</span>
                <button
                  type="button"
                  onClick={() => {
                    onTrashFolder(folder.id)
                    setOpen(false)
                  }}
                  className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 py-1 text-destructive-text hover:bg-destructive/15 cursor-pointer"
                >
                  <EyeOff className="h-3 w-3" />
                  <span>隐藏文件夹</span>
                </button>
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}

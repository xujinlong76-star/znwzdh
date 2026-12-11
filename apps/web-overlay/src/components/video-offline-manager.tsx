'use client'

import React, { useState, useEffect } from 'react'
import {
  listOfflineVideos,
  migrateLegacyOfflinePackages,
  removeOfflineVideo,
  saveOfflineVideo,
} from '@/lib/offline-video-cache'
import type { NavigationSubItem } from '@/types/navigation'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/registry/new-york/ui/dialog'
import { Button } from '@/registry/new-york/ui/button'
import {
  BookmarkCheck,
  BookmarkPlus,
  Play,
  Trash2,
  CheckCircle2,
} from 'lucide-react'

interface VideoOfflineManagerProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  currentVideoId?: string
  currentVideoTitle?: string
  /** 当前视频完整条目：保存时整条入清单，列表可直接播放 */
  currentVideo?: NavigationSubItem
}

/**
 * 视频离线清单（M3 统一存储）：与视频卡片、/offline 页共用
 * offline-video-cache 一份清单。诚实口径：只保存条目信息到本机，
 * 断网时可查看清单，播放仍需联网（视频来自原站，本站不下载字节）。
 */
export function VideoOfflineManager({
  open,
  onOpenChange,
  currentVideoId,
  currentVideoTitle,
  currentVideo,
}: VideoOfflineManagerProps) {
  const [items, setItems] = useState<NavigationSubItem[]>([])
  const [isSaving, setIsSaving] = useState<boolean>(false)
  const [storageError, setStorageError] = useState<string | null>(null)

  // 重载清单：先迁移旧双存储的包（幂等），再读统一清单；
  // IndexedDB 不可用时给可见提示，不抛未捕获 rejection。
  const reload = async () => {
    try {
      await migrateLegacyOfflinePackages()
      const list = await listOfflineVideos()
      setItems(list)
      setStorageError(null)
    } catch {
      setStorageError('本机存储不可用，离线清单暂时无法读取')
    }
  }

  useEffect(() => {
    if (open) {
      void reload()
    }
  }, [open])

  const handleSaveForLater = async () => {
    if (!currentVideoId || isSaving) return
    setIsSaving(true)
    try {
      await saveOfflineVideo(
        currentVideo ?? {
          id: currentVideoId,
          title: currentVideoTitle || '离线清单视频',
          href: `/videos/player?id=${encodeURIComponent(currentVideoId)}`,
        },
      )
      setStorageError(null)
    } catch {
      setStorageError('保存失败：本机存储不可用或空间不足')
      setIsSaving(false)
      return
    }
    setIsSaving(false)
    void reload()
  }

  const handleDelete = async (videoId: string) => {
    try {
      await removeOfflineVideo(videoId)
      setStorageError(null)
    } catch {
      setStorageError('删除失败：本机存储不可用')
      return
    }
    void reload()
  }

  const isCurrentSaved = items.some((i) => i.id === currentVideoId)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <BookmarkCheck className="w-5 h-5 text-primary" />
            <span>离线清单</span>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 pt-2 text-xs">
          {storageError ? <p role="alert" className="rounded-md bg-destructive/15 px-2 py-1.5 text-destructive-text">{storageError}</p> : null}
          <p className="rounded-lg border bg-muted/40 p-3 text-[11px] leading-relaxed text-muted-foreground">
            清单保存在本机浏览器：断网时也能打开清单找回视频；视频来自原站，播放仍需联网，本站不下载视频字节。
          </p>

          {currentVideoId && (
            <div className="p-3 rounded-lg border border-primary/20 bg-primary/5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-medium text-foreground truncate max-w-[220px]">
                  {currentVideoTitle || '当前视频'}
                </span>
              </div>

              {isCurrentSaved ? (
                <div className="flex items-center justify-between pt-1">
                  <span className="text-emerald-500 font-medium flex items-center gap-1 text-[11px]">
                    <CheckCircle2 className="w-3.5 h-3.5" /> 已在离线清单
                  </span>
                </div>
              ) : (
                <Button
                  size="sm"
                  className="w-full h-8 text-xs gap-1.5"
                  disabled={isSaving}
                  onClick={handleSaveForLater}
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  保存到离线清单
                </Button>
              )}
            </div>
          )}

          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-muted-foreground">离线清单 ({items.length})</div>
            {items.length === 0 ? (
              <p className="text-center py-6 text-muted-foreground text-xs">
                暂无保存的视频。保存后可在这里快速找回并播放（仅保存条目信息，播放仍需联网）。
              </p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between p-2 rounded-lg border bg-card text-xs hover:border-border transition-colors"
                  >
                    <div className="min-w-0 pr-2">
                      <div className="font-medium text-foreground truncate max-w-[240px]">
                        {item.title}
                      </div>
                      {item.description ? (
                        <div className="text-[10px] text-muted-foreground truncate max-w-[240px]">
                          {item.description}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        title="播放"
                        onClick={() => {
                          onOpenChange(false)
                          window.location.href = `/videos/player?id=${encodeURIComponent(item.id)}`
                        }}
                      >
                        <Play className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-red-400 hover:text-red-300"
                        onClick={() => handleDelete(item.id)}
                        title="移出离线清单"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

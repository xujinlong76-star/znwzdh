'use client'

/**
 * 视频接力同步状态浮动微胶囊 (Video Handoff Sync Status Pill)
 *
 * 展示物与真实生产者对齐（DIY 止假 PR1，线134 定版）：全仓唯一
 * dispatchOp 生产者是 hooks/use-handoff-cloud-sync.ts 的视频断点
 * UPSERT/DELETE_VIDEO_PROGRESS，故本药丸只报视频接力的真实条数、
 * 最近同步时间与活跃标签页数。DIY 排版不经此通道同步：排版保存在
 * 本机，跨设备需在 DIY 备份弹窗手动推送/拉取云保险箱。
 * 未登录时只提示登录后接力，不显已同步/就绪类状态。
 */
import { useState } from 'react'
import {
  CheckCircle2,
  Clapperboard,
  Loader2,
  RefreshCw,
  Wifi,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { useCrdtRoaming } from '@/hooks/use-crdt-roaming'
import { useIdentityReady } from '@/hooks/useIdentityReady'

/**
 * 视频接力同步药丸：显示真实同步状态与已同步断点条数，点击展开详情并可手动同步。
 * @returns 视频接力同步状态药丸
 */
export function CrdtSyncStatusPill() {
  const identityReady = useIdentityReady()
  const loggedIn =
    identityReady.ready && !identityReady.isAnonymous && !!identityReady.identity
  const { status, peerCount, lastSyncedAt, reducedState, syncWithServer } = useCrdtRoaming()
  const [open, setOpen] = useState(false)
  const [manualSyncing, setManualSyncing] = useState(false)

  const videoCount = Object.keys(reducedState.videoProgress).length

  // 手动触发一次服务端同步（仅登录态；未登录不产生云端请求），期间显示同步中
  const handleManualSync = async () => {
    if (!loggedIn) return
    setManualSyncing(true)
    try {
      await syncWithServer()
    } finally {
      setManualSyncing(false)
    }
  }

  const labelText = !identityReady.ready
    ? '视频接力同步'
    : !loggedIn
      ? '登录后跨设备接力'
      : status === 'synced' && lastSyncedAt
        ? '视频接力已同步'
        : status === 'syncing'
          ? '视频接力同步中…'
          : status === 'error'
            ? '接力同步失败 · 本地运行'
            : '本地运行（未同步）'

  const badgeText = !loggedIn
    ? '未登录'
    : status === 'synced' && lastSyncedAt
      ? '已同步'
      : status === 'syncing'
        ? '同步中'
        : status === 'error'
          ? '同步失败 · 本地运行'
          : '本地运行（未同步）'

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={`${labelText} - 查看视频接力同步状态`}
          className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 dark:bg-emerald-500/15 px-2.5 py-1 text-xs text-emerald-800 dark:text-emerald-300 font-medium transition-all hover:bg-emerald-500/20 shadow-2xs"
        >
          {loggedIn && status === 'synced' && lastSyncedAt ? (
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
          ) : loggedIn && status === 'syncing' ? (
            <Loader2 className="h-3 w-3 animate-spin text-emerald-700 dark:text-emerald-400" />
          ) : (
            <span className="h-2 w-2 rounded-full bg-amber-500" />
          )}

          <span className="text-[11px] shrink-0 whitespace-nowrap font-semibold text-emerald-800 dark:text-emerald-300 inline">
            {labelText}
          </span>
        </button>
      </DialogTrigger>

      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <Clapperboard className="h-4 w-4 text-emerald-500" />
            视频接力同步
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 pt-2 text-xs">
          <div className="rounded-lg border bg-muted/30 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="text-muted-foreground">当前同步状态</span>
              <div className="flex items-center gap-1.5">
                {loggedIn && status === 'synced' && lastSyncedAt ? (
                  <Badge variant="outline" className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20 text-[11px]">
                    <CheckCircle2 className="mr-1 h-3 w-3" />
                    {badgeText}
                  </Badge>
                ) : (
                  <Badge variant="outline" className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20 text-[11px]">
                    <Wifi className="mr-1 h-3 w-3" />
                    {badgeText}
                  </Badge>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">已同步视频接力断点</span>
              <span className="font-semibold text-foreground">{videoCount} 条</span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">活跃标签页</span>
              <span className="font-semibold text-foreground">{peerCount} 个</span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">最近同步时间</span>
              <span className="font-mono text-muted-foreground">
                {lastSyncedAt ? new Date(lastSyncedAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '尚未同步'}
              </span>
            </div>
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            这里只同步视频播放断点，换设备登录同一账号即可接着看。DIY 排版保存在本机，
            不经此通道同步；跨设备需在 DIY 备份弹窗手动推送/拉取云保险箱，不会自动同步。
          </p>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 pt-2">
            <span className="text-[11px] text-muted-foreground">
              {loggedIn ? '断点变化后自动同步，也可立即同步一次' : '登录后跨设备接力，断点自动同步'}
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleManualSync()}
              disabled={!loggedIn || manualSyncing}
              className="h-8 sm:h-7 text-xs gap-1.5 w-full sm:w-auto shrink-0"
            >
              {manualSyncing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
              立即同步
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

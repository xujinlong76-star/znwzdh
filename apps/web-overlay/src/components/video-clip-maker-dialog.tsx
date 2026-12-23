'use client'

import React, { useState } from 'react'
import {
  validateClipInterval,
  renderVideoClipPackage,
} from '@/lib/video-clip-exporter'
import type { VideoTranscriptItem } from '@/types/navigation'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/registry/new-york/ui/dialog'
import { Button } from '@/registry/new-york/ui/button'
import { Scissors, Download } from 'lucide-react'
import { formatDuration } from '@/lib/video-format'

interface VideoClipMakerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  videoTitle: string
  currentSec: number
  /** 视频总时长；未知时不传——滑杆上界按当前播放位置推定，不冒充真实总时长 */
  durationSec?: number
  transcripts?: VideoTranscriptItem[]
}

/**
 * 视频剪辑弹窗：选起止时间导出剪辑包（含字幕与水印）。
 * @param open 是否打开弹窗
 * @param onOpenChange 开关变化回调
 * @param videoTitle 视频标题
 * @param currentSec 当前播放秒数
 * @param durationSec 视频总时长
 * @param transcripts 字幕条目
 * @returns 视频剪辑弹窗
 */
export function VideoClipMakerDialog({
  open,
  onOpenChange,
  videoTitle,
  currentSec,
  durationSec,
  transcripts = [],
}: VideoClipMakerDialogProps) {
  const knownDuration = durationSec && durationSec > 0 ? durationSec : null
  // 时长未知：上界只保证能覆盖当前播放点附近区间，不显示为「总时长」
  const sliderMax = knownDuration ?? Math.max(60, currentSec + 20)
  const [startSec, setStartSec] = useState<number>(() => Math.max(0, currentSec - 10))
  const [endSec, setEndSec] = useState<number>(() => Math.min(sliderMax, currentSec + 20))
  const [includeSubs, setIncludeSubs] = useState<boolean>(true)
  const [isExporting, setIsExporting] = useState<boolean>(false)

  const validation = validateClipInterval(startSec, endSec)

  // 导出剪辑包：区间不合法不导出
  const handleExport = async () => {
    if (!validation.valid) return
    setIsExporting(true)
    try {
      const pkg = await renderVideoClipPackage(videoTitle, transcripts, {
        startSec,
        endSec,
        includeSubtitles: includeSubs,
        includeWatermark: true,
        quality: '720p',
      })
      // Auto trigger download；click 后立即 revoke（仓内既有模式），
      // 否则每次导出都泄漏一个 blob URL 直到页面关闭。
      const a = document.createElement('a')
      a.href = pkg.blobUrl
      a.download = pkg.filename
      a.click()
      URL.revokeObjectURL(pkg.blobUrl)
    } finally {
      setIsExporting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Scissors className="w-5 h-5 text-primary" />
            <span>视频微知识点一键切片生成器</span>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 pt-2 text-xs">
          <p className="text-muted-foreground leading-relaxed">
            选取关键实战精华片段（15s–60s），导出一份剪辑清单（JSON）：含起止时间与字幕片段，可用于在剪辑软件里复现这段切片。浏览器内暂不支持直接生成视频文件。
          </p>

          {/* Time range selection */}
          <div className="space-y-3 p-3 rounded-lg border bg-card">
            <div className="flex items-center justify-between text-[11px] font-medium">
              <span>切片区间设置</span>
              <span className="font-mono text-primary font-bold">
                {formatDuration(startSec)} → {formatDuration(endSec)} ({Math.round(endSec - startSec)}秒)
              </span>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[10px] text-muted-foreground">
                <span>开始时间点</span>
                <span className="font-mono">{formatDuration(startSec)}</span>
              </div>
              <input aria-label="片段起始时间"
                type="range"
                min="0"
                max={Math.max(1, sliderMax)}
                step="1"
                value={startSec}
                onChange={(e) => setStartSec(Number(e.target.value))}
                className="w-full h-1.5 bg-muted rounded appearance-none cursor-pointer accent-primary"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[10px] text-muted-foreground">
                <span>结束时间点</span>
                <span className="font-mono">{formatDuration(endSec)}</span>
              </div>
              <input aria-label="片段结束时间"
                type="range"
                min="0"
                max={Math.max(1, sliderMax)}
                step="1"
                value={endSec}
                onChange={(e) => setEndSec(Number(e.target.value))}
                className="w-full h-1.5 bg-muted rounded appearance-none cursor-pointer accent-primary"
              />
            </div>

            {!validation.valid && (
              <p className="text-red-400 text-[10px] font-medium">{validation.error}</p>
            )}
          </div>

          {/* Options */}
          <div className="p-2.5 rounded-lg border bg-card flex flex-col justify-between">
            <div className="text-[10px] font-medium text-foreground">包含字幕</div>
            <label className="flex items-center gap-1.5 cursor-pointer text-[11px] text-muted-foreground">
              <input
                type="checkbox"
                checked={includeSubs}
                onChange={(e) => setIncludeSubs(e.target.checked)}
                className="rounded border-border text-primary w-3.5 h-3.5"
              />
              清单中包含同步逐字字幕片段
            </label>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={!validation.valid || isExporting}
              onClick={handleExport}
              className="gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              {isExporting ? '正在生成清单...' : '导出剪辑清单（JSON）'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

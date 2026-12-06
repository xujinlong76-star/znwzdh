'use client'

import React, { useMemo } from 'react'
import {
  buildSlidesFromChapters,
  type SlideSnapshot,
} from '@/lib/video-slide-detector'
import { Button } from '@/registry/new-york/ui/button'
import { Presentation, Download, Clock } from 'lucide-react'
import { formatDuration } from '@/lib/video-format'
import { type VideoChapter } from '@/types/navigation'

interface VideoSlideDeckViewerProps {
  chapters?: VideoChapter[]
  currentSec: number
  onSeek: (sec: number) => void
  videoTitle?: string
}

/**
 * 视频课件查看器：把章节转成幻灯片快照，按播放进度高亮。
 * @param chapters 视频章节
 * @param currentSec 当前秒数
 * @param onSeek 跳到指定秒数回调
 * @param videoTitle 视频标题
 * @returns 课件查看器
 */
export function VideoSlideDeckViewer({
  chapters = [],
  currentSec,
  onSeek,
  videoTitle = '技术实战课件',
}: VideoSlideDeckViewerProps) {
  // 课件切片只来自真实章节：无章节 → 空列表 → 诚实空态（U-3 G1，
  // 旧实现曾在无章节时编造 3 页假课件并可导出讲义）。
  const slides = useMemo<SlideSnapshot[]>(() => buildSlidesFromChapters(chapters), [chapters])

  // Locate current active slide
  const activeSlideIndex = useMemo(() => {
    let active = 0
    for (let i = 0; i < slides.length; i++) {
      if (currentSec >= slides[i]!.timestampSec) {
        active = i
      } else {
        break
      }
    }
    return active
  }, [slides, currentSec])

  // 导出课件大纲与幻灯片索引为 Markdown 文件
  const handleExportSlideOutline = () => {
    let md = `# ${videoTitle} - 课件大纲与幻灯片索引\n\n`
    md += `生成时间: ${new Date().toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })}\n`
    md += `总页数: ${slides.length} 页\n\n---\n\n`

    slides.forEach(s => {
      md += `### 第 ${s.pageNumber} 页: ${s.title}\n`
      md += `- 对应时间: [${formatDuration(s.timestampSec)}]\n`
      if (s.ocrKeywords.length > 0) {
        md += `- 核心关键词: ${s.ocrKeywords.join(', ')}\n`
      }
      md += `\n`
    })

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${videoTitle}_课件大纲.md`
    a.click()
    URL.revokeObjectURL(url)
  }

  if (slides.length === 0) {
    return (
      <div className="space-y-3 text-xs">
        <div className="flex items-center gap-1.5 font-medium text-foreground border-b border-border/40 pb-2">
          <Presentation className="w-4 h-4 text-primary" />
          <span>智能课件切片与演示画廊</span>
        </div>
        <p className="text-muted-foreground leading-relaxed">
          该视频暂无章节数据，无法生成课件切片。章节来自视频自身的章节信息或字幕分析，有章节后这里会按章节列出可跳转的课件页。
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between border-b border-border/40 pb-2">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <Presentation className="w-4 h-4 text-primary" />
          <span>智能课件切片与演示画廊 ({slides.length} 页)</span>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs px-2 gap-1"
          onClick={handleExportSlideOutline}
          title="导出 Markdown 课件幻灯片大纲"
        >
          <Download className="w-3 h-3" />
          导出讲义
        </Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[calc(100vh-16rem)] overflow-y-auto pr-1">
        {slides.map((s, idx) => {
          const isActive = idx === activeSlideIndex
          return (
            <div
              key={s.id}
              role="button"
              tabIndex={0}
              aria-current={isActive ? 'true' : undefined}
              aria-label={`跳到第 ${s.pageNumber} 页（${s.title || '幻灯片'}）`}
              onClick={() => onSeek(s.timestampSec)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onSeek(s.timestampSec)
                }
              }}
              className={`p-2.5 rounded-lg border transition-all cursor-pointer space-y-2 ${
                isActive
                  ? 'border-primary bg-primary/5 shadow-xs'
                  : 'border-border/50 bg-card hover:border-primary/40 hover:bg-accent/30'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="px-1.5 py-0.5 rounded bg-muted text-[10px] font-bold text-primary font-mono">
                  P.{s.pageNumber}
                </span>
                <span className="flex items-center gap-1 text-[11px] font-mono text-muted-foreground">
                  <Clock className="w-3 h-3" />
                  {formatDuration(s.timestampSec)}
                </span>
              </div>

              <p className="font-semibold text-foreground line-clamp-1 group-hover:text-primary transition-colors">
                {s.title}
              </p>

              {s.ocrKeywords.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-1">
                  {s.ocrKeywords.map((kw, i) => (
                    <span
                      key={i}
                      className="px-1 py-0.2 rounded bg-muted/60 text-[10px] text-muted-foreground"
                    >
                      #{kw}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

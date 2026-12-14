'use client'

import React, { useMemo } from 'react'
import type { VideoTranscriptItem } from '@/types/navigation'
import {
  buildAlignedBilingualCues,
  findActiveBilingualCue,
  findActiveKaraokeToken,
  lookupTechnicalTerm,
} from '@/lib/video-bilingual-transcriber'
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york/ui/popover'
import { BookOpen, BookmarkPlus } from 'lucide-react'
import { cn } from '@/lib/utils'

interface VideoKaraokeSubtitlesProps {
  transcript: VideoTranscriptItem[]
  currentSec: number
  mode?: 'bilingual' | 'source-only' | 'target-only'
  /** 一键将当前字幕摘录到时间戳笔记 */
  onQuoteToNote?: (text: string, sec: number) => void
  className?: string
}

/**
 * 视频伴学字幕卡片：浅色/暗色协调排版，支持术语释义与一键摘录到笔记。
 * @param transcript 字幕
 * @param currentSec 当前秒数
 * @param mode 字幕模式（默认 bilingual）
 * @param onQuoteToNote 一键摘录回调
 * @param className 追加类名
 * @returns 字幕卡片
 */
export function VideoKaraokeSubtitles({
  transcript,
  currentSec,
  mode = 'bilingual',
  onQuoteToNote,
  className,
}: VideoKaraokeSubtitlesProps) {

  const cues = useMemo(() => {
    return buildAlignedBilingualCues(transcript)
  }, [transcript])

  const activeCue = useMemo(() => {
    return findActiveBilingualCue(cues, currentSec)
  }, [cues, currentSec])

  const activeToken = useMemo(() => {
    if (!activeCue) return null
    return findActiveKaraokeToken(activeCue, currentSec)
  }, [activeCue, currentSec])

  if (!activeCue) {
    return null
  }

  return (
    <div
      data-testid="video-subtitle-card"
      className={cn(
        "px-4 py-2.5 rounded-xl bg-muted/55 dark:bg-muted/40 border border-border/60 shadow-2xs flex items-center justify-between gap-3 pointer-events-auto",
        className
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        {/* 原文字幕与术语释义 */}
        {(mode === 'bilingual' || mode === 'source-only') && (
          <div className="flex flex-wrap items-center gap-1 text-xs md:text-sm font-medium leading-relaxed text-foreground">
            {activeCue.tokens.map((tok, idx) => {
              const isHighlight = activeToken?.index === idx
              const termDef = tok.isTerm ? lookupTechnicalTerm(tok.word) : null

              if (termDef) {
                return (
                  <Popover key={`tok-${idx}`}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className={cn(
                          "transition-colors duration-150 px-1 py-0.5 rounded underline decoration-primary/50 decoration-dashed underline-offset-4 cursor-pointer hover:bg-primary/10",
                          isHighlight
                            ? "text-primary font-semibold bg-primary/10"
                            : "text-foreground"
                        )}
                      >
                        {tok.word}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      side="top"
                      className="w-72 p-3 bg-popover border border-border text-xs text-popover-foreground shadow-lg space-y-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-primary flex items-center gap-1">
                          <BookOpen className="w-3.5 h-3.5" />
                          {termDef.term}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-muted text-muted-foreground font-mono">
                          {termDef.category}
                        </span>
                      </div>
                      <p className="text-[11px] text-foreground font-medium">
                        {termDef.chineseName}
                      </p>
                      <p className="text-[10px] text-muted-foreground leading-snug">
                        {termDef.summary}
                      </p>
                      <div className="pt-1 border-t border-border/60 text-[10px] text-amber-700 dark:text-amber-400 leading-tight">
                        💡 生产准则: {termDef.bestPractice}
                      </div>
                    </PopoverContent>
                  </Popover>
                )
              }

              return (
                <span
                  key={`tok-${idx}`}
                  className={cn(
                    "transition-colors duration-150 px-0.5 rounded",
                    isHighlight
                      ? "text-primary font-semibold bg-primary/10"
                      : "text-foreground/85"
                  )}
                >
                  {tok.word}
                </span>
              )
            })}
          </div>
        )}

        {/* Target (Chinese) Translation Line：仅在有真实译文时渲染，
            无译文不显示译文行（U-3 G2，旧实现以「译: 原文」冒充译文） */}
        {(mode === 'bilingual' || mode === 'target-only') && activeCue.targetText.trim() !== '' && (
          <p className="text-[11px] md:text-xs text-muted-foreground tracking-wide font-normal">
            {activeCue.targetText}
          </p>
        )}
      </div>

      {onQuoteToNote && (
        <button
          type="button"
          onClick={() => onQuoteToNote(activeCue.sourceText, currentSec)}
          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-muted-foreground hover:text-primary hover:bg-background border border-transparent hover:border-border/70 transition-colors cursor-pointer"
          title="将当前字幕摘录到时间戳笔记"
          data-testid="subtitle-quote-note-btn"
        >
          <BookmarkPlus className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">摘录笔记</span>
        </button>
      )}
    </div>
  )
}

/**
 * 视频时长格式化与播放平台归类等纯工具。
 *
 * 单独成模块的原因：消费方（video-card / video-player-page / 后台条目页）都是客户端组件，
 * 而 video-harvester.ts 会 import @/lib/github → @/lib/auth（next-auth 服务端运行时）。
 * 把纯函数留在采集器里会把整条服务端依赖图拖进首屏 chunk。
 */

import type { NavigationSubItem } from '@/types/navigation'

/**
 * 清理并格式化时长（秒转 MM:SS 或 HH:MM:SS）
 */
export function formatDuration(durationSec?: number): string {
  // D-09：浮点秒（播放头/chapterSeek）必须先取整，否则渲染 1:30.5；
  // 非有限值（NaN/Infinity）一律回空，避免 Infinity:NaN:NaN。
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return ''
  const totalSec = Math.floor(durationSec)
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`
  }
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}

/** 播放历史只为 bilibili/youtube/other 建模，其余平台（含 custom）统一落到 'other'。
 * 自 video-player-page.tsx 抽出（文件行数棘轮），行为逐字不变。 */
export function resolvePlaybackPlatform(video: NavigationSubItem): 'bilibili' | 'youtube' | 'other' {
  const type = video.videoConfig?.type
  return type === 'bilibili' || type === 'youtube' ? type : 'other'
}

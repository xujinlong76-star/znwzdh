/**
 * 视频时长的纯格式化工具。
 *
 * 单独成模块的原因：消费方（video-card / video-player-page / 后台条目页）都是客户端组件，
 * 而 video-harvester.ts 会 import @/lib/github → @/lib/auth（next-auth 服务端运行时）。
 * 把纯函数留在采集器里会把整条服务端依赖图拖进首屏 chunk。
 */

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

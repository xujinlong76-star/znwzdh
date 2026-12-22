// 自 video-player-page.tsx 抽出（file-line-ratchet 巨型文件止增殖）：纯常量/类型/纯函数，行为不变。
import type { NavigationSubItem } from '@/types/navigation'

/**
 * 断点续播写路径的当前视频快照（Batch 3 第 9 项 A 组）。
 * hasPlayhead 只有收到过真实播放头时才为 true（Bilibili 直连 / mp4 原生
 * <video>）；YouTube 与通用 iframe 取不到播放头，恒为 false，flush 直接
 * 跳过——只记「打开过 + 打开时间」（open 写入负责），不断点秒数。
 */
export interface PlaybackSnapshot {
    video: NavigationSubItem
    sec: number
    durationSec: number
    platform: 'bilibili' | 'youtube' | 'other'
    hasPlayhead: boolean
}

/** 播放历史只为 bilibili/youtube/other 建模，其余平台（含 custom）统一落到 'other'。 */
export function resolvePlaybackPlatform(video: NavigationSubItem): 'bilibili' | 'youtube' | 'other' {
    const type = video.videoConfig?.type
    return type === 'bilibili' || type === 'youtube' ? type : 'other'
}

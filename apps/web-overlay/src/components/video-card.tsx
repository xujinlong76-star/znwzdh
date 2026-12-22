'use client'

import React, { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { isAllowedHost, safeWindowOpen } from '@/lib/safe-url'
import { PlayCircle, Clock, Check, BookmarkPlus, Play, Eye, User } from 'lucide-react'
import type { NavigationSubItem } from '@/types/navigation'
import type { SiteConfig } from '@/types/site'
import { formatDuration } from '@/lib/video-format'
import { isInWatchLater, toggleWatchLater, PLAYLIST_UPDATE_EVENT } from '@/lib/user-playlists'
import { saveOfflineVideo, isOfflineVideo } from '@/lib/offline-video-cache'
import { getPlaybackRecord } from '@/lib/video-playback-storage'
import { VIDEO_PLATFORM_REGISTRY, lookupVideoPlatform } from '@/lib/video-platform-registry'
import Image from 'next/image'

interface VideoCardProps {
    item: NavigationSubItem
    siteConfig?: SiteConfig
    /** 首屏第一张封面：预加载以压低 LCP，其余卡片保持懒加载 */
    priority?: boolean
}

/**
 * 视频卡片：封面、标题、播放进度、稍后看与离线保存。
 * @param item 视频条目
 * @param priority 是否优先加载封面
 * @returns 一张视频卡片
 */
export const VideoCard = React.memo(function VideoCard({ item, priority = false }: VideoCardProps) {
    const router = useRouter()
    const [imageLoaded, setImageLoaded] = useState(false)
    const [imageError, setImageError] = useState(false)
    const [isUsingProxy, setIsUsingProxy] = useState(false)
    const [inWatchLater, setInWatchLater] = useState(false)
    const [isSavedOffline, setIsSavedOffline] = useState(false)
    const [playbackProgress, setPlaybackProgress] = useState(0)
    const { videoConfig } = item

    useEffect(() => {
        setInWatchLater(isInWatchLater(item.id))
        // 离线状态只影响角标显示，探测失败时保持「未离线」即可，不影响播放
        isOfflineVideo(item.id).then(setIsSavedOffline).catch(() => { /* 见上：纯装饰性状态 */ })

        const record = getPlaybackRecord(item.id)
        if (record && record.progressPercent > 0) {
            setPlaybackProgress(record.progressPercent)
        }

        // 同步稍后看与播放进度：监听播放列表更新事件
        const handleSync = () => {
            setInWatchLater(isInWatchLater(item.id))
            const rec = getPlaybackRecord(item.id)
            if (rec && rec.progressPercent > 0) {
                setPlaybackProgress(rec.progressPercent)
            }
        }
        if (typeof window !== 'undefined') {
            window.addEventListener(PLAYLIST_UPDATE_EVENT, handleSync)
            return () => window.removeEventListener(PLAYLIST_UPDATE_EVENT, handleSync)
        }
    }, [item.id])

    // 切换稍后看：阻止卡片跳转
    const handleToggleWatchLater = (e: React.MouseEvent) => {
        e.stopPropagation()
        e.preventDefault()
        const added = toggleWatchLater(item)
        setInWatchLater(added)
    }

    // 保存离线视频：阻止卡片跳转，保存后记已离线
    const handleSaveOffline = async (e: React.MouseEvent) => {
        e.stopPropagation()
        e.preventDefault()
        await saveOfflineVideo(item)
        setIsSavedOffline(true)
    }

    const isExternalIcon = item.icon?.startsWith('http') || item.icon?.startsWith('//')
    const isLocalIcon = item.icon && !isExternalIcon

    const coverPath = isLocalIcon && item.icon
        ? item.icon.startsWith('/')
            ? item.icon
            : `/${item.icon}`
        : item.icon || ''

    // 处理可能以 // 或 http:// 开头的 URL，统一升级为 https:// 防止 Mixed Content 警告
    const rawCoverPath = coverPath.startsWith('//')
        ? `https:${coverPath}`
        : coverPath.startsWith('http://')
            ? `https://${coverPath.slice('http://'.length)}`
            : coverPath

    // 默认尝试直链；触发防盗链拦截或 CDN 错误时，降级到服务端预签的代理地址
    // （签名不能在这里现算：node:crypto 会把 buffer/crypto 垫片打进客户端包）
    // 特别说明：对于 Bilibili（hdslb.com / biliimg.com）等存在已知严格防盗链及网络重置（net::ERR_CONNECTION_CLOSED）的域，
    // 若服务端已下发预签代理 URL，直接优先走代理，避免首屏控制台大量 ERR 噪音与闪烁重试
    const isStrictAntiLeech = isAllowedHost(rawCoverPath.startsWith('//') ? `https:${rawCoverPath}` : rawCoverPath, ['hdslb.com', 'biliimg.com'])
    const normalizedCoverPath = (isUsingProxy || isStrictAntiLeech) && item.mediaProxyIconUrl
        ? item.mediaProxyIconUrl
        : rawCoverPath

    // 封面加载失败：先切代理图，再失败显示错误态
    const handleCoverError = () => {
        if (!isUsingProxy && item.mediaProxyIconUrl && !isStrictAntiLeech) {
            setIsUsingProxy(true)
            setImageLoaded(false)
        } else {
            setImageError(true)
        }
    }

    // 卡片本身就是按钮（见下方根元素）：键盘 Enter / 空格会走同一条路径，
    // 不再依赖鼠标点击 —— 视频卡片此前是一个纯 <div onClick>，没有任何可聚焦元素，
    // 键盘与读屏用户根本没法打开视频。
    const handleCardClick = (e: React.MouseEvent<HTMLButtonElement>) => {
        e.currentTarget.blur()
        // 点卡片直接进路由版播放器（/videos/player?id=…）：弹窗版已删除，
        // 路由页会按 ?id= 选片，分享海报链路与之共用同一入口。
        if (videoConfig) {
            router.push(`/videos/player?id=${encodeURIComponent(item.id)}`)
        } else if (item.href) {
            safeWindowOpen(item.href)
        }
    }

    // 获取平台标识：没有 videoConfig.type 就不标平台——
    // 此前默认 'bilibili'，无配置的卡片也被标成 B 站（L7）。
    const getPlatformBadge = () => {
        const platform = videoConfig?.type
        const platformMeta = platform
            ? lookupVideoPlatform(platform)
            : null
        if (!platformMeta && videoConfig?.sourceType !== 'auto_trend') return null

        return (
            <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 z-10">
                {platformMeta && (
                    <span
                        className="px-2 py-0.5 text-[11px] font-semibold text-white rounded-md shadow-xs backdrop-blur-md tracking-tight"
                        style={{ backgroundColor: platformMeta.badgeColor }}
                    >
                        {platformMeta.shortName}
                    </span>
                )}
                {videoConfig?.sourceType === 'auto_trend' && (
                    <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-amber-500/95 text-amber-950 dark:text-amber-100 rounded-md shadow-xs backdrop-blur-md">
                        🔥 热门
                    </span>
                )}
            </div>
        )
    }

    return (
        <>
            <div
                className="group relative cursor-pointer text-left w-full overflow-hidden rounded-xl bg-card border border-border/50 
                           transition-all duration-300 ease-out depth-card hover:shadow-xl hover:shadow-primary/5 
                           hover:border-primary/20 hover:-translate-y-1"
            >
                {/* 主点击区必须是真 <button>：键盘可达、读屏识别为按钮。
                    右上角「稍后再看 / 离线缓存」是独立按钮，必须放在它**之外** ——
                    嵌套 <button> 是非法 HTML，浏览器会重排 DOM 并触发 hydration 告警，
                    此前正是因此退回了 <div role="button">。 */}
                <button
                    type="button"
                    onClick={handleCardClick}
                    className="block w-full text-left"
                >
                {/* 封面图区域 */}
                <div className="relative aspect-video overflow-hidden bg-muted">
                    {/* 封面图 */}
                    {normalizedCoverPath && !imageError ? (
                        <>
                            {/* 骨架屏加载效果 */}
                            {!imageLoaded && (
                                <div className="absolute inset-0 bg-gradient-to-r from-muted via-muted-foreground/10 to-muted animate-pulse" />
                            )}
                            <Image
                                src={normalizedCoverPath}
                                alt=""
                                fill
                                priority={priority}
                                loading={priority ? "eager" : "lazy"}
                                sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
                                referrerPolicy="no-referrer"
                                className={`object-cover transition-all duration-500 
                                           group-hover:scale-105 ${imageLoaded ? 'opacity-100' : 'opacity-0'}`}
                                onLoad={() => setImageLoaded(true)}
                                onError={handleCoverError}
                            />
                        </>
                    ) : (
                        /* 默认占位符 */
                        <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-muted to-muted-foreground/20">
                            <PlayCircle className="w-16 h-16 text-muted-foreground" />
                        </div>
                    )}

                    {/* 播放按钮遮罩 */}
                    <div className="absolute inset-0 bg-black/20 group-hover:bg-black/35 backdrop-blur-[1px] transition-all duration-300 
                                    flex items-center justify-center pointer-events-none">
                        <div className="w-12 h-12 rounded-full bg-white/95 dark:bg-white/90 text-primary 
                                        flex items-center justify-center opacity-0 group-hover:opacity-100 
                                        transform scale-75 group-hover:scale-100 transition-all duration-300
                                        shadow-xl">
                            <Play className="w-5 h-5 ml-0.5 fill-current" />
                        </div>
                    </div>

                    {/* 平台标识 */}
                    {getPlatformBadge()}

                    {/* 时长与续播进度角标 */}
                    <div className="absolute bottom-2.5 right-2.5 flex items-center gap-1.5 z-10">
                        {playbackProgress >= 3 && (
                            <span className="px-1.5 py-0.5 text-[10px] font-mono font-medium bg-primary text-primary-foreground rounded-md shadow-xs backdrop-blur-md">
                                已看 {playbackProgress}%
                            </span>
                        )}
                        {videoConfig?.durationSec ? (
                            <span className="px-2 py-0.5 text-[11px] font-mono font-medium bg-black/80 text-white/95 rounded-md backdrop-blur-md shadow-xs">
                                {formatDuration(videoConfig.durationSec)}
                            </span>
                        ) : null}
                    </div>

                    {/* 续播进度横条 */}
                    {playbackProgress > 0 && (
                        <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/40 z-10 overflow-hidden">
                            <div
                                className="h-full bg-primary transition-all duration-300"
                                style={{ width: `${playbackProgress}%` }}
                            />
                        </div>
                    )}

                    {/* 渐变遮罩 - 底部 */}
                    <div className="absolute bottom-0 left-0 right-0 h-16 bg-gradient-to-t from-black/60 to-transparent" />
                </div>

                {/* 标题区域 */}
                <div className="p-3.5 space-y-1.5">
                    {/* button 只允许 phrasing content：标题用 span，
                        卡片名由可见文本提供，封面 alt 留空避免重复朗读 */}
                    <span className="block font-semibold text-sm leading-snug line-clamp-2 text-foreground 
                                   group-hover:text-primary transition-colors duration-200 min-h-[2.5rem]">
                        {item.title}
                    </span>

                    {videoConfig?.author && (
                        <div className="text-[11px] text-muted-foreground flex items-center justify-between pt-0.5">
                            <span className="truncate flex items-center gap-1.5 font-medium text-foreground/80 max-w-[65%]">
                                <User className="w-3 h-3 text-muted-foreground shrink-0" />
                                <span className="truncate">{videoConfig.author}</span>
                            </span>
                            {videoConfig.stats?.views ? (
                                <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums flex items-center gap-1">
                                    <Eye className="w-3 h-3 opacity-70" />
                                    {videoConfig.stats.views > 10000
                                        ? `${(videoConfig.stats.views / 10000).toFixed(1)}万次`
                                        : `${videoConfig.stats.views}次`}
                                </span>
                            ) : null}
                        </div>
                    )}

                    {item.description && (
                        <p className="text-xs text-muted-foreground line-clamp-1 leading-relaxed">
                            {item.description}
                        </p>
                    )}

                    {((videoConfig?.tags && videoConfig.tags.length > 0) || (item.tags && item.tags.length > 0) || videoConfig?.subCategoryTitle) && (
                        <div className="flex items-center gap-1 overflow-hidden pt-0.5 flex-wrap">
                            {videoConfig?.subCategoryTitle && (
                                <span className="text-[10px] px-1.5 py-0.2 rounded bg-primary/10 text-primary font-medium truncate max-w-[130px]" title={videoConfig.subCategoryTitle}>
                                    {videoConfig.subCategoryTitle}
                                </span>
                            )}
                            {(videoConfig?.tags || item.tags || []).slice(0, 2).map((t, idx) => (
                                <span key={idx} className="text-[10px] px-1.5 py-0.2 rounded bg-muted/60 text-muted-foreground font-mono">
                                    {t}
                                </span>
                            ))}
                            {videoConfig?.difficulty === 'advanced' && (
                                <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400 font-medium">
                                    进阶
                                </span>
                            )}
                            {videoConfig?.difficulty === 'beginner' && (
                                <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-medium">
                                    入门
                                </span>
                            )}
                        </div>
                    )}
                </div>
                </button>

                {/* 右上角快捷操作：稍后再看 / 离线清单（M3：只保存条目信息，不下载字节） */}
                <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5 z-20">
                    <button
                        type="button"
                        onClick={handleToggleWatchLater}
                        aria-label={`${inWatchLater ? '移出稍后再看' : '稍后再看'}：${item.title}`}
                        aria-pressed={inWatchLater}
                        title={inWatchLater ? '已加入稍后再看' : '稍后再看'}
                        className={`min-h-11 min-w-11 flex items-center justify-center rounded-lg backdrop-blur-md transition-all duration-200 ${
                            inWatchLater
                                ? 'bg-primary text-primary-foreground shadow-md'
                                : 'bg-black/60 text-white/80 hover:bg-black/85 hover:text-white'
                        }`}
                    >
                        {inWatchLater ? <Check className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                    </button>
                    <button
                        type="button"
                        onClick={handleSaveOffline}
                        aria-label={`${isSavedOffline ? '已在离线清单' : '保存到离线清单'}：${item.title}`}
                        aria-pressed={isSavedOffline}
                        title={isSavedOffline ? '已在离线清单' : '保存到离线清单'}
                        className={`min-h-11 min-w-11 flex items-center justify-center rounded-lg backdrop-blur-md transition-all duration-200 ${
                            isSavedOffline
                                ? 'bg-emerald-600 text-white shadow-md'
                                : 'bg-black/60 text-white/80 hover:bg-black/85 hover:text-white'
                        }`}
                    >
                        <BookmarkPlus className="w-3.5 h-3.5" />
                    </button>
                </div>
            </div>
        </>
    )
})

'use client'

import { useState, useMemo, useEffect, useRef, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import type { NavigationData, NavigationItem, NavigationSubItem } from '@/types/navigation'
import type { SiteConfig } from '@/types/site'
import { VideoCard } from '@/components/video-card'
import { isAllowedHost } from '@/lib/safe-url'
import dynamic from 'next/dynamic'

const VideoAutoHarvestDialog = dynamic(
  () => import('@/components/video-auto-harvest-dialog').then(m => m.VideoAutoHarvestDialog),
  { ssr: false }
)
import { Sidebar } from '@/components/sidebar'
import { SearchBar } from '@/components/search-bar'
import { ModeToggle } from '@/components/mode-toggle'
import { DensityToggle } from '@/components/density-toggle'
// 页脚在折叠线以下：动态导入，给 /videos 首屏包让出最后一点预算（约 2KB 缺口）。
const Footer = dynamic(
  () => import('@/components/footer').then(m => m.Footer),
  { ssr: false }
)
import { MonitorPlay, Menu, Home, Sparkles, Clock, Layers, ChevronRight, ChevronDown, ChevronUp, Search, X, Video, ArrowUpDown, Captions } from 'lucide-react'
import { NavIcon } from '@/components/nav-icon'
import { Button } from "@/registry/new-york/ui/button"
import Link from 'next/link'
import { cn } from '@/lib/utils'
import { useOverlayBehavior } from '@/components/ui/overlay'
import { buildVideoSearchIndex, searchVideoIndex } from '@/lib/video-search-index'
import {
  CAPTION_STORE_EVENT,
  collectBuiltinCaptionEntries,
  formatCaptionTimestamp,
  highlightCaptionSegments,
  loadCaptionEntries,
  mergeCaptionEntries,
  searchCaptionEntries,
} from '@/lib/video-caption-store'
import { getPersonalizedRecommendations } from '@/lib/video-recommendation'
import { countCategoryVisibleVideos, countSubCategoryVisibleVideos, countVisibleVideos } from '@/lib/video-count'
import { getWatchLaterList, PLAYLIST_UPDATE_EVENT } from '@/lib/user-playlists'
import { hasAdminAccess } from '@/lib/client-auto-auth'
import { useActionAbortSignal } from '@/lib/use-abort-signal'
import { PLATFORM_FILTER_OPTIONS, SORT_OPTIONS } from './video-content-meta'

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

interface VideoContentProps {
    navigationData: NavigationData
    siteData: SiteConfig
}


/**
 * 视频内容页：视频列表、分类筛选、搜索、排序与播放器。
 * @param navigationData 初始导航数据
 * @param siteData 站点数据
 * @returns 视频内容页
 */
export function VideoContent({ navigationData: initialData, siteData }: VideoContentProps) {
    const router = useRouter()
    const [navigationData, setNavigationData] = useState<NavigationData>(initialData)
    const [isSidebarOpen, setIsSidebarOpen] = useState(false)
    // 抽屉的公共行为：Esc 关、点遮罩关、锁背景滚动、焦点圈养与还原、role=dialog
    const { containerProps, scrimProps } = useOverlayBehavior({
      open: isSidebarOpen,
      onClose: () => setIsSidebarOpen(false),
      // 抽屉常驻 DOM，读屏需要一个稳定名称来说明「这是频道导航」
      ariaLabel: '频道导航抽屉',
    })
    /** 字幕库变化（导入/删除）时刷新字幕搜索结果。 */
    const [captionStoreVersion, setCaptionStoreVersion] = useState(0)
    useEffect(() => {
        if (typeof window === 'undefined') return
        // 字幕库变化：刷新字幕搜索结果
        const handleCaptionStoreChange = () => setCaptionStoreVersion(v => v + 1)
        window.addEventListener(CAPTION_STORE_EVENT, handleCaptionStoreChange)
        return () => window.removeEventListener(CAPTION_STORE_EVENT, handleCaptionStoreChange)
    }, [])
    const [showHarvestDialog, setShowHarvestDialog] = useState(false)
    // F-09：采集按钮只向管理员展示，默认 false（fail-closed）；挂载后探一次
    // GET /api/videos/harvest（含白名单管理员）。不走服务端 prop：ISR 页调 auth() 会变动态。
    const [isAdmin, setIsAdmin] = useState(false)
    useEffect(() => {
        const ctrl = new AbortController()
        hasAdminAccess(ctrl.signal).then((ok) => {
            if (!ctrl.signal.aborted) setIsAdmin(ok)
        })
        return () => ctrl.abort()
    }, [])

    const [searchQuery, setSearchQuery] = useState('')

    // 全量视频库缓存池（Ref 存储避免触发 2.7 秒全局组件树重渲染与丢帧）
    // 不再首屏预取：浏览走 view=card 按 categoryId 按需取；搜索首次有词才按分类分页拉全量池。
    const fullCatalogRef = useRef<NavigationData | null>(null)
    const fullCatalogLoadedRef = useRef(false)
    /** 同一 categoryId 只付一次请求：展开多个子分类命中同一份分类卡片缓存 */
    const categoryCacheRef = useRef(new Map<string, NavigationItem>())
    /** 同 categoryId 的在途请求去重：连点 3 个子分类只发 1 次 view=card */
    const categoryLoadPromiseRef = useRef(new Map<string, Promise<void>>())
    const fullLoadPromiseRef = useRef<Promise<NavigationData | null> | null>(null)
    // 卸载时掐断目录在途请求并清 promise 缓存，重挂载时可重新拉取
    const catalogSignal = useActionAbortSignal(() => { fullLoadPromiseRef.current = null; categoryLoadPromiseRef.current.clear() })
    /** 数据落 Ref 后靠这个版本号触发一次轻量重渲染（不整包塞 state） */
    const [catalogVersion, setCatalogVersion] = useState(0)
    /** 分类卡片加载态：loading 出骨架、error 出重试，失败绝不清空已渲染内容 */
    const [categoryLoadState, setCategoryLoadState] = useState<Record<string, 'loading' | 'error' | undefined>>({})

    // 搜索全量池：首次有词才按分类分页并行拉 view=card，不再整包 compact=1
    //（线上整包 33s/9.7MB）；任一分类失败整池作废，下次有词重试。
    const loadFullCatalog = useCallback(async (force = false): Promise<NavigationData | null> => {
        if (!force && fullCatalogLoadedRef.current && fullCatalogRef.current) return fullCatalogRef.current
        if (fullLoadPromiseRef.current) return fullLoadPromiseRef.current
        const signal = catalogSignal()
        const task = (async (): Promise<NavigationData | null> => {
            try {
                const cats = await Promise.all(
                    initialData.navigationItems.map(async (cat) => {
                        const cached = !force ? categoryCacheRef.current.get(cat.id) : undefined
                        if (cached) return cached
                        const res = await fetch(`/api/videos?view=card&categoryId=${encodeURIComponent(cat.id)}`, { signal })
                        if (!res.ok) throw new Error(`HTTP ${res.status}`)
                        const data = (await res.json()) as NavigationData
                        const full = data?.navigationItems?.[0]
                        if (!full) throw new Error('empty category')
                        categoryCacheRef.current.set(cat.id, full)
                        return full
                    }),
                )
                if (signal.aborted || cats.length === 0) return null
                const data: NavigationData = { navigationItems: cats }
                fullCatalogRef.current = data
                fullCatalogLoadedRef.current = true
                return data
            } catch {
                // 拉取失败返回 null 继续用首屏数据；不缓存失败，下次有词重试。
                return null
            } finally {
                fullLoadPromiseRef.current = null
            }
        })()
        fullLoadPromiseRef.current = task
        return task
    }, [catalogSignal, initialData.navigationItems])

    // 采集完成：按分类分页重拉全量池（不再整包 compact=1，见 loadFullCatalog）
    const handleHarvestCompleted = async () => {
        try {
            const data = await loadFullCatalog(true)
            if (data) setNavigationData(data)
        } catch (err) {
            console.error('Failed to reload videos after harvest:', err)
        }
    }
    // 浏览用的分类卡片：一次请求拿整类，按 categoryId 缓存，合并进浏览池供展开处读取。
    const loadCategory = useCallback(async (categoryId: string) => {
        // 全量池已到位（搜索触发过按分类拉取）时，分类条目已在 Ref 里，不必再拉 view=card。
        if (fullCatalogLoadedRef.current && fullCatalogRef.current) return
        if (categoryCacheRef.current.has(categoryId)) return
        const inflight = categoryLoadPromiseRef.current.get(categoryId); if (inflight) return inflight
        const signal = catalogSignal()
        setCategoryLoadState(prev => prev[categoryId] === 'loading' ? prev : { ...prev, [categoryId]: 'loading' })
        // 按分类拉取视频列表：同分类在途请求复用
        const task = (async () => {
            try {
                const res = await fetch(`/api/videos?view=card&categoryId=${encodeURIComponent(categoryId)}`, { signal })
                if (!res.ok) throw new Error(`HTTP ${res.status}`)
                const data = (await res.json()) as NavigationData
                const cat = data?.navigationItems?.[0]
                if (!cat) throw new Error('empty category')
                categoryCacheRef.current.set(categoryId, cat)
                const pool = fullCatalogRef.current ?? { navigationItems: initialData.navigationItems }
                const next = pool.navigationItems.slice()
                const idx = next.findIndex(c => c.id === categoryId)
                if (idx >= 0) next[idx] = cat
                fullCatalogRef.current = { ...pool, navigationItems: next }
                if (signal.aborted) return
                setCategoryLoadState(prev => { const copy = { ...prev }; delete copy[categoryId]; return copy })
                setCatalogVersion(v => v + 1)
            } catch {
                if (!signal.aborted) setCategoryLoadState(prev => ({ ...prev, [categoryId]: 'error' })) // 卸载取消不写 error 态
            } finally {
                categoryLoadPromiseRef.current.delete(categoryId)
            }
        })()
        categoryLoadPromiseRef.current.set(categoryId, task)
        return task
    }, [initialData.navigationItems, catalogSignal])

    // 构建 CJK 倒排索引：只在真的搜索时才建（浏览不付遍历/bigram 成本）。
    // 依赖用 hasQuery 布尔，输入框反复增删不重复构建；全量池到达后替换检索池重算。
    const hasQuery = searchQuery.trim().length > 0
    useEffect(() => {
        if (!hasQuery) return
        const ctrl = new AbortController()
        void loadFullCatalog().then(data => { if (data && !ctrl.signal.aborted) setCatalogVersion(v => v + 1) })
        return () => { ctrl.abort() }
    }, [hasQuery, loadFullCatalog])
    // 有效目录：全量池到达后以全量为准；首屏只是每子分类前 10 条切片，
    // 只用它建索引会让切片外约 84% 视频搜不到（fullscan-1211 H1）。
    const effectiveCatalog = useMemo<NavigationData>(() => {
        if (fullCatalogLoadedRef.current && fullCatalogRef.current) return fullCatalogRef.current
        return navigationData
    }, [navigationData, catalogVersion])
    const searchIndex = useMemo(
        () => (hasQuery ? buildVideoSearchIndex(effectiveCatalog) : null),
        [hasQuery, effectiveCatalog]
    )

    // 基于 BM25 与时效质量加权的智能检索（支持 CJK Bigram、同义词扩展与热度排序）
    const searchResults = useMemo(() => {
        const query = searchQuery.trim()
        if (!query || !searchIndex) return []

        const rankedResults = searchVideoIndex(searchIndex, query, fullCatalogRef.current?.navigationItems || navigationData.navigationItems)

        // 重新按分类聚合，并保持命中项的得分倒序排列
        const categoryMap = new Map<string, {
            category: NavigationItem
            items: NavigationSubItem[]
            subCategoryMap: Map<string, { title: string; items: NavigationSubItem[] }>
        }>()

        for (const res of rankedResults) {
            let catEntry = categoryMap.get(res.category.id)
            if (!catEntry) {
                catEntry = {
                    category: res.category,
                    items: [],
                    subCategoryMap: new Map()
                }
                categoryMap.set(res.category.id, catEntry)
            }

            if (res.subCategory) {
                let subEntry = catEntry.subCategoryMap.get(res.subCategory.id)
                if (!subEntry) {
                    subEntry = { title: res.subCategory.title, items: [] }
                    catEntry.subCategoryMap.set(res.subCategory.id, subEntry)
                }
                subEntry.items.push(res.item)
            } else {
                catEntry.items.push(res.item)
            }
        }

        return Array.from(categoryMap.values()).map(cat => ({
            category: cat.category,
            items: cat.items,
            subCategories: Array.from(cat.subCategoryMap.values())
        }))
    }, [navigationData, searchQuery, searchIndex, catalogVersion])

    const totalSearchResultsCount = useMemo(() => {
        if (!hasQuery) return 0
        return searchResults.reduce((acc, cat) => {
            const direct = cat.items.length
            const subs = cat.subCategories.reduce((sAcc, sub) => sAcc + sub.items.length, 0)
            return acc + direct + subs
        }, 0)
    }, [hasQuery, searchResults])

    // 字幕命中：只搜「有字幕」的视频（自带字幕 + 用户已导入字幕），无字幕的
    // 视频永远不会出现在这里。命中按视频分组，点行打开播放器并跳到该时间点。
    const videoById = useMemo(() => {
        const map = new Map<string, NavigationSubItem>()
        for (const category of effectiveCatalog.navigationItems || []) {
            for (const item of category.items || []) map.set(item.id, item)
            for (const sub of category.subCategories || []) {
                for (const item of sub.items || []) map.set(item.id, item)
            }
        }
        return map
    }, [effectiveCatalog])

    const captionSearchGroups = useMemo(() => {
        const query = searchQuery.trim()
        if (!query) return []
        const entries = mergeCaptionEntries(
            collectBuiltinCaptionEntries(effectiveCatalog.navigationItems || []),
            loadCaptionEntries(),
        )
        return searchCaptionEntries(entries, query)
    }, [effectiveCatalog, searchQuery, captionStoreVersion])

    // 点字幕命中行：跳到路由版播放器，从命中秒数起播
    const handlePlayCaptionHit = (videoId: string, startSec: number) => {
        // 字幕命中行直达路由版播放器：?id= 选片、?t= 从命中秒数起播（弹窗版已删除）。
        if (!videoById.get(videoId)) return
        router.push(`/videos/player?id=${encodeURIComponent(videoId)}&t=${Math.max(0, Math.floor(startSec))}`)
    }

    // 视频搜索：查询写进地址栏 q 参数
    const handleSearch = (query: string) => {
        setSearchQuery(query)
        const url = new URL(window.location.href)
        if (query.trim()) {
            url.searchParams.set('q', query.trim())
        } else {
            url.searchParams.delete('q')
        }
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    }

    // 公开页只渲染有内容的分类：空分类会留下光秃秃的标题，
    // 侧栏也会出现点进去什么都没有的入口。统计、侧栏与正文共用这份数据。
    const visibleNavigationData = useMemo<NavigationData>(() => ({
        navigationItems: navigationData.navigationItems.flatMap((category) => {
            const subCategories = (category.subCategories ?? []).filter(
                (sub) => (sub.items?.length ?? 0) > 0
            )
            const hasItems = (category.items?.length ?? 0) > 0
            if (subCategories.length === 0 && !hasItems) return []
            return [{ ...category, subCategories }]
        }),
    }), [navigationData])

    // 稍后再看与学习队列同步
    const [watchLaterList, setWatchLaterList] = useState<NavigationSubItem[]>([])
    useEffect(() => {
        setWatchLaterList(getWatchLaterList())
        // 稍后看列表变化：刷新列表
        const handleUpdate = () => {
            setWatchLaterList(getWatchLaterList())
        }
        if (typeof window !== 'undefined') {
            window.addEventListener(PLAYLIST_UPDATE_EVENT, handleUpdate)
            return () => window.removeEventListener(PLAYLIST_UPDATE_EVENT, handleUpdate)
        }
    }, [])

    // 全局视频池与个性化协同推荐（全量目录到达后池子随之扩到全量，
    // 否则推荐永远只在首屏切片里打转）
    const allVideoPool = useMemo(() => {
        const pool: NavigationSubItem[] = []
        const seen = new Set<string>()
        const push = (item: NavigationSubItem) => {
            if (seen.has(item.id)) return
            seen.add(item.id)
            pool.push(item)
        }
        for (const cat of effectiveCatalog.navigationItems) {
            if (cat.items) cat.items.forEach(push)
            if (cat.subCategories) {
                for (const sub of cat.subCategories) {
                    if (sub.items) sub.items.forEach(push)
                }
            }
        }
        return pool
    }, [effectiveCatalog])

    // 猜你想学与协同精选：客户端挂载后基于浏览器播放历史与播单动态计算，规避 SSR 与客户端 localStorage 差异导致的 Hydration Mismatch
    const [recommendedVideos, setRecommendedVideos] = useState<NavigationSubItem[]>([])
    useEffect(() => {
        // 刷新个性化推荐：按视频池取 5 条
        const updateRecommendations = () => {
            setRecommendedVideos(getPersonalizedRecommendations({ pool: allVideoPool, limit: 5 }))
        }
        updateRecommendations()
        if (typeof window !== 'undefined') {
            window.addEventListener(PLAYLIST_UPDATE_EVENT, updateRecommendations)
            return () => window.removeEventListener(PLAYLIST_UPDATE_EVENT, updateRecommendations)
        }
    }, [allVideoPool])

    /** 首屏前 4 张封面：预加载以压低 LCP，其余保持懒加载 */
    const eagerItemIds = useMemo(() => {
        const ids = new Set<string>()
        let count = 0
        for (const category of visibleNavigationData.navigationItems) {
            const allItems = [
                ...(category.items || []),
                ...(category.subCategories || []).flatMap(s => s.items || [])
            ]
            for (const item of allItems) {
                if (count < 4) {
                    ids.add(item.id)
                    count++
                } else {
                    break
                }
            }
            if (count >= 4) break
        }
        return ids
    }, [visibleNavigationData])

    /**
     * 视频页概览计数：可见口径唯一实现（lib/video-count，58q8 ③）。
     * totalCount 由服务端同源补齐（SSR 切片后条目不全，只能信它）；
     * 缺失时按同一函数现算，不再手写第二套过滤。
     */
    const videoStats = useMemo(() => {
        let categories = 0
        let subCategories = 0
        visibleNavigationData.navigationItems.forEach((category) => {
            if (category.enabled === false) return
            categories += 1
            subCategories += (category.subCategories || []).filter((sub) => sub.enabled !== false).length
        })
        const items = visibleNavigationData.navigationItems
        const videos = items.every((category) => category.totalCount !== undefined)
            ? items.reduce((n, category) => n + (category.totalCount ?? 0), 0)
            : countVisibleVideos(items)
        return { categories, subCategories, videos }
    }, [visibleNavigationData])

    /**
     * 分类筛选：`?c=<categoryId>` 是唯一真相，`/videos#<categoryId>` 这类锚点深链保留。
     *
     * 为什么不用 `useSearchParams`：/videos 是 ISR 静态页（revalidate=60），
     * 在静态渲染的组件树里读 searchParams，Next 会把最近的 Suspense 边界以内
     * 整段退化为客户端渲染（或把整页拖成动态渲染）——为了一个筛选芯片付出
     * 整页 LCP 与缓存策略的代价不值得。这里只在挂载后读一次 location，
     * 并监听 popstate 覆盖浏览器前进/后退。
     */
    const [activeCategory, setActiveCategory] = useState<string | null>(null)
    const [activeSubCategory, setActiveSubCategory] = useState<string | null>(null)
    const [durationFilter, setDurationFilter] = useState<'all' | 'short' | 'medium' | 'long'>('all')
    const [platformFilter, setPlatformFilter] = useState<'all' | 'bilibili' | 'youtube'>('all')
    const [sortOrder, setSortOrder] = useState<'default' | 'views' | 'latest' | 'duration_desc' | 'duration_asc'>('default')

    // 按时长筛选：短 <10 分钟、中 10–30 分钟、长 >30 分钟
    const matchesDuration = (sec?: number) => {
        if (durationFilter === 'all') return true
        if (!sec || sec <= 0) return durationFilter === 'short'
        if (durationFilter === 'short') return sec < 600
        if (durationFilter === 'medium') return sec >= 600 && sec <= 1800
        if (durationFilter === 'long') return sec > 1800
        return true
    }

    // 按平台筛选：B 站 / YouTube 按类型或链接域名判断
    const matchesPlatform = (item: NavigationSubItem) => {
        if (platformFilter === 'all') return true
        const p = item.videoConfig?.type?.toLowerCase() || ''
        const rawUrl = String((item as any).url || item.href || '').trim()
        // 裸域名/协议相对写法补齐 scheme 后按主机名判定，不做子串匹配
        // （evil.com/?bilibili.com 不算 B 站）
        const url = rawUrl.startsWith('//')
            ? `https:${rawUrl}`
            : /^[a-z][a-z0-9+.-]*:/i.test(rawUrl)
                ? rawUrl
                : `https://${rawUrl}`
        if (platformFilter === 'bilibili') {
            return p === 'bilibili' || isAllowedHost(url, ['bilibili.com', 'b23.tv'])
        }
        if (platformFilter === 'youtube') {
            return p === 'youtube' || isAllowedHost(url, ['youtube.com', 'youtu.be'])
        }
        return true
    }

    // 按排序方式排视频：默认 / 播放量 / 最新 / 时长
    const sortVideoItems = (items: NavigationSubItem[]) => {
        if (sortOrder === 'default') return items
        return [...items].sort((a, b) => {
            if (sortOrder === 'views') {
                const vA = a.videoConfig?.stats?.views ?? 0
                const vB = b.videoConfig?.stats?.views ?? 0
                return vB - vA
            }
            if (sortOrder === 'latest') {
                // 取视频发布时间戳：数字直接用，字符串解析，缺失用采集时间兜底
                const getTimestamp = (it: NavigationSubItem) => {
                    const pub = it.videoConfig?.publishedAt
                    if (typeof pub === 'number') return pub
                    if (typeof pub === 'string') {
                        const t = Date.parse(pub)
                        if (!Number.isNaN(t)) return t
                    }
                    return (it as any).harvestedAt || 0
                }
                return getTimestamp(b) - getTimestamp(a)
            }
            if (sortOrder === 'duration_desc') {
                const dA = a.videoConfig?.durationSec ?? 0
                const dB = b.videoConfig?.durationSec ?? 0
                return dB - dA
            }
            if (sortOrder === 'duration_asc') {
                const dA = a.videoConfig?.durationSec ?? 0
                const dB = b.videoConfig?.durationSec ?? 0
                return dA - dB
            }
            return 0
        })
    }

    // 选时长筛选：写进地址栏 dur 参数
    const selectDuration = (dur: 'all' | 'short' | 'medium' | 'long') => {
        setDurationFilter(dur)
        const url = new URL(window.location.href)
        if (dur !== 'all') {
            url.searchParams.set('dur', dur)
        } else {
            url.searchParams.delete('dur')
        }
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    }

    // 选平台筛选：写进地址栏 platform 参数
    const selectPlatform = (platform: 'all' | 'bilibili' | 'youtube') => {
        setPlatformFilter(platform)
        const url = new URL(window.location.href)
        if (platform !== 'all') {
            url.searchParams.set('platform', platform)
        } else {
            url.searchParams.delete('platform')
        }
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    }

    // 选排序方式：写进地址栏 sort 参数
    const selectSortOrder = (sort: 'default' | 'views' | 'latest' | 'duration_desc' | 'duration_asc') => {
        setSortOrder(sort)
        const url = new URL(window.location.href)
        if (sort !== 'default') {
            url.searchParams.set('sort', sort)
        } else {
            url.searchParams.delete('sort')
        }
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    }

    useEffect(() => {
        // 从地址栏同步分类、子分类、搜索与时长筛选
        const syncFromLocation = () => {
            setActiveCategory(new URLSearchParams(window.location.search).get('c'))
            setActiveSubCategory(new URLSearchParams(window.location.search).get('sub'))
            const urlQ = new URLSearchParams(window.location.search).get('q') || ''
            if (urlQ) setSearchQuery(urlQ)
            const dur = new URLSearchParams(window.location.search).get('dur')
            if (dur === 'short' || dur === 'medium' || dur === 'long') {
                setDurationFilter(dur)
            } else {
                setDurationFilter('all')
            }
            const platform = new URLSearchParams(window.location.search).get('platform')
            if (platform === 'bilibili' || platform === 'youtube') {
                setPlatformFilter(platform)
            } else {
                setPlatformFilter('all')
            }
            const sort = new URLSearchParams(window.location.search).get('sort')
            if (sort === 'views' || sort === 'latest' || sort === 'duration_desc' || sort === 'duration_asc') {
                setSortOrder(sort)
            } else {
                setSortOrder('default')
            }
        }
        syncFromLocation()
        window.addEventListener('popstate', syncFromLocation)
        return () => window.removeEventListener('popstate', syncFromLocation)
    }, [])

    /**
     * 细分方向首屏渲染预算：默认首屏每个子方向仅渲染前 6 部精选视频（适配 1/2/3/4/6 列栅格满行），
     * 将首屏 DOM 节点总数压降到 2,500 以内（满足 ≤ 3,000 预算），彻底解决网络卡顿与滚动假死。
     * 用户可随时一键展开/收起剩余条目，或按分类/二级方向直接定位。
     */
    const INITIAL_VISIBLE_PER_SUBCAT = 6

/**
 * 首屏完整渲染的一级分类数（2026-11-08 深度扫描 P0-2）。
 *
 * 背景：/videos 原先在「全部」模式下把 12 个一级分类的每个子分类都铺开 10 张卡，
 * 实测单页 365 张卡 / 16,383 个 DOM 节点 / 页高 45,616px，且没有任何分页。
 * 超过此数的分类降级为「分类摘要卡」：标题 + 计数 + 子分类清单 + 进入按钮，
 * 点击后走既有的 selectCategory 进入单分类视图（那条路径本来就存在）。
 *
 * 内链口径：视频详情页由 /videos/sitemap.xml 全覆盖，此处减少的卡片不会
 * 让爬虫失去发现路径 —— 这一点决定了该优化不是拿 SEO 换性能。
 */
const INITIAL_VISIBLE_CATEGORIES = 2
    const [expandedSubCats, setExpandedSubCats] = useState<Record<string, boolean>>({})
    /** 「全部」模式下是否展开剩余一级分类（默认收起，见 INITIAL_VISIBLE_CATEGORIES） */
    const [showAllCategories, setShowAllCategories] = useState(false)
    // 展开 / 收起子分类
    const toggleSubCatExpand = (id: string) => {
        setExpandedSubCats((prev) => ({
            ...prev,
            [id]: !prev[id]
        }))
    }

    const [expandedSearchResults, setExpandedSearchResults] = useState<Record<string, boolean>>({})
    // 展开 / 收起搜索结果里的分类
    const toggleSearchCategoryExpand = (id: string) => {
        setExpandedSearchResults((prev) => ({
            ...prev,
            [id]: !prev[id]
        }))
    }

    /** 每个分类的可见视频数（与 videoStats 同一口径，lib/video-count） */
    const categoryChips = useMemo(() => {
        const filtering = durationFilter !== 'all' || platformFilter !== 'all'
        const matchItem = (item: NavigationSubItem) =>
            item.enabled !== false &&
            matchesDuration(item.videoConfig?.durationSec) &&
            matchesPlatform(item)
        return visibleNavigationData.navigationItems.flatMap((category) => {
            if (category.enabled === false) return []
            if (filtering) {
                // 筛选时徽章必须与网格同口径：在全量上数匹配条数，
                // 不能再显示未过滤的 totalCount。
                const full = effectiveCatalog.navigationItems.find((c) => c.id === category.id) ?? category
                const directCount = (full.items || []).filter(matchItem).length
                const subCount = (full.subCategories || []).reduce((sum, sub) => {
                    if (sub.enabled === false) return sum
                    return sum + (sub.items || []).filter(matchItem).length
                }, 0)
                return [{ id: category.id, title: category.title, count: directCount + subCount }]
            }
            const count = category.totalCount ?? countCategoryVisibleVideos(category)
            return [{ id: category.id, title: category.title, count }]
        })
    }, [visibleNavigationData, effectiveCatalog, durationFilter, platformFilter])

    // URL 里的 c 可能已失效（分类被删/停用）：此时按「全部」渲染，而不是渲染空列表
    const activeCategoryId = activeCategory && categoryChips.some((chip) => chip.id === activeCategory)
        ? activeCategory
        : null

    // 当前选中的一级分类实体
    const currentSelectedCategory = activeCategoryId
        ? visibleNavigationData.navigationItems.find((cat) => cat.id === activeCategoryId)
        : null

    // 二级子分类 Chips（仅当选中一级分类且该一级分类有子分类时展现）
    const subCategoryChips = useMemo(() => {
        if (!currentSelectedCategory || !currentSelectedCategory.subCategories) return []
        const filtering = durationFilter !== 'all' || platformFilter !== 'all'
        const fullSubs = filtering
            ? effectiveCatalog.navigationItems.find((c) => c.id === currentSelectedCategory.id)?.subCategories
            : undefined
        return currentSelectedCategory.subCategories
            .filter((sub) => sub.enabled !== false)
            .map((sub) => {
                if (filtering) {
                    const full = fullSubs?.find((s) => s.id === sub.id) ?? sub
                    const count = (full.items || []).filter(
                        (item) => item.enabled !== false && matchesDuration(item.videoConfig?.durationSec) && matchesPlatform(item),
                    ).length
                    return { id: sub.id, title: sub.title, count }
                }
                return {
                    id: sub.id,
                    title: sub.title,
                    count: sub.totalCount ?? countSubCategoryVisibleVideos(sub)
                }
            })
    }, [currentSelectedCategory, effectiveCatalog, durationFilter, platformFilter])

    const activeSubCategoryId = activeSubCategory && subCategoryChips.some((sub) => sub.id === activeSubCategory)
        ? activeSubCategory
        : null

    // 选一级分类：重置二级分类，写进地址栏 c 参数
    const selectCategory = (id: string | null) => {
        setActiveCategory(id)
        setActiveSubCategory(null) // 切换一级分类时重置二级分类
        const url = new URL(window.location.href)
        if (id) {
            url.searchParams.set('c', id)
            url.searchParams.delete('sub')
        } else {
            url.searchParams.delete('c')
            url.searchParams.delete('sub')
        }
        // 筛选是视图状态，不是导航：replaceState 不产生历史条目，后退仍回到来时的页面
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    }

    // 选二级分类：写进地址栏 sub 参数
    const selectSubCategory = (subId: string | null) => {
        setActiveSubCategory(subId)
        const url = new URL(window.location.href)
        if (subId) url.searchParams.set('sub', subId)
        else url.searchParams.delete('sub')
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
    }

    const visibleCategories = useMemo(() => {
        // 筛选必须在全量上做：在首屏切片上过滤会把「前 10 条不匹配、
        // 第 11 条后有匹配」的子分类整体丢弃，用户无从展开发现。
        const filtering = durationFilter !== 'all' || platformFilter !== 'all'
        const browseItems = filtering
            ? effectiveCatalog.navigationItems.flatMap((category) => {
                const subCategories = (category.subCategories ?? []).filter(
                    (sub) => (sub.items?.length ?? 0) > 0
                )
                const hasItems = (category.items?.length ?? 0) > 0
                if (subCategories.length === 0 && !hasItems) return []
                return [{ ...category, subCategories }]
            })
            : visibleNavigationData.navigationItems
        const base = activeCategoryId
            ? browseItems.filter((category) => category.id === activeCategoryId)
            : browseItems

        return base.map((cat) => {
            let catItems = cat.items || []
            let subCats = cat.subCategories || []

            if (activeSubCategoryId) {
                subCats = subCats.filter((sub) => sub.id === activeSubCategoryId)
                catItems = []
            }

            if (durationFilter !== 'all') {
                catItems = catItems.filter((it) => matchesDuration(it.videoConfig?.durationSec))
                subCats = subCats.map((sub) => ({
                    ...sub,
                    items: (sub.items || []).filter((it) => matchesDuration(it.videoConfig?.durationSec)),
                })).filter((sub) => (sub.items || []).length > 0)
            }

            if (platformFilter !== 'all') {
                catItems = catItems.filter(matchesPlatform)
                subCats = subCats.map((sub) => ({
                    ...sub,
                    items: (sub.items || []).filter(matchesPlatform),
                })).filter((sub) => (sub.items || []).length > 0)
            }

            if (sortOrder !== 'default') {
                catItems = sortVideoItems(catItems)
                subCats = subCats.map((sub) => ({
                    ...sub,
                    items: sortVideoItems(sub.items || []),
                }))
            }

            return {
                ...cat,
                items: catItems,
                subCategories: subCats,
            }
        }).filter((cat) => (cat.items || []).length > 0 || (cat.subCategories || []).length > 0)
    }, [activeCategoryId, activeSubCategoryId, visibleNavigationData, effectiveCatalog, durationFilter, platformFilter, sortOrder])

    // 筛选激活即拉全量（与搜索同一通道）；到达前先在切片上出结果，
    // 到达后 catalogVersion 触发重算，子分类不再因切片误杀而消失。
    useEffect(() => {
        if (durationFilter !== 'all' || platformFilter !== 'all') {
            const ctrl = new AbortController()
            void loadFullCatalog().then(data => { if (data && !ctrl.signal.aborted) setCatalogVersion(v => v + 1) })
            return () => { ctrl.abort() }
        }
    }, [durationFilter, platformFilter, loadFullCatalog])

    const filteredSearchResults = useMemo(() => {
        let results = searchResults
        if (durationFilter !== 'all') {
            results = results.map((cat) => ({
                ...cat,
                items: cat.items.filter((it) => matchesDuration(it.videoConfig?.durationSec)),
                subCategories: cat.subCategories.map((sub) => ({
                    ...sub,
                    items: sub.items.filter((it) => matchesDuration(it.videoConfig?.durationSec)),
                })).filter((sub) => sub.items.length > 0),
            })).filter((cat) => cat.items.length > 0 || cat.subCategories.length > 0)
        }
        if (platformFilter !== 'all') {
            results = results.map((cat) => ({
                ...cat,
                items: cat.items.filter(matchesPlatform),
                subCategories: cat.subCategories.map((sub) => ({
                    ...sub,
                    items: sub.items.filter(matchesPlatform),
                })).filter((sub) => sub.items.length > 0),
            })).filter((cat) => cat.items.length > 0 || cat.subCategories.length > 0)
        }
        if (sortOrder !== 'default') {
            results = results.map((cat) => ({
                ...cat,
                items: sortVideoItems(cat.items),
                subCategories: cat.subCategories.map((sub) => ({
                    ...sub,
                    items: sortVideoItems(sub.items),
                })),
            }))
        }
        return results
    }, [searchResults, durationFilter, platformFilter, sortOrder])

    return (
        <div className="flex flex-col md:flex-row min-h-screen">
            <div className="hidden md:block">
                <Sidebar
                    navigationData={visibleNavigationData}
                    siteInfo={siteData}
                    className="sticky top-0 h-screen"
                    brandAsHeading={false}
                />
            </div>

            <div className={cn(
                "fixed inset-0 z-50 md:hidden",
                isSidebarOpen ? "opacity-100" : "opacity-0 pointer-events-none"
            )}>
                <div
                    {...scrimProps}
                    className="absolute inset-0 bg-background/80 backdrop-blur-sm transition-opacity"
                />
                <div
                    {...containerProps}
                    aria-label="视频站导航"
                    className={cn(
                        "fixed inset-y-0 left-0 w-3/4 max-w-xs bg-background shadow-2xl transform transition-transform duration-200 ease-in-out outline-none",
                        isSidebarOpen ? "translate-x-0" : "-translate-x-full"
                    )}
                >
                    <Sidebar
                        navigationData={visibleNavigationData}
                        siteInfo={siteData}
                        brandAsHeading={false}
                        onClose={() => setIsSidebarOpen(false)}
                    />
                </div>
            </div>

            <main id="main-content" className="min-w-0 flex-1">
                {/* z-40 高于内容卡片层（卡内徽标 z-20/展板 z-10），搜索下拉不被遮挡；
                    移动端抽屉 z-50 仍在其上。搜索容器 min-w-0 防右侧按钮挤压输入框。 */}
                <div className="sticky top-0 bg-background/80 backdrop-blur-md z-40 px-3 sm:px-6 h-14 border-b border-border/50 flex items-center">
                    <div className="flex items-center gap-3 w-full min-w-0">
                        <div className="min-w-0 flex-1 max-w-xl">
                            <SearchBar
                                navigationData={navigationData}
                                onSearch={handleSearch}
                                searchResults={searchResults}
                                searchQuery={searchQuery}
                                siteConfig={siteData}
                            />
                        </div>
                        <div className="flex items-center gap-1 ml-auto">
                            <Button
                                asChild
                                variant="ghost"
                                size="icon"
                                className="hover:bg-accent hover:text-accent-foreground"
                                title="播放器模式"
                            >
                                <Link
                                    href="/videos/player"
                                    aria-label="播放器模式"
                                >
                                    <MonitorPlay className="h-5 w-5" />
                                </Link>
                            </Button>
                            <Button
                                asChild
                                variant="ghost"
                                size="icon"
                                className="hover:bg-accent hover:text-accent-foreground"
                            >
                                <Link
                                    href="/"
                                    aria-label="返回主页"
                                >
                                    <Home className="h-5 w-5" />
                                </Link>
                            </Button>
                            <DensityToggle />
                            <ModeToggle />
                            <Button
                                variant="ghost"
                                size="icon"
                                aria-label="打开菜单"
                                title="打开菜单"
                                className="md:hidden"
                                onClick={() => setIsSidebarOpen(!isSidebarOpen)}
                            >
                                <Menu className="h-5 w-5" />
                            </Button>
                        </div>
                    </div>
                </div>

                <div className="px-3 sm:px-6 py-4 sm:py-6">
                    <div className="space-y-6">
                        {/* 页头展板（对齐大厂顶级设计规范，光泽玻璃质感与动态指标看板） */}
                        <div className="relative overflow-hidden rounded-2xl border border-border/70 bg-gradient-to-br from-card/90 via-card/50 to-background/90 backdrop-blur-xl p-5 sm:p-7 shadow-xs">
                            <div aria-hidden className="pointer-events-none absolute -right-12 -top-16 w-64 h-64 bg-violet-500/10 rounded-full blur-3xl" />
                            <div aria-hidden className="pointer-events-none absolute -left-16 bottom-0 w-48 h-48 bg-sky-400/10 rounded-full blur-3xl" />
                            <MonitorPlay
                                aria-hidden
                                strokeWidth={1}
                                className="pointer-events-none absolute right-6 top-6 hidden lg:block w-20 h-20 text-border/40"
                            />
                            <div className="relative z-10 space-y-4">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-primary px-3 py-1 rounded-full bg-primary/10 border border-primary/20 backdrop-blur-xs">
                                        <MonitorPlay className="w-3.5 h-3.5" />
                                        视频中心 · 专业技术视频沉淀
                                    </span>
                                </div>
                                <div>
                                    <h1 className="text-xl sm:text-3xl font-extrabold tracking-tight flex items-center gap-3 text-foreground">
                                        <div className="p-2 sm:p-2.5 rounded-2xl bg-violet-500/10 text-violet-700 dark:text-violet-400 border border-violet-500/20 shadow-xs shrink-0">
                                            <MonitorPlay className="w-5 h-5 sm:w-6 sm:h-6" />
                                        </div>
                                        <span>按分类浏览技术视频与精品教程</span>
                                    </h1>
                                    <p className="text-xs sm:text-sm text-muted-foreground mt-2 leading-relaxed max-w-2xl font-normal">
                                        深度精选行业顶级开发者分享、前沿技术发布会与系统化实战教程；支持技术领域级联筛选、站内即时预览与离线学习队列。
                                    </p>
                                </div>
                                <div className="mt-4 pt-4 border-t border-border/50 flex flex-wrap items-center gap-2.5">
                                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-violet-500/25 bg-violet-500/5 text-xs text-violet-700 dark:text-violet-400 font-medium">
                                        <span className="w-1.5 h-1.5 rounded-full bg-violet-500" />
                                        <span>{videoStats.categories} 个专业领域</span>
                                    </div>
                                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-border/60 bg-background/60 text-xs text-muted-foreground">
                                        <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/60" />
                                        <span>{videoStats.subCategories} 个细分子方向</span>
                                    </div>
                                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-border/60 bg-background/60 text-xs text-muted-foreground">
                                        <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/60" />
                                        <span className="font-mono">{videoStats.videos}</span>
                                        <span>门精选视频</span>
                                    </div>
                                    {/* F-09：采集是管理员功能，非管理员不渲染入口（免得点后才报错）；
                                        服务端 /api/videos/harvest 仍是 401/403 兜底，隐藏只是体验层 */}
                                    {isAdmin && (
                                    <div className="sm:ml-auto flex items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={() => setShowHarvestDialog(true)}
                                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-amber-500/40 bg-gradient-to-r from-amber-500/15 via-orange-500/15 to-amber-500/15 hover:from-amber-500/25 hover:to-orange-500/25 text-amber-700 dark:text-amber-300 text-xs font-semibold transition-all shadow-xs hover:shadow-sm cursor-pointer"
                                            title="管理员功能：自动发现并采集前沿开发者技术视频（需管理员登录）"
                                        >
                                            <Sparkles className="w-3.5 h-3.5 text-amber-500 fill-amber-500/30" />
                                            <span>采集最新技术视频</span>
                                            <span className="rounded-full border border-amber-500/40 px-1.5 py-px text-[10px] font-medium">管理员</span>
                                        </button>
                                    </div>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* 分类筛选芯片：URL ?c= 可分享，锚点 id 仍保留给深链 */}
                        <nav aria-label="按分类筛选视频" className="flex items-center gap-2 overflow-x-auto pb-1 pt-0.5">
                            <button
                                type="button"
                                aria-pressed={activeCategoryId === null}
                                onClick={() => selectCategory(null)}
                                className={cn(
                                    'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border text-xs transition-all duration-200 shrink-0',
                                    activeCategoryId === null
                                        ? 'border-primary bg-primary text-primary-foreground font-semibold shadow-xs'
                                        : 'border-border/60 bg-card/60 text-muted-foreground hover:text-foreground hover:bg-muted/80 hover:border-border'
                                )}
                            >
                                <span>全部</span>
                                <span className={cn(
                                    "font-mono text-[11px] px-1.5 py-0.2 rounded-full",
                                    activeCategoryId === null
                                        ? "bg-black/15 text-primary-foreground font-bold"
                                        : "opacity-75"
                                )}>
                                    {videoStats.videos}
                                </span>
                            </button>
                            {categoryChips.map((chip) => {
                                const isCurrentActive = activeCategoryId === chip.id
                                return (
                                    <button
                                        key={chip.id}
                                        type="button"
                                        aria-pressed={activeCategoryId === chip.id}
                                        onClick={() => selectCategory(chip.id)}
                                        className={cn(
                                            'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border text-xs transition-all duration-200 shrink-0',
                                            isCurrentActive
                                                ? 'border-primary bg-primary text-primary-foreground font-semibold shadow-xs'
                                                : 'border-border/60 bg-card/60 text-muted-foreground hover:text-foreground hover:bg-muted/80 hover:border-border'
                                        )}
                                    >
                                        <span>{chip.title}</span>
                                        <span className={cn(
                                            "font-mono text-[11px] px-1.5 py-0.2 rounded-full",
                                            isCurrentActive
                                                ? "bg-black/15 text-primary-foreground font-bold"
                                                : "opacity-75"
                                        )}>
                                            {/* 带单位：裸数字会被误读成子方向数（fullscan-1211 ⑦） */}
                                            {chip.count} 部
                                        </span>
                                    </button>
                                )
                            })}
                        </nav>

                        {/* 二级子分类级联筛选条 */}
                        {subCategoryChips.length > 0 && (
                            <nav
                                aria-label="按二级子分类细化筛选"
                                className="flex items-center gap-2 overflow-x-auto pb-1.5 pt-1 text-xs px-2.5 py-1.5 rounded-xl bg-muted/40 border border-border/50 backdrop-blur-md"
                            >
                                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-foreground/80 shrink-0 pl-1">
                                    <Layers className="w-3.5 h-3.5 text-primary" />
                                    <span>细分领域：</span>
                                </span>
                                <button
                                    type="button"
                                    aria-pressed={activeSubCategoryId === null}
                                    onClick={() => selectSubCategory(null)}
                                    className={cn(
                                        'inline-flex min-h-9 items-center gap-1 px-3 py-1 rounded-lg border text-[11px] transition-all duration-150 shrink-0',
                                        activeSubCategoryId === null
                                            ? 'border-primary/50 bg-primary/15 text-primary font-semibold shadow-2xs'
                                            : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/60'
                                    )}
                                >
                                    <span>全部子方向</span>
                                </button>
                                {subCategoryChips.map((subChip) => {
                                    const isSubActive = activeSubCategoryId === subChip.id
                                    return (
                                        <button
                                            key={subChip.id}
                                            type="button"
                                            aria-pressed={activeSubCategoryId === subChip.id}
                                            onClick={() => selectSubCategory(subChip.id)}
                                            className={cn(
                                                'inline-flex min-h-9 items-center gap-1.5 px-3 py-1 rounded-lg border text-[11px] transition-all duration-150 shrink-0',
                                                isSubActive
                                                    ? 'border-primary/50 bg-primary/15 text-primary font-semibold shadow-2xs'
                                                    : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/60'
                                            )}
                                        >
                                            <span>{subChip.title}</span>
                                            <span className="font-mono text-[10px] opacity-75">{subChip.count}</span>
                                        </button>
                                    )
                                })}
                            </nav>
                        )}

                        {/* 视频综合多维筛选控制台：来源平台、时长偏好、智能排序 */}
                        <div className="flex flex-wrap items-center gap-3 py-2.5 px-3 sm:px-4 rounded-xl bg-card/60 border border-border/60 shadow-2xs backdrop-blur-md">
                            {/* 来源平台筛选 */}
                            <div className="flex items-center gap-1.5 text-xs">
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground shrink-0">
                                    <Video className="w-3.5 h-3.5 text-muted-foreground" />
                                    <span>平台：</span>
                                </span>
                                <div className="inline-flex p-0.5 rounded-lg bg-muted/50 border border-border/40">
                                    {PLATFORM_FILTER_OPTIONS.map((pf) => {
                                        const isSelected = platformFilter === pf.id
                                        return (
                                            <button
                                                key={pf.id}
                                                type="button"
                                                onClick={() => selectPlatform(pf.id)}
                                                className={cn(
                                                    'min-h-6 px-2.5 py-1 rounded-md text-[11px] font-medium transition-all cursor-pointer',
                                                    isSelected
                                                        ? 'bg-background text-foreground shadow-2xs font-semibold'
                                                        : 'text-muted-foreground hover:text-foreground'
                                                )}
                                            >
                                                {pf.shortLabel}
                                            </button>
                                        )
                                    })}
                                </div>
                            </div>

                            <div className="hidden sm:block h-3.5 w-px bg-border/60" />

                            {/* 时长偏好 */}
                            <div className="flex items-center gap-1.5 text-xs overflow-x-auto pb-1">
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground shrink-0">
                                    <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                                    <span>时长偏好：</span>
                                </span>
                                <div className="inline-flex p-0.5 rounded-lg bg-muted/50 border border-border/40">
                                    {[
                                        { id: 'all', label: '全部' },
                                        { id: 'short', label: '<10分' },
                                        { id: 'medium', label: '10-30分' },
                                        { id: 'long', label: '>30分' },
                                    ].map((dur) => {
                                        const isSelected = durationFilter === dur.id
                                        return (
                                            <button
                                                key={dur.id}
                                                type="button"
                                                onClick={() => selectDuration(dur.id as any)}
                                                className={cn(
                                                    'min-h-6 px-2.5 py-1 rounded-md text-[11px] font-medium transition-all cursor-pointer',
                                                    isSelected
                                                        ? 'bg-background text-foreground shadow-2xs font-semibold'
                                                        : 'text-muted-foreground hover:text-foreground'
                                                )}
                                            >
                                                {dur.label}
                                            </button>
                                        )
                                    })}
                                </div>
                            </div>

                            <div className="hidden sm:block h-3.5 w-px bg-border/60" />

                            {/* 排序方式 */}
                            <div className="flex items-center gap-1.5 text-xs ml-auto">
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground shrink-0">
                                    <ArrowUpDown className="w-3.5 h-3.5 text-muted-foreground" />
                                    <span>排序：</span>
                                </span>
                                <select
                                    value={sortOrder}
                                    onChange={(e) => selectSortOrder(e.target.value as any)}
                                    aria-label="视频排序方式"
                                    className="text-[11px] font-medium bg-muted/50 hover:bg-muted text-foreground border border-border/50 rounded-lg px-2 py-1 outline-none cursor-pointer transition-colors"
                                >
                                    {SORT_OPTIONS.map((opt) => (
                                        <option key={opt.id} value={opt.id}>
                                            {opt.label}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        {/* 活跃过滤状态面包屑条 */}
                        {(activeCategoryId !== null || activeSubCategoryId !== null || durationFilter !== 'all' || platformFilter !== 'all' || sortOrder !== 'default') && (
                            <div className="flex flex-wrap items-center gap-2 text-xs py-1.5 px-3 rounded-xl bg-primary/5 border border-primary/20 text-primary w-fit">
                                <span className="text-muted-foreground">当前筛选：</span>
                                {currentSelectedCategory && (
                                    <span className="font-semibold text-foreground">{currentSelectedCategory.title}</span>
                                )}
                                {activeSubCategoryId && (
                                    <>
                                        <span className="text-muted-foreground">/</span>
                                        <span className="font-semibold text-primary">{subCategoryChips.find((s) => s.id === activeSubCategoryId)?.title}</span>
                                    </>
                                )}
                                {platformFilter !== 'all' && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium text-[11px]">
                                        {PLATFORM_FILTER_OPTIONS.find(p => p.id === platformFilter)?.label}
                                    </span>
                                )}
                                {durationFilter !== 'all' && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium text-[11px]">
                                        {durationFilter === 'short' ? '<10分钟' : durationFilter === 'medium' ? '10-30分钟' : '>30分钟'}
                                    </span>
                                )}
                                {sortOrder !== 'default' && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium text-[11px]">
                                        {SORT_OPTIONS.find(s => s.id === sortOrder)?.label}
                                    </span>
                                )}
                                <button
                                    type="button"
                                    onClick={() => {
                                        selectCategory(null)
                                        selectDuration('all')
                                        selectPlatform('all')
                                        selectSortOrder('default')
                                    }}
                                    className="ml-2 hover:bg-primary/10 p-1 rounded-md transition-colors text-muted-foreground hover:text-foreground inline-flex items-center gap-1 cursor-pointer"
                                    title="清除所有筛选"
                                >
                                    <X className="w-3.5 h-3.5" />
                                    <span className="text-[11px]">重置全部</span>
                                </button>
                            </div>
                        )}

                        {/* 搜索结果即时画廊 */}
                        {hasQuery && (
                            <section className="scroll-m-16 rounded-2xl border border-primary/30 bg-primary/5 p-4 sm:p-5 backdrop-blur-md space-y-4">
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-primary/20">
                                    <div className="flex items-center gap-2.5">
                                        <div className="p-2 rounded-xl bg-primary/10 text-primary border border-primary/20 shadow-2xs">
                                            <Search className="w-5 h-5" />
                                        </div>
                                        <div>
                                            <h2 className="text-base sm:text-lg font-bold tracking-tight text-foreground flex items-center gap-2">
                                                <span>智能搜索结果</span>
                                                <span className="text-xs font-mono font-medium text-primary bg-primary/10 px-2.5 py-0.5 rounded-full border border-primary/20">
                                                    {totalSearchResultsCount} 个匹配项
                                                </span>
                                            </h2>
                                            <p className="text-xs text-muted-foreground mt-0.5">
                                                基于 BM25 与 CJK 倒排索引智能匹配：“<span className="text-primary font-medium">{searchQuery}</span>”
                                            </p>
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => handleSearch('')}
                                        className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border/60 bg-background/80 hover:bg-muted transition-colors self-start sm:self-center cursor-pointer"
                                    >
                                        <X className="w-3.5 h-3.5" />
                                        <span>清空搜索</span>
                                    </button>
                                </div>

                                {searchResults.length === 0 ? (
                                    <div className="py-10 text-center space-y-2">
                                        <p className="text-sm text-muted-foreground">未找到与 “{searchQuery}” 匹配的视频教程</p>
                                        <p className="text-xs text-muted-foreground">尝试缩短搜索词，或按上方领域分类直接浏览</p>
                                    </div>
                                ) : (
                                    <div className="space-y-6">
                                        {filteredSearchResults.map((res) => {
                                            const items = [...res.items, ...res.subCategories.flatMap((s) => s.items)]
                                            const isExpanded = !!expandedSearchResults[res.category.id]
                                            const displayedItems = isExpanded || items.length <= 15 ? items : items.slice(0, 15)
                                            return (
                                                <div key={`sr-${res.category.id}`} className="space-y-3">
                                                    <div className="text-xs font-semibold text-muted-foreground flex items-center gap-2">
                                                        <span className="w-1.5 h-3 bg-primary/70 rounded-full" />
                                                        <span>{res.category.title}</span>
                                                        <span className="font-mono text-[10px] opacity-75">
                                                            ({items.length} 个视频)
                                                        </span>
                                                    </div>
                                                    <div
                                                        className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 min-[1536px]:grid-cols-5! transition-all duration-200"
                                                        style={{ gap: 'var(--density-grid-gap, 1rem)' }}
                                                    >
                                                        {displayedItems.map((item) => (
                                                            <VideoCard key={`search-${item.id}`} item={item as NavigationSubItem} siteConfig={siteData} />
                                                        ))}
                                                    </div>
                                                    {items.length > 15 && (
                                                        <div className="flex items-center justify-center pt-1">
                                                            <button
                                                                type="button"
                                                                onClick={() => toggleSearchCategoryExpand(res.category.id)}
                                                                className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg border border-border/60 bg-background/80 hover:bg-muted text-xs text-muted-foreground hover:text-foreground transition-colors"
                                                                aria-expanded={isExpanded}
                                                            >
                                                                {isExpanded ? (
                                                                    <>
                                                                        <ChevronUp className="w-3.5 h-3.5" />
                                                                        <span>收起部分搜索结果</span>
                                                                    </>
                                                                ) : (
                                                                    <>
                                                                        <ChevronDown className="w-3.5 h-3.5 text-primary" />
                                                                        <span>展开此分类全部搜索结果（剩余 {items.length - 15} 部）</span>
                                                                    </>
                                                                )}
                                                            </button>
                                                            {categoryLoadState[res.category.id] === 'loading' && <span role="status" className="ml-3 text-xs text-muted-foreground">加载中…</span>}
                                                            {categoryLoadState[res.category.id] === 'error' && <button type="button" onClick={() => void loadCategory(res.category.id)} className="ml-3 text-xs text-destructive-text underline">加载失败，重试</button>}
                                                        </div>
                                                    )}
                                                </div>
                                            )
                                        })}
                                    </div>
                                )}

                                {/* 字幕命中：只在有字幕的视频里搜到才出现；无字幕的视频不在此列 */}
                                {captionSearchGroups.length > 0 && (
                                    <div className="space-y-3 pt-4 border-t border-primary/20">
                                        <div className="flex items-center gap-2">
                                            <Captions className="w-4 h-4 text-primary" />
                                            <h3 className="text-sm font-bold tracking-tight">字幕命中</h3>
                                            <span className="text-xs text-muted-foreground">
                                                在 {captionSearchGroups.length} 个有字幕的视频里找到 “{searchQuery}”，点一行跳到对应时间点播放
                                            </span>
                                        </div>
                                        <div className="space-y-3">
                                            {captionSearchGroups.map((group) => (
                                                <div key={`cap-${group.videoId}`} className="rounded-xl border border-border/60 bg-background/60 p-3 space-y-2">
                                                    <p className="text-xs font-semibold truncate" title={group.title}>
                                                        {group.title}
                                                        {group.platform ? <span className="ml-2 font-normal text-muted-foreground">{group.platform}</span> : null}
                                                    </p>
                                                    <div className="space-y-1">
                                                        {group.hits.map((hit) => (
                                                            <button
                                                                key={`${group.videoId}-${hit.cue.id}`}
                                                                type="button"
                                                                onClick={() => handlePlayCaptionHit(group.videoId, hit.cue.startSec)}
                                                                className="w-full min-h-11 text-left flex items-start gap-2.5 px-2.5 py-2 rounded-lg hover:bg-accent/40 border border-transparent hover:border-border/40 transition-all text-xs"
                                                            >
                                                                <span className="font-mono font-semibold text-primary shrink-0 pt-0.5">
                                                                    {formatCaptionTimestamp(hit.cue.startSec)}
                                                                </span>
                                                                <span className="leading-relaxed text-foreground">
                                                                    {highlightCaptionSegments(hit.field === 'translation' && hit.cue.translation ? hit.cue.translation : hit.cue.text, searchQuery).map((seg, idx) => (
                                                                        seg.hit ? <mark key={idx} className="bg-yellow-200 dark:bg-yellow-800 rounded-sm px-0">{seg.text}</mark> : <span key={idx}>{seg.text}</span>
                                                                    ))}
                                                                </span>
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </section>
                        )}

                        {/* 稍后再看学习队列 */}
                        {watchLaterList.length > 0 && (
                            <section className="scroll-m-16 rounded-xl border border-border/60 bg-card/60 p-4 backdrop-blur-xs">
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between">
                                        <h2 className="text-base font-bold tracking-tight flex items-center gap-2">
                                            <Clock className="w-4 h-4 text-primary" />
                                            <span>稍后再看</span>
                                            <span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary font-medium">
                                                {watchLaterList.length}
                                            </span>
                                        </h2>
                                    </div>
                                    <div
                                        className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 min-[1536px]:grid-cols-5! transition-all duration-200"
                                        style={{ gap: 'var(--density-grid-gap, 1rem)' }}
                                    >
                                        {watchLaterList.map((item) => (
                                            <VideoCard key={`wl-${item.id}`} item={item} siteConfig={siteData} />
                                        ))}
                                    </div>
                                </div>
                            </section>
                        )}

                        {/* 猜你想学 / 协同推荐专区：筛选激活时推荐同样过平台/时长
                            谓词（fullscan-1211 ⑦：选了 B站+<10分 仍推 YouTube
                            长视频，推荐区与筛选结果自相矛盾）；过滤后为空则整区隐藏。 */}
                        {(() => {
                            const filteringRecs = durationFilter !== 'all' || platformFilter !== 'all'
                            const visibleRecs = filteringRecs
                                ? recommendedVideos.filter((item) => matchesDuration(item.videoConfig?.durationSec) && matchesPlatform(item))
                                : recommendedVideos
                            return visibleRecs.length > 0 ? (
                            <section className="scroll-m-16 rounded-xl border border-violet-500/20 bg-gradient-to-r from-violet-500/5 via-transparent to-sky-500/5 p-4 backdrop-blur-xs">
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between">
                                        <h2 className="text-base font-bold tracking-tight flex items-center gap-2 text-violet-700 dark:text-violet-400">
                                            <Sparkles className="w-4 h-4 text-violet-500" />
                                            <span>猜你想学 · 协同精选</span>
                                            <span className="text-xs px-2 py-0.5 rounded-full bg-violet-500/10 text-violet-700 font-normal">
                                                基于技术栈与历史偏好
                                            </span>
                                        </h2>
                                    </div>
                                    <div
                                        className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 min-[1536px]:grid-cols-5! transition-all duration-200"
                                        style={{ gap: 'var(--density-grid-gap, 1rem)' }}
                                    >
                                        {visibleRecs.map((item) => (
                                            <VideoCard key={`rec-${item.id}`} item={item} siteConfig={siteData} />
                                        ))}
                                    </div>
                                </div>
                            </section>
                            ) : null
                        })()}

                        {visibleCategories.length === 0 && !hasQuery && (
                            <div className="py-16 text-center rounded-2xl border border-dashed border-border/80 bg-muted/20 p-8 space-y-4">
                                <div className="inline-flex p-3 rounded-full bg-muted text-muted-foreground">
                                    <MonitorPlay className="w-8 h-8 opacity-60" />
                                </div>
                                <div className="space-y-1">
                                    <h3 className="text-base font-bold text-foreground">没有找到匹配当前条件的视频</h3>
                                    <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                                        当前分类、平台或时长组合下暂无条目，请尝试重置筛选或切换分类浏览
                                    </p>
                                </div>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                        selectCategory(null)
                                        selectDuration('all')
                                        selectPlatform('all')
                                        selectSortOrder('default')
                                    }}
                                    className="text-xs gap-1.5"
                                >
                                    <X className="w-3.5 h-3.5" />
                                    <span>重置所有筛选</span>
                                </Button>
                            </div>
                        )}

                        {visibleCategories.map((category, categoryIndex) => {
                            const totalCategoryVideos = (category.items?.length || 0) + (category.subCategories?.reduce((acc, sub) => acc + (sub.items?.length || 0), 0) || 0)
                            /**
                             * 「全部」模式下的分类级渐进披露：
                             * 只完整渲染前 INITIAL_VISIBLE_CATEGORIES 个分类，其余折叠为摘要卡。
                             * 用户主动选了分类、或用了搜索/筛选、或点了「展开剩余分类」时，一律全量渲染
                             * —— 这些路径下用户明确表达了「我要看这些」，不该再藏。
                             */
                            const isDeferred = !showAllCategories
                                && !activeCategoryId
                                && !hasQuery
                                && durationFilter === 'all'
                                && platformFilter === 'all'
                                && sortOrder === 'default'
                                && categoryIndex >= INITIAL_VISIBLE_CATEGORIES

                            if (isDeferred) {
                                const subTitles = (category.subCategories || [])
                                    .filter((s) => s.enabled !== false)
                                    .slice(0, 6)
                                return (
                                    <section key={category.id} id={category.id} className="scroll-m-20">
                                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-2xl border border-border/60 bg-card/60 backdrop-blur-xs hover:border-primary/40 transition-colors">
                                            <div className="flex items-center gap-3 min-w-0">
                                                <div className="p-2.5 rounded-xl bg-primary/10 text-primary border border-primary/20 shrink-0">
                                                    <NavIcon name={category.icon || 'Folder'} className="w-5 h-5" />
                                                </div>
                                                <div className="min-w-0">
                                                    <h2 className="text-base sm:text-lg font-bold tracking-tight text-foreground flex items-center gap-2.5">
                                                        <span className="truncate">{category.title}</span>
                                                        <span className="text-xs font-mono font-medium text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-full border border-border/40 shrink-0">
                                                            {totalCategoryVideos}
                                                        </span>
                                                    </h2>
                                                    {subTitles.length > 0 && (
                                                        <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">
                                                            {subTitles.map((s) => s.title).join(' · ')}
                                                            {(category.subCategories || []).length > subTitles.length && ' …'}
                                                        </p>
                                                    )}
                                                </div>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => selectCategory(category.id)}
                                                className="text-xs text-primary font-medium inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary/10 hover:bg-primary/15 border border-primary/20 transition-colors shrink-0 self-start sm:self-center"
                                            >
                                                <span>浏览此分类</span>
                                                <ChevronRight className="w-3.5 h-3.5" />
                                            </button>
                                        </div>
                                    </section>
                                )
                            }

                            return (
                                <section key={category.id} id={category.id} className="scroll-m-20 space-y-6 pt-2">
                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-border/60">
                                        <div className="flex items-center gap-3">
                                            <div className="p-2.5 rounded-xl bg-primary/10 text-primary border border-primary/20 shadow-2xs shrink-0">
                                                <NavIcon name={category.icon || 'Folder'} className="w-5 h-5" />
                                            </div>
                                            <div>
                                                <h2 className="text-lg sm:text-xl font-bold tracking-tight text-foreground flex items-center gap-2.5">
                                                    <span>{category.title}</span>
                                                    <span className="text-xs font-mono font-medium text-muted-foreground bg-muted/60 px-2 py-0.5 rounded-full border border-border/40">
                                                        {totalCategoryVideos}
                                                    </span>
                                                </h2>
                                                {category.description && (
                                                    <p className="text-xs sm:text-sm text-muted-foreground mt-0.5 line-clamp-1 leading-normal font-normal">
                                                        {category.description}
                                                    </p>
                                                )}
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-2 self-start sm:self-center">
                                            {activeCategoryId === category.id && category.subCategories && category.subCategories.length > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const allExpanded = category.subCategories!.every(s => Object.hasOwn(expandedSubCats, s.id) && expandedSubCats[s.id])
                                                        const nextState = { ...expandedSubCats }
                                                        category.subCategories!.forEach(s => {
                                                            setOwnRecordValue(nextState, s.id, !allExpanded)
                                                        })
                                                        setExpandedSubCats(nextState)
                                                    }}
                                                    className="text-xs text-primary hover:text-primary/90 font-medium inline-flex items-center gap-1 transition-colors px-2.5 py-1 rounded-md bg-primary/10 hover:bg-primary/15 border border-primary/20"
                                                >
                                                    {category.subCategories.every(s => Object.hasOwn(expandedSubCats, s.id) && expandedSubCats[s.id]) ? (
                                                        <>
                                                            <ChevronUp className="w-3.5 h-3.5" />
                                                            <span>全部收起</span>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <ChevronDown className="w-3.5 h-3.5" />
                                                            <span>一键展开此分类全部视频</span>
                                                        </>
                                                    )}
                                                </button>
                                            )}
                                            {activeCategoryId !== category.id && (
                                                <button
                                                    type="button"
                                                    onClick={() => selectCategory(category.id)}
                                                    className="text-xs text-primary/80 hover:text-primary font-medium inline-flex items-center gap-1 transition-colors px-2.5 py-1 rounded-md hover:bg-primary/5"
                                                >
                                                    <span>仅看此分类</span>
                                                    <ChevronRight className="w-3.5 h-3.5" />
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    {category.subCategories && category.subCategories.length > 0 ? (
                                        <div className="space-y-8">
                                            {category.items && category.items.length > 0 && (() => {
                                                const fullDirectItems = fullCatalogRef.current
                                                    ? fullCatalogRef.current.navigationItems.find(c => c.id === category.id)?.items
                                                    : undefined
                                                let allDirectItems = fullDirectItems && fullDirectItems.length > 0 ? fullDirectItems : category.items
                                                if (durationFilter !== 'all') {
                                                    allDirectItems = allDirectItems.filter(it => matchesDuration(it.videoConfig?.durationSec))
                                                }
                                                if (platformFilter !== 'all') {
                                                    allDirectItems = allDirectItems.filter(matchesPlatform)
                                                }
                                                if (sortOrder !== 'default') {
                                                    allDirectItems = sortVideoItems(allDirectItems)
                                                }
                                                // category.totalCount = 直属 + 全部子分类（video-count 口径），
                                                // 直属真实总数 = totalCount − Σ子分类 totalCount；首屏直属
                                                // 只下发 6 条，计数与展开判定都不能看切片后 length
                                                // （2026-12-27 复核同源小项，与无子分类 hasMore 同修）。
                                                const directTotalCount = category.totalCount !== undefined
                                                    ? Math.max(allDirectItems.length, category.totalCount - (category.subCategories ?? []).reduce((n, s) => n + (s.totalCount ?? 0), 0))
                                                    : allDirectItems.length
                                                const isDirectExpanded = !!(Object.hasOwn(expandedSubCats, `${category.id}-direct`) && expandedSubCats[`${category.id}-direct`])
                                                const displayedDirectItems = isDirectExpanded || allDirectItems.length <= INITIAL_VISIBLE_PER_SUBCAT
                                                    ? allDirectItems
                                                    : allDirectItems.slice(0, INITIAL_VISIBLE_PER_SUBCAT)
                                                const directHasMore = directTotalCount > INITIAL_VISIBLE_PER_SUBCAT || allDirectItems.length > INITIAL_VISIBLE_PER_SUBCAT
                                                return (
                                                <div id={`${category.id}-direct`} className="space-y-3.5">
                                                    <div className="flex items-center justify-between">
                                                        <h3 className="text-sm font-semibold tracking-tight text-foreground/90 flex items-center gap-2">
                                                            <span className="w-1.5 h-3.5 bg-amber-500/80 rounded-full" />
                                                            <span>精选推荐</span>
                                                        </h3>
                                                        <span className="text-[11px] font-mono text-muted-foreground bg-muted/40 px-2 py-0.5 rounded-md border border-border/30">
                                                            {directTotalCount} 个视频
                                                        </span>
                                                    </div>
                                                    <div
                                                        className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 min-[1536px]:grid-cols-5! transition-all duration-200"
                                                        style={{ gap: 'var(--density-grid-gap, 1rem)' }}
                                                    >
                                                        {displayedDirectItems.map((item) => (
                                                            <VideoCard key={item.id} item={item} siteConfig={siteData} priority={eagerItemIds.has(item.id)} />
                                                        ))}
                                                    </div>
                                                    {directHasMore && (
                                                        <div className="flex items-center justify-center pt-2">
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    toggleSubCatExpand(`${category.id}-direct`)
                                                                    if (!isDirectExpanded) void loadCategory(category.id)
                                                                }}
                                                                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-border/70 bg-card/60 hover:bg-accent text-xs font-medium text-muted-foreground hover:text-foreground transition-all duration-200 group/expand shadow-2xs hover:border-primary/40 hover:shadow-xs"
                                                                aria-expanded={isDirectExpanded}
                                                            >
                                                                {isDirectExpanded ? (
                                                                    <>
                                                                        <ChevronUp className="w-3.5 h-3.5 text-muted-foreground group-hover/expand:text-primary transition-transform" />
                                                                        <span>收起多余教程</span>
                                                                        <span className="font-mono text-[10px] text-muted-foreground">
                                                                            （保留前 {INITIAL_VISIBLE_PER_SUBCAT} 部）
                                                                        </span>
                                                                    </>
                                                                ) : (
                                                                    <>
                                                                        <ChevronDown className="w-3.5 h-3.5 text-primary group-hover/expand:translate-y-0.5 transition-transform" />
                                                                        <span>展开精选推荐全部教程</span>
                                                                        <span className="font-mono text-[11px] px-1.5 py-0.2 rounded-full bg-primary/10 text-primary font-semibold">
                                                                            +{Math.max(1, directTotalCount - INITIAL_VISIBLE_PER_SUBCAT)} 部
                                                                        </span>
                                                                    </>
                                                                )}
                                                            </button>
                                                            {categoryLoadState[category.id] === 'loading' && (
                                                                <span role="status" className="text-xs text-muted-foreground">加载中…</span>
                                                            )}
                                                            {categoryLoadState[category.id] === 'error' && (
                                                                <button type="button" onClick={() => void loadCategory(category.id)} className="text-xs text-destructive-text underline">加载失败，重试</button>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                                )
                                            })()}
                                            {category.subCategories.map((subCategory) => {
                                                const fullSubItems = fullCatalogRef.current
                                                    ? fullCatalogRef.current.navigationItems.flatMap(c => c.subCategories || []).find(s => s.id === subCategory.id)?.items
                                                    : undefined
                                                let allSubItems = fullSubItems && fullSubItems.length > 0 ? fullSubItems : (subCategory.items || [])
                                                if (durationFilter !== 'all') {
                                                    allSubItems = allSubItems.filter(it => matchesDuration(it.videoConfig?.durationSec))
                                                }
                                                if (platformFilter !== 'all') {
                                                    allSubItems = allSubItems.filter(matchesPlatform)
                                                }
                                                if (sortOrder !== 'default') {
                                                    allSubItems = sortVideoItems(allSubItems)
                                                }
                                                const totalSubCount = subCategory.totalCount ?? allSubItems.length
                                                const isExpanded = !!(Object.hasOwn(expandedSubCats, subCategory.id) && expandedSubCats[subCategory.id]) || activeSubCategoryId === subCategory.id
                                                const displayedItems = isExpanded || allSubItems.length <= INITIAL_VISIBLE_PER_SUBCAT
                                                    ? allSubItems
                                                    : allSubItems.slice(0, INITIAL_VISIBLE_PER_SUBCAT)
                                                const hasMore = (totalSubCount > INITIAL_VISIBLE_PER_SUBCAT || allSubItems.length > INITIAL_VISIBLE_PER_SUBCAT) && activeSubCategoryId !== subCategory.id

                                                return (
                                                    <div key={subCategory.id} id={subCategory.id} className="space-y-3.5">
                                                        <div className="flex items-center justify-between">
                                                            <h3 className="text-sm font-semibold tracking-tight text-foreground/90 flex items-center gap-2">
                                                                <span className="w-1.5 h-3.5 bg-primary/80 rounded-full" />
                                                                <span>{subCategory.title}</span>
                                                                {subCategory.description && (
                                                                    <span className="text-xs text-muted-foreground font-normal hidden md:inline-block ml-1">
                                                                        · {subCategory.description}
                                                                    </span>
                                                                )}
                                                            </h3>
                                                            <span className="text-[11px] font-mono text-muted-foreground bg-muted/40 px-2 py-0.5 rounded-md border border-border/30">
                                                                {totalSubCount} 个视频
                                                            </span>
                                                        </div>
                                                        <div
                                                            className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 min-[1536px]:grid-cols-5! transition-all duration-200"
                                                            style={{ gap: 'var(--density-grid-gap, 1rem)' }}
                                                        >
                                                            {displayedItems.map((item) => (
                                                                <VideoCard key={item.id} item={item} siteConfig={siteData} priority={eagerItemIds.has(item.id)} />
                                                            ))}
                                                        </div>
                                                        {hasMore && (
                                                            <div className="flex items-center justify-center pt-2">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        toggleSubCatExpand(subCategory.id)
                                                                        if (!isExpanded) void loadCategory(category.id)
                                                                    }}
                                                                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-border/70 bg-card/60 hover:bg-accent text-xs font-medium text-muted-foreground hover:text-foreground transition-all duration-200 group/expand shadow-2xs hover:border-primary/40 hover:shadow-xs"
                                                                    aria-expanded={isExpanded}
                                                                >
                                                                    {isExpanded ? (
                                                                        <>
                                                                            <ChevronUp className="w-3.5 h-3.5 text-muted-foreground group-hover/expand:text-primary transition-transform" />
                                                                            <span>收起多余教程</span>
                                                                            <span className="font-mono text-[10px] text-muted-foreground">
                                                                                （保留前 {INITIAL_VISIBLE_PER_SUBCAT} 部）
                                                                            </span>
                                                                        </>
                                                                    ) : (
                                                                        <>
                                                                            <ChevronDown className="w-3.5 h-3.5 text-primary group-hover/expand:translate-y-0.5 transition-transform" />
                                                                            <span>展开此方向全部教程</span>
                                                                            <span className="font-mono text-[11px] px-1.5 py-0.2 rounded-full bg-primary/10 text-primary font-semibold">
                                                                                +{Math.max(1, totalSubCount - INITIAL_VISIBLE_PER_SUBCAT)} 部
                                                                            </span>
                                                                        </>
                                                                    )}
                                                                </button>
                                                                {categoryLoadState[category.id] === 'loading' && (
                                                                    <span role="status" className="text-xs text-muted-foreground">加载中…</span>
                                                                )}
                                                                {categoryLoadState[category.id] === 'error' && (
                                                                    <button type="button" onClick={() => void loadCategory(category.id)} className="text-xs text-destructive-text underline">加载失败，重试</button>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                )
                                            })}

                                        </div>
                                    ) : (
                                        (() => {
                                            const fullCatItems = fullCatalogRef.current
                                                ? fullCatalogRef.current.navigationItems.find(c => c.id === category.id)?.items
                                                : undefined
                                            let allCatItems = fullCatItems && fullCatItems.length > 0 ? fullCatItems : (category.items || [])
                                            if (durationFilter !== 'all') {
                                                allCatItems = allCatItems.filter(it => matchesDuration(it.videoConfig?.durationSec))
                                            }
                                            if (platformFilter !== 'all') {
                                                allCatItems = allCatItems.filter(matchesPlatform)
                                            }
                                            if (sortOrder !== 'default') {
                                                allCatItems = sortVideoItems(allCatItems)
                                            }
                                            const isCatExpanded = !!(Object.hasOwn(expandedSubCats, category.id) && expandedSubCats[category.id])
                                            const displayedCatItems = isCatExpanded || allCatItems.length <= INITIAL_VISIBLE_PER_SUBCAT
                                                ? allCatItems
                                                : allCatItems.slice(0, INITIAL_VISIBLE_PER_SUBCAT)
                                            // 首屏每组只下发 6 条，allCatItems.length 恒 ≤6，只看 length
                                            // 会让直属条目 >6 的分类展开按钮恒消失（2026-12-27 复核回归）。
                                            // 无子分类时 totalCount 即直属可见数（video-count 口径），
                                            // 与子分类 totalSubCount 同路判定，展开走 loadCategory 拉全量。
                                            const totalCatCount = category.totalCount ?? allCatItems.length
                                            const hasMore = totalCatCount > INITIAL_VISIBLE_PER_SUBCAT || allCatItems.length > INITIAL_VISIBLE_PER_SUBCAT

                                            return (
                                                <div className="space-y-3.5">
                                                    <div
                                                        className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 min-[1536px]:grid-cols-5! transition-all duration-200"
                                                        style={{ gap: 'var(--density-grid-gap, 1rem)' }}
                                                    >
                                                        {displayedCatItems.map((item) => (
                                                            <VideoCard key={item.id} item={item} siteConfig={siteData} priority={eagerItemIds.has(item.id)} />
                                                        ))}
                                                    </div>
                                                    {hasMore && (
                                                        <div className="flex items-center justify-center pt-2">
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    toggleSubCatExpand(category.id)
                                                                    if (!isCatExpanded) void loadCategory(category.id)
                                                                }}
                                                                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-border/70 bg-card/60 hover:bg-accent text-xs font-medium text-muted-foreground hover:text-foreground transition-all duration-200 group/expand shadow-2xs hover:border-primary/40 hover:shadow-xs"
                                                                aria-expanded={isCatExpanded}
                                                            >
                                                                {isCatExpanded ? (
                                                                    <>
                                                                        <ChevronUp className="w-3.5 h-3.5 text-muted-foreground group-hover/expand:text-primary transition-transform" />
                                                                        <span>收起多余教程</span>
                                                                    </>
                                                                ) : (
                                                                    <>
                                                                        <ChevronDown className="w-3.5 h-3.5 text-primary group-hover/expand:translate-y-0.5 transition-transform" />
                                                                        <span>展开此分类全部教程</span>
                                                                        <span className="font-mono text-[11px] px-1.5 py-0.2 rounded-full bg-primary/10 text-primary font-semibold">
                                                                            +{Math.max(1, totalCatCount - INITIAL_VISIBLE_PER_SUBCAT)} 部
                                                                        </span>
                                                                    </>
                                                                )}
                                                            </button>
                                                            {categoryLoadState[category.id] === 'loading' && (
                                                                <span role="status" className="text-xs text-muted-foreground">加载中…</span>
                                                            )}
                                                            {categoryLoadState[category.id] === 'error' && (
                                                                <button type="button" onClick={() => void loadCategory(category.id)} className="text-xs text-destructive-text underline">加载失败，重试</button>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            )
                                        })()
                                    )}
                                </section>
                            )
                        })}

                    {/*
                      分类级渐进披露的出口（2026-11-08 P0-2）。
                      只在「全部」模式且确有被折叠的分类时出现；点击后全量渲染，
                      与页面既有的「展开全部 N 个」交互语言一致。
                    */}
                    {!showAllCategories
                        && !activeCategoryId
                        && !hasQuery
                        && visibleCategories.length > INITIAL_VISIBLE_CATEGORIES && (
                            <div className="flex justify-center pt-2">
                                <button
                                    type="button"
                                    onClick={() => setShowAllCategories(true)}
                                    className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-border/70 bg-muted/30 px-4 py-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary cursor-pointer"
                                >
                                    <ChevronDown className="w-3.5 h-3.5" />
                                    <span>展开剩余 {Math.max(0, visibleCategories.length - INITIAL_VISIBLE_CATEGORIES)} 个分类</span>
                                </button>
                            </div>
                        )}
                    {showAllCategories && !activeCategoryId && (
                        <div className="flex justify-center pt-2">
                            <button
                                type="button"
                                onClick={() => setShowAllCategories(false)}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-dashed border-border/70 bg-muted/30 px-4 py-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary cursor-pointer"
                            >
                                <ChevronUp className="w-3.5 h-3.5" />
                                <span>收起其余分类</span>
                            </button>
                        </div>
                    )}
                    </div>
                </div>
            {showHarvestDialog && (
                <VideoAutoHarvestDialog
                    open={showHarvestDialog}
                    onOpenChange={setShowHarvestDialog}
                    onHarvestCompleted={handleHarvestCompleted}
                />
            )}

                {/* 页脚 */}
                <Footer siteInfo={siteData} />
            </main>
        </div>
    )
}

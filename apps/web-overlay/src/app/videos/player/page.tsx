import { Suspense, cache } from 'react'
import { VideoPlayerPageLazy } from './video-player-lazy'
import { Metadata } from 'next/types'
import { getProcessedData } from '@/lib/data-loader'
import type { NavigationData, NavigationSubItem } from '@/types/navigation'
import { getFileContent } from '@/lib/github'
import { loadVideoCatalog } from '@/lib/video-catalog-read'
import { signIcon } from '@/lib/media-proxy'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { clampMetaTitle } from '@/lib/seo/meta-title'

/**
 * NavHub 改动：同 /videos —— 数据改为从中枢异步读取，不可用时回退到构建期基线。
 *（原为 import 构建期静态 JSON）
 */
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

const SITE_PATH = 'src/navsphere/content/site.json'

// 取播放器页数据：视频目录 + 站点配置并行取。
// cache 合并同请求内 generateMetadata 与正文的两次读取（与 /videos
// 列表页同口径）：此前各读一次，目录降级/撕裂时元数据标题与正文
// 可不一致（标题空/通用标题，2026-12-18 P1）。
const getData = cache(async () => {
    const [catalog, siteRaw] = await Promise.all([
        // 与 /videos 列表页同走分片目录读：整包读 videos.json（7MB+）
        // 在静态/缓存上下文里取不到会退到构建期基线，基线不含刚写入的
        // 新条目，locateInitial 按 ?id= 查不到就回落旧视频（2026-12-09
        // CI 实证：列表页有种子卡片、player 仍选 harvest 视频）。分片读
        // 与列表页同源同口径，选片与列表永远一致。
        loadVideoCatalog(),
        getFileContent(SITE_PATH),
    ])
    const videosRaw = catalog.data
    return getProcessedData(videosRaw as never, siteRaw as never)
})

/**
 * 服务端按 ?id= 定位目标视频与所属分类：只下发这一条完整条目（含 videoConfig），
 * 不再把整棵导航树塞进 RSC flight。
 *
 * 带了 ?id= 却查不到时绝不静默回退第一条（fullscan-1211 M5：旧链接/已下架
 * 视频会悄悄播另一条，URL 还留着旧 id，用户以为播错了）——返回 notFound
 * 让页面明确告知；只有无 id 时才回退第一条（播放器裸入口的既有语义）。
 */
function locateInitial(navigationData: NavigationData, requestedId?: string): {
    initialVideo: NavigationSubItem | null
    initialCategoryId?: string
    initialSubCategoryId?: string
    notFound?: boolean
} {
    const categories = navigationData.navigationItems || []
    if (requestedId) {
        for (const cat of categories) {
            const direct = (cat.items || []).find((it) => it.id === requestedId && it.videoConfig)
            if (direct) return { initialVideo: direct, initialCategoryId: cat.id }
            for (const sub of cat.subCategories || []) {
                const found = (sub.items || []).find((it) => it.id === requestedId && it.videoConfig)
                if (found) return { initialVideo: found, initialCategoryId: cat.id, initialSubCategoryId: sub.id }
            }
        }
        return { initialVideo: null, notFound: true }
    }
    for (const cat of categories) {
        const direct = (cat.items || []).find((it) => it.videoConfig)
        if (direct) return { initialVideo: direct, initialCategoryId: cat.id }
        for (const sub of cat.subCategories || []) {
            const found = (sub.items || []).find((it) => it.videoConfig)
            if (found) return { initialVideo: found, initialCategoryId: cat.id, initialSubCategoryId: sub.id }
        }
    }
    return { initialVideo: null }
}

// 视频播放器页元信息（不收录）：按 ?id= 取当前视频标题，
// 分享/收藏时能分清是哪条视频（L8：此前恒为通用「视频播放器」）。
export async function generateMetadata({
    searchParams,
}: {
    searchParams?: Promise<{ id?: string }>
}): Promise<Metadata> {
    const { navigationData, siteData } = await getData()
    const requestedId = (await searchParams)?.id
    const { initialVideo, notFound } = locateInitial(navigationData, requestedId)

    // 只写页面名：根 layout 的 title.template 会统一追加站点名
    // 元信息不用 icon，无需 signIcon 预签（预签在 VideoPlayerBody 下发前做）
    // 标题 trim 后为空（数据缺标题）回退通用名，绝不下发空标题
    const title = initialVideo?.title?.trim() ? initialVideo.title.trim() : notFound ? '视频找不到了' : '视频播放器'
    const description = initialVideo?.description?.trim()
        ? initialVideo.description.trim().slice(0, 160)
        : '视频播放中心'

    return {
        title: clampMetaTitle(title),
        description,
        keywords: 'Bilibili, YouTube, Videos, Player',
        robots: { index: false, follow: true },
        // 分享卡（战略轮次48，#844）：此前无 openGraph/twitter，微信/X 等
        // 只能猜标题乱抓图。经工厂补齐 og/twitter 同源标题描述+默认大图。
        // 口径：noindex 页不写跨页 canonical（与 noindex 冲突信号，Google
        // 口径见轮次48报告），og:url 自指被分享的 player 地址；可索引
        // 详情页仍是 /videos/v/[id]，收录分工不变。
        ...(await pageShareMetadata({
            url: requestedId
                ? `/videos/player?id=${encodeURIComponent(requestedId)}`
                : '/videos/player',
            title,
            description,
        })),
        icons: {
            icon: siteData.appearance.favicon,
        },
    }
}

/**
 * 视频播放器路由页：按 ?id= 定位初始视频与分类。
 *
 * 数据来源：getData + locateInitial（按 id 定位视频）。
 */
export default function VideoPlayerRoute({
    searchParams,
}: {
    searchParams?: Promise<{ id?: string }>
}) {
    return (
        <Suspense fallback={null}>
            <VideoPlayerBody searchParams={searchParams} />
        </Suspense>
    )
}

async function VideoPlayerBody({
    searchParams,
}: {
    searchParams?: Promise<{ id?: string }>
}) {
    const { navigationData, siteData } = await getData()
    const requestedId = (await searchParams)?.id
    const { initialVideo: rawInitialVideo, initialCategoryId, initialSubCategoryId, notFound } = locateInitial(navigationData, requestedId)
    const initialVideo = rawInitialVideo ? signIcon(rawInitialVideo) : null
    const faviconUrl = siteData?.appearance?.favicon ?? ''

    // 单一地标：找不到与正常播放互斥分支共用同一个 main（跳过链接恒有落点）
    return (
        <main id="main-content" className={notFound ? 'mx-auto max-w-2xl px-4 py-16 text-center' : undefined}>
            {notFound ? (
                <>
                    <h1 className="text-xl font-semibold">这个视频找不到了</h1>
                    <p className="mt-3 text-sm text-muted-foreground">
                        链接里的视频可能已下架或地址有误。回视频库挑一条继续看吧。
                    </p>
                    <p className="mt-6">
                        <a href="/videos" className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
                            回视频库
                        </a>
                    </p>
                </>
            ) : (
                <VideoPlayerPageLazy
                    initialVideo={initialVideo}
                    faviconUrl={faviconUrl}
                    initialCategoryId={initialCategoryId}
                    initialSubCategoryId={initialSubCategoryId}
                />
            )}
        </main>
    )
}

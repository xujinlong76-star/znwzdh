import type { SiteConfig, SiteInfo } from '@/types/site'
import type { NavigationData, NavigationDataRaw, NavigationItem, NavigationSubItem, NavigationSubItemRaw, VideoConfig, VideoPlatformType } from '@/types/navigation'
import { VIDEO_PLATFORM_REGISTRY } from '@/lib/video-platform-registry'

/**
 * 处理单条站点原始数据：主题与链接打开方式只认白名单值，非法值回退默认值（system / _blank）。
 * @param siteDataRaw 站点原始数据
 * @returns 规范化后的站点配置
 */
export function processSiteData(siteDataRaw: SiteInfo): SiteConfig {
    return {
        ...siteDataRaw,
        appearance: {
            ...siteDataRaw.appearance,
            theme: (siteDataRaw.appearance?.theme === 'light' ||
                siteDataRaw.appearance?.theme === 'dark' ||
                siteDataRaw.appearance?.theme === 'system')
                ? siteDataRaw.appearance.theme
                : 'system'
        },
        navigation: {
            linkTarget: (siteDataRaw.navigation?.linkTarget === '_blank' ||
                siteDataRaw.navigation?.linkTarget === '_self')
                ? siteDataRaw.navigation.linkTarget
                : '_blank'
        }
    } as SiteConfig
}

/**
 * 处理单个导航子项：视频类型透传注册表内平台，注册表外/缺失记 custom
 * （此前非 bilibili/youtube 一律改写 bilibili，会把外站视频标成 B 站
 * 并生成错误嵌入地址）；缺省字段直接省略不写 undefined，避免首屏 payload 膨胀。
 * @param item 导航子项原始数据
 * @returns 规范化后的导航子项
 */
export function processNavigationSubItem(item: NavigationSubItemRaw): NavigationSubItem {
    let videoConfig: VideoConfig | undefined = undefined

    if (item.videoConfig) {
        const rawType = item.videoConfig.type
        const validType: VideoPlatformType =
            rawType && Object.hasOwn(VIDEO_PLATFORM_REGISTRY, rawType) ? (rawType as VideoPlatformType) : 'custom'

        videoConfig = {
            type: validType,
            videoId: item.videoConfig.videoId,
            bvid: item.videoConfig.bvid,
            aid: item.videoConfig.aid,
            cid: item.videoConfig.cid,
            p: item.videoConfig.p,
            author: item.videoConfig.author,
            authorUrl: item.videoConfig.authorUrl,
            durationSec: item.videoConfig.durationSec,
            publishedAt: item.videoConfig.publishedAt,
            harvestedAt: item.videoConfig.harvestedAt,
            lastVerifiedAt: item.videoConfig.lastVerifiedAt,
            qualityScore: item.videoConfig.qualityScore,
            freshnessScore: item.videoConfig.freshnessScore,
            sourceType: item.videoConfig.sourceType,
            trendKeyword: item.videoConfig.trendKeyword,
            pinned: item.videoConfig.pinned,
            healthStatus: item.videoConfig.healthStatus,
            stats: item.videoConfig.stats,
            chapters: item.videoConfig.chapters,
            mirrors: item.videoConfig.mirrors,
            danmaku: item.videoConfig.danmaku,
            transcript: item.videoConfig.transcript,
        }
    }

    /**
     * 首屏 payload 瘦身（2026-12-01 实测，首页 RSC 2,296KB → 1,483KB，-35%）：
     *
     * React Flight 对**显式写出的 undefined 字段**会序列化成 `"key":"$undefined"`
     * （11–25 字节/条），而 4,823 条站点里这些键几乎全为空：
     *   useDefaultIcon / videoConfig / health 三键合计 ~410KB
     *   hubId === id 的重复副本（两个 36 位 UUID）~183KB
     *   enabled: true（默认值）~68KB
     * 三者对消费方都没有信息量：`!== false`、truthy、`hubId ?? id` 都已把
     * 「缺省」当「默认」，所以这里改成**缺省即省略**，不再写 undefined。
     * 渲染逻辑不变：卡片、速览弹窗、筛选读到的值与改动前一致。
     */
    const processed: NavigationSubItem = {
        id: item.id,
        title: item.title,
        href: item.href,
    }
    // 2026-10-21 放行 tags：navigation.json 的条目一直带着（导航站自己的
    // taxonomy），此前白名单裁掉它，首页 rich 卡片 #tag 芯片永远没数据。
    if (item.description !== undefined) processed.description = item.description
    if (item.icon !== undefined) processed.icon = item.icon
    if (item.tags !== undefined) processed.tags = item.tags
    /**
     * 透传巡检健康状态：此前白名单把它裁掉，速览弹窗的健康提示
     * （site-peek-dialog.tsx）永远看不到 health；卡片上的死链徽标
     * 已于 2026-11-12 移除，不再消费本字段（见 dead-link.ts 文件头）。
     * 首屏瘦身（2026-11-25 实测）：4823 条站点记录里每条都带一个全空的
     * health 对象，合计 527KB。siteHealthState() 对 lastCheckedAt 为空的
     * 输入直接返回 null，所以「未巡检」等价于「不存在」。
     */
    if (item.health?.lastCheckedAt) {
        // A-12 紧凑投影（2026-12-11 量测）：全量透传时每条 health ~128B，
        // error/redirectTo/latencyMs 的 null 占位约 35B/条。消费方
        // （siteHealthState/siteHealthTitle/isBotBlockedHealthRecord）对
        // null 与缺省等价；error 只在失败站有信息量（反爬判定），
        // redirectTo 只在非空时有意义——其余省略，结论不变。
        const h = item.health
        const compact: NonNullable<NavigationSubItem['health']> = {
            lastCheckedAt: h.lastCheckedAt,
        }
        if (typeof h.ok === 'boolean') compact.ok = h.ok
        if (h.httpStatus != null) compact.httpStatus = h.httpStatus
        if (h.latencyMs != null) compact.latencyMs = h.latencyMs
        if (h.ok === false && h.error) compact.error = h.error
        if (h.redirectTo) compact.redirectTo = h.redirectTo
        processed.health = compact
    }
    // 透传中枢站点 id：hubId = id（情况一，W1 实测）时不再重复写一份 36 位
    // UUID，消费方按 `hubId ?? id` 取；只有真出现「不同 id」时才带上。
    if (item.hubId && item.hubId !== item.id) processed.hubId = item.hubId
    if (item.enabled === false) processed.enabled = false
    if (item.useDefaultIcon !== undefined) processed.useDefaultIcon = item.useDefaultIcon
    if (videoConfig) processed.videoConfig = videoConfig
    return processed
}

/**
 * 处理整份导航原始数据：递归处理各分类及其子分类下的全部子项。
 * @param navigationDataRaw 导航原始数据
 * @returns 规范化后的导航数据
 */
export function processNavigationData(navigationDataRaw: NavigationDataRaw): NavigationData {
    const processedItems = navigationDataRaw.navigationItems.map(category => ({
        ...category,
        harvestPolicy: category.harvestPolicy,
        items: category.items?.map(processNavigationSubItem),
        subCategories: category.subCategories?.map(sub => ({
            ...sub,
            harvestPolicy: sub.harvestPolicy,
            items: sub.items?.map(processNavigationSubItem)
        }))
    }))

    return {
        navigationItems: processedItems as NavigationItem[],
        replacementHistory: navigationDataRaw.replacementHistory,
    }
}

/**
 * 按 enabled 字段过滤导航数据：分类、子分类、子项中 enabled 为 false 的一律剔除（缺省视为启用）。
 * @param navigationData 待过滤的导航数据
 * @returns 只含启用项的导航数据
 */
export function filterNavigationData(navigationData: NavigationData): NavigationData {
    const filteredItems = navigationData.navigationItems
        .filter(category => category.enabled !== false)
        .map(category => {
            const filteredSubCategories = category.subCategories
                ? category.subCategories
                    .filter((sub) => sub.enabled !== false)
                    .map((sub) => ({
                        ...sub,
                        items: sub.items?.filter((item) => item.enabled !== false)
                    }))
                : undefined

            return {
                ...category,
                items: category.items?.filter((item) => item.enabled !== false),
                subCategories: filteredSubCategories
            }
        }) as NavigationItem[]

    return {
        navigationItems: filteredItems,
        replacementHistory: navigationData.replacementHistory,
    }
}

/**
 * 一站式取处理后的数据：先规范化站点与导航数据，再过滤掉未启用项。
 * @param navigationDataRaw 导航原始数据
 * @param siteDataRaw 站点原始数据
 * @returns 处理后的站点配置与导航数据
 */
export function getProcessedData(navigationDataRaw: NavigationDataRaw, siteDataRaw: SiteInfo) {
    const siteData = processSiteData(siteDataRaw)
    const processedNavigationData = processNavigationData(navigationDataRaw)
    const navigationData = filterNavigationData(processedNavigationData)

    return {
        siteData,
        navigationData
    }
}

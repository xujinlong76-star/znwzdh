import type { SiteConfig, SiteInfo } from '@/types/site'
import type { NavigationData, NavigationDataRaw, NavigationItem, NavigationItemRaw, NavigationSubItem, NavigationSubItemRaw, VideoConfig } from '@/types/navigation'

/**
 * 处理单条站点原始数据：主题与链接打开方式只认白名单值，非法值回退默认值（system / _blank）。
 * @param siteDataRaw 站点原始数据
 * @returns 规范化后的站点配置
 */
export function processSiteData(siteDataRaw: SiteInfo): SiteConfig {
    // 中枢/文档形状异常时降级为默认配置，不能让首页 SSR 因 null.appearance 抛错。
    const raw = (siteDataRaw && typeof siteDataRaw === 'object' ? siteDataRaw : {}) as Partial<SiteInfo>
    return {
        ...raw,
        appearance: {
            ...raw.appearance,
            theme: (raw.appearance?.theme === 'light' ||
                raw.appearance?.theme === 'dark' ||
                raw.appearance?.theme === 'system')
                ? raw.appearance.theme
                : 'system'
        },
        navigation: {
            linkTarget: (raw.navigation?.linkTarget === '_blank' ||
                raw.navigation?.linkTarget === '_self')
                ? raw.navigation.linkTarget
                : '_blank'
        }
    } as SiteConfig
}

/**
 * 处理单个导航子项：视频类型只认 bilibili/youtube（非法回退 bilibili），缺省字段直接省略不写 undefined，避免首屏 payload 膨胀。
 * @param item 导航子项原始数据
 * @returns 规范化后的导航子项
 */
export function processNavigationSubItem(item: NavigationSubItemRaw): NavigationSubItem {
    let videoConfig: VideoConfig | undefined = undefined

    if (item.videoConfig) {
        const validType = (item.videoConfig.type === 'bilibili' || item.videoConfig.type === 'youtube')
            ? item.videoConfig.type as 'bilibili' | 'youtube'
            : 'bilibili' // default fallback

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
    if (item.health?.lastCheckedAt) processed.health = item.health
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
    // 部署版本错位/脏行只丢坏节点：navigationItems 非数组或含 null 时
    // 降级为空/跳过，不能让首页在 .map/category.items 上整页抛错。
    const rawCategories = Array.isArray(navigationDataRaw?.navigationItems)
        ? navigationDataRaw.navigationItems
        : []
    const processedItems = rawCategories
        .filter((category): category is NavigationItemRaw => Boolean(category) && typeof category === 'object')
        .map(category => ({
            ...category,
            harvestPolicy: category.harvestPolicy,
            items: Array.isArray(category.items)
                ? category.items
                    .filter((item): item is NavigationSubItemRaw => Boolean(item) && typeof item === 'object')
                    .map(processNavigationSubItem)
                : undefined,
            subCategories: Array.isArray(category.subCategories)
                ? category.subCategories
                    .filter(sub => Boolean(sub) && typeof sub === 'object')
                    .map(sub => ({
                        ...sub,
                        harvestPolicy: sub.harvestPolicy,
                        items: Array.isArray(sub.items)
                            ? sub.items
                                .filter((item): item is NavigationSubItemRaw => Boolean(item) && typeof item === 'object')
                                .map(processNavigationSubItem)
                            : undefined
                    }))
                : undefined
        }))

    return {
        navigationItems: processedItems as NavigationItem[],
        replacementHistory: navigationDataRaw?.replacementHistory,
    }
}

/**
 * 按 enabled 字段过滤导航数据：分类、子分类、子项中 enabled 为 false 的一律剔除（缺省视为启用）。
 * @param navigationData 待过滤的导航数据
 * @returns 只含启用项的导航数据
 */
export function filterNavigationData(navigationData: NavigationData): NavigationData {
    const rawItems = Array.isArray(navigationData?.navigationItems) ? navigationData.navigationItems : []
    const filteredItems = rawItems
        .filter(category => Boolean(category) && typeof category === 'object' && category.enabled !== false)
        .map(category => {
            const filteredSubCategories = Array.isArray(category.subCategories)
                ? category.subCategories
                    .filter((sub) => Boolean(sub) && typeof sub === 'object' && sub.enabled !== false)
                    .map((sub) => ({
                        ...sub,
                        items: Array.isArray(sub.items)
                            ? sub.items.filter((item) => Boolean(item) && typeof item === 'object' && item.enabled !== false)
                            : undefined
                    }))
                : undefined

            return {
                ...category,
                items: Array.isArray(category.items)
                    ? category.items.filter((item) => Boolean(item) && typeof item === 'object' && item.enabled !== false)
                    : undefined,
                subCategories: filteredSubCategories
            }
        }) as NavigationItem[]

    return {
        navigationItems: filteredItems,
        replacementHistory: navigationData?.replacementHistory,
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

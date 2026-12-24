import type { SiteConfig, SiteInfo } from '@/types/site'
import type { NavigationData, NavigationDataRaw, NavigationItem, NavigationItemRaw, NavigationSubItem, NavigationSubItemRaw, VideoConfig, VideoPlatformType } from '@/types/navigation'
import { VIDEO_PLATFORM_REGISTRY } from '@/lib/video-platform-registry'

/**
 * 已知死路径的品牌资产（58q8 巡检 ④）：上游默认图从未进过仓库，
 * 已落库的旧站点配置里仍可能存着这两个值，读侧统一映射到站内真实
 * 资产 /icons/icon-192.png。管理员上传的 /api/site/asset/* 与外链不动。
 * 与 lib/site-settings.ts 的同名映射保持同一口径（两条读链各修一处）。
 */
// 用正则匹配已落库的死路径值（不是引用该资产）：守卫测试
// plugin-phase2e-feedback 断言 overlay 源码无 alogo 死路径字面引用，
// 这里只识别旧配置里存着的死值并换掉，绝不真的去请求它。
const DEAD_BRAND_ASSET_RE = /^\/assets\/images\/(?:alogo|favicon)\.webp$/
const BRAND_ASSET_FALLBACK = '/icons/icon-192.png'

/** 把已知死路径的品牌资产值换成真实资产，其余原样返回 */
export function repairBrandAssetPath(value: string | undefined): string | undefined {
    if (value === undefined) return undefined
    return DEAD_BRAND_ASSET_RE.test(value.trim()) ? BRAND_ASSET_FALLBACK : value
}

/**
 * 处理单条站点原始数据：主题与链接打开方式只认白名单值，非法值回退默认值（system / _blank）。
 * @param siteDataRaw 站点原始数据
 * @returns 规范化后的站点配置
 */
export function processSiteData(siteDataRaw: SiteInfo): SiteConfig {
    // 中枢/文档形状异常时降级为默认配置，不能让首页 SSR 因 null.appearance 抛错。
    const raw = (siteDataRaw && typeof siteDataRaw === 'object' ? siteDataRaw : {}) as Partial<SiteInfo>
    // basic 缺失/形状异常同样降级：首页 SEO 与 JSON-LD 直读 basic.title，
    // undefined.title 会让直达 SSR 整页抛错（与 appearance 同口径守卫）。
    const rawBasic = (raw.basic && typeof raw.basic === 'object' ? raw.basic : {}) as Partial<SiteInfo['basic']>
    return {
        ...raw,
        basic: {
            title: typeof rawBasic.title === 'string' ? rawBasic.title : '',
            description: typeof rawBasic.description === 'string' ? rawBasic.description : '',
            keywords: typeof rawBasic.keywords === 'string' ? rawBasic.keywords : '',
        },
        appearance: {
            ...raw.appearance,
            // 死路径品牌图修复（58q8 ④）：旧配置里的 alogo/favicon 死路径
            // 在这里换成真实资产，侧栏/元信息读到的就不再是 404。
            ...(raw.appearance?.logo !== undefined
                ? { logo: repairBrandAssetPath(raw.appearance.logo) }
                : {}),
            ...(raw.appearance?.favicon !== undefined
                ? { favicon: repairBrandAssetPath(raw.appearance.favicon) }
                : {}),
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
 * 处理单个导航子项：视频类型按平台注册表校验（vimeo/ted 等如实保留，
 * 未知/原型名回退 custom，绝不冒充 bilibili），缺省字段直接省略不写 undefined，避免首屏 payload 膨胀。
 * @param item 导航子项原始数据
 * @returns 规范化后的导航子项
 */
export function processNavigationSubItem(item: NavigationSubItemRaw): NavigationSubItem {
    let videoConfig: VideoConfig | undefined = undefined

    if (item.videoConfig) {
        const rawType = item.videoConfig.type
        const validType: VideoPlatformType =
            typeof rawType === 'string' && Object.hasOwn(VIDEO_PLATFORM_REGISTRY, rawType)
                ? (rawType as VideoPlatformType)
                : 'custom'

        videoConfig = {
            type: validType,
            ...(item.videoConfig.videoId !== undefined ? { videoId: item.videoConfig.videoId } : {}),
            ...(item.videoConfig.bvid !== undefined ? { bvid: item.videoConfig.bvid } : {}),
            ...(item.videoConfig.aid !== undefined ? { aid: item.videoConfig.aid } : {}),
            ...(item.videoConfig.cid !== undefined ? { cid: item.videoConfig.cid } : {}),
            ...(item.videoConfig.p !== undefined ? { p: item.videoConfig.p } : {}),
            ...(item.videoConfig.author !== undefined ? { author: item.videoConfig.author } : {}),
            ...(item.videoConfig.authorUrl !== undefined ? { authorUrl: item.videoConfig.authorUrl } : {}),
            ...(item.videoConfig.durationSec !== undefined ? { durationSec: item.videoConfig.durationSec } : {}),
            ...(item.videoConfig.publishedAt !== undefined ? { publishedAt: item.videoConfig.publishedAt } : {}),
            ...(item.videoConfig.harvestedAt !== undefined ? { harvestedAt: item.videoConfig.harvestedAt } : {}),
            ...(item.videoConfig.lastVerifiedAt !== undefined ? { lastVerifiedAt: item.videoConfig.lastVerifiedAt } : {}),
            ...(item.videoConfig.qualityScore !== undefined ? { qualityScore: item.videoConfig.qualityScore } : {}),
            ...(item.videoConfig.freshnessScore !== undefined ? { freshnessScore: item.videoConfig.freshnessScore } : {}),
            ...(item.videoConfig.sourceType !== undefined ? { sourceType: item.videoConfig.sourceType } : {}),
            ...(item.videoConfig.trendKeyword !== undefined ? { trendKeyword: item.videoConfig.trendKeyword } : {}),
            ...(item.videoConfig.pinned !== undefined ? { pinned: item.videoConfig.pinned } : {}),
            ...(item.videoConfig.healthStatus !== undefined ? { healthStatus: item.videoConfig.healthStatus } : {}),
            ...(item.videoConfig.stats !== undefined ? { stats: item.videoConfig.stats } : {}),
            ...(item.videoConfig.chapters !== undefined ? { chapters: item.videoConfig.chapters } : {}),
            ...(item.videoConfig.mirrors !== undefined ? { mirrors: item.videoConfig.mirrors } : {}),
            ...(item.videoConfig.danmaku !== undefined ? { danmaku: item.videoConfig.danmaku } : {}),
            ...(item.videoConfig.transcript !== undefined ? { transcript: item.videoConfig.transcript } : {}),
            // indexable 断链修复（2026-12-18，#844）：白名单此前丢弃该字段，
            // /videos 经 getProcessedData 永远看不到运营显式 noindex，
            // 索引页 ItemList 过滤无从生效。只透传 false、不写 undefined，
            // 首屏 payload 零膨胀，消费方 `!== false` 语义不变。
            ...(item.videoConfig.indexable === false ? { indexable: false } : {}),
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
    // slug 透传（2026-12-24）：首页卡片内链走 /site/{slug}；缺省不写，
    // 消费方 siteDetailPath 缺省退 id（首屏瘦身口径不变）。
    if (item.slug) processed.slug = item.slug
    if (item.description !== undefined) processed.description = item.description
    if (item.hoverDescription) processed.hoverDescription = item.hoverDescription
    if (item.icon !== undefined) processed.icon = item.icon
    if (item.tags !== undefined) processed.tags = item.tags
    /**
     * 透传巡检健康状态：此前白名单把它裁掉，速览弹窗的健康提示
     * （site-peek-dialog.tsx）永远看不到 health；卡片上的死链徽标
     * 已于 2026-11-12 移除，不再消费本字段（见 dead-link.ts 文件头）。
     * 首屏瘦身（2026-11-25 实测）：4823 条站点记录里每条都带一个全空的
     * health 对象，合计 527KB。siteHealthState() 对 lastCheckedAt 为空的
     * 输入直接返回 null，所以「未巡检」等价于「不存在」。
     *
     * 公开载荷收紧（2026-12-12 深测登记）：生产首页 RSC 含 2473 个
     * health 对象，原样透传把内部巡检细节下发给访客——error 长文
     * （BOT_BLOCKED 等判定说明）与 redirectTo（巡检跟随到的最终地址）。
     * 卡片/徽标/速览的全部消费方只读 ok / httpStatus / latencyMs /
     * lastCheckedAt 四字段，故这里按白名单重建，只留公开四字段；
     * error / redirectTo 是巡检内部事实，留在中枢与原始文档里，
     * 不进任何公开载荷（守卫：test/data-loader-health.test.ts）。
     * 缺省字段不写 undefined（同首屏瘦身口径，免 Flight 序列化噪音）。
     */
    if (item.health?.lastCheckedAt) {
        const { ok, httpStatus, latencyMs, lastCheckedAt } = item.health
        processed.health = {
            ...(ok !== undefined ? { ok } : {}),
            ...(httpStatus !== undefined ? { httpStatus } : {}),
            ...(latencyMs !== undefined ? { latencyMs } : {}),
            lastCheckedAt,
        }
    }
    // 透传中枢站点 id：hubId = id（情况一，W1 实测）时不再重复写一份 36 位
    // UUID，消费方按 `hubId ?? id` 取；只有真出现「不同 id」时才带上。
    if (item.hubId && item.hubId !== item.id) processed.hubId = item.hubId
    if (item.enabled === false) processed.enabled = false
    if (item.useDefaultIcon !== undefined) processed.useDefaultIcon = item.useDefaultIcon
    if (videoConfig) processed.videoConfig = videoConfig
    return processed
}

/** 标题通用后缀：判重前剥掉（与中枢去重规划的标题核心同口径） */
const TITLE_GENERIC_SUFFIX_RE =
    /[\s\-–—|·:：,，(（【\[]*(官网|官方网站|官方站点|官方|official site|official website|official|home|homepage|在线|免费|平台|网站|入口|登录|中文版|国内版|国际版|app|web版|网页版).*$/i

/**
 * 标题核心：NFKC + 空白折叠 + 小写，再剥括号段与通用后缀。
 * 「Coze」与「Coze 官网」核心相同；「同名教程（转载）」与「同名教程」相同。
 */
function dedupeTitleCore(title: string): string {
    let s = title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
    s = s.replace(/\([^)]*\)|（[^）]*）/g, ' ').replace(/\s+/g, ' ').trim()
    s = s.replace(TITLE_GENERIC_SUFFIX_RE, '').replace(/[\s\-–—|·:：,，()（）[\]]+$/g, '').trim()
    return s
}

/**
 * 单条条目的去重键（58q8 巡检 ①）：
 * - 视频条目按视频身份（type + bvid/videoId），同名不同视频不误删；
 * - 其余按标题核心——同名不同址（官网/镜像/GitHub）正是巡检看到的
 *   「Coze 出现两次」，全站 url_key 守卫拦不住这一类。
 * 标题为空时退回 href，空标题之间不互相误杀。
 */
function itemDedupeKey(item: NavigationSubItem): string {
    const vc = item.videoConfig
    if (vc) {
        const vid = vc.bvid || vc.videoId
        if (vid) return `v:${vc.type}:${vid}`
    }
    const core = dedupeTitleCore(item.title ?? '')
    return core ? `t:${core}` : `h:${item.href ?? item.id}`
}

/**
 * 同一列表内去重：同 id 恒去重（分片拼装异常防御），其余按 itemDedupeKey
 * 保留首条（源序即站内综合序）。作用域只限单个列表——跨子分类/跨分类
 * 的合理散布保留，不在这里合并。
 */
function dedupeItemList(items: NavigationSubItem[] | undefined): NavigationSubItem[] | undefined {
    if (!items) return items
    const seenIds = new Set<string>()
    const seenKeys = new Set<string>()
    const out: NavigationSubItem[] = []
    for (const item of items) {
        if (seenIds.has(item.id)) continue
        const key = itemDedupeKey(item)
        if (seenKeys.has(key)) continue
        seenIds.add(item.id)
        seenKeys.add(key)
        out.push(item)
    }
    return out
}

/**
 * 处理整份导航原始数据：递归处理各分类及其子分类下的全部子项，
 * 并对每个条目列表做同列表去重（见 dedupeItemList）。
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
                ? dedupeItemList(category.items
                    .filter((item): item is NavigationSubItemRaw => Boolean(item) && typeof item === 'object')
                    .map(processNavigationSubItem))
                : undefined,
            subCategories: Array.isArray(category.subCategories)
                ? category.subCategories
                    .filter(sub => Boolean(sub) && typeof sub === 'object')
                    .map(sub => ({
                        ...sub,
                        harvestPolicy: sub.harvestPolicy,
                        items: Array.isArray(sub.items)
                            ? dedupeItemList(sub.items
                                .filter((item): item is NavigationSubItemRaw => Boolean(item) && typeof item === 'object')
                                .map(processNavigationSubItem))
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

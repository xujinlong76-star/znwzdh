import { cacheLife, cacheTag } from 'next/cache'
import { getFileContent } from '@/lib/github'
import { hubGetDetailed } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { configuredSiteOrigin, siteOrigin } from '@/lib/seo/origin'
import { normalizeBrandName } from '@/lib/seo/metadata'
import { buildSiteFeedXml } from '@/lib/seo/feed'
import { feedLastGood } from '@/lib/seo/feed-last-good'
import { feedBuildError, feedErrorReason, logFeedDegraded, logFeedOriginFromHeader } from '@/lib/seo/feed-log'
import type { HubSite } from '@/lib/navhub-api/types';

/**
 * RSS 2.0：最新收录站点（`/api/rank/new`，与 /hot 新品榜同源）。
 *
 * 为什么放 Route Handler：feed 不是页面，不该进路由树参与布局与 metadata；
 * 纯文本响应也没必要走 RSC 渲染。
 *
 * `revalidate=3600`：feed 是聚合器高频轮询对象，一小时粒度足够；Data Cache
 * 让轮询不再每次打穿中枢。`siteOrigin()` 在配置了 NAVHUB_SITE_URL 时纯静态，
 * 未配置才回退请求头（此时路由退化为动态，可接受）。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

const SITE_PATH = 'src/navsphere/content/site.json'
const FEED_LIMIT = 50

type SiteConfig = { basic?: { title?: string; description?: string } }

/**
 * RSS 订阅 feed：输出最新上架站点列表。
 *
 * 数据来源：中枢 /api/rank/new（最新站点）+ site.json（标题与描述）；
 * 无 origin 时返回 503 可重试。
 */
export async function GET() {
  // origin 解析必须在 try 内：生产环境 NAVHUB_SITE_URL 非法/非公网时
  // siteOrigin() 会抛错，裸奔在 try 外会把可重试的 503 变成 500
  // （2026-12-25 代码审计，#844）。
  let origin: string | null
  let originInvalid = false
  try {
    origin = await siteOrigin()
  } catch (err) {
    originInvalid = true
    // 降级日志（F1）：env 配了但非法/非公网与请求头推导失败必须可分辨；
    // detail 只带 err.name，env 值本身不进日志。
    logFeedDegraded({
      route: '/feed.xml',
      reason: 'origin_invalid',
      served: '503',
      detail: err instanceof Error ? err.name : typeof err,
    })
    origin = null
  }
  if (!origin) {
    if (!originInvalid) {
      logFeedDegraded({ route: '/feed.xml', reason: 'origin_unavailable', served: '503' })
    }
    // 没有 origin 就拼不出绝对链接；给聚合器一个可重试的明确信号
    return new Response('feed origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }

  // origin 口径统一到 configured-only 有硬门（须先确认生产 NAVHUB_SITE_URL
  // 已配，F1 方案 §五.2）；未确认前保留请求头兜底，只留 warn 让运维发现
  // env 未配。configuredSiteOrigin 抛错说明 env 配了但非法——此时 siteOrigin
  // 已在上方抛错转 503，走不到这里，catch 只是防御。
  try {
    if (!configuredSiteOrigin()) logFeedOriginFromHeader('/feed.xml')
  } catch {
    // 防御分支：不因 warn 判定失败影响 feed 本身
  }

  let xml: string
  try {
    xml = await buildFeedXml(origin)
    feedLastGood.set(origin, xml)
  } catch (err) {
    // 取数失败/空集：先回 last-good 旧版 200（与主 sitemap 同纪律），
    // 绝不把「全站无内容」版 feed 交给聚合器；无快照才 503 可重试。
    // 旧版只给 300s s-maxage，中枢恢复后下一轮轮询即换新版。
    // 降级每请求一行结构化日志（F1）：reason 区分超时/限流/5xx/空集，
    // 回旧版时带 snapshot_age_ms 看得出快照多旧。
    const stale = feedLastGood.get(origin)
    logFeedDegraded({
      route: '/feed.xml',
      ...feedErrorReason(err),
      served: stale ? 'last_good' : '503',
      ...(stale ? { snapshot_age_ms: Date.now() - stale.storedAt } : {}),
      origin,
    })
    if (stale) {
      return new Response(stale.xml, {
        headers: {
          'content-type': 'application/rss+xml; charset=utf-8',
          'cache-control': 'public, s-maxage=300, stale-while-revalidate=86400',
          'x-feed-cache': 'stale-if-error',
          'x-feed-cached-at': new Date(stale.storedAt).toISOString(),
        },
      })
    }
    return new Response('feed temporarily unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }
  return new Response(xml, {
    headers: {
      'content-type': 'application/rss+xml; charset=utf-8',
      'cache-control': 'public, s-maxage=3600, stale-while-revalidate=86400',
    },
  })
}

/**
 * feed 正文一小时一档（原段级 revalidate=3600 的等价物）：'use cache' 包住
 * 取数+拼 XML，聚合器高频轮询不再每次打穿中枢；lastBuildDate 取缓存填充
 * 时刻（语义即「本份 feed 的构建时间」）。origin 在缓存外解析后以参数传入
 * （请求头兜底不许进缓存作用域）。
 */
async function buildFeedXml(origin: string): Promise<string> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  cacheTag(HUB_CACHE_TAG)
  const [rankRes, siteConfig] = await Promise.all([
    hubGetDetailed<{ hits: Array<{ site: HubSite }> }>('/api/rank/new?limit=' + FEED_LIMIT, 0),
    getFileContent<SiteConfig>(SITE_PATH).catch(() => {
      // 站点配置只影响 feed 标题与描述，读不到时退回默认值，不该阻断订阅
      return null
    }),
  ])

  // 取数失败把分类原因带到 GET 层日志（F1）：'use cache' 内不打日志
  // （缓存命中不执行、时机漂移），只抛带 reason 的 Error。
  if (!rankRes.ok) {
    throw feedBuildError('feed: 最新收录取数失败', rankRes.reason, {
      ...(rankRes.status !== undefined ? { status: rankRes.status } : {}),
      ...(rankRes.detail !== undefined ? { detail: rankRes.detail } : {}),
    })
  }

  // 空集判定必须与 buildSiteFeedXml 的条目过滤同口径：active 站点若
  // id/title 全空白或非字符串，条目会被全部滤掉，只判 active 非空会
  // 产出空 channel 的假成功 XML，还覆盖 last-good 快照（2026-12-31）。
  const sites = (rankRes.data?.hits ?? [])
    .map((hit) => hit.site)
    .filter(
      (site): site is HubSite =>
        Boolean(site) &&
        site.status === 'active' &&
        typeof site.id === 'string' &&
        Boolean(site.id.trim()) &&
        typeof site.title === 'string' &&
        Boolean(site.title.trim()),
    )

  // 空集与取数失败分开记（empty_result 是数据问题、不是中枢问题）：
  // 在 'use cache' 内抛错，空结果不进缓存、GET 层转降级，下一次轮询自愈
  if (sites.length === 0) {
    throw feedBuildError('feed: 最新收录取数为空，拒绝生成空 feed', 'empty_result')
  }

  return buildSiteFeedXml({
    origin,
    // 品牌名必须收敛：site.json 是上游基线文件，没配中枢品牌时 basic.title
    // 会是上游旧名（实测 feed 标题输出过「NavSphere导航」），其余页面都走
    // normalizeBrandName，feed 漏了这一步（2026-11-11 修）。
    title: siteConfig?.basic?.title ? normalizeBrandName(siteConfig.basic.title) : '站点导航',
    description: siteConfig?.basic?.description ?? null,
    sites,
    lastBuildDate: Date.now(),
    limit: FEED_LIMIT,
  })
}

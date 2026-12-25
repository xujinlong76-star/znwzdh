import { cacheLife, cacheTag } from 'next/cache'
import { getFileContent } from '@/lib/github'
import { hubGetWithRetry } from '@/lib/server/hub'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { siteOrigin } from '@/lib/seo/origin'
import { normalizeBrandName } from '@/lib/seo/metadata'
import { buildSiteFeedXml } from '@/lib/seo/feed'
import { feedLastGood } from '@/lib/seo/feed-last-good'
import { loadFeedLastGood, persistFeedLastGood } from '@/lib/seo/feed-last-good-disk'
import type { HubSite } from '@/lib/navhub-api/types';

/**
 * RSS 2.0：最新收录站点（`/api/rank/new`，与 /hot 新品榜同源）。
 *
 * 为什么放 Route Handler：feed 不是页面，不该进路由树参与布局与 metadata；
 * 纯文本响应也没必要走 RSC 渲染。
 *
 * `revalidate=3600`：feed 是聚合器高频轮询对象，一小时粒度足够；Data Cache
 * 让轮询不再每次打穿中枢（取数走 hubGetWithRetry，单次抖动先重试一次）。
 * `siteOrigin()` 在配置了 NAVHUB_SITE_URL 时纯静态，
 * 未配置才回退请求头（此时路由退化为动态，可接受）。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

const SITE_PATH = 'src/navsphere/content/site.json'
const FEED_LIMIT = 50

type SiteConfig = { basic?: { title?: string; description?: string } }

/**
 * feed 不可用原因（2026-12-26 P1，5368/5389）：两条 503 分支此前只有
 * 响应体文案可区分、服务端零日志，生产排障只能猜。reason 进结构化日志，
 * hub-null（取数失败）与 empty-active（取到但无 active）靠抛错类型区分，
 * 不靠 message 字符串匹配。
 */
type FeedFailReason = 'origin' | 'hub-null' | 'empty-active' | 'build-error'

class FeedUnavailableError extends Error {
  readonly reason: 'hub-null' | 'empty-active'
  constructor(reason: 'hub-null' | 'empty-active') {
    super(`feed unavailable: ${reason}`)
    this.name = 'FeedUnavailableError'
    this.reason = reason
  }
}

/**
 * 从抛错提取 reason：'use cache' 边界可能序列化错误、丢 instanceof，
 * 故鸭子类型读 reason 字段兜底；其余一律 build-error。
 */
function feedFailReason(err: unknown): FeedFailReason {
  if (err instanceof FeedUnavailableError) return err.reason
  const reason = (err as { reason?: unknown } | null)?.reason
  return reason === 'hub-null' || reason === 'empty-active' ? reason : 'build-error'
}

// 无负缓存时聚合器轮询会反复触发失败日志：同 reason 60s 只打一行。
const LOG_THROTTLE_MS = 60_000
const lastLogAt = new Map<FeedFailReason, number>()

function logFeedUnavailable(reason: FeedFailReason, err: unknown, hasLastGood: boolean): void {
  const now = Date.now()
  if (now - (lastLogAt.get(reason) ?? 0) < LOG_THROTTLE_MS) return
  lastLogAt.set(reason, now)
  // 只打 reason 与错误类型：错误 message 可能含 env 值/URL，origin 全文
  // 也不进日志，避免把配置细节写进可观测面。
  console.error(
    JSON.stringify({
      event: 'feed_unavailable',
      reason,
      hasLastGood,
      errName: err instanceof Error ? err.name : err === null ? 'null' : typeof err,
    }),
  )
}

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
  let originThrew = false
  try {
    origin = await siteOrigin()
  } catch (err) {
    originThrew = true
    logFeedUnavailable('origin', err, false)
    origin = null
  }
  if (!origin) {
    // 未抛错但解析为空（反代未透传 host 等）同样要留痕，否则与配置错误无从区分
    if (!originThrew) logFeedUnavailable('origin', null, false)
    // 没有 origin 就拼不出绝对链接；给聚合器一个可重试的明确信号
    return new Response('feed origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }

  let xml: string
  try {
    xml = await buildFeedXml(origin)
    feedLastGood.set(origin, xml)
    // 落盘供进程重启后冷启动兜底（P1b）；失败自吞不阻塞响应，
    // .catch 再兜一层，落盘实现变更也不许把成功响应拖成未处理拒绝。
    void persistFeedLastGood(origin, xml).catch(() => {})
  } catch (err) {
    // 取数失败/空集：先回 last-good 旧版 200（与主 sitemap 同纪律），
    // 绝不把「全站无内容」版 feed 交给聚合器；无快照才 503 可重试。
    // 内存无快照（冷启动）再读落盘快照；origin 503 不在此列，快照按
    // origin 分键、链接为绝对地址，跨 origin 复用会串域名，明确不救。
    // 旧版只给 300s s-maxage，中枢恢复后下一轮轮询即换新版。
    const stale =
      feedLastGood.get(origin) ?? (await loadFeedLastGood(origin).catch(() => null))
    logFeedUnavailable(feedFailReason(err), err, Boolean(stale))
    if (stale) {
      return new Response(stale.xml, {
        headers: {
          'content-type': 'application/rss+xml; charset=utf-8',
          'cache-control': 'public, s-maxage=300, stale-while-revalidate=86400',
          // 旧版年龄（秒）助观测降级持续多久，不含任何配置细节
          'x-feed-last-good-age': String(
            Math.max(0, Math.floor((Date.now() - stale.storedAt) / 1000)),
          ),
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
    // 重试档位 (0, 3000, 250)：同端点 /hot 已用 3000ms 先例，失败最坏
    // 约 6.25s，优于默认档 20.25s 拖住降级期小机；代价是 3–10s 慢响应
    // 由「成功」变「重试后可能失败」，由 last-good 兜底吸收（5389 取舍）。
    hubGetWithRetry<{ hits: Array<{ site: HubSite }> }>(
      '/api/rank/new?limit=' + FEED_LIMIT,
      0,
      3000,
      250,
    ),
    getFileContent<SiteConfig>(SITE_PATH).catch(() => {
      // 站点配置只影响 feed 标题与描述，读不到时退回默认值，不该阻断订阅
      return null
    }),
  ])

  const sites = (rankRes?.hits ?? [])
    .map((hit) => hit.site)
    .filter((site): site is HubSite => Boolean(site) && site.status === 'active')

  // 空集必然是上游取数失败（最新收录榜不可能为空）：在 'use cache' 内抛错，
  // 空结果不进缓存、GET 层转 503，下一次轮询即可自愈
  // hub-null（中枢故障）与 empty-active（数据异常）分开打码，日志
  // reason 不同、处置不同；空结果仍不进缓存、不覆盖好快照。
  if (sites.length === 0)
    throw new FeedUnavailableError(rankRes === null ? 'hub-null' : 'empty-active')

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

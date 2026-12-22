import { ImageResponse } from 'next/og'
import { safeDecodeParam } from '@/lib/server/route-params'
import { hubGet } from '@/lib/server/hub'
import { OG_IMAGE_CONTENT_TYPE, OG_IMAGE_SIZE, ogBestLabel } from '@/lib/seo/og-text'
import { ogBrandLabel, ogShareCard } from '@/lib/seo/og-card'
import type { HubSimilarSitesReport } from '@/lib/navhub-api/similar'

/**
 * 平替/类似网站页动态 OG 分享卡片（1200×630）。
 *
 * 此前 /similar/[domain] 是六族动态详情页里唯一只有通用品牌卡的一族
 * （category/collections/marketplace/scenes/site/tags 均有逐页卡）：
 * 平替词簇分享出去看不出目标站与命中数，CTR 白白损失。
 *
 * 取数只走中枢 /api/similar/lookup 直连（与 lookupSimilarSitesServer 的
 * 首选通道同源），不走本地快照/站外抓取回退——分享卡是高频爬虫请求，
 * 不该触发 safeFetch 外站或全量目录计算；中枢没答上来就出通用文案，
 * 不在卡上写确定性的假命中数。Satori 无 CJK 字体：主标题按
 * 「目标站名 → 请求域名」回退，域名本身是 ASCII 保证画面有信息。
 */

export const size = OG_IMAGE_SIZE
export const contentType = OG_IMAGE_CONTENT_TYPE
export const alt = '58q8平替推荐分享卡片'

/**
 * 平替详情 OG 分享图（1200×630）。
 *
 * 数据来源：中枢 /api/similar/lookup（3600s 缓存，与页面 ISR 同档）。
 */
export default async function OpenGraphImage({ params }: { params: Promise<{ domain: string }> }) {
  const { domain } = await params
  const safeDomain = (safeDecodeParam(domain) ?? domain).trim().slice(0, 120)
  const report = safeDomain
    ? await hubGet<HubSimilarSitesReport>(
        '/api/similar/lookup?q=' + encodeURIComponent(safeDomain) + '&limit=24',
        3600,
      )
    : null
  const count = Array.isArray(report?.items) ? report.items.length : 0
  const brand = await ogBrandLabel()
  const hero = ogBestLabel([report?.target?.site.title, safeDomain]) || 'ALTERNATIVES'

  return new ImageResponse(
    ogShareCard({
      brand,
      sectionLabel: 'SIMILAR SITES',
      kindPill: 'ALTERNATIVES',
      hero,
      metaLine:
        count > 0
          ? `Top ${count} similar sites & alternatives, compared`
          : 'similar sites & alternatives, compared side by side',
      footnote: 'China-direct, free-tier and open-source filters included',
      cta: 'See alternatives',
    }),
    { ...OG_IMAGE_SIZE },
  )
}

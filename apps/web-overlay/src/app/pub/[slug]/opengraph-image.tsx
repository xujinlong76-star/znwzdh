import { ImageResponse } from 'next/og'
import { safeDecodeParam } from '@/lib/server/route-params'
import { hubGetProbe } from '@/lib/server/hub'
import { OG_IMAGE_CONTENT_TYPE, OG_IMAGE_SIZE, ogAscii, ogBestLabel, ogSlugLabel } from '@/lib/seo/og-text'
import { ogBrandLabel, ogShareCard } from '@/lib/seo/og-card'
import type { PublicPageDetail } from '@/lib/public-pages'

/**
 * 公开导航页动态 OG 分享卡片（1200×630）。
 *
 * 此前页面成功态 metadata 已把 og:image/twitter:image 指向
 * `/pub/{slug}/opengraph-image`（ogImageUrl(canonical)），但本目录没有
 * opengraph-image.tsx，分享卡图片恒 404（og-text.ts 明文警告的形态）。
 * 本文件补齐该路由，与合集详情同模式。
 *
 * 与页面共用 `hubGetProbe`（60s）：`miss`（不存在/已下线）与 `failed`
 * （中枢抖动）都不编造标题与条数，出通用卡，分享预览不挂。
 * 只用公开字段（标题/站点数），绝不带 owner 身份与收藏备注。
 */

export const size = OG_IMAGE_SIZE
export const contentType = OG_IMAGE_CONTENT_TYPE
export const alt = '山羊胡公开导航页分享卡片'

// 取公开页分享卡数据：标题与站点数，取不到返回 null
async function loadCardData(slug: string) {
  const probe = await hubGetProbe<PublicPageDetail>('/api/public-pages/' + encodeURIComponent(slug), 60)
  if (probe.status !== 'ok') return null
  return { title: probe.data.page.title, count: (probe.data.items ?? []).length }
}

/**
 * 公开导航页分享卡 OG 图：标题 + 站点数。
 * 数据来自 /api/public-pages/:slug。
 */
export default async function OpenGraphImage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const safeSlug = safeDecodeParam(slug) ?? slug
  const data = await loadCardData(safeSlug)
  const brand = await ogBrandLabel()
  // 中文标题过滤后可能为空或只剩短片段，此时 slug 标签更有信息量；
  // 两者都不可渲染时主标题放站点数，统计行换成不带数字的一句以免重复。
  const asciiHero = data
    ? ogBestLabel([data.title, ogSlugLabel(safeSlug)])
    : ogAscii(safeSlug)

  return new ImageResponse(
    ogShareCard({
      brand,
      sectionLabel: 'PUBLIC NAVIGATION',
      kindPill: 'SHARED PAGE',
      hero: asciiHero || (data ? `${data.count} SITES` : 'Shanyanghu'),
      metaLine: data
        ? asciiHero
          ? `${data.count} sites in this shared navigation page`
          : 'a shared navigation page on Shanyanghu'
        : 'shared navigation pages, no sign-in needed',
      footnote: 'Read-only page shared by its curator',
      cta: 'View page',
    }),
    { ...OG_IMAGE_SIZE },
  )
}

import { ImageResponse } from 'next/og'
import { safeDecodeParam } from '@/lib/server/route-params'
import { hubGetProbe } from '@/lib/server/hub'
import { OG_IMAGE_CONTENT_TYPE, OG_IMAGE_SIZE, ogAscii, ogBestLabel, ogSlugLabel } from '@/lib/seo/og-text'
import { ogBrandLabel, ogShareCard } from '@/lib/seo/og-card'
import type { PublicPageDetail } from '@/lib/public-pages'

/**
 * 公开导航页动态 OG 分享卡片（1200×630）。
 *
 * 页面 ok 态 metadata 早已把 imageUrl 指到本路由（ogImageUrl(canonical)），
 * 但本文件此前不存在——og:image/twitter:image 指向 404，分享抓图必失败，
 * 且压过了品牌卡兜底（fixall 2026-12-22 11:47 周期，#844）。
 *
 * 与页面共用 `hubGetProbe`（60s）：取不到（miss/failed）出通用卡，
 * 分享预览不挂，也不编造标题与条数。
 *
 * 标题多为中文，过滤后 ASCII 片段不足时回退 slug 标签（slug 口径为
 * 小写字母/数字/连字符，纯 ASCII 可渲染）。
 */

export const size = OG_IMAGE_SIZE
export const contentType = OG_IMAGE_CONTENT_TYPE
export const alt = '山羊胡公开导航页分享卡片'

// 取公开页分享卡数据：标题、slug 与条目数，取不到返回 null
async function loadCardData(slug: string) {
  const probe = await hubGetProbe<PublicPageDetail>('/api/public-pages/' + encodeURIComponent(slug), 60)
  if (probe.status !== 'ok') return null
  return {
    title: probe.data.page.title,
    slug: probe.data.page.slug,
    count: (probe.data.items ?? []).length,
  }
}

/**
 * 公开导航页 OG 图：标题 + 条目数。
 * 数据来自 /api/public-pages/:slug。
 */
export default async function OpenGraphImage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const safeSlug = safeDecodeParam(slug) ?? slug
  const data = await loadCardData(safeSlug)
  const brand = await ogBrandLabel()
  // 中文标题过滤后可能只剩短片段，此时 slug 标签更有信息量；
  // 两者都不可渲染时主标题放条目数，统计行换成不带数字的一句以免重复。
  const asciiHero = data
    ? ogBestLabel([data.title, ogSlugLabel(data.slug || safeSlug)])
    : ogAscii(safeSlug)

  return new ImageResponse(
    ogShareCard({
      brand,
      sectionLabel: 'PUBLIC NAV PAGE',
      kindPill: 'SHARED PAGE',
      hero: asciiHero || (data ? `${data.count} SITES` : 'Shanyanghu'),
      metaLine: data
        ? asciiHero
          ? `${data.count} sites on this shared page`
          : 'a shared navigation page on Shanyanghu'
        : 'shared navigation pages',
      footnote: 'Read-only, no sign-in needed',
      cta: 'View page',
    }),
    { ...OG_IMAGE_SIZE },
  )
}

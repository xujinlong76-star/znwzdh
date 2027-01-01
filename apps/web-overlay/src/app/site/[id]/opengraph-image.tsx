import { ImageResponse } from 'next/og'
import { safeDecodeParam } from '@/lib/server/route-params'
import { hubGetProbe } from '@/lib/server/hub'
import { categoryUrlKey } from '@/lib/seo/category-url'
import { OG_IMAGE_CONTENT_TYPE, OG_IMAGE_SIZE, ogAscii, ogBestLabel, ogHost, ogSlugLabel } from '@/lib/seo/og-text'
import { ogBrandLabel, ogShareCard } from '@/lib/seo/og-card'
import { loadCategories } from '@/lib/server/categories'
import type { HubSite } from '@/lib/navhub-api/types';

/**
 * 站点详情页动态 OG 分享卡片（1200×630）。
 *
 * 中文站名过不了 Satori（无 CJK 字体），因此主标题按「站名 ASCII 片段 →
 * titleEn → 域名」回退：域名永远是 ASCII，且正是导航站最该被分享出去的信息。
 * 分类胶囊取 `categories.slug`（`cat-design` → `DESIGN`），同样可渲染且有语义。
 *
 * 取数失败（中枢抖动）不编造站点信息，出通用卡；与页面的降级渲染口径一致。
 */

export const size = OG_IMAGE_SIZE
export const contentType = OG_IMAGE_CONTENT_TYPE
export const alt = '58q8站点分享卡片'

// 取站点详情拼 OG 卡片数据：站点 + 所属分类标签。
async function loadCardData(id: string) {
  const probe = await hubGetProbe<HubSite>('/api/sites/' + encodeURIComponent(id), 60)
  if (probe.status !== 'ok') return null
  const site = probe.data
  const categoryId = (site.categoryId ?? '').trim()
  const categories = categoryId ? await loadCategories(3600) : null
  const category = categories?.find((c) => c.id === categoryId && c.enabled !== false) ?? null
  return {
    site,
    categoryPill: category ? ogSlugLabel(categoryUrlKey(category).replace(/^cat-/i, '')) : null,
  }
}

/**
 * 站点详情 OG 分享图（1200×630）。
 *
 * 数据来源：loadCardData（站点详情 + 分类）；纯中文站名用域名当主标题。
 */
export default async function OpenGraphImage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const safeId = safeDecodeParam(id) ?? id
  const data = await loadCardData(safeId)
  const brand = await ogBrandLabel()
  const site = data?.site ?? null
  const host = ogHost(site?.url)
  // 站名过滤后为空（纯中文）→ 用域名当主标题，此时不再重复一遍 subline
  // 降级态（取不到站点）不出裸 URL 参数：任意 id 都能铸造带品牌分享卡写任意文案，
  // 与 category/author 降级通用卡口径一致；真实站点仍走站名/域名回退。
  const hero = site ? ogBestLabel([site.title, site.titleEn]) || host : '58q8'
  const tagCount = (site?.tags ?? []).filter((t) => ogAscii(t)).length

  return new ImageResponse(
    ogShareCard({
      brand,
      sectionLabel: 'SITE DIRECTORY',
      kindPill: data?.categoryPill ?? 'SITE',
      hero: hero || '58q8',
      subline: site && hero !== host && host ? host : null,
      metaLine: site
        ? tagCount > 0
          ? `${tagCount} tags curated on 58q8`
          : 'Curated entry on 58q8'
        : 'curated links & categories',
      footnote: 'Reviewed, categorized and cross-linked',
      cta: 'Visit site',
    }),
    { ...OG_IMAGE_SIZE },
  )
}

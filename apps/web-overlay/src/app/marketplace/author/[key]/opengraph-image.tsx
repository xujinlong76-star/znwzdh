import { ImageResponse } from 'next/og'
import { safeDecodeParam } from '@/lib/server/route-params'
import { AUTHOR_KEY_RE, loadPluginAuthor } from '@/lib/server/plugin-author'
import { OG_IMAGE_CONTENT_TYPE, OG_IMAGE_SIZE, ogAscii } from '@/lib/seo/og-text'
import { ogBrandLabel, ogShareCard } from '@/lib/seo/og-card'

/**
 * 插件作者主页动态 OG 分享卡片（1200×630）。
 *
 * 作者页进 sitemap 且有 ProfilePage 结构化数据，此前是动态详情族里
 * 唯一没有逐页分享图的：正常态 metadata 没写 imageUrl，分享只能用
 * 根层通用图。本文件补齐该族，与 marketplace/[slug] 同口径：
 * - Satori 无 CJK 字体，作者名过滤 ASCII 片段，为空回退 PLUGIN AUTHOR；
 *   绝不展示 key（哈希形态，对分享者无信息量）；
 * - 取数失败/确认不存在都回退通用卡，不让图片路由 404/500 阻塞分享预览。
 */

export const size = OG_IMAGE_SIZE
export const contentType = OG_IMAGE_CONTENT_TYPE
export const alt = '山羊胡插件作者主页分享卡片'

interface CardData {
  hero: string
  plugins: number
  installs: number
}

async function loadCardData(key: string): Promise<CardData | null> {
  if (!AUTHOR_KEY_RE.test(key)) return null
  const probe = await loadPluginAuthor(key)
  if (probe.status !== 'ok') return null
  const hero = ogAscii(probe.data.author).slice(0, 42) || 'PLUGIN AUTHOR'
  return {
    hero,
    plugins: Number(probe.data.stats.plugins ?? 0) || 0,
    installs: Number(probe.data.stats.installs ?? 0) || 0,
  }
}

/**
 * 作者主页 OG 分享图（1200×630）。
 *
 * 数据来源：loadCardData（作者数据）+ ogBrandLabel（品牌名）。
 */
export default async function OpenGraphImage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params
  const safeKey = safeDecodeParam(key) ?? ''
  const data = await loadCardData(safeKey)
  const brand = await ogBrandLabel()

  return new ImageResponse(
    ogShareCard({
      brand,
      sectionLabel: 'PLUGIN AUTHOR',
      kindPill: 'AUTHOR',
      hero: data?.hero ?? 'PLUGIN AUTHOR',
      metaLine: data
        ? `${data.plugins} plugins · ${data.installs} installs`
        : 'declarative plugins for Shanyanghu',
      footnote: 'Declarative & auditable — no arbitrary code execution',
      cta: 'View plugins',
    }),
    { ...OG_IMAGE_SIZE },
  )
}

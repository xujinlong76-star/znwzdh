import { cacheLife, cacheTag } from 'next/cache'
import { getFileContentWithStatus } from '@/lib/github'
import { homeCacheLife } from '@/lib/server/home-cache-life'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { readSiteSettings } from '@/lib/site-config-source'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { FALLBACK_BRAND, normalizeBrandName } from '@/lib/brand'

export { FALLBACK_BRAND, normalizeBrandName, sanitizeBrandText } from '@/lib/brand'

/**
 * 页面级分享元信息的唯一工厂。
 *
 * Next 对 `openGraph` / `twitter` 是**整体替换**而非深合并：页面只要写
 * `openGraph: { url }`，根布局的 type/siteName/locale/images 全部消失。
 * 2026-10-21 实测 9 个主要模板只剩 og:title/description/url，0 个 og:image。
 * 从本文件产出即可保证四个根字段永远在。
 *
 * 品牌名与根布局同源（site.json 的 basic.title）；根布局每次渲染都会读
 * 同一份配置，contentCache 会命中，不会多打一次中枢。
 */

export const DEFAULT_OG_IMAGE = {
  url: '/og-default.png',
  width: 1200,
  height: 630,
  alt: '58q8',
} as const

const SITE_PATH = 'src/navsphere/content/site.json'

/**
 * 品牌名收敛实现已移至 lib/brand（纯函数，客户端组件共用）：
 * 上游基线 NavSphere 与旧品牌配置值都在那里收敛为 58q8。
 * 本文件只再导出，存量 import 路径不变。
 */

/** 当前年份（'use cache' 1 小时一档）：元数据/页脚共用，避免渲染期读时钟。 */
export async function loadCurrentYear(): Promise<number> {
  'use cache'
  cacheLife({ stale: 3600, revalidate: 3600, expire: 86400 })
  return new Date().getFullYear()
}

/** 当前时刻毫秒（'use cache' 1 小时一档）：给日期守卫注入 nowMs
 * （lib/seo/site-dates）。预渲染绝不直读 Date.now()（Cache Components
 * 判 unstable value，#901 ISR 红）；1 小时精度对 24h 容忍窗足够。 */
export async function loadNowMs(): Promise<number> {
  'use cache'
  cacheLife({ stale: 3600, revalidate: 3600, expire: 86400 })
  return Date.now()
}

export async function loadBrandName(): Promise<string> {
  // Cache Components：元数据链上的品牌读走 'use cache' 一档（60s + 标签），
  // 使 generateMetadata 可预渲染；后台改品牌经 revalidateTag 立即失效。
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  let brand = FALLBACK_BRAND
  let degraded = true
  try {
    const { data: site, degraded: readDegraded } =
      await getFileContentWithStatus<{ basic?: { title?: string } }>(SITE_PATH)
    brand = normalizeBrandName(site?.basic?.title)
    degraded = readDegraded
  } catch {
    // 抛错同样按降级处理：兜底品牌只短命缓存，不钉 600s。
  }
  // 降级/失败短命 5/5/30（与首页 homeCacheLife 同口径），成功守 30/60/600。
  cacheLife(homeCacheLife(degraded))
  return brand
}

interface PageShareMetadata {
  openGraph: {
    type: 'website'
    siteName: string
    locale: string
    url: string
    title?: string
    description?: string
    images?: Array<{ url: string; alt: string; width?: number; height?: number }>
  }
  twitter: {
    card: 'summary_large_image'
    title?: string
    description?: string
    images?: Array<{ url: string; alt: string }>
  }
}

/**
 * `imageUrl` 是逐页动态分享图（同路由的 `opengraph-image.tsx`）的 URL。
 *
 * 为什么必须显式传：Next 的优先级是 **Metadata API 覆盖文件约定**（2026-10-22
 * 生产实测：`/marketplace/{slug}` 同时有 `opengraph-image.tsx` 与工厂给出的
 * `images:[/og-default.png]`，页面 `og:image` 出的是后者，动态图根本没进分享）。
 * 所以「加了图就生效」是错的，图片 URL 要由本工厂写进 og/twitter 两处。
 */
export async function pageShareMetadata(input: {
  url: string
  title?: string
  description?: string
  imageUrl?: string | null
  imageAlt?: string | null
  /** og:locale，缺省 zh_CN；英文页传 en_US */
  locale?: string
}): Promise<PageShareMetadata> {
  // 品牌名与站点设置互不依赖，并行取（冷缓存时少一跳串行等待）
  const [siteName, settings] = await Promise.all([loadBrandName(), readSiteSettings()])
  // 品牌名本身可能已含「导航」，再拼后缀会得到「NavHub 导航 导航」
  const alt = input.imageAlt?.trim() || siteName
  // 优先级：逐页动态图 > 后台「默认分享大图」> 构建期内置图。
  // 后台自定义图的真实尺寸服务端不知道，所以只带 URL，不谎报 1200×630。
  const configuredImage = settings.basic.ogImage
  const image = input.imageUrl
    ? {
        url: input.imageUrl,
        width: DEFAULT_OG_IMAGE.width,
        height: DEFAULT_OG_IMAGE.height,
        alt,
      }
    : configuredImage
      ? { url: configuredImage, alt }
      : {
          url: DEFAULT_OG_IMAGE.url,
          width: DEFAULT_OG_IMAGE.width,
          height: DEFAULT_OG_IMAGE.height,
          alt,
        }
  // 缺 NAVHUB_SITE_URL 时**不输出 og:image**，而不是输出相对地址。
  // Next 会用 metadataBase 把 og:image 绝对化，metadataBase 缺席时它的兜底值是
  // `http://localhost:3000` —— 于是分享图被烤成别人机器上的地址。
  // 对 `revalidate` 的路由这只是一个周期内的降级，对 `revalidate=false` 的静态路由
  // 是永久快照（实测 /algorithms 三连 HIT，地址纹丝不动），所以这里宁可不给图。
  const shareImage = configuredSiteOrigin() ? image : null
  return {
    openGraph: {
      type: 'website',
      siteName,
      locale: input.locale ?? 'zh_CN',
      url: input.url,
      ...(input.title ? { title: input.title } : {}),
      ...(input.description ? { description: input.description } : {}),
      ...(shareImage ? { images: [shareImage] } : {}),
    },
    twitter: {
      card: 'summary_large_image',
      ...(input.title ? { title: input.title } : {}),
      ...(input.description ? { description: input.description } : {}),
      ...(shareImage ? { images: [{ url: shareImage.url, alt: shareImage.alt }] } : {}),
    },
  }
}

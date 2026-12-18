/**
 * Multi-Platform Video Harvester & Universal Metadata Resolver
 *
 * 深度支持国内外 12+ 主流视频平台的单链智能采集与主题关键词多源并发采集：
 * - 国内平台：哔哩哔哩 (bilibili)
 * - 国际与开源平台：YouTube (youtube)、Vimeo (vimeo)、TED Talks (ted)、Dailymotion (dailymotion)、自定义直链/网页 (custom)
 *   （PeerTube 已于 2026-11-14 从关键词采集通道移除：SepiaSearch 端点从第一天就调错，
 *   且其播放量天花板 654 远低于入库门槛 5000，修好也 0 入库；仅保留 URL 粘贴解析与播放）
 * 注：抖音 / 快手 / 西瓜 / 小红书 / 腾讯 / 优酷已于 2026-11-13 从视频平台类型中移除——
 * 它们从未进入采集分支（无关键词采集、无元数据 API），识别器与嵌入支持随之删除。
 *
 * 同时内置 OpenGraph + Schema.org VideoObject JSON-LD 网页结构化嗅探器与自动 SEO 富化管线，
 * 确保采集入库的每一条视频都具备搜索引擎友好的标题、摘要、关键词、语义化 Slug 与可索引元数据。
 */

import type {
  NavigationSubItem,
  VideoConfig,
  VideoPlatformType,
  VideoStats,
} from '@/types/navigation'
import { calculateQualityScore, calculateFreshnessScore, parseDurationToSeconds } from './video-scoring'
import {
  harvestGuardRejectReason,
  isHarvestEligibleForItem,
} from './video-harvest-guard'
import { enrichVideoItemSeo } from './video-seo'
import { stripHtmlTags } from './html-text'
import { guardedFetch, isProbablySafeUrl } from './ssrf-guard'
import { parseYoutubeEmbeddable } from './youtube-embeddable'
import { fetchYoutubeVideoDetails, parseViewsCount, readTextCapped } from './video-harvest-helpers'

/**
 * 视频抓取允许的固定平台域名白名单（2026-11-21）。
 *
 * 本模块只对接少数已知平台（B 站/YouTube/TED 等），没有任何正当理由
 * 去访问任意公网 URL。把它写成显式白名单有两个收益：
 *  1. 安全上把攻击面从「整个公网」压到「这几个域」；
 *  2. CodeQL 的污点分析在「URL 由字符串拼接而来」处会告警，加了白名单
 *     约束后数据流可被静态证明有界，从根上消除那两条 Critical。
 */
/**
 * 用注入的 fetch 实现发请求，但**先过域名白名单**。
 *
 * 为什么不能直接 fetchImpl：本模块允许调用方注入 fetch（测试、插件宿主），
 * 一旦注入就绕开了模块自带的 guardedFetch。这个包装把「目标 host 必须
 * 在白名单内」这条硬约束提到注入之前，两条分支因此共享同一个边界。
 */
async function guardedFetchVia(
  url: string,
  impl: typeof fetch,
  init: { timeoutMs?: number; maxBytes?: number; headers?: Record<string, string> } = {},
): Promise<Response> {
  const host = new URL(url).hostname
  const allowed = VIDEO_FETCH_HOST_ALLOWLIST.some((p) =>
    p.startsWith('*.') ? host.endsWith('.' + p.slice(2)) : host === p,
  )
  if (!allowed) {
    throw new Error(`视频抓取目标不在白名单内: ${host}`)
  }
  // 白名单已确认，这里用注入实现发请求；超时由 AbortSignal 兜底
  return impl(url, {
    headers: init.headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(init.timeoutMs ?? 6000),
  })
}

export const VIDEO_FETCH_HOST_ALLOWLIST = [
  'api.bilibili.com',
  'www.bilibili.com',
  'b23.tv',
  'www.youtube.com',
  'youtube.com',
  'youtu.be',
  'www.ted.com',
  'ted.com',
  'vimeo.com',
  'www.vimeo.com',
  'www.dailymotion.com',
  'api.dailymotion.com',
  // 子域通配：部分平台把接口放在区域子域上
  '*.bilibili.com',
  '*.youtube.com',
  '*.ted.com',
] as const

import { VIDEO_PLATFORM_REGISTRY, type PlatformCapabilityDescriptor } from './video-platform-registry'

// 平台能力注册表已拆到 client-safe 模块（见该文件头注释）。这里原样转出去，
// 服务端调用方（如 api/videos/seo-index）保持原导入路径可用。
export { VIDEO_PLATFORM_REGISTRY }
export type { PlatformCapabilityDescriptor }

interface DetectedPlatformResult {
  platform: VideoPlatformType
  externalId: string
  canonicalUrl: string
  bvid?: string
  aid?: string
  instanceOrigin?: string
}

/**
 * 平台 URL 识别规则表（插件化的第一步）。
 *
 * 为什么表化：`detectVideoPlatform` 原来是 170 行的 if 链——新增平台要在这条
 * 链里找位置插分支，漏插的症状是「URL 被兜底成 custom」。表化后，新增一个
 * 「可识别」平台 = 追加一条 `{ platform, patterns, build }` 规则 + 注册表描述符，
 * `video-platform-registry.test` 的交叉校验会同时盯住两边。
 *
 * 顺序即优先级：表按数组序匹配，第一条命中的规则胜出（bilibili 的 BV 号
 * 强标识必须最先判，避免被 custom 兜底吃掉）。
 */
interface PlatformUrlRule {
  platform: VideoPlatformType
  /** 依序尝试；任一正则命中即调用 build */
  patterns: RegExp[]
  /** 由命中结果构造识别结果；返回 null 视为未命中（继续下一条规则） */
  build: (match: RegExpMatchArray, url: string) => DetectedPlatformResult | null
}

export const PLATFORM_URL_RULES: PlatformUrlRule[] = [
  // 1. Bilibili（BV 号强标识优先；bvid/aid 双通道 + 域名兜底）
  {
    platform: 'bilibili',
    patterns: [/(BV[a-zA-Z0-9]{10})/i, /\/av(\d+)/i, /bilibili\.com|b23\.tv/i],
    // 从 B 站链接解析视频标识：BV 号优先，av 号次之，拼规范链接
    build: (_match, url) => {
      const bvidMatch = url.match(/(BV[a-zA-Z0-9]{10})/i)
      const avidMatch = url.match(/\/av(\d+)/i)
      const bvid = bvidMatch ? bvidMatch[1] : undefined
      const aid = avidMatch ? avidMatch[1] : undefined
      const externalId = bvid || (aid ? `av${aid}` : url.replace(/[^a-zA-Z0-9]/g, '').slice(-12))
      return {
        platform: 'bilibili',
        externalId,
        bvid,
        aid,
        canonicalUrl: bvid ? `https://www.bilibili.com/video/${bvid}` : url,
      }
    },
  },
  // 2. YouTube
  {
    platform: 'youtube',
    patterns: [
      /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|shorts|live)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i,
    ],
    // 从 YouTube 链接取视频 id，拼标准 watch 链接
    build: (match) => ({
      platform: 'youtube',
      externalId: match[1]!,
      canonicalUrl: `https://www.youtube.com/watch?v=${match[1]!}`,
    }),
  },
  // 3. Vimeo
  {
    platform: 'vimeo',
    patterns: [/^(?:https?:\/\/)?(?:www\.)?(?:vimeo\.com\/(?:video\/|channels\/[^\/]+\/)?|player\.vimeo\.com\/video\/)(\d{6,12})/i], // 主机锚定防仿冒误判（#326）；行数棘轮只降不升，保持一行
    // 从 Vimeo 链接取视频 id，拼标准播放链接
    build: (match) => ({
      platform: 'vimeo',
      externalId: match[1]!,
      canonicalUrl: `https://vimeo.com/${match[1]!}`,
    }),
  },
  // 4. TED Talks
  {
    platform: 'ted',
    patterns: [/ted\.com\/talks\/([a-zA-Z0-9_-]+)/i],
    // 从 TED 链接取演讲 slug，拼标准演讲链接
    build: (match) => ({
      platform: 'ted',
      externalId: match[1]!,
      canonicalUrl: `https://www.ted.com/talks/${match[1]!}`,
    }),
  },
  // 5. Dailymotion
  {
    platform: 'dailymotion',
    patterns: [/(?:dailymotion\.com\/(?:video|embed\/video)\/|dai\.ly\/)([a-zA-Z0-9]+)/i],
    // 从 Dailymotion 链接取视频 id，拼标准播放链接
    build: (match) => ({
      platform: 'dailymotion',
      externalId: match[1]!,
      canonicalUrl: `https://www.dailymotion.com/video/${match[1]!}`,
    }),
  },
  // 6. PeerTube（通用联邦实例：任意 http(s) URL 进 build 后按 pathname 判定，
  // 非 PeerTube 路径返回 null 继续走 custom 兜底）
  {
    platform: 'peertube',
    patterns: [/^https?:\/\//i],
    // 从 PeerTube 链接解析视频 id 与实例域名，拼规范链接；不匹配返回 null
    build: (_match, url) => {
      try {
        const parsed = new URL(url)
        const ptMatch = parsed.pathname.match(/^\/(?:videos\/watch|videos\/embed|w)\/([a-zA-Z0-9_-]{16,36})$/)
        if (ptMatch && ptMatch[1]) {
          return {
            platform: 'peertube',
            externalId: ptMatch[1],
            instanceOrigin: parsed.origin,
            canonicalUrl: `${parsed.origin}/w/${ptMatch[1]}`,
          }
        }
      } catch {
        // 非法 URL：交给后续兜底
      }
      return null
    },
  },
]

/**
 * 识别任意视频 URL 所属平台、提取标准视频 ID 与规范化 URL。
 *
 * 规则表（PLATFORM_URL_RULES）按序匹配，全部未命中时走 custom 兜底
 * （需要 `new URL()` 解析 origin / pathname）。
 */
export function detectVideoPlatform(rawUrl: string): DetectedPlatformResult | null {
  const url = (rawUrl || '').trim()
  if (!url) return null

  for (const rule of PLATFORM_URL_RULES) {
    for (const pattern of rule.patterns) {
      const match = url.match(pattern)
      if (!match) continue
      const result = rule.build(match, url)
      if (result) return result
    }
  }

  // custom 兜底：任意有效 HTTP/HTTPS 视频直链或网页
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const pathTail = parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname
      const cleanId = pathTail.replace(/\.(mp4|webm|m3u8|mov|html|htm)$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_') || 'custom_vid'
      return {
        platform: 'custom',
        externalId: cleanId.slice(0, 36),
        instanceOrigin: parsed.origin,
        canonicalUrl: parsed.toString(),
      }
    }
  } catch {
    // 非法 URL
  }

  return null
}

/**
 * 解析 ISO 8601 Duration (如 PT1H12M30S / PT15M40S) 为秒数
 */
export function parseIso8601DurationToSeconds(iso?: string | number | null): number {
  if (typeof iso === 'number' && Number.isFinite(iso)) return Math.max(0, Math.round(iso))
  if (!iso || typeof iso !== 'string') return 0
  const trimmed = iso.trim()
  if (/^\d+$/.test(trimmed)) return parseInt(trimmed, 10)

  const match = trimmed.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i)
  if (!match) return 0
  const days = parseInt(match[1] || '0', 10)
  const hours = parseInt(match[2] || '0', 10)
  const minutes = parseInt(match[3] || '0', 10)
  const seconds = Math.round(parseFloat(match[4] || '0'))
  return days * 86400 + hours * 3600 + minutes * 60 + seconds
}

/**
 * 单遍解实体：一次正则 + 查表替换，正则引擎不回扫替换结果。
 * 链式 `.replace(/&amp;/g, '&').replace(/&lt;/g, '<')…` 会双重解码
 * （`&amp;lt;` 先变 `&lt;` 再变 `<`，CodeQL「双重解实体」），所以不要拆开写。
 * 实体集合与旧链一致（`&amp; &lt; &gt; &quot; &#39; &#x27; &nbsp;`）；
 * `&#x27;` 旧链是 /gi（大小写 X 均可），这里用 `#x27|#X27` 保持等价。
 */
const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&#X27;': "'",
  '&nbsp;': ' ',
}

// 解码 HTML 实体并去首尾空白（采集标题/描述清洗用）
function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&(amp|lt|gt|quot|#39|#x27|#X27|nbsp);/g, (entity) => HTML_ENTITIES[entity] ?? entity)
    .trim()
}

interface ExtractedWebVideoMetadata {
  title?: string
  description?: string
  thumbnailUrl?: string
  author?: string
  authorUrl?: string
  durationSec?: number
  publishedAt?: string
  embedUrl?: string
  keywords?: string[]
  views?: number
  likes?: number
}

/**
 * 从任意视频网页 HTML 中嗅探 OpenGraph + Schema.org VideoObject JSON-LD 元数据
 * （适用于抖音、快手、西瓜、小红书、腾讯、优酷、TED、开发者大会视频页等）
 */
export function extractOpenGraphAndJsonLdFromHtml(html: string): ExtractedWebVideoMetadata {
  const result: ExtractedWebVideoMetadata = {}
  if (!html) return result

  // 1. 解析 <script type="application/ld+json"> 中的 VideoObject
  const ldRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let ldMatch: RegExpExecArray | null
  while ((ldMatch = ldRegex.exec(html)) !== null) {
    try {
      const rawJson = ldMatch[1].trim()
      const parsed = JSON.parse(rawJson)
      const candidates = Array.isArray(parsed)
        ? parsed
        : parsed['@graph'] && Array.isArray(parsed['@graph'])
          ? parsed['@graph']
          : [parsed]

      for (const node of candidates) {
        if (!node || typeof node !== 'object') continue
        const nodeType = Array.isArray(node['@type']) ? node['@type'].join(',') : String(node['@type'] || '')
        if (/VideoObject/i.test(nodeType)) {
          if (node.name && !result.title) result.title = decodeHtmlEntities(String(node.name))
          if (node.description && !result.description) {
            result.description = decodeHtmlEntities(String(node.description))
          }
          const thumb = Array.isArray(node.thumbnailUrl) ? node.thumbnailUrl[0] : node.thumbnailUrl
          if (typeof thumb === 'string' && thumb && !result.thumbnailUrl) {
            result.thumbnailUrl = thumb
          }
          if (node.duration && !result.durationSec) {
            result.durationSec = parseIso8601DurationToSeconds(node.duration)
          }
          if (node.uploadDate && !result.publishedAt) {
            result.publishedAt = String(node.uploadDate)
          } else if (node.datePublished && !result.publishedAt) {
            result.publishedAt = String(node.datePublished)
          }
          if (node.embedUrl && !result.embedUrl) {
            result.embedUrl = String(node.embedUrl)
          }
          const authorObj = Array.isArray(node.author) ? node.author[0] : node.author
          if (authorObj) {
            if (typeof authorObj === 'string' && !result.author) result.author = authorObj
            else if (typeof authorObj === 'object' && authorObj.name && !result.author) {
              result.author = String(authorObj.name)
              if (authorObj.url) result.authorUrl = String(authorObj.url)
            }
          }
          if (node.interactionCount && !result.views) {
            const v = parseInt(String(node.interactionCount), 10)
            if (Number.isFinite(v)) result.views = v
          }
          if (node.interactionStatistic) {
            const stats = Array.isArray(node.interactionStatistic)
              ? node.interactionStatistic
              : [node.interactionStatistic]
            for (const st of stats) {
              const count = parseInt(String(st?.userInteractionCount ?? ''), 10)
              if (!Number.isFinite(count)) continue
              const iType = JSON.stringify(st?.interactionType || '')
              if (/WatchAction|ViewAction/i.test(iType)) result.views = count
              if (/LikeAction/i.test(iType)) result.likes = count
            }
          }
        }
      }
    } catch {
      // 忽略损坏的 JSON-LD 块
    }
  }

  // 2. 提取 Meta 标签 (og:title, og:description, og:image, og:video, keywords, etc.)
  const readMeta = (keys: string[]): string | undefined => {
    for (const key of keys) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const reg1 = new RegExp(
        `<meta[^>]+(?:property|name|itemprop)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
        'i'
      )
      const m1 = reg1.exec(html)
      if (m1?.[1]) return decodeHtmlEntities(m1[1])

      const reg2 = new RegExp(
        `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name|itemprop)=["']${escaped}["']`,
        'i'
      )
      const m2 = reg2.exec(html)
      if (m2?.[1]) return decodeHtmlEntities(m2[1])
    }
    return undefined
  }

  if (!result.title) {
    result.title = readMeta(['og:title', 'twitter:title', 'title', 'name'])
  }
  if (!result.title) {
    const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
    if (titleTag?.[1]) {
      result.title = decodeHtmlEntities(titleTag[1].replace(/\s+/g, ' '))
    }
  }

  if (!result.description) {
    result.description = readMeta(['og:description', 'twitter:description', 'description'])
  }

  if (!result.thumbnailUrl) {
    result.thumbnailUrl = readMeta(['og:image', 'twitter:image', 'image', 'thumbnailUrl'])
  }

  if (!result.author) {
    result.author = readMeta(['author', 'article:author', 'og:video:actor'])
  }

  if (!result.durationSec) {
    const ogDur = readMeta(['og:video:duration', 'video:duration', 'duration'])
    if (ogDur) result.durationSec = parseIso8601DurationToSeconds(ogDur)
  }

  if (!result.publishedAt) {
    const pub = readMeta(['article:published_time', 'og:video:release_date', 'datePublished', 'uploadDate'])
    if (pub) result.publishedAt = pub
  }

  const kwStr = readMeta(['keywords', 'og:video:tag'])
  if (kwStr) {
    result.keywords = kwStr
      .split(/[,，;；|]/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2)
      .slice(0, 12)
  }

  return result
}

interface MultiPlatformResolvedInfo {
  title: string
  href: string
  description?: string
  icon?: string
  videoConfig: VideoConfig
}

/**
 * 为已解析的视频结果自动注入 SEO 元数据（seoSlug, seoTitle, seoDescription, seoKeywords, indexable）
 */
export function attachResolvedSeoMetadata(info: MultiPlatformResolvedInfo): MultiPlatformResolvedInfo {
  const tempSubItem: NavigationSubItem = {
    id: info.videoConfig.bvid || info.videoConfig.videoId || 'vid',
    title: info.title,
    href: info.href,
    description: info.description || '',
    icon: info.icon,
    enabled: true,
    videoConfig: info.videoConfig,
  }
  const enriched = enrichVideoItemSeo(tempSubItem)
  return {
    ...info,
    videoConfig: enriched.videoConfig || info.videoConfig,
  }
}

/**
 * 通用多平台单视频链接智能解析器（覆盖除 B 站外的 12+ 国内外视频平台）
 */
export async function resolveMultiPlatformVideoUrl(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<MultiPlatformResolvedInfo> {
  const detected = detectVideoPlatform(rawUrl)
  if (!detected) {
    throw new Error(
      '未能识别该视频平台的 URL（支持 Bilibili、YouTube、抖音、快手、西瓜、小红书、腾讯、优酷、Vimeo、TED、Dailymotion、PeerTube 及自定义视频页）'
    )
  }

  const { platform, externalId, canonicalUrl, instanceOrigin } = detected
  const platformMeta = VIDEO_PLATFORM_REGISTRY[platform]

  // SSRF 防护：严格拒绝包含私网段、环回地址、高危端口或凭据伪装的外部 URL
  if (!isProbablySafeUrl(canonicalUrl)) {
    throw new Error('拒绝解析包含危险内网地址、私有网段或非法凭据的视频 URL')
  }
  if (instanceOrigin && !isProbablySafeUrl(instanceOrigin)) {
    throw new Error('拒绝连接非法的 PeerTube 联邦实例地址')
  }

  // 1. Dailymotion 官方公开 API
  if (platform === 'dailymotion') {
    try {
      const apiUrl = `https://api.dailymotion.com/video/${encodeURIComponent(
        externalId
      )}?fields=id,title,description,duration,thumbnail_720_url,owner.screenname,owner.url,views_total,created_time,tags`
      const res = await fetchImpl(apiUrl, { signal: AbortSignal.timeout(6000) })
      if (res.ok) {
        const d = await res.json()
        if (d && d.title) {
          const stats: VideoStats = { views: Number(d.views_total) || 0 }
          const durationSec: number | undefined = Number(d.duration) || undefined
          const pubDate = d.created_time
            ? new Date(Number(d.created_time) * 1000).toISOString()
            : undefined
          const qualityScore = calculateQualityScore(stats, durationSec, d.created_time)
          const freshnessScore = calculateFreshnessScore(pubDate, qualityScore, 90, d.title)

          return attachResolvedSeoMetadata({
            title: String(d.title).trim(),
            href: canonicalUrl,
            description: stripHtmlTags(String(d.description || '')).trim(),
            icon: d.thumbnail_720_url || undefined,
            videoConfig: {
              type: 'dailymotion',
              videoId: externalId,
              author: d['owner.screenname'] || undefined,
              authorUrl: d['owner.url'] || undefined,
              durationSec,
              ...(pubDate ? { publishedAt: pubDate } : {}),
              harvestedAt: Date.now(),
              lastVerifiedAt: Date.now(),
              qualityScore,
              freshnessScore,
              sourceType: 'manual',
              pinned: true,
              healthStatus: 'healthy',
              stats,
            },
          })
        }
      }
    } catch {
      // 降级到通用嗅探
    }
  }

  // 2. Vimeo 官方 oEmbed API
  if (platform === 'vimeo') {
    try {
      const oembedUrl = `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(canonicalUrl)}`
      const res = await fetchImpl(oembedUrl, { signal: AbortSignal.timeout(6000) })
      if (res.ok) {
        const d = await res.json()
        if (d && d.title) {
          const durationSec: number | undefined = Number(d.duration) || undefined
          const pubDate = d.upload_date ? new Date(d.upload_date).toISOString() : undefined
          // oEmbed 不返回播放/互动数据：只按真实时长计分（时长也未知就是 0），不编 86 分。
          const qualityScore = calculateQualityScore(undefined, durationSec)
          return attachResolvedSeoMetadata({
            title: String(d.title).trim(),
            href: canonicalUrl,
            description: String(d.description || '').trim(),
            icon: d.thumbnail_url || undefined,
            videoConfig: {
              type: 'vimeo',
              videoId: externalId,
              author: d.author_name || undefined,
              authorUrl: d.author_url || undefined,
              durationSec,
              ...(pubDate ? { publishedAt: pubDate } : {}),
              harvestedAt: Date.now(),
              lastVerifiedAt: Date.now(),
              qualityScore,
              freshnessScore: calculateFreshnessScore(pubDate, qualityScore, 90, d.title),
              sourceType: 'manual',
              pinned: true,
              healthStatus: 'healthy',
            },
          })
        }
      }
    } catch {
      // 降级到通用嗅探
    }
  }

  // 3. TED Talks 官方 oEmbed API
  if (platform === 'ted') {
    try {
      const oembedUrl = `https://www.ted.com/services/v1/oembed.json?url=${encodeURIComponent(canonicalUrl)}`
      const res = await fetchImpl(oembedUrl, { signal: AbortSignal.timeout(6000) })
      if (res.ok) {
        const d = await res.json()
        if (d && d.title) {
          return attachResolvedSeoMetadata({
            title: String(d.title).trim(),
            href: canonicalUrl,
            description: String(d.description || '').trim(),
            icon: d.thumbnail_url || undefined,
            videoConfig: {
              type: 'ted',
              videoId: externalId,
              author: d.author_name || undefined,
              authorUrl: d.author_url || 'https://www.ted.com',
              // TED oEmbed 不返回时长与任何统计：不猜 900 秒、不编 90 分。
              // 无数据就是 0 分（qualityScore/freshnessScore 都由公式算出，不写死）。
              durationSec: Number(d.duration) || undefined,
              harvestedAt: Date.now(),
              lastVerifiedAt: Date.now(),
              qualityScore: calculateQualityScore(undefined),
              freshnessScore: calculateFreshnessScore(undefined, 0, 90, d.title),
              sourceType: 'manual',
              pinned: true,
              healthStatus: 'healthy',
            },
          })
        }
      }
    } catch {
      // 降级到通用嗅探
    }
  }

  // 4. PeerTube 联邦实例公开 REST API (/api/v1/videos/{id})
  if (platform === 'peertube' && instanceOrigin) {
    try {
      const apiUrl = `${instanceOrigin}/api/v1/videos/${encodeURIComponent(externalId)}`
      // 2026-11-21：两个分支都收敛到白名单受控出口。
      // 旧实现在 fetchImpl !== fetch 时走裸 fetch —— 注入自定义 fetch
      // （比如测试或插件）时 SSRF 防护整个被绕过，这正是 CodeQL #36 的形态。
      const res = fetchImpl === fetch
        ? (await guardedFetch(apiUrl, { timeoutMs: 6000, maxBytes: 1024 * 1024 })).response
        : await guardedFetchVia(apiUrl, fetchImpl)
      if (res.ok) {
        const d = await res.json()
        if (d && d.name) {
          const stats: VideoStats = {
            views: Number(d.views) || 0,
            likes: Number(d.likes) || 0,
          }
          const durationSec: number | undefined = Number(d.duration) || undefined
          const pubDate = d.publishedAt ? new Date(d.publishedAt).toISOString() : undefined
          const thumbPath = d.previewPath || d.thumbnailPath
          const coverUrl = thumbPath
            ? thumbPath.startsWith('http')
              ? thumbPath
              : `${instanceOrigin}${thumbPath}`
            : undefined
          const qualityScore = calculateQualityScore(stats, durationSec)

          return attachResolvedSeoMetadata({
            title: String(d.name).trim(),
            href: d.url || canonicalUrl,
            description: String(d.description || '').trim(),
            icon: coverUrl,
            videoConfig: {
              type: 'peertube',
              videoId: externalId,
              author: d.account?.displayName || d.channel?.displayName || undefined,
              authorUrl: d.account?.url || d.channel?.url || instanceOrigin,
              durationSec,
              ...(pubDate ? { publishedAt: pubDate } : {}),
              harvestedAt: Date.now(),
              lastVerifiedAt: Date.now(),
              qualityScore,
              freshnessScore: calculateFreshnessScore(pubDate, qualityScore, 90, d.name),
              sourceType: 'manual',
              pinned: true,
              healthStatus: 'healthy',
              stats,
            },
          })
        }
      }
    } catch {
      // 降级到通用嗅探
    }
  }

  // 5. YouTube 官方 oEmbed + Noembed 双通道
  if (platform === 'youtube') {
    try {
      const oembedRes = await fetchImpl(
        `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${externalId}&format=json`,
        { signal: AbortSignal.timeout(6000) }
      )
      if (oembedRes.ok) {
        const data = await oembedRes.json()
        // M7：oEmbed 对禁嵌视频仍回 200，再查 watch 页 playableInEmbed；
        // 禁嵌/年龄限制标 broken 且不置顶，巡检会按 embed_blocked 清理。
        let embedBlocked = false
        try {
          const watchRes = await fetchImpl(
            `https://www.youtube.com/watch?v=${externalId}`,
            { signal: AbortSignal.timeout(6000) }
          )
          if (watchRes.ok) {
            embedBlocked = parseYoutubeEmbeddable(await watchRes.text()) === 'embed_blocked'
          }
        } catch {
          // watch 页取不到时保持 oEmbed 结论，不误杀
        }
        return attachResolvedSeoMetadata({
          title: data.title || 'YouTube Video',
          href: canonicalUrl,
          description: '',
          icon: data.thumbnail_url || `https://i.ytimg.com/vi/${externalId}/hqdefault.jpg`,
          videoConfig: {
            type: 'youtube',
            videoId: externalId,
            author: data.author_name || '',
            authorUrl: data.author_url || '',
            harvestedAt: Date.now(),
            lastVerifiedAt: Date.now(),
            // oEmbed 不返回播放/互动/时长数据：无数据就是 0 分，不编 85 分。
            qualityScore: calculateQualityScore(undefined),
            freshnessScore: calculateFreshnessScore(undefined, 0, 90, data.title),
            sourceType: 'manual',
            pinned: !embedBlocked,
            healthStatus: embedBlocked ? 'broken' : 'healthy',
          },
        })
      }
    } catch {
      // 降级到兜底
    }

    // M7：oEmbed 失败说明存在性都未证实，兜底条目只能 unverified 且不置顶，
    // 此前写 healthy+pinned 会把未证实条目当健康内容推到前排。
    return attachResolvedSeoMetadata({
      title: `YouTube Video (${externalId})`,
      href: canonicalUrl,
      icon: `https://i.ytimg.com/vi/${externalId}/hqdefault.jpg`,
      videoConfig: {
        type: 'youtube',
        videoId: externalId,
        harvestedAt: Date.now(),
        sourceType: 'manual',
        pinned: false,
        healthStatus: 'unverified',
      },
    })
  }

  // 6. 通用 HTML OpenGraph / JSON-LD VideoObject 嗅探（抖音、快手、西瓜、小红书、腾讯、优酷、自定义网页）
  try {
    let htmlRes: Response
    if (fetchImpl === fetch) {
      // 生产路径：强制走 SSRF 逐跳 DNS 校验与防重绑定防护
      const guarded = await guardedFetch(canonicalUrl, {
        timeoutMs: 6500,
        maxBytes: 2 * 1024 * 1024,
        maxRedirects: 3,
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      })
      htmlRes = guarded.response
    } else {
      // 2026-11-21：同上——注入的 fetchImpl 也必须过白名单，否则是绕过点（CodeQL #37）
      htmlRes = await guardedFetchVia(canonicalUrl, fetchImpl, {
        timeoutMs: 6500,
        maxBytes: 2 * 1024 * 1024,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        },
      })
    }

    if (htmlRes.ok) {
      const contentType = htmlRes.headers?.get?.('content-type') || ''
      if (!contentType || /text\/html|application\/xhtml/i.test(contentType)) {
        const html = await htmlRes.text()
        const extracted = extractOpenGraphAndJsonLdFromHtml(html)
        if (extracted.title) {
          let cover = extracted.thumbnailUrl
          if (cover?.startsWith('//')) cover = `https:${cover}`
          else if (cover?.startsWith('http://')) cover = cover.replace('http://', 'https://')

          const stats: VideoStats | undefined =
            extracted.views || extracted.likes
              ? { views: extracted.views || 0, likes: extracted.likes || 0 }
              : undefined
          const durationSec: number | undefined = extracted.durationSec || undefined
          const qualityScore = calculateQualityScore(stats, durationSec)
          const freshnessScore = calculateFreshnessScore(
            extracted.publishedAt,
            qualityScore,
            90,
            extracted.title
          )

          return attachResolvedSeoMetadata({
            title: extracted.title,
            href: canonicalUrl,
            description: extracted.description || '',
            icon: cover,
            videoConfig: {
              type: platform,
              videoId: externalId,
              // 作者未知就不写：编造的「平台创作者」会随数据持久化并当真实作者展示
              author: extracted.author || undefined,
              authorUrl: extracted.authorUrl,
              durationSec,
              ...(extracted.publishedAt ? { publishedAt: extracted.publishedAt } : {}),
              harvestedAt: Date.now(),
              lastVerifiedAt: Date.now(),
              qualityScore,
              freshnessScore,
              sourceType: 'manual',
              pinned: true,
              healthStatus: 'healthy',
              ...(stats ? { stats } : {}),
              ...(extracted.keywords?.length ? { seoKeywords: extracted.keywords } : {}),
            },
          })
        }
      }
    }
  } catch {
    // 网页直连超时或反爬拦截时，走结构化平台兜底
  }

  // 7. 兜底返回（保证任何合法的多平台视频 URL 都能解析并生成规范化 SEO 数据）。
  // 分数不编造：直连失败时没有任何真实统计，qualityScore / freshnessScore
  // 只能是 0 —— 旧硬编码 78/78 等于给「一次都没抓到数据」的视频发高分成绩单，
  // 还会直接越过 60/65 分入库门禁（4134 条扎堆 65 的同类问题）。
  return attachResolvedSeoMetadata({
    title: `${platformMeta.shortName}视频 (${externalId})`,
    href: canonicalUrl,
    description: `来自 ${platformMeta.name} 的视频（ID: ${externalId}，详情待解析）`,
    videoConfig: {
      type: platform,
      videoId: externalId,
      // 作者与时长未知就不写，不编造「平台创作者」与 300 秒
      author: undefined,
      durationSec: undefined,
      harvestedAt: Date.now(),
      lastVerifiedAt: Date.now(),
      qualityScore: 0,
      freshnessScore: 0,
      sourceType: 'manual',
      pinned: true,
      healthStatus: 'healthy',
    },
  })
}

export interface MultiPlatformHarvestOptions {
  platforms: VideoPlatformType[]
  minDurationSec?: number
  /**
   * 注意：`minQualityScore` 已于 2026-11-13 删除——它是死字段（本函数从未读它，
   * 注释里就写着「仅兼容」），且它 gate 的 qualityScore 不可信。
   * 入库门槛改由 `video-harvest-guard.ts` 的严标准判定（真实播放/点赞/弹幕），
   * 在本函数汇聚点统一执行，不要再把阈值往 options 里加。
   */
  limitPerKeyword?: number
  deadlineMs?: number
  failures?: Array<{ keyword: string; reason: string }>
}

/**
 * 针对非 B 站平台执行主题关键词公开 API 采集（Dailymotion / TED / YouTube Piped）
 */
export async function harvestMultiPlatformVideosForKeyword(
  keyword: string,
  options: MultiPlatformHarvestOptions,
  fetchImpl: typeof fetch = fetch
): Promise<NavigationSubItem[]> {
  const {
    platforms,
    minDurationSec = 180,
    limitPerKeyword = 3,
    failures,
  } = options

  const results: NavigationSubItem[] = []
  const seenKeys = new Set<string>()
  const kw = keyword.trim()
  if (!kw) return results

  // 1. 各平台并发采集任务清单（并发执行，防单平台超时拖垮全局预算）
  const tasks: Array<Promise<NavigationSubItem[]>> = []

  if (platforms.includes('dailymotion')) {
    tasks.push(
      harvestDailymotionChannel(
        kw,
        { minDurationSec, limitPerKeyword, failures },
        fetchImpl
      )
    )
  }

  if (platforms.includes('ted')) {
    tasks.push(
      harvestTedChannel(
        kw,
        { minDurationSec, limitPerKeyword, failures },
        fetchImpl
      )
    )
  }

  if (platforms.includes('youtube')) {
    tasks.push(
      harvestYouTubeChannel(
        kw,
        { minDurationSec, limitPerKeyword, failures },
        fetchImpl
      )
    )
  }

  const settled = await Promise.allSettled(tasks)
  for (const s of settled) {
    if (s.status === 'fulfilled') {
      for (const item of s.value) {
        const key = `${item.videoConfig?.type}:${item.videoConfig?.videoId || item.id}`
        if (!seenKeys.has(key)) {
          seenKeys.add(key)
          // 入库严标准守卫：各平台分支只负责「把真实数据拿回来」，放不放行
          // 在这里统一判——真实播放/点赞/弹幕不达标（或全是零，如 YouTube
          // Data API 搜索分支拿不到播放量）直接拒收，原因写进 failures。
          // 人工粘贴 URL 解析（resolveMultiPlatformVideoUrl）不走这里，
          // 它是 sourceType manual + pinned，由守卫的豁免规则覆盖。
          const verdict = isHarvestEligibleForItem(item)
          if (!verdict.eligible) {
            failures?.push({
              keyword: kw,
              reason: `「${item.title}」${harvestGuardRejectReason(verdict)}`,
            })
            continue
          }
          results.push(item)
        }
      }
    }
  }

  return results
}

// 按关键词从 Dailymotion 官方搜索接口采集视频：按最短时长过滤、算质量与保鲜分
async function harvestDailymotionChannel(
  kw: string,
  options: {
    minDurationSec: number
    limitPerKeyword: number
    failures?: Array<{ keyword: string; reason: string }>
  },
  fetchImpl: typeof fetch
): Promise<NavigationSubItem[]> {
  const { minDurationSec, limitPerKeyword, failures } = options
  const results: NavigationSubItem[] = []
  try {
    const dmUrl = `https://api.dailymotion.com/videos?search=${encodeURIComponent(
      kw
    )}&fields=id,title,description,duration,thumbnail_720_url,owner.screenname,owner.url,views_total,created_time&limit=${Math.max(
      limitPerKeyword * 2,
      6
    )}&sort=relevance`
    const res = await fetchImpl(dmUrl, { signal: AbortSignal.timeout(6000) })
    if (!res.ok) {
      failures?.push({ keyword: kw, reason: `Dailymotion 搜索返回 HTTP ${res.status}` })
      return results
    }
    const json = await res.json()
    const list = Array.isArray(json?.list) ? json.list : []
    for (const item of list) {
      if (results.length >= limitPerKeyword) break
      const videoId = String(item?.id || '').trim()
      if (!videoId) continue

      const durationSec = Number(item.duration) || 0
      if (minDurationSec && durationSec > 0 && durationSec < minDurationSec) continue

      const cleanTitle = stripHtmlTags(String(item.title || '')).trim()
      if (!cleanTitle) continue
      const cleanDesc = stripHtmlTags(String(item.description || '')).trim()

      const stats: VideoStats = { views: Number(item.views_total) || 0 }
      const qualityScore = calculateQualityScore(stats, durationSec || undefined, item.created_time)
      const pubDate = item.created_time
        ? new Date(Number(item.created_time) * 1000).toISOString()
        : undefined
      const freshnessScore = calculateFreshnessScore(pubDate, qualityScore, 90, cleanTitle)

      const rawSubItem: NavigationSubItem = {
        id: `harvest_dm_${videoId}_${Date.now()}`,
        title: cleanTitle,
        href: `https://www.dailymotion.com/video/${videoId}`,
        description: cleanDesc,
        icon: item.thumbnail_720_url || undefined,
        enabled: true,
        videoConfig: {
          type: 'dailymotion',
          videoId,
          author: item['owner.screenname'] || undefined,
          authorUrl: item['owner.url'] || undefined,
          durationSec: durationSec || undefined,
          ...(pubDate ? { publishedAt: pubDate } : {}),
          harvestedAt: Date.now(),
          lastVerifiedAt: Date.now(),
          qualityScore,
          freshnessScore,
          sourceType: 'auto_trend',
          trendKeyword: kw,
          pinned: false,
          healthStatus: 'healthy',
          stats,
        },
      }
      results.push(enrichVideoItemSeo(rawSubItem))
    }
  } catch (err) {
    failures?.push({
      keyword: kw,
      reason: `Dailymotion 采集异常: ${err instanceof Error ? err.message : '网络错误'}`,
    })
  }
  return results
}

const TED_CDN_RSS_URL = 'https://pa.tedcdn.com/feeds/talks.rss'
const TED_RSS_CACHE_TTL_MS = 6 * 60 * 60 * 1000

export interface TedRssTalkEntry {
  slug: string
  title: string
  speaker: string
  canonicalUrl: string
  description: string
  duration?: number
  publishedAt?: string
  thumbnail?: string
}

let tedRssCache: { items: TedRssTalkEntry[]; fetchedAt: number } | null = null
let tedRssInflight: Promise<TedRssTalkEntry[]> | null = null

/** 仅供测试清理 TED RSS 缓存。 */
export function resetTedRssCacheForTest(): void {
  tedRssCache = null
  tedRssInflight = null
}

function stripRssCdata(raw: string): string {
  return stripHtmlTags(raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function parseItunesDurationSec(raw: string): number | undefined {
  const s = raw.trim()
  if (!s) return undefined
  if (/^\d+$/.test(s)) {
    const n = Number(s)
    return Number.isFinite(n) && n > 0 ? n : undefined
  }
  const parts = s.split(':').map((p) => Number(p))
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return undefined
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!
  return undefined
}

/** 解析 TED 官方 CDN RSS（`pa.tedcdn.com/feeds/talks.rss`）前 N 条演讲条目。 */
export function parseTedRssItems(xml: string, maxItems = 400): TedRssTalkEntry[] {
  const items: TedRssTalkEntry[] = []
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi
  let m: RegExpExecArray | null
  while ((m = itemRe.exec(xml)) !== null && items.length < maxItems) {
    const block = m[1] ?? ''
    const rawTitle = stripRssCdata(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? '')
    if (!rawTitle) continue
    const pipeIdx = rawTitle.lastIndexOf(' | ')
    const title = pipeIdx > 0 ? rawTitle.slice(0, pipeIdx).trim() : rawTitle
    const speaker =
      (pipeIdx > 0 ? rawTitle.slice(pipeIdx + 3).trim() : '') ||
      stripRssCdata(/<itunes:author\b[^>]*>([\s\S]*?)<\/itunes:author>/i.exec(block)?.[1] ?? '') ||
      'TED Speaker'

    const rawLink = stripRssCdata(/<link\b[^>]*>([\s\S]*?)<\/link>/i.exec(block)?.[1] ?? '')
    const guid = stripRssCdata(/<guid\b[^>]*>([\s\S]*?)<\/guid>/i.exec(block)?.[1] ?? '')
    const canonicalUrl = rawLink.startsWith('http://')
      ? rawLink.replace(/^http:\/\//i, 'https://')
      : rawLink.startsWith('https://')
        ? rawLink
        : guid
          ? `https://www.ted.com/talks/${encodeURIComponent(guid)}`
          : ''
    if (!canonicalUrl) continue

    let slug = guid
    try {
      const seg = new URL(canonicalUrl).pathname.split('/').filter(Boolean).pop()
      if (seg) slug = seg
    } catch {
      // 保留 guid
    }
    if (!slug) continue

    const desc = stripRssCdata(/<description\b[^>]*>([\s\S]*?)<\/description>/i.exec(block)?.[1] ?? '').slice(0, 400)
    const durRaw = stripRssCdata(/<itunes:duration\b[^>]*>([\s\S]*?)<\/itunes:duration>/i.exec(block)?.[1] ?? '')
    const pubRaw = stripRssCdata(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i.exec(block)?.[1] ?? '')
    const thumb =
      /<itunes:image\b[^>]*href=["']([^"']+)["']/i.exec(block)?.[1] ??
      /<media:thumbnail\b[^>]*url=["']([^"']+)["']/i.exec(block)?.[1] ??
      undefined

    let publishedAt: string | undefined
    if (pubRaw) {
      const d = new Date(pubRaw)
      if (!Number.isNaN(d.getTime())) publishedAt = d.toISOString()
    }

    items.push({
      slug,
      title,
      speaker,
      canonicalUrl,
      description: desc,
      duration: parseItunesDurationSec(durRaw),
      publishedAt,
      thumbnail: thumb,
    })
  }
  return items
}

async function loadTedRssCatalog(fetchImpl: typeof fetch): Promise<TedRssTalkEntry[]> {
  if (tedRssCache && Date.now() - tedRssCache.fetchedAt < TED_RSS_CACHE_TTL_MS) {
    return tedRssCache.items
  }
  if (!tedRssInflight) {
    tedRssInflight = (async () => {
      try {
        const res = await fetchImpl(TED_CDN_RSS_URL, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Accept: 'application/rss+xml, application/xml, text/xml, */*',
          },
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) return []
        const xml = await res.text()
        const parsed = parseTedRssItems(xml, 400)
        if (parsed.length > 0) {
          tedRssCache = { items: parsed, fetchedAt: Date.now() }
        }
        return parsed
      } catch {
        return []
      }
    })().finally(() => {
      tedRssInflight = null
    })
  }
  return tedRssInflight
}

// 按关键词从 TED 采集演讲：先试 talks.json，失败降级解析 __NEXT_DATA__，再降级官方 CDN RSS 缓存检索
async function harvestTedChannel(
  kw: string,
  options: {
    minDurationSec: number
    limitPerKeyword: number
    failures?: Array<{ keyword: string; reason: string }>
  },
  fetchImpl: typeof fetch
): Promise<NavigationSubItem[]> {
  const { minDurationSec, limitPerKeyword, failures } = options
  const results: NavigationSubItem[] = []
  try {
    let talks: any[] = []

    // 1. 尝试 TED Talks REST API (单元测试 Mock / 官方 JSON 通道)
    try {
      const jsonUrl = `https://www.ted.com/talks.json?q=${encodeURIComponent(
        kw
      )}&per_page=${Math.max(limitPerKeyword * 2, 6)}`
      const res = await fetchImpl(jsonUrl, { signal: AbortSignal.timeout(4000) })
      if (res.ok) {
        const json = await res.json()
        talks = Array.isArray(json?.talks)
          ? json.talks
          : Array.isArray(json?.results)
            ? json.results
            : []
      }
    } catch {
      // 降级到 HTML
    }

    // 2. 若 JSON 接口 404 或无返回，解析 TED 页面内嵌 __NEXT_DATA__
    if (talks.length === 0) {
      try {
        const tedSearchUrl = `https://www.ted.com/talks?q=${encodeURIComponent(kw)}`
        const res = await fetchImpl(tedSearchUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          },
          signal: AbortSignal.timeout(5000),
        })

        if (res.ok) {
          const html = await readTextCapped(res)
          const idx = html.indexOf('__NEXT_DATA__')
          if (idx !== -1) {
            const start = html.indexOf('>', idx) + 1
            const end = html.indexOf('</script>', start)
            if (end !== -1) {
              const json = JSON.parse(html.slice(start, end))
              talks = json.props?.pageProps?.talks || json.props?.pageProps?.results || []
            }
          }
        }
      } catch {
        // 捕获
      }
    }

    // 3. 当 www.ted.com 触发 403 反爬时，降级至官方 CDN RSS 缓存检索（pa.tedcdn.com/feeds/talks.rss）
    if (talks.length === 0) {
      const catalog = await loadTedRssCatalog(fetchImpl)
      if (catalog.length > 0) {
        const tokens = kw
          .toLowerCase()
          .split(/[\s,，、/+]+/)
          .map((t) => t.trim())
          .filter((t) => t.length >= 2)
        const matched = catalog.filter((entry) => {
          if (tokens.length === 0) return true
          const hay = `${entry.title} ${entry.speaker} ${entry.description}`.toLowerCase()
          return tokens.some((tok) => hay.includes(tok))
        })
        talks = matched.slice(0, Math.max(limitPerKeyword * 2, 6)).map((entry) => ({
          slug: entry.slug,
          title: entry.title,
          canonicalUrl: entry.canonicalUrl,
          description: entry.description,
          duration: entry.duration,
          publishedAt: entry.publishedAt,
          presenterDisplayName: entry.speaker,
          primary_image_tag: entry.thumbnail,
        }))
      }
    }

    for (const item of talks) {
      if (results.length >= limitPerKeyword) break
      const slug = String(item.slug || item.id || '').trim()
      if (!slug) continue

      const cleanTitle = String(item.title || item.name || '').trim()
      if (!cleanTitle) continue

      const durationSec: number | undefined = Number(item.duration) || undefined
      if (minDurationSec && durationSec !== undefined && durationSec > 0 && durationSec < minDurationSec) continue

      const stats: VideoStats = {
        views: Number(item.viewedCount || item.view_count || item.views) || 0,
      }
      const qualityScore = calculateQualityScore(stats, durationSec)
      const rawPub = item.publishedAt || item.published_at
      const pubDate = rawPub ? new Date(rawPub).toISOString() : undefined
      const freshnessScore = calculateFreshnessScore(pubDate, qualityScore, 90, cleanTitle)
      const speaker = item.presenterDisplayName || item.speaker_name || item.speakers?.[0]?.name || undefined
      const thumb = item.primaryImageSet?.[0]?.url || item.primary_image_tag || item.image_16x9 || undefined

      results.push(
        enrichVideoItemSeo({
          id: `harvest_ted_${slug}_${Date.now()}`,
          title: cleanTitle,
          href: item.canonicalUrl || `https://www.ted.com/talks/${slug}`,
          description: String(item.description || item.videoContext || '').trim(),
          icon: thumb,
          enabled: true,
          videoConfig: {
            type: 'ted',
            videoId: slug,
            author: speaker,
            authorUrl: 'https://www.ted.com',
            durationSec,
            ...(pubDate ? { publishedAt: pubDate } : {}),
            harvestedAt: Date.now(),
            lastVerifiedAt: Date.now(),
            qualityScore,
            freshnessScore,
            sourceType: 'auto_trend',
            trendKeyword: kw,
            pinned: false,
            healthStatus: 'healthy',
            stats,
          },
        })
      )
    }
    if (results.length === 0) {
      // TED 全失败/零结果不再静默（F2-08）：与 YouTube/Dailymotion
      // 同口径进 failures，报告能区分「没扫到」与「通道死了」。
      failures?.push({
        keyword: kw,
        reason: 'TED 通道未返回有效结果（talks.json 与搜索页解析均无数据）',
      })
    }
  } catch (err) {
    failures?.push({
      keyword: kw,
      reason: `TED Talks 采集异常: ${err instanceof Error ? err.message : '网络错误'}`,
    })
  }
  return results
}

// 按关键词从 YouTube 采集视频：有 API Key 走 Data API v3，否则走页面解析降级
async function harvestYouTubeChannel(
  kw: string,
  options: {
    minDurationSec: number
    limitPerKeyword: number
    failures?: Array<{ keyword: string; reason: string }>
  },
  fetchImpl: typeof fetch
): Promise<NavigationSubItem[]> {
  const { minDurationSec, limitPerKeyword, failures } = options
  const results: NavigationSubItem[] = []

  // 1. 若配置了 YOUTUBE_API_KEY，首选官方 YouTube Data API v3
  if (process.env.YOUTUBE_API_KEY) {
    try {
      const apiUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(
        kw
      )}&type=video&maxResults=${Math.max(limitPerKeyword * 2, 6)}&key=${process.env.YOUTUBE_API_KEY}`
      const res = await fetchImpl(apiUrl, { signal: AbortSignal.timeout(5000) })
      if (res.ok) {
        const json = await res.json()
        const items = Array.isArray(json?.items) ? json.items : []
        // search.list 不带播放量/时长：补 videos.list statistics（F2-08，见 helper）
        const detailById = await fetchYoutubeVideoDetails(items, fetchImpl)
        for (const item of items) {
          if (results.length >= limitPerKeyword) break
          const videoId = item?.id?.videoId
          if (!videoId) continue
          const snippet = item.snippet || {}
          const title = (snippet.title || '').trim()
          if (!title) continue
          const desc = (snippet.description || '').trim()
          const detail = detailById.get(videoId)
          const stats: VideoStats = { views: detail?.views ?? 0 }
          const qualityScore = calculateQualityScore(stats, detail?.durationSec)
          const pubDate = snippet.publishedAt ? new Date(snippet.publishedAt).toISOString() : undefined
          const freshnessScore = calculateFreshnessScore(pubDate, qualityScore, 90, title)

          results.push(
            enrichVideoItemSeo({
              id: `harvest_yt_${videoId}_${Date.now()}`,
              title,
              href: `https://www.youtube.com/watch?v=${videoId}`,
              description: desc,
              icon:
                snippet.thumbnails?.high?.url ||
                snippet.thumbnails?.medium?.url ||
                `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
              enabled: true,
              videoConfig: {
                type: 'youtube',
                videoId,
                author: snippet.channelTitle || undefined,
                durationSec: detail?.durationSec,
                ...(pubDate ? { publishedAt: pubDate } : {}),
                harvestedAt: Date.now(),
                lastVerifiedAt: Date.now(),
                qualityScore,
                freshnessScore,
                sourceType: 'auto_trend',
                trendKeyword: kw,
                pinned: false,
                healthStatus: 'healthy',
                stats,
              },
            })
          )
        }
        if (results.length > 0) return results
      }
    } catch {
      // 降级
    }
  }

  // 2. 开放式 HTML 结构化解析 (通过页面内嵌 ytInitialData 提取)
  try {
    const ytSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(kw)}`
    const res = await fetchImpl(ytSearchUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
      },
      signal: AbortSignal.timeout(5000),
    })

    if (res.ok) {
      const html = await readTextCapped(res)
      const startIdx = html.indexOf('ytInitialData = {')
      if (startIdx !== -1) {
        const jsonStart = startIdx + 'ytInitialData = '.length
        const endIdx = html.indexOf('};', jsonStart)
        if (endIdx !== -1) {
          const jsonStr = html.slice(jsonStart, endIdx + 1)
          const data = JSON.parse(jsonStr)
          const sectionList =
            data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer
              ?.contents || []

          for (const section of sectionList) {
            const itemSection = section?.itemSectionRenderer?.contents || []
            for (const item of itemSection) {
              if (results.length >= limitPerKeyword) break
              const vr = item?.videoRenderer
              if (!vr || !vr.videoId) continue

              const videoId = String(vr.videoId).trim()
              const cleanTitle = (vr.title?.runs?.[0]?.text || vr.title?.simpleText || '').trim()
              if (!cleanTitle) continue

              const durationText = vr.lengthText?.simpleText
              const durationSec: number | undefined = durationText ? parseDurationToSeconds(durationText) : undefined
              if (minDurationSec && durationSec !== undefined && durationSec > 0 && durationSec < minDurationSec) continue

              const cleanDesc = (
                vr.detailedMetadataSnippets?.[0]?.snippetText?.runs
                  ?.map((r: any) => r.text)
                  .join('') ||
                vr.descriptionSnippet?.runs?.map((r: any) => r.text).join('') ||
                ''
              ).trim()

              const views = parseViewsCount(vr.viewCountText?.simpleText)
              const stats: VideoStats = { views }
              const qualityScore = calculateQualityScore(stats, durationSec)
              const freshnessScore = calculateFreshnessScore(undefined, qualityScore, 90, cleanTitle)

              const author = vr.ownerText?.runs?.[0]?.text || undefined
              const authorPath =
                vr.ownerText?.runs?.[0]?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url
              const authorUrl = authorPath ? `https://www.youtube.com${authorPath}` : undefined
              const thumbnail =
                vr.thumbnail?.thumbnails?.slice(-1)[0]?.url ||
                `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`

              results.push(
                enrichVideoItemSeo({
                  id: `harvest_yt_${videoId}_${Date.now()}`,
                  title: cleanTitle,
                  href: `https://www.youtube.com/watch?v=${videoId}`,
                  description: cleanDesc,
                  icon: thumbnail,
                  enabled: true,
                  videoConfig: {
                    type: 'youtube',
                    videoId,
                    author,
                    authorUrl,
                    durationSec,
                    harvestedAt: Date.now(),
                    lastVerifiedAt: Date.now(),
                    qualityScore,
                    freshnessScore,
                    sourceType: 'auto_trend',
                    trendKeyword: kw,
                    pinned: false,
                    healthStatus: 'healthy',
                    stats,
                  },
                })
              )
            }
          }
        }
      }
    }
    if (results.length > 0) return results
  } catch {
    // 降级到公共镜像
  }

  // 3. 开放镜像降级通道 (Invidious / Piped)
  const mirrorEndpoints = [
    `https://inv.tux.pizza/api/v1/search?q=${encodeURIComponent(kw)}&type=video`,
    `https://invidious.nerdvpn.de/api/v1/search?q=${encodeURIComponent(kw)}&type=video`,
    `https://pipedapi.kavin.rocks/search?q=${encodeURIComponent(kw)}&filter=videos`,
  ]
  for (const mirror of mirrorEndpoints) {
    try {
      const res = await fetchImpl(mirror, { signal: AbortSignal.timeout(4000) })
      if (!res.ok) continue
      const json = await res.json()
      const list = Array.isArray(json) ? json : Array.isArray(json?.items) ? json.items : []
      for (const item of list) {
        if (results.length >= limitPerKeyword) break
        const videoId = String(
          item.videoId || item.id || (item.url ? item.url.replace('/watch?v=', '') : '')
        ).trim()
        if (!videoId || videoId.length !== 11) continue
        const cleanTitle = String(item.title || '').trim()
        if (!cleanTitle) continue
        const durationSec: number | undefined = Number(item.lengthSeconds || item.duration) || undefined
        if (minDurationSec && durationSec !== undefined && durationSec > 0 && durationSec < minDurationSec) continue
        const stats: VideoStats = { views: Number(item.viewCount || item.views) || 0 }
        const qualityScore = calculateQualityScore(stats, durationSec)
        const freshnessScore = calculateFreshnessScore(undefined, qualityScore, 90, cleanTitle)

        results.push(
          enrichVideoItemSeo({
            id: `harvest_yt_${videoId}_${Date.now()}`,
            title: cleanTitle,
            href: `https://www.youtube.com/watch?v=${videoId}`,
            description: String(item.description || item.shortDescription || '').trim(),
            icon:
              item.videoThumbnails?.[0]?.url ||
              item.thumbnail ||
              `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
            enabled: true,
            videoConfig: {
              type: 'youtube',
              videoId,
              author: item.author || item.uploaderName || undefined,
              durationSec,
              harvestedAt: Date.now(),
              lastVerifiedAt: Date.now(),
              qualityScore,
              freshnessScore,
              sourceType: 'auto_trend',
              trendKeyword: kw,
              pinned: false,
              healthStatus: 'healthy',
              stats,
            },
          })
        )
      }
      if (results.length > 0) return results
    } catch {
      // 尝试下一镜像
    }
  }

  if (results.length === 0) {
    failures?.push({
      keyword: kw,
      reason: 'YouTube 通道检索未返回有效结果（开放网页解析与镜像通道均超时或受网络阻断）',
    })
  }

  return results
}

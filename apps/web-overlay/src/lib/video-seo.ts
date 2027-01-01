import type { NavigationSubItem, VideoChapter, VideoPlatformType } from '@/types/navigation'

// 章节秒数只认有限数字：负数钳到 0、小数取整；字符串/NaN/Infinity 返回 null（调用方跳过该 Clip，不编造）
function sanitizeChapterSec(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  return Math.max(0, Math.floor(v))
}

// 解析章节起始秒：time/timeSec/startTime 任一存在就必须合法，脏值返回 null；
// 三者都缺失保留旧口径 0。ch 本身为 null/非对象（脏目录数据）返回 null，不抛错炸详情页。
function resolveChapterSec(ch: unknown): number | null {
  if (!ch || typeof ch !== 'object') return null
  const rec = ch as Record<string, unknown>
  for (const key of ['time', 'timeSec', 'startTime']) {
    if (rec[key] !== undefined && rec[key] !== null) return sanitizeChapterSec(rec[key])
  }
  return 0
}

/**
 * 详情页渲染面章节清洗（与上方 Clip 同口径）：目录数据可含 null/非对象/空标题/
 * 脏起始秒元素，渲染前逐条跳过，绝不让一条毒数据炸掉整页；非数组按无章节。
 */
export function cleanVideoChaptersForRender(
  chapters: unknown,
): Array<{ title: string; startSec: number }> {
  if (!Array.isArray(chapters)) return []
  const out: Array<{ title: string; startSec: number }> = []
  for (const ch of chapters) {
    if (!ch || typeof ch !== 'object') continue
    const title = (ch as Record<string, unknown>).title
    if (typeof title !== 'string' || !title.trim()) continue
    const startSec = resolveChapterSec(ch)
    if (startSec === null) continue
    out.push({ title, startSec })
  }
  return out
}

/**
 * 详情页渲染面字幕清洗：null/非对象/空文本/脏起始秒逐条跳过，不编造 0 秒假时间戳。
 */
export function cleanVideoTranscriptForRender(
  transcript: unknown,
): Array<{ startSec: number; text: string }> {
  if (!Array.isArray(transcript)) return []
  const out: Array<{ startSec: number; text: string }> = []
  for (const line of transcript) {
    if (!line || typeof line !== 'object') continue
    const rec = line as Record<string, unknown>
    if (typeof rec.text !== 'string' || !rec.text.trim()) continue
    const startSec = sanitizeChapterSec(rec.startSec)
    if (startSec === null) continue
    out.push({ startSec, text: rec.text })
  }
  return out
}

// 互动计数只认有限安全整数：上游 1e999/Infinity/超大值/小数不进 JSON-LD 与 sitemap，非法省略不编造
function cleanInteractionCount(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > Number.MAX_SAFE_INTEGER) return null
  const floored = Math.floor(v)
  return floored > 0 ? floored : null
}

interface VideoSeoAuditReport {
  totalVideos: number
  indexableVideos: number
  excludedBrokenOrDisabled: number
  withRichDescription: number
  withHttpsThumbnail: number
  withKeyMomentsChapters: number
  withSeoKeywords: number
  seoScore: number
  platformBreakdown: Record<string, number>
  recommendations: string[]
}

const PLATFORM_DISPLAY_NAMES: Record<string, string> = {
  bilibili: '哔哩哔哩 (Bilibili)',
  youtube: 'YouTube',
  vimeo: 'Vimeo',
  ted: 'TED Talks',
  dailymotion: 'Dailymotion',
  peertube: 'PeerTube',
  custom: '精选视频源',
}

const TECH_KEYWORD_DICTIONARY = [
  'AI', 'Agent', 'LLM', 'DeepSeek', 'Claude', 'GPT', 'Cursor', 'MCP', 'RAG',
  'Next.js', 'React', 'Vue', 'TypeScript', 'Rust', 'Go', 'Python', 'Kubernetes',
  'Docker', 'Cilium', 'eBPF', 'Prometheus', 'Grafana', 'DevOps', 'Cloud Native',
  '微服务', '架构', '大模型', '全栈', '前端', '后端', '云原生', '算法', '性能优化',
  '分布式', '数据库', 'PostgreSQL', 'Redis', 'Linux', 'WebAssembly', 'WebGPU',
]

/**
 * 将秒数转换为符合 Schema.org / Google Video Object 标准的 ISO 8601 Duration。
 * 小于 3600 秒时保持 `PT{M}M{S}S` 格式（如 1540s -> `PT25M40S`）。
 * 时长缺失/非法时返回 undefined——结构化数据宁可缺字段，不编造 10 分钟。
 */
export function formatIso8601Duration(durationSec?: number): string | undefined {
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) {
    return undefined
  }
  const total = Math.max(1, Math.floor(durationSec))
  if (total < 3600) {
    const mins = Math.floor(total / 60)
    const secs = total % 60
    return `PT${mins}M${secs}S`
  }
  const hours = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  return `PT${hours}H${mins}M${secs}S`
}

import { buildVideoEmbedUrlForSeo } from './video-embed-url'
import { isSafeHttpUrl } from './safe-url'
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}
export { buildVideoEmbedUrlForSeo }

/**
 * 从视频标题、描述、分类与作者中提取高价值 SEO 关键词（去重，上限 12 个）。
 */
export function extractVideoSeoKeywords(
  item: NavigationSubItem,
  categoryTitle?: string
): string[] {
  const keywords = new Set<string>()
  const config = item.videoConfig

  // 1. 已有标签与预设 SEO 词
  for (const tag of item.tags || []) {
    if (tag && tag.trim()) keywords.add(tag.trim())
  }
  for (const kw of config?.seoKeywords || []) {
    if (kw && kw.trim()) keywords.add(kw.trim())
  }
  if (config?.trendKeyword?.trim()) {
    keywords.add(config.trendKeyword.trim())
  }
  if (categoryTitle?.trim()) {
    keywords.add(categoryTitle.trim())
  }

  // 2. 匹配技术词典
  const haystack = `${item.title || ''} ${item.description || ''}`.toLowerCase()
  for (const dictWord of TECH_KEYWORD_DICTIONARY) {
    if (haystack.includes(dictWord.toLowerCase())) {
      keywords.add(dictWord)
    }
  }

  // 3. 提取标题中括号或书名号内的专题词
  const bracketMatches = (item.title || '').match(/【([^】]{2,16})】|\[([^\]]{2,16})\]/g) || []
  for (const raw of bracketMatches) {
    const cleaned = raw.replace(/^[【\[]|[】\]]$/g, '').trim()
    if (cleaned && !/保姆级|必看|合集|全套|最新/.test(cleaned)) {
      keywords.add(cleaned)
    }
  }

  // 4. 补充创作者与平台词
  if (config?.author && config.author !== '未知UP主') {
    keywords.add(config.author.trim())
  }
  const platformName = Object.hasOwn(PLATFORM_DISPLAY_NAMES, config?.type || '') ? PLATFORM_DISPLAY_NAMES[config?.type || ''] : undefined
  if (platformName) {
    keywords.add(platformName.split(' ')[0])
  }
  // 不无条件加「视频教程」：关键词只来自标题/描述/标签/分类的真实命中

  return Array.from(keywords).slice(0, 12)
}

/**
 * 清洗并生成符合搜索引擎最佳展示长度（30-65 字符）的 SEO Title 与（80-160 字符）SEO Description。
 */
export function buildCleanSeoMeta(
  item: NavigationSubItem,
  categoryTitle?: string
): {
  seoSlug: string
  seoTitle: string
  seoDescription: string
  seoKeywords: string[]
  indexable: boolean
} {
  const config = item.videoConfig
  const platform: VideoPlatformType = config?.type || 'custom'
  const rawId = config?.bvid || config?.videoId || item.id || 'video'
  const safeId = String(rawId).replace(/[^a-zA-Z0-9_-]/g, '-')
  const seoSlug = `${platform}-${safeId}`.toLowerCase()

  // 清理连续感叹号与冗余噪声，保留核心技术标题
  const rawTitle = (item.title || '未命名视频')
    .replace(/!{2,}|！{2,}/g, '！')
    .replace(/\s+/g, ' ')
    .trim()

  const authorSuffix = config?.author ? ` - ${config.author}` : ''
  const catSuffix = categoryTitle ? ` | ${categoryTitle}` : ''
  const seoTitle =
    rawTitle.length <= 48
      ? `${rawTitle}${authorSuffix}${catSuffix}`.slice(0, 68)
      : rawTitle.slice(0, 65)

  // 脏时长（Infinity/负数/超大值）省略不编造，与 formatIso8601Duration、视频 sitemap 同口径；
  // 超过 sitemap 封顶 28800s 的值不封顶冒充，直接不写时长句。
  const rawDurationSec = config?.durationSec
  const durationMin =
    typeof rawDurationSec === 'number' &&
    Number.isFinite(rawDurationSec) &&
    rawDurationSec > 0 &&
    rawDurationSec <= 28800
      ? Math.max(1, Math.round(rawDurationSec / 60))
      : null
  const platformLabel = (Object.hasOwn(PLATFORM_DISPLAY_NAMES, platform) ? PLATFORM_DISPLAY_NAMES[platform] : undefined) || '精选视频'
  const rawDesc = (item.description || '').replace(/\s+/g, ' ').trim()

  let seoDescription = rawDesc
  if (!seoDescription || seoDescription.length < 35) {
    // 只拼可核实的事实（标题/作者/分类/时长/已知平台），不编造内容断言
    const parts: string[] = [
      `《${rawTitle}》`,
      config?.author ? `由 ${config.author} 创作分享` : '',
      categoryTitle ? `归属「${categoryTitle}」专栏` : '',
      durationMin ? `全片时长约 ${durationMin} 分钟` : '',
      config?.type ? `来源平台：${platformLabel}` : '',
    ].filter(Boolean)
    seoDescription = parts.join('，')
  }
  if (seoDescription.length > 160) {
    seoDescription = `${seoDescription.slice(0, 157)}...`
  }

  const seoKeywords = extractVideoSeoKeywords(item, categoryTitle)
  // 显式 indexable=false 是运营/治理的收录决定，enrich 只补元数据、不覆写它；
  // 否则详情页 noindex 口径与 sitemap/RSS/audit 互相矛盾（seo-index 路由按 !==false 过滤）。
  const indexable =
    item.enabled !== false && config?.healthStatus !== 'broken' && config?.indexable !== false

  return {
    seoSlug,
    seoTitle,
    seoDescription,
    seoKeywords,
    indexable,
  }
}

/**
 * 在视频采集入库时自动为其注入完整的 SEO 元数据、标签与收录标识。
 */
export function enrichVideoItemSeo(
  item: NavigationSubItem,
  categoryTitle?: string
): NavigationSubItem {
  if (!item.videoConfig) return item
  const meta = buildCleanSeoMeta(item, categoryTitle)
  const mergedTags = Array.from(new Set([...(item.tags || []), ...meta.seoKeywords.slice(0, 6)]))

  // 规范化封面地址为 https，防止搜索引擎因为 Mixed Content 拒收缩略图
  let normalizedIcon = item.icon
  if (normalizedIcon?.startsWith('//')) {
    normalizedIcon = `https:${normalizedIcon}`
  } else if (normalizedIcon?.startsWith('http://')) {
    normalizedIcon = `https://${normalizedIcon.slice('http://'.length)}`
  }

  return {
    ...item,
    icon: normalizedIcon,
    // 不把合成的 SEO 描述写回展示用 description（会冒充原始简介）
    description: item.description,
    tags: mergedTags,
    videoConfig: {
      ...item.videoConfig,
      seoSlug: item.videoConfig.seoSlug || meta.seoSlug,
      seoTitle: item.videoConfig.seoTitle || meta.seoTitle,
      seoDescription: item.videoConfig.seoDescription || meta.seoDescription,
      seoKeywords: item.videoConfig.seoKeywords?.length ? item.videoConfig.seoKeywords : meta.seoKeywords,
      indexable: meta.indexable,
      lastIndexedAt: Date.now(),
    },
  }
}

/**
 * Generates Schema.org compliant VideoObject JSON-LD for rich snippet indexing,
 * including Google Search Key Moments (`hasPart: Clip[]`), `SeekToAction`, and `InteractionCounter`.
 */
export function generateVideoObjectSchema(
  item: NavigationSubItem,
  siteUrl: string = 'https://devops.example.com',
  categoryTitle?: string
): Record<string, unknown> {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '')
  const config = item.videoConfig
  // 发布日缺失/非法时省略 uploadDate，不拿当前时间冒充发布时间
  const parsedPublishedAt = config?.publishedAt ? new Date(config.publishedAt) : null
  const uploadDate =
    parsedPublishedAt && Number.isFinite(parsedPublishedAt.getTime())
      ? parsedPublishedAt.toISOString()
      : undefined

  const embedUrl = buildVideoEmbedUrlForSeo(item)
  const durationIso = formatIso8601Duration(config?.durationSec)
  const canonicalVideoUrl = `${cleanSiteUrl}/videos/v/${encodeURIComponent(item.id)}`

  // 默认缩略图必须指向真实存在的资产（旧 /assets/cover/default-video.jpg 不存在，恒 404）
  let thumbUrl = `${cleanSiteUrl}/og-default.png`
  if (item.icon) {
    if (item.icon.startsWith('//')) {
      thumbUrl = `https:${item.icon}`
    } else if (item.icon.startsWith('http://')) {
      thumbUrl = `https://${item.icon.slice('http://'.length)}`
    } else if (item.icon.startsWith('https://')) {
      thumbUrl = item.icon
    }
  }

  const keywords = config?.seoKeywords?.length
    ? config.seoKeywords
    : extractVideoSeoKeywords(item, categoryTitle)

  // 构建 Google Search Key Moments (Clip 结构化章节)，支持在搜索结果直接渲染视频进度节点
  const clips: Array<Record<string, unknown>> = []
  // chapters 非数组（脏目录数据）按无章节处理，不迭代字符串产无名 Clip
  const chapters: VideoChapter[] = Array.isArray(config?.chapters) ? config.chapters : []
  if (chapters.length > 0 && !config?.synthetic) {
    for (let i = 0; i < chapters.length; i++) {
      const ch = chapters[i]
      // null/非对象元素、脏起始秒、空标题一律跳过该章，不抛错、不产 name:null 的 Clip
      if (!ch || typeof ch !== 'object') continue
      if (typeof ch.title !== 'string' || !ch.title.trim()) continue
      const startOffset = resolveChapterSec(ch)
      if (startOffset === null) continue
      const nextChapter = chapters[i + 1]
      // 终点只认真实数据（章节 endTime / 下一章起点 / 视频总时长）且必须合法；
      // 脏终点或都没有就不产出这条 Clip，不编 startOffset+180 的假终点。
      const endOffset =
        ch.endTime !== undefined && ch.endTime !== null
          ? sanitizeChapterSec(ch.endTime)
          : nextChapter !== undefined
            ? resolveChapterSec(nextChapter)
            : sanitizeChapterSec(config?.durationSec)
      if (endOffset === null || endOffset <= startOffset) continue

      clips.push({
        '@type': 'Clip',
        'name': ch.title,
        'startOffset': startOffset,
        'endOffset': Math.max(startOffset + 1, endOffset),
        'url': `${canonicalVideoUrl}?t=${startOffset}`,
      })
    }
  }

  // 构建互动统计数据 (InteractionCounter)
  const interactionStatistic: Array<Record<string, unknown>> = []
  const cleanViews = cleanInteractionCount(config?.stats?.views)
  if (cleanViews !== null) {
    interactionStatistic.push({
      '@type': 'InteractionCounter',
      'interactionType': { '@type': 'WatchAction' },
      'userInteractionCount': cleanViews,
    })
  }
  const cleanLikes = cleanInteractionCount(config?.stats?.likes)
  if (cleanLikes !== null) {
    interactionStatistic.push({
      '@type': 'InteractionCounter',
      'interactionType': { '@type': 'LikeAction' },
      'userInteractionCount': cleanLikes,
    })
  }

  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    '@id': canonicalVideoUrl,
    'name': item.title,
    'description': item.description || config?.seoDescription || item.title,
    'thumbnailUrl': [thumbUrl],
    ...(uploadDate ? { 'uploadDate': uploadDate } : {}),
    ...(durationIso ? { 'duration': durationIso } : {}),
    // 脏 href/embed（空、非 http(s)、userinfo、控制字符）省略字段，不进结构化数据
    ...(isSafeHttpUrl(embedUrl) ? { 'embedUrl': embedUrl } : {}),
    ...(item.href && isSafeHttpUrl(item.href) ? { 'contentUrl': item.href } : {}),
    'url': canonicalVideoUrl,
    'inLanguage': 'zh-CN',
    // isFamilyFriendly 无来源字段支撑，不硬编码 true 冒充审核结论
    'keywords': keywords.join(', '),
    // 作者缺失时省略，不编造「技术导师」
    ...(config?.author
      ? {
          'author': {
            '@type': 'Person',
            'name': config.author,
            ...(config.authorUrl && isSafeHttpUrl(config.authorUrl) ? { 'url': config.authorUrl } : {}),
          },
        }
      : {}),
    'potentialAction': {
      '@type': 'SeekToAction',
      'target': `${canonicalVideoUrl}?t={seek_to_second_number}`,
      'query-input': 'required name=seek_to_second_number',
    },
  }

  if (categoryTitle) {
    schema.genre = categoryTitle
  }
  if (clips.length > 0) {
    schema.hasPart = clips
  }
  if (interactionStatistic.length > 0) {
    schema.interactionStatistic = interactionStatistic
  }

  return schema
}

/**
 * 生成视频详情页的 Schema.org BreadcrumbList 面包屑结构化数据。
 */
export function generateVideoBreadcrumbSchema(
  item: NavigationSubItem,
  siteUrlOrCategoryTitle: string = 'https://devops.example.com',
  categoryOrId?: { id: string; title: string } | string,
  maybeSiteUrl?: string
): Record<string, unknown> {
  const isLegacyOrder = typeof categoryOrId === 'string'
  const rawSiteUrl = isLegacyOrder
    ? maybeSiteUrl || 'https://devops.example.com'
    : siteUrlOrCategoryTitle
  const category = isLegacyOrder
    ? { id: categoryOrId, title: siteUrlOrCategoryTitle }
    : categoryOrId
  const cleanSiteUrl = rawSiteUrl.replace(/\/+$/, '')
  const itemListElement: Array<Record<string, unknown>> = [
    {
      '@type': 'ListItem',
      'position': 1,
      'name': '首页',
      'item': cleanSiteUrl,
    },
    {
      '@type': 'ListItem',
      'position': 2,
      'name': '视频教程中心',
      'item': `${cleanSiteUrl}/videos`,
    },
  ]

  if (category) {
    itemListElement.push({
      '@type': 'ListItem',
      'position': 3,
      'name': category.title,
      'item': `${cleanSiteUrl}/videos#${encodeURIComponent(category.id)}`,
    })
  }

  itemListElement.push({
    '@type': 'ListItem',
    'position': itemListElement.length + 1,
    'name': item.title,
    'item': `${cleanSiteUrl}/videos/v/${encodeURIComponent(item.id)}`,
  })

  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    'itemListElement': itemListElement,
  }
}

/**
 * 生成视频聚合列表的 Schema.org ItemList 结构化数据，提升列表页与专题页收录。
 */
export function generateVideoItemListSchema(
  items: NavigationSubItem[],
  siteUrl: string = 'https://devops.example.com',
  listName: string = '精选技术视频教程列表'
): Record<string, unknown> {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '')
  const validItems = items
    // 与详情页 robots 同口径（v/[id]/page.tsx）：运营显式 indexable=false
    // 的条目不得进索引页 ItemList；空 id/title 剔除，防拼出 /videos/v/ 空链。
    .filter(it => it.id?.trim() && it.title?.trim() && it.enabled !== false && it.videoConfig && it.videoConfig.indexable !== false && it.videoConfig.healthStatus !== 'broken')
    .slice(0, 50)

  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    'name': listName,
    'numberOfItems': validItems.length,
    'itemListElement': validItems.map((it, idx) => ({
      '@type': 'ListItem',
      'position': idx + 1,
      'url': `${cleanSiteUrl}/videos/v/${encodeURIComponent(it.id)}`,
      'name': it.title,
    })),
  }
}

/**
 * videos sitemap 子片大小：协议上限 50000 条/50MB，但 2026-12-23 公网直测
 * 单文件 6063 条已 7.92MB/41.6s。取 1000 条/片，单片约 1.3MB，
 * 生成与抓取都可控；/videos/sitemap.xml 改为 sitemap index 指向子片。
 */
export const VIDEO_SITEMAP_SHARD_SIZE = 1000

/** 与详情页 robots 口径一致：noindex 的视频不进 sitemap，也不占分片名额。 */
function isVideoSitemapIndexable(item: NavigationSubItem): boolean {
  return (
    !!item.videoConfig &&
    item.enabled !== false &&
    item.videoConfig.healthStatus !== 'broken' &&
    item.videoConfig.indexable !== false
  )
}

/**
 * 单条视频的真实 lastmod：优先 harvestedAt（采集入库时间，详情页内容
 * 自此存在），缺失回落 publishedAt（源站发布时间）；两者皆无/非法返回
 * null 省略标签——不拿当前时间或探测时间造假，搜索引擎会因此忽略整表。
 */
export function videoSitemapLastmod(item: NavigationSubItem): string | null {
  const config = item.videoConfig
  if (!config) return null
  for (const raw of [config.harvestedAt, config.publishedAt]) {
    if (raw === undefined || raw === null || raw === '') continue
    const parsed = new Date(raw)
    const time = parsed.getTime()
    if (Number.isFinite(time) && time > 0) return parsed.toISOString()
  }
  return null
}

/** 可索引条目需要的子片数（0 条为 0）。 */
export function videoSitemapShardCount(items: NavigationSubItem[]): number {
  const count = items.filter(isVideoSitemapIndexable).length
  return Math.ceil(count / VIDEO_SITEMAP_SHARD_SIZE)
}

/**
 * sitemap index：列全子片 /videos/sitemap/{n}.xml（1 起），
 * 每片 lastmod 取片内条目真实 lastmod 的最大值，无真实时间则省略。
 */
export function generateVideoSitemapIndexXml(
  items: NavigationSubItem[],
  siteUrl: string = 'https://devops.example.com'
): string {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '')
  const indexable = items.filter(isVideoSitemapIndexable)
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`
  xml += `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`
  for (let start = 0, shard = 1; start < indexable.length; start += VIDEO_SITEMAP_SHARD_SIZE, shard++) {
    let maxLastmod: string | null = null
    for (const item of indexable.slice(start, start + VIDEO_SITEMAP_SHARD_SIZE)) {
      const lastmod = videoSitemapLastmod(item)
      if (lastmod && (!maxLastmod || lastmod > maxLastmod)) maxLastmod = lastmod
    }
    xml += `  <sitemap>\n`
    xml += `    <loc>${escapeXml(`${cleanSiteUrl}/videos/sitemap/${shard}.xml`)}</loc>\n`
    if (maxLastmod) xml += `    <lastmod>${maxLastmod}</lastmod>\n`
    xml += `  </sitemap>\n`
  }
  xml += `</sitemapindex>\n`
  return xml
}

/**
 * Generates Google Video XML Sitemap content (`xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"`).
 * Automatically filters out broken or disabled videos to prevent Soft 404 indexing penalties.
 * shardIndex（0 起）给定时只输出该子片（每片 VIDEO_SITEMAP_SHARD_SIZE 条
 * 可索引条目）；不给则全量输出（既有调用方/测试口径不变）。
 */
export function generateVideoSitemapXml(
  items: NavigationSubItem[],
  siteUrl: string = 'https://devops.example.com',
  shardIndex?: number
): string {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '')
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`
  xml += `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n`
  xml += `        xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">\n`

  const indexable = items.filter(isVideoSitemapIndexable)
  const shardItems =
    shardIndex === undefined
      ? indexable
      : indexable.slice(
          shardIndex * VIDEO_SITEMAP_SHARD_SIZE,
          (shardIndex + 1) * VIDEO_SITEMAP_SHARD_SIZE
        )

  for (const item of shardItems) {
    const config = item.videoConfig!
    const loc = `${cleanSiteUrl}/videos/v/${encodeURIComponent(item.id)}`
    const lastmod = videoSitemapLastmod(item)

    let thumb = `${cleanSiteUrl}/og-default.png`
    if (item.icon) {
      if (item.icon.startsWith('//')) thumb = `https:${item.icon}`
      else if (item.icon.startsWith('http://')) thumb = `https://${item.icon.slice('http://'.length)}`
      else if (item.icon.startsWith('https://')) thumb = item.icon
    }

    // 时长/发布日缺失或非法时省略对应标签，不编造 600s 与当前时间
    const duration =
      typeof config.durationSec === 'number' && Number.isFinite(config.durationSec) && config.durationSec > 0
        ? Math.max(1, Math.min(28800, Math.floor(config.durationSec)))
        : null
    const parsedPubDate = config.publishedAt ? new Date(config.publishedAt) : null
    const pubDate =
      parsedPubDate && Number.isFinite(parsedPubDate.getTime())
        ? parsedPubDate.toISOString()
        : null
    const embedUrl = buildVideoEmbedUrlForSeo(item)
    const desc = (item.description || config.seoDescription || item.title).slice(0, 2000)
    const tags = (config.seoKeywords || item.tags || []).slice(0, 32)

    xml += `  <url>\n`
    xml += `    <loc>${escapeXml(loc)}</loc>\n`
    if (lastmod) xml += `    <lastmod>${lastmod}</lastmod>\n`
    xml += `    <video:video>\n`
    xml += `      <video:thumbnail_loc>${escapeXml(thumb)}</video:thumbnail_loc>\n`
    xml += `      <video:title>${escapeXml(item.title)}</video:title>\n`
    xml += `      <video:description>${escapeXml(desc)}</video:description>\n`
    if (embedUrl && embedUrl.startsWith('http')) {
      xml += `      <video:player_loc allow_embed="yes">${escapeXml(embedUrl)}</video:player_loc>\n`
    }
    if (duration !== null) {
      xml += `      <video:duration>${duration}</video:duration>\n`
    }
    if (pubDate !== null) {
      xml += `      <video:publication_date>${pubDate}</video:publication_date>\n`
    }
    // family_friendly 无来源字段支撑，不硬编码 yes
    xml += `      <video:live>no</video:live>\n`
    xml += `      <video:platform relationship="allow">web mobile tv</video:platform>\n`
    const cleanViewCount = cleanInteractionCount(config.stats?.views)
    if (cleanViewCount !== null) {
      xml += `      <video:view_count>${cleanViewCount}</video:view_count>\n`
    }
    // video:rating 是用户评分语义；qualityScore 是内部启发式分（仓内注释自认
    // 不可信），除以 20 冒充 1-5 星评分会误导搜索引擎，不输出。
    for (const tag of tags) {
      if (tag && tag.trim()) {
        xml += `      <video:tag>${escapeXml(tag.trim())}</video:tag>\n`
      }
    }
    if (config.author) {
      xml += `      <video:uploader>${escapeXml(config.author)}</video:uploader>\n`
    }
    xml += `    </video:video>\n`
    xml += `  </url>\n`
  }

  xml += `</urlset>\n`
  return xml
}

/**
 * Generates RSS 2.0 technical tutorial feed with Yahoo Media RSS (`xmlns:media`) enclosures.
 */
export function generateVideoRssFeed(
  items: NavigationSubItem[],
  siteUrl: string = 'https://devops.example.com'
): string {
  const cleanSiteUrl = siteUrl.replace(/\/+$/, '')
  let rss = `<?xml version="1.0" encoding="UTF-8"?>\n`
  rss += `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:atom="http://www.w3.org/2005/Atom">\n`
  rss += `  <channel>\n`
  rss += `    <title>DevOps &amp; Cloud Native 视频教程订阅源</title>\n`
  rss += `    <link>${cleanSiteUrl}/videos</link>\n`
  rss += `    <atom:link href="${cleanSiteUrl}/videos/feed.xml" rel="self" type="application/rss+xml" />\n`
  rss += `    <description>收录精选技术视频、Kubernetes 架构演进与全栈开发教程</description>\n`
  rss += `    <language>zh-cn</language>\n`

  for (const item of items) {
    if (!item.videoConfig) continue
    if (
      item.enabled === false ||
      item.videoConfig.healthStatus === 'broken' ||
      item.videoConfig.indexable === false
    )
      continue

    const config = item.videoConfig
    const parsedPubDate = config.publishedAt ? new Date(config.publishedAt) : null
    const pubDate =
      parsedPubDate && Number.isFinite(parsedPubDate.getTime())
        ? parsedPubDate.toUTCString()
        : null
    const itemUrl = `${cleanSiteUrl}/videos/v/${encodeURIComponent(item.id)}`

    rss += `    <item>\n`
    rss += `      <title>${escapeXml(item.title)}</title>\n`
    rss += `      <link>${escapeXml(itemUrl)}</link>\n`
    rss += `      <description>${escapeXml(item.description || config.seoDescription || item.title)}</description>\n`
    if (pubDate !== null) {
      rss += `      <pubDate>${pubDate}</pubDate>\n`
    }
    rss += `      <guid isPermaLink="false">${escapeXml(item.id)}</guid>\n`
    if (item.icon) {
      const httpsIcon = item.icon.startsWith('//')
        ? `https:${item.icon}`
        : item.icon.replace(/^http:\/\//, 'https://')
      rss += `      <media:thumbnail url="${escapeXml(httpsIcon)}" />\n`
    }
    if (config.author) {
      rss += `      <author>${escapeXml(config.author)}</author>\n`
    }
    rss += `    </item>\n`
  }

  rss += `  </channel>\n`
  rss += `</rss>\n`
  return rss
}

/**
 * 对视频库执行全量 SEO 收录健康度审计。
 */
export function auditVideoSeoReadiness(items: NavigationSubItem[]): VideoSeoAuditReport {
  let totalVideos = 0
  let indexableVideos = 0
  let excludedBrokenOrDisabled = 0
  let withRichDescription = 0
  let withHttpsThumbnail = 0
  let withKeyMomentsChapters = 0
  let withSeoKeywords = 0
  const platformBreakdown: Record<string, number> = {}

  for (const item of items) {
    if (!item.videoConfig) continue
    totalVideos++
    const cfg = item.videoConfig
    const platform = cfg.type || 'custom'
    setOwnRecordValue(platformBreakdown, platform, ((Object.hasOwn(platformBreakdown, platform) ? platformBreakdown[platform] : undefined) || 0) + 1)

    if (item.enabled === false || cfg.healthStatus === 'broken' || cfg.indexable === false) {
      excludedBrokenOrDisabled++
      continue
    }

    indexableVideos++
    const desc = (item.description || cfg.seoDescription || '').trim()
    if (desc.length >= 25) withRichDescription++
    if (item.icon && (item.icon.startsWith('https://') || item.icon.startsWith('//'))) {
      withHttpsThumbnail++
    }
    // 与渲染/Clip 同口径：只有清洗后仍有有效章节才计数，[null]/脏元素不虚高、不抑制补章节建议
    if (!cfg.synthetic && cleanVideoChaptersForRender(cfg.chapters).length > 0) {
      withKeyMomentsChapters++
    }
    if ((cfg.seoKeywords && cfg.seoKeywords.length > 0) || (item.tags && item.tags.length > 0)) {
      withSeoKeywords++
    }
  }

  const denom = Math.max(1, indexableVideos)
  const descRatio = withRichDescription / denom
  const thumbRatio = withHttpsThumbnail / denom
  const kwRatio = withSeoKeywords / denom
  const healthRatio = indexableVideos / Math.max(1, totalVideos)

  const seoScore = Math.min(
    100,
    Math.round(descRatio * 35 + thumbRatio * 25 + kwRatio * 20 + healthRatio * 20)
  )

  const recommendations: string[] = []
  if (descRatio < 0.9) {
    recommendations.push('部分采集视频缺少大于 25 字的结构化摘要，建议执行「一键全库 SEO 增强」自动补全元描述。')
  }
  if (thumbRatio < 0.95) {
    recommendations.push('部分视频缩略图缺失或为 HTTP 协议，建议统一升级为 HTTPS 以符合 Google Video Object 收录规范。')
  }
  if (withKeyMomentsChapters < indexableVideos * 0.5) {
    recommendations.push('可为高赞核心教程补充章节时间轴（Chapters），以触发搜索引擎 Key Moments 视频进度直达卡片。')
  }
  if (Object.keys(platformBreakdown).length <= 2) {
    recommendations.push('当前视频来源平台较单一，可开启多平台采集（YouTube / Dailymotion / TED / Vimeo / 抖音 / 西瓜）丰富生态覆盖。')
  }
  if (recommendations.length === 0) {
    recommendations.push('全库视频 SEO 结构化数据（VideoObject + Sitemap + MRSS）均已处于最佳就绪状态。')
  }

  return {
    totalVideos,
    indexableVideos,
    excludedBrokenOrDisabled,
    withRichDescription,
    withHttpsThumbnail,
    withKeyMomentsChapters,
    withSeoKeywords,
    seoScore,
    platformBreakdown,
    recommendations,
  }
}

// 转义 XML 特殊字符 < > & ' "（视频 sitemap 用）
function escapeXml(unsafe: string): string {
  return unsafe.replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '&': return '&amp;'
      case '\'': return '&apos;'
      case '"': return '&quot;'
      default: return c
    }
  })
}

interface IndexNowSubmitOptions {
  key?: string
  siteOrigin?: string
  keyLocation?: string
  fetchImpl?: typeof fetch
}

interface IndexNowSubmitResult {
  submitted: number
  ok: boolean
  status?: number
  error?: string
  truncated?: boolean
  totalUrls?: number
}

/**
 * 主动向 IndexNow (Bing / Yandex / Naver / Seznam 共用协议端点) 提交最新生成的可索引落地页 URL
 */
export async function submitUrlsToIndexNow(
  urls: string[],
  options: IndexNowSubmitOptions = {}
): Promise<IndexNowSubmitResult> {
  const cleanUrls = Array.from(new Set(urls.map((u) => (u || '').trim()).filter(Boolean)))
  if (cleanUrls.length === 0) {
    return { submitted: 0, ok: true }
  }

  const key = (
    options.key ||
    process.env.NAVHUB_INDEXNOW_KEY ||
    process.env.INDEXNOW_KEY ||
    ''
  ).trim()

  if (!key) {
    return {
      submitted: 0,
      ok: false,
      error: '未配置 INDEXNOW_KEY 或 NAVHUB_INDEXNOW_KEY，跳过搜索引擎主动推送',
    }
  }

  const firstUrl = cleanUrls[0]
  let host = ''
  try {
    host = new URL(options.siteOrigin || firstUrl).host
  } catch {
    return { submitted: 0, ok: false, error: '无效的主机名或 siteOrigin' }
  }

  const fetchFn = options.fetchImpl || fetch
  // 单批上限 500 条，但必须分批循环提交完全部 URL：
  // 此前只取 slice(0, 500)，超出的 URL 被丢弃且永不重试（采集量大了丢推送）。
  const BATCH_SIZE = 500
  let submitted = 0
  let lastStatus: number | undefined
  const errors: string[] = []

  for (let offset = 0; offset < cleanUrls.length; offset += BATCH_SIZE) {
    const batch = cleanUrls.slice(offset, offset + BATCH_SIZE)
    try {
      const res = await fetchFn('https://api.indexnow.org/indexnow', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'User-Agent': 'NavHub-IndexNow-Agent/1.0',
        },
        body: JSON.stringify({
          host,
          key,
          // 默认指向运行时路由 /indexnow-key.txt（读 env、改 key 重启即生效），
          // 与 scripts/indexnow-submit.mjs、scripts/indexnow.mjs 口径统一；
          // 旧默认 /{key}.txt 依赖 next.config 构建期 rewrite，key 未作
          // build-arg 注入或轮换后引擎校验必失败。
          keyLocation: options.keyLocation || `https://${host}/indexnow-key.txt`,
          urlList: batch,
        }),
        signal: AbortSignal.timeout(8000),
      })
      lastStatus = res.status
      const isOk = res.ok || res.status === 200 || res.status === 202
      if (isOk) {
        submitted += batch.length
      } else {
        errors.push(`第 ${offset / BATCH_SIZE + 1} 批 HTTP ${res.status}`)
      }
    } catch (err) {
      errors.push(
        `第 ${offset / BATCH_SIZE + 1} 批 ${err instanceof Error ? err.message : 'IndexNow 请求异常'}`
      )
    }
  }

  return {
    submitted,
    ok: errors.length === 0,
    status: lastStatus,
    error: errors.length > 0 ? `IndexNow 部分批次失败：${errors.join('；')}` : undefined,
    truncated: false,
    totalUrls: cleanUrls.length,
  }
}


/**
 * RSS 2.0 生成（纯函数，可单测）。
 *
 * 站点标题/描述来自用户可编辑的数据，必须逐字段转义：一个 `</title>` 或
 * `&` 就能让整份 XML 解析失败（聚合器直接丢弃 feed）。
 *
 * URL 与 JSON-LD / sitemap 同一规范形态：`/site/{slug}`（缺失退 id），
 * 保证 feed 里的链接与站内链接、结构化数据指向同一地址。
 */

import { SITE_DATE_FUTURE_TOLERANCE_MS, siteTimestampMs } from './site-dates'

interface FeedSite {
  id: string
  slug?: string | null
  title: string
  description?: string | null
  tags?: string[]
  createdAt?: number
}

interface FeedInput {
  origin: string
  title: string
  description?: string | null
  sites: FeedSite[]
  /** 频道构建时间（毫秒），默认 now */
  lastBuildDate?: number
  /** 单次 feed 的条目上限；分页不在 RSS 语义内 */
  limit?: number
}

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
}

/** XML 1.0 合法字符之外的 C0 控制符（换行/制表符保留） */
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g

/**
 * 转义 XML 特殊字符：先去掉非法 XML 字符，再转义 & < > " '。
 * @param value 原始文本
 * @returns 可安全写入 XML 的文本
 */
export function escapeXml(value: string): string {
  return value.replace(INVALID_XML_CHARS, '').replace(/[&<>"']/g, (ch) => XML_ESCAPES[ch]!)
}

// 中枢时间戳（秒或毫秒）转 RFC 822 日期串（RSS pubDate 用）。
// 与 site-dates/sitemap 同口径：秒级先归一（否则 pubDate 落到 1970 年，
// 聚合器把最新收录当旧文），非法/未来（> 构建时刻 + 24h）省略不写错日期。
function toRfc822(value: number | undefined, nowMs: number): string | null {
  const ms = siteTimestampMs(value)
  if (ms === null) return null
  if (Number.isFinite(nowMs) && ms > nowMs + SITE_DATE_FUTURE_TOLERANCE_MS) return null
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return null
  return date.toUTCString()
}

/**
 * 生成站点收录 RSS 2.0 feed：频道信息加最近收录的站点条目（默认 50 条）。
 * @param origin 站点根地址
 * @param title 频道标题
 * @param description 频道描述
 * @param sites 收录站点（须有 id 与标题才入选）
 * @param lastBuildDate 最后构建时间，默认当前时间
 * @param limit 最多条目数，默认 50
 * @returns RSS 2.0 XML 文本
 */
export function buildSiteFeedXml({
  origin,
  title,
  description,
  sites,
  lastBuildDate = Date.now(),
  limit = 50,
}: FeedInput): string {
  const base = origin.replace(/\/+$/, '')
  const self = `${base}/feed.xml`
  // 中枢 JSON 未经运行时校验：id/title/slug/description/tags 元素任一
  // 脏行非字符串，裸 .trim() 即 TypeError 把整份 feed 打到 503。
  // 脏字段按缺失收敛（宁缺勿崩），正常条目照常输出。
  const cleanText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
  const items = (Array.isArray(sites) ? sites : [])
    .filter((site) => cleanText(site?.id) && cleanText(site?.title))
    .slice(0, limit)

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    `    <title>${escapeXml(title)}</title>`,
    `    <link>${escapeXml(base + '/')}</link>`,
    `    <description>${escapeXml(description || `${title} 最新收录的站点`)}</description>`,
    '    <language>zh-CN</language>',
    `    <lastBuildDate>${new Date(lastBuildDate).toUTCString()}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(self)}" rel="self" type="application/rss+xml" />`,
  ]

  for (const site of items) {
    const link = `${base}/site/${encodeURIComponent(cleanText(site.slug) || cleanText(site.id))}`
    const tags = (Array.isArray(site.tags) ? site.tags : [])
      .map((tag) => cleanText(tag))
      .filter(Boolean)
      .slice(0, 5)
    const summary =
      cleanText(site.description) ||
      `${cleanText(site.title)}${tags.length ? `（${tags.join(' / ')}）` : ''}`
    const pubDate = toRfc822(site.createdAt, lastBuildDate)
    lines.push(
      '    <item>',
      `      <title>${escapeXml(site.title)}</title>`,
      `      <link>${escapeXml(link)}</link>`,
      `      <guid isPermaLink="false">navhub:site:${escapeXml(site.id)}</guid>`,
      `      <description>${escapeXml(summary)}</description>`,
      ...(pubDate ? [`      <pubDate>${pubDate}</pubDate>`] : []),
      ...tags.map((tag) => `      <category>${escapeXml(tag)}</category>`),
      '    </item>',
    )
  }

  lines.push('  </channel>', '</rss>', '')
  return lines.join('\n')
}

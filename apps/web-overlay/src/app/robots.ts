import type { MetadataRoute } from 'next'
import { siteOrigin } from '@/lib/seo/origin'

/**
 * robots.txt：公开内容放行，后台 / API / 短链 / 工具页不抓。
 *
 * 分工原则（改这里前务必读）：
 * - **Disallow** 用于「爬虫根本不该来」的路径：`/admin`、`/api/`、`/s/` 短链、
 *   以及纯工具页。它们没有外链，直接不抓最省预算。`/search` 与 `/videos?*`
 *   同列（2026-12-24 分面爬取防御小步 1：现网 robots 已先行这两行，同步回
 *   代码防下次部署冲掉）：search 永不收录（页面级 noindex + canonical 归一
 *   `/search`），分面组合 URL 空间约 10.7 亿，禁抓省正规爬虫预算；代价是
 *   爬虫读不到 noindex、已进索引的 search URL 可能以纯 URL 形态滞留，接受。
 * - **页面级 noindex** 用于「可能存在站外链接的私密页」（`/favorites`、
 *   `/me/settings`、`/marketplace/mine` 等）：这些**刻意不 Disallow**，因为
 *   robots.txt 一旦禁抓，爬虫就永远读不到页面里的 noindex，已进索引的 URL 删不掉。
 *
 * 分引擎（2026-12-24 SEO 审计 Medium#8 落地，守卫 robots-engines）：
 * - 搜索引擎（Google/Bing/百度/搜狗/360）与 AI 搜索爬虫（OAI-SearchBot、
 *   PerplexityBot、Claude-SearchBot）显式分组，Allow/Disallow 与 `*` 共用
 *   同一 DISALLOW 常量、逐字一致——分引擎只做显式声明，绝不比 `*` 更严，
 *   不误伤收录与 AI 搜索引用。Google/Bing 不支持 Crawl-delay，不给它们加
 *   （加了也被忽略，还容易被误读成限速意图）。
 * - AI 训练爬虫（GPTBot、ClaudeBot、CCBot、Bytespider、Google-Extended）
 *   同样显式分组 + Crawl-delay 限速（小机 2 核，训练抓取量大且不带来
 *   收录），但**不整站 Disallow**：放行与否是产品选择，待 William 定，
 *   定了再改这一组（改时同步改守卫）。
 *
 * 另外去掉了 Yandex 私有的 host 指令（原实现输出的是带协议的整段地址），
 * 它对 Google / Bing 无意义，还容易被误读成规范域名。
 */

// 只放「爬虫不该来」的路径：后台、接口、短链。
// 其余私密页（收藏 / 偏好 / 发布管理 / 导入 / 工具页）全部走页面级
// noindex 且**刻意不 Disallow** —— 它们有站内入口，禁抓会让爬虫
// 读不到 noindex，已进索引的 URL 永远删不掉。
// /search 分面组合空间无界（见文件头），整段禁抓；/videos 只禁
// 带参组合（筛选/分页），无参列表与详情照常抓。口径与现网一致，
// 由 facet-crawl-defense 守卫快照钉住，改动须同步改测试。
const DISALLOW = ['/admin', '/api/', '/s/', '/search', '/videos?*']

// 搜索引擎 + AI 搜索爬虫：显式声明，口径与 `*` 一致。
const SEARCH_AGENTS = [
  'Googlebot',
  'Bingbot',
  'Baiduspider',
  'Sogou web spider',
  '360Spider',
  'OAI-SearchBot',
  'PerplexityBot',
  'Claude-SearchBot',
]

// AI 训练爬虫：限速不禁抓（整站禁抓待产品定，见文件头）。
const AI_TRAINING_AGENTS = [
  'GPTBot',
  'ClaudeBot',
  'CCBot',
  'Bytespider',
  'Google-Extended',
]

export default async function robots(): Promise<MetadataRoute.Robots> {
  // origin 解析必须在 try 内：生产 NAVHUB_SITE_URL 非公网/格式非法时
  // siteOrigin() 会抛错，裸奔会让 robots.txt 回 500——搜索引擎对
  // robots 5xx 按「暂时全站禁抓」假设，远比缺 sitemap 字段严重。
  // 抛错时降级为不带 sitemap 的 rules（与 origin 不可得同口径）。
  let origin: string | null = null
  try {
    origin = await siteOrigin()
  } catch {
    console.error('[robots] origin rejected: invalid or non-public NAVHUB_SITE_URL')
  }

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: DISALLOW,
      },
      {
        userAgent: SEARCH_AGENTS,
        allow: '/',
        disallow: DISALLOW,
      },
      {
        userAgent: AI_TRAINING_AGENTS,
        allow: '/',
        disallow: DISALLOW,
        crawlDelay: 10,
      },
    ],
    ...(origin
      ? {
          sitemap: [
            `${origin}/sitemap.xml`,
            `${origin}/videos/sitemap.xml`,
          ],
        }
      : {}),
  }
}

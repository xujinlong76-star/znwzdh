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
 * 另外去掉了 Yandex 私有的 host 指令（原实现输出的是带协议的整段地址），
 * 它对 Google / Bing 无意义，还容易被误读成规范域名。
 */

export default async function robots(): Promise<MetadataRoute.Robots> {
  const origin = await siteOrigin()

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          // 只放「爬虫不该来」的路径：后台、接口、短链。
          // 其余私密页（收藏 / 偏好 / 发布管理 / 导入 / 工具页）全部走页面级
          // noindex 且**刻意不 Disallow** —— 它们有站内入口，禁抓会让爬虫
          // 读不到 noindex，已进索引的 URL 永远删不掉。
          '/admin',
          '/api/',
          '/s/',
          // /search 分面组合空间无界（见文件头），整段禁抓；/videos 只禁
          // 带参组合（筛选/分页），无参列表与详情照常抓。口径与现网一致，
          // 由 facet-crawl-defense 守卫快照钉住，改动须同步改测试。
          '/search',
          '/videos?*',
        ],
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

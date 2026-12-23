#!/usr/bin/env node
/**
 * IndexNow 全站提交：把两个 sitemap 里的全部 URL 推送给 IndexNow
 * （Bing / Yandex / Naver 等参与引擎即刻收录）。
 *
 * 用法（上线后，域名已部署且环境变量已注入时跑）：
 *   NAVHUB_SITE_URL=https://example.com node scripts/indexnow-submit.mjs --dry-run
 *   NAVHUB_SITE_URL=https://example.com NAVHUB_INDEXNOW_KEY=<key> \
 *     node scripts/indexnow-submit.mjs
 *
 * - keyLocation 恒指向站点的 /indexnow-key.txt 路由（运行时读 env，
 *   不依赖构建期 rewrite 的 /{key}.txt）。
 * - --dry-run 只读两个 sitemap 对账（同 host 过滤/去重/分批预览），
 *   不需要 key、不发推送请求——配 key 前先演练，与百度推送同口径。
 * - 真推才校验 key；key 只从环境变量读，绝不写进仓库、不进日志。
 * - 同 host 过滤：IndexNow 要求 urlList 全部属于提交 host，sitemap loc
 *   与 NAVHUB_SITE_URL 域名口径不一致（apex/www）时异 host 条目会被
 *   丢弃并显式计数，不让整批被拒、也不静默吞。
 * - 推送成功 ≠ 收录，读数以站长平台为准。
 */
import {
  chunkUrls,
  filterSameHostUrls,
  isSitemapIndexXml,
  parseSitemapIndexChildUrls,
  parseSitemapLocs,
} from './lib/indexnow-submit.mjs'

const origin = (process.env.NAVHUB_SITE_URL || '').trim().replace(/\/+$/, '')
const key = (process.env.NAVHUB_INDEXNOW_KEY || '').trim()
const dryRun = process.argv.includes('--dry-run')

if (!origin || !/^https?:\/\/[^/]+$/.test(origin)) {
  console.error('缺少或非法的 NAVHUB_SITE_URL（应为纯 origin，如 https://example.com）')
  process.exit(1)
}
if (!dryRun && !/^[A-Za-z0-9-]{8,128}$/.test(key)) {
  console.error('缺少或非法的 NAVHUB_INDEXNOW_KEY（8–128 位字母数字/连字符）；只演练请加 --dry-run')
  process.exit(1)
}

const SITEMAPS = ['/sitemap.xml', '/videos/sitemap.xml']
const FETCH_TIMEOUT_MS = 30_000
// sitemap index 只展开一层（index → 子片 urlset）；再嵌套视为异常结构，不追。
const MAX_SITEMAP_INDEX_DEPTH = 1

// 抓指定 sitemap 路径并返回其中全部 <loc> URL（只发本站 GET 请求，带超时）
async function fetchLocs(path, depth = 0) {
  const res = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}`)
  const text = await res.text()
  if (!isSitemapIndexXml(text)) return parseSitemapLocs(text)
  // sitemap index：分片 XML 地址本身不是页面 URL，不能提交；
  // 必须展开子片，把子片里的页面 URL 收集出来。
  if (depth >= MAX_SITEMAP_INDEX_DEPTH) return []
  const { urls: children, droppedForeign, droppedInvalid } = parseSitemapIndexChildUrls(text, origin)
  if (droppedForeign > 0 || droppedInvalid > 0) {
    console.log(
      `${path}：sitemap index 展开时丢弃异 host ${droppedForeign} 条、非法 ${droppedInvalid} 条` +
        `（子 sitemap 必须与 ${origin} 同 host）`,
    )
  }
  const nested = await Promise.all(
    children.map((child) => {
      const childUrl = new URL(child)
      return fetchLocs(`${childUrl.pathname}${childUrl.search}`, depth + 1)
    }),
  )
  return nested.flat()
}

// 注意：必须用箭头函数包一层——Array.prototype.map 会把数组下标当第二实参
// 传给 fetchLocs 的 depth，导致第 2 个 sitemap（下标 1）直接被判成"已到展开深度"
// 而被跳过（收录面归零的静默坑，守卫 scripts/sitemap-index-expand.test.mjs 覆盖）。
const rawUrls = (await Promise.all(SITEMAPS.map((p) => fetchLocs(p)))).flat()
const { urls, droppedForeign, droppedInvalid } = filterSameHostUrls(rawUrls, origin)
// workflow 回执靠这一行解析提交数，口径 = 实际可提交条数（过滤后）
console.log(`sitemap 共 ${urls.length} 条 URL`)
if (droppedForeign > 0 || droppedInvalid > 0) {
  console.log(
    `已丢弃异 host ${droppedForeign} 条、非法 ${droppedInvalid} 条` +
      `（sitemap loc 与 NAVHUB_SITE_URL=${origin} 口径不一致时先对齐规范域名）`,
  )
}
console.log('样本:', urls.slice(0, 3).join(' | '))

if (urls.length === 0) {
  console.error('无可提交 URL：sitemap 为空或 loc 全部与 NAVHUB_SITE_URL 异 host')
  process.exit(1)
}

const batches = chunkUrls(urls)
if (dryRun) {
  console.log(`[dry-run] 将分 ${batches.length} 批提交，未发送任何请求`)
  process.exit(0)
}

const host = new URL(origin).host
for (const [index, batch] of batches.entries()) {
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      host,
      key,
      keyLocation: `${origin}/indexnow-key.txt`,
      urlList: batch,
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  console.log(`批次 ${index + 1}：${batch.length} 条 -> HTTP ${res.status}`)
  if (!res.ok && res.status !== 202) {
    console.error(await res.text())
    process.exit(1)
  }
}
console.log('提交完成')

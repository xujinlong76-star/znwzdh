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
  expandSitemapLocs,
  filterSameHostUrls,
  parseIndexNowSubmitArgs,
} from './lib/indexnow-submit.mjs'

const origin = (process.env.NAVHUB_SITE_URL || '').trim().replace(/\/+$/, '')
const key = (process.env.NAVHUB_INDEXNOW_KEY || '').trim()
let dryRun
try {
  ;({ dryRun } = parseIndexNowSubmitArgs(process.argv.slice(2)))
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}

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

// 抓指定 sitemap 路径并返回全部落地页 URL（只发本站 GET 请求，带超时）。
// videos sitemap 是分片 index（#1363）：必须展开子片，否则只推子片
// 文件本身、6063 个视频落地页全漏。子片只跟随同源 URL，异源显式抛错。
async function fetchXml(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`)
  return res.text()
}

async function fetchLocs(path) {
  return expandSitemapLocs(await fetchXml(`${origin}${path}`), async (childUrl) => {
    if (new URL(childUrl).origin !== origin) {
      throw new Error(`sitemap index 子片异源，拒绝跟随：${childUrl}（期望 ${origin}）`)
    }
    return fetchXml(childUrl)
  })
}

const rawUrls = (await Promise.all(SITEMAPS.map(fetchLocs))).flat()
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

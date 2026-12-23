/**
 * IndexNow 全站提交的纯函数层（scripts/indexnow-submit.mjs 用）。
 *
 * 为什么单独抽：提交脚本此前把「解析 sitemap → 拼 urlList」全写在顶层，
 * 三类静默坏法没法单测——
 * 1. `<loc>` 不解 XML 实体：URL 含 `&` 时 sitemap 里是 `&amp;`，
 *    原样提交就是一条不存在的坏 URL；
 * 2. 不做同 host 过滤：IndexNow 协议要求 urlList 全部属于提交的 host，
 *    sitemap loc 与 NAVHUB_SITE_URL 域名口径不一致（apex/www）时
 *    整批被拒，而不是只拒异 host 的那几条；
 * 3. 分批边界（协议单批上限 10,000）写死在循环里，改错没人拦。
 * 与百度推送（scripts/baidu-push.mjs）同口径：同 host 过滤 + 丢弃计数，
 * 推送成功 ≠ 收录，读数以站长平台为准。
 */

/** IndexNow 协议单批 urlList 上限。 */
export const INDEXNOW_BATCH = 10_000

const XML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

/**
 * XML 实体单趟解码：`&amp;lt;` 只解一层得到 `&lt;`，不二次解成 `<`
 * （双重解码会把本该是字面量的文本改成标记字符，CodeQL 亦判此为缺陷）。
 * @param {string} text sitemap 里的原始文本
 * @returns {string} 解码后文本
 */
export function decodeXmlEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, body) => {
    if (body.startsWith('#x')) {
      const code = Number.parseInt(body.slice(2), 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return XML_ENTITIES[body] ?? whole
  })
}

/**
 * 从 sitemap XML 提取全部 `<loc>` URL（实体解码 + 去空白 + 去空）。
 * @param {string} xml sitemap 原文
 * @returns {string[]} URL 列表（未去重、未过滤 host）
 */
export function parseSitemapLocs(xml) {
  return [...String(xml ?? '').matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => decodeXmlEntities(m[1]).trim())
    .filter(Boolean)
}

/**
 * 判定 sitemap 根元素是 sitemap index（分片清单）还是 urlset。
 *
 * 2026-12-23 实测：/videos/sitemap.xml 已改为 sitemapindex（生产 7 个分片）。
 * 推送脚本若直接对它 parseSitemapLocs，会把 7 个**分片 XML 文件地址**
 * 当成页面 URL 提交给搜索引擎，同时丢掉全部视频详情页——收录面直接归零。
 * 所以必须先识别，再展开。
 * @param {string} xml sitemap 原文
 * @returns {boolean} 是 sitemap index 返回 true
 */
export function isSitemapIndexXml(xml) {
  return /<sitemapindex(?:\s|>)/i.test(String(xml ?? ''))
}

/**
 * 从 sitemap index 里取子 sitemap 的绝对 URL：只保留与 origin 同 host
 * 的 http(s) 条目（异 host 一律丢弃并计数——子 sitemap 指向外站时，
 * 去请求它是把本机变成 SSRF 跳板）。
 * @param {string} xml sitemapindex 原文
 * @param {string} origin 站点 origin，如 https://www.58q8.com
 * @returns {{ urls: string[], droppedForeign: number, droppedInvalid: number }}
 */
export function parseSitemapIndexChildUrls(xml, origin) {
  const host = new URL(origin).host
  const seen = new Set()
  const urls = []
  let droppedForeign = 0
  let droppedInvalid = 0
  for (const loc of parseSitemapLocs(xml)) {
    let parsed
    try {
      parsed = new URL(loc)
    } catch {
      droppedInvalid += 1
      continue
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      droppedInvalid += 1
      continue
    }
    if (parsed.host !== host) {
      droppedForeign += 1
      continue
    }
    if (seen.has(parsed.href)) continue
    seen.add(parsed.href)
    urls.push(parsed.href)
  }
  return { urls, droppedForeign, droppedInvalid }
}

/**
 * 同 host 过滤 + 去重：只保留与 origin 同 host 的 http(s) URL。
 * 异 host / 非法 URL 不静默吞——计数返回，调用方必须打印，
 * 否则「sitemap 有 7,652 条、实际提交 0 条」会被绿灯掩盖。
 * @param {string[]} urls parseSitemapLocs 的输出（可多份 sitemap 合并）
 * @param {string} origin 站点 origin，如 https://www.58q8.com
 * @returns {{ urls: string[], droppedForeign: number, droppedInvalid: number }}
 */
export function filterSameHostUrls(urls, origin) {
  const host = new URL(origin).host
  const seen = new Set()
  const kept = []
  let droppedForeign = 0
  let droppedInvalid = 0
  for (const raw of urls ?? []) {
    let parsed
    try {
      parsed = new URL(raw)
    } catch {
      droppedInvalid += 1
      continue
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      droppedInvalid += 1
      continue
    }
    if (parsed.host !== host) {
      droppedForeign += 1
      continue
    }
    if (seen.has(raw)) continue
    seen.add(raw)
    kept.push(raw)
  }
  return { urls: kept, droppedForeign, droppedInvalid }
}

/**
 * 按协议上限分批。
 * @param {string[]} urls 待提交 URL
 * @param {number} [size] 单批上限，默认 INDEXNOW_BATCH
 * @returns {string[][]} 批次数组（空输入返回空数组）
 */
export function chunkUrls(urls, size = INDEXNOW_BATCH) {
  const batchSize = Number.isFinite(size) && size > 0 ? Math.floor(size) : INDEXNOW_BATCH
  const out = []
  for (let i = 0; i < (urls?.length ?? 0); i += batchSize) {
    out.push(urls.slice(i, i + batchSize))
  }
  return out
}

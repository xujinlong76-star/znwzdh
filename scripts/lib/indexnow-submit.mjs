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
 * 是否 sitemap index（根元素 <sitemapindex>，loc 指向子 sitemap 文件
 * 而非落地页）。videos sitemap 自 2026-12-23（#1363）改分片 index 后，
 * 推送脚本若仍按 urlset 解析，只会提取到子片 URL 本身、落地页全漏推，
 * 且条数日志把子片数算进去形成假绿——展开前必须先判形态。
 * @param {string} xml sitemap 原文
 * @returns {boolean}
 */
export function isSitemapIndex(xml) {
  return /<sitemapindex[\s>]/i.test(String(xml ?? ''))
}

/** sitemap index 展开的递归深度上限（index 套 index 的合法层级远小于此）。 */
export const SITEMAP_INDEX_MAX_DEPTH = 3
/** 单个 index 允许的子片数上限（本站 videos 约 7 片；超限视为异常显式抛错）。 */
export const SITEMAP_INDEX_MAX_CHILDREN = 100

/**
 * 把一份 sitemap XML 展开成落地页 URL 列表：urlset 直接提取 loc；
 * sitemapindex 逐片经 fetchXml 取子片再递归展开合并。
 * 子片 URL 的同源校验由调用方的 fetchXml 负责（异源应抛错，不静默跟随）；
 * 子片取数失败向上抛——宁可整轮失败显式告警，不推半份清单冒充全量。
 * visited 防 index 自引用/环（重复子片只展开一次）。
 * @param {string} xml sitemap 原文
 * @param {(url: string) => Promise<string>} fetchXml 按 URL 取子片 XML
 * @param {{ depth?: number, visited?: Set<string> }} [options] 内部递归状态
 * @returns {Promise<string[]>} 落地页 URL（未去重、未过滤 host）
 */
export async function expandSitemapLocs(xml, fetchXml, options = {}) {
  if (!isSitemapIndex(xml)) return parseSitemapLocs(xml)
  const depth = options.depth ?? 0
  if (depth >= SITEMAP_INDEX_MAX_DEPTH) {
    throw new Error(`sitemap index 嵌套超过 ${SITEMAP_INDEX_MAX_DEPTH} 层，疑似环或异常结构，中止展开`)
  }
  const children = parseSitemapLocs(xml)
  if (children.length > SITEMAP_INDEX_MAX_CHILDREN) {
    throw new Error(
      `sitemap index 子片 ${children.length} 个，超过上限 ${SITEMAP_INDEX_MAX_CHILDREN}，中止展开（先核对分片口径）`,
    )
  }
  const visited = options.visited ?? new Set()
  const out = []
  for (const child of children) {
    if (visited.has(child)) continue
    visited.add(child)
    out.push(...(await expandSitemapLocs(await fetchXml(child), fetchXml, { depth: depth + 1, visited })))
  }
  return out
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

/**
 * 严格解析提交脚本参数（fail-closed）：只认无参（真推）与单个 --dry-run。
 * 此前脚本用 argv.includes('--dry-run')，拼错（--dryrun）、--help 或任何
 * 未知参数都会被忽略——环境里带 key 时本想演练却直接真推全站 URL。
 * 与 baidu-push（#1941）、gen-indexnow-key（#1907）同口径。
 * @param {string[]} argv process.argv.slice(2)
 * @returns {{ dryRun: boolean }}
 */
export function parseIndexNowSubmitArgs(argv) {
  const args = Array.isArray(argv) ? argv : []
  if (args.length === 0) return { dryRun: false }
  if (args.length === 1 && args[0] === '--dry-run') return { dryRun: true }
  throw new Error(
    `未知参数：${args.join(' ')}（只支持无参真推或单个 --dry-run；拼错不会被忽略后照常真推）`,
  )
}

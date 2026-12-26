/**
 * sitemap index 递归共享层（IndexNow / 百度推送 / ISR 检查+capture 三链共用）。
 *
 * 背景：主 sitemap（#1547 分片）与 videos sitemap 入口现均为
 * <sitemapindex>，真实页面 URL 在子片里。三条下游链此前只解析入口 XML：
 * IndexNow/百度拿到的是子片 URL 本身（推错对象），ISR 检查的
 * sitemapEntries 对 index 输入得 0 条（抽样与收录面检查空转）。
 * 递归逻辑只写这一份（先例 scripts/link-graph.mjs 的 index 判别形态），
 * 两份既有 parseSitemapLocs（indexnow/baidu 各一份）不强行合并，
 * 由调用方注入，urlset 入口行为与改前逐字一致。
 *
 * 口径：
 * - 深度上限 2：入口 index → 子片必须是 urlset；子片再是 index 抛错，
 *   不无限递归。
 * - 子片去重（保序），逐片顺序抓取，合并顺序稳定。
 * - 子片非 2xx / 抓取失败抛错且带子片 URL，不静默跳过——跳过一片
 *   就是整族页面静默退出推送/抽查，比整链失败更坏。
 * - 子片 loc 异 host 不跟随抓取：只取其 path+search、在入口 origin 上
 *   抓。子片 loc 由服务端用 canonical origin 生成，而 ISR 检查的 base
 *   常是 http://localhost:3000——跟随异 host 会从 CI 抓生产，抛错或
 *   丢弃则让抽样空转（正是本修复要治的病）；入口 origin 上的同路径
 *   子片才是调用方要检查/推送的那份。页面 loc 本身的同 host 过滤
 *   仍由各调用方原有逻辑负责（计数丢弃不变）。
 * - fetch 由调用方注入（超时/限长/请求头各链原样保留），本层只管
 *   判别、解析与递归；fetchText(url) 须在非 2xx 时抛错。
 */

const XML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

/** XML 实体单趟解码（与 lib/indexnow-submit.mjs 同口径，不双重解码）。 */
function decodeXmlEntities(text) {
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

/** 入口 XML 是否 sitemap index（判别形态同 link-graph 先例）。 */
export function isSitemapIndex(xml) {
  return /<sitemapindex\b/i.test(String(xml ?? ''))
}

/**
 * 从 sitemap index 提取子片 loc（只认 <sitemap> 块内的 <loc>，
 * 不把 urlset 的页面 loc 误当子片）；实体解码 + 去空白 + 去空。
 * @param {string} xml sitemap index 原文
 * @returns {string[]} 子片 URL 列表（未去重）
 */
export function parseSitemapIndexLocs(xml) {
  return [...String(xml ?? '').matchAll(/<sitemap>([\s\S]*?)<\/sitemap>/g)]
    .map((m) => /<loc>([^<]+)<\/loc>/.exec(m[1])?.[1] ?? '')
    .map((loc) => decodeXmlEntities(loc).trim())
    .filter(Boolean)
}

/** 默认页面 loc 解析（调用方未注入 parseLocs 时用；与 indexnow 侧同口径）。 */
function parsePageLocs(xml) {
  return [...String(xml ?? '').matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => decodeXmlEntities(m[1]).trim())
    .filter(Boolean)
}

/**
 * 子片 loc → 实际抓取 URL：相对 loc 按入口解析；异 host 只取
 * path+search 落到入口 origin（见文件头口径）；非法 loc 抛错带原文。
 */
function childFetchUrl(childLoc, entryUrl) {
  let parsed
  try {
    parsed = new URL(childLoc, entryUrl)
  } catch {
    throw new Error(`sitemap index 子片 loc 非法：${childLoc}（入口 ${entryUrl}）`)
  }
  const entry = new URL(entryUrl)
  return `${entry.origin}${parsed.pathname}${parsed.search}`
}

/**
 * 递归骨架：抓入口，urlset 直接 parse；index 逐子片抓取后 parse 合并。
 * @template T
 * @param {string} entryUrl 入口 sitemap URL（绝对）
 * @param {(url: string) => Promise<string>} fetchText 非 2xx 须抛错
 * @param {(xml: string) => T[]} parse 解析单份 urlset XML
 * @returns {Promise<T[]>}
 */
async function collect(entryUrl, fetchText, parse) {
  let entryXml
  try {
    entryXml = await fetchText(entryUrl)
  } catch (err) {
    throw new Error(`抓取 sitemap 入口失败 ${entryUrl}：${err.message}`)
  }
  if (!isSitemapIndex(entryXml)) return parse(entryXml)

  const childUrls = [...new Set(parseSitemapIndexLocs(entryXml).map((loc) => childFetchUrl(loc, entryUrl)))]
  const out = []
  for (const childUrl of childUrls) {
    let childXml
    try {
      childXml = await fetchText(childUrl)
    } catch (err) {
      throw new Error(`抓取 sitemap 子片失败 ${childUrl}（入口 ${entryUrl}）：${err.message}`)
    }
    if (isSitemapIndex(childXml)) {
      throw new Error(
        `sitemap 子片 ${childUrl} 仍是 sitemapindex（入口 ${entryUrl}）：递归深度上限 2，不继续展开`,
      )
    }
    out.push(...parse(childXml))
  }
  return out
}

/**
 * 收集入口 sitemap 的全部页面 loc：index 递归合并子片，urlset 原样。
 * @param {string} entryUrl 入口 sitemap URL
 * @param {(url: string) => Promise<string>} fetchText 非 2xx 须抛错
 * @param {(xml: string) => string[]} [parseLocs] 调用方既有解析（保 urlset 行为逐字一致）
 * @returns {Promise<string[]>}
 */
export function collectSitemapLocs(entryUrl, fetchText, parseLocs = parsePageLocs) {
  return collect(entryUrl, fetchText, parseLocs)
}

/**
 * 收集入口 sitemap 的全部 entries（ISR 侧 loc+lastmod 形态由 parseEntries 定）。
 * @template T
 * @param {string} entryUrl 入口 sitemap URL
 * @param {(url: string) => Promise<string>} fetchText 非 2xx 须抛错
 * @param {(xml: string) => T[]} parseEntries 解析单份 urlset XML 为 entries
 * @returns {Promise<T[]>}
 */
export function collectSitemapEntries(entryUrl, fetchText, parseEntries) {
  return collect(entryUrl, fetchText, parseEntries)
}

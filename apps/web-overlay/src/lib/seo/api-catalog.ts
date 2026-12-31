/**
 * /.well-known/api-catalog 内容生成（RFC 9727 linkset，纯函数）。
 *
 * 背景（2027-01-01 同行研究）：目录站集体智能体化，agent 发现文件成
 * 第三流量面而全网采用率 <0.2%；58q8 已有 llms.txt/OpenSearch/sitemap
 * 等机器可读出口，但彼此孤岛、无统一发现入口。本文件只登记本仓真实
 * 存在、公网实测 200 的公开出口（守卫测试逐条核对对应路由），不存在
 * 的 MCP 端点 / auth.md / Server Card 一律不登记——假功能红线，
 * 等真实端点建成后再补登记。
 *
 * origin 必须由调用方经 configuredSiteOrigin() 传入（与 opensearch.xml
 * 同纪律：不读 Host 头，防投毒域名烤进长缓存），本函数不硬编码域名。
 */

/** api-catalog 的固定发现路径（RFC 9727）。 */
export const API_CATALOG_PATH = '/.well-known/api-catalog'

/** RFC 9727 要求的 Content-Type（linkset+json + profile）。 */
export const API_CATALOG_CONTENT_TYPE =
  'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"'

export interface ApiCatalogEntry {
  /** 本站路径，必须有对应真实路由（守卫测试核对）。 */
  path: string
  /** 该出口的媒体类型（与路由实际返回的 Content-Type 一致）。 */
  type: string
  title: string
  /** linkset 关系：item=机器可读出口，service-doc=给智能体的说明，status=健康检查。 */
  rel: 'item' | 'service-doc' | 'status'
}

/**
 * 登记的公开出口（2027-01-01 公网实测均为 200）：
 * llms.txt / opensearch.xml / sitemap.xml / feed.xml / robots.txt /
 * manifest.webmanifest / .well-known/security.txt / api/health
 * （hub 网关策略中 scope=public 的 GET 路由）。
 */
export const API_CATALOG_ENTRIES: readonly ApiCatalogEntry[] = [
  { path: '/llms.txt', type: 'text/plain', title: 'llms.txt 智能体入口说明', rel: 'service-doc' },
  { path: '/opensearch.xml', type: 'application/opensearchdescription+xml', title: 'OpenSearch 描述（地址栏搜索）', rel: 'item' },
  { path: '/sitemap.xml', type: 'application/xml', title: '站点地图索引', rel: 'item' },
  { path: '/feed.xml', type: 'application/rss+xml', title: 'RSS 订阅', rel: 'item' },
  { path: '/robots.txt', type: 'text/plain', title: '爬虫抓取规则', rel: 'item' },
  { path: '/manifest.webmanifest', type: 'application/manifest+json', title: 'PWA 清单', rel: 'item' },
  { path: '/.well-known/security.txt', type: 'text/plain', title: '安全联系方式（RFC 9116）', rel: 'item' },
  { path: '/api/health', type: 'application/json', title: '公开健康检查', rel: 'status' },
]

export interface ApiCatalogLink {
  href: string
  type: string
  title: string
}

export interface ApiCatalog {
  linkset: Array<{
    anchor: string
    item: ApiCatalogLink[]
    'service-doc': ApiCatalogLink[]
    status: ApiCatalogLink[]
  }>
}

/**
 * 生成 RFC 9727 linkset 对象。item 收全部登记出口，
 * service-doc / status 为其中语义子集（同一 href 可多关系出现）。
 *
 * @param origin 站点对外 origin（configuredSiteOrigin() 的返回值，无尾斜杠）
 */
export function buildApiCatalog(origin: string): ApiCatalog {
  const base = origin.replace(/\/+$/, '')
  const toLink = (e: ApiCatalogEntry): ApiCatalogLink => ({
    href: `${base}${e.path}`,
    type: e.type,
    title: e.title,
  })
  return {
    linkset: [
      {
        anchor: `${base}/`,
        item: API_CATALOG_ENTRIES.map(toLink),
        'service-doc': API_CATALOG_ENTRIES.filter((e) => e.rel === 'service-doc').map(toLink),
        status: API_CATALOG_ENTRIES.filter((e) => e.rel === 'status').map(toLink),
      },
    ],
  }
}

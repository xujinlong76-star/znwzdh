import { hubGet } from '@/lib/server/hub'
import { fetchPagedCatalog } from '@/lib/server/sites-catalog'
import { projectSearchableSites, type SitesIndexPayload } from '@/lib/sites-searchable'
import type { HubSite } from '@/lib/navhub-api/types'

/**
 * GET /api/sites-index：/sites 目录筛选的全量瘦身索引（懒加载）。
 *
 * 背景（2026-12-26 公网实测）：全量约 6,821 条曾作为 searchableSites
 * prop 序列化进每一页 /sites HTML（2,345,187 B，RSC 占 88.9%），
 * 每页实际只渲染 60 卡。现在 HTML 只下发当前页 60 条，用户首次在
 * 筛选框输入时才拉本接口一次，之后本地过滤（拼音键 A-13 等）原样。
 *
 * 口径：
 * - 数据本就公开（此前全在每页 HTML 里），公开 GET 不新增暴露面；
 *   只出七字段投影（lib/sites-searchable），不带富字段。
 * - 服务端直连中枢（hubGet + fetchPagedCatalog，与目录页
 *   loadSitesPage 同形取数、60s Data Cache），不经网关代理、
 *   不新增 hub 路由，无需重生成 hub-route-policy。
 * - 响应 public 缓存 + ETag：CDN/浏览器跨页复用，源站至多每分钟
 *   一次全量取数（60s Data Cache 兜底），防接口被打穿中枢。
 * - 取数失败回 502 + no-store + failed=true：失败绝不进共享缓存，
 *   也不冒充全量（客户端走失败态 + 重试 + 深度搜索出口）。
 * - truncated（触分块上限）如实透传，客户端文案说「已取回」。
 */

const PUBLIC_CACHE_CONTROL = 'public, s-maxage=300, stale-while-revalidate=86400'

// FNV-1a 内容哈希作弱 ETag（与 app/api/videos 同款：哈希按未压缩文本
// 算，跨 br/gzip/identity 变体语义等价只能弱校验，RFC 9110 §8.8.1）。
function etagOf(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return 'W/"' + (h >>> 0).toString(16) + '-' + text.length.toString(16) + '"'
}

export async function GET(request: Request) {
  const catalog = await fetchPagedCatalog<HubSite>((offset, limit) =>
    hubGet<HubSite[]>(`/api/sites?status=active&limit=${limit}&offset=${offset}`, 60),
  )
  const payload: SitesIndexPayload = {
    sites: projectSearchableSites(catalog.items),
    totalSites: catalog.items.length,
    truncated: catalog.truncated,
    failed: catalog.failed,
  }
  const text = JSON.stringify(payload)

  if (catalog.failed) {
    return new Response(text, {
      status: 502,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    })
  }

  const etag = etagOf(text)
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': PUBLIC_CACHE_CONTROL,
    ETag: etag,
    Vary: 'Accept-Encoding',
  }
  const inm = request.headers.get('if-none-match') ?? ''
  const opaque = etag.replace(/^W\//, '')
  const matched = inm
    .split(',')
    .some((v) => v.trim() === '*' || v.trim().replace(/^W\//, '') === opaque)
  if (matched) return new Response(null, { status: 304, headers })
  return new Response(text, { headers })
}

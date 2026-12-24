import { hubGet } from './hub'
import type { HubPluginSearchResponse } from '@/lib/navhub-api/plugins';
import type { HubSearchHit, HubSearchResult } from '@/lib/navhub-api/types';
import { searchApiPath } from '@/lib/search-page'
import { readServerSession } from '@/lib/auth-server-session'
import { hubIdentitySecret, identitySignatureHeaders } from '@/lib/identity-signature'
import { canonicalUserId } from '@/lib/me-identity'

/**
 * /search 的服务端取数。
 *
 * 缓存口径（2026-12-24 分面爬取防御小步 4② 订正）：中枢 /api/search 的
 * 20s 只是 HTTP 响应头（private, max-age=20），不是服务端响应缓存——
 * SSR 的 fetch 不吃浏览器私有缓存，此前每次 SSR 都真打中枢真算。现按
 * 身份分档：无身份匿名主检索挂 60s Data Cache（归一化后的同组合重复
 * 请求零中枢成本），带身份保持 revalidate=0 防跨用户串缓存。明示
 * 副作用：匿名同词 60s 内重复搜不重复记 search 事件，热词微
 * undercount。失败返回 null，由页面把「检索服务没响应」与「零结果」
 * 分开渲染——把两者写成一个，用户会以为站点被删了。
 */
interface SearchPageData {
  result: HubSearchResult | null
  failed: boolean
  /**
   * 字面匹配但最近巡检打不开的站点。
   *
   * 巡检把 401/403 反爬误判成 broken 后，status=active 会把这些大站
   * （ChatGPT、npm 等）整个藏起来：用户搜准确名字反而零命中，或只剩
   * 语义近邻。每次检索都补取一次 broken，按标题去重后如实分区展示。
   */
  unavailable: HubSearchHit[]
  /**
   * 与查询词匹配的插件（GET /api/plugins/search，语义优先、模型不可用时
   * 关键词回退）。取数失败为 null——插件分区整块不渲染，站点结果不受影响；
   * 「去插件市场搜」出口不依赖这次取数，零结果页直接链 /marketplace?q=…。
   */
  plugins: HubPluginSearchResponse | null
}

/**
 * 是否字面命中。语义 KNN 对任何输入都返回最近邻（乱码也有「最像的」），
 * 不算命中——否则每个查询都会拖出 broken 池里的语义近邻。
 */
function isLexicalHit(hit: HubSearchHit): boolean {
  return Object.keys(hit.contributions ?? {}).some(
    (channel) => channel === 'exact' || channel === 'fts' || channel === 'pinyin',
  )
}

/**
 * 拉取搜索结果页数据：站点检索与插件检索并行（插件只在第 1 页取前 5 条），第 1 页另补取字面命中的已损坏站点。
 * @param q 查询词
 * @param page 页码
 * @param tag 标签筛选
 * @param opts 附加筛选：分类、筛选条件、是否关闭纠错
 * @returns 搜索结果、是否失败、补取的不可用命中与插件结果
 */
export async function loadSearchPage(
  q: string,
  page: number,
  tag?: string | null,
  opts: {
    category?: string | null
    facets?: Record<string, string[]>
    nocorrect?: boolean
    region?: string | null
    lang?: 'zh' | 'en' | null
  } = {},
): Promise<SearchPageData> {
  // P1-3：/search 只取站点，浮层能搜到的插件在结果页凭空消失。
  // 与站点检索并行取插件（复用 GET /api/plugins/search，前 5 条）：
  // 只在第 1 页取——插件检索无分页，翻页再插一段插件分区会让分页语义错乱；
  // 无 q（纯标签/分类浏览）不取；取数失败（hubGet 返回 null）只隐藏分区。
  // 超时 5s（hubGet 默认 10s 太长，插件慢查询不得拖住整页首屏）；
  // 插件路 revalidate=0 不挂 Data Cache（小步 4② 只给主检索上缓存）。
  // A8：SSR 检索此前不带身份，中枢 recordSearch 因 identity 为空从不落库，
  // 登录用户的 /me/history 搜索记录恒为 0。主查询转发会话身份（签名头与
  // BFF 代理同口径）；身份读失败按匿名检索降级，不阻断结果页。
  // 小步 4②：带身份主检索 revalidate=0 不进 Data Cache，防跨用户串
  // 缓存；无身份匿名走 60s（副作用见文件头部：热词微 undercount）。
  let identityHeaders: Record<string, string> | undefined
  try {
    const session = await readServerSession()
    // 身份口径与 BFF 代理一致（canonicalUserId 加 provider 前缀）：写裸 id
    // 会落在另一身份名下，/me/history 按 canonical 身份读不到（A7/A8 同根）。
    const userId = canonicalUserId(session?.user)
    if (userId) {
      const secret = hubIdentitySecret()
      identityHeaders = {
        'x-navhub-user-id': userId,
        ...(secret ? await identitySignatureHeaders(secret, userId) : {}),
      }
    }
  } catch {
    identityHeaders = undefined
  }
  const [result, plugins] = await Promise.all([
    hubGet<HubSearchResult>(
      searchApiPath(q, page, tag, {
        category: opts.category,
        facets: opts.facets,
        nocorrect: opts.nocorrect,
        region: opts.region,
        lang: opts.lang,
      }),
      identityHeaders ? 0 : 60,
      10_000,
      identityHeaders,
    ),
    q && page === 1
      ? hubGet<HubPluginSearchResponse>(`/api/plugins/search?q=${encodeURIComponent(q)}&limit=5`, 0, 5000)
      : Promise.resolve(null),
  ])
  const failed = result === null
  let unavailable: HubSearchHit[] = []
  // 只在第 1 页补取：翻页时再插一段「不可用」列表会让分页语义错乱。
  // 补取失败（null）保持空列表——整页的「服务没响应」只由主查询决定。
  //
  // 不能只在主结果零字面命中时才补「Claude → Claude Code」这类查询：
  // 主结果有字面命中、但用户要找的正是那个被误判的站点。按标题去重，
  // 避免同一站点在正常结果与巡检分区各出现一次（如 Cursor 的两条记录）。
  if (!failed && page === 1 && q) {
    const broken = await hubGet<HubSearchResult>(
      searchApiPath(q, page, tag, {
        status: 'broken',
        category: opts.category,
        facets: opts.facets,
        nocorrect: opts.nocorrect,
        region: opts.region,
        lang: opts.lang,
        record: false,
      }),
    )
    const shownTitles = new Set(
      result.hits.map((hit) => hit.site?.title.trim().toLowerCase()).filter((title): title is string => !!title),
    )
    unavailable = (broken?.hits ?? []).filter(
      (hit) => hit.site && isLexicalHit(hit) && !shownTitles.has(hit.site.title.trim().toLowerCase()),
    )
  }
  return { result, failed, unavailable, plugins }
}

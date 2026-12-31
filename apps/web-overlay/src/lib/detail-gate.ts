/**
 * 公开详情页存在性闸（A-03 v2）：proxy 在渲染前判定真 404。
 *
 * 为什么在 proxy：Cache Components（PPR）下静态壳先流式刷出 200，
 * 页面体抛 notFound() 改不了状态码（2026-12-11 本地生产栈两轮矩阵
 * 实测：页面级 connection() 与 instant=false 单独都救不回来）。
 * proxy 在渲染前运行，是唯一能稳定给出真 404 状态码的位置。
 *
 * 纪律与页面 probe 逐字同口径：
 * - 只有 hub 明确确认不存在才拦（HTTP 404 / 搜索成功 0 命中 /
 *   计数确认越界 / idmap 版本一致时未命中）；
 * - 取数失败、超时、形状异常一律放行，让页面走既有降级渲染，
 *   绝不把上游抖动误杀成 404（与 hubGetProbe 的 miss/failed 同义）；
 * - 分类判定与 loadCategoryPage 同口径，含整包 doc 回落
 *   （中枢缺类目但整包达标时放行，如 short-drama 22 站）；
 * - 站点详情 uuid→slug 跳转归闸：页面 permanentRedirect 只能给 308，
 *   SEO 要求旧 UUID 单跳 301 到 slug（2026-12-24 slug 化），闸在探针
 *   响应里读 slug 直接回 301 目标；其余跳转（别名→规范、分页归一）
 *   仍归页面 permanentRedirect（308）。
 *
 * 纯判定函数与 IO 分离：判定表由 test/detail-gate.test.ts 钉住，
 * IO 层只负责把 hub 响应翻译成判定输入。
 */
import { AUTHOR_KEY_RE } from '@/lib/plugins/author-key'
import { hubBaseUrl } from '@/lib/hub-base-url'
import {
  marketplaceCatalogIsMissing,
  marketplaceCatalogQuery,
  parseMarketplaceCatalogPage,
} from '@/lib/plugins/marketplace-catalog'
import { safeDecodeParam } from '@/lib/server/route-params'
import { matchCategory, resolveCategoryAliasRef } from '@/lib/seo/category-match'
import {
  categoryPageHasSites,
  categoryPageOffsetIsReachable,
} from '@/lib/seo/category-pagination'
import { descendantSiteCounts } from '@/lib/seo/category-totals'
import { isHiddenCategory } from '@/lib/seo/category-url'
import { docHitSiteTotal, findDocCategoryHitByRef } from '@/lib/seo/doc-category'
import { parsePageSegment } from '@/lib/seo/page-segment'
import { isTagSynonymAlias } from '@/lib/seo/tag-taxonomy'
import { MIN_SITES_FOR_CATEGORY_INDEX } from '@/lib/seo/thresholds'
import { VIDEOS_IDMAP_PATH, VIDEOS_INDEX_PATH } from '@/lib/video-catalog-paths'
import { VIEW_MODE_IDS } from '@/lib/modular/card-display-modes'
import baselineNavigation from '@/navsphere/content/navigation.json'
import type { NavigationData } from '@/types/navigation'

/** 分类分页每页条数（与 category-board 的 PAGE_SIZE 同值，改一处须同步） */
const CATEGORY_PAGE_SIZE = 60

export type GateVerdict = 'pass' | 'notfound' | { redirect: string }

export type DetailGatePlan =
  | { kind: 'pass' }
  | { kind: 'notfound' }
  | { kind: 'probe'; path: string }
  | { kind: 'site'; segment: string }
  | { kind: 'category'; ref: string; page: number }
  | { kind: 'marketplace-catalog'; page: number }
  | { kind: 'tags'; slug: string }
  | { kind: 'video'; id: string }
  | { kind: 'similar'; domain: string }

/**
 * 路径分诊：语法层能定的直接定（坏编码/坏页码/坏作者 key/offset
 * 不可达都是真 404，与中枢状态无关），其余交给 IO 判定。
 * 非详情路径一律 pass（未匹配路由由 Next 自己回真 404）。
 */
export function planDetailGate(pathname: string): DetailGatePlan {
  const segments = pathname.split('/').filter((s) => s.length > 0)
  const [head, a, b, c] = segments

  if (head === 'site' && segments.length === 2) {
    const id = safeDecodeParam(a)
    return id ? { kind: 'site', segment: id } : { kind: 'notfound' }
  }
  if (head === 'category' && segments.length === 2) {
    const ref = safeDecodeParam(a)
    return ref ? { kind: 'category', ref, page: 1 } : { kind: 'notfound' }
  }
  if (head === 'category' && segments.length === 4 && b === 'p') {
    const n = parsePageSegment(c)
    if (n === null) return { kind: 'notfound' }
    // offset 超中枢上限的页码任何情况下都不存在（与页面 resolve 同闸）
    if (!categoryPageOffsetIsReachable(n, CATEGORY_PAGE_SIZE)) return { kind: 'notfound' }
    const ref = safeDecodeParam(a)
    return ref ? { kind: 'category', ref, page: n } : { kind: 'notfound' }
  }
  if (head === 'sites' && segments.length === 3 && a === 'p') {
    // 合法页码放行：/p/1 与超末页的 308 归一由页面承担（实测可达）
    return parsePageSegment(b) === null ? { kind: 'notfound' } : { kind: 'pass' }
  }
  if (head === 'collections' && segments.length === 2) {
    const slug = safeDecodeParam(a)
    return slug
      ? { kind: 'probe', path: '/api/collections/' + encodeURIComponent(slug) }
      : { kind: 'notfound' }
  }
  if (head === 'marketplace' && segments.length === 4 && a === 'categories' && b === 'all') {
    const page = parseMarketplaceCatalogPage(c)
    if (page === null) return { kind: 'notfound' }
    return page === 1 ? { kind: 'pass' } : { kind: 'marketplace-catalog', page }
  }
  if (head === 'marketplace' && segments.length === 3 && a === 'author') {
    const key = safeDecodeParam(b)
    if (!key || !AUTHOR_KEY_RE.test(key)) return { kind: 'notfound' }
    return { kind: 'probe', path: '/api/plugins/author/' + encodeURIComponent(key) + '?limit=1' }
  }
  // 静态子路由（import/publish/installed/mine/categories/author）不是插件
  // slug：不豁免会被当成不存在的插件误杀成 404（E2E plugin-market 实证）。
  const MARKETPLACE_STATIC = new Set(['author', 'categories', 'import', 'installed', 'mine', 'publish'])
  if (
    head === 'marketplace' &&
    a !== undefined &&
    !MARKETPLACE_STATIC.has(a) &&
    (segments.length === 2 || (segments.length === 3 && b === 'preview'))
  ) {
    const slug = safeDecodeParam(a)
    return slug
      ? { kind: 'probe', path: '/api/plugins/' + encodeURIComponent(slug) }
      : { kind: 'notfound' }
  }
  if (head === 'pub' && segments.length === 3 && a === 'compare') {
    const slug = safeDecodeParam(b)
    return slug
      ? { kind: 'probe', path: '/api/compare/shares/' + encodeURIComponent(slug) }
      : { kind: 'notfound' }
  }
  if (head === 'pub' && segments.length === 2) {
    const slug = safeDecodeParam(a)
    return slug
      ? { kind: 'probe', path: '/api/public-pages/' + encodeURIComponent(slug) }
      : { kind: 'notfound' }
  }
  if (head === 'scenes' && segments.length === 2) {
    const id = safeDecodeParam(a)
    if (!id) return { kind: 'notfound' }
    // AI 生成清单走独立端点（与 loadSceneDetail 同口径）
    return id.startsWith('gen-')
      ? { kind: 'probe', path: '/api/scenes/g/' + encodeURIComponent(id) }
      : { kind: 'probe', path: '/api/scenes/' + encodeURIComponent(id) }
  }
  if (head === 'tags' && segments.length === 2) {
    const slug = safeDecodeParam(a)
    return slug ? { kind: 'tags', slug } : { kind: 'notfound' }
  }
  if (head === 'videos' && segments.length === 3 && a === 'v') {
    const id = safeDecodeParam(b)
    return id ? { kind: 'video', id } : { kind: 'notfound' }
  }
  // 首页展示模式变体（/vm/[mode]）：合法值只有 VIEW_MODE_IDS 的非
  // standard 模式（generateStaticParams 同口径，cookie 重写也只产出
  // 这些值）。页面守卫在 Suspense 内流式判定，非法 mode 先出壳刷
  // 200、notFound 改不了状态码（线上实测 /vm/bogus-mode、
  // /vm/standard 均软 404）；语法层在此直接判真 404，与页面守卫
  // 逐字同口径（含 mini-chip 历史别名不放行）。/vm 与 /vm/a/b 无
  // 匹配路由，Next 自己回真 404，不在此拦。
  if (head === 'vm' && segments.length === 2) {
    return a !== 'standard' && (VIEW_MODE_IDS as readonly string[]).includes(a)
      ? { kind: 'pass' }
      : { kind: 'notfound' }
  }
  // 相似站详情（/similar/[domain]）：任意域名都能拼出这个 URL，旧口径
  // 零命中只 noindex、页面 200 薄壳，是无限软 404 空间。存在性由 hub
  // lookup 的 items 是否为空判定（与页面 notFound 口径逐字一致）：
  // 有命中放行 200 可索引，确认零命中真 404。构建哨兵不进判定——
  // 它只在构建期预渲染一份 404 壳供校验，真实请求不会带这个参数。
  if (head === 'similar' && segments.length === 2) {
    const domain = safeDecodeParam(a)
    if (!domain) return { kind: 'notfound' }
    return domain === '__cc-prerender__'
      ? { kind: 'pass' }
      : { kind: 'similar', domain }
  }
  return { kind: 'pass' }
}

/** probe 判定：只有 hub 明确回 404 才拦（与 hubGetProbe 的 miss 同义） */
export function decideProbeGate(status: number | null): GateVerdict {
  return status === 404 ? 'notfound' : 'pass'
}

/**
 * 站点详情判定：hub 404 才拦；200 且响应带 slug、请求段不是 slug 本身
 * （旧 UUID / 大小写变体 / URL 形）时回 301 目标（slug 规范路径）。
 * slug 缺失或取数失败一律放行，页面 permanentRedirect 兜底归一。
 */
export function decideSiteGate(
  segment: string,
  status: number | null,
  data: unknown,
): GateVerdict {
  if (status === 404) return 'notfound'
  if (status !== 200) return 'pass'
  const slug =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>).slug
      : null
  if (typeof slug !== 'string' || !slug.trim()) return 'pass'
  const canonical = slug.trim()
  return segment === canonical
    ? 'pass'
    : { redirect: '/site/' + encodeURIComponent(canonical) }
}

export interface CategoryGateInput {
  /** 中枢分类列表；null = 取数失败（页面此时不 404） */
  categories: Array<{
    id: string
    slug?: string | null
    title?: string | null
    enabled?: boolean
    parentId?: string | null
  }> | null
  /** 子树聚合后的存活站点计数；null = 取数失败 */
  counts: Map<string, number> | null
  /** 本页搜索切片；null = 搜索失败（页面 degraded 口径） */
  search: { activeSites: number; hasMore: boolean } | null
  /** 整包回落计数；null = 整包无此分类 */
  doc: { total: number } | null
  ref: string
  page: number
}

/**
 * 分类判定，与 loadCategoryPage + 深分页 resolve 逐条同口径：
 * offset 不可达恒 404；分类列表取不到放行；隐藏类目 404；
 * 搜索抖动时已知分类放行（计数确认越界除外，与页面 degraded 分支一致）；
 * 中枢缺类目/太薄时整包达标放行（doc 回落），否则 404。
 */
export function decideCategoryGate(input: CategoryGateInput): GateVerdict {
  const { categories, counts, search, doc, ref, page } = input
  if (!categoryPageOffsetIsReachable(page, CATEGORY_PAGE_SIZE)) return 'notfound'
  if (categories === null) return 'pass'

  const category = matchCategory(categories, ref)
  if (category && isHiddenCategory(category)) return 'notfound'

  const degraded = search === null
  if (degraded) {
    if (!category) return 'notfound'
    if (counts) {
      const total = counts.get(category.id) ?? 0
      if (!categoryPageHasSites(page, total, CATEGORY_PAGE_SIZE)) return 'notfound'
    }
    return 'pass'
  }

  const hubQualifies =
    page === 1
      ? search.activeSites >= MIN_SITES_FOR_CATEGORY_INDEX || search.hasMore
      : search.activeSites > 0
  if (category && hubQualifies) return 'pass'

  // 中枢缺类目或太薄：整包回落达标才放行（与 loadCategoryPageFromDoc 同口径）
  const docQualifies =
    doc !== null &&
    (page === 1
      ? doc.total >= MIN_SITES_FOR_CATEGORY_INDEX
      : doc.total > (page - 1) * CATEGORY_PAGE_SIZE)
  return docQualifies ? 'pass' : 'notfound'
}

export interface TagsGateInput {
  /** 标签搜索是否成功返回（失败时页面降级渲染，不 404） */
  searchOk: boolean
  /** 存活站点命中数（与页面 active 过滤同口径） */
  activeHits: number
  /** resolve 得到的规范标签 slug；null = 未解析到规范标签 */
  resolveTagSlug: string | null
  /** 请求 slug 是否已知同义词别名（页面据此 308） */
  isSynonymAlias: boolean
  slug: string
}

/** 标签判定：搜索成功且 0 命中才拦；同义词别名放行给页面 308 */
export function decideTagsGate(input: TagsGateInput): GateVerdict {
  if (!input.searchOk) return 'pass'
  if (input.activeHits > 0) return 'pass'
  if (input.resolveTagSlug && input.resolveTagSlug !== input.slug && input.isSynonymAlias) {
    return 'pass'
  }
  return 'notfound'
}

export interface VideoGateInput {
  mode: 'shard' | 'doc'
  /** idmap 是否可用（形状合法） */
  idmapOk: boolean
  /** idmap 与索引 sourceVersion 是否一致（撕裂时页面回落全量扫描） */
  versionsMatch: boolean
  /** 标识是否在 idmap 中（精确或小写） */
  found: boolean
}

/**
 * 视频判定：分片模式且 idmap/索引版本一致时，idmap 未命中即全量
 * 扫描也未命中（同源派生）→ 404；其余情形放行给页面裁定。
 */
export function decideVideoGate(input: VideoGateInput): GateVerdict {
  if (input.mode === 'doc') return 'pass'
  if (!input.idmapOk || !input.versionsMatch) return 'pass'
  return input.found ? 'pass' : 'notfound'
}

export interface SimilarGateInput {
  /** hub lookup 是否成功返回合法报告（失败时页面降级渲染，不 404） */
  lookupOk: boolean
  /** 报告命中条数（与页面 items.length 同口径） */
  itemCount: number
  /** 目标站是否在库（report.target 非空）；未收录域名走 topic-discovery
   *  泛化命中时 target=null，items>0 也不是真实体（2026-12-23 深测 N2） */
  hasTarget: boolean
}

/** 相似站判定：lookup 成功且（零命中或目标站不在库）→ 真 404；
 *  在库目标站有平替命中放行 200；取数失败 fail-open 放行 */
export function decideSimilarGate(input: SimilarGateInput): GateVerdict {
  if (!input.lookupOk) return 'pass'
  return input.hasTarget && input.itemCount > 0 ? 'pass' : 'notfound'
}

// ---------------------------------------------------------------------------
// IO 层：把 hub 响应翻译成判定输入。所有失败一律降级为「取不到」。
// ---------------------------------------------------------------------------

function apiBase(): string {
  return hubBaseUrl()
}

function hubHeaders(): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json' }
  // 与 lib/server/hub.ts 同口径：内部 token 让中枢把 GET 视同 read scope
  const internal = process.env.NAVHUB_INTERNAL_TOKEN?.trim()
  if (internal) headers['x-navhub-internal-token'] = internal
  // 存储读与 storage-adapter 同口径：Bearer 存储令牌（未配置则不发）
  const storageToken =
    process.env.NAVHUB_STORAGE_TOKEN ||
    process.env.NAVHUB_ADMIN_TOKEN ||
    process.env.NAVHUB_BOOTSTRAP_TOKEN
  if (storageToken) headers.Authorization = 'Bearer ' + storageToken
  return headers
}

interface HubFetchResult {
  status: number | null
  data: unknown
}

async function hubFetch(path: string, timeoutMs = 4000): Promise<HubFetchResult> {
  // 传输失败重试一次：proxy 冷启动首个请求要付模块图加载成本，
  // 首批 fetch 可能在发出前就被超时中止（2026-12-11 冷启动矩阵实测：
  // 首两个 IO 判定 fail-open 成软 404，API 侧无请求到达记录）。
  // 重试只针对传输层失败，不改变「只有 hub 确认 404 才拦」的口径。
  const first = await hubFetchOnce(path, timeoutMs)
  if (first.status !== null) return first
  return hubFetchOnce(path, timeoutMs)
}

async function hubFetchOnce(path: string, timeoutMs: number): Promise<HubFetchResult> {
  try {
    const res = await fetch(apiBase() + path, {
      method: 'GET',
      headers: hubHeaders(),
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    if (text.length > 8_000_000) return { status: res.status, data: null }
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    return { status: res.status, data }
  } catch {
    return { status: null, data: null }
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

async function gateCategory(ref: string, page: number): Promise<GateVerdict> {
  const offset = (page - 1) * CATEGORY_PAGE_SIZE
  const [catsRes, countsRes, searchRes] = await Promise.all([
    hubFetch('/api/categories'),
    hubFetch('/api/categories/counts'),
    hubFetch(
      `/api/search?q=&status=active&categoryId=${encodeURIComponent(resolveCategoryAliasRef(ref))}&limit=${CATEGORY_PAGE_SIZE}&offset=${offset}`,
    ),
  ])

  const categories = Array.isArray(catsRes.data)
    ? (catsRes.data as CategoryGateInput['categories'])
    : null

  let counts: Map<string, number> | null = null
  const countsBody = asRecord(countsRes.data)
  if (countsBody && Array.isArray(countsBody.counts)) {
    const raw = new Map<string, number>()
    for (const row of countsBody.counts as Array<Record<string, unknown>>) {
      const id = typeof row?.categoryId === 'string' ? row.categoryId.trim() : ''
      if (id) raw.set(id, Number(row.sites) || 0)
    }
    counts = descendantSiteCounts(categories ?? [], raw)
  }

  let search: CategoryGateInput['search'] = null
  const searchBody = asRecord(searchRes.data)
  if (searchBody && Array.isArray(searchBody.hits)) {
    const activeSites = (searchBody.hits as Array<Record<string, unknown>>)
      .map((h) => asRecord(h?.site))
      .filter((s): s is Record<string, unknown> => Boolean(s))
      .filter((s) => s.status === 'active').length
    search = { activeSites, hasMore: Boolean(searchBody.hasMore) }
  }

  // 整包回落与页面同源：构建期基线（loadNavigationDoc 读的就是它）
  const doc = baselineNavigation as unknown as NavigationData
  const hit = doc && Array.isArray(doc.navigationItems) ? findDocCategoryHitByRef(doc, ref) : null

  return decideCategoryGate({
    categories,
    counts,
    search,
    doc: hit ? { total: docHitSiteTotal(hit) } : null,
    ref,
    page,
  })
}

async function gateTags(slug: string): Promise<GateVerdict> {
  const [searchRes, resolveRes] = await Promise.all([
    hubFetch('/api/search?q=&status=active&tag=' + encodeURIComponent(slug) + '&limit=100'),
    hubFetch('/api/tags/resolve?q=' + encodeURIComponent(slug)),
  ])
  const searchBody = asRecord(searchRes.data)
  const searchOk = Boolean(searchBody && Array.isArray(searchBody.hits))
  const activeHits = searchOk
    ? (searchBody!.hits as Array<Record<string, unknown>>)
        .map((h) => asRecord(h?.site))
        .filter((s): s is Record<string, unknown> => Boolean(s))
        .filter((s) => s.status === 'active').length
    : 0
  const resolveBody = asRecord(resolveRes.data)
  const tag = resolveBody ? asRecord(resolveBody.tag) : null
  const resolveTagSlug = tag && typeof tag.slug === 'string' ? tag.slug : null
  return decideTagsGate({
    searchOk,
    activeHits,
    resolveTagSlug,
    isSynonymAlias: isTagSynonymAlias(slug),
    slug,
  })
}

/** 视频读模式（与 lib/video-catalog-read 的 videoReadMode 同口径） */
function videoMode(): 'shard' | 'doc' {
  const raw = (process.env.NAVHUB_VIDEOS_READ_MODE ?? '').trim().toLowerCase()
  return raw === '' || raw === 'shard' ? 'shard' : 'doc'
}

interface VideoIdmapState {
  idmapOk: boolean
  versionsMatch: boolean
  map: Record<string, string> | null
}

let videoStateCache: { at: number; state: VideoIdmapState } | null = null
let videoStateInflight: Promise<VideoIdmapState> | null = null

async function loadVideoIdmapState(): Promise<VideoIdmapState> {
  const now = Date.now()
  if (videoStateCache && now - videoStateCache.at < 60_000) return videoStateCache.state
  if (videoStateInflight) return videoStateInflight
  videoStateInflight = (async () => {
    const [idmapRes, indexRes] = await Promise.all([
      hubFetch('/api/storage?path=' + encodeURIComponent(VIDEOS_IDMAP_PATH), 5000),
      hubFetch('/api/storage?path=' + encodeURIComponent(VIDEOS_INDEX_PATH), 5000),
    ])
    const idmap = asRecord(idmapRes.data)
    const index = asRecord(indexRes.data)
    const map =
      idmap && idmap.kind === 'navhub-videos-idmap' && asRecord(idmap.map)
        ? (idmap.map as Record<string, string>)
        : null
    const state: VideoIdmapState = {
      idmapOk: map !== null,
      versionsMatch:
        map !== null &&
        index !== null &&
        typeof index.sourceVersion === 'number' &&
        idmap!.sourceVersion === index.sourceVersion,
      map,
    }
    videoStateCache = { at: Date.now(), state }
    return state
  })()
  try {
    return await videoStateInflight
  } finally {
    videoStateInflight = null
  }
}

async function gateVideo(id: string): Promise<GateVerdict> {
  const mode = videoMode()
  if (mode === 'doc') return 'pass'
  const state = await loadVideoIdmapState()
  const found = state.map
    ? Object.prototype.hasOwnProperty.call(state.map, id) ||
      typeof state.map[id.toLowerCase()] === 'string'
    : false
  return decideVideoGate({
    mode,
    idmapOk: state.idmapOk,
    versionsMatch: state.versionsMatch,
    found,
  })
}

// 相似站判定缓存：lookup 对未收录域名会实抓外站（上限 3.2s），爬虫
// 对同一域名重复探测时不重复付这笔成本。只缓存 hub 确认过的判定
// （lookupOk），fail-open 不缓存，故障恢复后立即回到真判定。
const SIMILAR_GATE_TTL_MS = 60_000
const SIMILAR_GATE_CACHE_MAX = 512
const similarGateCache = new Map<string, { at: number; verdict: GateVerdict }>()

async function gateSimilar(domain: string): Promise<GateVerdict> {
  const cached = similarGateCache.get(domain)
  if (cached && Date.now() - cached.at < SIMILAR_GATE_TTL_MS) return cached.verdict

  // limit=1 只问「有没有命中」；超时给足外站实抓上限（3.2s）+ 计算余量，
  // 超时即 fail-open（hubFetch 传输失败重试一次后仍失败才放行）。
  const res = await hubFetch(
    '/api/similar/lookup?q=' + encodeURIComponent(domain) + '&limit=1',
    5000,
  )
  const body = asRecord(res.data)
  const lookupOk = res.status === 200 && body !== null && Array.isArray(body.items)
  const verdict = decideSimilarGate({
    lookupOk,
    itemCount: lookupOk ? (body!.items as unknown[]).length : 0,
    hasTarget: lookupOk ? body!.target != null : false,
  })
  if (lookupOk) {
    if (similarGateCache.size >= SIMILAR_GATE_CACHE_MAX) {
      const oldest = similarGateCache.keys().next().value
      if (oldest !== undefined) similarGateCache.delete(oldest)
    }
    similarGateCache.set(domain, { at: Date.now(), verdict })
  }
  return verdict
}

// 场景存在性判定缓存：与 similarGateCache 同口径，只缓存中枢明确确认的判定
// （HTTP 200 -> 'pass'，HTTP 404 -> 'notfound'）；网络异常/超时/5xx 触发的
// fail-open 绝不缓存，故障恢复后立即回到真判定。
const SCENE_GATE_TTL_MS = 60_000
const SCENE_GATE_CACHE_MAX = 256
const sceneGateCache = new Map<string, { at: number; verdict: GateVerdict }>()

async function gateSceneProbe(path: string): Promise<GateVerdict> {
  const cached = sceneGateCache.get(path)
  if (cached && Date.now() - cached.at < SCENE_GATE_TTL_MS) return cached.verdict

  const res = await hubFetch(path)
  const verdict = decideProbeGate(res.status)
  if (res.status === 200 || res.status === 404) {
    if (sceneGateCache.size >= SCENE_GATE_CACHE_MAX) {
      const oldest = sceneGateCache.keys().next().value
      if (oldest !== undefined) sceneGateCache.delete(oldest)
    }
    sceneGateCache.set(path, { at: Date.now(), verdict })
  }
  return verdict
}

/**
 * proxy 入口：对公开详情路径做存在性判定。
 * 返回 'notfound' 时 proxy 回真 404；其余放行给页面渲染/跳转/降级。
 */
export async function gateDetailRequest(pathname: string): Promise<GateVerdict> {
  const plan = planDetailGate(pathname)
  switch (plan.kind) {
    case 'pass':
      return 'pass'
    case 'notfound':
      return 'notfound'
    case 'probe': {
      if (plan.path.startsWith('/api/scenes/')) return gateSceneProbe(plan.path)
      const res = await hubFetch(plan.path)
      return decideProbeGate(res.status)
    }
    case 'site': {
      const res = await hubFetch('/api/sites/' + encodeURIComponent(plan.segment))
      return decideSiteGate(plan.segment, res.status, res.data)
    }
    case 'category':
      return gateCategory(plan.ref, plan.page)
    case 'marketplace-catalog': {
      const res = await hubFetch(marketplaceCatalogQuery(plan.page, 1))
      return marketplaceCatalogIsMissing(res.status, res.data, plan.page) ? 'notfound' : 'pass'
    }
    case 'tags':
      return gateTags(plan.slug)
    case 'video':
      return gateVideo(plan.id)
    case 'similar':
      return gateSimilar(plan.domain)
  }
}

/**
 * /search 页的 URL 状态（q + page）。
 *
 * 背景：搜索此前只有客户端浮层，结果不可分享、不可回退；/me/history 的
 * 「再次搜索」链到 `/?q=` 也没有任何页面消费。这一页把查询词与页码放进
 * URL，服务端直出结果，浮层与历史页都指向这里。
 */

/** 每页 20 条：列表可扫读的密度，也让 offset 上限内的页数足够多 */


/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}
export const SEARCH_PAGE_SIZE = 20

/**
 * 中枢 /api/search 非浏览（关键词/无作用域）offset 上限是 5000（superRefine
 * 硬限制，2026-12-12 由 1000 放宽；浏览模式上限 10000 见 category-pagination）。
 * 页码必须夹在这里，否则第 251 页起会变成 400——页面会把「参数越界」
 * 误渲染成「检索服务挂了」。
 */
export const SEARCH_MAX_OFFSET = 5000

/**
 * 与 packages/core/search-limits.ts 的 MAX_SEARCH_QUERY_LENGTH 同值。
 * web 生产镜像只有 overlay、不依赖 @navhub/core（见 lib/health-state.ts 的
 * 同款说明），所以这里同构一份；两处都有用例钉住，改一处会红。
 */
export const SEARCH_QUERY_MAX_LENGTH = 256

export const SEARCH_MAX_PAGE_LINKS = 5

/**
 * 与中枢 /api/search 的 `tag: z.string().max(40)` 同值。
 * 中枢按 slug / 名称 / 别名三路匹配，所以这里只做长度与空白归一，不做 slug 化——
 * 名称里带空格是合法的（如「开发工具」），不能把它折成连字符。
 */
export const SEARCH_TAG_MAX_LENGTH = 40

// 取查询参数首值：数组取第 0 项，缺失返回空串
function first(raw: string | string[] | undefined): string {
  return Array.isArray(raw) ? (raw[0] ?? '') : (raw ?? '')
}

/** 去控制字符、折叠空白、截断到中枢接受的长度；空串表示「没搜」 */
export function normalizeSearchQuery(raw: string | string[] | undefined): string {
  return first(raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SEARCH_QUERY_MAX_LENGTH)
    .trim()
}

/**
 * /sites?q= 带词跳转目标（FIX-QUEUE #6）：目录页此前忽略搜索词，用户带词
 * 进来看到全量目录以为搜过了，带词一律去任务搜索页（零结果有多引擎出口）。
 * 判定放 proxy 层而非页面签名：/sites 在 ISR 白名单内，页面读 searchParams
 * 会让按需生成抛 DYNAMIC_SERVER_USAGE（check-isr-routes 硬门禁）。
 * 无词、空白词或非 /sites 路径返回 null（放行渲染目录第 1 页）。
 */
export function sitesQueryRedirectTarget(pathname: string, rawQ: string | string[] | undefined): string | null {
  if (pathname !== '/sites') return null
  const q = normalizeSearchQuery(rawQ)
  return q ? `/search?q=${encodeURIComponent(q)}` : null
}

/**
 * /?q= 首页带词深链跳转目标（单28）：旧分享链接/历史记录指向 `/?q=`，
 * 首页是静态/匿名缓存页不消费查询词。在 proxy 层跳转 /search?q=，
 * 无词或非首页路径返回 null，不影响首页 ISR 与匿名缓存命中。
 */
export function homeQueryRedirectTarget(pathname: string, rawQ: string | string[] | undefined): string | null {
  if (pathname !== '/') return null
  const q = normalizeSearchQuery(rawQ)
  return q ? `/search?q=${encodeURIComponent(q)}` : null
}

/** 标签归一：同查询词的去控制字符/折叠空白；空串表示「没有标签筛选」 */
export function normalizeSearchTag(raw: string | string[] | undefined): string | null {
  const tag = first(raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SEARCH_TAG_MAX_LENGTH)
    .trim()
  return tag || null
}

/**
 * 搜索结果的最大页码（由最大偏移量与每页条数算出）。
 * @returns 最大页码
 */
export function searchMaxPage(): number {
  return Math.floor(SEARCH_MAX_OFFSET / SEARCH_PAGE_SIZE) + 1
}

/** 页码归一：非数字 / 0 / 负数 → 1；超出中枢可取范围 → 最后一页 */
export function normalizeSearchPage(raw: string | string[] | undefined): number {
  const n = Number.parseInt(first(raw), 10)
  if (!Number.isFinite(n) || n < 1) return 1
  return Math.min(n, searchMaxPage())
}

/**
 * 超限页码 → 应 redirect 的规范页码；未超限返回 null。
 * 只认「解析为有限整数且 > searchMaxPage()」：非数字/0/负数已归一为 1，
 * 不在此处理（见 U-189 深研：扩大范围收益低且多一次 307）。
 * 返回值恒为 searchMaxPage()，而 searchHref 会把它写成 page=251——
 * 该 URL 自身的归一化结果仍是 251，是 redirect 条件的不动点，故最多一跳。
 */
export function overLimitSearchPage(raw: string | string[] | undefined): number | null {
  const n = Number.parseInt(first(raw), 10)
  if (!Number.isFinite(n) || n <= searchMaxPage()) return null
  return searchMaxPage()
}


/**
 * 分类归一：与中枢 /api/search 的 categoryId 同形（slug 或 id，最长 64）。
 * 分类页把 URL 段直接透过来，URI 编码由调用方保证。
 */
export const SEARCH_CATEGORY_MAX_LENGTH = 64

/**
 * 规范化搜索分类参数：取首值、截断到上限、去首尾空白。
 * @param raw 原始分类参数（字符串或字符串数组）
 * @returns 规范化后的分类名；空值返回 null
 */
export function normalizeSearchCategory(raw: string | string[] | undefined): string | null {
  const v = first(raw).trim().slice(0, SEARCH_CATEGORY_MAX_LENGTH).trim()
  return v || null
}

/**
 * 分面 URL 形态：`f_<key>=a,b`（多值逗号分隔，值内部不含逗号——受控词表的值
 * 都是 `open_source` 这类标识符）。刻意不用 JSON：URL 要可读、可手改、可分享，
 * 且搜索引擎与日志都能看懂。
 *
 * 参数白名单（分面爬取防御小步 3，2026-12-24）：只认 7 轴受控值
 * （与 packages/core/src/facets.ts CONTROLLED_FACETS 同词表；web 生产镜像
 * 不依赖 @navhub/core，故同构一份，改词表两处同改、守卫用例钉住全量值）+
 * scene 历史自由值 watch-drama（旧分享链接/chip 实证，见 FACET_VALUE_LABELS）
 * + 各轴未标注桶 __missing/unknown（A-13）。未知轴/未知值/串轴值一律丢弃，
 * 捏造的 f_xxx=yyy 不再透传中枢触发全量检索；合法组合语义不变。
 * 值去重后字母序、轴按受控词表序输出，同组合不同书写顺序折叠成同一形态
 * （为后续匿名缓存键归一打底）。不设轴数/总选中深度闸——上限是产品取舍，
 * 待上线后看日志再定，不在此默默替用户决定。
 */
const SEARCH_FACET_WHITELIST: Record<string, readonly string[]> = {
  pricing: ['free', 'freemium', 'paid', 'open_source', 'unknown'],
  platform: ['web', 'ios', 'android', 'macos', 'windows', 'linux', 'extension'],
  form: ['saas', 'self_hosted', 'cli', 'api', 'desktop', 'library'],
  language: ['zh', 'en', 'multilingual'],
  scene: ['dev', 'design', 'ai', 'content', 'productivity', 'ops', 'watch-drama'],
  feature: ['no_login'],
  access: ['cn_direct', 'proxy_required'],
}

/**
 * 历史轴名/值映射（有实证才加，2026-12-24 独立复核阻断返修）：
 * - `lang` 是迁移 lang-to-language（packages/store）之前的旧轴名，库里曾有
 *   lang 行且动态扩展轴会把旧链接形态 f_lang=zh 透出来；
 * - `scene=efficiency` 是历史 workspaces 词表值，core normalizeSceneValues
 *   同映射 efficiency→productivity。
 * 旧分享链接经映射落到受控轴/值继续生效；映射只认原轴，串轴仍丢弃。
 * 选项侧（filterSearchFacetGroups）不做映射合并：efficiency/lang 的计数
 * 归不到受控值名下（点 productivity 查不到只标 efficiency 的站），合并
 * 计数会虚报，故选项直接过滤、只保留参数侧映射。
 */
const SEARCH_FACET_KEY_ALIASES: Record<string, string> = { lang: 'language' }
const SEARCH_FACET_VALUE_ALIASES: Record<string, Record<string, string>> = {
  scene: { efficiency: 'productivity' },
}

export function normalizeSearchFacets(
  sp: Record<string, string | string[] | undefined>,
): Record<string, string[]> {
  // 先按小写轴名收原始值（同轴大小写变体合并），再按词表序逐轴过滤输出
  const rawByKey = new Map<string, string[]>()
  for (const [rawKey, rawValue] of Object.entries(sp)) {
    if (!rawKey.startsWith('f_')) continue
    const rawAxis = rawKey.slice(2).trim().toLowerCase()
    const key = Object.hasOwn(SEARCH_FACET_KEY_ALIASES, rawAxis)
      ? SEARCH_FACET_KEY_ALIASES[rawAxis]
      : rawAxis
    if (!Object.hasOwn(SEARCH_FACET_WHITELIST, key)) continue
    const valueAliases = Object.hasOwn(SEARCH_FACET_VALUE_ALIASES, key)
      ? SEARCH_FACET_VALUE_ALIASES[key]
      : undefined
    const values = (Array.isArray(rawValue) ? rawValue.join(',') : (rawValue ?? ''))
      .split(',')
      .map((v) => v.trim().toLowerCase())
      .map((v) => (valueAliases && Object.hasOwn(valueAliases, v) ? valueAliases[v] : v))
    rawByKey.set(key, [...(rawByKey.get(key) ?? []), ...values])
  }
  const out: Record<string, string[]> = {}
  for (const [key, allowed] of Object.entries(SEARCH_FACET_WHITELIST)) {
    const raw = rawByKey.get(key)
    if (!raw) continue
    const allowedSet = new Set([...allowed, '__missing', 'unknown'])
    const unique = [...new Set(raw.filter((v) => allowedSet.has(v)))].sort()
    if (unique.length > 0) setOwnRecordValue(out, key, unique)
  }
  return out
}

/**
 * 分面选项数据层过滤（2026-12-24 独立复核阻断返修）：中枢 /api/facets 的
 * listFacetsSummary 会把库里非受控值与动态扩展轴整组推出，分面栏全量渲染
 * 时点这类选项会被上面的参数白名单静默丢弃——URL 变了、筛选不生效、chip
 * 不亮，是死点击假功能。故在数据加载层（search/page.tsx 取数后、进组件前）
 * 按同一 SEARCH_FACET_WHITELIST 过滤：渲染出的每个可点选项点选后经
 * normalizeSearchFacets 往返必不丢。轴名/值归一小写（与参数侧同口径，
 * 已选高亮比对不落空），同值重复只留首个，过滤后为空的组整组去掉。
 * 取数失败 null 原样返回（整块不渲染语义不变）。
 */
export function filterSearchFacetGroups<
  T extends { key: string; options: Array<{ value: string }> },
>(groups: readonly T[] | null | undefined): T[] | null {
  if (groups == null) return null
  const out: T[] = []
  for (const group of groups) {
    const key = String(group.key ?? '').trim().toLowerCase()
    if (!Object.hasOwn(SEARCH_FACET_WHITELIST, key)) continue
    const allowed = new Set([...SEARCH_FACET_WHITELIST[key], '__missing', 'unknown'])
    const seen = new Set<string>()
    const options: T['options'] = []
    for (const opt of group.options ?? []) {
      const value = String(opt.value ?? '').trim().toLowerCase()
      if (!allowed.has(value) || seen.has(value)) continue
      seen.add(value)
      options.push(value === opt.value ? opt : { ...opt, value })
    }
    if (options.length > 0) out.push(key === group.key ? { ...group, options } : { ...group, key, options })
  }
  return out
}

/** 分面转 URL 查询参数（供 searchHref 复用） */
function appendFacetParams(params: URLSearchParams, facets?: Record<string, string[] | undefined>): void {
  for (const [key, values] of Object.entries(facets ?? {})) {
    if (!key || !values || values.length === 0) continue
    const clean = values.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
    if (clean.length > 0) params.set('f_' + key, clean.join(','))
  }
}

/** 归一化地区参数：仅认合法 ISO-2 大写国家码或 GLOBAL，非法值返回 null。 */
export function normalizeSearchRegion(raw: string | string[] | undefined | null): string | null {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (typeof first !== 'string') return null
  const val = first.trim().toUpperCase()
  if (val === 'GLOBAL') return 'GLOBAL'
  return /^[A-Z]{2}$/.test(val) ? val : null
}

/** 归一化语言视角参数：仅认 zh / en，非法值返回 null。 */
export function normalizeSearchLang(raw: string | string[] | undefined | null): 'zh' | 'en' | null {
  const first = Array.isArray(raw) ? raw[0] : raw
  if (typeof first !== 'string') return null
  const val = first.trim().toLowerCase()
  return val === 'zh' || val === 'en' ? val : null
}

/** 结果页 URL：第 1 页省略 page，空查询且无标签就是 /search */
export function searchHref(
  input: {
    q?: string
    page?: number
    tag?: string | null
    /** 分类 slug 或 id（分类页「全局搜索本分类」入口用） */
    category?: string | null
    /** 正交分面筛选（键 → 值数组） */
    facets?: Record<string, string[] | undefined>
    /**
     * 不自动纠正（nocorrect=1）：前端「不是这个？搜原来的」回退用。
     * 只在纠正横幅的回退链接上带，平时不带（带上会关掉自动纠正）。
     */
    nocorrect?: boolean
    /** 内部补查不记账（record=0）：同一次用户搜索的补取不双记 */
    record?: boolean
    /** INT-09 地区偏好（ISO-2 或 GLOBAL）与语言视角（zh / en） */
    region?: string | null
    lang?: 'zh' | 'en' | null
  } = {},
): string {
  const q = normalizeSearchQuery(input.q)
  const tag = normalizeSearchTag(input.tag ?? undefined)
  const category = normalizeSearchCategory(input.category ?? undefined)
  const page = normalizeSearchPage(input.page === undefined ? undefined : String(input.page))
  const region = normalizeSearchRegion(input.region)
  const lang = normalizeSearchLang(input.lang)
  const params = new URLSearchParams()
  if (q) params.set('q', q)
  if (tag) params.set('tag', tag)
  if (category) params.set('category', category)
  appendFacetParams(params, input.facets)
  if (page > 1) params.set('page', String(page))
  if (input.nocorrect) params.set('nocorrect', '1')
  if (region) params.set('region', region)
  if (lang) params.set('lang', lang)
  const qs = params.toString()
  return qs ? `/search?${qs}` : '/search'
}

/**
 * 中枢取数路径：offset 由页码推出；status 默认 active（与分类页/标签页同口径）。
 *
 * status 之所以可换：全站有十余个站点因对方 401/403 反爬被巡检标成 broken，
 * 其中不乏 ChatGPT、npm 这类大站。active 把它们全部藏起来，用户搜准确名字
 * 反而零命中。调用方正是在「正常结果没有字面命中」时补取 broken 如实分区展示。
 */
export function searchApiPath(
  q: string,
  page: number,
  tag?: string | null,
  opts: {
    status?: 'active' | 'broken'
    category?: string | null
    facets?: Record<string, string[] | undefined>
    /** 不自动纠正（nocorrect=1）：「搜原来的」回退透传给中枢 */
    nocorrect?: boolean
    /** 内部补查不记账（record=0）：同一次用户搜索的补取不双记 */
    record?: boolean
    /** INT-09 地区偏好（ISO-2 或 GLOBAL）与语言视角（zh / en） */
    region?: string | null
    lang?: 'zh' | 'en' | null
  } = {},
): string {
  const params = new URLSearchParams({
    q: normalizeSearchQuery(q),
    status: opts.status ?? 'active',
    limit: String(SEARCH_PAGE_SIZE),
    offset: String((normalizeSearchPage(String(page)) - 1) * SEARCH_PAGE_SIZE),
  })
  if (opts.nocorrect) params.set('nocorrect', '1')
  if (opts.record === false) params.set('record', '0')
  const region = normalizeSearchRegion(opts.region)
  const lang = normalizeSearchLang(opts.lang)
  if (region) params.set('region', region)
  if (lang) params.set('lang', lang)
  const normalizedTag = normalizeSearchTag(tag ?? undefined)
  if (normalizedTag) params.set('tag', normalizedTag)
  const category = normalizeSearchCategory(opts.category ?? undefined)
  if (category) params.set('categoryId', category)
  // 中枢接受「整段 JSON 字符串」形态（GET query 的方括号嵌套不被 Fastify 默认 parser 解析）
  if (opts.facets && Object.keys(opts.facets).length > 0) {
    params.set('facets', JSON.stringify(opts.facets))
  }
  return `/api/search?${params.toString()}`
}

/**
 * 中枢会从查询里解析 `#标签` / `@分类` / 「开源」这类算子并自动加筛选。
 * 页面必须把这些条件说出来，否则用户看到结果变少/变了却不知道查询被「理解」过。
 * 分面键显示中文轴名，取值原样展示（受控词表在 core 侧，web 生产镜像不依赖它）。
 */
const FACET_KEY_LABELS: Record<string, string> = {
  pricing: '付费模式',
  platform: '平台',
  form: '形态',
  language: '语言',
  scene: '场景',
  // feature/access 与 core CONTROLLED_FACETS 的 label 同口径（此前缺失，
  // 已选 chip 露原始 key/值，2026-12-24 复核备注顺手补齐）
  feature: '常见特性',
  access: '网络可达',
}

/** pricing 受控值 → 中文名（与 core CONTROLLED_FACETS 的 pricing 词表一致）。 */
const PRICING_VALUE_LABELS: Record<string, string> = {
  free: '完全免费',
  freemium: '免费增值',
  paid: '商业付费',
  open_source: '开源免费',
  unknown: '未标注',
  __missing: '未标注',
}

/**
 * 其余分面轴受控值 → 中文名（与详情页 FACET_VALUE_LABELS 同口径照抄）。
 * 此前只有 pricing 翻译，其余轴原样直出——已选 chip 露 `watch-drama`
 * 这类原始枚举是内部泄漏（桌面深测）。watch-drama 是历史自由值，
 * 不在受控词表内，单独补映射；未知值仍回退原样（chip 必须可见可清）。
 */
const FACET_VALUE_LABELS: Record<string, Record<string, string>> = {
  pricing: PRICING_VALUE_LABELS,
  platform: {
    web: 'Web 网页端',
    ios: 'iOS / iPadOS',
    android: 'Android',
    macos: 'macOS',
    windows: 'Windows',
    linux: 'Linux',
    extension: '浏览器插件',
  },
  form: {
    saas: '在线 SaaS',
    self_hosted: '自托管 / 私有部署',
    cli: '命令行工具',
    api: '开发者 API / SDK',
    desktop: '独立桌面软件',
    library: '代码库 / 框架',
  },
  language: { zh: '中文友好', en: '英文', multilingual: '多国语言' },
  scene: {
    dev: '开发编程',
    design: '设计创意',
    ai: 'AI 与智能',
    content: '内容创作',
    productivity: '效率办公',
    ops: '运维与云原生',
    'watch-drama': '追剧',
  },
  feature: { no_login: '免注册' },
  access: { cn_direct: '国内直连', proxy_required: '需代理' },
}

/**
 * U-210：已选分面的一枚展示芯片。
 *
 * 只依赖 URL 归一化后的 `facets`，不依赖中枢 /api/facets 分布——
 * 分面栏取数失败/分布为空/选中值不在分布里时，已选分面仍有落点可见、可清。
 * 轴名取中文映射，未知键原样显示 key，不静默吞掉；受控值取中文名
 * （FACET_VALUE_LABELS），未知历史值回退原样保证 chip 可见可清。
 */
interface SelectedFacetChip {
  key: string
  keyLabel: string
  value: string
  valueLabel: string
}

/**
 * 把已选的筛选条件转成展示用的标签 chips（键名与取值都配上中文 label）。
 * @param facets 已选条件：键为筛选维度，值为取值数组
 * @returns 每个已选取值一张 chip（含键名、键 label、取值、取值 label）
 */
export function describeSelectedFacets(facets: Record<string, string[]>): SelectedFacetChip[] {
  const out: SelectedFacetChip[] = []
  for (const [key, values] of Object.entries(facets)) {
    const keyLabel = (Object.hasOwn(FACET_KEY_LABELS, key) ? FACET_KEY_LABELS[key] : undefined) ?? key
    for (const value of values ?? []) {
      const axisLabels = Object.hasOwn(FACET_VALUE_LABELS, key) ? FACET_VALUE_LABELS[key] : undefined
      const valueLabel =
        value === '__missing' || value === 'unknown'
          ? '未标注'
          : ((axisLabels && Object.hasOwn(axisLabels, value) ? axisLabels[value] : undefined) ?? value)
      out.push({ key, keyLabel, value, valueLabel })
    }
  }
  return out
}

/**
 * A3：付费条件被放宽时的点名提示。
 *
 * 中枢在「带分面筛选却零命中」时会放宽筛选重试并回 relaxedFacets 点名被
 * 丢弃的条件。此前前端只显示一句含糊的「已放宽筛选」——用户筛「免费」却
 * 在结果里看到收费站，还以为筛选生效。pricing 被放宽时必须把话说死：
 * 暂无已标注为该付费模式的站点、下面结果可能含收费站。无 pricing 放宽
 * 时返回 null，调用方走原有通用文案。
 */
export function relaxedPricingNotice(relaxedFacets?: Record<string, string[]>): string | null {
  const values = relaxedFacets?.pricing ?? []
  if (values.length === 0) return null
  const labels = values.map((v) => (Object.hasOwn(PRICING_VALUE_LABELS, v) ? PRICING_VALUE_LABELS[v] : undefined) ?? v)
  return `暂无已标注为「${labels.join('、')}」的站点，已放宽付费条件显示更宽的结果；下面的站点可能包含收费站，请留意各站的付费标注。`
}

/**
 * 把推断出的标签、分类与筛选条件拼成展示文案（「标签」「分类」等前缀）。
 * @param input 推断结果：标签、分类、筛选条件三者可选
 * @returns 推断条件的展示文案数组
 */
export function inferredConditionLabels(input: {
  inferredTag?: string
  inferredCategory?: string
  inferredFacets?: Record<string, string[]>
}): string[] {
  const out: string[] = []
  if (input.inferredTag) out.push(`标签「${input.inferredTag}」`)
  if (input.inferredCategory) out.push(`分类「${input.inferredCategory}」`)
  for (const [key, values] of Object.entries(input.inferredFacets ?? {})) {
    if (values.length > 0) {
      const labels = values.map((v) => (v === '__missing' || v === 'unknown' ? '未标注' : v))
      out.push(`${(Object.hasOwn(FACET_KEY_LABELS, key) ? FACET_KEY_LABELS[key] : undefined) ?? key}「${labels.join(' / ')}」`)
    }
  }
  return out
}

/**
 * 页码窗口：只画「已经走到过 / 确定存在」的页。
 *
 * 中枢响应只给 hasMore，不给总页数——hasMore 只保证下一页还有内容，
 * 多画更远的页码就是在赌那些页非空。因此 hasMore 时最多多看一格。
 */
export function searchPageWindow(current: number, hasMore: boolean): number[] {
  const c = normalizeSearchPage(String(current))
  const last = hasMore ? Math.min(searchMaxPage(), c + 1) : c
  const from = Math.max(1, last - SEARCH_MAX_PAGE_LINKS + 1)
  const pages: number[] = []
  for (let page = from; page <= last; page += 1) pages.push(page)
  return pages
}

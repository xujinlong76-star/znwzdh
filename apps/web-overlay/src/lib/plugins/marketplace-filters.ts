/**
 * 插件市场筛选条件的 URL 契约。
 *
 * 统一搜索面板的「查看全部插件结果」会跳转 `/marketplace?q=...`，
 * 因此列表页必须能解析并回写这些参数：刷新、收藏、分享和浏览器前进/后退
 * 都要落在同一组筛选条件上。
 *
 * 这里保持纯函数，方便单测覆盖非法参数与编码边界。
 */

export const MARKETPLACE_KINDS = [
  'site-pack',
  'workspace-preset',
  'theme',
  'search-pack',
  'bundle',
] as const

export const MARKETPLACE_SORTS = [
  'trending',
  'new',
  'popular',
  'stars',
  'rating',
  'updated',
] as const

export type MarketplaceKind = (typeof MARKETPLACE_KINDS)[number]
export type MarketplaceSort = (typeof MARKETPLACE_SORTS)[number]

export const DEFAULT_MARKETPLACE_SORT: MarketplaceSort = 'trending'

/** kind 的中文标签（板面下拉 / 筛选胶囊 / 页面 title 共用同一份）。
 * 深测 1217：title 此前直接拼原始 kind，?kind=workspace-preset 显示
 * 「插件市场 · workspace-preset」；标签表收敛到这里防三处 drift。 */
export const MARKETPLACE_KIND_LABELS: Record<MarketplaceKind, string> = {
  'site-pack': '网站包',
  'workspace-preset': '工作台预设',
  theme: '主题',
  'search-pack': '搜索引擎包',
  bundle: '组合包',
}

/** kind → 中文标签；未知 kind 回退原始值（不编标签）。 */
export function marketplaceKindLabel(kind: string): string {
  return includes(MARKETPLACE_KINDS, kind) ? MARKETPLACE_KIND_LABELS[kind] : kind
}

/** 计数型排序（安装 / 星标 / 评分 / 飙升）。任一排序的键全 0 时只剩 created_at
 * 倒序兜底，与「最新发布」同序——是现状，不是数据分化；页面须如实注明，
 * 不得编假数据让排序看起来分化。 */
export const COUNT_SORTS: readonly MarketplaceSort[] = ['popular', 'stars', 'rating', 'trending']

/** 计数型排序退化到哪个键（null = 不退化）。每种排序只看自己的键：
 * popular 看安装量、stars 看星标、rating 看评价、trending 看四项全 0。
 *
 * 旧的共享谓词（任一计数非 0 即全不退化）会双向误判：:3001 实测安装 2 次、
 * 星标 2 次、评价全 0 时，rating 排序实际已退化（与最新发布同序）却无注明；
 * 而筛选视图里全 0 的子集又冒出「安装量、星标与评价均为 0」的全 catalog 口径，
 * 全量列表却从不出现——板面文案须只说当前列表里该排序自己的键（见
 * plugin-market-board.tsx 的 SORT_DEGENERATE_NOTE）。
 *
 * 判定只看已加载项：排序把最大值放最前，首屏全 0 即全局全 0（飙升分母的
 * 年龄项同样是时间单调），因此只看已加载项即可判定，不必多取一页。
 *
 * reportCount 只影响 trending：飙升分含 `- report_count * 10`，任一插件
 * reportCount > 0 且与其它插件不等时 trending 即与 new 分叉，注明失效；
 * popular / stars / rating 的排序键完全不含 report_count，reportCount > 0
 * 时这三种排序的注明仍为真，不得一并撤掉（共享 every() 里加 reportCount
 * 校验是错的，会过度抑制）。因此按 sort 分支：仅 trending 检查 reportCount。
 */
export type CountSortDegenerateKind = 'install' | 'star' | 'review' | 'trending'

/**
 * 判断计数排序是否退化：全部条目在该排序的计数维度上都为 0 时，排序失去区分度。
 * @param sort 当前排序方式；非计数排序直接返回 null
 * @param items 待排序条目（只读安装数/星标数/评价数/举报数）
 * @returns 退化种类（install/star/review/trending），未退化返回 null
 */
export function countSortDegenerateKind(
  sort: MarketplaceSort,
  items: readonly { installCount: number; starCount: number; reviewCount?: number; reportCount?: number }[],
): CountSortDegenerateKind | null {
  if (!COUNT_SORTS.includes(sort)) return null
  if (items.length === 0) return null
  switch (sort) {
    case 'popular':
      return items.every((p) => p.installCount === 0) ? 'install' : null
    case 'stars':
      return items.every((p) => p.starCount === 0) ? 'star' : null
    case 'rating':
      return items.every((p) => (p.reviewCount ?? 0) === 0) ? 'review' : null
    case 'trending':
      return items.every(
        (p) =>
          p.installCount === 0 && p.starCount === 0 && (p.reviewCount ?? 0) === 0 && (p.reportCount ?? 0) === 0,
      )
        ? 'trending'
        : null
  }
  // 到不了：入口已把非 COUNT_SORTS 的排序拦回 null，switch 穷尽四种计数排序；
  // 只是 `COUNT_SORTS.includes` 不收窄联合类型，TS 要求函数一定有兜底返回。
  return null
}

/**
 * 当前计数排序是否退化（全部条目在该维度上都为 0）。
 * @param sort 当前排序方式
 * @param items 待排序条目
 * @returns 退化返回 true，否则返回 false
 */
export function isCountSortDegenerate(
  sort: MarketplaceSort,
  items: readonly { installCount: number; starCount: number; reviewCount?: number; reportCount?: number }[],
): boolean {
  return countSortDegenerateKind(sort, items) !== null
}

const SORT_LABELS: Record<MarketplaceSort, string> = {
  trending: '🔥 7天飙升榜',
  new: '最新发布',
  popular: '安装最多',
  stars: '星标最多',
  rating: '评分最高',
  updated: '最近更新',
}

const DEGENERATE_SORT_LABELS: Partial<Record<MarketplaceSort, string>> = {
  trending: '最新发布（暂无飙升数据）',
  popular: '最新发布（暂无安装）',
  stars: '最新发布（暂无星标）',
  rating: '最新发布（暂无评价）',
}

const DEGENERATE_KIND_BY_SORT: Partial<Record<MarketplaceSort, CountSortDegenerateKind>> = {
  trending: 'trending',
  popular: 'install',
  stars: 'star',
  rating: 'review',
}

/**
 * 排序下拉标签（假榜诚实化）：计数全 0 退化时排序实际等同最新发布，
 * 标签本身须改口——只在下方小字注明、下拉仍叫「7天飙升榜」，
 * 等于宣称一个不存在的榜。退化种类与排序不匹配时不改口（判定只对
 * 当前排序成立，不得把子集结论套到别的排序上）。
 */
export function marketplaceSortLabel(
  sort: MarketplaceSort,
  degenerateKind: CountSortDegenerateKind | null,
): string {
  if (degenerateKind && DEGENERATE_KIND_BY_SORT[sort] === degenerateKind) {
    return DEGENERATE_SORT_LABELS[sort] ?? SORT_LABELS[sort]
  }
  return SORT_LABELS[sort]
}

export interface MarketplaceFilterState {
  kind: string
  /** URL 里写了但不在 MARKETPLACE_KINDS 内的 kind 原值（深测 1223 N3）：
   * 此前被静默丢弃、页面回退全量冒充筛选结果。非空时页面须出空态/提示，
   * 不取全量；合法/缺省时为 ''。可选字段兼容既有字面量构造。 */
  invalidKind?: string
  sort: MarketplaceSort
  q: string
  /** 只看已星标（per-identity 视图；无身份时为空） */
  starred: boolean
}

function includes<T extends string>(values: readonly T[], value: string): value is T {
  return (values as readonly string[]).includes(value)
}

/** 解析 URL 查询串；非法排序回退默认值，未知 kind 保留于 invalidKind 供页面明示（不静默回退全量）。 */
export function parseMarketplaceFilters(search: string): MarketplaceFilterState {
  const params = new URLSearchParams(search)
  const rawKind = params.get('kind')?.trim() ?? ''
  const rawSort = params.get('sort')?.trim() ?? ''
  const rawStarred = params.get('starred')?.trim() ?? ''
  return {
    kind: includes(MARKETPLACE_KINDS, rawKind) ? rawKind : '',
    invalidKind: rawKind && !includes(MARKETPLACE_KINDS, rawKind) ? rawKind : '',
    q: params.get('q')?.trim() ?? '',
    sort: includes(MARKETPLACE_SORTS, rawSort) ? rawSort : DEFAULT_MARKETPLACE_SORT,
    starred: rawStarred === '1' || rawStarred === 'true',
  }
}

/**
 * 生成需要写回地址栏的查询串。
 * 默认排序不写入，保持 `/marketplace` 干净；其余参数按稳定顺序输出。
 */
export function buildMarketplaceQuery(state: MarketplaceFilterState): string {
  const params = new URLSearchParams()
  if (state.kind) params.set('kind', state.kind)
  else if (state.invalidKind) params.set('kind', state.invalidKind)
  if (state.q) params.set('q', state.q)
  if (state.sort !== DEFAULT_MARKETPLACE_SORT) params.set('sort', state.sort)
  if (state.starred) params.set('starred', '1')
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

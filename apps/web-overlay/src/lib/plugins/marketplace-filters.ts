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

export interface MarketplaceFilterState {
  kind: string
  sort: MarketplaceSort
  q: string
  tag?: string
  starred?: boolean
  installed?: boolean
}

function includes<T extends string>(values: readonly T[], value: string): value is T {
  return (values as readonly string[]).includes(value)
}

/** 解析 URL 查询串；非法类型/排序回退到安全默认值，未知 kind 视为不过滤。 */
export function parseMarketplaceFilters(search: string): MarketplaceFilterState {
  const params = new URLSearchParams(search)
  const rawKind = params.get('kind')?.trim() ?? ''
  const rawSort = params.get('sort')?.trim() ?? ''
  const rawTag = params.get('tag')?.trim() ?? ''
  const rawStarred = params.get('starred')?.trim() ?? ''
  const rawInstalled = params.get('installed')?.trim() ?? ''
  const state: MarketplaceFilterState = {
    kind: includes(MARKETPLACE_KINDS, rawKind) ? rawKind : '',
    q: params.get('q')?.trim() ?? '',
    sort: includes(MARKETPLACE_SORTS, rawSort) ? rawSort : DEFAULT_MARKETPLACE_SORT,
  }
  if (rawTag) state.tag = rawTag
  if (rawStarred === '1' || rawStarred === 'true') state.starred = true
  if (rawInstalled === '1' || rawInstalled === 'true') state.installed = true
  return state
}

/**
 * 生成需要写回地址栏的查询串。
 * 默认排序不写入，保持 `/marketplace` 干净；其余参数按稳定顺序输出。
 */
export function buildMarketplaceQuery(state: MarketplaceFilterState): string {
  const params = new URLSearchParams()
  if (state.kind) params.set('kind', state.kind)
  if (state.q) params.set('q', state.q)
  if (state.tag) params.set('tag', state.tag)
  if (state.starred) params.set('starred', '1')
  if (state.installed) params.set('installed', '1')
  if (state.sort !== DEFAULT_MARKETPLACE_SORT) params.set('sort', state.sort)
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

/* ------------------------------------------------------------------ *
 * 插件榜单并列名次（Wave C 第 8 项）。
 *
 * 现状：安装榜常年是 1 次并列、口碑榜常年 0 评价——排序键全部相等时服务端
 * 只剩 created_at 倒序兜底，与「最新发布」同序。直接写 1..5 会把这份任意
 * 顺序冒充成严格名次；口径只能是注明，不编任何假数据让榜单看起来分化。
 *
 * 做法：名次按「1224 制」——排序键相同的行共享同一名次，下一名次跳过
 * 并列位数；有并列时在榜标题下注明（全部并列 / 第 R 名 M 个并列）。
 * 排序键与服务端 listPlugins 的 ORDER BY 同口径（字符串只做相等比较，
 * 不做大小比较，因此拼接顺序即键本身，不存在 "10" < "2" 的字典序问题）。
 * ------------------------------------------------------------------ */

export type LeaderboardKind = 'popular' | 'rating' | 'fresh'

export interface LeaderboardRow {
  installCount: number
  starCount: number
  ratingAvg?: number
  reviewCount?: number
  publishedAt?: number | null
  createdAt: number
}

/** 与服务端排序同口径的并列判定键：键相同 = 名次相同。 */
export function leaderboardSortKey(kind: LeaderboardKind, row: LeaderboardRow): string {
  if (kind === 'popular') return `${row.installCount}|${row.starCount}`
  if (kind === 'rating') {
    // 与服务端贝叶斯平滑同式（先验 3 条 3.5 星）：无评价时评分为 0，
    // 再按安装数、发布时间兜底，因此键里必须带安装数。
    const reviewCount = row.reviewCount ?? 0
    const bayes =
      reviewCount > 0
        ? ((row.ratingAvg ?? 0) * reviewCount + 10.5) / (reviewCount + 3)
        : 0
    return `${bayes.toFixed(6)}|${row.installCount}`
  }
  return `${row.publishedAt ?? row.createdAt}|${row.createdAt}`
}

/**
 * 1224 制并列名次：rows 须已按榜单顺序排好；与上一行排序键相同则共享名次。
 * 例：安装数 [2, 1, 1, 1, 1] → [1, 2, 2, 2, 2]。
 */
export function leaderboardRanks<T extends LeaderboardRow>(
  kind: LeaderboardKind,
  rows: readonly T[],
): number[] {
  const ranks: number[] = []
  let rank = 1
  for (let i = 0; i < rows.length; i++) {
    if (i > 0 && leaderboardSortKey(kind, rows[i]!) !== leaderboardSortKey(kind, rows[i - 1]!)) {
      rank = i + 1
    }
    ranks.push(rank)
  }
  return ranks
}

/**
 * 并列注明文案；无并列时返回 null（榜单不挂注）。
 * 全部并列 → `全部并列（N 个），与最新发布一致`（兜底只剩 created_at 倒序）；
 * 部分并列 → `第 2 名 4 个并列`，多组并列时以顿号连接。
 */
export function leaderboardTieNote<T extends LeaderboardRow>(
  kind: LeaderboardKind,
  rows: readonly T[],
): string | null {
  if (rows.length < 2) return null
  const ranks = leaderboardRanks(kind, rows)
  const groups = new Map<number, number>()
  for (const rank of ranks) groups.set(rank, (groups.get(rank) ?? 0) + 1)
  const tied = [...groups.entries()].filter(([, count]) => count > 1)
  if (tied.length === 0) return null
  if (tied.length === 1 && tied[0]![1] === rows.length) {
    return `全部并列（${rows.length} 个），与最新发布一致`
  }
  return tied.map(([rank, count]) => `第 ${rank} 名 ${count} 个并列`).join('、')
}

/**
 * 更新日志数据读取与校验（SPEC-更新日志-2026-12-14 §3.1 / §3.4 / §4）。
 *
 * 数据唯一来源是生成物 src/navsphere/content/changelog.json（由
 * scripts/gen-changelog.mjs 从 git 历史确定性生成，禁止手改）。
 *
 * 为什么加载要 fail loud：页面若在数据损坏时静默渲染空列表，读者会以为
 * 「网站从没更新过」——比构建失败更难发现。缺字段 / schemaVersion 不符 /
 * 不变量不成立一律抛错，构建期直接失败，运行期走站点 error.tsx。
 */
import changelogData from '@/navsphere/content/changelog.json'

export type ChangelogGroup = 'feat' | 'fix' | 'perf' | 'security' | 'other'

export interface ChangelogCommit {
  /** 7 位短 sha */
  s: string
  /** 清洗后的标题（已去规范前缀、空白折叠、≤120 码点） */
  t: string
  /** 五组之一 */
  g: ChangelogGroup
}

export interface ChangelogDay {
  date: string
  version: string
  summary: string | null
  count: number
  /** 分页切片时该日原始总条数（count 为本页实际渲染条数）；未分页时缺省 */
  totalCount?: number
  counts: Record<ChangelogGroup, number>
  commits: ChangelogCommit[]
}

export interface ChangelogMonth {
  month: string
  total: number
  feat: number
  fix: number
  perf: number
  security: number
  other: number
}

export interface ChangelogStats {
  totalCommits: number
  activeDays: number
  range: { start: string; end: string }
  featureCommits: number
  groups: Record<ChangelogGroup, number>
  types: Record<string, number>
  months: ChangelogMonth[]
  authorCount: number
  authors: { name: string; count: number }[]
}

export interface ChangelogFile {
  schemaVersion: 1
  generatedAt: string
  currentVersion: string
  stats: ChangelogStats
  releases: { version: string; startDate: string; endDate: string }[]
  days: ChangelogDay[]
}

/** 页面渲染顺序（SPEC §3.9 冻结：新增→修复→优化→安全→其他） */
export const GROUP_ORDER: readonly ChangelogGroup[] = ['feat', 'fix', 'perf', 'security', 'other']

/** 五组中文标签（与生成器 GROUP_LABELS 同口径） */
export const GROUP_LABELS: Record<ChangelogGroup, string> = {
  feat: '新增',
  fix: '修复',
  perf: '优化',
  security: '安全',
  other: '其他',
}

/** 默认视图展示的活跃日数（SPEC §3.9：最近 7 个活跃日，不按日历天） */
export const DEFAULT_DAY_LIMIT = 7

const SEMVER_RE = /^\d+\.\d+\.\d+$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MONTH_RE = /^\d{4}-\d{2}$/

/**
 * 模块级缓存：changelog.json 是构建期静态 import、运行期不可变，
 * 全量校验（6,910 条）只需首次做一次（2026-12-26 方案 A 瘦身）。
 * fail loud 语义保留在首次调用：数据损坏仍在首请求/构建期抛错。
 */
let cachedChangelog: ChangelogFile | null = null

/**
 * 校验并返回更新日志数据；任一不变量不成立即抛错（fail loud，§4 降级态）。
 * @returns 已校验的 ChangelogFile（模块级 memoize，同一引用）
 */
export function loadChangelog(): ChangelogFile {
  if (cachedChangelog) return cachedChangelog
  const file = changelogData as unknown as ChangelogFile
  if (!file || typeof file !== 'object') throw new Error('changelog.json 不是对象')
  if (file.schemaVersion !== 1) {
    throw new Error('changelog.json 的 schemaVersion 必须为 1，实际：' + String(file.schemaVersion))
  }
  if (!SEMVER_RE.test(String(file.currentVersion))) {
    throw new Error('changelog.json 的 currentVersion 非 SemVer：' + String(file.currentVersion))
  }
  if (!file.stats || !Array.isArray(file.stats.months) || !file.stats.groups) {
    throw new Error('changelog.json 缺少 stats / stats.months / stats.groups')
  }
  if (!Array.isArray(file.days)) throw new Error('changelog.json 缺少 days 数组')
  let prev = ''
  let sum = 0
  for (const day of file.days) {
    if (!DATE_RE.test(String(day.date))) throw new Error('days 中的日期非法：' + String(day.date))
    if (prev && day.date >= prev) throw new Error('days 必须严格倒序且不重复：' + day.date)
    prev = day.date
    if (!SEMVER_RE.test(String(day.version))) throw new Error(day.date + ' 的 version 非 SemVer')
    if (!Array.isArray(day.commits) || day.count !== day.commits.length) {
      throw new Error(day.date + ' 的 count 与 commits.length 不一致')
    }
    for (const commit of day.commits) {
      if (!GROUP_ORDER.includes(commit.g)) throw new Error(day.date + ' 出现未知分组：' + String(commit.g))
    }
    sum += day.count
  }
  if (sum !== file.stats.totalCommits) {
    throw new Error('stats.totalCommits 与 days 之和不一致：' + String(file.stats.totalCommits) + ' vs ' + String(sum))
  }
  cachedChangelog = file
  return file
}
/**
 * 取当前视图要渲染的日期切片（SPEC §3.9 体积控制，冻结）：
 *   - 无 month：最近 DEFAULT_DAY_LIMIT 个「活跃日」（不按日历天补零）；
 *   - 有 month 且该月有数据：该月全部日期；
 *   - 有 month 但月份无数据/格式非法：回退默认视图。
 * 全量 days 永不一次性进 HTML。
 * @param file 已校验的更新日志
 * @param month 原始 ?month= 值（可为 undefined）
 * @returns 视图切片、生效月份与「是否发生了回退」
 */
export function selectChangelogView(
  file: ChangelogFile,
  month: string | undefined,
): { days: ChangelogDay[]; month: string | null; fallback: boolean } {
  const requested = typeof month === 'string' ? month.trim() : ''
  if (requested) {
    // 格式非法一律当「无数据」处理：回退默认视图并给提示，不报 404（§4 非法 month 态）
    const valid = MONTH_RE.test(requested)
    const days = valid ? file.days.filter((day) => day.date.slice(0, 7) === requested) : []
    if (days.length > 0) return { days, month: requested, fallback: false }
    return { days: file.days.slice(0, DEFAULT_DAY_LIMIT), month: null, fallback: true }
  }
  return { days: file.days.slice(0, DEFAULT_DAY_LIMIT), month: null, fallback: false }
}

/**
 * 月份链接列表：按 stats.months 反向（新→旧），供「更早的更新」入口使用。
 * @param file 已校验的更新日志
 * @returns 月份字符串数组（YYYY-MM）
 */
export function changelogMonths(file: ChangelogFile): string[] {
  return file.stats.months
    .map((m) => m.month)
    .slice()
    .sort()
    .reverse()
}

/**
 * 某天按五组切成可渲染的分组块，顺序固定为 GROUP_ORDER，空组不产出（不渲染空标题）。
 * @param day 某一天的记录
 * @returns 非空分组（含标签与提交）
 */
export function groupDayCommits(
  day: ChangelogDay,
): { group: ChangelogGroup; label: string; commits: ChangelogCommit[] }[] {
  return GROUP_ORDER.map((group) => ({
    group,
    label: GROUP_LABELS[group],
    commits: day.commits.filter((commit) => commit.g === group),
  })).filter((entry) => entry.commits.length > 0)
}
/**
 * 提交标题语言判定（中英文切换按钮，2026-12-15）。
 *
 * 为什么按「是否含汉字」而不是比对字面量：本仓提交标题是中英混排
 * （「perf(web)+fix(hub): 视频…」这类中文为主但带英文前缀的标题必须算中文），
 * 纯英文标题（含 Merge pull request 这类）才算英文。规则：
 *   - 含任一 CJK 汉字 → 'zh'（中文为主）
 *   - 否则 → 'en'（英文为主）
 * 空串按英文处理（不隐藏任何人的提交，默认视图全部显示）。
 */
export type ChangelogLang = 'zh' | 'en' | 'all'

/** 单个提交标题的语言归属 */
export function classifyCommitLang(title: string): 'zh' | 'en' {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(title) ? 'zh' : 'en'
}

/**
 * 按语言过滤一天的提交，并保持分组顺序与结构（空组后续由 groupDayCommits 丢弃）。
 * lang === 'all' 时原样返回（默认，不隐藏任何内容）。
 * @param day 某一天的记录
 * @param lang 语言筛选：'all' 全部 | 'zh' 只看中文 | 'en' 只看英文
 * @returns 同结构的新 day（commits 已过滤，count 同步改写）
 */
export function filterDayByLang(day: ChangelogDay, lang: ChangelogLang): ChangelogDay {
  if (lang === 'all') return day
  const commits = day.commits.filter((c) => classifyCommitLang(c.t) === lang)
  const counts = { ...day.counts }
  for (const g of GROUP_ORDER) counts[g] = commits.filter((c) => c.g === g).length
  return { ...day, commits, count: commits.length, counts }
}

/** 把原始 ?lang= 值归一化为合法筛选值（非法值一律回退 all） */
export function normalizeChangelogLang(raw: string | undefined): ChangelogLang {
  const v = (raw ?? '').trim().toLowerCase()
  if (v === 'zh' || v === 'en') return v
  return 'all'
}

export interface ChangelogReleaseSummary {
  version: string
  startDate: string
  endDate: string
  totalCommits: number
  activeDays: number
  counts: Record<ChangelogGroup, number>
  summary: string | null
}

/** summarizeReleases 按 file 身份 memoize（数据不可变，每请求不重算 13×72 天过滤） */
const releaseSummaryCache = new WeakMap<ChangelogFile, ChangelogReleaseSummary[]>()

/**
 * 汇总各 SemVer 版本的研发体量与里程碑摘要（新→旧倒序）。
 * 摘要取该版本区间内最新一条人工 summary（无则 null），完全从 changelog.json 计算，不硬编码。
 */
export function summarizeReleases(file: ChangelogFile): ChangelogReleaseSummary[] {
  const cached = releaseSummaryCache.get(file)
  if (cached) return cached
  const releases = Array.isArray(file.releases) ? file.releases : []
  if (releases.length === 0) return []
  const summaries = releases
    .slice()
    .reverse()
    .map((rel) => {
      const matchedDays = file.days.filter((d) => rel.startDate <= d.date && d.date <= rel.endDate)
      const counts: Record<ChangelogGroup, number> = { feat: 0, fix: 0, perf: 0, security: 0, other: 0 }
      let totalCommits = 0
      let summary: string | null = null
      for (const day of matchedDays) {
        totalCommits += day.count
        for (const g of GROUP_ORDER) counts[g] += day.counts[g] ?? 0
        if (!summary && day.summary) summary = day.summary
      }
      return {
        version: rel.version,
        startDate: rel.startDate,
        endDate: rel.endDate,
        totalCommits,
        activeDays: matchedDays.length,
        counts,
        summary,
      }
    })
  releaseSummaryCache.set(file, summaries)
  return summaries
}

export type ChangelogGroupFilter = ChangelogGroup | 'all'

/** 归一化 ?group= 参数（合法值 feat/fix/perf/security/other，其余回退 all） */
export function normalizeChangelogGroup(raw: string | undefined): ChangelogGroupFilter {
  const v = (raw ?? '').trim().toLowerCase()
  return GROUP_ORDER.includes(v as ChangelogGroup) ? (v as ChangelogGroup) : 'all'
}

/** 归一化 ?version= 参数：只放行真实存在于 releases 或 days 中的 SemVer */
export function normalizeChangelogVersion(file: ChangelogFile, raw: string | undefined): string | null {
  const v = (raw ?? '').trim().replace(/^v/i, '')
  if (!SEMVER_RE.test(v)) return null
  const inReleases = Array.isArray(file.releases) && file.releases.some((r) => r.version === v)
  const inDays = file.days.some((d) => d.version === v)
  return inReleases || inDays ? v : null
}

/** 归一化 ?q= 检索词（折叠空白、限制 ≤64 字符） */
export function normalizeChangelogQuery(raw: string | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 64)
}

/** 按类型与关键词过滤单天提交（同步重算 counts 与 count） */
export function filterDayByGroupAndQuery(
  day: ChangelogDay,
  group: ChangelogGroupFilter,
  query: string,
): ChangelogDay {
  if (group === 'all' && !query) return day
  const qLower = query.toLowerCase()
  const daySummaryHit = qLower ? (day.summary ?? '').toLowerCase().includes(qLower) : false
  const commits = day.commits.filter((c) => {
    if (group !== 'all' && c.g !== group) return false
    if (!qLower) return true
    return daySummaryHit || c.t.toLowerCase().includes(qLower) || c.s.toLowerCase().includes(qLower)
  })
  const counts: Record<ChangelogGroup, number> = { feat: 0, fix: 0, perf: 0, security: 0, other: 0 }
  for (const c of commits) counts[c.g] += 1
  return { ...day, commits, count: commits.length, counts }
}

const MAX_FILTERED_DAYS = 30

/**
 * 组合筛选（月份 / 版本里程碑 / 变更类型 / 关键词）：
 * 默认限制最多展示 30 个匹配日（指定月份或版本时全量展示该范围），防止 HTML 体积膨胀。
 */
export function filterChangelogScope(
  file: ChangelogFile,
  opts: { month: string | null; version: string | null; group: ChangelogGroupFilter; q: string },
): { days: ChangelogDay[]; totalMatchedDays: number; truncated: boolean } {
  let pool = opts.month ? file.days.filter((d) => d.date.slice(0, 7) === opts.month) : file.days
  if (opts.version) {
    pool = pool.filter((d) => d.version === opts.version)
  }
  const filtered =
    opts.group === 'all' && !opts.q
      ? pool
      : pool.map((d) => filterDayByGroupAndQuery(d, opts.group, opts.q)).filter((d) => d.count > 0)
  const unbounded = !opts.month && !opts.version && filtered.length > MAX_FILTERED_DAYS
  return {
    days: unbounded ? filtered.slice(0, MAX_FILTERED_DAYS) : filtered,
    totalMatchedDays: filtered.length,
    truncated: unbounded,
  }
}

/**
 * 每页渲染的提交行上限（2026-12-24 瘦身 250；2026-12-26 方案 A 再降到 60）。
 * 为什么按「行」而不是按「天」：默认视图取最近 7 个活跃日，但清仓期单日
 * 可达 563 条、7 日合计 1,833 条，全量行渲染 + RSC flight 重复把
 * /changelog 撑到 2.30MB。250 行时生产实测仍 614KB，其中 RSC flight
 * 占约 74%——行数是体积的线性乘数（HTML 与 flight 各一份），故降到 60 行，
 * 月归档 / 筛选 / 搜索同样受益，全部记录仍可经分页到达。
 */
export const CHANGELOG_PAGE_SIZE = 60

/** 更新日记默认 SSR 的天数（最近 1 天；更早走 ?diary=YYYY-MM，不渲染才减字节） */
export const DIARY_DEFAULT_DAY_LIMIT = 1

/**
 * 更新日记切片（2026-12-26 方案 A）：日记手写源只增不减，全量渲染是下一个
 * 2.3MB。默认只 SSR 最近 DIARY_DEFAULT_DAY_LIMIT 天；?diary=YYYY-MM 合法且
 * 该月有日记时渲染该月全部天；非法/无数据回退默认（不 404，与 month 同口径）。
 * earlierMonths 为未渲染日记所在月（新→旧），供「更早日记」链接全量可达。
 * 注意：用 <details> 折叠不减字节（内容仍在 HTML+flight），必须不渲染。
 */
export function selectDiaryDays<T extends { date: string }>(
  days: readonly T[],
  rawDiary: string | undefined,
): { days: T[]; diaryMonth: string | null; earlierMonths: string[]; totalDays: number } {
  const requested = typeof rawDiary === 'string' ? rawDiary.trim() : ''
  const picked =
    requested && MONTH_RE.test(requested) ? days.filter((d) => d.date.slice(0, 7) === requested) : []
  const shown = picked.length > 0 ? picked : days.slice(0, DIARY_DEFAULT_DAY_LIMIT)
  const shownSet = new Set(shown)
  const earlierMonths: string[] = []
  for (const day of days) {
    if (shownSet.has(day)) continue
    const month = day.date.slice(0, 7)
    if (!earlierMonths.includes(month)) earlierMonths.push(month)
  }
  return {
    days: shown,
    diaryMonth: picked.length > 0 ? requested : null,
    earlierMonths,
    totalDays: days.length,
  }
}

/** 归一化 ?page= 参数（非法 / 小于 1 一律回退第 1 页） */
export function normalizeChangelogPage(raw: string | undefined): number {
  const n = Number.parseInt((raw ?? '').trim(), 10)
  return Number.isFinite(n) && n >= 1 ? n : 1
}

export interface ChangelogPage {
  days: ChangelogDay[]
  page: number
  totalPages: number
  totalCommits: number
  /** 本页第一条在全量中的序号（1 起）；无数据时为 0 */
  shownFrom: number
  /** 本页最后一条在全量中的序号；无数据时为 0 */
  shownTo: number
}

/**
 * 把已筛选的 days 按提交行分页：保持日期倒序与日内顺序，
 * 跨页的同一天在两页各出现一次（count 为本页条数、totalCount 为当日总数，
 * summary 只在该日首片出现，避免重复）。
 * 页码越界钳制到最后一页，不报 404。
 */
export function paginateChangelogDays(
  days: ChangelogDay[],
  page: number,
  pageSize: number = CHANGELOG_PAGE_SIZE,
): ChangelogPage {
  const totalCommits = days.reduce((n, d) => n + d.commits.length, 0)
  const totalPages = Math.max(1, Math.ceil(totalCommits / pageSize))
  const current = Math.min(Math.max(1, page), totalPages)
  const start = (current - 1) * pageSize
  const end = start + pageSize
  const out: ChangelogDay[] = []
  let offset = 0
  for (const day of days) {
    const dayStart = offset
    offset += day.commits.length
    if (offset <= start || dayStart >= end) continue
    const from = Math.max(0, start - dayStart)
    const commits = day.commits.slice(from, from + (end - Math.max(start, dayStart)))
    const counts: Record<ChangelogGroup, number> = { feat: 0, fix: 0, perf: 0, security: 0, other: 0 }
    for (const c of commits) counts[c.g] += 1
    out.push({
      ...day,
      summary: from === 0 ? day.summary : null,
      commits,
      count: commits.length,
      totalCount: day.commits.length,
      counts,
    })
  }
  return {
    days: out,
    page: current,
    totalPages,
    totalCommits,
    shownFrom: totalCommits === 0 ? 0 : start + 1,
    shownTo: Math.min(end, totalCommits),
  }
}

/** 构造带版本/类型/关键词筛选参数的 /changelog 链接 */
export function changelogFilterHref(opts: {
  month?: string | null
  lang?: ChangelogLang
  version?: string | null
  group?: ChangelogGroupFilter
  q?: string
  page?: number
  diary?: string | null
}): string {
  const params: string[] = []
  if (opts.month) params.push('month=' + encodeURIComponent(opts.month))
  if (opts.lang && opts.lang !== 'all') params.push('lang=' + opts.lang)
  if (opts.version) params.push('version=' + encodeURIComponent(opts.version))
  if (opts.group && opts.group !== 'all') params.push('group=' + opts.group)
  if (opts.q) params.push('q=' + encodeURIComponent(opts.q))
  if (opts.page && opts.page > 1) params.push('page=' + opts.page)
  if (opts.diary) params.push('diary=' + encodeURIComponent(opts.diary))
  return params.length > 0 ? '/changelog?' + params.join('&') : '/changelog'
}

/** 更新日记导航链接（更早月份 + 返回最近），页面只负责渲染 */
export interface DiaryNavLink {
  key: string
  label: string
  href: string
}

/**
 * 由 selectDiaryDays 切片构造日记导航：每个未渲染月份一条 ?diary= 链接，
 * 已选月份时追加一条不带 diary 的「返回最近日记」；两者都保留当前
 * 筛选/分页上下文并锚到日记标题。无更早月份且未选月份时返回空数组
 * （页面据此不渲染导航）。
 */
export function buildDiaryNavLinks(
  diary: { diaryMonth: string | null; earlierMonths: readonly string[] },
  base: Omit<Parameters<typeof changelogFilterHref>[0], 'diary'>,
): DiaryNavLink[] {
  const links: DiaryNavLink[] = diary.earlierMonths.map((m) => ({
    key: m,
    label: `${m} 日记`,
    href: `${changelogFilterHref({ ...base, diary: m })}#changelog-diary-heading`,
  }))
  if (diary.diaryMonth) {
    links.push({
      key: 'recent',
      label: '返回最近日记',
      href: `${changelogFilterHref(base)}#changelog-diary-heading`,
    })
  }
  return links
}

/**
 * 拼出保留 month 的切换链接（语言按钮与月份按钮共用同一份查询参数拼装）。
 * @param month 当前生效月份（无则 null）
 * @param lang 目标语言
 * @returns /changelog?... 路径
 */
export function changelogHref(month: string | null, lang: ChangelogLang): string {
  const params: string[] = []
  if (month) params.push('month=' + encodeURIComponent(month))
  if (lang !== 'all') params.push('lang=' + lang)
  return params.length > 0 ? '/changelog?' + params.join('&') : '/changelog'
}

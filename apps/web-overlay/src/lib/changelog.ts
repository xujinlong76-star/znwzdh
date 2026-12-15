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
 * 校验并返回更新日志数据；任一不变量不成立即抛错（fail loud，§4 降级态）。
 * @returns 已校验的 ChangelogFile
 */
export function loadChangelog(): ChangelogFile {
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

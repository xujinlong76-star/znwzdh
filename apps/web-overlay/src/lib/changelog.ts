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
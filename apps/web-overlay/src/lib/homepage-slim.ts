/**
 * 首页收缩方案 C（William 2026-12-12 点选改定版）纯函数层。
 *
 * 三件事收敛在此，组件只负责渲染、单测可独立钉住：
 * 1. 快讯 48h 新鲜度熔断——超 48h 未更新自动隐藏，首屏绝不挂「过期」提示；
 * 2. 内部 SQL 术语清除——deleted_at IS NULL 等实现细节不进用户文案；
 * 3. 侧栏高频大类分区——5-6 个高频大类常驻，其余归入「探索/实验室」。
 */

/** 快讯新鲜度窗口：48 小时。 */
export const BRIEF_FRESHNESS_MS = 48 * 3600 * 1000

/**
 * 简报日期键（Asia/Shanghai 的 YYYY-MM-DD）是否仍在 48h 新鲜窗口内。
 * 以该日 00:00（+08:00）为生成时点下界：当日与昨日简报新鲜，
 * 4 天前的简报（2026-12-12 实查快讯停更）熔断隐藏。非法日期一律不新鲜。
 */
export function isBriefFresh(dateKey: string, now: number = Date.now()): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  if (!m) return false
  const generatedAt = Date.parse(`${dateKey}T00:00:00+08:00`)
  if (!Number.isFinite(generatedAt)) return false
  // 非法日历日（如 2026-02-31）Date.parse 会滚动到次月，往返校验拒绝；
  // 未来日期的简报不算新鲜（时钟/数据错误时不冒充今日）。
  const back = new Date(generatedAt + 8 * 3600 * 1000)
  if (back.getUTCFullYear() !== Number(m[1]) || back.getUTCMonth() + 1 !== Number(m[2]) || back.getUTCDate() !== Number(m[3])) return false
  const age = now - generatedAt
  return age >= 0 && age <= BRIEF_FRESHNESS_MS
}

/**
 * 清除用户可见文案里的内部实现术语（SQL 谓词、字段名、状态枚举）。
 * 数据层内容（如快讯条目）可能混入「（deleted_at IS NULL）」这类口径说明，
 * 渲染前统一过一遍：删谓词本身与包裹它的空括号，保留用户价值信息。
 */
export function sanitizeUserCopy(text: string): string {
  return text
    .replace(/[（(]\s*deleted_at\s+IS\s+NULL\s*[）)]/gi, '')
    .replace(/\bdeleted_at\s+IS\s+NULL\b/gi, '')
    .replace(/\bdeleted_at\b/gi, '')
    .replace(/\bstatus\s*=\s*'[^']*'/gi, '')
    .replace(/\benabled\s*=\s*\d+\b/gi, '')
    .replace(/\s+AND\s+(?=[，。、；）)])/gi, '')
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([，。、；])/g, '$1')
    .trim()
}

/**
 * 侧栏常驻高频大类（2026-12-20 William 拍板）：
 * AI 工具 / 设计与创意 / 效率办公 / 学习成长 / 后端与云 / 消费生活（6 个常驻大类），
 * 其余全部归入「探索/实验室」二级聚合，侧栏全量分类仍一键可达。
 */
export const PRIMARY_SIDEBAR_TITLES = [
  'AI 工具',
  '设计与创意',
  '效率办公',
  '学习成长',
  '后端与云',
  '消费生活',
] as const

/** 旧版中枢库类目名 -> 现行权威 6 大类别名（兼容本地/线上并存命名，防侧栏误缩到 3 类）。 */
const PRIMARY_SIDEBAR_TITLE_ALIASES: Readonly<Record<string, (typeof PRIMARY_SIDEBAR_TITLES)[number]>> = {
  '学习与科研': '学习成长',
  '后端云与运维': '后端与云',
  '生活与服务': '消费生活',
}

/** 把侧栏分类分成常驻高频与探索/实验室两组，保持原相对顺序；同一槽位最多命中一次（<=6）。 */
export function partitionSidebarCategories<T extends { title: string }>(
  categories: readonly T[],
): { primary: T[]; explore: T[] } {
  const primarySet = new Set<string>(PRIMARY_SIDEBAR_TITLES)
  const matchedSlots = new Set<string>()
  const primary: T[] = []
  const explore: T[] = []
  for (const category of categories) {
    const slot = primarySet.has(category.title)
      ? category.title
      : PRIMARY_SIDEBAR_TITLE_ALIASES[category.title]
    if (slot && !matchedSlots.has(slot)) {
      matchedSlots.add(slot)
      primary.push(category)
    } else {
      explore.push(category)
    }
  }
  // 高频大类一个都匹配不上（数据改名）时不收缩，避免侧栏只剩聚合入口。
  if (primary.length === 0) return { primary: [...categories], explore: [] }
  return { primary, explore }
}

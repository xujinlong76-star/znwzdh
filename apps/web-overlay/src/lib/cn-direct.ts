/**
 * 「国内直连 / 国内可用」承接页纯逻辑（SEO B 线，2026-12-17）。
 *
 * 数据源：cn-direct-snapshot.ts（core CURATED_TOOL_FACTS 的生成快照，
 * 漂移守卫在 test/cn-direct.test.ts）。本文件只做筛选与文案合成，
 * 不补值、不推断：
 *
 * - direct 入选四条件缺一不可：status=verified、value='direct'、
 *   https sourceUrl + verifiedAt、note 写明证据层级与核验范围。
 *   最后一项与 #845 的 core 守卫同口径，但本页不依赖 #845 合并：
 *   快照里无 note 的 verified direct 在这里同样被挡下，裸「直连」
 *   标签不进页面（首页可达 ≠ 可注册/可支付，证据范围不明即误标）。
 * - 过期（verifiedAt 超 TTL，与 core TOOL_FACT_TTL_DAYS 同源）即降级：
 *   cnAvailability 过期不进清单、不进结构化数据，只计入「待复核」数；
 *   价格/额度/商用/中文等呈现字段过期同样不展示（promo 起步价 TTL
 *   7 天，与 core isToolFactStale 同口径），过期活动价不冒充现价。
 * - pending 是「官网未声明」，不是「国内不能用」：只在待核验区
 *   明示口径，绝不与 direct 混排冒充结论。
 * - 收录门槛：新鲜 direct 少于 MIN_INDEXABLE_DIRECT 时页面 noindex
 *   且不进 sitemap——证据撑不起的页不硬上，防薄页。
 */
import {
  CN_AVAILABILITY_TTL_DAYS,
  CN_DIRECT_SNAPSHOT,
  CN_FACT_TTL_DAYS,
  CN_PROMO_PRICE_TTL_DAYS,
  type CnDirectSnapshotEntry,
  type CnFactEnvelope,
} from './cn-direct-snapshot'

export const CN_DIRECT_PATH = '/cn-direct'

/** 新鲜 direct 低于此数不收录（价值门：清单太薄即降级为待复核说明页）。 */
export const MIN_INDEXABLE_DIRECT = 5

export interface CnDirectSelection {
  /** 新鲜且证据齐全的 direct 条目（页面清单与结构化数据唯一来源） */
  direct: CnDirectSnapshotEntry[]
  /** verified direct 但已过 TTL，待复核，不展示为结论 */
  staleDirect: CnDirectSnapshotEntry[]
  /** cnAvailability=pending：官网未声明可用地区，不推断 */
  pending: CnDirectSnapshotEntry[]
  /** 快照总条数（核验样本口径，文案须带样本范围） */
  total: number
  /** direct 条目中最早/最晚核验日期；无 direct 时 null */
  oldestVerifiedAt: string | null
  newestVerifiedAt: string | null
  /** 是否达到收录门槛 */
  indexable: boolean
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 严格校验日历日期；仅匹配 YYYY-MM-DD 不足以拒绝 2026-02-31 这类归一化日期。 */
export function isValidDateOnly(value: string | null | undefined): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** verified 信封是否过期：verifiedAt 非法或超 TTL 都按过期处理（宁缺毋滥）。 */
export function isCnFactStale(
  fact: CnFactEnvelope<unknown>,
  now: Date,
  ttlDays: number = CN_AVAILABILITY_TTL_DAYS,
): boolean {
  if (fact.status !== 'verified') return false
  if (!isValidDateOnly(fact.verifiedAt)) return true
  const ageMs = now.getTime() - new Date(`${fact.verifiedAt}T00:00:00.000Z`).getTime()
  if (ageMs < 0) return true // 核验日期在未来：数据异常，不当新鲜结论
  // TTL 到期边界按失效处理；恰好满 ttlDays 天也不继续展示为新鲜结论。
  return ageMs >= ttlDays * 24 * 60 * 60 * 1000
}

/**
 * direct 证据是否齐全：verified + direct + https 来源 + 核验日期 +
 * 证据范围 note。与 #845 core 守卫同口径的页面侧复核，不依赖其合并。
 */
export function hasDirectEvidence(entry: CnDirectSnapshotEntry): boolean {
  const fact = entry.cnAvailability
  return (
    fact.status === 'verified' &&
    fact.value === 'direct' &&
    typeof fact.sourceUrl === 'string' &&
    fact.sourceUrl.startsWith('https://') &&
    isValidDateOnly(fact.verifiedAt) &&
    typeof fact.note === 'string' &&
    fact.note.trim().length > 0
  )
}

/**
 * 从快照选出承接页三组条目。纯函数，now 可注入便于测试过期降级。
 * @param entries 快照条目（默认生成快照）
 * @param now 当前时间（默认系统时钟）
 * @returns direct / staleDirect / pending 分组与收录判定
 */
export function selectCnDirect(
  entries: readonly CnDirectSnapshotEntry[] = CN_DIRECT_SNAPSHOT,
  now: Date = new Date(),
): CnDirectSelection {
  const direct: CnDirectSnapshotEntry[] = []
  const staleDirect: CnDirectSnapshotEntry[] = []
  const pending: CnDirectSnapshotEntry[] = []
  for (const entry of entries) {
    if (hasDirectEvidence(entry)) {
      if (isCnFactStale(entry.cnAvailability, now)) staleDirect.push(entry)
      else direct.push(entry)
    } else if (entry.cnAvailability.status === 'pending') {
      pending.push(entry)
    }
    // 其余形态（verified 但证据不全 / unavailable）不进任何展示组：
    // 证据不全的 direct 宁可不报，也不裸标「直连」。
  }
  const dates = direct
    .map((e) => e.cnAvailability.verifiedAt)
    .filter((d): d is string => typeof d === 'string')
    .sort()
  return {
    direct,
    staleDirect,
    pending,
    total: entries.length,
    oldestVerifiedAt: dates[0] ?? null,
    newestVerifiedAt: dates[dates.length - 1] ?? null,
    indexable: direct.length >= MIN_INDEXABLE_DIRECT,
  }
}

/** 商用口径中文标签（与 core CommercialUse 枚举同口径，未知值原样返回）。 */
export const COMMERCIAL_USE_LABELS: Record<string, string> = {
  allowed: '可商用（据官网条款）',
  paid_only: '付费档可商用',
  not_allowed: '不可商用',
  separate_license: '商用须看素材/单独授权',
  undeclared: '官网未声明商用口径',
}

/** 起步价展示：金额+币种+周期+口径 basis，口径缺失或已过 TTL 不拼价。 */
export function startingPriceLabel(
  entry: CnDirectSnapshotEntry,
  now: Date = new Date(),
): string | null {
  const fact = entry.startingPrice
  if (!fact || fact.status !== 'verified' || !fact.value) return null
  const ttlDays = fact.value.promo ? CN_PROMO_PRICE_TTL_DAYS : CN_FACT_TTL_DAYS.startingPrice
  if (isCnFactStale(fact, now, ttlDays)) return null
  const { amountMinor, currency, period, basis, promo } = fact.value
  if (!basis?.trim()) return null
  const amount = (amountMinor / 100).toFixed(2).replace(/\.00$/, '')
  const periodLabel = period === 'month' ? '/月' : period === 'year' ? '/年' : ' 一次性'
  return `${currency} ${amount}${periodLabel}${promo ? '（活动价）' : ''}，${basis}`
}

/** 已核验文本字段取值：verified、有值且未过 TTL 才返回，否则 null（页面明示未核验）。 */
export function verifiedText(
  fact: CnFactEnvelope<string> | undefined,
  ttlDays: number = CN_FACT_TTL_DAYS.pricingModel,
  now: Date = new Date(),
): { value: string; verifiedAt: string | null; sourceUrl: string | null; note: string | null } | null {
  if (!fact || fact.status !== 'verified' || !fact.value?.trim()) return null
  if (isCnFactStale(fact, now, ttlDays)) return null
  return {
    value: fact.value,
    verifiedAt: fact.verifiedAt,
    sourceUrl: fact.sourceUrl,
    note: fact.note,
  }
}

/**
 * 页面 title：带真实条数与样本范围，不写「大全/最全」式无据断言。
 * 未达收录门槛时标题明示待复核，与 noindex 口径一致。
 */
export function cnDirectTitle(selection: CnDirectSelection): string {
  if (!selection.indexable) return '国内可用 AI 工具核验清单（待复核）'
  const names = selection.direct.slice(0, 3).map((e) => e.name).join('、')
  return `国内直连 AI 工具：${names}等 ${selection.direct.length} 款已核验清单`
}

/**
 * 页面 description：直答 + 证据口径 + 样本范围，数字全部来自 selection。
 */
export function cnDirectDescription(selection: CnDirectSelection): string {
  if (!selection.indexable) {
    return `国内可用性核验清单正在复核：已核验样本 ${selection.total} 款工具中，新鲜的国内直连证据暂不足 ${MIN_INDEXABLE_DIRECT} 条，本页暂不作收录结论。`
  }
  const names = selection.direct.map((e) => e.name).join('、')
  const date =
    selection.oldestVerifiedAt === selection.newestVerifiedAt
      ? selection.newestVerifiedAt
      : `${selection.oldestVerifiedAt} 至 ${selection.newestVerifiedAt}`
  return `在已核验的 ${selection.total} 款 AI 创作工具中，${selection.direct.length} 款有官网一手证据证明国内可用：${names}。每条标注核验日期（${date}）与证据范围；官网未声明的 ${selection.pending.length} 款不推断直连。`
}

/**
 * 首段直答（SSR 第一屏）：先给结论与名单，再给口径边界。
 * 搜索引擎与 AI 摘要抓首段时，结论和限定条件必须同段出现。
 */
export function cnDirectDirectAnswer(selection: CnDirectSelection): string {
  if (!selection.indexable) {
    return `这份清单正在复核。已核验样本共 ${selection.total} 款工具，其中证据新鲜（${CN_AVAILABILITY_TTL_DAYS} 天内核验）的国内直连条目目前只有 ${selection.direct.length} 条，低于本站 ${MIN_INDEXABLE_DIRECT} 条的收录门槛，因此本页暂不给出「国内直连」结论，复核完成后再恢复。`
  }
  const names = selection.direct.map((e) => e.name).join('、')
  return `在本站已逐条核验官网证据的 ${selection.total} 款 AI 创作工具里，有 ${selection.direct.length} 款确认国内可用：${names}。确认标准不是「网页能打开」，而是官网一手证据——中国区应用商店上架、国内站人民币销售、协议主体与适用范围、官网点名国内地域定价等，每条都标注核验日期与证据范围。另外 ${selection.pending.length} 款工具官网未声明可用地区，本页不推断它们能或不能直连。`
}

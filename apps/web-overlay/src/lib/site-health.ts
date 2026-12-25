/**
 * 站点健康徽标的展示口径（03-livelink-mapping §3）。
 *
 * 历史问题：只要 health 对象存在就渲染「SLA 正常 / 响应缓慢」，但大量站点
 * 从未被巡检（lastCheckedAt/latencyMs 为空），会被误标成「响应缓慢」；
 * 「SLA」还是内部术语，对访客没有意义。
 *
 * 口径：只有完成过巡检（lastCheckedAt 有值）才展示；文案按可验证的事实
 * 给出——HTTP 状态码优先；没有状态码时只说「近期检测异常」（是本站的检测
 * 失败，不等于目标站对用户不可达），不臆测原因。
 *
 * 分级映射 `siteHealthState()`（§3.1/§3.2）：判定顺序写死，按表自上而下，
 * 第一条命中即返回，不叠加——未巡检 → 已失效（硬条件）→ 疑似反爬 →
 * 疑似停放 / 疑似软 404 / 疑似内容过薄 → 检测异常 → 可访问。
 * 绝不引入分数/百分比字段：不折算 0–100 分，不算健康百分比。
 *
 * 可访问档的延迟分档（2026-11-25 UI 评审 P1-4）：延迟 >3000ms 不再标绿
 * 「可访问」（7035ms 的绿灯是矛盾信号），按三档给词——≤1s 可访问 /
 * 1–3s 响应较慢 / >3s 响应缓慢。**只改展示词与徽标配色，不动 state/tone**：
 * 慢站仍是 accessible、tone 仍为 ok，「只看失效」（isFailingHealthState）的
 * 过滤口径不变，慢 ≠ 失效。延迟数字不再进徽标正文（title 里本来就有完整
 * 「HTTP code · latency · 巡检日期」），避免与状态词抢注意力。
 */
/**
 * 内容审计状态（与 packages/core/src/health-sentinel.ts 的 HealthStatus 同口径）。
 * 前端 health-sentinel 镜像已随算法实验室删除（2026-12-11），本站只消费
 * 审计状态字符串做展示映射，故在此内联类型，不再镜像整个哨兵实现。
 */
export type HealthStatus = 'HEALTHY' | 'SUSPICIOUS_PARKED' | 'SOFT_404' | 'THIN_CONTENT'

interface SiteHealthLike {
  ok?: boolean
  httpStatus?: number | null
  latencyMs?: number | null
  lastCheckedAt?: number | null
  /** 服务端新鲜度分级（7 天 SLA）；旧响应/seed 可能缺失，缺失按 lastCheckedAt+now 自算 */
  freshness?: HealthFreshness
  checkedAgeMs?: number | null
}

export type HealthFreshness = 'fresh' | 'stale' | 'unchecked'

/**
 * 可用性巡检新鲜度 SLA：超过 7 天未巡检降级 stale。与 api
 * HEALTH_FRESHNESS_SLA_MS（apps/api/src/site-decision.ts）及 dead-link
 * CARRYOVER_FRESH_MS 三方同值，源读守卫见 site-health-state.test.ts；
 * web 不能 import @navhub/core，故在此内联常量。
 */
export const HEALTH_FRESHNESS_SLA_MS = 7 * 24 * 60 * 60 * 1000

/** 新鲜度分级（纯函数，与 api healthFreshnessOf 同边界）：未巡检=unchecked，
 * 恰 7 天=fresh、7 天+1ms=stale，未来时刻 age 钳 0=fresh。 */
export function healthFreshnessOf(
  lastCheckedAt: number | null | undefined,
  now: number = Date.now(),
): { freshness: HealthFreshness; checkedAgeMs: number | null } {
  if (lastCheckedAt == null) return { freshness: 'unchecked', checkedAgeMs: null }
  const checkedAgeMs = Math.max(0, now - lastCheckedAt)
  return {
    freshness: checkedAgeMs <= HEALTH_FRESHNESS_SLA_MS ? 'fresh' : 'stale',
    checkedAgeMs,
  }
}

/** 新鲜度解析单一口径：契约 freshness 字段优先，缺失按 lastCheckedAt+now 自算。 */
export function resolveHealthFreshness(
  health: { freshness?: HealthFreshness; lastCheckedAt?: number | null } | null | undefined,
  now: number = Date.now(),
): HealthFreshness {
  if (health?.freshness) return health.freshness
  return healthFreshnessOf(health?.lastCheckedAt, now).freshness
}

/**
 * `siteHealthState()` 的输入：巡检事实 + 内容审计事实 + 连续失败计数。
 * 三个审计字段全是可选——数据管道尚未透传它们时（B 段计数持久化未定），
 * 映射仍按“单次失败只记疑似”保守判定，永不直升已失效。
 */
export interface SiteHealthInput extends SiteHealthLike {
  auditStatus?: HealthStatus
  auditConfidence?: number
  consecutiveFailures?: number
}

/** 单一状态源：lastCheckedAt 有值才算巡检过。未巡检时 ok 是列默认值 false，
 * 绝不能读成「巡检失败」（2026-12-18 Character.AI：search ok:false/
 * lastCheckedAt:null vs decision ok:null/unchecked 两说分裂）。 */
export function isHealthChecked(health: SiteHealthInput | null | undefined): boolean {
  return Boolean(health?.lastCheckedAt)
}
/** 已巡检且最近一次失败——哨兵/快照类告警只认这个，不裸读 ok===false。 */
export function isCheckedHealthFailure(health: SiteHealthInput | null | undefined): boolean {
  return isHealthChecked(health) && health?.ok === false
}

export type SiteHealthStateName =
  | 'accessible'
  | 'suspect-bot'
  | 'suspect-parked'
  | 'suspect-soft404'
  | 'suspect-thin'
  | 'suspect-not-found'
  | 'suspect-server-error'
  | 'anomaly'
  | 'dead'

export interface SiteHealthState {
  state: SiteHealthStateName
  tone: 'ok' | 'warn' | 'error'
  label: string
  latencyMs: number | null
  /** 巡检已过期（超 7 天 SLA）且曾可访问：state 保持 accessible、tone warn，
   * 不进「只看失效」、不上主卡片（方案A，线226 定版）。 */
  stale?: boolean
}

interface SiteHealthBadge {
  tone: 'ok' | 'warn' | 'error'
  label: string
  latencyMs: number | null
}

/** 旧口径的死链状态码（见 dead-link.ts）：404/410/451/5xx。 */
function isDeadLinkStatus(httpStatus: number | null | undefined): boolean {
  if (httpStatus == null) return false
  return (
    httpStatus === 404 ||
    httpStatus === 410 ||
    httpStatus === 451 ||
    (httpStatus >= 500 && httpStatus <= 599)
  )
}

/** 单次失败的种类文案（§3.2 补充规则）：按状态码写种类词，不写“已失效”。 */
function singleFailureLabel(httpStatus: number): string {
  if (httpStatus === 404) return '未找到 (404)'
  if (httpStatus === 410) return '已删除 (410)'
  if (httpStatus === 451) return '不可用 (451)'
  return `服务端错误 (${httpStatus})`
}

// 单次失败的状态档：5xx 记疑似服务端错误，其余记疑似未找到
function singleFailureState(httpStatus: number): 'suspect-not-found' | 'suspect-server-error' {
  return httpStatus >= 500 && httpStatus <= 599 ? 'suspect-server-error' : 'suspect-not-found'
}

/**
 * 可访问档的延迟分档阈值（2026-11-25 UI 评审 P1-4）。
 * 边界口径：>3000ms → 响应缓慢；>1000ms → 响应较慢；其余（含无延迟值）→ 可访问。
 * 只影响展示词与徽标配色（healthVisualTone），不影响 state/tone 过滤口径。
 */
const LATENCY_SLOW_MS = 1000
const LATENCY_SLUGGISH_MS = 3000

// 按延迟取可访问档位的文案：超慢阈值「响应缓慢」，超慢速阈值「响应较慢」，否则「可访问」
function accessibleLabel(latencyMs: number | null): string {
  if (latencyMs != null && latencyMs > LATENCY_SLUGGISH_MS) return '响应缓慢'
  if (latencyMs != null && latencyMs > LATENCY_SLOW_MS) return '响应较慢'
  return '可访问'
}

/**
 * 按巡检数据判定站点健康档位：连续两次失败才升已失效，401/403/429 记疑似反爬，单次失败只记疑似。
 * @param health 巡检数据（状态码、连续失败数、内容审计状态与延迟）；无数据返回 null
 * @returns 健康档位（状态、语气、展示文案与延迟）；无巡检记录返回 null
 */
export function siteHealthState(
  health: SiteHealthInput | null | undefined,
  now: number = Date.now(),
): SiteHealthState | null {
  if (!health || !health.lastCheckedAt) return null
  const latencyMs = health.latencyMs ?? null
  // 无计数时按单次失败计：拿不出“连续两次”的证据，就永不直升已失效。
  const consecutiveFailures = health.consecutiveFailures ?? 1
  const auditConfidence = health.auditConfidence ?? 0

  // 已失效（硬条件，§3.2 第 8 行）：连续失败 >= 2，且满足其一——
  // ① 死链状态码；② SOFT_404 / SUSPICIOUS_PARKED 且置信度 >= 0.9 且连续两次命中。
  // 401/403/429 与无状态码永远不进本档。
  if (consecutiveFailures >= 2) {
    if (isDeadLinkStatus(health.httpStatus)) {
      return { state: 'dead', tone: 'error', label: '已失效 · 看存档', latencyMs }
    }
    if (
      (health.auditStatus === 'SOFT_404' || health.auditStatus === 'SUSPICIOUS_PARKED') &&
      auditConfidence >= 0.9
    ) {
      return { state: 'dead', tone: 'error', label: '已失效 · 看存档', latencyMs }
    }
  }

  // 疑似反爬：401/403/429，无论 ok 值；403 算疑似反爬，不算 UP（已裁决）。
  if (isBotBlockStatus(health.httpStatus)) {
    return { state: 'suspect-bot', tone: 'warn', label: `疑似反爬 · HTTP ${health.httpStatus}`, latencyMs }
  }

  // 疑似停放：pHash 汉明距离 ≤8（置信度 0.95）单次命中也只落本档，不直接升已失效。
  if (health.auditStatus === 'SUSPICIOUS_PARKED') {
    return { state: 'suspect-parked', tone: 'warn', label: '疑似停放', latencyMs }
  }
  // 疑似软 404：高置信度（>= 0.9）单次也只写“疑似失效 · 看存档”，不写“已失效”。
  if (health.auditStatus === 'SOFT_404') {
    return { state: 'suspect-soft404', tone: 'warn', label: '疑似失效 · 看存档', latencyMs }
  }
  // 疑似内容过薄：截断样本置信度只记 0.4，本档文案不变，不升级。
  if (health.auditStatus === 'THIN_CONTENT') {
    return { state: 'suspect-thin', tone: 'warn', label: '疑似内容过薄', latencyMs }
  }

  // 单次失败只记疑似：ok === false + 死链状态码，但连续失败未到 2 次。
  if (health.ok === false && health.httpStatus != null && isDeadLinkStatus(health.httpStatus)) {
    return {
      state: singleFailureState(health.httpStatus),
      tone: 'warn',
      label: singleFailureLabel(health.httpStatus),
      latencyMs,
    }
  }

  // 检测异常：已巡检且 ok === false 且无状态码（本站检测本身失败，
  // 不等于目标站对用户不可达）。
  if (health.ok === false && health.httpStatus == null) {
    return { state: 'anomaly', tone: 'warn', label: '近期检测异常', latencyMs }
  }

  // 可访问：最近一次巡检确认目标站正常响应，且内容审计未检出劫持特征。
  // 走到这里时 auditStatus 只可能是空或 HEALTHY（SOFT_404 等已在上面返回）；
  // HEALTHY 与 ok === false 同时出现时以连通性为准，上面分支已处理，
  // 所以这里只认 ok === true——没有肯定事实就不报可访问。
  if (health.ok === true) {
    // 新鲜度降级只作用于可访问档：巡检超 7 天 SLA 的「曾可访问」不再报绿，
    // state 保持 accessible（不冒充失效），tone warn + stale 标记。
    // dead/suspect/anomaly 等失效侧分支在上方已返回，超 SLA 零翻转（红线）。
    if (resolveHealthFreshness(health, now) === 'stale') {
      return { state: 'accessible', tone: 'warn', label: '巡检已过期 · 曾可访问', latencyMs, stale: true }
    }
    return { state: 'accessible', tone: 'ok', label: accessibleLabel(latencyMs), latencyMs }
  }

  // 兜底：ok 既非 true 又非上述失败形态（如 ok 缺失但给了 200）——
  // 事实自相矛盾时不报可访问，只报检测异常。
  return { state: 'anomaly', tone: 'warn', label: '近期检测异常', latencyMs }
}

/**
 * `siteHealthBadge()` 保持不动的兼容薄壳：内部改调 `siteHealthState()`，
 * 再取 tone/label/latencyMs。现有调用方（详情页、速览弹窗）不受影响。
 */
export function siteHealthBadge(
  health: SiteHealthInput | null | undefined,
  now: number = Date.now(),
): SiteHealthBadge | null {
  const state = siteHealthState(health, now)
  if (!state) return null
  return { tone: state.tone, label: state.label, latencyMs: state.latencyMs }
}

/**
 * 401/403/429 = 对方站点拒绝「自动访问」的典型状态（反爬、登录墙、按 IP 限流），
 * 对真实用户的浏览器往往照常可用。详情页据此给出解释，避免把巡检失败
 * 读成「站点已下线」；这不改变 state 判定，只影响文案。
 */
export function isBotBlockStatus(httpStatus: number | null | undefined): boolean {
  return httpStatus === 401 || httpStatus === 403 || httpStatus === 429
}

/**
 * 「只看失效」开关的过滤口径（§7）：有巡检事实且非可访问的站都算“失效侧”，
 * 包括疑似档与检测异常；未巡检（null）无事实可筛，不进筛选结果。
 */
export function isFailingHealthState(state: SiteHealthState | null | undefined): boolean {
  // stale「曾可访问」tone 为 warn 但不是失效，不进「只看失效」筛选。
  return state != null && !state.stale && state.tone !== 'ok'
}

/**
 * 主卡片是否展示健康徽标（2026-11-30 P1 数据卫生）。
 *
 * 探针位于受限网络，单点延迟不是站点对用户慢的证据：2026-11-29 实测，
 * 前端分类 130/160 个已巡检站被标「响应较慢/缓慢」（81%），Next.js
 * 1303ms、React 1850ms、Vue 1375ms、TypeScript 1201ms、Claude 3512ms
 * 均中招；ChatGPT 与 SolidJS 因探针 10s 超时被标「近期检测异常」——
 * 全是探针侧误报，不是站点对用户不可达/慢。
 *
 * 响应较慢/缓慢与检测异常只进详情页/速览弹窗（有完整「HTTP code ·
 * latency · 巡检日期」上下文），不在主卡片外显；主卡片只留硬事实档
 * （已失效、疑似反爬/停放/软 404/内容过薄）与快速可访问。详情页与
 * 速览弹窗不受本函数影响；「只看失效」过滤口径也不动。
 */
export function showHealthBadgeOnCard(state: SiteHealthState | null | undefined): boolean {
  if (!state) return false
  if (state.stale) return false
  if (state.state === 'anomaly') return false
  if (state.state === 'accessible' && state.latencyMs != null && state.latencyMs > LATENCY_SLOW_MS) return false
  return true
}

/**
 * 徽标悬停 title（§7 写死）：`HTTP <code> · <latency>ms · 巡检于 <YYYY-MM-DD>`；
 * 延迟无值时不写延迟段；无状态码时写 `近期检测异常 · 巡检于 <YYYY-MM-DD>`；
 * 未巡检返回 null（无徽标、无 title）。
 */
export function siteHealthTitle(health: SiteHealthInput | null | undefined): string | null {
  if (!health || !health.lastCheckedAt) return null
  const d = new Date(health.lastCheckedAt)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  if (health.httpStatus == null) return `近期检测异常 · 巡检于 ${day}`
  const latency = health.latencyMs != null ? ` · ${health.latencyMs}ms` : ''
  return `HTTP ${health.httpStatus}${latency} · 巡检于 ${day}`
}

/**
 * 徽标/胶囊的视觉档（2026-11-25 UI 评审 P1-4）：与语义 tone 分离。
 * tone 管过滤口径（慢站仍是 ok、进不了「只看失效」），visualTone 管配色——
 * 响应较慢/缓慢要用琥珀警示档，不能跟着 tone 亮绿灯。
 */
type HealthVisualTone = 'ok' | 'warn' | 'error'

/**
 * 取健康档位的视觉语气：无档位按正常，有档位跟档位语气，可访问但延迟高时降为警告。
 * @param state 健康档位
 * @returns 视觉语气 ok 或 warn
 */
export function healthVisualTone(state: SiteHealthState | null | undefined): HealthVisualTone {
  if (!state) return 'ok'
  if (state.tone !== 'ok') return state.tone
  if (state.latencyMs != null && state.latencyMs > LATENCY_SLOW_MS) return 'warn'
  return 'ok'
}

/**
 * 状态点配色（Token 化，替代原 bg-emerald-500 / bg-amber-500 / bg-rose-500 三连）：
 * ok → bg-success，warn → bg-pinned，error → bg-destructive。
 * 静态巡检快照不再用 animate-pulse——脉动暗示“实时监控”，而数据是随分片下发的
 * 快照（reduced-motion 下动画本来也会被压掉），去掉是诚实且更安静。
 */
export function healthDotClass(state: SiteHealthState | null | undefined): string {
  const tone = healthVisualTone(state)
  if (tone === 'error') return 'bg-destructive'
  if (tone === 'warn') return 'bg-pinned'
  return 'bg-success'
}

/**
 * 状态胶囊底色/文字/边框（详情页等带底色的展示位）。文字档全部走公式计算对比度的
 * Token（success-foreground 5.48/10.35、pinned-foreground 5.02/11.92、
 * destructive-text 6.41/7.07），不再用 emerald-700 之类的 raw palette 类。
 * 错误档底色走 /15（不是 /10）：a11y-token-contrast 的危险文字配方要求
 * text-destructive-text + bg-destructive/15，/10 实测对比度不足。
 */
export function healthPillClass(state: SiteHealthState | null | undefined): string {
  const tone = healthVisualTone(state)
  if (tone === 'error') return 'bg-destructive/15 text-destructive-text border-destructive/30'
  if (tone === 'warn') return 'bg-pinned/10 text-pinned-foreground border-pinned/30'
  return 'bg-success/10 text-success-foreground border-success/30'
}

/* ------------------------------------------------------------------ *
 * 导入体检分档（2026-11-30 commit 2）                                 *
 *                                                                     *
 * 一次性体检与巡检的口径分工：死链/反爬/疑似的 state 由服务端端点       *
 * POST /api/import/health-probe 按 dead-link 旧口径（跑过巡检 +        *
 * ok === false + 404/410/451/5xx）先行映射好，本函数只把已映射的        *
 * state 翻成 Step 2 的展示分档，不再重判状态码——两边各判一次必然漂移。 *
 *                                                                     *
 *  - 「慢」只是展示档：state 仍是 accessible（慢 ≠ 死、慢 ≠ 失效），    *
 *    阈值与 accessibleLabel 同源（>3000ms）；它不进 isFailingHealthState *
 *    的口径，也不继承 P1 线正在修的主卡片慢标签误报（那条线管的是卡片 *
 *    外显，本函数只服务导入体检的 Step 2 行内徽标与汇总）。            *
 *  - checkedAt 为空 = 没跑过巡检，一律「未检」，哪怕 state 字段写了别的值。*
 * ------------------------------------------------------------------ */

/** 导入体检 Step 2 的展示分档：死链 / 疑似 / 慢 / 反爬 / 未检 / 可访问 */
export type ImportHealthBucket = 'dead' | 'suspect' | 'slow' | 'bot' | 'unchecked' | 'ok'

/** 分档文案与胶囊配色（与 healthPillClass 同款 Token，不用 raw palette） */
export const IMPORT_HEALTH_BUCKET_META: Record<ImportHealthBucket, { label: string; className: string }> = {
  dead: { label: '死链', className: 'bg-destructive/15 text-destructive-text border-destructive/30' },
  suspect: { label: '疑似', className: 'bg-pinned/10 text-pinned-foreground border-pinned/30' },
  slow: { label: '慢', className: 'bg-pinned/10 text-pinned-foreground border-pinned/30' },
  bot: { label: '反爬', className: 'bg-pinned/10 text-pinned-foreground border-pinned/30' },
  unchecked: { label: '未检', className: 'bg-muted/80 text-muted-foreground border-border/50' },
  ok: { label: '可访问', className: 'bg-success/10 text-success-foreground border-success/30' },
}

export function importHealthBucket(
  health: { state: SiteHealthStateName | 'unchecked'; latencyMs?: number | null; checkedAt?: number | null } | null | undefined,
): ImportHealthBucket {
  if (!health || health.checkedAt == null) return 'unchecked'
  switch (health.state) {
    case 'unchecked':
      return 'unchecked'
    case 'dead':
      return 'dead'
    case 'suspect-bot':
      return 'bot'
    case 'accessible':
      return health.latencyMs != null && health.latencyMs > LATENCY_SLUGGISH_MS ? 'slow' : 'ok'
    default:
      // suspect-parked / suspect-soft404 / suspect-thin / suspect-not-found /
      // suspect-server-error / anomaly：都只是「疑似有问题，需人工复核」
      return 'suspect'
  }
}

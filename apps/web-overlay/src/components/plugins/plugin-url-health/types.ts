/** Record 安全读：hasOwn 防 slug='constructor' 等原型键返回函数冒充审计结果（fullscan-1211） */
export function ownGet<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

/**
 * 网址包体检面板的共享类型、标签表与纯辅助函数。
 * 由 plugin-url-health-panel.tsx 拆分（Wave 3 §6.3 巨型面板拆分），行为不变。
 */

export interface SitePackListItem {
  slug: string
  name: string
  version: string
  description?: string | null
  icon?: string | null
  tags?: string[]
}

export interface HistoricalSummary {
  /** null = 从未体检，或最近一条记录是「待复检」（清单改过但还没重测） */
  auditedAt: number | null
  /** 清单被改动过、尚未复检：此时所有健康计数都不可信 */
  stale?: boolean
  healedAt?: number | null
  declared: number | null
  sampled: number | null
  okCount: number | null
  blockedCount: number | null
  suspiciousCount: number | null
  brokenCount: number | null
  reachability: number | null
}

export interface AuditResult {
  slug: string
  /** 实时探活结果本身不带体检时间，与历史快照联合消费时可能由上层补齐 */
  auditedAt?: number | null
  declared: number
  sampled: number
  okCount: number
  blockedCount: number
  suspiciousCount?: number
  brokenCount: number
  redirected: number
  reachability: number | null
  brokenItems: Array<{ url: string; status?: number; error?: string; failureKind?: string; latencyMs?: number }>
  blockedItems: Array<{ url: string; status?: number; latencyMs?: number }>
  suspiciousItems?: Array<{
    url: string
    status?: number
    title?: string
    reason?: string
    shannonEntropy?: number
    matchedKeywords?: string[]
    latencyMs?: number
  }>
  brokenByReason?: Record<string, number>
  caveat?: string
  params: { sample: number; timeoutMs: number; maxRedirects?: number }
  /** 治愈后重新读取时为 true：计数为 null，不可展示为健康 */
  stale?: boolean
}

/** 候选可信度分解：与后端 CandidateConfidence 同构 */
export interface CandidateConfidence {
  total: number
  reachability: number
  contentHealth: number
  domainFit: number
}

export interface ReplacementCandidate {
  title: string
  url: string
  reason: string
  tag?: string
  qualityScore?: number
  verified?: boolean
  latencyMs?: number
  source?: 'ai' | 'catalog' | 'search'
  /** 探活四档：verified 才是真通过；blocked 无法验证内容；suspicious 是停放页 */
  grade?: 'verified' | 'blocked' | 'unverified' | 'suspicious' | 'dead'
  gradeReason?: string
  confidence?: CandidateConfidence
}

/** 体检历史的一个点（GET /:slug/url-health/history） */
export interface HealthTrendPoint {
  at: number
  reachability: number | null
  declared: number | null
  sampled: number | null
  ok: number | null
  blocked: number | null
  suspicious: number | null
  broken: number | null
}

export interface HealthTrendResult {
  ok: boolean
  slug: string
  points: HealthTrendPoint[]
  trend: 'improving' | 'degrading' | 'stable' | 'insufficient'
  slope: number
  delta: number
  validPoints: number
  /** 被排除在趋势之外的「待复检」记录数 */
  skippedStale: number
}

/** 单站点深度取证结果（POST /:slug/url-deep-diagnose） */
export interface DeepDiagnoseResult {
  ok: boolean
  slug: string
  diagnosis: {
    url: string
    verdict: string
    confidence: number
    headline: string
    evidence: Array<{ layer: string; status: 'pass' | 'warn' | 'fail' | 'skip'; detail: string }>
    actions: Array<{ id: string; label: string; kind: 'replace' | 'remove' | 'archive' | 'manual' }>
    contentFacts?: {
      shannonEntropy: number
      textLength: number
      matchedParkingKeywords: string[]
      pageHealth: string
    }
  }
  observed: {
    status: number | null
    finalUrl: string | null
    contentType: string | null
    redirects: string[]
    /** null = 根本没发起 HTTP 连接（例如被安全策略拦下），不是「0ms 秒回」 */
    latencyMs: number | null
    dnsOk?: boolean
    bodyBytes: number
  }
  waybackUrl: string
  caveat?: string
}

export interface AiHealResult {
  ok: boolean
  slug: string
  model: string
  aiDegraded?: 'quota' | 'unconfigured' | 'error'
  diagnoses: Array<{
    url: string
    title: string
    kind: 'broken' | 'suspicious'
    waybackUrl: string
    cause: string
    severity: string
    description: string
    resolved?: boolean
    /** 诊断依据：live-probe = 本轮实测；client-claimed = 仅调用方声称，结论未验证 */
    evidence?: {
      source: 'live-probe' | 'client-claimed'
      status?: number
      failureKind?: string
      latencyMs?: number
    }
    suggestedReplacements: ReplacementCandidate[]
  }>
  overview: string
  autoApplied?: {
    /** false = 明确未应用，配合 reason/detail 说明原因（旧实现失败时字段整个缺省） */
    applied?: boolean
    reason?: 'no-targets' | 'no-verified-candidate' | 'empty-manifest' | 'validation-failed'
    detail?: string
    replacedCount: number
    removedCount: number
    remainingSites: number
    version: string
    items: Array<{
      oldUrl: string
      newUrl: string
      newTitle: string
      tag?: string
      qualityScore?: number
      verified?: boolean
      confidence?: CandidateConfidence
    }>
    /** 实际被剔除的 URL（items 只装替换项，剔除的原来无处可查） */
    removedUrls?: string[]
  }
  /** 不属于本包、被后端拒绝处理的 URL */
  ignoredUrls?: string[]
}

export const REASON_LABELS: Record<string, string> = {
  timeout: '超时',
  'redirect-limit': '重定向超限',
  'ssrf-blocked': 'SSRF 拦截',
  connect: '连接失败',
  'http-error': 'HTTP 错误',
  other: '其它',
}

/** 深检结论的中文名（与 core 的 DeepVerdict 一一对应） */
export const DEEP_VERDICT_LABELS: Record<string, string> = {
  healthy: '正常可达',
  'bot-blocked': '拒绝爬虫（站点可用）',
  'soft-404': '软 404（页面不存在）',
  parked: '域名停放 / 广告占位',
  'expired-domain': '域名失效',
  'server-error': '服务端异常',
  'redirect-hijack': '异常跳转',
  unreachable: '无法连接',
  'http-error': 'HTTP 错误',
}

export const DEEP_LAYER_LABELS: Record<string, string> = {
  url: 'URL 结构',
  dns: 'DNS',
  redirect: '重定向',
  http: 'HTTP',
  content: '内容',
  wayback: '归档',
}

/** 证据状态的视觉映射：fail 红 / warn 黄 / pass 绿 / skip 灰（skip 必须一眼看出「没查」） */
export const DEEP_STATUS_CLASS: Record<string, string> = {
  pass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  warn: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  fail: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  skip: 'bg-muted text-muted-foreground',
}

/** 自动应用未生效的原因（必须显示，否则用户以为「已修复」） */
export const AUTO_APPLY_REASON_LABELS: Record<string, string> = {
  'no-targets': '无待治理站点',
  'no-verified-candidate': '无实测通过的平替',
  'empty-manifest': '剔除后清单为空',
  'validation-failed': '清单校验失败',
}

/** 候选档位的中文名与配色 */
export const CANDIDATE_GRADE_META: Record<string, { label: string; className: string }> = {
  verified: { label: '实测可达', className: 'text-emerald-700 dark:text-emerald-400 border-emerald-500/40 bg-emerald-500/10' },
  blocked: { label: '拒绝爬虫·未验证', className: 'text-sky-700 border-sky-500/40 bg-sky-500/10' },
  // 超时/连接中断只说明「这次没测到」，不能写成「不可达」——那是把没测准说成确认下线
  unverified: { label: '未能验证', className: 'text-slate-700 border-slate-400/40 bg-slate-500/10' },
  suspicious: { label: '疑似停放', className: 'text-amber-700 dark:text-amber-400 border-amber-500/40 bg-amber-500/10' },
  dead: { label: '不可达', className: 'text-rose-700 border-rose-500/40 bg-rose-500/10' },
}

/** 趋势文案：明确区分「真的在变」与「点数不够，判不了」 */
export const TREND_META: Record<string, { label: string; className: string }> = {
  improving: { label: '近期改善', className: 'text-emerald-700 dark:text-emerald-400' },
  degrading: { label: '近期恶化', className: 'text-rose-700 dark:text-rose-400' },
  stable: { label: '基本稳定', className: 'text-muted-foreground' },
  insufficient: { label: '点数不足', className: 'text-muted-foreground' },
}

// 把按原因统计的数量拼成「原因 N / 原因 M」摘要，空统计返回空串
export function reasonSummary(byReason?: Record<string, number>): string {
  if (!byReason) return ''
  return Object.entries(byReason)
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => `${(Object.hasOwn(REASON_LABELS, kind) ? REASON_LABELS[kind] : undefined) ?? kind} ${n}`)
    .join(' / ')
}

// 时间戳转相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前，无效值显示「未体检」
export function formatRelativeTime(timestamp?: number | null): string {
  if (!timestamp || timestamp <= 0) return '未体检'
  const diff = Date.now() - timestamp
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`
  return `${Math.floor(diff / 86400_000)} 天前`
}

/**
 * 健康徽标。
 *
 * `stale` 优先于一切数值：清单被替换/剔除过之后，任何百分比都是旧数据或推算值。
 * 显示「待复检」比显示一个绿色「100% 健康」诚实 —— 后者会让人以为替换目标已被验证。
 */
export function getHealthBadge(
  rate: number | null | undefined,
  brokenCount = 0,
  suspiciousCount = 0,
  stale = false,
): { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' } {
  if (stale) return { label: '待复检', variant: 'outline' }
  // 与筛选按钮同一口径：null 既可能是没体检过，也可能是体检了但样本为 0（total=0），
  // 一律说「从未体检」会把后者说错，也会和「无有效数据」的筛选语义打架。
  if (rate === null || rate === undefined) return { label: '无有效数据', variant: 'outline' }
  const percent = Math.round(rate * 100)
  if (percent >= 90 && brokenCount === 0 && suspiciousCount === 0) {
    return { label: `${percent}% 健康`, variant: 'default' }
  }
  if (percent >= 70 && brokenCount <= 2) {
    return { label: `${percent}% 需关注`, variant: 'secondary' }
  }
  return { label: `${percent}% 异常`, variant: 'destructive' }
}

/**
 * 从 autoApplied 推导「真的被处理掉的 URL」。
 *
 * 不能直接用提报列表：后端只为「找到通过实测的候选」的站点做替换，
 * 找不到候选的死链会原样留在清单里。若按提报列表标记「已解决」，
 * 没修好的死链会在界面上一并消失——这正是本次要根治的「用推算冒充实测」。
 */
export function appliedUrlsOf(auto: AiHealResult['autoApplied']): string[] {
  if (!auto) return []
  return [...(auto.items ?? []).map((it) => it.oldUrl), ...(auto.removedUrls ?? [])]
}

/** 一键复制按钮组件（K13：复用 use-copy-feedback；复制失败给行内失败态 + toast，不再静默） */

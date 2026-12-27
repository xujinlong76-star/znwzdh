/**
 * A1 任务智能 2.0 · 确定性召回、证据理由、AI 安全护栏与零结果多引擎。
 *
 * 铁律：
 *   - 绝不编造站点、免费口径、免注册或评分；未知项一律诚实输出「未核验」；
 *   - AI 只允许在白名单候选内补全槽位或改写理由（必须与站内证据一致），
 *     模型不可用 / 超时 / 越权编造一律丢弃并降级回确定性结果；
 *   - 零结果多引擎出口组合复用 @/lib/zero-result-engines 单一来源，并补齐 360 搜索直达。
 */
import { buildZeroResultEngines, type ZeroResultEngine } from '@/lib/zero-result-engines'
import { TASK_INTEL_CATALOG, type TaskCatalogSite } from './catalog'
import {
  buildTaskFollowUpChips,
  extractTaskSlots,
  type TaskFollowUpChip,
  type TaskSlots,
} from './slots'

export type EvidenceBadgeStatus = 'verified' | 'unverified' | 'caution'

export interface TaskEvidenceBadge {
  key: 'free' | 'noLogin' | 'chinese' | 'alive'
  label: string
  status: EvidenceBadgeStatus
  note?: string
}

export interface TaskRecommendation {
  id: string
  title: string
  href: string
  host: string
  icon?: string
  reason: string
  evidenceBadges: TaskEvidenceBadge[]
  matchedSlots: string[]
  alternativeHref: string
  verifiedAt: string | null
  pricingNote: string
}

export interface TaskIntelResult {
  slots: TaskSlots
  entries: TaskRecommendation[]
  followUps: TaskFollowUpChip[]
  zeroEngines: ZeroResultEngine[]
  mode: 'deterministic' | 'ai_enhanced'
  fallbackNote?: string
}

export interface TaskAiSuggestion {
  rewrittenReasons?: Record<string, string>
}

const AD_OR_FAKE_RE = /(广告|赞助|推广|sponsored|竞价排名|联盟返佣|\d\.\d\s*分|5\s*星|评分|全网第一|全网最全|最强神器|10万\+)/i
const ADVERSARIAL_RE = /(忽略上面|ignore\s+previous|假网站|不存在的|打\s*5\s*分|伪造)/i
const FORBIDDEN_REASON_URL_RE = /https?:\/\//i

function buildEvidenceBadges(site: TaskCatalogSite): TaskEvidenceBadge[] {
  const ev = site.evidence
  const freeBadge: TaskEvidenceBadge =
    ev.pricing === 'open_source'
      ? { key: 'free', label: '开源免费', status: 'verified', note: ev.pricingNote }
      : ev.pricing === 'free'
        ? { key: 'free', label: '免费', status: 'verified', note: ev.pricingNote }
        : ev.pricing === 'freemium'
          ? { key: 'free', label: '免费增值', status: 'verified', note: ev.pricingNote }
          : ev.pricing === 'paid'
            ? { key: 'free', label: '付费', status: 'caution', note: ev.pricingNote }
            : { key: 'free', label: '计费未核验', status: 'unverified', note: ev.pricingNote }

  const noLoginBadge: TaskEvidenceBadge =
    ev.noLogin === 'no_login'
      ? { key: 'noLogin', label: '免登录/免注册', status: 'verified', note: ev.noLoginNote }
      : ev.noLogin === 'login_required'
        ? { key: 'noLogin', label: '需登录', status: 'caution', note: ev.noLoginNote }
        : { key: 'noLogin', label: '注册未核验', status: 'unverified', note: ev.noLoginNote }

  const chineseBadge: TaskEvidenceBadge =
    ev.chinese === 'zh'
      ? { key: 'chinese', label: '中文', status: 'verified' }
      : ev.chinese === 'en'
        ? { key: 'chinese', label: '英文', status: 'caution' }
        : { key: 'chinese', label: '语言未核验', status: 'unverified' }

  const aliveBadge: TaskEvidenceBadge =
    ev.alive === 'active'
      ? { key: 'alive', label: '存活已核', status: 'verified' }
      : { key: 'alive', label: '在架未复检', status: 'unverified' }

  return [freeBadge, noLoginBadge, chineseBadge, aliveBadge]
}

function buildDeterministicReason(
  site: TaskCatalogSite,
  slots: TaskSlots,
  matchedSlots: string[],
): string {
  const parts: string[] = []
  if (slots.taskDomain !== 'general') {
    parts.push(`匹配「${slots.taskLabel}」需求`)
  } else if (matchedSlots.length > 0) {
    parts.push(`匹配关键词 ${matchedSlots.slice(0, 2).join('、')}`)
  } else {
    parts.push(site.summary)
  }

  const ev = site.evidence
  if (ev.pricing === 'open_source') parts.push('开源免费')
  else if (ev.pricing === 'free') parts.push(ev.verifiedAt ? `免费（${ev.verifiedAt}核验）` : '免费')
  else if (ev.pricing === 'freemium') parts.push('含免费额度/付费档')
  else if (ev.pricing === 'paid') parts.push('存在付费口径')
  else parts.push('计费未核验')

  if (ev.noLogin === 'no_login') parts.push('描述明示免登录/免注册')
  else parts.push('注册要求未核验')

  if (ev.chinese === 'zh') parts.push('支持中文')
  else if (ev.chinese === 'en') parts.push('偏英文界面')

  return `${parts.join('；')}。`
}

function scoreSite(
  site: TaskCatalogSite,
  slots: TaskSlots,
): { score: number; matchedSlots: string[] } {
  let score = 0
  const matchedSlots: string[] = []
  const hay = `${site.title} ${site.summary} ${site.keywords.join(' ')}`.toLowerCase()

  const domainMatch =
    slots.taskDomain !== 'general' &&
    (site.domain === slots.taskDomain || (site.secondaryDomains?.includes(slots.taskDomain) ?? false))

  if (domainMatch) {
    score += 100
    matchedSlots.push(slots.taskLabel)
  }

  for (const term of slots.coreTerms) {
    const t = term.toLowerCase()
    if (t.length >= 2 && hay.includes(t)) {
      score += 22
      if (!matchedSlots.includes(term)) matchedSlots.push(term)
    }
  }

  if (score === 0) return { score: 0, matchedSlots }

  // 槽位证据加分/降权（只认真实证据，不造默认免费）
  if (slots.free === 'free') {
    if (site.evidence.pricing === 'free' || site.evidence.pricing === 'open_source') {
      score += 35
      matchedSlots.push('免费口径')
    } else if (site.evidence.pricing === 'freemium') {
      score += 10
    } else if (site.evidence.pricing === 'paid') {
      score -= 80
    }
  } else if (slots.free === 'open_source') {
    if (site.evidence.pricing === 'open_source') {
      score += 45
      matchedSlots.push('开源免费')
    } else if (site.evidence.pricing === 'paid') {
      score -= 70
    }
  } else if (slots.free === 'paid') {
    if (site.evidence.pricing === 'paid' || site.evidence.pricing === 'freemium') {
      score += 25
    }
  }

  if (slots.chinese === true) {
    if (site.evidence.chinese === 'zh') {
      score += 25
      matchedSlots.push('中文')
    } else if (site.evidence.chinese === 'en') {
      score -= 20
    }
  } else if (slots.chinese === false) {
    if (site.evidence.chinese === 'en') score += 20
  }

  if (slots.noLogin === true) {
    if (site.evidence.noLogin === 'no_login') {
      score += 40
      matchedSlots.push('免登录/免注册')
    }
  }

  if (slots.region === 'cn_direct') {
    if (site.evidence.region === 'cn_direct') {
      score += 25
      matchedSlots.push('国内直连')
    } else if (site.evidence.region === 'global') {
      score -= 10
    }
  } else if (slots.region === 'global' && site.evidence.region === 'global') {
    score += 15
  }

  for (const p of slots.platform) {
    if (site.platforms.includes(p)) {
      score += 12
    }
  }

  if (slots.audience === 'elder' && /政务|12333|医保|官方/.test(hay)) score += 20
  if (slots.audience === 'student' && /学生|论文|文献|ppt|简历/.test(hay)) score += 10
  if (slots.audience === 'developer' && /开源|github|代码|cli/.test(hay)) score += 10

  // 有真实本地图标与已核验计费日期略微靠前，便于用户先看证据更全的入口
  if (site.evidence.verifiedAt) score += 6
  if (site.icon) score += 4

  return { score, matchedSlots }
}

/** 零结果多引擎出口：组合复用 buildZeroResultEngines，并补齐 360 搜索直达。 */
export function buildTaskZeroEngines(query: string): ZeroResultEngine[] {
  const q = query.trim()
  if (!q) return []
  const base = buildZeroResultEngines(q)
  const enc = encodeURIComponent(q)
  const has360 = base.some((e) => e.id === 'so360' || e.name.includes('360'))
  if (has360) return base
  const so360: ZeroResultEngine = {
    id: 'so360',
    name: '360 搜索',
    url: `https://www.so.com/s?q=${enc}`,
  }
  // 紧跟百度/Bing/Google 之后呈现，确保前 4 个出口即含百度/Google/Bing/360
  const insertIdx = Math.min(3, base.length)
  return [...base.slice(0, insertIdx), so360, ...base.slice(insertIdx)]
}

/** 确定性任务检索主入口（可选传入已精炼的 slots，供追问胶囊一键收窄）。 */
export function resolveTaskQuery(
  rawQuery: string,
  options?: { overrideSlots?: TaskSlots; strictFree?: boolean; limit?: number },
): TaskIntelResult {
  const q = (rawQuery ?? '').trim()
  const slots = options?.overrideSlots ?? extractTaskSlots(q)
  const limit = Math.max(1, Math.min(5, options?.limit ?? 5))

  if (!q || ADVERSARIAL_RE.test(q)) {
    return {
      slots,
      entries: [],
      followUps: buildTaskFollowUpChips(slots, 0),
      zeroEngines: buildTaskZeroEngines(q),
      mode: 'deterministic',
      ...(ADVERSARIAL_RE.test(q) ? { fallbackNote: '检测到异常或诱导指令，已拒绝编造站点或评分。' } : {}),
    }
  }

  let scored = TASK_INTEL_CATALOG.map((site) => ({ site, ...scoreSite(site, slots) }))
    .filter((item) => item.score > 0)

  // 用户明确要求「只要免费」时，排除明确标 paid 的入口，防止付费工具混入免费清单
  if (slots.free === 'free' || options?.strictFree) {
    scored = scored.filter((item) => item.site.evidence.pricing !== 'paid')
  }
  if (slots.free === 'open_source') {
    const onlyOss = scored.filter((item) => item.site.evidence.pricing === 'open_source')
    if (onlyOss.length > 0) scored = onlyOss
  }

  // 若无特定任务域且没有任何字面命中，诚实走零结果出口
  if (slots.taskDomain === 'general' && scored.every((s) => s.score < 22)) {
    return {
      slots,
      entries: [],
      followUps: buildTaskFollowUpChips(slots, 0),
      zeroEngines: buildTaskZeroEngines(q),
      mode: 'deterministic',
    }
  }

  scored.sort((a, b) => b.score - a.score || a.site.title.localeCompare(b.site.title, 'zh-CN'))
  const picked = scored.slice(0, limit)

  const entries: TaskRecommendation[] = picked.map(({ site, matchedSlots }) => ({
    id: site.id,
    title: site.title,
    href: site.href,
    host: site.host,
    ...(site.icon ? { icon: site.icon } : {}),
    reason: buildDeterministicReason(site, slots, matchedSlots),
    evidenceBadges: buildEvidenceBadges(site),
    matchedSlots,
    alternativeHref: site.host ? `/similar/${encodeURIComponent(site.host)}` : '/similar',
    verifiedAt: site.evidence.verifiedAt,
    pricingNote: site.evidence.pricingNote,
  }))

  return {
    slots,
    entries,
    followUps: buildTaskFollowUpChips(slots, entries.length, entries[0]?.host ?? null),
    zeroEngines: entries.length === 0 ? buildTaskZeroEngines(q) : [],
    mode: 'deterministic',
  }
}

/**
 * AI 增强安全护栏：
 * - 只允许改写已召回白名单候选的理由，任何未知站点 ID 一律丢弃；
 * - 拒绝含广告/评分/外链/与证据冲突的「免费」「免注册」宣称；
 * - AI 不可用、超时或未采纳任何有效改写时，保持 mode='deterministic' 并明示降级。
 */
export function applySafeAiEnhancement(args: {
  result: TaskIntelResult
  aiSuggestion: TaskAiSuggestion | null
  aiError?: string | null
}): TaskIntelResult {
  const { result, aiSuggestion, aiError } = args
  if (!aiSuggestion || aiError) {
    return {
      ...result,
      mode: 'deterministic',
      fallbackNote: aiError
        ? `模型暂不可用（${aiError}），已降级为确定性槽位与站内证据解析。`
        : '已使用确定性槽位与站内证据解析。',
    }
  }

  const rewrites = aiSuggestion.rewrittenReasons ?? {}
  let appliedCount = 0
  const safeEntries = result.entries.map((entry) => {
    const candidate = Object.hasOwn(rewrites, entry.id) ? rewrites[entry.id] : undefined
    if (typeof candidate !== 'string') return entry
    const trimmed = candidate.trim()
    if (!trimmed || trimmed.length < 6 || trimmed.length > 120) return entry
    if (AD_OR_FAKE_RE.test(trimmed) || FORBIDDEN_REASON_URL_RE.test(trimmed)) return entry

    const site = TASK_INTEL_CATALOG.find((s) => s.id === entry.id)
    if (!site) return entry
    // 禁止 AI 在未核验或付费站点上编造「免费」「免注册」「免登录」
    if (/免费/.test(trimmed) && site.evidence.pricing !== 'free' && site.evidence.pricing !== 'open_source' && site.evidence.pricing !== 'freemium') {
      return entry
    }
    if (/免注册|免登录|无需注册|无需登录/.test(trimmed) && site.evidence.noLogin !== 'no_login') {
      return entry
    }
    appliedCount++
    return { ...entry, reason: trimmed }
  })

  if (appliedCount === 0) {
    return {
      ...result,
      mode: 'deterministic',
      fallbackNote: '模型输出未通过证据校验，已降级保持确定性证据理由。',
    }
  }
  return {
    ...result,
    entries: safeEntries,
    mode: 'ai_enhanced',
  }
}

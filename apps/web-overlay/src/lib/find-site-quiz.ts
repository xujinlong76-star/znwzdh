/**
 * 找站问卷 v1（P20 PoC）：纯逻辑。
 *
 * 答案只存在浏览器内存里，不写 localStorage、不发任何请求；过滤只按规则表
 * 做集合运算：命中站的顺序沿用调用方给定的顺序，本模块不调整顺序、不打分。
 * 结果页跳转地址由 quizResultHref 给出（/search + tag + f_pricing + quiz 参数）。
 *
 * 规则表见 ./find-site-quiz-rules.json；文案见 ./find-site-quiz-copy.ts。
 * 本模块只依赖规则表与 search-page，不引用对照类模块。
 */
import quizRulesJson from './find-site-quiz-rules.json'
import { searchHref } from './search-page'

/** Q1 只有 1 个场景；null = 跳过（按场景默认值走）。 */
export type QuizQ1Answer = 'free-novel' | null
/** Q2 场景偏好：规则表 q2Options 的 id，空数组 = 跳过。 */
export type QuizQ2Answer = string[]
/** Q3 在意点：COMPARE_DIMENSIONS 的 key，最多 3 个，空数组 = 跳过。 */
export type QuizQ3Answer = string[]

export interface QuizAnswers {
  q1: QuizQ1Answer
  q2: QuizQ2Answer
  q3: QuizQ3Answer
}

export interface QuizQ2Option {
  id: string
  label: string
  match: { tagsAny: string[] }
}

export interface QuizQ3Option {
  id: string
  label: string
  dimension: string
}

export interface QuizHiddenCost {
  siteId: string
  title: string
  pricing: string
  label: string
  detail: string
}

/** 显式拉黑：C7 永久排除的站（17K小说网 / 书旗小说），排除令优先于 pricing 字段。 */
export interface QuizExcludedSite {
  siteId: string
  title: string
  reason: string
}

export interface QuizRules {
  version: number
  sceneId: string
  sceneLabel: string
  q2Options: QuizQ2Option[]
  q3Options: QuizQ3Option[]
  filters: { tag: string; pricing: string[]; pricingNote: string }
  hiddenCosts: QuizHiddenCost[]
  excludedSites: QuizExcludedSite[]
  review: { reviewedBy: string; reviewedAt: string; sitesChecked: number; paywallMistakes: number }
}

/**
 * 规则表（静态引入；overlay 与 web 两侧 tsconfig 均已开启 resolveJsonModule）。
 * 结构由测试逐项断言；改表只改 JSON，新增顶层字段时同步补上面的接口声明。
 */
export const QUIZ_RULES: QuizRules = quizRulesJson as unknown as QuizRules

/** 场景 id：问卷跳转地址的 quiz 参数值，也是 W5 入口分发要匹配的 id。 */
export const QUIZ_SCENE_ID = QUIZ_RULES.sceneId

/** Q3 最多勾选的在意点个数（超出的丢弃，取规则表顺序在前的）。 */
export const QUIZ_MAX_Q3_SELECTIONS = 3

/**
 * 数字图书馆扩展选项 id：A3–A5（Project Gutenberg / Internet Archive /
 * Open Library）没有「小说」tag，只能经该选项的 tagsAny（电子书）进入结果。
 * 未勾选它时，结果只含带「小说」tag 的站。
 */
export const QUIZ_LIBRARY_OPTION_ID = 'ebook'

export interface QuizResult {
  answers: QuizAnswers
  /** 固定为规则表 filters.tag。 */
  tag: '小说'
  /** 固定为规则表 filters.pricing。 */
  facets: Record<string, string[]>
  /** 命中的规则表条目 id（供结果页展示与排错）。 */
  ruleIds: string[]
  /** 规则表标出有隐藏成本注记的站 id（结果页单独成行用）。 */
  hiddenCostSiteIds: string[]
}

function uniqueInRulesOrder(ids: string[], knownOrder: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of ids) {
    if (!knownOrder.includes(id) || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return knownOrder.filter((id) => out.includes(id))
}

/**
 * 答案转过滤条件（纯函数）。
 *
 * 归一口径：未知选项 id 丢弃、重复去重、Q3 超 3 个只留规则表顺序在前的 3 个；
 * Q1 跳过时按场景默认值走，并记 ruleIds 含 q1-default；Q2/Q3 跳过时对应
 * ruleIds 不含任何 q2- 或 q3- 前缀的条目，不过滤、不高亮。
 */
export function buildQuizResult(answers: QuizAnswers): QuizResult {
  const q2 = uniqueInRulesOrder(
    answers.q2 ?? [],
    QUIZ_RULES.q2Options.map((o) => o.id),
  )
  const q3 = uniqueInRulesOrder(
    answers.q3 ?? [],
    QUIZ_RULES.q3Options.map((o) => o.id),
  ).slice(0, QUIZ_MAX_Q3_SELECTIONS)
  const ruleIds: string[] = [answers.q1 === 'free-novel' ? 'q1-free-novel' : 'q1-default']
  for (const id of q2) ruleIds.push(`q2-${id}`)
  for (const id of q3) ruleIds.push(`q3-${id}`)
  return {
    answers: { q1: answers.q1 ?? null, q2, q3 },
    tag: QUIZ_RULES.filters.tag as '小说',
    facets: { pricing: [...QUIZ_RULES.filters.pricing] },
    ruleIds,
    hiddenCostSiteIds: QUIZ_RULES.hiddenCosts.map((h) => h.siteId),
  }
}

/** 问卷完成后的跳转地址：/search + tag + f_pricing + quiz 参数。Q2/Q3 由结果页在客户端二次过滤，不进 URL。 */
export function quizResultHref(result: QuizResult): string {
  const base = searchHref({ tag: result.tag, facets: { pricing: [...result.facets.pricing] } })
  const sep = base.includes('?') ? '&' : '?'
  return `${base}${sep}quiz=${QUIZ_SCENE_ID}`
}

/** 规则表里某站的隐藏成本注记；无条目返回 undefined。 */
export function getHiddenCost(siteId: string): QuizHiddenCost | undefined {
  return QUIZ_RULES.hiddenCosts.find((h) => h.siteId === siteId)
}

/**
 * 是否在显式拉黑清单内（C7 永久排除令）。拉黑先于映射：即使某站之后被
 * 补进 hiddenCosts，拉黑仍先行剔除，排除令优先于 pricing 字段。
 */
export function isQuizExcludedSite(siteId: string): boolean {
  return QUIZ_RULES.excludedSites.some((e) => e.siteId === siteId)
}

/**
 * 结果页候选站的最小形态（调用方把 /search 命中站转成该形态再传进来；
 * pricing 取命中站 facets.pricing 的首个值，未标注按 'unknown' 传）。
 */
export interface QuizCandidateSite {
  id: string
  tags: string[]
  pricing: string
}

/**
 * 按规则表过滤候选站（纯函数，只做过滤，不调整顺序）。
 *
 * 通过条件（须同时满足）：
 * 0. 该站不在 excludedSites 拉黑清单内（17K小说网 / 书旗小说，C7 永久排除）；
 *    拉黑先于一切映射判断，pricing 为 free 也不复活。
 * 1. 该站须在规则表映射内（即 hiddenCosts 有对应条目）——未映射的站即使
 *    tag/pricing 相符也不进入；这是人工复核清单与永久排除令的落点。
 *    该门同时兑现「freemium 须有 hiddenCosts 条目」：映射条目与 hiddenCosts
 *    条目是同一张表，无条目的 freemium 站进不了映射，也就进不了结果。
 * 2. 计费档须在 filters.pricing 内（paid/unknown 剔除）。
 * 3. 计费档为 freemium 的站，其映射条目的复核档也须是 freemium（即注记
 *    描述的正是该站的免费增值形态）；复核档为 free 的站一旦 live 档变
 *    freemium，注记已不对版，同样剔除。当前映射 5 站复核档全为 free，
 *    故 freemium 站现阶段一律不进入结果；将来分层展示时先补条目再放行。
 * 4. 带「小说」tag 的站进入基础集；勾选公版书选项时，带「电子书」tag 的站
 *    另行进入扩展集（以外文公版经典为主，见文案常量）。
 * 5. Q2 勾了非公版书选项时，基础集里的站须命中至少一个所选 tagsAny（多选
 *    为 OR）；Q2 跳过或只勾公版书时，基础集不过滤 tags。
 */
export function filterQuizSites(candidates: QuizCandidateSite[], result: QuizResult): QuizCandidateSite[] {
  const allowedPricing = new Set(QUIZ_RULES.filters.pricing.map((v) => v.toLowerCase()))
  const baseTag = QUIZ_RULES.filters.tag
  const q2ById = new Map(QUIZ_RULES.q2Options.map((o) => [o.id, o]))
  const libraryOption = q2ById.get(QUIZ_LIBRARY_OPTION_ID)
  const libraryTags = new Set((libraryOption?.match.tagsAny ?? []).map((t) => t))
  const wantsLibrary = result.answers.q2.includes(QUIZ_LIBRARY_OPTION_ID)
  const tagFilter = new Set<string>()
  for (const id of result.answers.q2) {
    if (id === QUIZ_LIBRARY_OPTION_ID) continue
    const opt = q2ById.get(id)
    if (opt) for (const t of opt.match.tagsAny) tagFilter.add(t)
  }
  const out: QuizCandidateSite[] = []
  for (const site of candidates) {
    if (isQuizExcludedSite(site.id)) continue
    const note = getHiddenCost(site.id)
    if (!note) continue
    const pricing = site.pricing.trim().toLowerCase()
    if (!allowedPricing.has(pricing)) continue
    if (pricing === 'freemium' && note.pricing !== 'freemium') continue
    const tags = new Set(site.tags)
    const isLibrary = [...libraryTags].some((t) => tags.has(t))
    if (wantsLibrary && isLibrary) {
      out.push(site)
      continue
    }
    if (!tags.has(baseTag)) continue
    if (tagFilter.size > 0 && ![...tagFilter].some((t) => tags.has(t))) continue
    out.push(site)
  }
  return out
}

/**
 * 计费行日期：只认命中站的 updatedAt（记录更新时间），无值一律返回 null，
 * 调用方不得用别的日期冒充。返回文案固定为「记录更新于 YYYY-MM-DD」。
 */
export function formatPricingRecordDate(updatedAt: number | null | undefined): string | null {
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt <= 0) return null
  const d = new Date(updatedAt)
  if (Number.isNaN(d.getTime())) return null
  return `记录更新于 ${d.toISOString().slice(0, 10)}`
}

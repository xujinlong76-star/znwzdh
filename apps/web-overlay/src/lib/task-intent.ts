/**
 * 任务智能搜索单源词表（203 派单包单 A，承 143 规格）。
 *
 * 维护口径（唯一词表源，新增词只改本文件）：
 * - 只认明确词/形态：英文提示词必须整词命中（matchesHint），中文子串；
 *   置信不足返回 general/null，禁强行归类。
 * - 只调序不改召回：本模块只判定意图与给出任务词映射，不删结果、
 *   不自动启用任何分面过滤、不做同义词召回扩展。
 * - 映射表每行须有实查支撑（类目 slug 在 category-registry-snapshot、
 *   任务包 id 在 apps/api/src/ai-finder.ts SCENE_PACKS），行内 evidence
 *   注明出处，守卫 test/task-intent-spec.test.ts 校验 slug 存在；
 *   无支撑的词走 general 不编造，禁凭常识批量补词。
 * - 属性词（免费/免注册等）只判定为 transactional-attr，不呈现筛选
 *   chip、不自动过滤（121 标签校准未达 L2，203 §2.3 裁决取严）。
 * - 热词/零结果治理数据只作人工补词线索，不自动学习入表。
 *
 * 消费方：search-discovery-intent.ts（detectDiscoveryIntent 薄适配）、
 * zero-result-engines.ts（classifyTaskIntent 薄适配）；B/C 单任务入口卡
 * 将消费 classifyTaskIntentV2 的 mapping。
 */

export type TaskIntentKind =
  | 'navigational'
  | 'task'
  | 'topical'
  | 'transactional-attr'
  | 'video'
  | 'code'
  | 'general'

/** 零结果引擎调序用的旧三分类（适配口径，语义与旧实现逐例恰等）。 */
export type ZeroResultIntent = 'general' | 'video' | 'code'

export interface TaskTermMapping {
  /** 任务词（中文子串命中）。 */
  term: string
  /** 真实类目 slug，须存在于 category-registry-snapshot。 */
  categorySlug: string
  /**
   * 类目展示标签（snapshot legacyTitles 中含任务词的最长项，evidence 注出处）。
   * 单源进映射表：Spotlight 客户端为标签 import 整份 snapshot 会撑大全局 chunk。
   */
  categoryLabel: string
  /** 真实任务包 id（apps/api/src/ai-finder.ts SCENE_PACKS）。 */
  scenePackId: string
  /** 任务包标题（与 SCENE_PACKS title 一致，evidence 注出处）。 */
  scenePackTitle: string
  /** 任务包步骤标签（与 SCENE_PACKS steps[].label 一致，evidence 注出处）。 */
  scenePackSteps: readonly string[]
  /** 实查证据出处（文件+行号口径，基底 main 7e06955）。 */
  evidence: string
}

/**
 * 任务词→类目+任务包映射表。首批仅已实查支撑行：
 * - 考研/考公：类目 slug postgrad-and-study-abroad
 *   （category-registry-snapshot.ts:1118，legacyTitles 含
 *   「考研与出国留学/考研考公考编备考」）+ 任务包 exam-prep
 *   「考公考研」（apps/api/src/ai-finder.ts:416-417）。
 */
export const TASK_TERM_MAPPINGS: readonly TaskTermMapping[] = [
  {
    term: '考研',
    categorySlug: 'postgrad-and-study-abroad',
    categoryLabel: '考研考公考编备考',
    scenePackId: 'exam-prep',
    scenePackTitle: '考公考研',
    scenePackSteps: ['第一步：查公告与报名', '第二步：学系统课程', '第三步：刷题与模考'],
    evidence:
      'category-registry-snapshot.ts:1118 slug postgrad-and-study-abroad（legacyTitles 含考研与出国留学/考研考公考编备考）；ai-finder.ts:416-424 SCENE_PACKS id=exam-prep「考公考研」及三步 steps',
  },
  {
    term: '考公',
    categorySlug: 'postgrad-and-study-abroad',
    categoryLabel: '考研考公考编备考',
    scenePackId: 'exam-prep',
    scenePackTitle: '考公考研',
    scenePackSteps: ['第一步：查公告与报名', '第二步：学系统课程', '第三步：刷题与模考'],
    evidence:
      'category-registry-snapshot.ts:1118 slug postgrad-and-study-abroad（legacyTitles 含考研考公考编备考）；ai-finder.ts:416-424 SCENE_PACKS id=exam-prep「考公考研」及三步 steps',
  },
]

/** 视频/教程类提示词（原 zero-result-engines VIDEO_HINTS 迁入，逐词不变）。 */
const VIDEO_HINTS = ['视频', '教程', '短剧', '直播', '剪辑', 'video', 'tutorial']
/** 代码/开源类提示词（原 zero-result-engines CODE_HINTS 迁入，逐词不变）。 */
const CODE_HINTS = ['代码', '开源', 'github', 'api', 'sdk', '仓库', '编程', '开发工具', 'code', 'repo']
/** 中文任务需求句提示词（原 search-discovery-intent 任务句正则迁入，逐词不变）。 */
const TASK_SENTENCE_HINTS = [
  '我要',
  '帮我',
  '想找',
  '想做',
  '怎么',
  '如何',
  '有没有',
  '免费做',
  '在线做',
  '推荐一个',
  '什么网站',
  '用来做',
  '工具推荐',
]
/**
 * 属性词（分面标签词，search-page.ts free=免费/no_login=免注册）。
 * 只判定类别，不呈现过滤（121 未达 L2）。
 */
const ATTR_HINTS = ['免费', '免注册', 'free']

/**
 * 提示词命中：中文无词边界概念，保持子串；英文必须整词命中（允许复数 s），
 * 否则 capital/rapid 里的 api、annual report 里的 repo、decode 里的 code
 * 会把普通查询误判成代码意图（原 zero-result-engines 语义，逐字迁入）。
 * q 先转小写，hint 须为小写。
 */
export function matchesHint(q: string, hint: string): boolean {
  const lower = q.toLowerCase()
  if (!/^[a-z]+$/.test(hint)) return lower.includes(hint)
  return new RegExp(`(?<![a-z0-9])${hint}s?(?![a-z0-9])`).test(lower)
}

function hitsAny(q: string, hints: readonly string[]): boolean {
  return hints.some((h) => matchesHint(q, h))
}

/** 明显是 URL 或裸域名（不含空白，含合法点分顶级域）。原 discovery 判定迁入。 */
export function isDomainLikeQuery(raw: string): boolean {
  const q = raw.trim()
  return (
    /^https?:\/\//i.test(q) ||
    (!/\s/.test(q) && /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(q))
  )
}

/** 中文场景任务需求句（提示词或 ≥9 字中文长句）。原 discovery 判定迁入。 */
export function isTaskSentenceQuery(raw: string): boolean {
  const q = raw.trim()
  return (
    hitsAny(q, TASK_SENTENCE_HINTS) ||
    (q.length >= 9 && /[\u4e00-\u9fa5]/.test(q) && !q.includes('.'))
  )
}

/** 查任务词映射：子串命中取最长词；无支撑返回 null 不编造。 */
export function lookupTaskTermMapping(query: string): TaskTermMapping | null {
  const q = query.trim()
  if (!q) return null
  let best: TaskTermMapping | null = null
  for (const row of TASK_TERM_MAPPINGS) {
    if (q.includes(row.term) && (!best || row.term.length > best.term.length)) best = row
  }
  return best
}

/**
 * 零结果引擎调序意图：只认明确词，不猜；视频与代码同时命中时代码优先
 * （更具体）。与旧 zero-result-engines.classifyTaskIntent 逐例恰等。
 */
export function classifyZeroResultIntent(query: string): ZeroResultIntent {
  const q = query.trim().toLowerCase()
  if (!q) return 'general'
  if (hitsAny(q, CODE_HINTS)) return 'code'
  if (hitsAny(q, VIDEO_HINTS)) return 'video'
  return 'general'
}

/**
 * 发现模式提示意图：网址/域名 → similar（找相似），任务需求句 → ai
 * （AI 找站），其余 null。与旧 detectDiscoveryIntent 逐例恰等。
 */
export function classifyDiscoveryIntent(raw: string): 'ai' | 'similar' | null {
  const q = raw.trim()
  if (q.length < 3) return null
  if (isDomainLikeQuery(q)) return 'similar'
  if (isTaskSentenceQuery(q)) return 'ai'
  return null
}

export interface TaskIntentV2 {
  kind: TaskIntentKind
  /** 任务词映射（无支撑为 null）；kind=topical 时必有。 */
  mapping: TaskTermMapping | null
}

/**
 * 任务智能搜索意图判定（B/C 单任务卡消费）。优先级：
 * navigational（域名/URL，不抢精确结果）> topical（有映射的任务词）>
 * code > video（同零结果调序口径）> task（任务需求句）>
 * transactional-attr（属性词，只判定不呈现过滤）> general。
 * 只判定/调序，不改召回、不删结果。
 */
export function classifyTaskIntentV2(query: string): TaskIntentV2 {
  const q = query.trim()
  if (!q) return { kind: 'general', mapping: null }
  if (isDomainLikeQuery(q)) return { kind: 'navigational', mapping: null }
  const mapping = lookupTaskTermMapping(q)
  if (mapping) return { kind: 'topical', mapping }
  const zero = classifyZeroResultIntent(q)
  if (zero !== 'general') return { kind: zero, mapping: null }
  if (isTaskSentenceQuery(q)) return { kind: 'task', mapping: null }
  if (hitsAny(q, ATTR_HINTS)) return { kind: 'transactional-attr', mapping: null }
  return { kind: 'general', mapping: null }
}

export interface TaskEntryCard {
  term: string
  categorySlug: string
  categoryLabel: string
  scenePackId: string
  scenePackTitle: string
  steps: readonly string[]
}

/**
 * 精确本体判定（B/C 同口径）：标题与查询词恰等（trim+小写）才算本体；
 * 中文子串命中（如「考研帮」）是 keyword 级，不抑制任务卡。
 */
export function hasExactTitleMatch(
  query: string,
  titles: Iterable<string | null | undefined>,
): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return false
  for (const title of titles) {
    if (title?.trim().toLowerCase() === q) return true
  }
  return false
}

/**
 * 任务入口卡判定（203 单 B /search、单 C Spotlight 同口径）：仅有实查映射的任务词出卡；
 * navigational（域名/URL）与已有精确名称命中时不出卡，不抢首条精确结果；
 * 无支撑词（含属性词）返回 null，不编造、不呈现过滤 chip。
 */
export function resolveTaskEntryCard(
  query: string,
  options: { hasExactMatch?: boolean } = {},
): TaskEntryCard | null {
  if (options.hasExactMatch) return null
  const intent = classifyTaskIntentV2(query)
  if (intent.kind !== 'topical' || !intent.mapping) return null
  const m = intent.mapping
  return {
    term: m.term,
    categorySlug: m.categorySlug,
    categoryLabel: m.categoryLabel,
    scenePackId: m.scenePackId,
    scenePackTitle: m.scenePackTitle,
    steps: m.scenePackSteps,
  }
}

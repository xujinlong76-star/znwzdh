/**
 * 找站问卷 v1（P20 PoC）定向测试。
 *
 * 覆盖 W1 计划 12 用例：T1–T4 全跳过、T5–T7 规则过滤、T8 黑名单零出现、
 * T9 两句标注、T10 弱溯源注明、T11 入口契约（逻辑侧）、T12 分发不误触
 * （逻辑侧）；另加规则表 schema 与映射清单断言。
 *
 * T11/T12 的另一半（palette-actions 注册、handlePaletteAction 分发）在
 * W5 的 search-palette 侧测，这里只测问卷逻辑侧的契约：跳转地址形态固定、
 * 场景 id 固定、跳转目标恒为 /search。
 */
import { describe, expect, it } from 'vitest'

import {
  buildQuizResult,
  filterQuizSites,
  formatPricingRecordDate,
  getHiddenCost,
  isQuizExcludedSite,
  QUIZ_LIBRARY_OPTION_ID,
  QUIZ_MAX_Q3_SELECTIONS,
  QUIZ_RULES,
  QUIZ_SCENE_ID,
  quizResultHref,
  type QuizAnswers,
  type QuizCandidateSite,
} from '../src/lib/find-site-quiz'
import {
  QUIZ_BANNER_ROUGH_SCREEN,
  QUIZ_BANNER_RULE_MATCH,
  QUIZ_COPY,
  QUIZ_EBOOK_NOTE,
  QUIZ_EMPTY_TITLE,
  QUIZ_EMPTY_TONGREN_NOTE,
  QUIZ_EMPTY_YANQING_NOTE,
  QUIZ_HIDDEN_COST_PREFIX,
  QUIZ_PRICING_PROVENANCE,
} from '../src/lib/find-site-quiz-copy'
import quizRulesJson from '../src/lib/find-site-quiz-rules.json'

/** Tier A 5 站（W2 人工复核清单；id 与 navigation.json 一致）。 */
const TIER_A_IDS = [
  'nav-f98a0120c1d4', // 番茄小说
  'nav-71c0be21ab3e', // 七猫中文网
  'nav-508848075e00', // Project Gutenberg
  'nav-1f210e7486a2', // Internet Archive
  'nav-0227fcccf382', // Open Library
] as const

/** 绝不映射的站 id：Tier B freemium 4 站 + 永久排除 2 站。 */
const EXCLUDED_IDS = [
  'nav-5c19b7c118cb', // 起点中文网
  'nav-bad514336826', // 晋江文学城
  'nav-707afdb954d8', // 纵横中文网
  'nav-c250c4733925', // 飞卢小说网
  'nav-9b096de8b698', // 17K小说网（永久排除）
  'nav-a86aaf7153ec', // 书旗小说（永久排除）
] as const

/** 候选站夹具：live 值（tags/pricing）按 W2 核实的站表事实写。 */
const CANDIDATES: QuizCandidateSite[] = [
  { id: 'nav-f98a0120c1d4', tags: ['免费', '小说', '网文'], pricing: 'free' },
  { id: 'nav-71c0be21ab3e', tags: ['免费', '小说', '阅读'], pricing: 'free' },
  { id: 'nav-508848075e00', tags: ['免费', '电子书', '公共领域'], pricing: 'free' },
  { id: 'nav-1f210e7486a2', tags: ['免费', '电子书', '档案'], pricing: 'free' },
  { id: 'nav-0227fcccf382', tags: ['免费', '电子书', '借阅'], pricing: 'free' },
  { id: 'nav-5c19b7c118cb', tags: ['免费额度', '小说', '网文'], pricing: 'freemium' },
  { id: 'nav-bad514336826', tags: ['免费额度', '小说', '言情'], pricing: 'freemium' },
  { id: 'nav-707afdb954d8', tags: ['免费额度', '小说', '网文'], pricing: 'freemium' },
  { id: 'nav-c250c4733925', tags: ['免费额度', '小说', '同人'], pricing: 'freemium' },
  { id: 'nav-9b096de8b698', tags: ['免费额度', '小说', '网文'], pricing: 'freemium' },
  { id: 'nav-a86aaf7153ec', tags: ['免费', '小说', '阅读'], pricing: 'free' },
]

const ids = (sites: QuizCandidateSite[]): string[] => sites.map((s) => s.id)

function collectKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out)
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out.push(k)
      collectKeys(v, out)
    }
  }
  return out
}

describe('T1 Q1 跳过：按场景默认值走', () => {
  it('q1=null 时 tag 与 pricing 取默认，不抛错', () => {
    const r = buildQuizResult({ q1: null, q2: [], q3: [] })
    expect(r.tag).toBe('小说')
    expect(r.facets).toEqual({ pricing: ['free', 'freemium', 'open_source'] })
    expect(r.answers.q1).toBeNull()
  })

  it('q1 跳过记 q1-default，答了记 q1-free-novel', () => {
    expect(buildQuizResult({ q1: null, q2: [], q3: [] }).ruleIds).toContain('q1-default')
    expect(buildQuizResult({ q1: 'free-novel', q2: [], q3: [] }).ruleIds).toContain('q1-free-novel')
  })
})

describe('T2 Q2 跳过：不过滤 tags', () => {
  it('q2=[] 时 ruleIds 不含任何 q2-*，基础集不过滤', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: [], q3: [] })
    expect(r.ruleIds.filter((id) => id.startsWith('q2-'))).toEqual([])
    expect(ids(filterQuizSites(CANDIDATES, r))).toEqual(['nav-f98a0120c1d4', 'nav-71c0be21ab3e'])
  })
})

describe('T3 Q3 跳过：无高亮维度', () => {
  it('q3=[] 时 ruleIds 不含任何 q3-*，结果仍正常返回', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: [], q3: [] })
    expect(r.ruleIds.filter((id) => id.startsWith('q3-'))).toEqual([])
    expect(r.answers.q3).toEqual([])
    expect(r.tag).toBe('小说')
  })

  it('Q3 只接受规则表内的维度，未知 id 丢弃、重复去重', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: [], q3: ['pricing', 'bogus', 'pricing', 'maintenance'] })
    expect(r.answers.q3).toEqual(['pricing', 'maintenance'])
    expect(r.ruleIds).toEqual(['q1-free-novel', 'q3-pricing', 'q3-maintenance'])
  })
})

describe('T4 三题全跳过：等价于直接看全部免费小说站', () => {
  const allSkipped: QuizAnswers = { q1: null, q2: [], q3: [] }

  it('结果与只带默认过滤一致', () => {
    const r = buildQuizResult(allSkipped)
    expect(r.ruleIds).toEqual(['q1-default'])
    expect(ids(filterQuizSites(CANDIDATES, r))).toEqual(['nav-f98a0120c1d4', 'nav-71c0be21ab3e'])
  })

  it('跳转地址固定为 /search + tag + f_pricing + quiz 参数', () => {
    expect(quizResultHref(buildQuizResult(allSkipped))).toBe(
      '/search?tag=%E5%B0%8F%E8%AF%B4&f_pricing=free%2Cfreemium%2Copen_source&quiz=free-novel',
    )
  })

  it('buildQuizResult 不改输入数组', () => {
    const answers: QuizAnswers = { q1: 'free-novel', q2: ['wangwen'], q3: ['pricing'] }
    buildQuizResult(answers)
    expect(answers.q2).toEqual(['wangwen'])
    expect(answers.q3).toEqual(['pricing'])
  })
})

describe('T5 规则过滤：pricing', () => {
  const base = buildQuizResult({ q1: 'free-novel', q2: [], q3: [] })

  it('live 计费档为 paid/unknown 的映射站被剔除', () => {
    const drifted: QuizCandidateSite[] = [
      { id: 'nav-f98a0120c1d4', tags: ['免费', '小说', '网文'], pricing: 'paid' },
      { id: 'nav-71c0be21ab3e', tags: ['免费', '小说', '阅读'], pricing: 'unknown' },
    ]
    expect(filterQuizSites(drifted, base)).toEqual([])
  })

  it('free 与 open_source 保留', () => {
    const kept: QuizCandidateSite[] = [
      { id: 'nav-f98a0120c1d4', tags: ['免费', '小说', '网文'], pricing: 'free' },
      // live 档 open_source 同样在允许集内（复核档 free 不影响允许集判定）
      { id: 'nav-508848075e00', tags: ['免费', '电子书', '公共领域'], pricing: 'open_source' },
    ]
    expect(ids(filterQuizSites(kept, buildQuizResult({ q1: 'free-novel', q2: ['ebook'], q3: [] })))).toEqual([
      'nav-f98a0120c1d4',
      'nav-508848075e00',
    ])
  })

  it('命中站顺序沿用输入顺序，不调整', () => {
    const reversed = [...CANDIDATES].reverse()
    expect(ids(filterQuizSites(reversed, base))).toEqual(['nav-71c0be21ab3e', 'nav-f98a0120c1d4'])
  })
})

describe('T6 规则过滤：tags（Q2 多选为 OR）', () => {
  it('选言情时 Tier A 结果为空（言情站均为 freemium，未映射）', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: ['yanqing'], q3: [] })
    expect(filterQuizSites(CANDIDATES, r)).toEqual([])
  })

  it('选同人时 Tier A 结果为空', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: ['tongren'], q3: [] })
    expect(filterQuizSites(CANDIDATES, r)).toEqual([])
  })

  it('选网文时只留含网文 tag 的映射站', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: ['wangwen'], q3: [] })
    expect(ids(filterQuizSites(CANDIDATES, r))).toEqual(['nav-f98a0120c1d4'])
  })

  it('多选为 OR：命中至少一个即留', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: ['yanqing', 'wangwen'], q3: [] })
    expect(ids(filterQuizSites(CANDIDATES, r))).toEqual(['nav-f98a0120c1d4'])
  })

  it('选全本免费时留番茄与七猫（均含免费 tag）', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: ['free'], q3: [] })
    expect(ids(filterQuizSites(CANDIDATES, r))).toEqual(['nav-f98a0120c1d4', 'nav-71c0be21ab3e'])
  })

  it('选公版书时加进 3 个数字图书馆（扩展集），基础集不过滤', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: ['ebook'], q3: [] })
    expect(ids(filterQuizSites(CANDIDATES, r))).toEqual([...TIER_A_IDS])
  })

  it('公版书 + 言情：基础集按言情过滤为空，只留扩展集', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: ['ebook', 'yanqing'], q3: [] })
    expect(ids(filterQuizSites(CANDIDATES, r))).toEqual([
      'nav-508848075e00',
      'nav-1f210e7486a2',
      'nav-0227fcccf382',
    ])
  })
})

describe('T7 规则过滤：freemium 须有隐藏成本注记', () => {
  const base = buildQuizResult({ q1: 'free-novel', q2: [], q3: [] })

  it('freemium 且无映射条目的站一律剔除（起点/晋江/纵横/飞卢/17K）', () => {
    const out = filterQuizSites(CANDIDATES, base)
    for (const id of ['nav-5c19b7c118cb', 'nav-bad514336826', 'nav-707afdb954d8', 'nav-c250c4733925', 'nav-9b096de8b698']) {
      expect(ids(out)).not.toContain(id)
    }
  })

  it('映射站 live 档变 freemium 时也剔除（注记复核档为 free，已不对版）', () => {
    const drifted: QuizCandidateSite[] = [
      { id: 'nav-f98a0120c1d4', tags: ['免费', '小说', '网文'], pricing: 'freemium' },
    ]
    expect(filterQuizSites(drifted, base)).toEqual([])
  })

  it('永久排除的书旗即使 pricing 为 free 也不进入结果', () => {
    expect(ids(filterQuizSites(CANDIDATES, base))).not.toContain('nav-a86aaf7153ec')
  })
})

describe('T8 黑名单措辞零出现 + 规则表无打分字段', () => {
  // 本数组是扫描器自身的词表（唯一允许出现黑名单词的位置）；被扫描的
  // 文案常量与规则表 JSON 里不得出现其中任何一词（子串匹配）。
  const BANNED_WORDS = [
    '最好',
    '第一',
    '首选',
    '推荐',
    '最推荐',
    '最优',
    '最值得',
    '必备',
    '必看',
    '第一名',
    'Top1',
    '排名',
    '胜者',
    '胜出',
    '优选',
    '冠军',
    '完胜',
    '碾压',
    '强烈推荐',
    '不容错过',
    '闭眼选',
    '无脑选',
    'AI 推荐',
    '智能推荐',
    '为你精选',
    '猜你喜欢',
  ]

  it('文案常量逐值扫描：黑名单零命中', () => {
    const text = Object.values(QUIZ_COPY).join('\n')
    for (const word of BANNED_WORDS) expect(text).not.toContain(word)
  })

  it('规则表 JSON 全文扫描：黑名单零命中', () => {
    const text = JSON.stringify(quizRulesJson)
    for (const word of BANNED_WORDS) expect(text).not.toContain(word)
  })

  it('规则表顶层与嵌套均不含打分字段键', () => {
    const keys = collectKeys(quizRulesJson)
    for (const banned of ['score', 'weight', 'rank']) expect(keys).not.toContain(banned)
  })

  it('Q3 上限常量为 3（与文案“最多选 3 个”一致）', () => {
    expect(QUIZ_MAX_Q3_SELECTIONS).toBe(3)
  })
})

describe('T9 结果页两句标注存在', () => {
  it('两句必标文案逐字存在于文案常量', () => {
    expect(QUIZ_BANNER_ROUGH_SCREEN).toBe('粗筛、未逐站核实')
    expect(QUIZ_BANNER_RULE_MATCH).toBe('规则匹配，非 AI 生成')
    const text = Object.values(QUIZ_COPY).join('\n')
    expect(text).toContain('粗筛、未逐站核实')
    expect(text).toContain('规则匹配，非 AI 生成')
  })

  it('隐藏成本行前缀与空态文案存在', () => {
    expect(QUIZ_HIDDEN_COST_PREFIX).toBe('可能产生的费用：')
    expect(QUIZ_EMPTY_TITLE).toBe('该偏好下暂无完全免费的小说站。')
    expect(QUIZ_EMPTY_YANQING_NOTE).toContain('免费章节加付费章节')
    expect(QUIZ_EMPTY_TONGREN_NOTE).toContain('免费章节加付费章节')
    expect(QUIZ_EBOOK_NOTE).toBe('以外文公版经典为主，基本无中文网文连载。')
  })
})

describe('T10 pricing 弱溯源注明存在 + 无 updatedAt 不写日期', () => {
  it('横幅文案含弱溯源注明：日期写“记录更新于”，不写“核实于”', () => {
    expect(QUIZ_PRICING_PROVENANCE).toBe(
      '计费方式来自站点分面记录，记录更新于各站更新时间，非逐项核实时间；点进站详情看最新情况。',
    )
    expect(QUIZ_PRICING_PROVENANCE).toContain('记录更新于')
    expect(QUIZ_PRICING_PROVENANCE).not.toContain('核实于')
  })

  it('无 updatedAt 时不输出任何日期', () => {
    expect(formatPricingRecordDate(undefined)).toBeNull()
    expect(formatPricingRecordDate(null)).toBeNull()
    expect(formatPricingRecordDate(0)).toBeNull()
    expect(formatPricingRecordDate(Number.NaN)).toBeNull()
  })

  it('有 updatedAt 时只写“记录更新于”，不写核实', () => {
    const out = formatPricingRecordDate(Date.UTC(2026, 11, 3))
    expect(out).toBe('记录更新于 2026-12-03')
    expect(out).not.toContain('核实')
  })
})

describe('T11 入口契约（逻辑侧）：场景 id 与跳转地址固定', () => {
  it('场景 id 为 free-novel（W5 入口分发匹配用）', () => {
    expect(QUIZ_SCENE_ID).toBe('free-novel')
    expect(QUIZ_RULES.sceneId).toBe('free-novel')
    expect(QUIZ_LIBRARY_OPTION_ID).toBe('ebook')
  })

  it('跳转地址恒为 /search 问卷地址，含 quiz 参数', () => {
    const href = quizResultHref(buildQuizResult({ q1: 'free-novel', q2: ['wangwen'], q3: ['pricing'] }))
    expect(href.startsWith('/search?')).toBe(true)
    expect(href).toContain('quiz=free-novel')
    expect(href).toContain('tag=%E5%B0%8F%E8%AF%B4')
    expect(href).toContain('f_pricing=free%2Cfreemium%2Copen_source')
  })
})

describe('T12 分发不误触（逻辑侧）：跳转目标恒为 /search', () => {
  it('问卷跳转地址不含任何添加站点目标', () => {
    const href = quizResultHref(buildQuizResult({ q1: null, q2: [], q3: [] }))
    expect(href).not.toContain('add-site')
    expect(href).not.toBe('/search')
    expect(href.startsWith('/search?tag=')).toBe(true)
  })
})

describe('规则表 schema 与映射清单', () => {
  it('version/scene/filters 与 W1 锁定 schema 一致', () => {
    expect(QUIZ_RULES.version).toBe(1)
    expect(QUIZ_RULES.sceneId).toBe('free-novel')
    expect(QUIZ_RULES.sceneLabel).toBe('找免费小说站')
    expect(QUIZ_RULES.filters.tag).toBe('小说')
    expect(QUIZ_RULES.filters.pricing).toEqual(['free', 'freemium', 'open_source'])
    expect(QUIZ_RULES.filters.pricingNote).toContain('hiddenCosts')
  })

  it('Q2 选项 5 个，tagsAny 均非空，不提供无 tag 落点的题材选项', () => {
    expect(QUIZ_RULES.q2Options.map((o) => o.id)).toEqual(['free', 'wangwen', 'yanqing', 'tongren', 'ebook'])
    for (const opt of QUIZ_RULES.q2Options) {
      expect(opt.match.tagsAny.length).toBeGreaterThan(0)
      for (const tag of opt.match.tagsAny) expect(tag.length).toBeGreaterThan(0)
    }
    const text = JSON.stringify(QUIZ_RULES.q2Options)
    for (const noTag of ['玄幻', '都市', '武侠', '科幻']) expect(text).not.toContain(noTag)
  })

  it('Q3 选项维度均在 COMPARE_DIMENSIONS 的 7 个 key 内', () => {
    const dimensionKeys = ['pricing', 'price', 'platform', 'form', 'maintenance', 'note', 'migration']
    expect(QUIZ_RULES.q3Options.length).toBeGreaterThan(0)
    for (const opt of QUIZ_RULES.q3Options) {
      expect(dimensionKeys).toContain(opt.dimension)
      expect(opt.id).toBe(opt.dimension)
    }
  })

  it('hiddenCosts 恰为 Tier A 5 站，pricing 逐站为 free，与覆盖表核对一致', () => {
    expect(QUIZ_RULES.hiddenCosts.map((h) => h.siteId).sort()).toEqual([...TIER_A_IDS].sort())
    for (const h of QUIZ_RULES.hiddenCosts) {
      expect(h.pricing).toBe('free')
      expect(h.title.length).toBeGreaterThan(0)
      expect(h.label.length).toBeGreaterThan(0)
      expect(h.detail.length).toBeGreaterThan(0)
    }
    expect(getHiddenCost('nav-f98a0120c1d4')?.title).toBe('番茄小说')
    expect(getHiddenCost('nav-unknown')).toBeUndefined()
  })

  it('排除站不在映射内', () => {
    const mapped = new Set(QUIZ_RULES.hiddenCosts.map((h) => h.siteId))
    for (const id of EXCLUDED_IDS) expect(mapped.has(id)).toBe(false)
  })

  it('人工复核记录：14 站已查，付费墙误标 0', () => {
    expect(QUIZ_RULES.review.sitesChecked).toBe(14)
    expect(QUIZ_RULES.review.paywallMistakes).toBe(0)
    expect(QUIZ_RULES.review.reviewedAt).toBe('2026-12-03')
    expect(QUIZ_RULES.review.reviewedBy.length).toBeGreaterThan(0)
  })
})

describe('显式拉黑：17K小说网 / 书旗小说（C7 永久排除）', () => {
  it('规则表 excludedSites 恰为这两站，id 与标题与站表一致', () => {
    expect(QUIZ_RULES.excludedSites.map((e) => e.siteId).sort()).toEqual([
      'nav-9b096de8b698',
      'nav-a86aaf7153ec',
    ])
    expect(QUIZ_RULES.excludedSites.find((e) => e.siteId === 'nav-9b096de8b698')?.title).toBe('17K小说网')
    expect(QUIZ_RULES.excludedSites.find((e) => e.siteId === 'nav-a86aaf7153ec')?.title).toBe('书旗小说')
    for (const e of QUIZ_RULES.excludedSites) expect(e.reason).toContain('C7')
  })

  it('isQuizExcludedSite 只对这两站返回 true', () => {
    expect(isQuizExcludedSite('nav-9b096de8b698')).toBe(true)
    expect(isQuizExcludedSite('nav-a86aaf7153ec')).toBe(true)
    for (const id of TIER_A_IDS) expect(isQuizExcludedSite(id)).toBe(false)
  })

  it('拉黑先于映射：带小说 tag 且 pricing 为 free 的书旗仍被剔除', () => {
    const r = buildQuizResult({ q1: 'free-novel', q2: [], q3: [] })
    expect(ids(filterQuizSites(CANDIDATES, r))).not.toContain('nav-a86aaf7153ec')
    expect(ids(filterQuizSites(CANDIDATES, r))).not.toContain('nav-9b096de8b698')
  })
})

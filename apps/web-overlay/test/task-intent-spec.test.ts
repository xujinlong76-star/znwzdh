/**
 * 任务智能搜索单 A 守卫（203 派单包 §2.2/§3，承 143 规格）。
 *
 * 旧错（现 main 7e06955 实查）：意图词表碎片三处——
 * search-discovery-intent.ts 自有任务句正则、zero-result-engines.ts 自有
 * VIDEO/CODE_HINTS、apps/api ai-finder「考公考研」任务包无联动；
 * 无单源 task-intent.ts、无任务词→类目映射。
 *
 * 本守卫锁：①词表只在 task-intent.ts 一处定义，两适配文件只薄适配；
 * ②首批映射仅考研/考公（每行证据、slug 存在于 registry snapshot），
 * 无支撑词 general 且无映射，不编造；③两适配逐例恰等旧行为不回退
 * （含 capital/rapid/decode 整词防误判）；④只判定不呈现过滤——
 * 属性词只归 transactional-attr 类别，不产生映射、不自动过滤。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { CATEGORY_REGISTRY_SNAPSHOT } from '../src/lib/category-registry-snapshot'
import { detectDiscoveryIntent } from '../src/lib/search-discovery-intent'
import {
  TASK_TERM_MAPPINGS,
  classifyTaskIntentV2,
  lookupTaskTermMapping,
  matchesHint,
} from '../src/lib/task-intent'
import { buildZeroResultEngines, classifyTaskIntent } from '../src/lib/zero-result-engines'

const root = join(__dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

describe('单源词表：只 task-intent.ts 一处定义', () => {
  it('两适配文件 import 自 task-intent 且无自有词表', () => {
    const discovery = read('src/lib/search-discovery-intent.ts')
    const zero = read('src/lib/zero-result-engines.ts')
    expect(discovery).toContain("from './task-intent'")
    expect(zero).toContain("from './task-intent'")
    // 旧碎片词表不得留在适配文件（任务句备选词 / HINTS 数组）。
    for (const src of [discovery, zero]) {
      expect(src).not.toMatch(/VIDEO_HINTS|CODE_HINTS/)
      expect(src).not.toContain('推荐一个')
      expect(src).not.toContain('工具推荐')
    }
    expect(zero).not.toContain("'短剧'")
    expect(zero).not.toContain("'开发工具'")
  })
})

describe('任务词映射：首批仅考研/考公，每行有证据', () => {
  it('考研/考公 → topical + 类目 slug + 任务包 exam-prep', () => {
    for (const q of ['考研', '考公']) {
      const r = classifyTaskIntentV2(q)
      expect(r.kind).toBe('topical')
      expect(r.mapping?.term).toBe(q)
      expect(r.mapping?.categorySlug).toBe('postgrad-and-study-abroad')
      expect(r.mapping?.scenePackId).toBe('exam-prep')
    }
    // 任务句里含映射词仍给映射（B 单任务卡消费），不丢。
    expect(lookupTaskTermMapping('我要准备考研网课')?.categorySlug).toBe(
      'postgrad-and-study-abroad',
    )
  })

  it('映射表每行 slug 存在于 registry snapshot 且证据非空', () => {
    const slugs = new Set(CATEGORY_REGISTRY_SNAPSHOT.map((e) => e.slug))
    expect(TASK_TERM_MAPPINGS.length).toBeGreaterThan(0)
    for (const row of TASK_TERM_MAPPINGS) {
      expect(slugs.has(row.categorySlug)).toBe(true)
      expect(row.evidence.length).toBeGreaterThan(0)
      expect(row.scenePackId.length).toBeGreaterThan(0)
    }
    // 首批只收已实查支撑行，禁凭常识批量补词。
    expect(TASK_TERM_MAPPINGS.map((r) => r.term).sort()).toEqual(['考公', '考研'])
  })

  it('无支撑词 general 且无映射，不编造', () => {
    const r = classifyTaskIntentV2('火星移民')
    expect(r.kind).toBe('general')
    expect(r.mapping).toBeNull()
    expect(lookupTaskTermMapping('火星移民')).toBeNull()
    expect(classifyTaskIntentV2('').kind).toBe('general')
    expect(classifyTaskIntentV2('   ').mapping).toBeNull()
  })
})

describe('classifyTaskIntentV2 类别判定（只判定/调序，不改召回）', () => {
  it('域名/URL → navigational，不抢任务卡', () => {
    expect(classifyTaskIntentV2('github.com').kind).toBe('navigational')
    expect(classifyTaskIntentV2('https://www.douban.com/movie').kind).toBe('navigational')
  })

  it('任务句 → task；视频/代码词 → video/code（代码优先同旧口径）', () => {
    expect(classifyTaskIntentV2('我要免费做 PPT').kind).toBe('task')
    expect(classifyTaskIntentV2('视频剪辑教程').kind).toBe('video')
    expect(classifyTaskIntentV2('开源代码仓库').kind).toBe('code')
    expect(classifyTaskIntentV2('视频代码教程').kind).toBe('code')
  })

  it('属性词只归 transactional-attr，不产生映射（121 未达 L2 不呈现过滤）', () => {
    const r = classifyTaskIntentV2('免费免注册')
    expect(r.kind).toBe('transactional-attr')
    expect(r.mapping).toBeNull()
  })

  it('matchesHint 英文整词防误判语义不变', () => {
    expect(matchesHint('capital city', 'api')).toBe(false)
    expect(matchesHint('rapid transit', 'api')).toBe(false)
    expect(matchesHint('decode unicode', 'code')).toBe(false)
    expect(matchesHint('api 文档', 'api')).toBe(true)
    expect(matchesHint('视频教程', '教程')).toBe(true)
  })
})

describe('适配逐例恰等旧行为（不回退）', () => {
  it('classifyTaskIntent（zero 适配）video/code/general 逐例恰等', () => {
    const cases: Array<[string, string]> = [
      ['剪映视频教程', 'video'],
      ['开源 OCR 代码库', 'code'],
      ['免费中文免注册绘图', 'general'],
      ['capital city travel', 'general'],
      ['rapid transit map', 'general'],
      ['annual report template', 'general'],
      ['decode unicode online', 'general'],
      ['videography basics', 'general'],
      ['api 文档', 'code'],
      ['视频代码', 'code'],
      ['', 'general'],
      ['考研', 'general'],
    ]
    for (const [q, want] of cases) expect(classifyTaskIntent(q)).toBe(want)
    // 引擎序只调序不删：八引擎集合不变。
    expect(buildZeroResultEngines('视频教程').map((e) => e.id).sort()).toEqual(
      buildZeroResultEngines('考研').map((e) => e.id).sort(),
    )
    expect(buildZeroResultEngines('视频教程')[0].id).toBe('bilibili')
  })

  it('detectDiscoveryIntent（discovery 适配）ai/similar/null 逐例恰等', () => {
    const cases: Array<[string, string | null]> = [
      ['github.com', 'similar'],
      ['https://www.douban.com/movie', 'similar'],
      ['figma.com', 'similar'],
      ['notion.so', 'similar'],
      ['我要做一份免费 PPT', 'ai'],
      ['帮我找在线剪视频的网站', 'ai'],
      ['有没有免费好用的思维导图工具', 'ai'],
      ['这是一个比较长的中文需求描述句', 'ai'],
      ['', null],
      ['AI', null],
      ['考研', null],
      ['Gemini', null],
    ]
    for (const [q, want] of cases) expect(detectDiscoveryIntent(q)).toBe(want)
  })
})

/**
 * 基线双份差值守卫（线200 §2.1 无条件先行切片，2026-12-25）。
 *
 * navigation.json（现行导航树）与 navigation-default.json（独立默认模板，
 * 回退/基线用）不是镜像：default 不随补站同步更新，两份条数差是已知
 * 基线差（@898b606c 实算 1649 vs 1635，总差 14）。本守卫钉住总差与
 * 逐根差值快照，防止两份数据无声漂移（误覆盖 default、漏同步、误删
 * 条目都会让差值变样）。差值确需变化时：显式更新下方快照，并在提交
 * 说明里写清原因；禁止用 navigation.json 覆盖 navigation-default.json
 * 来「消差」。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const OVERLAY_ROOT = resolve(HERE, '..')

interface NavRoot {
  id: string
  subCategories?: Array<{ items?: unknown[] }>
}

function loadRoots(rel: string): NavRoot[] {
  const raw = JSON.parse(readFileSync(resolve(OVERLAY_ROOT, rel), 'utf8')) as {
    navigationItems: NavRoot[]
  }
  return raw.navigationItems
}

function countRootSites(root: NavRoot): number {
  return (root.subCategories ?? []).reduce(
    (sum, sub) => sum + (sub.items?.length ?? 0),
    0,
  )
}

/**
 * 逐根差值快照（navigation.json 条数 − navigation-default.json 条数）。
 * @898b606c 实算：总差 14，集中在消费生活 +7、资讯媒体 +5、
 * AI 工具 +1、金融财经 +1，其余根两份一致。
 */
const EXPECTED_PER_ROOT_DIFF: Record<string, number> = {
  'reg-ai-tools': 1,
  'reg-backend-and-cloud': 0,
  'reg-developer-resources': 0,
  'reg-frontend-development': 0,
  'reg-design-and-creative': 0,
  'reg-office-productivity': 0,
  'reg-learning-growth': 0,
  'reg-news-and-media': 5,
  'reg-jobs-and-career': 0,
  'reg-entertainment': 0,
  'reg-content-creation': 0,
  'reg-consumer-life': 7,
  'reg-finance-and-investing': 1,
  'reg-short-drama': 0,
}

const EXPECTED_TOTAL_DIFF = 14

describe('navigation 基线双份差值守卫', () => {
  const navRoots = loadRoots('src/navsphere/content/navigation.json')
  const defaultRoots = loadRoots('src/navsphere/content/navigation-default.json')

  it('两份根 id 集合一致（default 不是残缺模板）', () => {
    expect(navRoots.map((r) => r.id).sort()).toEqual(
      defaultRoots.map((r) => r.id).sort(),
    )
  })

  it('逐根差值与快照一致', () => {
    const defaultById = new Map(defaultRoots.map((r) => [r.id, r]))
    const actual: Record<string, number> = {}
    for (const root of navRoots) {
      const fallback = defaultById.get(root.id)
      actual[root.id] =
        countRootSites(root) - (fallback ? countRootSites(fallback) : 0)
    }
    expect(actual).toEqual(EXPECTED_PER_ROOT_DIFF)
  })

  it('总差钉 14 条', () => {
    const navTotal = navRoots.reduce((s, r) => s + countRootSites(r), 0)
    const defaultTotal = defaultRoots.reduce((s, r) => s + countRootSites(r), 0)
    expect(navTotal - defaultTotal).toBe(EXPECTED_TOTAL_DIFF)
  })
})

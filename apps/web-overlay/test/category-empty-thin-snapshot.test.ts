import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isCountableSiteItem } from '../src/lib/site-counts'

/**
 * 空/薄叶快照守卫（线350 切片②，136§3.3 / 264§4② / 305订正3）。
 *
 * 只钉 navigation.json 真数据的空叶 id 集合 + 薄叶 id=条数映射 +
 * 113 叶 / 14 根，不做呈现滤除断言（sidebar/navigation-content 归
 * card-menu 与 PR1 主体，本切片不触）。
 *
 * 计数口径：countable 口径（isCountableSiteItem，enabled 且
 * status 缺失/null/active，与 sitemap 切片①同源）；当前真数据
 * raw=countable，未来 status 入树时口径自动跟随。
 *
 * 设计内红：千问 UNMAPPED6 等站级映射改条数时本守卫与 218 基线
 * 差值守卫会红，须显式更新下方快照并在 PR 里说明，不得放宽断言凑绿。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

interface NavNode {
  id: string
  items?: unknown[]
  subCategories?: NavNode[]
}

/** 叶 = subCategories 为空的节点；返回 id -> countable 条数（helper 只在本测试内）。 */
function leafCounts(roots: NavNode[]): Map<string, number> {
  const out = new Map<string, number>()
  const walk = (node: NavNode) => {
    const subs = node.subCategories ?? []
    if (subs.length === 0) {
      const items = Array.isArray(node.items) ? node.items : []
      out.set(node.id, items.filter((item) => isCountableSiteItem(item)).length)
      return
    }
    for (const sub of subs) walk(sub)
  }
  for (const root of roots) walk(root)
  return out
}

function loadRoots(): NavNode[] {
  const raw = readFileSync(
    resolve(HERE, '..', 'src', 'navsphere', 'content', 'navigation.json'),
    'utf8',
  )
  const data = JSON.parse(raw) as { navigationItems: NavNode[] }
  return data.navigationItems
}

/** 空叶（countable=0）id 集合快照：4 个，钉集合不只钉总数（防空叶换人）。 */
const EMPTY_LEAF_IDS = [
  'reg-ai-hardware-and-embodied',
  'reg-ai-ppt',
  'reg-ai-safety-and-alignment',
  'reg-mcp-ecosystem',
].sort()

/** 薄叶（1–4 站）id=条数映射快照：44 条全列（防两叶互换条数、总数不变漏检）。 */
const THIN_LEAF_COUNTS: Record<string, number> = {
  'reg-academic-community': 1,
  'reg-cinema-ticketing': 1,
  'reg-cloud-drives-and-transfer': 4,
  'reg-code-review': 2,
  'reg-coding-utilities': 1,
  'reg-core-frameworks': 4,
  'reg-cross-border-ecommerce': 3,
  'reg-cross-border-shopping': 3,
  'reg-css-and-styling': 1,
  'reg-executive-search': 1,
  'reg-food-and-dining': 4,
  'reg-frontend-testing': 1,
  'reg-game-platforms': 2,
  'reg-general-search': 3,
  'reg-healthcare': 1,
  'reg-inference-and-deployment': 4,
  'reg-instant-messaging': 2,
  'reg-interview-prep': 4,
  'reg-learning-paths': 4,
  'reg-local-services': 4,
  'reg-music': 3,
  'reg-observability-and-monitoring': 2,
  'reg-office-suites': 1,
  'reg-official-releases': 2,
  'reg-payments-and-wallets': 2,
  'reg-playgrounds': 1,
  'reg-podcast-and-audiobooks': 1,
  'reg-professional-design-software': 2,
  'reg-professional-networking': 2,
  'reg-project-and-dev-management': 2,
  'reg-qa-communities': 4,
  'reg-question-banks': 4,
  'reg-research-management': 1,
  'reg-secondhand-market': 1,
  'reg-securities-and-quotes': 2,
  'reg-short-drama-distribute': 4,
  'reg-short-video': 2,
  'reg-sports-and-outdoor': 1,
  'reg-store-building': 4,
  'reg-tasks-and-todo': 3,
  'reg-tech-hiring': 4,
  'reg-vector-db-and-rag': 3,
  'reg-video-editing': 1,
  'reg-writing-and-layout': 1,
}

describe('空/薄叶快照守卫（navigation.json 真数据，countable 口径）', () => {
  it('14 根 / 113 叶钉死', () => {
    const roots = loadRoots()
    expect(roots).toHaveLength(14)
    expect(leafCounts(roots).size).toBe(113)
  })

  it('空叶 id 集合与快照一致（4 个）', () => {
    const counts = leafCounts(loadRoots())
    const empty = [...counts.entries()]
      .filter(([, n]) => n === 0)
      .map(([id]) => id)
      .sort()
    expect(empty).toEqual(EMPTY_LEAF_IDS)
  })

  it('薄叶 id=条数映射与快照一致（44 条全列）', () => {
    const counts = leafCounts(loadRoots())
    const thin = Object.fromEntries(
      [...counts.entries()].filter(([, n]) => n >= 1 && n <= 4),
    )
    expect(thin).toEqual(THIN_LEAF_COUNTS)
  })
})

/**
 * 203 派单包单 C 守卫：Spotlight 同任务入口卡（叠 231 单 B）。
 * 总律：复用 B 组件/纯函数，只调序不改召回——Spotlight 展示集合
 * （rankSearchHits.ordered）与 related 分组口径不变，卡只是结果上方
 * 的入口；navigational / 标题恰等本体无卡口径与 B 一致；触控 ≥44px；
 * 关闭态仅会话内不落库；不做属性 chips（121 未达 L2）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { HubSearchHit } from '../src/lib/navhub-api/types'
import { groupSearchHitsForDisplay, rankSearchHits } from '../src/lib/search-rerank'
import { hasExactTitleMatch, resolveTaskEntryCard } from '../src/lib/task-intent'

function hit(
  title: string,
  channels: string[],
  overrides: Partial<HubSearchHit> = {},
): HubSearchHit {
  const contributions: Record<string, { rank: number; value: number }> = {}
  channels.forEach((c, i) => {
    contributions[c] = { rank: i + 1, value: 0.02 }
  })
  return {
    siteId: `site-${title}`,
    score: 0.02,
    contributions,
    site: {
      id: `site-${title}`,
      title,
      url: `https://example.com/${encodeURIComponent(title)}`,
      status: 'active',
    } as unknown as HubSearchHit['site'],
    ...overrides,
  }
}

const ids = (hits: HubSearchHit[]) => hits.map((h) => h.siteId)

describe('单 C Spotlight 任务卡判定（与 B 同口径）', () => {
  it('考研查询出卡：类目 slug/标签 + 任务包 + 步骤与 B 一致', () => {
    const card = resolveTaskEntryCard('考研', {
      hasExactMatch: hasExactTitleMatch('考研', ['考研帮', '网课平台']),
    })
    expect(card?.term).toBe('考研')
    expect(card?.categorySlug).toBe('postgrad-and-study-abroad')
    // B 在 /search 由 snapshot legacyTitles 派生的标签，C 单源进映射表，
    // Spotlight 客户端不得为标签 import 整份 category-registry-snapshot。
    expect(card?.categoryLabel).toBe('考研考公考编备考')
    expect(card?.scenePackId).toBe('exam-prep')
    expect(card?.steps.length).toBeGreaterThan(0)
    expect(resolveTaskEntryCard('我要考公')?.categoryLabel).toBe('考研考公考编备考')
  })

  it('精确本体（标题恰等）无卡；中文子串命中不抑制', () => {
    expect(hasExactTitleMatch('考研', ['考研'])).toBe(true)
    expect(hasExactTitleMatch(' 考研 ', ['考研'])).toBe(true)
    expect(hasExactTitleMatch('Gemini', ['gemini'])).toBe(true)
    expect(hasExactTitleMatch('考研', ['考研帮'])).toBe(false)
    expect(hasExactTitleMatch('考研', [null, undefined, ''])).toBe(false)
    expect(
      resolveTaskEntryCard('考研', {
        hasExactMatch: hasExactTitleMatch('考研', ['考研']),
      }),
    ).toBeNull()
  })

  it('navigational / 无支撑词 / 属性词无卡', () => {
    expect(resolveTaskEntryCard('github.com')).toBeNull()
    expect(resolveTaskEntryCard('火星移民')).toBeNull()
    expect(resolveTaskEntryCard('我要免费做 PPT')).toBeNull()
    expect(resolveTaskEntryCard('')).toBeNull()
  })
})

describe('单 C 展示集合恰等：related 口径与 omnibar 一致', () => {
  it('有强匹配时 group 与 rank 的 related 恰等，group 仅多 broken 尾组', () => {
    const hits = [
      hit('语义近邻站', ['semantic']),
      hit('考研网课', ['fts']),
      hit('考研帮', ['exact']),
      {
        ...hit('考研旧站', ['fts']),
        site: { ...hit('考研旧站', ['fts']).site!, status: 'broken' } as HubSearchHit['site'],
      },
    ]
    const ranked = rankSearchHits(hits, '考研')
    const grouped = groupSearchHitsForDisplay(hits, '考研')
    expect(ids(grouped.related)).toEqual(ids(ranked.related))
    expect(ids(grouped.exact)).toEqual(ids(ranked.exact))
    expect(ids(grouped.keyword)).toEqual(ids(ranked.keyword))
    // Spotlight 现展示集合 = ranked.ordered（broken 不进建议列表）；
    // 卡接入不得把 group.ordered 换进来复活 broken 改召回。
    expect(ids(grouped.ordered)).toEqual([...ids(ranked.ordered), 'site-考研旧站'])
  })

  it('semanticOnly 全组：Spotlight 仍真空态（ordered 空），不被卡/分组吞改', () => {
    const hits = [hit('近邻甲', ['semantic']), hit('近邻乙', ['semantic'])]
    const ranked = rankSearchHits(hits, '火星移民')
    expect(ranked.ordered).toEqual([])
    expect(ids(ranked.related)).toEqual(ids(hits))
  })
})

describe('单 C Spotlight 接入（源码守卫）', () => {
  const src = readFileSync(
    join(process.cwd(), 'apps/web-overlay/src/components/search/spotlight-presentation.tsx'),
    'utf8',
  )
  const cardSrc = readFileSync(
    join(process.cwd(), 'apps/web-overlay/src/components/search/task-entry-card.tsx'),
    'utf8',
  )

  it('复用 B 组件与纯函数：TaskEntryCard + resolveTaskEntryCard + 标题恰等', () => {
    expect(src).toContain("from '@/components/search/task-entry-card'")
    expect(src).toContain('resolveTaskEntryCard')
    expect(src).toContain('hasExactTitleMatch')
    expect(src).toContain('categoryHref(taskCard.categorySlug)')
    expect(src).toContain('/scenes/')
    // 不为类目标签把整份注册表快照拉进全局 Spotlight chunk
    expect(src).not.toContain('category-registry-snapshot')
  })

  it('检索失败 / 快捷链接命中时不出卡；零结果照常出卡不遮挡出口', () => {
    expect(src).toContain('!sitesUnavailable')
    expect(src).toContain('!quicklinkActive')
    // 卡在结果列表之前渲染，零结果区（引擎出口）保留在后
    expect(src.indexOf('<TaskEntryCard')).toBeGreaterThan(-1)
    expect(src.indexOf('<TaskEntryCard')).toBeLessThan(src.indexOf('<SpotlightResults'))
    expect(src).toContain('buildZeroResultEngines')
  })

  it('展示集合不变：displayHits/related 原样传 SpotlightResults', () => {
    expect(src).toContain('displayHits={displayHits}')
    expect(src).toContain('relatedStartIndex={relatedStartIndex}')
    expect(src).toContain('relatedCount={rankedHits.related.length}')
  })

  it('触控 ≥44px（min-h-11）+ 关闭 aria + 会话内不落库 + 无属性 chips', () => {
    expect(cardSrc).toContain('关闭任务入口卡')
    expect(cardSrc.match(/min-h-11/g)?.length ?? 0).toBeGreaterThanOrEqual(3)
    expect(cardSrc).not.toContain('localStorage')
    expect(cardSrc).not.toContain('sessionStorage')
    expect(cardSrc).not.toContain('免注册')
    // 换任务词重新出卡（关闭态按 term 会话内保留），点卡链接关浮层
    expect(src).toContain('key={taskCard.term}')
    expect(src).toContain('onNavigate={() => setOpen(false)}')
  })
})

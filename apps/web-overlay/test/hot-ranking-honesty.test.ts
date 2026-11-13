/**
 * /hot 排名诚实红线：访问量没积累出来时，不许把默认顺序画成热度榜。
 *
 * 背景（2026-11-13 实测 /api/rank/trending）：30 条里最高仅 Cursor 4 次，
 * 25 条为 0——名次几乎是默认顺序，画成 🥇🥈🥉 榜就是假排名。
 * 口径见 src/lib/hot-ranking.ts：榜首 ≥10 次且 ≥5 站有量才算积累，
 * 未积累时 trending 只按默认顺序展示为「精选站点」，不画名次与热度；
 * 新品榜本就是按收录时间排，任何时候都不画名次与热度。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  hasAccumulatedHeat,
  MIN_RANKED_SITES_FOR_RANKING,
  MIN_TOP_VISITS_FOR_RANKING,
} from '../src/lib/hot-ranking'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('hasAccumulatedHeat', () => {
  it('当前实测数据（最高 4 次、25 条为 0）判定为未积累', () => {
    const sites = [
      { visitCount: 4 },
      { visitCount: 2 },
      { visitCount: 1 },
      { visitCount: 1 },
      { visitCount: 1 },
      ...Array.from({ length: 25 }, () => ({ visitCount: 0 })),
    ]
    expect(hasAccumulatedHeat(sites)).toBe(false)
  })

  it('榜首 ≥10 且 ≥5 站有访问量才算积累', () => {
    expect(
      hasAccumulatedHeat([
        { visitCount: 10 },
        { visitCount: 5 },
        { visitCount: 3 },
        { visitCount: 2 },
        { visitCount: 1 },
      ]),
    ).toBe(true)
    // 只有一家有量，排不出榜
    expect(hasAccumulatedHeat([{ visitCount: 100 }])).toBe(false)
    // 榜首未到 10 次
    expect(
      hasAccumulatedHeat([
        { visitCount: 9 },
        { visitCount: 9 },
        { visitCount: 9 },
        { visitCount: 9 },
        { visitCount: 9 },
      ]),
    ).toBe(false)
    expect(hasAccumulatedHeat([])).toBe(false)
    expect(hasAccumulatedHeat([{ visitCount: null }, { visitCount: undefined }])).toBe(false)
  })

  it('门槛是显式常量（改动门槛必须同步改测试）', () => {
    expect(MIN_TOP_VISITS_FOR_RANKING).toBe(10)
    expect(MIN_RANKED_SITES_FOR_RANKING).toBe(5)
  })
})

describe('/hot 源码守卫', () => {
  const view = read('src/app/hot/hot-view.tsx')

  it('排名形态只在积累后出现，未积累时是精选站点', () => {
    expect(view).toContain('hasAccumulatedHeat(trending)')
    expect(view).toContain('精选站点')
    expect(view).toContain('默认顺序')
    expect(view).toContain('showRank')
  })

  it('新品榜永不画排名徽标与热度', () => {
    expect(view).toContain('renderList(filteredFresh, false)')
  })

  it('热度数只在排名形态下画', () => {
    expect(view).toMatch(/showRank && typeof site\.visitCount/)
  })

  it('未积累时页头不自称按访问量排序', () => {
    expect(view).not.toContain('按站点访问量排序展示已收录资源。当前访问量统计尚未积累')
    expect(view).toContain('数据积累后将按真实访问量排行')
  })
})

describe('/hot metadata 守卫', () => {
  it('搜索摘要与页内口径一致，未积累时不自称按热度排序', () => {
    const page = read('src/app/hot/page.tsx')
    expect(page).toContain('hasAccumulatedHeat(trending)')
    expect(page).toContain('访问量统计尚未积累，按默认顺序展示已收录站点')
  })

  it('未积累时标题不叫今日热榜（走查 A4：页内已自认无流量，标题须同口径）', () => {
    const page = read('src/app/hot/page.tsx')
    expect(page).toContain("const title = ranked ? '今日热榜' : '精选站点'")
    expect(page).toContain("hasAccumulatedHeat(trending) ? '今日热榜' : '精选站点'")
  })
})

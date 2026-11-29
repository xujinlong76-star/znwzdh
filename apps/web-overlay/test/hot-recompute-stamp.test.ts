import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * /hot 全网热榜「真实更新时间」戳（2026-11-29 真实热榜轮）。
 *
 * 旧口径已退役：trending 页签的数据源从站内排行（/api/rank/trending）
 * 切为全网平台热榜（/api/hotlist），站内排行重算时刻 recomputedAt
 * 不再取、不再透传、不再显示——热榜的时间戳改为中枢抓取时刻
 * generatedAt（每源另有 fetchedAt 副行）。
 *
 * 锁住四件事：
 * 1. 服务端 page.tsx 取 loadHotlist 并把整榜透传给 HotView；
 * 2. HotView 页眉显示「更新于 HH:mm · X 分钟前更新」（带真实更新时间，
 *    不写「刚刚更新」糊弄）；generatedAt 为 null 时不显示、不编造；
 * 3. 龄超 60 分钟显示「数据可能不是最新」提示条；
 * 4. 客户端重试与 30 秒轮询走 fetchHotlist，整榜一起换（含 generatedAt）。
 *
 * 诚实边界（与 hot-report-click.test.ts 同口径）：本仓库 vitest 是 node
 * 环境，无 jsdom / @testing-library/react，直接 import .tsx 渲染点按
 * 做不到；本文件钉住「接线都在、条件正确」，真实的渲染由 Playwright
 * e2e / 真机复核覆盖。
 */

const HOT_VIEW = join(import.meta.dirname, '..', 'src', 'app', 'hot', 'hot-view.tsx')
const HOT_PAGE = join(import.meta.dirname, '..', 'src', 'app', 'hot', 'page.tsx')
const view = readFileSync(HOT_VIEW, 'utf8')
const page = readFileSync(HOT_PAGE, 'utf8')

/** 去掉注释再断言文案：历史说明注释里可以提旧口径，渲染文案里不行。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"\\])\/\/.*$/gm, '$1')
}

describe('/hot 全网热榜更新时间戳接线', () => {
  it('page.tsx：loadHot 取 loadHotlist 并透传给 HotView，revalidate 对齐 300', () => {
    expect(page).toContain('loadHotlist()')
    expect(page).toContain('initialHotlist={hotlist}')
    expect(page).toMatch(/export const revalidate = 300/)
  })

  it('HotView 声明 initialHotlist 可选 prop，null = 中枢不可达（失败，不是空）', () => {
    expect(view).toContain('initialHotlist?: HubHotlist | null')
    expect(view).toContain('const [hotlist, setHotlist] = useState<HubHotlist | null>(initialHotlist)')
  })

  it('时间戳只在热榜语境显示：页眉「更新于 HH:mm · X 分钟前更新」，generatedAt 为 null 时不显示', () => {
    expect(view).toContain('更新于 {hotlistGeneratedClock}')
    expect(view).toContain("hotlist?.generatedAt != null && hotlistGeneratedClock !== null")
    expect(view).toContain('formatFreshness(hotlist.generatedAt)')
    // 不写「刚刚更新」糊弄：相对时间只作补充，真实 HH:mm 必须在场
    expect(stripComments(view)).not.toContain('刚刚更新')
  })

  it('站内排行重算戳已退役：全文件无 recomputedAt / fetchTrendingMeta', () => {
    expect(stripComments(view)).not.toContain('recomputedAt')
    expect(stripComments(view)).not.toContain('fetchTrendingMeta')
    expect(stripComments(page)).not.toContain('recomputedAt')
  })

  it('龄超 60 分钟显示「数据可能不是最新」提示条，只在 trending 页签显示', () => {
    expect(view).toContain("tab === 'trending' && hotlist?.generatedAt != null && isHotlistStale(hotlist.generatedAt)")
    expect(view).toContain('数据可能不是最新')
  })

  it('客户端重试与轮询走 fetchHotlist，整榜一起换（含 generatedAt，无单独时间戳写回）', () => {
    expect(view).toContain("fetchHotlist(markFailed('hotlist'))")
    expect(view).toContain('if (!failed.hotlist && hl !== null) setHotlist(hl)')
    expect(view).toContain('startHotlistPoller')
    expect(view).toContain('onUpdate: (next) => setHotlist(next)')
    expect(stripComments(view)).not.toContain('setRecomputedAt')
  })
})

/**
 * /hot 真实热榜轮（2026-11-29）：trending 页签数据源从站内排行
 * 切为全网平台热榜（/api/hotlist）。
 *
 * 锁：
 *  1. lib/hotlist-view.ts 纯函数行为：源顺序（微博→百度→头条→抖音→B站→知乎）、
 *     总数 250、60 分钟过期判定、筛选（标题/源名）；
 *  2. 接线：page.tsx 取 loadHotlist + revalidate 300 + 下发 initialHotlist；
 *     hot-view.tsx 用 fetchHotlist + HotlistSection + 30 秒轮询，
 *     不再走 fetchTrendingMeta / recomputedAt；
 *  3. 诚实口径：页眉带真实更新时间（不写「刚刚更新」糊弄）、
 *     热词行无 reportClick、无「编辑部精选」类文案、无跨源混算；
 *  4. 空态兜底（W6）：龄超 60 分钟出「数据可能不是最新」横幅，
 *     源失败留缓存并标注状态，全空出诚实空态，未覆盖平台复用 uncovered.reason。
 *
 * 与其它 hot 测试同风格：本仓库 vitest 是 node 环境，无 jsdom /
 * @testing-library/react，钉住「接线都在、条件正确」，真实的渲染
 * 由 Playwright e2e / 真机复核覆盖（有数据换榜 E2E 待补，见报告）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  HOTLIST_SOURCE_ORDER,
  HOTLIST_STALE_AFTER_MS,
  filterHotlist,
  formatHotlistClock,
  hotlistTotalCount,
  isHotlistStale,
  sortHotlistSources,
} from '../src/lib/hotlist-view'
import type { HubHotlist } from '../src/lib/server/brief'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

/** 去掉注释再断言文案：历史说明注释里可以提旧口径，渲染文案里不行。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"\\])\/\/.*$/gm, '$1')
}

function fakeSource(
  id: string,
  name: string,
  titles: string[],
  overrides: Partial<HubHotlist['sources'][number]> = {},
): HubHotlist['sources'][number] {
  return {
    id,
    name,
    homeUrl: `https://${id}.example/`,
    status: 'ok',
    fetchedAt: 1700000000000,
    items: titles.map((title, i) => ({
      rank: i + 1,
      title,
      url: `https://${id}.example/${i + 1}`,
      hotValue: 100 - i,
      hotLabel: null,
    })),
    ...overrides,
  }
}

function fakeHotlist(sources: HubHotlist['sources'], generatedAt: number | null = 1700000000000): HubHotlist {
  return { ok: true, generatedAt, sources, uncovered: [] }
}

describe('hotlist-view：源顺序', () => {
  it('展示顺序为微博→百度→头条→抖音→B站→知乎', () => {
    expect(HOTLIST_SOURCE_ORDER).toEqual(['weibo', 'baidu', 'toutiao', 'douyin', 'bilibili', 'zhihu'])
    const shuffled = fakeHotlist([
      fakeSource('bilibili', 'B站', ['b1']),
      fakeSource('zhihu', '知乎', []),
      fakeSource('weibo', '微博', ['w1']),
      fakeSource('douyin', '抖音', ['d1']),
      fakeSource('baidu', '百度', ['a1']),
      fakeSource('toutiao', '头条', ['t1']),
    ])
    expect(sortHotlistSources(shuffled.sources).map((s) => s.id)).toEqual([
      'weibo',
      'baidu',
      'toutiao',
      'douyin',
      'bilibili',
      'zhihu',
    ])
  })

  it('未知源保持原相对顺序排在最后，不丢、不插队', () => {
    const sources = fakeHotlist([
      fakeSource('newsrc', '新源', ['n1']),
      fakeSource('weibo', '微博', ['w1']),
      fakeSource('othersrc', '又一源', ['o1']),
    ]).sources
    expect(sortHotlistSources(sources).map((s) => s.id)).toEqual(['weibo', 'newsrc', 'othersrc'])
  })
})

describe('hotlist-view：计数与新鲜度', () => {
  it('五源各 50 条总数为 250；未取回（null）为 0', () => {
    const sources = ['weibo', 'baidu', 'toutiao', 'douyin', 'bilibili'].map((id) =>
      fakeSource(id, id, Array.from({ length: 50 }, (_, i) => `${id}-${i + 1}`)),
    )
    expect(hotlistTotalCount(fakeHotlist(sources))).toBe(250)
    expect(hotlistTotalCount(null)).toBe(0)
  })

  it('过期阈值为 60 分钟：61 分钟过期、59 分钟不过期、整 60 分钟不过期', () => {
    expect(HOTLIST_STALE_AFTER_MS).toBe(60 * 60_000)
    const now = 1700000000000
    expect(isHotlistStale(now - 61 * 60_000, now)).toBe(true)
    expect(isHotlistStale(now - 59 * 60_000, now)).toBe(false)
    expect(isHotlistStale(now - 60 * 60_000, now)).toBe(false)
  })

  it('generatedAt 为 null（从未成功抓取过）时年龄未知，不臆断过期', () => {
    expect(isHotlistStale(null)).toBe(false)
    expect(isHotlistStale(0)).toBe(false)
  })

  it('formatHotlistClock：有效戳出 HH:mm，无效戳返回 null、不编造', () => {
    const ts = Date.UTC(2026, 10, 29, 3, 46, 0)
    const d = new Date(ts)
    const expected = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    expect(formatHotlistClock(ts)).toBe(expected)
    expect(formatHotlistClock(ts)).toMatch(/^\d{2}:\d{2}$/)
    expect(formatHotlistClock(null)).toBeNull()
    expect(formatHotlistClock(0)).toBeNull()
    expect(formatHotlistClock(Number.NaN)).toBeNull()
  })
})

describe('hotlist-view：筛选', () => {
  const hotlist = fakeHotlist([
    fakeSource('weibo', '微博', ['神舟飞船发射', '天气转凉']),
    fakeSource('baidu', '百度', ['神舟飞船发射', '股市行情']),
  ])

  it('标题命中：跨源同标题都保留（默认不去重）', () => {
    const out = filterHotlist(hotlist, '神舟')
    expect(hotlistTotalCount(out)).toBe(2)
    expect(out.sources[0].items.map((i) => i.title)).toEqual(['神舟飞船发射'])
    expect(out.sources[1].items.map((i) => i.title)).toEqual(['神舟飞船发射'])
  })

  it('源名命中：筛「百度」只留百度源的条目，其它源为空但不丢源', () => {
    const out = filterHotlist(hotlist, '百度')
    expect(out.sources).toHaveLength(2)
    expect(out.sources[0].items).toEqual([])
    expect(out.sources[1].items).toHaveLength(2)
  })

  it('空词原样返回同一对象；筛空时总数为 0（由渲染层出筛空态，不是全空态）', () => {
    expect(filterHotlist(hotlist, '   ')).toBe(hotlist)
    expect(hotlistTotalCount(filterHotlist(hotlist, '不存在的词xyz'))).toBe(0)
  })
})

describe('真实热榜轮：服务端接线（page.tsx）', () => {
  const src = overlaySource('src/app/hot/page.tsx')

  it('loadHot 加一路只读 loadHotlist，不改 lib/server/brief.ts 的取数', () => {
    expect(src).toContain("import { loadHotlist } from '@/lib/server/brief'")
    expect(src).toContain('loadHotlist()')
    expect(src).toContain('initialHotlist={hotlist}')
  })

  it('revalidate 对齐 300（与 loadHotlist 默认值一致），不再是 60', () => {
    expect(src).toMatch(/export const revalidate = 300/)
    expect(src).not.toMatch(/export const revalidate = 60/)
  })

  it('metadata 去掉站内排行口径，改为全网热榜口径', () => {
    expect(src).toContain('全网热榜（微博/百度/头条/抖音/B站）每小时汇总一次')
    expect(src).not.toContain('按热度排序的热门站点与插件排行')
  })

  it('站内排行重算戳已退役：不再取 recomputedAt、不再透传给 HotView', () => {
    expect(src).not.toContain('recomputedAt')
  })

  it('领域分榜已随站内排行榜单退役：不再解析 ?domain=、不再下发 initialDomain', () => {
    expect(src).not.toContain('initialDomain')
    expect(src).not.toContain('parseDomain')
  })
})

describe('真实热榜轮：客户端接线（hot-view.tsx）', () => {
  const src = overlaySource('src/app/hot/hot-view.tsx')
  const code = stripComments(src)

  it('trending 页签走 fetchHotlist + HotlistSection，不再走 fetchTrendingMeta', () => {
    expect(src).toContain('fetchHotlist')
    expect(src).toContain('HotlistSection')
    expect(src).toContain('initialHotlist?: HubHotlist | null')
    expect(code).not.toContain('fetchTrendingMeta')
    expect(code).not.toContain('recomputedAt')
  })

  it('30 秒轮询接线：startHotlistPoller + visibilitychange，卸载清理', () => {
    expect(src).toContain('startHotlistPoller')
    expect(src).toContain("document.visibilityState === 'visible'")
    expect(src).toContain("document.addEventListener('visibilitychange'")
    expect(src).toContain("document.removeEventListener('visibilitychange'")
  })

  it('页眉带真实更新时间：更新于 HH:mm + 相对时间，不写「刚刚更新」糊弄', () => {
    expect(src).toContain('更新于 {hotlistGeneratedClock}')
    expect(code).not.toContain('刚刚更新')
  })

  it('渲染文案去掉「编辑部精选」类口径与站内排行口径', () => {
    expect(code).not.toContain('编辑部精选')
    expect(code).not.toContain('编辑精选')
    expect(code).not.toContain('按精选权重排序')
    expect(code).not.toContain('访问量榜')
    expect(code).not.toContain('暂无访问量数据')
  })

  it('龄超 60 分钟显示「数据可能不是最新」提示条（W6）', () => {
    expect(src).toContain('isHotlistStale(hotlist.generatedAt)')
    expect(src).toContain('数据可能不是最新')
  })
})

describe('真实热榜轮：热榜分源渲染（hotlist-section.tsx）', () => {
  const src = overlaySource('src/app/hot/hotlist-section.tsx')
  const code = stripComments(src)

  it('复用 /brief 的 SourceColumn/HotRow 模式：新鲜度副行 + hotValue + 站内搜', () => {
    expect(src).toContain('formatHotlistSubline')
    expect(src).toContain('HotlistFreshness')
    expect(src).toContain('formatHotValue')
    expect(src).toContain('站内搜')
  })

  it('每源展示全部条目，不截断（/brief 只取前 30 条，这里 50 条全出）', () => {
    expect(code).not.toContain('slice(0, 30)')
    expect(src).toContain('source.items.map((item)')
  })

  it('热词行不做 reportClick 上报（外站内容、点开即离站）', () => {
    expect(code).not.toContain('reportClick')
    expect(code).not.toContain('handleSiteClick')
  })

  it('不展示序号、不混算跨源总榜：行内无 rank 渲染（key 里的 rank 只做 React key，不上屏）', () => {
    expect(code).not.toContain('>{item.rank}<')
    expect(src).toContain('不展示 item.rank')
  })

  it('全空态主行动是「先看最新入库榜」，不再指回 /hot 自己', () => {
    expect(src).toContain('先看最新入库榜')
    expect(src).toContain('onGoNewTab')
    expect(code).not.toContain("actionHref: '/hot'")
    expect(code).not.toContain('href="/hot"')
  })

  it('未覆盖平台复用 uncovered.reason 原文（W6）', () => {
    expect(src).toContain('u.reason')
    expect(src).toContain('暂未覆盖的平台')
  })

  it('客户端取数失败（null）与全空区分开：本文件只处理非 null 整榜', () => {
    expect(src).toContain('hotlist: HubHotlist')
    expect(src).toContain('hotlistEmptyVariant(hotlist)')
  })
})

describe('真实热榜轮：客户端 fetchHotlist（navhub-api.ts）', () => {
  const src = overlaySource('src/lib/navhub-api.ts')

  it('fetchHotlist 走 /api/hotlist，失败降级为 null（与全空区分开）', () => {
    expect(src).toContain('export async function fetchHotlist')
    expect(src).toContain("getJson<HubHotlist>('/api/hotlist')")
    expect(src).toContain('degrade(null, () => getJson<HubHotlist>')
  })
})

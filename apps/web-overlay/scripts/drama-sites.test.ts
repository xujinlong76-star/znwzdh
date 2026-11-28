/**
 * A10：首页短剧影院收集口径单测。
 * 推荐位（海报墙/热播榜）必须剔除巡检确认失效（broken）与已停用（enabled=false）的站；
 * 正常站（含未巡检、无 status 字段的旧快照）保留，顺序与去重不变。
 */
import { describe, expect, it } from 'vitest'
import {
  buildDramaSiteIdSet,
  collectDramaSites,
  countCategorySites,
  isDramaVisit,
} from '../src/lib/drama-sites'

const NAV = [
  {
    id: 'duanju',
    title: '短剧',
    items: [
      { id: 'a', title: '甲平台', href: 'https://a.example.com', status: 'active' },
      { id: 'b', title: '乙平台', href: 'https://b.example.com', status: 'broken' },
    ],
    subCategories: [
      {
        items: [
          { id: 'c', title: '丙平台', href: 'https://c.example.com' },
          { id: 'd', title: '丁平台', href: 'https://d.example.com', enabled: false, status: 'active' },
          { id: 'a', title: '甲平台', href: 'https://a.example.com', status: 'active' },
          { id: 'e', title: '戊平台', href: 'https://e.example.com', status: 'broken' },
        ],
      },
    ],
  },
  { id: 'other', title: '其他', items: [{ id: 'z', title: '无关站', href: 'https://z.example.com' }] },
]

describe('collectDramaSites', () => {
  it('剔除 broken 与 enabled=false，保留 active 与无 status 的旧快照站', () => {
    const sites = collectDramaSites(NAV)
    expect(sites.map((s) => s.id)).toEqual(['a', 'c'])
  })

  it('按标题也能找到短剧分类；找不到时返回空数组', () => {
    expect(collectDramaSites([{ title: '短剧', items: [{ id: 'x', title: 'X', href: 'https://x.example.com' }] }]).map((s) => s.id)).toEqual(['x'])
    expect(collectDramaSites([{ id: 'news', title: '资讯', items: [] }])).toEqual([])
    expect(collectDramaSites(null)).toEqual([])
    expect(collectDramaSites(undefined)).toEqual([])
  })
})

const NAV_WITH_AI = [
  {
    id: 'reg-ai-tools',
    title: 'AI 工具',
    subCategories: [
      {
        items: [
          { id: 't1', title: 'T1', href: 'https://t1.example.com' },
          // broken 的站分类页仍保留并标失效，横幅计数须计入，否则与分类页对不上
          { id: 't2', title: 'T2', href: 'https://t2.example.com', status: 'broken' },
          { id: 't3', title: 'T3', href: 'https://t3.example.com', enabled: false },
        ],
      },
      { items: [{ id: 't4', title: 'T4', href: 'https://t4.example.com' }] },
    ],
  },
]

describe('countCategorySites', () => {
  it('递归数子分类下的站：broken 计入，enabled=false 剔除', () => {
    expect(countCategorySites(NAV_WITH_AI, 'reg-ai-tools', 'AI 工具')).toBe(3)
  })

  it('按标题也能找到分类；找不到或数据非法时返回 null（不拿 0 顶替）', () => {
    expect(countCategorySites([{ title: 'AI 工具', items: [{ id: 'x', title: 'X', href: 'https://x.example.com' }] }], 'reg-ai-tools', 'AI 工具')).toBe(1)
    expect(countCategorySites([{ id: 'news', title: '资讯', items: [] }], 'reg-ai-tools', 'AI 工具')).toBeNull()
    expect(countCategorySites(null, 'reg-ai-tools', 'AI 工具')).toBeNull()
    expect(countCategorySites(undefined, 'reg-ai-tools')).toBeNull()
  })
})

/**
 * 回访钩子 v1：短剧判定集只取免费 + 平台两子类（18 站），创作者分发子类不进。
 * 真实形状：reg-short-drama 下 free 8 站 + platform 10 站 + distribute 4 站；
 * 此处用缩微版断言同一口径。id 均取自 2026-11-28 当日真实数据。
 */
const NAV_REAL_SHAPE = [
  {
    id: 'reg-short-drama',
    title: '短剧',
    items: [],
    subCategories: [
      {
        id: 'reg-short-drama-free',
        items: [
          { id: 'nav-557388e01d50', title: '红果短剧', href: 'https://hongguoduanju.com/' },
          // broken 仍计入判定集：角标不随巡检结果闪烁
          { id: 'nav-free-broken', title: '已失效免费站', href: 'https://free-broken.example.com', status: 'broken' },
        ],
      },
      {
        id: 'reg-short-drama-platform',
        items: [
          { id: 'nav-536bfabaa406', title: '快手', href: 'https://www.kuaishou.com' },
          { id: 'nav-675c7a57840e', title: '爱奇艺', href: 'https://www.iqiyi.com' },
          { id: 'nav-platform-hidden', title: '已隐藏平台站', href: 'https://hidden.example.com', enabled: false },
        ],
      },
      {
        id: 'reg-short-drama-distribute',
        items: [
          { id: 'nav-dist-1', title: '爱奇艺号', href: 'https://www.iqiyi.com/creator' },
        ],
      },
    ],
  },
]

describe('buildDramaSiteIdSet（回访钩子 v1）', () => {
  it('只取免费 + 平台两子类：创作者分发站不进，broken 计入，enabled=false 剔除', () => {
    const ids = buildDramaSiteIdSet(NAV_REAL_SHAPE)
    expect([...ids].sort()).toEqual([
      'nav-536bfabaa406',
      'nav-557388e01d50',
      'nav-675c7a57840e',
      'nav-free-broken',
    ])
    expect(ids.has('nav-dist-1')).toBe(false)
    expect(ids.has('nav-platform-hidden')).toBe(false)
  })

  it('去重：同一 id 在多处出现只计一次', () => {
    const ids = buildDramaSiteIdSet([
      {
        id: 'duanju',
        title: '短剧',
        items: [{ id: 'a', title: '甲', href: 'https://a.example.com' }],
        subCategories: [{ items: [{ id: 'a', title: '甲', href: 'https://a.example.com' }] }],
      },
    ])
    expect([...ids]).toEqual(['a'])
  })

  it('找不到短剧分类或数据非法时返回空集', () => {
    expect(buildDramaSiteIdSet([{ id: 'news', title: '资讯', items: [] }]).size).toBe(0)
    expect(buildDramaSiteIdSet(null).size).toBe(0)
    expect(buildDramaSiteIdSet(undefined).size).toBe(0)
  })
})

describe('isDramaVisit（回访钩子 v1）', () => {
  const dramaSet = buildDramaSiteIdSet(NAV_REAL_SHAPE)

  it('短剧站 id → true；非短剧站 → false', () => {
    expect(isDramaVisit({ id: 'nav-557388e01d50' }, dramaSet)).toBe(true)
    expect(isDramaVisit({ id: 'nav-c6c24bd6dc9e' }, dramaSet)).toBe(false)
  })

  it('in-site:* 站内回访记录永不算短剧', () => {
    expect(isDramaVisit({ id: 'in-site:exam:guokao:准考证打印' }, dramaSet)).toBe(false)
    expect(isDramaVisit({ id: 'in-site:guokao-checklist' }, dramaSet)).toBe(false)
  })

  it('空集 / 非法输入全为 false', () => {
    expect(isDramaVisit({ id: 'nav-557388e01d50' }, new Set())).toBe(false)
    expect(isDramaVisit({ id: 'nav-557388e01d50' }, undefined)).toBe(false)
    expect(isDramaVisit(null, dramaSet)).toBe(false)
    expect(isDramaVisit(undefined, dramaSet)).toBe(false)
    expect(isDramaVisit({ id: '' }, dramaSet)).toBe(false)
  })
})

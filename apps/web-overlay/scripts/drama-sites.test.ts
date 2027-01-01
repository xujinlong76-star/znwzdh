/**
 * A10：首页短剧影院收集口径单测。
 * 推荐位（海报墙/热播榜）必须剔除巡检确认失效（broken）与已停用（enabled=false）的站；
 * 正常站（含未巡检、无 status 字段的旧快照）保留，顺序与去重不变。
 */
import { describe, expect, it } from 'vitest'
import { collectDramaSites, countCategorySites } from '../src/lib/drama-sites'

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

  it('透传 slug 供 ItemList 规范内链，缺省不写 slug 键', () => {
    const sites = collectDramaSites([
      { id: 'duanju', title: '短剧', items: [
        { id: 'a', slug: 'a-platform', title: '甲平台', href: 'https://a.example.com' },
        { id: 'c', title: '丙平台', href: 'https://c.example.com' },
      ] },
    ])
    expect(sites[0].slug).toBe('a-platform')
    expect('slug' in sites[1]).toBe(false)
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
          // 2026-12-18 计数单一源取代 A10 双口径：broken 不计入任何展示总数
          // （lib/site-counts.isCountableSiteItem，active 在架口径）
          { id: 't2', title: 'T2', href: 'https://t2.example.com', status: 'broken' },
          { id: 't3', title: 'T3', href: 'https://t3.example.com', enabled: false },
        ],
      },
      { items: [{ id: 't4', title: 'T4', href: 'https://t4.example.com' }] },
    ],
  },
]

describe('countCategorySites', () => {
  it('递归数子分类下的站：broken 与 enabled=false 均剔除（计数单一源）', () => {
    // t1（无 status 旧快照）+ t4 计入；t2 broken、t3 enabled=false 不计
    expect(countCategorySites(NAV_WITH_AI, 'reg-ai-tools', 'AI 工具')).toBe(2)
  })

  it('按标题也能找到分类；找不到或数据非法时返回 null（不拿 0 顶替）', () => {
    expect(countCategorySites([{ title: 'AI 工具', items: [{ id: 'x', title: 'X', href: 'https://x.example.com' }] }], 'reg-ai-tools', 'AI 工具')).toBe(1)
    expect(countCategorySites([{ id: 'news', title: '资讯', items: [] }], 'reg-ai-tools', 'AI 工具')).toBeNull()
    expect(countCategorySites(null, 'reg-ai-tools', 'AI 工具')).toBeNull()
    expect(countCategorySites(undefined, 'reg-ai-tools')).toBeNull()
  })
})

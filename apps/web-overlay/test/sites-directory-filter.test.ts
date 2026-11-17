/**
 * `/sites` 目录页筛选 / 排序 / 分页（走查 A6 + 升级清单第 2 条）。
 *
 * 背景：目录页的筛选只搜当页 60 站，其余 5/6 的站搜不到；且无排序、无分类筛选。
 * 修法：服务端早已取到全量——网格在用户第一次筛选/排序/选分类时按需拉一次
 * 精简全量目录（BFF `/api/sites/catalog`），之后全在本机筛选、排序、分页。
 *
 * 本文件只测纯函数层（`src/lib/sites-directory-filter.ts`）+ 源码守卫；
 * 仓库 vitest 是 node 环境、无 jsdom，组件挂载测不了（见 skin-picker.test.ts
 * 文件头的说明），交互分支用源码守卫钉住。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DIRECTORY_CATALOG_PAGE_SIZE,
  buildDirectoryCategoryOptions,
  filterDirectoryCatalog,
  matchesDirectoryQuery,
  paginateDirectoryCatalog,
  sortDirectoryCatalog,
  stripDirectoryCatalogSite,
  type DirectoryCatalogSite,
} from '../src/lib/sites-directory-filter'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 同时支持从 apps/web-overlay/test 与 apps/web/test（镜像副本）运行 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

function site(partial: Partial<DirectoryCatalogSite> & { id: string }): DirectoryCatalogSite {
  return {
    title: 'Site',
    url: 'https://example.com/',
    description: null,
    iconKey: null,
    categoryId: 'reg-ai-tools',
    tags: [],
    createdAt: null,
    ...partial,
  }
}

describe('matchesDirectoryQuery：子串命中（标题 / 链接 / 描述 / 标签）', () => {
  const s = site({
    id: 'a',
    title: 'Cursor',
    url: 'https://www.cursor.com/',
    description: 'AI 编程助手',
    tags: ['编程', 'AI'],
  })

  it('标题、链接、描述、标签任一命中即真', () => {
    expect(matchesDirectoryQuery(s, 'cursor')).toBe(true)
    expect(matchesDirectoryQuery(s, 'cursor.com')).toBe(true)
    expect(matchesDirectoryQuery(s, '编程助手')).toBe(true)
    expect(matchesDirectoryQuery(s, 'AI')).toBe(true)
  })

  it('大小写不敏感、前后空白不影响', () => {
    expect(matchesDirectoryQuery(s, '  CURSOR ')).toBe(true)
  })

  it('空查询恒真；无一命中为假', () => {
    expect(matchesDirectoryQuery(s, '')).toBe(true)
    expect(matchesDirectoryQuery(s, '   ')).toBe(true)
    expect(matchesDirectoryQuery(s, '不存在的词')).toBe(false)
  })
})

describe('filterDirectoryCatalog：关键词与分类是交集', () => {
  const sites = [
    site({ id: 'a', title: 'Cursor', categoryId: 'reg-ai-tools', tags: ['AI'] }),
    site({ id: 'b', title: 'Cursor 教程', categoryId: 'reg-video', tags: ['教程'] }),
    site({ id: 'c', title: 'Figma', categoryId: 'reg-ai-tools', tags: ['设计'] }),
  ]

  it('只给关键词：跨分类都命中', () => {
    expect(filterDirectoryCatalog(sites, 'cursor', null).map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('只给分类：该分类全留', () => {
    expect(filterDirectoryCatalog(sites, '', 'reg-ai-tools').map((s) => s.id)).toEqual(['a', 'c'])
  })

  it('两者都给：只留同时满足的', () => {
    expect(filterDirectoryCatalog(sites, 'cursor', 'reg-ai-tools').map((s) => s.id)).toEqual(['a'])
  })

  it('两者都不给：原样返回（新数组，不动原数组）', () => {
    const out = filterDirectoryCatalog(sites, '', null)
    expect(out.map((s) => s.id)).toEqual(['a', 'b', 'c'])
    expect(out).not.toBe(sites)
  })
})

describe('sortDirectoryCatalog：三档排序，全部稳定', () => {
  // Wave C 第 15 项改写：默认档不再是“中枢原顺序”——中枢 ORDER BY 是 sort 分桶 +
  // UUID 决胜（桶内约 210 站），在人眼里就是随机；且 trend_score 每小时重写。
  // 默认档改按真收录顺序（createdAt 升序 + id 决胜），与输入顺序无关。
  it('默认档按真收录顺序（createdAt 升序 + id 决胜），不保持中枢原顺序', () => {
    const sites = [
      site({ id: 'b', title: 'B', createdAt: 300 }),
      site({ id: 'a', title: 'A', createdAt: 100 }),
    ]
    expect(sortDirectoryCatalog(sites, 'default').map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('最新档按 createdAt 倒序；并列与缺失保持原顺序（缺失按 0、最旧）', () => {
    const sites = [
      site({ id: 'old', title: 'Old', createdAt: 100 }),
      site({ id: 'new1', title: 'New1', createdAt: 300 }),
      site({ id: 'new2', title: 'New2', createdAt: 300 }),
      site({ id: 'no-date', title: 'NoDate', createdAt: null }),
    ]
    expect(sortDirectoryCatalog(sites, 'newest').map((s) => s.id)).toEqual([
      'new1',
      'new2',
      'old',
      'no-date',
    ])
  })

  it('名称档按 zh-CN 升序；并列保持原顺序', () => {
    const sites = [
      site({ id: 'z', title: 'Zebra' }),
      site({ id: 'a', title: 'apple' }),
      site({ id: 'm', title: 'Monkey' }),
      site({ id: 'bai', title: '百度' }),
      site({ id: 'ali', title: '阿里' }),
    ]
    expect(sortDirectoryCatalog(sites, 'name').map((s) => s.id)).toEqual([
      'ali',
      'bai',
      'a',
      'm',
      'z',
    ])
  })
})

describe('paginateDirectoryCatalog：页码夹取', () => {
  const sites = Array.from({ length: 125 }, (_, i) => site({ id: `s${i}` }))

  it('第 1 页 60 条、第 3 页 5 条、共 3 页', () => {
    expect(paginateDirectoryCatalog(sites, 1).items).toHaveLength(60)
    expect(paginateDirectoryCatalog(sites, 1).totalPages).toBe(3)
    expect(paginateDirectoryCatalog(sites, 3).items).toHaveLength(5)
    expect(paginateDirectoryCatalog(sites, 3).current).toBe(3)
  })

  it('页码越界夹到首末页；空集 totalPages 为 1', () => {
    expect(paginateDirectoryCatalog(sites, 0).current).toBe(1)
    expect(paginateDirectoryCatalog(sites, 99).current).toBe(3)
    expect(paginateDirectoryCatalog([], 5)).toEqual({ items: [], totalPages: 1, current: 1 })
  })

  it('每页 60 与服务端 SITES_PAGE_SIZE 同值', () => {
    expect(DIRECTORY_CATALOG_PAGE_SIZE).toBe(60)
  })
})

describe('buildDirectoryCategoryOptions：只列有站的分类', () => {
  const sites = [
    site({ id: 'a', categoryId: 'reg-ai-tools' }),
    site({ id: 'b', categoryId: 'reg-ai-tools' }),
    site({ id: 'c', categoryId: 'reg-video' }),
    site({ id: 'd', categoryId: 'reg-orphan' }),
  ]
  const categories = [
    { id: 'reg-ai-tools', title: 'AI 工具' },
    { id: 'reg-video', title: '视频' },
    { id: 'reg-empty', title: '空分类' },
  ]

  it('按站数倒序；0 站不列；标题表里没有的不编标题、直接跳过', () => {
    expect(buildDirectoryCategoryOptions(sites, categories)).toEqual([
      { id: 'reg-ai-tools', title: 'AI 工具', count: 2 },
      { id: 'reg-video', title: '视频', count: 1 },
    ])
  })
})

describe('stripDirectoryCatalogSite：只留渲染与筛选要用的字段', () => {
  it('留 8 个字段，访问量/热度分等不下发', () => {
    const full = {
      id: 'x',
      url: 'https://example.com/',
      title: 'Example',
      description: 'desc',
      iconKey: 'https://example.com/favicon.ico',
      tags: ['a'],
      categoryId: 'reg-ai-tools',
      status: 'active',
      visitCount: 123,
      trendScore: 9.9,
      health: { status: 'ok' },
      createdAt: 1794005231000,
    } as unknown as Parameters<typeof stripDirectoryCatalogSite>[0]
    expect(stripDirectoryCatalogSite(full)).toEqual({
      id: 'x',
      title: 'Example',
      url: 'https://example.com/',
      description: 'desc',
      iconKey: 'https://example.com/favicon.ico',
      categoryId: 'reg-ai-tools',
      tags: ['a'],
      createdAt: 1794005231000,
    })
  })
})

describe('源码守卫：网格、BFF 路由与服务端分页的接线', () => {
  it('网格按需拉全量目录、有排序与分类控件、全量模式有自己的分页', () => {
    const src = overlayFile('src/components/sites-directory-filterable-grid.tsx')
    expect(src).toContain("fetch('/api/sites/catalog')")
    expect(src).toContain('aria-label="站点排序方式"')
    expect(src).toContain('aria-label="按分类筛选站点"')
    expect(src).toContain('aria-label="筛选结果分页"')
    expect(src).toContain('已生效筛选（同时满足）')
    expect(src).toContain('全量目录这次没能加载')
    // 全量模式藏起服务端分页、清掉筛选后恢复；两套分页绝不同时出现。
    expect(src).toContain("document.getElementById('sites-server-pagination')")
    expect(src).toContain("nav.style.display = catalogActive ? 'none' : ''")
  })

  it('BFF 路由走分块取数 + 精简字段 + 60s 缓存，失败回 502', () => {
    const src = overlayFile('src/app/api/sites/catalog/route.ts')
    expect(src).toContain('fetchPagedCatalog')
    expect(src).toContain('stripDirectoryCatalogSite')
    expect(src).toContain('export const revalidate = 60')
    expect(src).toContain('SITES_CATALOG_UNAVAILABLE')
    expect(src).toContain("status=active")
  })

  it('服务端分页仍在 sites-directory.tsx，且网格拿得到分类选项', () => {
    const src = overlayFile('src/app/sites/sites-directory.tsx')
    expect(src).toContain('id="sites-server-pagination"')
    expect(src).toContain('loadCategories')
    expect(src).toContain('categoryOptions={data.categoryOptions}')
    // empty-vs-failure-honesty 的分页守卫：按钮显隐只认当前页（改文件时别碰断）。
    expect(src.match(/\{\s*current > 1 \? \(/g)).toHaveLength(2)
    expect(src.match(/\{\s*current < totalPages \? \(/g)).toHaveLength(2)
    expect(src).not.toContain('{from > 1 ? (')
    expect(src).not.toContain('{to < totalPages ? (')
  })
})

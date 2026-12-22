import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { marketplaceItemListLd } from '../src/lib/plugins/marketplace-itemlist'

/**
 * 插件市场主列表页 ItemList 守卫：结构化清单只列已发布、非保留字的
 * 详情页，上限对齐首屏可见 24 张，空集不输出；page 只在默认可索引
 * 视图（无筛选、非短链失效）接线，noindex 筛选视图不输出。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PAGE = path.resolve(HERE, '..', 'src', 'app', 'marketplace', 'page.tsx')

describe('marketplaceItemListLd', () => {
  it('输出连续 position 与详情 URL', () => {
    const ld = marketplaceItemListLd('https://www.58q8.com/', [
      { slug: 'foo', name: 'Foo', description: '说明', status: 'published' },
      { slug: 'bar baz', name: 'Bar', status: 'published' },
    ]) as { numberOfItems: number; itemListElement: Array<Record<string, unknown>> }
    expect(ld.numberOfItems).toBe(2)
    expect(ld.itemListElement[0]).toMatchObject({
      position: 1,
      name: 'Foo',
      url: 'https://www.58q8.com/marketplace/foo',
      description: '说明',
    })
    expect(ld.itemListElement[1].url).toBe(
      'https://www.58q8.com/marketplace/bar%20baz',
    )
  })

  it('过滤未发布、保留字、空 slug/name 与重复 slug', () => {
    const ld = marketplaceItemListLd('https://x.example', [
      { slug: 'pending-one', name: 'P', status: 'pending' },
      { slug: 'categories', name: 'C', status: 'published' },
      { slug: 'Author', name: 'A', status: 'published' },
      { slug: '', name: 'E', status: 'published' },
      { slug: 'noname', name: ' ', status: 'published' },
      { slug: 'ok', name: 'OK', status: 'published' },
      { slug: 'ok', name: 'OK2', status: 'published' },
    ]) as { numberOfItems: number }
    expect(ld.numberOfItems).toBe(1)
  })

  it('截断到 24 条且空集/空 origin 返回 null', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({
      slug: `p${i}`,
      name: `P${i}`,
      status: 'published',
    }))
    const ld = marketplaceItemListLd('https://x.example', many) as {
      numberOfItems: number
    }
    expect(ld.numberOfItems).toBe(24)
    expect(marketplaceItemListLd('https://x.example', [])).toBeNull()
    expect(marketplaceItemListLd('', many)).toBeNull()
  })

  it('page 只在默认可索引视图接线 ItemList', () => {
    const src = fs.readFileSync(PAGE, 'utf8')
    expect(src).toContain('marketplaceItemListLd(origin, list.items)')
    expect(src).toContain('!hasFilter && !showShortlinkInvalid && origin && list')
  })
})

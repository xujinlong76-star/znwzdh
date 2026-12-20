import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { authorItemListLd } from '../src/lib/plugins/author-itemlist'

/**
 * 作者页 ItemList 守卫：插件列表结构化数据只列已发布、非保留字的
 * 详情页，空集不输出；page 接线只在 probe ok 态输出。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PAGE = path.resolve(
  HERE,
  '..',
  'src',
  'app',
  'marketplace',
  'author',
  '[key]',
  'page.tsx',
)

describe('authorItemListLd', () => {
  it('输出连续 position 与详情 URL', () => {
    const ld = authorItemListLd('https://www.58q8.com/', '甲', [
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
    const ld = authorItemListLd('https://x.example', '甲', [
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

  it('截断到 50 条且空集/空 origin 返回 null', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({
      slug: `p${i}`,
      name: `P${i}`,
      status: 'published',
    }))
    const ld = authorItemListLd('https://x.example', '甲', many) as {
      numberOfItems: number
    }
    expect(ld.numberOfItems).toBe(50)
    expect(authorItemListLd('https://x.example', '甲', [])).toBeNull()
    expect(authorItemListLd('', '甲', many)).toBeNull()
  })

  it('page 只在 probe ok 态接线 ItemList', () => {
    const src = fs.readFileSync(PAGE, 'utf8')
    expect(src).toContain('authorItemListLd(origin, probe.data.author, probe.data.items)')
    expect(src).toContain("probe.status === 'ok' && origin")
  })
})

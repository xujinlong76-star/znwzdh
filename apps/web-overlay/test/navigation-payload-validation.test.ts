/**
 * 整包写元素校验守卫（搭车 #1836）：items:[null] 等元素污染必须回 400 不写。
 *
 * 此前 navigation/videos 两整包入口只验请求体顶层是 JSON 对象：
 * videos 整包 items:[null] 经计数抬高后原样落库污染正本、读路径 500；
 * navigation 整包 items:[null] 在类目校验里抛 TypeError 回 500。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { validateNavigationElements } from '../src/lib/navigation-payload-validation'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('validateNavigationElements', () => {
  it('合法整包放行（含缺省 items/subCategories）', () => {
    expect(validateNavigationElements({ navigationItems: [] })).toBeNull()
    expect(
      validateNavigationElements({
        navigationItems: [
          { id: 'a', title: 'A', items: [{ id: '1', title: 'x' }] },
          { id: 'b', title: 'B', subCategories: [{ id: 's', title: 'S', items: [] }] },
          { id: 'c', title: 'C' },
        ],
      }),
    ).toBeNull()
    expect(validateNavigationElements({})).toBeNull()
  })

  it('items:[null] 判不合法并指出位置', () => {
    expect(
      validateNavigationElements({ navigationItems: [{ id: 'a', items: [null] }] }),
    ).toContain('navigationItems[0].items[0]')
  })

  it('类目/子类目/子类目条目为 null 或标量判不合法', () => {
    expect(validateNavigationElements({ navigationItems: [null] })).toContain('navigationItems[0]')
    expect(
      validateNavigationElements({ navigationItems: [{ id: 'a', subCategories: [null] }] }),
    ).toContain('subCategories[0]')
    expect(
      validateNavigationElements({
        navigationItems: [{ id: 'a', subCategories: [{ id: 's', items: ['x'] }] }],
      }),
    ).toContain('subCategories[0].items[0]')
  })

  it('navigationItems/items/subCategories 非数组判不合法', () => {
    expect(validateNavigationElements({ navigationItems: {} })).toContain('必须是数组')
    expect(
      validateNavigationElements({ navigationItems: [{ id: 'a', items: {} }] }),
    ).toContain('必须是数组')
    expect(
      validateNavigationElements({ navigationItems: [{ id: 'a', subCategories: 'x' }] }),
    ).toContain('必须是数组')
  })
})

describe.each([
  'src/app/api/navigation/route.ts',
  'src/app/api/videos/route.ts',
])('整包入口接线：%s', (rel) => {
  const src = overlaySource(rel)

  it('写前调用元素校验，不合法回 400', () => {
    expect(src).toContain('validateNavigationElements(data)')
    expect(src).toContain('整包数据不合法')
    expect(src).toContain('{ status: 400 }')
  })
})

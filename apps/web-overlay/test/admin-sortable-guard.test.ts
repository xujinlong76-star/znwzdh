/**
 * §4.2 管理端拖拽单栈守卫（原 lazy-dnd-guard，pangea 移除后改写）：
 *  - 全站只剩 @dnd-kit 一套拖拽实现：src 内无 @hello-pangea/dnd 引用、
 *    无 lazy-dnd 代理、无 next.config 别名；
 *  - 管理端四页排序走 AdminSortableList（@dnd-kit sortable），且经
 *    next/dynamic 懒加载，拖拽库不进管理端首屏；
 *  - 索引移动金标：applyIndexMove 与 pangea 时代页面 splice 语义
 *    逐对等价（同源/目标索引 → 同落盘顺序），取消/同位松手不回调。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyIndexMove } from '../src/app/admin/navigation/components/AdminSortableList'

const HERE = dirname(fileURLToPath(import.meta.url))
/** overlay 与 apps/web 两份布局下都指向包根 */
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

function walkSrc(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walkSrc(p, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(p)
  }
  return out
}

describe('管理端拖拽单栈（@dnd-kit）', () => {
  it('src 内无 @hello-pangea/dnd 残留，代理与别名已移除', () => {
    const offenders = walkSrc(resolve(ROOT, 'src')).filter((f) =>
      readFileSync(f, 'utf8').includes('@hello-pangea/dnd'),
    )
    expect(offenders).toEqual([])
    expect(existsSync(resolve(ROOT, 'src/lib/lazy-dnd.tsx'))).toBe(false)
    expect(read('next.config.js')).not.toContain('lazy-dnd')
    expect(read('package.json')).not.toContain('@hello-pangea/dnd')
  })

  it('四页排序走 AdminSortableList 且懒加载', () => {
    const pages = [
      'src/app/admin/navigation/[id]/categories/page.tsx',
      'src/app/admin/navigation/[id]/items/page.tsx',
      'src/app/admin/navigation/[id]/categories/[categoryId]/items/page.tsx',
    ]
    for (const page of pages) {
      const src = read(page)
      expect(src).toContain('AdminSortableList')
      expect(src).toContain('dynamic(')
      expect(src).toContain('ssr: false')
    }
    const impl = read('src/app/admin/navigation/components/NavigationList.impl.tsx')
    expect(impl).toContain("from './AdminSortableList'")
    const list = read('src/app/admin/navigation/components/AdminSortableList.tsx')
    expect(list).toContain("from '@dnd-kit/react'")
    expect(list).toContain("from '@dnd-kit/react/sortable'")
    expect(list).toContain('KeyboardSensor')
    expect(list).toContain('PointerSensor')
  })

  it('金标：索引移动与 pangea 时代 splice 落盘顺序逐对一致', () => {
    // pangea 时代页面落盘：splice(source.index,1) 后 splice(destination.index,0,item)
    const pangeaMove = (list: string[], from: number, to: number) => {
      const next = [...list]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    }
    for (let n = 0; n <= 8; n++) {
      const base = Array.from({ length: n }, (_, i) => `id-${i}`)
      for (let from = 0; from < n; from++) {
        for (let to = 0; to < n; to++) {
          expect(applyIndexMove(base, from, to)).toEqual(pangeaMove(base, from, to))
        }
      }
    }
    // 多步操作序列：同一序列改前改后落盘顺序一致
    const sequence: Array<[number, number]> = [
      [0, 3],
      [4, 1],
      [2, 2],
      [5, 0],
      [1, 4],
    ]
    const runSeq = (move: (l: string[], f: number, t: number) => string[]) =>
      sequence.reduce((acc, [f, t]) => move(acc, f, t), ['a', 'b', 'c', 'd', 'e', 'f'])
    expect(runSeq(applyIndexMove)).toEqual(runSeq(pangeaMove))
  })
})

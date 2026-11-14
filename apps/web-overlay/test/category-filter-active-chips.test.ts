/**
 * 分类页已生效筛选项（走查 A6-①）。
 *
 * 背景：分类 FilterBar 有关键词、标签、子分区三个筛选维度，它们是交集关系，
 * 但旧版只在各控件自身的高亮上体现，叠加时没有任何地方汇总“当前生效了什么、
 * 是同时满足”。修法：筛选项叠加时在筛选条下方逐项列出已生效的芯片，可逐个
 * 清除；≥2 项时说明是“同时满足”。
 *
 * 本文件只测纯函数层（`src/lib/category-active-filters.ts`）+ 源码守卫；
 * 仓库 vitest 是 node 环境、无 jsdom，组件挂载测不了（见 skin-picker.test.ts
 * 文件头的说明）。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  activeCategoryFilters,
  removeActiveCategoryFilter,
  type CategoryFilterState,
} from '../src/lib/category-active-filters'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 同时支持从 apps/web-overlay/test 与 apps/web/test（镜像副本）运行 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

const FULL: CategoryFilterState = { query: 'AI', tag: '开源', subcategoryId: 'sub-1' }

describe('activeCategoryFilters：三维筛选项逐项列出', () => {
  it('无筛选时为空', () => {
    expect(
      activeCategoryFilters({ query: '', tag: null, subcategoryId: null }, null),
    ).toEqual([])
    // 只有空白的关键词不算筛选。
    expect(
      activeCategoryFilters({ query: '   ', tag: null, subcategoryId: null }, null),
    ).toEqual([])
  })

  it('单维只列该项；关键词去首尾空白', () => {
    expect(activeCategoryFilters({ query: '  AI ', tag: null, subcategoryId: null }, null)).toEqual([
      { key: 'query', label: '关键词「AI」' },
    ])
    expect(activeCategoryFilters({ query: '', tag: '开源', subcategoryId: null }, null)).toEqual([
      { key: 'tag', label: '标签 #开源' },
    ])
    expect(
      activeCategoryFilters({ query: '', tag: null, subcategoryId: 'sub-1' }, '推理部署'),
    ).toEqual([{ key: 'subcategory', label: '分区 推理部署' }])
  })

  it('三维全开时按 关键词 → 标签 → 分区 的固定顺序列出', () => {
    expect(activeCategoryFilters(FULL, '推理部署')).toEqual([
      { key: 'query', label: '关键词「AI」' },
      { key: 'tag', label: '标签 #开源' },
      { key: 'subcategory', label: '分区 推理部署' },
    ])
  })

  it('分区 id 在但标题拿不到时不列分区芯片（不编标题）', () => {
    expect(activeCategoryFilters(FULL, null)).toEqual([
      { key: 'query', label: '关键词「AI」' },
      { key: 'tag', label: '标签 #开源' },
    ])
  })
})

describe('removeActiveCategoryFilter：只清自己那一维', () => {
  it('清关键词：标签与分区保留', () => {
    expect(removeActiveCategoryFilter(FULL, 'query')).toEqual({
      query: '',
      tag: '开源',
      subcategoryId: 'sub-1',
    })
  })

  it('清标签：关键词与分区保留', () => {
    expect(removeActiveCategoryFilter(FULL, 'tag')).toEqual({
      query: 'AI',
      tag: null,
      subcategoryId: 'sub-1',
    })
  })

  it('清分区：关键词与标签保留', () => {
    expect(removeActiveCategoryFilter(FULL, 'subcategory')).toEqual({
      query: 'AI',
      tag: '开源',
      subcategoryId: null,
    })
  })
})

describe('源码守卫：FilterBar 的已生效筛选条', () => {
  it('叠加时有汇总条、逐项清除、≥2 项时写明同时满足', () => {
    const src = overlayFile('src/components/category-site-filter-bar.tsx')
    expect(src).toContain('aria-label="已生效的筛选条件"')
    expect(src).toContain('已生效筛选')
    expect(src).toContain('同时满足')
    expect(src).toContain('handleClearChip')
    expect(src).toContain('activeCategoryFilters')
    expect(src).toContain('removeActiveCategoryFilter')
    expect(src).toContain('全部清除')
  })
})

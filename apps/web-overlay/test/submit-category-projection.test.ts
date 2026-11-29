/**
 * /submit 瘦身守卫：分类投影只保留表单骨架，站点条目/图标/策略一律不下传。
 *
 * 变异证明：把 projectSubmitCategories 改回透传全量 item（如 ...item）会红：
 *  - 结构断言：输出字段集合严格等于 id/title/description/enabled/subCategories；
 *  - 体积断言：投影体积远小于原始导航数据（基线 112KB → 骨架 4.6KB 量级）；
 *  - 源码断言：page.tsx 传 categoryOptions、form 消费 categoryOptions，
 *    不再把整份 navigationData 序列化进 RSC flight。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { projectSubmitCategories } from '../src/lib/submit-category-options'
import type { NavigationData } from '../src/types/navigation'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

function makeData(): NavigationData {
  return {
    navigationItems: [
      {
        id: 'cat-1',
        title: '开发工具',
        description: 'dev tools',
        icon: 'https://example.com/icon.png',
        enabled: true,
        harvestPolicy: { mode: 'auto' } as never,
        totalCount: 999,
        subCategories: [
          {
            id: 'sub-1',
            title: '编辑器',
            description: 'editors',
            icon: 'https://example.com/sub.png',
            enabled: true,
            totalCount: 42,
            items: [
              { id: 'site-1', title: 'VSCode', url: 'https://code.visualstudio.com' } as never,
            ],
          },
        ],
        items: [
          { id: 'site-2', title: 'JetBrains', url: 'https://jetbrains.com' } as never,
        ],
      },
    ],
    replacementHistory: [{ id: 'r1' } as never],
  }
}

describe('projectSubmitCategories', () => {
  it('只保留主分类与子分类的骨架字段', () => {
    const out = projectSubmitCategories(makeData())
    expect(Object.keys(out)).toEqual(['navigationItems'])
    const cat = out.navigationItems[0]
    expect(Object.keys(cat).sort()).toEqual(
      ['description', 'enabled', 'id', 'subCategories', 'title'].sort(),
    )
    const sub = cat.subCategories[0]
    expect(Object.keys(sub).sort()).toEqual(
      ['description', 'enabled', 'id', 'title'].sort(),
    )
    expect(cat).toEqual({
      id: 'cat-1',
      title: '开发工具',
      description: 'dev tools',
      enabled: true,
      subCategories: [
        { id: 'sub-1', title: '编辑器', description: 'editors', enabled: true },
      ],
    })
  })

  it('丢弃站点条目、图标、策略、替换历史', () => {
    const out = projectSubmitCategories(makeData())
    const json = JSON.stringify(out)
    for (const forbidden of [
      'site-1', 'site-2', 'icon.png', 'harvestPolicy', 'replacementHistory',
      'totalCount', 'VSCode', 'JetBrains',
    ]) {
      expect(json).not.toContain(forbidden)
    }
  })

  it('空输入安全', () => {
    expect(projectSubmitCategories({} as NavigationData)).toEqual({ navigationItems: [] })
    expect(projectSubmitCategories({ navigationItems: [] })).toEqual({ navigationItems: [] })
  })

  it('投影体积远小于原始导航数据（非伪：改回全量透传必失败）', () => {
    const data = makeData()
    const full = Buffer.byteLength(JSON.stringify(data))
    const skeleton = Buffer.byteLength(JSON.stringify(projectSubmitCategories(data)))
    expect(skeleton).toBeLessThan(full / 2)
  })
})

describe('/submit 源码瘦身守卫（RSC flight 不再塞整棵导航树）', () => {
  it('page.tsx 传投影后的 categoryOptions，不直接传整份 navigationData', () => {
    const page = read('src/app/submit/page.tsx')
    expect(page).toContain('projectSubmitCategories')
    expect(page).toContain('categoryOptions={categoryOptions}')
    expect(page).not.toContain('navigationData={navigationData}')
  })

  it('SubmissionForm 消费 categoryOptions，props 类型不再是 NavigationData', () => {
    const form = read('src/components/submission-form.tsx')
    expect(form).toContain('SubmitCategoryOptions')
    expect(form).toContain('categoryOptions.navigationItems')
    expect(form).not.toContain('navigationData')
  })
})

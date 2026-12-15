/**
 * 公开文案收口守卫：存量专题描述与站内快讯里的内部说法
 * （字段名、表名、源码路径、内部路由）不得露给访客；
 * 正常文案原样通过，不误伤。
 */
import { describe, expect, it } from 'vitest'
import {
  humanizeCollectionDescription,
  humanizeNewsCopy,
} from '../src/lib/public-copy'

describe('humanizeCollectionDescription', () => {
  it('已知内部描述整句换用户说法', () => {
    expect(
      humanizeCollectionDescription(
        '「开源」不再是一个类目：这里按 facets.pricing=open_source 承接，付费模式是分面属性而不是分类轴',
      ),
    ).toBe('用免费开源工具替代常见付费软件，逐个挑过、可以直接上手')
    expect(
      humanizeCollectionDescription(
        '「最新/热门」类目退役后的时效轴落地页：跨领域人工挑选，配合 /hot 排序使用',
      ),
    ).toBe('站长跨领域人工挑选的近期好站，配合热度榜一起看')
  })

  it('未知描述里的内部字段/路由做定点清理', () => {
    const out = humanizeCollectionDescription('按 facets.pricing=open_source 挑选，参考 /hot')
    expect(out).not.toContain('facets')
    expect(out).not.toContain('/hot')
  })

  it('正常描述原样通过，空值返回 null', () => {
    expect(humanizeCollectionDescription('适合新手的写作工具合集')).toBe(
      '适合新手的写作工具合集',
    )
    expect(humanizeCollectionDescription(null)).toBeNull()
    expect(humanizeCollectionDescription('')).toBeNull()
  })
})

describe('humanizeNewsCopy', () => {
  it('表名/字段名/源码路径全部去掉，数字保留', () => {
    const cases: Array<[string, string[]]> = [
      ['按库内实算：在架站点 6677 个（deleted_at IS NULL）、分类节点 255 个', ['6677', '255']],
      ['categories 表现有 255 行：parent_id 为空的一级分类 15 个，子分类 240 个', ['255', '15', '240']],
      ['在架 6677 个站点中，health_ok 为 1 的 5221 个，为 0 的 1228 个', ['5221', '1228']],
      ['收藏删除后进入回收站（apps/web-overlay/src/lib/favorites-trash.ts:23）', ['回收站']],
      ['scene_submissions 表当前 0 条记录', ['投稿']],
    ]
    for (const [input, kept] of cases) {
      const out = humanizeNewsCopy(input)
      expect(out).not.toMatch(/deleted_at|parent_id|health_ok|scene_submissions|apps\/|categories 表/)
      for (const token of kept) expect(out).toContain(token)
    }
  })

  it('正常快讯原样通过', () => {
    expect(humanizeNewsCopy('本周新增 12 个 AI 写作站点')).toBe('本周新增 12 个 AI 写作站点')
    expect(humanizeNewsCopy(null)).toBe('')
  })
})

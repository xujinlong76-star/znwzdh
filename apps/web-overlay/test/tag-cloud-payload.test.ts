import { describe, expect, it } from 'vitest'
import { buildTagCloudPayload } from '../src/lib/tag-cloud-payload'

const row = (name: string, count: number, extra: Record<string, unknown> = {}) => ({
  id: `uuid-${name}`,
  name,
  slug: name,
  count,
  group: 'topic',
  color: null,
  description: '不应进首屏的长描述',
  aliases: ['别名'],
  ...extra,
})

describe('buildTagCloudPayload（标签云首屏瘦身）', () => {
  it('只下发核心档瘦身行，长尾只进聚合统计', () => {
    const payload = buildTagCloudPayload([
      row('开源', 575),
      row('中文', 391),
      row('长尾甲', 1),
      row('长尾乙', 1),
      row('双站', 2),
    ])
    expect(payload).not.toBeNull()
    expect(payload!.tags.map((t) => t.slug)).toEqual(['开源', '中文', '双站'])
    // 瘦身行只有渲染四字段，id 用 slug 不带 UUID
    expect(Object.keys(payload!.tags[0]!).sort()).toEqual(['count', 'id', 'name', 'slug'])
    expect(payload!.tags[0]!.id).toBe('开源')
    expect(payload!.summary).toEqual({
      total: 5,
      multiTags: 3,
      singleTags: 2,
      heavyTags: 2,
      coveredSites: 970,
    })
  })

  it('坏行丢弃、非数组返回 null 走降级', () => {
    expect(buildTagCloudPayload(null)).toBeNull()
    expect(buildTagCloudPayload({ items: [] })).toBeNull()
    const payload = buildTagCloudPayload([
      row('好', 3),
      { name: '', slug: 'x', count: 5 },
      { name: '缺 slug', count: 5 },
      { name: '计数坏', slug: 'bad', count: Number.NaN },
      null,
      'junk',
    ])
    expect(payload!.tags).toHaveLength(1)
    expect(payload!.summary.total).toBe(1)
  })

  it('空数组是合法空库，不冒充取数失败', () => {
    const payload = buildTagCloudPayload([])
    expect(payload!.tags).toEqual([])
    expect(payload!.summary.total).toBe(0)
  })
})

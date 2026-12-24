import { describe, expect, it } from 'vitest'

import {
  HOT_TAGS,
  SORT_DEGENERATE_NOTE,
  TOPIC_COLLECTIONS,
  resolveActiveTopicId,
} from '../src/components/plugin-market-board-support'

/**
 * plugin-market-board-support 守卫（2026-12-25 每小时维护轮真提取）：
 * 专题胶囊/热门标签/排序退化文案与专题高亮反推从主板逐字搬移，
 * 本测试钉住提取后的纯函数语义，防后续改动悄悄漂移。
 */
describe('resolveActiveTopicId（专题高亮反推）', () => {
  it('搜索词命中专题 q 且类型不冲突时高亮该专题', () => {
    expect(resolveActiveTopicId('', '极客', 'new')).toBe('geek')
  })

  it('搜索词未命中任何专题时不高亮', () => {
    expect(resolveActiveTopicId('', '不存在的词', 'new')).toBe('')
  })

  it('类型命中专题 kind 时高亮该专题', () => {
    expect(resolveActiveTopicId('theme', '', 'new')).toBe('theme')
    expect(resolveActiveTopicId('workspace-preset', '', 'new')).toBe('devops')
  })

  it('无搜索无类型时：飙升排序高亮飙升榜，其余高亮全部', () => {
    expect(resolveActiveTopicId('', '', 'trending')).toBe('trending')
    expect(resolveActiveTopicId('', '', 'new')).toBe('all')
  })
})

describe('专题/标签/退化文案常量', () => {
  it('专题胶囊六枚、热门标签七枚，id 不重复', () => {
    expect(TOPIC_COLLECTIONS).toHaveLength(6)
    expect(new Set(TOPIC_COLLECTIONS.map((t) => t.id)).size).toBe(6)
    expect(HOT_TAGS).toHaveLength(7)
  })

  it('排序退化文案四档齐全且非空', () => {
    for (const kind of ['install', 'star', 'review', 'trending'] as const) {
      expect(SORT_DEGENERATE_NOTE[kind].length).toBeGreaterThan(0)
    }
  })
})

/**
 * VideoObject Clip 章节脏数据守卫（#844，fixall 2027-01-02 13:17 周期）：
 * chapters 来自采集/AI 写入的 JSON，形状不可信——非数组、null 元素、
 * title 非字符串、endTime/start 非有限数时，详情页 JSON-LD 生成不得抛错
 * 炸整页；脏 Clip 跳过，合法章节保留，终点只认真实数据不编造。
 */
import { describe, expect, it } from 'vitest'
import { generateVideoObjectSchema } from '../src/lib/video-seo'
import { chapterStartSec } from '../src/types/navigation'
import type { NavigationSubItem } from '../src/types/navigation'

function makeItem(chapters: unknown, durationSec: unknown = 600): NavigationSubItem {
  return {
    id: 'vid_dirty_chapter',
    title: '脏章节样本视频',
    href: 'https://www.bilibili.com/video/BV1dirty',
    description: '用于验证 VideoObject 章节脏数据不炸页的样本。',
    icon: 'https://i0.hdslb.com/bfs/archive/sample.jpg',
    enabled: true,
    videoConfig: {
      type: 'bilibili',
      bvid: 'BV1dirty',
      durationSec,
      chapters,
    },
  } as unknown as NavigationSubItem
}

describe('VideoObject Clip 脏章节不炸页', () => {
  it('chapters 非数组（字符串/对象）时不抛错且无 hasPart', () => {
    for (const bad of ['章节字符串', { title: '单对象' }, 42, null]) {
      const schema = generateVideoObjectSchema(makeItem(bad), 'https://www.58q8.com')
      expect(schema).not.toHaveProperty('hasPart')
    }
  })

  it('null/非对象元素与脏 title 跳过，合法章节保留', () => {
    const schema = generateVideoObjectSchema(
      makeItem([
        null,
        '字符串元素',
        { title: 123, startTime: 0, endTime: 60 },
        { title: '   ', startTime: 60, endTime: 120 },
        { title: '合法章节', startTime: 120, endTime: 240 },
      ]),
      'https://www.58q8.com',
    )
    expect(schema.hasPart).toEqual([
      {
        '@type': 'Clip',
        name: '合法章节',
        startOffset: 120,
        endOffset: 240,
        url: 'https://www.58q8.com/videos/v/vid_dirty_chapter?t=120',
      },
    ])
  })

  it('脏 start/end（NaN/Infinity/负数/字符串）不产出非法 Clip，终点回落下一章/时长', () => {
    const schema = generateVideoObjectSchema(
      makeItem([
        { title: '起点NaN', startTime: Number.NaN, endTime: 'soon' },
        { title: '正常章', startTime: 30.9, endTime: Number.POSITIVE_INFINITY },
        { title: '末章', startTime: -5 },
      ]),
      'https://www.58q8.com',
    )
    const clips = schema.hasPart as Array<Record<string, unknown>>
    for (const clip of clips) {
      expect(Number.isFinite(clip.startOffset as number)).toBe(true)
      expect(Number.isFinite(clip.endOffset as number)).toBe(true)
      expect(clip.endOffset as number).toBeGreaterThan(clip.startOffset as number)
    }
    // 起点 NaN 的章节不得以 NaN 偏移出现；正常章起点取整、终点认下一章起点或总时长
    expect(clips.map((c) => c.name)).not.toContain('起点NaN')
    expect(clips.find((c) => c.name === '正常章')?.startOffset).toBe(30)
  })

  it('durationSec 脏值时末章无真实终点则不编造 Clip', () => {
    const schema = generateVideoObjectSchema(
      makeItem([{ title: '只有一章', startTime: 0 }], '600'),
      'https://www.58q8.com',
    )
    expect(schema).not.toHaveProperty('hasPart')
    expect(schema).not.toHaveProperty('duration')
  })

  it('chapterStartSec 对 null/脏值回落 0、合法值不回退', () => {
    expect(chapterStartSec(null as never)).toBe(0)
    expect(chapterStartSec(undefined as never)).toBe(0)
    expect(chapterStartSec({ title: 't', timeSec: Number.NaN, startTime: 45 })).toBe(45)
    expect(chapterStartSec({ title: 't', timeSec: -3, startTime: 45 })).toBe(45)
    expect(chapterStartSec({ title: 't', timeSec: 12, startTime: 3 })).toBe(12)
  })
})

import { describe, expect, it } from 'vitest'
import {
  formatZhDate,
  formatZhDateMinute,
  formatZhDateOnly,
  formatZhNumber,
  formatZhTime,
} from '@/lib/date-format'

// 守卫：格式化必须固定 Asia/Shanghai，否则 UTC 服务器与东八区浏览器渲染文本不一致（React #418）。
describe('date-format (Asia/Shanghai pinned)', () => {
  const ts = new Date('2026-12-12T12:00:00Z').getTime()

  it('formatZhDate renders UTC noon as 20:00 in Asia/Shanghai', () => {
    const out = formatZhDate(ts)
    expect(out).toContain('2026/12/12')
    expect(out).toContain('20:00:00')
    expect(out).not.toContain('12:00:00')
  })

  it('formatZhDateMinute renders UTC noon as 20:00 in Asia/Shanghai', () => {
    expect(formatZhDateMinute(ts)).toContain('20:00')
  })

  it('formatZhDateOnly keeps the Shanghai calendar day', () => {
    // 2026-12-12T20:30:00Z is already 2026-12-13 in Asia/Shanghai.
    const late = new Date('2026-12-12T20:30:00Z').getTime()
    expect(formatZhDateOnly(late)).toContain('2026/12/13')
  })

  it('formatZhTime renders UTC noon as 20:00:00 in Asia/Shanghai', () => {
    expect(formatZhTime(ts)).toContain('20:00:00')
  })

  it('formatZhNumber groups thousands', () => {
    expect(formatZhNumber(1234567)).toBe('1,234,567')
  })
})

/**
 * lib/seo/site-dates 单测（#901）：日期守卫唯一口径，固定注入时刻，
 * 不读真实时钟。覆盖秒/毫秒归一、非法/未来省略、可见层同源守卫。
 */
import { describe, expect, it } from 'vitest'
import {
  formatArchiveDay,
  siteIsoDate,
  siteTimestampMs,
  visibleSiteUpdatedMs,
} from '../src/lib/seo/site-dates'

const NOW = Date.UTC(2026, 6, 1)
const CREATED = Date.UTC(2025, 0, 2)
const UPDATED = Date.UTC(2026, 5, 6)

describe('siteTimestampMs', () => {
  it('毫秒原样、秒乘 1000', () => {
    expect(siteTimestampMs(UPDATED)).toBe(UPDATED)
    expect(siteTimestampMs(Math.floor(UPDATED / 1000))).toBe(Math.floor(UPDATED / 1000) * 1000)
  })
  it('非法一律 null', () => {
    for (const bad of [undefined, null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(siteTimestampMs(bad)).toBeNull()
    }
  })
})

describe('siteIsoDate', () => {
  it('合法时间戳出 ISO 8601', () => {
    expect(siteIsoDate(UPDATED, NOW)).toBe(new Date(UPDATED).toISOString())
  })
  it('未来超 24h 容忍窗省略，窗内保留', () => {
    expect(siteIsoDate(NOW + 12 * 3600 * 1000, NOW)).not.toBeNull()
    expect(siteIsoDate(NOW + 48 * 3600 * 1000, NOW)).toBeNull()
  })
  it('nowMs 非法省略，不回退真实时钟', () => {
    expect(siteIsoDate(UPDATED, Number.NaN)).toBeNull()
  })
})

describe('visibleSiteUpdatedMs', () => {
  it('正常更新时间返回毫秒', () => {
    expect(visibleSiteUpdatedMs(UPDATED, CREATED, NOW)).toBe(UPDATED)
    expect(visibleSiteUpdatedMs(Math.floor(UPDATED / 1000), Math.floor(CREATED / 1000), NOW)).toBe(
      Math.floor(UPDATED / 1000) * 1000,
    )
  })
  it('未来/非法/早于收录整行省略', () => {
    expect(visibleSiteUpdatedMs(NOW + 48 * 3600 * 1000, CREATED, NOW)).toBeNull()
    expect(visibleSiteUpdatedMs(null, CREATED, NOW)).toBeNull()
    expect(visibleSiteUpdatedMs(CREATED, UPDATED, NOW)).toBeNull()
    expect(visibleSiteUpdatedMs(UPDATED, CREATED, Number.NaN)).toBeNull()
  })
  it('createdAt 缺失不误杀', () => {
    expect(visibleSiteUpdatedMs(UPDATED, null, NOW)).toBe(UPDATED)
  })
})

describe('formatArchiveDay', () => {
  it('合法毫秒出日期，缺失/非法 null', () => {
    expect(formatArchiveDay(UPDATED)).toBe(
      new Date(UPDATED).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }),
    )
    expect(formatArchiveDay(null)).toBeNull()
    expect(formatArchiveDay(0)).toBeNull()
    expect(formatArchiveDay(Number.NaN)).toBeNull()
    // 超出 Date 可表示范围（>8.64e15）toLocaleDateString 抛 RangeError，整行省略不崩页
    expect(formatArchiveDay(9e15)).toBeNull()
  })
  it('秒级契约时间戳先归一，不渲染成 1970 年', () => {
    const sec = Math.floor(UPDATED / 1000)
    expect(formatArchiveDay(sec)).toBe(formatArchiveDay(UPDATED))
    expect(formatArchiveDay(sec)).not.toContain('1970')
  })
  it('传 nowMs 时未来超 24h 容忍窗省略，与 JSON-LD 同口径', () => {
    expect(formatArchiveDay(NOW + 48 * 3600 * 1000, NOW)).toBeNull()
    expect(formatArchiveDay(Math.floor((NOW + 48 * 3600 * 1000) / 1000), NOW)).toBeNull()
    expect(formatArchiveDay(NOW + 12 * 3600 * 1000, NOW)).not.toBeNull()
    expect(formatArchiveDay(UPDATED, Number.NaN)).toBeNull()
  })
})

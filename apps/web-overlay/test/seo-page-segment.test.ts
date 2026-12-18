import { describe, expect, it } from 'vitest'
import { parsePageSegment } from '../src/lib/seo/page-segment'

/**
 * 分页段规范拼写契约锁（fixall 2026-12-18）。
 *
 * 注释契约点名 `/p/2%20` 一律 404，但旧实现先 trim 再校验：proxy 闸看到
 * 编码形态 "2%20" 返回 null，页面层拿到 Next 解码后的 "2 " 却 trim 通过
 * 返回 2——两层口径分叉，闸覆盖范围一变就会放出重复拼写 200 页。
 * 这里锁住：只有正整数规范拼写通过，一切变体（含首尾空白）返回 null。
 */
describe('parsePageSegment', () => {
  it('规范拼写通过', () => {
    expect(parsePageSegment('1')).toBe(1)
    expect(parsePageSegment('2')).toBe(2)
    expect(parsePageSegment('168')).toBe(168)
  })

  it('拼写变体一律拒绝（调用方 404，不造重复页）', () => {
    expect(parsePageSegment('01')).toBeNull()
    expect(parsePageSegment('0')).toBeNull()
    expect(parsePageSegment('+2')).toBeNull()
    expect(parsePageSegment('2.0')).toBeNull()
    expect(parsePageSegment('-2')).toBeNull()
    expect(parsePageSegment('2e1')).toBeNull()
  })

  it('空白变体拒绝：/p/2%20 解码形态 "2 " 与编码形态 "2%20" 同判 null', () => {
    expect(parsePageSegment('2 ')).toBeNull()
    expect(parsePageSegment(' 2')).toBeNull()
    expect(parsePageSegment('2%20')).toBeNull()
    expect(parsePageSegment('\t2')).toBeNull()
  })

  it('空与超安全整数拒绝', () => {
    expect(parsePageSegment('')).toBeNull()
    expect(parsePageSegment(undefined)).toBeNull()
    expect(parsePageSegment('9007199254740993')).toBeNull()
  })
})

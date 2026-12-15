/**
 * B 站 playurl 探活分类守卫（fullscan-1211）：view 存在但嵌播被地区/版权
 * 限制的视频必须识别为不可播，风控类非 0 不得误杀。
 */
import { describe, expect, it } from 'vitest'
import { classifyBilibiliPlayurl } from '@/lib/video-deadlink-sweeper'

describe('classifyBilibiliPlayurl', () => {
  it('code 0 可播', () => {
    expect(classifyBilibiliPlayurl(0)).toBe('playable')
  })

  it('明确限制码判 embed_blocked', () => {
    expect(classifyBilibiliPlayurl(-10403)).toBe('embed_blocked')
    expect(classifyBilibiliPlayurl(62002)).toBe('embed_blocked')
    expect(classifyBilibiliPlayurl(-404)).toBe('embed_blocked')
  })

  it('风控/未知码不可判定（不误杀）', () => {
    expect(classifyBilibiliPlayurl(-412)).toBe('inconclusive')
    expect(classifyBilibiliPlayurl(-101)).toBe('inconclusive')
    expect(classifyBilibiliPlayurl(999)).toBe('inconclusive')
  })
})

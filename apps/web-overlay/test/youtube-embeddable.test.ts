import { describe, expect, it } from 'vitest'
import {
  classifyYoutubeEmbedError,
  parseYoutubeEmbeddable,
} from '@/lib/youtube-embeddable'

/**
 * M7 守卫（2026-12-11 全站深扫）：YouTube oEmbed 对禁嵌视频仍回 200，
 * 必须从 watch 页 ytInitialPlayerResponse 判 playableInEmbed；
 * 播放器 IFrame API 错误码 101/150（禁嵌）/100（不存在）要能分类。
 */
describe('parseYoutubeEmbeddable', () => {
  it('playableInEmbed:false 判 embed_blocked', () => {
    const html = '<script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK"},"videoDetails":{"videoId":"x"},"playableInEmbed":false};</script>'
    expect(parseYoutubeEmbeddable(html)).toBe('embed_blocked')
  })

  it('playableInEmbed:true 判 embeddable', () => {
    const html = '{"playabilityStatus":{"status":"OK"},"playableInEmbed":true}'
    expect(parseYoutubeEmbeddable(html)).toBe('embeddable')
  })

  it('LOGIN_REQUIRED（年龄限制）判 embed_blocked', () => {
    const html = '{"playabilityStatus":{"status":"LOGIN_REQUIRED","reason":"Sign in to confirm your age"}}'
    expect(parseYoutubeEmbeddable(html)).toBe('embed_blocked')
  })

  it('无信号判 inconclusive（不误杀）', () => {
    expect(parseYoutubeEmbeddable('<html><body>consent wall</body></html>')).toBe('inconclusive')
    expect(parseYoutubeEmbeddable('')).toBe('inconclusive')
  })
})

describe('classifyYoutubeEmbedError', () => {
  it('101/150 禁嵌', () => {
    expect(classifyYoutubeEmbedError(101)).toBe('embed_blocked')
    expect(classifyYoutubeEmbedError(150)).toBe('embed_blocked')
  })

  it('100 不存在，2 参数错，5 播放器错', () => {
    expect(classifyYoutubeEmbedError(100)).toBe('not_found')
    expect(classifyYoutubeEmbedError(2)).toBe('invalid')
    expect(classifyYoutubeEmbedError(5)).toBe('player_error')
    expect(classifyYoutubeEmbedError(999)).toBe('player_error')
  })
})

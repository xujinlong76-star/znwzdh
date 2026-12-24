/**
 * 播放器封面（poster / 分享图）必须走 signIcon 预签代理，
 * 不得直连 selectedVideo.icon / item.icon（B站 hdslb ORB/403 破损）。
 *
 * 结构性守卫：
 *  1. player/page.tsx：VideoPlayerBody 把 locateInitial 结果经 signIcon 预签再下发
 *     （generateMetadata 不用 icon、不预签，标题仍读 initialVideo.title）；
 *  2. video-player-page.tsx：两处 poster 优先读 mediaProxyIconUrl，
 *     不再出现 `poster={selectedVideo.icon}`；
 *  3. videos/v/[id]/page.tsx：分享图与 facade poster 用 signIcon 结果，
 *     不再出现 `imageUrl: item.icon` / `poster={item.icon || null}`。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
function root(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => {
    const norm = p.split('\\').join('/')
    return (norm.includes('/web-overlay/') || norm.endsWith('/web-overlay')) && existsSync(p)
  })
  if (!hit) throw new Error('no overlay root')
  return hit
}
const ROOT = root()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('播放器封面走 signIcon 预签代理', () => {
  it('player/page.tsx 服务端下发前对 initialVideo 调 signIcon', () => {
    const src = read('src/app/videos/player/page.tsx')
    expect(src).toContain('signIcon')
    // 真实签名点在 VideoPlayerBody：rawInitialVideo 预签后才下发给播放器
    expect(src).toMatch(/signIcon\(rawInitialVideo\)/)
    expect(src).toContain('initialVideo={initialVideo}')
  })

  it('video-player-page.tsx 两处 poster 优先 mediaProxyIconUrl，不直连 icon', () => {
    const src = read('src/components/video-player-page.tsx')
    expect(src).not.toContain('poster={selectedVideo.icon}')
    const posters = src.split(/\r?\n/).filter((l) => l.includes('poster={'))
    expect(posters.length, '应至少有两处 poster').toBeGreaterThanOrEqual(2)
    for (const line of posters) {
      expect(line, 'poster 必须优先 mediaProxyIconUrl: ' + line.trim()).toMatch(/mediaProxyIconUrl/)
    }
  })

  it('v/[id]/page.tsx 分享图与 facade poster 用签名结果，不直连 item.icon', () => {
    const src = read('src/app/videos/v/[id]/page.tsx')
    expect(src).toContain('signIcon')
    expect(src).not.toContain('imageUrl: item.icon || null')
    expect(src).not.toContain('poster={item.icon || null}')
    expect(src).toMatch(/mediaProxyIconUrl/)
  })
})

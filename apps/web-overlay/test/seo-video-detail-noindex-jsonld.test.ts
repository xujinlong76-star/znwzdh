import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /videos/v/[id] noindex 态 JSON-LD（#844）：metadata 在
 * videoConfig.indexable=false / healthStatus=broken / item.enabled=false
 * 时下 noindex,follow，但正文 VideoObject+BreadcrumbList JSON-LD 此前
 * 只按 siteUrl 门控、无条件输出——给不收录页盖结构化数据污染索引信号，
 * 且 metadata 与 sitemap 各写一份判定。修复后三处共用
 * isVideoSitemapIndexable 同源判定。静默回归运行时不报错，故读源码
 * 锁住（仿 seo-scene-detail-degraded-noindex）。
 */
describe('/videos/v/[id] noindex 态关闭 JSON-LD', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/videos/v/[id]/page.tsx', import.meta.url)),
    'utf8',
  )
  const lib = readFileSync(
    fileURLToPath(new URL('../src/lib/video-seo.ts', import.meta.url)),
    'utf8',
  )

  it('判定函数导出且口径含 indexable/broken/enabled/videoConfig', () => {
    expect(lib).toContain('export function isVideoSitemapIndexable')
    expect(lib).toContain('!!item.videoConfig &&')
    expect(lib).toContain("item.videoConfig.healthStatus !== 'broken'")
    expect(lib).toContain('item.videoConfig.indexable !== false')
    expect(lib).toContain('item.enabled !== false')
  })

  it('metadata robots 走共享判定，不再自写一份', () => {
    expect(page).toContain('const isIndexable = isVideoSitemapIndexable(item)')
    expect(page).not.toContain('vc?.indexable !== false')
  })

  it('JSON-LD 按 siteUrl 与可收录双门控，可见面包屑保留', () => {
    expect(page).toContain(
      'const jsonLdPayload = siteUrl && isVideoSitemapIndexable(item)',
    )
    expect(page).toContain('aria-label="Breadcrumb"')
  })
})

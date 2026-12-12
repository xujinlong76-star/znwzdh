/**
 * 桌面深度测试修复线 G 守卫（2026-12-12 23:06 桌面深测）。
 * 源码级断言锁住本批修复点，防回退；行为级用例在 search-page.test.ts。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('桌面深测 G 线修复守卫', () => {
  it('设置页探活失败降级本机可用，不整页 error', () => {
    const src = overlaySource('src/hooks/use-me-settings.ts')
    expect(src).toContain('当前改动先保存在本机')
    expect(src).not.toContain("setError(\n          isNetworkSessionFailure(probe)")
  })

  it('反馈与注册请求带超时兜底', () => {
    expect(overlaySource('src/components/user-center/submission-feedback-view.tsx')).toContain(
      'AbortSignal.timeout(10_000)',
    )
    expect(overlaySource('src/app/auth/signup/page.tsx')).toContain('AbortSignal.timeout(15_000)')
  })

  it('分面计数标注全站分布且零计数选项隐藏', () => {
    const src = overlaySource('src/components/search-facet-bar.tsx')
    expect(src).toContain('计数为全站分布')
    expect(src).toContain('opt.count > 0')
  })

  it('插件徽章 title 不露字段名', () => {
    const src = overlaySource('src/components/plugins/plugin-card.tsx')
    expect(src).not.toContain('写入 authorVerified 字段')
  })

  it('similar 热门入口有空态文案', () => {
    expect(overlaySource('src/components/similar-hub-client.tsx')).toContain('热门入口暂时取不到')
  })

  it('drama 页带面包屑与页脚', () => {
    const src = overlaySource('src/app/drama/page.tsx')
    expect(src).toContain('<Breadcrumbs')
    expect(src).toContain('<Footer />')
  })

  it('简报历史有日期跳转锚点', () => {
    const src = overlaySource('src/app/brief/brief-timeline.tsx')
    expect(src).toContain('按日期跳转')
    expect(src).toContain('id={`brief-${day.date}`}')
  })

  it('收藏计数文案区分全站与本人状态', () => {
    expect(overlaySource('src/lib/site-decision.ts')).toContain('还没有用户收藏这个站')
    expect(overlaySource('src/components/site-decision-kit.tsx')).toContain('暂无用户收藏')
  })
})

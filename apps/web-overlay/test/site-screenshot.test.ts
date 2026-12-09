import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { screenshotSrc } from '../src/components/site-screenshot'

/**
 * 详情页截图槽两态（U-5）：
 *  - 有合规 screenshotKey（站内资产路径 / http(s) URL）→ 渲染真图；
 *  - 无 key / 不合规 key → 真实占位（图标 +「暂无截图」），绝不拿占位冒充截图。
 *
 * screenshotSrc 口径与 #308 决策五件套的截图槽逐字一致，两处共用同一契约：
 * 采集管线写 `/api/hub/assets/screenshots/<file>`，两个槽都能渲染。
 * 组件渲染本身由 CDP 样本验收覆盖（node 环境无 RTL，见 hot-report-click 注释）。
 */

describe('screenshotSrc', () => {
  it('站内资产路径原样通过（采集管线写入形态）', () => {
    expect(screenshotSrc('/api/hub/assets/screenshots/cursor-abc12345.jpg')).toBe(
      '/api/hub/assets/screenshots/cursor-abc12345.jpg',
    )
  })

  it('完整 http(s) URL 通过', () => {
    expect(screenshotSrc('https://cdn.example.com/a.jpg')).toBe('https://cdn.example.com/a.jpg')
    expect(screenshotSrc('http://cdn.example.com/a.jpg')).toBe('http://cdn.example.com/a.jpg')
  })

  it('null / undefined / 空串 → null（走真实占位）', () => {
    expect(screenshotSrc(null)).toBeNull()
    expect(screenshotSrc(undefined)).toBeNull()
    expect(screenshotSrc('')).toBeNull()
    expect(screenshotSrc('   ')).toBeNull()
  })

  it('裸 key / 相对路径 / 危险协议 → null（不拼路径、不渲染）', () => {
    expect(screenshotSrc('cursor-abc12345.jpg')).toBeNull()
    expect(screenshotSrc('screenshots/a.jpg')).toBeNull()
    expect(screenshotSrc('javascript:alert(1)')).toBeNull()
    expect(screenshotSrc('data:image/png;base64,AAAA')).toBeNull()
  })
});

describe('详情页接线', () => {
  const detail = readFileSync(
    join(import.meta.dirname, '..', 'src', 'components', 'site-detail-view.tsx'),
    'utf8',
  )
  const slot = readFileSync(
    join(import.meta.dirname, '..', 'src', 'components', 'site-screenshot.tsx'),
    'utf8',
  )

  it('详情页把 site.screenshotKey 传给截图槽', () => {
    expect(detail).toContain('<SiteScreenshot')
    expect(detail).toContain('screenshotKey={site.screenshotKey ?? null}')
  })

  it('截图槽两态齐全：真图 img 与「暂无截图」占位都在', () => {
    expect(slot).toContain('界面截图')
    expect(slot).toContain('暂无截图')
    expect(slot).toContain('<SiteFavicon')
  })
});

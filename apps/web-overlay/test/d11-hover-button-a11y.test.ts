import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

/**
 * D-11 守卫（2026-12-11 全站深扫）：悬停才现的图标按钮必须键盘可见
 * （focus-visible:opacity-100）、触屏可见（pointer-coarse:opacity-100），
 * 且触控区 ≥44px（min-h-11 min-w-11）。键盘 Tab 到不可见按钮、触屏
 * 无 hover 永不可见都是真实可用性缺陷。
 */
describe('D-11 悬停图标按钮可达性', () => {
  it('dashboard-slow-routes 复制按钮：focus/触屏可见 + 44px 触控区', () => {
    const src = read('src/components/admin/dashboard/dashboard-slow-routes.tsx')
    expect(src).toContain('focus-visible:opacity-100')
    expect(src).toContain('pointer-coarse:opacity-100')
    expect(src).toContain('min-h-11 min-w-11')
    expect(src).not.toContain('h-5 w-5 p-0 opacity-0')
  })

  it('favorites-dock-widget 两个复制按钮：focus/触屏可见 + 44px 触控区', () => {
    const src = read('src/components/modular/modules/favorites-dock-widget.tsx')
    expect(src.split('focus-visible:opacity-100').length - 1).toBeGreaterThanOrEqual(2)
    expect(src.split('pointer-coarse:opacity-100').length - 1).toBeGreaterThanOrEqual(2)
    expect(src.split('min-h-11 min-w-11').length - 1).toBeGreaterThanOrEqual(2)
    expect(src).not.toContain('opacity-0 group-hover:opacity-100 p-0.5')
  })

  it('video-card 稍后再看/离线清单图标按钮：aria-label+aria-pressed+44px 触控区', () => {
    const src = read('src/components/video-card.tsx')
    // 纯图标按钮只有 title 时读屏无可靠名称、开关状态不可见
    expect(src).toContain('aria-pressed={inWatchLater}')
    expect(src).toContain('aria-pressed={isSavedOffline}')
    expect(src).toContain("aria-label={`${inWatchLater ? '移出稍后再看' : '稍后再看'}：${item.title}`}")
    expect(src).toContain("aria-label={`${isSavedOffline ? '已在离线清单' : '保存到离线清单'}：${item.title}`}")
    expect(src.split('min-h-11 min-w-11').length - 1).toBeGreaterThanOrEqual(2)
  })
})

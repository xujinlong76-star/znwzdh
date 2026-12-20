'use client'

/**
 * 守卫：触控命中区 ≥44px（2026-12-17 触控残留最小簇）
 *
 * /me 主题快速切换钮（ThemeQuickToggle）与 /hot RANK_DOMAINS 切换 chips
 * 的视觉高度均 <44px（py-1 + text-xs ≈ 26px），必须补 ≥44px 触控命中区。
 *
 * 2026-12-20 机制对齐（W640）：verify 线 cherry-pick 冲突解取了
 * pointer-coarse:min-h-11 触控档（92854bedb 侧；团队演进方向
 * ::after 扩区 → pointer-coarse，8f698ee15 自述），视觉不变、仅粗指针生效。
 * 本守卫钉「视觉锚点 + 粗指针 44px 触控档在位」这一语义结构，
 * 不钉具体类串字面量。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 事实源是 overlay，镜像侧测试也读 overlay 源码
const SRC = resolve(__dirname, '..', '..', 'web-overlay', 'src')

function readOverlay(rel: string): string {
  return readFileSync(resolve(SRC, rel), 'utf8')
}

function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

describe('触控命中区守卫：/me 主题钮 + /hot chips ≥44px', () => {
  it('theme-quick-toggle.tsx 按钮类串必须含 pointer-coarse:min-h-11 触控档', () => {
    const src = stripComments(readOverlay('components/user-center/dashboard/theme-quick-toggle.tsx'))
    const btnMatch = src.match(/className=\{cn\(\s*'([^']+)'/)
    expect(btnMatch, '未定位到主题钮按钮（cn( 首参类串）').toBeTruthy()
    const cls = btnMatch![1]
    // 视觉锚点（确认取的仍是同一个按钮）+ 粗指针 44px 触控档
    expect(cls).toMatch(/px-2\.5 py-1 text-xs/)
    expect(cls).toMatch(/pointer-coarse:min-h-11/)
  })

  it('hot-view.tsx RANK_DOMAINS 按钮类串（active + inactive）必须含 pointer-coarse:min-h-11 触控档', () => {
    const src = stripComments(readOverlay('app/hot/hot-view.tsx'))
    const branches = src.match(/domain === d\.id\s*\?\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'/)
    expect(branches, '未定位到 RANK_DOMAINS 三元类串').toBeTruthy()
    const activeCls = branches![1]
    const inactiveCls = branches![2]
    for (const cls of [activeCls, inactiveCls]) {
      // chips 视觉锚点（分段断言，类间有 border/bg 等，不钉相邻顺序）+ 粗指针 44px 触控档
      expect(cls).toMatch(/rounded-full/)
      expect(cls).toMatch(/px-2\.5 py-1 text-xs/)
      expect(cls).toMatch(/pointer-coarse:min-h-11/)
    }
  })
})

'use client'

/**
 * 守卫：触控命中区 ≥44px（2026-12-17 触控残留最小簇）
 *
 * /me 主题快速切换钮（ThemeQuickToggle）与 /hot RANK_DOMAINS 切换 chips
 * 的视觉高度均 <44px（py-1 + text-xs ≈ 26px），必须用 ::after -inset 扩命中区至 ≥44px。
 *
 * 断言结构关系（relative + after:absolute + after:-inset-[Npx] + after:content-[...]），
 * 不钉具体 Npx 数值与引号转义写法——只要命中区扩展机制在位即可。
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
  it('theme-quick-toggle.tsx 按钮类串必须含 ::after -inset 命中区扩展', () => {
    const src = stripComments(readOverlay('components/user-center/dashboard/theme-quick-toggle.tsx'))
    const btnMatch = src.match(/className=\{cn\(\s*'([^']+)'/)
    expect(btnMatch).toBeTruthy()
    const cls = btnMatch![1]
    expect(cls).toMatch(/relative/)
    expect(cls).toMatch(/after:absolute/)
    expect(cls).toMatch(/after:-inset-\[/)
    expect(cls).toMatch(/after:content-(?:\[|')/)
  })

  it('hot-view.tsx RANK_DOMAINS 按钮类串（active + inactive）必须含 ::after -inset 命中区扩展', () => {
    const src = stripComments(readOverlay('app/hot/hot-view.tsx'))
    const branches = src.match(/domain === d\.id\s*\?\s*'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'/)
    expect(branches).toBeTruthy()
    const activeCls = branches![1]
    const inactiveCls = branches![2]
    for (const cls of [activeCls, inactiveCls]) {
      expect(cls).toMatch(/relative/)
      expect(cls).toMatch(/after:absolute/)
      expect(cls).toMatch(/after:-inset-\[/)
      expect(cls).toMatch(/after:content-(?:\[|')/)
    }
  })
})
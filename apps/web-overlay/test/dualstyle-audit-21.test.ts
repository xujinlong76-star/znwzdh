/**
 * 单21：双风格全站一致性终审守卫（2026-12-25，先红后绿）。
 *
 * 1) search 页视频推广条与「相关替代与对标」条带改走语义 primary token（消除 editorial 蓝条 / atelier 琥珀条串色）。
 * 2) marketplace 英雄区 Taps 订阅源 / AI 生成插件改走语义 primary token（消除 editorial 冷紫串色）。
 * 3) auth/signin TabsList 改为 h-auto min-h-11，atelier 激活 tab 去重影，杜绝 44px 页签溢出 36px 轨道。
 * 4) home 降级条「重试」与分类区两处「展开全部」移动端均 >=44px（min-h-11 sm:min-h-*）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..', '..')
const readOverlay = (rel: string) => readFileSync(resolve(REPO, 'apps/web-overlay', rel), 'utf8')

describe('单21 · 双风格全站一致性与移动端触控回归守卫', () => {
  it('search 页视频推广条与相关替代条带使用语义 primary token（零跨风格串色）', () => {
    const src = readOverlay('src/app/search/search-results.tsx') + '\n' + readOverlay('src/app/search/search-results-extras.tsx')
    const relStart = src.indexOf('aria-label="相关替代与对标方案"')
    const relSection = src.slice(Math.max(0, relStart - 60), relStart + 400)
    expect(relStart).toBeGreaterThan(-1)
    expect(relSection).not.toContain('border-amber-500/25')
    expect(relSection).not.toContain('text-amber-700')
    expect(relSection).toContain('border-primary/20')
    expect(relSection).toContain('text-primary')

    const videoAnchor = src.indexOf('在精选技术视频库中搜索')
    expect(videoAnchor).toBeGreaterThan(-1)
    const videoBlock = src.slice(Math.max(0, videoAnchor - 600), videoAnchor + 650)
    expect(videoBlock).not.toContain('bg-blue-600')
    expect(videoBlock).not.toContain('border-blue-500/25')
    expect(videoBlock).toContain('border-primary/20')
    expect(videoBlock).toContain('bg-primary text-primary-foreground')
  })

  it('marketplace 英雄区 Taps 订阅源与 AI 生成插件使用语义 primary token', () => {
    const src = readOverlay('src/components/plugin-market-board.tsx')
    const tapsAnchor = src.indexOf('aria-label="订阅源（Taps 订阅源）"')
    expect(tapsAnchor).toBeGreaterThan(-1)
    const tapsBlock = src.slice(tapsAnchor, tapsAnchor + 300)
    expect(tapsBlock).not.toContain('indigo-500')
    expect(tapsBlock).toContain('border-primary/30')
    expect(tapsBlock).toContain('text-primary')

    const aiAnchor = src.indexOf('<span>✨ AI 生成插件</span>')
    expect(aiAnchor).toBeGreaterThan(-1)
    const aiBlock = src.slice(Math.max(0, aiAnchor - 350), aiAnchor)
    expect(aiBlock).not.toContain('violet-600')
    expect(aiBlock).toContain('bg-primary')
    expect(aiBlock).toContain('text-primary-foreground')
  })

  it('auth/signin TabsList 高度适配 44px 页签且 atelier 激活页签无外溢阴影', () => {
    const signin = readOverlay('src/app/auth/signin/page.tsx')
    const listStart = signin.indexOf('<TabsList ')
    expect(listStart).toBeGreaterThan(-1)
    const listTag = signin.slice(listStart, signin.indexOf('>', listStart) + 1)
    expect(listTag).toContain('h-auto')
    expect(listTag).toContain('min-h-11')

    const css = readOverlay('src/styles/visual-styles.css')
    expect(css).toMatch(/\[data-visual-style="atelier"\][\s\S]*\[role="tablist"\][\s\S]*aria-selected="true"[\s\S]*box-shadow:\s*none/)
  })

  it('首页降级重试按钮与展开全部开关在 390px 移动端均为 >=44px 触控目标', () => {
    const notice = readOverlay('src/components/hub-degraded-notice.tsx')
    const retryStart = notice.indexOf('notice.retryable && onRetry')
    expect(retryStart).toBeGreaterThan(-1)
    const retryBlock = notice.slice(retryStart, retryStart + 400)
    expect(retryBlock).toContain('min-h-11')

    const section = readOverlay('src/components/navigation-category-section.tsx')
    const groupToggleStart = section.indexOf('data-group-toggle={key}')
    expect(groupToggleStart).toBeGreaterThan(-1)
    expect(section.slice(groupToggleStart, groupToggleStart + 400)).toContain('min-h-11')

    const subToggleStart = section.indexOf('data-group-toggle={subCategory.id}')
    expect(subToggleStart).toBeGreaterThan(-1)
    expect(section.slice(subToggleStart, subToggleStart + 450)).toContain('min-h-11')
  })
})

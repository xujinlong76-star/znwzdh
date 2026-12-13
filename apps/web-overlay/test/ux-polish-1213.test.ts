import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { cleanCardDescription } from '../src/lib/card-description'
import { isGenericGitHubFavicon, isGitHubRepoUrl } from '../src/components/site-favicon'
import { resolveSiteThumbnail } from '../src/lib/site-thumbnails'
import { showHealthBadgeOnCard, siteHealthState } from '../src/lib/site-health'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

describe('UX 深度打磨守卫（2026-12-13）', () => {
  it('cleanCardDescription 剥离自复述站名前缀与 403 反爬工程日志', () => {
    expect(cleanCardDescription('AdBuddy', 'AdBuddy 腾讯营销智能投放助手，支持多平台投放')).toBe(
      '腾讯营销智能投放助手，支持多平台投放',
    )
    expect(cleanCardDescription('CC Switch', 'CC Switch：跨平台桌面助手，一键切换配置')).toBe(
      '跨平台桌面助手，一键切换配置',
    )
    expect(cleanCardDescription('Namecheap', '疑似反爬 · HTTP 403')).toBe('')
    // 短描述或无重复前缀原样保留，不误切
    expect(cleanCardDescription('AI', 'AIGC 创意生成平台')).toBe('AIGC 创意生成平台')
    expect(cleanCardDescription('OpenHands', '开源自主软件开发 AI 代理框架')).toBe(
      '开源自主软件开发 AI 代理框架',
    )
  })

  it('GitHub 开源项目跳过通用黑猫副本，主站/Trending 仍保留官方黑猫', () => {
    expect(isGitHubRepoUrl('https://github.com/All-Hands-AI/OpenHands')).toBe(true)
    expect(isGitHubRepoUrl('https://github.com/')).toBe(false)
    expect(isGitHubRepoUrl('https://github.com/trending')).toBe(false)

    expect(
      isGenericGitHubFavicon('/brand-icons/github-com-14d085.png', 'https://github.com/All-Hands-AI/OpenHands'),
    ).toBe(true)
    expect(
      isGenericGitHubFavicon('/brand-icons/github.svg', 'https://github.com/'),
    ).toBe(false)

    // 开源项目黑猫副本被 resolveSiteThumbnail 过滤，放行到组织专属头像（失败自动回落彩色 Monogram）
    expect(
      resolveSiteThumbnail({
        href: 'https://github.com/All-Hands-AI/OpenHands',
        title: 'OpenHands',
        icon: '/brand-icons/github-com-14d085.png',
      }),
    ).toEqual({
      src: 'https://github.com/All-Hands-AI.png?size=64',
      kind: 'favicon',
    })
    // 裸 GitHub 主站不受影响
    expect(
      resolveSiteThumbnail({
        href: 'https://github.com/',
        title: 'GitHub',
      })?.src,
    ).toBe('/brand-icons/github.svg')
  })

  it('主卡片隐藏 suspect-bot（HTTP 403/401/429）反爬报错，避免 C 端信任损耗', () => {
    const bot = siteHealthState({ ok: false, httpStatus: 403, latencyMs: null, lastCheckedAt: Date.now() })
    expect(bot?.state).toBe('suspect-bot')
    expect(showHealthBadgeOnCard(bot)).toBe(false)
  })

  it('首屏减负、角标降噪、等高卡片与前置网址包入口均已接线', () => {
    const siteCard = read('../src/components/site-card.tsx')
    expect(siteCard).toContain('min-h-[2.5rem]')

    const navCard = read('../src/components/navigation-card.tsx')
    expect(navCard).toContain('cleanCardDescription(')
    expect(navCard).toContain('opacity-0 transition-opacity duration-[--duration-fast] group-focus-within/card:opacity-100')
    expect(navCard).toContain('<span>直达</span>')

    const section = read('../src/components/navigation-category-section.tsx')
    expect(section).toContain('suppressDuplicateSubHeader')

    const dock = read('../src/components/home-quick-dock.tsx')
    expect(dock).toContain('/marketplace?kind=site-pack')
    expect(dock).toContain('recentItems.length < 3')
  })
})

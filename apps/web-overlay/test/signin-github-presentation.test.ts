/**
 * 登录页 GitHub 呈现的行为测试（2026-12-11，PR #620 覆盖率门禁补测）。
 *
 * 静态守卫（signin-github-presentation-guard.test.ts）锁源码形态，
 * 本文件锁真实行为：判定纯函数两分支 + 页面直渲输出。
 * 未配置态直渲必须：只有管理员密码入口、品牌文案不提 GitHub、
 * 整页无内部配置字样；配置态判定必须给出 GitHub 入口与双列标签栏
 * （GitHub 登录能力不删）。
 *
 * 渲染方式同仓内先例：node 无 jsdom，用 react-dom/server 直渲。
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { signinGithubPresentation } from '../src/lib/signin-github-presentation'

// mock 卫生兜底（仓规）：isolate:false 下同 worker 的后续文件不应看到本题 mock。
afterAll(() => {
  vi.resetModules()
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href: typeof href === 'string' ? href : '#', ...props }, children),
  }
})

vi.mock('@/lib/auth-client', () => ({
  signInWithGithub: async () => {},
  signInWithPassword: async () => ({}),
}))

vi.mock('@/components/site-view-context', () => ({
  useSiteViewModel: () => ({ currentYear: 2026 }),
}))

describe('signinGithubPresentation 判定', () => {
  it('探针未返回 github：不展示入口、品牌文案不提 GitHub、标签栏单列', () => {
    for (const providers of [[], ['credentials']] as const) {
      const p = signinGithubPresentation(providers)
      expect(p.hasGithub).toBe(false)
      expect(p.brandCopy).not.toContain('GitHub')
      expect(p.tabsGridClass).toBe('grid-cols-1')
    }
  })

  it('探针返回 github：入口出现、品牌文案含 GitHub、标签栏双列', () => {
    const p = signinGithubPresentation(['credentials', 'github'])
    expect(p.hasGithub).toBe(true)
    expect(p.brandCopy).toContain('GitHub 账号')
    expect(p.tabsGridClass).toBe('grid-cols-2')
  })
})

describe('登录页直渲（未配置态）', () => {
  it('只有管理员密码入口，无 GitHub 标签与内部配置字样，密码表单可用', async () => {
    const mod = await import('../src/app/auth/signin/page')
    const html = renderToStaticMarkup(mod.default())
    // 密码登录入口与表单在
    expect(html).toContain('管理员密码')
    expect(html).toContain('输入管理口令')
    // GitHub 入口整块不出现，品牌文案不提 GitHub
    expect(html).not.toContain('GitHub 账号')
    expect(html).not.toContain('GitHub 账号快捷登录')
    expect(html).toContain('支持基于密码凭证与 API Token 的身份认证')
    // 内部配置细节不向用户暴露
    expect(html).not.toContain('GITHUB_CLIENT_ID')
    expect(html).not.toContain('GITHUB_CLIENT_SECRET')
    expect(html).not.toContain('未配置 GitHub OAuth')
    // 标签栏收为单列（只看 tablist 段，页面根部的 lg:grid-cols-2 不在此列）
    const tablistStart = html.indexOf('role="tablist"')
    expect(tablistStart).toBeGreaterThan(-1)
    const tablist = html.slice(tablistStart, html.indexOf('</button>', tablistStart))
    expect(tablist).toContain('grid-cols-1')
    expect(tablist).not.toContain('grid-cols-2')
  })
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolvePublicAliasRedirect } from '../src/lib/public-alias-redirects'
import { NextRequest } from 'next/server'
import proxy from '../src/proxy'

/**
 * 公开面别名重定向守卫（2026-12-12 58q8 深测）。
 *
 * 实测现网：/plugins、/login、/diy、/categories 均 404——而站内文案把
 * 插件市场叫「插件」、DIY 排版入口标「DIY」，访客按直觉拼 URL 必然撞墙
 * （深测派单本身就写了 /plugins）。这些直觉别名必须在配置层 308 到真实
 * 路由，而不是留 404。
 *
 * 同时守投稿页文案真实性：现网投稿页宣称「GitHub Issues 同步跟踪流转」，
 * 但投稿链路（apps/api submissions 路由）没有任何 GitHub Issue 创建逻辑，
 * 属假功能文案（插件市场红线：功能必须真实），不得再出现。
 */

/** 正则字面量转义：全部特殊字符（含反斜杠本身）一并转义，防不完整转义。 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const root = join(__dirname, '..')
const nextConfig = readFileSync(join(root, 'next.config.js'), 'utf8')
const submitPage = readFileSync(join(root, 'src/app/submit/page.tsx'), 'utf8')

describe('公开别名重定向', () => {
  it.each([
    ['/plugins', '/marketplace'],
    ['/login', '/auth/signin'],
    // 真实段名就叫 signin，去掉 /auth 前缀是最自然拼法（2026-12-27 公网实测 404）
    ['/signin', '/auth/signin'],
    ['/sign-in', '/auth/signin'],
    ['/diy', '/custom'],
    ['/categories', '/category'],
    // 单数/直觉别名配置层双保险（轮次51，与 proxy 运行时同口径）
    ['/tag', '/tags'],
    ['/tag/:slug', '/tags/:slug'],
    ['/collection', '/collections'],
    ['/collection/:slug', '/collections/:slug'],
    ['/scene', '/scenes'],
    ['/scene/:slug', '/scenes/:slug'],
    ['/feed', '/feed.xml'],
    ['/rss', '/feed.xml'],
    ['/alternatives', '/similar'],
    ['/alternatives/:path*', '/similar/:path*'],
    ['/alternative', '/similar'],
    ['/alternative/:path*', '/similar/:path*'],
  ])('%s 永久重定向到 %s', (source, destination) => {
    const pattern = new RegExp(
      `source:\\s*"${escapeRegExp(source)}"[\\s\\S]{0,200}?destination:\\s*"${escapeRegExp(destination)}"[\\s\\S]{0,120}?permanent:\\s*true`,
    )
    expect(nextConfig).toMatch(pattern)
  })
})

/**
 * 运行时层守卫（2026-12-13 PR #643 部署后公网实测）：next.config redirects
 * 已在 main 里，但 standalone 部署后 /plugins、/login、/diy、/categories
 * 公网与源站仍 404、/category/reg-ai-tools 仍 200——配置层跳转依赖构建
 * 产物 routes-manifest，产物/同步任一环陈旧就静默失效，且现有守卫只查
 * 配置文本、查不出运行时不生效。别名判定必须同时在 proxy 运行时层
 * （渲染前、随 server bundle 走）成立，纯函数口径由本组钉住。
 */
describe('公开别名运行时判定（proxy 层）', () => {
  it.each([
    ['/plugins', '/marketplace'],
    ['/plugins/some-slug', '/marketplace/some-slug'],
    ['/login', '/auth/signin'],
    ['/signin', '/auth/signin'],
    ['/sign-in', '/auth/signin'],
    ['/diy', '/custom'],
    ['/categories', '/category'],
    ['/categories/ai-tools', '/category/ai-tools'],
    ['/register', '/auth/signup'],
    ['/signup', '/auth/signup'],
    ['/forgot-password', '/auth/forgot-password'],
    ['/auth/register', '/auth/signup'],
    ['/preferences', '/me/settings'],
    ['/me/favorites', '/favorites'],
    ['/me/preferences', '/me/settings'],
    // 单数/直觉别名（轮次51）：规范路由是复数形，单数拼法一跳收口
    ['/tag', '/tags'],
    ['/tag/ai-tools', '/tags/ai-tools'],
    ['/collection', '/collections'],
    ['/collection/short-video', '/collections/short-video'],
    ['/scene', '/scenes'],
    ['/scene/edit-video', '/scenes/edit-video'],
    ['/feed', '/feed.xml'],
    ['/rss', '/feed.xml'],
    // 英文平替直觉别名：复数/单数与尾斜杠、子路径统一收口到 /similar
    ['/alternatives', '/similar'],
    ['/alternatives/', '/similar'],
    ['/alternatives/baidu.com', '/similar/baidu.com'],
    ['/alternatives/cp.baidu.com/', '/similar/cp.baidu.com'],
    ['/alternative', '/similar'],
    ['/alternative/', '/similar'],
    ['/alternative/baidu.com', '/similar/baidu.com'],
    ['/alternative/cp.baidu.com/', '/similar/cp.baidu.com'],
    // 分类 id 形（reg-{slug}）与旧 slug 形归一到规范 slug，不留双 200
    ['/category/reg-ai-tools', '/category/ai-tools'],
    ['/category/reg-ai-tools/p/2', '/category/ai-tools/p/2'],
    ['/category/reg-design-creative', '/category/design-and-creative'],
    ['/category/design-creative', '/category/design-and-creative'],
  ])('%s → %s', (source, destination) => {
    expect(resolvePublicAliasRedirect(source)).toBe(destination)
  })

  it.each([
    '/',
    '/marketplace',
    '/auth/signin',
    '/custom',
    '/category',
    '/category/ai-tools',
    '/category/ai-tools/p/2',
    '/sites',
    '/admin',
    '/pluginsx',
    '/login-help',
    // 规范复数形与真实 feed 不得被单数别名误伤（防前缀误命中/自环）
    '/tags',
    '/tags/ai-tools',
    '/collections',
    '/collections/short-video',
    '/scenes',
    '/scenes/edit-video',
    '/feed.xml',
    '/tagx',
    '/scenery',
    '/similar',
    '/similar/baidu.com',
    '/alternativesx',
    '/alternatively',
  ])('%s 不是别名，不跳转', (pathname) => {
    expect(resolvePublicAliasRedirect(pathname)).toBeNull()
  })
})

describe('投稿页文案真实性', () => {
  it('不得宣称不存在的 GitHub Issues 同步跟踪', () => {
    expect(submitPage).not.toContain('GitHub Issues 同步跟踪')
  })
})

/** 真正执行 Next proxy：验证 HTTP 状态码与完整 Location，而不只测纯路径解析器。 */
describe('公开别名真实 proxy 响应', () => {
  it.each([
    ['/plugins?category=ai', 'https://example.test/marketplace?category=ai'],
    ['/signin?callbackUrl=/me', 'https://example.test/auth/signin?callbackUrl=/me'],
    ['/sign-in?callbackUrl=/me', 'https://example.test/auth/signin?callbackUrl=/me'],
    ['/category/reg-ai-tools/p/2?sort=popular', 'https://example.test/category/ai-tools/p/2?sort=popular'],
    ['/alternatives', 'https://example.test/similar'],
    ['/alternatives/', 'https://example.test/similar'],
    ['/alternatives/baidu.com?from=search', 'https://example.test/similar/baidu.com?from=search'],
    ['/alternatives/cp.baidu.com/', 'https://example.test/similar/cp.baidu.com'],
    ['/alternative/baidu.com', 'https://example.test/similar/baidu.com'],
  ])('%s 返回 308 且保留查询参数', async (path, expectedLocation) => {
    const request = new NextRequest(new URL(path, 'https://example.test'))
    const response = await proxy(request)

    expect(response.status).toBe(308)
    expect(response.headers.get('location')).toBe(expectedLocation)
  })
})

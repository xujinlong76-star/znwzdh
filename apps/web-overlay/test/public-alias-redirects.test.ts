import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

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
    ['/diy', '/custom'],
    ['/categories', '/category'],
  ])('%s 永久重定向到 %s', (source, destination) => {
    const pattern = new RegExp(
      `source:\\s*"${escapeRegExp(source)}"[\\s\\S]{0,200}?destination:\\s*"${escapeRegExp(destination)}"[\\s\\S]{0,120}?permanent:\\s*true`,
    )
    expect(nextConfig).toMatch(pattern)
  })
})

describe('投稿页文案真实性', () => {
  it('不得宣称不存在的 GitHub Issues 同步跟踪', () => {
    expect(submitPage).not.toContain('GitHub Issues 同步跟踪')
  })
})

/**
 * 登录页 GitHub 入口呈现守卫（2026-12-11）。
 *
 * 修的是什么：生产环境未配置 GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET 时，
 * 服务端正确地不注册 GitHub provider（apps/api/src/auth-better.ts
 * githubOAuthConfigured），但登录页仍无条件渲染「GitHub 账号」标签页，
 * 点开后把面向开发者的内部配置文案（环境变量名）直接展示给普通用户
 * （58q8.com/auth/signin 实测，William 2026-12-11 反馈）。
 *
 * 守卫口径：
 *  1. 登录页源码不得再出现内部配置字样（env 变量名、「未配置 GitHub OAuth」）。
 *  2. GitHub 标签页入口必须由 hasGithub 条件渲染——providers 探针未返回
 *     github 时整页不出现 GitHub 入口，默认只剩管理员密码登录。
 *  3. GitHub 登录能力本身不得被删：env 齐备（探针返回 github）时入口与
 *     signInWithGithub 调用必须仍在（本守卫只锁呈现，不锁功能存废）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
/** overlay 与 apps/web 两份布局下都指向包根 */
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

describe('登录页：GitHub 未配置时不向用户展示内部配置提示', () => {
  const page = read('src/app/auth/signin/page.tsx')

  it('页面不含内部配置字样（env 变量名 / 未配置提示）', () => {
    expect(page).not.toContain('GITHUB_CLIENT_ID')
    expect(page).not.toContain('GITHUB_CLIENT_SECRET')
    expect(page).not.toContain('未配置 GitHub OAuth')
    expect(page).not.toContain('当前环境未配置')
  })

  it('GitHub 标签入口由 hasGithub 条件渲染，未配置时不出现', () => {
    const listStart = page.indexOf('<TabsList')
    const listEnd = page.indexOf('</TabsList>', listStart)
    expect(listStart).toBeGreaterThan(-1)
    expect(listEnd).toBeGreaterThan(listStart)
    const tabsList = page.slice(listStart, listEnd)
    const condIdx = tabsList.indexOf('hasGithub &&')
    const triggerIdx = tabsList.indexOf('value="github"')
    expect(triggerIdx).toBeGreaterThan(-1)
    expect(condIdx).toBeGreaterThan(-1)
    expect(condIdx).toBeLessThan(triggerIdx)
  })

  it('GitHub 面板同样条件渲染（无未配置兜底文案分支）', () => {
    const contentIdx = page.indexOf('<TabsContent value="github"')
    expect(contentIdx).toBeGreaterThan(-1)
    const before = page.slice(Math.max(0, contentIdx - 200), contentIdx)
    expect(before).toContain('hasGithub &&')
  })

  it('GitHub 登录能力保留：探针与 signInWithGithub 调用仍在', () => {
    expect(page).toContain('/api/auth/providers')
    expect(page).toContain('signInWithGithub')
    expect(page).toContain('GitHub 账号快捷登录')
  })
})

/**
 * 管理 API 路由会话守卫 E2E（2026-12-04 400 轮 W5，readRemoteSession 两步读）。
 *
 * 背景：readRemoteSession 原来单步调治理端点、不带 x-navhub-subject 头 → API 侧
 * sameIdentity 断言恒失败 → verifyAdminSession 恒 401 → 34 条管理 API 路由在
 * 无签名网关部署上全灭。本 spec 用两条**被守卫的只读 GET**端点做活体验证：
 *   - GET /api/navigation/check-default（读默认导航文件，只读）
 *   - GET /api/navigation/export（导出导航快照，只读）
 * 对照组：未登录时同一端点必须 401（fail-closed 未被放宽）；登录后必须 200。
 * 登录走既有旁路（admin/admin123 真实 better-auth 会话），不 mock 传输层。
 */
import { test, expect } from '@playwright/test'
import { enterAdminArea } from './helpers'

test.describe('管理 API 路由会话守卫（readRemoteSession 两步读）', () => {
  test('未登录 → 受守卫的只读路由 401（fail-closed 未被放宽）', async ({ page }) => {
    const res = await page.request.get('/api/navigation/check-default')
    expect(res.status()).toBe(401)
  })

  test('登录后 → 两条受守卫只读路由 200', async ({ page }) => {
    await enterAdminArea(page, '/admin/tokens')

    const check = await page.request.get('/api/navigation/check-default')
    expect(check.status()).toBe(200)
    const checkBody = await check.json()
    expect(checkBody).toHaveProperty('exists')
    expect(checkBody).toHaveProperty('itemCount')

    const exp = await page.request.get('/api/navigation/export')
    expect(exp.status()).toBe(200)
    const expBody = await exp.json()
    expect(expBody).toHaveProperty('navigationItems')
  })
})

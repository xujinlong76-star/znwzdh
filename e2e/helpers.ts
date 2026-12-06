import { expect, type Locator, type Page } from '@playwright/test'
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD } from './admin-credentials'

/**
 * E2E 共用等待/登录助手。
 *
 * 两个从多轮视觉验收里沉淀的模式（2026-10-24，NEXT-STEPS D3）：
 *
 * 1. 冷编译预热登录：Next dev + turbopack 首访路由要编译数秒到数十秒，
 *    45s 断言预算在本机常不够（表现为「按钮/标题超时」，报错完全不指因）。
 *    解法是先无断言地等首访加载完（waitForLoadState 宽预算 + 吞错），再走断言。
 *
 * 2. 内容就绪等待：h1 是 SSR 出来的壳，客户端数据到达前页面是骨架。
 *    固定 waitForTimeout 毫秒在冷/热服务器之间必然顾此失彼——要么拍到骨架
 *    （假阴性），要么白等。一律等「只有数据到达才会出现的元素」。
 *
 * 3. 登录方式（2026-12-05 改）：不再点「以管理员身份一键进入」。better-auth 迁移后
 *    那条按钮发的是空口令，而服务端 verify 桥对空口令直接 `return { ok:false }`
 *    （apps/api/src/auth-better.ts:53），且重置后的 E2E 库没有任何管理员账号——
 *    两条同时成立，那条通道在 dev 与 CI 下都不可能通（admin-token 6 实例 × 3 次
 *    尝试 ≈ 576s 全烧在这里）。现在由 e2e/global-setup.ts 播种一条 credential 管理员，
 *    用例走登录表单填「邮箱 + 口令」，仍然验的是真实登录链路。
 */

const SIGNIN_PATHS = ['/auth/signin', '/login']

const isOnSignin = (page: Page): boolean => {
  const path = new URL(page.url()).pathname
  return SIGNIN_PATHS.some((p) => path.startsWith(p))
}

/** 填登录表单并提交。表单在 SSR 就渲染，按钮行为要等 React 水合。 */
async function submitAdminCredentials(page: Page): Promise<void> {
  const identity = page.locator('#username')
  await expect(identity).toBeVisible({ timeout: 30_000 })
  await identity.fill(E2E_ADMIN_EMAIL)
  await page.locator('#password').fill(E2E_ADMIN_PASSWORD)
  // 不能用 `form button[type=submit]`：登录页右下角还挂着客服小窗，里面也有个 submit（「发送」）。
  // 按钮文案是带空格的「登 录」，所以用正则而不是精确字符串。
  await page.getByRole('button', { name: /登\s*录/ }).click()
}

/** 登录页上的可见错误文案（失败时拼进报错，省下一轮「报错完全不指因」的排障） */
async function signinErrorText(page: Page): Promise<string> {
  const alert = page.locator('[role="alert"], .text-destructive')
  const text = (await alert.first().innerText().catch(() => '')).trim()
  return text || '(页面无可见错误)'
}

/**
 * 在登录页完成管理员登录，直到 URL 真的离开 signin。
 *
 * 水合竞态保留原语义：domcontentloaded 后表单已由 SSR 渲染，但 React 可能还没挂——
 * 第一次提交等于没提交。短窗探测 + 二次提交兜底；跳转确认用 commit 而非 load
 * （重载机器上完整 load 会吞测试预算）。
 */
async function signInFromSigninPage(page: Page, perAttemptMs: number): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    await submitAdminCredentials(page)
    const left = await page
      .waitForURL((url) => !SIGNIN_PATHS.some((p) => url.pathname.startsWith(p)), {
        timeout: perAttemptMs,
        waitUntil: 'commit',
      })
      .then(() => true)
      .catch(() => false)
    if (left) return
    if (attempt === 1) {
      throw new Error(`管理员口令登录后仍未离开登录页（${await signinErrorText(page)}）`)
    }
  }
}

export async function loginViaAdmin(page: Page): Promise<void> {
  await page.goto('/admin/tokens', { waitUntil: 'domcontentloaded' })
  // 首访冷编译预热：宽预算、失败不致命（可能已编译过）
  await page.waitForLoadState('load', { timeout: 120_000 }).catch(() => {})
  if (isOnSignin(page)) {
    await signInFromSigninPage(page, 60_000)
    await expect(
      page.locator('main#main-content h1').filter({ hasText: 'API Token 访问凭据管理' }),
    ).toBeVisible({ timeout: 120_000 })
  }
}

/**
 * 等待页面「壳 + 真实内容」都就绪：h1 可见后继续等 content（数据到达才有的元素）。
 * content 传 null 表示该页内容即壳本身（纯静态页）。
 */
export async function awaitContentReady(
  page: Page,
  content: Locator | null,
  { settleMs = 400, timeout = 60_000 }: { settleMs?: number; timeout?: number } = {},
): Promise<void> {
  await expect(page.locator('main#main-content h1').first()).toBeVisible({ timeout })
  if (content) {
    await expect(content.first()).toBeVisible({ timeout })
  }
  if (settleMs > 0) await page.waitForTimeout(settleMs)
}

/**
 * 进入管理区（登录 + 回跳等待），不等待任何页面内容。
 * admin-token / admin-dashboard / admin-jobs / plugin-market 四个 spec 此前
 * 各写一份内联副本，D3 收口统一到这里。
 *
 * 与 loginViaAdmin 同源的强化：per-attempt 等待给足冷编译预算——
 * 10s/15s 在本机 dev 首编译时不够，报错完全不指因。
 */
export async function enterAdminArea(
  page: Page,
  path: string,
  { timeout = 120_000 }: { timeout?: number } = {},
): Promise<void> {
  await page.goto(path, { waitUntil: 'domcontentloaded' })
  if (isOnSignin(page)) {
    await signInFromSigninPage(page, 15_000)
    // 与改造前语义一致：这里只确认「已经离开登录页」，落点由调用方的标题断言负责。
    // （回跳目标来自 callbackUrl，把它也断死会顺手把别的管理页 spec 变成新失败面。）
  }
}

/**
 * 进入管理页并等待其专属主标题（enterAdminArea 的组合便捷封装）。
 * 标题定位收窄到 main#main-content：Next 16 流式水合会在 body 级暂存容器
 * （#S:*）里短暂保留同一份内容，裸 h1 会撞 Playwright 严格模式双元素竞态。
 */
export async function gotoAdminPage(
  page: Page,
  path: string,
  heading: string | RegExp,
  { timeout = 120_000 }: { timeout?: number } = {},
): Promise<void> {
  await enterAdminArea(page, path, { timeout })
  const h1 = page.locator('main#main-content h1')
  await expect(typeof heading === 'string' ? h1.filter({ hasText: heading }) : h1.filter(heading)).toBeVisible({ timeout })
}

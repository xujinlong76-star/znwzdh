import { readFile } from 'node:fs/promises'
import { test, expect, type Page } from '@playwright/test'

/**
 * T4 页面/E2E 走查：S0 + S1 + S3 整链合入 main 前最后一道真实防线。
 *
 * 基底：S1 提交 1f1eed61、S3 提交 80b18eb5（+ 0e02ef37 注释），分支
 * fix/favorites-export-stale-f3-2026-11-30。产品代码 0 行，只新增本 spec。
 * live 索引走真实 `/api/home/navigation`（读仓库内 navigation.json，已含
 * Pixlr 行），只在「索引未就绪」一态拦截该请求；S3 一态用伪造登录 +
 * 拦截 `POST /api/me/favorites/sync` 走真实合并路径（见 T3 注释）。
 *
 * Given/When/Then（5 条）：
 *  T1 S1：索引就绪时已迁移行渲染为 Pixlr 且出现单数横幅（1440px 与 390px 双视口由 project 覆盖）。
 *  T2 S0：删已迁移收藏 → 横幅消失、重进不复活；回收站恢复后横幅重新出现。
 *  T3 S3：同批双 add 合并时本机偏快 updatedAt 不压住云端新值（云端备注赢）。
 *  T4 关闭重进 + 索引未就绪不误报：点「知道了」后重进横幅消失、新别名再现；
 *     索引未到时只渲染原始快照且横幅不出现，索引恢复后横幅再现。
 *  T5 移动端视口 + 导出落盘：390px 下横幅不横向溢出；导出 JSON 里已迁移行
 *     为 Pixlr 标题/href 且无 staleSnapshot（索引就绪时）。
 */

const FAVORITES_KEY = 'navhub.favorites.v1'
const MOVED_NOTICE_KEY = 'navhub.favorites.moved-notice.dismissed.v1'
const USER_ID_KEY = 'navhub.userId'
const SYNC_CURSOR_PREFIX = 'navhub.favorites.sync.v1.'
const OLD_ID = 'nav-03b44480b539'
const NEW_ID = 'nav-6f5f8bed5bfb'
const OLD_HREF = 'https://remove.bg/'
const NEW_HREF = 'https://pixlr.com/remove-background'
const BANNER_SINGLE =
  'remove.bg 已停止服务，这条收藏已为你更新为 Pixlr Remove BG（原链接已失效）。'
const BANNER_MULTI = (n: number) =>
  `remove.bg 已停止服务，${n} 条收藏已为你更新为 Pixlr Remove BG（原链接已失效）。`

const PIXLR_SITE = {
  title: 'Pixlr Remove BG',
  url: NEW_HREF,
  description: '免费在线 AI 抠图去背景',
}

interface SeedFavorite {
  siteId: string
  title: string
  href: string
  createdAt: number
  updatedAt?: number
  note?: string
  /** 最近打开：不写则按 createdAt 算——种子 createdAt 若太旧会进冬眠区，
      卡片折叠在冬眠分区里，主网格断言找不到它。种子一律写最近打开。 */
  lastOpenedAt?: number
}

/** 旧 id 行：收藏时刻的快照仍是 remove.bg。 */
function oldIdRow(overrides: Partial<SeedFavorite> = {}): SeedFavorite {
  const now = Date.now()
  return {
    siteId: OLD_ID,
    title: 'Remove.bg',
    href: OLD_HREF,
    createdAt: now - 86_400_000,
    lastOpenedAt: now - 3_600_000,
    ...overrides,
  }
}

/** 仅旧 href 行（浏览器导入形态）：siteId 不在旧 id 别名表里，关闭键是 href:remove.bg。 */
function hrefOnlyRow(): SeedFavorite {
  const now = Date.now()
  return {
    siteId: 'bm-e2e-removebg',
    title: 'Remove.bg',
    href: 'https://remove.bg/remove-background',
    createdAt: now - 86_400_000,
    lastOpenedAt: now - 3_600_000,
  }
}

/**
 * 往 localStorage 种收藏（+ 可选附加键），在页面 JS 运行前落盘。
 *
 * 关键：addInitScript 会在同 context 的每一次导航（含 reload）都重跑——
 * 无防护的种子会在 reload 后把已删的行重新种回去（T2 曾因此“复活”，
 * 与产品无关，是种子写法问题）。这里用 sessionStorage 记 phase
 * （同 tab 内 reload/导航都保留）：只有 phase 更大的种子才覆盖，
 * 旧种子在后续导航里自动跳过；应用自己的 UI 写入（删除/恢复/同步）
 * 不受影响。
 */
async function seedFavorites(
  page: Page,
  items: SeedFavorite[],
  extra: Record<string, string> = {},
  phase = 0,
) {
  await page.addInitScript(
    ({ key, raw, extraEntries, seedPhase }) => {
      const cur = Number(sessionStorage.getItem('__e2eSeedPhase') ?? '-1')
      if (seedPhase <= cur) return
      sessionStorage.setItem('__e2eSeedPhase', String(seedPhase))
      localStorage.setItem(key, raw)
      for (const [k, v] of extraEntries) localStorage.setItem(k, v)
    },
    { key: FAVORITES_KEY, raw: JSON.stringify(items), extraEntries: Object.entries(extra), seedPhase: phase },
  )
}

async function readFavorites(page: Page): Promise<SeedFavorite[]> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as SeedFavorite[]) : []
  }, FAVORITES_KEY)
}

function banner(page: Page) {
  return page.getByText('remove.bg 已停止服务')
}

function cardFor(page: Page, siteId: string) {
  return page.locator(`[data-favorite-site-id="${siteId}"]`)
}

test('T1 S1：索引就绪时已迁移行渲染为 Pixlr 且出现单数横幅', async ({ page }) => {
  await seedFavorites(page, [oldIdRow()])
  await page.goto('/favorites')

  const card = cardFor(page, OLD_ID)
  await expect(card).toBeVisible()
  // 旧 id 行回填为 Pixlr：标题与链接都是新站，siteId 仍是旧 id（回填不改身份）。
  // 标题要等 live 索引到：首击 /api/home/navigation 路由现编译，60s 上限。
  await expect(card.getByText('Pixlr Remove BG', { exact: true })).toBeVisible({ timeout: 60_000 })
  await expect(card.locator(`a[href="${NEW_HREF}"]`)).toBeVisible()
  await expect(card.getByText('Remove.bg', { exact: true })).toHaveCount(0)
  // 横幅：单数文案，计数与实际已迁移行数一致（1 条）。
  await expect(page.getByText(BANNER_SINGLE, { exact: true })).toBeVisible({ timeout: 60_000 })
  await expect(banner(page)).toHaveCount(1)
})

test('T2 S0：删已迁移收藏后横幅消失、重进不复活，回收站恢复后横幅重新出现', async ({
  page,
}) => {
  await seedFavorites(page, [oldIdRow()])
  await page.goto('/favorites')
  await expect(page.getByText(BANNER_SINGLE, { exact: true })).toBeVisible({ timeout: 60_000 })

  // P1 路径：卡片右上角「取消收藏」删旧 id 行（本地同时清 canonical 行，不留复活种子）。
  await page
    .getByRole('button', { name: '取消收藏：Pixlr Remove BG', exact: true })
    .click()
  await expect(cardFor(page, OLD_ID)).toHaveCount(0)
  await expect(banner(page)).toHaveCount(0)

  // 重进仍不在：不是「藏起来等刷新」，是真删了。
  // 先轮询存储（页面未读完盘时 toHaveCount(0) 会假通过），再断言渲染。
  await page.reload()
  await expect.poll(() => readFavorites(page), { timeout: 30_000 }).toEqual([])
  await expect(cardFor(page, OLD_ID)).toHaveCount(0)
  await expect(banner(page)).toHaveCount(0)

  // 回收站恢复：行与横幅一起回来。
  await page.goto('/favorites/trash')
  await expect(page.getByRole('heading', { name: '回收站', exact: true })).toBeVisible()
  await expect(page.getByText('Remove.bg', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '恢复', exact: true }).click()
  await expect(page.getByText('已恢复「Remove.bg」')).toBeVisible()

  await page.goto('/favorites')
  await expect(cardFor(page, OLD_ID)).toBeVisible()
  await expect(page.getByText(BANNER_SINGLE, { exact: true })).toBeVisible({ timeout: 60_000 })
})

test('T3 S3：同批双 add 合并时本机偏快 updatedAt 不压住云端新值', async ({ page }) => {
  // 场景复刻 S3 单测 ①（favorites-sync-canonical.test.ts）：本地旧 id 行带
  // 本机偏快时钟写下的未来 updatedAt；云端同批回包两次 add——先是带同一未来
  // 值的回显，再是另一台设备的真实新值。S3 之前：toCloudRow 把未来 updatedAt
  // 带进水位比较，旧值压住新值、云端备注静默丢失；S3 之后：水位回退 createdAt，
  // 云端新值赢，备注应为「云端新值」。
  //
  // 驱动方式：伪造登录身份（navhub.userId）+ 预置同步游标走增量合并
  // （applyFavoriteDelta），拦截批量同步端点回 canned delta；会话探针拦截为
  // 失败，让 SessionSync 保持本机身份而不清掉伪造登录。
  const SKEWED_FUTURE = 9_999_999_999_999
  const CLOUD_NEW_AT = 1_700_000_600_000
  await seedFavorites(
    page,
    [oldIdRow({ note: '本地旧值', createdAt: 100, updatedAt: SKEWED_FUTURE })],
    {
      [USER_ID_KEY]: 'e2e-user-t4',
      [SYNC_CURSOR_PREFIX + 'e2e-user-t4']: '1',
    },
  )
  await page.route('**/api/auth/session', (route) => route.abort())
  await page.route('**/api/me/favorites/sync', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        applied: 2,
        skipped: 0,
        skippedSiteIds: [],
        version: 2,
        items: [
          {
            id: 'fav-echo',
            siteId: NEW_ID,
            folderId: null,
            note: '本地旧值',
            tags: null,
            createdAt: 200,
            updatedAt: SKEWED_FUTURE,
            site: PIXLR_SITE,
          },
          {
            id: 'fav-new',
            siteId: NEW_ID,
            folderId: null,
            note: '云端新值',
            tags: null,
            createdAt: 200,
            updatedAt: CLOUD_NEW_AT,
            site: PIXLR_SITE,
          },
        ],
        folders: [],
      }),
    }),
  )

  await page.goto('/favorites')
  // 身份就绪有 3 秒兜底 + 同步往返：轮询落盘结果而不是睡固定时长。
  await expect
    .poll(
      async () => {
        const items = await readFavorites(page)
        return items.find((item) => item.siteId === NEW_ID)?.note
      },
      { timeout: 30_000 },
    )
    .toBe('云端新值')

  // 合并后只剩一行 canonical 行，卡片上直接看到云端备注。
  const items = await readFavorites(page)
  expect(items.filter((item) => item.siteId === NEW_ID)).toHaveLength(1)
  expect(items.some((item) => item.siteId === OLD_ID)).toBe(false)
  await expect(cardFor(page, NEW_ID).getByText('云端新值', { exact: true })).toBeVisible()
  await expect(cardFor(page, NEW_ID).getByText('Pixlr Remove BG', { exact: true })).toBeVisible()
})

test('T4 关闭重进 + 索引未就绪不误报：关闭持久化、新别名再现、索引恢复后横幅再现', async ({
  page,
}) => {
  await seedFavorites(page, [oldIdRow()])
  await page.goto('/favorites')
  await expect(page.getByText(BANNER_SINGLE, { exact: true })).toBeVisible({ timeout: 60_000 })

  // 点「知道了」：立即消失；重进仍消失；关闭键按旧 id 别名持久化。
  await page.getByRole('button', { name: '知道了', exact: true }).click()
  await expect(banner(page)).toHaveCount(0)
  await page.reload()
  await expect(banner(page)).toHaveCount(0)
  const dismissed = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? '[]') as string[],
    MOVED_NOTICE_KEY,
  )
  expect(dismissed).toContain(`id:${OLD_ID}`)

  // 新别名形态（仅旧 href 行，键 href:remove.bg）不受已关闭的 id: 键影响：横幅再现。
  // 多阶段种子走 phase 递增的 addInitScript + 全导航：旧种子在后续导航里
  // 自动跳过（见 seedFavorites 注释），不会把已删/已换的行种回来。
  await seedFavorites(page, [hrefOnlyRow()], {}, 1)
  await page.goto('/favorites')
  await expect(page.getByText(BANNER_SINGLE, { exact: true })).toBeVisible({ timeout: 60_000 })

  // 索引未就绪：断开导航索引请求，页面只渲染原始快照，横幅不出现（不说假话）。
  await page.route('**/api/home/navigation', (route) => route.abort())
  await page.evaluate((key) => localStorage.removeItem(key), MOVED_NOTICE_KEY)
  await seedFavorites(page, [oldIdRow()], {}, 2)
  await page.goto('/favorites')
  const card = cardFor(page, OLD_ID)
  await expect(card).toBeVisible()
  await expect(card.getByText('Remove.bg', { exact: true })).toBeVisible()
  await expect(card.locator(`a[href="${OLD_HREF}"]`)).toBeVisible()
  await expect(banner(page)).toHaveCount(0)

  // 索引恢复：放行请求后重进，横幅按条件重新出现。
  await page.unroute('**/api/home/navigation')
  await page.goto('/favorites')
  await expect(page.getByText(BANNER_SINGLE, { exact: true })).toBeVisible({ timeout: 60_000 })
})

test('T5 移动端视口 + 导出落盘：两条已迁移行复数横幅不溢出，导出为 Pixlr 且无 staleSnapshot', async ({
  page,
}) => {
  await seedFavorites(page, [oldIdRow(), hrefOnlyRow()])
  await page.goto('/favorites')

  // 复数文案，计数与实际已迁移行数一致（2 条）。
  await expect(page.getByText(BANNER_MULTI(2), { exact: true })).toBeVisible({ timeout: 60_000 })
  // 任意视口下横幅不得造成横向溢出（390px 窄屏是主战场，由 mobile-narrow project 覆盖）。
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth)
  await expect(page.getByRole('button', { name: '知道了', exact: true })).toBeVisible()

  // 导出明文 JSON：落盘文件里已迁移行是 Pixlr 标题/href；索引就绪时无 staleSnapshot。
  // 注意：siteId 仍是旧 id——resolveFavorite 只回填展示字段、不改行身份（与 W4
  // 笔记 §2.4 第 4 条「siteId 均为 Pixlr」的说法不同，以实测为准）。
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: '备份与导出' }).click()
  await page.getByRole('menuitem', { name: /导出明文 JSON/ }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('navhub-favorites.json')
  const path = await download.path()
  expect(path).not.toBeNull()
  const exported = JSON.parse(await readFile(path!, 'utf-8')) as {
    version: number
    staleSnapshot?: boolean
    items: SeedFavorite[]
  }
  expect(exported.version).toBe(1)
  expect(exported.staleSnapshot).toBeUndefined()
  expect(exported.items).toHaveLength(2)
  for (const item of exported.items) {
    expect(item.title).toBe('Pixlr Remove BG')
    expect(item.href).toBe(NEW_HREF)
  }
})

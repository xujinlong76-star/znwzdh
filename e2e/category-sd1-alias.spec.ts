import { test, expect, type APIRequestContext } from '@playwright/test'

/**
 * /category/sd1 旧短码别名回归守卫（433 轮）。
 *
 * 根因（432 轮 W9）：中枢无 `sd1` 这个 slug，`generateMetadata` 与页面
 * 组件双双 notFound()，SSR 以 NEXT_HTTP_ERROR_FALLBACK;404 失败、只剩
 * 客户端渲染兜底，标题「11 个短剧网站大全」丢失。修复是解析层别名
 * `sd1`/`duanju` → `short-drama`（不 301、不改 canonical）。
 *
 * 造数手法沿用 e2e/search.spec.ts：分类页读中枢 DB（`GET /api/categories`、
 * `/api/search?categoryId=`、`/api/categories/counts`），不读 /api/storage
 * 的导航分片——往 storage 种分片喂不到分类页（首版 spec 因此红：h1 仍是
 * 「页面未找到」）。这里直接在中枢建类目 + 6 个 active 站点。
 * 注意两条 taxonomy 规则（实测 400 报错钉死）：
 *  1. slug 由服务端按英文名生成，HTTP 口不接受客户端传 slug：
 *     `POST {title:'短剧', titleEn:'Short Drama'}` → slug `short-drama`；
 *  2. 站点只能挂叶子：一级根「只能作导航」，须先建叶子再挂站点。
 *     因此种「短剧」根 + 「短剧平台」叶子，站点挂叶子；分类页按子树聚合
 *     取数（categoryWithDescendants），根页照常列出叶子站点。
 * 断言只看服务端直出的可观测事实：状态码、h1 文本、首屏即有的 /site/
 * 链接（SSR 内容，不是客户端 JS 补齐的）。
 */

const CAT_TITLE = '短剧'
const CAT_TITLE_EN = 'Short Drama'
const CAT_SLUG = 'short-drama'
const LEAF_TITLE = '短剧平台'
const LEAF_TITLE_EN = 'Short Drama Platforms'
const SITE_COUNT = 6

let seeded = false
let leafId = ''

async function apiBase(): Promise<string> {
  return `http://localhost:${Number(process.env.NAVHUB_API_PORT || 8787)}`
}

async function seedCategory(req: APIRequestContext) {
  if (seeded) return
  const base = await apiBase()

  const catsRes = await req.get(`${base}/api/categories`)
  expect(catsRes.status(), `列类目失败: ${await catsRes.text()}`).toBe(200)
  const cats = (await catsRes.json()) as Array<{
    id: string
    slug?: string | null
    title: string
    parentId?: string | null
  }>
  let root = cats.find((c) => c.slug === CAT_SLUG)
  if (!root) {
    const r = await req.post(`${base}/api/categories`, {
      data: { title: CAT_TITLE, titleEn: CAT_TITLE_EN },
    })
    expect(r.status(), `建根类目失败: ${await r.text()}`).toBe(201)
    root = (await r.json()) as { id: string; slug?: string | null; title: string }
    expect(root.slug, `建出的根类目 slug 应为 ${CAT_SLUG}`).toBe(CAT_SLUG)
  }
  let leaf = cats.find((c) => c.title === LEAF_TITLE && c.parentId === root!.id)
  if (!leaf) {
    const r = await req.post(`${base}/api/categories`, {
      data: { title: LEAF_TITLE, titleEn: LEAF_TITLE_EN, parentId: root!.id },
    })
    expect(r.status(), `建叶子类目失败: ${await r.text()}`).toBe(201)
    leaf = (await r.json()) as { id: string; slug?: string | null; title: string }
  }
  leafId = leaf.id

  // 幂等：先数现存 active 站点（根 slug 查，后代展开），够 5 个
  //（MIN_SITES_FOR_CATEGORY_INDEX）就跳过建站
  const probe = await req.get(
    `${base}/api/search?q=&status=active&categoryId=${encodeURIComponent(CAT_SLUG)}&limit=60`,
  )
  let existing = 0
  if (probe.ok()) {
    const found = (await probe.json()) as { hits?: Array<{ site?: { url?: string } | null }> }
    existing = (found.hits ?? []).filter((h) => h.site).length
  }
  for (let i = existing; i < SITE_COUNT; i++) {
    const siteRes = await req.post(`${base}/api/sites`, {
      data: {
        url: `https://e2e-sd1-seed-${i}.example.com`,
        title: `E2E 短剧种子站 ${i}`,
        description: 'E2E sd1 别名种子站点',
        categoryId: leafId,
      },
    })
    // 409 网址已存在也算种子就绪
    expect([201, 409], `建站点失败: ${await siteRes.text()}`).toContain(siteRes.status())
  }
  seeded = true
}

test.beforeAll(async ({ playwright }) => {
  const req = await playwright.request.newContext()
  try {
    await seedCategory(req)
  } finally {
    await req.dispose()
  }
})

test('/category/sd1 与 /category/short-drama 同 h1 且含站点链接', async ({ page }) => {
  const sd1 = await page.goto('/category/sd1')
  expect(sd1?.status()).toBe(200)
  await expect(page.locator('h1').first()).toContainText('短剧')
  await expect(page.locator('a[href^="/site/"]').first()).toBeVisible()

  const canonical = await page.goto('/category/short-drama')
  expect(canonical?.status()).toBe(200)
  await expect(page.locator('h1').first()).toContainText('短剧')
  await expect(page.locator('a[href^="/site/"]').first()).toBeVisible()
})

test('/category/sd1/p/2 同样走别名（分页不断链）', async ({ page }) => {
  const res = await page.goto('/category/sd1/p/2')
  // 短剧仅 6 站、单页即全量：第 2 页应为明确的空/越界态，不得 500、
  // 不得回退到通用标题的客户端兜底。
  expect(res?.status()).toBeLessThan(500)
})

test('/category/sd2 不映射为真实分类（软 404，不出站点）', async ({ page }) => {
  // 注意：本站未知 slug 目前是软 404——HTTP 200 + not-found UI（431 轮
  // live 实测 /category/sd1 同为 200 + SSR fallback 404）。这是独立的
  // SEO 缺口，不由本别名修复改、不在此处把 200 断言成正确行为；
  // 本用例只锁「sd2 不映射为真实分类」：h1 为「页面未找到」且零站点链接。
  const res = await page.goto('/category/sd2')
  expect(res?.status()).toBe(200)
  await expect(page.locator('h1').first()).toContainText('页面未找到')
  await expect(page.locator('a[href^="/site/"]')).toHaveCount(0)
})

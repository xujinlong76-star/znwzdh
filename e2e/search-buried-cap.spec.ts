/**
 * 1722 W9 切片 B：单页埋区 ≤2 站次治理（E2E 计数验证）。
 *
 * 种子 5 个标题同含「埋区测试」的站点，置为 broken 后访 /search?q=埋区测试：
 * 埋区分区只列 2 站，并如实计数「另有 3 个巡检打不开的字面匹配站点未列出」。
 * 主结果不受影响（5 站均为 broken，不进正常结果）。
 */
import { expect, test, type APIRequestContext } from '@playwright/test'

const QUERY = '埋区测试'
const SEEDS = ['甲', '乙', '丙', '丁', '戊'].map((suffix, i) => ({
  title: `埋区测试站${suffix}`,
  url: `https://e2e-buried-cap-${i}.example.com`,
}))

async function apiBase(): Promise<string> {
  return `http://localhost:${Number(process.env.NAVHUB_API_PORT || 8787)}`
}

type SiteItem = { id: string; url?: string; site?: { id: string; url?: string } }

async function seedBrokenSites(req: APIRequestContext): Promise<void> {
  const base = await apiBase()
  // 类目：复用 search.spec.ts 的 E2E根/E2E叶（幂等复用，不存在则建）
  const catsRes = await req.get(`${base}/api/categories`)
  expect(catsRes.status(), `列类目失败: ${await catsRes.text()}`).toBe(200)
  const cats = (await catsRes.json()) as Array<{ id: string; title: string; parentId?: string | null }>
  let parent = cats.find((c) => c.title === 'E2E根' && !c.parentId)
  if (!parent) {
    const r = await req.post(`${base}/api/categories`, { data: { title: 'E2E根' } })
    expect(r.status(), `建类目失败: ${await r.text()}`).toBe(201)
    parent = await r.json()
  }
  let leaf = cats.find((c) => c.title === 'E2E叶' && c.parentId === parent!.id)
  if (!leaf) {
    const r = await req.post(`${base}/api/categories`, { data: { title: 'E2E叶', parentId: parent!.id } })
    expect(r.status(), `建叶类目失败: ${await r.text()}`).toBe(201)
    leaf = await r.json()
  }
  // 种子 5 站（409 网址已存在也算就绪），逐个取回 id
  const ids: string[] = []
  for (const seed of SEEDS) {
    const probe = await req.get(`${base}/api/search?q=${encodeURIComponent(seed.title)}&limit=5`)
    let foundId: string | undefined
    if (probe.ok()) {
      const body = (await probe.json()) as { items?: SiteItem[] } | SiteItem[]
      const items = Array.isArray(body) ? body : (body.items ?? [])
      foundId = items.find((i) => (i.url ?? i.site?.url) === seed.url)?.id ?? items.find((i) => (i.url ?? i.site?.url) === seed.url)?.site?.id
    }
    if (!foundId) {
      const r = await req.post(`${base}/api/sites`, {
        data: { url: seed.url, title: seed.title, description: '埋区截断 E2E 种子站点', categoryId: leaf!.id },
      })
      expect([201, 409], `建站点失败: ${await r.text()}`).toContain(r.status())
      if (r.status() === 201) {
        foundId = ((await r.json()) as { id: string }).id
      } else {
        const retry = await req.get(`${base}/api/search?q=${encodeURIComponent(seed.title)}&limit=5`)
        const body = (await retry.json()) as { items?: SiteItem[] } | SiteItem[]
        const items = Array.isArray(body) ? body : (body.items ?? [])
        foundId = items.find((i) => (i.url ?? i.site?.url) === seed.url)?.id
      }
    }
    expect(foundId, `种子站 ${seed.title} 取不到 id`).toBeTruthy()
    ids.push(foundId!)
  }
  // 全部置 broken（dev 模式匿名即有 admin scope；dryRun=false 直接落库）
  const bulk = await req.post(`${base}/api/sites/bulk`, {
    data: { op: 'setStatus', ids, status: 'broken', dryRun: false },
  })
  expect(bulk.status(), `置 broken 失败: ${await bulk.text()}`).toBe(200)
  const bulkBody = (await bulk.json()) as { applied?: number }
  expect(bulkBody.applied).toBe(5)
}

test.describe('单页误埋 ≤2 站次治理（1722 W9 切片 B）', () => {
  test.beforeEach(async ({ page, playwright }) => {
    const req = await playwright.request.newContext()
    try {
      await seedBrokenSites(req)
    } finally {
      await req.dispose()
    }
    await page.goto(`/search?q=${encodeURIComponent(QUERY)}`)
    await expect(page.getByLabel('最近巡检打不开的匹配站点')).toBeVisible({ timeout: 60_000 })
  })

  test('埋区只列 2 站，余下 3 站只计数不展开', async ({ page }) => {
    const section = page.getByLabel('最近巡检打不开的匹配站点')
    await expect(section.getByRole('listitem')).toHaveCount(2)
    await expect(section).toContainText('另有 3 个巡检打不开的字面匹配站点未列出')
  })
})

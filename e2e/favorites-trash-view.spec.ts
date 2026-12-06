import { test, expect } from '@playwright/test'

const TRASH_KEY = 'navhub.favorites.trash.v1'

function trashItem(siteId: string, title: string, deletedAt: number) {
  return {
    siteId,
    title,
    href: `https://example.com/${siteId}`,
    createdAt: deletedAt - 60_000,
    deletedAt,
    batchId: 'e2e-trash-view',
    source: 'single',
  }
}

test('回收站加载与跨标签回填只剪枝视图，不改写本地快照', async ({ page }) => {
  const now = Date.now()
  const initial = {
    items: [
      trashItem('active', '仍然有效', now - 60_000),
      trashItem('expired', '已经过期', now - 31 * 24 * 60 * 60 * 1000),
    ],
    folders: [],
  }
  const initialRaw = JSON.stringify(initial)

  await page.addInitScript(({ key, raw }) => {
    const original = Storage.prototype.setItem
    const writes: string[] = []
    ;(window as unknown as { __trashWrites: string[] }).__trashWrites = writes
    Storage.prototype.setItem = function (name: string, value: string) {
      if (name === key) writes.push(value)
      return original.call(this, name, value)
    }
    localStorage.setItem(key, raw)
    writes.length = 0
  }, { key: TRASH_KEY, raw: initialRaw })

  await page.goto('/favorites/trash')
  await expect(page.getByRole('heading', { name: '回收站', exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('仍然有效', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText('已经过期', { exact: true })).toHaveCount(0)

  const afterLoad = await page.evaluate((key) => ({
    raw: localStorage.getItem(key),
    writes: (window as unknown as { __trashWrites: string[] }).__trashWrites,
  }), TRASH_KEY)
  expect(afterLoad.raw).toBe(initialRaw)
  expect(afterLoad.writes).toEqual([])

  const refreshed = JSON.stringify({
    items: [trashItem('active', '仍然有效', now - 60_000), trashItem('other', '跨标签新增', now - 120_000)],
    folders: [],
  })
  await page.evaluate(({ key, raw }) => {
    localStorage.setItem(key, raw)
    // 本次 evaluate 的写入是测试自身模拟的跨标签写入，不算页面回写：清掉记录
    ;(window as unknown as { __trashWrites: string[] }).__trashWrites.length = 0
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: raw }))
  }, { key: TRASH_KEY, raw: refreshed })
  await expect(page.getByText('跨标签新增', { exact: true })).toBeVisible({ timeout: 30_000 })

  const afterRefresh = await page.evaluate((key) => ({
    raw: localStorage.getItem(key),
    writes: (window as unknown as { __trashWrites: string[] }).__trashWrites,
  }), TRASH_KEY)
  expect(afterRefresh.raw).toBe(refreshed)
  expect(afterRefresh.writes).toEqual([])
})

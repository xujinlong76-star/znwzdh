import { describe, expect, it } from 'vitest'
import { readApiJson } from '@/lib/video-api-response'
import { paginateHistory, parseHistoryPagination } from '@/lib/video-history-pagination'

/**
 * 采集链守卫（2026-12-12 实测回归）：
 * - 巡检接口回 HTML 错误页时，前端不得再抛 SyntaxError: Unexpected token '<'；
 * - 替换历史必须服务端分页，5969 条不得全量推给浏览器。
 */

function fakeResponse(status: number, body: string) {
  return { ok: status >= 200 && status < 300, status, text: async () => body }
}

describe('readApiJson', () => {
  it('turns an HTML 500 page into a readable error instead of throwing', async () => {
    const result = await readApiJson(fakeResponse(500, '<html> <head><title>500</title>'))
    expect(result.ok).toBe(false)
    expect(result.data).toBeNull()
    expect(result.error).toContain('HTTP 500')
    expect(result.error).not.toContain('Unexpected token')
  })

  it('passes through valid JSON on 2xx', async () => {
    const result = await readApiJson<{ success: boolean }>(fakeResponse(200, '{"success":true}'))
    expect(result.ok).toBe(true)
    expect(result.data?.success).toBe(true)
    expect(result.error).toBeNull()
  })

  it('extracts backend error message on non-2xx JSON', async () => {
    const result = await readApiJson(fakeResponse(409, '{"success":false,"error":"已有巡检在跑，请稍后再试"}'))
    expect(result.ok).toBe(false)
    expect(result.error).toBe('已有巡检在跑，请稍后再试')
  })
})

describe('history pagination', () => {
  it('defaults to page 1 with 20 items and reports authoritative total', () => {
    const records = Array.from({ length: 5969 }, (_, i) => i)
    const page = paginateHistory(records, parseHistoryPagination(new URLSearchParams()))
    expect(page.items).toHaveLength(20)
    expect(page.total).toBe(5969)
    expect(page.totalPages).toBe(299)
  })

  it('clamps out-of-range page to the last page instead of returning empty', () => {
    const records = Array.from({ length: 45 }, (_, i) => i)
    const page = paginateHistory(records, { page: 99, pageSize: 20 })
    expect(page.page).toBe(3)
    expect(page.items).toEqual([40, 41, 42, 43, 44])
  })

  it('clamps pageSize to the max', () => {
    const parsed = parseHistoryPagination(new URLSearchParams('page=2&pageSize=99999'))
    expect(parsed.page).toBe(2)
    expect(parsed.pageSize).toBe(100)
  })
})

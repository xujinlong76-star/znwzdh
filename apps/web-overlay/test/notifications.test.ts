import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { notificationBodyText, notificationLinkLabel } from '../src/lib/notification-display'


function markReadHarness(response: Response) {
  const source = readFileSync(new URL('../src/app/me/notifications/page.tsx', import.meta.url), 'utf8')
  const callback = source.slice(source.indexOf('  const markRead = useCallback('), source.indexOf('  const markAll = useCallback('))
  // TS7 无 JS API（transpileModule 已移除）：用 Node 内置类型剥离转译回调片段
  const compiled = stripTypeScriptTypes(callback)
  let items = [{ id: 'n1', readAt: null as number | null }]
  let unread = 1
  const toast = vi.fn()
  const fetcher = vi.fn(async () => response)
  const markRead = new Function('useCallback', 'fetch', 'setItems', 'setUnread', 'toast', compiled + '\nreturn markRead')(
    (fn: unknown) => fn,
    fetcher,
    (update: (prev: typeof items) => typeof items) => { items = update(items) },
    (update: (prev: number) => number) => { unread = update(unread) },
    toast,
  ) as (id: string) => Promise<void>
  return { markRead, fetcher, toast, snapshot: () => ({ items, unread }) }
}

describe('通知页实际 markRead 回调', () => {
  it.each([
    [503, { ok: false }],
    [401, { ok: false }],
    [200, { ok: false, marked: false }],
  ])('HTTP %s 未确认标读时保留未读并反馈失败', async (status, body) => {
    const page = markReadHarness(Response.json(body, { status }))
    await page.markRead('n1')
    expect(page.snapshot().unread).toBe(1)
    expect(page.snapshot().items[0].readAt).toBeNull()
    expect(page.toast).toHaveBeenCalled()
  })

  it('服务端确认标记后才落到本地并清零', async () => {
    const page = markReadHarness(Response.json({ ok: true, marked: true }))
    await page.markRead('n1')
    expect(page.snapshot().unread).toBe(0)
    expect(page.snapshot().items[0].readAt).toEqual(expect.any(Number))
    expect(page.toast).not.toHaveBeenCalled()
  })

  it('幂等已读（200 marked:false）不误报失败、染灰且不重复扣未读', async () => {
    const page = markReadHarness(Response.json({ ok: true, marked: false }))
    await page.markRead('n1')
    expect(page.snapshot().unread).toBe(1)
    expect(page.snapshot().items[0].readAt).toEqual(expect.any(Number))
    expect(page.toast).not.toHaveBeenCalled()
  })
})

describe('G3 通知 link 标签映射与存量 JSON 兼容渲染（PR1）', () => {
  it.each([
    ['submission_pending', '去审核'],
    ['submission_approved', '查看站点'],
    ['submission_rejected', '查看汇报'],
    ['wanted_site_found', '查看站点'],
    ['drama_update', '去追剧'],
    ['backup_due', '去备份'],
    ['sync_failed', '去重试'],
    ['plugin_update_available', '去升级'],
    ['plugin_pending', '查看插件'],
    ['plugin_approved', '查看插件'],
    ['plugin_rejected', '查看插件'],
    ['plugin_delisted', '查看插件'],
    ['plugin_quarantined', '查看插件'],
    ['retention_completed', '查看任务'],
    ['job_failed', '查看任务'],
    ['backup_failed', '查看任务'],
    ['some_future_kind', '查看详情'],
  ])('%s 标签为 %s', (kind, label) => {
    expect(notificationLinkLabel(kind)).toBe(label)
  })

  it('存量 JSON body 渲染人话：有 reason 显示 reason，无 reason 按 kind 降级', () => {
    expect(notificationBodyText(JSON.stringify({ siteId: 's1', reason: '内容优质，已收录。' }), 'submission_approved'))
      .toBe('内容优质，已收录。')
    expect(notificationBodyText(JSON.stringify({ siteId: 's1' }), 'submission_pending'))
      .toBe('有投稿待审核，点开处理。')
    expect(notificationBodyText(JSON.stringify({ siteId: 's1' }), 'submission_approved'))
      .toBe('投稿状态已更新，点开查看。')
  })

  it('非 JSON body 原样、空 body 返回空串', () => {
    expect(notificationBodyText('「某站」已收录，感谢投稿。', 'submission_approved')).toBe('「某站」已收录，感谢投稿。')
    expect(notificationBodyText(null, 'sync_failed')).toBe('')
    expect(notificationBodyText('', 'sync_failed')).toBe('')
  })

  it('通知页与管理员面板都走共享 helper、标签不再写死「查看插件」', () => {
    const page = readFileSync(new URL('../src/app/me/notifications/page.tsx', import.meta.url), 'utf8')
    const panel = readFileSync(new URL('../src/components/admin/notification-delivery-panel.tsx', import.meta.url), 'utf8')
    for (const src of [page, panel]) {
      expect(src).toContain('notificationBodyText(')
      expect(src).toContain('notificationLinkLabel(')
    }
    expect(page).not.toMatch(/>\s*查看插件\s*</)
    expect(page).toContain('投稿审核、追剧更新、待找命中、同步失败、备份提醒、插件更新等站内消息')
  })
})

// 简报详情可点守卫（2026-12-22 总表 R 线）：
// 历史时间线每一天必须能点进 /brief/<date> 详情页看全量条目，
// 不能只有截断摘要（新收录 4 个 / 热榜 3 条）且无处可点。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children, ...p }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href, ...p }, children),
  }
})

const here = dirname(fileURLToPath(import.meta.url))

describe('简报详情可点', () => {
  it('时间线每一天渲染指向 /brief/<date> 的详情链接', async () => {
    const { BriefTimeline } = await import('../src/app/brief/brief-timeline')
    const day = {
      date: '2026-12-20',
      generatedAt: 1700000000000,
      opening: '开场白',
      openingMode: 'template' as const,
      newSites: [],
      newSitesScope: 'recent' as const,
      hotPicks: [],
    }
    const html = renderToStaticMarkup(
      createElement(BriefTimeline, { history: { ok: true, days: [day], hasMore: false } as never }),
    )
    expect(html).toContain('href="/brief/2026-12-20"')
  })

  it('详情页路由存在且按日期取数、条目全量可点', () => {
    const pagePath = join(here, '../src/app/brief/[date]/page.tsx')
    expect(existsSync(pagePath)).toBe(true)
    const src = readFileSync(pagePath, 'utf8')
    // 按日期向中枢取那一天的简报（?date= 往期口径），不存在如实 404
    expect(src).toContain('loadBriefByDate')
    expect(src).toContain('notFound')
    // 热榜条目外链 + 新收录站内详情链，与今日版同口径
    expect(src).toContain('safeHref')
    expect(src).toContain('/site/')
  })
})

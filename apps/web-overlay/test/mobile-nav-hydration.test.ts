import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, expect, it, vi } from 'vitest'
import { VALID_CARD_DISPLAY_MODES } from '@/lib/modular/card-display-modes'

const route = vi.hoisted(() => ({ pathname: '/' }))
vi.mock('next/navigation', () => ({ usePathname: () => route.pathname }))
vi.mock('@/hooks/useIdentityReady', () => ({ useIdentityReady: () => ({ ready: false, identity: null }) }))
vi.mock('@/hooks/useUnreadNotifications', () => ({ useUnreadNotifications: () => 0 }))
vi.mock('@/hooks/useWatchlist', () => ({ useWatchlist: () => ({ ready: false, storageBlocked: false, entries: [] }) }))

import MobileNav from '@/components/mobile-nav'

afterAll(() => { vi.resetModules() })

function render(pathname: string) {
  route.pathname = pathname
  return renderToStaticMarkup(createElement(MobileNav))
}

it.each(VALID_CARD_DISPLAY_MODES)('首页被重写为 /vm/%s 时，导航首帧与浏览器 / 完全相同', mode => {
  expect(render(`/vm/${mode}`)).toBe(render('/'))
})

it('非法变体不伪装成首页，其他路由仍保留高亮与播放器避让', () => {
  expect(render('/vm/not-a-mode')).not.toContain('aria-current="page"')
  const category = render('/category/tools').match(/<a\b[^>]*>/g) ?? []
  expect(category.find(anchor => anchor.includes('href="/category"'))).toContain('aria-current="page"')
  expect(category.find(anchor => anchor.includes('href="/"'))).not.toContain('aria-current="page"')
  expect(render('/videos/player')).toBe('')
})

// @vitest-environment jsdom
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, expect, it, vi } from 'vitest'
import SignInPage from '@/app/auth/signin/page'

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }))

afterAll(() => {
  vi.resetModules()
})

it('登录首帧只有一个一级标题，且在主内容的登录卡内', () => {
  const html = renderToStaticMarkup(createElement(SignInPage))
  const doc = new DOMParser().parseFromString(html, 'text/html')
  expect(doc.querySelectorAll('h1')).toHaveLength(1)
  const title = doc.querySelector('main#main-content h1')
  expect(title?.textContent?.trim()).toBe('登录58q8')
  expect(title?.closest('.sr-only, [hidden], [aria-hidden="true"]')).toBeNull()
})

// @vitest-environment jsdom
import { act, createElement, Fragment, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SignIn from '../src/app/auth/signin/page'
import SignUp from '../src/app/auth/signup/page'
import VerifyEmail from '../src/app/auth/verify-email/page'
import { SessionSync } from '../src/components/user-center/session-sync'
import { signInWithPassword } from '../src/lib/auth-client'
import { getAnonId, getIdentity } from '../src/lib/identity'
import { DEFAULT_CALLBACK_URL, normalizeCallbackUrl } from '../src/lib/safe-callback'

const { router, signIn } = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
  signIn: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => createElement('a', { href }, children),
}))
vi.mock('@/components/site-view-context', () => ({ useSiteViewModel: () => ({ currentYear: 2027 }) }))
vi.mock('better-auth/react', () => ({
  createAuthClient: () => ({ signIn: { email: signIn }, getSession: async () => ({ data: null }) }),
}))

const target = '/collections/bookmarks?sort=new&tab=2#top'
const email = 'guest+one@example.com'
const password = ' Pass-1234 '
let container: HTMLDivElement
let root: Root
const request = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({ ok: true }))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', request)
  request.mockReset()
  signIn.mockReset().mockResolvedValue({ data: { user: { id: 'guest' } } })
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  localStorage.clear()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})
afterAll(() => { vi.resetModules() })

async function mount(page: ReactNode, params: Record<string, string>) {
  window.history.replaceState(null, '', '/auth/test?' + new URLSearchParams(params))
  await act(async () => root.render(page))
}

function input(id: string) {
  return container.querySelector<HTMLInputElement>(`#${id}`)!
}

async function submit(values: Record<string, string>) {
  await act(async () => {
    for (const [id, value] of Object.entries(values)) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(id), value)
      input(id).dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
  await act(async () => { container.querySelector('form')!.requestSubmit() })
}

describe('M3-1 访客认证回流', () => {
  it.each([['GuestOne', 'GuestOne'], ['ADMIN', 'admin@navhub.local'], ['A@example.com', 'a@example.com']])(
    '提交 %s，密码保留首尾空格', async (identifier, expected) => {
      expect(await signInWithPassword({ identifier, password })).toEqual({ ok: true })
      expect(signIn).toHaveBeenCalledWith({ email: expected, password })
    },
  )

  it('注册表单、返回登录和成功跳转都保留同源目标；登录页预填本次注册的邮箱', async () => {
    await mount(createElement(SignUp), { callbackUrl: location.origin + target })
    const back = container.querySelector<HTMLAnchorElement>('a[href^="/auth/signin"]')!
    expect(new URL(back.href).searchParams.get('callbackUrl')).toBe(target)
    await submit({ username: 'GuestOne', email, password })
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).callbackUrl).toBe(target)
    await act(async () => { await vi.advanceTimersByTimeAsync(2200) })
    const next = new URL(router.push.mock.calls[0][0], location.origin)
    expect(next.pathname).toBe('/auth/signin')
    expect(Object.fromEntries(next.searchParams)).toEqual({ registered: '1', email, callbackUrl: target })
    await mount(createElement(SignIn), Object.fromEntries(next.searchParams))
    expect(input('username').value).toBe(email)
    expect(container.textContent).toContain('请查收验证邮件')
  })

  it('验证成功 CTA 传递安全回跳与邮箱，不转发 token；登录页展示成功提示', async () => {
    await mount(createElement(VerifyEmail), { token: 'one-use', email, callbackUrl: target })
    await act(async () => { container.querySelector('button')!.click() })
    const next = new URL(router.push.mock.calls[0][0], location.origin)
    expect(next.pathname).toBe('/auth/signin')
    expect(Object.fromEntries(next.searchParams)).toEqual({ verified: '1', email, callbackUrl: target })
    await mount(createElement(SignIn), Object.fromEntries(next.searchParams))
    expect(input('username').value).toBe(email)
    expect(container.textContent).toContain('邮箱验证成功，请登录')
  })

  it('归一化后也不能产生协议相对跳转，站外参数不得进入注册、验证后的登录链接', async () => {
    expect(normalizeCallbackUrl('/dir/..//evil.example', location.origin)).toBe(DEFAULT_CALLBACK_URL)
    const callbackUrl = 'https://evil.example/redirect'
    await mount(createElement(SignUp), { callbackUrl })
    expect(container.querySelector<HTMLAnchorElement>('a[href^="/auth/signin"]')!.href).not.toContain('evil.example')
    await mount(createElement(VerifyEmail), { token: 'one-use', callbackUrl })
    await act(async () => { container.querySelector('button')!.click() })
    expect(router.push).toHaveBeenCalledWith('/auth/signin?verified=1')
  })

  it('用户名未验证时提供重发入口，原样提交用户名及回跳路径', async () => {
    signIn.mockResolvedValue({ error: { status: 403, code: 'EMAIL_NOT_VERIFIED' } })
    await mount(createElement(SignIn), { callbackUrl: target, email })
    const field = input('username')
    expect(field.value).toBe('')
    expect(field.type).toBe('text')
    expect(field.autocomplete).toBe('username')
    expect(field.placeholder).toBe('输入注册邮箱或用户名')
    expect(field.labels?.[0].textContent).toContain('邮箱或用户名')
    await submit({ username: 'GuestOne', password })
    expect(router.push).not.toHaveBeenCalled()
    const resend = [...container.querySelectorAll('button')].find((b) => b.textContent === '重新发送验证邮件')
    await act(async () => { resend!.click() })
    const sent = request.mock.calls.find(([path]) => path === '/api/hub/account/resend-verification')
    expect(JSON.parse(String(sent?.[1]?.body))).toEqual({ email: 'GuestOne', callbackUrl: target })
  })

  it.each(['confirmed', 'pending'])('匿名探测 %s 时登录，立即重探、同步、合并；迟到的匿名结果不能清空身份', async (state) => {
    const anonId = getAnonId()
    // /api/me/sync 对已注册的本地用户可返回原始 UUID；以服务端同步结果为准。
    const userId = 'da6f98ec-ad23-4f3d-bc73-2385bfcc269b'
    const identity = state === 'pending' ? userId : `credentials:${userId}`
    let finish!: (response: Response) => void
    const stale = new Promise<Response>((resolve) => { finish = resolve })
    let probes = 0
    request.mockImplementation(async (path) => {
      if (path === '/api/auth/session') {
        if (++probes === 1) return state === 'pending' ? stale : Response.json(null)
        return Response.json({ user: { id: userId, provider: 'credential' } })
      }
      return Response.json(path === '/api/me/sync' ? { identity } : {})
    })
    await mount(createElement(Fragment, null, createElement(SessionSync), createElement(SignIn)), { callbackUrl: '/favorites' })
    expect(probes).toBe(1)
    await submit({ username: email, password })
    expect(router.push).toHaveBeenCalledWith('/favorites')
    await act(async () => { finish(Response.json(null)) })
    expect(probes).toBe(2)
    expect(request).toHaveBeenCalledWith('/api/me/merge', expect.objectContaining({ body: JSON.stringify({ anonId }) }))
    expect(getIdentity()).toBe(identity)
  })
})

/**
 * ensureAdminSession 认管理员（含服务端现算的 isAdmin）。
 *
 * 背景（P3-1）：session 回调现在下发服务端按 isAdminAccessAllowed 唯一口径
 * 现算的 `isAdmin`（含 GitHub 白名单管理员）；此前只读 role/id 会把白名单
 * 管理员误判为非管理员，调用方只能用会刷 401 的探针（hasAdminAccess）或
 * 拿 401 当探测信号。直接执行真实函数，只替换全局 fetch。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureAdminSession } from '../src/lib/client-auto-auth'

function mockSession(body: unknown, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })),
  )
}

describe('ensureAdminSession 认管理员（含服务端现算的 isAdmin）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('服务端现算的 isAdmin=true 即认（GitHub 白名单管理员：session 里没 role）', async () => {
    mockSession({ user: { id: '123456', name: 'william', isAdmin: true } })
    await expect(ensureAdminSession()).resolves.toBe(true)
  })

  it('isAdmin 缺失时不认普通登录用户', async () => {
    mockSession({ user: { id: '123456', name: 'someone' } })
    await expect(ensureAdminSession()).resolves.toBe(false)
  })

  it('isAdmin=false 的登录用户也不认', async () => {
    mockSession({ user: { id: '123456', name: 'someone', isAdmin: false } })
    await expect(ensureAdminSession()).resolves.toBe(false)
  })

  it('旧会话的 role/id 判断保留（凭证管理员）', async () => {
    mockSession({ user: { id: 'admin', role: 'admin' } })
    await expect(ensureAdminSession()).resolves.toBe(true)
  })

  it('匿名（200 + null）与非 2xx 都按非管理员处理', async () => {
    mockSession(null)
    await expect(ensureAdminSession()).resolves.toBe(false)
    mockSession({}, 500)
    await expect(ensureAdminSession()).resolves.toBe(false)
  })

  it('会话读取抛错按非管理员处理（fail-closed，不抛给调用方）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('down')
      }),
    )
    await expect(ensureAdminSession()).resolves.toBe(false)
  })
})

describe('session 回调下发 isAdmin（与 ensureAdminSession 对得上）', () => {
  it('auth.ts 的 session 回调用唯一口径现算 isAdmin，类型声明同步', () => {
    const authSrc = readFileSync(fileURLToPath(new URL('../src/lib/auth.ts', import.meta.url)), 'utf8')
    expect(authSrc).toContain('.isAdmin = isAdminAccessAllowed(')
    const typesSrc = readFileSync(fileURLToPath(new URL('../src/types/next-auth.d.ts', import.meta.url)), 'utf8')
    expect(typesSrc).toContain('isAdmin?: boolean')
  })
})

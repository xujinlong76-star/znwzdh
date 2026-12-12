/**
 * D-02：导航整树读-改-写不得吞降级、不得用旧基线整包回滚。
 *
 * 此前 GET /api/navigation 用 getFileContent 丢掉 degraded 标记，
 * catch 还回 200 空数组；管理端拿降级基线编辑后整包 POST 回写，
 * 中枢缩水保护只拦得住清空、拦不住旧基线回滚。修复后：
 * - GET 降级 → 503（管理端进错误态而非编辑基线），成功带版本头；
 * - 整包写：存储降级时拒绝（503，不 commit）；带 if-version 时
 *   透传乐观并发，冲突回 409；
 * - 服务端读-改-写子路由同样降级拒绝并带版本写。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  degraded: false,
  version: 7 as number | null,
  commitError: null as unknown,
}))

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ ok: true, githubToken: '' })),
}))
vi.mock('@/lib/github', () => ({
  getFileContent: vi.fn(async () => ({ navigationItems: [] })),
  getFileContentWithStatus: vi.fn(async () => ({
    data: { navigationItems: [{ id: 'a', title: 'A', items: [] }] },
    degraded: mocks.degraded,
  })),
  getFileContentFreshWithStatus: vi.fn(async () => ({
    data: { navigationItems: [{ id: 'a', title: 'A', items: [] }] },
    degraded: mocks.degraded,
  })),
  getStorageVersionStrict: vi.fn(async () => mocks.version),
  commitFile: vi.fn(async () => {
    if (mocks.commitError) throw mocks.commitError
    return { ok: true, version: 8 }
  }),
}))

import { GET, POST } from '../src/app/api/navigation/route'
import { POST as postItem } from '../src/app/api/navigation/[id]/items/route'
import { commitFile } from '@/lib/github'

const validTree = { navigationItems: [{ id: 'a', title: 'A', items: [] }] }

function postRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('http://localhost/api/navigation', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

afterAll(() => {
  vi.resetModules()
})

beforeEach(() => {
  mocks.degraded = false
  mocks.version = 7
  mocks.commitError = null
  vi.mocked(commitFile).mockClear()
})

afterAll(() => {
  vi.resetModules()
})

describe('GET /api/navigation 降级不吞', () => {
  it('降级时回 503 而非 200 空数组/基线', async () => {
    mocks.degraded = true
    const res = await GET()
    expect(res.status).toBe(503)
  })

  it('正常时 200 并带存储版本头', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('x-navhub-storage-version')).toBe('7')
    const body = await res.json()
    expect(body.navigationItems).toHaveLength(1)
  })
})

describe('POST /api/navigation 整包写守卫', () => {
  it('存储降级时拒绝保存且不 commit', async () => {
    mocks.degraded = true
    const res = await POST(postRequest(validTree))
    expect(res.status).toBe(503)
    expect(commitFile).not.toHaveBeenCalled()
  })

  it('带 if-version 头时透传乐观并发版本', async () => {
    const res = await POST(postRequest(validTree, { 'x-navhub-if-version': '7' }))
    expect(res.status).toBe(200)
    expect(commitFile).toHaveBeenCalledWith(
      'src/navsphere/content/navigation.json',
      expect.any(String),
      'Update navigation data',
      undefined,
      3,
      7,
    )
  })

  it('版本冲突回 409 而非 500', async () => {
    const { StorageError } = await import('@/lib/storage-adapter')
    mocks.commitError = new StorageError('版本冲突', 409)
    const res = await POST(postRequest(validTree, { 'x-navhub-if-version': '3' }))
    expect(res.status).toBe(409)
  })
})

describe('子路由读-改-写降级拒绝', () => {
  it('POST /api/navigation/[id]/items 降级时 503 且不 commit', async () => {
    mocks.degraded = true
    const req = new Request('http://localhost/api/navigation/a/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 's1', title: 'S', url: 'https://example.com' }),
    })
    const res = await postItem(req, { params: Promise.resolve({ id: 'a' }) })
    expect(res.status).toBe(503)
    expect(commitFile).not.toHaveBeenCalled()
  })
})

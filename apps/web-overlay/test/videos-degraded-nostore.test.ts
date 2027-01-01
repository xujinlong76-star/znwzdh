/**
 * /api/videos 降级基线不入 public 缓存守卫（fixall 2026-12-28）。
 *
 * 中枢不可达/空返回时 getFileContentWithStatus 回落构建期基线并标
 * degraded:true（进程内失败 TTL 仅 1s，本意恢复后立刻读新值）。
 * 修复前路由丢弃该标记，公开视图无条件 public max-age=60 +
 * stale-while-revalidate=300 + ETag 304，降级旧目录被浏览器/CDN
 * 缓存，中枢恢复后最长约 6 分钟仍下发旧数据。与 home/navigation、
 * sites-search-index、weather/search（#1765）既定口径对齐：
 * 降级一律 no-store 且跳过 304。
 */
import { describe, it, expect, vi, afterAll } from 'vitest'

const NAV_DATA = {
  navigationItems: [
    {
      id: 'cat1',
      title: '分类一',
      items: [
        {
          id: 'vid1',
          title: '测试视频',
          href: 'https://example.com/v/1',
          icon: '/icons/local.svg',
          videoConfig: { type: 'custom', author: '本地', durationSec: 100 },
        },
      ],
      subCategories: [],
    },
  ],
}

const mocks = vi.hoisted(() => ({ degraded: false }))

vi.doMock('@/lib/github', () => ({
  getFileContent: vi.fn(async () => NAV_DATA),
  getFileContentWithStatus: vi.fn(async () => ({
    data: NAV_DATA,
    degraded: mocks.degraded,
  })),
}))

vi.mock('@/lib/auth', () => ({
  auth: () => Promise.resolve(null),
  verifyAdminSession: () =>
    Promise.resolve({ ok: false, error: 'Unauthorized', status: 401 }),
}))

const ROUTE = '@/app/api/videos/route'

afterAll(() => {
  vi.resetModules()
})

describe('/api/videos 降级不入缓存', () => {
  it('正常读：public 短缓存 + ETag，If-None-Match 命中回 304', async () => {
    mocks.degraded = false
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('public')
    const etag = res.headers.get('etag')
    expect(etag).toBeTruthy()
    const res304 = await GET(
      new Request('http://localhost/api/videos', {
        headers: { 'if-none-match': etag as string },
      }),
    )
    expect(res304.status).toBe(304)
  })

  it('降级读：no-store，且带旧 ETag 也不回 304（直回 200 全体）', async () => {
    mocks.degraded = true
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const etag = res.headers.get('etag')
    expect(etag).toBeTruthy()
    const res2 = await GET(
      new Request('http://localhost/api/videos', {
        headers: { 'if-none-match': etag as string },
      }),
    )
    expect(res2.status).toBe(200)
    expect(res2.headers.get('cache-control')).toBe('no-store')
    const body = await res2.json()
    expect(body.navigationItems).toHaveLength(1)
  })

  it('降级读：id / summary 分支同样 no-store', async () => {
    mocks.degraded = true
    const { GET } = await import(ROUTE)
    const byId = await GET(
      new Request('http://localhost/api/videos?id=vid1'),
    )
    expect(byId.status).toBe(200)
    expect(byId.headers.get('cache-control')).toBe('no-store')
    const summary = await GET(
      new Request('http://localhost/api/videos?summary=1'),
    )
    expect(summary.status).toBe(200)
    expect(summary.headers.get('cache-control')).toBe('no-store')
  })
})

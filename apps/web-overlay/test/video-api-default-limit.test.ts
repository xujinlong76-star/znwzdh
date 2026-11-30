/**
 * W8-06：/api/videos 默认 GET 强制 limit=20（全树总量），q= 仍走全树扫描（fallback）。
 *
 * 锁：
 * 1. 默认 GET（无参）全树最多返回 20 条：100 条库只回 20 条，X-Total-Items
 *    仍报全库总数（调用方可知还有更多），X-Returned-Items 为 20；
 * 2. 显式 limit 仍是既有「每分类各取 limit 条」语义，不动（?limit=3 → 每分类 3 条）；
 * 3. q= 有结果且同样截断到 limit（默认 20）：搜 Python 命中 1 条；
 * 4. q= 全树扫描是已写明的 fallback，不是中枢索引——中枢 GET /api/videos
 *    无 q 参数、中枢 /api/search 只索引站点，见路由内 W8-06 注释。
 *
 * 套路同 video-api-search-cover-sign.test.ts：mock @/lib/github 喂固定 NAV_DATA，
 * mock @/lib/auth（路由顶层 import，GET 路径不碰它）。
 */
import { describe, it, expect, vi, afterAll } from 'vitest'

function items(prefix: string, n: number, titleWord: string) {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}_${i}`,
    title: `${titleWord} 视频 ${i}`,
    href: `https://example.com/v/${prefix}_${i}`,
    videoConfig: { type: 'custom', author: '测试作者', durationSec: 100 },
  }))
}

const NAV_DATA = {
  navigationItems: [
    {
      id: 'cat_a',
      title: '分类 A',
      items: [
        { id: 'vid_python_1', title: 'Python 从入门到精通', href: 'https://example.com/v/py1', videoConfig: { type: 'custom', author: '测试作者', durationSec: 3600 } },
        ...items('a', 24, 'A 类'),
      ],
      subCategories: [{ id: 'sub_a', title: '子分类 A', items: items('sa', 25, 'A 子') }],
    },
    {
      id: 'cat_b',
      title: '分类 B',
      items: items('b', 25, 'B 类'),
      subCategories: [{ id: 'sub_b', title: '子分类 B', items: items('sb', 25, 'B 子') }],
    },
  ],
}

vi.doMock('@/lib/github', () => ({
  getFileContent: vi.fn(async () => NAV_DATA),
}))

vi.mock('@/lib/auth', () => ({
  auth: () => Promise.resolve(null),
  verifyAdminSession: () => Promise.resolve({ ok: false, error: 'Unauthorized', status: 401 }),
}))

const ROUTE = '@/app/api/videos/route'

afterAll(() => {
  vi.resetModules()
})

function countItems(body: { navigationItems?: Array<{ items?: unknown[]; subCategories?: Array<{ items?: unknown[] }> }> }): number {
  let n = 0
  for (const cat of body.navigationItems ?? []) {
    n += cat.items?.length ?? 0
    for (const sub of cat.subCategories ?? []) n += sub.items?.length ?? 0
  }
  return n
}

describe('/api/videos 默认 GET 上限（W8-06）', () => {
  it('无参默认 GET 全树最多 20 条，X-Total-Items 仍报全库总数', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(countItems(body)).toBe(20)
    expect(res.headers.get('X-Total-Items')).toBe('100')
    expect(res.headers.get('X-Returned-Items')).toBe('20')
    // 按分类顺序填满：第一分类先拿满 20 条，其余分类留空壳
    expect(body.navigationItems[0].items).toHaveLength(20)
    expect(body.navigationItems[1].items).toHaveLength(0)
  })

  it('显式 limit 仍是每分类分页（?limit=3 → 2 分类 ×（直属 3 + 子分类 3）= 12 条）', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos?limit=3'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(countItems(body)).toBe(12)
    expect(res.headers.get('X-Returned-Items')).toBe('12')
  })

  it('q= 有结果且截断到默认 20 条', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos?q=python'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.videos).toHaveLength(1)
    expect(body.videos[0].id).toBe('vid_python_1')
    expect(body.total).toBe(1)
    expect(res.headers.get('X-Returned-Items')).toBe('1')
  })

  it('q= 显式 limit=1 只回 1 条', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos?q=视频&limit=1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.videos).toHaveLength(1)
    expect(body.total).toBe(99)
  })
})

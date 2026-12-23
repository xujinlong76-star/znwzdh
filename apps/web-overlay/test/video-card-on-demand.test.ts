/**
 * /videos 分类卡片按需视图（view=card）契约守卫。
 *
 * 对应总管 2026-11-28 派单：
 *   ① 三层白名单（ITEM_TOP / CARD_VC / CAT_TOP+SUB_TOP），stats 只留 views
 *   ② 先 signCategory 生成 mediaProxyIconUrl，再投影（反序会静默破图）
 *   ③ publishedAt 原样透传，不 Date.parse、不给默认值
 *   ④ 缺 categoryId → 400 且不带任何数据
 *   ⑤ 守卫先钉 withIcon ≥ total×90% 再断双向蕴含，防双空集假绿
 *
 * 注意：8 字段（漏 publishedAt）方案 gzip 更小（108,092 vs 112,152），
 * 但会破坏「最新发布/收录」排序。不要看到更小的数字就回去删 publishedAt。
 */
import { describe, it, expect, vi, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { resolve, dirname } from 'node:path'
const HERE = dirname(fileURLToPath(import.meta.url))
function loadSource(rel: string): string {
  const candidates = [
    resolve(HERE, '..', rel),
    resolve(HERE, '..', '..', 'web-overlay', rel),
  ]
  const hit = candidates.find(p => { try { readFileSync(p, 'utf8'); return true } catch { return false } })
  if (!hit) throw new Error('File not found: ' + rel)
  return readFileSync(hit, 'utf8')
}
const routeSource = loadSource('src/app/api/videos/route.ts')
const projectionSource = loadSource('src/lib/video-card-projection.ts')
const videosPageSource = loadSource('src/app/videos/page.tsx')
const contentSource = loadSource('src/components/video-content.tsx')

const ROUTE = '@/app/api/videos/route'

function makeItem(id: string, withPub = true) {
  return {
    id,
    title: '测试视频 ' + id,
    href: 'https://www.bilibili.com/video/' + id,
    description: '描述-' + id,
    icon: 'https://i0.hdslb.com/bfs/archive/' + id + '.jpg',
    tags: ['tag1', 'tag2'],
    enabled: true,
    hubId: 'should_be_dropped',
    useDefaultIcon: true,
    videoConfig: {
      type: 'bilibili',
      sourceType: 'bilibili',
      durationSec: 600,
      author: 'UP-' + id,
      publishedAt: withPub ? '2026-03-27T00:00:00.000Z' : undefined,
      subCategoryId: 'sub_llm',
      subCategoryTitle: '子分类',
      tags: ['vc-tag'],
      difficulty: 'medium',
      stats: { views: 12345, likes: 999, coins: 88, favorites: 77, danmaku: 66 },
      chapters: [{ title: '第1章', start: 0 }],
      transcript: [{ text: '超长逐句字幕' }],
      p: 1, // 脏字段：不在 VideoConfig 类型里，投影按白名单重建时必须丢弃
      qualityScore: 91,
      freshnessScore: 82,
      pinned: true,
    },
  }
}

const NAV_DATA = {
  navigationItems: [
    {
      id: 'cat_ai_engineering',
      title: 'AI 与大模型工程',
      description: '分类描述',
      icon: 'Folder',
      enabled: true,
      totalCount: 12,
      health: 'should_be_dropped',
      items: Array.from({ length: 10 }, (_, i) => makeItem('v' + i, i !== 9)),
      subCategories: [
        {
          id: 'sub_llm',
          title: '大模型',
          description: '子分类描述',
          totalCount: 2,
          status: 'should_be_dropped',
          items: [makeItem('vsub1'), makeItem('vsub2')],
        },
      ],
    },
    {
      id: 'cat_other',
      title: '其他分类',
      items: [makeItem('vother')],
      subCategories: [],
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

afterAll(() => { vi.resetModules() })

function allItems(cat: any): any[] {
  return [...(cat.items || []), ...(cat.subCategories || []).flatMap((s: any) => s.items || [])]
}

describe('view=card 运行时契约', () => {
  it('缺 categoryId → 400，不带任何视频数据', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos?view=card'))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatch(/categoryId/)
    expect(JSON.stringify(body)).not.toContain('videoConfig')
    expect(JSON.stringify(body)).not.toContain('v0')
  })

  it('未知 categoryId → 404，不泄漏其他分类', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos?view=card&categoryId=not_exist'))
    expect(res.status).toBe(404)
    const body = await res.json()
    expect(JSON.stringify(body)).not.toContain('videoConfig')
  })

  it('只返回目标分类：先签名后投影，双向蕴含 + 双空集守卫', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos?view=card&categoryId=cat_ai_engineering'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.navigationItems).toHaveLength(1)
    const cat = body.navigationItems[0]
    expect(cat.id).toBe('cat_ai_engineering')
    expect(JSON.stringify(body)).not.toContain('cat_other')

    const items = allItems(cat)
    const total = items.length
    const withIcon = items.filter((it: any) => !!it.icon).length
    const withMp = items.filter((it: any) => !!it.mediaProxyIconUrl).length
    const iconNoMp = items.filter((it: any) => !!it.icon && !it.mediaProxyIconUrl).length
    const mpNoIcon = items.filter((it: any) => !!it.mediaProxyIconUrl && !it.icon).length

    // 前置守卫：防「白名单同时漏 icon 和 mp」的双空集假绿
    expect(withIcon).toBeGreaterThanOrEqual(Math.ceil(total * 0.9))
    expect(withMp).toBeGreaterThanOrEqual(Math.ceil(total * 0.9))
    // 双向蕴含：顺序反了 → iconNoMp=total；漏 mp → withMp=0
    expect(iconNoMp).toBe(0)
    expect(mpNoIcon).toBe(0)
    expect(withIcon).toBe(total)
    expect(withMp).toBe(total)

    const { verifyMediaSignature } = await import('@/lib/media-proxy')
    for (const it of items) {
      const u = new URL(it.mediaProxyIconUrl, 'http://localhost')
      expect(
        verifyMediaSignature(decodeURIComponent(u.searchParams.get('url')!), u.searchParams.get('sig')!),
      ).toBe(true)
    }
  })

  it('三层白名单：顶层/分类壳/子分类壳只留消费面字段，脏字段被丢弃', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos?view=card&categoryId=cat_ai_engineering'))
    const cat = (await res.json()).navigationItems[0]

    expect(Object.keys(cat).sort()).toEqual(
      ['description', 'enabled', 'icon', 'id', 'items', 'subCategories', 'title', 'totalCount'].sort(),
    )
    const sub = cat.subCategories[0]
    expect(Object.keys(sub).sort()).toEqual(['description', 'id', 'items', 'title', 'totalCount'].sort())
    const item = cat.items[0]
    expect(Object.keys(item).sort()).toEqual(
      ['description', 'enabled', 'href', 'icon', 'id', 'mediaProxyIconUrl', 'tags', 'title', 'videoConfig'].sort(),
    )
    expect(item.hubId).toBeUndefined()
    expect(item.useDefaultIcon).toBeUndefined()
    expect(cat.health).toBeUndefined()
    expect(sub.status).toBeUndefined()
  })

  it('videoConfig 只留 13 字段（含搜索排序质量/时效/置顶）、stats 只留 views；p/chapters/transcript 被丢弃', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos?view=card&categoryId=cat_ai_engineering'))
    const cat = (await res.json()).navigationItems[0]
    const vc = cat.items[0].videoConfig
    expect(Object.keys(vc).sort()).toEqual(
      ['type', 'sourceType', 'durationSec', 'author', 'stats', 'subCategoryId', 'subCategoryTitle', 'tags', 'difficulty', 'publishedAt', 'qualityScore', 'freshnessScore', 'pinned'].sort(),
    )
    expect(vc.stats).toEqual({ views: 12345 })
    expect(vc.p).toBeUndefined()
    expect(vc.chapters).toBeUndefined()
    expect(vc.transcript).toBeUndefined()
    expect(typeof vc.qualityScore).toBe('number')
    expect(vc.freshnessScore).toBe(82)
  })

  it('publishedAt 原样透传：string 不变、缺失不给默认值', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos?view=card&categoryId=cat_ai_engineering'))
    const cat = (await res.json()).navigationItems[0]
    expect(cat.items[0].videoConfig.publishedAt).toBe('2026-03-27T00:00:00.000Z')
    const missing = cat.items[9].videoConfig
    expect('publishedAt' in missing).toBe(false)
  })
})

describe('view=card 源码守卫（顺序 / 去预取 / 按需）', () => {
  it('先 signCategory 再 projectCardCategory，反序会静默破图', () => {
    expect(routeSource).toContain('signCategory(target)')
    // 58q8 ③：签名后先补 totalCount（applyVideoTotalCounts）再投影，
    // 顺序纪律不变——签名仍在投影之前，计数只是中间一步。
    expect(routeSource).toContain('projectCardCategory(counted)')
    const signAt = routeSource.indexOf('signCategory(target)')
    const projectAt = routeSource.indexOf('projectCardCategory(counted)')
    expect(signAt).toBeGreaterThan(-1)
    expect(projectAt).toBeGreaterThan(signAt)
  })

  it('投影不做 Date.parse、不给 publishedAt 默认值、stats 只取 views', () => {
    const body = projectionSource.slice(projectionSource.indexOf('export function projectCardItem'), projectionSource.indexOf('export function projectCardCategory'))
    const whitelist = projectionSource.slice(projectionSource.indexOf('const CARD_VC_KEYS'), projectionSource.indexOf('const CARD_CAT_TOP'))
    expect(body).not.toContain('Date.parse')
    expect(whitelist).toContain("'publishedAt'")
    expect(body).toContain('stats?.views')
    expect(body).not.toContain('likes')
    expect(body).not.toContain('coins')
    expect(body).not.toContain('favorites')
    expect(body).not.toContain('danmaku')
  })

  it('view=card 缺 categoryId 分支在任何数据投影之前返回 400', () => {
    const cardAt = routeSource.indexOf("searchParams.get('view') === 'card'")
    const missingAt = routeSource.indexOf('categoryId is required for view=card')
    expect(cardAt).toBeGreaterThan(-1)
    expect(missingAt).toBeGreaterThan(cardAt)
    expect(routeSource).toContain('{ status: 400 }')
  })

  it('VideoContent 删除启动预取：无 requestIdleCallback，全量池只在 hasQuery 时拉', () => {
    expect(contentSource).not.toContain('requestIdleCallback')
    expect(contentSource).toContain("if (!hasQuery) return")
    // Wave 3 §6.3（PR #610）：全量池拉取接 AbortSignal（catalogSignal），
    // 参数切换取消在途请求；断言按新调用形态改写（hasQuery 才拉的语义不变）。
    // 全量池改按分类分页并行拉 view=card，不再整包 compact=1（33s/9.7MB 根治）
    expect(contentSource).not.toContain("fetch('/api/videos?compact=1'")
    expect(contentSource).toContain('view=card&categoryId=${encodeURIComponent(cat.id)}')
  })

  it('浏览按需：view=card 按 categoryId 取、同 id 在途去重、带 loading/error', () => {
    expect(contentSource).toContain('/api/videos?view=card&categoryId=')
    expect(contentSource).toContain('categoryLoadPromiseRef')
    expect(contentSource).toContain('categoryCacheRef')
    expect(contentSource).toContain("fullCatalogLoadedRef.current && fullCatalogRef.current")
    expect(contentSource).toContain('加载中…')
    expect(contentSource).toContain('加载失败，重试')
  })

  it('/videos 首屏与 view=card 同走共享投影，JSON-LD 从投影前数据算', () => {
    expect(routeSource).toContain("from '@/lib/video-card-projection'")
    expect(videosPageSource).toContain("from '@/lib/video-card-projection'")
    expect(videosPageSource).toContain('navigationItems: slicedNavigationData.navigationItems.map(projectCardCategory)')
    // ItemList 过滤读 indexable/healthStatus（投影已丢弃），必须取投影前切片集
    expect(videosPageSource).toContain('const visibleVideos = slicedNavigationData.navigationItems')
    expect(projectionSource).toContain("'subCategoryId'")
  })
})

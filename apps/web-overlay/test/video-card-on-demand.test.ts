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
const contentSource = loadSource('src/components/video-content.tsx')
const pageSource = loadSource('src/app/videos/page.tsx')
// 投影单一来源（2026-12-27 A 方案）：白名单与投影函数住 lib，route 与首屏共用。
// 改前代码无此文件，loadSource 会抛——守卫先红后绿的红段即由此（+ page 仍 slice 10）。
const projectionSource = loadSource('src/lib/video-card-projection.ts')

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
  getFileContentWithStatus: vi.fn(async () => ({ data: NAV_DATA, degraded: false })),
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

  it('videoConfig 只留 12 字段（含搜索排序质量/时效/置顶）、stats 只留 views；p/chapters/transcript 被丢弃', async () => {
    const { GET } = await import(ROUTE)
    const res = await GET(new Request('http://localhost/api/videos?view=card&categoryId=cat_ai_engineering'))
    const cat = (await res.json()).navigationItems[0]
    const vc = cat.items[0].videoConfig
    expect(Object.keys(vc).sort()).toEqual(
      ['type', 'sourceType', 'durationSec', 'author', 'stats', 'subCategoryTitle', 'tags', 'difficulty', 'publishedAt', 'qualityScore', 'freshnessScore', 'pinned'].sort(),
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
    const body = projectionSource.slice(projectionSource.indexOf('function projectCardItem'), projectionSource.indexOf('function projectCardCategory'))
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
})

describe('首屏投影与体积守卫（2026-12-27 A 方案：切片 10→6 + 投影共用）', () => {
  it('投影单一来源：route 与 page 共用 lib/video-card-projection，无第二份白名单', () => {
    expect(routeSource).toContain("from '@/lib/video-card-projection'")
    expect(pageSource).toContain("from '@/lib/video-card-projection'")
    expect(routeSource).not.toContain('CARD_ITEM_TOP')
    expect(routeSource).not.toContain('CARD_VC_KEYS')
    expect(pageSource).not.toContain('CARD_ITEM_TOP')
    expect(projectionSource).toContain('CARD_ITEM_TOP')
  })

  it('首屏切片与 INITIAL_VISIBLE_PER_SUBCAT=6 对齐，且 ItemList 在投影前构建', () => {
    expect(contentSource).toContain('INITIAL_VISIBLE_PER_SUBCAT = 6')
    expect(pageSource).not.toContain('slice(0, 10)')
    expect(pageSource.match(/slice\(0, 6\)/g)?.length).toBeGreaterThanOrEqual(2)
    // 顺序红线：visibleVideos（ItemList，靠 indexable/healthStatus 过滤）必须
    // 从投影前的切片构建；投影只作用于传给 VideoContentLazy 的 prop。
    const visibleAt = pageSource.indexOf('const visibleVideos')
    const projectAt = pageSource.indexOf('slicedCategories.map(projectCardCategory)')
    expect(visibleAt).toBeGreaterThan(-1)
    expect(projectAt).toBeGreaterThan(visibleAt)
  })

  it('首屏投影运行时：重字段不进 prop，totalCount 与 mediaProxyIconUrl 保留', async () => {
    const { projectCardCategory } = await import('@/lib/video-card-projection')
    const heavy = {
      ...makeItem('vheavy'),
      slug: 'should_be_dropped',
      hoverDescription: 'should_be_dropped',
      mediaProxyIconUrl: '/api/media-proxy?url=x&sig=y',
      videoConfig: {
        ...makeItem('vheavy').videoConfig,
        danmaku: [{ text: '弹幕' }],
        mirrors: ['https://mirror.example/v'],
        authorUrl: 'https://space.bilibili.com/1',
        healthStatus: 'ok',
        indexable: true,
      },
    }
    const cat = projectCardCategory({
      id: 'cat1', title: '分类', description: 'd', icon: 'Folder', enabled: true,
      totalCount: 99, items: [heavy],
      subCategories: [{ id: 'sub1', title: '子', description: 'sd', totalCount: 42, items: [heavy] }],
    } as never) as any
    expect(cat.totalCount).toBe(99)
    expect(cat.subCategories[0].totalCount).toBe(42)
    for (const it of allItems(cat)) {
      expect(it.mediaProxyIconUrl).toBe('/api/media-proxy?url=x&sig=y')
      expect(it.slug).toBeUndefined()
      expect(it.hoverDescription).toBeUndefined()
      expect(it.hubId).toBeUndefined()
      expect(it.videoConfig.chapters).toBeUndefined()
      expect(it.videoConfig.transcript).toBeUndefined()
      expect(it.videoConfig.danmaku).toBeUndefined()
      expect(it.videoConfig.mirrors).toBeUndefined()
      expect(it.videoConfig.authorUrl).toBeUndefined()
      expect(it.videoConfig.healthStatus).toBeUndefined()
      expect(it.videoConfig.stats).toEqual({ views: 12345 })
    }
  })

  it('体积守卫：40 组 × 切片 6 + 投影的序列化预算（基线 2026-12-27 公网 1,706,087B）', async () => {
    // 夹具按公网实况量级：约 40 个（子）分类组；每条带重字段模拟全字段下发。
    // 预算：条目 ≤250（改前 slice10 为 ~394）、序列化 ≤220KB（单份 flight
    // 改前 ~640KB；DOM+双份 flight 不在本夹具内，公网验收另测 ≤1.05MB）。
    // 分类再增长撑破预算时本守卫先红，迫使重议切片/投影，而非静默膨胀。
    const { projectCardCategory } = await import('@/lib/video-card-projection')
    const mk = (id: string) => ({
      ...makeItem(id),
      description: '这是一段典型的视频简介文字，用于模拟真实条目的描述长度与序列化体积。'.repeat(2),
      mediaProxyIconUrl: '/api/media-proxy?url=https%3A%2F%2Fi0.hdslb.com%2Fbfs%2Farchive%2F' + id + '.jpg&sig=0123456789abcdef0123456789abcdef',
      videoConfig: {
        ...makeItem(id).videoConfig,
        chapters: Array.from({ length: 8 }, (_, i) => ({ title: '章节' + i, start: i * 60 })),
        transcript: Array.from({ length: 20 }, (_, i) => ({ text: '逐句字幕第' + i + '句，内容长度模拟真实转录。', start: i * 5 })),
      },
    })
    const cats = Array.from({ length: 8 }, (_, c) => ({
      id: 'cat' + c, title: '分类' + c, description: '分类描述', icon: 'Folder', enabled: true,
      totalCount: 500,
      items: Array.from({ length: 30 }, (_, i) => mk(`c${c}v${i}`)),
      subCategories: Array.from({ length: 4 }, (_, s) => ({
        id: `cat${c}sub${s}`, title: '子分类' + s, description: '子描述', totalCount: 120,
        items: Array.from({ length: 30 }, (_, i) => mk(`c${c}s${s}v${i}`)),
      })),
    }))
    const initial = cats.map((cat: any) => projectCardCategory({
      ...cat,
      items: cat.items.slice(0, 6),
      subCategories: cat.subCategories.map((sub: any) => ({ ...sub, items: sub.items.slice(0, 6) })),
    }))
    const itemCount = initial.reduce((n: number, c: any) => n + allItems(c).length, 0)
    const bytes = Buffer.byteLength(JSON.stringify(initial), 'utf8')
    // 改前形态同夹具对照：切片 10 + 全字段（无投影）。新形态须不到其一半，
    // 证明守卫在改前代码形态上必然失败（先红后绿的量化对照）。
    const oldStyle = cats.map((cat: any) => ({
      ...cat,
      items: cat.items.slice(0, 10),
      subCategories: cat.subCategories.map((sub: any) => ({ ...sub, items: sub.items.slice(0, 10) })),
    }))
    const oldBytes = Buffer.byteLength(JSON.stringify(oldStyle), 'utf8')
    expect(itemCount).toBeLessThanOrEqual(250)
    // 预算 220KB：本夹具 2026-12-27 实测 201,705B，留约 9% 余量；
    // 超出即分类/字段膨胀，须重议而非抬预算。
    expect(bytes).toBeLessThanOrEqual(220_000)
    expect(bytes).toBeLessThan(oldBytes / 2)
  })
})

describe('切片 6 后展开入口守卫（2026-12-27 复核回归：hasMore 不得只看切片后 length）', () => {
  it('无子分类直属分类：hasMore 与 +N 用 totalCount 口径，切片 6 不杀展开按钮', () => {
    // 首屏每组只下发 6 条，allCatItems.length 恒 ≤6；只看 length 则
    // 直属条目 >6 的分类展开按钮恒消失、第 7 部起浏览路径无入口。
    // totalCount 由服务端 video-count 口径补齐（无子分类时即直属可见数）。
    expect(contentSource).toContain('const totalCatCount = category.totalCount ?? allCatItems.length')
    expect(contentSource).toContain('const hasMore = totalCatCount > INITIAL_VISIBLE_PER_SUBCAT || allCatItems.length > INITIAL_VISIBLE_PER_SUBCAT')
    expect(contentSource).not.toContain('const hasMore = allCatItems.length > INITIAL_VISIBLE_PER_SUBCAT')
    expect(contentSource).toContain('+{Math.max(1, totalCatCount - INITIAL_VISIBLE_PER_SUBCAT)} 部')
  })

  it('有子分类的精选推荐直属区：计数显真实直属总数且有展开入口', () => {
    // category.totalCount = 直属 + 全部子分类（video-count 口径），
    // 直属总数 = totalCount − Σ子分类 totalCount；计数不得显切片后 length，
    // 直属 >6 时须有展开入口走 loadCategory 拉全量（与子分类同路）。
    expect(contentSource).toContain('const directTotalCount = category.totalCount !== undefined')
    expect(contentSource).toContain('{directTotalCount} 个视频')
    expect(contentSource).not.toContain('{category.items.length} 个视频')
    expect(contentSource).toContain('const directHasMore = directTotalCount > INITIAL_VISIBLE_PER_SUBCAT')
    expect(contentSource).toContain("toggleSubCatExpand(`${category.id}-direct`)")
  })
})

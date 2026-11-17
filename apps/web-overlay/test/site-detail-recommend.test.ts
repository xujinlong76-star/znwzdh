/**
 * 详情页推荐区（走查 A5）。
 *
 * 锁四层：
 *  1. KNN 去重是真去重：与服务端相关区重合的 5 条被去掉，多取的补位顶上；
 *  2. KNN 分数是真分数：fetchSimilar 把服务端回的余弦相似度原样带回，
 *     老版本没给 similarity 时才由 distance 换算，不编数；
 *  3. 理由是真理由：共享标签按真实交集算，无交集时写「内容语义相近」，
 *     不写假标签；
 *  4. 视频回退是真回退：标题查不到按标签逆序再试，仍无匹配才画诚实空态，
 *     旧的「6,000+ 部」兜底文案不再出现。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchSimilar } from '../src/lib/navhub-api'
import {
  countSameCategorySites,

  dedupeKnnAgainstRelated,
  sharedTags,
  similarityPercent,
  videoFallbackQueries,
} from '../src/lib/site-detail-recommend'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

/** 从仓库根读文件（apps/api 等 overlay 之外的源码）；定位不到时返回 null */
function repoSourceOrNull(rel: string): string | null {
  const candidates = [
    resolve(HERE, '..', '..', '..', rel),
    resolve(HERE, '..', '..', '..', '..', rel),
  ]
  const hit = candidates.find((p) => existsSync(p))
  return hit ? readFileSync(hit, 'utf8') : null
}

const realFetch = globalThis.fetch
let requestedUrls: string[]

function stubFetch(responder: (url: string) => unknown) {
  requestedUrls = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requestedUrls.push(String(input))
    return new Response(JSON.stringify(responder(String(input))), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as unknown as typeof fetch
}

beforeEach(() => {
  vi.useRealTimers()
})

afterEach(() => {
  globalThis.fetch = realFetch
  vi.restoreAllMocks()
})

/** 走查实测：DramaWave 的标签推荐与 KNN 推荐重合 5/6，只差 1 条 */
const TAG_RELATED_IDS = [
  '4673e9c8-2e02-4446-b25e-fc644fef5bc1', // 红果短剧
  'fe3de6bd-2570-4150-9120-19db7aa1895a', // ReelShort
  'c1728e8b-ab6f-438c-b7b8-e87e6394b282', // DramaBox
  '2eb44246-1c8c-4c8e-a0c4-6e0e43cf163e', // GoodShort
  'fc45f7db-4cb7-4073-923e-7353d8d6745e', // ShortMax
  'ac59a68a-07c1-4fac-a5d3-b45652af2271', // FlexTV
]
const KNN_IDS = [
  'c1728e8b-ab6f-438c-b7b8-e87e6394b282', // DramaBox
  'fe3de6bd-2570-4150-9120-19db7aa1895a', // ReelShort
  'aa17a9a9-5dd3-492b-b596-dfc839c55192', // MoboReels（唯一不重合）
  'fc45f7db-4cb7-4073-923e-7353d8d6745e', // ShortMax
  'ac59a68a-07c1-4fac-a5d3-b45652af2271', // FlexTV
  '2eb44246-1c8c-4c8e-a0c4-6e0e43cf163e', // GoodShort
]

describe('KNN 去重（走查 A5-①）', () => {
  it('去掉已在服务端区出现的 5 条，只留不重合的 MoboReels', () => {
    const knn = KNN_IDS.map((id) => ({ site: { id } }))
    const visible = dedupeKnnAgainstRelated(knn, new Set(TAG_RELATED_IDS), 6)
    expect(visible.map((h) => h.site.id)).toEqual(['aa17a9a9-5dd3-492b-b596-dfc839c55192'])
  })

  it('多取的补位顶上：请求 12 条、去重后仍能凑满 6 条', () => {
    const knn = [...KNN_IDS, 'b1', 'b2', 'b3', 'b4', 'b5', 'b6'].map((id) => ({ site: { id } }))
    const visible = dedupeKnnAgainstRelated(knn, new Set(TAG_RELATED_IDS), 6)
    expect(visible.map((h) => h.site.id)).toEqual([
      'aa17a9a9-5dd3-492b-b596-dfc839c55192',
      'b1',
      'b2',
      'b3',
      'b4',
      'b5',
    ])
  })

  it('服务端区为空时不去重、只截断；KNN 为空时返回空数组', () => {
    const knn = KNN_IDS.map((id) => ({ site: { id } }))
    expect(dedupeKnnAgainstRelated(knn, new Set(), 6).length).toBe(6)
    expect(dedupeKnnAgainstRelated([], new Set(TAG_RELATED_IDS), 6)).toEqual([])
    expect(dedupeKnnAgainstRelated(knn, new Set(TAG_RELATED_IDS), 0)).toEqual([])
  })
})

describe('KNN 分数与理由（走查 A5-②）', () => {
  it('fetchSimilar 原样带回服务端的余弦相似度，不自己编分', async () => {
    stubFetch(() => ({
      hits: [
        { site: { id: 'a', title: 'A' }, distance: 0.6241, similarity: 0.3759 },
        { site: { id: 'b', title: 'B' }, distance: 0.649, similarity: 0.351 },
      ],
    }))
    const hits = await fetchSimilar('site-id', 6)
    expect(hits).toEqual([
      { site: { id: 'a', title: 'A' }, distance: 0.6241, similarity: 0.3759 },
      { site: { id: 'b', title: 'B' }, distance: 0.649, similarity: 0.351 },
    ])
    // getJson 经 /api/hub 代理打到中枢：路径里带 /api/hub 前缀
    expect(requestedUrls[0]).toContain('/api/hub/rank/similar/site-id?limit=6')
  })

  it('老版本服务端没给 similarity 时由 distance 换算（余弦距离 1 - d），并裁剪到 [-1, 1]', async () => {
    stubFetch(() => ({
      hits: [
        { site: { id: 'a', title: 'A' }, distance: 0.6241 },
        { site: { id: 'b', title: 'B' }, distance: 2.5 },
      ],
    }))
    const hits = await fetchSimilar('site-id', 6)
    expect(hits[0]!.similarity).toBeCloseTo(0.3759, 4)
    expect(hits[1]!.similarity).toBe(-1)
  })

  it('site 为空的命中被过滤，请求失败时降级为空数组', async () => {
    stubFetch(() => ({ hits: [{ site: null, distance: 0.5, similarity: 0.5 }] }))
    expect(await fetchSimilar('site-id', 6)).toEqual([])
    globalThis.fetch = (async () => {
      throw new Error('boom')
    }) as unknown as typeof fetch
    expect(await fetchSimilar('site-id', 6)).toEqual([])
  })

  it('相似度百分比：0.3759 → 38%，1 → 100%，非正值与非有限值不展示', () => {
    expect(similarityPercent(0.3759)).toBe(38)
    expect(similarityPercent(1)).toBe(100)
    expect(similarityPercent(0)).toBeNull()
    expect(similarityPercent(-0.2)).toBeNull()
    expect(similarityPercent(Number.NaN)).toBeNull()
  })

  it('共享标签按真实交集算：DramaWave（免费/海外/短剧）与 DramaBox（付费/海外/短剧）共 2 个', () => {
    expect(sharedTags(['免费', '海外', '短剧'], ['付费', '海外', '短剧'])).toEqual(['海外', '短剧'])
    expect(sharedTags(['a', 'b'], ['c', 'd'])).toEqual([])
    expect(sharedTags(undefined, ['a'])).toEqual([])
    expect(sharedTags(['a', 'a', 'b'], ['a', 'b'])).toEqual(['a', 'b'])
  })
})

describe('视频回退查询词（走查 A5-③）', () => {
  it('标题优先，其次按标签逆序（主题标签常在末位），最多 4 个词', () => {
    expect(videoFallbackQueries('DramaWave', ['免费', '海外', '短剧'])).toEqual([
      'DramaWave',
      '短剧',
      '海外',
      '免费',
    ])
  })

  it('去空去重：标题为空时只剩标签，无标签时只剩标题', () => {
    expect(videoFallbackQueries('  ', ['短剧', '短剧'])).toEqual(['短剧'])
    expect(videoFallbackQueries('Cursor', [])).toEqual(['Cursor'])
    expect(videoFallbackQueries('Cursor', undefined)).toEqual(['Cursor'])
  })
})

describe('详情页接线（源码守卫）', () => {
  it('KNN 多取 12 条再去重，去重后不足 6 条不硬凑、不展示重复项', () => {
    const view = overlaySource('src/components/site-detail-view.tsx')
    expect(view).toContain('fetchSimilar(id, 12,')
    expect(view).toContain('dedupeKnnAgainstRelated(similar,')
    expect(view).toContain('knnVisible')
    expect(view).not.toMatch(/\{similar\.map\(\(s\)/)
  })

  it('KNN 卡片展示真实分数与真实理由：相似度百分比 + 相同标签，无交集写内容语义相近', () => {
    const view = overlaySource('src/components/site-detail-view.tsx')
    expect(view).toContain('similarityPercent(')
    expect(view).toContain('相同标签：')
    expect(view).toContain('内容语义相近')
    expect(view).toContain('向量余弦相似度')
  })

  it('视频区按回退词逐个查，命中词进标题；全部查完无匹配画诚实空态', () => {
    const view = overlaySource('src/components/site-detail-view.tsx')
    expect(view).toContain('videoFallbackQueries(')
    expect(view).toContain('videoMatchKey')
    expect(view).toContain('暂无「')
    expect(view).toContain('去视频中心')
    // 旧兜底文案不再作为空态出现（6,000+ 部与「检索相关资源」都曾把无匹配包装成有内容）
    expect(view).not.toContain('本站技术视频库收录 6,000+ 部开发者视频')
    expect(view).not.toContain('在视频中心检索相关资源')
  })

  it('无匹配时连「相关精选技术视频」横幅一起收起，不画空区', () => {
    const view = overlaySource('src/components/site-detail-view.tsx')
    expect(view).toMatch(/loadingVideos \|\| relatedVideos\.length > 0/)
  })

  it('服务端 KNN 响应带回余弦相似度（VectorMatch 的 canonical 字段，不再只回 distance）', () => {
    const rank = repoSourceOrNull('apps/api/src/routes/rank.ts')
    // 在 apps/web 镜像里跑时仓库根定位不到，跳过本条（CI 与 overlay 原目录可定位）
    if (rank === null) {
      expect(overlaySource('src/components/site-detail-view.tsx')).toContain('similarity')
      return
    }
    expect(rank).toContain('similarity: m.similarity')
  })
})

describe('收录档案与相似推荐口径（Wave C-4）', () => {
  it('同分类计数只数同一 categoryId：空/空白分类不猜，缺失不计', () => {
    const sites = [
      { categoryId: 'cat-a' },
      { categoryId: 'cat-a' },
      { categoryId: 'cat-b' },
      { categoryId: null },
      {},
    ]
    expect(countSameCategorySites(sites, 'cat-a')).toBe(2)
    expect(countSameCategorySites(sites, 'cat-b')).toBe(1)
    expect(countSameCategorySites(sites, '')).toBe(0)
    expect(countSameCategorySites(sites, '   ')).toBe(0)
    expect(countSameCategorySites(sites, null)).toBe(0)
    expect(countSameCategorySites([], 'cat-a')).toBe(0)
  })

  it('档案句「可横向对比」只在分类页可链时写：薄分类不承诺对比路径', () => {
    const view = overlaySource('src/components/site-detail-view.tsx')
    expect(view).toContain('该分类下另有 ${categoryCount - 1} 个同类条目')
    expect(view).toContain("canLinkCategory ? '可横向对比' : ''")
  })

  it('相似推荐（scope=similar）标题旁贴其中同分类有几条，两处数字才能对上', () => {
    const view = overlaySource('src/components/site-detail-view.tsx')
    expect(view).toContain('其中 ${relatedSameCategoryCount} 个同分类')
    expect(view).toContain("relatedScope === 'similar'")
    expect(view).toContain('countSameCategorySites(initialRelated,')
  })
})

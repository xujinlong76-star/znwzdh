import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  STATIC_PATHS,
  categoryEntries,
  categoryMemberMaxTimestamps,
  collectionEntries,
  countCategorySites,
  sceneEntries,
  siteEntries,
  staticEntries,
  tagEntries,
} from '../src/lib/seo/sitemap-entries'
import { descendantMaxTimestamps, descendantSiteCounts } from '../src/lib/seo/category-totals'
import { MIN_SITES_FOR_CATEGORY_INDEX, MIN_SITES_FOR_TAG_INDEX } from '../src/lib/seo/thresholds'

const base = 'https://navhub.example.com'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 读 overlay 源码（与 dead-link.test.ts 同款：兼容 overlay 与镜像两棵树） */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((q) => q.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(q))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('staticEntries', () => {
  it('输出绝对 URL，base 末尾斜杠归一，首页优先级最高', () => {
    const entries = staticEntries(base + '/')
    expect(entries).toHaveLength(STATIC_PATHS.length)
    expect(entries[0]!.url).toBe(`${base}/`)
    expect(entries[0]!.priority).toBeUndefined()
    expect(entries.some((e) => e.url === `${base}/sites`)).toBe(true)
    expect(entries.some((e) => e.url === `${base}/category`)).toBe(true)
  })
})

describe('countCategorySites', () => {
  it('只按主指针计数并跳过停用站点：副指针在浏览侧不可见，计入会超过子叶之和', () => {
    const counts = countCategorySites([
      { id: 'a', categoryId: 'parent', subCategoryId: 'child' },
      { id: 'b', categoryId: 'parent', subCategoryId: 'child' },
      { id: 'c', categoryId: 'parent', subCategoryId: null },
      { id: 'd', categoryId: null, subCategoryId: 'child' },
      { id: 'e', categoryId: '  ', subCategoryId: '' },
      // 停用站点不算：search 不返回它，计数也不能让它凑达标
      { id: 'f', categoryId: 'parent', enabled: false },
    ])
    expect(counts.get('parent')).toBe(3)
    expect(counts.has('child')).toBe(false)
    expect(counts.size).toBe(1)
  })
})

describe('categoryEntries', () => {
  it('只收录 enabled 且达到阈值的分类，URL 用 slug、没有 slug 才退回 id', () => {
    // 分类门槛取 thresholds.ts 的 MIN_SITES_FOR_CATEGORY_INDEX（= 5，2026-12-02 总管核常量勘误）：
    // 达标样本须 ≥ 门槛（此处 12 条留余量，不依赖具体数值），薄样本 4 条 < 5 以验证淘汰逻辑。
    const counts = countCategorySites([
      ...Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, categoryId: 'ok' })),
      ...Array.from({ length: 4 }, (_, i) => ({ id: `t${i}`, categoryId: 'thin' })),
      ...Array.from({ length: 12 }, (_, i) => ({ id: `u${i}`, categoryId: 'cat-uncategorized' })),
      ...Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, categoryId: 'a/b c' })),
    ])
    const entries = categoryEntries(base, [
      { id: 'ok', slug: 'ai-tools', updatedAt: 1_700_000_000_000 },
      { id: 'thin' },
      { id: 'disabled', slug: 'disabled', enabled: false },
      { id: 'ok', slug: 'ai-tools' },
      // 同一 slug 挂在不同 id 上（合并中的重复行）也只能出一条
      { id: 'ok-legacy', slug: 'ai-tools' },
      { id: 'a/b c' },
      { id: 'cat-uncategorized', slug: 'uncategorized' },
    ], counts)
    expect(entries.map((e) => e.url)).toEqual([
      `${base}/category/ai-tools`,
      `${base}/category/a%2Fb%20c`,
    ])
    expect(entries[0]!.priority).toBeUndefined()
    // G3：分类 updatedAt 有值必须写 lastModified（此前 5 条分类页全缺）
    expect(new Date(entries[0]!.lastModified!).getTime()).toBe(1_700_000_000_000)
  })

  it('分类没有 updatedAt 时不伪造 lastModified', () => {
    const counts = countCategorySites(
      // 必须达到分类门槛（12），否则条目会被阈值过滤掉，测不到 lastModified 分支
      Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, categoryId: 'ok' })),
    )
    const entries = categoryEntries(base, [{ id: 'ok' }], counts)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.lastModified).toBeUndefined()
  })

  it('计数缺失（中枢失败）时不产出分类条目', () => {
    expect(categoryEntries(base, [{ id: 'ok' }], null)).toHaveLength(0)
  })
})

describe('siteEntries', () => {
  it('去重、跳过空 id 与停用站点、id 做 encode', () => {
    const entries = siteEntries(base, [
      { id: 'alpha', updatedAt: 1_700_000_000_000 },
      { id: 'alpha', updatedAt: 1_700_000_000_000 },
      { id: '  ' },
      { id: '' },
      { id: 'disabled', enabled: false },
      { id: 'a/b c' },
    ])
    expect(entries.map((e) => e.url)).toEqual([
      `${base}/site/alpha`,
      `${base}/site/a%2Fb%20c`,
    ])
  })

  it('时间戳非法时不写 lastModified，秒级时间戳按毫秒解释', () => {
    const [ok, seconds, bad] = siteEntries(base, [
      { id: 'a', updatedAt: 1_700_000_000_000 },
      { id: 'b', updatedAt: 1_700_000_000 },
      { id: 'c', updatedAt: Number.NaN },
    ])
    // MetadataRoute.Sitemap 的 lastModified 类型是 string | Date，先归一再取值
    expect(new Date(ok!.lastModified!).getTime()).toBe(1_700_000_000_000)
    expect(new Date(seconds!.lastModified!).getTime()).toBe(1_700_000_000 * 1000)
    expect(bad!.lastModified).toBeUndefined()
  })

  it('未来时间戳不写 lastModified（防止脏数据把页面写成刚更新）', () => {
    const [entry] = siteEntries(base, [{ id: 'a', updatedAt: Date.now() + 86400 * 1000 * 2 }])
    expect(entry!.lastModified).toBeUndefined()
  })
})

describe('tagEntries', () => {
  it('按阈值过滤：低于阈值的标签不进 sitemap', () => {
    const entries = tagEntries(base, [
      { slug: '开源', count: 123 },
      { slug: '冷门', count: MIN_SITES_FOR_TAG_INDEX - 1 },
      { slug: '无计数' },
      { slug: '  ' },
      { slug: '开源', count: 123 },
    ])
    expect(entries.map((e) => e.url)).toEqual([`${base}/tags/%E5%BC%80%E6%BA%90`])
  })

  it('阈值可配置（分类页上线后可能调高）', () => {
    const entries = tagEntries(base, [{ slug: 'x', count: 10 }], 20)
    expect(entries).toHaveLength(0)
  })
})

describe('collectionEntries', () => {
  it('跳过未启用与重复 slug', () => {
    const entries = collectionEntries(base, [
      { slug: 'ai-coding', enabled: true },
      { slug: 'draft', enabled: false },
      { slug: 'ai-coding', enabled: true },
    ])
    expect(entries.map((e) => e.url)).toEqual([`${base}/collections/ai-coding`])
  })

  it('siteCount 明确为 0 的空合集不进 sitemap，未知保留（与列表页 visibleCols 同口径）', () => {
    const entries = collectionEntries(base, [
      { slug: 'empty', enabled: true, siteCount: 0 },
      { slug: 'unknown', enabled: true },
      { slug: 'full', enabled: true, siteCount: 3 },
    ])
    expect(entries.map((e) => e.url)).toEqual([
      `${base}/collections/unknown`,
      `${base}/collections/full`,
    ])
  })

  // S2-C（2026-12-24）：collection lastmod = max(集合行, 成员站真实 max)，
  // 与 category S2-B 同口径；成员 max 由 API memberMaxUpdatedAt 聚合下发。
  it('集合行旧、成员新：lastmod 取成员 max；行新不被成员拖旧', () => {
    const entries = collectionEntries(base, [
      { slug: 'stale-row', enabled: true, siteCount: 2, updatedAt: 1_600_000_000_000, memberMaxUpdatedAt: 1_700_000_000_000 },
      { slug: 'fresh-row', enabled: true, siteCount: 2, updatedAt: 1_700_000_000_000, memberMaxUpdatedAt: 1_600_000_000_000 },
    ])
    expect(entries[0]?.lastModified).toEqual(new Date(1_700_000_000_000))
    expect(entries[1]?.lastModified).toEqual(new Date(1_700_000_000_000))
  })

  it('成员全无真实日期（null/0/未来）且行亦无：省略 lastmod 不造假；未来成员不顶掉行日期', () => {
    const entries = collectionEntries(base, [
      { slug: 'no-date', enabled: true, siteCount: 1, updatedAt: null, memberMaxUpdatedAt: null },
      { slug: 'zero-date', enabled: true, siteCount: 1, updatedAt: 0, memberMaxUpdatedAt: 0 },
      {
        slug: 'future-member',
        enabled: true,
        siteCount: 1,
        updatedAt: 1_600_000_000_000,
        memberMaxUpdatedAt: Date.now() + 7 * 24 * 3600_000,
      },
    ])
    expect(entries[0]?.lastModified).toBeUndefined()
    expect(entries[1]?.lastModified).toBeUndefined()
    expect(entries[2]?.lastModified).toEqual(new Date(1_600_000_000_000))
  })

  it('条目并集不变：带不带 memberMaxUpdatedAt，URL 集与过滤口径完全一致', () => {
    const rows = [
      { slug: 'a', enabled: true, siteCount: 3, updatedAt: 1_600_000_000_000 },
      { slug: 'empty', enabled: true, siteCount: 0, updatedAt: 1_600_000_000_000 },
      { slug: 'draft', enabled: false, siteCount: 3, updatedAt: 1_600_000_000_000 },
      { slug: 'b', enabled: true, siteCount: 1, updatedAt: null },
    ]
    const without = collectionEntries(base, rows)
    const withMember = collectionEntries(
      base,
      rows.map((r) => ({ ...r, memberMaxUpdatedAt: 1_700_000_000_000 })),
    )
    expect(withMember.map((e) => e.url)).toEqual(without.map((e) => e.url))
    expect(withMember.map((e) => e.url)).toEqual([
      `${base}/collections/a`,
      `${base}/collections/b`,
    ])
  })
})

describe('sceneEntries', () => {
  it('生成 /scenes/{id} 条目、去重、空 id 跳过', () => {
    const entries = sceneEntries(base, [
      { id: 'make-ppt' },
      { id: 'make-ppt' },
      { id: '  ' },
      { id: 'make-drama' },
    ])
    expect(entries.map((e) => e.url)).toEqual([`${base}/scenes/make-ppt`, `${base}/scenes/make-drama`])
  })

  it('lastmod 只用真实 updatedAt：有值才写、未来时间不写', () => {
    const past = Date.now() - 3600_000
    const entries = sceneEntries(base, [
      { id: 'a', updatedAt: past },
      { id: 'b', updatedAt: null },
      { id: 'c', updatedAt: Date.now() + 7 * 24 * 3600_000 },
    ])
    expect(entries[0]?.lastModified).toEqual(new Date(past))
    expect(entries[1]?.lastModified).toBeUndefined()
    expect(entries[2]?.lastModified).toBeUndefined()
  })

  it('siteCount 明确为 0 的空场景不进 sitemap，未知保留（详情页同口径 noindex）', () => {
    const entries = sceneEntries(base, [
      { id: 'empty', siteCount: 0 },
      { id: 'unknown' },
      { id: 'full', siteCount: 5 },
    ])
    expect(entries.map((e) => e.url)).toEqual([`${base}/scenes/unknown`, `${base}/scenes/full`])
  })

  it('静态清单含 /scenes 索引页', () => {
    expect(STATIC_PATHS).toContain('/scenes')
  })

  it('静态清单含 /marketplace/categories 插件分类枢纽（插件族保留字排除它）', () => {
    expect(STATIC_PATHS).toContain('/marketplace/categories')
  })

  it('静态清单不再含已删除的 /exam 与 /algorithms', () => {
    expect(STATIC_PATHS).not.toContain('/exam')
    expect(STATIC_PATHS).not.toContain('/algorithms')
  })
})

/**
 * 回归钉子（W289）：sitemap 的分类条目必须走「后代聚合」计数。
 *
 * 钉两类真实回归：
 *   ① sitemap.ts 把 categoryEntries 调用整个删掉 → 分类页全部不进 sitemap；
 *   ② 第三参从 descendantSiteCounts(...) 改回 countCategorySites(...) 原始计数
 *      → 新树站点只挂叶子（G2），一级根全读成 0 站、被门槛整批挡掉。
 *
 * 选型：主断言用**行为式**而非只扫源码。源码断言只能证明「这行文本还在」，
 * 证明不了「聚合语义还在」——本仓已多次栽在「扫字符串猜行为」上（W273 我也
 * 用 includes('/category/') 误判过一次）。所以把三个纯函数按 sitemap.ts 的真实
 * 调用方式组合跑一遍，断言「只有后代达标的根能进条目」。
 * 但行为式复用的仍是纯函数——函数还在、只有调用处被删时测不出来，故末尾补一条
 * 源码断言专盖那一类。两条互补，不是重复。
 */
describe('sitemap 分类条目必须走后代聚合（W289 回归钉子）', () => {
  /** 新树真实形态：一级根自身 0 站，全部站点挂在叶子 */
  function rootWithLeafOnly() {
    const categories = [
      { id: 'root', parentId: null },
      { id: 'leaf', parentId: 'root' },
    ]
    const sites = Array.from({ length: MIN_SITES_FOR_CATEGORY_INDEX }, (_, i) => ({
      id: `s${i}`,
      categoryId: 'leaf',
    }))
    return { categories, sites }
  }

  it('根自身 0 站、后代达标时必须进 sitemap；改传原始计数会整批挡掉', () => {
    const { categories, sites } = rootWithLeafOnly()
    const raw = countCategorySites(sites)
    const aggregated = descendantSiteCounts(categories, raw)

    // 前提自检：样本必须真能区分两种口径，否则这条钉子是假的
    expect(raw.get('root')).toBeUndefined()
    expect(aggregated!.get('root')).toBeGreaterThanOrEqual(MIN_SITES_FOR_CATEGORY_INDEX)

    // ① 正确口径（sitemap.ts 现在的传法）：根必须出现
    const ok = categoryEntries(base, categories, aggregated, MIN_SITES_FOR_CATEGORY_INDEX)
    expect(ok.map((e) => e.url)).toContain(`${base}/category/root`)

    // ② 回归形态（改传原始计数）：根被挡掉 —— 这条就是回归的红灯
    const regressed = categoryEntries(base, categories, raw, MIN_SITES_FOR_CATEGORY_INDEX)
    expect(regressed.map((e) => e.url)).not.toContain(`${base}/category/root`)
  })

  it('sitemap-server.ts 仍调用 categoryEntries，且第三参是 descendantSiteCounts 聚合', () => {
    // 盖住「删掉调用」这一类：行为式复用的是纯函数，调用处被删它测不出来。
    const source = overlayFile('src/lib/seo/sitemap-server.ts')
    expect(source).toContain('categoryEntries(')
    // 第三参必须是 descendantSiteCounts(categories, countCategorySites(...))
    // 2026-12-23 sitemap 500 修复后 categories 先经 Array.isArray 形状守卫
    // 归一为数组（畸形上游按空族），调用处不再写 categories ?? []。
    expect(source).toMatch(/descendantSiteCounts\(\s*categories\s*,\s*countCategorySites\(/)
  })
})

/**
 * 主 sitemap lastmod 缺口守卫（2026-12-23 live 实测 1636/7640 缺 lastmod）：
 * site 详情 1129（updatedAt 缺失/为 0 的种子行）、tags 472（tagEntries 从不写）、
 * 静态枢纽页（成员聚合可得真实时间）。口径：只取真实字段
 * （updatedAt → createdAt / 成员聚合最大值），皆无则省略，绝不造假日期。
 */
describe('主 sitemap lastmod 真实来源（2026-12-23 缺口）', () => {
  it('siteEntries：updatedAt 缺失/为 0 时回退真实 createdAt，两者皆无才省略', () => {
    const entries = siteEntries(base, [
      { id: 'seed', updatedAt: 0, createdAt: 1_700_000_000_000 },
      { id: 'null-upd', updatedAt: null, createdAt: 1_700_000_100 },
      { id: 'both', updatedAt: 1_700_000_200_000, createdAt: 1_600_000_000_000 },
      { id: 'none', updatedAt: 0, createdAt: 0 },
    ])
    expect(new Date(entries[0]!.lastModified!).getTime()).toBe(1_700_000_000_000)
    expect(new Date(entries[1]!.lastModified!).getTime()).toBe(1_700_000_100 * 1000)
    expect(new Date(entries[2]!.lastModified!).getTime()).toBe(1_700_000_200_000)
    expect(entries[3]!.lastModified).toBeUndefined()
  })

  it('tagEntries：写接口给的真实 updatedAt（标签下站点最新更新），非法/缺失省略', () => {
    const entries = tagEntries(base, [
      { slug: 'ai', count: 10, updatedAt: 1_700_000_000_000 },
      { slug: 'no-ts', count: 10 },
      { slug: 'bad', count: 10, updatedAt: 0 },
    ])
    expect(new Date(entries[0]!.lastModified!).getTime()).toBe(1_700_000_000_000)
    expect(entries[1]!.lastModified).toBeUndefined()
    expect(entries[2]!.lastModified).toBeUndefined()
  })

  it('staticEntries：枢纽页只写调用方给的真实聚合时间，未给的静态页不造假', () => {
    const entries = staticEntries(base, {
      '/': 1_700_000_000_000,
      '/changelog': '2026-12-23',
      '/about': null,
    })
    const byPath = new Map(entries.map((e) => [e.url.slice(base.length), e]))
    expect(new Date(byPath.get('/')!.lastModified!).getTime()).toBe(1_700_000_000_000)
    expect(new Date(byPath.get('/changelog')!.lastModified!).toISOString()).toBe(
      '2026-12-23T00:00:00.000Z',
    )
    expect(byPath.get('/about')!.lastModified).toBeUndefined()
    expect(byPath.get('/privacy')!.lastModified).toBeUndefined()
  })
})

/**
 * category 成员 max 聚合守卫（2026-12-24 单 S2-B，115 缺陷 B）：
 * 分类 lastmod 旧实现只取分类行 updatedAt，成员站增删改不反映，
 * 分类页长期虚假陈旧。口径：lastmod = max(分类行 updatedAt,
 * 成员站真实 max)，根分类含全部后代成员；成员全无真实日期且分类行
 * 也无时省略，绝不造假。成员口径与计数一致：只认主指针 categoryId、
 * 停用站不算；站点真实日期与 siteEntries 同口径 updatedAt→createdAt。
 */
describe('category lastmod 成员 max 聚合（S2-B）', () => {
  const OLD_ROW = 1_600_000_000_000
  const MEMBER_NEW = 1_700_000_000_000

  function leafSites() {
    return [
      { id: 'newest', categoryId: 'leaf', updatedAt: MEMBER_NEW },
      { id: 'seed', categoryId: 'leaf', updatedAt: 0, createdAt: 1_650_000_000_000 },
      // 停用站再新也不算：search 不可见，不能把分类页顶成刚更新
      { id: 'disabled-newer', categoryId: 'leaf', updatedAt: 1_800_000_000_000, enabled: false },
      // 副指针不算（与 countCategorySites 同口径，防子树重复）
      { id: 'sub-only', categoryId: null, subCategoryId: 'leaf', updatedAt: 1_900_000_000_000 },
      ...Array.from({ length: MIN_SITES_FOR_CATEGORY_INDEX }, (_, i) => ({
        id: `filler${i}`,
        categoryId: 'leaf',
        updatedAt: 1_610_000_000_000,
      })),
    ]
  }

  it('分类行旧、成员站新 → lastmod = 成员 max（停用/副指针不顶）', () => {
    const sites = leafSites()
    const entries = categoryEntries(
      base,
      [{ id: 'leaf', slug: 'leaf', updatedAt: OLD_ROW }],
      countCategorySites(sites),
      MIN_SITES_FOR_CATEGORY_INDEX,
      categoryMemberMaxTimestamps(sites),
    )
    expect(entries).toHaveLength(1)
    expect(new Date(entries[0]!.lastModified!).getTime()).toBe(MEMBER_NEW)
  })

  it('分类行比成员新 → lastmod = 分类行（双向取 max，不被成员拖旧）', () => {
    const sites = leafSites()
    const entries = categoryEntries(
      base,
      [{ id: 'leaf', slug: 'leaf', updatedAt: 1_750_000_000_000 }],
      countCategorySites(sites),
      MIN_SITES_FOR_CATEGORY_INDEX,
      categoryMemberMaxTimestamps(sites),
    )
    expect(new Date(entries[0]!.lastModified!).getTime()).toBe(1_750_000_000_000)
  })

  it('根分类含后代成员：root>mid>leaf，根与中间层 lastmod 都是叶子成员 max', () => {
    const categories = [
      { id: 'root', parentId: null, updatedAt: OLD_ROW },
      { id: 'mid', parentId: 'root', updatedAt: OLD_ROW },
      { id: 'leaf', parentId: 'mid', updatedAt: OLD_ROW },
    ]
    const sites = leafSites()
    const memberMax = descendantMaxTimestamps(categories, categoryMemberMaxTimestamps(sites))
    expect(memberMax!.get('root')).toBe(MEMBER_NEW)
    expect(memberMax!.get('mid')).toBe(MEMBER_NEW)
    const entries = categoryEntries(
      base,
      categories,
      descendantSiteCounts(categories, countCategorySites(sites)),
      MIN_SITES_FOR_CATEGORY_INDEX,
      memberMax,
    )
    const byUrl = new Map(entries.map((e) => [e.url, e]))
    expect(new Date(byUrl.get(`${base}/category/root`)!.lastModified!).getTime()).toBe(MEMBER_NEW)
    expect(new Date(byUrl.get(`${base}/category/mid`)!.lastModified!).getTime()).toBe(MEMBER_NEW)
    expect(new Date(byUrl.get(`${base}/category/leaf`)!.lastModified!).getTime()).toBe(MEMBER_NEW)
  })

  it('成员全无真实日期且分类行也无 → 省略 lastmod 不造假；条目本身仍在', () => {
    const sites = Array.from({ length: MIN_SITES_FOR_CATEGORY_INDEX }, (_, i) => ({
      id: `s${i}`,
      categoryId: 'leaf',
      updatedAt: 0,
      createdAt: null,
    }))
    const entries = categoryEntries(
      base,
      [{ id: 'leaf', slug: 'leaf', updatedAt: 0 }],
      countCategorySites(sites),
      MIN_SITES_FOR_CATEGORY_INDEX,
      categoryMemberMaxTimestamps(sites),
    )
    expect(entries).toHaveLength(1)
    expect(entries[0]!.lastModified).toBeUndefined()
  })

  it('categoryMemberMaxTimestamps：秒级归一毫秒、未来/非法不计、无真实日期的分类不入表', () => {
    const max = categoryMemberMaxTimestamps([
      { id: 'a', categoryId: 'leaf', updatedAt: 1_700_000_000 },
      { id: 'b', categoryId: 'leaf', updatedAt: Date.now() + 7 * 24 * 3600_000 },
      { id: 'c', categoryId: 'empty', updatedAt: 0, createdAt: 0 },
      { id: 'd', categoryId: '  ', updatedAt: 1_700_000_000_000 },
    ])
    expect(max.get('leaf')).toBe(1_700_000_000_000)
    expect(max.has('empty')).toBe(false)
    expect(max.size).toBe(1)
  })

  it('descendantMaxTimestamps：null 直通（取数失败保持降级）、环不死循环', () => {
    expect(descendantMaxTimestamps([{ id: 'x' }], null)).toBeNull()
    const cyclic = [
      { id: 'x', parentId: 'y' },
      { id: 'y', parentId: 'x' },
    ]
    const max = descendantMaxTimestamps(cyclic, new Map([['x', MEMBER_NEW]]))
    expect(max!.get('x')).toBe(MEMBER_NEW)
  })

  it('sitemap-server.ts 把成员 max 聚合传进 categoryEntries（防调用处被删/退回行日期）', () => {
    const source = overlayFile('src/lib/seo/sitemap-server.ts')
    expect(source).toMatch(
      /descendantMaxTimestamps\(\s*categories\s*,\s*categoryMemberMaxTimestamps\(\s*sites\s*\)\s*\)/,
    )
  })
})

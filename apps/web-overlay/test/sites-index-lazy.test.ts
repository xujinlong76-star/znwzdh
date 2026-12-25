/**
 * /sites 瘦身（2026-12-26 方案 2 懒索引）：全量目录不再随每页 HTML 下发。
 *
 * 背景：公网 /sites HTML 2,345,187 B，RSC flight 2,085,853 B（88.9%），
 * 约 6,821 条站点记录作为 searchableSites prop 序列化进每一页（每页只
 * 渲染 60 卡）。改造：HTML 只下发当前页 60 条 initialSites；全量七字段
 * 投影移到独立接口 GET /api/sites-index，筛选框首次输入时才 fetch 一次，
 * 之后本地 filterSitesByQuery / 拼音键逻辑原样复用（行为等价）。
 *
 * 本文件守卫：
 *  - 父级不再把全量 all 当 prop 下发（反向断言，防回潮）；
 *  - 网格 props 不含 searchableSites，索引走 /api/sites-index 懒加载，
 *    且有加载中 / 失败重试两态（加载中绝不闪「未匹配到」假空态）；
 *  - 索引接口带 public 缓存 + ETag，payload 含 totalSites/truncated/failed；
 *  - 投影函数七字段齐全（含 slug，详情链接走规范 slug 形态），
 *    payload 校验拒绝畸形数据（不把坏数据当全量）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = join(HERE, '..')
const OVERLAY_ROOT = join(HERE, '..', '..', 'apps', 'web-overlay')
const readSrc = (rel: string): string | null => {
  for (const root of [WEB_ROOT, OVERLAY_ROOT]) {
    try {
      return readFileSync(join(root, rel), 'utf8')
    } catch {
      // 镜像与 overlay 双份并存时优先读镜像
    }
  }
  return null
}

describe('/sites 懒索引守卫（全量不进 HTML）', () => {
  const dirSrc = readSrc('src/app/sites/sites-directory.tsx')
  const gridSrc = readSrc('src/components/sites-directory-filterable-grid.tsx')
  const routeSrc = readSrc('src/app/api/sites-index/route.ts')

  it('父级只下发当前页 60 条，不再把全量 all 当 searchableSites prop', () => {
    expect(dirSrc).not.toBeNull()
    expect(dirSrc).toContain('initialSites={projectSearchableSites(items)}')
    expect(dirSrc).not.toContain('searchableSites={projectSearchableSites(all)}')
    expect(dirSrc).not.toContain('searchableSites=')
  })

  it('网格 props 不含 searchableSites，全量改走 /api/sites-index 懒加载', () => {
    expect(gridSrc).not.toBeNull()
    expect(gridSrc).not.toContain('searchableSites: SearchableSite[]')
    expect(gridSrc).toContain("fetch('/api/sites-index'")
    // 本地过滤语义不变：仍把（懒加载到的）全量交给 filterSitesByQuery。
    expect(gridSrc).toContain('filterSitesByQuery(searchableSites, filterQuery, activePinyinKeys)')
    expect(gridSrc).not.toContain('filterSitesByQuery(initialSites')
  })

  it('索引加载中 / 失败有诚实状态，不闪假空态', () => {
    expect(gridSrc).toContain('正在加载全站索引')
    expect(gridSrc).toContain('全站索引加载失败')
    expect(gridSrc).toContain('重试')
    // 空态只在索引已到达（ready）时才可断言「未匹配到」。
    expect(gridSrc).toContain("indexState.status === 'ready'")
  })

  it('索引接口存在：public 缓存 + ETag + payload 元信息', () => {
    expect(routeSrc).not.toBeNull()
    expect(routeSrc).toContain('public, s-maxage=300')
    expect(routeSrc).toContain('ETag')
    expect(routeSrc).toContain('totalSites')
    expect(routeSrc).toContain('truncated')
    expect(routeSrc).toContain('failed')
    // 服务端直连中枢取数，不新增 hub 路由（无需重生成 hub-route-policy）。
    expect(routeSrc).toContain('fetchPagedCatalog')
  })
})

describe('sites-searchable 投影与 payload 校验', () => {
  it('投影七字段齐全（含 slug），不带整份 HubSite 的富字段', async () => {
    const mod = await import('../src/lib/sites-searchable')
    const projected = mod.projectSearchableSites([
      {
        id: 'id-1',
        slug: 'kaoyanbang',
        title: '考研帮',
        url: 'https://example.com',
        description: '考研资讯',
        tags: ['考研'],
        iconKey: 'icon-1',
        // 富字段不得进投影（整份下发正是 2.35MB HTML 的病灶）。
        facets: { pricing: ['free'] },
        health: { ok: true },
      } as never,
    ])
    expect(projected).toEqual([
      {
        id: 'id-1',
        slug: 'kaoyanbang',
        title: '考研帮',
        url: 'https://example.com',
        description: '考研资讯',
        tags: ['考研'],
        iconKey: 'icon-1',
      },
    ])
  })

  it('payload 校验：合法通过，畸形拒绝（不把坏数据当全量）', async () => {
    const mod = await import('../src/lib/sites-searchable')
    const good = {
      sites: [{ id: 'a', title: 'A', url: 'https://a.example.com' }],
      totalSites: 1,
      truncated: false,
      failed: false,
    }
    expect(mod.parseSitesIndexPayload(good)?.sites).toHaveLength(1)
    expect(mod.parseSitesIndexPayload(null)).toBeNull()
    expect(mod.parseSitesIndexPayload({ sites: 'nope' })).toBeNull()
    expect(mod.parseSitesIndexPayload({ sites: [{ title: '缺 id' }], totalSites: 1 })).toBeNull()
    // failed=true 的 payload 仍可解析（由调用方如实呈现失败，不冒充全量）。
    expect(
      mod.parseSitesIndexPayload({ sites: [], totalSites: 0, truncated: false, failed: true })
        ?.failed,
    ).toBe(true)
  })
})

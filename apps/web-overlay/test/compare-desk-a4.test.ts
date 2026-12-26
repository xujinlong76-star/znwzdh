/**
 * A4 决策对比台守卫测试（TDD 先红后绿）。
 *
 * 覆盖核心不变量：
 *   1. 2–4 站上限（0/1/5 拒绝、去重后判定、跳转链接强制校验、预填 allowPartial）；
 *   2. 分享 URL 往返（query 编码 id/slug 无损往返、siteIds 兼容别名、slug 优先）；
 *   3. 无证据不打分（缺字段显「暂无证据」、未巡检 ok:false 不误判失效、
 *      unknown 计费不误判免费、零 winner / aggregateRating / 评分算法）；
 *   4. 失效站自动给平替并说明（broken / 连续失败 dead 自动触发、关系平替优先、
 *      无关系退回同分类/共享标签、剔除自身与失效站、区分 7 天内可达 vs 未证实、
 *      零平替诚实说明并给 Wayback 快照）；
 *   5. 证据带更新时间 & 子站种子与 core ECOSYSTEM_MAP 逐项一致；
 *   6. 接线纪律：/compare/desk 为 SSR 可读 Server Component、控件懒加载、
 *      无客户端全量导入 navigation.json、详情页最小接入点、无硬编码色板、图片直角、
 *      无裸 /site/${ 拼接、剪贴板走 copyText。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { ECOSYSTEM_MAP } from '../../../packages/core/src/ecosystem'
import type { HubSite } from '../src/lib/navhub-api/types'
import {
  COMPARE_DESK_CURATED_SUBLINK_COUNTS,
  COMPARE_DESK_MAX_SITES,
  COMPARE_DESK_MIN_SITES,
  COMPARE_DESK_NO_EVIDENCE,
  COMPARE_DESK_QUERY_PARAM,
  buildCompareDeskHref,
  buildCompareDeskMatrix,
  buildCompareDeskSite,
  canonicalCompareSiteRef,
  formatEvidenceDate,
  parseCompareDeskRefs,
  resolveCompareDeskQuery,
  validateCompareDeskRefs,
  type CompareDeskRawSite,
} from '../src/lib/compare-desk'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => {
    const norm = p.replace(/\\/g, '/')
    return norm.includes('/web-overlay/') && existsSync(p)
  })
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

const NOW_MS = Date.parse('2026-12-26T00:00:00.000Z')
const RECENT_CHECK_MS = NOW_MS - 2 * 86_400_000
const STALE_CHECK_MS = NOW_MS - 14 * 86_400_000
const UPDATED_MS = NOW_MS - 5 * 86_400_000

function bareSite(overrides: Partial<CompareDeskRawSite> = {}): CompareDeskRawSite {
  return {
    site: {
      id: 'site-bare',
      title: '空证据站点',
      url: 'https://unknown-example.invalid',
      tags: [],
      categoryId: 'cat-misc',
      status: 'active',
    },
    decision: null,
    relations: [],
    similarSites: [],
    categorySites: [],
    dataSource: 'hub',
    ...overrides,
  }
}

describe('A4 2–4 站上限校验', () => {
  it('常量锁定为 2–4 站，query 参数为 sites', () => {
    expect(COMPARE_DESK_MIN_SITES).toBe(2)
    expect(COMPARE_DESK_MAX_SITES).toBe(4)
    expect(COMPARE_DESK_QUERY_PARAM).toBe('sites')
  })

  it('0/1 站与 5 站拒绝，2/3/4 站通过，重复去重后再判上限', () => {
    expect(validateCompareDeskRefs([]).ok).toBe(false)
    expect(validateCompareDeskRefs(['alpha']).ok).toBe(false)
    expect(validateCompareDeskRefs(['alpha', 'beta'])).toEqual({ ok: true, refs: ['alpha', 'beta'] })
    expect(validateCompareDeskRefs(['alpha', 'beta', 'gamma']).ok).toBe(true)
    expect(validateCompareDeskRefs(['alpha', 'beta', 'gamma', 'delta']).ok).toBe(true)
    expect(validateCompareDeskRefs(['alpha', 'beta', 'gamma', 'delta', 'alpha'])).toEqual({
      ok: true,
      refs: ['alpha', 'beta', 'gamma', 'delta'],
    })
    const tooMany = validateCompareDeskRefs(['a', 'b', 'c', 'd', 'e'])
    expect(tooMany.ok).toBe(false)
    if (!tooMany.ok) {
      expect(tooMany.reason).toBe('too_many')
      expect(tooMany.message).toContain('4')
    }
  })

  it('buildCompareDeskHref 默认强制 2–4，allowPartial 仅放行 1 站预填', () => {
    expect(() => buildCompareDeskHref([])).toThrow()
    expect(() => buildCompareDeskHref(['only-one'])).toThrow()
    expect(() => buildCompareDeskHref(['a', 'b', 'c', 'd', 'e'])).toThrow()
    expect(buildCompareDeskHref(['only-one'], { allowPartial: true })).toBe('/compare/desk?sites=only-one')
    expect(() => buildCompareDeskHref(['a', 'b', 'c', 'd', 'e'], { allowPartial: true })).toThrow()
  })
})

describe('A4 分享 URL 往返（query 编码 id/slug，SSR 可读）', () => {
  it('id/slug 与特殊字符经 buildCompareDeskHref → parseCompareDeskRefs 无损往返', () => {
    const refs = ['cursor', 'github-copilot', 'nav-13c7322f7903', 'tool/alpha v2']
    const href = buildCompareDeskHref(refs)
    expect(href).toBe('/compare/desk?sites=cursor,github-copilot,nav-13c7322f7903,tool%2Falpha%20v2')
    const url = new URL(`https://www.58q8.com${href}`)
    const parsed = parseCompareDeskRefs(url.searchParams.get('sites'))
    expect(parsed).toEqual(refs)
    expect(validateCompareDeskRefs(parsed)).toEqual({ ok: true, refs })
  })

  it('resolveCompareDeskQuery 优先读 sites，缺失时兼容 siteIds 别名', () => {
    expect(resolveCompareDeskQuery({ sites: 'cursor,claude', siteIds: 'old-a,old-b' })).toEqual([
      'cursor',
      'claude',
    ])
    expect(resolveCompareDeskQuery({ siteIds: 'old-a, old-b, old-a' })).toEqual(['old-a', 'old-b'])
    expect(resolveCompareDeskQuery({})).toEqual([])
  })

  it('canonicalCompareSiteRef 优先 slug，缺失或空白退回 id', () => {
    expect(canonicalCompareSiteRef({ id: 'uuid-1', slug: ' cursor ' })).toBe('cursor')
    expect(canonicalCompareSiteRef({ id: 'uuid-1', slug: '' })).toBe('uuid-1')
    expect(canonicalCompareSiteRef({ id: 'uuid-1', slug: null })).toBe('uuid-1')
  })

  it('空串、重复、空白与超长控制字符 token 安全丢弃', () => {
    expect(
      parseCompareDeskRefs(` , alpha , , alpha , bad\u0000token , ${'x'.repeat(201)} , beta , `),
    ).toEqual(['alpha', 'beta'])
  })
})

describe('A4 无证据不打分（零假数据、零推测）', () => {
  it('全缺失站点 6 个维度全部显示「暂无证据」、status=missing、updatedAt=null', () => {
    const item = buildCompareDeskSite(bareSite(), NOW_MS)
    const keys = ['freeQuota', 'registration', 'chineseSupport', 'availability', 'subLinksCount', 'alternatives'] as const
    for (const key of keys) {
      expect(item.cells[key].value).toBe(COMPARE_DESK_NO_EVIDENCE)
      expect(item.cells[key].status).toBe('missing')
      expect(item.cells[key].updatedAt).toBeNull()
    }
    expect(item.brokenNotice.isBroken).toBe(false)
    expect(Object.hasOwn(item, 'score')).toBe(false)
    expect(Object.hasOwn(item, 'winner')).toBe(false)
  })

  it('未巡检 ok:false 与 pricing:unknown 绝不误报失效或免费', () => {
    const item = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'site-unchecked',
          title: '未核验站',
          url: 'https://unchecked.example',
          tags: [],
          categoryId: 'cat-1',
          status: 'active',
          facets: { pricing: ['unknown'] },
          health: { ok: false, lastCheckedAt: null, httpStatus: null },
          updatedAt: UPDATED_MS,
        },
      }),
      NOW_MS,
    )
    expect(item.cells.freeQuota.value).toBe(COMPARE_DESK_NO_EVIDENCE)
    expect(item.cells.freeQuota.status).toBe('missing')
    expect(item.cells.availability.value).toBe(COMPARE_DESK_NO_EVIDENCE)
    expect(item.cells.availability.status).toBe('missing')
    expect(item.cells.registration.value).toBe(COMPARE_DESK_NO_EVIDENCE)
    expect(item.cells.chineseSupport.value).toBe(COMPARE_DESK_NO_EVIDENCE)
    expect(item.brokenNotice.isBroken).toBe(false)
  })

  it('有真实字段时准确呈现值、来源与更新时间，且无 score / winner', () => {
    const item = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'cursor',
          slug: 'cursor',
          title: 'Cursor',
          url: 'https://cursor.com',
          tags: ['AI', 'IDE'],
          categoryId: 'cat-dev',
          status: 'active',
          facets: { pricing: ['freemium'], feature: ['no_login'], language: ['zh'] },
          health: { ok: true, httpStatus: 200, latencyMs: 320, lastCheckedAt: RECENT_CHECK_MS },
          actions: [
            { id: 'docs', label: '文档', urlTemplate: 'https://docs.cursor.com' },
            { id: 'search', label: '搜索', urlTemplate: 'https://cursor.com/search?q={q}' },
            { id: 'forum', label: '社区', urlTemplate: 'https://forum.cursor.com' },
          ],
          updatedAt: UPDATED_MS,
        },
        decision: {
          pricing: { value: 'freemium', label: '免费增值', verifiedAt: UPDATED_MS },
          categoryRank: null,
          favoritesCount: 10,
          health: {
            ok: true,
            httpStatus: 200,
            latencyMs: 320,
            lastCheckedAt: RECENT_CHECK_MS,
            checks: 5,
            okRate: 1,
            trend: 'stable',
          },
          screenshotKey: null,
          visitCount: 20,
          toolFacts: {
            level: 'basic',
            fields: [
              {
                field: 'freeQuota',
                status: 'verified',
                value: 'Hobby 免费档含基础补全',
                verifiedAt: '2026-12-20',
                sourceUrl: 'https://cursor.com/pricing',
                note: null,
                stale: false,
              },
              {
                field: 'chineseSupport',
                status: 'verified',
                value: '界面支持简体中文',
                verifiedAt: '2026-12-20',
                sourceUrl: 'https://docs.cursor.com',
                note: null,
                stale: false,
              },
            ],
          },
        },
      }),
      NOW_MS,
    )
    expect(item.cells.freeQuota.value).toBe('Hobby 免费档含基础补全')
    expect(item.cells.freeQuota.updatedAt).toBe('2026-12-20')
    expect(item.cells.registration.value).toBe('免注册')
    expect(item.cells.registration.updatedAt).toBe('2026-12-21')
    expect(item.cells.chineseSupport.value).toBe('界面支持简体中文')
    expect(item.cells.availability.value).toContain('可访问')
    expect(item.cells.availability.updatedAt).toBe('2026-12-24')
    // 搜索微动作 {q} 不计入直达子站数
    expect(item.cells.subLinksCount.value).toBe('2 个直达子站')
    expect(item.cells.subLinksCount.source).toBe('站点子站入口')
    const matrix = buildCompareDeskMatrix([item, buildCompareDeskSite(bareSite(), NOW_MS)])
    expect(matrix.diffByDimension.freeQuota).toBe(true)
    expect(matrix.diffByDimension.availability).toBe(true)
    expect(Object.hasOwn(matrix, 'winner')).toBe(false)
    expect(Object.hasOwn(matrix, 'ranking')).toBe(false)
  })

  it('formatEvidenceDate 拒绝 0/负数/NaN/未来日期/非法日历日期', () => {
    expect(formatEvidenceDate(null, NOW_MS)).toBeNull()
    expect(formatEvidenceDate(0, NOW_MS)).toBeNull()
    expect(formatEvidenceDate(-1000, NOW_MS)).toBeNull()
    expect(formatEvidenceDate(Number.NaN, NOW_MS)).toBeNull()
    expect(formatEvidenceDate('2026-02-31', NOW_MS)).toBeNull()
    expect(formatEvidenceDate('2027-01-05', NOW_MS)).toBeNull()
    expect(formatEvidenceDate(NOW_MS + 86_400_000, NOW_MS)).toBeNull()
    expect(formatEvidenceDate('2026-12-20', NOW_MS)).toBe('2026-12-20')
  })
})

describe('A4 失效站自动给平替并说明', () => {
  it('status=broken 优先采用 flat-shape alternative 关系（真实 API 无 rel.site），经 relationTargets 排除自身与失效候选，区分可达与未证实', () => {
    const item = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'dead-1',
          slug: 'dead-1',
          title: '已失效工具',
          url: 'https://dead.example',
          tags: ['设计'],
          categoryId: 'cat-design',
          status: 'broken',
          health: { ok: false, httpStatus: 404, lastCheckedAt: RECENT_CHECK_MS },
          updatedAt: UPDATED_MS,
        },
        // 真实 GET /api/sites/:id/relations 返回扁平形状，不含 rel.site
        relations: [
          {
            id: 'r-self',
            sourceSiteId: 'dead-1',
            targetSiteId: 'dead-1',
            targetSlug: 'dead-1',
            targetTitle: '自身',
            targetUrl: 'https://dead.example',
            relationType: 'alternative',
            isFreeOrOpenSource: false,
            note: null,
            confidence: 1,
            targetToolFacts: null,
          },
          {
            id: 'r-broken-alt',
            sourceSiteId: 'dead-1',
            targetSiteId: 'alt-broken',
            targetSlug: 'alt-broken',
            targetTitle: '失效候选',
            targetUrl: 'https://alt-broken.example',
            relationType: 'alternative',
            isFreeOrOpenSource: false,
            note: null,
            confidence: 1,
            targetToolFacts: null,
          },
          {
            id: 'r-ok',
            sourceSiteId: 'dead-1',
            targetSiteId: 'alt-ok',
            targetSlug: 'alt-ok',
            targetTitle: '可达平替',
            targetUrl: 'https://alt-ok.example',
            relationType: 'alternative',
            isFreeOrOpenSource: true,
            note: '官方推荐开源替代',
            confidence: 1,
            targetToolFacts: null,
          },
          {
            id: 'r-stale',
            sourceSiteId: 'dead-1',
            targetSiteId: 'alt-stale',
            targetSlug: 'alt-stale',
            targetTitle: '未证实平替',
            targetUrl: 'https://alt-stale.example',
            relationType: 'alternative',
            isFreeOrOpenSource: false,
            note: null,
            confidence: 1,
            targetToolFacts: null,
          },
        ],
        relationTargets: {
          'alt-broken': {
            id: 'alt-broken',
            title: '失效候选',
            url: 'https://alt-broken.example',
            tags: [],
            categoryId: 'cat-design',
            status: 'broken',
          },
          'alt-ok': {
            id: 'alt-ok',
            slug: 'alt-ok',
            title: '可达平替',
            url: 'https://alt-ok.example',
            tags: ['设计'],
            categoryId: 'cat-design',
            status: 'active',
            health: { ok: true, httpStatus: 200, lastCheckedAt: RECENT_CHECK_MS },
          },
          'alt-stale': {
            id: 'alt-stale',
            slug: 'alt-stale',
            title: '未证实平替',
            url: 'https://alt-stale.example',
            tags: ['设计'],
            categoryId: 'cat-design',
            status: 'active',
            health: { ok: true, httpStatus: 200, lastCheckedAt: STALE_CHECK_MS },
          },
        },
      }),
      NOW_MS,
    )
    expect(item.brokenNotice.isBroken).toBe(true)
    expect(item.brokenNotice.reason).toContain('HTTP 404')
    expect(item.brokenNotice.explanation).toContain('已自动')
    expect(item.brokenNotice.explanation).not.toContain('种子快照候选')
    expect(item.brokenNotice.alternatives.map((a) => a.id)).toEqual(['alt-ok', 'alt-stale'])
    expect(item.brokenNotice.alternatives[0]?.statusVerified).toBe(true)
    expect(item.brokenNotice.alternatives[0]?.reachabilityVerified).toBe(true)
    expect(item.brokenNotice.alternatives[1]?.statusVerified).toBe(true)
    expect(item.brokenNotice.alternatives[1]?.reachabilityVerified).toBe(false)
    expect(item.brokenNotice.alternatives[0]?.matchSource).toBe('平替关系')
    expect(item.brokenNotice.waybackUrl).toContain('web.archive.org/web/')
  })

  it('flat-shape 关系不信任嵌套 rel.site 且缺失目标站时诚实标记 hub-unresolved（不误称种子快照）', () => {
    const item = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'dead-flat-only',
          title: '失效站扁平关系',
          url: 'https://dead-flat.example',
          tags: [],
          categoryId: 'cat-empty',
          status: 'broken',
        },
        relations: [
          {
            id: 'r-missing-target',
            sourceSiteId: 'dead-flat-only',
            targetSiteId: 'alt-unresolved',
            targetSlug: 'alt-unresolved',
            targetTitle: '未查到状态平替',
            targetUrl: 'https://alt-unresolved.example',
            relationType: 'alternative',
            isFreeOrOpenSource: false,
            note: null,
            confidence: 1,
            targetToolFacts: null,
            // 即使误传嵌套 rel.site 也不得采信为已核验 active
            site: {
              id: 'alt-unresolved',
              title: '伪造嵌套站',
              url: 'https://alt-unresolved.example',
              tags: [],
              categoryId: 'cat-empty',
              status: 'active',
              health: { ok: true, httpStatus: 200, lastCheckedAt: RECENT_CHECK_MS },
            },
          },
        ],
      }),
      NOW_MS,
    )
    expect(item.brokenNotice.alternatives).toHaveLength(1)
    expect(item.brokenNotice.alternatives[0]?.statusVerified).toBe(false)
    expect(item.brokenNotice.alternatives[0]?.reachabilityVerified).toBe(false)
    expect((item.brokenNotice.alternatives[0] as { statusSource?: string })?.statusSource).toBe('hub-unresolved')
    expect(item.brokenNotice.explanation).not.toContain('种子快照候选')
    expect(item.brokenNotice.explanation).toContain('目标状态待核验')

    const libSrc = stripComments(overlaySource('src/lib/compare-desk.ts'))
    expect(libSrc).not.toMatch(/\brel\.site\b/)
  })

  it('巡检连续失败 dead 档无关系平替时，自动退回同分类/标签候选并说明来源', () => {
    const item = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'dead-2',
          title: '连续超时站',
          url: 'https://dead2.example',
          tags: ['写作'],
          categoryId: 'cat-write',
          status: 'active',
          health: {
            ok: false,
            httpStatus: 410,
            lastCheckedAt: RECENT_CHECK_MS,
            consecutiveFailures: 2,
          } as HubSite['health'],
        },
        categorySites: [
          {
            id: 'cat-alt',
            slug: 'cat-alt',
            title: '同分类替代',
            url: 'https://cat-alt.example',
            tags: ['写作'],
            categoryId: 'cat-write',
            status: 'active',
            health: { ok: true, httpStatus: 200, lastCheckedAt: RECENT_CHECK_MS },
          },
        ],
        similarSites: [
          {
            id: 'tag-alt',
            slug: 'tag-alt',
            title: '标签相似替代',
            url: 'https://tag-alt.example',
            tags: ['写作'],
            categoryId: 'cat-other',
            status: 'active',
          },
        ],
      }),
      NOW_MS,
    )
    expect(item.brokenNotice.isBroken).toBe(true)
    expect(item.brokenNotice.alternatives.map((a) => a.id)).toEqual(['cat-alt', 'tag-alt'])
    expect(item.brokenNotice.alternatives[0]?.matchSource).toBe('同分类推荐')
    expect(item.brokenNotice.alternatives[1]?.matchSource).toBe('共享标签推荐')
    expect(item.brokenNotice.explanation).toContain('同分类')
  })

  it('失效站无任何候选时诚实说明暂无平替并保留快照恢复链接', () => {
    const item = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'dead-lonely',
          title: '孤立失效站',
          url: 'https://lonely-dead.example',
          tags: [],
          categoryId: 'cat-empty',
          status: 'broken',
        },
      }),
      NOW_MS,
    )
    expect(item.brokenNotice.isBroken).toBe(true)
    expect(item.brokenNotice.alternatives).toEqual([])
    expect(item.brokenNotice.explanation).toContain('暂无')
    expect(item.brokenNotice.waybackUrl).toContain('web.archive.org/web/')
  })
})

describe('A4 真实子站种子与 core ECOSYSTEM_MAP 同源防漂移', () => {
  it('子路径仓库（如 github.com/langchain-ai/langgraph）不误继承根站子站种子', () => {
    const repo = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'nav-langgraph',
          title: 'LangGraph',
          url: 'https://github.com/langchain-ai/langgraph',
          tags: ['开源'],
          categoryId: 'cat-agent',
          status: 'active',
        },
      }),
      NOW_MS,
    )
    expect(repo.cells.subLinksCount.value).toBe(COMPARE_DESK_NO_EVIDENCE)
    expect(repo.cells.subLinksCount.status).toBe('missing')

    const ghRoot = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'github-root',
          title: 'GitHub',
          url: 'https://github.com/',
          tags: ['开源'],
          categoryId: 'cat-dev',
          status: 'active',
        },
      }),
      NOW_MS,
    )
    expect(ghRoot.cells.subLinksCount.value).toBe('1 个子站种子')
  })

  it('COMPARE_DESK_CURATED_SUBLINK_COUNTS 与 ECOSYSTEM_MAP 直达子站计数逐项一致', () => {
    const expected: Record<string, number> = {}
    for (const [host, entry] of Object.entries(ECOSYSTEM_MAP)) {
      const count = (entry.actions ?? []).filter((a) => {
        if (!a.urlTemplate || a.urlTemplate.includes('{q}')) return false
        try {
          const u = new URL(a.urlTemplate)
          return u.protocol === 'http:' || u.protocol === 'https:'
        } catch {
          return false
        }
      }).length
      if (count > 0) expected[host] = count
    }
    expect(COMPARE_DESK_CURATED_SUBLINK_COUNTS).toEqual(expected)
  })
})

describe('A4 路由 SSR、懒加载、详情最小接入与红线守卫', () => {
  it('/compare/desk/page.tsx 为 SSR 可读 Server Component 且含 loading/error 边界', () => {
    const page = overlaySource('src/app/compare/desk/page.tsx')
    const code = stripComments(page)
    expect(code).not.toContain("'use client'")
    expect(code).not.toContain('"use client"')
    expect(code).toContain('connection()')
    expect(code).toContain('generateMetadata')
    expect(code).toContain('index: false')
    expect(code).toContain('follow: true')
    expect(code).toContain("canonical: '/compare/desk'")
    expect(code).toContain('id="main-content"')
    expect(existsSync(resolve(REPO_ROOT, 'apps/web-overlay/src/app/compare/desk/loading.tsx'))).toBe(true)
    expect(existsSync(resolve(REPO_ROOT, 'apps/web-overlay/src/app/compare/desk/error.tsx'))).toBe(true)
  })

  it('交互控件经 next/dynamic + ssr:false 懒加载，客户端零导入 navigation.json', () => {
    const lazy = stripComments(overlaySource('src/components/compare-desk-controls-lazy.tsx'))
    expect(lazy).toContain('next/dynamic')
    expect(lazy).toContain('ssr: false')
    const controls = stripComments(overlaySource('src/components/compare-desk-controls.tsx'))
    expect(controls).not.toContain('navigation.json')
    expect(controls).toContain('copyText')
    const detailBtn = stripComments(overlaySource('src/components/compare-desk-detail-button.tsx'))
    expect(detailBtn).not.toContain('navigation.json')
    expect(detailBtn).toContain('加入对比')
  })

  it('视图遵循红线：零 winner/aggregateRating、零裸 /site/${、零硬编码色板、图片直角', async () => {
    const lib = stripComments(overlaySource('src/lib/compare-desk.ts'))
    const view = stripComments(overlaySource('src/components/compare-desk-view.tsx'))
    const controls = stripComments(overlaySource('src/components/compare-desk-controls.tsx'))
    const combined = lib + '\n' + view + '\n' + controls
    expect(combined).not.toContain('aggregateRating')
    expect(combined).not.toContain('ratingValue')
    expect(combined).not.toContain('/site/${')
    expect(lib).toContain('siteDetailPath')
    expect(view).toContain('detailPath')
    expect(view).toContain('rounded-none')
    expect(view).not.toContain('bg-emerald-')
    expect(view).not.toContain('bg-amber-')
    expect(view).not.toContain('bg-rose-')
    expect(view).not.toContain('text-emerald-')
    expect(view).not.toContain('text-amber-')
    expect(view).not.toContain('text-rose-')

    // 真渲染（SSR renderToString）：失效平替横幅 + 种子降级 + 缺失/去重提示 +
    // 桌面表与移动卡片同源输出，断言用户实际看到的文案而非仅源码字符串。
    const React = await import('react')
    const { renderToString } = await import('react-dom/server')
    const { CompareDeskView } = await import('../src/components/compare-desk-view')
    const broken = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'dead-render',
          title: '渲染失效站',
          url: 'https://dead-render.example',
          tags: ['写作'],
          categoryId: 'cat-write',
          status: 'broken',
          health: { ok: false, httpStatus: 404, lastCheckedAt: RECENT_CHECK_MS },
        },
        categorySites: [
          {
            id: 'alt-render',
            slug: 'alt-render',
            title: '渲染平替站',
            url: 'https://alt-render.example',
            tags: ['写作'],
            categoryId: 'cat-write',
            status: 'active',
            health: { ok: true, httpStatus: 200, lastCheckedAt: RECENT_CHECK_MS },
          },
        ],
      }),
      NOW_MS,
    )
    const seedSite = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'seed-render',
          title: '种子渲染站',
          url: 'https://seed-render.example',
          tags: [],
          categoryId: 'cat-misc',
        },
        dataSource: 'navigation-seed',
        statusKnown: false,
        hubFallbackReason: 'hub-unreachable',
      }),
      NOW_MS,
    )
    const html = renderToString(
      React.createElement(CompareDeskView, {
        matrix: buildCompareDeskMatrix([broken, seedSite]),
        missingRefs: ['no-such-ref'],
        dedupedRefs: [{ ref: 'seed-render-id', canonicalRef: 'seed-render', title: '种子渲染站' }],
        hubDegraded: true,
      }),
    )
    expect(html).toContain('对比维度')
    expect(html).toContain('暂无证据')
    expect(html).toContain('渲染平替站')
    expect(html).toContain('降级提示')
    expect(html).toContain('未在站内找到以下站点引用')
    expect(html).toContain('已合并指向同一站点的重复引用')
    expect(html).toContain('前往收藏横向对比')
    expect(html).not.toContain('aggregateRating')

    const truncatedHtml = renderToString(
      React.createElement(CompareDeskView, {
        matrix: buildCompareDeskMatrix([broken, seedSite]),
        missingRefs: [],
        truncatedRefs: ['fifth-site'],
      }),
    )
    expect(truncatedHtml).toContain('已拒绝渲染对比表')
    expect(truncatedHtml).toContain('fifth-site')
    expect(truncatedHtml).not.toContain('对比维度')
  })

  it('详情页主操作栏最小接入 <CompareDeskDetailButton', async () => {
    const detail = stripComments(overlaySource('src/components/site-detail-view.tsx'))
    expect(detail).toContain("from '@/components/compare-desk-detail-button'")
    expect(detail).toContain('<CompareDeskDetailButton')

    // 真渲染详情按钮与对比控件（mock router/托盘选择态）：断言用户可见文案与
    // 分享链接，而非仅源码接线字符串。
    vi.resetModules()
    vi.doMock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }))
    vi.doMock('@/components/compare-tray', () => ({
      useCompareSelection: () => ({
        selection: [{ id: 'seed-render', title: '种子渲染站', url: 'https://seed-render.example' }],
        toggle: () => ({ blocked: false }),
        blockedMessage: null,
      }),
    }))
    try {
      const React = await import('react')
      const { renderToString } = await import('react-dom/server')
      const { CompareDeskDetailButton } = await import('../src/components/compare-desk-detail-button')
      const btnHtml = renderToString(
        React.createElement(CompareDeskDetailButton, {
          siteId: 'seed-render',
          slug: 'seed-render',
          title: '种子渲染站',
          url: 'https://seed-render.example',
        }),
      )
      expect(btnHtml).toContain('已加入对比')
      expect(btnHtml).toContain('去对比台')
      expect(btnHtml).toContain('/compare/desk?sites=seed-render')

      const { CompareDeskControls } = await import('../src/components/compare-desk-controls')
      const controlsHtml = renderToString(
        React.createElement(CompareDeskControls, {
          activeRefs: ['seed-render', 'alt-render'],
          activeIds: ['seed-render', 'alt-render'],
          activeSlugs: ['seed-render', 'alt-render'],
          activeTitles: { 'seed-render': '种子渲染站', 'alt-render': '渲染平替站' },
          suggestions: [
            {
              ref: 'peer-render',
              id: 'peer-render',
              slug: 'peer-render',
              title: '推荐渲染站',
              url: 'https://peer-render.example',
              categoryTitle: '写作',
            },
          ],
          validationMessage: null,
        }),
      )
      expect(controlsHtml).toContain('种子渲染站')
      expect(controlsHtml).toContain('推荐渲染站')
      expect(controlsHtml).toContain('/compare/desk?sites=seed-render')
    } finally {
      vi.doUnmock('next/navigation')
      vi.doUnmock('@/components/compare-tray')
      vi.resetModules()
    }
  })
})

describe('A4 返修项：>4 明确拒绝、同站 slug+id 去重与 controls 判重', () => {
  it('page.tsx 超过 4 站明确拒绝渲染截断表并点名超限站点（不静默 slice）', () => {
    const page = stripComments(overlaySource('src/app/compare/desk/page.tsx'))
    const view = stripComments(overlaySource('src/components/compare-desk-view.tsx'))
    expect(page).toContain('too_many')
    expect(page).toContain('truncatedRefs')
    expect(page).not.toContain('rawRefs.slice(0, COMPARE_DESK_MAX_SITES)')
    expect(view).toContain('truncatedRefs')
    expect(view).toContain('已拒绝')
  })

  it('slug+id 同站去重记录 dedupedRefs，loader 与 controls 不误报未找到/不重复加入', async () => {
    const refsMod = await import('../src/lib/compare-desk-refs')
    expect(
      refsMod.isDuplicateCompareRef(
        { ref: 'cursor', id: 'uuid-cursor', slug: 'cursor' },
        ['uuid-cursor'],
        ['uuid-cursor'],
        ['cursor'],
      ),
    ).toBe(true)
    expect(
      refsMod.isDuplicateCompareRef(
        { ref: 'CURSOR', id: 'uuid-cursor', slug: 'cursor' },
        ['other'],
        ['other-id'],
        ['cursor'],
      ),
    ).toBe(true)
    expect(
      refsMod.isDuplicateCompareRef(
        { ref: 'claude', id: 'uuid-claude', slug: 'claude' },
        ['cursor'],
        ['uuid-cursor'],
        ['cursor'],
      ),
    ).toBe(false)

    const loader = stripComments(overlaySource('src/lib/server/compare-desk-loader.ts'))
    expect(loader).toContain('dedupedRefs')
    const page = stripComments(overlaySource('src/app/compare/desk/page.tsx'))
    expect(page).toContain('dedupedRefs')
    expect(page).toContain('同一站点')
    const controls = stripComments(overlaySource('src/components/compare-desk-controls.tsx'))
    expect(controls).toContain('isDuplicateCompareRef')
  })
})

describe('A4 返修项：证据时间归属、种子回退降级与不伪造 status active', () => {
  it('6 维证据区分 timestampKind：核验于 / 巡检于 / 记录更新于（不混称更新于）', () => {
    const item = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'ts-check',
          slug: 'ts-check',
          title: '时间归属站',
          url: 'https://ts-check.example',
          tags: [],
          categoryId: 'cat-1',
          status: 'active',
          facets: { feature: ['no_login'], language: ['zh'] },
          health: { ok: true, httpStatus: 200, latencyMs: 180, lastCheckedAt: RECENT_CHECK_MS },
          updatedAt: UPDATED_MS,
        },
        decision: {
          pricing: { value: 'free', label: '完全免费', verifiedAt: UPDATED_MS },
          categoryRank: null,
          favoritesCount: 0,
          health: {
            ok: true,
            httpStatus: 200,
            latencyMs: 180,
            lastCheckedAt: RECENT_CHECK_MS,
            checks: 2,
            okRate: 1,
            trend: 'stable',
          },
          screenshotKey: null,
          visitCount: 0,
          toolFacts: {
            level: 'basic',
            fields: [
              {
                field: 'freeQuota',
                status: 'verified',
                value: '免费版每日 20 次',
                verifiedAt: '2026-12-20',
                sourceUrl: 'https://ts-check.example/pricing',
                note: null,
                stale: false,
              },
            ],
          },
        },
      }),
      NOW_MS,
    )
    expect(item.cells.freeQuota.timestampKind).toBe('verified')
    expect(item.cells.availability.timestampKind).toBe('checked')
    expect(item.cells.registration.timestampKind).toBe('record')
    expect(item.cells.chineseSupport.timestampKind).toBe('record')

    const view = stripComments(overlaySource('src/components/compare-desk-view.tsx'))
    expect(view).toContain('核验于')
    expect(view).toContain('巡检于')
    expect(view).toContain('记录更新于')
  })

  it('种子回退不伪造 status: active，明确标注降级且无实时存活时输出暂无证据', () => {
    const loader = stripComments(overlaySource('src/lib/server/compare-desk-loader.ts'))
    expect(loader).not.toContain("status: 'active',")
    expect(loader).toContain('hubGetProbe')
    expect(loader).toContain('hubDegraded')
    expect(loader).toContain('statusKnown: false')

    const seedItem = buildCompareDeskSite(
      bareSite({
        dataSource: 'navigation-seed',
        statusKnown: false,
        hubFallbackReason: 'hub-unreachable',
        site: {
          id: 'seed-1',
          title: '种子站',
          url: 'https://seed-1.example',
          tags: ['AI'],
          categoryId: 'cat-ai',
          status: 'active',
        },
      }),
      NOW_MS,
    )
    expect(seedItem.statusKnown).toBe(false)
    expect(seedItem.cells.availability.value).toBe(COMPARE_DESK_NO_EVIDENCE)
    expect(seedItem.cells.availability.source).toContain('种子快照')
    expect(seedItem.cells.availability.note).toContain('无法判定')

    const view = stripComments(overlaySource('src/components/compare-desk-view.tsx'))
    expect(view).toContain('种子快照')
    expect(view).toContain('hubDegraded')
  })

  it('种子回退下未标注 status 的候选仍可供失效站作平替并措辞降级（真测无 status 路径）', () => {
    const item = buildCompareDeskSite(
      bareSite({
        site: {
          id: 'broken-with-seed-alt',
          title: '失效站',
          url: 'https://broken-seed.example',
          tags: ['AI'],
          categoryId: 'cat-ai',
          status: 'broken',
        },
        categorySites: [
          {
            id: 'seed-alt',
            title: '种子同分类平替',
            url: 'https://seed-alt.example',
            tags: ['AI'],
            categoryId: 'cat-ai',
          },
        ],
      }),
      NOW_MS,
    )
    expect(item.brokenNotice.isBroken).toBe(true)
    expect(item.brokenNotice.alternatives.map((a) => a.id)).toEqual(['seed-alt'])
    expect(item.brokenNotice.alternatives[0]?.reachabilityVerified).toBe(false)
    expect(item.brokenNotice.alternatives[0]?.note).toContain('未实时核验')
    expect(item.brokenNotice.explanation).not.toContain('未失效候选')
    expect(item.brokenNotice.explanation).toContain('种子快照候选')
    expect(item.brokenNotice.explanation).toContain('未实时核验')
    const view = stripComments(overlaySource('src/components/compare-desk-view.tsx'))
    expect(view).toContain('种子候选 · 待核验')
  })

  it('hubGetProbe 显式传 timeoutMs 恢复有界等待', () => {
    const loader = stripComments(overlaySource('src/lib/server/compare-desk-loader.ts'))
    expect(loader).toContain('COMPARE_DESK_HUB_PROBE_TIMEOUT_MS')
    expect(loader).toContain('hubGetProbe<HubSite>(`/api/sites/${encodeURIComponent(ref)}`, 60, COMPARE_DESK_HUB_PROBE_TIMEOUT_MS)')
    // CodeQL js/file-system-race（PR#1698 loader:80）：种子文件禁止
    // existsSync/statSync 检查后按路径读取，必须单 fd 打开后 fstat+读同一 fd。
    expect(loader).not.toContain('existsSync(')
    expect(loader).not.toContain(' statSync(')
    expect(loader).toContain('openSync(filePath')
    expect(loader).toContain('fstatSync(fd)')
    expect(loader).toContain('readFileSync(fd')
    expect(loader).toContain('closeSync(fd)')
  })

  it('navigation.json 读取采用单 fd 的 openSync+fstatSync+readFileSync，避免 TOCTOU 竞态（CodeQL）', () => {
    const loader = stripComments(overlaySource('src/lib/server/compare-desk-loader.ts'))
    expect(loader).not.toMatch(/\bexistsSync\s*\(/)
    expect(loader).not.toMatch(/\bstatSync\s*\(/)
    expect(loader).toMatch(/\bopenSync\s*\(/)
    expect(loader).toMatch(/\bfstatSync\s*\(/)
    expect(loader).toMatch(/\bcloseSync\s*\(/)
  })

  it('loader 真实契约：flat-shape 关系补查目标站状态并过滤失效；辅助 suggestions 走公开 /api/search 且失败不污染 hubDegraded', async () => {
    const calls: string[] = []
    vi.resetModules()
    vi.doMock('@/lib/server/hub', () => ({
      hubGet: async (path: string) => {
        calls.push(path)
        if (path.startsWith('/api/search?q=&status=active&limit=20')) return null
        if (path.includes('/similar?')) return []
        return null
      },
      hubGetProbe: async (path: string) => {
        calls.push(path)
        if (path === '/api/sites/dead-hub') {
          return {
            status: 'ok',
            data: {
              id: 'dead-hub',
              slug: 'dead-hub',
              title: '中枢失效站',
              url: 'https://dead-hub.example',
              tags: [],
              categoryId: 'cat-x',
              status: 'broken',
              health: { ok: false, httpStatus: 404, lastCheckedAt: RECENT_CHECK_MS },
            },
          }
        }
        if (path === '/api/sites/peer-hub') {
          return {
            status: 'ok',
            data: {
              id: 'peer-hub',
              slug: 'peer-hub',
              title: '中枢正常站',
              url: 'https://peer-hub.example',
              tags: [],
              categoryId: 'cat-y',
              status: 'active',
            },
          }
        }
        if (path === '/api/sites/alt-active-fresh') {
          return {
            status: 'ok',
            data: {
              id: 'alt-active-fresh',
              slug: 'alt-active-fresh',
              title: '可达目标站',
              url: 'https://alt-fresh.example',
              tags: [],
              categoryId: 'cat-z',
              status: 'active',
              health: { ok: true, httpStatus: 200, lastCheckedAt: RECENT_CHECK_MS },
            },
          }
        }
        if (path === '/api/sites/alt-dead-target') {
          return {
            status: 'ok',
            data: {
              id: 'alt-dead-target',
              slug: 'alt-dead-target',
              title: '失效目标站',
              url: 'https://alt-dead.example',
              tags: [],
              categoryId: 'cat-z',
              status: 'broken',
              health: { ok: false, httpStatus: 500, lastCheckedAt: RECENT_CHECK_MS },
            },
          }
        }
        return { status: 'miss' }
      },
    }))
    vi.doMock('@/lib/server/site-decision', () => ({ loadSiteDecision: async () => null }))
    vi.doMock('@/lib/server/site-relations', () => ({
      loadSiteRelations: async (id: string) => {
        if (id !== 'dead-hub') return []
        return [
          {
            id: 'flat-1',
            sourceSiteId: 'dead-hub',
            targetSiteId: 'alt-active-fresh',
            targetSlug: 'alt-active-fresh',
            targetTitle: '可达目标站',
            targetUrl: 'https://alt-fresh.example',
            relationType: 'alternative',
            isFreeOrOpenSource: false,
            note: null,
            confidence: 1,
            targetToolFacts: null,
          },
          {
            id: 'flat-2',
            sourceSiteId: 'dead-hub',
            targetSiteId: 'alt-dead-target',
            targetSlug: 'alt-dead-target',
            targetTitle: '失效目标站',
            targetUrl: 'https://alt-dead.example',
            relationType: 'alternative',
            isFreeOrOpenSource: false,
            note: null,
            confidence: 1,
            targetToolFacts: null,
          },
        ]
      },
    }))
    vi.doMock('@/lib/server/categories', () => ({
      categoryDisplayName: () => null,
      loadCategories: async () => [],
      loadCategorySites: async () => null,
    }))

    try {
      const { loadCompareDeskData } = await import('../src/lib/server/compare-desk-loader')
      const res = await loadCompareDeskData(['dead-hub', 'peer-hub'], NOW_MS)
      expect(calls.some((p) => p.startsWith('/api/sites?status=active'))).toBe(false)
      expect(calls.some((p) => p.startsWith('/api/search?q=&status=active&limit=20'))).toBe(true)
      expect(calls).toContain('/api/sites/alt-active-fresh')
      expect(calls).toContain('/api/sites/alt-dead-target')
      // 辅助 suggestions 失败（返回 null）不得污染主对比矩阵 hubDegraded
      expect(res.hubDegraded).toBe(false)
      expect((res as { suggestionsDegraded?: boolean }).suggestionsDegraded).toBe(true)
      const deadSite = res.matrix.sites.find((s) => s.id === 'dead-hub')
      expect(deadSite?.brokenNotice.alternatives.map((a) => a.id)).toEqual(['alt-active-fresh'])
      expect(deadSite?.brokenNotice.alternatives[0]?.statusVerified).toBe(true)
      expect(deadSite?.brokenNotice.alternatives[0]?.reachabilityVerified).toBe(true)
    } finally {
      vi.doUnmock('@/lib/server/hub')
      vi.doUnmock('@/lib/server/site-decision')
      vi.doUnmock('@/lib/server/site-relations')
      vi.doUnmock('@/lib/server/categories')
      vi.resetModules()
    }
  })
})

describe('A4 返修项：轻量 ref 工具拆包 + metrics.json 剔除 node 版本 churn', () => {
  it('compare-desk-refs.ts 零外部依赖；详情按钮与懒加载控件仅依赖轻量 ref 工具', () => {
    const refsSrc = stripComments(overlaySource('src/lib/compare-desk-refs.ts'))
    expect(refsSrc).not.toContain('import ')
    const detailBtn = stripComments(overlaySource('src/components/compare-desk-detail-button.tsx'))
    expect(detailBtn).toContain("from '@/lib/compare-desk-refs'")
    expect(detailBtn).not.toContain("from '@/lib/compare-desk'")
    const controls = stripComments(overlaySource('src/components/compare-desk-controls.tsx'))
    expect(controls).toContain("from '@/lib/compare-desk-refs'")
    expect(controls).not.toContain("from '@/lib/compare-desk'")
    const lazy = stripComments(overlaySource('src/components/compare-desk-controls-lazy.tsx'))
    expect(lazy).toContain("from '@/lib/compare-desk-refs'")
    expect(lazy).not.toContain("from '@/lib/compare-desk'")
  })

  it('docs/metrics.json 按方案 B2 保持主干生成物结构完整且保留 Node 24 基线（PR 不改生成物）', () => {
    const metrics = JSON.parse(readFileSync(resolve(REPO_ROOT, 'docs/metrics.json'), 'utf8')) as {
      node?: string
      pages?: number
      source?: Record<string, { files?: number; lines?: number }>
    }
    expect(metrics.node).toBe('v24.24.0')
    expect(Number.isInteger(metrics.pages) && (metrics.pages ?? 0) > 0).toBe(true)
    expect(
      Number.isInteger(metrics.source?.['apps/web-overlay/src']?.files) &&
        (metrics.source?.['apps/web-overlay/src']?.files ?? 0) > 0,
    ).toBe(true)
    // 方案 B2：PR 不修改 docs/metrics.json，页面与源码文件计数由主干合入后 regen-generated-docs 重出
    expect(existsSync(resolve(REPO_ROOT, 'scripts/check-generated-not-in-pr.mjs'))).toBe(true)
  })
})

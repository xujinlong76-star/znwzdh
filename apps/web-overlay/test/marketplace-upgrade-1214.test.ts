import { afterEach, describe, expect, it, vi } from 'vitest'
import { inferPluginDomain, PLUGIN_DOMAIN_THEMES } from '../src/lib/plugins/plugin-domain-theme'
import {
  buildManifestDetailFromHubPlugin,
  collectCategoryIds,
  collectDescendantSiteIds,
  getNodeSelectionStats,
  pruneCategoriesBySelection,
  type PluginManifestDetail,
} from '../src/lib/plugins/plugin-selection-utils'
import {
  clearPluginManifestCache,
  fetchPluginManifest,
  getCachedManifest,
  hasInFlightManifest,
  setCachedManifest,
} from '../src/lib/plugins/plugin-manifest-cache'
import {
  buildMarketplaceQuery,
  DEFAULT_MARKETPLACE_SORT,
  parseMarketplaceFilters,
} from '../src/lib/plugins/marketplace-filters'
import type { HubPluginItem } from '../src/lib/navhub-api'

function makeHubPlugin(overrides: Partial<HubPluginItem> = {}): HubPluginItem {
  return {
    id: 'p-1',
    slug: 'ai-tools-arsenal',
    kind: 'site-pack',
    name: 'AI 与大模型工具包',
    description: '覆盖对话大模型与 AI 编程助手',
    version: '1.2.0',
    tags: ['AI', '大模型'],
    manifest: {
      manifestVersion: 1,
      kind: 'site-pack',
      name: 'AI 与大模型工具包',
      description: '覆盖对话大模型与 AI 编程助手',
      version: '1.2.0',
      payload: {
        categories: [
          { title: '通用对话', description: 'LLM 对话' },
          { title: 'AI 编程', description: '代码助手' },
        ],
        sites: [
          {
            url: 'https://chatgpt.com',
            title: 'ChatGPT',
            description: 'OpenAI 通用对话',
            category: '通用对话',
          },
          {
            url: 'https://claude.ai',
            title: 'Claude',
            description: 'Anthropic 编程与写作',
            category: '通用对话',
          },
          {
            url: 'https://cursor.com',
            title: 'Cursor',
            description: 'AI IDE',
            category: 'AI 编程',
            subCategory: '代码编辑器',
          },
          {
            url: 'https://huggingface.co',
            title: 'Hugging Face',
            description: '开源权重社区',
            category: 'AI 编程',
            subCategory: '开源权重',
          },
        ],
      },
    },
    source: 'seed',
    status: 'published',
    installCount: 0,
    starCount: 0,
    reportCount: 0,
    createdAt: 1700000000000,
    updatedAt: 1795451888113,
    ...overrides,
  }
}

afterEach(() => {
  clearPluginManifestCache()
})

describe('plugin-domain-theme: 5 大垂类精准视觉映射', () => {
  it('能为 AI / HomeLab / 出海 SaaS / 美食设计 / 政务法律 准确推断垂类主题', () => {
    expect(
      inferPluginDomain({
        slug: 'ai-tools-arsenal',
        name: 'AI 与大模型工具包',
        tags: ['AI'],
        description: '',
        kind: 'site-pack',
      }),
    ).toBe('ai')

    expect(
      inferPluginDomain({
        slug: 'homelab-selfhosted-pro',
        name: '极客 HomeLab 与自托管服务专业包',
        tags: ['HomeLab', 'Docker'],
        description: '',
        kind: 'site-pack',
      }),
    ).toBe('dev')

    expect(
      inferPluginDomain({
        slug: 'indie-hacker-global-saas',
        name: '独立黑客出海与全球 SaaS 武器库',
        tags: ['出海', 'SaaS'],
        description: '',
        kind: 'site-pack',
      }),
    ).toBe('saas')

    expect(
      inferPluginDomain({
        slug: 'food-drink',
        name: '美食与酒水包',
        tags: ['美食'],
        description: '',
        kind: 'site-pack',
      }),
    ).toBe('lifestyle')

    expect(
      inferPluginDomain({
        slug: 'gov-legal-guide',
        name: '政务与法律查询工具包',
        tags: ['政务', '法律'],
        description: '',
        kind: 'site-pack',
      }),
    ).toBe('public')

    for (const domain of ['ai', 'dev', 'saas', 'lifestyle', 'public'] as const) {
      expect(PLUGIN_DOMAIN_THEMES[domain].iconBoxClass.length).toBeGreaterThan(0)
      expect(PLUGIN_DOMAIN_THEMES[domain].cardHoverClass).toContain(`plugin-card-domain-${domain}`)
    }
  })
})

describe('plugin-selection-utils: 多级分类树、三态半选与清单裁剪', () => {
  it('将真实 HubPluginItem 转为嵌套分类树并准确计算全选/半选/未选与裁剪结果', () => {
    const detail = buildManifestDetailFromHubPlugin(makeHubPlugin())
    expect(detail.categories).toHaveLength(2)

    const aiCodingNode = detail.categories[1]
    expect(aiCodingNode.name).toBe('AI 编程')
    expect(aiCodingNode.children).toHaveLength(2)
    expect(collectDescendantSiteIds(aiCodingNode)).toEqual([
      'https://cursor.com',
      'https://huggingface.co',
    ])

    // 只选 1 个子分类下的站点 -> 父节点应进入 indeterminate 半选态
    const selected = new Set(['https://chatgpt.com', 'https://cursor.com'])
    expect(getNodeSelectionStats(aiCodingNode, selected)).toEqual({
      selected: 1,
      total: 2,
      state: 'indeterminate',
    })

    // 裁剪分类树：应自动剔除未勾选的「开源权重」子分类，仅保留命中的分支
    const pruned = pruneCategoriesBySelection(detail.categories, selected)
    expect(pruned).toHaveLength(2)
    expect(pruned[0].sites.map((s) => s.url)).toEqual(['https://chatgpt.com'])
    expect(pruned[1].children).toHaveLength(1)
    expect(pruned[1].children?.[0].name).toBe('代码编辑器')
    expect(collectCategoryIds(pruned)).toEqual([
      'cat:通用对话',
      'cat:AI 编程',
      'cat:AI 编程::代码编辑器',
    ])
  })
})

describe('plugin-manifest-cache: 5 分钟 TTL 缓存与并发去重', () => {
  it('命中 TTL 缓存不重复请求，过期后自动失效重拉', async () => {
    const detail: PluginManifestDetail = buildManifestDetailFromHubPlugin(makeHubPlugin())
    setCachedManifest('ai-tools-arsenal', detail, 1000, 10000)

    expect(getCachedManifest('ai-tools-arsenal', 10500)).toEqual(detail)
    expect(getCachedManifest('ai-tools-arsenal', 11001)).toBeNull()
  })

  it('并发预取与点击打开复用同一个在途 Promise，且失败不入缓存', async () => {
    const detail = buildManifestDetailFromHubPlugin(makeHubPlugin())
    let resolveFn!: (v: PluginManifestDetail) => void
    const fetcher = vi.fn(
      () =>
        new Promise<PluginManifestDetail>((resolve) => {
          resolveFn = resolve
        }),
    )

    const p1 = fetchPluginManifest('ai-tools-arsenal', { fetcher })
    const p2 = fetchPluginManifest('ai-tools-arsenal', { fetcher })

    expect(hasInFlightManifest('ai-tools-arsenal')).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(p1).toBe(p2)

    resolveFn(detail)
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toEqual(detail)
    expect(r2).toEqual(detail)
    expect(hasInFlightManifest('ai-tools-arsenal')).toBe(false)

    // 失败请求绝不入缓存，立即释放去重锁以便重试
    const failingFetcher = vi.fn().mockRejectedValue(new Error('network down'))
    await expect(fetchPluginManifest('broken-slug', { fetcher: failingFetcher })).rejects.toThrow(
      'network down',
    )
    expect(hasInFlightManifest('broken-slug')).toBe(false)
    expect(getCachedManifest('broken-slug')).toBeNull()
  })
})

describe('marketplace-filters: URL 双向编解码与外部参数无损保留', () => {
  it('解析并序列化 tab / tags / q / kind / sort，且无损保留 utm_source', () => {
    const parsed = parseMarketplaceFilters(
      '?utm_source=github&tab=ai&tags=大模型,AI编程,大模型&kind=site-pack&q=Cursor&sort=popular',
    )
    expect(parsed).toEqual({
      domain: 'ai',
      tags: ['大模型', 'AI编程'],
      kind: 'site-pack',
      q: 'Cursor',
      sort: 'popular',
      starred: false,
    })

    const rebuilt = buildMarketplaceQuery(parsed, '?utm_source=github&ref=hero')
    expect(rebuilt).toContain('utm_source=github')
    expect(rebuilt).toContain('ref=hero')
    expect(rebuilt).toContain('tab=ai')
    expect(rebuilt).toContain('kind=site-pack')
    expect(rebuilt).toContain('q=Cursor')
    expect(rebuilt).toContain('sort=popular')
  })

  it('非法 tab/kind/sort 自动降级，默认状态省略筛选键仅保留外部参数', () => {
    const parsed = parseMarketplaceFilters('?tab=hacked&kind=unknown&sort=evil')
    expect(parsed).toEqual({
      domain: '',
      tags: [],
      kind: '',
      q: '',
      sort: DEFAULT_MARKETPLACE_SORT,
      starred: false,
    })

    expect(buildMarketplaceQuery(parsed, '?utm_source=x')).toBe('?utm_source=x')
    expect(buildMarketplaceQuery(parsed)).toBe('')
  })
})

import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { selectSitePromptTemplates } from '../src/components/site-prompt-templates'
import {
  computeSimilarSitesForTarget,
  sitePopularityScore,
  type Category,
  type Site,
} from '@navhub/core'

const HERE = dirname(fileURLToPath(import.meta.url))
function readOverlay(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error(`Missing overlay file: ${rel}`)
  return readFileSync(hit, 'utf8')
}

function makeSite(overrides: Partial<Site> & { id: string; title: string; url: string }): Site {
  return {
    description: '',
    categoryId: 'reg-ai-writing-office',
    tags: ['ai-写作', '中文'],
    status: 'active',
    enabled: true,
    sort: 50,
    weight: 0,
    featured: false,
    source: 'seed',
    visitCount: 0,
    trendScore: 0,
    popularityScore: 0,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides,
  }
}

describe('SitePromptTemplates: 场景化开箱 Prompt', () => {
  it('长文/AI 写作工具返回 3 条可复制实战指令，普通非 AI 站返回空', () => {
    const prompts = selectSitePromptTemplates({
      title: '橙篇',
      categoryTitle: 'AI 写作办公',
      tags: ['ai-写作', '中文'],
      description: '百度长文理解与创作 AI 工具',
    })
    expect(prompts).toHaveLength(3)
    expect(prompts[0].badge).toBe('长文精读')

    const nonAi = selectSitePromptTemplates({
      title: '国家铁路局',
      categoryTitle: '政务服务',
      tags: ['交通'],
      description: '铁路出行信息公开网',
    })
    expect(nonAi).toEqual([])
  })
})

describe('similar-sites 算法纠偏：真实权威先验 + 同类泛标签降权 + 实体去重', () => {
  const categories: Category[] = [
    {
      id: 'reg-ai-writing-office',
      title: 'AI 写作办公',
      slug: 'reg-ai-writing-office',
      anchor: 'reg-ai-writing-office',
      parentId: null,
      enabled: true,
      sort: 1,
      createdAt: 0,
      updatedAt: 0,
    },
  ]

  it('sitePopularityScore 纳入真实 popularityScore，高权威站点显著高于零热度站', () => {
    const flagship = makeSite({ id: 'kimi', title: 'Kimi', url: 'https://kimi.moonshot.cn/', popularityScore: 68 })
    const obscure = makeSite({ id: 'novel', title: '灵犀速写', url: 'https://novel.example.com/', popularityScore: 0 })
    expect(sitePopularityScore(flagship)).toBeGreaterThan(sitePopularityScore(obscure) + 100)
  })

  it('同分类泛标签占比 >35% 时，头部权威竞品排在零热度网文生成器之前，且重复品牌实体自动合并', () => {
    const target = makeSite({
      id: 'chengpian',
      title: '橙篇',
      url: 'https://cp.baidu.com/',
      description: '百度长文理解与创作 AI 工具，支持 PDF 研报整理',
      popularityScore: 50,
    })

    // 构造 10 个共享 #ai-写作 和 #中文 的同分类站点，使两标签在类内出现率 >35%
    const fillers = Array.from({ length: 8 }, (_, i) =>
      makeSite({
        id: `novel-${i}`,
        title: `小众网文生成器${i}`,
        url: `https://novel-${i}.example.com/`,
        description: '网文小说大纲与短剧剧本生成',
        popularityScore: 0,
      }),
    )

    const flagship = makeSite({
      id: 'kimi',
      title: 'Kimi 智能助手',
      url: 'https://kimi.moonshot.cn/',
      description: '超长文档理解与 PDF 研报整理 AI 创作助手',
      tags: ['ai-写作', '中文', '长文阅读', 'AI搜索'],
      popularityScore: 72,
    })

    const dup1 = makeSite({
      id: 'dujia-1',
      title: '度加剪辑',
      url: 'https://aigc.baidu.com/dujia',
      description: '百度 AI 视频剪辑与长文转视频工具',
      popularityScore: 30,
    })
    const dup2 = makeSite({
      id: 'dujia-2',
      title: '閃剪 / 度加剪辑 (百度出品)',
      url: 'https://dujia-alt.example.com/',
      description: '百度 AI 视频剪辑与长文转视频工具',
      popularityScore: 28,
    })

    const report = computeSimilarSitesForTarget(
      target,
      [target, ...fillers, flagship, dup1, dup2],
      categories,
      { limit: 12 },
    )

    expect(report.items[0]?.site.id).toBe('kimi')
    const dujiaMatches = report.items.filter((x) => x.site.title.includes('度加剪辑'))
    expect(dujiaMatches).toHaveLength(1)
  })
})

describe('详情页 5 屏决策中心结构守卫', () => {
  it('首屏双栏、人话分面、无矛盾暂无截图与无重复视频横幅、算法实验室默认折叠', () => {
    const detail = readOverlay('src/components/site-detail-view.tsx')
    const kit = readOverlay('src/components/site-decision-kit.tsx')
    const similar = readOverlay('src/components/similar-sites-explorer.tsx')

    expect(detail).toContain('data-testid="site-hero-decision-card"')
    expect(detail).toContain('data-testid="site-human-facets"')
    expect(detail).toContain('getFacetOptionLabel')
    expect(detail).toContain('SitePromptTemplates')
    expect(detail).toContain('data-testid="site-minimal-archive-bar"')
    const kitCode = kit.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
    expect(kitCode).not.toContain('暂无截图')
    expect(kitCode).not.toContain('决策问答')
    expect(kit).toContain('data-testid="site-pitfall-votes"')
    expect(similar).toContain('data-testid="similar-algo-lab-toggle"')
    expect(similar).toContain("useState(mode !== 'embedded')")
  })
})

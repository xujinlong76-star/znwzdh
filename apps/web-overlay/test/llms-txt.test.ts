import { describe, expect, it } from 'vitest'
import { buildLlmsMarkdown } from '../src/lib/seo/llms-format'

describe('buildLlmsMarkdown (GEO /llms.txt 与 /llms-full.txt)', () => {
  const categories = [
    { id: 'c1', slug: 'ai-tools', title: 'AI 工具', count: 120, isRoot: true, parentId: null },
    { id: 's1', slug: 'agents', title: '智能体与自动化', count: 48, isRoot: false, parentId: 'c1' },
    { id: 'c-small', slug: 'small', title: '小分类', count: 1, isRoot: true, parentId: null },
  ]

  it('简洁版 llms.txt 只输出达标一级分类、热门平替入口及 llms-full.txt 指引', () => {
    const md = buildLlmsMarkdown({
      origin: 'https://58q8.com/',
      full: false,
      totalActiveSites: 6786,
      categories,
    })
    expect(md).toContain('# 山羊胡导航 (58q8.com)')
    expect(md).toContain('6786 个网站')
    expect(md).toContain('https://58q8.com/category/ai-tools')
    expect(md).not.toContain('https://58q8.com/category/small')
    expect(md).toContain('https://58q8.com/similar/cursor.com')
    expect(md).toContain('https://58q8.com/llms-full.txt')
    expect(md).not.toContain('智能体与自动化')
  })

  it('完整版 llms-full.txt 包含子分类、精选插件与热门代表工具', () => {
    const md = buildLlmsMarkdown({
      origin: 'https://58q8.com',
      full: true,
      totalActiveSites: 6786,
      categories,
      plugins: [
        { slug: 'ai-arsenal', name: 'AI 与大模型工具包', kind: 'site-pack', description: '精选 AI 工具合集' },
      ],
      topSites: [
        { id: 's-cursor', title: 'Cursor', url: 'https://www.cursor.com', description: 'AI 原生代码编辑器' },
      ],
    })
    expect(md).toContain('https://58q8.com/category/agents')
    expect(md).toContain('https://58q8.com/marketplace/ai-arsenal')
    expect(md).toContain('https://58q8.com/site/s-cursor')
    expect(md).toContain('https://58q8.com/similar/cursor.com')
    expect(md).not.toContain('## 完整索引')
  })
})

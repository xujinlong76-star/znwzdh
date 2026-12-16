import { MIN_SITES_FOR_CATEGORY_INDEX } from './thresholds'

export interface LlmsCategoryEntry {
  id: string
  slug: string
  title: string
  count: number
  isRoot: boolean
  parentId?: string | null
}

export interface LlmsSiteEntry {
  id: string
  title: string
  url: string
  description?: string | null
}

export interface LlmsPluginEntry {
  slug: string
  name: string
  description?: string | null
  kind: string
}

const FEATURED_ALTERNATIVE_DOMAINS = [
  { name: 'Cursor', domain: 'cursor.com', label: 'Cursor 免费平替与 AI 代码编辑器替代方案' },
  { name: 'Midjourney', domain: 'midjourney.com', label: 'Midjourney 免费与国内直连 AI 绘画平替' },
  { name: 'Notion', domain: 'notion.so', label: 'Notion 在线文档与知识库平替工具' },
  { name: 'ChatGPT', domain: 'chatgpt.com', label: 'ChatGPT 免费与国内直连对话模型平替' },
  { name: 'Perplexity', domain: 'perplexity.ai', label: 'Perplexity AI 联网搜索与研究平替' },
  { name: 'Coze', domain: 'coze.cn', label: 'Coze 与 Dify 智能体编排平替工具' },
] as const

export function buildLlmsMarkdown(input: {
  origin: string
  full: boolean
  totalActiveSites: number
  categories: LlmsCategoryEntry[]
  topSites?: LlmsSiteEntry[]
  plugins?: LlmsPluginEntry[]
}): string {
  const origin = input.origin.replace(/\/+$/, '')
  const roots = input.categories.filter((c) => c.isRoot && c.count >= MIN_SITES_FOR_CATEGORY_INDEX)
  const lines: string[] = [
    '# 山羊胡导航 (58q8.com)',
    '',
    `> AI 原生认知导航、平替选型对比与实战视频工作台${input.totalActiveSites > 0 ? `（当前在架活跃收录 ${input.totalActiveSites} 个网站）` : ''}。`,
    '',
    '## 核心入口',
    `- [首页全站导航](${origin}/): AI 工具、研发全栈、效率办公、设计与科研分类导航`,
    `- [相似网站与平替发现](${origin}/similar): 按 5 维白盒相似度算法查找任意工具的开源/免费/国内直连平替`,
    `- [AI 实战视频工作台](${origin}/videos): AI 工具实操演示、工程教程与课程合集`,
    `- [声明式插件与网址包市场](${origin}/marketplace): 一键安装的行业网址包、主题与多引擎搜索包`,
    `- [专题精选合集](${origin}/collections): 按工作流整理的精选工具清单`,
    `- [场景找站](${origin}/scenes): 按任务与工作场景组合的工具流`,
    `- [主题标签索引](${origin}/tags) · [全站分类目录](${origin}/category) · [全站目录检索](${origin}/sites)`,
    '',
    '## 热门平替选型专题',
    `- [效率创作工作台](${origin}/workspace/efficiency): 效率办公、在线协作文档与 AI 写作工具工作台`,
    `- [国内直连 AI 工具](${origin}/topic/cn-direct-ai): 免魔法可直连访问的实用 AI 工具合集`,
    `- [免费开源 AI 工具](${origin}/topic/open-source-ai): 开源与自托管 AI 智能体、推理框架精选`,
    `- [免费额度 AI 工具](${origin}/topic/free-ai-tools): 含免费额度与开源免费的 AI 产品大全`,
    `- [效率办公精选](${origin}/topic/efficiency-office): 知识库、协作表格与办公自动化导航`,
  ]

  for (const alt of FEATURED_ALTERNATIVE_DOMAINS) {
    lines.push(`- [${alt.name} 平替推荐](${origin}/similar/${alt.domain}): ${alt.label}`)
  }

  if (roots.length > 0) {
    lines.push('', '## 一级分类目录')
    for (const root of roots) {
      lines.push(`- [${root.title}](${origin}/category/${encodeURIComponent(root.slug)}): 共 ${root.count} 个收录站点`)
      if (input.full) {
        const subs = input.categories.filter(
          (sub) => sub.parentId === root.id && sub.count >= MIN_SITES_FOR_CATEGORY_INDEX,
        )
        for (const sub of subs.slice(0, 12)) {
          lines.push(`  - [${sub.title}](${origin}/category/${encodeURIComponent(sub.slug)}): ${sub.count} 站`)
        }
      }
    }
  }

  if (input.full && input.plugins && input.plugins.length > 0) {
    lines.push('', '## 精选插件与网址包')
    for (const plugin of input.plugins.slice(0, 24)) {
      const desc = (plugin.description ?? '').trim()
      lines.push(
        `- [${plugin.name}](${origin}/marketplace/${encodeURIComponent(plugin.slug)}) (${plugin.kind})${desc ? `: ${desc}` : ''}`,
      )
    }
  }

  if (input.full && input.topSites && input.topSites.length > 0) {
    lines.push('', '## 热门代表工具与官网直达')
    for (const site of input.topSites.slice(0, 80)) {
      const desc = (site.description ?? '').trim()
      let domainPart = ''
      try {
        const host = new URL(site.url).hostname.replace(/^www\./, '')
        if (host) domainPart = ` · [平替对比](${origin}/similar/${encodeURIComponent(host)})`
      } catch {
        // 跳过非法 URL 解析
      }
      lines.push(
        `- [${site.title}](${origin}/site/${encodeURIComponent(site.id)}) ([官网](${site.url})${domainPart})${desc ? `: ${desc}` : ''}`,
      )
    }
  }

  if (!input.full) {
    lines.push('', '## 完整索引', `- [完整站点、子类目与插件索引 (llms-full.txt)](${origin}/llms-full.txt)`)
  }

  lines.push('')
  return lines.join('\n')
}

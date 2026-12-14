import {
  Landmark,
  Palette,
  Rocket,
  Sparkles,
  Terminal,
  type LucideIcon,
} from 'lucide-react'
import type { HubPluginItem } from '@/lib/navhub-api'

export type PluginDomain = 'ai' | 'dev' | 'saas' | 'lifestyle' | 'public'

export interface PluginDomainTheme {
  id: PluginDomain
  label: string
  shortLabel: string
  icon: LucideIcon
  /** 图标瓷砖底色与文字（走语义 Token，兼容暗黑与高对比） */
  iconBoxClass: string
  /** 卡片悬浮态垂类描边与柔和光晕（在 globals.css 定义） */
  cardHoverClass: string
  /** 卡片悬浮时「安装」按钮点亮色 */
  installHoverClass: string
  /** 官方严选/垂类微标色 */
  badgeClass: string
}

export const PLUGIN_DOMAIN_LIST: readonly PluginDomain[] = [
  'ai',
  'dev',
  'saas',
  'lifestyle',
  'public',
] as const

export const PLUGIN_DOMAIN_THEMES: Record<PluginDomain, PluginDomainTheme> = {
  ai: {
    id: 'ai',
    label: 'AI 与大模型',
    shortLabel: 'AI 智能',
    icon: Sparkles,
    iconBoxClass: 'bg-scene-ai/10 text-scene-ai-foreground border-scene-ai/25',
    cardHoverClass: 'plugin-card-domain-ai',
    installHoverClass:
      'group-hover:bg-scene-ai group-hover:text-white group-hover:border-scene-ai',
    badgeClass: 'bg-scene-ai/10 text-scene-ai-foreground border-scene-ai/25',
  },
  dev: {
    id: 'dev',
    label: '开发与 HomeLab',
    shortLabel: '极客研发',
    icon: Terminal,
    iconBoxClass: 'bg-sky-info/10 text-sky-info-foreground border-sky-info/25',
    cardHoverClass: 'plugin-card-domain-dev',
    installHoverClass:
      'group-hover:bg-sky-info group-hover:text-white group-hover:border-sky-info',
    badgeClass: 'bg-sky-info/10 text-sky-info-foreground border-sky-info/25',
  },
  saas: {
    id: 'saas',
    label: '出海与 SaaS',
    shortLabel: '出海增长',
    icon: Rocket,
    iconBoxClass: 'bg-success/10 text-success-foreground border-success/25',
    cardHoverClass: 'plugin-card-domain-saas',
    installHoverClass:
      'group-hover:bg-success group-hover:text-white group-hover:border-success',
    badgeClass: 'bg-success/10 text-success-foreground border-success/25',
  },
  lifestyle: {
    id: 'lifestyle',
    label: '设计影音与生活',
    shortLabel: '创意生活',
    icon: Palette,
    iconBoxClass: 'bg-pinned/10 text-pinned-foreground border-pinned/25',
    cardHoverClass: 'plugin-card-domain-lifestyle',
    installHoverClass:
      'group-hover:bg-pinned group-hover:text-white group-hover:border-pinned',
    badgeClass: 'bg-pinned/10 text-pinned-foreground border-pinned/25',
  },
  public: {
    id: 'public',
    label: '政务与公共服务',
    shortLabel: '政务科普',
    icon: Landmark,
    iconBoxClass: 'bg-info/10 text-info-foreground border-info/25',
    cardHoverClass: 'plugin-card-domain-public',
    installHoverClass:
      'group-hover:bg-info group-hover:text-white group-hover:border-info',
    badgeClass: 'bg-info/10 text-info-foreground border-info/25',
  },
}

const DOMAIN_RULES: Array<{ domain: PluginDomain; keywords: readonly string[] }> = [
  {
    domain: 'ai',
    keywords: [
      'ai', 'llm', 'agent', 'agentic', '大模型', '智能体', '推理', 'prompt',
      'deepseek', 'ollama', 'vllm', 'huggingface', '多模态', '算力', '神经网络', 'mcp', 'aigc',
    ],
  },
  {
    domain: 'public',
    keywords: [
      '政务', '法律', '法务', '医疗', '健康', '科普', '学术', '论文', '科研',
      '教育', '考试', '公开课', '政府', '公共', '百科', '文献', 'gov', 'legal', 'medical', 'academic',
    ],
  },
  {
    domain: 'lifestyle',
    keywords: [
      '美食', '酒水', '生活', '设计', 'ui', 'ux', '影音', '影视', '音乐', '摄影',
      '旅行', '旅游', '游戏', '动漫', '二次元', '阅读', '时尚', '家居', '运动', '健身',
      '短剧', '艺术', '插画', '字体', '配色', '美学', 'food', 'drink', 'design', 'media', 'life', 'travel', 'game',
    ],
  },
  {
    domain: 'saas',
    keywords: [
      '出海', 'saas', '独立黑客', '独立开发', 'indie', '金融', '财经', '投资', '股票',
      '电商', '跨境', '支付', 'stripe', '营销', '运营', '增长', 'seo', '商业', '创业',
      '产品经理', '职场', '办公', '效率', '协作', 'finance', 'ecommerce', 'growth', 'marketing', 'business',
    ],
  },
  {
    domain: 'dev',
    keywords: [
      'homelab', '自托管', 'self-hosted', 'selfhosted', 'nas', 'docker', 'linux',
      '前端', '后端', '全栈', '开发', '编程', '代码', '运维', 'devops', '云原生',
      '安全', '极客', '网络', '开源', '数据库', '架构', 'api', 'github', 'dev', 'code', 'infra', 'security',
    ],
  },
]

/**
 * 为插件推断垂类主题（用于色彩编码、专属图标与垂类筛选 Tab）。
 * 基于 slug / name / tags / description 做稳定确定性匹配，不依赖额外后端字段。
 */
export function inferPluginDomain(
  plugin: Pick<HubPluginItem, 'slug' | 'name' | 'tags' | 'description' | 'kind'>,
): PluginDomain {
  const slugAndTitle = `${plugin.slug || ''} ${plugin.name || ''} ${(plugin.tags || []).join(' ')}`.toLowerCase()
  const desc = (plugin.description || '').toLowerCase()

  // 1. 优先匹配高信噪比字段（slug + 标题 + 标签）
  for (const rule of DOMAIN_RULES) {
    if (rule.keywords.some((kw) => slugAndTitle.includes(kw))) {
      return rule.domain
    }
  }

  // 2. 其次按描述兜底
  for (const rule of DOMAIN_RULES) {
    if (rule.keywords.some((kw) => desc.includes(kw))) {
      return rule.domain
    }
  }

  // 3. 按插件形态兜底
  if (plugin.kind === 'theme') return 'lifestyle'
  if (plugin.kind === 'workspace-preset') return 'saas'
  return 'dev'
}

export function isValidPluginDomain(value: string): value is PluginDomain {
  return (PLUGIN_DOMAIN_LIST as readonly string[]).includes(value)
}

export function getPluginDomainTheme(
  plugin: Pick<HubPluginItem, 'slug' | 'name' | 'tags' | 'description' | 'kind'>,
): PluginDomainTheme {
  return PLUGIN_DOMAIN_THEMES[inferPluginDomain(plugin)]
}

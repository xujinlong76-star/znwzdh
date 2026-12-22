// 自 ecosystem-graph.tsx 抽出（file-line-ratchet 巨型文件止增殖）：纯常量/类型/纯函数，行为不变。
export const CATEGORY_COLORS = {
  dev: { fill: '#3b82f6', text: '#bfdbfe', bg: 'rgba(59, 130, 246, 0.15)', name: '研发全栈' },
  design: { fill: '#ec4899', text: '#fbcfe8', bg: 'rgba(236, 72, 153, 0.15)', name: 'UI & 设计' },
  // 2026-11-22：AI 分类改用紫色，翠绿让位给「开源」形状通道（外环 + OS 徽标）
  ai: { fill: '#8b5cf6', text: '#ddd6fe', bg: 'rgba(139, 92, 246, 0.15)', name: 'AI 实验室' },
  efficiency: { fill: '#f59e0b', text: '#fde68a', bg: 'rgba(245, 158, 11, 0.15)', name: '效率创作' },
}

export interface FlatSite {
  id: string
  title: string
  href: string
  description?: string
  tags?: string[]
  categoryId?: string
}

/**
 * AI 桶的分类 id 集合（reg-ai-tools 顶级 + 全部 10 个二级分类）。
 * 注意：绝不能用 catStr.includes('ai')——'containers'（容器编排）与
 * 'affairs'（政务）里都含 'ai'，会把 Docker Hub / Kubernetes / 政务类
 * 共 17 站误判进 AI 桶（2026-11-21 Playwright 实测：AI 场景混入 6–8 个
 * 容器工具）。'模型' 标签在 AI 分类外出现 0 次，故也不再作标签回退。
 */
const AI_CATEGORY_IDS = new Set([
  'reg-ai-tools',
  'reg-chat-assistants',
  'reg-ai-search-knowledge',
  'reg-ai-coding-assistant',
  'reg-ai-image-generation',
  'reg-ai-audio-voice',
  'reg-ai-writing-office',
  'reg-agents-and-automation',
  'reg-models-and-datasets',
  'reg-ai-video-generation',
  'reg-ai-drama-creation',
])

/**
 * 场景桶推断：AI 只按分类 id 归属（上表），其余桶仍走关键词规则。
 * 全局场景切换靠它圈抽样范围。
 */
export function inferGraphBucket(site: FlatSite): 'dev' | 'design' | 'ai' | 'efficiency' {
  if (site.categoryId && AI_CATEGORY_IDS.has(site.categoryId)) return 'ai'
  const catStr = `${site.categoryId || ''} ${(site.tags || []).join(' ')}`.toLowerCase()
  if (catStr.includes('design') || catStr.includes('设计') || catStr.includes('ui')) return 'design'
  if (catStr.includes('效率') || catStr.includes('文档') || catStr.includes('笔记')) return 'efficiency'
  return 'dev'
}


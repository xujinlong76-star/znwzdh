/**
 * 场景工作台过滤（纯函数，可单测）。
 *
 * 从 `navigation-content.tsx` 的 useMemo 里抽出：原来这段匹配逻辑内联在
 * 组件中，无法在没有 DOM 的情况下验证「AI 工作台到底该显示哪些站点」。
 * 抽成纯函数后，关键词表即契约，改动有测试兜底。
 */
import type { WorkspaceId } from '@/components/workspace-filter'

export type { WorkspaceId }

/**
 * 匹配逻辑只需要这四个字段的最小结构约束——不强求完整的 NavigationSubItem，
 * 纯函数与测试夹具都可以用最小数据形状（结构兼容即可）。
 */
export interface WorkspaceMatchable {
  title: string
  description?: string
  tags?: string[]
  workspaces?: string[]
}

/** 每个工作台的关键词表（命中标题/描述/标签即算匹配） */
export const WORKSPACE_KEYWORDS: Record<Exclude<WorkspaceId, 'all'>, string[]> = {
  ai: ['ai', '智能', 'gpt', '模型', 'claude', 'chat'],
  dev: ['代码', '开发', 'api', '部署', '容器', 'github', 'npm', 'docker'],
  design: ['设计', '图', 'ui', 'icon', '画', 'figma', 'unsplash'],
  efficiency: ['办公', '笔记', '协作', '文档', 'notion', '效率', '表格', '演示', 'ppt', '思维导图', '日程', '待办', 'pdf', '排版', '写作', '知识库'],
}

/** 分类标题对工作区的领域亲和关键词：命中者在该工作区下置前显示 */
const WORKSPACE_CATEGORY_AFFINITY: Record<Exclude<WorkspaceId, 'all'>, string[]> = {
  ai: ['ai', '智能体', '大模型', '人工智能'],
  dev: ['开发', '研发', '前端', '后端', '编程', '云', '运维', '开源', '架构'],
  design: ['设计', '创意', 'ui', '图像', '配色', '灵感'],
  efficiency: ['效率', '办公', '写作', '协作', '文档', '实用工具', '知识'],
}

function categoryWorkspaceAffinityScore(title: string | undefined, workspace: Exclude<WorkspaceId, 'all'>): number {
  const normalized = (title ?? '').toLowerCase()
  if (!normalized) return 0
  const cues = WORKSPACE_CATEGORY_AFFINITY[workspace]
  for (let i = 0; i < cues.length; i += 1) {
    if (normalized.includes(cues[i]!)) return cues.length - i
  }
  return 0
}

/** 单个站点是否属于某个工作台 */
export function matchesWorkspace(item: WorkspaceMatchable, workspace: WorkspaceId): boolean {
  if (workspace === 'all') return true
  // 站点显式声明了工作台归属时优先（作者意图 > 关键词猜测）
  if (item.workspaces?.includes(workspace)) return true
  const text = `${item.title} ${item.description || ''} ${(item.tags || []).join(' ')}`.toLowerCase()
  const keywords = Object.hasOwn(WORKSPACE_KEYWORDS, workspace) ? WORKSPACE_KEYWORDS[workspace] : undefined
  return Array.isArray(keywords) ? keywords.some((kw) => text.includes(kw)) : false
}

/**
 * 按工作台过滤整棵导航树：保留命中项的二级分类，
 * 直接项与二级分类都空的分类整体移除（不再显示空壳）。
 */
export function filterNavigationByWorkspace<T extends { title?: string; items?: WorkspaceMatchable[]; subCategories?: Array<{ items?: WorkspaceMatchable[] }> }>(
  items: T[],
  workspace: WorkspaceId,
): T[] {
  if (workspace === 'all') return items

  const filtered = items
    .map((category) => {
      const directItems = (category.items || []).filter((item) => matchesWorkspace(item, workspace))
      const subCats = (category.subCategories || [])
        .map((sub) => ({
          ...sub,
          items: (sub.items || []).filter((item) => matchesWorkspace(item, workspace)),
        }))
        .filter((sub) => (sub.items || []).length > 0)

      if (directItems.length === 0 && subCats.length === 0) return null
      return {
        ...category,
        items: directItems,
        subCategories: subCats,
      }
    })
    .filter(Boolean) as T[]

  return filtered
    .map((cat, idx) => ({
      cat,
      idx,
      score: categoryWorkspaceAffinityScore(cat.title, workspace),
    }))
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
    .map((entry) => entry.cat)
}

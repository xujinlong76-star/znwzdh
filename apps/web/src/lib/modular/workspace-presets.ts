/**
 * 工作台预设：侧栏按角色做类目级渐进式披露（2026-11-22）。
 *
 * ## 边界（SEO 硬边界）
 *
 * 本模块**只影响首页展示层**——侧栏分组的置顶 / 折叠 / 隐藏。
 * 它**不进入 SEO 目录页（/category）**，也**不参与全站检索**：
 * 两者都走独立的数据加载与全量索引，不能因为用户当前工作台而少收录站点。
 */
import type { WorkspaceId } from '@/components/workspace-filter'
import { readRaw, removeRaw, writeRaw } from '@/lib/browser-storage'

export type { WorkspaceId }

/** 生活与娱乐泛类目（默认折叠、非短剧场景隐藏） */
// 2026-12-02 分类树结构调整：公共服务空根并入消费生活，清单同步去掉 reg-public-services。
export const LIFESTYLE_CATEGORY_IDS = [
  'reg-entertainment',
  'reg-consumer-life',
] as const

/** 短剧分类上下文（影音娱乐 / 短剧） */
export const DRAMA_CONTEXT_CATEGORY_IDS = [
  'reg-entertainment',
  'reg-short-drama',
] as const

export interface CategoryGroup {
  id: string
  label: string
  categoryIds: string[]
  collapsible?: boolean
}

/** 侧栏分组小标题：覆盖 navigation.json 的 11 个一级类目，不重不漏 */
// 2026-12-02：运维与安全/学术科研/公共服务三空根并入合并根，分组同步去掉对应 id。
export const CATEGORY_GROUPS: CategoryGroup[] = [
  {
    id: 'creation',
    label: '创作与开发',
    categoryIds: [
      'reg-ai-tools',
      'reg-frontend-development',
      'reg-backend-and-cloud',
      'reg-developer-resources',
      'reg-design-and-creative',
    ],
  },
  {
    id: 'work-growth',
    label: '工作与成长',
    categoryIds: [
      'reg-office-productivity',
      'reg-learning-growth',
      'reg-news-and-media',
    ],
  },
  {
    id: 'life-entertainment',
    label: '生活与娱乐',
    collapsible: true,
    categoryIds: [...LIFESTYLE_CATEGORY_IDS],
  },
  { id: 'short-drama', label: '短剧', categoryIds: ['reg-short-drama'] },
]

interface WorkspacePreset {
  featuredCategoryIds: string[]
  hiddenCategoryIds: string[]
  collapseLifestyleByDefault: boolean
  /** DIY customization 覆盖（基础预设 < customization） */
  customization?: Partial<WorkspacePreset>
}

export const WORKSPACE_PRESETS: Record<WorkspaceId, WorkspacePreset> = {
  all: { featuredCategoryIds: [], hiddenCategoryIds: [], collapseLifestyleByDefault: true },
  ai: {
    featuredCategoryIds: ['reg-ai-tools', 'reg-learning-growth'],
    hiddenCategoryIds: [...LIFESTYLE_CATEGORY_IDS, 'reg-short-drama'],
    collapseLifestyleByDefault: true,
  },
  dev: {
    featuredCategoryIds: [
      'reg-frontend-development',
      'reg-backend-and-cloud',
      'reg-developer-resources',
      'reg-ai-tools',
    ],
    hiddenCategoryIds: [...LIFESTYLE_CATEGORY_IDS],
    collapseLifestyleByDefault: true,
  },
  design: {
    featuredCategoryIds: ['reg-design-and-creative'],
    hiddenCategoryIds: [...LIFESTYLE_CATEGORY_IDS],
    collapseLifestyleByDefault: true,
  },
  efficiency: {
    featuredCategoryIds: ['reg-office-productivity'],
    hiddenCategoryIds: [...LIFESTYLE_CATEGORY_IDS],
    collapseLifestyleByDefault: true,
  },
}

/**
 * 解析工作区预设：取对应工作区的预设，未知工作区用 all；定制项优先于预设默认值。
 * @param workspace 工作区 id
 * @returns 解析后的工作区预设
 */
export function resolveWorkspacePreset(workspace: WorkspaceId): WorkspacePreset {
  const base = WORKSPACE_PRESETS[workspace] ?? WORKSPACE_PRESETS.all
  const c = base.customization
  return {
    featuredCategoryIds: c?.featuredCategoryIds ?? base.featuredCategoryIds,
    hiddenCategoryIds: c?.hiddenCategoryIds ?? base.hiddenCategoryIds,
    collapseLifestyleByDefault: c?.collapseLifestyleByDefault ?? base.collapseLifestyleByDefault,
  }
}

// 规范化工作区 id：只认约定的 5 个值，其余返回 'all'
export function normalizeWorkspaceId(value: unknown): WorkspaceId {
  const ids: WorkspaceId[] = ['all', 'dev', 'design', 'ai', 'efficiency']
  return typeof value === 'string' && (ids as string[]).includes(value) ? (value as WorkspaceId) : 'all'
}

export const DEFAULT_WORKSPACE_STORAGE_KEY = 'navhub.default-workspace.v1'
export const DRAMA_OPT_IN_STORAGE_KEY = 'navhub.drama-hotlist-optin.v1'

// 读默认工作区：读不到或异常返回 'all'
export function readDefaultWorkspace(storage: { getItem(k: string): string | null }): WorkspaceId {
  try {
    return normalizeWorkspaceId(readRaw(DEFAULT_WORKSPACE_STORAGE_KEY, storage))
  } catch {
    return 'all'
  }
}

// 写默认工作区：写失败静默
export function writeDefaultWorkspace(
  workspace: WorkspaceId,
  storage: { setItem(k: string, v: string): void },
): void {
  try {
    writeRaw(DEFAULT_WORKSPACE_STORAGE_KEY, normalizeWorkspaceId(workspace), storage)
  } catch {
    /* 隐私模式写失败静默 */
  }
}

// 读短剧热榜是否已选择加入：存储值为 '1' 即已加入，异常返回 false
export function readDramaHotlistOptIn(storage: { getItem(k: string): string | null } | null): boolean {
  try {
    return readRaw(DRAMA_OPT_IN_STORAGE_KEY, storage) === '1'
  } catch {
    return false
  }
}

// 写短剧热榜选择加入：加入时存 '1'，退出时删键，写失败静默
export function writeDramaHotlistOptIn(
  enabled: boolean,
  storage: { setItem(k: string, v: string): void; removeItem(k: string): void },
): void {
  try {
    if (enabled) writeRaw(DRAMA_OPT_IN_STORAGE_KEY, '1', storage)
    else removeRaw(DRAMA_OPT_IN_STORAGE_KEY, storage)
  } catch {
    /* 隐私模式写失败静默 */
  }
}

// 判断分类是否为生活类分类
export function isLifestyleCategory(id: string): boolean {
  return (LIFESTYLE_CATEGORY_IDS as readonly string[]).includes(id)
}

// 判断分类是否为短剧语境分类
export function isDramaContextCategory(id: string): boolean {
  return (DRAMA_CONTEXT_CATEGORY_IDS as readonly string[]).includes(id)
}

// 判断是否允许展示短剧内容：用户已选择加入，或当前处于短剧语境分类
export function dramaExposureAllowed(input: {
  inDramaCategoryContext: boolean
  diyOptIn: boolean
}): boolean {
  return input.diyOptIn || input.inDramaCategoryContext
}

/** 收集短剧上下文分类及其子类目锚点 id */
export function collectDramaContextSectionIds(
  categories: readonly { id: string; subCategories?: readonly { id: string }[] }[],
): Set<string> {
  const ids = new Set<string>()
  for (const c of categories) {
    if (!isDramaContextCategory(c.id)) continue
    ids.add(c.id)
    for (const sub of c.subCategories ?? []) ids.add(sub.id)
  }
  return ids
}

interface SidebarGroupsResult {
  groups: CategoryGroup[]
  featuredCategoryIds: string[]
  collapsedGroupIds: string[]
}

/** 侧栏结构裁决：置顶区、分组区、默认折叠区 */
export function resolveSidebarGroups(
  categoryIds: readonly string[],
  workspace: WorkspaceId = 'all',
): SidebarGroupsResult {
  const preset = resolveWorkspacePreset(workspace)
  const hidden = new Set(preset.hiddenCategoryIds)
  const featured = preset.featuredCategoryIds.filter((id) => categoryIds.includes(id) && !hidden.has(id))
  const featuredSet = new Set(featured)
  const visible = categoryIds.filter((id) => !hidden.has(id) && !featuredSet.has(id))
  const grouped = new Set<string>()
  const groups: CategoryGroup[] = []
  const collapsedGroupIds: string[] = []

  for (const g of CATEGORY_GROUPS) {
    const ids = g.categoryIds.filter((id) => visible.includes(id))
    if (ids.length === 0) continue
    ids.forEach((id) => grouped.add(id))
    groups.push({ ...g, categoryIds: ids })
    if (g.collapsible && preset.collapseLifestyleByDefault) collapsedGroupIds.push(g.id)
  }
  // 未分组新类目兜底进「其它」
  const others = visible.filter((id) => !grouped.has(id))
  if (others.length > 0) groups.push({ id: 'other', label: '其它', categoryIds: others })

  return { groups, featuredCategoryIds: featured, collapsedGroupIds }
}

/** 主区首屏类目过滤（隐藏非核心类目） */
export function filterCategoriesForWorkspace<T extends { id: string }>(
  categories: readonly T[],
  workspace: WorkspaceId,
): T[] {
  const hidden = new Set(resolveWorkspacePreset(workspace).hiddenCategoryIds)
  return categories.filter((c) => !hidden.has(c.id))
}

/** SEO 目录页不使用场景过滤——守卫断言此边界存在 */
export const SEO_BOUNDARY_NOTE =
  'WORKSPACE_PRESETS 只影响首页侧栏展示层；SEO 目录与全站检索走独立全量数据。'

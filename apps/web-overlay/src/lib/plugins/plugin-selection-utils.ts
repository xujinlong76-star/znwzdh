import type { HubPluginItem } from '@/lib/navhub-api'

export interface PluginSiteItem {
  /** 唯一标识：与后端 selectedSites 契约一致，优先使用标准化站点 URL */
  id: string
  name: string
  url: string
  domain: string
  description: string
  icon?: string
  tags?: string[]
}

export interface PluginCategoryNode {
  id: string
  name: string
  description?: string
  sites: PluginSiteItem[]
  children?: PluginCategoryNode[]
}

export interface PluginManifestDetail {
  pluginId: string
  slug: string
  version: string
  updatedAt: string
  kind: HubPluginItem['kind']
  categories: PluginCategoryNode[]
  rawManifest: unknown
}

export type CheckState = 'checked' | 'indeterminate' | 'unchecked'

export interface PluginInstallSelection {
  plugin: HubPluginItem
  isFullInstall: boolean
  /** 与后端 POST /api/plugins/:slug/install 的 selectedSites 契约 1:1 对应的 URL 列表 */
  selectedSiteIds: string[]
  selectedCategoryIds: string[]
  /** 已按用户勾选结果裁剪好的分类树（自动剔除空类目） */
  prunedCategories: PluginCategoryNode[]
}

function safeDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '')
  } catch {
    return rawUrl
  }
}

function formatIsoDate(ts?: number | null): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return ''
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 将后端 /api/plugins/:slug 返回的 HubPluginItem 转为标准化分类树结构：
 * - 自动兼容一级分类（category）与二级子分类（subCategory）
 * - 每个站点 id 直接使用规范 URL，便于勾选子集无损对接后端 selectedSites
 */
export function buildManifestDetailFromHubPlugin(plugin: HubPluginItem): PluginManifestDetail {
  const payload = (plugin.manifest?.payload ?? {}) as {
    categories?: Array<{ title?: string; name?: string; description?: string }>
    sites?: Array<{
      url?: string
      title?: string
      name?: string
      description?: string
      category?: string
      subCategory?: string
      icon?: string
      tags?: string[]
    }>
  }

  const rawCategories = Array.isArray(payload.categories) ? payload.categories : []
  const rawSites = Array.isArray(payload.sites) ? payload.sites : []

  const catMap = new Map<
    string,
    {
      node: PluginCategoryNode
      subMap: Map<string, PluginCategoryNode>
    }
  >()

  const ensureCategory = (name: string, description?: string) => {
    const key = name.trim() || '未分类'
    let entry = catMap.get(key)
    if (!entry) {
      entry = {
        node: {
          id: `cat:${key}`,
          name: key,
          description,
          sites: [],
        },
        subMap: new Map(),
      }
      catMap.set(key, entry)
    } else if (description && !entry.node.description) {
      entry.node.description = description
    }
    return entry
  }

  // 先按 manifest.payload.categories 声明顺序建槽，保持作者原排序
  for (const cat of rawCategories) {
    const title = (cat.title ?? cat.name ?? '').trim()
    if (title) ensureCategory(title, cat.description)
  }

  const seenUrls = new Set<string>()
  for (const s of rawSites) {
    const url = typeof s.url === 'string' ? s.url.trim() : ''
    if (!url || seenUrls.has(url)) continue
    seenUrls.add(url)

    const catEntry = ensureCategory(s.category || '未分类')
    const item: PluginSiteItem = {
      id: url,
      name: (s.title ?? s.name ?? safeDomain(url)).trim(),
      url,
      domain: safeDomain(url),
      description: (s.description ?? '').trim(),
      icon: typeof s.icon === 'string' ? s.icon : undefined,
      tags: Array.isArray(s.tags) ? s.tags.filter((t): t is string => typeof t === 'string') : undefined,
    }

    const subName = typeof s.subCategory === 'string' ? s.subCategory.trim() : ''
    if (subName && subName !== catEntry.node.name) {
      let subNode = catEntry.subMap.get(subName)
      if (!subNode) {
        subNode = {
          id: `cat:${catEntry.node.name}::${subName}`,
          name: subName,
          sites: [],
        }
        catEntry.subMap.set(subName, subNode)
        if (!catEntry.node.children) catEntry.node.children = []
        catEntry.node.children.push(subNode)
      }
      subNode.sites.push(item)
    } else {
      catEntry.node.sites.push(item)
    }
  }

  // 过滤掉无任何站点的空声明类目
  const categories = Array.from(catMap.values())
    .map((entry) => entry.node)
    .filter((node) => collectDescendantSiteIds(node).length > 0)

  return {
    pluginId: plugin.id,
    slug: plugin.slug,
    version: plugin.version,
    updatedAt: formatIsoDate(plugin.updatedAt),
    kind: plugin.kind,
    categories,
    rawManifest: plugin.manifest ?? {},
  }
}

/** 收集节点及其全部子分类下的去重站点 ID */
export function collectDescendantSiteIds(node: PluginCategoryNode): string[] {
  const ids = new Set<string>()
  const walk = (current: PluginCategoryNode) => {
    for (const s of current.sites) ids.add(s.id)
    if (current.children) {
      for (const child of current.children) walk(child)
    }
  }
  walk(node)
  return Array.from(ids)
}

/** 递归收集节点及其全部子分类下的站点明细（附带所属类目名与 ID） */
export function collectSitesWithCategory(
  node: PluginCategoryNode,
): Array<PluginSiteItem & { categoryName: string; categoryId: string }> {
  const ownSites = node.sites.map((site) => ({
    ...site,
    categoryName: node.name,
    categoryId: node.id,
  }))
  const childSites = (node.children ?? []).flatMap((child) =>
    collectSitesWithCategory(child),
  )
  return [...ownSites, ...childSites]
}

/** 计算某个分类节点当前的选中统计与三态（全选 / 半选 / 未选） */
export function getNodeSelectionStats(
  node: PluginCategoryNode,
  selectedSiteIds: ReadonlySet<string>,
): { selected: number; total: number; state: CheckState } {
  const descendantIds = collectDescendantSiteIds(node)
  const total = descendantIds.length
  if (total === 0) {
    return { selected: 0, total: 0, state: 'unchecked' }
  }

  let selected = 0
  for (const id of descendantIds) {
    if (selectedSiteIds.has(id)) selected += 1
  }

  const state: CheckState =
    selected === 0
      ? 'unchecked'
      : selected === total
        ? 'checked'
        : 'indeterminate'

  return { selected, total, state }
}

/** 按已选站点集合裁剪分类树，自动移除没有任何已选站点的空分支 */
export function pruneCategoriesBySelection(
  nodes: PluginCategoryNode[],
  selectedSiteIds: ReadonlySet<string>,
): PluginCategoryNode[] {
  const result: PluginCategoryNode[] = []

  for (const node of nodes) {
    const keptSites = node.sites.filter((s) => selectedSiteIds.has(s.id))
    const keptChildren = node.children
      ? pruneCategoriesBySelection(node.children, selectedSiteIds)
      : undefined

    if (keptSites.length > 0 || (keptChildren && keptChildren.length > 0)) {
      result.push({
        ...node,
        sites: keptSites,
        ...(keptChildren && keptChildren.length > 0 ? { children: keptChildren } : {}),
      })
    }
  }

  return result
}

/** 统计裁剪后分类树中包含的实际有效类目 ID 列表 */
export function collectCategoryIds(nodes: PluginCategoryNode[]): string[] {
  const ids: string[] = []
  const walk = (list: PluginCategoryNode[]) => {
    for (const node of list) {
      ids.push(node.id)
      if (node.children?.length) walk(node.children)
    }
  }
  walk(nodes)
  return ids
}

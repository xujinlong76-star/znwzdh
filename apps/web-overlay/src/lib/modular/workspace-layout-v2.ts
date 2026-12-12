/**
 * DIY 排版工坊 Phase 2：12 列 Bento 自由画布核心 Schema 与无损迁移引擎（纯模块，零 DOM/React 依赖）。
 *
 * 设计要点：
 * 1. 严格 TypeScript 契约（零 any），完整支持 lg(12列) / md(8列) / sm(4列) 独立断点记忆；
 * 2. 幂等迁移器 `migrateLayoutToV2`：无损升维 Phase 1 / 旧版 HomeDIYConfig 与回收站数据，
 *    同时把无效坐标自动纠偏、缺失断点按 lg 派生生成；
 * 3. 与 Phase 1 内容覆写（siteOrderByCategory / siteCategoryOverrides / pinnedSiteIdsByCategory）
 *    和回收站（trash）保持双向兼容，原始站点库 Catalog 始终只读不可变。
 */


/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export type WorkspaceBreakpointKey = 'lg' | 'md' | 'sm'
export type ActiveDragLayer = 'none' | 'block' | 'card' | 'resize' | 'marquee'
type LayoutBlockType = 'category' | 'search' | 'dock' | 'hotlist' | 'custom_group' | 'widget'
export type LayoutCompactType = 'vertical' | null
export type BlockHeightMode = 'auto' | 'fixed-scroll'
export type BlockCardVariant = 'capsule' | 'compact' | 'icon-only'
export type SiteCardSpan = '1x1' | '2x1' | '2x2'
type FolderCardSpan = '1x1' | '2x1'

export interface SiteQuickLink {
  label: string
  url: string
}

interface SiteItemNode {
  kind: 'site'
  /** 唯一节点 ID（默认可用 siteId） */
  id: string
  siteId: string
  span?: SiteCardSpan
  /** 2x1 / 2x2 可选直达子链（仅允许 http:// 与 https://） */
  customQuickLinks?: SiteQuickLink[]
}

export interface FolderItemNode {
  kind: 'folder'
  /** 如 "folder_<id>" */
  id: string
  title: string
  span?: FolderCardSpan
  /** 文件夹内有序站点 ID 列表 */
  siteIds: string[]
  accentColor?: string
}

export type BlockItemNode = SiteItemNode | FolderItemNode

export interface InlineCustomSiteMeta {
  title: string
  url: string
  icon?: string
  desc?: string
}

export interface SelectedDiyItem {
  blockId: string
  itemId: string
}

interface BlockStyleConfig {
  cardVariant?: BlockCardVariant
  innerCols?: number | 'auto'
  collapsed?: boolean
  accentColor?: string
}

export interface LayoutBlock {
  id: string
  type: LayoutBlockType
  refId?: string
  x: number
  y: number
  w: number
  h: number
  minW?: number
  maxW?: number
  minH?: number
  locked?: boolean
  heightMode?: BlockHeightMode
  style?: BlockStyleConfig
}

export interface BlockContentConfig {
  /** Phase 1 分类内卡片排序覆写 */
  siteOrder?: string[]
  /** Phase 3 异形卡与微型文件夹规范节点列表（向后兼容旧版 siteOrder） */
  itemOrder?: BlockItemNode[]
  /** 分类内置顶卡片 id */
  pinnedSiteIds?: string[]
  /** 区块内隐藏站点 id */
  hiddenSiteIds?: string[]
}

interface TrashedFolderSnapshot {
  containerId: string
  folder: FolderItemNode
  previousIndex?: number
}

interface TrashedItem {
  id: string
  type: LayoutBlockType | 'site' | 'subcategory' | 'module' | 'folder'
  title: string
  refId?: string
  deletedAt: number
  /** 软删除前在各断点的原始坐标，还原时优先原位恢复 */
  previousLayout?: Partial<Record<WorkspaceBreakpointKey, LayoutBlock>>
  /** 软删除文件夹时的完整结构快照，还原时恢复内部站点顺序 */
  folderSnapshot?: TrashedFolderSnapshot
}

export interface WorkspaceLayoutV2 {
  version: 2
  id: string
  name: string
  gridConfig: {
    columns: 12
    rowHeight: number
    gap: [number, number]
    compactType: LayoutCompactType
  }
  breakpoints: {
    lg: LayoutBlock[]
    md: LayoutBlock[]
    sm: LayoutBlock[]
  }
  blockOverrides: Record<string, BlockContentConfig>
  trash: TrashedItem[]
  /** 外部插件包导入时的轻量自定义站点兜底元数据（严格仅允许 http/https） */
  inlineCustomSites?: Record<string, InlineCustomSiteMeta>
}

export const WORKSPACE_GRID_COLS: Readonly<Record<WorkspaceBreakpointKey, number>> = {
  lg: 12,
  md: 8,
  sm: 4,
}

/**
 * 容器真实宽度断点（非 window.innerWidth）：
 * 桌面视口 1280px~1440px 扣除 240px 侧边栏与内边距后，主内容容器约 976px~1136px，
 * 因此 lg 阈值定在 960px 确保所有标准桌面端均命中 12 列画布；md=640px（8列）；sm=0（4列单列）。
 */
export const WORKSPACE_BREAKPOINT_PX: Readonly<Record<WorkspaceBreakpointKey, number>> = {
  lg: 960,
  md: 640,
  sm: 0,
}

export const DEFAULT_WORKSPACE_ROW_HEIGHT = 40
export const DEFAULT_WORKSPACE_GAP: [number, number] = [16, 16]

/** 根据父容器实测宽度返回断点（避免依赖 window.innerWidth 导致侧边栏展开/收起错位） */
export function resolveBreakpointForWidth(width: number): WorkspaceBreakpointKey {
  if (!Number.isFinite(width) || width < WORKSPACE_BREAKPOINT_PX.md) return 'sm'
  if (width < WORKSPACE_BREAKPOINT_PX.lg) return 'md'
  return 'lg'
}

// 取断点对应的网格列数
export function colsForBreakpoint(bp: WorkspaceBreakpointKey): number {
  return WORKSPACE_GRID_COLS[bp]
}

/** 区块类型对应的默认尺寸边界与推荐初始高度（按 rowHeight=40px 估算） */
export function defaultBoundsForBlockType(type: LayoutBlockType): {
  w: number
  h: number
  minW: number
  maxW: number
  minH: number
} {
  switch (type) {
    case 'search':
      return { w: 12, h: 2, minW: 4, maxW: 12, minH: 2 }
    case 'dock':
      return { w: 12, h: 2, minW: 4, maxW: 12, minH: 2 }
    case 'hotlist':
      return { w: 4, h: 6, minW: 4, maxW: 12, minH: 4 }
    case 'custom_group':
      return { w: 12, h: 6, minW: 4, maxW: 12, minH: 3 }
    case 'widget':
      return { w: 6, h: 5, minW: 4, maxW: 12, minH: 3 }
    case 'category':
    default:
      return { w: 12, h: 8, minW: 4, maxW: 12, minH: 3 }
  }
}

const VALID_BLOCK_TYPES = new Set<LayoutBlockType>([
  'category',
  'search',
  'dock',
  'hotlist',
  'custom_group',
  'widget',
])

const VALID_CARD_VARIANTS = new Set<BlockCardVariant>(['capsule', 'compact', 'icon-only'])
const VALID_SITE_SPANS = new Set<SiteCardSpan>(['1x1', '2x1', '2x2'])
const VALID_FOLDER_SPANS = new Set<FolderCardSpan>(['1x1', '2x1'])

/** Phase 3 安全红线：仅允许 http:// 与 https:// 绝对链接，杜绝 javascript: / data: XSS 注入 */
export function isSafeHttpUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 清洗站点自定义快捷链接：只留标签与安全 URL 齐全的条目，标签截断 48 字，最多 3 条；无有效条目返回 undefined。
 * @param raw 原始数据
 * @returns 清洗后的快捷链接或 undefined
 */
export function sanitizeQuickLinks(raw: unknown): SiteQuickLink[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: SiteQuickLink[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const label = typeof entry.label === 'string' ? entry.label.trim().slice(0, 48) : ''
    const url = typeof entry.url === 'string' ? entry.url.trim() : ''
    if (!label || !isSafeHttpUrl(url)) continue
    out.push({ label, url })
    if (out.length >= 3) break
  }
  return out.length > 0 ? out : undefined
}

/**
 * 清洗单个区块内容节点：字符串视为站点 id；文件夹节点须带有效站点列表与合法跨度；对象默认按站点节点处理。非法返回 null。
 * @param raw 原始数据
 * @returns 清洗后的内容节点或 null
 */
export function sanitizeBlockItemNode(raw: unknown): BlockItemNode | null {
  if (typeof raw === 'string') {
    const id = raw.trim()
    if (!id || id.length > 128) return null
    return { kind: 'site', id, siteId: id, span: '1x1' }
  }
  if (!isRecord(raw)) return null
  if (raw.kind === 'folder') {
    const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 128) : ''
    if (!id) return null
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 64) : '新建工具组'
    const rawSiteIds = Array.isArray(raw.siteIds) ? raw.siteIds : []
    const seen = new Set<string>()
    const siteIds: string[] = []
    for (const s of rawSiteIds) {
      if (typeof s === 'string' && s.trim() && s.length <= 128 && !seen.has(s.trim())) {
        seen.add(s.trim())
        siteIds.push(s.trim())
      }
    }
    if (siteIds.length === 0) return null
    const span: FolderCardSpan =
      typeof raw.span === 'string' && VALID_FOLDER_SPANS.has(raw.span as FolderCardSpan)
        ? (raw.span as FolderCardSpan)
        : '1x1'
    const node: FolderItemNode = { kind: 'folder', id, title, span, siteIds }
    if (typeof raw.accentColor === 'string' && raw.accentColor.trim().length > 0 && raw.accentColor.length <= 32) {
      node.accentColor = raw.accentColor.trim()
    }
    return node
  }
  // 默认按 site 节点处理（兼容旧对象）
  const siteId =
    typeof raw.siteId === 'string' && raw.siteId.trim()
      ? raw.siteId.trim().slice(0, 128)
      : typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim().slice(0, 128)
        : ''
  if (!siteId) return null
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 128) : siteId
  const span: SiteCardSpan =
    typeof raw.span === 'string' && VALID_SITE_SPANS.has(raw.span as SiteCardSpan)
      ? (raw.span as SiteCardSpan)
      : '1x1'
  const customQuickLinks = sanitizeQuickLinks(raw.customQuickLinks)
  const node: SiteItemNode = { kind: 'site', id, siteId, span }
  if (customQuickLinks) node.customQuickLinks = customQuickLinks
  return node
}

/**
 * 清洗区块内容节点列表：逐条清洗并按节点 id 与站点 id 去重，文件夹丢弃已在别处出现的站点，最多 500 条。
 * @param raw 原始数据
 * @returns 清洗后的内容节点列表
 */
export function sanitizeBlockItemNodes(raw: unknown): BlockItemNode[] {
  if (!Array.isArray(raw)) return []
  const seenNodeIds = new Set<string>()
  const seenSiteIds = new Set<string>()
  const out: BlockItemNode[] = []
  for (const entry of raw) {
    const clean = sanitizeBlockItemNode(entry)
    if (!clean || seenNodeIds.has(clean.id)) continue
    if (clean.kind === 'site') {
      if (seenSiteIds.has(clean.siteId)) continue
      seenSiteIds.add(clean.siteId)
      seenNodeIds.add(clean.id)
      out.push(clean)
    } else {
      const uniqueSites = clean.siteIds.filter((sid) => !seenSiteIds.has(sid))
      if (uniqueSites.length === 0) continue
      for (const sid of uniqueSites) seenSiteIds.add(sid)
      seenNodeIds.add(clean.id)
      out.push({ ...clean, siteIds: uniqueSites })
    }
    if (out.length >= 500) break
  }
  return out
}

/**
 * 清洗内联自定义站点元数据：只留标题与安全 URL 齐全的条目，图标须为安全 URL 或站内路径，最多 200 条。
 * @param raw 原始数据
 * @returns 清洗后的自定义站点表或 undefined
 */
export function sanitizeInlineCustomSites(raw: unknown): Record<string, InlineCustomSiteMeta> | undefined {
  if (!isRecord(raw)) return undefined
  const out: Record<string, InlineCustomSiteMeta> = {}
  let count = 0
  for (const [siteId, val] of Object.entries(raw)) {
    if (count >= 200) break
    const cleanId = siteId.trim()
    if (!cleanId || cleanId.length > 128 || !isRecord(val)) continue
    const title = typeof val.title === 'string' ? val.title.trim().slice(0, 120) : ''
    const url = typeof val.url === 'string' ? val.url.trim() : ''
    if (!title || !isSafeHttpUrl(url)) continue
    const meta: InlineCustomSiteMeta = { title, url }
    if (typeof val.icon === 'string' && val.icon.trim()) {
      const ic = val.icon.trim()
      if (isSafeHttpUrl(ic) || (ic.startsWith('/') && !ic.startsWith('//') && ic.length <= 256)) {
        meta.icon = ic
      }
    }
    if (typeof val.desc === 'string' && val.desc.trim()) {
      meta.desc = val.desc.trim().slice(0, 300)
    }
    setOwnRecordValue(out, cleanId, meta)
    count += 1
  }
  return count > 0 ? out : undefined
}

// 判断值是否为普通对象（非 null、非数组）
function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

// 整数夹取：非数值用回退值，取整后夹到 [min, max]
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

// 判断两个布局区块的矩形是否重叠
function rectsOverlap(a: LayoutBlock, b: LayoutBlock): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

// 清洗区块样式：只认合法卡片变体、内列数、折叠态与强调色，全空返回 undefined
function sanitizeBlockStyle(raw: unknown): BlockStyleConfig | undefined {
  if (!isRecord(raw)) return undefined
  const out: BlockStyleConfig = {}
  if (typeof raw.cardVariant === 'string' && VALID_CARD_VARIANTS.has(raw.cardVariant as BlockCardVariant)) {
    out.cardVariant = raw.cardVariant as BlockCardVariant
  }
  if (raw.innerCols === 'auto') {
    out.innerCols = 'auto'
  } else if (typeof raw.innerCols === 'number' && Number.isFinite(raw.innerCols)) {
    out.innerCols = clampInt(raw.innerCols, 1, 6, 3)
  }
  if (typeof raw.collapsed === 'boolean') {
    out.collapsed = raw.collapsed
  }
  if (typeof raw.accentColor === 'string' && raw.accentColor.trim().length > 0 && raw.accentColor.length <= 32) {
    out.accentColor = raw.accentColor.trim()
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * 清洗单个布局区块：类型非法默认 category，宽高位置按断点列数夹取并满足最小尺寸约束。
 * @param raw 原始数据
 * @param cols 当前断点列数
 * @returns 清洗后的布局区块或 null
 */
export function sanitizeSingleBlock(raw: unknown, cols: number): LayoutBlock | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!id || id.length > 128) return null
  const type: LayoutBlockType =
    typeof raw.type === 'string' && VALID_BLOCK_TYPES.has(raw.type as LayoutBlockType)
      ? (raw.type as LayoutBlockType)
      : 'category'
  const bounds = defaultBoundsForBlockType(type)
  const minW = clampInt(raw.minW, 1, cols, Math.min(bounds.minW, cols))
  const maxW = clampInt(raw.maxW, minW, cols, cols)
  const minH = clampInt(raw.minH, 2, 40, bounds.minH)
  const w = clampInt(raw.w, minW, maxW, Math.min(bounds.w, cols))
  const h = clampInt(raw.h, minH, 120, bounds.h)
  const x = clampInt(raw.x, 0, Math.max(0, cols - w), 0)
  const y = clampInt(raw.y, 0, 10000, 0)
  const heightMode: BlockHeightMode =
    raw.heightMode === 'fixed-scroll' ? 'fixed-scroll' : 'auto'
  const style = sanitizeBlockStyle(raw.style)

  const block: LayoutBlock = {
    id,
    type,
    x,
    y,
    w,
    h,
    minW,
    maxW,
    minH,
    heightMode,
  }
  if (typeof raw.refId === 'string' && raw.refId.trim()) {
    block.refId = raw.refId.trim().slice(0, 128)
  }
  if (raw.locked === true) {
    block.locked = true
  }
  if (style) {
    block.style = style
  }
  return block
}

/** 校验并清洗单个断点下的区块列表：去重、坐标钳制、消除碰撞重叠 */
export function sanitizeLayoutBlocks(rawBlocks: unknown, cols: number): LayoutBlock[] {
  if (!Array.isArray(rawBlocks)) return []
  const seen = new Set<string>()
  const placed: LayoutBlock[] = []

  for (const item of rawBlocks) {
    const clean = sanitizeSingleBlock(item, cols)
    if (!clean || seen.has(clean.id)) continue
    seen.add(clean.id)

    let guard = 0
    while (placed.some((existing) => rectsOverlap(existing, clean)) && guard < 2000) {
      clean.y += 1
      guard += 1
    }
    placed.push(clean)
  }

  return placed.sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x !== b.x ? a.x - b.x : a.id.localeCompare(b.id)))
}

/**
 * 由桌面端 lg(12列) 自动派生 md(8列) 或 sm(4列) 断点布局：
 * - sm(4列)：默认单列满宽（w: 4, x: 0）依次排布，保证窄屏零溢出；
 * - md(8列)：按 8/12 比例缩放列宽并就地消重，兼顾平板双列并排。
 */
export function deriveBreakpointFromLg(
  lgBlocks: readonly LayoutBlock[],
  targetBp: 'md' | 'sm',
): LayoutBlock[] {
  const cols = WORKSPACE_GRID_COLS[targetBp]
  const ordered = [...lgBlocks].sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x))
  const placed: LayoutBlock[] = []

  if (targetBp === 'sm') {
    let cursorY = 0
    for (const block of ordered) {
      const next: LayoutBlock = {
        ...block,
        x: 0,
        y: cursorY,
        w: cols,
        minW: cols,
        maxW: cols,
      }
      cursorY += next.h
      placed.push(next)
    }
    return placed
  }

  // md (8 cols): 比例映射并消除碰撞
  for (const block of ordered) {
    const scaledW = Math.min(cols, Math.max(4, Math.round((block.w / 12) * cols)))
    const scaledX = Math.min(cols - scaledW, Math.max(0, Math.round((block.x / 12) * cols)))
    const candidate: LayoutBlock = {
      ...block,
      x: scaledX,
      y: block.y,
      w: scaledW,
      minW: Math.min(block.minW ?? 4, cols),
      maxW: cols,
    }
    let guard = 0
    while (placed.some((existing) => rectsOverlap(existing, candidate)) && guard < 2000) {
      candidate.y += 1
      guard += 1
    }
    placed.push(candidate)
  }

  return placed.sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x))
}

interface LegacyPhase1LayoutInput {
  version?: number
  categoryOrder?: string[]
  pinnedCategoryIds?: string[]
  hiddenCategoryIds?: string[]
  collapsedCategoryIds?: string[]
  pinnedSiteIdsByCategory?: Record<string, string[]>
  siteOrderByCategory?: Record<string, string[]>
  /** 兼容早期 V1 布局快照字段 */
  customSiteOrders?: Record<string, string[]>
  hiddenSites?: string[]
  blockOverrides?: Record<string, { colSpan?: number; rowSpan?: number; order?: number }>
  customCategories?: Array<{ id: string; title: string }>
  workspaceLayoutV2?: unknown
}

interface MigrateToV2Options {
  /** 当前目录可见分类 id 列表（按默认顺序） */
  catalogCategoryIds?: string[]
  /** 现有回收站条目（来自 feature-mask-store 或历史 V2 trash） */
  legacyTrash?: Array<{
    id: string
    title: string
    level?: string
    deletedAt?: number
  }>
  /** 预设或工作区 ID/名称 */
  workspaceId?: string
  workspaceName?: string
}

// 把一期遗留布局（分类站点顺序、自定义顺序、置顶/隐藏）折成 v2 区块内容覆盖表
function buildBlockOverridesFromPhase1(
  legacy: LegacyPhase1LayoutInput,
  existingOverrides?: Record<string, BlockContentConfig>,
): Record<string, BlockContentConfig> {
  const out: Record<string, BlockContentConfig> = {}
  if (existingOverrides) {
    for (const [k, v] of Object.entries(existingOverrides)) {
      if (!isRecord(v)) continue
      const item: BlockContentConfig = {}
      if (Array.isArray(v.siteOrder)) {
        item.siteOrder = v.siteOrder.filter((s): s is string => typeof s === 'string' && s.length > 0)
      }
      if (Array.isArray(v.itemOrder)) {
        const cleanNodes = sanitizeBlockItemNodes(v.itemOrder)
        if (cleanNodes.length > 0) item.itemOrder = cleanNodes
      }
      if (Array.isArray(v.pinnedSiteIds)) {
        item.pinnedSiteIds = v.pinnedSiteIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
      }
      if (Array.isArray(v.hiddenSiteIds)) {
        item.hiddenSiteIds = v.hiddenSiteIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
      }
      if (Object.keys(item).length > 0) setOwnRecordValue(out, k, item)
    }
  }
  for (const [catId, order] of Object.entries(legacy.siteOrderByCategory || {})) {
    if (!Array.isArray(order) || order.length === 0) continue
    setOwnRecordValue(out, catId, { ...(Object.hasOwn(out, catId) ? out[catId] : {}), siteOrder: [...order] })
  }
  for (const [catId, order] of Object.entries(legacy.customSiteOrders || {})) {
    if (!Array.isArray(order) || order.length === 0) continue
    if (!(Object.hasOwn(out, catId) && out[catId]?.siteOrder)) {
      setOwnRecordValue(out, catId, { ...(Object.hasOwn(out, catId) ? out[catId] : {}), siteOrder: [...order] })
    }
  }
  for (const [catId, pinned] of Object.entries(legacy.pinnedSiteIdsByCategory || {})) {
    if (!Array.isArray(pinned) || pinned.length === 0) continue
    setOwnRecordValue(out, catId, { ...(Object.hasOwn(out, catId) ? out[catId] : {}), pinnedSiteIds: [...pinned] })
  }
  if (Array.isArray(legacy.hiddenSites) && legacy.hiddenSites.length > 0) {
    const cleanHidden = legacy.hiddenSites.filter((s): s is string => typeof s === 'string' && s.length > 0)
    if (cleanHidden.length > 0) {
      out.__global__ = { ...(out.__global__ || {}), hiddenSiteIds: cleanHidden }
    }
  }
  return out
}

// 清洗回收站条目：id 去重、类型非法默认 category、标题与删除时间补默认值，附带清理旧布局与文件夹快照
function sanitizeTrashedItems(raw: unknown): TrashedItem[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: TrashedItem[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.trim()) continue
    const id = entry.id.trim()
    if (seen.has(id)) continue
    seen.add(id)
    const rawType = typeof entry.type === 'string' ? entry.type : 'category'
    const validType: TrashedItem['type'] =
      VALID_BLOCK_TYPES.has(rawType as LayoutBlockType) ||
      rawType === 'site' ||
      rawType === 'subcategory' ||
      rawType === 'module' ||
      rawType === 'folder'
        ? (rawType as TrashedItem['type'])
        : 'category'
    const item: TrashedItem = {
      id,
      type: validType,
      title: typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim().slice(0, 128) : id,
      deletedAt: typeof entry.deletedAt === 'number' && Number.isFinite(entry.deletedAt) ? entry.deletedAt : Date.now(),
    }
    if (typeof entry.refId === 'string' && entry.refId.trim()) {
      item.refId = entry.refId.trim().slice(0, 128)
    }
    if (isRecord(entry.previousLayout)) {
      const prev: Partial<Record<WorkspaceBreakpointKey, LayoutBlock>> = {}
      for (const bp of ['lg', 'md', 'sm'] as const) {
        const cleaned = sanitizeSingleBlock(entry.previousLayout[bp], WORKSPACE_GRID_COLS[bp])
        if (cleaned) prev[bp] = cleaned
      }
      if (Object.keys(prev).length > 0) item.previousLayout = prev
    }
    if (isRecord(entry.folderSnapshot)) {
      const containerId =
        typeof entry.folderSnapshot.containerId === 'string' ? entry.folderSnapshot.containerId.trim().slice(0, 128) : ''
      const cleanFolder = sanitizeBlockItemNode(entry.folderSnapshot.folder)
      if (containerId && cleanFolder && cleanFolder.kind === 'folder') {
        item.folderSnapshot = {
          containerId,
          folder: cleanFolder,
          previousIndex:
            typeof entry.folderSnapshot.previousIndex === 'number' && Number.isFinite(entry.folderSnapshot.previousIndex)
              ? Math.max(0, Math.round(entry.folderSnapshot.previousIndex))
              : undefined,
        }
      }
    }
    out.push(item)
  }
  return out
}

/**
 * 幂等无损迁移器：Phase 1 / 旧版配置 / 已迁移 V2 对象 → 标准 `WorkspaceLayoutV2`。
 *
 * 特性：
 * - 重复执行 `migrateLayoutToV2(migrateLayoutToV2(x))` 结果严格一致（幂等）；
 * - 若输入已是合法 V2，原样保留各断点坐标并清洗异常值、补全缺失断点；
 * - 若输入是 Phase 1 配置，将既有分类顺序转为 lg 断点 `w: 12, x: 0` 依次排布，
 *   保留 Phase 1 预留的 `blockOverrides` 宽度/排序以及 `siteOrderByCategory` 与 `trash`。
 */
export function migrateLayoutToV2(
  input: unknown,
  options: MigrateToV2Options = {},
): WorkspaceLayoutV2 {
  const workspaceId = options.workspaceId || 'workspace-default'
  const workspaceName = options.workspaceName || '默认自由画布'
  const catalogIds = options.catalogCategoryIds || []

  // 情况 1：输入本身（或其 workspaceLayoutV2 字段）已是 V2
  const candidateV2 =
    isRecord(input) && input.version === 2 && isRecord(input.breakpoints)
      ? input
      : isRecord(input) && isRecord(input.workspaceLayoutV2) && input.workspaceLayoutV2.version === 2
        ? input.workspaceLayoutV2
        : null

  const legacyPhase1: LegacyPhase1LayoutInput = isRecord(input) ? (input as LegacyPhase1LayoutInput) : {}

  if (candidateV2) {
    const rawGrid = isRecord(candidateV2.gridConfig) ? candidateV2.gridConfig : {}
    const rowHeight = clampInt(rawGrid.rowHeight, 24, 96, DEFAULT_WORKSPACE_ROW_HEIGHT)
    const rawGap = Array.isArray(rawGrid.gap) ? rawGrid.gap : DEFAULT_WORKSPACE_GAP
    const gap: [number, number] = [
      clampInt(rawGap[0], 0, 48, DEFAULT_WORKSPACE_GAP[0]),
      clampInt(rawGap[1], 0, 48, DEFAULT_WORKSPACE_GAP[1]),
    ]
    const compactType: LayoutCompactType = rawGrid.compactType === null ? null : 'vertical'

    const rawBp = isRecord(candidateV2.breakpoints) ? candidateV2.breakpoints : {}
    const lg = sanitizeLayoutBlocks(rawBp.lg, WORKSPACE_GRID_COLS.lg)
    const rawMd = sanitizeLayoutBlocks(rawBp.md, WORKSPACE_GRID_COLS.md)
    const rawSm = sanitizeLayoutBlocks(rawBp.sm, WORKSPACE_GRID_COLS.sm)

    const md = rawMd.length > 0 ? rawMd : deriveBreakpointFromLg(lg, 'md')
    const sm = rawSm.length > 0 ? rawSm : deriveBreakpointFromLg(lg, 'sm')

    const existingOverrides = isRecord(candidateV2.blockOverrides)
      ? (candidateV2.blockOverrides as Record<string, BlockContentConfig>)
      : undefined
    const blockOverrides = buildBlockOverridesFromPhase1(legacyPhase1, existingOverrides)
    const trash = sanitizeTrashedItems(candidateV2.trash)
    const inlineCustomSites = sanitizeInlineCustomSites(candidateV2.inlineCustomSites)

    return {
      version: 2,
      id: typeof candidateV2.id === 'string' && candidateV2.id.trim() ? candidateV2.id.trim() : workspaceId,
      name: typeof candidateV2.name === 'string' && candidateV2.name.trim() ? candidateV2.name.trim() : workspaceName,
      gridConfig: {
        columns: 12,
        rowHeight,
        gap,
        compactType,
      },
      breakpoints: { lg, md, sm },
      blockOverrides,
      trash,
      ...(inlineCustomSites ? { inlineCustomSites } : {}),
    }
  }

  // 情况 2：从 Phase 1 / 旧版 HomeDIYConfig 升维
  const customIdSet = new Set((legacyPhase1.customCategories || []).map((c) => c.id))
  const hiddenSet = new Set(legacyPhase1.hiddenCategoryIds || [])
  const collapsedSet = new Set(legacyPhase1.collapsedCategoryIds || [])

  // 按 Phase 1 顺序合成全量分类序列：pinned → categoryOrder → customCategories → catalogIds
  const orderedIds: string[] = []
  // 向有序 id 列表追加一个未隐藏且未出现过的 id
  const pushUnique = (id: string) => {
    if (!id || hiddenSet.has(id) || orderedIds.includes(id)) return
    orderedIds.push(id)
  }
  for (const id of legacyPhase1.pinnedCategoryIds || []) pushUnique(id)
  for (const id of legacyPhase1.categoryOrder || []) pushUnique(id)
  for (const c of legacyPhase1.customCategories || []) pushUnique(c.id)
  for (const id of catalogIds) pushUnique(id)

  const lgBlocks: LayoutBlock[] = []
  let cursorY = 0
  for (const id of orderedIds) {
    const type: LayoutBlockType = customIdSet.has(id) ? 'custom_group' : 'category'
    const bounds = defaultBoundsForBlockType(type)
    const legacyOverride = legacyPhase1.blockOverrides && Object.hasOwn(legacyPhase1.blockOverrides, id) ? legacyPhase1.blockOverrides[id] : undefined
    const w = clampInt(legacyOverride?.colSpan, bounds.minW, 12, 12)
    const h = collapsedSet.has(id) ? 2 : clampInt(legacyOverride?.rowSpan ? legacyOverride.rowSpan * 4 : undefined, bounds.minH, 60, bounds.h)
    const block: LayoutBlock = {
      id,
      type,
      refId: id,
      x: 0,
      y: cursorY,
      w,
      h,
      minW: bounds.minW,
      maxW: bounds.maxW,
      minH: bounds.minH,
      heightMode: 'auto',
      ...(collapsedSet.has(id) ? { style: { collapsed: true } } : {}),
    }
    cursorY += block.h
    lgBlocks.push(block)
  }

  const lg = sanitizeLayoutBlocks(lgBlocks, WORKSPACE_GRID_COLS.lg)
  const md = deriveBreakpointFromLg(lg, 'md')
  const sm = deriveBreakpointFromLg(lg, 'sm')

  const trash: TrashedItem[] = (options.legacyTrash || []).map((t) => ({
    id: t.id,
    type:
      t.level === 'L3_SITE'
        ? 'site'
        : t.level === 'L2_SUBCATEGORY'
          ? 'subcategory'
          : t.level === 'L1_MODULE'
            ? 'module'
            : 'category',
    title: t.title,
    deletedAt: t.deletedAt ?? Date.now(),
  }))
  if (Array.isArray(legacyPhase1.hiddenSites)) {
    for (const siteId of legacyPhase1.hiddenSites) {
      if (typeof siteId === 'string' && siteId.trim() && !trash.some((t) => t.id === siteId)) {
        trash.push({
          id: siteId.trim(),
          type: 'site',
          title: siteId.trim(),
          deletedAt: Date.now(),
        })
      }
    }
  }

  return {
    version: 2,
    id: workspaceId,
    name: workspaceName,
    gridConfig: {
      columns: 12,
      rowHeight: DEFAULT_WORKSPACE_ROW_HEIGHT,
      gap: [...DEFAULT_WORKSPACE_GAP] as [number, number],
      compactType: 'vertical',
    },
    breakpoints: { lg, md, sm },
    blockOverrides: buildBlockOverridesFromPhase1(legacyPhase1),
    trash,
  }
}

export interface AvailableWorkspaceBlock {
  id: string
  type: LayoutBlockType
  refId?: string
  defaultW?: number
  defaultH?: number
}

/**
 * 将运行时的可用区块列表（分类 + 自定义分组 + 可选顶层小组件）与已保存的 V2 断点坐标对齐：
 * - 已保存区块保留用户的精确 (x, y, w, h, locked, heightMode, style)；
 * - 新出现的分类/自定义分组按顺序追加到底部（不破坏已有坐标）；
 * - 已删除或隐藏的区块从当前视图过滤。
 */
export function reconcileBreakpointBlocks(
  layout: WorkspaceLayoutV2,
  bp: WorkspaceBreakpointKey,
  available: readonly AvailableWorkspaceBlock[],
): LayoutBlock[] {
  const cols = WORKSPACE_GRID_COLS[bp]
  const availableMap = new Map<string, AvailableWorkspaceBlock>()
  for (const item of available) {
    if (!availableMap.has(item.id)) availableMap.set(item.id, item)
  }

  const sourceList =
    layout.breakpoints[bp].length > 0
      ? layout.breakpoints[bp]
      : bp === 'lg'
        ? []
        : deriveBreakpointFromLg(layout.breakpoints.lg, bp)

  const placed: LayoutBlock[] = []
  const seen = new Set<string>()

  for (const existing of sourceList) {
    const meta = availableMap.get(existing.id)
    if (!meta || seen.has(existing.id)) continue
    seen.add(existing.id)
    const bounds = defaultBoundsForBlockType(meta.type)
    const minW = Math.min(existing.minW ?? bounds.minW, cols)
    const w = Math.min(cols, Math.max(minW, existing.w))
    const x = Math.min(Math.max(0, existing.x), Math.max(0, cols - w))
    placed.push({
      ...existing,
      type: meta.type,
      refId: meta.refId ?? existing.refId,
      w,
      x,
      minW,
      maxW: cols,
      minH: existing.minH ?? bounds.minH,
    })
  }

  let maxBottom = placed.reduce((max, b) => Math.max(max, b.y + b.h), 0)
  for (const meta of available) {
    if (seen.has(meta.id)) continue
    seen.add(meta.id)
    const bounds = defaultBoundsForBlockType(meta.type)
    const defaultW = bp === 'sm' ? cols : Math.min(cols, meta.defaultW ?? bounds.w)
    const block: LayoutBlock = {
      id: meta.id,
      type: meta.type,
      refId: meta.refId ?? meta.id,
      x: 0,
      y: maxBottom,
      w: defaultW,
      h: meta.defaultH ?? bounds.h,
      minW: bp === 'sm' ? cols : Math.min(bounds.minW, cols),
      maxW: cols,
      minH: bounds.minH,
      heightMode: 'auto',
    }
    maxBottom += block.h
    placed.push(block)
  }

  return sanitizeLayoutBlocks(placed, cols)
}

/** RGL onDragStop / onResizeStop 返回项的最小结构 */
export interface RglCommittedItem {
  i: string
  x: number
  y: number
  w: number
  h: number
}

/**
 * 将 RGL 回调的新坐标写入指定断点（仅改动该断点，严格隔离 lg / md / sm）：
 * 若坐标与旧值完全一致返回 null，调用方据此跳过撤销栈提交，避免脏 Patch。
 */
export function applyRglCommitToLayout(
  layout: WorkspaceLayoutV2,
  bp: WorkspaceBreakpointKey,
  committed: readonly RglCommittedItem[],
  available: readonly AvailableWorkspaceBlock[],
  options: { markFixedScrollForId?: string } = {},
): WorkspaceLayoutV2 | null {
  const cols = WORKSPACE_GRID_COLS[bp]
  const currentBlocks = reconcileBreakpointBlocks(layout, bp, available)
  const commitMap = new Map<string, RglCommittedItem>()
  for (const item of committed) {
    commitMap.set(item.i, item)
  }

  let changed = false
  const nextBlocks = currentBlocks.map((block) => {
    const nextPos = commitMap.get(block.id)
    if (!nextPos) return block
    const w = clampInt(nextPos.w, block.minW ?? Math.min(4, cols), cols, block.w)
    const h = clampInt(nextPos.h, block.minH ?? 2, 120, block.h)
    const x = clampInt(nextPos.x, 0, Math.max(0, cols - w), block.x)
    const y = clampInt(nextPos.y, 0, 10000, block.y)
    const heightMode: BlockHeightMode =
      options.markFixedScrollForId === block.id && h !== block.h
        ? 'fixed-scroll'
        : block.heightMode ?? 'auto'
    if (
      x === block.x &&
      y === block.y &&
      w === block.w &&
      h === block.h &&
      heightMode === (block.heightMode ?? 'auto')
    ) {
      return block
    }
    changed = true
    return { ...block, x, y, w, h, heightMode }
  })

  if (!changed) return null

  const cleanedBp = sanitizeLayoutBlocks(nextBlocks, cols)
  return {
    ...layout,
    breakpoints: {
      ...layout.breakpoints,
      [bp]: cleanedBp,
    },
  }
}

export interface BlockUpdatePatch {
  w?: number
  h?: number
  x?: number
  y?: number
  locked?: boolean
  heightMode?: BlockHeightMode
  style?: Partial<BlockStyleConfig>
}

/**
 * 2D 紧凑并排吸附重排（Auto Side-by-Side Shelf-Packing）：
 * 在自动吸附（compactType === 'vertical'）模式下，按视觉顺序把未锁定的区块
 * 尽量填进上方最左的可用空槽（例如两个 6/12 区块自动吸附为同排 x=0 与 x=6，
 * 三个 4/12 自动并排 x=0, 4, 8），彻底消除缩窄列宽后右侧半屏长期留白的痛点。
 */
export function packBlocksSideBySide(
  blocks: readonly LayoutBlock[],
  cols: number,
): LayoutBlock[] {
  const ordered = [...blocks].sort((a, b) =>
    a.y !== b.y ? a.y - b.y : a.x !== b.x ? a.x - b.x : a.id.localeCompare(b.id),
  )
  const placed: LayoutBlock[] = []

  // 先固定已锁定的区块
  for (const b of ordered) {
    if (b.locked) {
      placed.push({ ...b })
    }
  }

  for (const b of ordered) {
    if (b.locked) continue
    const w = Math.min(cols, Math.max(1, b.w))
    const h = Math.max(1, b.h)
    const candidateYSet = new Set<number>([0])
    for (const p of placed) {
      candidateYSet.add(p.y)
      candidateYSet.add(p.y + p.h)
    }
    const candidateYs = Array.from(candidateYSet).sort((a, bY) => a - bY)

    let found: { x: number; y: number } | null = null
    for (const cy of candidateYs) {
      for (let cx = 0; cx <= cols - w; cx += 1) {
        const probe: LayoutBlock = { ...b, x: cx, y: cy, w, h }
        if (!placed.some((existing) => rectsOverlap(existing, probe))) {
          found = { x: cx, y: cy }
          break
        }
      }
      if (found) break
    }
    if (!found) {
      const maxBottom = placed.reduce((m, p) => Math.max(m, p.y + p.h), 0)
      found = { x: 0, y: maxBottom }
    }
    placed.push({ ...b, x: found.x, y: found.y, w, h })
  }

  return placed.sort((a, b) =>
    a.y !== b.y ? a.y - b.y : a.x !== b.x ? a.x - b.x : a.id.localeCompare(b.id),
  )
}

/**
 * 大纲全景模式拖拽提交：
 * 大纲态下所有区块视觉压缩为 h=2；松手时按大纲新排布的视觉行序（y 升序、x 升序）
 * 重建真实展开高度的零重叠坐标，保留同排左右并排关系；若视觉顺序与坐标无实质变化
 * 返回 null，避免产生无效撤销栈记录。
 */
export function applyOutlineDragCommitToLayout(
  layout: WorkspaceLayoutV2,
  bp: WorkspaceBreakpointKey,
  committedOutline: readonly RglCommittedItem[],
  available: readonly AvailableWorkspaceBlock[],
): WorkspaceLayoutV2 | null {
  const cols = WORKSPACE_GRID_COLS[bp]
  const currentBlocks = reconcileBreakpointBlocks(layout, bp, available)
  const blockMap = new Map<string, LayoutBlock>()
  for (const b of currentBlocks) blockMap.set(b.id, b)

  const sortedOutline = [...committedOutline]
    .filter((item) => blockMap.has(item.i))
    .sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x !== b.x ? a.x - b.x : a.i.localeCompare(b.i)))

  if (sortedOutline.length === 0) return null

  // 按大纲态 y 分组还原真实展开行高，同 y 组内保持并排同行
  const rowGroups: RglCommittedItem[][] = []
  for (const item of sortedOutline) {
    const lastGroup = rowGroups[rowGroups.length - 1]
    if (lastGroup && lastGroup[0] && lastGroup[0].y === item.y) {
      lastGroup.push(item)
    } else {
      rowGroups.push([item])
    }
  }

  const rebuilt: LayoutBlock[] = []
  let cursorY = 0
  const seen = new Set<string>()
  for (const group of rowGroups) {
    let rowMaxH = 0
    for (const item of group) {
      const orig = blockMap.get(item.i)
      if (!orig || seen.has(orig.id)) continue
      seen.add(orig.id)
      const w = clampInt(item.w, orig.minW ?? Math.min(4, cols), cols, orig.w)
      const x = clampInt(item.x, 0, Math.max(0, cols - w), orig.x)
      rebuilt.push({ ...orig, x, y: cursorY, w, h: orig.h })
      rowMaxH = Math.max(rowMaxH, orig.h)
    }
    cursorY += rowMaxH
  }
  for (const orig of currentBlocks) {
    if (!seen.has(orig.id)) {
      rebuilt.push({ ...orig, y: cursorY })
      cursorY += orig.h
    }
  }

  const cleanedBp = sanitizeLayoutBlocks(rebuilt, cols)
  const unchanged =
    cleanedBp.length === currentBlocks.length &&
    cleanedBp.every((b, idx) => {
      const prev = currentBlocks[idx]
      return prev && b.id === prev.id && b.x === prev.x && b.w === prev.w && b.y === prev.y
    })
  if (unchanged) return null

  return {
    ...layout,
    breakpoints: {
      ...layout.breakpoints,
      [bp]: cleanedBp,
    },
  }
}

/** 批量同步多个区块的自适应内容高度（单次原子更新，不触发级联重渲染） */
export function batchSyncAutoHeightsInLayout(
  layout: WorkspaceLayoutV2,
  bp: WorkspaceBreakpointKey,
  updates: ReadonlyArray<{ blockId: string; nextH: number }>,
  available: readonly AvailableWorkspaceBlock[],
): WorkspaceLayoutV2 | null {
  if (updates.length === 0) return null
  const cols = WORKSPACE_GRID_COLS[bp]
  const currentBlocks = reconcileBreakpointBlocks(layout, bp, available)
  const updateMap = new Map<string, number>()
  for (const u of updates) updateMap.set(u.blockId, u.nextH)

  let changed = false
  const nextBlocks = currentBlocks.map((block) => {
    const nextH = updateMap.get(block.id)
    if (nextH === undefined || block.heightMode === 'fixed-scroll') return block
    const clampedH = clampInt(nextH, block.minH ?? 2, 120, block.h)
    if (clampedH === block.h) return block
    changed = true
    return { ...block, h: clampedH }
  })
  if (!changed) return null

  const packed = packBlocksSideBySide(nextBlocks, cols)

  return {
    ...layout,
    breakpoints: {
      ...layout.breakpoints,
      [bp]: packed,
    },
  }
}

/** 根据新的分类次序同步重排 V2 布局各断点，确保左侧边栏与主画布永远同源一致 */
export function syncLayoutWithCategoryOrder(
  layout: WorkspaceLayoutV2,
  orderedCategoryIds: readonly string[],
  collapsedCategoryIds?: readonly string[],
): WorkspaceLayoutV2 {
  const rankMap = new Map<string, number>()
  orderedCategoryIds.forEach((id, idx) => rankMap.set(id, idx))
  const collapsedSet = collapsedCategoryIds ? new Set(collapsedCategoryIds) : null

  const reorderBp = (blocks: readonly LayoutBlock[], cols: number): LayoutBlock[] => {
    const fixedWidgets = blocks.filter((b) => b.type !== 'category' && b.type !== 'custom_group')
    const catBlocks = blocks.filter((b) => b.type === 'category' || b.type === 'custom_group')
    catBlocks.sort((a, b) => {
      const ra = rankMap.get(a.id) ?? Number.MAX_SAFE_INTEGER
      const rb = rankMap.get(b.id) ?? Number.MAX_SAFE_INTEGER
      if (ra !== rb) return ra - rb
      return a.y !== b.y ? a.y - b.y : a.x - b.x
    })
    const combined = [...fixedWidgets, ...catBlocks].map((b, idx) => {
      const nextStyle =
        collapsedSet && (b.type === 'category' || b.type === 'custom_group')
          ? sanitizeBlockStyle({ ...(b.style || {}), collapsed: collapsedSet.has(b.id) })
          : b.style
      return {
        ...b,
        y: idx * 8,
        ...(nextStyle ? { style: nextStyle } : {}),
      }
    })
    return packBlocksSideBySide(combined, cols)
  }

  const nextLg = reorderBp(layout.breakpoints.lg, WORKSPACE_GRID_COLS.lg)
  const nextMd = layout.breakpoints.md.length > 0 ? reorderBp(layout.breakpoints.md, WORKSPACE_GRID_COLS.md) : deriveBreakpointFromLg(nextLg, 'md')
  const nextSm = layout.breakpoints.sm.length > 0 ? reorderBp(layout.breakpoints.sm, WORKSPACE_GRID_COLS.sm) : deriveBreakpointFromLg(nextLg, 'sm')

  return {
    ...layout,
    breakpoints: {
      lg: nextLg,
      md: nextMd,
      sm: nextSm,
    },
  }
}

/** 更新指定断点下单个区块的属性（快捷列宽 / 高度模式 / 卡片形态 / 锁定 / 折叠） */
export function updateBlockInLayout(
  layout: WorkspaceLayoutV2,
  bp: WorkspaceBreakpointKey,
  blockId: string,
  patch: BlockUpdatePatch,
  available: readonly AvailableWorkspaceBlock[],
): WorkspaceLayoutV2 | null {
  const cols = WORKSPACE_GRID_COLS[bp]
  const currentBlocks = reconcileBreakpointBlocks(layout, bp, available)
  let changed = false

  const nextBlocks = currentBlocks.map((block) => {
    if (block.id !== blockId) return block
    const minW = block.minW ?? Math.min(4, cols)
    const nextW = patch.w !== undefined ? clampInt(patch.w, minW, cols, block.w) : block.w
    const nextX =
      patch.x !== undefined
        ? clampInt(patch.x, 0, Math.max(0, cols - nextW), block.x)
        : Math.min(block.x, Math.max(0, cols - nextW))
    const nextY = patch.y !== undefined ? clampInt(patch.y, 0, 10000, block.y) : block.y
    const nextH = patch.h !== undefined ? clampInt(patch.h, block.minH ?? 2, 120, block.h) : block.h
    const nextLocked = patch.locked !== undefined ? patch.locked : block.locked
    const nextHeightMode = patch.heightMode !== undefined ? patch.heightMode : block.heightMode ?? 'auto'
    const nextStyle =
      patch.style !== undefined
        ? sanitizeBlockStyle({ ...(block.style || {}), ...patch.style })
        : block.style

    const nextBlock: LayoutBlock = {
      ...block,
      x: nextX,
      y: nextY,
      w: nextW,
      h: nextH,
      heightMode: nextHeightMode,
      ...(nextLocked ? { locked: true } : {}),
      ...(nextStyle ? { style: nextStyle } : {}),
    }
    if (!nextLocked) delete nextBlock.locked
    if (!nextStyle) delete nextBlock.style

    if (JSON.stringify(nextBlock) === JSON.stringify(block)) return block
    changed = true
    return nextBlock
  })

  if (!changed) return null

  // 通过快捷按钮或检查器调整列宽（w）时，自动将可容纳的相邻区块左右并排吸附，彻底消除右半屏留白
  const shouldAutoPack =
    patch.w !== undefined &&
    patch.x === undefined &&
    patch.y === undefined
  const resolvedBp = shouldAutoPack
    ? packBlocksSideBySide(nextBlocks, cols)
    : sanitizeLayoutBlocks(nextBlocks, cols)

  return {
    ...layout,
    breakpoints: {
      ...layout.breakpoints,
      [bp]: resolvedBp,
    },
  }
}

/**
 * 软删除区块到 V2 回收站，记录它在 lg/md/sm 三个断点上的完整坐标，
 * 还原时可精准尝试原位恢复。
 */
export function trashBlockInLayout(
  layout: WorkspaceLayoutV2,
  blockId: string,
  title: string,
  available: readonly AvailableWorkspaceBlock[],
): WorkspaceLayoutV2 {
  const previousLayout: Partial<Record<WorkspaceBreakpointKey, LayoutBlock>> = {}
  const nextBreakpoints: WorkspaceLayoutV2['breakpoints'] = {
    lg: [],
    md: [],
    sm: [],
  }
  let blockType: LayoutBlockType = 'category'

  for (const bp of ['lg', 'md', 'sm'] as const) {
    const list = reconcileBreakpointBlocks(layout, bp, available)
    for (const b of list) {
      if (b.id === blockId) {
        previousLayout[bp] = b
        blockType = b.type
      } else {
        nextBreakpoints[bp].push(b)
      }
    }
  }

  const nextTrash: TrashedItem[] = [
    {
      id: blockId,
      type: blockType,
      title,
      refId: blockId,
      deletedAt: Date.now(),
      previousLayout,
    },
    ...layout.trash.filter((item) => item.id !== blockId),
  ]

  return {
    ...layout,
    breakpoints: nextBreakpoints,
    trash: nextTrash,
  }
}

/** 从 V2 回收站还原区块，优先按原 (x, y, w, h) 坐标原位插入（碰撞时向下顺延） */
export function restoreBlockInLayout(
  layout: WorkspaceLayoutV2,
  blockId: string,
): WorkspaceLayoutV2 {
  const target = layout.trash.find((item) => item.id === blockId)
  if (!target) return layout

  const nextBreakpoints: WorkspaceLayoutV2['breakpoints'] = {
    lg: [...layout.breakpoints.lg],
    md: [...layout.breakpoints.md],
    sm: [...layout.breakpoints.sm],
  }

  if (target.previousLayout) {
    for (const bp of ['lg', 'md', 'sm'] as const) {
      const saved = target.previousLayout[bp]
      if (saved && !nextBreakpoints[bp].some((b) => b.id === blockId)) {
        nextBreakpoints[bp] = sanitizeLayoutBlocks([...nextBreakpoints[bp], saved], WORKSPACE_GRID_COLS[bp])
      }
    }
  }

  return {
    ...layout,
    breakpoints: nextBreakpoints,
    trash: layout.trash.filter((item) => item.id !== blockId),
  }
}

/** 由内容真实像素高度换算 RGL 行数 h（用于 heightMode: 'auto'） */
export function computeAutoRowsForHeight(
  contentHeightPx: number,
  rowHeight: number = DEFAULT_WORKSPACE_ROW_HEIGHT,
  gapY: number = DEFAULT_WORKSPACE_GAP[1],
  minH: number = 3,
): number {
  if (!Number.isFinite(contentHeightPx) || contentHeightPx <= 0) return minH
  // RGL 高度公式：height = rowHeight * h + gapY * (h - 1) => h = ceil((height + gapY) / (rowHeight + gapY))
  const rows = Math.ceil((contentHeightPx + gapY) / (rowHeight + gapY))
  return Math.min(120, Math.max(minH, rows))
}

/* ============================================================================
 * Phase 3：Bento 异形卡（1x1 / 2x1 / 2x2）、微型文件夹与批处理纯状态操作引擎
 * ============================================================================ */

export interface SynthesizedInlineSite {
  id: string
  title: string
  href: string
  icon?: string
  description?: string
}

/**
 * 兜底合成展开（纯函数）：布局包引用了 inlineCustomSites 且本分类未含该站点时，
 * 合成站点条目并追加到展示 ID 列表。hasOwn+字符串校验防原型键
 * （constructor/toString 等）合成 title/href 全 undefined 的幻影卡片。
 */
export function expandInlineSiteIds(
  knownSiteIds: ReadonlySet<string>,
  displayedIds: readonly string[],
  override: BlockContentConfig | undefined,
  inlineMap: Record<string, InlineCustomSiteMeta> | undefined,
): { allIds: string[]; synthesized: SynthesizedInlineSite[] } {
  const allIds = [...displayedIds]
  const synthesized: SynthesizedInlineSite[] = []
  if (inlineMap && override?.itemOrder) {
    for (const n of override.itemOrder) {
      const ids = n.kind === 'site' ? [n.siteId] : n.siteIds
      for (const sid of ids) {
        const meta = Object.hasOwn(inlineMap, sid) ? inlineMap[sid] : undefined
        if (!knownSiteIds.has(sid) && meta && typeof meta.title === 'string' && typeof meta.url === 'string') {
          synthesized.push({ id: sid, title: meta.title, href: meta.url, icon: meta.icon, description: meta.desc })
          if (!allIds.includes(sid)) allIds.push(sid)
        }
      }
    }
  }
  return { allIds, synthesized }
}

/** 生成稳定的微型文件夹 ID */
export function createFolderNodeId(): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `folder_${Date.now().toString(36)}_${rand}`
}

/**
 * 将区块的 `BlockContentConfig` 与当前可见站点列表规范化为统一的 `BlockItemNode[]`：
 * - 优先消费 `itemOrder`（保留异形卡 `span`、`customQuickLinks` 与 `folder` 节点）；
 * - 若有已移入回收站的文件夹，其子站点从外层隐身，还原时完整复原；
 * - 尚未出现在 `itemOrder` 中的新站点按当前 `displayedSiteIds` 顺序追加为 `1x1` 节点；
 * - 文件夹中已不存在于 `availableSiteIds` 的站点安全过滤；若过滤后文件夹空则剔除。
 */
export function resolveBlockItemNodes(
  override: BlockContentConfig | undefined,
  displayedSiteIds: readonly string[],
  hiddenFolderSiteIds?: ReadonlySet<string>,
): BlockItemNode[] {
  const availableSet = new Set(displayedSiteIds)
  const usedSiteIds = new Set<string>()
  const out: BlockItemNode[] = []

  const seedNodes: BlockItemNode[] =
    override?.itemOrder && override.itemOrder.length > 0
      ? override.itemOrder
      : (override?.siteOrder || []).map((sid) => ({ kind: 'site', id: sid, siteId: sid, span: '1x1' }))

  for (const node of seedNodes) {
    if (node.kind === 'folder') {
      const validIds = node.siteIds.filter(
        (sid) => availableSet.has(sid) && !usedSiteIds.has(sid) && !hiddenFolderSiteIds?.has(sid),
      )
      if (validIds.length === 0) continue
      for (const sid of validIds) usedSiteIds.add(sid)
      out.push({ ...node, siteIds: validIds })
    } else {
      if (!availableSet.has(node.siteId) || usedSiteIds.has(node.siteId) || hiddenFolderSiteIds?.has(node.siteId)) {
        continue
      }
      usedSiteIds.add(node.siteId)
      out.push({
        kind: 'site',
        id: node.id || node.siteId,
        siteId: node.siteId,
        span: node.span ?? '1x1',
        ...(node.customQuickLinks ? { customQuickLinks: node.customQuickLinks } : {}),
      })
    }
  }

  for (const sid of displayedSiteIds) {
    if (usedSiteIds.has(sid) || hiddenFolderSiteIds?.has(sid)) continue
    usedSiteIds.add(sid)
    out.push({ kind: 'site', id: sid, siteId: sid, span: '1x1' })
  }

  return out
}

/** 收集当前回收站中被软删除文件夹占用的全部站点 ID（避免它们在外层重复出现） */
export function collectTrashedFolderSiteIds(layout: WorkspaceLayoutV2 | undefined): Set<string> {
  const set = new Set<string>()
  if (!layout?.trash) return set
  for (const t of layout.trash) {
    if (t.type === 'folder' && t.folderSnapshot?.folder?.siteIds) {
      for (const sid of t.folderSnapshot.folder.siteIds) set.add(sid)
    }
  }
  return set
}

/** 将 `BlockItemNode[]` 展平为兼容 Phase 1 的 `siteOrder: string[]` */
export function flattenItemNodesToSiteOrder(nodes: readonly BlockItemNode[]): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (n.kind === 'site') out.push(n.siteId)
    else out.push(...n.siteIds)
  }
  return out
}

/** 辅助：从任意容器的 `itemOrder` 中彻底剥离指定站点 ID（含文件夹内自动解散 <=1 检查） */
function removeSiteIdsFromNodes(
  nodes: readonly BlockItemNode[],
  removeSet: ReadonlySet<string>,
): BlockItemNode[] {
  const next: BlockItemNode[] = []
  for (const node of nodes) {
    if (node.kind === 'site') {
      if (!removeSet.has(node.siteId)) next.push(node)
    } else {
      const remaining = node.siteIds.filter((sid) => !removeSet.has(sid))
      if (remaining.length >= 2) {
        next.push({ ...node, siteIds: remaining })
      } else if (remaining.length === 1) {
        // 文件夹内剩余 <= 1 张卡时自动解散还原为普通站点卡
        next.push({ kind: 'site', id: remaining[0], siteId: remaining[0], span: '1x1' })
      }
    }
  }
  return next
}

/** 修改单张站点卡片的 Bento 尺寸（1x1 / 2x1 / 2x2） */
export function setSiteSpanInLayout(
  layout: WorkspaceLayoutV2,
  containerId: string,
  siteId: string,
  span: SiteCardSpan,
  displayedSiteIds: readonly string[],
): WorkspaceLayoutV2 | null {
  if (!containerId || !siteId) return null
  const prevOverride = layout.blockOverrides[containerId]
  const nodes = resolveBlockItemNodes(prevOverride, displayedSiteIds)
  let changed = false
  const nextNodes = nodes.map((node) => {
    if (node.kind === 'site' && node.siteId === siteId) {
      if ((node.span ?? '1x1') === span) return node
      changed = true
      return { ...node, span }
    }
    return node
  })
  if (!changed) return null
  return {
    ...layout,
    blockOverrides: {
      ...layout.blockOverrides,
      [containerId]: {
        ...(prevOverride || {}),
        itemOrder: nextNodes,
        siteOrder: flattenItemNodesToSiteOrder(nextNodes),
      },
    },
  }
}

/** 更新某容器内 `BlockItemNode` 的顺序（兼容异形卡与文件夹混排） */
export function reorderBlockItemNodesInLayout(
  layout: WorkspaceLayoutV2,
  containerId: string,
  orderedNodeIds: readonly string[],
  displayedSiteIds: readonly string[],
): WorkspaceLayoutV2 | null {
  if (!containerId || orderedNodeIds.length === 0) return null
  const prevOverride = layout.blockOverrides[containerId]
  const currentNodes = resolveBlockItemNodes(prevOverride, displayedSiteIds)
  const byId = new Map<string, BlockItemNode>()
  for (const n of currentNodes) byId.set(n.id, n)

  const reordered: BlockItemNode[] = []
  const seen = new Set<string>()
  for (const id of orderedNodeIds) {
    const hit = byId.get(id)
    if (hit && !seen.has(hit.id)) {
      seen.add(hit.id)
      reordered.push(hit)
    }
  }
  for (const n of currentNodes) {
    if (!seen.has(n.id)) reordered.push(n)
  }

  const unchanged =
    reordered.length === currentNodes.length &&
    reordered.every((n, i) => n.id === currentNodes[i]?.id)
  if (unchanged) return null

  return {
    ...layout,
    blockOverrides: {
      ...layout.blockOverrides,
      [containerId]: {
        ...(prevOverride || {}),
        itemOrder: reordered,
        siteOrder: flattenItemNodesToSiteOrder(reordered),
      },
    },
  }
}

/**
 * 拖拽悬停合并为微型文件夹 / 移入已有文件夹（原子操作）：
 * - 卡片 + 卡片 → 在目标位置生成新 `kind: 'folder'`（默认标题可由共同标签派生或「新建工具组」）；
 * - 卡片 + 文件夹 → 追加进目标文件夹的 `siteIds`；
 * - 严禁文件夹合入文件夹（仅支持一级文件夹）。
 */
export function mergeSiteIntoTargetInLayout(
  layout: WorkspaceLayoutV2,
  params: {
    sourceSiteId: string
    sourceContainerId: string
    targetContainerId: string
    targetNodeId: string
    sourceDisplayedIds: readonly string[]
    targetDisplayedIds: readonly string[]
    defaultFolderTitle?: string
    folderId?: string
  },
): { layout: WorkspaceLayoutV2; folderId: string; created: boolean } | null {
  const {
    sourceSiteId,
    sourceContainerId,
    targetContainerId,
    targetNodeId,
    sourceDisplayedIds,
    targetDisplayedIds,
    defaultFolderTitle = '新建工具组',
    folderId = createFolderNodeId(),
  } = params
  if (!sourceSiteId || !targetContainerId || !targetNodeId) return null

  const sameContainer = sourceContainerId === targetContainerId
  const targetOverride = layout.blockOverrides[targetContainerId]
  const targetNodes = resolveBlockItemNodes(targetOverride, targetDisplayedIds)

  const targetNode = targetNodes.find((n) => n.id === targetNodeId || (n.kind === 'site' && n.siteId === targetNodeId))
  if (!targetNode) return null
  if (targetNode.kind === 'site' && targetNode.siteId === sourceSiteId) return null
  if (targetNode.kind === 'folder' && targetNode.siteIds.includes(sourceSiteId)) return null

  const nextOverrides: Record<string, BlockContentConfig> = { ...layout.blockOverrides }

  // 跨容器合并时先从源容器移除源卡片
  if (!sameContainer && sourceContainerId) {
    const srcOverride = layout.blockOverrides[sourceContainerId]
    const srcNodes = resolveBlockItemNodes(srcOverride, sourceDisplayedIds)
    const cleanedSrc = removeSiteIdsFromNodes(srcNodes, new Set([sourceSiteId]))
    setOwnRecordValue(nextOverrides, sourceContainerId, {
      ...(srcOverride || {}),
      itemOrder: cleanedSrc,
      siteOrder: flattenItemNodesToSiteOrder(cleanedSrc),
    })
  }

  let resolvedFolderId = folderId
  let created = false

  // 从目标容器移除源卡片（同容器时），同时把目标节点替换为文件夹或追加站点
  const nextTargetNodes: BlockItemNode[] = []
  for (const node of targetNodes) {
    if (sameContainer && node.kind === 'site' && node.siteId === sourceSiteId) {
      continue
    }
    if (node.id === targetNode.id) {
      if (node.kind === 'folder') {
        resolvedFolderId = node.id
        created = false
        nextTargetNodes.push({
          ...node,
          siteIds: [...node.siteIds, sourceSiteId],
        })
      } else {
        created = true
        nextTargetNodes.push({
          kind: 'folder',
          id: resolvedFolderId,
          title: defaultFolderTitle.trim().slice(0, 64) || '新建工具组',
          span: '1x1',
          siteIds: [node.siteId, sourceSiteId],
        })
      }
    } else if (sameContainer && node.kind === 'folder' && node.siteIds.includes(sourceSiteId)) {
      const rem = node.siteIds.filter((s) => s !== sourceSiteId)
      if (rem.length >= 2) nextTargetNodes.push({ ...node, siteIds: rem })
      else if (rem.length === 1) nextTargetNodes.push({ kind: 'site', id: rem[0], siteId: rem[0], span: '1x1' })
    } else {
      nextTargetNodes.push(node)
    }
  }

  setOwnRecordValue(nextOverrides, targetContainerId, {
    ...(targetOverride || {}),
    itemOrder: nextTargetNodes,
    siteOrder: flattenItemNodesToSiteOrder(nextTargetNodes),
  })

  return {
    layout: {
      ...layout,
      blockOverrides: nextOverrides,
    },
    folderId: resolvedFolderId,
    created,
  }
}

/** 批量打包多张选中站点为单个微型文件夹（落位于首个选中项处） */
export function packSitesToFolderInLayout(
  layout: WorkspaceLayoutV2,
  params: {
    targetContainerId: string
    siteIds: readonly string[]
    sourceContainerMap: ReadonlyMap<string, { containerId: string; displayedIds: readonly string[] }>
    targetDisplayedIds: readonly string[]
    title?: string
    folderId?: string
  },
): { layout: WorkspaceLayoutV2; folderId: string } | null {
  const uniqueIds = Array.from(new Set(params.siteIds.filter(Boolean)))
  if (uniqueIds.length < 2 || !params.targetContainerId) return null

  const removeSet = new Set(uniqueIds)
  const folderId = params.folderId ?? createFolderNodeId()
  const folderNode: FolderItemNode = {
    kind: 'folder',
    id: folderId,
    title: (params.title || '新建工具组').trim().slice(0, 64) || '新建工具组',
    span: '1x1',
    siteIds: uniqueIds,
  }

  const nextOverrides: Record<string, BlockContentConfig> = { ...layout.blockOverrides }

  // 清理其它源容器中的选中项
  const touchedContainers = new Set<string>()
  for (const sid of uniqueIds) {
    const info = params.sourceContainerMap.get(sid)
    if (info && info.containerId !== params.targetContainerId && !touchedContainers.has(info.containerId)) {
      touchedContainers.add(info.containerId)
      const srcOverride = layout.blockOverrides[info.containerId]
      const srcNodes = resolveBlockItemNodes(srcOverride, info.displayedIds)
      const cleaned = removeSiteIdsFromNodes(srcNodes, removeSet)
      setOwnRecordValue(nextOverrides, info.containerId, {
        ...(srcOverride || {}),
        itemOrder: cleaned,
        siteOrder: flattenItemNodesToSiteOrder(cleaned),
      })
    }
  }

  // 目标容器：在首个选中项原位插入文件夹，其余选中项移除
  const targetOverride = layout.blockOverrides[params.targetContainerId]
  const targetNodes = resolveBlockItemNodes(targetOverride, params.targetDisplayedIds)
  const nextTargetNodes: BlockItemNode[] = []
  let inserted = false

  for (const node of targetNodes) {
    if (node.kind === 'site' && removeSet.has(node.siteId)) {
      if (!inserted) {
        nextTargetNodes.push(folderNode)
        inserted = true
      }
      continue
    }
    if (node.kind === 'folder') {
      const rem = node.siteIds.filter((sid) => !removeSet.has(sid))
      if (rem.length === 0) {
        if (!inserted) {
          nextTargetNodes.push(folderNode)
          inserted = true
        }
      } else if (rem.length === 1) {
        nextTargetNodes.push({ kind: 'site', id: rem[0], siteId: rem[0], span: '1x1' })
      } else {
        nextTargetNodes.push({ ...node, siteIds: rem })
      }
      continue
    }
    nextTargetNodes.push(node)
  }

  if (!inserted) {
    nextTargetNodes.unshift(folderNode)
  }

  setOwnRecordValue(nextOverrides, params.targetContainerId, {
    ...(targetOverride || {}),
    itemOrder: nextTargetNodes,
    siteOrder: flattenItemNodesToSiteOrder(nextTargetNodes),
  })

  return {
    layout: {
      ...layout,
      blockOverrides: nextOverrides,
    },
    folderId,
  }
}

/** 重命名微型文件夹 */
export function renameFolderInLayout(
  layout: WorkspaceLayoutV2,
  containerId: string,
  folderId: string,
  nextTitle: string,
): WorkspaceLayoutV2 | null {
  const cleanTitle = nextTitle.trim().slice(0, 64)
  if (!cleanTitle || !containerId || !folderId) return null
  const prevOverride = layout.blockOverrides[containerId]
  if (!prevOverride?.itemOrder) return null
  let changed = false
  const nextNodes = prevOverride.itemOrder.map((node) => {
    if (node.kind === 'folder' && node.id === folderId) {
      if (node.title === cleanTitle) return node
      changed = true
      return { ...node, title: cleanTitle }
    }
    return node
  })
  if (!changed) return null
  return {
    ...layout,
    blockOverrides: {
      ...layout.blockOverrides,
      [containerId]: {
        ...prevOverride,
        itemOrder: nextNodes,
      },
    },
  }
}

/**
 * 将文件夹内的某站点移出至外层（紧跟该文件夹之后）；
 * 当文件夹剩余站点数量 <= 1 时，自动解散文件夹并将最后一张卡还原为普通 `kind: 'site'` 节点。
 */
export function extractSiteFromFolderInLayout(
  layout: WorkspaceLayoutV2,
  containerId: string,
  folderId: string,
  siteId: string,
): { layout: WorkspaceLayoutV2; dissolved: boolean } | null {
  if (!containerId || !folderId || !siteId) return null
  const prevOverride = layout.blockOverrides[containerId]
  if (!prevOverride?.itemOrder) return null

  let found = false
  let dissolved = false
  const nextNodes: BlockItemNode[] = []

  for (const node of prevOverride.itemOrder) {
    if (node.kind === 'folder' && node.id === folderId) {
      if (!node.siteIds.includes(siteId)) {
        nextNodes.push(node)
        continue
      }
      found = true
      const remaining = node.siteIds.filter((s) => s !== siteId)
      if (remaining.length >= 2) {
        nextNodes.push({ ...node, siteIds: remaining })
        nextNodes.push({ kind: 'site', id: siteId, siteId, span: '1x1' })
      } else {
        // <= 1 张卡：自动解散文件夹，全部还原为普通站点卡片
        dissolved = true
        for (const remId of remaining) {
          nextNodes.push({ kind: 'site', id: remId, siteId: remId, span: '1x1' })
        }
        nextNodes.push({ kind: 'site', id: siteId, siteId, span: '1x1' })
      }
    } else {
      nextNodes.push(node)
    }
  }

  if (!found) return null

  return {
    layout: {
      ...layout,
      blockOverrides: {
        ...layout.blockOverrides,
        [containerId]: {
          ...prevOverride,
          itemOrder: nextNodes,
          siteOrder: flattenItemNodesToSiteOrder(nextNodes),
        },
      },
    },
    dissolved,
  }
}

/** 软删除/隐藏微型文件夹至回收站（完整保留文件夹标题与内部站点顺序） */
export function trashFolderInLayout(
  layout: WorkspaceLayoutV2,
  containerId: string,
  folderId: string,
): WorkspaceLayoutV2 | null {
  if (!containerId || !folderId) return null
  const prevOverride = layout.blockOverrides[containerId]
  if (!prevOverride?.itemOrder) return null
  const idx = prevOverride.itemOrder.findIndex((n) => n.kind === 'folder' && n.id === folderId)
  if (idx === -1) return null
  const target = prevOverride.itemOrder[idx]
  if (!target || target.kind !== 'folder') return null

  const nextNodes = prevOverride.itemOrder.filter((n) => n.id !== folderId)
  const trashed: TrashedItem = {
    id: target.id,
    type: 'folder',
    title: target.title,
    refId: containerId,
    deletedAt: Date.now(),
    folderSnapshot: {
      containerId,
      folder: { ...target, siteIds: [...target.siteIds] },
      previousIndex: idx,
    },
  }

  return {
    ...layout,
    blockOverrides: {
      ...layout.blockOverrides,
      [containerId]: {
        ...prevOverride,
        itemOrder: nextNodes,
        siteOrder: flattenItemNodesToSiteOrder(nextNodes),
      },
    },
    trash: [trashed, ...layout.trash.filter((t) => t.id !== target.id)],
  }
}

/** 从回收站一键原位还原微型文件夹及其内部站点顺序 */
export function restoreFolderFromTrashInLayout(
  layout: WorkspaceLayoutV2,
  folderId: string,
): WorkspaceLayoutV2 | null {
  const entry = layout.trash.find((t) => t.id === folderId && t.type === 'folder' && t.folderSnapshot)
  if (!entry?.folderSnapshot) return null
  const { containerId, folder, previousIndex } = entry.folderSnapshot
  const prevOverride = layout.blockOverrides[containerId] || {}
  const baseNodes = prevOverride.itemOrder ? [...prevOverride.itemOrder] : []
  const cleaned = removeSiteIdsFromNodes(baseNodes, new Set(folder.siteIds)).filter((n) => n.id !== folder.id)
  const insertAt =
    typeof previousIndex === 'number' ? Math.max(0, Math.min(previousIndex, cleaned.length)) : 0
  cleaned.splice(insertAt, 0, { ...folder, siteIds: [...folder.siteIds] })

  return {
    ...layout,
    blockOverrides: {
      ...layout.blockOverrides,
      [containerId]: {
        ...prevOverride,
        itemOrder: cleaned,
        siteOrder: flattenItemNodesToSiteOrder(cleaned),
      },
    },
    trash: layout.trash.filter((t) => t.id !== folderId),
  }
}

/** 批量原子移动多张卡片至目标分类的指定索引（保持原相对顺序，单次撤销） */
/**
 * 合并“已存顺序”与“当前传入列表”：渲染窗口只是视图切片，绝不能当成容器
 * 的全量顺序写回——否则一次跨容器移动会把窗口外的站点永久挤出顺序表
 * （1.2/3.3 实测：7 站子组只剩窗口 4 项 + 移入 1 项 = 5 项，3 站丢位）。
 *
 * 规则（纯函数、可单测）：
 * - 以 stored 为准排在前，current 里 stored 没有的 id 按 current 顺序追加；
 * - 渲染的全量列表本就按 stored 排（sortCategoryItemsWithOrder 的 remainder
 *   语义），所以共享 id 的相对顺序与 stored 一致，合并不会打乱顺序；
 * - stored 为空时退回 current（首访无已存顺序时，传入列表就是唯一可用列表）。
 */
export function mergeSiteOrderWithStored(
  stored: readonly string[],
  current: readonly string[],
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const id of stored) {
    if (id && !seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  for (const id of current) {
    if (id && !seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

export function moveBatchSitesInLayout(
  layout: WorkspaceLayoutV2,
  params: {
    siteIds: readonly string[]
    sourceContainerMap: ReadonlyMap<string, { containerId: string; displayedIds: readonly string[] }>
    targetContainerId: string
    targetIndex: number
    targetDisplayedIds: readonly string[]
  },
): WorkspaceLayoutV2 | null {
  const uniqueIds = Array.from(new Set(params.siteIds.filter(Boolean)))
  if (uniqueIds.length === 0 || !params.targetContainerId) return null

  const removeSet = new Set(uniqueIds)
  const nextOverrides: Record<string, BlockContentConfig> = { ...layout.blockOverrides }

  // 保存每张选中卡原有的异形卡配置（span / customQuickLinks），跨组移动不丢失变形
  const preservedNodeMeta = new Map<string, SiteItemNode>()
  for (const override of Object.values(layout.blockOverrides)) {
    for (const node of override.itemOrder || []) {
      if (node.kind === 'site' && removeSet.has(node.siteId)) {
        preservedNodeMeta.set(node.siteId, node)
      }
    }
  }

  // 清理非目标源容器
  const touched = new Set<string>()
  for (const sid of uniqueIds) {
    const info = params.sourceContainerMap.get(sid)
    if (info && info.containerId !== params.targetContainerId && !touched.has(info.containerId)) {
      touched.add(info.containerId)
      const srcOverride = layout.blockOverrides[info.containerId]
      // 传入的 displayedIds 可能只是折叠渲染窗口：先与已存全量顺序合并再解析
      // 节点，否则窗口外的站点会被当成“已不存在”从源容器顺序里清掉（1.2/3.3 同根因）。
      const storedSrcOrder =
        srcOverride?.siteOrder ?? flattenItemNodesToSiteOrder(srcOverride?.itemOrder ?? [])
      const fullSrcDisplayed = mergeSiteOrderWithStored(storedSrcOrder, info.displayedIds)
      const srcNodes = resolveBlockItemNodes(srcOverride, fullSrcDisplayed)
      const cleaned = removeSiteIdsFromNodes(srcNodes, removeSet)
      setOwnRecordValue(nextOverrides, info.containerId, {
        ...(srcOverride || {}),
        itemOrder: cleaned,
        siteOrder: flattenItemNodesToSiteOrder(cleaned),
      })
    }
  }

  // 目标容器：移除旧位置后按原相对顺序在 targetIndex 一次性插入
  const targetOverride = layout.blockOverrides[params.targetContainerId]
  const storedTargetOrder =
    targetOverride?.siteOrder ?? flattenItemNodesToSiteOrder(targetOverride?.itemOrder ?? [])
  const fullTargetDisplayed = mergeSiteOrderWithStored(storedTargetOrder, params.targetDisplayedIds)
  const targetNodes = resolveBlockItemNodes(targetOverride, fullTargetDisplayed)
  const cleanedTarget = removeSiteIdsFromNodes(targetNodes, removeSet)
  // targetIndex 是“传入列表里的落点卡下标”（窗口坐标与全量坐标指向同一张卡）：
  // 先找到这张卡，再换算它在合并后全量列表里的节点位置，避免窗口下标错位插入。
  const targetCardId = params.targetDisplayedIds[params.targetIndex]
  const targetNodeIdx = targetCardId
    ? cleanedTarget.findIndex((n) =>
        n.kind === 'site' ? n.siteId === targetCardId : n.siteIds.includes(targetCardId),
      )
    : -1
  const clampedIdx =
    targetNodeIdx >= 0
      ? targetNodeIdx
      : Math.max(0, Math.min(params.targetIndex, cleanedTarget.length))
  const insertedNodes: SiteItemNode[] = uniqueIds.map((sid) => {
    const meta = preservedNodeMeta.get(sid)
    return meta
      ? { ...meta }
      : { kind: 'site', id: sid, siteId: sid, span: '1x1' }
  })
  cleanedTarget.splice(clampedIdx, 0, ...insertedNodes)

  setOwnRecordValue(nextOverrides, params.targetContainerId, {
    ...(targetOverride || {}),
    itemOrder: cleanedTarget,
    siteOrder: flattenItemNodesToSiteOrder(cleanedTarget),
  })

  return {
    ...layout,
    blockOverrides: nextOverrides,
  }
}

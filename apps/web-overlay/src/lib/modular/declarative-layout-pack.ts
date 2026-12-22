/**
 * DIY 排版工坊 Phase 3：声明式布局插件包标准（DeclarativeLayoutPackV2）、
 * 严格安全校验器、紧凑分享码编解码、双模式导入引擎与本地「插件精选」仓库。
 *
 * 安全红线：
 * - 所有外部导入的 `inlineCustomSites` 与 `customQuickLinks` 链接必须通过严格
 *   `http://` / `https://` 协议白名单校验，任何 `javascript:` / `data:` / `vbscript:`
 *   链接直接拒绝导入并明确报错，绝不静默放行。
 */
import {
  WORKSPACE_GRID_COLS,
  createFolderNodeId,
  deriveBreakpointFromLg,
  isSafeHttpUrl,
  migrateLayoutToV2,
  reconcileBreakpointBlocks,
  sanitizeLayoutBlocks,
  type AvailableWorkspaceBlock,
  type BlockContentConfig,
  type BlockItemNode,
  type InlineCustomSiteMeta,
  type LayoutBlock,
  type WorkspaceBreakpointKey,
  type WorkspaceLayoutV2,
} from './workspace-layout-v2'
import {
  clearHomeDiySelectedItems,
  commitHomeDiyConfig,
  type CustomCategory,
} from './home-diy-storage'
import { publishSharedLayoutSync } from './use-home-diy-grid'
import { readRaw, writeRaw, writeRawOrThrow } from '../browser-storage'


interface DeclarativeLayoutPackMeta {
  id: string
  name: string
  description: string
  author?: string
  tags: string[]
  createdAt: string
  stats: {
    blockCount: number
    folderCount: number
    bentoCardCount: number
  }
}

export interface DeclarativeLayoutPackV2 {
  packSchemaVersion: 2
  meta: DeclarativeLayoutPackMeta
  /** 清洗后的纯净布局数据（剥离 trash 等个人临时草稿字段） */
  layout: Omit<WorkspaceLayoutV2, 'trash'>
  /** 兜底自定义站点元数据（严格仅允许 http:// 与 https://） */
  inlineCustomSites?: Record<string, InlineCustomSiteMeta>
}

type LayoutPackValidationResult =
  | { ok: true; pack: DeclarativeLayoutPackV2; warnings: string[] }
  | { ok: false; errors: string[] }

export const LOCAL_LAYOUT_PACKS_STORAGE_KEY = 'navhub_local_layout_packs_v2'
export const LOCAL_LAYOUT_PACKS_UPDATED_EVENT = 'navhub:local-layout-packs-updated'
const MAX_LOCAL_LAYOUT_PACKS = 30
const SHARE_CODE_PREFIX_PLAIN = 'NHP2:'
const SHARE_CODE_PREFIX_GZIP = 'NHP2Z:'

// 未知值是否为普通对象（非 null、非数组、布尔值不算）

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

/** 统计布局中的区块数、微型文件夹数、异形卡数（2x1 / 2x2） */
export function computeLayoutPackStats(layout: Pick<WorkspaceLayoutV2, 'breakpoints' | 'blockOverrides'>): {
  blockCount: number
  folderCount: number
  bentoCardCount: number
} {
  const blockCount = layout.breakpoints.lg.length
  let folderCount = 0
  let bentoCardCount = 0
  for (const override of Object.values(layout.blockOverrides || {})) {
    for (const node of override.itemOrder || []) {
      if (node.kind === 'folder') {
        folderCount += 1
      } else if (node.span === '2x1' || node.span === '2x2') {
        bentoCardCount += 1
      }
    }
  }
  return { blockCount, folderCount, bentoCardCount }
}

/** 从当前画布构建一份干净的声明式布局插件包（自动剥离 trash） */
export function buildDeclarativeLayoutPackV2(params: {
  layout: WorkspaceLayoutV2
  name: string
  description?: string
  author?: string
  tags?: string[]
  id?: string
  inlineCustomSites?: Record<string, InlineCustomSiteMeta>
}): DeclarativeLayoutPackV2 {
  const cleanV2 = migrateLayoutToV2(params.layout)
  const { trash: _strippedTrash, inlineCustomSites: layoutInline, ...cleanLayout } = cleanV2
  const mergedInline: Record<string, InlineCustomSiteMeta> = {}

  for (const source of [layoutInline, params.inlineCustomSites]) {
    if (!source) continue
    for (const [sid, meta] of Object.entries(source)) {
      if (!sid.trim() || !meta.title?.trim() || !isSafeHttpUrl(meta.url)) continue
      setOwnRecordValue(mergedInline, sid.trim(), {
        title: meta.title.trim().slice(0, 120),
        url: meta.url.trim(),
        ...(meta.icon && (isSafeHttpUrl(meta.icon) || (meta.icon.startsWith('/') && !meta.icon.startsWith('//')))
          ? { icon: meta.icon }
          : {}),
        ...(meta.desc ? { desc: meta.desc.trim().slice(0, 300) } : {}),
      })
    }
  }

  const tags = (params.tags || [])
    .map((t) => t.trim().slice(0, 24))
    .filter(Boolean)
    .slice(0, 8)

  return {
    packSchemaVersion: 2,
    meta: {
      id: params.id?.trim() || `pack_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: params.name.trim().slice(0, 60) || '我的自由排版方案',
      description: (params.description || '').trim().slice(0, 300) || '由58q8导航 DIY 排版工坊打包导出',
      ...(params.author?.trim() ? { author: params.author.trim().slice(0, 48) } : {}),
      tags: tags.length > 0 ? tags : ['自定义布局', 'Bento'],
      createdAt: new Date().toISOString(),
      stats: computeLayoutPackStats(cleanLayout),
    },
    layout: cleanLayout,
    ...(Object.keys(mergedInline).length > 0 ? { inlineCustomSites: mergedInline } : {}),
  }
}

/**
 * 严格校验导入的 `DeclarativeLayoutPackV2`：
 * - 拒绝非对象、版本号错误、缺失 `meta.name` / `layout.breakpoints`；
 * - 严防 XSS：对 `inlineCustomSites`、`customQuickLinks` 中的任何非 `http://`/`https://` 协议链接直接拦截并报错！
 */
export function validateDeclarativeLayoutPackV2(raw: unknown): LayoutPackValidationResult {
  const errors: string[] = []
  const warnings: string[] = []

  if (!isRecord(raw)) {
    return { ok: false, errors: ['插件包必须是合法的 JSON 对象'] }
  }
  if (raw.packSchemaVersion !== 2) {
    return { ok: false, errors: [`不支持的插件包版本（期望 packSchemaVersion: 2，收到 ${String(raw.packSchemaVersion)}）`] }
  }
  if (!isRecord(raw.meta) || typeof raw.meta.name !== 'string' || !raw.meta.name.trim()) {
    errors.push('缺少必填的插件包名称（meta.name）')
  }
  if (!isRecord(raw.layout) || raw.layout.version !== 2 || !isRecord(raw.layout.breakpoints)) {
    errors.push('缺少合法的 V2 布局体（layout.version === 2 与 layout.breakpoints）')
  }

  // 安全审计 1：扫描 inlineCustomSites 中的所有链接协议
  const validatedInline: Record<string, InlineCustomSiteMeta> = {}
  if (raw.inlineCustomSites !== undefined) {
    if (!isRecord(raw.inlineCustomSites)) {
      errors.push('inlineCustomSites 必须为键值对象')
    } else {
      for (const [siteId, entry] of Object.entries(raw.inlineCustomSites)) {
        if (!isRecord(entry)) {
          errors.push(`inlineCustomSites[${siteId}] 格式非法`)
          continue
        }
        const url = typeof entry.url === 'string' ? entry.url.trim() : ''
        if (!isSafeHttpUrl(url)) {
          errors.push(`安全拦截：站点「${siteId}」包含非法或不安全协议链接（仅允许 http:// 与 https://）`)
          continue
        }
        if (entry.icon !== undefined && typeof entry.icon === 'string' && entry.icon.trim()) {
          const ic = entry.icon.trim()
          const safeRelative = ic.startsWith('/') && !ic.startsWith('//')
          if (!isSafeHttpUrl(ic) && !safeRelative) {
            errors.push(`安全拦截：站点「${siteId}」图标地址协议不安全`)
            continue
          }
        }
        const title = typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim().slice(0, 120) : siteId
        setOwnRecordValue(validatedInline, siteId.trim(), {
          title,
          url,
          ...(typeof entry.icon === 'string' && entry.icon.trim() ? { icon: entry.icon.trim() } : {}),
          ...(typeof entry.desc === 'string' && entry.desc.trim() ? { desc: entry.desc.trim().slice(0, 300) } : {}),
        })
      }
    }
  }

  // 安全审计 2：扫描 blockOverrides.itemOrder 中的 customQuickLinks 链接协议（防 XSS）
  if (isRecord(raw.layout) && isRecord(raw.layout.blockOverrides)) {
    for (const [blockId, ov] of Object.entries(raw.layout.blockOverrides)) {
      if (!isRecord(ov) || !Array.isArray(ov.itemOrder)) continue
      for (const node of ov.itemOrder) {
        if (!isRecord(node) || !Array.isArray(node.customQuickLinks)) continue
        for (const ql of node.customQuickLinks) {
          if (!isRecord(ql)) continue
          const url = typeof ql.url === 'string' ? ql.url.trim() : ''
          if (!isSafeHttpUrl(url)) {
            errors.push(`安全拦截：区块「${blockId}」的快捷子链包含非法或不安全协议链接（仅允许 http:// 与 https://）`)
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  const migrated = migrateLayoutToV2({ ...(raw.layout as Record<string, unknown>), trash: [] })
  const { trash: _drop, inlineCustomSites: _innerInline, ...cleanLayout } = migrated
  const metaObj = raw.meta as Record<string, unknown>
  const tags = Array.isArray(metaObj.tags)
    ? metaObj.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim().slice(0, 24)).slice(0, 8)
    : ['自定义布局']

  const pack: DeclarativeLayoutPackV2 = {
    packSchemaVersion: 2,
    meta: {
      id: typeof metaObj.id === 'string' && metaObj.id.trim() ? metaObj.id.trim().slice(0, 96) : `pack_${Date.now().toString(36)}`,
      name: String(metaObj.name).trim().slice(0, 60),
      description: typeof metaObj.description === 'string' ? metaObj.description.trim().slice(0, 300) : '',
      ...(typeof metaObj.author === 'string' && metaObj.author.trim() ? { author: metaObj.author.trim().slice(0, 48) } : {}),
      tags,
      createdAt: typeof metaObj.createdAt === 'string' && metaObj.createdAt.trim() ? metaObj.createdAt : new Date().toISOString(),
      stats: computeLayoutPackStats(cleanLayout),
    },
    layout: cleanLayout,
    ...(Object.keys(validatedInline).length > 0 ? { inlineCustomSites: validatedInline } : {}),
  }

  if (cleanLayout.breakpoints.lg.length === 0) {
    warnings.push('该插件包未包含任何桌面端区块，应用后画布将沿用默认分类区块')
  }

  return { ok: true, pack, warnings }
}

/* ------------------------------------------------------------------ *
 * 轻量分享码编解码（CompressionStream gzip + Base64URL，兼容无流环境回退）
 * ------------------------------------------------------------------ */

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  const b64 = typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64')
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

// URL 安全 Base64 转字节数组：浏览器用 atob，服务端回退 Buffer
function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4)
  if (typeof atob === 'function') {
    const binary = atob(padded)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
    return out
  }
  return new Uint8Array(Buffer.from(padded, 'base64'))
}

// gzip 压缩字节数组：不支持 CompressionStream 或失败返回 null
async function gzipCompress(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null
  try {
    const cs = new CompressionStream('gzip')
    const writer = cs.writable.getWriter()
    await writer.write(bytes as unknown as BufferSource)
    await writer.close()
    const buf = await new Response(cs.readable).arrayBuffer()
    return new Uint8Array(buf)
  } catch {
    return null
  }
}

// gzip 解压字节数组：不支持 DecompressionStream 或失败返回 null
async function gzipDecompress(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null
  try {
    const ds = new DecompressionStream('gzip')
    const writer = ds.writable.getWriter()
    await writer.write(bytes as unknown as BufferSource)
    await writer.close()
    const buf = await new Response(ds.readable).arrayBuffer()
    return new Uint8Array(buf)
  } catch {
    return null
  }
}

/**
 * 编码布局包分享码：JSON 先 gzip 压缩，压后更小用 gzip 前缀，否则用明文前缀，再转 URL 安全 Base64。
 * @param pack 布局包
 * @returns 分享码
 */
export async function encodeLayoutPackShareCode(pack: DeclarativeLayoutPackV2): Promise<string> {
  const json = JSON.stringify(pack)
  const rawBytes = new TextEncoder().encode(json)
  const compressed = await gzipCompress(rawBytes)
  if (compressed && compressed.length < rawBytes.length) {
    return SHARE_CODE_PREFIX_GZIP + bytesToBase64Url(compressed)
  }
  return SHARE_CODE_PREFIX_PLAIN + bytesToBase64Url(rawBytes)
}

/**
 * 解码布局包输入：空串、分享码解压失败、JSON 解析失败都返回中文错误；gzip 与明文两种前缀都支持。
 * @param rawText 用户输入的 JSON 或分享码
 * @returns 校验结果（ok 时带布局包）
 */
export async function decodeLayoutPackInput(rawText: string): Promise<LayoutPackValidationResult> {
  const trimmed = rawText.trim()
  if (!trimmed) {
    return { ok: false, errors: ['请输入插件包 JSON 或分享码'] }
  }

  let jsonText = trimmed
  try {
    if (trimmed.startsWith(SHARE_CODE_PREFIX_GZIP)) {
      const bytes = base64UrlToBytes(trimmed.slice(SHARE_CODE_PREFIX_GZIP.length))
      const inflated = await gzipDecompress(bytes)
      if (!inflated) {
        return { ok: false, errors: ['当前浏览器不支持解压该压缩分享码，请改用 JSON 文件导入'] }
      }
      jsonText = new TextDecoder().decode(inflated)
    } else if (trimmed.startsWith(SHARE_CODE_PREFIX_PLAIN)) {
      const bytes = base64UrlToBytes(trimmed.slice(SHARE_CODE_PREFIX_PLAIN.length))
      jsonText = new TextDecoder().decode(bytes)
    }
  } catch {
    return { ok: false, errors: ['分享码解码失败，请检查是否复制完整'] }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return { ok: false, errors: ['JSON 解析失败，请检查格式是否完整'] }
  }

  return validateDeclarativeLayoutPackV2(parsed)
}

/* ------------------------------------------------------------------ *
 * 双模式安全应用：1) 覆盖当前画布；2) 追加合并到底部（冲突 ID 自动重映射）
 * ------------------------------------------------------------------ */

interface ApplyPackResult {
  layout: WorkspaceLayoutV2
  /** 导入后需合并到用户自建分类里的兜底自定义分组（追加合并重映射后的新分类） */
  addedCustomCategories: Array<{
    id: string
    title: string
    items: Array<{ id: string; title: string; href: string; icon?: string; description?: string }>
  }>
  /** 缺失站点统计（在 Catalog 与 inlineCustomSites 中均找不到时安全过滤计数） */
  ignoredMissingSiteCount: number
}

/**
 * 清理布局覆盖里不存在的站点：逐块过滤 itemOrder 与 siteOrder，丢弃的站点计数返回（不认识的站点不进包）。
 * @param overrides 各区块的内容覆盖
 * @param knownSiteIds 已知站点 id 集合，不传时不过滤
 * @param inlineCustomSites 内联自定义站点
 * @returns 清理后的覆盖与丢弃的站点数
 */
function collectMissingSiteCount(
  overrides: Record<string, BlockContentConfig>,
  knownSiteIds?: ReadonlySet<string>,
  inlineCustomSites?: Record<string, InlineCustomSiteMeta>,
): { cleanedOverrides: Record<string, BlockContentConfig>; ignoredCount: number } {
  if (!knownSiteIds) {
    return { cleanedOverrides: overrides, ignoredCount: 0 }
  }
  // 站点是否已知：在线索 id 集合里，或在内联自定义站点里
  const hasSite = (sid: string) =>
    knownSiteIds.has(sid) || (inlineCustomSites ? Object.hasOwn(inlineCustomSites, sid) : false)
  let ignoredCount = 0
  const cleanedOverrides: Record<string, BlockContentConfig> = {}

  for (const [blockId, ov] of Object.entries(overrides)) {
    const nextOv: BlockContentConfig = { ...ov }
    if (Array.isArray(ov.itemOrder)) {
      const keptNodes: BlockItemNode[] = []
      for (const node of ov.itemOrder) {
        if (node.kind === 'site') {
          if (hasSite(node.siteId)) {
            keptNodes.push(node)
          } else {
            ignoredCount += 1
          }
        } else {
          const keptIds = node.siteIds.filter((sid) => {
            if (hasSite(sid)) return true
            ignoredCount += 1
            return false
          })
          if (keptIds.length >= 2) {
            keptNodes.push({ ...node, siteIds: keptIds })
          } else if (keptIds.length === 1) {
            keptNodes.push({ kind: 'site', id: keptIds[0], siteId: keptIds[0], span: '1x1' })
          }
        }
      }
      nextOv.itemOrder = keptNodes
    }
    if (Array.isArray(ov.siteOrder)) {
      nextOv.siteOrder = ov.siteOrder.filter((sid) => hasSite(sid))
    }
    setOwnRecordValue(cleanedOverrides, blockId, nextOv)
  }

  return { cleanedOverrides, ignoredCount }
}

/** 模式 1：覆盖当前画布（保留原有回收站历史，仅单次原子提交支持 Ctrl+Z 撤回） */
export function applyLayoutPackOverwrite(
  currentLayout: WorkspaceLayoutV2,
  pack: DeclarativeLayoutPackV2,
  knownSiteIds?: ReadonlySet<string>,
): ApplyPackResult {
  const { cleanedOverrides, ignoredCount } = collectMissingSiteCount(
    pack.layout.blockOverrides,
    knownSiteIds,
    pack.inlineCustomSites,
  )
  const mergedInline = {
    ...(currentLayout.inlineCustomSites || {}),
    ...(pack.inlineCustomSites || {}),
  }
  return {
    layout: {
      ...pack.layout,
      blockOverrides: cleanedOverrides,
      trash: currentLayout.trash,
      ...(Object.keys(mergedInline).length > 0 ? { inlineCustomSites: mergedInline } : {}),
    },
    addedCustomCategories: [],
    ignoredMissingSiteCount: ignoredCount,
  }
}

/**
 * 模式 2：追加合并到画布底部：
 * - 对导入包中的所有冲突 `block.id` 与 `folder.id` 做冲突重映射（Remap）；
 * - 将新区块追加到当前画布最大 `y + h` 下方，完整保留用户原有排版不受破坏；
 * - 若导入的分类区块在当前画布已存在，将冲突重映射后的新区块升级为独立 `custom_group` 并同步生成自建分类条目。
 */
export function applyLayoutPackAppendMerge(
  currentLayout: WorkspaceLayoutV2,
  pack: DeclarativeLayoutPackV2,
  availableBlocks: readonly AvailableWorkspaceBlock[],
  knownSiteIds?: ReadonlySet<string>,
  siteLookup?: ReadonlyMap<string, { title: string; href: string; icon?: string; description?: string }>,
): ApplyPackResult {
  const { cleanedOverrides, ignoredCount } = collectMissingSiteCount(
    pack.layout.blockOverrides,
    knownSiteIds,
    pack.inlineCustomSites,
  )
  const existingLg = reconcileBreakpointBlocks(currentLayout, 'lg', availableBlocks)
  const existingBlockIds = new Set(existingLg.map((b) => b.id))
  const existingFolderIds = new Set<string>()
  for (const ov of Object.values(currentLayout.blockOverrides || {})) {
    for (const node of ov.itemOrder || []) {
      if (node.kind === 'folder') existingFolderIds.add(node.id)
    }
  }

  const blockIdMap = new Map<string, string>()
  const addedCustomCategories: ApplyPackResult['addedCustomCategories'] = []
  const suffix = Date.now().toString(36).slice(-4)

  for (const b of pack.layout.breakpoints.lg) {
    if (existingBlockIds.has(b.id)) {
      const remapped = `custom_pack_${b.id}_${suffix}`
      blockIdMap.set(b.id, remapped)
      // 为重映射后的副本创建轻量 custom_group 实体，使其在画布底部可真实渲染
      const ov = cleanedOverrides[b.id]
      const siteIds: string[] = []
      if (ov?.itemOrder) {
        for (const n of ov.itemOrder) {
          if (n.kind === 'site') siteIds.push(n.siteId)
          else siteIds.push(...n.siteIds)
        }
      } else if (ov?.siteOrder) {
        siteIds.push(...ov.siteOrder)
      }
      const items = siteIds
        .map((sid) => {
          const fromCatalog = siteLookup?.get(sid)
          if (fromCatalog) return { id: sid, ...fromCatalog }
          // hasOwn 防原型键生成 title/href 全 undefined 的幻影条目（不传 knownSiteIds 时清理不跑）
          const fromInline =
            pack.inlineCustomSites && Object.hasOwn(pack.inlineCustomSites, sid)
              ? pack.inlineCustomSites[sid]
              : undefined
          if (fromInline && typeof fromInline.title === 'string' && typeof fromInline.url === 'string') {
            return {
              id: sid,
              title: fromInline.title,
              href: fromInline.url,
              icon: fromInline.icon,
              description: fromInline.desc,
            }
          }
          return null
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)

      addedCustomCategories.push({
        id: remapped,
        title: `${pack.meta.name} · ${b.id}`,
        items,
      })
    } else {
      blockIdMap.set(b.id, b.id)
    }
  }

  const nextBreakpoints: WorkspaceLayoutV2['breakpoints'] = {
    lg: [...existingLg],
    md: reconcileBreakpointBlocks(currentLayout, 'md', availableBlocks),
    sm: reconcileBreakpointBlocks(currentLayout, 'sm', availableBlocks),
  }

  for (const bp of ['lg', 'md', 'sm'] as const satisfies readonly WorkspaceBreakpointKey[]) {
    const baseList = nextBreakpoints[bp]
    const maxY = baseList.reduce((acc, b) => Math.max(acc, b.y + b.h), 0)
    const incomingRaw =
      pack.layout.breakpoints[bp].length > 0
        ? pack.layout.breakpoints[bp]
        : bp === 'lg'
          ? []
          : deriveBreakpointFromLg(pack.layout.breakpoints.lg, bp)

    const minIncomingY = incomingRaw.reduce((acc, b) => Math.min(acc, b.y), Infinity)
    const yBase = Number.isFinite(minIncomingY) ? minIncomingY : 0

    const appended: LayoutBlock[] = incomingRaw.map((b) => {
      const mappedId = blockIdMap.get(b.id) ?? b.id
      const wasRemapped = mappedId !== b.id
      return {
        ...b,
        id: mappedId,
        type: wasRemapped ? 'custom_group' : b.type,
        refId: mappedId,
        y: maxY + Math.max(0, b.y - yBase),
      }
    })
    nextBreakpoints[bp] = sanitizeLayoutBlocks([...baseList, ...appended], WORKSPACE_GRID_COLS[bp])
  }

  // 重映射 blockOverrides 与冲突 folder.id
  const nextOverrides: Record<string, BlockContentConfig> = { ...currentLayout.blockOverrides }
  for (const [oldBlockId, ov] of Object.entries(cleanedOverrides)) {
    const targetBlockId = blockIdMap.get(oldBlockId) ?? oldBlockId
    const remappedItemOrder = ov.itemOrder?.map((node): BlockItemNode => {
      if (node.kind === 'folder') {
        const nextFolderId = existingFolderIds.has(node.id) ? createFolderNodeId() : node.id
        existingFolderIds.add(nextFolderId)
        return { ...node, id: nextFolderId }
      }
      return node
    })
    setOwnRecordValue(nextOverrides, targetBlockId, {
      ...ov,
      ...(remappedItemOrder ? { itemOrder: remappedItemOrder } : {}),
    })
  }

  const mergedInline = {
    ...(currentLayout.inlineCustomSites || {}),
    ...(pack.inlineCustomSites || {}),
  }

  return {
    layout: {
      ...currentLayout,
      breakpoints: nextBreakpoints,
      blockOverrides: nextOverrides,
      ...(Object.keys(mergedInline).length > 0 ? { inlineCustomSites: mergedInline } : {}),
    },
    addedCustomCategories,
    ignoredMissingSiteCount: ignoredCount,
  }
}

/* ------------------------------------------------------------------ *
 * 本地「我的创作 / 插件预设」持久化仓库（打通首页「插件精选」与 /marketplace）
 * ------------------------------------------------------------------ */

export function loadLocalLayoutPacks(): DeclarativeLayoutPackV2[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = readRaw(LOCAL_LAYOUT_PACKS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const valid: DeclarativeLayoutPackV2[] = []
    for (const entry of parsed) {
      const check = validateDeclarativeLayoutPackV2(entry)
      if (check.ok) valid.push(check.pack)
    }
    return valid
  } catch {
    return []
  }
}

/**
 * 保存布局包到本机：同 id 去重后置顶，最多保留 MAX_LOCAL_LAYOUT_PACKS 个，写后派发更新事件；写失败返回 ok false。
 * @param pack 待保存的布局包
 * @returns 保存结果与当前全部布局包
 */
export function saveLocalLayoutPack(pack: DeclarativeLayoutPackV2): { ok: boolean; packs: DeclarativeLayoutPackV2[] } {
  if (typeof window === 'undefined') return { ok: false, packs: [] }
  const current = loadLocalLayoutPacks().filter((p) => p.meta.id !== pack.meta.id)
  const next = [pack, ...current].slice(0, MAX_LOCAL_LAYOUT_PACKS)
  try {
    writeRawOrThrow(LOCAL_LAYOUT_PACKS_STORAGE_KEY, JSON.stringify(next))
    window.dispatchEvent(new CustomEvent(LOCAL_LAYOUT_PACKS_UPDATED_EVENT))
    return { ok: true, packs: next }
  } catch {
    return { ok: false, packs: current }
  }
}

/**
 * 按 id 删除本机布局包：写后派发更新事件，写失败时仍返回删除后的列表。
 * @param packId 待删除的布局包 id
 * @returns 删除后的布局包列表
 */
export function deleteLocalLayoutPack(packId: string): DeclarativeLayoutPackV2[] {
  if (typeof window === 'undefined') return []
  const next = loadLocalLayoutPacks().filter((p) => p.meta.id !== packId)
  try {
    writeRaw(LOCAL_LAYOUT_PACKS_STORAGE_KEY, JSON.stringify(next))
    window.dispatchEvent(new CustomEvent(LOCAL_LAYOUT_PACKS_UPDATED_EVENT))
  } catch {
    // 忽略存储写失败
  }
  return next
}

/**
 * 独立落盘应用声明式布局插件包（Cut 2c）：
 * 抽出自 use-home-diy.ts 以切断首屏 `/` 与 /marketplace 对 declarative-layout-pack 的静态耦合，
 * 供各动态加载面板/对话框直接同步提交并广播跨标签同步。
 */
export function applyDeclarativeLayoutPackToStore(
  pack: DeclarativeLayoutPackV2,
  mode: 'overwrite' | 'append',
  availableBlocks: readonly AvailableWorkspaceBlock[],
  knownSiteIds?: ReadonlySet<string>,
  siteLookup?: ReadonlyMap<string, { title: string; href: string; icon?: string; description?: string }>,
): { ok: boolean; ignoredMissingSiteCount: number } {
  let ignoredMissingSiteCount = 0
  const result = commitHomeDiyConfig(
    (prev) => {
      const baseV2 =
        prev.workspaceLayoutV2 ??
        migrateLayoutToV2(prev, { catalogCategoryIds: availableBlocks.map((b) => b.id) })
      const applied =
        mode === 'overwrite'
          ? applyLayoutPackOverwrite(baseV2, pack, knownSiteIds)
          : applyLayoutPackAppendMerge(baseV2, pack, availableBlocks, knownSiteIds, siteLookup)
      ignoredMissingSiteCount = applied.ignoredMissingSiteCount

      const nextOrderMap = { ...(prev.siteOrderByCategory || {}) }
      for (const [cid, ov] of Object.entries(applied.layout.blockOverrides)) {
        if (ov.siteOrder) setOwnRecordValue(nextOrderMap, cid, ov.siteOrder)
      }
      const nextCategoryOrder = applied.layout.breakpoints.lg
        .filter((b) => b.type === 'category' || b.type === 'custom_group')
        .map((b) => b.id)

      const appendedCustomCats: CustomCategory[] = applied.addedCustomCategories.map((c) => ({
        id: c.id,
        title: c.title,
        icon: 'FolderHeart',
        items: c.items,
        createdAt: Date.now(),
      }))
      const existingCustomIds = new Set(prev.customCategories.map((c) => c.id))
      const nextCustomCategories = [
        ...prev.customCategories,
        ...appendedCustomCats.filter((c) => !existingCustomIds.has(c.id)),
      ]

      return {
        ...prev,
        categoryOrder: nextCategoryOrder.length > 0 ? nextCategoryOrder : prev.categoryOrder,
        siteOrderByCategory: nextOrderMap,
        customCategories: nextCustomCategories,
        workspaceLayoutV2: applied.layout,
        updatedAt: Date.now(),
      }
    },
    { forceNewHistoryEntry: true },
  )
  if (result.ok) {
    clearHomeDiySelectedItems()
    publishSharedLayoutSync({ config: result.config, clocks: result.clocks })
  }
  return { ok: result.ok, ignoredMissingSiteCount }
}

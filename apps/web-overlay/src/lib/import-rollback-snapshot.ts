/**
 * 导入前回滚快照（commit 5：基线回退版）。
 *
 * 铁律（William 2026-11-29 定）：原始文件纯本地解析、隐私链接不出端、
 * 落库前必打回滚快照。本文件是「落库前」那一步的调用侧实现。
 *
 * ## 归属与边界（与安全线 / 预设包线对齐，见侦察报告 §5.3、§7 R7/R8）
 *
 * - 安全线此刻未落盘：`WorkspaceState / PreviewSession / WorkspaceSnapshot /
 *   computePreviewDraft / SnapshotTrigger / 'before_bookmark_import'` 全树
 *   零命中。本文件**不定义、不发明**其中任何一项；枚举权归安全线。
 * - 本文件也不定义第二套工作区快照系统：只做**调用侧桥接**（仿预设包线
 *   `lib/modular/preset-safety-bridge.ts` 的范式）——有提供方挂载时委托
 *   `window.__navhubWorkspaceSnapshots` 的 `takeSnapshot / restoreSnapshot`；
 *   无提供方时走基线回退，绝不伪造快照 id（无提供方就返回 null 并走基线路径）。
 * - 快照 payload 是**收藏口径**（`navhub.favorites.v1` 全量 + 文件夹 +
 *   已套用状态），只把它作为传给 `takeSnapshot(label, state)` 的 state，
 *   不另立 `WorkspaceState` 竞争类型。安全线落盘后若扩展 `WorkspaceState`
 *   容纳收藏域，本桥接改为 re-export 并删除占位，不并存两套。
 * - 只存收藏 payload + 指纹级摘要，**绝不存原始文件**（原始文件只在内存里
 *   解析，见 `bookmark-importer.tsx` 的续跑键口径）；写盘失败降级为内存态
 *   并明示（参照 `backupCorruptPayload`「尽力而为不抛」口径，R10）。
 */

import type { LocalFavorite } from '@/hooks/useFavorites'
import { LOCAL_FOLDERS_STORAGE_KEY, parseLocalFolders, type LocalFolder } from './favorites-folders'
import { readRaw } from './browser-storage'

/** 回滚快照的独立 IndexedDB 库（参照 `favorites-sync-outbox.ts` 的独立库模式，勿混用同一库） */
export const IMPORT_ROLLBACK_DB_NAME = 'navhub_import_rollback_v1'
export const IMPORT_ROLLBACK_STORE = 'snapshots'

/** 快照保留期：与 30 天回收站同口径，到期由 `pruneImportRollbackSnapshots` 清理 */
export const IMPORT_ROLLBACK_SNAPSHOT_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** 同库最多保留的快照数：超了先删最旧的（导入是高频操作，不让库无限长） */
export const IMPORT_ROLLBACK_MAX_SNAPSHOTS = 10

/** 导入前回滚点的标签：普通字符串，不是枚举——枚举权归安全线 */
export const IMPORT_ROLLBACK_LABEL = '书签导入前回滚点'

/**
 * 指纹级摘要：只够在列表里认出「哪一次导入前的哪份收藏」，不含条目内容。
 * digest 是 siteId + updatedAt 的 FNV-1a 摘要（见 `fingerprintImportRollbackSnapshot`）。
 */
export interface ImportRollbackFingerprint {
  itemCount: number
  folderCount: number
  digest: string
}

/**
 * 一份导入前回滚快照：导入执行前那一刻的收藏全量 + 文件夹。
 * `source` 恒为 `'baseline'`——工作区提供方若接管，快照归提供方所有，
 * 本地不另存一份假装是工作区快照。
 */
export interface ImportRollbackSnapshot {
  id: string
  createdAt: number
  label: string
  source: 'baseline'
  favorites: LocalFavorite[]
  folders: LocalFolder[]
  fingerprint: ImportRollbackFingerprint
}

/** 列表只暴露摘要，不把全量 payload 拖出来 */
export interface ImportRollbackSnapshotSummary extends ImportRollbackFingerprint {
  id: string
  createdAt: number
  label: string
}

/** 回滚层级：实际落到的那一层，UI 必须按它如实写，不许拔高 */
export type ImportRollbackTier = 'workspace' | 'indexeddb' | 'memory'

export interface ImportRollbackPoint {
  snapshot: ImportRollbackSnapshot
  tier: ImportRollbackTier
  /** 工作区提供方返回的快照 id；基线层级恒为 null（绝不伪造） */
  providerSnapshotId: string | null
  /** 是否已持久化（indexeddb / workspace）；memory 层为 false（只在当前页面内存里） */
  persisted: boolean
}

export type PrepareImportRollbackResult =
  | { ok: true; point: ImportRollbackPoint }
  /** 快照本身建不出来（当前收藏读不出来 / 结构损坏）：调用方必须拦住落库 */
  | { ok: false; reason: string }

/**
 * 安全线提供方的调用侧形状（CALL-SIDE ONLY，占位）。
 * 只认 `takeSnapshot(label, state)` / `restoreSnapshot(snapshotId)` 两个方法；
 * 返回值可同步可异步、无 id / null 都按「未接管」处理，走基线。
 * 安全线落盘后改为 re-export 本文件的占位类型，不并存两套。
 */
export interface ImportRollbackSnapshotProvider {
  takeSnapshot?: (label: string, state: unknown) => unknown
  restoreSnapshot?: (snapshotId: string) => unknown
}

declare global {
  interface Window {
    __navhubWorkspaceSnapshots?: ImportRollbackSnapshotProvider | null
  }
}

export interface ImportRollbackDeps {
  /** 测试注入 / 覆盖默认的 IndexedDB 工厂；传 null = 强制走内存层 */
  indexedDB?: IDBFactory | null
}

function getIndexedDB(deps?: ImportRollbackDeps): IDBFactory | null {
  if (deps && 'indexedDB' in deps) return deps.indexedDB ?? null
  const g = globalThis as { window?: { indexedDB?: IDBFactory }; indexedDB?: IDBFactory }
  if (typeof g.window !== 'undefined' && g.window.indexedDB) return g.window.indexedDB
  if (g.indexedDB) return g.indexedDB
  return null
}

function newSnapshotId(): string {
  const c = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (typeof c?.randomUUID === 'function') return c.randomUUID()
  return 'rb-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
}

/** FNV-1a 32 位摘要：只做「这份快照对应哪份收藏」的指纹，不做安全哈希 */
export function fingerprintImportRollbackSnapshot(
  favorites: readonly LocalFavorite[],
  folders: readonly LocalFolder[],
): ImportRollbackFingerprint {
  let hash = 0x811c9dc5
  const feed = (s: string): void => {
    for (let i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193)
    }
  }
  const sorted = [...favorites].sort((a, b) => (a.siteId < b.siteId ? -1 : a.siteId > b.siteId ? 1 : 0))
  for (const item of sorted) {
    feed(item.siteId)
    feed('|')
    feed(String(item.updatedAt ?? item.createdAt))
    feed('|')
    feed(item.folderId ?? '')
    feed(';')
  }
  for (const folder of folders) {
    feed(folder.id)
    feed('|')
    feed(folder.name)
    feed(';')
  }
  return {
    itemCount: favorites.length,
    folderCount: folders.length,
    digest: (hash >>> 0).toString(16).padStart(8, '0'),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function copyFavorite(item: LocalFavorite): LocalFavorite | null {
  if (!isRecord(item)) return null
  if (typeof item.siteId !== 'string' || !item.siteId) return null
  if (typeof item.href !== 'string' || !item.href) return null
  if (typeof item.title !== 'string') return null
  if (!Number.isFinite(item.createdAt)) return null
  // 白名单拷贝：只留收藏字段，输入对象上多余的属性（原始文件内容等）绝不带进快照
  const out: LocalFavorite = {
    siteId: item.siteId,
    title: item.title,
    href: item.href,
    createdAt: item.createdAt,
  }
  if (typeof item.icon === 'string') out.icon = item.icon
  if (typeof item.description === 'string') out.description = item.description
  if (typeof item.note === 'string') out.note = item.note
  if (Array.isArray(item.tags)) out.tags = [...item.tags].filter((t): t is string => typeof t === 'string')
  if (typeof item.folderId === 'string' || item.folderId === null) out.folderId = item.folderId
  if (Number.isFinite(item.updatedAt)) out.updatedAt = item.updatedAt
  if (Number.isFinite(item.lastOpenedAt)) out.lastOpenedAt = item.lastOpenedAt
  if (typeof item.quickPrefix === 'string') out.quickPrefix = item.quickPrefix
  if (typeof item.templateUrl === 'string') out.templateUrl = item.templateUrl
  if (item.triageStatus === 'inbox' || item.triageStatus === 'read' || item.triageStatus === 'permanent') {
    out.triageStatus = item.triageStatus
  }
  if (Number.isFinite(item.triageAt)) out.triageAt = item.triageAt
  return out
}

function copyFolder(folder: LocalFolder): LocalFolder | null {
  if (!isRecord(folder)) return null
  if (typeof folder.id !== 'string' || !folder.id) return null
  if (typeof folder.name !== 'string' || !folder.name) return null
  return {
    id: folder.id,
    name: folder.name,
    sort: Number.isFinite(folder.sort) ? folder.sort : 0,
    createdAt: Number.isFinite(folder.createdAt) ? folder.createdAt : 0,
  }
}

/**
 * 导入前抓一张收藏全量快照（纯函数）。
 * 输入不是合法的收藏/文件夹数组、或任一条目缺关键字段时返回 null——
 * 调用方据此拦住落库（「无快照不落库」），而不是拿半截快照冒充已保护。
 */
export function captureImportRollbackSnapshot(
  label: string,
  favorites: unknown,
  folders: unknown,
  now: number = Date.now(),
): ImportRollbackSnapshot | null {
  if (!Array.isArray(favorites) || !Array.isArray(folders)) return null
  const copiedFavorites: LocalFavorite[] = []
  for (const item of favorites) {
    const copied = copyFavorite(item as LocalFavorite)
    if (!copied) return null
    copiedFavorites.push(copied)
  }
  const copiedFolders: LocalFolder[] = []
  for (const folder of folders) {
    const copied = copyFolder(folder as LocalFolder)
    if (!copied) return null
    copiedFolders.push(copied)
  }
  return {
    id: newSnapshotId(),
    createdAt: now,
    label,
    source: 'baseline',
    favorites: copiedFavorites,
    folders: copiedFolders,
    fingerprint: fingerprintImportRollbackSnapshot(copiedFavorites, copiedFolders),
  }
}

export function summarizeImportRollbackSnapshot(snapshot: ImportRollbackSnapshot): ImportRollbackSnapshotSummary {
  return {
    id: snapshot.id,
    createdAt: snapshot.createdAt,
    label: snapshot.label,
    itemCount: snapshot.fingerprint.itemCount,
    folderCount: snapshot.fingerprint.folderCount,
    digest: snapshot.fingerprint.digest,
  }
}

/* ==========================================================================
 * 提供方桥接（CALL-SIDE ONLY）：有提供方则委托，无则返回 null 走基线
 * ========================================================================== */

/** 读 `window.__navhubWorkspaceSnapshots`：形状不对（非对象 / 无方法）按无提供方处理 */
export function getImportRollbackSnapshotProvider(): ImportRollbackSnapshotProvider | null {
  try {
    const g = globalThis as { window?: Window }
    const provider = g.window?.__navhubWorkspaceSnapshots
    if (!provider || typeof provider !== 'object') return null
    if (typeof provider.takeSnapshot !== 'function' && typeof provider.restoreSnapshot !== 'function') return null
    return provider
  } catch {
    return null
  }
}

export function isImportRollbackProviderAvailable(): boolean {
  const provider = getImportRollbackSnapshotProvider()
  return provider !== null && typeof provider.takeSnapshot === 'function'
}

function readProviderSnapshotId(value: unknown): string | null {
  if (typeof value === 'string' && value) return value
  if (isRecord(value) && typeof value.id === 'string' && value.id) return value.id
  return null
}

/* ==========================================================================
 * IndexedDB 持久化（独立库；写盘失败降级为内存态，尽力而为不抛）
 * ========================================================================== */

/** 内存兜底：IndexedDB 不可用 / 写盘失败时的最后一层（只活在当前页面会话里） */
const memorySnapshots = new Map<string, ImportRollbackSnapshot>()

/** 仅供测试隔离：清空内存层（生产代码不要调用） */
export function __resetImportRollbackMemoryForTests(): void {
  memorySnapshots.clear()
}

function openDB(deps?: ImportRollbackDeps): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const idb = getIndexedDB(deps)
    if (!idb) return reject(new Error('IndexedDB unavailable'))
    const request = idb.open(IMPORT_ROLLBACK_DB_NAME, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(IMPORT_ROLLBACK_STORE)) {
        db.createObjectStore(IMPORT_ROLLBACK_STORE, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function withStore<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(IMPORT_ROLLBACK_STORE, mode)
    const req = fn(transaction.objectStore(IMPORT_ROLLBACK_STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

/** 过期清理 + 数量上限：尽力而为，失败不抛（清理失败不该拦住导入） */
export async function pruneImportRollbackSnapshots(
  now: number = Date.now(),
  deps?: ImportRollbackDeps,
): Promise<{ deleted: number }> {
  try {
    const db = await openDB(deps)
    try {
      const all = (await withStore<ImportRollbackSnapshot[]>(db, 'readonly', (store) => store.getAll())) ?? []
      const sorted = [...all].sort((a, b) => b.createdAt - a.createdAt)
      const expired = sorted.filter((s) => now - s.createdAt > IMPORT_ROLLBACK_SNAPSHOT_TTL_MS)
      const overLimit = sorted
        .filter((s) => now - s.createdAt <= IMPORT_ROLLBACK_SNAPSHOT_TTL_MS)
        .slice(IMPORT_ROLLBACK_MAX_SNAPSHOTS)
      const doomed = new Set([...expired, ...overLimit].map((s) => s.id))
      for (const id of doomed) {
        await withStore(db, 'readwrite', (store) => store.delete(id))
      }
      return { deleted: doomed.size }
    } finally {
      db.close()
    }
  } catch {
    return { deleted: 0 }
  }
}

/**
 * 保存一份快照到 IndexedDB；写盘失败返回 `{ ok: false }`（调用方降级为内存态）。
 * 绝不抛错：备份是尽力而为的补救，失败也不该打断导入流程本身。
 */
export async function saveImportRollbackSnapshot(
  snapshot: ImportRollbackSnapshot,
  deps?: ImportRollbackDeps,
): Promise<{ ok: boolean }> {
  try {
    const db = await openDB(deps)
    try {
      await withStore(db, 'readwrite', (store) => store.put(snapshot))
    } finally {
      db.close()
    }
    await pruneImportRollbackSnapshots(snapshot.createdAt, deps)
    return { ok: true }
  } catch {
    return { ok: false }
  }
}

/** 读一份快照：IndexedDB → 内存层；都没有返回 null */
export async function readImportRollbackSnapshot(
  id: string,
  deps?: ImportRollbackDeps,
): Promise<ImportRollbackSnapshot | null> {
  try {
    const db = await openDB(deps)
    try {
      const row = await withStore<ImportRollbackSnapshot | undefined>(db, 'readonly', (store) => store.get(id))
      if (row) return row
    } finally {
      db.close()
    }
  } catch {
    /* 降级到内存层 */
  }
  return memorySnapshots.get(id) ?? null
}

/** 列出快照摘要（指纹级，不含全量 payload）；IndexedDB 不可用时只列内存层 */
export async function listImportRollbackSnapshots(deps?: ImportRollbackDeps): Promise<ImportRollbackSnapshotSummary[]> {
  const summaries: ImportRollbackSnapshotSummary[] = []
  try {
    const db = await openDB(deps)
    try {
      const all = (await withStore<ImportRollbackSnapshot[]>(db, 'readonly', (store) => store.getAll())) ?? []
      for (const row of all) summaries.push(summarizeImportRollbackSnapshot(row))
    } finally {
      db.close()
    }
  } catch {
    /* 降级到内存层 */
  }
  for (const row of memorySnapshots.values()) {
    if (!summaries.some((s) => s.id === row.id)) summaries.push(summarizeImportRollbackSnapshot(row))
  }
  return summaries.sort((a, b) => b.createdAt - a.createdAt)
}

/** 删除一份快照（两层都清，失败不抛） */
export async function deleteImportRollbackSnapshot(id: string, deps?: ImportRollbackDeps): Promise<void> {
  memorySnapshots.delete(id)
  try {
    const db = await openDB(deps)
    try {
      await withStore(db, 'readwrite', (store) => store.delete(id))
    } finally {
      db.close()
    }
  } catch {
    /* 尽力而为 */
  }
}

/* ==========================================================================
 * 落库前入口：抓快照 → 委托提供方 / 持久化基线；无快照不落库
 * ========================================================================== */

/**
 * 导入前读当前文件夹：读不出来返回 null，调用方按「快照建不出来」拦住落库。
 * （parseLocalFolders 本身不抛：损坏的夹子列表按空处理；这里只防 getItem 抛错。）
 * 原私有于 bookmark-importer.tsx，PR1 抽出供统一入口与主链共用，逻辑逐字等价。
 */
export function readCurrentFoldersForRollback(): LocalFolder[] | null {
  try {
    return parseLocalFolders(readRaw(LOCAL_FOLDERS_STORAGE_KEY))
  } catch {
    return null
  }
}

/**
 * 导入执行前必须先调的入口（`executeImport` 在任何写入之前调它）。
 *
 * 1. 先纯函数抓快照：抓不出来（`ok: false`）→ 调用方**必须停止导入**，
 *    一条也不写；
 * 2. 有提供方：委托 `takeSnapshot(label, state)`，拿到 id 即 `workspace` 层，
 *    不再本地另存；提供方返回 null / 无 id / 抛错 → 落回基线；
 * 3. 无提供方：IndexedDB 持久化，成功为 `indexeddb` 层，失败降级为 `memory`
 *    层（快照对象仍在内存里，本次会话内可恢复），`persisted: false` 如实标出。
 */
export async function prepareImportRollbackPoint(
  label: string,
  favorites: unknown,
  folders: unknown,
  deps?: ImportRollbackDeps,
): Promise<PrepareImportRollbackResult> {
  const snapshot = captureImportRollbackSnapshot(label, favorites, folders)
  if (!snapshot) {
    return { ok: false, reason: '导入前无法建立回滚快照：本地收藏读不出来（可能损坏或存储不可用），已停止写入，未导入任何内容。' }
  }
  const provider = getImportRollbackSnapshotProvider()
  if (provider && typeof provider.takeSnapshot === 'function') {
    try {
      const returned = await provider.takeSnapshot(label, {
        favorites: snapshot.favorites,
        folders: snapshot.folders,
        fingerprint: snapshot.fingerprint,
      })
      const providerSnapshotId = readProviderSnapshotId(returned)
      if (providerSnapshotId) {
        return { ok: true, point: { snapshot, tier: 'workspace', providerSnapshotId, persisted: true } }
      }
      // 提供方没给 id = 没接管：不伪造 id，落回基线
    } catch {
      // 提供方抛错 = 没接管：落回基线，不阻塞导入
    }
  }
  const saved = await saveImportRollbackSnapshot(snapshot, deps)
  if (saved.ok) {
    return { ok: true, point: { snapshot, tier: 'indexeddb', providerSnapshotId: null, persisted: true } }
  }
  memorySnapshots.set(snapshot.id, snapshot)
  return { ok: true, point: { snapshot, tier: 'memory', providerSnapshotId: null, persisted: false } }
}

/**
 * 恢复入口：按回滚点把导入前状态拿回来，调用方再写回收藏与文件夹。
 * `workspace` 层先委托提供方恢复，失败 / 无提供方时回落到本快照的 payload
 * （同会话内内存里一定有；跨会话从 IndexedDB 重读）。
 * 返回的 `restoredFrom` 必须如实写进 UI，不许把基线恢复说成工作区恢复。
 */
export async function restoreImportRollbackSnapshot(
  point: ImportRollbackPoint,
  deps?: ImportRollbackDeps,
): Promise<
  | { ok: true; restoredFrom: 'workspace' | 'local'; snapshot: ImportRollbackSnapshot }
  | { ok: false; error: string }
> {
  if (point.tier === 'workspace' && point.providerSnapshotId) {
    const provider = getImportRollbackSnapshotProvider()
    if (provider && typeof provider.restoreSnapshot === 'function') {
      try {
        const returned = await provider.restoreSnapshot(point.providerSnapshotId)
        if (returned === false || returned === null || returned === undefined) {
          // 提供方明确没恢复：回落本地 payload，而不是报成功
        } else {
          return { ok: true, restoredFrom: 'workspace', snapshot: point.snapshot }
        }
      } catch {
        /* 回落本地 payload */
      }
    }
  }
  const snapshot = (await readImportRollbackSnapshot(point.snapshot.id, deps)) ?? point.snapshot
  if (!snapshot || !Array.isArray(snapshot.favorites)) {
    return { ok: false, error: '回滚快照找不到了（可能已被清理），无法恢复到导入前状态。' }
  }
  return { ok: true, restoredFrom: 'local', snapshot }
}

/* ==========================================================================
 * UI 文案：按实际层级如实写。基线层绝不许写成「已接入工作区快照」。
 * ========================================================================== */

/** Step 4 确认区：执行前的降级声明（按提供方是否挂载分支，组件只负责分支、不编文案） */
export const IMPORT_ROLLBACK_BASELINE_NOTICE =
  '回滚保护：本地基线——导入前会在本机备份当前收藏（IndexedDB），导入后可撤销恢复；工作区快照未就绪，尚未接入。'
export const IMPORT_ROLLBACK_WORKSPACE_NOTICE =
  '回滚保护：工作区快照已就绪——导入前会由工作区快照保护当前收藏。'

export function describeImportRollbackTier(tier: ImportRollbackTier): string {
  if (tier === 'workspace') return '已接入工作区快照：导入前状态已由工作区快照保护。'
  if (tier === 'indexeddb') {
    return '本地基线回滚：导入前收藏已备份到本机（IndexedDB），可从导入汇总页恢复；工作区快照未就绪，尚未接入。'
  }
  return '回滚快照仅保留在当前页面内存中（本机存储不可用），关闭或刷新页面后无法恢复导入前状态；工作区快照未就绪。'
}

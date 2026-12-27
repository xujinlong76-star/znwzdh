/**
 * 本地收藏夹（P2：匿名用户也能组织收藏）。
 *
 * 背景：收藏夹此前**只有云端一份**——`/favorites` 的文件夹面板在 `cloudIdentity`
 * 为空时整块不渲染。于是匿名用户能收藏、能导出，却不能分组，而页面文案一直说着
 * "无需登录"（能力与承诺不对等）。
 *
 * 设计约束（都很硬）：
 *  1. **只能加新 localStorage 键**：`navhub.favorites.v1` 等既有键名与结构不可改
 *     （仓库注释明示"改了等于丢老用户收藏"）。这里用全新的
 *     `navhub.favorites.folders.v1`，与收藏本体分开存，互不影响。
 *  2. **登录后云端是事实源**：本地夹子在同步时按名称推送到云端（同名复用、异名新建），
 *     之后以云端 id 为准；本地表只作为匿名期与离线的缓存。
 *  3. **id 必须可区分来源**：本地 id 带 `local-` 前缀，云端 id 是 uuid。
 *     混用会让"这个 folderId 到底该推给谁"变得不可判定——同步分支正是靠这个区分。
 */
import { generateIdWithFallback } from './secure-random'

/** 与 lib/identity.ts 同一套安全随机+会话熵降级：无 Web Crypto 仍要能建夹子且不跨用户碰撞 */
function randomId(): string {
  return generateIdWithFallback()
}

export const LOCAL_FOLDER_PREFIX = 'local-'

/** 本地夹子唯一的存储键：/favorites 与 /import 必须共用，分流导入才能保留文件夹层级 */
export const LOCAL_FOLDERS_STORAGE_KEY = 'navhub.favorites.folders.v1'

export interface LocalFolder {
  id: string
  name: string
  sort: number
  createdAt: number
}

/** 收藏夹名：与云端一致的上限（30），前后空白不算长度 */
export const FOLDER_NAME_MAX = 30

/** 生成本地收藏夹 id（前缀 + uuid，便于与云端 id 区分） */
export function newLocalFolderId(): string {
  return LOCAL_FOLDER_PREFIX + randomId()
}

/** 是否为本地收藏夹 id */
export function isLocalFolderId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(LOCAL_FOLDER_PREFIX)
}

/** 名称归一化：去空白 + 截断；空名称返回 null（调用方据此拒绝创建） */
export function normalizeFolderName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim().slice(0, FOLDER_NAME_MAX)
  return name.length > 0 ? name : null
}

/**
 * 解析本地存储里的收藏夹列表。
 *
 * 存储损坏 / 结构不符时返回空数组而不是抛错：与收藏本体的 `loadLocal` 不同，
 * 这里没有"原样保留坏数据等用户决定"的必要——夹子是衍生数据，最坏结果是用户
 * 重新建几个分组，而抛错会让整个收藏页打不开。
 */
export function parseLocalFolders(raw: string | null): LocalFolder[] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const out: LocalFolder[] = []
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const name = normalizeFolderName(row.name)
    if (!name) continue
    const id = typeof row.id === 'string' && row.id ? row.id : newLocalFolderId()
    out.push({
      id,
      name,
      sort: Number.isFinite(row.sort) ? Number(row.sort) : 0,
      createdAt: Number.isFinite(row.createdAt) ? Number(row.createdAt) : 0,
    })
  }
  return out
}

// 把本机收藏夹列表序列化为 JSON 字符串（存 localStorage 用）
export function serializeLocalFolders(folders: LocalFolder[]): string {
  return JSON.stringify(folders)
}

/** 新建：重名直接拒绝（云端也没有 (user_id,name) 唯一约束，但 UI 上重名无法区分） */
export function addLocalFolder(
  folders: LocalFolder[],
  name: string,
  now: number,
): { ok: true; folders: LocalFolder[]; folder: LocalFolder } | { ok: false; error: string } {
  const normalized = normalizeFolderName(name)
  if (!normalized) return { ok: false, error: '收藏夹名称不能为空' }
  if (folders.some((f) => f.name === normalized)) return { ok: false, error: '已存在同名收藏夹' }
  const folder: LocalFolder = {
    id: newLocalFolderId(),
    name: normalized,
    sort: folders.length,
    createdAt: now,
  }
  return { ok: true, folders: [...folders, folder], folder }
}

/**
 * 重命名本机收藏夹：新名经规范化后为空时原样返回，否则只改目标夹名称。
 * @param folders 本机收藏夹列表
 * @param id 待重命名的收藏夹 id
 * @param name 新名称
 * @returns 重命名后的收藏夹列表
 */
export function renameLocalFolder(folders: LocalFolder[], id: string, name: string): LocalFolder[] {
  const normalized = normalizeFolderName(name)
  if (!normalized) return folders
  // 与云端改名同口径：撞已有同名（大小写不敏感）拒绝改名，原样返回
  if (folders.some((f) => f.id !== id && f.name.trim().toLowerCase() === normalized.toLowerCase())) return folders
  return folders.map((f) => (f.id === id ? { ...f, name: normalized } : f))
}

/**
 * 删除收藏夹：返回新列表 + 受影响的收藏数与 siteId 列表。
 * 与云端语义一致——文件夹下的收藏**不删**，只是失去分组（folderId 置空）。
 * affectedSiteIds 供撤销用：删夹恢复要把成员 folderId 指回去，之前这里
 * 只返回 affected: 0 占位，撤销拿不到真列表。
 */
export function removeLocalFolder(
  folders: LocalFolder[],
  id: string,
  items?: Array<{ siteId: string; folderId?: string | null }>,
): { folders: LocalFolder[]; affected: number; affectedSiteIds: string[] } {
  const affectedSiteIds = items
    ? items.filter((i) => i.folderId === id).map((i) => i.siteId)
    : []
  return {
    folders: folders.filter((f) => f.id !== id),
    affected: affectedSiteIds.length,
    affectedSiteIds,
  }
}

/** 每个收藏夹下的条目数（用于文件夹胶囊上的计数） */
export function countByFolder<T extends { folderId?: string | null }>(
  items: T[],
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const item of items) {
    const key = item.folderId ?? ''
    if (!key) continue
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/**
 * 本地夹子 → 云端推送计划（登录同步时用）。
 *
 * 规则：按名称匹配云端已有夹子——同名则复用其 id（本地引用改指向云端 id），
 * 异名则新建。返回 `mapping`（本地 id → 云端 id）供调用方改写收藏的 folderId。
 */
export function planFolderUpload(
  local: LocalFolder[],
  remote: Array<{ id: string; name: string }>,
): { mapping: Map<string, string>; toCreate: LocalFolder[] } {
  const mapping = new Map<string, string>()
  const remoteByName = new Map(remote.map((r) => [r.name, r]))
  const toCreate: LocalFolder[] = []
  for (const folder of local) {
    const hit = remoteByName.get(folder.name)
    if (hit) mapping.set(folder.id, hit.id)
    else toCreate.push(folder)
  }
  return { mapping, toCreate }
}

/**
 * 上云后仍须留在本机的本地夹子：只移除已成功映射到云端 id 的夹子。
 *
 * 部分新建失败时未映射夹子必须保留——整表清空会让它们的分组连同
 * 条目 folderId 指向一起丢失，且下次登录无从重试。
 */
export function remainingLocalFoldersAfterUpload(
  local: LocalFolder[],
  mapping: ReadonlyMap<string, string>,
): LocalFolder[] {
  return local.filter((folder) => !mapping.has(folder.id))
}

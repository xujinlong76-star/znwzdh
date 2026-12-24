/**
 * 统一导入入口（导入旁路收口 PR1，线127 brief 定版 / 线174 两修正）。
 *
 * 三铁律（William 2026-11-29 定）：原始文件纯本地解析、隐私链接不出端、
 * 落库前必打回滚快照。此前各导入旁路直接调 `favorites.importJson` 落库，
 * 绕过快照与隐私分流；批量导入统一走本入口，顺序写死：
 *
 *   ① 逐条 `inspectPrivacy` 分流计数（私密条目仍进个人收藏——铁律是
 *      「不出端 / 不进公共收录」，分流产物是计数 + 文案 + 未来外发防线）；
 *   ② 空集直接返回，不打无意义快照；
 *   ③ 读当前文件夹 / 打回滚快照，任一失败 → 一条不写（零调用）；
 *   ④ 按 chunk 组 `{version:1, items}` 逐批写，聚合计数；
 *   ⑤ 任一 chunk 失败立即停，返回带回滚点 + 已写计数，调用方必须能撤销。
 *
 * 本文件禁止任何网络调用（守卫静态断言锁死）：私密条目不存在外发路径。
 * 也不 import hook：`importJson` / 当前收藏由调用方经 deps 注入，
 * 防循环依赖与 bundle 膨胀（按钮是 /me/data 动态 chunk）。
 */

import { IMPORT_PRIVATE_CHUNK_SIZE } from './import-dedup-report'
import { inspectPrivacy } from './import-workbench'
import {
  prepareImportRollbackPoint,
  readCurrentFoldersForRollback,
  restoreImportRollbackSnapshot,
  type ImportRollbackPoint,
} from './import-rollback-snapshot'
import { LOCAL_FOLDERS_STORAGE_KEY, serializeLocalFolders, type LocalFolder } from './favorites-folders'
import { writeRawOrThrow } from './browser-storage'

export interface GuardedImportItem {
  siteId: string
  title: string
  href: string
  /** description/note/tags/folderId/createdAt 等原样透传，不丢字段 */
  [key: string]: unknown
}

/** importJson 内部原语的返回形状（与 useFavorites 定义处一致，不 import hook） */
export interface GuardedImportJsonResult {
  ok: boolean
  imported: number
  updated: number
  alreadyExisted: number
  addedSiteIds: string[]
  skippedInvalid: number
  error?: string
}

export interface GuardedImportDeps {
  /** 全部可注入，默认接真实实现；测试靠注入，不 mock 模块 */
  preparePoint?: typeof prepareImportRollbackPoint
  readFolders?: () => LocalFolder[] | null
  /** 调用方传 favorites 的 importJson 原语（lib 不 import hook） */
  importJson: (json: string) => GuardedImportJsonResult
  /** 调用方传 favorites.items（快照素材） */
  currentFavorites: readonly unknown[]
}

export type GuardedImportResult =
  | {
      ok: true
      point: ImportRollbackPoint | null
      imported: number
      updated: number
      alreadyExisted: number
      skippedInvalid: number
      addedSiteIds: string[]
      privateCount: number
      privateReasons: Record<string, number>
    }
  | {
      ok: false
      reason: string
      point: ImportRollbackPoint | null
      imported: number
      addedSiteIds: string[]
      privateCount: number
    }

/**
 * 全仓唯一允许的 importJson 直写点（守卫扫描集合含本处 1 条）：
 * 导入写入与撤销回灌都经这里组 payload，不再各写一份。
 */
function callImportJson(
  deps: { importJson: GuardedImportDeps['importJson'] },
  items: readonly unknown[],
): GuardedImportJsonResult {
  return deps.importJson(JSON.stringify({ version: 1, items }))
}

export async function guardedImportFavorites(
  input: { label: string; items: readonly GuardedImportItem[]; chunkSize?: number },
  deps: GuardedImportDeps,
): Promise<GuardedImportResult> {
  // ① 隐私分流计数（唯一家 inspectPrivacy）：私密仍进个人收藏，只计数聚合
  let privateCount = 0
  const privateReasons: Record<string, number> = {}
  for (const item of input.items) {
    const verdict = inspectPrivacy(item.href)
    if (verdict.blocked) {
      privateCount += 1
      privateReasons[verdict.reason] = (privateReasons[verdict.reason] ?? 0) + 1
    }
  }

  // ② 空集：不打无意义快照、不写任何条目
  if (input.items.length === 0) {
    return {
      ok: true,
      point: null,
      imported: 0,
      updated: 0,
      alreadyExisted: 0,
      skippedInvalid: 0,
      addedSiteIds: [],
      privateCount: 0,
      privateReasons: {},
    }
  }

  // ③ 落库前回滚快照：文件夹读不出来 / 快照建不出来 → 一条不写
  const readFolders = deps.readFolders ?? readCurrentFoldersForRollback
  const folders = readFolders()
  if (folders === null) {
    return {
      ok: false,
      reason: '导入前无法读取当前文件夹，回滚快照建不出来，已停止写入，未导入任何内容。',
      point: null,
      imported: 0,
      addedSiteIds: [],
      privateCount,
    }
  }
  const preparePoint = deps.preparePoint ?? prepareImportRollbackPoint
  const prepared = await preparePoint(input.label, deps.currentFavorites, folders)
  if (!prepared.ok) {
    return {
      ok: false,
      reason: prepared.reason,
      point: null,
      imported: 0,
      addedSiteIds: [],
      privateCount,
    }
  }
  const point = prepared.point

  // ④ chunk 写 + 聚合；⑤ 任一 chunk 失败立即停，带回滚点与已写计数返回
  const chunkSize =
    input.chunkSize && Number.isFinite(input.chunkSize) && input.chunkSize > 0
      ? Math.floor(input.chunkSize)
      : IMPORT_PRIVATE_CHUNK_SIZE
  let imported = 0
  let updated = 0
  let alreadyExisted = 0
  let skippedInvalid = 0
  const addedSiteIds: string[] = []
  for (let start = 0; start < input.items.length; start += chunkSize) {
    const chunk = input.items.slice(start, start + chunkSize)
    const result = callImportJson(deps, chunk)
    if (!result.ok) {
      return {
        ok: false,
        reason: result.error ?? '本地存储不可用',
        point,
        imported,
        addedSiteIds,
        privateCount,
      }
    }
    imported += result.imported
    updated += result.updated
    alreadyExisted += result.alreadyExisted
    skippedInvalid += result.skippedInvalid
    addedSiteIds.push(...result.addedSiteIds)
  }
  return {
    ok: true,
    point,
    imported,
    updated,
    alreadyExisted,
    skippedInvalid,
    addedSiteIds,
    privateCount,
    privateReasons,
  }
}

export interface GuardedRestoreDeps {
  importJson: GuardedImportDeps['importJson']
  /** 调用方传 snapshotAndRemoveLocal（lib 不 import hook）；删新增进回收站 */
  removeLocal?: (siteIds: string[], source: 'batch') => unknown
  restoreSnapshot?: typeof restoreImportRollbackSnapshot
  /** 写回导入前文件夹；默认与主链同口径（writeRawOrThrow，失败抛错） */
  writeFolders?: (folders: LocalFolder[]) => void
}

export type GuardedRestoreResult =
  | { ok: true; restoredFrom: 'workspace' | 'local' }
  | { ok: false; stage: 'snapshot' | 'remove' | 'favorites' | 'folders'; error: string }

/**
 * 撤销组合（仿主链 restoreImportRollback 口径）：取回快照 → 删本次新增
 * （进回收站）→ 回灌导入前收藏 → 写回文件夹。任一步失败结构化返回
 * stage，文件夹失败单独一档，绝不假报成功。
 */
export async function restoreGuardedImport(
  point: ImportRollbackPoint,
  addedSiteIds: readonly string[],
  deps: GuardedRestoreDeps,
): Promise<GuardedRestoreResult> {
  const restoreSnapshot = deps.restoreSnapshot ?? restoreImportRollbackSnapshot
  const restored = await restoreSnapshot(point)
  if (!restored.ok) {
    return { ok: false, stage: 'snapshot', error: restored.error }
  }
  if (addedSiteIds.length > 0) {
    if (!deps.removeLocal) {
      return { ok: false, stage: 'remove', error: '撤销入口未接通删除原语，恢复未完成' }
    }
    const removed = deps.removeLocal([...addedSiteIds], 'batch')
    if (!removed) {
      return { ok: false, stage: 'remove', error: '本机存储不可用，恢复未完成' }
    }
  }
  const back = callImportJson(deps, restored.snapshot.favorites)
  if (!back.ok) {
    return { ok: false, stage: 'favorites', error: '新增条目已删除，但导入前收藏恢复失败' }
  }
  try {
    const writeFolders =
      deps.writeFolders ??
      ((folders: LocalFolder[]) => writeRawOrThrow(LOCAL_FOLDERS_STORAGE_KEY, serializeLocalFolders(folders)))
    writeFolders(restored.snapshot.folders)
  } catch {
    return {
      ok: false,
      stage: 'folders',
      error: '收藏已恢复到导入前，但文件夹恢复失败（本机存储不可用），请手动检查分组。',
    }
  }
  return { ok: true, restoredFrom: restored.restoredFrom }
}

'use client'

/** 收藏夹 v1：localStorage 优先；登录后合并云端（siteId 并集、createdAt 新者胜），本地作离线缓存。 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { addFavorite, listFavorites, removeFavorite, syncFavoritesBatch, updateFavoriteMeta, type FavoriteSyncOp, type HubFavorite, type HubFavoriteFolder, type HubFavoriteSyncItem, type HubFavoritesSyncPayload } from '@/lib/navhub-api/favorites'
import { describeDegrade } from '@/lib/degrade'
import {
  mergeCloudFavorites,
  mergeCloudRows,
  fillLocalGaps,
  type CloudFavoriteLike,
} from '@/lib/favorites-merge'
import { fingerprintUrl } from '@/lib/import-workbench'
import { normalizeQuicklinkPrefix, validateQuicklink } from '@/lib/quicklinks'
import { getIdentity } from '@/lib/identity'
import {
  FAVORITES_STORAGE_KEY,
  corruptBackupKey,
  describeCorruptFavorites,
  parseFavorites,
} from '@/lib/favorites-storage'
import {
  enterInbox,
  markTriageRead,
  promoteToPermanent,
  readTriageSettings,
  renewInbox,
  resolveTriageStatus,
  settleTriage,
  type TriageSettings,
} from '@/lib/favorites-triage'
import {
  readShelvedFavorites,
  shelveItems,
  unshelveItems,
  writeShelvedFavorites,
} from '@/lib/favorites-shelved'
import {
  addManualHibernated,
  readManualHibernated,
  removeManualHibernated,
  writeManualHibernated,
} from '@/lib/favorites-hibernation'
import { resolveMovedSiteIdById } from '@/lib/favorites-live-resolve'
/**
 * 全局撤销（第 1 层：8 秒内存撤销）+ 回收站（第 2 层：30 天持久快照）。
 * 删除与写回收站同一次 persist 语义内完成：先改 navhub.favorites.v1，
 * persist 成功后再把快照推进回收站键——persist 失败时回收站里不留
 * 「没删成」的快照；写回收站失败时删除仍执行，但 trashError
 * 会把失败报出来（该条只能靠云端墓碑恢复，文案需诚实）。
 */
import {
  UNDO_WINDOW_MS,
  clearGlobalUndo,
  newUndoBatchId,
  newUndoId,
  popGlobalUndo,
  pushGlobalUndo,
  type UndoEntry,
} from '@/lib/undo-stack'
import {
  addToTrash,
  insertRestoredFavorites,
  pruneExpiredTrash,
  readTrash,
  removeFromTrash,
  writeTrash,
  type TrashedFavorite,
  type TrashSource,
} from '@/lib/favorites-trash'
import { onStorageChange, readRaw, readRawOrThrow, removeRaw, writeRaw, writeRawOrThrow } from '@/lib/browser-storage'
import { epochResetNeeded, readSeenClearEpoch, writeSeenClearEpoch } from '@/lib/favorites-clear-epoch'
import { clearOutbox, writeConflicts } from '@/lib/favorites-sync-outbox'
import { __resetRestoreAtForTests, clearRestoreAt, readRestoreAtOverrides, setRestoreAt } from './favorites-restore-at'
export { __resetRestoreAtForTests, readRestoreAtOverrides } from './favorites-restore-at'


const KEY = FAVORITES_STORAGE_KEY

export interface LocalFavorite {
  siteId: string
  title: string
  href: string
  icon?: string
  description?: string
  note?: string
  /** 标签（T22）：≤8 个、各 ≤24 字符（写入端截断归一）；undefined = 未打标签 */
  tags?: string[]
  /** 云端收藏夹 id（匿名/离线时为空，登录后由云端元数据合并） */
  folderId?: string | null
  createdAt: number
  /**
   * 内容最后改动时间（毫秒，U-371）。
   * 同步 op 的 at 取它——离线改备注/标签/移夹后它才是最新的，createdAt 是
   * 收藏创建时间，拿它当 at 会让 LWW 把离线改动当旧事件跳过。
   * 缺失时回退 createdAt（老数据 / 云端全量合并前）；只由内容写入点
   * （toggle 新增、applyMetaUpdate、importJson、恢复）维护，打开/分流
   * 等本机私有变化不碰它。
   */
  updatedAt?: number
  /**
   * 上次从「重温」入口打开的时间（本机私有，见 lib/resurface）。
   * 只由 recordOpened 写：不置脏、不推云端——同步 ops 只带
   * folderId/note/tags/quicklink 对，打开时间不是收藏内容；云端合并（mergeCloudFavorites /
   * applyFavoriteDelta）都从本地缓存 spread 保留它，同步不会把它洗掉。
   */
  lastOpenedAt?: number
  /**
   * 参数化快捷链接（Quicklink）：
   * quickPrefix 是归一后的前缀（小写、不含 `!`，如 gh），templateUrl 是
   * 含恰好一个 `{q}` 的绝对 http(s) URL。href 保持站点本身地址，
   * 不要把模板塞进 href。判定：templateUrl 存在当且仅当是 quicklink。
   * 已进云端同步契约（favorites.quick_prefix/template_url 成对落库，
   * FavoriteSyncOp 与服务端校验同口径）：换设备登录后模板跟收藏一起回来。
   */
  quickPrefix?: string
  templateUrl?: string
  /**
   * 待读分流（v1 本地 only，不进同步 ops、不进云端）：
   * triageStatus 缺失 = permanent（祖父规则：老收藏没有分流字段，
   * 绝不能把存量收藏扫进 24 小时箱）；triageAt 是进入当前状态的毫秒时间戳，
   * 缺失时回退 createdAt。云端合并（mergeCloudFavorites / applyFavoriteDelta）
   * 都从本地缓存 spread 保留它，同步不会把它洗掉；云端新条目没有它 → permanent。
   */
  triageStatus?: 'inbox' | 'read' | 'permanent'
  triageAt?: number
}

/**
 * 读本地收藏。**必须把「读不出来」和「没有数据」分开**：
 * 以前的 `catch { return [] }` 让「存储坏了」和「还没收藏过」看起来一模一样，
 * 紧接着任何一次写入就会把用户的收藏覆盖成一条新记录。
 */

function loadLocal(): { items: LocalFavorite[]; blocked: string | null } {
  if (typeof window === 'undefined') return { items: [], blocked: null }
  let raw: string | null
  try {
    raw = readRawOrThrow(KEY)
  } catch {
    // 连读都不让读（隐私模式 / 权限被拒）：同样不能拿空列表去覆盖，
    // 但要说清楚是「存储不可用」，而不是「数据损坏」
    return {
      items: [],
      blocked: '浏览器不允许读写本地存储（隐私模式或权限被拒），本次收藏改动无法保存。',
    }
  }
  const { items, corrupt } = parseFavorites<LocalFavorite>(raw)
  return { items, blocked: corrupt ? describeCorruptFavorites() : null }
}

// 写收藏到 localStorage；写失败返回 false，让调用方按“未落盘”处理
function saveLocal(items: LocalFavorite[]): boolean {
  try {
    writeRawOrThrow(KEY, JSON.stringify(items))
    return true
  } catch {
    // 存储满 / 隐私模式：内存态仍然有效，刷新丢失。
    // 返回 false 让调用方按「写盘失败」处理——绝不能让调用方以为已落盘，
    // 否则本机与云端会静默分叉（见 settleFavoritesOnLoad）。
    return false
  }
}

interface UpdateMetaOpts {
  /** false = 不推撤销条（登录迁移重映射、删夹恢复等内部调用） */
  pushUndo?: boolean
  /** 撤销时刻（毫秒）：同步 add op 的 at 用它而不是 createdAt，否则 LWW
   *  会被墓碑的 updated_at 挡掉，撤销在云端活不过来 */
  restoreAt?: number
  /** 移夹撤销条的主文案（调用方知道目标夹名时传，如 "已将 1 条收藏移至「X」"） */
  undoLabel?: string
  /** 移夹撤销条合并用的目标夹名（批量移夹合并后重算文案用） */
  undoDetail?: string
}

interface ClearOpts {
  /** false = 不推撤销条（账号删除：云端已清空，撤销无意义）。
   *  同时也不写回收站快照——账号删除只清收藏本体，绝不碰回收站键
   *  navhub.favorites.trash.v1；trash 键本身绝不被清掉，旧快照保留。 */
  pushUndo?: boolean
  /** 清空时一并被清掉的夹子快照（clearCloud 还 setFolders([]) 时传） */
  folders?: Array<{ id: string; name: string; sort: number; createdAt: number }>
  /** 撤销清空时把夹子恢复回去（调用方提供 setFolders/setLocalFolders 闭包） */
  restoreFolders?: (folders: Array<{ id: string; name: string; sort: number; createdAt: number }>) => void
}

export interface FavoritesApi {
  items: LocalFavorite[]
  ready: boolean
  /**
   * 非 null 时表示**存储读不出来**：此时所有写入都会被拒绝（原样保留坏数据，
   * 等着用户决定是备份重置还是另作处理）。界面必须把这句话显示出来，
   * 否则用户点收藏会「没反应」—— 那比原来的静默覆盖更让人困惑。
   */
  storageBlocked: string | null
  isFavorite: (siteId: string) => boolean
  toggle: (site: Omit<LocalFavorite, 'createdAt'>) => Promise<boolean>
  remove: (siteId: string) => void
  /**
   * 撤销最近一次可撤销操作（栈顶，8 秒窗口内）。
   * 无条目 / 已过期时 ok=false；条消失 = 撤销失效（D1），后备是回收站 30 天。
   */
  undoLast: () => Promise<{ ok: boolean; message?: string }>
  /** 回收站里的条目（本机，订阅 navhub_trash_updated 刷新） */
  trashItems: TrashedFavorite[]
  /** 回收站条数（收藏页角标用） */
  trashCount: number
  /** 最近一次写回收站失败的原因（配额满等）；有值时页面必须显示出来 */
  trashError: string | null
  /**
   * 从回收站恢复：按原位插回（已有同站时跳过），置脏并记恢复时刻供同步
   * LWW 用。返回实际恢复 / 跳过的 siteId（写不进去时 restored 为空）。
   */
  restoreFavorites: (
    items: Array<LocalFavorite & { index?: number }>,
  ) => { restored: string[]; skipped: string[] }
  /** 收藏管理：更新本地缓存的文件夹/备注（云端写入由调用方 best-effort 处理） */
  updateMeta: (siteId: string, patch: { folderId?: string | null; note?: string | null; tags?: string[] | null; quickPrefix?: string | null; templateUrl?: string | null }, opts?: UpdateMetaOpts) => boolean
  /**
   * 记一次「从重温入口打开」：只写本机 lastOpenedAt，不置脏、不调云端。
   * 打开时间是本机行为记录，不是收藏内容——推上云端没有消费方，还会让
   * 每次重温都产生一次无意义的同步 op。now 可注入（测试用确定时钟）。
   * 待读分流：inbox 条目同时完成 inbox → read 跃迁（triageAt = now）；
   * read 再打开不动（不续 30 天），permanent 打开不变。
   */
  recordOpened: (siteId: string, now?: number) => boolean
  /** 待读分流：把一条收藏晋升到永久库（inbox/read → permanent，不可逆向自动降级） */
  promoteFavorite: (siteId: string, now?: number) => boolean
  /** 待读分流：待读箱内一键续期（triageAt = now，重新获得完整窗口，仍在 inbox） */
  renewInbox: (siteId: string, now?: number) => boolean
  /** 待读分流：手动移出（仅 inbox/read 进已移出区；写已移出区失败时不移出） */
  shelveFavorite: (siteId: string, now?: number) => boolean
  /**
   * 待读分流：从已移出区恢复一条收藏。destination 默认 permanent；
   * 选 inbox 时重新打上待读戳（分流开关关着时回落到 permanent）。
   */
  restoreShelved: (
    siteId: string,
    destination?: 'inbox' | 'permanent',
    now?: number,
  ) => { ok: boolean; error?: string }
  /** 待读分流：从已移出区逐条真删除（调用方先二次确认） */
  deleteShelved: (siteId: string) => boolean
  /** 待读分流：清空已移出区（调用方先二次确认，文案写明不可恢复） */
  clearShelved: () => boolean
  /**
   * 冬眠收藏：手动冬眠一条永久收藏（只写本机手动集合，不移出、不删除、
   * 不置脏、不推云端）。待读箱 / 已读不参与——它们有自己的到期流转。
   * 写不进去返回 false，收藏留在原处。
   */
  hibernateFavorite: (siteId: string, now?: number) => boolean
  /**
   * 冬眠收藏：唤醒一条收藏（移出手动集合 + 记一次打开，天数归零，
   * 自动冬眠的同样靠打开唤醒）。写不进去返回 false，不留半截状态。
   */
  wakeFavorite: (siteId: string, now?: number) => boolean
  /**
   * 本次打开时结算移出的条数（>0 时页面要给用户一次可见提示，绝不静默）。
   * 后续写入不重置它——横幅由页面自己的「知道了」状态关掉。
   */
  settledExpiredCount: number
  /** 结算时写已移出区失败的原因（有值时收藏留在原处，页面要把原因显示出来） */
  triageSettleError: string | null
  /** 删除收藏夹后批量置空 folderId（一次持久化 + 一次脏标记，T16） */
  clearFolderForItems: (siteIds: string[]) => boolean
  /** 登录同步成功后用云端列表整体替换本地（云端是事实源，避免删除被本地缓存复活） */
  replaceAll: (items: LocalFavorite[], opts?: { preserveDirty?: boolean }) => boolean
  /**
   * 清空全部收藏：进撤销条 + 回收站（D7：清空保留两步按钮确认，但确认后
   * 同样进撤销条 + 回收站）。账号删除时传 { pushUndo: false }（云端已
   * 清空，撤销无意义）；回收站快照照写，trash 键本身绝不被清掉。
   */
  clear: (opts?: ClearOpts) => void
  /**
   * 为下一次 clear() 登记「撤销时连夹子一起恢复」的快照。
   *
   * 为什么要拆成两次调用：清空云端入口的接线被 identity-ready 守卫钉死为
   * 无参 `favorites.clear()`（见 app/favorites/page.tsx 的 clearCloud），
   * 夹子快照不能再走 clear 的 opts 参数；改由本方法在 clear() 之前同步
   * 登记，clear() 消费一次后即失效（与 opts 混用时 opts 优先）。
   * 登记与 clear() 之间不许 await：否则别的 clear 可能先把它消费掉。
   */
  prepareClearRestore: (
    folders: NonNullable<ClearOpts['folders']>,
    restoreFolders: NonNullable<ClearOpts['restoreFolders']>,
  ) => void
  /**
   * 用户显式重置：先把读不出来的原数据备份到隔离键，再写空列表。
   * 返回值说明备份到底成没成 —— 调用方要照着它措辞，不能一律说「已备份」
   * （配额满时原数据其实没留住，那句承诺会让用户以为还能找回）。
   */
  resetLocal: () => { backedUp: boolean }
  exportJson: (resolvedItems?: readonly LocalFavorite[], staleSnapshot?: boolean) => string
  /**
   * `imported` 是本次实际新增数（第 2 批第 11 项诚实性修复：旧语义把
   * “通过校验的条数”都算成新增，已存在 100 条再导同一文件也会报
   * “已导入 100 条”）；`updated` 是已存在、字段不同而被更新的
   * 已存条目数（指纹命中整对象更新；仅 siteId 命中时只合并用户字段，
   * 展示字段不动）；`alreadyExisted` 是已存在且内容一致被跳过的条数；
   * `addedSiteIds` 是本次新增的 siteId，供导入撤销（favorite.import-batch）用。
   * 合并键是指纹优先、siteId 兜底（fingerprintUrl，SSOT）；仅 siteId 命中时
   * 不碰展示字段，见下方合并分支。siteId 生成本身不动。
   */
  importJson: (json: string) => {
    ok: boolean
    imported: number
    updated: number
    alreadyExisted: number
    addedSiteIds: string[]
    skippedInvalid: number
    error?: string
  }
}

/* ---------------------------- 模块级共享状态 ---------------------------- */

type FavoritesSnapshot = {
  items: LocalFavorite[]
  blocked: string | null
  settledExpiredCount: number
  triageSettleError: string | null
  /** 最近一次写回收站失败的原因；null = 最近一次写回收站成功（或未写过） */
  trashError: string | null
}

let sharedFavorites: LocalFavorite[] = []
let sharedBlocked: string | null = null
let sharedFavoriteIdSet: Set<string> = new Set()
let favoritesSnapshot: FavoritesSnapshot = {
  items: sharedFavorites,
  blocked: sharedBlocked,
  settledExpiredCount: 0,
  triageSettleError: null,
  trashError: null,
}
let favoritesInitialized = false
let favoritesGlobalListenersBound = false
const favoritesListeners = new Set<() => void>()

// 首次调用加载并结算本地收藏，绑定跨标签页刷新监听（只绑一次）
function ensureFavoritesInitialized(): void {
  if (typeof window === 'undefined') return
  if (!favoritesInitialized) {
    favoritesInitialized = true
    const loaded = loadLocal()
    const settled = settleFavoritesOnLoad(loaded.items, loaded.blocked)
    applyLocalFavorites({
      items: settled.items,
      blocked: loaded.blocked,
      settledExpiredCount: settled.expiredCount,
      triageSettleError: settled.error,
    })
  }
  if (!favoritesGlobalListenersBound) {
    favoritesGlobalListenersBound = true
    const refresh = () => applyLocalFavorites(loadLocal())
    window.addEventListener('navhub_workbench_updated', refresh)
    onStorageChange(refresh)
  }
}

/**
 * 唯一写入口：更新模块状态并同步通知所有订阅实例。
 * snapshot 必须换新引用，useSyncExternalStore 才会判定为变更。
 * settledExpiredCount / triageSettleError 不传时沿用旧值——日常写入
 * （toggle / recordOpened …）不该把「本次打开结算移出了 N 条」的横幅悄悄清掉。
 */
function applyLocalFavorites(next: {
  items: LocalFavorite[]
  blocked: string | null
  settledExpiredCount?: number
  triageSettleError?: string | null
  trashError?: string | null
}) {
  sharedFavorites = next.items
  sharedBlocked = next.blocked
  // 去重/心形态用的 id 集合存归一后 id：已下线站点的旧 id（如 remove.bg 的
  // nav-03b44480b539）与新 id（Pixlr 的 nav-6f5f8bed5bfb）算同一站，
  // 否则旧收藏用户再 pin 新站会收出两行完全相同的卡片。
  sharedFavoriteIdSet = new Set(next.items.map((i) => resolveMovedSiteIdById(i.siteId)))
  favoritesSnapshot = {
    items: next.items,
    blocked: next.blocked,
    settledExpiredCount: next.settledExpiredCount ?? favoritesSnapshot.settledExpiredCount,
    triageSettleError: next.triageSettleError ?? favoritesSnapshot.triageSettleError,
    trashError: next.trashError ?? favoritesSnapshot.trashError,
  }
  for (const listener of favoritesListeners) listener()
}

/** 卡片专用细粒度订阅：仅当当前 siteId 的收藏布尔态变化时触发重渲染（0 重复 listener、0 readTrash 读盘） */
export function useIsFavorite(siteId: string): boolean {
  useEffect(() => {
    ensureFavoritesInitialized()
  }, [])
  return useSyncExternalStore(
    subscribeFavorites,
    () => sharedFavoriteIdSet.has(resolveMovedSiteIdById(siteId)),
    () => false,
  )
}

/** 同步读取当前存储阻塞提示（供轻量 FavoriteButton 命令式点击检查） */
export function getFavoritesStorageBlocked(): string | null {
  ensureFavoritesInitialized()
  return sharedBlocked
}

/**
 * 删除收藏的云端行：已存行 id 与已迁移时的 canonical id 各删一次（P1）。
 *
 * 匿名路径没有登录批量双 remove 兜底：只删旧 id 行时，DELETE 落在已墓碑
 * 的旧行上（changes=0，仍回 200），云端 NEW 行纹丝不动，下次同步复活。
 * 登录路径多一次幂等 DELETE，无害（服务端 remove 在不存在的行上也会
 * 落墓碑，但两次都是同一删除意图，不产生新的清理墓碑问题）。
 */
/**
 * 同一站点云端 toggle 写串行链（连点竞态，台账 E6）。
 *
 * 本地态在点击时同步翻转、顺序天然正确；但云端 add/remove 是两个独立
 * 请求，连点两次（收藏→取消）时后发的 DELETE 可能先于 POST 落地，
 * 云端留下一行本地已取消的收藏，下次同步把它复活。按 canonicalId
 * 把云端写排成一条链，前一个请求 settle 后才发下一个，顺序与点击
 * 顺序一致。不同站点互不阻塞。链尾自动清理，不留内存残留。
 */
const cloudToggleChains = new Map<string, Promise<void>>()

function enqueueCloudToggle(canonicalId: string, op: () => Promise<void>): Promise<void> {
  const prev = cloudToggleChains.get(canonicalId) ?? Promise.resolve()
  const run = prev.then(op, op)
  const tail = run.then(
    () => {},
    () => {},
  )
  cloudToggleChains.set(canonicalId, tail)
  void tail.then(() => {
    if (cloudToggleChains.get(canonicalId) === tail) cloudToggleChains.delete(canonicalId)
  })
  return run
}

async function removeFavoriteBothIds(identity: string, storedId: string): Promise<void> {
  await removeFavorite(identity, storedId)
  const canonicalId = resolveMovedSiteIdById(storedId)
  if (canonicalId !== storedId) await removeFavorite(identity, canonicalId)
}

/** 命令式切换单站收藏（与 useFavorites().toggle 完全同源，不订阅全量列表） */
export async function toggleFavoriteSite(
  site: Omit<LocalFavorite, 'createdAt'>,
): Promise<boolean> {
  ensureFavoritesInitialized()
  if (sharedBlocked) return sharedFavoriteIdSet.has(resolveMovedSiteIdById(site.siteId))
  const current = sharedFavorites
  const canonicalId = resolveMovedSiteIdById(site.siteId)
  const existed = sharedFavoriteIdSet.has(canonicalId)
  const now = Date.now()
  const fresh: LocalFavorite = readTriageSettings().enabled
    ? enterInbox({ ...site, createdAt: now, updatedAt: now }, now)
    : { ...site, createdAt: now, updatedAt: now }
  if (existed) {
    // 下线迁移：已存的可能是旧 id（如 remove.bg 的 nav-03b44480b539），
    // 删除必须按已存行的真实 siteId，否则删不到行、界面留下一行重复 Pixlr。
    const stored = current.find((i) => resolveMovedSiteIdById(i.siteId) === canonicalId)
    const storedId = stored?.siteId ?? site.siteId
    const removed = snapshotAndRemoveLocal([storedId], 'single')
    if (!removed) return existed
    const entry = buildRemoveUndoEntry(removed.removed, removed.batchId)
    if (entry) pushGlobalUndo(entry)
    markDirty([storedId])
    const identity = getIdentity()
    if (identity) await enqueueCloudToggle(canonicalId, () => removeFavoriteBothIds(identity, storedId))
    return !existed
  }
  const next = [fresh, ...current]
  applyLocalFavorites({ items: next, blocked: sharedBlocked })
  if (!saveLocal(next)) return existed
  markDirty([site.siteId])
  const identity = getIdentity()
  if (identity) {
    // S0：云端写 canonical id——旧 id（如 remove.bg）只留在本地行里，
    // 绝不以 add 推回云端（推回会复活云端旧行）；本地行本身不动，
    // 归一由同步合并层负责。remove 仍按已存行真实 id，不动。
    await enqueueCloudToggle(canonicalId, async () => {
      await addFavorite(identity, canonicalId)
    })
  }
  return !existed
}

/** 写回收站失败时把原因记进快照（页面必须显示出来，不能静默） */
function reportTrashError(message: string | null): void {
  applyLocalFavorites({ items: sharedFavorites, blocked: sharedBlocked, trashError: message })
}

/**
 * 模块级持久化（hook 的 persist 与撤销闭包共用同一份）：
 * storageBlocked 时拒绝一切写入（含撤销写入），绝不覆盖原数据。
 */
function persistLocalFavorites(next: LocalFavorite[]): boolean {
  if (sharedBlocked) return false
  applyLocalFavorites({ items: next, blocked: sharedBlocked })
  return saveLocal(next)
}

/**
 * 同步结果落地：把 syncFavoritesToCloud 算好的 nextItems 写回本地。
 *
 * 绝不能顺手 clearDirty()：同步内已按 appliedIds 精确清掉已确认的脏键，
 * 剩下的脏键是被 LWW 跳过待重推的、或同步在途用户新改的——全清会让
 * 这些改动永久丢失重试。落地时把当前脏行合并进快照（同 id 以本地脏行
 * 为准、快照外脏行补回），在途新增/改备注不被同步开始时的快照抹掉。
 */
export function applySyncNextItems(nextItems: LocalFavorite[]): boolean {
  ensureFavoritesInitialized()
  const dirty = readDirty()
  if (dirty.size === 0) return persistLocalFavorites(nextItems)
  const dirtyLocal = sharedFavorites.filter((i) => dirty.has(i.siteId))
  const dirtyById = new Map(dirtyLocal.map((i) => [i.siteId, i]))
  const merged = nextItems.map((i) => dirtyById.get(i.siteId) ?? i)
  const present = new Set(merged.map((i) => i.siteId))
  for (const item of dirtyLocal) {
    if (!present.has(item.siteId)) merged.push(item)
  }
  return persistLocalFavorites(merged)
}

/**
 * 删除前快照进回收站（写回收站先剪枝；失败只报 trashError，不拦删除）。
 * 返回 false = 写回收站失败（删除本身仍继续，调用方不得因此回滚）。
 */
function snapshotToTrash(
  removed: Array<{ item: LocalFavorite; index: number }>,
  source: TrashSource,
  batchId: string,
  now: number,
): boolean {
  if (removed.length === 0) return true
  const current = pruneExpiredTrash(readTrash(), now)
  const next = addToTrash(
    current,
    removed.map((r) => ({ ...r.item, index: r.index, source })),
    batchId,
    now,
    source,
  )
  if (!writeTrash(next)) {
    reportTrashError('回收站写不进去（本机存储写不进去），这次删除只能靠云端墓碑恢复')
    return false
  }
  reportTrashError(null)
  return true
}

/** 把一批 siteId 从回收站里清掉（恢复成功后调用；失败不影响恢复本身） */
function dropFromTrash(siteIds: string[]): void {
  if (siteIds.length === 0) return
  const state = readTrash()
  let next = state
  for (const id of siteIds) {
    next = removeFromTrash(next, id).state
  }
  if (next !== state) writeTrash(next)
}

type RemovedFavoriteSnapshot = { item: LocalFavorite; index: number }

/** 仅供测试：直接设定模块级共享收藏（不走 React hook、不写盘） */
export function __setSharedFavoritesForTests(items: LocalFavorite[], blocked: string | null = null): void {
  applyLocalFavorites({ items, blocked, trashError: null })
}

/** 仅供测试：读模块级共享收藏 */
export function __getSharedFavoritesForTests(): LocalFavorite[] {
  return sharedFavorites
}

/** 仅供测试隔离：清空共享收藏 + 脏标记 + 恢复时刻覆盖 + 全局撤销栈 */
export function __resetFavoritesForTests(): void {
  sharedFavorites = []
  sharedBlocked = null
  favoritesSnapshot = { items: [], blocked: null, settledExpiredCount: 0, triageSettleError: null, trashError: null }
  memoryDirty = null
  try {
    if (typeof window !== 'undefined') {
      removeRaw(DIRTY_KEY)
      __resetRestoreAtForTests()
    }
  } catch {
    // 忽略
  }
  clearGlobalUndo()
}

/**
 * 删除的本地核心（remove / toggle 取消分支 / clear 共用）：
 * 先改 navhub.favorites.v1，persist 成功后再把快照推进回收站键。
 * persist 失败返回 null（调用方按「没删成」处理，不推云端、不推撤销条），
 * 且回收站里不留「没删成」的快照；写回收站失败仍按现有设计报 trashError
 * 不拦删除（该条只能靠云端墓碑恢复）。
 * opts.expectedCreatedAt（11b CAS）：只删 createdAt 与期望一致的条目；
 * 不一致的跳过（不删、不进 trash），计入返回值 skippedSiteIds。
 * 无 opts 时与原来完全一致。
 * 11b：persist 成功后内部 markDirty（实际删掉的 siteId 集）——脏标记
 * 不能只靠 hook 的 remove / toggle 在外层补：pin 撤销（lib/home-batch-undo
 * 的闭包）与导入撤销（bookmark-importer 的 undoRun）都直接调本函数，
 * 调不到模块私有的 markDirty；若 pin 与撤销之间已发生过一次云端同步，
 * 外层不补、内部不置脏，撤销的 remove op 就不会再派生、云端残留该收藏。
 * 内部置脏对已有调用方无害：markDirty 是 Set 并集、幂等（重复调同一批
 * id 不产生新 op）；hook 的 remove / toggle 在外层再调一次只是重复并集。
 * 同步/恢复流程不调本函数（syncFavoritesToCloud、restoreRemovedFavorites、
 * replaceAll 都不经过这里），不存在回声或脏标记污染；persist 失败返回
 * null 之前不置脏（本地没变，绝不能推 remove 把云端收藏误删）。
 * CAS 跳过的条目不置脏（只对 removedIds 置脏）。
 */
export function snapshotAndRemoveLocal(
  siteIds: string[],
  source: TrashSource,
  opts?: { expectedCreatedAt?: ReadonlyMap<string, number> },
): { removed: RemovedFavoriteSnapshot[]; batchId: string; skippedSiteIds: string[] } | null {
  const now = Date.now()
  const batchId = newUndoBatchId()
  const ids = new Set(siteIds)
  const expected = opts?.expectedCreatedAt
  const removed: RemovedFavoriteSnapshot[] = []
  const skippedSiteIds: string[] = []
  sharedFavorites.forEach((item, index) => {
    if (!ids.has(item.siteId)) return
    // CAS：期望 createdAt 与现条目不一致 = 8 秒内该站已被删后重建，
    // 删旧条目的撤销不能误删新条目，跳过（不删、不进 trash）。
    if (expected?.has(item.siteId) && expected.get(item.siteId) !== item.createdAt) {
      skippedSiteIds.push(item.siteId)
      return
    }
    removed.push({ item, index })
  })
  const removedIds = new Set(removed.map((r) => r.item.siteId))
  const next = sharedFavorites.filter((i) => !removedIds.has(i.siteId))
  if (!persistLocalFavorites(next)) return null
  // 11b：内部置脏（见本函数头注释）——只对实际删掉的 id 置脏，CAS 跳过的
  // 不置脏；外层调用方再调一次 markDirty 是幂等重复并集，无害。
  markDirty([...removedIds])
  snapshotToTrash(removed, source, batchId, now)
  return { removed, batchId, skippedSiteIds }
}

/**
 * 批量新增的本地核心（pin 改走 store 的写入口，11b）：
 * 按 siteId 对 sharedFavorites 做 dedup——已存在 → skipped，不写；
 * 传入列表内重复的 siteId 同样只留第一次出现（先出现者胜）。
 * 再按 URL 指纹（fingerprintUrl，SSOT，与导入路径同口径）做第二层 dedup：
 * 同一站点经不同 URL 写法到达（如带 www / 带 utm 参数 / 尾斜杠 /
 * http 与 https）指纹相同，只留第一次出现，其余进 skippedSiteIds。
 * 指纹为空（非 http(s) 或非法 href，fingerprintUrl 返回 ''）时绝不按指纹去重，
 * 只按 siteId dedup——空指纹之间不能互相撞上。
 * 新条目整块前插（保持传入顺序在前，与旧逐站 unshift 的“后 pin 者在前”
 * 不同：批量 pin 的展示顺序应与选中顺序一致）。
 * 成功后 markDirty(addedIds)，下次同步自动推 add op；无新增时不写盘、
 * 直接返回空 added（no-op 不应因存储不可用而失败）；persist 失败返回 null。
 */
export function addFavoritesLocal(
  items: LocalFavorite[],
): { added: LocalFavorite[]; skippedSiteIds: string[] } | null {
  // 下线迁移：已存旧 id（如 remove.bg）与新 id（Pixlr）按归一后 id 去重，
  // 否则批量 pin 会把同一站收两次（两站 href 指纹不同，指纹层拦不住）。
  const existing = new Set(sharedFavorites.map((i) => resolveMovedSiteIdById(i.siteId)))
  const existingFingerprints = new Set(
    sharedFavorites.map((i) => fingerprintUrl(i.href)).filter((fp) => fp !== ''),
  )
  const added: LocalFavorite[] = []
  const skippedSiteIds: string[] = []
  for (const item of items) {
    if (existing.has(resolveMovedSiteIdById(item.siteId))) {
      skippedSiteIds.push(item.siteId)
      continue
    }
    const fp = fingerprintUrl(item.href)
    if (fp !== '' && existingFingerprints.has(fp)) {
      skippedSiteIds.push(item.siteId)
      continue
    }
    existing.add(resolveMovedSiteIdById(item.siteId))
    if (fp !== '') existingFingerprints.add(fp)
    // U-371：新 pin 的条目带上更新时刻（没有就回退 createdAt），
    // 否则同步 op.at 回退到 createdAt——对新条目两者本就同一时刻。
    added.push({ ...item, updatedAt: updatedAtOf(item) })
  }
  if (added.length === 0) return { added, skippedSiteIds }
  const next = [...added, ...sharedFavorites]
  if (!persistLocalFavorites(next)) return null
  markDirty(added.map((i) => i.siteId))
  return { added, skippedSiteIds }
}

/**
 * 清空的本地核心（模块级：hook 的 clear 与测试共用同一份）：
 * 顺序与 snapshotAndRemoveLocal 同款——先 persist([]) 清本体，成功后
 * 再写回收站快照；persist 失败返回 null（调用方按「没清成」处理，
 * 不推撤销条），回收站里不留「没清成」的快照。
 * opts.pushUndo === false（账号删除）时绝不写回收站键：只清本体 +
 * 置脏，回收站里的旧快照原样保留（清账号是另一回事）。
 * 返回的 now 是快照与撤销条共用的时刻（createdAt/expiresAt 用它）。
 */
export function clearFavoritesLocal(
  opts?: Pick<ClearOpts, 'pushUndo'>,
): { removed: RemovedFavoriteSnapshot[]; batchId: string; now: number } | null {
  const current = sharedFavorites
  const siteIds = current.map((i) => i.siteId)
  const removed: RemovedFavoriteSnapshot[] = current.map((item, index) => ({ item, index }))
  const batchId = newUndoBatchId()
  const now = Date.now()
  // persist 成功才置脏：写不进说明本地没变，此时推 remove 会把云端收藏误删
  if (!persistLocalFavorites([])) return null
  markDirty(siteIds)
  if (opts?.pushUndo !== false) snapshotToTrash(removed, 'clear', batchId, now)
  return { removed, batchId, now }
}

/**
 * 把一批已删收藏按原位插回（撤销 / 回收站恢复共用）。
 * at 一律取撤销时刻 Date.now()，不能用原 createdAt（见 RESTORE_AT_KEY 注释）。
 */
export function restoreRemovedFavorites(
  removed: RemovedFavoriteSnapshot[],
  source: 'undo' | 'trash',
): { ok: boolean; message?: string } {
  if (sharedBlocked) return { ok: false, message: '本机存储不可用，恢复未完成' }
  const restoreAt = Date.now()
  // U-371：恢复是此刻的一次内容改动，记更新时刻（op.at 仍以 restoreAt
  // 覆盖为准，见下；updatedAt 只是让恢复后的条目自带正确的水位）。
  const restoredIds = new Set(removed.map((r) => r.item.siteId))
  const stamped = insertRestoredFavorites(sharedFavorites, removed).map((i) =>
    restoredIds.has(i.siteId) ? { ...i, updatedAt: restoreAt } : i,
  )
  const next = stamped
  if (!persistLocalFavorites(next)) return { ok: false, message: '本机存储写不进去，恢复未完成' }
  const ids = removed.map((r) => r.item.siteId)
  markDirty(ids)
  setRestoreAt(ids, restoreAt)
  if (source === 'undo') dropFromTrash(ids)
  return { ok: true }
}

/** 构造一条删除撤销条目（单条 / 批量共用；0 条返回 null） */
export function buildRemoveUndoEntry(
  removed: RemovedFavoriteSnapshot[],
  batchId: string,
): UndoEntry | null {
  if (removed.length === 0) return null
  const now = Date.now()
  const kind = removed.length === 1 ? 'favorite.remove' : 'favorite.remove-batch'
  const label =
    removed.length === 1
      ? `已删除「${removed[0]!.item.title}」`
      : `已删除 ${removed.length} 条收藏`
  return {
    id: newUndoId(),
    batchId,
    kind,
    label,
    createdAt: now,
    expiresAt: now + UNDO_WINDOW_MS,
    count: removed.length,
    trashRef: { batchId, count: removed.length },
    undo: async () => restoreRemovedFavorites(removed, 'undo'),
  }
}

/**
 * 导入类写入的 updatedAt 回退（U-371）：文件里带就用文件的，没有就用
 * createdAt，再没有用现在——绝不能留 undefined 让 op.at 回退到更旧的值。
 */
function updatedAtOf(item: { updatedAt?: unknown; createdAt?: unknown }): number {
  if (typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)) return item.updatedAt
  if (typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)) return item.createdAt
  return Date.now()
}

/**
 * 更新一条收藏的 meta（模块级：hook 的 updateMeta 与撤销闭包共用同一份，
 * 不捕获 hook 闭包——撤销闭包可能在若干次渲染后才执行，hook 的 persist
 * 会过期，模块级的 persistLocalFavorites 读的是实时 sharedBlocked）。
 *
 * folderId 变化时推一条 move-folder 撤销（D3：改名进栈、备注/标签不进栈；
 * quicklink 同样不进栈）。opts.pushUndo=false 供内部调用（登录迁移重
 * 映射、删夹恢复）——那些不是用户的"移动"动作，推了反而污染撤销栈。
 */
export function applyMetaUpdate(
  siteId: string,
  patch: { folderId?: string | null; note?: string | null; tags?: string[] | null; quickPrefix?: string | null; templateUrl?: string | null },
  opts?: UpdateMetaOpts,
): boolean {
  const current = sharedFavorites
  const target = current.find((i) => i.siteId === siteId)
  if (!target) return false
  const fromFolderId = target.folderId ?? null
  const folderChanged = patch.folderId !== undefined && patch.folderId !== fromFolderId
  const next = current.map((i) => {
    if (i.siteId !== siteId) return i
    const merged: LocalFavorite = { ...i }
    if (patch.folderId !== undefined) merged.folderId = patch.folderId
    // note 允许显式传 null（清空备注），落盘统一成 undefined 保持旧数据形状；
    // ≤200 字是云端契约，超长在写入端就截断（输入框另有 maxLength 双保险）
    if (patch.note !== undefined) {
      const note = patch.note ?? undefined
      merged.note = note && note.length > 200 ? note.slice(0, 200) : note
    }
    // 标签（T22）：null = 清除；数组做与云端同口径的归一（≤8 个、各 ≤24 字符、去重）
    if (patch.tags !== undefined) {
      const tags = patch.tags ?? undefined
      if (!tags || tags.length === 0) {
        merged.tags = undefined
      } else {
        const seen = new Set<string>()
        for (const raw of tags) {
          if (typeof raw !== 'string') continue
          const tag = raw.trim().slice(0, 24)
          if (!tag) continue
          seen.add(tag)
          if (seen.size >= 8) break
        }
        merged.tags = seen.size > 0 ? [...seen] : undefined
      }
    }
    // 快捷链接（已进云端同步，成对）：null = 清除；前缀写入即归一
    // （trim → 去首个 `!` → 小写），与 validateQuicklink 同口径。
    // 模板合法性不在这里拦：录入 UI（/favorites）与 importJson 在写入前
    // 已校验，quicklinkFromFavorite 在读取时还会再验一次；服务端落库
    // 时还会收敛非法对（normalizeQuicklinkPair）。
    if (patch.quickPrefix !== undefined) {
      const normalized = patch.quickPrefix == null ? '' : normalizeQuicklinkPrefix(patch.quickPrefix)
      merged.quickPrefix = normalized || undefined
    }
    if (patch.templateUrl !== undefined) {
      const template = patch.templateUrl == null ? '' : patch.templateUrl.trim()
      merged.templateUrl = template || undefined
    }
    // U-371：同步字段（夹子/备注/标签/Quicklinks 对）变了 = 内容改动，记更新
    // 时刻，同步 op 的 at 用它。quicklink 已进同步契约，改它同样记——否则
    // LWW 会把这次改动当旧事件吞掉，另一台设备永远拿不到新模板。
    if (
      patch.folderId !== undefined ||
      patch.note !== undefined ||
      patch.tags !== undefined ||
      patch.quickPrefix !== undefined ||
      patch.templateUrl !== undefined
    ) {
      merged.updatedAt = Date.now()
    }
    return merged
  })
  const ok = persistLocalFavorites(next)
  // 文件夹 / 备注也是待推变更：页面会 best-effort 直连云端，失败时批量同步是兜底通道
  if (!ok) return false
  markDirty([siteId])
  // 撤销恢复的条目在云端是"刚被改过的行"：同步 add op 的 at 必须用撤销
  // 时刻，否则 LWW 会把这次恢复当旧事件跳过。
  if (opts?.restoreAt !== undefined) setRestoreAt([siteId], opts.restoreAt)
  if (folderChanged && opts?.pushUndo !== false) {
    const now = Date.now()
    pushGlobalUndo({
      id: newUndoId(),
      batchId: newUndoBatchId(),
      kind: 'favorite.move-folder',
      label: opts?.undoLabel ?? '已移动 1 条收藏',
      detail: opts?.undoDetail,
      createdAt: now,
      expiresAt: now + UNDO_WINDOW_MS,
      count: 1,
      undo: async () => {
        const restored = applyMetaUpdate(siteId, { folderId: fromFolderId }, { pushUndo: false, restoreAt: Date.now() })
        return restored
          ? { ok: true }
          : { ok: false, message: '这条收藏找不到了，移夹撤销未完成' }
      },
    })
  }
  return true
}

/** 已移出区有变化时通知订阅它的页面（收藏页角标、已移出视图）刷新计数 */
function dispatchShelvedUpdated(): void {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('navhub_shelved_updated'))
  } catch {
    // 事件派发失败不阻断移出本身：页面下次挂载时会重读
  }
}

/**
 * 到期结算的编排（打开时跑一次，不靠后台任务；SSR 不跑——只在客户端 effect 里调用）：
 * settleTriage 分区 → expired 逐条 shelveItems 进已移出区并写盘 →
 * 每条走现有 remove 的墓碑路（置脏 + 云端 remove）→ survivors 一次 persist。
 * 写已移出区失败时整批不移出：收藏留在原处，并把原因交回（页面要显示出来）。
 * survivors 写盘失败时同样整批不移出：已移出区已写、云端 remove 尚未发出，
 * 此时若返回 survivors，本机仍留过期项——与已移出区写失败同口径。
 * 用户不开站就不过期——接受的语义，文案不承诺「准时」。
 */
function settleFavoritesOnLoad(
  items: LocalFavorite[],
  blocked: string | null,
  now: number = Date.now(),
  settings: TriageSettings = readTriageSettings(),
): { items: LocalFavorite[]; expiredCount: number; error: string | null } {
  // 存储读不出来时绝不能拿空列表/部分列表去覆盖：结算的前提是「读到了全量」
  if (blocked) return { items, expiredCount: 0, error: null }
  const { items: survivors, expired } = settleTriage(items, settings, now)
  if (expired.length === 0) return { items, expiredCount: 0, error: null }
  let shelved = readShelvedFavorites()
  for (const item of expired) {
    const originStatus = resolveTriageStatus(item, now)
    shelved = shelveItems(
      shelved,
      item,
      now,
      originStatus === 'read' ? 'read' : 'inbox',
      item.triageAt,
    )
  }
  if (!writeShelvedFavorites(shelved)) {
    return {
      items,
      expiredCount: 0,
      error: '已移出区写不进去，过期待读还留在原处（本机存储写不进去，稍后再试）',
    }
  }
  // survivors 一次 persist（不走逐条 remove：那会把同一份列表序列化 N 次）。
  // 写盘失败时整批不移出：返回原列表 + 原因，跳过 markDirty / 云端 remove——
  // 否则已移出区已写、云端已删，本机却仍留过期项，三端分叉。
  if (!saveLocal(survivors)) {
    return {
      items,
      expiredCount: 0,
      error: '本机收藏写不进去，过期待读还留在原处（本机存储写不进去，稍后再试）',
    }
  }
  // 到期是「移走」不是静默删除：云端也要删（墓碑路），否则换设备登录会把它复活
  markDirty(expired.map((i) => i.siteId))
  const identity = getIdentity()
  if (identity) {
    for (const item of expired) void removeFavoriteBothIds(identity, item.siteId)
  }
  dispatchShelvedUpdated()
  return { items: survivors, expiredCount: expired.length, error: null }
}

// 订阅收藏变更（供 useSyncExternalStore 用），返回取消订阅函数
function subscribeFavorites(listener: () => void): () => void {
  favoritesListeners.add(listener)
  return () => {
    favoritesListeners.delete(listener)
  }
}

// 取当前收藏快照（供 useSyncExternalStore 用）
function getFavoritesSnapshot(): FavoritesSnapshot {
  return favoritesSnapshot
}

/**
 * 收藏主 hook：模块级共享状态，所有实例订阅同一份快照，任何写入都通知全体重渲染。
 * 读写本地 localStorage，同步失败时通过状态提示；撤销走 8 秒窗口，过期后备是回收站。
 * @returns 收藏列表与 toggle/remove/undoLast/importJson/sync 等操作
 */
export function useFavorites(): FavoritesApi {
  /**
   * 模块级共享状态（useSyncExternalStore）。
   *
   * 为什么不再用每实例 useState：同文档内的 `storage` 事件不会触发（浏览器规范），
   * 而 `persist` 原先也不派发任何事件——收藏页里每张卡的 <FavoriteButton> 是
   * 独立实例，点星取消收藏后卡片不消失、筛选计数不同步，只能刷新页面。
   * 现在所有实例订阅同一份模块状态，任何一次写入都通知全体重渲染。
   */
  const snap = useSyncExternalStore(subscribeFavorites, getFavoritesSnapshot, getFavoritesSnapshot)
  const { items, blocked: storageBlocked } = snap
  const [ready, setReady] = useState(() => favoritesInitialized)
  /** 回收站版本号：navhub_trash_updated / storage 事件来时刷新 trashItems */
  const [trashVersion, setTrashVersion] = useState(0)
  // 过期剪枝只作用于本地视图：启动或刷新时绝不能改写回收站存储键。
  // ready 前（SSR/水合首帧）不剪枝：回收站是纯本地数据，服务端恒空；
  // 且渲染期读 Date.now() 在 Cache Components 预渲染会被判 unstable value。
  const trashItems = useMemo(
    () => (ready ? pruneExpiredTrash(readTrash(), Date.now()).items : []),
    [trashVersion, ready],
  )
  const trashCount = trashItems.length

  useEffect(() => {
    ensureFavoritesInitialized()
    setReady(true)
    const refreshTrash = () => setTrashVersion((v) => v + 1)
    const offStorageChange = onStorageChange(refreshTrash)
    window.addEventListener('navhub_trash_updated', refreshTrash)
    return () => {
      offStorageChange()
      window.removeEventListener('navhub_trash_updated', refreshTrash)
    }
  }, [])

  const persist = useCallback(
    (next: LocalFavorite[]) => {
      // 读不出来就不写：宁可这次改动不生效，也不能覆盖掉用户原有的收藏
      if (storageBlocked) return false
      applyLocalFavorites({ items: next, blocked: storageBlocked })
      // 写盘失败也要如实返回 false：调用方据此决定是否置脏 / 调云端，
      // 否则本机没落盘却推了云端变更，两端分叉。
      return saveLocal(next)
    },
    [storageBlocked],
  )

  /** 用户显式重置：原数据先备份到 `.corrupt.<时间戳>`，再落到空列表 */
  const resetLocal = useCallback((): { backedUp: boolean } => {
    let backedUp = false
    try {
      const raw = readRaw(KEY)
      if (raw) {
        const backupKey = corruptBackupKey(Date.now())
        writeRawOrThrow(backupKey, raw)
        // 回读比对：setItem 在配额满时会抛（或静默失败），只按“调用过了”就宣称已备份，
        // 就是替用户把一个找不回数据的决定说成安全的。
        backedUp = readRaw(backupKey) === raw
      } else {
        // 本来就没有原文（存储里是空的）：没什么可备份的，重置依然是安全的
        backedUp = true
      }
    } catch {
      backedUp = false
    }
    // 重置意味着本地记录被丢弃：游标也必须一起清，否则下次增量会从「旧水位」
    // 开始，被清空的那段云端数据永远拉不回来（重拉全量是幂等的）。
    try {
      const identity = getIdentity()
      if (identity) removeRaw(SYNC_CURSOR_PREFIX + identity)
    } catch {
      // 清不掉游标不阻断重置；下次成功同步时会被新版本覆盖
    }
    applyLocalFavorites({ items: [], blocked: null })
    saveLocal([])
    // 重置 = 本地记录整体丢弃：脏标记一起清（游标上面已经清了，下次同步重拉全量，
    // 拉回来的内容就是云端事实源，没有「待推」可言）
    clearDirty()
    return { backedUp }
  }, [])

  const isFavorite = useCallback(
    (siteId: string) =>
      items.some((i) => resolveMovedSiteIdById(i.siteId) === resolveMovedSiteIdById(siteId)),
    [items],
  )

  /** 切换收藏状态，返回切换后是否已收藏 */
  const toggle = useCallback(async (site: Omit<LocalFavorite, 'createdAt'>): Promise<boolean> => {
    // 读共享状态（同步更新，包含本帧内已发生的写入），避免快速双击时两次都读到旧状态
    const current = sharedFavorites
    const canonicalId = resolveMovedSiteIdById(site.siteId)
    const existed = current.some((i) => resolveMovedSiteIdById(i.siteId) === canonicalId)
    const now = Date.now()
    // 待读分流：分流开关开着时新收进待读箱（inbox 戳 + triageAt = now）；
    // 关掉时新收藏直接进 permanent；老收藏不受影响（祖父规则）。
    const fresh: LocalFavorite = readTriageSettings().enabled
      ? enterInbox({ ...site, createdAt: now, updatedAt: now }, now)
      : { ...site, createdAt: now, updatedAt: now }
    if (existed) {
      // 取消收藏 = 删除：先快照进回收站、再改本地、再推撤销条（与 remove 同路）
      // 下线迁移：已存的可能是旧 id，删除按已存行的真实 siteId，否则删不到行。
      const stored = current.find((i) => resolveMovedSiteIdById(i.siteId) === canonicalId)
      const storedId = stored?.siteId ?? site.siteId
      const removed = snapshotAndRemoveLocal([storedId], 'single')
      // 写不进去就返回未改变的状态：调用方据此提示，界面不会出现「点了但没变化」
      if (!removed) return existed
      const entry = buildRemoveUndoEntry(removed.removed, removed.batchId)
      if (entry) pushGlobalUndo(entry)
      markDirty([storedId])
      const identity = getIdentity()
      if (identity) await enqueueCloudToggle(canonicalId, () => removeFavoriteBothIds(identity, storedId))
      return !existed
    }
    const next = [fresh, ...current]
    // 写不进去就返回未改变的状态：调用方据此提示，界面不会出现「点了但没变化」
    if (!persist(next)) return existed

    // 新增与取消都是待推变更：新增在本地列表里（同步推 add），
    // 取消后已不在本地列表（同步推 remove）——同一条置脏路径覆盖两种 op
    markDirty([site.siteId])

    // 异步尝试同步到云端（失败不影响本地态——离线优先）
    // S0：云端写 canonical id（与 toggleFavoriteSite 同理），本地行与脏标记仍用原始 id。
    const identity = getIdentity()
    if (identity) {
      await enqueueCloudToggle(canonicalId, async () => {
        await addFavorite(identity, canonicalId)
      })
    }
    return !existed
  }, [persist])

  const remove = useCallback((siteId: string) => {
    // 删除：先快照进回收站、再改本地、再推撤销条；写不进去整步不执行
    const removed = snapshotAndRemoveLocal([siteId], 'single')
    if (!removed) return
    const entry = buildRemoveUndoEntry(removed.removed, removed.batchId)
    if (entry) pushGlobalUndo(entry)
    // 本地已删：siteId 留在脏集合里、已不在本地列表，同步时生成 remove op 让云端也删
    markDirty([siteId])
    const identity = getIdentity()
    if (identity) void removeFavoriteBothIds(identity, siteId)
  }, [])

  const recordOpened = useCallback((siteId: string, now: number = Date.now()) => {
    const current = sharedFavorites
    if (!current.some((i) => i.siteId === siteId)) return false
    // 打开只 persist 本机（不 markDirty/不调云端）；inbox→read，read/permanent 不变。
    return persist(
      current.map((i) => (i.siteId === siteId ? { ...markTriageRead(i, now), lastOpenedAt: now } : i)),
    )
  }, [persist])

  /** 待读分流：晋升到永久库（本机私有字段变化，不置脏、不推云端） */
  const promoteFavorite = useCallback((siteId: string, now: number = Date.now()) => {
    const current = sharedFavorites
    const target = current.find((i) => i.siteId === siteId)
    if (!target || resolveTriageStatus(target, now) === 'permanent') return false
    return persist(current.map((i) => (i.siteId === siteId ? promoteToPermanent(i) : i)))
  }, [persist])

  /** 待读分流：待读箱内一键续期（本机私有字段变化，不置脏、不推云端） */
  const renewInboxItem = useCallback((siteId: string, now: number = Date.now()) => {
    const current = sharedFavorites
    const target = current.find((i) => i.siteId === siteId)
    if (!target || resolveTriageStatus(target, now) !== 'inbox') return false
    return persist(current.map((i) => (i.siteId === siteId ? renewInbox(i, now) : i)))
  }, [persist])

  /**
   * 待读分流：手动移出（仅 inbox/read）。编排与到期结算同款：
   * 先写已移出区，写不进去就不移出；再从活跃列表移除并走 remove 墓碑路。
   * persist 写不进去时把刚写入的已移出记录撤回，避免两边不一致。
   */
  const shelveFavorite = useCallback((siteId: string, now: number = Date.now()) => {
    const current = sharedFavorites
    const target = current.find((i) => i.siteId === siteId)
    if (!target) return false
    const status = resolveTriageStatus(target, now)
    if (status !== 'inbox' && status !== 'read') return false
    const nextShelved = shelveItems(readShelvedFavorites(), target, now, status, target.triageAt)
    if (!writeShelvedFavorites(nextShelved)) return false
    if (!persist(current.filter((i) => i.siteId !== siteId))) {
      writeShelvedFavorites(readShelvedFavorites().filter((i) => i.siteId !== siteId))
      return false
    }
    markDirty([siteId])
    const identity = getIdentity()
    if (identity) void removeFavoriteBothIds(identity, siteId)
    dispatchShelvedUpdated()
    return true
  }, [persist])

  /**
   * 待读分流：从已移出区恢复。先把记录从已移出区取出并写盘，
   * 再把收藏原文放回活跃列表（恢复默认进永久库；选 inbox 时重新打待读戳，
   * 分流开关关着时回落到 permanent）。放回写不进去时把记录写回已移出区。
   */
  const restoreShelved = useCallback((
    siteId: string,
    destination: 'inbox' | 'permanent' = 'permanent',
    now: number = Date.now(),
  ): { ok: boolean; error?: string } => {
    const { items: remaining, restored } = unshelveItems(readShelvedFavorites(), siteId)
    if (!restored) return { ok: false, error: '这条已移出记录找不到了' }
    if (!writeShelvedFavorites(remaining)) {
      return { ok: false, error: '已移出区写不进去，恢复未完成' }
    }
    const base: LocalFavorite = {
      siteId: restored.siteId,
      title: restored.title,
      href: restored.href,
      icon: restored.icon,
      description: restored.description,
      note: restored.note,
      tags: restored.tags,
      folderId: restored.folderId,
      createdAt: restored.createdAt,
      // U-371：从已移出区恢复是此刻的一次内容改动，记更新时刻，
      // 否则同步 op.at 回退到旧 createdAt，会被云端 LWW 跳过。
      updatedAt: now,
      quickPrefix: restored.quickPrefix,
      templateUrl: restored.templateUrl,
    }
    const entry =
      destination === 'inbox' && readTriageSettings().enabled ? enterInbox(base, now) : base
    const current = sharedFavorites
    const next = current.some((i) => i.siteId === siteId)
      ? current.map((i) => (i.siteId === siteId ? entry : i))
      : [entry, ...current]
    if (!persist(next)) {
      // 放回失败：把记录写回已移出区，收藏没有丢
      writeShelvedFavorites(shelveItems(remaining, restored, now, restored.originStatus, restored.originTriageAt))
      return { ok: false, error: '收藏写不进去，恢复未完成（本机存储写不进去）' }
    }
    markDirty([siteId])
    dispatchShelvedUpdated()
    return { ok: true }
  }, [persist])

  /** 待读分流：从已移出区逐条真删除（调用方先二次确认） */
  const deleteShelved = useCallback((siteId: string) => {
    const current = readShelvedFavorites()
    if (!current.some((i) => i.siteId === siteId)) return false
    const ok = writeShelvedFavorites(current.filter((i) => i.siteId !== siteId))
    if (ok) dispatchShelvedUpdated()
    return ok
  }, [])

  /** 待读分流：清空已移出区（调用方先二次确认，文案写明不可恢复） */
  const clearShelved = useCallback(() => {
    const ok = writeShelvedFavorites([])
    if (ok) dispatchShelvedUpdated()
    return ok
  }, [])

  /**
   * 冬眠收藏：手动冬眠一条永久收藏。只写本机手动集合（lib/favorites-hibernation），
   * 不碰收藏本体、不置脏、不推云端——冬眠是状态，不是删除也不是移出。
   * 待读箱 / 已读不参与（有自己的到期流转）；写不进去返回 false。
   */
  const hibernateFavorite = useCallback((siteId: string, now: number = Date.now()) => {
    const current = sharedFavorites
    const target = current.find((i) => i.siteId === siteId)
    if (!target) return false
    if (resolveTriageStatus(target, now) !== 'permanent') return false
    return writeManualHibernated(addManualHibernated(readManualHibernated(), siteId, now))
  }, [])

  /**
   * 冬眠收藏：唤醒一条收藏。先移出手动集合，再记一次打开（recordOpened，
   * 天数归零——自动冬眠的同样靠这一次打开脱离冬眠）。打开写不进去时把
   * 手动冬眠写回去，避免「集合里没了、打开又没记上」的半截状态。
   */
  const wakeFavorite = useCallback((siteId: string, now: number = Date.now()) => {
    const current = sharedFavorites
    if (!current.some((i) => i.siteId === siteId)) return false
    const { items: remaining, removed } = removeManualHibernated(readManualHibernated(), siteId)
    if (removed && !writeManualHibernated(remaining)) return false
    if (!recordOpened(siteId, now)) {
      if (removed) writeManualHibernated(addManualHibernated(remaining, siteId, now))
      return false
    }
    return true
  }, [recordOpened])

  /**
   * 更新一条收藏的 meta（实现在模块级 applyMetaUpdate：撤销闭包共用，
   * 不捕获 hook 闭包）。folderId 变化推 move-folder 撤销；备注/标签/
   * quicklink 不进栈（D3）。opts.pushUndo=false 供内部调用。
   */
  const updateMeta = useCallback((siteId: string, patch: { folderId?: string | null; note?: string | null; tags?: string[] | null; quickPrefix?: string | null; templateUrl?: string | null }, opts?: UpdateMetaOpts) => {
    return applyMetaUpdate(siteId, patch, opts)
  }, [])

  /**
   * 从回收站恢复：按原位插回（index 是删除前下标；已有同站时跳过），
   * 置脏并记恢复时刻供同步 LWW 用。写不进去时 restored 为空。
   */
  const restoreFavorites = useCallback((items: Array<LocalFavorite & { index?: number }>) => {
    if (items.length === 0) return { restored: [] as string[], skipped: [] as string[] }
    const current = sharedFavorites
    const restored = items.filter((i) => !current.some((c) => c.siteId === i.siteId))
    const restoreAt = Date.now()
    const restoredIds = new Set(restored.map((i) => i.siteId))
    const next = insertRestoredFavorites(
      current,
      items.map((item, k) => ({ item, index: item.index ?? current.length + k })),
    // U-371：恢复是此刻的一次内容改动，记更新时刻（op.at 仍以 restoreAt 覆盖为准）
    ).map((i) => (restoredIds.has(i.siteId) ? { ...i, updatedAt: restoreAt } : i))
    if (!persist(next)) {
      return { restored: [] as string[], skipped: items.map((i) => i.siteId) }
    }
    const ids = restored.map((i) => i.siteId)
    markDirty(ids)
    setRestoreAt(ids, restoreAt)
    return {
      restored: ids,
      skipped: items.filter((i) => !ids.includes(i.siteId)).map((i) => i.siteId),
    }
  }, [persist])

  /** 撤销最近一次可撤销操作（栈顶，8 秒窗口内；过期/无条目时 ok=false） */
  const undoLast = useCallback(async (): Promise<{ ok: boolean; message?: string }> => {
    const entry = popGlobalUndo()
    if (!entry) return { ok: false, message: '没有可撤销的操作' }
    try {
      return await entry.undo()
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : '撤销失败' }
    }
  }, [])

  /**
   * 删除收藏夹后批量置空 folderId（T16）：一次 persist + 一次脏标记，
   * 替代此前「逐条 updateMeta」的 N 次全量序列化（每次 persist 都把整份收藏
   * 重新写一遍 localStorage，条数多时是 O(N²) 字节写入）。
   */
  const clearFolderForItems = useCallback((siteIds: string[]): boolean => {
    const ids = new Set(siteIds)
    const now = Date.now()
    // U-371：移出文件夹是内容改动，同步字段变了就记更新时刻
    const next = sharedFavorites.map((i) => (ids.has(i.siteId) ? { ...i, folderId: null, updatedAt: now } : i))
    const ok = persist(next)
    if (ok && ids.size > 0) markDirty([...ids])
    return ok
  }, [persist])

  const replaceAll = useCallback((next: LocalFavorite[], opts?: { preserveDirty?: boolean }) => {
    // 同步落地必须 preserveDirty：已确认的脏键同步内已精确清除，剩余脏键
    // 是 skipped 待重推或在途新改动，全清会永久丢失（见 applySyncNextItems）。
    // 用户显式整体替换（非同步路径）才清全部脏标记。
    if (opts?.preserveDirty) return applySyncNextItems(next)
    const ok = persist(next)
    if (ok) clearDirty()
    return ok
  }, [persist])

  /** 下一次 clear() 时随撤销恢复的夹子快照（prepareClearRestore 登记，clear 消费一次）。 */
  const pendingClearFolderRestoreRef = useRef<{
    folders: NonNullable<ClearOpts['folders']>
    restoreFolders: NonNullable<ClearOpts['restoreFolders']>
  } | null>(null)
  const prepareClearRestore = useCallback(
    (
      folders: NonNullable<ClearOpts['folders']>,
      restoreFolders: NonNullable<ClearOpts['restoreFolders']>,
    ) => {
      pendingClearFolderRestoreRef.current = { folders, restoreFolders }
    },
    [],
  )

  const clear = useCallback((opts?: ClearOpts) => {
    // 与 replaceAll 的区别：clear 是「收藏被清空」，云端也必须删掉。
    // 把当前所有 siteId 置脏——它们随即不在本地列表，同步时走 remove ops
    // （与 toggle 取消收藏同一条路径）。本地清空（persist + 置脏 + 回收站
    // 快照）走模块级 clearFavoritesLocal：pushUndo:false（账号删除）时
    // 绝不写回收站键；persist 失败时回收站里不留「没清成」的快照。
    // trash 键本身绝不被清掉：账号删除清的是收藏本体，清账号是另一回事。
    // 夹子快照：opts 优先，否则取 prepareClearRestore 登记的一次性快照。
    const pendingFolderRestore = pendingClearFolderRestoreRef.current
    pendingClearFolderRestoreRef.current = null
    const result = clearFavoritesLocal(opts)
    if (!result) return
    const { removed, batchId, now } = result
    if (opts?.pushUndo === false || removed.length === 0) return
    const foldersSnapshot = opts?.folders ?? pendingFolderRestore?.folders
    const restoreFolders = opts?.restoreFolders ?? pendingFolderRestore?.restoreFolders
    pushGlobalUndo({
      id: newUndoId(),
      batchId,
      kind: 'favorite.remove-batch',
      label: `已清空全部收藏（${removed.length} 条）`,
      createdAt: now,
      expiresAt: now + UNDO_WINDOW_MS,
      count: removed.length,
      trashRef: { batchId, count: removed.length },
      undo: async () => {
        const restoreResult = restoreRemovedFavorites(removed, 'undo')
        if (!restoreResult.ok) return restoreResult
        if (foldersSnapshot && restoreFolders) restoreFolders(foldersSnapshot)
        return { ok: true }
      },
    })
  }, [])

  /**
   * 导出 v1 不带分流字段（已定）：triageStatus / triageAt 是本机流转状态，
   * 导出文件是旧存量——导入时一律进 permanent，带出去没有意义。
   */
  const exportJson = useCallback((resolvedItems?: readonly LocalFavorite[], staleSnapshot = false) => {
    // 调用方可传回填后的副本（如导出前 resolveFavorites 的结果）；缺省仍用内存快照。
    // 只读不写盘：回填副本只进序列化，不回写 sharedFavorites。
    const items = (resolvedItems ?? sharedFavorites).map((f) => {
      const copy = { ...f }
      delete copy.triageStatus
      delete copy.triageAt
      return copy
    })
    // staleSnapshot 只在导航索引未就绪（原始快照）时出现：新鲜导出与改动前字节一致。
    return JSON.stringify(
      staleSnapshot ? { version: 1, staleSnapshot: true, items } : { version: 1, items },
      null,
      2,
    )
  }, [])

  const importJson = useCallback((json: string) => {
    // 存储读不出来时导入同样是写入：先拦住，并把原因作为错误返回（页面会显示）
    if (storageBlocked) return { ok: false, imported: 0, updated: 0, alreadyExisted: 0, addedSiteIds: [], skippedInvalid: 0, error: storageBlocked }
    try {
      const parsed = JSON.parse(json)
      const incoming: LocalFavorite[] = Array.isArray(parsed) ? parsed : parsed?.items
      if (!Array.isArray(incoming)) return { ok: false, imported: 0, updated: 0, alreadyExisted: 0, addedSiteIds: [], skippedInvalid: 0, error: '格式不正确' }
      const accepted = incoming.filter((i) => {
        if (!i || typeof i.siteId !== 'string' || typeof i.href !== 'string') return false
        // 模板非法整条计入 skippedInvalid：带 templateUrl 就必须配有效前缀
        // 且模板本身过 validateQuicklink（缺 {q} / javascript: / 域名里有
        // {q} / 超长 / 含控制字符都算非法），而不是悄悄丢掉模板留一条
        // 「看起来导入成功」的收藏。无模板的条目不受影响。
        const templateUrl = typeof i.templateUrl === 'string' ? i.templateUrl.trim() : ''
        if (!templateUrl) return true
        if (typeof i.quickPrefix !== 'string') return false
        return validateQuicklink({ prefix: i.quickPrefix, templateUrl }).ok
      })
      const skippedInvalid = incoming.length - accepted.length
      const valid = accepted
        // note 契约 ≤200 字（云端与服务端 zod 同口径）：导入文件可能带更长的
        // 历史备注，落库前截断，避免同步时才被服务端兜底截断造成两端不一致。
        // 显式标注返回类型：否则 map 出来的对象把 note 变成「必填的 string|undefined」，
        // 下面 merge 云端条目（note 可选）时就对不上类型了。
        // 标签（T22）：导入文件可能带超限标签，落库前归一（≤8 个、各 ≤24 字符）
        .map((i): LocalFavorite => {
          const note = typeof i.note === 'string' && i.note.length > 200 ? i.note.slice(0, 200) : i.note
          // 快捷链接：无模板时孤零零的前缀没有意义，直接去掉；
          // 有模板时前缀归一（与 updateMeta 同口径），模板原样保留
          //（合法性已在 accepted 过滤器里验过）。
          const templateUrl = typeof i.templateUrl === 'string' ? i.templateUrl.trim() : ''
          const quickPrefix = templateUrl ? normalizeQuicklinkPrefix(i.quickPrefix ?? '') : ''
          const quicklinkFields = {
            quickPrefix: quickPrefix || undefined,
            templateUrl: templateUrl || undefined,
          }
          if (!Array.isArray(i.tags) || i.tags.length === 0) return { ...i, note, tags: undefined, ...quicklinkFields, triageStatus: undefined, triageAt: undefined, updatedAt: updatedAtOf(i) }
          const seen = new Set<string>()
          for (const raw of i.tags) {
            if (typeof raw !== 'string') continue
            const tag = raw.trim().slice(0, 24)
            if (!tag) continue
            seen.add(tag)
            if (seen.size >= 8) break
          }
          // 导入的条目是旧存量，一律进 permanent：文件里带的分流字段
          // （哪怕是别的设备导出的）也不能把一条旧收藏塞进 24 小时箱。
          return { ...i, note, tags: seen.size > 0 ? [...seen] : undefined, ...quicklinkFields, triageStatus: undefined, triageAt: undefined, updatedAt: updatedAtOf(i) }
        })
      // 合并键是指纹优先、siteId 兜底（SSOT 是指纹）：同一站带 utm / www /
      // http 与不带判同一条，绝不按 siteId（原始 href 的 djb2）重复入库。
      // siteId 生成本身不动。两档合并：
      // 指纹命中：字段一致 alreadyExisted，不同 updated（保留 siteId/createdAt）；
      // 仅 siteId 命中（href 已变）：展示字段不可信，只非破坏合并用户字段。
      const merged: LocalFavorite[] = [...sharedFavorites]
      const byFingerprint = new Map<string, number>()
      const bySiteId = new Map<string, number>()
      sharedFavorites.forEach((ex, index) => {
        const fp = fingerprintUrl(ex.href)
        if (fp && !byFingerprint.has(fp)) byFingerprint.set(fp, index)
        if (!bySiteId.has(ex.siteId)) bySiteId.set(ex.siteId, index)
      })
      let imported = 0
      let updated = 0
      let alreadyExisted = 0
      // 指纹算不出来的条目（非 http(s)）也计入 skippedInvalid，但不改上面的 const
      let extraSkippedInvalid = 0
      const addedSiteIds: string[] = []
      // 判断两条收藏的展示与用户字段是否完全一致（导入时判 alreadyExisted 用）
      const sameFields = (a: LocalFavorite, b: LocalFavorite) =>
        a.title === b.title &&
        fingerprintUrl(a.href) === fingerprintUrl(b.href) &&
        (a.description ?? '') === (b.description ?? '') &&
        (a.note ?? '') === (b.note ?? '') &&
        (a.folderId ?? null) === (b.folderId ?? null) &&
        (a.tags ?? []).join('\u0001') === (b.tags ?? []).join('\u0001') &&
        (a.quickPrefix ?? '') === (b.quickPrefix ?? '') &&
        (a.templateUrl ?? '') === (b.templateUrl ?? '')
      // 仅 siteId 命中时的用户字段非破坏合并：只取导入条目里「有值」的用户字段，
      // 缺失值（undefined / 空串 / null folderId）不清已存值；展示字段
      // （title/href/icon/description）一律不动，triage 分流状态也不动。
      // 无用户字段变化时返回 null，调用方按 alreadyExisted 计（不刷 updatedAt）。
      const mergeSiteIdOnlyUserFields = (existing: LocalFavorite, item: LocalFavorite): Partial<LocalFavorite> | null => {
        const patch: Partial<LocalFavorite> = {}
        const note = typeof item.note === 'string' ? item.note : ''
        if (note.length > 0 && note !== (existing.note ?? '')) patch.note = note
        const incomingTags = Array.isArray(item.tags) && item.tags.length > 0 ? item.tags : null
        if (incomingTags && incomingTags.join('\u0001') !== (existing.tags ?? []).join('\u0001')) patch.tags = incomingTags
        if (typeof item.folderId === 'string' && item.folderId.length > 0 && item.folderId !== (existing.folderId ?? null)) patch.folderId = item.folderId
        // 快捷链接是成对字段：只有导入带模板时才整体接管（前缀随模板走），
        // 否则保留已存一对；模板相同且前缀相同则不动。
        if (typeof item.templateUrl === 'string' && item.templateUrl.length > 0) {
          if (item.templateUrl !== (existing.templateUrl ?? '') || (item.quickPrefix ?? '') !== (existing.quickPrefix ?? '')) {
            patch.templateUrl = item.templateUrl
            patch.quickPrefix = item.quickPrefix
          }
        }
        return Object.keys(patch).length > 0 ? patch : null
      }
      for (const item of valid) {
        const fp = fingerprintUrl(item.href)
        if (!fp) {
          extraSkippedInvalid++
          continue
        }
        const fingerprintAt = byFingerprint.get(fp)
        const at = fingerprintAt ?? bySiteId.get(item.siteId)
        if (at !== undefined) {
          const existing = merged[at]!
          if (sameFields(existing, item)) {
            alreadyExisted++
          } else if (fingerprintAt !== undefined) {
            // 指纹命中：同一条 URL，按既有语义整对象覆盖（仅保留 siteId/createdAt）。
            // U-371：导入覆盖了已存条目 = 此刻的一次内容改动，记更新时刻
            merged[at] = { ...existing, ...item, siteId: existing.siteId, createdAt: existing.createdAt, updatedAt: Date.now() }
            updated++
          } else {
            // 仅 siteId 命中：href 已不同，文件里的展示字段不可信，不覆盖已存好链。
            // （remove.bg 2026-12-01 下线是首例：旧备份 href 仍是 remove.bg，
            //  本分支不改 href；显示层靠 favorites-live-resolve 回填。）
            const userPatch = mergeSiteIdOnlyUserFields(existing, item)
            if (userPatch === null) {
              alreadyExisted++
            } else {
              merged[at] = { ...existing, ...userPatch, updatedAt: Date.now() }
              updated++
            }
          }
          continue
        }
        merged.push(item)
        byFingerprint.set(fp, merged.length - 1)
        bySiteId.set(item.siteId, merged.length - 1)
        imported++
        addedSiteIds.push(item.siteId)
      }
      // persist 失败（quota / 存储不可用）必须如实返回 ok:false：
      // 未落盘的 chunk 绝不能被汇总报成成功；且失败时不置脏——没存进
      // 去的条目没有待推变更，置脏只会让同步去推一批本地没有的收藏。
      // （persist 内部先更新内存态再写盘：返回 false 时调用方按“没写成”
      // 处理，不把这批计入成功，内存态与磁盘的不一致由下次读盘纠正。）
      if (!persist(merged)) {
        return { ok: false, imported: 0, updated: 0, alreadyExisted: 0, addedSiteIds: [], skippedInvalid: skippedInvalid + extraSkippedInvalid, error: '本地存储不可用' }
      }
      // 导入进来的条目都是待推变更：云端多半没有它们（换设备导入的场景），
      // 或本地这份是更新版——不进脏集合的话同步永远不会推
      markDirty(valid.map((i) => i.siteId))
      return { ok: true, imported, updated, alreadyExisted, addedSiteIds, skippedInvalid: skippedInvalid + extraSkippedInvalid }
    } catch (err) {
      return { ok: false, imported: 0, updated: 0, alreadyExisted: 0, addedSiteIds: [], skippedInvalid: 0, error: err instanceof Error ? err.message : '解析失败' }
    }
  }, [persist, storageBlocked])

  return {
    items,
    ready,
    storageBlocked,
    isFavorite,
    toggle,
    remove,
    undoLast,
    trashItems,
    trashCount,
    trashError: snap.trashError,
    restoreFavorites,
    updateMeta,
    recordOpened,
    promoteFavorite,
    renewInbox: renewInboxItem,
    shelveFavorite,
    restoreShelved,
    deleteShelved,
    clearShelved,
    hibernateFavorite,
    wakeFavorite,
    settledExpiredCount: snap.settledExpiredCount,
    triageSettleError: snap.triageSettleError,
    clearFolderForItems,
    replaceAll,
    clear,
    prepareClearRestore,
    resetLocal,
    exportJson,
    importJson,
  }
}

/** 同步游标：仅记录「一次成功同步之后」的版本，失败时绝不推进 */
const SYNC_CURSOR_PREFIX = 'navhub.favorites.sync.v1.'

/** 最近一次同步结果（只写不删：用户能看到「上次同步是什么时候、成没成」） */
const SYNC_STATUS_KEY = 'navhub.favorites.sync.last'

export interface FavoritesSyncStatus {
  at: number
  ok: boolean
  pushed: number
  remoteRemoved: number
  /** U-371：最近一次同步被另一台设备的更新版本覆盖（LWW 跳过）的 op 数 */
  skipped?: number
  /** clear_epoch：最近一次同步察觉其它设备已清除并完成重置收敛 */
  epochReset?: boolean
  /** clear_epoch：被整批拒绝、本机已丢弃的离线改动数 */
  epochRejected?: number
  error?: string
}

// 写最近一次云端同步状态到 localStorage，供同步提示条读取
function writeSyncStatus(status: FavoritesSyncStatus): void {
  try {
    writeRaw(SYNC_STATUS_KEY, JSON.stringify(status))
  } catch {
    // 写不进状态只是少一行提示，不影响同步本身
  }
}

/**
 * 读最近一次云端同步状态（推送数、远端删除数与错误信息）。
 * 读不到或格式不对返回 null，不抛错。
 * @returns 上次同步状态，无记录返回 null
 */
export function readSyncStatus(): FavoritesSyncStatus | null {
  try {
    const raw = readRaw(SYNC_STATUS_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<FavoritesSyncStatus>
    return {
      at: Number(parsed.at) || 0,
      ok: Boolean(parsed.ok),
      pushed: Number(parsed.pushed) || 0,
      remoteRemoved: Number(parsed.remoteRemoved) || 0,
      skipped: typeof parsed.skipped === 'number' ? parsed.skipped : undefined,
      epochReset: parsed.epochReset === true ? true : undefined,
      epochRejected: typeof parsed.epochRejected === 'number' ? parsed.epochRejected : undefined,
      error: typeof parsed.error === 'string' ? parsed.error : undefined,
    }
  } catch {
    return null
  }
}

/**
 * 脏标记（M1 三期「只推脏条目」）：本地变更过、云端还没确认的 siteId 集合。
 *
 * 为什么需要它：批量同步早期把「本地全量」当 ops 重发，服务端 LWW 会跳过绝大多数
 * ——正确但不经济（收藏 500 条就是 500 个 ops/次）。现在只推脏集合：
 * 变更点（toggle / remove / updateMeta / importJson / clear）置脏，
 * 一次成功同步后全部确认（清脏），失败则保留（下次重试仍会推）。
 */
const DIRTY_KEY = 'navhub.favorites.dirty.v1'

/**
 * 内存里持一份脏集合，避免每次同步都读 localStorage。
 * 写入一定双写（内存 + 存储）；「重新挂载」（刷新页面 / 新标签页）时内存丢失，
 * 从 localStorage 恢复——只要标记还在，下次同步仍会推这些条目。
 */
let memoryDirty: Set<string> | null = null

/** 读脏集合：内存优先，未加载过才落 localStorage。读失败按空集合（下次多推几条，不影响正确性） */
function readDirty(): Set<string> {
  if (memoryDirty) return memoryDirty
  let ids: string[] = []
  try {
    const raw = readRaw(DIRTY_KEY)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) ids = parsed.filter((x): x is string => typeof x === 'string')
    }
  } catch {
    // 读不出（隐私模式 / 数据坏了）就当没有待推条目：最坏结果是下次同步少推几条，
    // 而「读失败」与「没有数据」的区分由收藏本体的 loadLocal 负责，这里不需要拦
    ids = []
  }
  memoryDirty = new Set(ids)
  return memoryDirty
}

/** 写脏集合：内存 + localStorage 双写。存储写不进只是下次多推几条，不影响正确性 */
function writeDirty(ids: Set<string>): void {
  memoryDirty = new Set(ids)
  try {
    writeRaw(DIRTY_KEY, JSON.stringify([...memoryDirty]))
  } catch {
    // 配额满 / 隐私模式：内存态仍然生效（本次会话内的同步逻辑照常工作），
    // 刷新后标记丢失——代价是下次多推几条全量，不会推错
  }
}

/** 把一批 siteId 置脏（新增待推变更） */
/** 脏键是否曾被写过（一次性迁移判定：从未写过 = 机制上线前的存量本地收藏） */
function dirtyKeyEverWritten(): boolean {
  try {
    return readRaw(DIRTY_KEY) !== null
  } catch {
    // 读不到就当写过：不触发全量迁移（存储不可用时同步本来也走不远）
    return true
  }
}

// 把一批 siteId 记为待同步脏数据
function markDirty(siteIds: string[]): void {
  if (siteIds.length === 0) return
  const next = readDirty()
  for (const id of siteIds) next.add(id)
  writeDirty(next)
}

/**
 * 清除脏标记：不传 ids = 全部确认（一次成功同步后调用）；
 * 传 ids = 只确认这几条（当前没有调用方按条清，保留给将来的按条确认）。
 */
function clearDirty(ids?: string[]): void {
  const current = readDirty()
  if (!ids) {
    writeDirty(new Set<string>())
    return
  }
  if (ids.length === 0) return
  for (const id of ids) current.delete(id)
  writeDirty(current)
}

/** 批量同步有限重试：只对可重试错误退避（300ms / 900ms），404 之类不重试 */
async function syncBatchWithRetry(
  ops: FavoriteSyncOp[],
  since: number,
  onFail: (error: unknown) => void,
  /** clear_epoch：本机已见清除代际，每次 sync 恒带（198 契约 5） */
  clearEpoch?: number,
): Promise<HubFavoritesSyncPayload | null> {
  let retryable = false
  const mark = (error: unknown) => {
    onFail(error)
    retryable = describeDegrade(error, '云端收藏').retryable
  }
  const first = await syncFavoritesBatch(ops, since, mark, clearEpoch)
  if (first) return first
  for (const delay of [300, 900]) {
    if (!retryable) return null
    await new Promise((resolve) => setTimeout(resolve, delay))
    const retried = await syncFavoritesBatch(ops, since, mark, clearEpoch)
    if (retried) return retried
  }
  return null
}

// 读云端同步游标；读不到按 0（全量）处理，宁可多拉一次也不跳过增量
function readSyncCursor(identity: string): number {
  try {
    const raw = readRaw(SYNC_CURSOR_PREFIX + identity)
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : 0
  } catch {
    // 读不到游标就按 0（全量）处理：宁可多拉一次全集，也不能跳过增量
    return 0
  }
}

// 写云端同步游标；版本号无效时不写
function writeSyncCursor(identity: string, version: number): void {
  if (!(version > 0)) return
  try {
    writeRaw(SYNC_CURSOR_PREFIX + identity, String(version))
  } catch {
    // 写不进游标不影响本次结果，只是下次仍走全量（全量是幂等的）
  }
}

/**
 * 把本地行转成云端行形态，供同批重复 delta 合并时复用 mergeCloudRows。
 * 本地 only 字段（分流/lastOpenedAt）不在云端行里，
 * 合并时由 mergeCloudRows 的 cached spread 保留；quicklink 对已进云端行，
 * 按对裁决（胜者对优先，见 mergeCloudRows）。
 * site 故意写 null：本地快照只是展示回退（已由 cached 参数兜底），不能冒充
 * 云端站点快照去抢展示字段——否则上一个 delta 的旧站快照会压住本行的新站快照。
 * updatedAt 故意不带（S3，2026-12-01 17:22 轮）：本地行的 updatedAt 是本机
 * Date.now() 写入的，本机时钟偏快时会比云端新值还“新”，在 pickWinner 水位
 * 比较里压住云端新值、静默丢改动。去掉后 waterlineOf 回退到 createdAt，
 * 云端行几乎总赢；输出行的 updatedAt 仍由 mergeCloudRows 的
 * winner.updatedAt ?? cached.updatedAt 回退链保留，不洗水位。
 * ops 的 at 不动（U-371 既定语义，服务端 LWW 靠它）。
 */
function toCloudRow(item: LocalFavorite): CloudFavoriteLike {
  return {
    siteId: item.siteId,
    folderId: item.folderId ?? null,
    note: item.note ?? null,
    tags: item.tags ?? null,
    quickPrefix: item.quickPrefix ?? null,
    templateUrl: item.templateUrl ?? null,
    createdAt: item.createdAt,
    site: null,
  }
}

/**
 * 增量应用（M1）：服务端返回「自 since 以来变化的行，含墓碑」。
 *
 * 与 mergeCloudFavorites 的关键差别：后者是「云端全集覆盖本地」，用在增量上
 * 会把本地尚未推送的条目误删。这里只按 siteId upsert / delete，绝不整体替换。
 * 落本地走白名单字段：墓碑行残留的 note/folderId 是删除前的旧值，不能写回。
 *
 * 下线迁移去重（2026-11-30 19:22 轮）：增量行与本地行一律按 canonical siteId
 * 归一（resolveMovedSiteIdById）再 upsert / delete，否则多设备同步后同一站
 * 在本地出现新旧两行。同一批次里同一 canonical id 出现两次 add（多分片拼接
 * 会把同一行的两个版本拼进来）时按 mergeCloudRows 合并，不产第二行。
 * 墓碑按 canonical id 删，但已迁移旧 id 的墓碑有保护（P0，见下）：
 * 只有同批里同时有该 canonical id 的墓碑时才删本地行，否则忽略——
 * 迁移清理只推 remove(旧 id)，真删除一定同时带 canonical 墓碑。
 */
export function applyFavoriteDelta(
  local: LocalFavorite[],
  delta: HubFavoriteSyncItem[],
): LocalFavorite[] {
  // 本地索引按 canonical id 建键（与 mergeCloudFavorites 同口径）：本地仍存
  // 旧 id 的行也能被云端新 id 的增量/墓碑命中。本地自身新旧两行并存时以旧 id
  // 行为底（它的字段最需要迁移保护），新行只填空。
  const map = new Map<string, LocalFavorite>()
  for (const item of local) {
    const key = resolveMovedSiteIdById(item.siteId)
    const prev = map.get(key)
    if (!prev) {
      map.set(key, item)
      continue
    }
    const prevMigrated = resolveMovedSiteIdById(prev.siteId) !== prev.siteId
    const itemMigrated = resolveMovedSiteIdById(item.siteId) !== item.siteId
    map.set(
      key,
      itemMigrated && !prevMigrated ? fillLocalGaps(item, prev) : fillLocalGaps(prev, item),
    )
  }
  // 本批次内由 delta 行新建/改写过的 canonical id；同批再次出现时走合并而非覆盖。
  const fresh = new Map<string, LocalFavorite>()
  const touchedByDelta = new Set<string>()
  // P0 迁移保护（2026-12-01 16:22 轮）：先算出本批里哪些 canonical id 收到
  // 了「直接落在 canonical id 上」的墓碑。已迁移旧 id 的墓碑只有在同批
  // 也有该 canonical id 的墓碑时才代表真删除——真删除的写路径一定同时推
  // remove(旧 id)+remove(canonical)（本地无 canonical 行时）或只推
  // remove(canonical)（本地只有新行时）；迁移清理永远只推 remove(旧 id)。
  // 否则（只有旧 id 墓碑）必须忽略：发起设备推 add(NEW)+remove(OLD) 后，
  // 另一台设备的增量游标常常只拉到 OLD 墓碑（add 的 updated_at 太旧被
  // 游标滤掉），按 canonical 删本地行会让收藏在该设备上永久消失。
  // 「只删旧 id 行本身」在本函数里没有可删对象：本地 map 按 canonical id
  // 建键，旧 id 行与新 id 行是同一条目，删条目就是删收藏——所以直接忽略。
  const canonicalTombstoned = new Set<string>()
  for (const remote of delta) {
    if (remote.deletedAt != null && resolveMovedSiteIdById(remote.siteId) === remote.siteId) {
      canonicalTombstoned.add(remote.siteId)
    }
  }
  for (const remote of delta) {
    const canonicalId = resolveMovedSiteIdById(remote.siteId)
    if (remote.deletedAt != null) {
      // P0：已迁移旧 id 的墓碑、同批又没有 canonical 墓碑 → 迁移清理，
      // 不是删除，忽略（依据见上面 canonicalTombstoned 的注释）。
      if (canonicalId !== remote.siteId && !canonicalTombstoned.has(canonicalId)) continue
      map.delete(canonicalId)
      fresh.delete(canonicalId)
      touchedByDelta.delete(canonicalId)
      continue
    }
    const cached = map.get(canonicalId) ?? fresh.get(canonicalId)
    if (cached && touchedByDelta.has(canonicalId)) {
      const merged = mergeCloudRows(canonicalId, [toCloudRow(cached), remote], cached)
      if (merged) {
        if (map.has(canonicalId)) map.set(canonicalId, merged)
        else fresh.set(canonicalId, merged)
      }
      continue
    }
    const href = remote.site?.url ?? cached?.href ?? ''
    // 站点已被硬删除且本地也没有展示信息：无法渲染，跳过
    if (!href) continue
    const next: LocalFavorite = {
      ...(cached ?? { siteId: canonicalId }),
      siteId: canonicalId,
      title: remote.site?.title ?? cached?.title ?? canonicalId,
      href,
      icon: cached?.icon,
      description: remote.site?.description ?? cached?.description,
      note: remote.note ?? undefined,
      tags: remote.tags ?? undefined,
      // Quicklinks 对（云端权威）：整键缺席 = 旧服务端未带，保留本地对；
      // null = 已清除；半对按无对处理（quicklinkFromFavorite 读时还会再验）。
      quickPrefix:
        remote.quickPrefix === undefined && remote.templateUrl === undefined
          ? cached?.quickPrefix
          : remote.quickPrefix && remote.templateUrl
            ? remote.quickPrefix
            : undefined,
      templateUrl:
        remote.quickPrefix === undefined && remote.templateUrl === undefined
          ? cached?.templateUrl
          : remote.quickPrefix && remote.templateUrl
            ? remote.templateUrl
            : undefined,
      folderId: remote.folderId,
      createdAt: remote.createdAt || cached?.createdAt || Date.now(),
      // U-371：云端行的更新时刻带回本地（增量覆盖后它就是本条的水位）；
      // 云端没给时保留本地值，别回退到 createdAt 把水位洗旧。
      updatedAt: remote.updatedAt ?? cached?.updatedAt ?? cached?.createdAt,
    }
    if (cached) map.set(canonicalId, next)
    else fresh.set(canonicalId, next)
    touchedByDelta.add(canonicalId)
  }
  return fresh.size > 0 ? [...fresh.values(), ...map.values()] : [...map.values()]
}

/**
 * 登录后调用一次：把本地**变更过、云端还没确认**的收藏推到云端（M1 三期起只推
 * 脏条目，不再重发全量），再拉回云端增量/全集。成员集合最终以云端为准——否则
 * 其它设备删掉的收藏会被本机缓存复活。
 *
 * 返回值刻意不是「数组或 null」——那让调用方无法区分两件事：
 *   - 云端**确实**没有收藏（空数组，正常）
 *   - 根本没同步成功（浏览器里的收藏还没上去，用户以为已经在云端了）
 * 旧实现两者都返回 `[]`/`null` 且**完全静默**，于是：
 *   1. 中枢不可达时仍会为**每一条**本地收藏各发一次请求，每次都要等满超时
 *      （收藏 30 个站 + 中枢已停 = 页面卡在「同步」状态十几分钟，毫无提示）；
 *   2. 用户换设备登录发现收藏全没了 —— 才意识到从没同步成功过。
 *
 * 因此这里：首条推送失败即中止（同一时刻的中枢故障是共因，继续推只是重复等待），
 * 并把「同步了几条 / 失败原因 / 值不值得重试」如实交回调用方。
 */
export interface CloudSyncResult {
  /** 整条链路没有出错 */
  ok: boolean
  /** 本机收藏条数 */
  localCount: number
  /** 本次实际提交到云端的 ops 数（M1 三期起只推脏条目：0 = 纯拉取） */
  pushed: number
  /** U-371：服务端确认应用的 ops 数（applied + skipped = pushed） */
  applied: number
  /** U-371：被另一台设备的更新版本覆盖、LWW 跳过的 ops 数 */
  skipped: number
  /** U-371：服务端截断超长备注的条数（客户端类型此前未声明该字段） */
  truncatedNotes: number
  /** 合并后的云端收藏；**失败时为 null**（空数组表示云端确实没有收藏） */
  cloud: HubFavorite[] | null
  /** 云端收藏夹；失败时为 null（与 cloud 同生命周期，页面无需再发一次请求） */
  cloudFolders: HubFavoriteFolder[] | null
  /** 失败原因（可直接渲染）；ok 时为 undefined */
  error?: string
  /** 是否值得给用户一个「重试」 */
  retryable: boolean
  /**
   * 已算好的「本地应变成什么」。页面必须用它 replaceAll，而不是自己再跑一次
   * mergeCloudFavorites——增量场景下全量合并会把本地未推送的条目误删。
   * 失败时为 null（不许落库）。
   */
  nextItems: LocalFavorite[] | null
  /** 本次同步中被「另一台设备」删除的条数（墓碑），用于给用户可见提示 */
  remoteRemoved: number
  /**
   * clear_epoch（198 契约 5）：本次同步察觉收藏已在其它设备清除，
   * 本机已丢弃 outbox/脏集合/冲突队列并 cursor 归零全量重拉；
   * nextItems/cloudFolders 是清除后云端全集，页面须明示通知用户。
   */
  epochReset?: boolean
  /** clear_epoch：服务端当前清除代际（旧服务端不回时为 undefined） */
  clearEpoch?: number
  /** clear_epoch：因代际过期被整批拒绝、本机已丢弃的离线改动数 */
  epochRejected?: number
}

/**
 * 把本地收藏同步到云端：批量推送脏数据并拉取远端变更，失败可重试。
 * 本地读不出来时不上报“本地 0 条”，避免用户误以为收藏本来就没有；未登录不同步。
 * @returns 同步结果（推送数、应用数、跳过数、错误与是否可重试）
 */
export async function syncFavoritesToCloud(): Promise<CloudSyncResult> {
  const { items: local, blocked } = loadLocal()
  const identity = getIdentity()
  if (blocked) {
    // 读不出来时**不要**上报「本地 0 条」：那会让用户以为收藏本来就没有
    return {
      ok: false,
      localCount: 0,
      pushed: 0,
      applied: 0,
      skipped: 0,
      truncatedNotes: 0,
      cloud: null,
      cloudFolders: null,
      error: blocked,
      retryable: false,
      nextItems: null,
      remoteRemoved: 0,
    }
  }
  if (!identity) {
    return {
      ok: false,
      localCount: local.length,
      pushed: 0,
      applied: 0,
      skipped: 0,
      truncatedNotes: 0,
      cloud: null,
      cloudFolders: null,
      error: '未登录：收藏只保存在本机浏览器',
      retryable: false,
      nextItems: null,
      remoteRemoved: 0,
    }
  }

  const failure: { message?: string; retryable: boolean } = { retryable: true }
  const onFail = (error: unknown) => {
    const notice = describeDegrade(error, '云端收藏')
    failure.message = notice.message
    failure.retryable = notice.retryable
    // 批量端点走 BFF 会话：401 是「登录过期」，不是 API Token 问题
    if ((error as { status?: number } | null)?.status === 401) {
      failure.message = '登录已过期，请重新登录后同步收藏'
      failure.retryable = true
    }
  }

  // 登录用户走批量同步：一次请求提交 ops 并取回增量（含墓碑）。
  // 匿名用户保持旧的逐条端点——新端点只接受会话派生身份，匿名调它必然 401。
  if (!identity.startsWith('anon-')) {
    const since = local.length === 0 ? 0 : readSyncCursor(identity)
    /**
     * 一次性迁移：脏键从未写过且本地非空 → 本次按全量推一次。
     * 否则 since=0 的全量合并会把「云端没有的本地条目」从本地删掉、
     * 且它们永远推不上去——匿名收藏转登录的主路径会静默丢数据。
     * 写过空数组（用户确实清过脏）不触发，避免每次同步都全量重发。
     */
    if (local.length > 0 && !dirtyKeyEverWritten()) {
      markDirty(local.map((f) => f.siteId))
    }
    /**
     * M1 三期：只推「本地变更过、云端还没确认」的条目（脏集合），
     * 不再把本地全量当 ops 重发（LWW 会跳过绝大多数——正确但不经济）。
     * ops 两类来源：
     *   1. 脏集合 ∩ 当前本地列表 → add。服务端 add 是 upsert（缺失则插入、
     *      存量则整行覆盖），不能用 update 替代——服务端对「缺失行上的 update」
     *      直接跳过，新增永远上不去；
     *   2. 脏集合里已不在本地列表的 siteId → remove（本地删掉的条目要推删除）。
     */
    const dirty = readDirty()
    // 撤销恢复的条目：add op 的 at 必须用撤销时刻而不是 createdAt，
    // 否则 LWW 会被云端墓碑的 updated_at 挡掉，撤销在云端活不过来。
    const restoreAt = readRestoreAtOverrides()
    const ops: FavoriteSyncOp[] = []
    /**
     * S0 写路径归一：ops 一律写 canonical id（resolveMovedSiteIdById）。
     * 脏键是原始 id（toggle/markDirty 全用原始 id），op 的 siteId 是
     * canonical——两者不再一一对应，用 opCover 记「脏键 → 覆盖它的 op
     * siteId 列表」，清脏时按脏键结算（见下文 T1）。
     * 同一 canonical id 的多行本地行（导入造成的新旧双行）只推一个合并后
     * 的 add：两个 add 同写一个 siteId 时 LWW 会跳过 at 较旧的那个，
     * 脏键永久清不掉、下次同步又重推。
     */
    const opCover = new Map<string, string[]>()
    const cover = (rawKey: string, opSiteId: string): void => {
      const list = opCover.get(rawKey)
      if (list) list.push(opSiteId)
      else opCover.set(rawKey, [opSiteId])
    }
    /** 本轮推出的旧 id 清理 remove（供回包守卫与 remoteRemoved 修正用） */
    const cleanupRemoves: Array<{ oldId: string; canonicalId: string; at: number }> = []
    // 脏的本地行按 canonical id 分组：迁移行（旧 id）为底、新行只填空
    // （与 mergeCloudFavorites 的本地去重同口径）。
    const dirtyLocalByCanonical = new Map<string, LocalFavorite[]>()
    for (const f of local) {
      if (!dirty.has(f.siteId)) continue
      const key = resolveMovedSiteIdById(f.siteId)
      const group = dirtyLocalByCanonical.get(key)
      if (group) group.push(f)
      else dirtyLocalByCanonical.set(key, [f])
    }
    for (const [canonicalId, rows] of dirtyLocalByCanonical) {
      // 合并行：迁移行（旧 id）为底、新行只填空；at 取组内最新
      // （撤销覆盖优先，其次 updatedAt，最后 createdAt）。
      const merged = rows.reduce((base, f) => {
        if (base === f) return base
        const prevMigrated = resolveMovedSiteIdById(base.siteId) !== base.siteId
        const itemMigrated = resolveMovedSiteIdById(f.siteId) !== f.siteId
        return itemMigrated && !prevMigrated ? fillLocalGaps(f, base) : fillLocalGaps(base, f)
      })
      // 时钟行：取组内有效 at 最大的那行——合并 add 的 at 必须反映组内最新
      // 的一次改动，否则 LWW 会把它当旧事件跳过（U-371 口径，源码守卫锁定）。
      // f 只作本 push 的字段载体（siteId/updatedAt 取时钟行，其余字段取合并行）。
      let f = merged
      let maxAt = restoreAt[f.siteId] ?? f.updatedAt ?? f.createdAt
      for (const row of rows) {
        const rowAt = restoreAt[row.siteId] ?? row.updatedAt ?? row.createdAt
        if (rowAt > maxAt) {
          maxAt = rowAt
          f = { ...merged, siteId: row.siteId, updatedAt: row.updatedAt }
        }
      }
      ops.push({
        op: 'add',
        siteId: canonicalId,
        folderId: f.folderId ?? null,
        note: f.note && f.note.length > 200 ? f.note.slice(0, 200) : f.note ?? null,
        tags: f.tags ?? null,
        // Quicklinks 对随 add 全量覆盖（合并行已按对填空，半对由服务端收敛）
        quickPrefix: f.quickPrefix ?? null,
        templateUrl: f.templateUrl ?? null,
        // U-371：at 取真正的 updatedAt（最后改动时间），不再拿 createdAt 当 at——
        // 离线改备注后 createdAt 仍是收藏当天，LWW 会把这次改动当旧事件跳过。
        // 撤销覆盖仍优先（见上）；老数据没有 updatedAt 时回退 createdAt。
        at: restoreAt[f.siteId] ?? f.updatedAt ?? f.createdAt,
      })
      // 该 add 覆盖组内每一行的脏键（旧 id 行与新 id 行共用这一个 add）。
      for (const f of rows) cover(f.siteId, canonicalId)
      // 迁移行：另推一次旧 id 的 remove op，清理云端旧行（墓碑）。
      // 只推一次：脏键清掉后下次同步不再推；add 被跳过时脏键保留，
      // 下次重推时 remove 也重推（回包守卫见下文）。
      const cleanedOldIds = new Set<string>()
      for (const f of rows) {
        if (f.siteId === canonicalId || cleanedOldIds.has(f.siteId)) continue
        cleanedOldIds.add(f.siteId)
        const removeAt = Date.now()
        ops.push({ op: 'remove', siteId: f.siteId, at: removeAt })
        cover(f.siteId, f.siteId)
        cleanupRemoves.push({ oldId: f.siteId, canonicalId, at: removeAt })
      }
    }
    for (const siteId of dirty) {
      if (local.some((f) => f.siteId === siteId)) continue
      const canonicalId = resolveMovedSiteIdById(siteId)
      const removeAt = Date.now()
      ops.push({ op: 'remove', siteId, at: removeAt })
      cover(siteId, siteId)
      if (canonicalId === siteId) continue
      // 已删的迁移行：云端可能同时持有旧 id 行与新 id 行，只删旧 id 会让
      // 新设备首次全量同步时把新 id 行拉回来复活——两个都删。本地若还持有
      // canonical 行（删后又重 pin），绝不能推 canonical 的 remove。
      cleanupRemoves.push({ oldId: siteId, canonicalId, at: removeAt })
      if (local.some((f) => resolveMovedSiteIdById(f.siteId) === canonicalId)) continue
      ops.push({ op: 'remove', siteId: canonicalId, at: removeAt })
      cover(siteId, canonicalId)
    }
    /** 服务端单批 ops 上限 500；超出必须分片，否则 400 会让 >500 条收藏的账号永久同步失败 */
    const OP_BATCH = 500
    const chunks: FavoriteSyncOp[][] = []
    for (let i = 0; i < ops.length; i += OP_BATCH) chunks.push(ops.slice(i, i + OP_BATCH))

    let version = since
    let aggregated: HubFavoriteSyncItem[] = []
    let folders: HubFavoriteFolder[] = []
    // U-371：分片汇总服务端回执的 applied / skipped / truncatedNotes。
    // skippedSiteIds 是「只清已确认应用的 op」的依据——新服务端恒回它
    // （可为空数组）；旧协议回执没有它时按旧行为整批确认（见下）。
    let appliedCount = 0
    let truncatedCount = 0
    const skippedIds: string[] = []
    // clear_epoch（198 契约 5）：每次 sync 带已见代际；响应代际变大
    // = 收藏已在其它设备清除，本批 ops 已被整批拒绝，须重置收敛。
    const seenEpoch = readSeenClearEpoch(identity)
    let responseEpoch: number | undefined
    let epochRejectedCount = 0

    // 所有分片都用同一个 since：这样每片的响应都覆盖「自游标以来的全部变化」，
    // 不会因为逐片推进游标而漏掉「at 早于新游标」的条目（拼接后按 siteId 去重）。
    for (const chunk of chunks) {
      const result = await syncBatchWithRetry(chunk, since, onFail, seenEpoch)
      if (!result) {
        writeSyncStatus({ at: Date.now(), ok: false, pushed: 0, remoteRemoved: 0, error: failure.message })
        return {
          ok: false,
          localCount: local.length,
          pushed: 0,
          applied: 0,
          skipped: 0,
          truncatedNotes: 0,
          cloud: null,
          cloudFolders: null,
          error: failure.message,
          retryable: failure.retryable,
          nextItems: null,
          remoteRemoved: 0,
        }
      }
      version = Math.max(version, result.version)
      aggregated.push(...result.items)
      folders = result.folders
      const chunkApplied = typeof result.applied === 'number' ? result.applied : chunk.length
      appliedCount += chunkApplied
      truncatedCount += typeof result.truncatedNotes === 'number' ? result.truncatedNotes : 0
      if (Array.isArray(result.skippedSiteIds)) skippedIds.push(...result.skippedSiteIds)
      // 旧协议回执（无 skippedSiteIds、无 skipped）：服务端没给跳过信息，
      // 按旧行为整批确认——绝不能拿 applied < 提交数就反推「整批被跳过」
      // （老桩 applied 只是增量条数，remove 批的 applied=0 是常态）。
      // 新服务端恒回 skippedSiteIds（可为空数组），该分支只兜底旧服务端。
      else if (typeof result.skipped === 'number' && result.skipped > 0) skippedIds.push(...chunk.map((o) => o.siteId))
      if (typeof result.clearEpoch === 'number') responseEpoch = result.clearEpoch
      if (typeof result.epochRejected === 'number') epochRejectedCount += result.epochRejected
      // 代际已变：后续分片同样会被整批拒绝，不再逐片撞墙，直接进重置收敛
      if (epochResetNeeded(seenEpoch, responseEpoch)) break
    }

    // 本机没有可推条目时仍需拉取：首拉（since=0）要全集，已有游标时要知道云端新增与墓碑
    if (chunks.length === 0) {
      const pulled = await syncBatchWithRetry([], since, onFail, seenEpoch)
      if (!pulled) {
        writeSyncStatus({ at: Date.now(), ok: false, pushed: 0, remoteRemoved: 0, error: failure.message })
        return {
          ok: false,
          localCount: local.length,
          pushed: 0,
          applied: 0,
          skipped: 0,
          truncatedNotes: 0,
          cloud: null,
          cloudFolders: null,
          error: failure.message,
          retryable: failure.retryable,
          nextItems: null,
          remoteRemoved: 0,
        }
      }
      aggregated = pulled.items
      version = pulled.version
      folders = pulled.folders
      truncatedCount += typeof pulled.truncatedNotes === 'number' ? pulled.truncatedNotes : 0
      if (typeof pulled.clearEpoch === 'number') responseEpoch = pulled.clearEpoch
      if (typeof pulled.epochRejected === 'number') epochRejectedCount += pulled.epochRejected
    }

    // clear_epoch 重置收敛（198 契约 5）：响应代际 > 已见 = 收藏已在
    // 其它设备清除。丢弃 outbox/脏集合/冲突队列与撤销时刻覆盖，清本地
    // 收藏与文件夹（nextItems/cloudFolders 只取清除后云端全集），
    // cursor 归零全量拉，更新已见代际；绝不把本地旧条目自动重推。
    if (epochResetNeeded(seenEpoch, responseEpoch)) {
      const newEpoch = responseEpoch
      clearRestoreAt([...readDirty(), ...local.map((f) => f.siteId)])
      clearDirty()
      await clearOutbox().catch(() => {})
      await writeConflicts([]).catch(() => {})
      try {
        removeRaw(SYNC_CURSOR_PREFIX + identity)
      } catch {
        /* 游标清不掉时全量拉结果仍覆盖本地，下次同步自愈 */
      }
      // 全量拉（ops=[] + since=0 + 新代际）：拿到清除后云端全集与文件夹。
      // 拉失败也先收敛到空并更新已见——本地旧条目绝不能因为一次拉取
      // 失败就留下来，下次同步 since=0 全量拉会把云端全集补回来。
      const full = await syncBatchWithRetry([], 0, onFail, newEpoch)
      const fullAlive = full ? full.items.filter((item) => item.deletedAt == null) : []
      const fullFolders = full ? full.folders : []
      if (full && full.version > 0) writeSyncCursor(identity, full.version)
      writeSeenClearEpoch(identity, newEpoch)
      writeSyncStatus({
        at: Date.now(),
        ok: true,
        pushed: ops.length,
        remoteRemoved: 0,
        epochReset: true,
        epochRejected: epochRejectedCount,
      })
      return {
        ok: true,
        localCount: local.length,
        pushed: ops.length,
        applied: 0,
        skipped: 0,
        truncatedNotes: 0,
        cloud: fullAlive,
        cloudFolders: fullFolders,
        retryable: false,
        // 本地旧条目整体丢弃：nextItems 只由清除后云端全集构成
        nextItems: mergeCloudFavorites([], fullAlive),
        remoteRemoved: 0,
        epochReset: true,
        clearEpoch: newEpoch,
        epochRejected: epochRejectedCount,
      }
    }

    // 游标只在全部请求成功后推进一次（失败时保持原值，重试仍覆盖这段区间，幂等）
    writeSyncCursor(identity, version)

    // D2#4 分片同 since 回包按 siteId 去重（updatedAt 最新），防计数膨胀。
    const deduped = new Map<string, HubFavoriteSyncItem>()
    for (const item of aggregated) { const prev = deduped.get(item.siteId); if (!prev || (item.updatedAt ?? item.createdAt ?? 0) >= (prev.updatedAt ?? prev.createdAt ?? 0)) deduped.set(item.siteId, item) }
    aggregated = [...deduped.values()]
    const alive = aggregated.filter((item) => item.deletedAt == null)
    // S0：本站旧 id 清理墓碑不计 remoteRemoved（siteId+updatedAt 双认）；他设备删除照常计数。
    const ownCleanupRemoved = cleanupRemoves.filter((cleanup) =>
      aggregated.some(
        (item) => item.siteId === cleanup.oldId && item.deletedAt != null && item.updatedAt === cleanup.at,
      ),
    ).length
    const remoteRemoved = Math.max(0, aggregated.length - alive.length - ownCleanupRemoved)
    // since=0 是全集，可以走「云端覆盖本地」；since>0 是增量，必须按行 upsert，
    // 否则本地尚未推送的条目会被整体替换误删。
    let nextItems =
      since === 0 ? mergeCloudFavorites(local, alive) : applyFavoriteDelta(local, aggregated)
    // U-371：被跳过的 op 对应的本地改动不能被云端增量覆盖掉——
    // 覆盖掉就等于「败方改动静默丢失」，脏标记留着也没东西可重试。
    // 把跳过条目的同步前本地值原样放回（仍脏着，下次同步会重推；用户再改
    // 一次会刷新 updatedAt，之后就能赢下 LWW）。
    // skipped-restore 同样按 canonical id 建键：nextItems 里的行已是 canonical id，
    // 本地被跳过的改动若还挂在旧 id 上，不归一就查不到，U-371 保护失效。
    // present 也按 canonical id 算，否则同一行会被 map 恢复一次、循环又推一次。
    const skippedLocal = new Map<string, LocalFavorite>()
    for (const f of local) {
      // T1：回执里的 skippedSiteIds 跟 ops 走——add 的 siteId 已是 canonical，
      // 本地旧 id 行必须按 canonical id 查，否则跳过的本机改动认不出来，
      // U-371 保护失效（云端版覆盖本机版、脏标记还被误清）。
      if (!skippedIds.includes(resolveMovedSiteIdById(f.siteId))) continue
      const key = resolveMovedSiteIdById(f.siteId)
      const prev = skippedLocal.get(key)
      if (!prev) {
        skippedLocal.set(key, f)
        continue
      }
      const prevMigrated = resolveMovedSiteIdById(prev.siteId) !== prev.siteId
      const itemMigrated = resolveMovedSiteIdById(f.siteId) !== f.siteId
      skippedLocal.set(
        key,
        itemMigrated && !prevMigrated ? fillLocalGaps(f, prev) : fillLocalGaps(prev, f),
      )
    }
    if (skippedLocal.size > 0) {
      nextItems = nextItems.map((item) => skippedLocal.get(item.siteId) ?? item)
      // 云端墓碑（另一台设备删的、且比本机改动新）会把条目从 nextItems 里
      // 拿掉：同样放回，否则本机改动从界面上消失、脏标记却还在——用户连
      // 「被覆盖的是哪条」都看不到，更谈不上再改一次重试。
      const present = new Set(nextItems.map((i) => resolveMovedSiteIdById(i.siteId)))
      for (const f of local) {
        const key = resolveMovedSiteIdById(f.siteId)
        if (skippedLocal.has(key) && !present.has(key)) nextItems.push(f)
      }
    }
    // S0 回包守卫：本轮推出的旧 id 清理 remove 会在服务端落一条旧 id 墓碑，
    // 增量回包里它按 canonical id 删本地行——而同一批的 add 刚把这行写成
    // canonical：服务端按 updated_at 升序回包，墓碑（at=now）恒排在 add
    // （at=本地 updatedAt）之后，applyFavoriteDelta 会把它删掉，replaceAll
    // 后本地收藏静默丢失、游标已越过该行、脏标记已清，再也拉不回来。
    // 全量路径（since=0）不过墓碑，守卫是 no-op。只认「本站清理的墓碑」
    // （siteId=旧 id 且 updatedAt=本次 remove 的 at）：它不是另一台设备的
    // 删除意图，本机仍持有该收藏就按本地行（改写为 canonical id）放回原位。
    // 另一台设备删的墓碑 updatedAt 与本次 at 不同，不触发。
    if (cleanupRemoves.length > 0) {
      const present = new Set(nextItems.map((i) => resolveMovedSiteIdById(i.siteId)))
      const localByCanonical = new Map<string, LocalFavorite>()
      for (const f of local) {
        const key = resolveMovedSiteIdById(f.siteId)
        const prev = localByCanonical.get(key)
        if (!prev) {
          localByCanonical.set(key, f)
          continue
        }
        const prevMigrated = resolveMovedSiteIdById(prev.siteId) !== prev.siteId
        const itemMigrated = resolveMovedSiteIdById(f.siteId) !== f.siteId
        localByCanonical.set(
          key,
          itemMigrated && !prevMigrated ? fillLocalGaps(f, prev) : fillLocalGaps(prev, f),
        )
      }
      for (const cleanup of cleanupRemoves) {
        const ownTombstone = aggregated.some(
          (item) => item.siteId === cleanup.oldId && item.deletedAt != null && item.updatedAt === cleanup.at,
        )
        if (!ownTombstone) continue
        // S-G1：同批里若有该 canonical id 的墓碑，说明另一台设备真的删了
        // 它（真删除一定带 canonical 墓碑）——不放回，收窄并发删竞态。
        const canonicalTombstone = aggregated.some(
          (item) => item.siteId === cleanup.canonicalId && item.deletedAt != null,
        )
        if (canonicalTombstone) continue
        if (present.has(cleanup.canonicalId)) continue
        const kept = localByCanonical.get(cleanup.canonicalId)
        if (!kept) continue
        // 放回本地原位（按本地行在 local 里的顺序），不要甩到队尾。
        const atIndex = local.findIndex((f) => resolveMovedSiteIdById(f.siteId) === cleanup.canonicalId)
        const insertAt = atIndex < 0 ? nextItems.length : Math.min(atIndex, nextItems.length)
        nextItems.splice(insertAt, 0, { ...kept, siteId: cleanup.canonicalId })
        present.add(cleanup.canonicalId)
      }
    }
    // U-371：只清已确认应用的 op。被跳过的 op 保留脏标记，下次同步仍会
    // 推（可重试）；全部请求失败的路径（上面几处 return）故意一个不清。
    // 撤销时刻覆盖同样只清已确认的——跳过条目的恢复仍待确认。
    // S0：op 的 siteId 已是 canonical，脏键是原始 id——按 op siteId 清脏
    // 会清不到旧 id 键（永久重推）或误清（T1①：同批 remove 已应用、
    // add 被跳过时旧 id 键必须保留）。按脏键结算：覆盖它的 op 全部确认才清。
    // appliedIds 在此是「已确认的脏键」（非迁移行与旧口径的 op siteId 完全一致）。
    const skippedSet = new Set(skippedIds)
    const appliedIds: string[] = []
    for (const [rawKey, opSiteIds] of opCover) {
      if (opSiteIds.every((id) => !skippedSet.has(id))) appliedIds.push(rawKey)
    }
    clearDirty(appliedIds)
    clearRestoreAt(appliedIds)
    writeSyncStatus({
      at: Date.now(),
      ok: true,
      pushed: ops.length,
      remoteRemoved,
      skipped: skippedIds.length,
    })
    return {
      ok: true,
      localCount: local.length,
      // pushed = 本次实际提交的 ops 数（0 = 纯拉取，什么都没有推）；
      // localCount 仍是本机条数，两者语义不同，别混
      pushed: ops.length,
      // applied/skipped 是服务端确认的口径：banner 必须按 applied 说成功数，
      // 再不许拿 pushed 冒充「已合并」。
      applied: appliedCount,
      skipped: skippedIds.length,
      truncatedNotes: truncatedCount,
      cloud: alive,
      cloudFolders: folders,
      retryable: false,
      nextItems,
      remoteRemoved,
      // clear_epoch：透传当前代际（与已见相等才走到这里；旧服务端为 undefined）
      clearEpoch: responseEpoch,
      epochRejected: epochRejectedCount,
    }
  }

  // D2#3 匿名传播：已删脏条目先补 DELETE（失败保留脏标记），现存脏条目 add 后补 PATCH；
  // clear_epoch 口径：匿名身份按浏览器隔离、逐条端点属显式单条写放行
  // （契约 6），本机清除时 clearCloud 同步清本地+队列；登录合并的
  // 清除前匿名数据三选一确认归 128 接缝，不在此静默门控。
  // merge 前剔除未确认删除的云端行，离线删除不复活、备注不被旧值覆盖。
  const dirtyKeysByCanonical = new Map<string, string[]>()
  for (const siteId of readDirty()) { const c = resolveMovedSiteIdById(siteId); dirtyKeysByCanonical.set(c, [...(dirtyKeysByCanonical.get(c) ?? []), siteId]) }
  const localIds = new Set(local.map((f) => resolveMovedSiteIdById(f.siteId)))
  const pendingDeletes = new Set<string>()
  for (const [canonicalId, dirtyKeys] of dirtyKeysByCanonical) {
    if (localIds.has(canonicalId)) continue
    let deleted = true
    for (const siteId of new Set([...dirtyKeys, canonicalId])) if (!(await removeFavorite(identity, siteId, onFail))) deleted = false
    if (deleted) clearDirty(dirtyKeys); else for (const siteId of dirtyKeys) pendingDeletes.add(siteId), pendingDeletes.add(canonicalId)
  }
  let pushed = 0
  for (const f of local) {
    // S0：匿名写 canonical id，add 后 DELETE 清旧行（尽力而为，失败下次重推）；add 失败即 break。
    const canonicalId = resolveMovedSiteIdById(f.siteId)
    const ok = await addFavorite(identity, canonicalId, onFail)
    // 首条就失败时继续推没有意义：同一次中枢故障会让每条都等满超时
    if (!ok) break
    pushed++
    const dirtyKeys = dirtyKeysByCanonical.get(canonicalId) ?? []
    if (dirtyKeys.length > 0 && await updateFavoriteMeta(identity, canonicalId, { folderId: f.folderId ?? null, note: f.note ?? null, tags: f.tags ?? null }, onFail)) clearDirty(dirtyKeys)
    if (canonicalId !== f.siteId) await removeFavorite(identity, f.siteId)
  }

  if (failure.message) {
    return {
      ok: false,
      localCount: local.length,
      pushed,
      applied: 0,
      skipped: 0,
      truncatedNotes: 0,
      cloud: null,
      cloudFolders: null,
      error: failure.message,
      retryable: failure.retryable,
      nextItems: null,
      remoteRemoved: 0,
    }
  }

  let cloudFailed = false
  const list = await listFavorites(identity, (error) => {
    cloudFailed = true
    onFail(error)
  })

  return {
    ok: !cloudFailed,
    localCount: local.length,
    pushed,
    // 匿名通道走逐条端点、无 applied/skipped 回执：推上去的都算已应用。
    applied: cloudFailed ? 0 : pushed,
    skipped: 0,
    truncatedNotes: 0,
    cloud: cloudFailed ? null : list.items,
    cloudFolders: cloudFailed ? null : list.folders,
    error: failure.message,
    retryable: failure.retryable,
    nextItems: cloudFailed ? null : mergeCloudFavorites(local, (list.items ?? []).filter((i) => !pendingDeletes.has(i.siteId))),
    // 匿名通道没有墓碑概念：云端不返回删除记录，本地合并也不会删任何条目
    remoteRemoved: 0,
  }
}

'use client'

/**
 * 追剧清单：localStorage 优先，不依赖登录（与收藏同一套本地纪律）。
 *
 * 登录后把本地清单合并到云端（POST /api/me/watchlist/sync，与收藏同步
 * 同一套 M1 协议：只推脏条目 + since 增量 + 墓碑），之后以云端为准、
 * 本地只作离线缓存。匿名身份（含未登录自动生成的 anon 身份）不调批量
 * 端点——追剧清单没有逐条旧端点，匿名就是纯本机，界面如实标注。
 *
 * 本地读写的损坏纪律与收藏完全一致：复用 favorites-storage 的解析器，
 * 「读不出来」时拒绝覆盖并把原因交回界面，绝不把坏数据伪装成空清单后照写。
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { syncWatchlistBatch, type HubWatchSyncPayload, type WatchSyncOp } from '@/lib/navhub-api/favorites'
import { describeDegrade } from '@/lib/degrade'
import { getIdentity } from '@/lib/identity'
import { recordWatchProgress } from '@/lib/watch-progress-log'
import {
  corruptKeyFor,
  parseFavorites,
} from '@/lib/favorites-storage'
import {
  WATCHLIST_STORAGE_KEY,
  applyWatchDelta,
  asPremiereDate,
  dramaKeyFor,
  dramaReservedKeyFor,
  isDramaIdKey,
  localDateKey,
  mergeCloudWatchlist,
  normalizeDramaTitle,
  RESERVED_PLATFORM_TITLE,
  sanitizeWatchEntry,
  type WatchCadence,
  type WatchEntry,
  type WatchPlatformRef,
  type WatchPriority,
} from '@/lib/watchlist'
import { onStorageChange, readRaw, readRawOrThrow, removeRaw, writeRaw, writeRawOrThrow } from '@/lib/browser-storage'


const KEY = WATCHLIST_STORAGE_KEY

export interface WatchlistApi {
  entries: WatchEntry[]
  ready: boolean
  /** 非 null = 本地存储读不出来：所有写入被拒，界面必须把原因显示出来 */
  storageBlocked: string | null
  isWatching: (key: string) => boolean
  findByPlatformAndTitle: (platformSiteId: string, title: string) => WatchEntry | undefined
  /** 按归一化剧名找条目（不分平台）：日历预约按钮据此判断“已预约/已在追” */
  findByTitle: (title: string) => WatchEntry | undefined
  add: (
    platform: WatchPlatformRef,
    draft: { title: string; episode?: number; cadence?: WatchCadence; priority?: WatchPriority; dramaId?: string },
  ) => WatchEntry | null
  /**
   * 预约态加入（U-377）：开播日历上的剧没有平台信息，键为
   * reserved::归一化剧名，不指向平台入口。同一剧名（归一后）已在清单
   * 里（无论预约态还是在追）直接返回既有条目，不生成第二条。
   * 反方向（先预约、后平台加入）由 add 的归一化剧名回查兜底：查到预约
   * 条目就地升级为平台条目，同样不生成第二条。
   * P1-7：传 dramaId（统一 JSON 的 dr_ 哈希）时新条目直接用 dr_ 作键；
   * 已有旧键条目命中时就地把键升到 dr_（只换键，其它字段与进度保留）。
   */
  addReserved: (title: string, premiereDate?: string | null, dramaId?: string) => WatchEntry | null
  /**
   * P1-7 一次性键迁移：把 mapping 里的旧 key 换成 dr_ id（只换键，
   * episode / cadence / priority / premiereDate / 时间戳原样保留），
   * 新旧 key 都进脏集合（下次同步向云端发旧键 remove + 新键 add）。
   * 目标键已被占用的条目跳过（不丢数据）。返回实际迁移的条数。
   */
  migrateKeys: (mapping: ReadonlyMap<string, string>) => number
  /** 改进度：episode 增大时记一次成长经验（复用成长系统的既有递减口径）；改小只当纠错，不记 */
  setEpisode: (key: string, episode: number) => boolean
  update: (
    key: string,
    patch: Partial<Pick<WatchEntry, 'priority' | 'cadence' | 'remind' | 'dismissedOn'>>,
  ) => boolean
  /** 今天已经看过更新：关掉今天的待看提醒（只关当天，不动节奏与开关） */
  dismissToday: (key: string) => boolean
  remove: (key: string) => void
  /** 登录同步成功后用云端合并结果整体替换本地（云端是事实源，避免删除被本地缓存复活） */
  replaceAll: (items: WatchEntry[], opts?: { preserveDirty?: boolean }) => boolean
  resetLocal: () => { backedUp: boolean }
}

/* ---------------------------- 本地读写 ---------------------------- */

function loadLocal(): { items: WatchEntry[]; blocked: string | null } {
  if (typeof window === 'undefined') return { items: [], blocked: null }
  let raw: string | null
  try {
    raw = readRawOrThrow(KEY)
  } catch {
    return {
      items: [],
      blocked: '浏览器不允许读写本地存储（隐私模式或权限被拒），本次追剧改动无法保存。',
    }
  }
  // 解析器与收藏共用：null/空串才是真空；有数据读不出来 = corrupt，调用方拒绝覆盖
  const { items, corrupt } = parseFavorites<unknown>(raw)
  if (corrupt) {
    return {
      items: [],
      blocked:
        '本地追剧清单读不出来（可能写入中断，或被其他程序改写）。为避免覆盖掉原数据，已暂停保存追剧改动 —— 原数据仍在浏览器里，可以先备份再重置。',
    }
  }
  // 逐条收敛：坏一条丢一条，不能拖垮整份清单
  const clean: WatchEntry[] = []
  for (const item of items) {
    const entry = sanitizeWatchEntry(item)
    if (entry && !clean.some((e) => e.key === entry.key)) clean.push(entry)
  }
  return { items: clean, blocked: null }
}

// 写追剧清单到 localStorage；写失败静默（内存态仍有效）
function saveLocal(items: WatchEntry[]): void {
  try {
    writeRaw(KEY, JSON.stringify(items))
  } catch {
    // 存储满 / 隐私模式：内存态仍然有效，刷新丢失
  }
}

/* ---------------------------- 模块级共享状态 ---------------------------- */

type WatchlistSnapshot = { items: WatchEntry[]; blocked: string | null }

let sharedEntries: WatchEntry[] = []
let sharedBlocked: string | null = null
let watchlistSnapshot: WatchlistSnapshot = { items: sharedEntries, blocked: sharedBlocked }
let watchlistInitialized = false
/* 水合完成标志：localStorage 快照只在水合完成后才生效。
 * 首渲必须与服务端完全一致（ready=false、entries=[]）。`useEffect` 在选择性
 * 水合中途就会执行，若直接在这里把快照翻上来，`useSyncExternalStore` 会触发
 * 同步重渲染，撞上尚未水合的节点 → Hydration failed（见 evolution-round
 * 2026-11-16-0128-b-hydration）。翻转只能发生在水合结束后的普通重渲染里，
 * 故用 setTimeout 0 推迟到下一个宏任务；`storage` 等外部刷新在标志位立起前
 * 同样不许翻快照。 */
let watchlistHydrated = false
const watchlistListeners = new Set<() => void>()

// 用新条目整体替换追剧清单共享态并通知订阅者
function applyLocalEntries(next: { items: WatchEntry[]; blocked: string | null }) {
  sharedEntries = next.items
  sharedBlocked = next.blocked
  watchlistSnapshot = { items: next.items, blocked: next.blocked }
  for (const listener of watchlistListeners) listener()
}

// 订阅追剧清单变更（供 useSyncExternalStore 用），返回取消订阅函数
function subscribeWatchlist(listener: () => void): () => void {
  watchlistListeners.add(listener)
  return () => {
    watchlistListeners.delete(listener)
  }
}

// 取当前追剧清单快照（供 useSyncExternalStore 用）
function getWatchlistSnapshot(): WatchlistSnapshot {
  return watchlistSnapshot
}

/** 服务端快照恒为空：水合渲染必须用它，绝不能读已翻转的模块快照。
 * 布局（mobile-nav）比页面先水合，它的 effect/定时器可能在页面水合前就把
 * 模块快照翻上来；若水合渲染读到翻转后的快照，会与服务端 HTML 对不上 →
 * Hydration failed。getServerSnapshot 与 getSnapshot 分开后，水合渲染恒用
 * 空快照（与服务端一致），水合完成 React 再按 getSnapshot 重渲染一次。 */
const EMPTY_SNAPSHOT: WatchlistSnapshot = { items: [], blocked: null }

// 服务端渲染快照：空清单
function getWatchlistServerSnapshot(): WatchlistSnapshot {
  return EMPTY_SNAPSHOT
}

/**
 * 追剧清单主 hook：localStorage 持久化，水合完成后再读存储，登录后云端同步。
 * @returns 追剧条目、增删操作与同步状态
 */
export function useWatchlist(): WatchlistApi {
  const snap = useSyncExternalStore(subscribeWatchlist, getWatchlistSnapshot, getWatchlistServerSnapshot)
  const { items, blocked: storageBlocked } = snap
  // 首渲 ready 恒为 false（根治水合不一致）：晚水合的懒加载子树挂载时
  // 全局标志可能已被布局实例翻成 true，若拿它作初值，该子树的水合渲染
  // 就与 SSR 不一致（/drama 角标实测）。初值恒 false，effect 里再翻：
  // 全局已 hydrated 时 effect 本身已在该子树水合之后执行，可直接翻 true，
  // 不必等定时器；各消费者的 mounted 门保留作防御。
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let cancelled = false
    if (watchlistInitialized && watchlistHydrated) {
      setReady(true)
    }
    // 水合完成后再读 localStorage：effect 本身在水合中途就会执行，直接翻快照
    // 会触发同步重渲染并撞上未水合节点（Hydration failed）。setTimeout 0 把
    // 翻转推迟到水合结束后的普通重渲染里；卸载后取消，避免幽灵写入。
    const timer = window.setTimeout(() => {
      if (cancelled) return
      if (!watchlistInitialized) {
        watchlistInitialized = true
        applyLocalEntries(loadLocal())
      }
      watchlistHydrated = true
      setReady(true)
    }, 0)
    const refresh = () => {
      if (!watchlistHydrated) return
      applyLocalEntries(loadLocal())
    }
    window.addEventListener('navhub_workbench_updated', refresh)
    const offStorageChange = onStorageChange(refresh)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      window.removeEventListener('navhub_workbench_updated', refresh)
      offStorageChange()
    }
  }, [])

  const persist = useCallback(
    (next: WatchEntry[]) => {
      if (storageBlocked) return false
      applyLocalEntries({ items: next, blocked: storageBlocked })
      saveLocal(next)
      return true
    },
    [storageBlocked],
  )

  const isWatching = useCallback((key: string) => items.some((e) => e.key === key), [items])

  const findByPlatformAndTitle = useCallback(
    (platformSiteId: string, title: string) => {
      const byKey = items.find((e) => e.key === dramaKeyFor(platformSiteId, title))
      if (byKey) return byKey
      // P1-7：已迁到 dr_ 的条目键不再是平台键，按“同一平台 + 归一化剧名”回查。
      const normalized = normalizeDramaTitle(title)
      return items.find(
        (e) => e.platformSiteId === platformSiteId && normalizeDramaTitle(e.title) === normalized,
      )
    },
    [items],
  )

  const findByTitle = useCallback(
    (title: string) => {
      const normalized = normalizeDramaTitle(title)
      if (!normalized) return undefined
      return items.find((e) => normalizeDramaTitle(e.title) === normalized)
    },
    [items],
  )

  const addReserved = useCallback<WatchlistApi['addReserved']>(
    (title, premiereDate, dramaId) => {
      const cleanTitle = title.trim()
      if (!cleanTitle) return null
      // P1-7：给了合法 dr_ id 就直接用它作键（新写入只认 dr_ id）；否则沿用预约键。
      const key =
        dramaId && isDramaIdKey(dramaId) ? dramaId : dramaReservedKeyFor(cleanTitle)
      const current = sharedEntries
      // 同一剧名已在清单（预约态或在追）= 不再占第二位；开播日有新值时补上
      const existed = current.find(
        (e) => e.key === key || normalizeDramaTitle(e.title) === normalizeDramaTitle(cleanTitle),
      )
      const now = Date.now()
      const premiere = asPremiereDate(premiereDate)
      if (existed) {
        // P1-7：既有条目仍是预约旧键（reserved::）且调用方给了 dr_ id，
        // 就地把键升到 dr_（只换键，进度与开播日保留）；平台态条目不动
        // （键升级由页面的 buildDramaMigration 统一做，这里不抢）。
        const nextKey =
          existed.key.startsWith('reserved::') && key !== existed.key ? key : existed.key
        const next: WatchEntry = {
          ...existed,
          key: nextKey,
          premiereDate: premiere ?? existed.premiereDate,
          updatedAt: now,
        }
        if (nextKey === existed.key && next.premiereDate === existed.premiereDate) {
          return existed
        }
        if (!persist(current.map((e) => (e.key === existed.key ? next : e)))) return null
        markDirty([existed.key, nextKey])
        return next
      }
      const entry: WatchEntry = {
        key,
        title: cleanTitle,
        platformSiteId: '',
        platformTitle: RESERVED_PLATFORM_TITLE,
        playUrl: '',
        episode: 0,
        priority: 'normal',
        cadence: { kind: 'unknown' },
        remind: true,
        lastProgressAt: now,
        createdAt: now,
        updatedAt: now,
        premiereDate: premiere,
      }
      if (!persist([entry, ...current])) return null
      markDirty([key])
      return entry
    },
    [persist],
  )

  const add = useCallback<WatchlistApi['add']>(
    (platform, draft) => {
      const title = draft.title.trim()
      if (!title) return null
      // P1-7：给了合法 dr_ id 就直接用它作键（新写入只认 dr_ id）；否则沿用平台键。
      const key =
        draft.dramaId && isDramaIdKey(draft.dramaId)
          ? draft.dramaId
          : dramaKeyFor(platform.siteId, title)
      const current = sharedEntries
      const existed = current.find((e) => e.key === key)
      const now = Date.now()
      if (existed) {
        // 同一部剧重复加入 = 更新它的标注（节奏/优先级/进度），不生成第二条
        const next: WatchEntry = {
          ...existed,
          episode: draft.episode !== undefined ? Math.min(100000, Math.max(0, Math.trunc(draft.episode))) : existed.episode,
          cadence: draft.cadence ?? existed.cadence,
          priority: draft.priority ?? existed.priority,
          updatedAt: now,
        }
        if (!persist(current.map((e) => (e.key === key ? next : e)))) return null
        markDirty([key])
        return next
      }
      // P1-7：同一平台 + 同一剧名的条目已迁到 dr_（键不再是平台键），
      // 就地更新它的标注、不生成第二条，键保持 dr_。
      const migratedSamePlatform = current.find(
        (e) =>
          e.platformSiteId === platform.siteId &&
          normalizeDramaTitle(e.title) === normalizeDramaTitle(title),
      )
      if (migratedSamePlatform) {
        const next: WatchEntry = {
          ...migratedSamePlatform,
          episode: draft.episode !== undefined ? Math.min(100000, Math.max(0, Math.trunc(draft.episode))) : migratedSamePlatform.episode,
          cadence: draft.cadence ?? migratedSamePlatform.cadence,
          priority: draft.priority ?? migratedSamePlatform.priority,
          updatedAt: now,
        }
        if (!persist(current.map((e) => (e.key === migratedSamePlatform.key ? next : e)))) return null
        markDirty([migratedSamePlatform.key])
        return next
      }
      // U-377 返工：先预约、后平台加入——预约条目的键是 reserved::归一化剧名，
      // 与平台键恒不相等，上面按平台键查不到。此时再按归一化剧名回查一次：
      // 查到既有预约条目就就地升级为平台条目（换键、补平台字段，保留开播日
      // 与已有进度），不生成第二条。只认预约态：同一剧名在另一平台的在追
      // 条目是合法的多平台并存，不参与升级。
      // P1-7：预约条目已是 dr_ 键时不换键（dr_ 就是主键），只补平台字段。
      const reserved = current.find(
        (e) =>
          (e.key === dramaReservedKeyFor(title) ||
            (isDramaIdKey(e.key) && e.platformSiteId === '')) &&
          normalizeDramaTitle(e.title) === normalizeDramaTitle(title),
      )
      if (reserved) {
        const next: WatchEntry = {
          ...reserved,
          key: isDramaIdKey(reserved.key) ? reserved.key : key,
          platformSiteId: platform.siteId,
          platformTitle: platform.title,
          playUrl: platform.href,
          icon: platform.icon,
          episode: draft.episode !== undefined ? Math.max(0, Math.trunc(draft.episode)) : reserved.episode,
          cadence: draft.cadence ?? reserved.cadence,
          priority: draft.priority ?? reserved.priority,
          updatedAt: now,
        }
        if (!persist(current.map((e) => (e.key === reserved.key ? next : e)))) return null
        // 旧 reserved:: 键必须显式标记（见上）；dr_ 键升级时新旧键同一，
        // 只标一次即可——按 next.key / reserved.key 取，不标从未落盘的平台键。
        markDirty([next.key, reserved.key])
        return next
      }
      const entry: WatchEntry = {
        key,
        title,
        platformSiteId: platform.siteId,
        platformTitle: platform.title,
        playUrl: platform.href,
        icon: platform.icon,
        episode: Math.min(100000, Math.max(0, Math.trunc(draft.episode ?? 0))),
        priority: draft.priority ?? 'normal',
        cadence: draft.cadence ?? { kind: 'unknown' },
        remind: true,
        lastProgressAt: now,
        createdAt: now,
        updatedAt: now,
      }
      if (!persist([entry, ...current])) return null
      markDirty([key])
      return entry
    },
    [persist],
  )

  /**
   * P1-7 一次性键迁移（见 lib/drama-watch-migration 的 buildDramaMigration）：
   * 只换 key，其它字段原样保留；目标键已被占用的条目跳过（不丢数据）；
   * 新旧 key 都进脏集合，下次同步向云端发旧键 remove + 新键 add。
   * 存储被禁时 persist 失败、返回 0（调用方下次再试，不静默丢映射）。
   */
  const migrateKeys = useCallback(
    (mapping: ReadonlyMap<string, string>): number => {
      if (mapping.size === 0) return 0
      const current = sharedEntries
      const taken = new Set(current.map((e) => e.key))
      const dirtyOld: string[] = []
      const dirtyNew: string[] = []
      let migrated = 0
      const now = Date.now()
      const next = current.map((e) => {
        const newKey = mapping.get(e.key)
        if (!newKey || newKey === e.key) return e
        if (taken.has(newKey)) return e
        taken.delete(e.key)
        taken.add(newKey)
        dirtyOld.push(e.key)
        dirtyNew.push(newKey)
        migrated += 1
        return { ...e, key: newKey, updatedAt: now }
      })
      if (migrated === 0) return 0
      if (!persist(next)) return 0
      markDirty([...dirtyOld, ...dirtyNew])
      return migrated
    },
    [persist],
  )

  const setEpisode = useCallback(
    (key: string, episode: number) => {
      const current = sharedEntries
      const target = current.find((e) => e.key === key)
      if (!target) return false
      const nextEpisode = Math.min(Math.max(Math.trunc(episode) || 0, 0), 100_000)
      if (nextEpisode === target.episode) return true
      const now = Date.now()
      const next: WatchEntry = { ...target, episode: nextEpisode, lastProgressAt: now, updatedAt: now }
      if (!persist(current.map((e) => (e.key === key ? next : e)))) return false
      // 本周看了几集的本地日志：只记正向增量，往回改不记；写不动时静默失败。
      recordWatchProgress(key, target.episode, nextEpisode, now)
      markDirty([key])
      return true
    },
    [persist],
  )

  const update = useCallback<WatchlistApi['update']>(
    (key, patch) => {
      const current = sharedEntries
      if (!current.some((e) => e.key === key)) return false
      const next = current.map((e) => (e.key === key ? { ...e, ...patch, updatedAt: Date.now() } : e))
      const ok = persist(next)
      if (ok) markDirty([key])
      return ok
    },
    [persist],
  )

  const dismissToday = useCallback(
    (key: string) => update(key, { dismissedOn: localDateKey(Date.now()) }),
    [update],
  )

  const remove = useCallback(
    (key: string) => {
      if (!persist(sharedEntries.filter((e) => e.key !== key))) return
      // 本地已删：key 留在脏集合里、已不在本地列表，同步时生成 remove op 让云端也删
      markDirty([key])
    },
    [persist],
  )

  const replaceAll = useCallback(
    (next: WatchEntry[], opts?: { preserveDirty?: boolean }) => {
      if (opts?.preserveDirty) {
        // 同步落地必须 preserveDirty：已确认的脏键同步内已精确清除，剩余脏键
        // 是被 LWW 跳过待重推的、或同步在途用户新改的，全清会永久丢失重试。
        // 把当前脏行合并进快照（同 key 以本地脏行为准、快照外脏行补回）；
        // 已删条目的脏 key 不在本地列表，不会被复活，remove op 仍靠脏标记
        // 在下次同步发出（与收藏 applySyncNextItems 同口径）。
        const dirty = readDirty()
        if (dirty.size === 0) return persist(next)
        const dirtyLocal = sharedEntries.filter((e) => dirty.has(e.key))
        const dirtyByKey = new Map(dirtyLocal.map((e) => [e.key, e]))
        const merged = next.map((e) => dirtyByKey.get(e.key) ?? e)
        const present = new Set(merged.map((e) => e.key))
        for (const entry of dirtyLocal) {
          if (!present.has(entry.key)) merged.push(entry)
        }
        return persist(merged)
      }
      // 用户显式整体替换（非同步路径）：本地整体已被取代，没有待确认的变更——
      // 清空脏标记，否则下次同步会把刚确认的内容原样推回去
      const ok = persist(next)
      if (ok) clearDirty()
      return ok
    },
    [persist],
  )

  const resetLocal = useCallback((): { backedUp: boolean } => {
    let backedUp = false
    try {
      const raw = readRaw(KEY)
      if (raw) {
        const backupKey = corruptKeyFor(KEY, Date.now())
        writeRawOrThrow(backupKey, raw)
        backedUp = readRaw(backupKey) === raw
      } else {
        backedUp = true
      }
    } catch {
      backedUp = false
    }
    try {
      const identity = getIdentity()
      if (identity) removeRaw(SYNC_CURSOR_PREFIX + identity)
    } catch {
      // 清不掉游标不阻断重置；下次成功同步时会被新版本覆盖
    }
    applyLocalEntries({ items: [], blocked: null })
    saveLocal([])
    clearDirty()
    return { backedUp }
  }, [])

  return {
    entries: items,
    ready,
    storageBlocked,
    isWatching,
    findByPlatformAndTitle,
    findByTitle,
    add,
    addReserved,
    migrateKeys,
    setEpisode,
    update,
    dismissToday,
    remove,
    replaceAll,
    resetLocal,
  }
}

/* ------------------------------ 云端同步 ------------------------------ */

const SYNC_CURSOR_PREFIX = 'navhub.watchlist.sync.v1.'
const SYNC_STATUS_KEY = 'navhub.watchlist.sync.last'
const DIRTY_KEY = 'navhub.watchlist.dirty.v1'

export interface WatchlistSyncStatus {
  at: number
  ok: boolean
  pushed: number
  /** U-460：服务端确认应用的 ops 数（缺失时回退 pushed） */
  applied?: number
  /** U-460：被另一台设备的更新版本覆盖、LWW 跳过的 ops 数 */
  skipped?: number
  remoteRemoved: number
  error?: string
}

// 写最近一次追剧同步状态到 localStorage 供提示条读取
function writeSyncStatus(status: WatchlistSyncStatus): void {
  try {
    writeRaw(SYNC_STATUS_KEY, JSON.stringify(status))
  } catch {
    // 写不进状态只是少一行提示，不影响同步本身
  }
}

/**
 * 读最近一次追剧同步状态（推送数、应用数、远端删除数与错误信息）。
 * 读不到或格式不对返回 null，不抛错。
 * @returns 上次同步状态，无记录返回 null
 */
export function readWatchlistSyncStatus(): WatchlistSyncStatus | null {
  try {
    const raw = readRaw(SYNC_STATUS_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<WatchlistSyncStatus>
    return {
      at: Number(parsed.at) || 0,
      ok: Boolean(parsed.ok),
      pushed: Number(parsed.pushed) || 0,
      applied: typeof parsed.applied === 'number' ? parsed.applied : undefined,
      skipped: typeof parsed.skipped === 'number' ? parsed.skipped : undefined,
      remoteRemoved: Number(parsed.remoteRemoved) || 0,
      error: typeof parsed.error === 'string' ? parsed.error : undefined,
    }
  } catch {
    return null
  }
}

/** 脏标记：本地变更过、云端还没确认的 key 集合（与收藏同一条纪律） */
let memoryDirty: Set<string> | null = null

// 读待同步追剧 key 脏集合（内存缓存优先）
function readDirty(): Set<string> {
  if (memoryDirty) return memoryDirty
  let keys: string[] = []
  try {
    const raw = readRaw(DIRTY_KEY)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) keys = parsed.filter((x): x is string => typeof x === 'string')
    }
  } catch {
    keys = []
  }
  memoryDirty = new Set(keys)
  return memoryDirty
}

// 写待同步追剧 key 脏集合；写失败只丢标记，下次多推几条
function writeDirty(keys: Set<string>): void {
  memoryDirty = new Set(keys)
  try {
    writeRaw(DIRTY_KEY, JSON.stringify([...memoryDirty]))
  } catch {
    // 配额满 / 隐私模式：内存态仍然生效，刷新后标记丢失——代价是下次多推几条，不会推错
  }
}

// 脏标记键是否曾经写过（读不到按写过处理，避免首启误判）
function dirtyKeyEverWritten(): boolean {
  try {
    return readRaw(DIRTY_KEY) !== null
  } catch {
    return true
  }
}

// 把一批追剧 key 记为待同步脏数据
function markDirty(keys: string[]): void {
  if (keys.length === 0) return
  const next = readDirty()
  for (const key of keys) next.add(key)
  writeDirty(next)
}

/**
 * 清除脏标记：不传 ids = 全部确认（replaceAll / resetLocal 调用）；
 * 传 ids = 只确认这几条（U-460：同步成功后只清已 applied 的 op，被 LWW
 * 跳过的保留脏标记——与收藏 clearDirty 同口径）。
 */
function clearDirty(ids?: string[]): void {
  if (!ids) {
    writeDirty(new Set<string>())
    return
  }
  if (ids.length === 0) return
  const current = readDirty()
  for (const id of ids) current.delete(id)
  writeDirty(current)
}

// 读追剧同步游标，读不到按 0（全量）处理
function readSyncCursor(identity: string): number {
  try {
    const n = Number(readRaw(SYNC_CURSOR_PREFIX + identity))
    return Number.isFinite(n) && n > 0 ? n : 0
  } catch {
    return 0
  }
}

// 写追剧同步游标；版本号无效时不写
function writeSyncCursor(identity: string, version: number): void {
  if (!(version > 0)) return
  try {
    writeRaw(SYNC_CURSOR_PREFIX + identity, String(version))
  } catch {
    // 写不进游标不影响本次结果，只是下次仍走全量（全量是幂等的）
  }
}

// 批量同步一批追剧操作，失败时按 300/900ms 各重试一次（仅可重试错误）
async function syncBatchWithRetry(
  ops: WatchSyncOp[],
  since: number,
  onFail: (error: unknown) => void,
): Promise<HubWatchSyncPayload | null> {
  let retryable = false
  const mark = (error: unknown) => {
    onFail(error)
    retryable = describeDegrade(error, '云端追剧清单').retryable
  }
  const first = await syncWatchlistBatch(ops, since, mark)
  if (first) return first
  for (const delay of [300, 900]) {
    if (!retryable) return null
    await new Promise((resolve) => setTimeout(resolve, delay))
    const retried = await syncWatchlistBatch(ops, since, mark)
    if (retried) return retried
  }
  return null
}

export interface WatchlistCloudSyncResult {
  ok: boolean
  localCount: number
  pushed: number
  /** U-460：服务端确认应用的 ops 数（applied + skipped = pushed） */
  applied: number
  /** U-460：被另一台设备的更新版本覆盖、LWW 跳过的 ops 数 */
  skipped: number
  /** U-460：被跳过的 op 对应的 key（客户端从回传 items 推导，见 deriveSkippedWatchKeys） */
  skippedKeys: string[]
  /** 已算好的「本地应变成什么」；失败时为 null（不许落库）。页面用它整体替换本地 */
  nextItems: WatchEntry[] | null
  remoteRemoved: number
  error?: string
  retryable: boolean
}

/**
 * U-460：从单批回执推导被 LWW 跳过的 op。
 *
 * 服务端只回 applied 计数、不回 skipped 明细。推导依据服务端 apply 语义
 * （packages/store/src/repository/watchlist.ts 的 applyWatchOps）：
 * 应用成功的行 updated_at 被写成 op.at；被跳过的行保持更大的 updated_at。
 * 因此回传行 updatedAt > op.at 即该 op 输了 LWW；等于 op.at 即赢了。
 *
 * 推导成立的前提是赢家行在 since 切片里：本地旧编辑存在本身就说明赢家
 * 编辑晚于上次游标——否则上次同步的增量早已把它合进本地，本地 updatedAt
 * 不会还停在旧值。无证据的 op 一律按已应用算（skipped 总数仍以服务端
 * applied 计数为准，横幅不瞒报）；推导不到的极端残差（时钟回拨等）见轮次笔记。
 */
function deriveSkippedWatchKeys(
  chunk: WatchSyncOp[],
  items: HubWatchSyncPayload['items'],
): string[] {
  if (chunk.length === 0 || items.length === 0) return []
  const byKey = new Map(items.map((item) => [item.key, item]))
  const skipped: string[] = []
  for (const op of chunk) {
    const row = byKey.get(op.key)
    if (!row) continue
    const at = typeof op.at === 'number' ? op.at : 0
    if (row.updatedAt > at) skipped.push(op.key)
  }
  return skipped
}

/**
 * 登录后调用一次：只推脏条目，再拉回云端增量/全集，成员集合最终以云端为准
 * （与 syncFavoritesToCloud 同构）。匿名身份直接返回未登录结果——本机就是事实源。
 */
export async function syncWatchlistToCloud(): Promise<WatchlistCloudSyncResult> {
  const { items: local, blocked } = loadLocal()
  const identity = getIdentity()
  if (blocked) {
    return { ok: false, localCount: 0, pushed: 0, applied: 0, skipped: 0, skippedKeys: [], nextItems: null, remoteRemoved: 0, error: blocked, retryable: false }
  }
  if (!identity || identity.startsWith('anon-')) {
    return {
      ok: false,
      localCount: local.length,
      pushed: 0,
      applied: 0,
      skipped: 0,
      skippedKeys: [],
      nextItems: null,
      remoteRemoved: 0,
      error: '未登录：追剧清单只保存在本机浏览器',
      retryable: false,
    }
  }

  const failure: { message?: string; retryable: boolean } = { retryable: true }
  const onFail = (error: unknown) => {
    const notice = describeDegrade(error, '云端追剧清单')
    failure.message = notice.message
    failure.retryable = notice.retryable
    if ((error as { status?: number } | null)?.status === 401) {
      failure.message = '登录已过期，请重新登录后同步追剧清单'
      failure.retryable = true
    }
  }

  const since = readSyncCursor(identity)
  // 一次性迁移（与收藏同理）：脏键从未写过且本地非空 → 本次按全量推一次，
  // 否则 since=0 的云端覆盖会把「云端没有的本地条目」从本地删掉且永远推不上去
  if (local.length > 0 && !dirtyKeyEverWritten()) {
    markDirty(local.map((e) => e.key))
  }
  const dirty = readDirty()
  const ops: WatchSyncOp[] = []
  for (const entry of local) {
    if (!dirty.has(entry.key)) continue
    ops.push({
      op: 'add',
      key: entry.key,
      title: entry.title,
      platformSiteId: entry.platformSiteId,
      platformTitle: entry.platformTitle,
      playUrl: entry.playUrl,
      icon: entry.icon ?? null,
      episode: entry.episode,
      priority: entry.priority,
      cadence: entry.cadence,
      remind: entry.remind,
      dismissedOn: entry.dismissedOn ?? null,
      lastProgressAt: entry.lastProgressAt,
      createdAt: entry.createdAt,
      at: entry.updatedAt,
    })
  }
  for (const key of dirty) {
    if (local.some((e) => e.key === key)) continue
    ops.push({ op: 'remove', key, at: Date.now() })
  }

  const OP_BATCH = 500
  const chunks: WatchSyncOp[][] = []
  for (let i = 0; i < ops.length; i += OP_BATCH) chunks.push(ops.slice(i, i + OP_BATCH))

  let version = since
  let aggregated: HubWatchSyncPayload['items'] = []
  // U-460：分片汇总服务端回执的 applied，并按回传 items 推导被跳过的 key。
  // skipped 总数以服务端计数为准（applied + skipped = pushed）；skippedKeys
  // 是「只清已确认应用的 op」与「被跳过条目放回 nextItems」的依据。
  let appliedCount = 0
  const skippedKeys: string[] = []
  for (const chunk of chunks) {
    const result = await syncBatchWithRetry(chunk, since, onFail)
    if (!result) {
      writeSyncStatus({ at: Date.now(), ok: false, pushed: 0, remoteRemoved: 0, error: failure.message })
      return { ok: false, localCount: local.length, pushed: 0, applied: 0, skipped: 0, skippedKeys: [], nextItems: null, remoteRemoved: 0, error: failure.message, retryable: failure.retryable }
    }
    version = Math.max(version, result.version)
    aggregated.push(...result.items)
    // 旧协议回执无 applied 时按整批确认（老服务端 applied 只是增量条数，
    // 不能拿 applied < 提交数反推跳过——与收藏同款兜底）。
    appliedCount += typeof result.applied === 'number' ? result.applied : chunk.length
    // 服务端已回 skippedKeys 时直接用（将来补齐后）；现阶段恒走推导。
    if (Array.isArray(result.skippedKeys) && result.skippedKeys.length > 0) {
      skippedKeys.push(...result.skippedKeys)
    } else {
      skippedKeys.push(...deriveSkippedWatchKeys(chunk, result.items))
    }
  }
  if (chunks.length === 0) {
    const pulled = await syncBatchWithRetry([], since, onFail)
    if (!pulled) {
      writeSyncStatus({ at: Date.now(), ok: false, pushed: 0, remoteRemoved: 0, error: failure.message })
      return { ok: false, localCount: local.length, pushed: 0, applied: 0, skipped: 0, skippedKeys: [], nextItems: null, remoteRemoved: 0, error: failure.message, retryable: failure.retryable }
    }
    aggregated = pulled.items
    version = pulled.version
  }

  writeSyncCursor(identity, version)
  const alive = aggregated.filter((item) => item.deletedAt == null)
  const remoteRemoved = aggregated.length - alive.length
  let nextItems = since === 0 ? mergeCloudWatchlist(local, alive) : applyWatchDelta(local, aggregated)
  // U-460：被跳过的 op 对应的本地改动不能被云端增量覆盖掉——覆盖掉就等于
  // 「败方改动静默丢失」，脏标记留着也没东西可重试。把跳过条目的同步前
  // 本地值原样放回（仍脏着，下次同步会重推；用户再改一次会刷新 updatedAt，
  // 之后就能赢下 LWW）。remove 被跳过时本地已无该条目：云端活行经增量本
  // 就会回到 nextItems 里（删除输了，条目复活、用户看得见），无需另行放回。
  const skippedLocal = new Map(local.filter((e) => skippedKeys.includes(e.key)).map((e) => [e.key, e]))
  if (skippedLocal.size > 0) {
    nextItems = nextItems.map((item) => skippedLocal.get(item.key) ?? item)
    const present = new Set(nextItems.map((i) => i.key))
    for (const e of local) {
      if (skippedLocal.has(e.key) && !present.has(e.key)) nextItems.push(e)
    }
  }
  // U-460：只清已确认应用的 op。被跳过的 op 保留脏标记，下次同步仍会推
  // （add/update 同 at 重推仍会被跳过——横幅已告知用户「再改一次即可重试」；
  // remove 重推带新鲜 at，是用户删除意图的延续，与收藏同款）。
  // 全部请求失败的路径（上面几处 return）故意一个不清。
  const appliedKeys = ops.map((o) => o.key).filter((key) => !skippedKeys.includes(key))
  clearDirty(appliedKeys)
  const skippedCount = Math.max(0, ops.length - appliedCount)
  writeSyncStatus({ at: Date.now(), ok: true, pushed: ops.length, applied: appliedCount, skipped: skippedCount, remoteRemoved })
  return { ok: true, localCount: local.length, pushed: ops.length, applied: appliedCount, skipped: skippedCount, skippedKeys, nextItems, remoteRemoved, retryable: false }
}

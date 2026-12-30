'use client'
import { hasBrowserStorage, readRaw, removeRaw, writeRaw, writeRawOrThrow } from './browser-storage'


/**
 * 离线「最近访问」快照（P2-3 第一块）。
 *
 * 场景：地铁 / 弱网 / 断网。Service Worker 已经保证离线能打开外壳，
 * 但用户真正想找的是「我常用的那几个站点」——它们的数据要能在本地查。
 *
 * 设计：
 *   - 存储 IndexedDB 优先（容量大、异步、不阻塞渲染）；
 *     不可用（隐私模式 / 旧浏览器）时降级 localStorage，再降级内存；
 *   - 容量 50 条，同 id 再次访问时移到最前、刷新时间并累计次数
 *     （`count`，旧数据缺失时按 1 计）——「最近」之外还要有「频次」，
 *     速览坞才能把真正每天点的站浮上来，而不是只看最后一次点开；
 *   - 同次点击另写一份 `{ count, lastVisitedAt }` 到
 *     `navhub_visit_counts_v1`，供 DIY「智能自适应调优」计分
 *     （`computeSmartAutoTune` 读该键；此前全仓无写入，是死信号）；
 *     清记录时该键随快照一起清，不留「删了还记得」的尾巴；
 *   - **只存导航所需的最小字段**（id / 标题 / 链接 / 图标 / 时间 / 次数），
 *     不存查询词、不存用户内容——这份数据要能随时整表清掉且不心疼；
 *   - 纯逻辑 `mergeRecentVisit` / `topFrequentVisits` 单独导出并单测，存储层只做读写。
 */

export interface RecentVisit {
  id: string
  title: string
  href: string
  icon?: string | null
  visitedAt: number
  /** 本机累计点击次数。旧数据缺失时按 1 计，不做迁移。 */
  count?: number
}


/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export const OFFLINE_RECENT_LIMIT = 50
const DB_NAME = 'navhub-offline'
const STORE = 'recent-visits'
const LS_KEY = 'navhub:recent-offline:v1'

/**
 * DIY「智能自适应调优」读的访问频次键（`computeSmartAutoTune` 的 visitStats）。
 *
 * 形状 `{ [siteId]: { count, lastVisitedAt } }`，与 `diy-presets.ts` 的
 * `Record<string, { count: number; lastVisitedAt?: number }>` 对齐。
 * 此前全仓只有 `use-home-diy.ts` 一处读、没有任何写入，调优里的频次分
 * 恒为 0；现在由 `recordOfflineVisit` 每次点击同步累加（唯一写入口，
 * 卡片 / 搜索 / spotlight 三路点击都走它）。
 */
export const VISIT_COUNTS_KEY = 'navhub_visit_counts_v1'

/** 个人访问频次表（与 `diy-presets.ts` 的 `visitStats` 形状对齐）。
 * P0-B + P0-D 合并：`VisitStats` 已是 P0-B 的单条记录类型
 * `{ count, lastVisitedAt }`（见下），故整表另名 `VisitStatsMap`，
 * 避免与之重名（重复标识符 TS2300）。 */
export type VisitStatsMap = Record<string, VisitStats>

/**
 * 同页通知事件：`bumpVisitCount` 每次写盘后派发。
 * 同一标签页内的点击不会触发 `storage` 事件，排序订阅方只靠 `storage`
 * 会等到刷新才重排；此事件让调用点在同次点击后即时刷新频次。
 */
export const VISIT_COUNTS_UPDATED_EVENT = 'navhub:visit-counts-updated'

/**
 * 同步读个人访问频次（P0 D：自适应排序调用点的数据来源）。
 *
 * 读 `navhub_visit_counts_v1`（唯一写入口是 `bumpVisitCount`，卡片 /
 * 搜索 / spotlight 三路点击都走 `recordOfflineVisit` 同次累加）。
 * 永不抛错：键缺失 / 坏 JSON / 非对象旧值一律返回 `{}`；畸形条目
 * （count 不是有限正数）整条丢弃，`lastVisitedAt` 非法只丢时间、不丢计数。
 */
export function readVisitStats(): VisitStatsMap {
  try {
    if (!hasBrowserStorage()) return {}
    const raw = readRaw(VISIT_COUNTS_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const stats: VisitStatsMap = {}
    for (const [siteId, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const record = entry as { count?: unknown; lastVisitedAt?: unknown }
      const count = record.count
      if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) continue
      const lastVisitedAt = record.lastVisitedAt
      setOwnRecordValue(
        stats,
        siteId,
        typeof lastVisitedAt === 'number' && Number.isFinite(lastVisitedAt)
          ? { count, lastVisitedAt }
          : { count },
      )
    }
    return stats
  } catch {
    return {}
  }
}

/** 同步累加一次点击计数（永不抛错；存储不可用即跳过，不阻断主流程）。 */
export function bumpVisitCount(siteId: string): void {
  try {
    if (!hasBrowserStorage()) return
    let stats: VisitStatsMap = {}
    try {
      const raw = readRaw(VISIT_COUNTS_KEY)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stats = parsed
      }
    } catch {
      stats = {}
    }
    const prev = Object.hasOwn(stats, siteId) ? stats[siteId] : undefined
    setOwnRecordValue(stats as Record<string, { count: number; lastVisitedAt?: number }>, siteId, { count: (prev?.count ?? 0) + 1, lastVisitedAt: Date.now() })
    writeRaw(VISIT_COUNTS_KEY, JSON.stringify(stats))
    try {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event(VISIT_COUNTS_UPDATED_EVENT))
      }
    } catch {
      // 事件派发失败不影响计数本身：订阅方下次挂载/跨标签 storage 事件仍能读到
    }
  } catch {
    // 计数写失败不阻断主流程：快照仍在，调优降级为空
  }
}
/**
 * 点击证据出箱（run100）：与「最近访问」快照**分轨**。
 *
 * 为什么要分轨：快照按 id 去重合并、只存导航最小字段（见文件头），语义是「展示」；
 * 证据流要逐条保留（同站连点三次就是三条），且携带查询词——两者生命周期与隐私含义都不同。
 * 版本 1→2 只新增 store，`recent-visits` 原样保留（升级失败也不会读到空列表：
 * openDb 对每个 store 都做 contains 判断）。
 */
const DB_VERSION = 2
const OUTBOX_STORE = 'click-outbox'
const OUTBOX_LS_KEY = 'navhub:click-outbox:v1'
export const CLICK_OUTBOX_LIMIT = 50

export interface ClickOutboxEntry {
  /** 幂等键（≤64，字符集受限）：服务端据此拒绝重复计数 */
  eventId: string
  body: Record<string, unknown>
  /** 入队时刻（毫秒），只用于淘汰最旧，不作为事件时间 */
  queuedAt: number
  /**
   * 匿名身份（`X-Navhub-Anon-Id` 的值）。
   *
   * 必须随条目一起存：重放时丢了它，这条点击在中枢侧就落成无主数据，
   * 既进不了画像也无法按身份清理——那比不上报更糟。
   * 它本来就是本机 localStorage 里的设备匿名 id，不是新增的隐私面。
   */
  identity?: string
}

/** 纯函数：把一次访问并入列表（去重、置顶、累计次数、截断） */
export function mergeRecentVisit(list: RecentVisit[], visit: RecentVisit, limit = OFFLINE_RECENT_LIMIT): RecentVisit[] {
  const existing = list.find((v) => v.id === visit.id)
  // 旧数据无 count 字段时按 1 起计：首次记 1，之后每次 +1
  const mergedVisit: RecentVisit = { ...visit, count: existing ? (existing.count ?? 1) + 1 : 1 }
  const rest = list.filter((v) => v.id !== visit.id)
  return [mergedVisit, ...rest].slice(0, Math.max(1, limit))
}

export const MRU_MIN_USES_FOR_BOOST = 3

const DAY_MS = 86400000
/**
 * 7 天内的时间分表（下标 0..6，对应 7 天前..当天）。
 *
 * 方案 §3.2 写死：`fib = [5, 8, 13, 21, 34, 55, 89]`，7 天内取
 * `fib[7 - daysAgo]`（当天 89、7 天前 5）。7 元表只有下标 0..6，
 * 因此 daysAgo 在这一支里按 1..7 取：ceil 取整下「当天内」算出
 * 的 daysAgo 是 0 或 1，两者都按「当天」取 fib[6]=89（visitedAt
 * 恰好等于 now 的边界也一样，不取 fib[7] 越界）。
 */
const MRU_FIB_BONUS = [5, 8, 13, 21, 34, 55, 89]

/**
 * MRU 分（抄 Wox `calculateMRUScore`，三项相加；纯函数，可单测）。
 *
 *   score = log(count) * 15 + fibBonus + min(count / 建库天数 * 10, 50)
 *
 * - 次数分：`Math.log(count) * 15`（自然对数；count=1 时为 0）。
 *   count 缺失按 1 计（与 `topFrequentVisits` 的 `(count ?? 1)` 同口径），
 *   非法 count（0 / 负数）钳到 1，不让 `log(0)` 拖出 -Infinity。
 * - 时间分：`daysAgo = ceil((now - visitedAt) / 86400000)`，未来时间戳
 *   （时钟 skew）钳到 0，按当天计；7 天内取 `fib[7 - daysAgo]`，
 *   7–30 天统一 +3，>30 天 +0。
 * - 频率分：`min(count / 建库天数 * 10, 50)`，封顶 50。建库天数 =
 *   `max(1, ceil((now - 最早一条 visit 的 visitedAt) / 86400000))`，
 *   由调用方以 `earliestVisitedAt` 传入（`topFrequentVisits` 取全表
 *   最早一条）；单条调用不传时默认以本条 visit 自身为建库起点
 *   （即单条列表的建库天数）。空列表没有可打分的 visit，频率分
 *   无从谈起——`topFrequentVisits([])` 直接返回 []。
 *
 * `now` 由调用方传入（默认 `Date.now()`），便于单测固定时间。
 */
export function mruScore(visit: RecentVisit, now: number = Date.now(), earliestVisitedAt: number = visit.visitedAt): number {
  const count = Math.max(1, visit.count ?? 1)
  const daysAgo = Math.max(0, Math.ceil((now - visit.visitedAt) / DAY_MS))
  const fibBonus = daysAgo <= 7 ? MRU_FIB_BONUS[7 - Math.max(1, daysAgo)]! : daysAgo <= 30 ? 3 : 0
  const libraryDays = Math.max(1, Math.ceil((now - earliestVisitedAt) / DAY_MS))
  const frequency = Math.min((count / libraryDays) * 10, 50)
  return Math.log(count) * 15 + fibBonus + frequency
}

/**
 * 纯函数：按「常用」排序（`mruScore` 降序，分数相同（差值 < 1e-9）时按最近访问降序），取前 limit 条。
 *
 * 速览坞用它挑「最近常用」位：只按时间取前 3 条会把「昨天连点 10 次的站」
 * 排在「刚才误点一次的站」之后。缺 count 的旧数据按 1 计，不丢弃。
 * 同一调用内只取一次 `now`（不多次取时，避免排序中途时间跳变）；
 * 建库起点取全表最早一条的 `visitedAt`，与 `mruScore` 的频率分同口径。
 */
export function topFrequentVisits(list: RecentVisit[], limit = 6): RecentVisit[] {
  const cap = Math.max(0, limit)
  if (list.length === 0) return []
  const now = Date.now()
  const earliestVisitedAt = Math.min(...list.map((v) => v.visitedAt))
  return [...list]
    .sort((a, b) => {
      const scoreDiff = mruScore(b, now, earliestVisitedAt) - mruScore(a, now, earliestVisitedAt)
      if (Math.abs(scoreDiff) >= 1e-9) return scoreDiff
      return b.visitedAt - a.visitedAt
    })
    .slice(0, cap)
}

/**
 * 「我的常用」分类内排序（P0-B，2026-11-26）：按本机点击次数排分类内站点。
 *
 * 数据源就是 `bumpVisitCount` 每次点击同步累加的 `navhub_visit_counts_v1`
 *（与 DIY 智能调优的 visitStats 同源），不是新造的数据：
 *   - 置顶站点永远在最前（置顶是显式表达，与 sortCategoryItemsWithPinned 同契约）；
 *   - 其余按 count 降序，同 count 按 lastVisitedAt 降序；
 *   - 无记录的站一律排最后、保持原序（稳定排序，Array.prototype.sort 稳定，
 *     同分返回 0 即不换位）；
 *   - 不改原数组，返回新数组；脏 count（NaN / 负数）按 0 计。
 * 纯函数，可单测；SSR 下读不到 localStorage 时调用方传 {} 即退化为置顶优先原序。
 */
export interface VisitStats {
  count: number
  lastVisitedAt?: number
}

export function sortItemsByVisitFrequency<T extends { id: string }>(
  items: T[],
  stats: Readonly<Record<string, VisitStats>> = {},
  pinnedItemIds: string[] = [],
): T[] {
  // 返回类型不用 VisitStats：它的 lastVisitedAt 是可选字段（原始记录可能缺失），
  // 而 statOf 恒返回归一化后的 number；沿用 VisitStats 会让 TS18048 误报
  // “sa.lastVisitedAt is possibly undefined”（前端 typecheck 实测）。
  const statOf = (id: string): { count: number; lastVisitedAt: number } => {
    const s = stats[id]
    const count = typeof s?.count === 'number' && Number.isFinite(s.count) ? Math.max(0, s.count) : 0
    const lastVisitedAt =
      typeof s?.lastVisitedAt === 'number' && Number.isFinite(s.lastVisitedAt) && s.lastVisitedAt > 0
        ? s.lastVisitedAt
        : 0
    return { count, lastVisitedAt }
  }
  return [...items].sort((a, b) => {
    const aPinned = pinnedItemIds.includes(a.id)
    const bPinned = pinnedItemIds.includes(b.id)
    if (aPinned && !bPinned) return -1
    if (!aPinned && bPinned) return 1
    if (aPinned && bPinned) return pinnedItemIds.indexOf(a.id) - pinnedItemIds.indexOf(b.id)
    const sa = statOf(a.id)
    const sb = statOf(b.id)
    if (sb.count !== sa.count) return sb.count - sa.count
    if (sb.lastVisitedAt !== sa.lastVisitedAt) return sb.lastVisitedAt - sa.lastVisitedAt
    return 0
  })
}

/**
 * 同步读本机访问频次表（P0-B）：`bumpVisitCount` 的唯一读入口之一。
 * localStorage 不可用（SSR / 隐私模式）返回 {}，永不抛错。
 */
export function readVisitCounts(): Record<string, VisitStats> {
  try {
    if (!hasBrowserStorage()) return {}
    const raw = readRaw(VISIT_COUNTS_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, VisitStats>
  } catch {
    return {}
  }
}

/**
 * 空查询「最近访问」分区的两段拆分（04 §3.3 硬门槛，C2 前半；纯函数，可单测）。
 *
 * - boosted：`count >= MRU_MIN_USES_FOR_BOOST`（3），按 `mruScore` 降序
 *   （分数相同差值 < 1e-9 时按 `visitedAt` 降序，与 `topFrequentVisits` 同口径）；
 * - rest：`count < 3`（count 缺失按 1 计，即进 rest），按 `visitedAt` 倒序。
 * 门槛只决定「是否参与置顶」，不删除、不隐藏任何记录：两段并起来
 * 就是原列表（同一条记录不重复、不丢失）。建库起点取全表最早一条，
 * 与 `mruScore` / `topFrequentVisits` 的频率分同口径。
 */
export function splitRecentVisitsForBoost(
  list: RecentVisit[],
  now: number = Date.now(),
): { boosted: RecentVisit[]; rest: RecentVisit[] } {
  if (list.length === 0) return { boosted: [], rest: [] }
  const earliestVisitedAt = Math.min(...list.map((v) => v.visitedAt))
  const boosted = list
    .filter((v) => (v.count ?? 1) >= MRU_MIN_USES_FOR_BOOST)
    .sort((a, b) => {
      const scoreDiff = mruScore(b, now, earliestVisitedAt) - mruScore(a, now, earliestVisitedAt)
      if (Math.abs(scoreDiff) >= 1e-9) return scoreDiff
      return b.visitedAt - a.visitedAt
    })
  const rest = list
    .filter((v) => (v.count ?? 1) < MRU_MIN_USES_FOR_BOOST)
    .sort((a, b) => b.visitedAt - a.visitedAt)
  return { boosted, rest }
}

/**
 * 收藏行的 MRU 归一分映射（04 §3.3/§6：`mruNorm = mruScore / 100`，
 * 无记录为 0；纯函数，可单测）。
 *
 * 调用方必须传入**全量**快照（`readOfflineVisits(OFFLINE_RECENT_LIMIT)`，
 * 上限 50 条），而不是空面板直达区的 8 条快照——否则 8 条之外的收藏
 * 拿不到 MRU 加分。建库起点取全表最早一条，与 `topFrequentVisits` 同口径。
 */
export function buildMruNormBySiteId(
  visits: RecentVisit[],
  now: number = Date.now(),
): Map<string, number> {
  const map = new Map<string, number>()
  if (visits.length === 0) return map
  const earliestVisitedAt = Math.min(...visits.map((v) => v.visitedAt))
  for (const v of visits) map.set(v.id, mruScore(v, now, earliestVisitedAt) / 100)
  return map
}

/* ------------------------------ 存储层 ------------------------------ */

let memoryFallback: RecentVisit[] = []

// 判断当前环境是否可用 IndexedDB
function idbAvailable(): boolean {
  return typeof indexedDB !== 'undefined'
}

// 打开最近访问 IndexedDB：建库时建最近访问与发件箱两张表，失败返回 null
function openDb(): Promise<IDBDatabase | null> {
  if (!idbAvailable()) return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
          db.createObjectStore(OUTBOX_STORE, { keyPath: 'eventId' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

// 从 localStorage 读最近访问列表：解析失败返回空列表，上限 OFFLINE_RECENT_LIMIT 条
function readFromLs(): RecentVisit[] {
  try {
    const raw = readRaw(LS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as RecentVisit[]).slice(0, OFFLINE_RECENT_LIMIT) : []
  } catch {
    return []
  }
}

// 写最近访问列表到 localStorage：截断到上限，写失败返回 false
function writeToLs(list: RecentVisit[]): boolean {
  try {
    writeRawOrThrow(LS_KEY, JSON.stringify(list.slice(0, OFFLINE_RECENT_LIMIT)))
    return true
  } catch {
    return false
  }
}

/**
 * 纯函数：多路快照合并去重（IDB / localStorage / 内存三路读写的共同语义）。
 *
 * 同 id 取 visitedAt 新者为本体、count 取各路最大值（旧数据缺 count 按 1 计）；
 * 结果按 visitedAt 降序、截断到 limit。降级期写进 localStorage 的条目在 IDB
 * 恢复后靠它并回主表，而不是「IDB 有行就整路丢弃」永久不可见。
 */
export function mergeVisitLists(lists: RecentVisit[][], limit = OFFLINE_RECENT_LIMIT): RecentVisit[] {
  const byId = new Map<string, RecentVisit>()
  for (const list of lists) {
    for (const v of list) {
      const prev = byId.get(v.id)
      if (!prev) {
        byId.set(v.id, v)
        continue
      }
      const newer = v.visitedAt >= prev.visitedAt ? v : prev
      byId.set(v.id, { ...newer, count: Math.max(prev.count ?? 1, v.count ?? 1) })
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.visitedAt - a.visitedAt)
    .slice(0, Math.max(1, limit))
}

/** 记录一次访问（fire-and-forget，永不 reject） */
export function recordOfflineVisit(visit: Omit<RecentVisit, 'visitedAt'>): void {
  const entry: RecentVisit = { ...visit, visitedAt: Date.now() }
  // 频次键与快照同次写：调优的计分终于能读到真实点击
  bumpVisitCount(visit.id)
  void (async () => {
    const writeFallback = () => {
      const merged = mergeRecentVisit(mergeVisitLists([readFromLs(), memoryFallback]), entry)
      if (!writeToLs(merged)) memoryFallback = merged
    }
    const db = await openDb()
    if (!db) {
      writeFallback()
      return
    }
    // 单个 readwrite 事务内读-改-写：同 scope 事务跨标签串行，
    // 另一标签刚写入的条目不会被快照覆盖带走（旧实现读/写分两个事务
    // 且写用 clear() 整表覆盖，并发即丢条目；getAll 读错被当空表时
    // clear 还会把整表抹成一条）。只删被容量挤出的条目，不用 clear，
    // 与出箱轨 enqueueClickReport 同口径。
    let settled = false
    const failToFallback = () => {
      if (settled) return
      settled = true
      db.close()
      writeFallback()
    }
    try {
      const tx = db.transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      const all = store.getAll()
      all.onsuccess = () => {
        try {
          const current = (all.result as RecentVisit[]) ?? []
          // 降级期滞留在 localStorage 的条目一并并入主表，迁移不丢
          const merged = mergeRecentVisit(mergeVisitLists([current, readFromLs()]), entry)
          const kept = new Set(merged.map((v) => v.id))
          for (const v of merged) store.put(v)
          for (const v of current) if (!kept.has(v.id)) store.delete(v.id)
        } catch {
          try {
            tx.abort()
          } catch {
            failToFallback()
          }
        }
      }
      all.onerror = () => {
        // 读错绝不进覆盖路径：中止事务，落 localStorage 降级
        try {
          tx.abort()
        } catch {
          failToFallback()
        }
      }
      tx.oncomplete = () => {
        if (settled) return
        settled = true
        db.close()
        // 已并入主表：清 localStorage 副本，不留滞留旧数据
        try {
          removeRaw(LS_KEY)
        } catch {
          // 清不掉也无妨：读侧三路合并去重，旧副本不会复活被淘汰条目
        }
      }
      // 写失败（配额满 / abort）必须降级，不能只关库静默丢本次访问
      tx.onerror = failToFallback
      tx.onabort = failToFallback
    } catch {
      failToFallback()
    }
  })()
}

/** 读取最近访问（新→旧，最多 limit 条） */
export async function readOfflineVisits(limit = OFFLINE_RECENT_LIMIT): Promise<RecentVisit[]> {
  let rows: RecentVisit[] = []
  const db = await openDb()
  if (db) {
    rows = await new Promise<RecentVisit[]>((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readonly')
        const all = tx.objectStore(STORE).getAll()
        all.onsuccess = () => resolve((all.result as RecentVisit[]) ?? [])
        // 读错按 IDB 无数据处理，localStorage / 内存两路仍合并返回
        all.onerror = () => resolve([])
      } catch {
        resolve([])
      }
    })
    db.close()
  }
  // 三路合并去重：降级期写进 localStorage / 内存的条目在 IDB 恢复后
  // 仍可见（旧实现 IDB 有行就整路丢弃其余，滞留条目永久不可见）
  return mergeVisitLists([rows, readFromLs(), memoryFallback], limit)
}

/**
 * 清空本机端侧数据：快照 + 待上报出箱一起清。
 *
 * 为什么要一起清（run100）：这条函数是用户「忘记我的访问记录」与 /me/data 删除动作
 * 唯一的端侧入口。只清快照会留下一个洞——出箱里还躺着带查询词的点击证据，
 * 用户以为删干净了，回到线上又会被送出（数据主权的「说了就要做到」）。
 */
export async function clearOfflineVisits(): Promise<void> {
  memoryFallback = []
  memoryOutbox = []
  writeToLs([])
  writeOutboxToLs([])
  // 频次键随快照一起清：用户点了「忘记」之后，调优也不该还记得
  try {
    removeRaw(VISIT_COUNTS_KEY)
  } catch {
    // 存储不可用时无键可清
  }
  const db = await openDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE, OUTBOX_STORE], 'readwrite')
      tx.objectStore(STORE).clear()
      tx.objectStore(OUTBOX_STORE).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
  db.close()
}

/* --------------------- 点击证据出箱（run100 新增轨） --------------------- */

let memoryOutbox: ClickOutboxEntry[] = []

// 从 localStorage 读点击发件箱：解析失败返回空列表，上限 CLICK_OUTBOX_LIMIT 条
function readOutboxFromLs(): ClickOutboxEntry[] {
  try {
    const raw = readRaw(OUTBOX_LS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as ClickOutboxEntry[]).slice(0, CLICK_OUTBOX_LIMIT) : []
  } catch {
    return []
  }
}

// 写点击发件箱到 localStorage：截断到上限，写失败返回 false
function writeOutboxToLs(list: ClickOutboxEntry[]): boolean {
  try {
    writeRawOrThrow(OUTBOX_LS_KEY, JSON.stringify(list.slice(0, CLICK_OUTBOX_LIMIT)))
    return true
  } catch {
    return false
  }
}

/**
 * 纯函数：把一次待上报并入出箱。
 *
 * 返回**新→旧**且长度有界的列表：超限时丢的是最旧，不是最新——
 * 刚产生的那条如果因为队列满而被静默丢掉，用户看到的正是「我明明点了却没计数」。
 * 同 eventId 覆盖（重放/重试不该占两个格子）。
 */
export function mergeOutbox(
  list: ClickOutboxEntry[],
  entry: ClickOutboxEntry,
  limit = CLICK_OUTBOX_LIMIT,
): ClickOutboxEntry[] {
  const cap = Math.max(1, limit)
  const rest = list
    .filter((e) => e.eventId !== entry.eventId)
    .sort((a, b) => b.queuedAt - a.queuedAt)
  return [entry, ...rest].slice(0, cap)
}

/** IDB 全量行（不分页）：容量收敛要知道总数，按 limit 读会把「是否超限」读成「没超限」 */
function outboxRows(db: IDBDatabase): Promise<ClickOutboxEntry[]> {
  return new Promise<ClickOutboxEntry[]>((resolve) => {
    try {
      const tx = db.transaction(OUTBOX_STORE, 'readonly')
      const all = tx.objectStore(OUTBOX_STORE).getAll()
      all.onsuccess = () => resolve((all.result as ClickOutboxEntry[]) ?? [])
      all.onerror = () => resolve([])
    } catch {
      resolve([])
    }
  })
}

/** 入队一次未送达的点击证据（幂等键已存在于 body 里） */
export async function enqueueClickReport(entry: ClickOutboxEntry): Promise<void> {
  const db = await openDb()
  if (db) {
    try {
      const current = await outboxRows(db)
      const merged = mergeOutbox(current, entry)
      await new Promise<void>((resolve) => {
        const tx = db.transaction(OUTBOX_STORE, 'readwrite')
        const store = tx.objectStore(OUTBOX_STORE)
        store.put(entry)
        const kept = new Set(merged.map((e) => e.eventId))
        // 只删被容量挤出的旧条目，不用 clear()：并发写入的另一条证据不该被这次入队带走
        for (const e of current) if (!kept.has(e.eventId)) store.delete(e.eventId)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      })
      db.close()
      return
    } catch {
      db.close()
      // 落到 localStorage 分支
    }
  }
  const merged = mergeOutbox(readOutboxFromLs(), entry)
  if (!writeOutboxToLs(merged)) memoryOutbox = merged
}

/** 读取待上报队列（旧→新，发送按此顺序，保持因果） */
export async function readClickOutbox(limit = 20): Promise<ClickOutboxEntry[]> {
  const cap = Math.max(1, Math.min(limit, CLICK_OUTBOX_LIMIT))
  const db = await openDb()
  let rows: ClickOutboxEntry[] = []
  if (db) {
    rows = await outboxRows(db)
    db.close()
  }
  if (rows.length === 0) rows = readOutboxFromLs()
  if (rows.length === 0) rows = memoryOutbox
  return rows.sort((a, b) => a.queuedAt - b.queuedAt).slice(0, cap)
}

/** 发送成功后按幂等键移除（绝不整表清空：未确认的条目要留下一次重试） */
export async function removeClickReports(eventIds: string[]): Promise<void> {
  if (eventIds.length === 0) return
  const doomed = new Set(eventIds)
  const db = await openDb()
  if (db) {
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(OUTBOX_STORE, 'readwrite')
        const store = tx.objectStore(OUTBOX_STORE)
        for (const id of doomed) store.delete(id)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      })
      db.close()
    } catch {
      db.close()
    }
  }
  writeOutboxToLs(readOutboxFromLs().filter((e) => !doomed.has(e.eventId)))
  memoryOutbox = memoryOutbox.filter((e) => !doomed.has(e.eventId))
}

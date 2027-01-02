// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/crdt-sync.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * 本地优先零冲突原子操作日志型 CRDT 协同漫游引擎 (Local-First Op-Log CRDT Engine)
 * 纯算法实现，0 DOM 依赖，跨 Node.js 和浏览器通用。
 * 基于 Last-Write-Wins (LWW) 与因果收敛模型，支持多设备离线编辑、无损合流与日志压缩。
 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}
export type CRDTOpType =
  | 'SET_CATEGORY_PIN'
  | 'REORDER_CATEGORIES'
  | 'PIN_SITE_IN_CATEGORY'
  | 'UNPIN_SITE_IN_CATEGORY'
  | 'UPSERT_CUSTOM_CATEGORY'
  | 'DELETE_CUSTOM_CATEGORY'
  | 'UPSERT_CUSTOM_SITE'
  | 'DELETE_CUSTOM_SITE'
  | 'UPSERT_VIDEO_PROGRESS'
  | 'DELETE_VIDEO_PROGRESS'

/** 视频断点接力（Batch 3 第 9 项，方案 A）：平台只取三值，未知平台归 'other'。 */
export type VideoPlatform = 'bilibili' | 'youtube' | 'other'

export interface VideoProgress {
  videoId: string
  title: string
  author?: string
  cover?: string
  platform: VideoPlatform
  timestampSec: number
  durationSec: number
  progressPercent: number
  /** LWW 键：同视频取 updatedAt 更晚者。 */
  updatedAt: number
  /** 复用 sessionStorage 的 navhub_crdt_client_id，不新建 id。 */
  deviceId: string
  /** 可选：无可靠设备名时不编造，缺了就别写，卡上只写相对时间。 */
  deviceLabel?: string
}



export const VIDEO_PROGRESS_FUTURE_SKEW_MS = 5 * 60 * 1000

/** 单条 CRDT op 的 payload 体积上限（JSON 序列化字节数）：超限整批显式拒绝，不静默截断。 */
export const CRDT_OP_PAYLOAD_MAX_BYTES = 16 * 1024

/** op 时间戳钳制窗口：未来容忍 5 分钟（时钟漂移），过去容忍 30 天（长离线队列）。 */
export const CRDT_OP_FUTURE_SKEW_MS = 5 * 60 * 1000
export const CRDT_OP_PAST_WINDOW_MS = 30 * 24 * 3600 * 1000

/**
 * 把 op 时间戳钳进 [now−30d, now+5min]。
 *
 * 语义与同步三域（收藏/追剧/考试）的 op.at 钳制同口径（P1-3 线2 的共享
 * 钳制函数；本分支先行实现同语义，合并时与线2 对齐为同一实现）：
 * 未来时间戳若原样落库，会在 LWW 折叠中永久压制同实体的真实后续 op；
 * 钳制后相对序至多微偏，但数据不丢、后续真实 op 仍可覆盖。
 * @param timestamp op 原始时间戳（毫秒）
 * @param now 服务端当前时间（毫秒）
 * @returns 钳制后的时间戳；非有限数返回 now（调用方已先做 finite 校验）
 */
export function clampCrdtTimestamp(timestamp: number, now: number = Date.now()): number {
  if (!Number.isFinite(timestamp)) return now
  return Math.min(Math.max(timestamp, now - CRDT_OP_PAST_WINDOW_MS), now + CRDT_OP_FUTURE_SKEW_MS)
}

/**
 * 钳制一条 op 的时间戳（op.timestamp 与视频断点的 payload.updatedAt 同钳，
 * 两者都是 LWW 键）。不改 id/clientId：合并去重按 id，钳制值由服务端在
 * 入库时定版并随日志回传，客户端以回传值为准，不会同 id 双版本。
 * @param op 原始 op
 * @param now 服务端当前时间（毫秒）
 * @returns { op: 钳制后 op（未钳制时为原对象）, clamped: 是否发生钳制 }
 */
export function clampCrdtOperation(
  op: CRDTOperation,
  now: number = Date.now()
): { op: CRDTOperation; clamped: boolean } {
  const ts = clampCrdtTimestamp(op.timestamp, now)
  let clamped = ts !== op.timestamp
  let payload = op.payload
  const fields = payloadFields(payload)
  const rawUpdatedAt = fields.updatedAt
  if (typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt)) {
    const clampedUpdatedAt = clampCrdtTimestamp(rawUpdatedAt, now)
    if (clampedUpdatedAt !== rawUpdatedAt) {
      clamped = true
      payload = { ...fields, updatedAt: clampedUpdatedAt }
    }
  }
  return clamped ? { op: { ...op, timestamp: ts, payload }, clamped } : { op, clamped }
}

/**
 * 量一条 op 的 payload 体积（JSON 序列化 UTF-8 字节数，与落库形态一致）。
 * 不可序列化（循环引用等）返回 Infinity，按超限处理——落库时 JSON.stringify
 * 同样会失败，提前显式拒绝好过 500。
 * @param payload op 的 payload
 * @returns 字节数
 */
export function crdtPayloadBytes(payload: unknown): number {
  try {
    const text = JSON.stringify(payload ?? null)
    return new TextEncoder().encode(text).length
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

/**
 * 409 重放规划：服务端 409 带回最新日志后，算出仍需重推的本地 op
 * （服务端日志里还没有的）。已在服务端日志中的 op 不重推（幂等去重
 * 本来也会吞掉，但显式规划让客户端能准确判断「还剩多少没同步」）。
 * @param pending 本地待推送 op
 * @param serverOps 服务端最新日志
 * @returns 仍需重推的 op（保持原序）
 */
export function planCrdtReplay(
  pending: CRDTOperation[],
  serverOps: CRDTOperation[]
): CRDTOperation[] {
  const serverIds = new Set(serverOps.map((o) => o.id))
  return pending.filter((o) => !serverIds.has(o.id))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function payloadFields(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isCategoryOrder(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string')
}

// 老日志允许仅含 id/title 的站点。保留它的 LWW 写入，缺地址时不建立 URL 索引。
function readSite(value: unknown): CRDTCustomSite | undefined {
  if (!isRecord(value) || !isId(value.id) || typeof value.title !== 'string') return undefined
  if (value.href != null && typeof value.href !== 'string') return undefined
  const { id, title, href, icon, description, ...rest } = value
  const site: CRDTCustomSite = { ...rest, id, title, href: href ?? '' }
  if (typeof icon === 'string') site.icon = icon
  if (typeof description === 'string') site.description = description
  return site
}

// 缺失或非法的 updatedAt 退回 op.timestamp；规约和压缩必须使用同一 LWW 水位。
function videoUpdatedAtOf(op: CRDTOperation): number {
  const raw = payloadFields(op.payload).updatedAt
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : op.timestamp
}

export interface CRDTOperation<T = unknown> {
  id: string
  type: CRDTOpType
  entityId: string // 操作针对的实体主键 (如 categoryId, siteId, 或 'global')
  payload: T
  timestamp: number
  clientId: string
}

export interface CRDTCustomSite {
  id: string
  title: string
  href: string
  description?: string
  icon?: string
}

export interface CRDTCustomCategory {
  id: string
  title: string
  items: CRDTCustomSite[]
}

export interface CRDTReducedState {
  pinnedCategoryIds: string[]
  categoryOrder: string[]
  pinnedSiteIdsByCategory: Record<string, string[]>
  customCategories: CRDTCustomCategory[]
  /** 跨设备接力：每视频只留最新一条断点（LWW 以 payload.updatedAt 为准）。 */
  videoProgress: Record<string, VideoProgress>
}

/**
 * 1. 创建规范的 CRDT 原子操作
 */
export function createCRDTOperation<T = unknown>(
  type: CRDTOpType,
  entityId: string,
  payload: T,
  clientId: string,
  timestamp: number = Date.now()
): CRDTOperation<T> {
  const rand =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 8);
  const id = `op_${timestamp}_${clientId.slice(0, 8)}_${rand}`
  return {
    id,
    type,
    entityId,
    payload,
    timestamp,
    clientId,
  }
}

/**
 * 2. 确定性合并两端操作日志 (Merge Operation Logs)
 * 具备幂等性 (Idempotence)、交换律 (Commutativity) 与结合律 (Associativity)。
 */
export function mergeOperationLogs(
  localOps: CRDTOperation[],
  remoteOps: CRDTOperation[]
): CRDTOperation[] {
  const seenIds = new Set<string>()
  const combined: CRDTOperation[] = []

  for (const op of localOps) {
    if (!seenIds.has(op.id)) {
      seenIds.add(op.id)
      combined.push(op)
    }
  }

  for (const op of remoteOps) {
    if (!seenIds.has(op.id)) {
      seenIds.add(op.id)
      combined.push(op)
    }
  }

  // 排序规则：时间戳升序；若时间戳完全相同，按 clientId 字典序破除平局
  return combined.sort((a, b) => {
    if (a.timestamp !== b.timestamp) {
      return a.timestamp - b.timestamp
    }
    if (a.clientId !== b.clientId) {
      return a.clientId.localeCompare(b.clientId)
    }
    return a.id.localeCompare(b.id)
  })
}

/**
 * 3. 将操作日志时序流规约计算为最新状态 (Reduce Operations to State)
 */
export function reduceOperationsToState(
  operations: CRDTOperation[],
  initialState?: Partial<CRDTReducedState>,
  now: number = Date.now()
): CRDTReducedState {
  const state: CRDTReducedState = {
    pinnedCategoryIds: [...(initialState?.pinnedCategoryIds || [])],
    categoryOrder: [...(initialState?.categoryOrder || [])],
    pinnedSiteIdsByCategory: { ...(initialState?.pinnedSiteIdsByCategory || {}) },
    customCategories: (initialState?.customCategories || []).map((c) => ({
      ...c,
      items: [...c.items],
    })),
    videoProgress: Object.fromEntries(
      Object.entries(initialState?.videoProgress || {}).map(([k, v]) => [k, { ...v }])
    ),
  }

  // 记录每个实体的最新写入时间，用于精确 LWW 冲突解决
  const lwwTimestamps = new Map<string, number>()

  const isMoreRecent = (key: string, op: CRDTOperation): boolean => {
    const prev = lwwTimestamps.get(key)
    if (prev === undefined || op.timestamp >= prev) {
      lwwTimestamps.set(key, op.timestamp)
      return true
    }
    return false
  }

  // 视频断点用 payload.updatedAt 做 LWW（与排版类 op 的 op.timestamp 分开记，
  // 否则压缩后 op.timestamp 被抬到 maxTs 会让旧断点误胜）。
  // 初始态已有的断点先 seeding，避免旧 op 覆盖更新的初始态。
  const videoLww = new Map<string, number>()
  for (const [videoId, progress] of Object.entries(state.videoProgress)) {
    if (Number.isFinite(progress.updatedAt)) videoLww.set(videoId, progress.updatedAt)
  }
  // 未来时间戳脏数据（updatedAt > now + 5min）丢弃：沿用 resurface.ts
  // 「晚于 now 的时间戳一律忽略」口径。返回 true 表示该 op 可参与 LWW。
  const videoOpWins = (videoId: string, updatedAt: number): boolean => {
    if (!Number.isFinite(updatedAt) || updatedAt > now + VIDEO_PROGRESS_FUTURE_SKEW_MS) {
      return false
    }
    const prev = videoLww.get(videoId)
    if (prev !== undefined && updatedAt < prev) return false
    videoLww.set(videoId, updatedAt)
    return true
  }
  for (const op of operations) {
    const p = payloadFields(op.payload)
    switch (op.type) {
      case 'UPSERT_VIDEO_PROGRESS': {
        const videoId = op.entityId
        if (!videoId) break
        // 先校验 payload 再占 LWW 水位：无效 op 不得挡住随后有效的 op。
        if (
          typeof p.title !== 'string' ||
          p.title.length === 0 ||
          typeof p.timestampSec !== 'number' ||
          !Number.isFinite(p.timestampSec) ||
          p.timestampSec < 0 ||
          typeof p.durationSec !== 'number' ||
          !Number.isFinite(p.durationSec) ||
          p.durationSec < 0 ||
          typeof p.progressPercent !== 'number' ||
          !Number.isFinite(p.progressPercent)
        ) {
          break
        }
        const updatedAt = videoUpdatedAtOf(op)
        if (!videoOpWins(videoId, updatedAt)) break
        // 注意：看完（progressPercent >= 95%）不发删除、记录照常保留，
        // 只是接力卡上不显示——规约层不过滤，由卡片 UI 决定。
        const progress: VideoProgress = {
          videoId,
          title: p.title,
          platform: p.platform === 'bilibili' || p.platform === 'youtube' ? p.platform : 'other',
          timestampSec: p.timestampSec,
          durationSec: p.durationSec,
          progressPercent: Math.min(100, Math.max(0, p.progressPercent)),
          updatedAt,
          deviceId:
            typeof p.deviceId === 'string' && p.deviceId.length > 0 ? p.deviceId : op.clientId,
        }
        if (typeof p.author === 'string' && p.author.length > 0) progress.author = p.author
        if (typeof p.cover === 'string' && p.cover.length > 0) progress.cover = p.cover
        if (typeof p.deviceLabel === 'string' && p.deviceLabel.length > 0) {
          progress.deviceLabel = p.deviceLabel
        }
        setOwnRecordValue(state.videoProgress, videoId, progress)
        break
      }

      case 'DELETE_VIDEO_PROGRESS': {
        const videoId = op.entityId
        if (!videoId) break
        // 只有比现有断点更新的删除才生效，旧删除不能复活已删的断点，
        // 也不能删掉比它更新的断点。
        if (!videoOpWins(videoId, videoUpdatedAtOf(op))) break
        delete state.videoProgress[videoId]
        break
      }

      case 'SET_CATEGORY_PIN': {
        const key = `cat_pin_${op.entityId}`
        // 缺失或非法的标志不能占用水位，更不能被压缩成取消置顶的 tombstone。
        if (typeof p.isPinned === 'boolean' && isMoreRecent(key, op)) {
          if (p.isPinned) {
            if (!state.pinnedCategoryIds.includes(op.entityId)) {
              state.pinnedCategoryIds.push(op.entityId)
            }
          } else {
            state.pinnedCategoryIds = state.pinnedCategoryIds.filter((id) => id !== op.entityId)
          }
        }
        break
      }

      case 'REORDER_CATEGORIES': {
        const key = 'global_category_order'
        if (isCategoryOrder(p.categoryOrder) && isMoreRecent(key, op)) {
          state.categoryOrder = [...p.categoryOrder]
        }
        break
      }

      case 'PIN_SITE_IN_CATEGORY': {
        const { siteId } = p
        if (!isId(siteId)) break
        const key = `site_pin_${op.entityId}_${siteId}`
        if (isMoreRecent(key, op)) {
          const rawPinned = state.pinnedSiteIdsByCategory[op.entityId]
          const current: string[] = Array.isArray(rawPinned) ? rawPinned : []
          if (!current.includes(siteId)) {
            setOwnRecordValue(state.pinnedSiteIdsByCategory, op.entityId, [...current, siteId])
          }
        }
        break
      }

      case 'UNPIN_SITE_IN_CATEGORY': {
        const { siteId } = p
        if (!isId(siteId)) break
        const key = `site_pin_${op.entityId}_${siteId}`
        if (isMoreRecent(key, op)) {
          const rawPinned = state.pinnedSiteIdsByCategory[op.entityId]
          const current: string[] = Array.isArray(rawPinned) ? rawPinned : []
          setOwnRecordValue(state.pinnedSiteIdsByCategory, op.entityId, current.filter((id) => id !== siteId))
        }
        break
      }

      case 'UPSERT_CUSTOM_CATEGORY': {
        const key = `custom_cat_${op.entityId}`
        if (!isId(p.id) || typeof p.title !== 'string' || !isMoreRecent(key, op)) break
        const existing = state.customCategories.find((c) => c.id === p.id)
        if (existing) {
          existing.title = p.title || existing.title
        } else {
          state.customCategories.push({
            id: p.id,
            title: p.title,
            items: Array.isArray(p.items) ? p.items.map(readSite).filter((site) => site !== undefined) : [],
          })
        }
        break
      }

      case 'DELETE_CUSTOM_CATEGORY': {
        const key = `custom_cat_${op.entityId}`
        if (isMoreRecent(key, op)) {
          state.customCategories = state.customCategories.filter((c) => c.id !== op.entityId)
          delete state.pinnedSiteIdsByCategory[op.entityId]
        }
        break
      }

      case 'UPSERT_CUSTOM_SITE': {
        const site = readSite(p.site)
        if (!site) break
        const targetCatId = isId(p.categoryId) ? p.categoryId : op.entityId
        const key = `custom_site_${site.id}`
        if (isMoreRecent(key, op)) {
          // 跨分类移动：先从所有其他分类移除，再写入目标（避免旧分类残留）
          for (const cat of state.customCategories) {
            if (cat.id !== targetCatId) cat.items = cat.items.filter((i) => i.id !== site.id);
          }
          const targetCat = state.customCategories.find((c) => c.id === targetCatId)
          if (targetCat) {
            const itemIdx = targetCat.items.findIndex((i) => i.id === site.id)
            if (itemIdx >= 0) {
              targetCat.items[itemIdx] = site
            } else {
              targetCat.items.push(site)
            }
          } else {
            // 目标分类尚未存在时自动初始化，防止站点操作日志在合流时静默丢失
            state.customCategories.push({
              id: targetCatId,
              title: "自定义分类",
              items: [site],
            })
          }
        }
        break
      }

      case 'DELETE_CUSTOM_SITE': {
        const { siteId, categoryId } = p
        const targetSiteId = siteId || op.entityId
        if (!isId(targetSiteId)) break
        const key = `custom_site_${targetSiteId}`
        if (isMoreRecent(key, op)) {
          for (const cat of state.customCategories) {
            if (!categoryId || cat.id === categoryId) {
              cat.items = cat.items.filter((i) => i.id !== targetSiteId)
            }
          }
        }
        break
      }
    }
  }

  return state
}

/**
 * 4. 操作日志压缩 (Compaction)
 * 剔除被覆盖的历史中间操作，生成最小收敛等价操作日志，防止长期运行造成数据膨胀。
 */
export function compactOperationLog(
  operations: CRDTOperation[]
): CRDTOperation[] {
  // 先完整计算状态
  const reduced = reduceOperationsToState(operations)
  const compacted: CRDTOperation[] = []

  /**
   * 每个 LWW 键最后一条有效写入。压缩不能只序列化“存在的状态”：
   * 取消 pin / 删除在规约结果里表现为“什么都没有”，但它仍是压制旧 op 的水位。
   * 丢掉这些 tombstone 后，与未压缩的老 peer 日志合并会把旧正值复活。
   */
  type LatestWrite = { op: CRDTOperation; orderTs: number }
  const latestByKey = new Map<string, LatestWrite>()
  const remember = (key: string, op: CRDTOperation, valid = true, orderTs = op.timestamp) => {
    if (!valid) return
    const prev = latestByKey.get(key)
    if (!prev || orderTs >= prev.orderTs) latestByKey.set(key, { op, orderTs })
  }
  // 分类删除还会清除该分类的 pin/site。即使分类随后重建，也必须保留最新删除屏障，
  // 否则与老 peer 合流时，删除时间点之前的跨键正值会重新挂到重建分类下。
  const latestCategoryDelete = new Map<string, LatestWrite>()
  const rememberCategoryDelete = (categoryId: string, op: CRDTOperation) => {
    const prev = latestCategoryDelete.get(categoryId)
    if (!prev || op.timestamp >= prev.orderTs) {
      latestCategoryDelete.set(categoryId, { op, orderTs: op.timestamp })
    }
  }
  const now = Date.now()
  for (const op of operations) {
    const p = payloadFields(op.payload)
    switch (op.type) {
      case 'SET_CATEGORY_PIN':
        remember(`cat_pin_${op.entityId}`, op, typeof p.isPinned === 'boolean')
        break
      case 'REORDER_CATEGORIES':
        remember('global_category_order', op, isCategoryOrder(p.categoryOrder))
        break
      case 'PIN_SITE_IN_CATEGORY':
      case 'UNPIN_SITE_IN_CATEGORY':
        if (isId(p.siteId)) remember(`site_pin_${op.entityId}_${p.siteId}`, op)
        break
      case 'UPSERT_CUSTOM_CATEGORY':
        remember(`custom_cat_${op.entityId}`, op, isId(p.id) && typeof p.title === 'string')
        break
      case 'DELETE_CUSTOM_CATEGORY':
        remember(`custom_cat_${op.entityId}`, op)
        rememberCategoryDelete(op.entityId, op)
        break
      case 'UPSERT_CUSTOM_SITE': {
        const site = readSite(p.site)
        if (site) remember(`custom_site_${site.id}`, op)
        break
      }
      case 'DELETE_CUSTOM_SITE': {
        const siteId = p.siteId || op.entityId
        if (isId(siteId)) remember(`custom_site_${siteId}`, op)
        break
      }
      case 'UPSERT_VIDEO_PROGRESS': {
        if (!op.entityId) break
        const valid =
          typeof p.title === 'string' && p.title.length > 0 &&
          typeof p.timestampSec === 'number' && Number.isFinite(p.timestampSec) && p.timestampSec >= 0 &&
          typeof p.durationSec === 'number' && Number.isFinite(p.durationSec) && p.durationSec >= 0 &&
          typeof p.progressPercent === 'number' && Number.isFinite(p.progressPercent)
        const orderTs = videoUpdatedAtOf(op)
        remember(`video_${op.entityId}`, op, valid && orderTs <= now + VIDEO_PROGRESS_FUTURE_SKEW_MS, orderTs)
        break
      }
      case 'DELETE_VIDEO_PROGRESS': {
        if (!op.entityId) break
        const orderTs = videoUpdatedAtOf(op)
        remember(`video_${op.entityId}`, op, orderTs <= now + VIDEO_PROGRESS_FUTURE_SKEW_MS, orderTs)
        break
      }
    }
  }

  // 正值快照默认使用所属 LWW 键自己的 orderTs，并保留原 clientId/id 作为 tie-break。
  // 视频快照显式传原 op.timestamp：updatedAt 只用于选值，不能改写合并排序字段。
  // 内嵌站点没有同键原 op 时，再从来源分类写派生一个稳定 id。
  const snapshotFromWrite = (
    type: CRDTOpType,
    entityId: string,
    payload: unknown,
    write: LatestWrite,
    timestamp = write.orderTs
  ): CRDTOperation => {
    const sameIdentity = write.op.type === type && write.op.entityId === entityId
    return {
      ...write.op,
      ...(sameIdentity ? {} : { id: `${write.op.id}_${type}_${entityId}` }),
      type,
      entityId,
      payload,
      timestamp,
    }
  }

  // 0. 分类删除是跨 pin/site 键的屏障，先于正值快照输出，保证直接规约压缩结果也等价。
  // 每分类只保留最新一条，历史删除/重建循环不会让快照持续增长。
  for (const { op: barrier } of latestCategoryDelete.values()) {
    compacted.push({ ...barrier, payload: {} })
  }

  // 1. 全局分类排序。空数组也是一个有效终态：老 peer 的旧顺序不能把它填回去。
  const orderWrite = latestByKey.get('global_category_order')
  if (orderWrite) {
    compacted.push(snapshotFromWrite(
      'REORDER_CATEGORIES',
      'global',
      { categoryOrder: reduced.categoryOrder },
      orderWrite
    ))
  }

  // 2. 置顶分类
  for (const catId of reduced.pinnedCategoryIds) {
    const write = latestByKey.get(`cat_pin_${catId}`)
    if (!write) continue
    compacted.push(snapshotFromWrite('SET_CATEGORY_PIN', catId, { isPinned: true }, write))
  }

  // 3. 分类内置顶站点
  for (const [catId, siteIds] of Object.entries(reduced.pinnedSiteIdsByCategory)) {
    for (const siteId of siteIds) {
      const write = latestByKey.get(`site_pin_${catId}_${siteId}`)
      if (!write) continue
      compacted.push(snapshotFromWrite('PIN_SITE_IN_CATEGORY', catId, { siteId }, write))
    }
  }

  // 4. 自定义分类及旗下站点。
  // DELETE 写只能作为 tombstone，不能改头换面变成正值快照：同站点可能因分类内嵌数据
  // 仍存在于另一个分类，而其 custom_site 水位是带 categoryId 的删除；把它合成 UPSERT
  // 会在合流另一端的分类删除时复活站点。自动建类同样不能合成显式分类写，否则默认标题
  // 会覆盖 peer 已命名的标题。两类歧义历史统一保留原日志、放弃压缩，宁可多存也不丢因果。
  const isDeleteWrite = (write: LatestWrite): boolean => write.op.type.startsWith('DELETE_')
  for (const cat of reduced.customCategories) {
    const categoryWrite = latestByKey.get(`custom_cat_${cat.id}`)
    if (!categoryWrite || isDeleteWrite(categoryWrite)) return operations
    for (const site of cat.items) {
      const siteWrite = latestByKey.get(`custom_site_${site.id}`) ?? categoryWrite
      if (isDeleteWrite(siteWrite)) return operations
    }
  }

  for (const cat of reduced.customCategories) {
    const categoryWrite = latestByKey.get(`custom_cat_${cat.id}`)
    if (!categoryWrite) continue
    compacted.push(snapshotFromWrite(
      'UPSERT_CUSTOM_CATEGORY',
      cat.id,
      { id: cat.id, title: cat.title, items: [] },
      categoryWrite
    ))
    for (const site of cat.items) {
      const siteWrite = latestByKey.get(`custom_site_${site.id}`) ?? categoryWrite
      compacted.push(snapshotFromWrite('UPSERT_CUSTOM_SITE', site.id, { categoryId: cat.id, site }, siteWrite))
    }
  }

  // 5. 视频断点：每视频只留最新一条。LWW 选择仍用原始 payload.updatedAt，
  // 快照的 op.timestamp/clientId/id 则必须保持原操作排序字段，不能改成版本号。
  for (const [videoId, progress] of Object.entries(reduced.videoProgress)) {
    const write = latestByKey.get(`video_${videoId}`)
    if (!write) continue
    compacted.push(snapshotFromWrite('UPSERT_VIDEO_PROGRESS', videoId, { ...progress }, write, write.op.timestamp))
  }

  // 6. 负向终态显式落成 tombstone。只输出规约后确实不存在的对象，避免与上面的正值快照互相覆盖。
  // tombstone 必须原样保留 op.timestamp/clientId/id：它既是本键水位，也是同时间戳的 tie-break。
  for (const { op: negative } of latestByKey.values()) {
    const fields = payloadFields(negative.payload)
    if (negative.type === 'SET_CATEGORY_PIN' && fields.isPinned === false) {
      if (reduced.pinnedCategoryIds.includes(negative.entityId)) continue
      compacted.push({ ...negative, payload: { isPinned: false } })
      continue
    }
    if (negative.type === 'UNPIN_SITE_IN_CATEGORY') {
      const siteId = fields.siteId
      const reducedPinned = reduced.pinnedSiteIdsByCategory[negative.entityId]
      if (!isId(siteId) || (Array.isArray(reducedPinned) && reducedPinned.includes(siteId))) continue
      compacted.push({ ...negative, payload: { siteId } })
      continue
    }
    if (negative.type === 'DELETE_CUSTOM_SITE') {
      const siteId = fields.siteId || negative.entityId
      if (!isId(siteId) || reduced.customCategories.some((cat) => cat.items.some((site) => site.id === siteId))) continue
      const payload = fields.categoryId ? { siteId, categoryId: fields.categoryId } : { siteId }
      compacted.push({ ...negative, payload })
      continue
    }
    if (negative.type === 'DELETE_VIDEO_PROGRESS') {
      if (Object.hasOwn(reduced.videoProgress, negative.entityId) && reduced.videoProgress[negative.entityId]) continue
      // 视频删除的 LWW 水位仍是原始 updatedAt；op.timestamp 也保持原值，避免无关 op 抬高它。
      const payload = { ...fields, updatedAt: videoUpdatedAtOf(negative) }
      compacted.push({ ...negative, payload })
    }
  }

  return compacted
}

export const compactOperationLogs = compactOperationLog;

export type CrdtOperation<T = unknown> = CRDTOperation<T>

export type VectorClock = Record<string, number>

/**
 * 非法序号走本地时钟兜底，避免非有限数进入 Math.max 后污染后续增量同步。
 */
function payloadSeq(payload: unknown): number | undefined {
  const seq = payloadFields(payload).seq
  return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined
}

export function compareVectorClocks(
  a: VectorClock,
  b: VectorClock
): 'EQUAL' | 'GREATER' | 'LESS' | 'CONCURRENT' {
  let hasGreater = false
  let hasLess = false
  const allKeys = new Set([...Object.keys(a), ...Object.keys(b)])

  for (const k of allKeys) {
    const valA = (Object.hasOwn(a, k) ? a[k] : undefined) ?? 0
    const valB = (Object.hasOwn(b, k) ? b[k] : undefined) ?? 0
    if (valA > valB) hasGreater = true
    if (valA < valB) hasLess = true
  }

  if (hasGreater && hasLess) return 'CONCURRENT'
  if (hasGreater) return 'GREATER'
  if (hasLess) return 'LESS'
  return 'EQUAL'
}

export class CrdtStore {
  readonly clientId: string
  private clock: VectorClock = {}
  private operations: CRDTOperation[] = []
  private sites = new Map<
    string,
    { id: string; url: string; title: string; categoryId: string; deleted?: boolean; updatedAt: number }
  >()

  constructor(clientId: string) {
    this.clientId = clientId
    setOwnRecordValue(this.clock, clientId, 0)
  }

  getVectorClock(): VectorClock {
    return { ...this.clock }
  }

  getOperations(): CRDTOperation[] {
    return [...this.operations]
  }

  addSite(site: { url: string; title: string; categoryId: string; id?: string }): string {
    const id = site.id || `site_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
    const nextSeq = ((Object.hasOwn(this.clock, this.clientId) ? this.clock[this.clientId] : undefined) ?? 0) + 1
    setOwnRecordValue(this.clock, this.clientId, nextSeq)
    const op = createCRDTOperation(
      'UPSERT_CUSTOM_SITE',
      id,
      { categoryId: site.categoryId, site: { id, title: site.title, href: site.url }, seq: nextSeq },
      this.clientId,
      Date.now()
    )
    this.operations.push(op)
    this.sites.set(site.url, {
      id,
      url: site.url,
      title: site.title,
      categoryId: site.categoryId,
      updatedAt: op.timestamp,
    })
    return id
  }

  getSiteByUrl(url: string) {
    const s = this.sites.get(url)
    if (!s || s.deleted) return undefined
    return s
  }

  getActiveSites() {
    return Array.from(this.sites.values()).filter((s) => !s.deleted)
  }

  getDeltaSince(remoteClock: VectorClock): CRDTOperation[] {
    return this.operations.filter((op) => {
      const remoteCount = (Object.hasOwn(remoteClock, op.clientId) ? remoteClock[op.clientId] : undefined) ?? 0
      const opSeq = payloadSeq(op.payload)
      if (typeof opSeq === 'number') {
        return opSeq > remoteCount
      }
      const myCount = (Object.hasOwn(this.clock, op.clientId) ? this.clock[op.clientId] : undefined) ?? 0
      return myCount > remoteCount
    })
  }

  applyRemoteBatch(ops: CRDTOperation[]): number {
    let applied = 0
    for (const op of ops) {
      if (this.operations.some((existing) => existing.id === op.id)) continue
      this.operations.push(op)
      const opSeq = payloadSeq(op.payload) ?? (((Object.hasOwn(this.clock, op.clientId) ? this.clock[op.clientId] : undefined) ?? 0) + 1)
      setOwnRecordValue(this.clock, op.clientId, Math.max((Object.hasOwn(this.clock, op.clientId) ? this.clock[op.clientId] : undefined) ?? 0, opSeq))
      const { site, categoryId } = payloadFields(op.payload)
      const s = op.type === 'UPSERT_CUSTOM_SITE' ? readSite(site) : undefined
      if (s?.href) {
        this.sites.set(s.href, {
          id: s.id,
          url: s.href,
          title: s.title,
          categoryId: isId(categoryId) ? categoryId : 'default',
          updatedAt: op.timestamp,
        })
      }
      applied++
    }
    return applied
  }
}

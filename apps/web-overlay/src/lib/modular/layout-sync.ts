import { onStorageChange, readRaw, readSessionRaw, writeRaw, writeSessionRaw } from '../browser-storage'
/**
 * 布局多端同步（Web 客户端运行时）
 *
 * 本文件是 packages/core/src/layout-sync.ts 的浏览器镜像 + 传输层，
 * 沿用本仓既有约定：纯算法在 core（可单测），前端保留一份运行时副本
 * （原因：apps/web 不依赖 @navhub/core，无法直接 import）。
 * 两份逻辑必须保持一致，改动请同步。
 *
 * 解决的具体故障：多个标签页同时把首页当起始页打开时，每个标签页都会把
 * 整份 HomeDIYConfig 覆盖写回本地存储。旧标签页最后写回的那份会把新标签页
 * 刚调好的布局整个抹掉。这里改成：
 *   1. 每次改动只推进「被改动插槽」的 Lamport 时钟
 *   2. 通过 BroadcastChannel 广播 { config, clocks }
 *   3. 收到远端后按插槽逐项 LWW 合并，而不是整表覆盖
 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}
/** 插槽 -> 逻辑时钟 */
export type LayoutSlotClocks = Record<string, number>

/** 元素级插槽的分隔符（避免与字段名的其它字符冲突） */
export const LAYOUT_SLOT_SEP = '::'

const ELEMENT_CONTAINER_FIELDS = new Set([
  'customCategories',
  'pinnedSiteIdsByCategory',
  'siteOrderByCategory',
  'blockOverrides',
])
const NON_MERGEABLE_FIELDS = new Set(['updatedAt'])

export const LAYOUT_SYNC_CHANNEL = 'navhub_home_diy_sync_v1'

// 拼布局同步槽位 key：字段名单独成槽，带 id 的拼成 字段+分隔符+id
export function slotKey(field: string, id?: string): string {
  return id === undefined ? field : `${field}${LAYOUT_SLOT_SEP}${id}`
}

// 取下一个 Lamport 时钟：现有时钟最大值 +1
export function nextLamport(clocks: LayoutSlotClocks): number {
  let max = 0
  for (const k of Object.keys(clocks)) {
    const v = clocks[k]
    if (typeof v === 'number' && Number.isFinite(v) && v > max) max = v
  }
  return max + 1
}

// 推进指定槽位的 Lamport 时钟：取给定值或下一个时钟，与现值取大
export function bumpClocks(clocks: LayoutSlotClocks, slots: string[], lamport?: number): LayoutSlotClocks {
  const next: LayoutSlotClocks = { ...clocks }
  if (slots.length === 0) return next
  const v = lamport ?? nextLamport(clocks)
  for (const s of slots) setOwnRecordValue(next, s, Math.max((Object.hasOwn(next, s) ? next[s] : undefined) ?? 0, v))
  return next
}

// 值转稳定字符串：JSON 序列化，null 与 undefined 都算 null
function stableStringify(v: unknown): string {
  return JSON.stringify(v ?? null)
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

// 删除同名插槽时不能把原型上的 constructor 等当作另一端的值。
function ownValue(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

// 未知值转键值对数组：非对象返回空数组
function entriesOfRecord(v: unknown): Array<[string, unknown]> {
  return isRecord(v) ? Object.entries(v) : []
}

// 取元素的 id：带 id 字段时转字符串，否则返回空串
function idOfElement(el: unknown): string {
  if (el && typeof el === 'object' && 'id' in el) {
    return String(el.id ?? '')
  }
  return ''
}

/**
 * 对比新旧布局，列出变化的同步槽位：字段级比对，customCategories 与映射类字段再细化到元素/键级。
 * @param prev 旧布局
 * @param next 新布局
 * @returns 变化的槽位 key 列表
 */
export function diffChangedSlots(prev: unknown, next: unknown): string[] {
  const slots: string[] = []
  const a = isRecord(prev) ? prev : {}
  const b = isRecord(next) ? next : {}
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])

  for (const k of keys) {
    if (NON_MERGEABLE_FIELDS.has(k)) continue
    const av = ownValue(a, k)
    const bv = ownValue(b, k)
    if (stableStringify(av) === stableStringify(bv)) continue

    slots.push(slotKey(k))

    if (k === 'customCategories') {
      const prevIds = new Set((Array.isArray(av) ? av : []).map(idOfElement))
      const nextIds = new Set((Array.isArray(bv) ? bv : []).map(idOfElement))
      for (const id of new Set([...prevIds, ...nextIds])) {
        if (!id) continue
        const pe = (Array.isArray(av) ? av : []).find((e) => idOfElement(e) === id)
        const ne = (Array.isArray(bv) ? bv : []).find((e) => idOfElement(e) === id)
        if (stableStringify(pe) !== stableStringify(ne)) slots.push(slotKey(k, id))
      }
    }

    if (k === 'pinnedSiteIdsByCategory' || k === 'siteOrderByCategory' || k === 'blockOverrides') {
      const prevMap = new Map(entriesOfRecord(av))
      const nextMap = new Map(entriesOfRecord(bv))
      for (const id of new Set([...prevMap.keys(), ...nextMap.keys()])) {
        if (stableStringify(prevMap.get(id)) !== stableStringify(nextMap.get(id))) {
          slots.push(slotKey(k, id))
        }
      }
    }
  }

  return slots
}

export interface LayoutMergeSide<T> {
  config: T
  clocks: LayoutSlotClocks
}

export interface LayoutMergeResult<T> {
  config: T
  clocks: LayoutSlotClocks
  changed: boolean
  /**
   * 远端赢下来的插槽（值确实变了）：用来告诉用户「另一标签页改了什么」。
   * 元素容器字段会同时带上字段级插槽（customCategories）与元素级插槽
   * （customCategories::<id>），调用方按标签去重后再展示。
   */
  remoteWon: string[]
  /**
   * remoteWon 的子集：本地曾经改过这个插槽（本地时钟 > 0），却被远端
   * 更晚的改动覆盖 —— 也就是「本地改动被丢弃」的冲突项，必须明确告诉用户。
   */
  discardedLocal: string[]
}

/** 读一个插槽的值：字段级取 config[field]；元素级取容器里对应 id 的元素/条目 */
export function slotValue(config: Record<string, unknown>, slot: string): unknown {
  const sep = slot.indexOf(LAYOUT_SLOT_SEP)
  if (sep < 0) return ownValue(config ?? {}, slot)
  const v = ownValue(config ?? {}, slot.slice(0, sep))
  const id = slot.slice(sep + LAYOUT_SLOT_SEP.length)
  if (Array.isArray(v)) return v.find((e) => idOfElement(e) === id)
  return isRecord(v) ? ownValue(v, id) : undefined
}

const LAYOUT_SLOT_LABELS: Record<string, string> = {
  viewMode: '视图模式',
  cardDisplayMode: '卡片样式',
  canvasBackground: '画布背景',
  accentColor: '强调色',
  heroDeckCollapsed: '首屏组件展板',
  heroDeckWidgets: '首屏组件',
  categoryOrder: '分类顺序',
  pinnedCategoryIds: '置顶分类',
  hiddenCategoryIds: '隐藏分类',
  collapsedCategoryIds: '折叠分类',
  pinnedSiteIdsByCategory: '分类内置顶站点',
  siteOrderByCategory: '分类内卡片排序',
  blockOverrides: '区块网格坐标',
  workspaceLayoutV2: '12 列 Bento 自由画布',
  categoryDensityOverrides: '分类卡片密度',
  speedDialEnabled: '速览坞开关',
  speedDialPinnedIds: '速览坞站点',
  customCategories: '专属分类',
  siteCategoryOverrides: '站点归类',
  customWallpaperUrl: '自定义壁纸',
  glassmorphismBlur: '毛玻璃模糊',
  cardOpacity: '卡片不透明度',
  enableAdaptiveRanking: '自适应排序',
  rankingMode: '排序方式',
}

/** 插槽键 → 用户能看懂的中文名（元素级插槽只取字段部分，如 customCategories::x → 专属分类） */
export function describeLayoutSlot(slot: string): string {
  const field = slot.split(LAYOUT_SLOT_SEP)[0] as string
  return (Object.hasOwn(LAYOUT_SLOT_LABELS, field) ? LAYOUT_SLOT_LABELS[field] : undefined) ?? field
}

export function mergeLayoutSlots<T extends object>(
  local: LayoutMergeSide<T>,
  remote: LayoutMergeSide<T>
): LayoutMergeResult<T> {
  const lc: Record<string, unknown> = isRecord(local.config) ? local.config : {}
  const rc: Record<string, unknown> = isRecord(remote.config) ? remote.config : {}
  const out: Record<string, unknown> = { ...lc }
  const clocks: LayoutSlotClocks = { ...local.clocks }
  let changed = false
  const remoteWon: string[] = []
  const discardedLocal: string[] = []

  for (const k of new Set([...Object.keys(lc), ...Object.keys(rc)])) {
    if (NON_MERGEABLE_FIELDS.has(k)) continue
    const localValue = ownValue(lc, k)
    const remoteValue = ownValue(rc, k)

    if (ELEMENT_CONTAINER_FIELDS.has(k)) {
      const merged = mergeElementContainer(k, localValue, remoteValue, local.clocks, remote.clocks)
      setOwnRecordValue(out, k, merged.value)
      for (const [slot, v] of Object.entries(merged.clocks)) setOwnRecordValue(clocks, slot, v)
      if (stableStringify(merged.value) !== stableStringify(localValue)) changed = true
      if (merged.remoteWon.length > 0) {
        // 字段级插槽与元素级插槽都记：diffChangedSlots 也是这个口径，
        // 调用方按 describeLayoutSlot() 的标签去重后再展示。
        remoteWon.push(slotKey(k), ...merged.remoteWon)
        discardedLocal.push(...merged.discardedLocal)
      }
      continue
    }

    const lv = (Object.hasOwn(local.clocks, k) ? local.clocks[k] : undefined) ?? 0
    const rv = (Object.hasOwn(remote.clocks, k) ? remote.clocks[k] : undefined) ?? 0
    if (rv > lv) {
      setOwnRecordValue(out, k, remoteValue)
      setOwnRecordValue(clocks, k, rv)
      if (stableStringify(remoteValue) !== stableStringify(localValue)) {
        changed = true
        remoteWon.push(k)
        // 本地改过这个插槽（时钟 > 0）却被远端覆盖 = 本地改动被丢弃
        if (lv > 0) discardedLocal.push(k)
      }
    } else {
      setOwnRecordValue(out, k, localValue)
      setOwnRecordValue(clocks, k, lv)
    }
  }

  const lu = typeof lc.updatedAt === 'number' ? lc.updatedAt : 0
  const ru = typeof rc.updatedAt === 'number' ? rc.updatedAt : 0
  out.updatedAt = Math.max(lu, ru) || Date.now()

  return { config: out as T, clocks, changed, remoteWon, discardedLocal }
}

/**
 * 按槽位 Lamport 时钟合并元素容器：数组按元素 id、字典按类目 id 做元素级 LWW，时钟大的赢；平局留本地。
 * @param field 字段名
 * @param localVal 本机值
 * @param remoteVal 远端值
 * @param localClocks 本机时钟
 * @param remoteClocks 远端时钟
 * @returns 合并后的值、时钟与远端赢/本地被丢的槽位
 */
function mergeElementContainer(
  field: string,
  localVal: unknown,
  remoteVal: unknown,
  localClocks: LayoutSlotClocks,
  remoteClocks: LayoutSlotClocks
): { value: unknown[] | Record<string, unknown>; clocks: LayoutSlotClocks; remoteWon: string[]; discardedLocal: string[] } {
  const clocks: LayoutSlotClocks = {}
  const remoteWon: string[] = []
  const discardedLocal: string[] = []

  if (Array.isArray(localVal) || Array.isArray(remoteVal)) {
    const lArr: unknown[] = Array.isArray(localVal) ? localVal : []
    const rArr: unknown[] = Array.isArray(remoteVal) ? remoteVal : []
    const lMap = new Map<string, unknown>()
    for (const e of lArr) if (idOfElement(e)) lMap.set(idOfElement(e), e)
    const rMap = new Map<string, unknown>()
    for (const e of rArr) if (idOfElement(e)) rMap.set(idOfElement(e), e)

    const orderedIds: string[] = []
    for (const id of lMap.keys()) if (!orderedIds.includes(id)) orderedIds.push(id)
    for (const id of rMap.keys()) if (!orderedIds.includes(id)) orderedIds.push(id)

    const result: unknown[] = []
    for (const id of orderedIds) {
      const slot = slotKey(field, id)
      const lv = (Object.hasOwn(localClocks, slot) ? localClocks[slot] : undefined) ?? 0
      const rv = (Object.hasOwn(remoteClocks, slot) ? remoteClocks[slot] : undefined) ?? 0
      if (rv > lv) {
        setOwnRecordValue(clocks, slot, rv)
        // 远端赢：值不同（改了内容）或存在性不同（远端删了本地元素 / 加了新元素）
        if (stableStringify(rMap.get(id)) !== stableStringify(lMap.get(id))) {
          remoteWon.push(slot)
          if (lv > 0) discardedLocal.push(slot)
        }
        if (rMap.has(id)) result.push(rMap.get(id))
      } else {
        setOwnRecordValue(clocks, slot, lv)
        if (lMap.has(id)) result.push(lMap.get(id))
      }
    }
    return { value: result, clocks, remoteWon, discardedLocal }
  }

  const lMap = new Map(entriesOfRecord(localVal))
  const rMap = new Map(entriesOfRecord(remoteVal))
  const result: Record<string, unknown> = {}
  for (const id of new Set([...lMap.keys(), ...rMap.keys()])) {
    const slot = slotKey(field, id)
    const lv = (Object.hasOwn(localClocks, slot) ? localClocks[slot] : undefined) ?? 0
    const rv = (Object.hasOwn(remoteClocks, slot) ? remoteClocks[slot] : undefined) ?? 0
    if (rv > lv) {
      setOwnRecordValue(clocks, slot, rv)
      if (stableStringify(rMap.get(id)) !== stableStringify(lMap.get(id))) {
        remoteWon.push(slot)
        if (lv > 0) discardedLocal.push(slot)
      }
      if (rMap.has(id)) setOwnRecordValue(result, id, rMap.get(id))
    } else {
      setOwnRecordValue(clocks, slot, lv)
      if (lMap.has(id)) setOwnRecordValue(result, id, lMap.get(id))
    }
  }
  return { value: result, clocks, remoteWon, discardedLocal }
}

/* ------------------------------------------------------------------ *
 * 本地时钟持久化
 * ------------------------------------------------------------------ */
export function readSlotClocks(storageKey: string): LayoutSlotClocks {
  if (typeof window === 'undefined') return {}
  try {
    const raw = readRaw(storageKey)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return {}
    const out: LayoutSlotClocks = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v)) setOwnRecordValue(out, k, v)
    }
    return out
  } catch {
    return {}
  }
}

// 写布局槽位时钟到 localStorage：写失败时同步降级为本标签页内有效
export function writeSlotClocks(storageKey: string, clocks: LayoutSlotClocks): void {
  if (typeof window === 'undefined') return
  try {
    writeRaw(storageKey, JSON.stringify(clocks))
  } catch {
    // 配额满 / 隐私模式：同步降级为"本标签页内有效"，不影响主流程
  }
}

/* ------------------------------------------------------------------ *
 * 跨标签页传输
 * ------------------------------------------------------------------ */
interface LayoutSyncEnvelope<T> {
  clientId: string
  config: T
  clocks: LayoutSlotClocks
}

export interface LayoutSyncChannel<T> {
  publish(payload: LayoutSyncEnvelope<T>): void
  close(): void
}

/** 生成本标签页的稳定 id（刷新后变化，但足以区分同时打开的两个标签页） */
let CLIENT_ID: string | null = null
/**
 * 取布局同步客户端 id：优先缓存，其次 sessionStorage，取不到生成 tab_ 前缀随机 id 并存 sessionStorage。
 * @returns 客户端 id
 */
export function getLayoutClientId(): string {
  if (CLIENT_ID) return CLIENT_ID
  if (typeof window === 'undefined') return 'ssr'
  try {
    const existing = readSessionRaw('navhub_layout_client_id')
    if (existing) {
      CLIENT_ID = existing
      return existing
    }
  } catch {
    // sessionStorage 不可用时继续走随机 id
  }
  const id = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  CLIENT_ID = id
  try {
    writeSessionRaw('navhub_layout_client_id', id)
  } catch {
    // 忽略
  }
  return id
}

/**
 * 建立跨标签页通道。
 *
 * 优先 BroadcastChannel（同源、毫秒级、不落盘）；
 * 老 Safari 没有它，退回 storage 事件总线：把消息写进一个"总线键"，
 * 其它标签页靠 storage 事件拿到（storage 事件只在**其它**标签页触发，
 * 正好天然过滤掉自己的回声）。
 */
export function createLayoutSyncChannel<T>(
  onRemote: (payload: LayoutSyncEnvelope<T>) => void
): LayoutSyncChannel<T> {
  const clientId = getLayoutClientId()

  if (typeof window === 'undefined') {
    return { publish: () => {}, close: () => {} }
  }

  const busKey = `${LAYOUT_SYNC_CHANNEL}_bus`

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(LAYOUT_SYNC_CHANNEL)
      ch.onmessage = (ev: MessageEvent) => {
        const data = ev.data as LayoutSyncEnvelope<T> | null
        // 忽略自己发出的回声
        if (!data || data.clientId === clientId) return
        onRemote(data)
      }
      return {
        // 广播一条布局同步消息（BroadcastChannel 版）：结构化克隆失败时跳过本次广播
        publish(payload) {
          try {
            ch.postMessage({ ...payload, clientId })
          } catch {
            // 结构化克隆失败（config 里混入了函数等）：跳过本次广播
          }
        },
        // 关闭布局同步通道（BroadcastChannel 版）
        close() {
          try {
            ch.close()
          } catch {
            // 忽略
          }
        },
      }
    } catch {
      // BroadcastChannel 构造失败 -> 落回 storage 事件总线
    }
  }

  // storage 事件回调：只处理同步总线键的事件，忽略自己发出的回声与脏数据
  const handler = (e: StorageEvent) => {
    if (e.key !== busKey || !e.newValue) return
    try {
      const data = JSON.parse(e.newValue) as LayoutSyncEnvelope<T>
      if (!data || data.clientId === clientId) return
      onRemote(data)
    } catch {
      // 总线上的脏数据，忽略
    }
  }
  const offStorageChange = onStorageChange(handler)

  return {
    // 广播一条布局同步消息（storage 事件版）：附加随机 nonce，保证内容相同时事件仍触发
    publish(payload) {
      try {
        // 附加 nonce：即使两次消息内容相同，storage 事件也一定会触发
        writeRaw(
          busKey,
          JSON.stringify({ ...payload, clientId, _n: Math.random().toString(36).slice(2) }),
        )
      } catch {
        // 忽略
      }
    },
    // 关闭布局同步通道（storage 事件版）：注销 storage 监听
    close() {
      offStorageChange()
    },
  }
}

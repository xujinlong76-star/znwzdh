/**
 * 插件批量更新与更新提醒（P2-4 第一步）。
 *
 * 只做第一步：已安装页「全部更新」+ 通知中心提醒。自动更新不要做——
 * 本站是声明式内容包，自动更新的安全含义与浏览器扩展不同，
 * 默认开/关策略待裁决（见汇报），本文件不留任何自动更新开关。
 *
 * 本文件是纯函数，不碰网络、不碰 window、不碰服务端通知：
 * - 批量更新逐个走已有单插件升级链路（installPlugin + 主题/搜索包
 *   运行时重应用），由调用方传入 upgradeOne；
 * - 通知提醒是客户端派生：打开通知中心时按已安装清单现算，
 *   不写服务端通知表、不动未读角标（角标仍只计服务端通知）。
 */
import { comparePluginVersions } from './plugin-manifest'

/** 批量更新 / 提醒只需要这四个字段，调用方传完整条目也行。 */
interface PluginVersionRef {
  slug: string
  name: string
  version: string
  installedVersion: string
}

/**
 * 与已安装页 hasUpdate 同口径：市场版本严格高于已装版本才算可更新。
 * 服务端回滚或预发布版本不会被误标（不用字符串不等判断版本）。
 */
export function hasPluginUpdate(item: {
  version: string | null | undefined
  installedVersion: string | null | undefined
}): boolean {
  return Boolean(
    item.version &&
      item.installedVersion &&
      comparePluginVersions(item.version, item.installedVersion) > 0,
  )
}

/** 从已安装清单里挑出全部可更新项（保持原顺序，即置顶顺序）。 */
export function getUpdatablePlugins<T extends PluginVersionRef>(items: readonly T[]): T[] {
  return items.filter(hasPluginUpdate)
}

export interface PluginUpdateReminder {
  kind: 'plugin-update'
  /** 去已安装页一键更新的入口（通知页「去全部更新」按钮用它）。 */
  link: '/marketplace/installed'
  count: number
  names: string[]
  title: string
  body: string
}

/**
 * 通知中心提醒文案：无可更新项返回 null（调用方不渲染提醒）。
 * 正文最多列 3 个插件名 + 版本，其余只计个数，不把长清单全铺出来。
 */
export function buildPluginUpdateReminder<T extends PluginVersionRef>(
  items: readonly T[],
): PluginUpdateReminder | null {
  const updatable = getUpdatablePlugins(items)
  if (updatable.length === 0) return null
  const shown = updatable.slice(0, 3)
  const detail = shown.map((p) => `「${p.name}」v${p.installedVersion} → v${p.version}`).join('、')
  const rest = updatable.length > shown.length ? `等 ${updatable.length} 个插件` : ''
  return {
    kind: 'plugin-update',
    link: '/marketplace/installed',
    count: updatable.length,
    names: updatable.map((p) => p.name),
    title: `有 ${updatable.length} 个插件可更新`,
    body: rest
      ? `${detail}，${rest}有新版本，去已安装页一键全部更新。`
      : `${detail}有新版本，去已安装页一键全部更新。`,
  }
}

interface BatchUpdateFailure<T> {
  item: T
  error: string
}

export interface BatchUpdateResult<T> {
  succeeded: T[]
  failed: BatchUpdateFailure<T>[]
}

/**
 * 批量更新执行器：逐个顺序走 upgradeOne，单个失败只记入 failed、
 * 绝不掀翻整批（继续更下一个）。
 *
 * 顺序执行是刻意的，不是偷懒：单插件升级链路会重应用主题 token /
 * 重新注册搜索前缀，并行跑会在共享运行时上互相覆盖；顺序跑也让
 * 回执里的成功/失败顺序与页面置顶顺序一致。
 */
export async function runBatchUpdate<T>(
  targets: readonly T[],
  upgradeOne: (item: T) => Promise<void>,
  describeError: (err: unknown) => string = (err) =>
    err instanceof Error ? err.message : String(err),
): Promise<BatchUpdateResult<T>> {
  const succeeded: T[] = []
  const failed: BatchUpdateFailure<T>[] = []
  for (const item of targets) {
    try {
      await upgradeOne(item)
      succeeded.push(item)
    } catch (err) {
      failed.push({ item, error: describeError(err) })
    }
  }
  return { succeeded, failed }
}

interface BatchUpdateReceipt<T> {
  /** 横幅文案：成功数、失败数与失败插件名一次说清（回执）。 */
  message: string
  /** 是否全部成功（调用方据此决定横幅要不要挂「重试」）。 */
  allSucceeded: boolean
  /** 重试只重更这些，不要整批重跑已成功的。 */
  failedItems: T[]
}

/** 批量更新回执：0 个可更新、全部成功、部分失败、全部失败四种说法。 */
export function summarizeBatchUpdate<T extends { name: string }>(
  result: BatchUpdateResult<T>,
): BatchUpdateReceipt<T> {
  const ok = result.succeeded.length
  const bad = result.failed.length
  const failedItems = result.failed.map((f) => f.item)
  if (ok === 0 && bad === 0) {
    return { message: '没有可更新的插件。', allSucceeded: true, failedItems }
  }
  if (bad === 0) {
    return {
      message: `全部更新完成：${ok} 个插件已升至最新版本。`,
      allSucceeded: true,
      failedItems,
    }
  }
  const names = failedItems.map((p) => `「${p.name}」`).join('、')
  if (ok === 0) {
    return {
      message: `全部更新失败：${bad} 个插件都未能升级（${names}），仍停留在旧版本。`,
      allSucceeded: false,
      failedItems,
    }
  }
  return {
    message: `全部更新完成：成功 ${ok} 个，失败 ${bad} 个（${names}），失败的插件仍停留在旧版本。`,
    allSucceeded: false,
    failedItems,
  }
}

/* ==========================================================================
 * 切片1（线128/175）：批量更新写前快照闸 + 整批按快照回滚。
 * 强制语义：写前完整抓到 pre-state 并写入记录，抓不到/写不进 → 一条不写、
 * 如实报错（仿书签 captureImportRollbackSnapshot 半截不冒充）。落盘可分层
 * 降级（localStorage 主存 → 内存），但 persisted 必须如实标注。
 * 只留最近 1 份整批快照（新批量覆盖旧），回滚成功后清除；不跨设备同步。
 * 预设 replace 快照失败是否中止待 William 点选，不在本切片、不预设。
 * ========================================================================== */

export const BATCH_UPDATE_SNAPSHOT_KEY = 'navhub:plugin-batch-update-snapshot'
export const BATCH_UPDATE_SNAPSHOT_STOP_MESSAGE =
  '更新前无法建立回滚快照，已停止批量更新，未改动任何插件'

export interface BatchUpdateSnapshotItem {
  slug: string
  installedVersion: string
  disabled: boolean
  kind: string
}

export interface BatchUpdateSnapshot {
  id: string
  createdAt: number
  items: BatchUpdateSnapshotItem[]
}

/** 最小存储面（localStorage 形状），测试注入假存储、页面传 window.localStorage。 */
export interface BatchUpdateSnapshotStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

interface BatchUpdateSnapshotMemory {
  get: (key: string) => string | undefined
  set: (key: string, value: string) => void
  delete: (key: string) => boolean
}

/** 内存降级层（模块级单例：同会话内可回滚，刷新即失，persisted:false 明示）。 */
const memorySnapshotStore = new Map<string, string>()

/**
 * 抓整批更新前快照（纯函数）：任一项缺 slug/installedVersion、或空批
 * 返回 null——调用方据此拦住批量更新，而不是拿半截快照冒充已保护。
 * targets 已带所需字段，零额外请求。
 */
export function captureBatchUpdateSnapshot(
  targets: readonly {
    slug?: string | null
    installedVersion?: string | null
    disabled?: boolean | null
    kind?: string | null
  }[],
  now: number = Date.now(),
): BatchUpdateSnapshot | null {
  if (!Array.isArray(targets) || targets.length === 0) return null
  const items: BatchUpdateSnapshotItem[] = []
  for (const t of targets) {
    if (!t || !t.slug || !t.installedVersion) return null
    items.push({
      slug: t.slug,
      installedVersion: t.installedVersion,
      disabled: Boolean(t.disabled),
      kind: typeof t.kind === 'string' ? t.kind : '',
    })
  }
  return { id: `batch-${now}-${items.length}`, createdAt: now, items }
}

/**
 * 落盘快照：storage（localStorage）主存成功 persisted:true；主存抛错/缺失
 * 降级内存 persisted:false；快照为空或两层都写不进 ok:false（闸据此停批）。
 */
export function persistBatchUpdateSnapshot(
  snapshot: BatchUpdateSnapshot | null,
  storage: BatchUpdateSnapshotStorage | null,
  memory: BatchUpdateSnapshotMemory = memorySnapshotStore,
): { ok: boolean; persisted: boolean } {
  if (!snapshot) return { ok: false, persisted: false }
  const raw = JSON.stringify(snapshot)
  if (storage) {
    try {
      storage.setItem(BATCH_UPDATE_SNAPSHOT_KEY, raw)
      return { ok: true, persisted: true }
    } catch {
      // 主存写不进（配额满/隐私模式）：降级内存，如实 persisted:false
    }
  }
  try {
    memory.set(BATCH_UPDATE_SNAPSHOT_KEY, raw)
    return { ok: true, persisted: false }
  } catch {
    return { ok: false, persisted: false }
  }
}

function parseBatchUpdateSnapshot(raw: string | null | undefined): BatchUpdateSnapshot | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as BatchUpdateSnapshot
    if (!parsed || !Array.isArray(parsed.items) || parsed.items.length === 0) return null
    if (parsed.items.some((i) => !i?.slug || !i?.installedVersion)) return null
    return parsed
  } catch {
    return null
  }
}

/** 读最近一份整批快照：主存优先、内存兜底；形状不对按无快照处理。 */
export function loadBatchUpdateSnapshot(
  storage: BatchUpdateSnapshotStorage | null,
  memory: BatchUpdateSnapshotMemory = memorySnapshotStore,
): BatchUpdateSnapshot | null {
  if (storage) {
    try {
      const fromStorage = parseBatchUpdateSnapshot(storage.getItem(BATCH_UPDATE_SNAPSHOT_KEY))
      if (fromStorage) return fromStorage
    } catch {
      // 主存读不出：落内存层
    }
  }
  try {
    return parseBatchUpdateSnapshot(memory.get(BATCH_UPDATE_SNAPSHOT_KEY))
  } catch {
    return null
  }
}

/** 回滚成功后清除快照（两层都清，单层抛错不否定清除意图）。 */
export function clearBatchUpdateSnapshot(
  storage: BatchUpdateSnapshotStorage | null,
  memory: BatchUpdateSnapshotMemory = memorySnapshotStore,
): void {
  try {
    storage?.removeItem(BATCH_UPDATE_SNAPSHOT_KEY)
  } catch {
    // 忽略：内存层照样清
  }
  try {
    memory.delete(BATCH_UPDATE_SNAPSHOT_KEY)
  } catch {
    // 忽略
  }
}

export type GuardedBatchUpdateResult<T> =
  | { ok: false; message: string }
  | {
      ok: true
      result: BatchUpdateResult<T>
      snapshot: BatchUpdateSnapshot
      persisted: boolean
    }

/**
 * 带快照闸的批量更新入口（页面只许走这里，不许直调 runBatchUpdate 绕闸）：
 * 先抓快照并落盘，任一步失败 upgradeOne 零调用、回停止文案。
 * preserveExistingSnapshot（失败重试）：已有整批原快照时不覆盖它——重试
 * 只含失败项，若覆盖则整批回滚会丢已升项的原版本；无原快照才落重试批。
 */
export async function runGuardedBatchUpdate<
  T extends { slug: string; installedVersion: string; disabled?: boolean; kind?: string },
>(
  targets: readonly T[],
  upgradeOne: (item: T) => Promise<void>,
  opts: {
    storage: BatchUpdateSnapshotStorage | null
    memory?: BatchUpdateSnapshotMemory
    preserveExistingSnapshot?: boolean
    describeError?: (err: unknown) => string
  },
): Promise<GuardedBatchUpdateResult<T>> {
  const captured = captureBatchUpdateSnapshot(targets)
  if (!captured) return { ok: false, message: BATCH_UPDATE_SNAPSHOT_STOP_MESSAGE }
  const existing = opts.preserveExistingSnapshot
    ? loadBatchUpdateSnapshot(opts.storage, opts.memory)
    : null
  let snapshot = captured
  let persisted = false
  if (existing) {
    snapshot = existing
    // 如实标注原快照落在哪层：主存读得到才算 persisted
    try {
      persisted = Boolean(
        opts.storage && parseBatchUpdateSnapshot(opts.storage.getItem(BATCH_UPDATE_SNAPSHOT_KEY)),
      )
    } catch {
      persisted = false
    }
  } else {
    const saved = persistBatchUpdateSnapshot(captured, opts.storage, opts.memory)
    if (!saved.ok) return { ok: false, message: BATCH_UPDATE_SNAPSHOT_STOP_MESSAGE }
    persisted = saved.persisted
  }
  const result = await runBatchUpdate(targets, upgradeOne, opts.describeError)
  return { ok: true, result, snapshot, persisted }
}

/**
 * 回滚计划（纯函数）：只回当前版本严格高于快照版的项——未升/失败项
 * 当前版等于快照版天然跳过（rollback API 目标版须低于已装版同口径）。
 */
export function planBatchRollback(
  snapshot: BatchUpdateSnapshot,
  current: readonly { slug: string; version: string | null | undefined }[],
): BatchUpdateSnapshotItem[] {
  const bySlug = new Map(current.map((c) => [c.slug, c.version]))
  return snapshot.items.filter((item) => {
    const version = bySlug.get(item.slug)
    return Boolean(version && comparePluginVersions(version, item.installedVersion) > 0)
  })
}

/** 整批回滚执行器：顺序逐个、单项失败只记入 failed 不掀翻整批（同更新口径）。 */
export async function runBatchRollback(
  plan: readonly BatchUpdateSnapshotItem[],
  rollbackOne: (item: BatchUpdateSnapshotItem) => Promise<void>,
  describeError: (err: unknown) => string = (err) =>
    err instanceof Error ? err.message : String(err),
): Promise<BatchUpdateResult<BatchUpdateSnapshotItem>> {
  return runBatchUpdate(plan, rollbackOne, describeError)
}

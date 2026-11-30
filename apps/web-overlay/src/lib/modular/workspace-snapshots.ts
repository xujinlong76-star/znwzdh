/**
 * 模块化工作台命名快照（WorkspaceSnapshot），家居 DIY 快照的姊妹实现。
 *
 * 撤销栈（Ctrl+Z）是「操作历史」，一步步回退、刷新即失；快照是「命名版本」：
 * 手动保存 + 安装/恢复前自动备份 + 一键恢复，单独存一份，不进撤销栈。
 *
 * 存储分层裁决（报告 §6.3 为准）：
 * - 快照只存 localStorage，单键存列表，不为快照建 IndexedDB 库、
 *   不存服务端；E2EE 只覆盖收藏/金库，工作台布局不同步。
 * - 定量依据（实现线实测，2026-11-30）：真实内置模板拼成的工作台
 *   JSON 仅 2,613 字节；最坏合成（5 看板 × 24 模块、长 config）
 *   47,086 字节，20 份约 0.90 MB，远低于 localStorage 5 MB 上限，
 *   故 `MAX_COUNT` 与 DIY 对齐取 20，不降到 10；另加单份 512 KB
 *   字节守卫（约最坏实测的 11 倍），超限的保存返回 null、调用方如实提示。
 *
 * 恢复语义：恢复前先把当前 state 自动存为「恢复前自动备份」快照，
 * 再把快照 state 写进 `STORAGE_KEY` 并派发 `navhub_workbench_updated`
 * （画布 hook 的外部写入监听会重读并刷新）。恢复本身走调用方注入的
 * 提交路径（`WorkspaceWorkbenchIO.applyState`）：hook 侧接线（B/C 线）
 * 应让它走 replace 模式压历史的提交路径（照 `importLayoutJson` 的做法），
 * 恢复后 Ctrl+Z 才能撤回；`browserWorkspaceWorkbenchIO` 的直接写路径
 * 只保证画布刷新，不进撤销栈，见其注释。
 *
 * 写盘失败一律返回 null/false、调用方如实提示，不抛错到 UI、不静默丢数据。
 */
import { STORAGE_KEY } from './layout-storage'
import type { WorkspaceState } from './use-modular-layout'

export const WORKSPACE_SNAPSHOTS_KEY = 'navhub_modular_workspace_snapshots_v1'
export const WORKSPACE_SNAPSHOT_MAX_COUNT = 20
/**
 * 单份快照字节守卫：实测真实工作台 2,613 B、最坏合成 47,086 B，
 * 512 KB 约为最坏实测的 11 倍；超过它极可能是脏数据或失控膨胀，
 * 拒绝保存比写满 localStorage 配额、连累其它键更安全。
 */
export const WORKSPACE_SNAPSHOT_MAX_BYTES = 512 * 1024
/** 安装前自动备份的名称前缀：以它识别自动备份，与手动版本分开记账 */
export const WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_PREFIX = '安装前自动备份'
/** 恢复前自动备份的名称前缀：同上 */
export const WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_PREFIX = '恢复前自动备份'
/** 安装前自动备份只保留最新这么多份；手动版本永远不因此被删 */
export const WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_KEEP = 2
/** 恢复前自动备份只保留最新这么多份；与安装前自动备份分开记账 */
export const WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_KEEP = 2
/**
 * B 线：时光机锁定上限——最多同时锁定 5 条。被锁定的快照永不被
 * FIFO（MAX_COUNT 截断）与自动备份 keep-2 记账挤掉；锁状态随快照
 * 记录存（`pinned` 字段），解锁后恢复正常淘汰。
 */
export const WORKSPACE_SNAPSHOT_MAX_PINNED = 5

export type WorkspaceSnapshotSource = 'manual' | 'install-auto' | 'restore-auto'

export interface WorkspaceSnapshot {
  id: string
  name: string
  createdAt: number
  state: WorkspaceState
  source: WorkspaceSnapshotSource
  /** install-auto 来源才带：装了哪个插件前备的份 */
  pluginSlug?: string
  /**
   * B 线：时光机锁定。被锁定的永不被 FIFO / keep-2 记账挤掉；
   * 未锁定（undefined/false）时正常淘汰。旧记录无此字段，读作未锁定。
   */
  pinned?: boolean
}

/** 测试可注入的最小存储面：localStorage 的子集 + 键枚举（同 diy-snapshots） */
export interface WorkspaceSnapshotStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  keys(): string[]
}

export function browserWorkspaceSnapshotStorage(): WorkspaceSnapshotStorage | null {
  if (typeof window === 'undefined') return null
  try {
    const ls = window.localStorage
    return {
      getItem: (k) => ls.getItem(k),
      setItem: (k, v) => ls.setItem(k, v),
      removeItem: (k) => ls.removeItem(k),
      keys: () => {
        const out: string[] = []
        for (let i = 0; i < ls.length; i++) {
          const k = ls.key(i)
          if (k) out.push(k)
        }
        return out
      },
    }
  } catch {
    return null
  }
}

/** 形状校验：version/activeBoardId/boards 齐全，看板与模块实例结构完整 */
export function isWorkspaceState(value: unknown): value is WorkspaceState {
  if (!value || typeof value !== 'object') return false
  const s = value as { version?: unknown; activeBoardId?: unknown; boards?: unknown }
  if (typeof s.version !== 'number' || typeof s.activeBoardId !== 'string') return false
  if (!Array.isArray(s.boards)) return false
  return s.boards.every((b) => {
    if (!b || typeof b !== 'object') return false
    const board = b as { id?: unknown; name?: unknown; widgets?: unknown }
    if (typeof board.id !== 'string' || typeof board.name !== 'string') return false
    if (!Array.isArray(board.widgets)) return false
    return board.widgets.every(
      (w) =>
        !!w &&
        typeof w === 'object' &&
        typeof (w as { id?: unknown }).id === 'string' &&
        typeof (w as { type?: unknown }).type === 'string',
    )
  })
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length
}

function parseSnapshotList(raw: string | null): WorkspaceSnapshot[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (e): e is WorkspaceSnapshot =>
        !!e &&
        typeof e === 'object' &&
        typeof e.id === 'string' &&
        typeof e.name === 'string' &&
        typeof e.createdAt === 'number' &&
        isWorkspaceState(e.state) &&
        (e.source === 'manual' || e.source === 'install-auto' || e.source === 'restore-auto') &&
        (e.pinned === undefined || typeof e.pinned === 'boolean'),
    )
  } catch {
    return []
  }
}

function readSnapshotList(storage: WorkspaceSnapshotStorage): WorkspaceSnapshot[] {
  let raw: string | null = null
  try {
    raw = storage.getItem(WORKSPACE_SNAPSHOTS_KEY)
  } catch {
    return []
  }
  return parseSnapshotList(raw)
}

function writeSnapshotList(storage: WorkspaceSnapshotStorage, list: WorkspaceSnapshot[]): boolean {
  try {
    storage.setItem(WORKSPACE_SNAPSHOTS_KEY, JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

/** 全部快照（按时间倒序）；损坏的条目直接跳过，不阻断列表 */
export function listWorkspaceSnapshots(storage: WorkspaceSnapshotStorage): WorkspaceSnapshot[] {
  return [...readSnapshotList(storage)].sort((a, b) => b.createdAt - a.createdAt)
}

export function getWorkspaceSnapshot(storage: WorkspaceSnapshotStorage, id: string): WorkspaceSnapshot | null {
  return listWorkspaceSnapshots(storage).find((s) => s.id === id) ?? null
}

export interface SaveWorkspaceSnapshotOptions {
  source?: WorkspaceSnapshotSource
  pluginSlug?: string
}

/**
 * 保存当前工作台为一个版本；写不进去（配额满/隐私模式/超单份字节守卫）
 * 返回 null，调用方须如实提示。自动备份（install-auto / restore-auto）
 * 按名前缀单独记账：各只保留最新 2 份，手动版本永远不因此被挤掉；
 * 手动保存不触发自动备份清理（同 diy-snapshots）。
 */
export function saveWorkspaceSnapshot(
  storage: WorkspaceSnapshotStorage,
  state: WorkspaceState,
  name?: string,
  options: SaveWorkspaceSnapshotOptions = {},
): WorkspaceSnapshot | null {
  if (!isWorkspaceState(state)) return null
  let cloned: WorkspaceState
  try {
    cloned = JSON.parse(JSON.stringify(state)) as WorkspaceState
  } catch {
    return null
  }
  const source = options.source ?? 'manual'
  const entry: WorkspaceSnapshot = {
    id: `wsnap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    name: name?.trim() || `工作台版本 ${new Date().toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })}`,
    createdAt: Date.now(),
    state: cloned,
    source,
    ...(options.pluginSlug ? { pluginSlug: options.pluginSlug } : {}),
  }
  if (byteLength(JSON.stringify(entry)) > WORKSPACE_SNAPSHOT_MAX_BYTES) return null
  let list = [entry, ...readSnapshotList(storage)]
  // 自动备份单独记账：放任不管约 20 次安装/恢复就会挤掉全部手动版本；
  // 只保留最新 2 份同类自动备份，非自动备份一个不动。
  const autoRules: Array<{ prefix: string; keep: number }> = [
    { prefix: WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_PREFIX, keep: WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_KEEP },
    { prefix: WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_PREFIX, keep: WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_KEEP },
  ]
  for (const rule of autoRules) {
    if (!entry.name.startsWith(rule.prefix)) continue
    let keptAuto = 0
    list = list.filter((e) => {
      // B 线：被锁定的自动备份不计入 keep-2、也不被挤掉
      if (e.pinned) return true
      if (!e.name.startsWith(rule.prefix)) return true
      keptAuto += 1
      return keptAuto <= rule.keep
    })
  }
  // B 线：MAX_COUNT 截断同样放过被锁定的——按原时间倒序过滤：
  // 锁定项全留，未锁定项只留最新的 (MAX_COUNT - 锁定数) 份。
  // 注意不能先把锁定项排到前面再按 createdAt 重排：同毫秒创建的
  // 快照 createdAt 相同，重排会打乱时间序，导致 keep-2 计数时把
  // 最旧的未锁定项算成「最新」而误删新项（实测翻车）。
  const pinnedCount = list.filter((e) => e.pinned).length
  const keepUnpinned = Math.max(0, WORKSPACE_SNAPSHOT_MAX_COUNT - pinnedCount)
  let keptUnpinned = 0
  list = list.filter((e) => {
    if (e.pinned) return true
    keptUnpinned += 1
    return keptUnpinned <= keepUnpinned
  })
  return writeSnapshotList(storage, list) ? entry : null
}

/** 安装前自动备份：供安装路径在写盘前调用，名前缀「安装前自动备份」 */
export function saveInstallAutoBackup(
  storage: WorkspaceSnapshotStorage,
  state: WorkspaceState,
  pluginSlug?: string,
): WorkspaceSnapshot | null {
  return saveWorkspaceSnapshot(storage, state, WORKSPACE_SNAPSHOT_INSTALL_AUTO_BACKUP_PREFIX, {
    source: 'install-auto',
    pluginSlug,
  })
}

/** 恢复前自动备份：供恢复路径在覆盖前调用，名前缀「恢复前自动备份」 */
export function saveRestoreAutoBackup(
  storage: WorkspaceSnapshotStorage,
  state: WorkspaceState,
): WorkspaceSnapshot | null {
  return saveWorkspaceSnapshot(storage, state, WORKSPACE_SNAPSHOT_RESTORE_AUTO_BACKUP_PREFIX, {
    source: 'restore-auto',
  })
}

/** B 线：当前已锁定的条数（纯列表口径，UI 与存储共用同一上限判定） */
export function countPinnedSnapshots(list: WorkspaceSnapshot[]): number {
  return list.filter((s) => s.pinned).length
}

/**
 * B 线：锁定 / 解锁一条快照。锁状态随记录持久化。
 * 锁定第 6 条时返回 false（不改写），调用方须如实提示「最多锁定 5 条」；
 * 解锁与锁定不存在的 id（后者）同样返回 false。
 */
export function setWorkspaceSnapshotPinned(
  storage: WorkspaceSnapshotStorage,
  id: string,
  pinned: boolean,
): boolean {
  const list = readSnapshotList(storage)
  const target = list.find((s) => s.id === id)
  if (!target) return false
  if (pinned && !target.pinned && countPinnedSnapshots(list) >= WORKSPACE_SNAPSHOT_MAX_PINNED) {
    return false
  }
  const next = list.map((s) => {
    if (s.id !== id) return s
    if (pinned) return { ...s, pinned: true }
    const { pinned: _dropped, ...rest } = s
    return rest
  })
  return writeSnapshotList(storage, next)
}

/** 删除一个版本；不存在或写不进去返回 false */
export function deleteWorkspaceSnapshot(storage: WorkspaceSnapshotStorage, id: string): boolean {
  if (!getWorkspaceSnapshot(storage, id)) return false
  try {
    return writeSnapshotList(
      storage,
      readSnapshotList(storage).filter((s) => s.id !== id),
    )
  } catch {
    return false
  }
}

/** 取出某版本的工作台状态（已校验形状）：不存在或损坏返回 { ok: false, reason } */
export function readWorkspaceSnapshotState(
  storage: WorkspaceSnapshotStorage,
  id: string,
): { ok: true; snapshot: WorkspaceSnapshot; state: WorkspaceState } | { ok: false; reason: string } {
  const snapshot = getWorkspaceSnapshot(storage, id)
  if (!snapshot) return { ok: false, reason: '找不到这个版本，可能已被删除' }
  if (!isWorkspaceState(snapshot.state)) {
    return { ok: false, reason: '这个版本的数据已损坏，无法恢复' }
  }
  return { ok: true, snapshot, state: cloneState(snapshot.state) }
}

function cloneState(state: WorkspaceState): WorkspaceState {
  return JSON.parse(JSON.stringify(state)) as WorkspaceState
}

/* ------------------------------------------------------------------ *
 * 恢复：快照 state → 工作台提交路径（提交路径由调用方注入）
 * ------------------------------------------------------------------ */

/**
 * 工作台的读写接缝：恢复函数只通过它读写 live state，
 * 因此同一份恢复逻辑既能在 node 单测里跑，也能在浏览器里跑。
 *
 * - `readCurrentState`：读当前 live state；读不到（无存量/损坏）返回 null，
 *   恢复时跳过自动备份。
 * - `applyState`：提交路径——把快照 state 写成当前工作台并通知各方。
 *   返回 false 表示写盘失败，恢复函数据此不动 state、不谎报成功。
 *   hook 侧接线（B/C 线）应让它走 replace 模式压历史的提交路径
 *   （照 `importLayoutJson` 的做法），恢复后 Ctrl+Z 才能撤回。
 */
export interface WorkspaceWorkbenchIO {
  readCurrentState(): WorkspaceState | null
  applyState(state: WorkspaceState): boolean
}

/**
 * 浏览器默认接缝：直读直写 `STORAGE_KEY` + 派发 `navhub_workbench_updated`
 * （画布 hook 的外部写入监听会重读并刷新）。注意：这条直接写路径
 * **不进撤销栈**——恢复后 Ctrl+Z 撤不回；需要进栈的调用方
 * （如 /custom 内恢复按钮）应注入走 hook 提交路径的 IO，不要用本函数。
 */
export function browserWorkspaceWorkbenchIO(storage: WorkspaceSnapshotStorage): WorkspaceWorkbenchIO {
  return {
    readCurrentState(): WorkspaceState | null {
      let raw: string | null = null
      try {
        raw = storage.getItem(STORAGE_KEY)
      } catch {
        return null
      }
      if (!raw) return null
      try {
        const parsed: unknown = JSON.parse(raw)
        return isWorkspaceState(parsed) ? cloneState(parsed) : null
      } catch {
        return null
      }
    },
    applyState(state: WorkspaceState): boolean {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(state))
      } catch {
        return false
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('navhub_workbench_updated'))
      }
      return true
    },
  }
}

export type RestoreWorkspaceSnapshotResult =
  | { ok: true; snapshot: WorkspaceSnapshot; backup: WorkspaceSnapshot | null }
  | { ok: false; reason: string }

/**
 * 一键恢复：先把当前 state 自动存为「恢复前自动备份」，再经提交路径
 * 写进快照 state。自动备份写失败（配额满）不阻断恢复，但 `backup`
 * 为 null、调用方须如实提示；提交路径返回 false 时恢复失败，
 * live state 未改动，且刚写的恢复前自动备份一并清理——它备的是
 * 一次没发生的恢复，留着是无效残留（列表里会多一条指着失败恢复的备份）。
 * 恢复本身不删除快照，可反复恢复。
 */
export function restoreWorkspaceSnapshot(
  storage: WorkspaceSnapshotStorage,
  workbench: WorkspaceWorkbenchIO,
  id: string,
): RestoreWorkspaceSnapshotResult {
  const read = readWorkspaceSnapshotState(storage, id)
  if (!read.ok) return { ok: false, reason: read.reason }
  const current = workbench.readCurrentState()
  const backup = current ? saveRestoreAutoBackup(storage, current) : null
  if (!workbench.applyState(read.state)) {
    // 恢复失败：删掉刚写的那份恢复前自动备份，不留无效残留
    if (backup) deleteWorkspaceSnapshot(storage, backup.id)
    return { ok: false, reason: '恢复写入失败，当前工作台未改动' }
  }
  return { ok: true, snapshot: read.snapshot, backup }
}

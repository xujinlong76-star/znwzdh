/**
 * 工作区选中态与默认领域视角记忆（纯浏览器存储 + 自定义同步事件，零重型依赖）。
 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export const ACTIVE_WORKSPACE_STORAGE_KEY = 'navhub_active_ws'
export const WORKSPACE_VIEW_PREFS_KEY = 'navhub_ws_view_prefs_v1'
export const ACTIVE_WORKSPACE_CHANGED_EVENT = 'navhub:active-workspace-changed'

export type WorkspaceViewFilter = 'all' | 'dev' | 'design' | 'ai' | 'efficiency'

export const WORKSPACE_VIEW_FILTER_OPTIONS: ReadonlyArray<{
  value: WorkspaceViewFilter
  label: string
}> = [
  { value: 'all', label: '全部探索' },
  { value: 'dev', label: '研发全栈' },
  { value: 'design', label: '设计创意' },
  { value: 'ai', label: 'AI 探索' },
  { value: 'efficiency', label: '效率办公' },
]

// 类型守卫：未知值是否为合法的工作区视图筛选值
function isValidViewFilter(value: unknown): value is WorkspaceViewFilter {
  return value === 'all' || value === 'dev' || value === 'design' || value === 'ai' || value === 'efficiency'
}

/**
 * 取工作区视图筛选的中文 label。
 * @param filter 视图筛选值；为空返回 null
 * @returns 中文 label；找不到返回 null
 */
export function labelForWorkspaceViewFilter(filter: WorkspaceViewFilter | null): string | null {
  if (!filter) return null
  return WORKSPACE_VIEW_FILTER_OPTIONS.find((item) => item.value === filter)?.label ?? null
}

/**
 * 读当前激活的工作区 id（localStorage）。
 * @returns 工作区 id；服务端渲染、空值或读取失败返回 null
 */
export function readActiveWorkspaceId(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(ACTIVE_WORKSPACE_STORAGE_KEY)
    return raw && raw.trim() ? raw.trim() : null
  } catch {
    return null
  }
}

/**
 * 写当前激活的工作区 id，并广播工作区变更事件。
 * @param wsId 工作区 id
 * @returns 无返回值；存储或事件异常时静默跳过
 */
export function writeActiveWorkspaceId(wsId: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(ACTIVE_WORKSPACE_STORAGE_KEY, wsId)
  } catch {
    // 忽略存储受限异常
  }
  try {
    window.dispatchEvent(
      new CustomEvent<{ workspaceId: string }>(ACTIVE_WORKSPACE_CHANGED_EVENT, {
        detail: { workspaceId: wsId },
      }),
    )
  } catch {
    // 忽略事件派发异常
  }
}

// 读各工作区的视图筛选映射：只保留合法筛选值，解析失败返回空对象
function readPrefsMap(): Record<string, WorkspaceViewFilter> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(WORKSPACE_VIEW_PREFS_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, WorkspaceViewFilter> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (isValidViewFilter(v)) setOwnRecordValue(result, k, v)
    }
    return result
  } catch {
    return {}
  }
}

// 写各工作区的视图筛选映射到 localStorage
function writePrefsMap(next: Record<string, WorkspaceViewFilter>): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(WORKSPACE_VIEW_PREFS_KEY, JSON.stringify(next))
  } catch {
    // 忽略存储受限异常
  }
}

/**
 * 读某工作区的视图筛选。
 * @param wsId 工作区 id；为空返回 null
 * @returns 视图筛选值；未设置返回 null
 */
export function readWorkspaceViewFilter(wsId: string): WorkspaceViewFilter | null {
  if (!wsId) return null
  return readPrefsMap()[wsId] ?? null
}

/**
 * 写某工作区的视图筛选：传 null 表示删除该工作区的筛选。
 * @param wsId 工作区 id；为空直接返回
 * @param filter 视图筛选值或 null
 * @returns 无返回值
 */
export function writeWorkspaceViewFilter(wsId: string, filter: WorkspaceViewFilter | null): void {
  if (!wsId) return
  const map = readPrefsMap()
  if (filter === null) {
    if (!Object.hasOwn(map, wsId)) return
    delete map[wsId]
  } else {
    setOwnRecordValue(map, wsId, filter)
  }
  writePrefsMap(map)
}

/**
 * 删除某工作区的视图筛选。
 * @param wsId 工作区 id
 * @returns 无返回值
 */
export function removeWorkspaceViewFilter(wsId: string): void {
  writeWorkspaceViewFilter(wsId, null)
}

/**
 * 判断是否为内置预设工作区 id（仅个人空间；团队空间为真实共享的自建空间）。
 * @param wsId 工作区 id
 * @returns 是预设工作区返回 true，否则返回 false
 */
export function isPresetWorkspaceId(wsId: string): boolean {
  return wsId === 'ws-personal'
}

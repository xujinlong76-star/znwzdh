/**
 * 工作区选中态与默认领域视角记忆（纯浏览器存储 + 自定义同步事件，零重型依赖）。
 */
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

function isValidViewFilter(value: unknown): value is WorkspaceViewFilter {
  return value === 'all' || value === 'dev' || value === 'design' || value === 'ai' || value === 'efficiency'
}

export function labelForWorkspaceViewFilter(filter: WorkspaceViewFilter | null): string | null {
  if (!filter) return null
  return WORKSPACE_VIEW_FILTER_OPTIONS.find((item) => item.value === filter)?.label ?? null
}

export function readActiveWorkspaceId(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(ACTIVE_WORKSPACE_STORAGE_KEY)
    return raw && raw.trim() ? raw.trim() : null
  } catch {
    return null
  }
}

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

function readPrefsMap(): Record<string, WorkspaceViewFilter> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(WORKSPACE_VIEW_PREFS_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: Record<string, WorkspaceViewFilter> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (isValidViewFilter(v)) result[k] = v
    }
    return result
  } catch {
    return {}
  }
}

function writePrefsMap(next: Record<string, WorkspaceViewFilter>): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(WORKSPACE_VIEW_PREFS_KEY, JSON.stringify(next))
  } catch {
    // 忽略存储受限异常
  }
}

export function readWorkspaceViewFilter(wsId: string): WorkspaceViewFilter | null {
  if (!wsId) return null
  return readPrefsMap()[wsId] ?? null
}

export function writeWorkspaceViewFilter(wsId: string, filter: WorkspaceViewFilter | null): void {
  if (!wsId) return
  const map = readPrefsMap()
  if (filter === null) {
    if (!(wsId in map)) return
    delete map[wsId]
  } else {
    map[wsId] = filter
  }
  writePrefsMap(map)
}

export function removeWorkspaceViewFilter(wsId: string): void {
  writeWorkspaceViewFilter(wsId, null)
}

export function isPresetWorkspaceId(wsId: string): boolean {
  return wsId === 'ws-personal' || wsId === 'ws-team-shared'
}

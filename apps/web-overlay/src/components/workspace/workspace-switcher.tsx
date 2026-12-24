'use client'

/**
 * 侧边栏空间切换器轻量外壳：首屏只渲染短名称触发器，交互下拉菜单与弹窗均按需异步加载。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Building2, ChevronDown, User } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { fetchWorkspaces, type HubWorkspace } from '@/lib/navhub-api/workspaces'
import {
  ACTIVE_WORKSPACE_CHANGED_EVENT,
  ACTIVE_WORKSPACE_STORAGE_KEY,
  readActiveWorkspaceId,
} from '@/lib/workspace-prefs'
import { onStorageChange } from '@/lib/browser-storage'

type MenuComponent = typeof import('./workspace-switcher-menu').WorkspaceSwitcherMenu

/**
 * 工作空间切换器：侧边栏轻量触发器，按需加载交互菜单。
 * @returns 工作空间切换器
 */
export function WorkspaceSwitcher() {
  const [workspaces, setWorkspaces] = useState<HubWorkspace[]>([])
  const [activeWs, setActiveWs] = useState<HubWorkspace | null>(null)
  const [loading, setLoading] = useState(true)
  const [menuOpen, setMenuOpen] = useState(false)
  const [MenuComp, setMenuComp] = useState<MenuComponent | null>(null)
  const menuLoadingRef = useRef(false)

  const syncFromStorage = useCallback((list: HubWorkspace[]) => {
    const savedId = readActiveWorkspaceId()
    const matched = list.find((w) => w.id === savedId) ?? list[0] ?? null
    setActiveWs(matched)
  }, [])

  const loadWorkspaces = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetchWorkspaces()
      if (res.ok && res.items.length > 0) {
        setWorkspaces(res.items)
        syncFromStorage(res.items)
      }
    } catch {
      // 容错降级
    } finally {
      setLoading(false)
    }
  }, [syncFromStorage])

  useEffect(() => {
    void loadWorkspaces()
  }, [loadWorkspaces])

  useEffect(() => {
    // 激活空间变化：用本地存储同步空间列表
    const onActiveChange = () => {
      setWorkspaces((current) => {
        if (current.length > 0) syncFromStorage(current)
        return current
      })
    }
    // 跨标签页存储变化：激活空间变了就同步列表
    const onStorage = (e: StorageEvent) => {
      if (e.key === ACTIVE_WORKSPACE_STORAGE_KEY) onActiveChange()
    }
    window.addEventListener(ACTIVE_WORKSPACE_CHANGED_EVENT, onActiveChange)
    const offStorageChange = onStorageChange(onStorage)
    return () => {
      window.removeEventListener(ACTIVE_WORKSPACE_CHANGED_EVENT, onActiveChange)
      offStorageChange()
    }
  }, [syncFromStorage])

  const ensureMenu = useCallback(() => {
    if (MenuComp || menuLoadingRef.current) return
    menuLoadingRef.current = true
    void import('./workspace-switcher-menu')
      .then((m) => setMenuComp(() => m.WorkspaceSwitcherMenu))
      .catch(() => {
        menuLoadingRef.current = false
      })
  }, [MenuComp])

  if (loading || !activeWs) {
    return (
      <div className="w-full h-8 flex items-center justify-between gap-1.5 px-2 text-xs text-muted-foreground font-medium">
        <div className="flex items-center gap-1.5 min-w-0">
          <User className="h-3.5 w-3.5 text-primary shrink-0" />
          <span className="truncate">个人空间</span>
        </div>
        <ChevronDown className="h-3 w-3 opacity-40 shrink-0" />
      </div>
    )
  }

  const triggerButton = (
    <Button
      variant="ghost"
      size="sm"
      title={activeWs.description ? `${activeWs.name}：${activeWs.description}` : activeWs.name}
      aria-label={`${activeWs.name} - 切换空间`}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      onMouseEnter={ensureMenu}
      onFocus={ensureMenu}
      onClick={!MenuComp ? () => { setMenuOpen(true); ensureMenu() } : undefined}
      className="w-full h-8 flex items-center justify-between gap-1.5 px-2 text-xs text-foreground hover:bg-accent/60 transition-colors border border-transparent hover:border-border/60 min-w-0"
    >
      <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
        {activeWs.type === 'personal' ? (
          <User className="h-3.5 w-3.5 text-primary shrink-0" />
        ) : (
          <Building2 className="h-3.5 w-3.5 text-category shrink-0" />
        )}
        <span className="truncate font-medium text-xs">
          {activeWs.name}
        </span>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {activeWs.type === 'team' && (
          <span className="text-[10px] text-muted-foreground tabular-nums shrink-0 whitespace-nowrap">
            {activeWs.memberCount}人
          </span>
        )}
        <ChevronDown className="h-3 w-3 text-muted-foreground opacity-60 shrink-0" />
      </div>
    </Button>
  )

  if (!MenuComp) return triggerButton

  return (
    <MenuComp
      open={menuOpen}
      onOpenChange={setMenuOpen}
      workspaces={workspaces}
      activeWs={activeWs}
      onWorkspacesChange={setWorkspaces}
      onActiveChange={setActiveWs}
      onReload={loadWorkspaces}
      trigger={triggerButton}
    />
  )
}

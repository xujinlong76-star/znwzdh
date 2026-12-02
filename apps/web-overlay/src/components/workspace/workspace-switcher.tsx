'use client'

/**
 * 侧边栏空间切换器轻量外壳：触发器常驻 Radix 菜单壳内，交互下拉内容与弹窗按需异步加载。
 *
 * 焦点稳定（2026-12-03 06:22 轮，P1-1）：触发器按钮从首屏起就包在静态的
 * DropdownMenuTrigger asChild 里；MenuComp 到达只挂载菜单内容（Portal），
 * 不再替换触发器节点——onFocus 预取 chunk 时焦点不再掉到 document.body。
 * chunk 未到就点触发器时先记 pendingOpen，到达后再开菜单，不静默吞点击。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Building2, ChevronDown, Loader2, User } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { fetchWorkspaces, type HubWorkspace } from '@/lib/navhub-api'
import {
  ACTIVE_WORKSPACE_CHANGED_EVENT,
  ACTIVE_WORKSPACE_STORAGE_KEY,
  readActiveWorkspaceId,
} from '@/lib/workspace-prefs'

type MenuComponent = typeof import('./workspace-switcher-menu').WorkspaceSwitcherMenu

export function WorkspaceSwitcher() {
  const [workspaces, setWorkspaces] = useState<HubWorkspace[]>([])
  const [activeWs, setActiveWs] = useState<HubWorkspace | null>(null)
  const [loading, setLoading] = useState(true)
  const [menuOpen, setMenuOpen] = useState(false)
  const [MenuComp, setMenuComp] = useState<MenuComponent | null>(null)
  const [menuLoading, setMenuLoading] = useState(false)
  const menuLoadingRef = useRef(false)
  const pendingOpenRef = useRef(false)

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
    const onActiveChange = () => {
      setWorkspaces((current) => {
        if (current.length > 0) syncFromStorage(current)
        return current
      })
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === ACTIVE_WORKSPACE_STORAGE_KEY) onActiveChange()
    }
    window.addEventListener(ACTIVE_WORKSPACE_CHANGED_EVENT, onActiveChange)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(ACTIVE_WORKSPACE_CHANGED_EVENT, onActiveChange)
      window.removeEventListener('storage', onStorage)
    }
  }, [syncFromStorage])

  const ensureMenu = useCallback(() => {
    if (MenuComp || menuLoadingRef.current) return
    menuLoadingRef.current = true
    setMenuLoading(true)
    void import('./workspace-switcher-menu')
      .then((m) => {
        setMenuComp(() => m.WorkspaceSwitcherMenu)
        if (pendingOpenRef.current) {
          pendingOpenRef.current = false
          setMenuOpen(true)
        }
      })
      .catch(() => {
        menuLoadingRef.current = false
        pendingOpenRef.current = false
      })
      .finally(() => setMenuLoading(false))
  }, [MenuComp])

  // 菜单开合门控：chunk 未到就点触发器时不开空菜单，只记 pendingOpen、
  // 等 chunk 到达再开；焦点全程留在触发器上。chunk 已到后直通 Radix。
  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next && !MenuComp) {
        pendingOpenRef.current = true
        ensureMenu()
        return
      }
      setMenuOpen(next)
    },
    [MenuComp, ensureMenu],
  )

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
      aria-busy={menuLoading || undefined}
      onMouseEnter={ensureMenu}
      onFocus={ensureMenu}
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
        {menuLoading ? (
          <Loader2 className="h-3 w-3 text-muted-foreground opacity-60 shrink-0 animate-spin" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-3 w-3 text-muted-foreground opacity-60 shrink-0" />
        )}
      </div>
    </Button>
  )

  return (
    <DropdownMenu open={menuOpen} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>{triggerButton}</DropdownMenuTrigger>
      {MenuComp && (
        <MenuComp
          open={menuOpen}
          workspaces={workspaces}
          activeWs={activeWs}
          onWorkspacesChange={setWorkspaces}
          onActiveChange={setActiveWs}
          onReload={loadWorkspaces}
        />
      )}
    </DropdownMenu>
  )
}

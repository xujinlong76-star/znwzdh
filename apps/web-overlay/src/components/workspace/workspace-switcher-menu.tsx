'use client'

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import {
  Building2,
  Check,
  Plus,
  Settings2,
  User,
  Users,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useToast } from '@/components/ui/use-toast'
import { useIdentityReady } from '@/hooks/useIdentityReady'
import { SCENE_WORKSPACE_CHANGE_EVENT } from '@/lib/modular/scene-events'
import type { HubWorkspace, HubWorkspaceRole } from '@/lib/navhub-api/workspaces'
import {
  isPresetWorkspaceId,
  labelForWorkspaceViewFilter,
  readWorkspaceViewFilter,
  writeActiveWorkspaceId,
} from '@/lib/workspace-prefs'

const WorkspaceSwitcherDialogs = dynamic(
  () => import('@/components/workspace/workspace-switcher-dialogs').then((m) => m.WorkspaceSwitcherDialogs),
  { ssr: false, loading: () => null },
)

const ROLE_BADGES: Record<
  HubWorkspaceRole,
  { label: string; color: string }
> = {
  owner: { label: '所有者', color: 'text-pinned-foreground bg-pinned/10 border-pinned/20' },
  maintainer: { label: '管理员', color: 'text-category-foreground bg-category/10 border-category/20' },
  member: { label: '成员', color: 'text-success-foreground bg-success/10 border-success/20' },
  viewer: { label: '只读', color: 'text-muted-foreground bg-muted border-border' },
}

interface WorkspaceSwitcherMenuProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaces: HubWorkspace[]
  activeWs: HubWorkspace
  onWorkspacesChange: (next: HubWorkspace[]) => void
  onActiveChange: (next: HubWorkspace | null) => void
  onReload: () => Promise<void>
  trigger: ReactNode
}

/**
 * 侧边栏空间切换器的交互下拉体（按需异步加载，首屏触发器只留轻量外壳）。
 */
export function WorkspaceSwitcherMenu({
  open,
  onOpenChange,
  workspaces,
  activeWs,
  onWorkspacesChange,
  onActiveChange,
  onReload,
  trigger,
}: WorkspaceSwitcherMenuProps) {
  const { toast } = useToast()
  const identityState = useIdentityReady()
  const [searchQuery, setSearchQuery] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [manageOpen, setManageOpen] = useState(false)

  const selectWorkspace = useCallback(
    (ws: HubWorkspace, options?: { silent?: boolean }) => {
      onActiveChange(ws)
      writeActiveWorkspaceId(ws.id)
      const viewFilter = readWorkspaceViewFilter(ws.id)
      if (viewFilter && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent(SCENE_WORKSPACE_CHANGE_EVENT, { detail: { filter: viewFilter } }),
        )
      }
      if (!options?.silent) {
        const viewLabel = labelForWorkspaceViewFilter(viewFilter)
        const typeText = ws.type === 'personal' ? '个人空间' : `团队 · ${ROLE_BADGES[ws.role]?.label || ws.role}`
        toast({
          title: `已切换至「${ws.name}」`,
          description: viewLabel ? `${typeText} · 已同步视角「${viewLabel}」` : typeText,
        })
      }
    },
    [onActiveChange, toast],
  )

  const handleWorkspaceCreated = useCallback(
    async (createdWs: HubWorkspace) => {
      await onReload()
      selectWorkspace(createdWs, { silent: true })
    },
    [onReload, selectWorkspace],
  )

  const handleWorkspaceUpdated = useCallback(
    async (updatedWs: HubWorkspace) => {
      onWorkspacesChange(workspaces.map((w) => (w.id === updatedWs.id ? updatedWs : w)))
      onActiveChange(updatedWs)
      await onReload()
    },
    [workspaces, onWorkspacesChange, onActiveChange, onReload],
  )

  const handleWorkspaceDeleted = useCallback(
    async (deletedId: string) => {
      const remaining = workspaces.filter((w) => w.id !== deletedId)
      const fallback = remaining[0] ?? null
      onWorkspacesChange(remaining)
      if (fallback) {
        selectWorkspace(fallback, { silent: true })
      } else {
        onActiveChange(null)
      }
      await onReload()
    },
    [workspaces, onWorkspacesChange, selectWorkspace, onActiveChange, onReload],
  )

  const filteredWorkspaces = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return workspaces
    return workspaces.filter((ws) => ws.name.toLowerCase().includes(q))
  }, [workspaces, searchQuery])

  const boundViewLabel = labelForWorkspaceViewFilter(readWorkspaceViewFilter(activeWs.id))

  // 切换器开关变化：关闭时清空搜索词
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) setSearchQuery('')
    onOpenChange(nextOpen)
  }

  return (
    <>
      <DropdownMenu open={open} onOpenChange={handleOpenChange}>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>

        <DropdownMenuContent align="start" className="w-64 text-xs">
          <DropdownMenuLabel className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>切换空间</span>
            {boundViewLabel && (
              <span className="font-normal text-[10px] text-primary truncate max-w-[120px]">
                视角：{boundViewLabel}
              </span>
            )}
          </DropdownMenuLabel>

          {workspaces.length > 5 && (
            <div className="px-2 pb-1.5">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                placeholder="筛选空间..."
                aria-label="筛选工作空间"
                className="w-full h-7 rounded-md border border-border bg-background px-2 text-base sm:text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
          )}

          <DropdownMenuSeparator />

          <div className="max-h-60 overflow-y-auto">
            {filteredWorkspaces.length > 0 ? (
              filteredWorkspaces.map((ws) => {
                const isSelected = ws.id === activeWs.id
                const wsRole = (Object.hasOwn(ROLE_BADGES, ws.role) ? ROLE_BADGES[ws.role] : undefined) || ROLE_BADGES.viewer
                const wsViewLabel = labelForWorkspaceViewFilter(readWorkspaceViewFilter(ws.id))
                const subtitleBase = ws.type === 'personal' ? '仅本人可见' : `${ws.memberCount} 位成员`
                return (
                  <DropdownMenuItem
                    key={ws.id}
                    onClick={() => selectWorkspace(ws)}
                    className="flex items-center justify-between py-2 cursor-pointer"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {ws.type === 'personal' ? (
                        <User className="h-4 w-4 shrink-0 text-primary" />
                      ) : (
                        <Building2 className="h-4 w-4 shrink-0 text-category" />
                      )}
                      <div className="min-w-0">
                        <div className="font-medium truncate">{ws.name}</div>
                        <div className="text-[10px] text-muted-foreground truncate">
                          {wsViewLabel ? `${subtitleBase} · ${wsViewLabel}` : subtitleBase}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 ml-2">
                      {ws.type === 'team' && (
                        <Badge variant="outline" className={`text-[10px] px-1 py-0 ${wsRole.color}`}>
                          {wsRole.label}
                        </Badge>
                      )}
                      {isSelected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                    </div>
                  </DropdownMenuItem>
                )
              })
            ) : (
              <div className="px-2 py-3 text-center text-[11px] text-muted-foreground">未找到匹配空间</div>
            )}
          </div>

          <DropdownMenuSeparator />

          {!activeWs.isDefault && !isPresetWorkspaceId(activeWs.id) && (
            <DropdownMenuItem
              onClick={() => setEditOpen(true)}
              className="cursor-pointer gap-2 py-2"
            >
              <Settings2 className="h-3.5 w-3.5 text-muted-foreground" />
              <span>空间设置</span>
            </DropdownMenuItem>
          )}

          {activeWs.type === 'team' && (
            <DropdownMenuItem
              onClick={() => setManageOpen(true)}
              className="cursor-pointer gap-2 py-2"
            >
              <Users className="h-3.5 w-3.5 text-muted-foreground" />
              <span>成员与权限</span>
            </DropdownMenuItem>
          )}

          <DropdownMenuItem
            onClick={() => setCreateOpen(true)}
            className="cursor-pointer gap-2 py-2 text-category font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建空间</span>
          </DropdownMenuItem>

          <DropdownMenuItem asChild className="cursor-pointer gap-2 py-2">
            <Link href="/me/workspaces">
              <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
              <span>管理全部空间</span>
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {(createOpen || editOpen || manageOpen) && (
        <WorkspaceSwitcherDialogs
          createOpen={createOpen}
          onCreateOpenChange={setCreateOpen}
          editOpen={editOpen}
          onEditOpenChange={setEditOpen}
          manageOpen={manageOpen}
          onManageOpenChange={setManageOpen}
          activeWs={activeWs}
          isAnonymous={identityState.isAnonymous}
          onWorkspaceCreated={handleWorkspaceCreated}
          onWorkspaceUpdated={handleWorkspaceUpdated}
          onWorkspaceDeleted={handleWorkspaceDeleted}
        />
      )}
    </>
  )
}

'use client'

/**
 * 多租户团队空间与 RBAC 权限切换器 (Workspace Switcher & RBAC Management)
 *
 * 允许用户在个人私有空间与团队协同空间之间自由切换，
 * 并提供细粒度成员角色（Owner/Maintainer/Member/Viewer）分配与权限守卫。
 */
import { useCallback, useEffect, useState } from 'react'
import dynamic from 'next/dynamic'
import {
  Building2,
  Check,
  ChevronDown,
  Crown,
  Eye,
  Plus,
  Shield,
  User,
  UserCheck,
  Users,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useToast } from '@/components/ui/use-toast'
import {
  fetchWorkspaces,
  type HubWorkspace,
  type HubWorkspaceRole,
} from '@/lib/navhub-api'

const WorkspaceSwitcherDialogs = dynamic(
  () => import('@/components/workspace/workspace-switcher-dialogs').then((m) => m.WorkspaceSwitcherDialogs),
  { ssr: false, loading: () => null },
)

const ROLE_BADGES: Record<
  HubWorkspaceRole,
  { label: string; icon: typeof Shield; color: string }
> = {
  owner: { label: '空间所有者', icon: Crown, color: 'text-amber-700 dark:text-amber-400 bg-amber-500/10 border-amber-500/20' },
  maintainer: { label: '空间管理员', icon: Shield, color: 'text-indigo-700 dark:text-indigo-300 bg-indigo-500/10 border-indigo-500/20' },
  member: { label: '协作成员', icon: UserCheck, color: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/20' },
  viewer: { label: '只读访客', icon: Eye, color: 'text-muted-foreground bg-muted border-border' },
}

export function WorkspaceSwitcher() {
  const { toast } = useToast()
  const [workspaces, setWorkspaces] = useState<HubWorkspace[]>([])
  const [activeWs, setActiveWs] = useState<HubWorkspace | null>(null)
  const [loading, setLoading] = useState(true)

  // 弹窗状态
  const [createOpen, setCreateOpen] = useState(false)
  const [manageOpen, setManageOpen] = useState(false)

  const loadWorkspaces = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetchWorkspaces()
      if (res.ok && res.items.length > 0) {
        setWorkspaces(res.items)
        const savedWsId = typeof window !== 'undefined' ? localStorage.getItem('navhub_active_ws') : null
        const current = res.items.find((w) => w.id === savedWsId) || res.items[0]!
        setActiveWs(current)
      }
    } catch {
      // 容错降级
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadWorkspaces()
  }, [loadWorkspaces])

  const selectWorkspace = (ws: HubWorkspace) => {
    setActiveWs(ws)
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('navhub_active_ws', ws.id)
      } catch {
        // 本地存储不可用时仅在内存中生效
      }
    }
    toast({
      title: `已切换至「${ws.name}」`,
      description: `空间类型：${ws.type === 'personal' ? '个人私有' : '团队协作'} · 权限：${ROLE_BADGES[ws.role]?.label || ws.role}`,
    })
  }

  const handleWorkspaceCreated = useCallback(
    async (createdWs: HubWorkspace) => {
      await loadWorkspaces()
      setActiveWs(createdWs)
    },
    [loadWorkspaces],
  )

  if (loading || !activeWs) {
    return (
      <div className="w-full flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground font-medium">
        <User className="h-3.5 w-3.5 text-primary shrink-0" />
        <span className="truncate">个人私有空间</span>
      </div>
    )
  }

  const roleMeta = ROLE_BADGES[activeWs.role] || ROLE_BADGES.viewer
  const RoleIcon = roleMeta.icon

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`${activeWs.name} ${roleMeta.label} - 选择工作空间与团队`}
            className="w-full h-8 flex items-center justify-between gap-1.5 px-2 text-xs text-foreground hover:bg-accent/60 transition-colors border border-transparent hover:border-border/60 min-w-0"
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
              {activeWs.type === 'personal' ? (
                <User className="h-3.5 w-3.5 text-primary shrink-0" />
              ) : (
                <Building2 className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
              )}
              <span className="truncate font-medium text-xs">
                {activeWs.name}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <Badge variant="outline" className={`px-1.5 py-0 text-[10px] shrink-0 whitespace-nowrap flex items-center ${roleMeta.color}`} title={roleMeta.label}>
                <RoleIcon className="h-2.5 w-2.5 shrink-0 sm:mr-0.5" />
                <span className="hidden min-[1680px]:inline">{roleMeta.label}</span>
              </Badge>
              <ChevronDown className="h-3 w-3 text-muted-foreground opacity-60 shrink-0" />
            </div>
          </Button>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="start" className="w-64 text-xs">
          <DropdownMenuLabel className="text-[11px] text-muted-foreground">
            切换工作空间 (Workspaces)
          </DropdownMenuLabel>
          <DropdownMenuSeparator />

          {workspaces.map((ws) => {
            const isSelected = ws.id === activeWs.id
            const wsRole = ROLE_BADGES[ws.role] || ROLE_BADGES.viewer
            return (
              <DropdownMenuItem
                key={ws.id}
                onClick={() => selectWorkspace(ws)}
                className="flex items-center justify-between py-2 cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {ws.type === 'personal' ? (
                    <User className="h-4 w-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <Building2 className="h-4 w-4 shrink-0 text-indigo-500" />
                  )}
                  <div className="truncate">
                    <div className="font-medium truncate">{ws.name}</div>
                    <div className="text-[10px] text-muted-foreground truncate">
                      {ws.type === 'personal' ? '私密空间' : `${ws.memberCount} 位成员`}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 ml-2">
                  <Badge variant="outline" className={`text-[10px] px-1 py-0 ${wsRole.color}`}>
                    {wsRole.label}
                  </Badge>
                  {isSelected && <Check className="h-3.5 w-3.5 text-primary" />}
                </div>
              </DropdownMenuItem>
            )
          })}

          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => setManageOpen(true)}
            className="cursor-pointer gap-2 py-2"
          >
            <Users className="h-3.5 w-3.5 text-muted-foreground" />
            <span>空间成员与 RBAC 权限</span>
          </DropdownMenuItem>

          <DropdownMenuItem
            onClick={() => setCreateOpen(true)}
            className="cursor-pointer gap-2 py-2 text-indigo-700 dark:text-indigo-400 font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建团队协同空间</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {(createOpen || manageOpen) && (
        <WorkspaceSwitcherDialogs
          createOpen={createOpen}
          onCreateOpenChange={setCreateOpen}
          manageOpen={manageOpen}
          onManageOpenChange={setManageOpen}
          activeWs={activeWs}
          onWorkspaceCreated={handleWorkspaceCreated}
        />
      )}
    </>
  )
}

'use client'

import { useEffect, useState } from 'react'
import {
  Building2,
  Crown,
  Eye,
  Loader2,
  Plus,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useToast } from '@/components/ui/use-toast'
import {
  addWorkspaceMember,
  createWorkspace,
  fetchWorkspaceMembers,
  removeWorkspaceMember,
  type HubWorkspace,
  type HubWorkspaceMember,
  type HubWorkspaceRole,
} from '@/lib/navhub-api'

const DIALOG_ROLE_BADGES: Record<
  HubWorkspaceRole,
  { label: string; icon: typeof Shield; color: string }
> = {
  owner: { label: '空间所有者', icon: Crown, color: 'text-pinned-foreground bg-pinned/10 border-pinned/20' },
  maintainer: { label: '空间管理员', icon: Shield, color: 'text-category-foreground bg-category/10 border-category/20' },
  member: { label: '协作成员', icon: UserCheck, color: 'text-success-foreground bg-success/10 border-success/20' },
  viewer: { label: '只读访客', icon: Eye, color: 'text-muted-foreground bg-muted border-border' },
}

export interface WorkspaceSwitcherDialogsProps {
  createOpen: boolean
  onCreateOpenChange: (open: boolean) => void
  manageOpen: boolean
  onManageOpenChange: (open: boolean) => void
  activeWs: HubWorkspace
  onWorkspaceCreated: (ws: HubWorkspace) => Promise<void>
}

/**
 * 团队协同空间「新建空间」与「成员/RBAC管理」弹窗：
 * 从 workspace-switcher.tsx 抽离并由 next/dynamic 按需加载，
 * 避免将 @radix-ui/react-dialog 等弹窗运行时塞进 `/` 首屏包。
 */
export function WorkspaceSwitcherDialogs({
  createOpen,
  onCreateOpenChange,
  manageOpen,
  onManageOpenChange,
  activeWs,
  onWorkspaceCreated,
}: WorkspaceSwitcherDialogsProps) {
  const { toast } = useToast()

  // 新建表单
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [creating, setCreating] = useState(false)

  // 成员管理状态
  const [members, setMembers] = useState<HubWorkspaceMember[]>([])
  const [membersLoading, setMembersLoading] = useState(false)
  const [inviteUsername, setInviteUsername] = useState('')
  const [inviteRole, setInviteRole] = useState<HubWorkspaceRole>('member')
  const [inviting, setInviting] = useState(false)

  useEffect(() => {
    if (!manageOpen || !activeWs) return
    let cancelled = false
    setMembersLoading(true)
    void fetchWorkspaceMembers(activeWs.id)
      .then((res) => {
        if (!cancelled && res.ok) setMembers(res.members)
      })
      .catch(() => {
        // 容错
      })
      .finally(() => {
        if (!cancelled) setMembersLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [manageOpen, activeWs])

  const handleCreate = async () => {
    if (!newName.trim()) return
    setCreating(true)
    try {
      const res = await createWorkspace({
        name: newName.trim(),
        description: newDesc.trim() || undefined,
        type: 'team',
      })
      if (res.ok) {
        toast({ title: '空间创建成功', description: `已进入新团队空间「${res.workspace.name}」` })
        setNewName('')
        setNewDesc('')
        onCreateOpenChange(false)
        await onWorkspaceCreated(res.workspace)
      }
    } catch (err) {
      toast({
        title: '创建失败',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    } finally {
      setCreating(false)
    }
  }

  const handleInvite = async () => {
    if (!activeWs || !inviteUsername.trim()) return
    setInviting(true)
    try {
      const res = await addWorkspaceMember(activeWs.id, {
        username: inviteUsername.trim(),
        role: inviteRole,
      })
      if (res.ok) {
        toast({ title: '成员设置已生效', description: `用户 ${inviteUsername.trim()} 已更新为 ${DIALOG_ROLE_BADGES[inviteRole]?.label}` })
        setMembers(res.members)
        setInviteUsername('')
      }
    } catch (err) {
      toast({
        title: '操作失败',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    } finally {
      setInviting(false)
    }
  }

  const handleRemoveMember = async (userId: string) => {
    if (!activeWs) return
    try {
      const res = await removeWorkspaceMember(activeWs.id, userId)
      if (res.ok) {
        toast({ title: '已移除成员' })
        setMembers(res.members)
      }
    } catch (err) {
      toast({
        title: '移除失败',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    }
  }

  const roleMeta = DIALOG_ROLE_BADGES[activeWs.role] || DIALOG_ROLE_BADGES.viewer

  return (
    <>
      <Dialog open={createOpen} onOpenChange={onCreateOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
              <Building2 className="h-4 w-4 text-category" />
              创建全新团队协同空间
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 pt-2 text-xs">
            <div className="space-y-1.5">
              <Label htmlFor="ws-name">空间名称</Label>
              <Input
                id="ws-name"
                placeholder="例如：技术研发导航、市场运营协同中心"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                aria-label="团队空间名称"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ws-desc">空间定位与说明（可选）</Label>
              <Input
                id="ws-desc"
                placeholder="简述该空间的适用团队或内容定位"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                aria-label="空间说明"
              />
            </div>

            <div className="rounded-lg border bg-muted/30 p-3 text-muted-foreground">
              创建后您将自动成为该空间的 <span className="font-semibold text-foreground">所有者 (Owner)</span>，拥有完整的站点编辑、成员角色分配与安全审计权限。
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => onCreateOpenChange(false)}>
                取消
              </Button>
              <Button
                size="sm"
                onClick={() => void handleCreate()}
                disabled={creating || !newName.trim()}
              >
                {creating ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1.5 h-3.5 w-3.5" />}
                立即创建
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={manageOpen} onOpenChange={onManageOpenChange}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm font-semibold">
              <span className="flex items-center gap-2 truncate">
                <Users className="h-4 w-4 shrink-0 text-category" />
                <span className="truncate">「{activeWs.name}」成员与权限管理</span>
              </span>
              <Badge variant="outline" className={`text-xs shrink-0 self-start sm:self-auto ${roleMeta.color}`}>
                您的身份：{roleMeta.label}
              </Badge>
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 pt-2 text-xs">
            <div className="rounded-lg border bg-muted/30 p-3 text-[11px] text-muted-foreground grid grid-cols-1 min-[360px]:grid-cols-2 gap-2">
              <div>👑 <strong className="text-foreground">Owner:</strong> 全权拥有、空间配置与销毁</div>
              <div>🛡️ <strong className="text-foreground">Maintainer:</strong> 站点发布、成员角色分配</div>
              <div>👥 <strong className="text-foreground">Member:</strong> 常用站点添加与编辑</div>
              <div>👁️ <strong className="text-foreground">Viewer:</strong> 仅只读浏览与检索</div>
            </div>

            <div className="rounded-lg border bg-card p-3.5 space-y-3">
              <h4 className="font-semibold text-foreground flex items-center gap-1.5">
                <UserPlus className="h-3.5 w-3.5 text-category" />
                添加成员或调整角色
              </h4>
              <div className="grid gap-2 sm:grid-cols-3">
                <Input
                  placeholder="用户名 / 工号"
                  value={inviteUsername}
                  onChange={(e) => setInviteUsername(e.target.value)}
                  className="text-base sm:text-xs"
                  aria-label="待添加成员用户名"
                />
                <select
                  aria-label="成员权限角色"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as HubWorkspaceRole)}
                  className="rounded-md border border-border-strong bg-background px-2.5 py-1.5 text-base sm:text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  <option value="member">👥 协作成员 (Member)</option>
                  <option value="maintainer">🛡️ 管理员 (Maintainer)</option>
                  <option value="viewer">👁️ 只读访客 (Viewer)</option>
                  <option value="owner">👑 空间所有者 (Owner)</option>
                </select>
                <Button
                  size="sm"
                  onClick={() => void handleInvite()}
                  disabled={inviting || !inviteUsername.trim()}
                  className="h-8 text-xs"
                >
                  {inviting ? <Loader2 className="h-3 w-3 animate-spin" /> : '确认授权'}
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <h4 className="font-semibold text-foreground">空间现有成员 ({members.length})</h4>
              <div className="max-h-52 overflow-y-auto divide-y rounded-lg border bg-card">
                {membersLoading ? (
                  <div className="p-6 text-center text-muted-foreground">
                    <Loader2 className="mx-auto h-4 w-4 animate-spin mb-1" />
                    正在同步成员权限…
                  </div>
                ) : members.length > 0 ? (
                  members.map((m) => {
                    const mRole = DIALOG_ROLE_BADGES[m.role] || DIALOG_ROLE_BADGES.viewer
                    const MIcon = mRole.icon
                    return (
                      <div key={m.userId} className="flex items-center justify-between p-2.5 hover:bg-muted/30 transition-colors">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="h-7 w-7 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs uppercase shrink-0">
                            {m.username.slice(0, 1)}
                          </div>
                          <div className="truncate">
                            <div className="font-medium text-foreground truncate">{m.username}</div>
                            <div className="text-[10px] text-muted-foreground truncate">
                              {m.email || '内部协同用户'}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <Badge variant="outline" className={`text-[10px] ${mRole.color}`}>
                            <MIcon className="mr-0.5 h-2.5 w-2.5" />
                            {mRole.label}
                          </Badge>
                          {m.role !== 'owner' && (
                            <button
                              type="button"
                              aria-label={`移除成员 ${m.username}`}
                              onClick={() => void handleRemoveMember(m.userId)}
                              className="text-muted-foreground hover:text-destructive-text p-1 transition-colors"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })
                ) : (
                  <div className="p-6 text-center text-muted-foreground">暂无成员</div>
                )}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

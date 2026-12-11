'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  Building2,
  Crown,
  Eye,
  Loader2,
  Plus,
  Settings2,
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
  deleteWorkspace,
  fetchWorkspaceMembers,
  removeWorkspaceMember,
  updateWorkspace,
  type HubWorkspace,
  type HubWorkspaceMember,
  type HubWorkspaceRole,
  type HubWorkspaceType,
} from '@/lib/navhub-api'
import {
  WORKSPACE_VIEW_FILTER_OPTIONS,
  isPresetWorkspaceId,
  readWorkspaceViewFilter,
  removeWorkspaceViewFilter,
  writeWorkspaceViewFilter,
  type WorkspaceViewFilter,
} from '@/lib/workspace-prefs'

const DIALOG_ROLE_BADGES: Record<
  HubWorkspaceRole,
  { label: string; icon: typeof Shield; color: string }
> = {
  owner: { label: '所有者', icon: Crown, color: 'text-pinned-foreground bg-pinned/10 border-pinned/20' },
  maintainer: { label: '管理员', icon: Shield, color: 'text-category-foreground bg-category/10 border-category/20' },
  member: { label: '成员', icon: UserCheck, color: 'text-success-foreground bg-success/10 border-success/20' },
  viewer: { label: '只读', icon: Eye, color: 'text-muted-foreground bg-muted border-border' },
}

interface WorkspaceSwitcherDialogsProps {
  createOpen: boolean
  onCreateOpenChange: (open: boolean) => void
  editOpen: boolean
  onEditOpenChange: (open: boolean) => void
  manageOpen: boolean
  onManageOpenChange: (open: boolean) => void
  activeWs: HubWorkspace
  isAnonymous: boolean
  onWorkspaceCreated: (ws: HubWorkspace) => Promise<void>
  onWorkspaceUpdated: (ws: HubWorkspace) => Promise<void>
  onWorkspaceDeleted: (deletedId: string) => Promise<void>
}

/**
 * 工作空间「新建」「设置/重命名/删除」与「成员/RBAC管理」弹窗：
 * 由 workspace-switcher.tsx 通过 next/dynamic 按需加载，避免首屏携带 Radix Dialog 体积。
 */
export function WorkspaceSwitcherDialogs({
  createOpen,
  onCreateOpenChange,
  editOpen,
  onEditOpenChange,
  manageOpen,
  onManageOpenChange,
  activeWs,
  isAnonymous,
  onWorkspaceCreated,
  onWorkspaceUpdated,
  onWorkspaceDeleted,
}: WorkspaceSwitcherDialogsProps) {
  const { toast } = useToast()

  // 新建表单
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [newType, setNewType] = useState<HubWorkspaceType>('team')
  const [newViewFilter, setNewViewFilter] = useState<'' | WorkspaceViewFilter>('')
  const [creating, setCreating] = useState(false)

  // 编辑 / 删除表单（自定义空间）
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editViewFilter, setEditViewFilter] = useState<'' | WorkspaceViewFilter>('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  // 成员管理状态（仅团队空间 + 已登录）
  const [members, setMembers] = useState<HubWorkspaceMember[]>([])
  const [canManage, setCanManage] = useState(false)
  const [membersLoading, setMembersLoading] = useState(false)
  const [inviteUsername, setInviteUsername] = useState('')
  const [inviteRole, setInviteRole] = useState<HubWorkspaceRole>('member')
  const [inviting, setInviting] = useState(false)

  useEffect(() => {
    if (!editOpen || !activeWs) return
    setEditName(activeWs.name)
    setEditDesc(activeWs.description ?? '')
    setEditViewFilter(readWorkspaceViewFilter(activeWs.id) ?? '')
    setConfirmDelete(false)
  }, [editOpen, activeWs])

  useEffect(() => {
    if (!manageOpen || !activeWs || activeWs.type !== 'team' || isAnonymous) {
      setMembers([])
      setCanManage(false)
      setMembersLoading(false)
      return
    }
    let cancelled = false
    setMembersLoading(true)
    void fetchWorkspaceMembers(activeWs.id)
      .then((res) => {
        if (!cancelled && res.ok) {
          setMembers(res.members)
          setCanManage(Boolean(res.permissions?.canManageMembers))
        }
      })
      .catch(() => {
        // 容错降级
      })
      .finally(() => {
        if (!cancelled) setMembersLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [manageOpen, activeWs, isAnonymous])

  // 新建工作空间：空名不提交，匿名用户固定 personal 类型
  const handleCreate = async () => {
    if (!newName.trim() || creating) return
    setCreating(true)
    try {
      const res = await createWorkspace({
        name: newName.trim(),
        description: newDesc.trim() || undefined,
        type: isAnonymous ? 'personal' : newType,
      })
      if (res.ok) {
        if (newViewFilter) {
          writeWorkspaceViewFilter(res.workspace.id, newViewFilter)
        }
        toast({ title: '空间创建成功', description: `已进入「${res.workspace.name}」` })
        setNewName('')
        setNewDesc('')
        setNewViewFilter('')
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

  // 保存工作空间编辑：默认/预置空间不走服务端保存
  const handleSaveEdit = async () => {
    if (!activeWs || !editName.trim() || savingEdit) return
    setSavingEdit(true)
    try {
      const canSaveServer = !activeWs.isDefault && !isPresetWorkspaceId(activeWs.id) && (activeWs.role === 'owner' || activeWs.role === 'maintainer')
      let latest = activeWs
      if (canSaveServer) {
        const res = await updateWorkspace(activeWs.id, {
          name: editName.trim(),
          description: editDesc.trim(),
        })
        if (res.ok) latest = res.workspace
      }
      writeWorkspaceViewFilter(activeWs.id, editViewFilter || null)
      toast({ title: '空间设置已保存', description: `当前空间：「${latest.name}」` })
      onEditOpenChange(false)
      await onWorkspaceUpdated(latest)
    } catch (err) {
      toast({
        title: '保存失败',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    } finally {
      setSavingEdit(false)
    }
  }

  // 删除工作空间：默认/预置空间不可删，成功后清视图过滤
  const handleDelete = async () => {
    if (!activeWs || activeWs.isDefault || isPresetWorkspaceId(activeWs.id) || deleting) return
    setDeleting(true)
    try {
      const res = await deleteWorkspace(activeWs.id)
      if (res.ok) {
        removeWorkspaceViewFilter(activeWs.id)
        toast({ title: `已删除「${activeWs.name}」` })
        onEditOpenChange(false)
        await onWorkspaceDeleted(activeWs.id)
      }
    } catch (err) {
      toast({
        title: '删除失败',
        description: err instanceof Error ? err.message : String(err),
        variant: 'destructive',
      })
    } finally {
      setDeleting(false)
      setConfirmDelete(false)
    }
  }

  // 邀请成员进当前工作空间：无管理权限不发请求
  const handleInvite = async () => {
    if (!activeWs || !inviteUsername.trim() || !canManage) return
    setInviting(true)
    try {
      const res = await addWorkspaceMember(activeWs.id, {
        username: inviteUsername.trim(),
        role: inviteRole,
      })
      if (res.ok) {
        toast({ title: '成员设置已生效', description: `${inviteUsername.trim()} 已更新为 ${DIALOG_ROLE_BADGES[inviteRole]?.label}` })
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

  // 从当前工作空间移除成员
  const handleRemoveMember = async (userId: string) => {
    if (!activeWs || !canManage) return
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

  const roleMeta = (Object.hasOwn(DIALOG_ROLE_BADGES, activeWs.role) ? DIALOG_ROLE_BADGES[activeWs.role] : undefined) || DIALOG_ROLE_BADGES.viewer
  const isPreset = Boolean(activeWs.isDefault) || isPresetWorkspaceId(activeWs.id)
  const canEditServer = !isPreset && (activeWs.role === 'owner' || activeWs.role === 'maintainer')
  const ownerCount = members.filter((m) => m.role === 'owner').length

  return (
    <>
      <Dialog open={createOpen} onOpenChange={onCreateOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
              <Building2 className="h-4 w-4 text-category" />
              新建工作空间
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3.5 pt-2 text-xs">
            <div className="space-y-1.5">
              <Label htmlFor="ws-name">空间名称</Label>
              <Input
                id="ws-name"
                maxLength={64}
                placeholder="例如：研发导航、设计素材库"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                aria-label="空间名称"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ws-desc">说明（可选）</Label>
              <Input
                id="ws-desc"
                maxLength={200}
                placeholder="简述该空间的用途"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                aria-label="空间说明"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ws-create-type">空间类型</Label>
                <select
                  id="ws-create-type"
                  aria-label="空间类型"
                  value={isAnonymous ? 'personal' : newType}
                  disabled={isAnonymous}
                  onChange={(e) => setNewType(e.target.value as HubWorkspaceType)}
                  className="h-9 w-full rounded-md border border-border-strong bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  <option value="team">团队空间</option>
                  <option value="personal">个人空间</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ws-create-view">默认视角（可选）</Label>
                <select
                  id="ws-create-view"
                  aria-label="默认视角"
                  value={newViewFilter}
                  onChange={(e) => setNewViewFilter(e.target.value as '' | WorkspaceViewFilter)}
                  className="h-9 w-full rounded-md border border-border-strong bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  <option value="">不自动切换</option>
                  {WORKSPACE_VIEW_FILTER_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
            </div>

            {isAnonymous && (
              <p className="text-[11px] text-muted-foreground">匿名身份仅可创建个人空间；登录后可创建团队空间。</p>
            )}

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

      <Dialog open={editOpen} onOpenChange={onEditOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
              <Settings2 className="h-4 w-4 text-primary" />
              空间设置
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3.5 pt-2 text-xs">
            <div className="space-y-1.5">
              <Label htmlFor="ws-edit-name">空间名称</Label>
              <Input
                id="ws-edit-name"
                maxLength={64}
                value={editName}
                disabled={!canEditServer}
                onChange={(e) => setEditName(e.target.value)}
                aria-label="空间名称"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ws-edit-desc">说明（可选）</Label>
              <Input
                id="ws-edit-desc"
                maxLength={200}
                value={editDesc}
                disabled={!canEditServer}
                onChange={(e) => setEditDesc(e.target.value)}
                aria-label="空间说明"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ws-edit-view">切换时自动应用首页视角</Label>
              <select
                id="ws-edit-view"
                aria-label="默认视角"
                value={editViewFilter}
                onChange={(e) => setEditViewFilter(e.target.value as '' | WorkspaceViewFilter)}
                className="h-9 w-full rounded-md border border-border-strong bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
              >
                <option value="">随当前页面保持不变</option>
                {WORKSPACE_VIEW_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60">
              {!isPreset && activeWs.role === 'owner' ? (
                confirmDelete ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="destructive"
                      className="h-8 text-xs"
                      disabled={deleting}
                      onClick={() => void handleDelete()}
                    >
                      {deleting ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
                      确认删除
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 text-xs"
                      disabled={deleting}
                      onClick={() => setConfirmDelete(false)}
                    >
                      取消
                    </Button>
                  </div>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 text-xs text-destructive-text hover:bg-destructive/15"
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 className="mr-1 h-3.5 w-3.5" />
                    删除空间
                  </Button>
                )
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => onEditOpenChange(false)}>
                  关闭
                </Button>
                <Button
                  size="sm"
                  disabled={savingEdit || !editName.trim()}
                  onClick={() => void handleSaveEdit()}
                >
                  {savingEdit ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                  保存
                </Button>
              </div>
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
                <span className="truncate">「{activeWs.name}」成员与权限</span>
              </span>
              <Badge variant="outline" className={`text-xs shrink-0 self-start sm:self-auto ${roleMeta.color}`}>
                当前角色：{roleMeta.label}
              </Badge>
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 pt-2 text-xs">
            {isAnonymous ? (
              <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-2.5">
                <p className="font-medium text-foreground">成员列表与邀请需登录账号后使用</p>
                <p className="text-[11px] text-muted-foreground">
                  匿名访客仅可切换与查看预设空间；登录后可管理团队成员与 RBAC 角色权限。
                </p>
                <div className="pt-1">
                  <Button asChild size="sm" variant="outline" className="text-xs">
                    <Link href="/auth/signin?callbackUrl=/me/workspaces" onClick={() => onManageOpenChange(false)}>
                      登录后管理团队成员
                    </Link>
                  </Button>
                </div>
              </div>
            ) : (
              <>
                {canManage && (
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
                        <option value="member">成员 (Member)</option>
                        <option value="maintainer">管理员 (Maintainer)</option>
                        <option value="viewer">只读 (Viewer)</option>
                        <option value="owner">所有者 (Owner)</option>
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
                )}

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
                        const mRole = (Object.hasOwn(DIALOG_ROLE_BADGES, m.role) ? DIALOG_ROLE_BADGES[m.role] : undefined) || DIALOG_ROLE_BADGES.viewer
                        const MIcon = mRole.icon
                        const canRemoveThisMember = canManage && (m.role !== 'owner' || ownerCount > 1)
                        return (
                          <div key={m.userId} className="flex items-center justify-between p-2.5 hover:bg-muted/30 transition-colors">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="h-7 w-7 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs uppercase shrink-0">
                                {m.username.slice(0, 1)}
                              </div>
                              <div className="truncate">
                                <div className="font-medium text-foreground truncate">{m.username}</div>
                                <div className="text-[10px] text-muted-foreground truncate">
                                  {m.email || '协同成员'}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <Badge variant="outline" className={`text-[10px] ${mRole.color}`}>
                                <MIcon className="mr-0.5 h-2.5 w-2.5" />
                                {mRole.label}
                              </Badge>
                              {canRemoveThisMember && (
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
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

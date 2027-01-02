/**
 * NavHub 中枢 API 客户端子模块：多租户团队空间与 RBAC / CRDT 多端协同。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type { CRDTOperation, CRDTReducedState } from '../crdt-sync'
import { getJson, sendJson } from './core'

/* ------------------------------------------------------------------ *
 * Phase 4: 多租户团队空间与 RBAC 权限规范 (Workspaces & RBAC)
 * ------------------------------------------------------------------ */

export type HubWorkspaceRole = 'owner' | 'maintainer' | 'member' | 'viewer'
export type HubWorkspaceType = 'personal' | 'team'

export interface HubWorkspace {
  id: string
  name: string
  slug: string
  description?: string
  type: HubWorkspaceType
  role: HubWorkspaceRole
  icon?: string
  memberCount: number
  isDefault?: boolean
  createdAt: number
  updatedAt: number
}

export interface HubWorkspaceMember {
  userId: string
  username: string
  role: HubWorkspaceRole
  joinedAt: number
  avatar?: string
  email?: string
}

let inflightWorkspaces: Promise<{ ok: boolean; items: HubWorkspace[] }> | null = null

/**
 * 拉取工作区列表：并发请求复用同一在途请求，完成后清掉。
 * @returns 工作区列表响应
 */
export async function fetchWorkspaces(): Promise<{ ok: boolean; items: HubWorkspace[] }> {
  if (inflightWorkspaces) return inflightWorkspaces
  inflightWorkspaces = getJson<{ ok: boolean; items: HubWorkspace[] }>('/api/workspaces').finally(() => {
    inflightWorkspaces = null
  })
  return inflightWorkspaces
}

/**
 * 创建工作区：名称必填，可选标识、描述与个人/团队类型。
 * @param data 工作区创建数据
 * @returns 创建结果与新工作区
 */
export async function createWorkspace(data: {
  name: string
  slug?: string
  description?: string
  type?: 'personal' | 'team'
}): Promise<{ ok: boolean; workspace: HubWorkspace }> {
  return sendJson<{ ok: boolean; workspace: HubWorkspace }>('/api/workspaces', 'POST', data)
}

/**
 * 更新工作区：改名或改描述。
 * @param id 工作区 id
 * @param data 名称/描述补丁
 * @returns 更新结果与工作区
 */
export async function updateWorkspace(
  id: string,
  data: { name?: string; description?: string },
): Promise<{ ok: boolean; workspace: HubWorkspace }> {
  return sendJson<{ ok: boolean; workspace: HubWorkspace }>(
    `/api/workspaces/${encodeURIComponent(id)}`,
    'PATCH',
    data,
  )
}

/**
 * 删除工作区。
 * @param id 工作区 id
 * @returns 删除结果与被删 id
 */
export async function deleteWorkspace(id: string): Promise<{ ok: boolean; deletedId: string }> {
  return sendJson<{ ok: boolean; deletedId: string }>(
    `/api/workspaces/${encodeURIComponent(id)}`,
    'DELETE',
  )
}

/**
 * 拉取工作区成员：成员列表与当前用户在该工作区的权限。
 * @param id 工作区 id
 * @returns 成员与权限
 */
export async function fetchWorkspaceMembers(id: string): Promise<{
  ok: boolean
  workspaceId: string
  members: HubWorkspaceMember[]
  permissions: Record<string, boolean>
}> {
  return getJson<{
    ok: boolean
    workspaceId: string
    members: HubWorkspaceMember[]
    permissions: Record<string, boolean>
  }>(`/api/workspaces/${encodeURIComponent(id)}/members`)
}

/**
 * 添加工作区成员：按用户名与角色添加，可选邮箱。
 * @param id 工作区 id
 * @param data 用户名、角色与可选邮箱
 * @returns 添加结果与成员列表
 */
export async function addWorkspaceMember(
  id: string,
  data: { username: string; role: HubWorkspaceRole; email?: string }
): Promise<{ ok: boolean; members: HubWorkspaceMember[] }> {
  return sendJson<{ ok: boolean; members: HubWorkspaceMember[] }>(
    `/api/workspaces/${encodeURIComponent(id)}/members`,
    'POST',
    data
  )
}

/**
 * 移除工作区成员。
 * @param id 工作区 id
 * @param userId 成员用户 id
 * @returns 移除结果与剩余成员
 */
export async function removeWorkspaceMember(
  id: string,
  userId: string
): Promise<{ ok: boolean; members: HubWorkspaceMember[] }> {
  return sendJson<{ ok: boolean; members: HubWorkspaceMember[] }>(
    `/api/workspaces/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
    'DELETE'
  )
}

/* ------------------------------------------------------------------ *
 * Phase 4: CRDT 多端协同漫游 (CRDT Sync)
 * ------------------------------------------------------------------ */

interface CrdtSyncResponse {
  ok: boolean
  operations: CRDTOperation[]
  state: CRDTReducedState
}

type CrdtPushResponse = CrdtSyncResponse & { mergedCount?: number }

const inflightCrdtSync = new Map<string, Promise<CrdtSyncResponse>>()

/**
 * 拉取 CRDT 同步状态：同一地址的并发请求复用同一在途请求。
 * @param identity 匿名身份
 * @returns 同步操作与合并后状态
 */
export async function fetchCrdtSync(identity?: string): Promise<CrdtSyncResponse> {
  const url = identity ? `/api/crdt/sync?userId=${encodeURIComponent(identity)}` : '/api/crdt/sync'
  const cached = inflightCrdtSync.get(url)
  if (cached) return cached
  const promise = getJson<CrdtSyncResponse>(url).finally(() => {
    inflightCrdtSync.delete(url)
  })
  inflightCrdtSync.set(url, promise)
  return promise
}

/**
 * 推送 CRDT 同步操作：把本地操作发给中枢合并。
 * @param operations 待同步的操作列表
 * @param identity 匿名身份
 * @returns 合并结果与合并的操作数
 */
export async function pushCrdtSync(
  operations: CRDTOperation[],
  identity?: string
): Promise<CrdtPushResponse> {
  const url = identity ? `/api/crdt/sync?userId=${encodeURIComponent(identity)}` : '/api/crdt/sync'
  return sendJson<CrdtPushResponse>(url, 'POST', { operations })
}

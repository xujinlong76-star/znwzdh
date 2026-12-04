/**
 * NavHub 中枢 API 客户端子模块：多租户团队空间与 RBAC / CRDT 多端协同。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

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

export async function fetchWorkspaces(): Promise<{ ok: boolean; items: HubWorkspace[] }> {
  if (inflightWorkspaces) return inflightWorkspaces
  inflightWorkspaces = getJson<{ ok: boolean; items: HubWorkspace[] }>('/api/workspaces').finally(() => {
    inflightWorkspaces = null
  })
  return inflightWorkspaces
}

export async function createWorkspace(data: {
  name: string
  slug?: string
  description?: string
  type?: 'personal' | 'team'
}): Promise<{ ok: boolean; workspace: HubWorkspace }> {
  return sendJson<{ ok: boolean; workspace: HubWorkspace }>('/api/workspaces', 'POST', data)
}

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

export async function deleteWorkspace(id: string): Promise<{ ok: boolean; deletedId: string }> {
  return sendJson<{ ok: boolean; deletedId: string }>(
    `/api/workspaces/${encodeURIComponent(id)}`,
    'DELETE',
  )
}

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

const inflightCrdtSync = new Map<string, Promise<{ ok: boolean; operations: any[]; state: any }>>()

export async function fetchCrdtSync(identity?: string): Promise<{ ok: boolean; operations: any[]; state: any }> {
  const url = identity ? `/api/crdt/sync?userId=${encodeURIComponent(identity)}` : '/api/crdt/sync'
  const cached = inflightCrdtSync.get(url)
  if (cached) return cached
  const promise = getJson<{ ok: boolean; operations: any[]; state: any }>(url).finally(() => {
    inflightCrdtSync.delete(url)
  })
  inflightCrdtSync.set(url, promise)
  return promise
}

export async function pushCrdtSync(
  operations: any[],
  identity?: string
): Promise<{ ok: boolean; operations: any[]; state: any; mergedCount?: number }> {
  const url = identity ? `/api/crdt/sync?userId=${encodeURIComponent(identity)}` : '/api/crdt/sync'
  return sendJson<{ ok: boolean; operations: any[]; state: any; mergedCount?: number }>(url, 'POST', { operations })
}

import { NextResponse } from 'next/server'
import { apiErrorResponse } from '@/lib/api-error'
import { commitFile, getFileContentFreshWithStatus, getStorageVersionStrict } from '@/lib/github'
import { StorageError } from '@/lib/storage-adapter'
import type { NavigationData } from '@/types/navigation'

/** 整包导航文档的存储路径（后台整树写与子路由读-改-写共用） */
export const NAVIGATION_FILE_PATH = 'src/navsphere/content/navigation.json'

/** 存储降级期间拒绝整树写的统一响应（D-02：降级基线不得成为写回源） */
export function navigationDegradedResponse(): NextResponse {
  return apiErrorResponse(503, 'STORAGE_DEGRADED', '导航数据存储暂时不可用（降级中），已拒绝保存以免覆盖真实数据，请稍后重试')
}

/** 版本冲突（乐观并发）的统一响应 */
export function navigationConflictResponse(): NextResponse {
  return apiErrorResponse(409, 'VERSION_CONFLICT', '导航数据已被他人更新，请刷新页面后重新编辑')
}

/**
 * 为写路径新鲜读取导航文档并取当前版本。
 * 降级（读到的是构建期基线/缓存兜底）时返回 null，调用方须回 503 拒绝写。
 */
export async function loadNavigationForWrite(): Promise<{ data: NavigationData; version: number | null } | null> {
  const version = await getStorageVersionStrict(NAVIGATION_FILE_PATH)
  const { data, degraded } = await getFileContentFreshWithStatus<NavigationData>(NAVIGATION_FILE_PATH)
  if (degraded) return null
  return { data, version }
}

/**
 * 写回导航文档；版本非空时带乐观并发校验，冲突抛 StorageError(409) 由调用方映射。
 * @param data 完整导航文档
 * @param version 读取时的存储版本（null 表示后端无版本列，不做校验）
 * @param accessToken 管理员 GitHub 令牌（github 后端用）
 */
export async function saveNavigation(
  data: NavigationData,
  version: number | null,
  accessToken?: string,
): Promise<void> {
  await commitFile(
    NAVIGATION_FILE_PATH,
    JSON.stringify(data, null, 2),
    'Update navigation data',
    accessToken,
    3,
    version ?? undefined,
  )
}

/** 判断异常是否为存储版本冲突 */
export function isVersionConflict(error: unknown): boolean {
  return error instanceof StorageError && error.status === 409
}

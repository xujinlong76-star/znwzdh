import type { NavigationData } from '@/types/navigation'

/**
 * 管理端导航整树读-改-写客户端（D-02）。
 *
 * load 捕获 GET 响应头里的存储版本，save 带 x-navhub-if-version 回写：
 * 期间数据被他人更新则服务端回 409，本 helper 抛出可读错误让页面提示
 * 刷新，而不是用旧副本整包覆盖。存储降级时 GET/写均回 503，同样抛错。
 */

export interface LoadedNavigation {
  data: NavigationData
  /** 存储版本（后端无版本列时为 null，此时不做乐观并发校验） */
  version: number | null
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string; message?: string }
    // D-08 包络：message 是人话，error 是机器码——优先 message
    return body.message || body.error || fallback
  } catch {
    return fallback
  }
}

/** 读取整树导航数据并捕获存储版本 */
export async function loadNavigationTree(): Promise<LoadedNavigation> {
  const res = await fetch('/api/navigation')
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, '导航数据加载失败，请稍后重试'))
  }
  const data = (await res.json()) as NavigationData
  const rawVersion = res.headers.get('x-navhub-storage-version')
  const version = rawVersion === null ? null : Number(rawVersion)
  return { data, version: version !== null && Number.isInteger(version) ? version : null }
}

/** 整包保存导航数据（带乐观并发版本）；失败抛可读错误 */
export async function saveNavigationTree(data: NavigationData, version: number | null): Promise<void> {
  const res = await fetch('/api/navigation', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(version !== null ? { 'x-navhub-if-version': String(version) } : {}),
    },
    body: JSON.stringify(data),
  })
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, '保存失败，请稍后重试'))
  }
}

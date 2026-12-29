import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { getFileContentFreshWithStatus } from '@/lib/github'
import {
  NAVIGATION_FILE_PATH,
  isVersionConflict,
  loadNavigationForWrite,
  navigationConflictResponse,
  navigationDegradedResponse,
  saveNavigation,
} from '@/lib/navigation-write'
import type { NavigationData, NavigationItem } from '@/types/navigation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * GET /api/navigation/[id]：返回单个导航项。
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    // 读路径不取存储版本：版本查询失败不该让只读请求 500；
    // 降级时如实 503，不拿构建期基线冒充现行数据（D-02）。
    const { data, degraded } = await getFileContentFreshWithStatus<NavigationData>(NAVIGATION_FILE_PATH)
    if (degraded) return navigationDegradedResponse()
    const item = data.navigationItems.find(item => item.id === id)

    if (!item) {
      return new Response('Not Found', { status: 404 })
    }

    return NextResponse.json(item)
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch navigation item' }, { status: 500 })
  }
}

/**
 * PUT /api/navigation/[id]：更新单个导航项（与旧值合并，id 不变）。
 * 须管理员身份。
 */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    const parsed: unknown = await request.json().catch(() => null)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 })
    }
    const updatedItem: NavigationItem = parsed as NavigationItem
    const loaded = await loadNavigationForWrite()
    if (!loaded) return navigationDegradedResponse()
    const data = loaded.data

    // 确保更新的导航项包含所有必需的字段
    const existingItem = data.navigationItems.find(item => item.id === id)
    if (!existingItem) {
      return new Response('Navigation item not found', { status: 404 })
    }

    // 更新导航项，保持原有的 ID
    const mergedItem: NavigationItem = {
      ...existingItem,
      ...updatedItem,
      id: id,
      items: updatedItem.items || existingItem.items || [],
      subCategories: updatedItem.subCategories || existingItem.subCategories || []
    }

    const updatedItems = data.navigationItems.map(item =>
      item.id === id ? mergedItem : item
    )

    await saveNavigation({ navigationItems: updatedItems }, loaded.version, authCheck.githubToken || undefined)

    return NextResponse.json(mergedItem)
  } catch (error) {
    if (isVersionConflict(error)) return navigationConflictResponse()
    console.error('Update error:', error)
    return NextResponse.json({ error: 'Failed to update navigation' }, { status: 500 })
  }
}

/**
 * DELETE /api/navigation/[id]：删除单个导航项。
 * 须管理员身份。
 */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    const loaded = await loadNavigationForWrite()
    if (!loaded) return navigationDegradedResponse()
    const data = loaded.data
    const updatedItems = data.navigationItems.filter(item => item.id !== id)

    await saveNavigation({ navigationItems: updatedItems }, loaded.version, authCheck.githubToken || undefined)

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isVersionConflict(error)) return navigationConflictResponse()
    console.error('Delete error:', error)
    return NextResponse.json({ error: 'Failed to delete navigation' }, { status: 500 })
  }
}
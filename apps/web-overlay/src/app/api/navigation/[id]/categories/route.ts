import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import {
  isVersionConflict,
  loadNavigationForWrite,
  navigationConflictResponse,
  navigationDegradedResponse,
  saveNavigation,
} from '@/lib/navigation-write'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * DELETE /api/navigation/[id]/categories：删除指定导航下的一个子分类。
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

    const parsed: unknown = await request.json().catch(() => null)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: '请求体必须是 JSON 对象' }, { status: 400 })
    }
    const { categoryId } = parsed as { categoryId: string }
    if (!categoryId) {
      return NextResponse.json({ error: 'Category ID is required' }, { status: 400 })
    }

    const loaded = await loadNavigationForWrite()
    if (!loaded) return navigationDegradedResponse()
    const data = loaded.data

    const navigation = data.navigationItems.find(nav => nav.id === id)
    if (!navigation) {
      return NextResponse.json({ error: 'Navigation not found' }, { status: 404 })
    }

    // 检查分类是否存在
    const categoryExists = navigation.subCategories?.some(cat => cat.id === categoryId)
    if (!categoryExists) {
      return NextResponse.json({ error: 'Category not found' }, { status: 404 })
    }

    // 删除指定的分类
    const updatedSubCategories = navigation.subCategories?.filter(cat => cat.id !== categoryId) || []

    const updatedNavigations = data.navigationItems.map(nav => {
      if (nav.id === id) {
        return {
          ...nav,
          subCategories: updatedSubCategories
        }
      }
      return nav
    })

    await saveNavigation({ navigationItems: updatedNavigations }, loaded.version, authCheck.githubToken || undefined)

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isVersionConflict(error)) return navigationConflictResponse()
    console.error('Delete category error:', error)
    return NextResponse.json({ error: 'Failed to delete category' }, { status: 500 })
  }
}
import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import {
  isVersionConflict,
  loadNavigationForWrite,
  navigationConflictResponse,
  navigationDegradedResponse,
  saveNavigation,
} from '@/lib/navigation-write'
import type { NavigationSubItem } from '@/types/navigation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * GET /api/navigation/[id]/items：返回指定导航的一级站点列表。
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const loaded = await loadNavigationForWrite()
    if (!loaded) return navigationDegradedResponse()
    const data = loaded.data
    const item = data.navigationItems.find(item => item.id === id)

    if (!item) {
      return NextResponse.json({ error: 'Navigation not found' }, { status: 404 })
    }

    return NextResponse.json(item.items)
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch items' }, { status: 500 })
  }
}

/**
 * POST /api/navigation/[id]/items：向指定导航追加一个站点。
 * 须管理员身份。
 */
export async function POST(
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
    const newItem: NavigationSubItem = parsed as NavigationSubItem
    if (typeof newItem.id !== 'string' || !newItem.id.trim() || typeof newItem.title !== 'string' || !newItem.title.trim()) {
      return NextResponse.json({ error: 'item 必须包含非空 id 与 title' }, { status: 400 })
    }
    const loaded = await loadNavigationForWrite()
    if (!loaded) return navigationDegradedResponse()
    const data = loaded.data

    const navigation = data.navigationItems.find(item => item.id === id)
    if (!navigation) {
      return NextResponse.json({ error: 'Navigation not found' }, { status: 404 })
    }

    const updatedItems = data.navigationItems.map(item => {
      if (item.id === id) {
        return {
          ...item,
          items: [...(item.items || []), newItem]
        }
      }
      return item
    })

    await saveNavigation({ navigationItems: updatedItems }, loaded.version, authCheck.githubToken || undefined)

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isVersionConflict(error)) return navigationConflictResponse()
    return NextResponse.json({ error: 'Failed to add item' }, { status: 500 })
  }
}

/**
 * PUT /api/navigation/[id]/items：更新指定下标的站点。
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
    const { index, item }: { index: number, item: NavigationSubItem } = parsed as { index: number; item: NavigationSubItem }
    // item:null 会直接污染落盘（该位变 null），须在 load/save 前拦截。
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || !item.id.trim() || typeof item.title !== 'string' || !item.title.trim()) {
      return NextResponse.json({ error: 'item 必须是非空对象且包含非空 id 与 title' }, { status: 400 })
    }
    const loaded = await loadNavigationForWrite()
    if (!loaded) return navigationDegradedResponse()
    const data = loaded.data

    const navigation = data.navigationItems.find(nav => nav.id === id)
    if (!navigation) {
      return NextResponse.json({ error: 'Navigation not found' }, { status: 404 })
    }

    const updatedItems = [...(navigation.items || [])]
    if (!Number.isInteger(index) || index < 0 || index >= updatedItems.length) {
      return NextResponse.json({ error: 'Invalid item index' }, { status: 400 })
    }
    updatedItems[index] = item

    const updatedNavigations = data.navigationItems.map(nav => {
      if (nav.id === id) {
        return {
          ...nav,
          items: updatedItems
        }
      }
      return nav
    })

    await saveNavigation({ navigationItems: updatedNavigations }, loaded.version, authCheck.githubToken || undefined)

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isVersionConflict(error)) return navigationConflictResponse()
    return NextResponse.json({ error: 'Failed to update item' }, { status: 500 })
  }
}

/**
 * DELETE /api/navigation/[id]/items：删除指定下标的站点。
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
    const { index } = parsed as { index: number }
    const loaded = await loadNavigationForWrite()
    if (!loaded) return navigationDegradedResponse()
    const data = loaded.data

    const navigation = data.navigationItems.find(nav => nav.id === id)
    if (!navigation) {
      return NextResponse.json({ error: 'Navigation not found' }, { status: 404 })
    }

    const currentItems = navigation.items || []
    if (!Number.isInteger(index) || index < 0 || index >= currentItems.length) {
      return NextResponse.json({ error: 'Invalid item index' }, { status: 400 })
    }

    const updatedItems = currentItems.filter((_, i) => i !== index)
    const updatedNavigations = data.navigationItems.map(nav => {
      if (nav.id === id) {
        return {
          ...nav,
          items: updatedItems
        }
      }
      return nav
    })

    await saveNavigation({ navigationItems: updatedNavigations }, loaded.version, authCheck.githubToken || undefined)

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isVersionConflict(error)) return navigationConflictResponse()
    return NextResponse.json({ error: 'Failed to delete item' }, { status: 500 })
  }
}
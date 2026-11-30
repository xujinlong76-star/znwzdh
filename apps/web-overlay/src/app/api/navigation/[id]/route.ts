import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { commitFile, getFileContent } from '@/lib/github'
import {
  formatZodIssues,
  navigationItemPatchSchema,
} from '@/lib/navigation-write.schema'
import type { NavigationData, NavigationItem } from '@/types/navigation'

export const runtime = 'nodejs'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const data = await getFileContent('src/navsphere/content/navigation.json') as NavigationData
    const item = data.navigationItems.find(item => item.id === id)

    if (!item) {
      return new Response('Not Found', { status: 404 })
    }

    return NextResponse.json(item)
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch navigation item' }, { status: 500 })
  }
}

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

    // W4-06：补丁体先过 zod 白名单再合并。旧实现直接
    // `{...existingItem, ...updatedItem}`，body 里多余的键（拼错的字段、
    // `harvestPolicy`、`totalCount` 等）会静默透传入库；id 由路由参数定死，
    // 合并时强制覆盖，body 里的 id 改不了目标类目。
    const rawBody: unknown = await request.json().catch(() => undefined)
    const parsed = navigationItemPatchSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { error: '请求体校验失败', details: formatZodIssues(parsed.error) },
        { status: 400 }
      )
    }
    // 桥接：zod 输出与 `NavigationItem` 的唯一类型差是 `enabled` 在写侧可选
    // （现存 392 条与管理端表单并非处处显式写它），运行时形状已由 schema 钉死。
    const updatedItem = parsed.data as unknown as Partial<NavigationItem>
    const data = await getFileContent('src/navsphere/content/navigation.json') as NavigationData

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

    await commitFile(
      'src/navsphere/content/navigation.json',
      JSON.stringify({ navigationItems: updatedItems }, null, 2),
      'Update navigation item',
      authCheck.githubToken || undefined
    )

    return NextResponse.json(mergedItem)
  } catch (error) {
    console.error('Update error:', error)
    return NextResponse.json({ error: 'Failed to update navigation' }, { status: 500 })
  }
}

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

    const data = await getFileContent('src/navsphere/content/navigation.json') as NavigationData
    const updatedItems = data.navigationItems.filter(item => item.id !== id)

    await commitFile(
      'src/navsphere/content/navigation.json',
      JSON.stringify({ navigationItems: updatedItems }, null, 2),
      'Delete navigation item',
      authCheck.githubToken || undefined
    )

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Delete error:', error)
    return NextResponse.json({ error: 'Failed to delete navigation' }, { status: 500 })
  }
}
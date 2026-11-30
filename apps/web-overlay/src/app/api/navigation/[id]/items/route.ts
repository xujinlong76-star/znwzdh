import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { commitFile, getFileContent } from '@/lib/github'
import {
  formatZodIssues,
  navigationItemIndexSchema,
  navigationItemUpdateSchema,
  navigationSubItemCreateSchema,
} from '@/lib/navigation-write.schema'
import type { NavigationData, NavigationSubItem } from '@/types/navigation'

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
      return NextResponse.json({ error: 'Navigation not found' }, { status: 404 })
    }

    return NextResponse.json(item.items)
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch items' }, { status: 500 })
  }
}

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

    // W4-06：新增子项先过 zod 白名单再追加。旧实现把 body 原样 `push` 进
    // items，缺标题/缺链接/多余字段都会直接落库；现在标题 + 链接必填。
    const rawBody: unknown = await request.json().catch(() => undefined)
    const parsed = navigationSubItemCreateSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { error: '请求体校验失败', details: formatZodIssues(parsed.error) },
        { status: 400 }
      )
    }
    // 桥接：zod 输出与 `NavigationSubItem` 的类型差只在 `id`/`enabled` 写侧可选。
    const newItem = parsed.data as unknown as NavigationSubItem
    const data = await getFileContent('src/navsphere/content/navigation.json') as NavigationData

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

    await commitFile(
      'src/navsphere/content/navigation.json',
      JSON.stringify({ navigationItems: updatedItems }, null, 2),
      'Add navigation item',
      authCheck.githubToken || undefined
    )

    return NextResponse.json({ success: true })
  } catch (error) {
    return NextResponse.json({ error: 'Failed to add item' }, { status: 500 })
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

    // W4-06：全量替换先过 zod 白名单（下标 + 子项形状一起验），再写回。
    const rawBody: unknown = await request.json().catch(() => undefined)
    const parsed = navigationItemUpdateSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { error: '请求体校验失败', details: formatZodIssues(parsed.error) },
        { status: 400 }
      )
    }
    // 桥接：zod 输出与 `NavigationSubItem` 的类型差只在 `enabled` 写侧可选。
    const { index, item } = { index: parsed.data.index, item: parsed.data.item as unknown as NavigationSubItem }
    const data = await getFileContent('src/navsphere/content/navigation.json') as NavigationData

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

    await commitFile(
      'src/navsphere/content/navigation.json',
      JSON.stringify({ navigationItems: updatedNavigations }, null, 2),
      'Update navigation item',
      authCheck.githubToken || undefined
    )

    return NextResponse.json({ success: true })
  } catch (error) {
    return NextResponse.json({ error: 'Failed to update item' }, { status: 500 })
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

    // W4-06：下标先过 zod（非整数/负数直接 400），再进越界检查。
    const rawBody: unknown = await request.json().catch(() => undefined)
    const parsed = navigationItemIndexSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { error: '请求体校验失败', details: formatZodIssues(parsed.error) },
        { status: 400 }
      )
    }
    const { index } = parsed.data
    const data = await getFileContent('src/navsphere/content/navigation.json') as NavigationData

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

    await commitFile(
      'src/navsphere/content/navigation.json',
      JSON.stringify({ navigationItems: updatedNavigations }, null, 2),
      'Delete navigation item',
      authCheck.githubToken || undefined
    )

    return NextResponse.json({ success: true })
  } catch (error) {
    return NextResponse.json({ error: 'Failed to delete item' }, { status: 500 })
  }
}
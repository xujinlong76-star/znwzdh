import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { commitFile, getFileContent } from '@/lib/github'
import {
  formatZodIssues,
  navigationCategoryIdSchema,
} from '@/lib/navigation-write.schema'
import type { NavigationData } from '@/types/navigation'

export const runtime = 'nodejs'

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

    // W4-06：`categoryId` 先过 zod（缺失/空串/非字符串直接 400），再进存在性检查。
    const rawBody: unknown = await request.json().catch(() => undefined)
    const parsed = navigationCategoryIdSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { error: '请求体校验失败', details: formatZodIssues(parsed.error) },
        { status: 400 }
      )
    }
    const { categoryId } = parsed.data

    const data = await getFileContent('src/navsphere/content/navigation.json') as NavigationData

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

    await commitFile(
      'src/navsphere/content/navigation.json',
      JSON.stringify({ navigationItems: updatedNavigations }, null, 2),
      `Delete category: ${categoryId}`,
      authCheck.githubToken || undefined
    )

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Delete category error:', error)
    return NextResponse.json({ error: 'Failed to delete category' }, { status: 500 })
  }
}